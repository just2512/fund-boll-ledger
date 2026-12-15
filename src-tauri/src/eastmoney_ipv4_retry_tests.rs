use super::{
    bounded_ipv4_attempts, error_chain_message, request_over_ipv4, send_with_ipv4_fallback,
    tls_backend_for_host, EastmoneyIpv4ClientPool, EastmoneyIpv4Request, Ipv4TlsBackend,
};
use std::error::Error;
use std::fmt::{Display, Formatter};
use std::future::Future;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Wake, Waker};
use tokio_util::sync::CancellationToken;

struct NoopWake;
impl Wake for NoopWake {
    fn wake(self: Arc<Self>) {}
}

fn block_on<F: Future>(future: F) -> F::Output {
    let waker = Waker::from(Arc::new(NoopWake));
    let mut context = Context::from_waker(&waker);
    let mut future = Box::pin(future);
    loop {
        match Pin::as_mut(&mut future).poll(&mut context) {
            Poll::Ready(value) => return value,
            Poll::Pending => std::thread::yield_now(),
        }
    }
}

fn ipv4(value: &str) -> SocketAddr {
    value.parse().expect("valid IPv4 socket address")
}

#[test]
fn retry_plan_preserves_dns_order_deduplicates_filters_ipv6_and_caps_at_three() {
    let addresses = [
        "[2001:db8::1]:443".parse().expect("valid IPv6 socket"),
        ipv4("203.0.113.9:443"),
        ipv4("203.0.113.7:443"),
        ipv4("203.0.113.9:443"),
        ipv4("203.0.113.5:443"),
        ipv4("203.0.113.3:443"),
    ];

    assert_eq!(
        bounded_ipv4_attempts(&addresses),
        vec![
            ipv4("203.0.113.9:443"),
            ipv4("203.0.113.7:443"),
            ipv4("203.0.113.5:443"),
        ],
    );
}

#[test]
fn request_fallback_really_switches_to_the_next_ipv4_after_first_send_fails() {
    let first = ipv4("203.0.113.9:443");
    let second = ipv4("203.0.113.7:443");
    let third = ipv4("203.0.113.5:443");
    let attempts = Arc::new(Mutex::new(Vec::new()));
    let observed = Arc::clone(&attempts);

    let result = block_on(send_with_ipv4_fallback(
        &[first, second, third],
        &CancellationToken::new(),
        move |address| {
            let observed = Arc::clone(&observed);
            async move {
                observed.lock().expect("attempt mutex").push(address);
                if address == first {
                    Err("first edge: connection refused -> socket closed".to_string())
                } else if address == second {
                    Ok("HTTP 200 from second edge")
                } else {
                    Ok("unexpected third edge")
                }
            }
        },
    ))
    .expect("second endpoint must succeed");

    assert_eq!(result.0, "HTTP 200 from second edge");
    assert_eq!(result.1, vec![first, second]);
    assert_eq!(*attempts.lock().expect("attempt mutex"), vec![first, second]);
    assert!(!result.1.contains(&third));
}

#[test]
fn all_failures_are_bounded_to_three_and_report_each_endpoint() {
    let addresses = [
        ipv4("203.0.113.9:443"),
        ipv4("203.0.113.7:443"),
        ipv4("203.0.113.5:443"),
        ipv4("203.0.113.3:443"),
    ];
    let attempts = Arc::new(Mutex::new(Vec::new()));
    let observed = Arc::clone(&attempts);

    let result = block_on(send_with_ipv4_fallback(
        &addresses,
        &CancellationToken::new(),
        move |address| {
            let observed = Arc::clone(&observed);
            async move {
                observed.lock().expect("attempt mutex").push(address);
                Err::<(), String>(format!("{address}: simulated transport failure"))
            }
        },
    ));

    let error = result.expect_err("every attempted endpoint fails").to_string();
    let attempted = attempts.lock().expect("attempt mutex").clone();
    assert_eq!(attempted.len(), 3);
    assert!(error.contains("尝试 3/3"));
    for address in attempted {
        assert!(error.contains(&address.to_string()));
    }
    assert!(!error.contains("203.0.113.3:443"));
}

#[test]
fn cancellation_prevents_any_ipv4_attempt() {
    let token = CancellationToken::new();
    token.cancel();
    let attempts = Arc::new(Mutex::new(Vec::new()));
    let observed = Arc::clone(&attempts);

    let result = block_on(send_with_ipv4_fallback(
        &[ipv4("203.0.113.9:443")],
        &token,
        move |address| {
            let observed = Arc::clone(&observed);
            async move {
                observed.lock().expect("attempt mutex").push(address);
                Ok("unexpected response")
            }
        },
    ));

    assert!(matches!(result, Err(super::EastmoneyIpv4Error::Cancelled)));
    assert!(attempts.lock().expect("attempt mutex").is_empty());
}

#[derive(Debug)]
struct RootCause;

impl Display for RootCause {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("socket closed by peer")
    }
}

impl Error for RootCause {}

#[derive(Debug)]
struct RequestCause(RootCause);

impl Display for RequestCause {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("request send failed")
    }
}

impl Error for RequestCause {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        Some(&self.0)
    }
}

#[test]
fn error_message_keeps_the_underlying_source_chain() {
    let error = RequestCause(RootCause);
    assert_eq!(
        error_chain_message(&error),
        "request send failed -> socket closed by peer",
    );
}


#[cfg(windows)]
#[test]
fn only_szse_uses_the_windows_system_tls_backend() {
    assert_eq!(tls_backend_for_host("fund.szse.cn"), Ipv4TlsBackend::SchannelHttp1Only);
    assert_eq!(tls_backend_for_host("push2.eastmoney.com"), Ipv4TlsBackend::Rustls);
    assert_eq!(tls_backend_for_host("push2his.eastmoney.com"), Ipv4TlsBackend::Rustls);
}

#[cfg(not(windows))]
#[test]
fn non_windows_targets_keep_rustls_for_every_approved_host() {
    assert_eq!(tls_backend_for_host("fund.szse.cn"), Ipv4TlsBackend::Rustls);
    assert_eq!(tls_backend_for_host("push2.eastmoney.com"), Ipv4TlsBackend::Rustls);
    assert_eq!(tls_backend_for_host("push2his.eastmoney.com"), Ipv4TlsBackend::Rustls);
}


/// Run from the repository root on Windows:
/// `cargo test --manifest-path src-tauri/Cargo.toml --lib live_szse_http1_returns_official_page_one_over_pinned_ipv4 -- --ignored --nocapture`
#[cfg(windows)]
#[test]
#[ignore = "requires live SZSE access; run explicitly on the target Windows machine"]
fn live_szse_http1_returns_official_page_one_over_pinned_ipv4() {
    let request = EastmoneyIpv4Request {
        url: "https://fund.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1000_lf&TABKEY=tab1&selectJjlb=ETF&PAGENO=1".to_string(),
        headers: vec!["Referer: https://fund.szse.cn/marketdata/etf/".to_string()],
        request_id: "live-szse-http1-page-one".to_string(),
    };
    let pool = EastmoneyIpv4ClientPool::default();
    let started = std::time::Instant::now();
    let response = tauri::async_runtime::block_on(request_over_ipv4(
        request,
        CancellationToken::new(),
        &pool,
    )).expect("SZSE pinned IPv4 + Schannel HTTP/1.1 request must succeed");

    assert_eq!(response.status, 200, "body prefix: {}", response.body.chars().take(300).collect::<String>());
    let payload: serde_json::Value = serde_json::from_str(&response.body)
        .expect("SZSE page 1 must return JSON");
    let page = payload.as_array()
        .and_then(|rows| rows.first())
        .unwrap_or(&payload);
    let metadata = page.get("metadata").expect("SZSE page 1 must contain metadata");
    let record_count = metadata.get("recordcount")
        .and_then(serde_json::Value::as_u64)
        .or_else(|| metadata.get("recordcount")
            .and_then(serde_json::Value::as_str)
            .and_then(|value| value.parse::<u64>().ok()))
        .expect("SZSE page 1 must contain a valid recordcount");
    let rows = page.get("data").and_then(serde_json::Value::as_array)
        .expect("SZSE page 1 must contain a data array");
    assert!(!rows.is_empty(), "SZSE page 1 returned no ETF rows");
    assert!(record_count >= rows.len() as u64, "recordcount cannot be smaller than page rows");

    println!(
        "provider=SZSE endpoint=1000_lf page=1 httpStatus={} responseRows={} recordCount={} elapsedMs={} resolvedIpv4={:?}",
        response.status,
        rows.len(),
        record_count,
        started.elapsed().as_millis(),
        response.resolved_ipv4,
    );
}
