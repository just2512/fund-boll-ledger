//! Windows-only market-data transport through a locally installed curl.exe.
//!
//! The approved quote and SZSE endpoints use the Windows system curl (Schannel).
//! Eastmoney history requires an already-installed OpenSSL-compatible curl because
//! both Schannel and Rustls returned peer-closed TLS connections on the target host.
//! No executable or runtime dependency is bundled or downloaded. Every attempt
//! retains the original hostname/SNI, pins IPv4, verifies the remote IP and HTTP/1.1,
//! and removes temporary response files.

use std::fs::{self, File, OpenOptions};
use std::io;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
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
        "fund.szse.cn" | "www.szse.cn" | "push2.eastmoney.com" | "push2his.eastmoney.com"
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CurlTlsBackend {
    Schannel,
    OpenSsl,
    LibreSsl,
    BoringSsl,
    Other,
}

fn classify_curl_tls_backend(version_output: &str) -> CurlTlsBackend {
    let output = version_output.to_ascii_lowercase();
    if output.contains("boringssl") {
        CurlTlsBackend::BoringSsl
    } else if output.contains("libressl") {
        CurlTlsBackend::LibreSsl
    } else if output.contains("openssl") {
        CurlTlsBackend::OpenSsl
    } else if output.contains("schannel") {
        CurlTlsBackend::Schannel
    } else {
        CurlTlsBackend::Other
    }
}

fn inspect_curl_tls_backend(executable: &PathBuf) -> Result<(CurlTlsBackend, String), String> {
    let mut command = Command::new(executable);
    command
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    use std::os::windows::process::CommandExt;
    command.creation_flags(0x0800_0000);
    let output = command
        .output()
        .map_err(|error| format!("读取 curl TLS 后端失败 {}：{error}", executable.display()))?;
    if !output.status.success() {
        return Err(format!(
            "curl --version 失败 {}：{}",
            executable.display(),
            output.status
        ));
    }
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr);
    let combined = format!("{stdout}\n{stderr}");
    Ok((classify_curl_tls_backend(&combined), stdout))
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

fn push_curl_candidate(candidates: &mut Vec<PathBuf>, path: PathBuf) {
    if !candidates.contains(&path) {
        candidates.push(path);
    }
}

/// Inspect common existing Git-for-Windows/MSYS2 installations and PATH entries.
/// Only an executable that identifies itself as OpenSSL, LibreSSL or BoringSSL
/// is admitted for push2his; Schannel is deliberately not retried for K-line TLS.
fn find_openssl_curl_executable() -> Result<PathBuf, String> {
    let mut candidates = Vec::new();

    for variable in ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(root) = std::env::var_os(variable).map(PathBuf::from) {
            for relative in [
                "Git/mingw64/bin/curl.exe",
                "Git/usr/bin/curl.exe",
                "Git/bin/curl.exe",
                "MSYS2/mingw64/bin/curl.exe",
                "MSYS2/usr/bin/curl.exe",
            ] {
                push_curl_candidate(&mut candidates, root.join(relative));
            }
        }
    }

    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        for relative in [
            "Programs/Git/mingw64/bin/curl.exe",
            "Programs/Git/usr/bin/curl.exe",
            "Programs/Git/bin/curl.exe",
        ] {
            push_curl_candidate(&mut candidates, local_app_data.join(relative));
        }
    }

    if let Some(root) = std::env::var_os("MSYS2_ROOT").map(PathBuf::from) {
        push_curl_candidate(&mut candidates, root.join("usr/bin/curl.exe"));
        push_curl_candidate(&mut candidates, root.join("mingw64/bin/curl.exe"));
    }
    for root in [
        PathBuf::from(r"C:\msys64"),
        PathBuf::from(r"C:\tools\msys64"),
    ] {
        push_curl_candidate(&mut candidates, root.join("usr/bin/curl.exe"));
        push_curl_candidate(&mut candidates, root.join("mingw64/bin/curl.exe"));
    }

    if let Some(path) = std::env::var_os("PATH") {
        for directory in std::env::split_paths(&path) {
            push_curl_candidate(&mut candidates, directory.join("curl.exe"));
        }
    }

    let system_curl = system_curl_executable().ok();
    let mut inspected = Vec::new();
    for candidate in candidates {
        if !candidate.is_file() || system_curl.as_ref() == Some(&candidate) {
            continue;
        }
        match inspect_curl_tls_backend(&candidate) {
            Ok((backend, _version)) => {
                inspected.push(format!("{} => {:?}", candidate.display(), backend));
                if matches!(
                    backend,
                    CurlTlsBackend::OpenSsl | CurlTlsBackend::LibreSsl | CurlTlsBackend::BoringSsl
                ) {
                    return Ok(candidate);
                }
            }
            Err(error) => inspected.push(error),
        }
    }

    Err(format!(
        "push2his 需要已安装的 OpenSSL/LibreSSL/BoringSSL curl.exe；未找到可用副本。已检查：{}。未将已知失败的 Schannel/Rustls 重试到 history host。",
        if inspected.is_empty() { "无可检查的候选路径".to_string() } else { inspected.join("；") }
    ))
}

static OPENSSL_CURL_EXECUTABLE: OnceLock<Result<PathBuf, String>> = OnceLock::new();

fn openssl_curl_executable() -> Result<PathBuf, String> {
    OPENSSL_CURL_EXECUTABLE
        .get_or_init(find_openssl_curl_executable)
        .clone()
}

fn curl_executable_for_host(host: &str) -> Result<PathBuf, String> {
    match curl_backend_requirement(host) {
        Some(CurlBackendRequirement::OpenSslCompatible) => openssl_curl_executable()
            .map_err(|error| format!("EASTMONEY_TLS_BACKEND_UNAVAILABLE: {error}")),
        Some(CurlBackendRequirement::System) => system_curl_executable(),
        None => Err(format!("curl.exe 传输不允许目标主机：{host}")),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CurlBackendRequirement {
    System,
    OpenSslCompatible,
}

fn curl_backend_requirement(host: &str) -> Option<CurlBackendRequirement> {
    match host {
        "push2his.eastmoney.com" => Some(CurlBackendRequirement::OpenSslCompatible),
        "fund.szse.cn" | "www.szse.cn" | "push2.eastmoney.com" => {
            Some(CurlBackendRequirement::System)
        }
        _ => None,
    }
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
    executable: &PathBuf,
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

    let child = command.spawn().map_err(|error| {
        format!(
            "启动行情 curl.exe 失败（{}）：{error}",
            executable.display()
        )
    })?;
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
    let executable = curl_executable_for_host(host)?;
    let url = url.to_string();
    let host = host.to_string();
    let headers = headers.to_vec();
    let token_for_attempt = token.clone();
    let (response, attempted) = send_with_ipv4_fallback(addresses, &token_for_attempt, |address| {
        let executable = executable.clone();
        let url = url.clone();
        let host = host.clone();
        let headers = headers.clone();
        let token = token_for_attempt.clone();
        async move { request_one_ipv4(&executable, &url, &host, &headers, address, &token).await }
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
        assert!(uses_curl_for_host("www.szse.cn"));
        assert!(uses_curl_for_host("push2.eastmoney.com"));
        assert!(uses_curl_for_host("push2his.eastmoney.com"));
        assert!(!uses_curl_for_host("fund.szse.cn.evil.example"));
        assert!(!uses_curl_for_host("push2.eastmoney.com.evil.example"));
        assert!(!uses_curl_for_host("push2his.eastmoney.com.evil.example"));
        assert!(!uses_curl_for_host("example.com"));
    }

    #[test]
    fn recognizes_schannel_and_openssl_compatible_curl_builds() {
        assert_eq!(
            classify_curl_tls_backend("curl 8.12.0 Schannel"),
            CurlTlsBackend::Schannel
        );
        assert_eq!(
            classify_curl_tls_backend("curl 8.12.0 OpenSSL/3.4.1"),
            CurlTlsBackend::OpenSsl
        );
        assert_eq!(
            classify_curl_tls_backend("curl 8.12.0 LibreSSL/4.0.0"),
            CurlTlsBackend::LibreSsl
        );
        assert_eq!(
            classify_curl_tls_backend("curl 8.12.0 BoringSSL"),
            CurlTlsBackend::BoringSsl
        );
        assert_eq!(
            classify_curl_tls_backend("curl 8.12.0"),
            CurlTlsBackend::Other
        );
    }

    #[test]
    fn host_backend_policy_is_scoped_to_the_history_endpoint_only() {
        assert_eq!(
            curl_backend_requirement("push2his.eastmoney.com"),
            Some(CurlBackendRequirement::OpenSslCompatible)
        );
        assert_eq!(
            curl_backend_requirement("push2.eastmoney.com"),
            Some(CurlBackendRequirement::System)
        );
        assert_eq!(
            curl_backend_requirement("fund.szse.cn"),
            Some(CurlBackendRequirement::System)
        );
        assert_eq!(curl_backend_requirement("example.com"), None);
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

    /// Explicit Windows comparison of Schannel and an already-installed
    /// OpenSSL-compatible curl against identical pinned-IP K-line requests.
    /// Run:
    /// cargo test --manifest-path src-tauri/Cargo.toml --lib live_compare_eastmoney_kline_schannel_and_openssl_tls -- --ignored --nocapture
    #[test]
    #[ignore = "requires the target Windows machine and an installed OpenSSL-compatible curl"]
    fn live_compare_eastmoney_kline_schannel_and_openssl_tls() {
        use crate::eastmoney_ipv4::resolve_ipv4;

        let schannel = system_curl_executable().expect("Windows system curl.exe");
        let (schannel_backend, schannel_version) =
            inspect_curl_tls_backend(&schannel).expect("inspect system curl TLS backend");
        println!(
            "transport=system path={} backend={:?} version={}",
            schannel.display(),
            schannel_backend,
            schannel_version.lines().next().unwrap_or("")
        );
        let openssl = openssl_curl_executable().unwrap_or_else(|error| {
            panic!("no OpenSSL-compatible curl found; Schannel probe recorded above: {error}")
        });
        let (openssl_backend, openssl_version) =
            inspect_curl_tls_backend(&openssl).expect("inspect alternative curl TLS backend");
        println!(
            "transport=alternate path={} backend={:?} version={}",
            openssl.display(),
            openssl_backend,
            openssl_version.lines().next().unwrap_or("")
        );
        assert_eq!(
            schannel_backend,
            CurlTlsBackend::Schannel,
            "system curl backend must be identified, not assumed"
        );
        assert!(matches!(
            openssl_backend,
            CurlTlsBackend::OpenSsl | CurlTlsBackend::LibreSsl | CurlTlsBackend::BoringSsl
        ));

        let addresses =
            resolve_ipv4("push2his.eastmoney.com").expect("resolve Eastmoney history IPv4");
        let addresses = addresses.into_iter().take(2).collect::<Vec<_>>();
        assert!(!addresses.is_empty(), "history host must resolve to IPv4");

        let token = CancellationToken::new();
        let examples = [
            ("510100", "20261213", "2026-12-14"),
            ("510020", "20261210", "2026-12-11"),
        ];
        for (code, beg, overlap_date) in examples {
            let secid = format!("1.{code}");
            let url = format!(
                "https://push2his.eastmoney.com/api/qt/stock/kline/get?secid={secid}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&ut=fa5fd1943c7b386f172d6893dbbd1d0c&klt=101&fqt=0&beg={beg}&end=20500101&lmt=1000&_=1760000000000"
            );
            let headers: Vec<String> = Vec::new();
            let mut openssl_success = false;
            for address in &addresses {
                let schannel_started = Instant::now();
                let schannel_result = tauri::async_runtime::block_on(request_one_ipv4(
                    &schannel,
                    &url,
                    "push2his.eastmoney.com",
                    &headers,
                    *address,
                    &token,
                ));
                match schannel_result {
                    Ok(response) => println!(
                        "provider=Eastmoney transport=Schannel code={code} beg={beg} end=20500101 ip={address} http={} bytes={} elapsedMs={}",
                        response.status, response.body.len(), schannel_started.elapsed().as_millis()
                    ),
                    Err(error) => println!(
                        "provider=Eastmoney transport=Schannel code={code} beg={beg} end=20500101 ip={address} error={} elapsedMs={}",
                        error, schannel_started.elapsed().as_millis()
                    ),
                }

                let openssl_started = Instant::now();
                let response = tauri::async_runtime::block_on(request_one_ipv4(
                    &openssl,
                    &url,
                    "push2his.eastmoney.com",
                    &headers,
                    *address,
                    &token,
                ));
                match response {
                    Ok(response) => {
                        let payload: serde_json::Value =
                            serde_json::from_str(&response.body).expect("OpenSSL K-line response must be JSON");
                        let data = payload.get("data").expect("K-line JSON must contain data");
                        assert_eq!(data.get("code").and_then(serde_json::Value::as_str), Some(code));
                        let bars = data.get("klines").and_then(serde_json::Value::as_array)
                            .expect("K-line JSON must contain klines");
                        let includes_overlap = bars.iter().any(|bar| {
                            bar.as_str().and_then(|value| value.split(',').next()) == Some(overlap_date)
                        });
                        println!(
                            "provider=Eastmoney transport=OpenSSLCompatible code={code} beg={beg} end=20500101 ip={address} http={} bars={} overlap={} elapsedMs={}",
                            response.status, bars.len(), includes_overlap, openssl_started.elapsed().as_millis()
                        );
                        if response.status == 200 && !bars.is_empty() && includes_overlap {
                            openssl_success = true;
                        }
                    }
                    Err(error) => println!(
                        "provider=Eastmoney transport=OpenSSLCompatible code={code} beg={beg} end=20500101 ip={address} error={} elapsedMs={}",
                        error, openssl_started.elapsed().as_millis()
                    ),
                }
            }
            assert!(openssl_success,
                "OpenSSL-compatible TLS must return HTTP 200 with the cached tail overlap for {code} ({overlap_date})");
        }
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
