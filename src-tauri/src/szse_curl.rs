//! Windows-only market-data transport through the system curl.exe.
//!
//! Windows production runs demonstrated peer-closed TLS connections through
//! Rustls for approved market-data hosts. The system curl.exe uses the Windows
//! TLS stack while retaining the original hostname/SNI and a pinned IPv4.
//! Keep this transport limited to the explicit host allowlist. Every attempt
//! verifies curl's actual remote IP and HTTP version and removes temporary files.

use std::fs::{self, File, OpenOptions};
use std::io;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use tokio_util::sync::CancellationToken;

use crate::eastmoney_ipv4::{send_with_ipv4_fallback, EastmoneyIpv4Response};

const CURL_CONNECT_TIMEOUT_SECONDS: &str = "3";
const CURL_MAX_TIME_SECONDS: &str = "3";
const PROCESS_WATCHDOG_MS: u64 = 4_000;
const PROCESS_POLL_MS: u64 = 25;
const META_MARKER: &str = "__FUND_BOLL_MARKET_CURL_META__";
static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(1);

pub(crate) fn uses_curl_for_host(host: &str) -> bool {
    matches!(
        host,
        "fund.szse.cn" | "push2.eastmoney.com" | "push2his.eastmoney.com"
    )
}

fn system_curl_executable() -> Result<PathBuf, String> {
    let system_root = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    let executable = system_root.join("System32").join("curl.exe");
    if executable.is_file() {
        return Ok(executable);
    }
    Err(format!(
        "Windows 系统 curl.exe 不存在：{}；拒绝回退到未通过实测的 Rust TLS 请求",
        executable.display()
    ))
}

fn reserve_temp_file(kind: &str) -> Result<PathBuf, String> {
    for _ in 0..32 {
        let sequence = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "fund-boll-ledger-market-{}-{sequence}-{kind}.tmp",
            std::process::id()
        ));
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => {
                drop(file);
                return Ok(path);
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(format!("创建行情临时响应文件失败：{error}"));
            }
        }
    }
    Err("无法分配唯一的行情临时响应文件".to_string())
}

struct CurlTempFiles {
    headers: PathBuf,
    body: PathBuf,
    metadata: PathBuf,
    stderr: PathBuf,
}

impl CurlTempFiles {
    fn new() -> Result<Self, String> {
        let headers = reserve_temp_file("headers")?;
        let body = match reserve_temp_file("body") {
            Ok(path) => path,
            Err(error) => {
                let _ = fs::remove_file(headers);
                return Err(error);
            }
        };
        let metadata = match reserve_temp_file("metadata") {
            Ok(path) => path,
            Err(error) => {
                let _ = fs::remove_file(headers);
                let _ = fs::remove_file(body);
                return Err(error);
            }
        };
        let stderr = match reserve_temp_file("stderr") {
            Ok(path) => path,
            Err(error) => {
                let _ = fs::remove_file(headers);
                let _ = fs::remove_file(body);
                let _ = fs::remove_file(metadata);
                return Err(error);
            }
        };
        Ok(Self {
            headers,
            body,
            metadata,
            stderr,
        })
    }
}

impl Drop for CurlTempFiles {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.headers);
        let _ = fs::remove_file(&self.body);
        let _ = fs::remove_file(&self.metadata);
        let _ = fs::remove_file(&self.stderr);
    }
}

struct KillOnDropChild {
    child: Child,
    finished: bool,
}

impl Drop for KillOnDropChild {
    fn drop(&mut self) {
        if !self.finished {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

fn parse_curl_metadata(output: &str, expected_ip: &str) -> Result<u16, String> {
    let (_, metadata) = output
        .rsplit_once(META_MARKER)
        .ok_or_else(|| format!("curl.exe 未返回请求元数据：{}", output.trim()))?;
    let fields: Vec<&str> = metadata.trim().split('|').collect();
    if fields.len() != 3 {
        return Err(format!("curl.exe 元数据格式无效：{}", metadata.trim()));
    }
    let status = fields[0]
        .parse::<u16>()
        .map_err(|_| format!("curl.exe 返回无效 HTTP 状态码：{}", fields[0]))?;
    if status == 0 {
        return Err("curl.exe 未建立有效 HTTP 响应".to_string());
    }
    if fields[1] != expected_ip {
        return Err(format!(
            "IPv4 固定目标校验失败：期望 {expected_ip}，实际连接 {}",
            fields[1]
        ));
    }
    if fields[2] != "1.1" {
        return Err(format!(
            "行情传输协议校验失败：期望 HTTP/1.1，实际 {}",
            fields[2]
        ));
    }
    Ok(status)
}

fn parse_response_headers(raw: &str) -> Result<Vec<String>, String> {
    let mut selected: Option<Vec<String>> = None;
    for block in raw.split("\r\n\r\n") {
        let mut lines = block.lines();
        let Some(status_line) = lines.next() else {
            continue;
        };
        if !status_line.starts_with("HTTP/") {
            continue;
        }
        selected = Some(
            lines
                .map(str::trim_end)
                .filter(|line| !line.trim().is_empty())
                .map(str::to_string)
                .collect(),
        );
    }
    selected.ok_or_else(|| "curl.exe 未返回可解析的 HTTP 响应头".to_string())
}

fn read_utf8_file(path: &PathBuf, description: &str) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|error| format!("读取{description}失败：{error}"))?;
    String::from_utf8(bytes).map_err(|error| format!("{description}不是有效 UTF-8：{error}"))
}

async fn request_one_ipv4(
    url: &str,
    host: &str,
    headers: &[String],
    address: SocketAddr,
    token: &CancellationToken,
) -> Result<EastmoneyIpv4Response, String> {
    if !address.is_ipv4() {
        return Err(format!("拒绝非 IPv4 行情地址：{address}"));
    }
    let files = CurlTempFiles::new()?;
    let executable = system_curl_executable()?;
    let ip = address.ip().to_string();
    let resolve = format!("{host}:443:{ip}");

    let metadata_file = File::create(&files.metadata)
        .map_err(|error| format!("打开 curl.exe 元数据输出失败：{error}"))?;
    let stderr_file = File::create(&files.stderr)
        .map_err(|error| format!("打开 curl.exe 错误输出失败：{error}"))?;

    let mut command = Command::new(executable);
    command
        .arg("--ipv4")
        .arg("--http1.1")
        .arg("--silent")
        .arg("--show-error")
        .arg("--noproxy")
        .arg("*")
        .arg("--connect-timeout")
        .arg(CURL_CONNECT_TIMEOUT_SECONDS)
        .arg("--max-time")
        .arg(CURL_MAX_TIME_SECONDS)
        .arg("--resolve")
        .arg(resolve)
        .arg("--dump-header")
        .arg(&files.headers)
        .arg("--output")
        .arg(&files.body)
        .arg("--write-out")
        .arg(format!(
            "{META_MARKER}%{{http_code}}|%{{remote_ip}}|%{{http_version}}"
        ));
    for header in headers {
        command.arg("--header").arg(header);
    }
    command.arg(url);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::from(metadata_file))
        .stderr(Stdio::from(stderr_file));

    // Tauri is a GUI process. Do not flash a console window for this native
    // transport helper.
    use std::os::windows::process::CommandExt;
    command.creation_flags(0x0800_0000);

    let child = command
        .spawn()
        .map_err(|error| format!("启动 Windows 系统 curl.exe 失败：{error}"))?;
    let mut child = KillOnDropChild {
        child,
        finished: false,
    };
    let deadline = Instant::now() + Duration::from_millis(PROCESS_WATCHDOG_MS);

    let exit_status = loop {
        if token.is_cancelled() {
            return Err("行情请求已取消".to_string());
        }
        match child.child.try_wait() {
            Ok(Some(status)) => {
                child.finished = true;
                break status;
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    return Err(format!(
                        "curl.exe 请求超过 {} ms 看门狗时限",
                        PROCESS_WATCHDOG_MS
                    ));
                }
            }
            Err(error) => {
                return Err(format!("读取 curl.exe 进程状态失败：{error}"));
            }
        }
        tokio::select! {
            _ = token.cancelled() => return Err("行情请求已取消".to_string()),
            _ = tokio::time::sleep(Duration::from_millis(PROCESS_POLL_MS)) => {}
        }
    };

    if !exit_status.success() {
        let stderr =
            read_utf8_file(&files.stderr, "curl.exe 错误输出").unwrap_or_else(|error| error);
        return Err(format!(
            "curl.exe 退出码 {:?}：{}",
            exit_status.code(),
            stderr.trim()
        ));
    }

    let metadata = read_utf8_file(&files.metadata, "curl.exe 请求元数据")?;
    let status = parse_curl_metadata(&metadata, &ip)?;
    let response_headers = read_utf8_file(&files.headers, "行情 HTTP 响应头")?;
    let body = read_utf8_file(&files.body, "行情 HTTP 响应体")?;
    let response_headers = parse_response_headers(&response_headers)?;

    Ok(EastmoneyIpv4Response {
        status,
        headers: response_headers,
        body,
        request_id: String::new(),
        resolved_ipv4: vec![address.to_string()],
    })
}

pub(crate) async fn request_over_ipv4(
    url: &str,
    host: &str,
    headers: &[String],
    addresses: &[SocketAddr],
    token: &CancellationToken,
) -> Result<(EastmoneyIpv4Response, Vec<SocketAddr>), String> {
    if !uses_curl_for_host(host) {
        return Err(format!("curl.exe 传输不允许目标主机：{host}"));
    }
    let url = url.to_string();
    let host = host.to_string();
    let headers = headers.to_vec();
    let token_for_attempt = token.clone();
    let (response, attempted) = send_with_ipv4_fallback(addresses, &token_for_attempt, |address| {
        let url = url.clone();
        let host = host.clone();
        let headers = headers.clone();
        let token = token_for_attempt.clone();
        async move { request_one_ipv4(&url, &host, &headers, address, &token).await }
    })
    .await
    .map_err(|error| error.to_string())?;

    Ok((response, attempted))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn curl_transport_is_scoped_to_the_exact_approved_market_hosts() {
        assert!(uses_curl_for_host("fund.szse.cn"));
        assert!(uses_curl_for_host("push2.eastmoney.com"));
        assert!(uses_curl_for_host("push2his.eastmoney.com"));
        assert!(!uses_curl_for_host("fund.szse.cn.evil.example"));
        assert!(!uses_curl_for_host("push2.eastmoney.com.evil.example"));
        assert!(!uses_curl_for_host("push2his.eastmoney.com.evil.example"));
        assert!(!uses_curl_for_host("example.com"));
    }

    #[test]
    fn metadata_requires_the_pinned_remote_ipv4_and_http11() {
        assert_eq!(
            parse_curl_metadata(
                &format!("{META_MARKER}200|113.108.107.138|1.1"),
                "113.108.107.138"
            )
            .expect("valid metadata"),
            200
        );
        assert!(parse_curl_metadata(
            &format!("{META_MARKER}200|113.108.107.139|1.1"),
            "113.108.107.138"
        )
        .is_err());
        assert!(parse_curl_metadata(
            &format!("{META_MARKER}200|113.108.107.138|2"),
            "113.108.107.138"
        )
        .is_err());
    }

    #[test]
    fn parses_the_last_complete_http_header_block() {
        let raw = concat!(
            "HTTP/1.1 200 OK\r\n",
            "Server: nginx\r\n",
            "Content-Type: application/json\r\n",
            "X-Cache: cached\r\n",
            "\r\n"
        );
        let headers = parse_response_headers(raw).expect("valid HTTP header block");
        assert_eq!(
            headers,
            vec![
                "Server: nginx",
                "Content-Type: application/json",
                "X-Cache: cached"
            ]
        );
    }

    #[test]
    fn temporary_files_are_removed_when_the_response_scope_ends() {
        let paths = {
            let files = CurlTempFiles::new().expect("temporary files");
            let paths = [
                files.headers.clone(),
                files.body.clone(),
                files.metadata.clone(),
                files.stderr.clone(),
            ];
            assert!(paths.iter().all(|path| path.is_file()));
            paths
        };
        assert!(paths.iter().all(|path| !path.exists()));
    }
}
