//! Native market-data HTTP with IPv4-pinned DNS resolution for approved endpoints.
//!
//! The JavaScript API of `tauri-plugin-http` does not expose address-family
//! selection. Non-Windows targets use reqwest with per-address IPv4 pinning.
//! On Windows, the approved Eastmoney and SZSE endpoints use the system
//! curl.exe transport where the production Rustls path encountered peer-closed
//! TLS connections. The strict host/path allowlist still applies; this is not a
//! general fetch API.

use std::collections::HashMap;
use std::net::{SocketAddr, ToSocketAddrs};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::State;
use tokio_util::sync::CancellationToken;

/// Hosts this native request is allowed to target.
pub const ALLOWED_NATIVE_IPV4_HOSTS: [&str; 4] = [
    "push2.eastmoney.com",
    "push2his.eastmoney.com",
    "fund.szse.cn",
    "www.szse.cn",
];

/// Per-endpoint send budget. Three attempts fit inside the existing 12s
/// TypeScript page timeout, leaving time for DNS, cancellation and response handling.
const IPV4_ATTEMPT_TIMEOUT_MS: u64 = 3_000;
/// Maximum number of resolved IPv4 endpoints tried for one idempotent GET.
const MAX_IPV4_ATTEMPTS: usize = 3;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EastmoneyIpv4Request {
    /// Full URL including query string; host must be in `ALLOWED_EASTMONEY_HOSTS`.
    pub url: String,
    /// Raw header lines, each formatted `"Name: value"`.
    pub headers: Vec<String>,
    /// Caller-assigned cancellation handle, so cancellation can bind before the
    /// request id exists and stays valid while the request is still in flight.
    pub request_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EastmoneyIpv4Response {
    pub status: u16,
    pub headers: Vec<String>,
    pub body: String,
    /// Request handle for cancellation; empty when the request already settled.
    pub request_id: String,
    /// IPv4 endpoints actually used, in attempt order.
    pub resolved_ipv4: Vec<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum EastmoneyIpv4Error {
    #[error("URL 主机名不在允许的原生 IPv4 请求列表中：{0}")]
    HostNotAllowed(String),
    #[error("主机 {0} 没有解析到 IPv4 地址")]
    NoIpv4Address(String),
    #[error("无效的 URL：{0}")]
    InvalidUrl(String),
    #[error("无效的请求头：{0}")]
    InvalidHeader(String),
    #[error("缺少请求标识，无法取消")]
    InvalidRequestId,
    #[error("请求已取消")]
    Cancelled,
    #[error("请求失败：{0}")]
    RequestFailed(String),
}

/// Reject any host or path outside the explicit native IPv4 allowlist before opening a socket.
pub fn assert_allowed_host(url: &reqwest::Url) -> Result<String, EastmoneyIpv4Error> {
    if url.scheme() != "https" || url.port_or_known_default() != Some(443) {
        return Err(EastmoneyIpv4Error::InvalidUrl(url.to_string()));
    }
    let host = url
        .host_str()
        .ok_or_else(|| EastmoneyIpv4Error::InvalidUrl(url.to_string()))?;
    if !ALLOWED_NATIVE_IPV4_HOSTS.contains(&host) {
        return Err(EastmoneyIpv4Error::HostNotAllowed(host.to_string()));
    }
    let allowed_path = match host {
        "fund.szse.cn" | "www.szse.cn" => url.path() == "/api/report/ShowReport/data",
        "push2.eastmoney.com" => matches!(url.path(), "/api/qt/stock/get" | "/api/qt/ulist.np/get"),
        "push2his.eastmoney.com" => url.path() == "/api/qt/stock/kline/get",
        _ => false,
    };
    if !allowed_path {
        return Err(EastmoneyIpv4Error::InvalidUrl(url.to_string()));
    }
    Ok(host.to_string())
}

/// Resolve `host` to IPv4 addresses only, using the live system resolver.
/// IPv6 is never used; nothing about the address list is hardcoded.
pub fn resolve_ipv4(host: &str) -> Result<Vec<SocketAddr>, EastmoneyIpv4Error> {
    let resolved = (host, 443u16)
        .to_socket_addrs()
        .map_err(|_| EastmoneyIpv4Error::NoIpv4Address(host.to_string()))?;
    let mut addrs = Vec::new();
    // Preserve resolver order and remove duplicate IPv4 results.
    for address in resolved.filter(|address| address.is_ipv4()) {
        if !addrs.contains(&address) {
            addrs.push(address);
        }
    }
    if addrs.is_empty() {
        return Err(EastmoneyIpv4Error::NoIpv4Address(host.to_string()));
    }
    Ok(addrs)
}

/// Build a deterministic, bounded retry list from resolver results.
pub fn bounded_ipv4_attempts(addresses: &[SocketAddr]) -> Vec<SocketAddr> {
    let mut attempts = Vec::with_capacity(MAX_IPV4_ATTEMPTS.min(addresses.len()));
    for address in addresses {
        if address.is_ipv4() && !attempts.contains(address) {
            attempts.push(*address);
            if attempts.len() == MAX_IPV4_ATTEMPTS {
                break;
            }
        }
    }
    attempts
}

/// Render the complete standard-error source chain instead of discarding the
/// TLS / socket / connector cause behind reqwest's top-level send error.
pub fn error_chain_message(error: &(dyn std::error::Error + 'static)) -> String {
    let mut messages = Vec::new();
    let mut current = Some(error);
    while let Some(cause) = current {
        let message = cause.to_string();
        if messages.last() != Some(&message) {
            messages.push(message);
        }
        current = cause.source();
    }
    messages.join(" -> ")
}

/// Execute an idempotent request against distinct IPv4 endpoints until one
/// succeeds. The sender returns a fully rendered source-chain error per IP;
/// this function owns retry ordering, cancellation and the hard attempt cap.
pub async fn send_with_ipv4_fallback<T, F, Fut>(
    addresses: &[SocketAddr],
    token: &CancellationToken,
    mut send: F,
) -> Result<(T, Vec<SocketAddr>), EastmoneyIpv4Error>
where
    F: FnMut(SocketAddr) -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    let candidates = bounded_ipv4_attempts(addresses);
    if candidates.is_empty() {
        return Err(EastmoneyIpv4Error::NoIpv4Address(
            "resolved host".to_string(),
        ));
    }

    let mut attempted = Vec::with_capacity(candidates.len());
    let mut failures = Vec::with_capacity(candidates.len());
    for address in &candidates {
        if token.is_cancelled() {
            return Err(EastmoneyIpv4Error::Cancelled);
        }
        attempted.push(*address);
        let outcome = tokio::select! {
            _ = token.cancelled() => return Err(EastmoneyIpv4Error::Cancelled),
            result = send(*address) => result,
        };
        match outcome {
            Ok(value) => return Ok((value, attempted)),
            Err(error) => failures.push(format!("{}: {}", address, error)),
        }
    }

    Err(EastmoneyIpv4Error::RequestFailed(format!(
        "所有 IPv4 节点尝试均失败（尝试 {}/{}）：{}",
        attempted.len(),
        candidates.len(),
        failures.join("；"),
    )))
}

/// Parse `"Name: value"` lines into typed headers.
pub fn parse_headers(
    headers: &[String],
) -> Result<Vec<(reqwest::header::HeaderName, reqwest::header::HeaderValue)>, EastmoneyIpv4Error> {
    let mut parsed = Vec::with_capacity(headers.len());
    for line in headers {
        let (name, value) = line
            .split_once(':')
            .ok_or_else(|| EastmoneyIpv4Error::InvalidHeader(line.clone()))?;
        let name = reqwest::header::HeaderName::from_bytes(name.trim().as_bytes())
            .map_err(|_| EastmoneyIpv4Error::InvalidHeader(line.clone()))?;
        let value = reqwest::header::HeaderValue::from_str(value.trim())
            .map_err(|_| EastmoneyIpv4Error::InvalidHeader(line.clone()))?;
        parsed.push((name, value));
    }
    Ok(parsed)
}

/// In-flight cancellation tokens keyed by request id, mirroring the
/// `tauri-plugin-http` resource pattern so `AbortSignal` survives the native hop.
#[derive(Default)]
pub struct EastmoneyIpv4Registry {
    tokens: Mutex<HashMap<String, CancellationToken>>,
}

impl EastmoneyIpv4Registry {
    pub fn insert(&self, id: String, token: CancellationToken) {
        if let Ok(mut tokens) = self.tokens.lock() {
            tokens.insert(id, token);
        }
    }

    pub fn cancel(&self, id: &str) {
        if let Ok(tokens) = self.tokens.lock() {
            if let Some(token) = tokens.get(id) {
                token.cancel();
            }
        }
    }

    pub fn remove(&self, id: &str) {
        if let Ok(mut tokens) = self.tokens.lock() {
            tokens.remove(id);
        }
    }
}

fn build_pinned_client(
    host: &str,
    address: SocketAddr,
) -> Result<reqwest::Client, EastmoneyIpv4Error> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_millis(IPV4_ATTEMPT_TIMEOUT_MS))
        .resolve_to_addrs(host, &[address])
        .use_rustls_tls()
        .build()
        .map_err(|error| EastmoneyIpv4Error::RequestFailed(error_chain_message(&error)))
}

/// Reuses the reqwest connection pool for each allowed host while its resolved
/// IPv4 set remains unchanged. A DNS change replaces that host's client; active
/// requests keep their own Arc until completion.
#[derive(Default)]
pub struct EastmoneyIpv4ClientPool {
    clients: Mutex<HashMap<String, (Vec<SocketAddr>, HashMap<SocketAddr, Arc<reqwest::Client>>)>>,
}

impl EastmoneyIpv4ClientPool {
    fn client_for(
        &self,
        host: &str,
        resolved: &[SocketAddr],
        address: SocketAddr,
    ) -> Result<Arc<reqwest::Client>, EastmoneyIpv4Error> {
        if !address.is_ipv4() || !resolved.contains(&address) {
            return Err(EastmoneyIpv4Error::NoIpv4Address(host.to_string()));
        }

        let mut clients = self.clients.lock().map_err(|_| {
            EastmoneyIpv4Error::RequestFailed("原生 HTTP 客户端池锁已损坏".to_string())
        })?;

        if let Some((known_addresses, address_clients)) = clients.get(host) {
            if known_addresses == resolved {
                if let Some(client) = address_clients.get(&address) {
                    return Ok(Arc::clone(client));
                }
            }
        }

        // Pin each client to one address so a failed first edge cannot hide
        // a healthy later edge behind the same resolver list.
        let client = Arc::new(build_pinned_client(host, address)?);

        let entry = clients
            .entry(host.to_string())
            .or_insert_with(|| (resolved.to_vec(), HashMap::new()));
        if entry.0 != resolved {
            // DNS changed: discard cached clients for this host. Active requests
            // retain their Arc and finish without being affected.
            entry.0 = resolved.to_vec();
            entry.1.clear();
        }
        entry.1.insert(address, Arc::clone(&client));
        Ok(client)
    }
}

/// Monotonic request ids: unique per in-flight request, so the cancel command
/// can only target the exact handle the caller received.
/// Perform one Eastmoney request over IPv4 with the original hostname intact.
pub async fn request_over_ipv4(
    request: EastmoneyIpv4Request,
    token: CancellationToken,
    client_pool: &EastmoneyIpv4ClientPool,
) -> Result<EastmoneyIpv4Response, EastmoneyIpv4Error> {
    let url = reqwest::Url::parse(&request.url)
        .map_err(|_| EastmoneyIpv4Error::InvalidUrl(request.url.clone()))?;
    let host = assert_allowed_host(&url)?;
    let resolved = resolve_ipv4(&host)?;
    let candidates = bounded_ipv4_attempts(&resolved);
    if candidates.is_empty() {
        return Err(EastmoneyIpv4Error::NoIpv4Address(host));
    }
    let headers: reqwest::header::HeaderMap =
        parse_headers(&request.headers)?.into_iter().collect();

    // Windows curl.exe is the only transport currently proven against the
    // exact SZSE IPv4 endpoint. Keep this branch host-scoped; Eastmoney and
    // non-Windows targets retain the established reqwest implementation.
    #[cfg(windows)]
    if crate::szse_curl::uses_curl_for_host(&host) {
        let (mut response, attempted) = crate::szse_curl::request_over_ipv4(
            &request.url,
            &host,
            &request.headers,
            &resolved,
            &token,
        )
        .await
        .map_err(EastmoneyIpv4Error::RequestFailed)?;
        if token.is_cancelled() {
            return Err(EastmoneyIpv4Error::Cancelled);
        }
        response.resolved_ipv4 = attempted
            .iter()
            .map(|address| address.to_string())
            .collect();
        return Ok(response);
    }

    // Each reqwest client is pinned to one resolved address, so a failed
    // first edge cannot hide another working edge. GET is idempotent and safe
    // to retry; the helper enforces cancellation and a maximum of three tries.
    let pool = client_pool;
    let host_for_attempts = host.clone();
    let resolved_for_attempts = resolved.clone();
    let url_for_attempts = url.clone();
    let headers_for_attempts = headers.clone();
    let (response, attempted) = send_with_ipv4_fallback(&resolved, &token, |address| {
        let host = host_for_attempts.clone();
        let resolved = resolved_for_attempts.clone();
        let url = url_for_attempts.clone();
        let headers = headers_for_attempts.clone();
        async move {
            let client = pool
                .client_for(&host, &resolved, address)
                .map_err(|error| error.to_string())?;
            match tokio::time::timeout(
                Duration::from_millis(IPV4_ATTEMPT_TIMEOUT_MS),
                client.get(url).headers(headers).send(),
            )
            .await
            {
                Ok(result) => result.map_err(|error| error_chain_message(&error)),
                Err(_) => Err(format!(
                    "单个 IPv4 节点发送超时（{} ms）",
                    IPV4_ATTEMPT_TIMEOUT_MS,
                )),
            }
        }
    })
    .await?;
    if token.is_cancelled() {
        return Err(EastmoneyIpv4Error::Cancelled);
    }

    let status = response.status().as_u16();
    let mut header_lines = Vec::new();
    for (name, value) in response.headers() {
        let text = value
            .to_str()
            .map_err(|_| EastmoneyIpv4Error::RequestFailed("响应头包含非可见字符".to_string()))?;
        header_lines.push(format!("{name}: {text}"));
    }
    let body = tokio::select! {
        _ = token.cancelled() => return Err(EastmoneyIpv4Error::Cancelled),
        result = response.text() => result
            .map_err(|error| EastmoneyIpv4Error::RequestFailed(format!("读取响应体失败：{error}")))?,
    };
    if token.is_cancelled() {
        return Err(EastmoneyIpv4Error::Cancelled);
    }

    Ok(EastmoneyIpv4Response {
        status,
        headers: header_lines,
        body,
        request_id: String::new(),
        resolved_ipv4: attempted.iter().map(|addr| addr.to_string()).collect(),
    })
}

/// Tauri command: request an explicitly allowed market-data URL over IPv4,
/// preserving the original hostname for SNI and certificate verification.
#[tauri::command]
pub async fn eastmoney_ipv4_fetch(
    request: EastmoneyIpv4Request,
    registry: State<'_, EastmoneyIpv4Registry>,
    client_pool: State<'_, EastmoneyIpv4ClientPool>,
) -> Result<EastmoneyIpv4Response, String> {
    reqwest::Url::parse(&request.url)
        .map_err(|_| EastmoneyIpv4Error::InvalidUrl(request.url.clone()).to_string())?;
    // The caller owns the id, so the cancel command can target this exact
    // request from the moment the command is dispatched, not after it returns.
    let id = request.request_id.clone();
    if id.is_empty() {
        return Err(EastmoneyIpv4Error::InvalidRequestId.to_string());
    }
    let token = CancellationToken::new();
    registry.insert(id.clone(), token.clone());

    // Always release the cancellation handle, including DNS, connect, HTTP-body,
    // and cancellation failures. Otherwise repeated failed scans leak registry entries.
    let result = request_over_ipv4(request, token.clone(), &client_pool).await;
    registry.remove(&id);
    let mut response = result.map_err(|error| error.to_string())?;
    response.request_id = id;
    Ok(response)
}

/// Tauri command: cancel the in-flight request identified by `request_id`.
#[tauri::command]
pub fn eastmoney_ipv4_cancel(
    registry: State<'_, EastmoneyIpv4Registry>,
    request_id: String,
) -> Result<(), String> {
    registry.cancel(&request_id);
    registry.remove(&request_id);
    Ok(())
}

#[cfg(test)]
#[path = "eastmoney_ipv4_retry_tests.rs"]
mod retry_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn url(input: &str) -> reqwest::Url {
        reqwest::Url::parse(input).expect("valid url")
    }

    #[test]
    fn rejects_non_https_and_nonstandard_ports() {
        for bad in [
            "http://push2.eastmoney.com/api/qt/stock/get",
            "https://push2.eastmoney.com:8443/api/qt/stock/get",
        ] {
            assert!(
                matches!(
                    assert_allowed_host(&url(bad)),
                    Err(EastmoneyIpv4Error::InvalidUrl(_))
                ),
                "unsupported transport must be rejected: {bad}"
            );
        }
    }

    #[test]
    fn accepts_the_two_existing_eastmoney_hosts() {
        assert_eq!(
            assert_allowed_host(&url("https://push2.eastmoney.com/api/qt/stock/get?x=1"))
                .expect("push2 allowed"),
            "push2.eastmoney.com"
        );
        assert_eq!(
            assert_allowed_host(&url(
                "https://push2his.eastmoney.com/api/qt/stock/kline/get"
            ))
            .expect("push2his allowed"),
            "push2his.eastmoney.com"
        );
    }

    #[test]
    fn accepts_only_the_existing_eastmoney_quote_batch_and_kline_paths() {
        for (raw, expected_host) in [
            (
                "https://push2.eastmoney.com/api/qt/stock/get?x=1",
                "push2.eastmoney.com",
            ),
            (
                "https://push2.eastmoney.com/api/qt/ulist.np/get?x=1",
                "push2.eastmoney.com",
            ),
            (
                "https://push2his.eastmoney.com/api/qt/stock/kline/get?x=1",
                "push2his.eastmoney.com",
            ),
        ] {
            assert_eq!(
                assert_allowed_host(&url(raw)).expect("production endpoint path is allowed"),
                expected_host
            );
        }
    }

    #[test]
    fn rejects_unapproved_paths_on_eastmoney_hosts() {
        for raw in [
            "https://push2.eastmoney.com/",
            "https://push2.eastmoney.com/api/qt/other/get",
            "https://push2his.eastmoney.com/api/qt/other/get",
        ] {
            assert!(
                matches!(
                    assert_allowed_host(&url(raw)),
                    Err(EastmoneyIpv4Error::InvalidUrl(_))
                ),
                "unapproved endpoint path must be rejected: {raw}"
            );
        }
    }

    #[test]
    fn accepts_the_existing_szse_official_report_endpoint() {
        assert_eq!(
            assert_allowed_host(&url(
                "https://fund.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1000_lf"
            ))
            .expect("SZSE official report endpoint allowed"),
            "fund.szse.cn"
        );
    }

    #[test]
    fn accepts_the_www_szse_official_stock_report_endpoint() {
        assert_eq!(
            assert_allowed_host(&url(
                "https://www.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1110&TABKEY=tab1&PAGENO=1"
            ))
            .expect("SZSE www official stock report endpoint allowed"),
            "www.szse.cn"
        );
        assert!(
            matches!(
                assert_allowed_host(&url("https://www.szse.cn/other/path")),
                Err(EastmoneyIpv4Error::InvalidUrl(_))
            ),
            "unapproved www.szse.cn path must be rejected"
        );
    }

    #[test]
    fn restricts_szse_to_the_official_etf_report_path() {
        for bad in [
            "https://fund.szse.cn/",
            "https://fund.szse.cn/api/report/Other/data",
            "https://fund.szse.cn/api/report/ShowReport/other",
        ] {
            assert!(
                matches!(
                    assert_allowed_host(&url(bad)),
                    Err(EastmoneyIpv4Error::InvalidUrl(_))
                ),
                "unapproved SZSE path must be rejected: {bad}"
            );
        }
    }

    #[test]
    fn rejects_hosts_outside_the_eastmoney_allowlist() {
        for bad in [
            "https://example.com/",
            "https://query.sse.com.cn/commonSoaQuery.do",
            "https://push2.eastmoney.com.evil.com/",
        ] {
            let error = assert_allowed_host(&url(bad)).expect_err("must reject");
            assert!(matches!(error, EastmoneyIpv4Error::HostNotAllowed(_)));
        }
    }

    #[test]
    fn parses_header_lines_and_rejects_malformed_ones() {
        let parsed = parse_headers(&["Referer: https://quote.eastmoney.com/".to_string()])
            .expect("headers parse");
        assert_eq!(parsed.len(), 1);
        assert!(parse_headers(&["broken-line".to_string()]).is_err());
    }

    #[test]
    fn reuses_client_for_the_same_host_and_ipv4_set_and_rebuilds_after_dns_change() {
        let pool = EastmoneyIpv4ClientPool::default();
        let first_address: SocketAddr = "127.0.0.1:443".parse().expect("valid IPv4 socket");
        let changed_address: SocketAddr = "127.0.0.2:443".parse().expect("valid IPv4 socket");

        let initial_addresses = [first_address, changed_address];
        let first = pool
            .client_for("push2.eastmoney.com", &initial_addresses, first_address)
            .expect("first client");
        let reused = pool
            .client_for("push2.eastmoney.com", &initial_addresses, first_address)
            .expect("reused client");
        assert!(Arc::ptr_eq(&first, &reused));

        let second = pool
            .client_for("push2.eastmoney.com", &initial_addresses, changed_address)
            .expect("client pinned to the second address");
        assert!(!Arc::ptr_eq(&first, &second));

        let refreshed_addresses = [changed_address];
        let refreshed = pool
            .client_for("push2.eastmoney.com", &refreshed_addresses, changed_address)
            .expect("client after DNS change");
        assert!(!Arc::ptr_eq(&second, &refreshed));
        let refreshed_again = pool
            .client_for("push2.eastmoney.com", &refreshed_addresses, changed_address)
            .expect("reused client after DNS change");
        assert!(Arc::ptr_eq(&refreshed, &refreshed_again));
    }

    #[test]
    fn registry_cancels_only_the_request_it_was_given() {
        let registry = EastmoneyIpv4Registry::default();
        let first = CancellationToken::new();
        let second = CancellationToken::new();
        registry.insert("1".to_string(), first.clone());
        registry.insert("2".to_string(), second.clone());

        registry.cancel("1");

        assert!(first.is_cancelled());
        assert!(!second.is_cancelled());
        registry.remove("1");
    }
}
