use super::{
    bounded_ipv4_attempts, error_chain_message, request_over_ipv4, send_with_ipv4_fallback,
    EastmoneyIpv4ClientPool, EastmoneyIpv4Request,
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
    assert_eq!(
        *attempts.lock().expect("attempt mutex"),
        vec![first, second]
    );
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

    let error = result
        .expect_err("every attempted endpoint fails")
        .to_string();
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
fn windows_curl_uses_only_the_explicit_market_hosts() {
    assert!(crate::windows_curl::uses_curl_for_host("fund.szse.cn"));
    assert!(crate::windows_curl::uses_curl_for_host("push2.eastmoney.com"));
    assert!(crate::windows_curl::uses_curl_for_host("push2his.eastmoney.com"));
    assert!(!crate::windows_curl::uses_curl_for_host("fund.szse.cn.evil.example"));
    assert!(!crate::windows_curl::uses_curl_for_host("example.com"));
}

/// Run on the target Windows machine after the app is closed:
/// `cargo test --manifest-path src-tauri/Cargo.toml --lib live_eastmoney_windows_curl -- --ignored --nocapture`
#[cfg(windows)]
#[test]
#[ignore = "requires live Eastmoney access; run explicitly on the target Windows machine"]
fn live_eastmoney_windows_curl_returns_quotes_and_inclusive_overlap_bars() {
    use serde_json::Value;

    let pool = EastmoneyIpv4ClientPool::default();
    let token = CancellationToken::new();

    let requests = [
        (
            "quote",
            "https://push2.eastmoney.com/api/qt/stock/get?secid=1.510300&fields=f57%2Cf58%2Cf86",
        ),
        (
            "batch_quote",
            "https://push2.eastmoney.com/api/qt/ulist.np/get?secids=1.510300&fields=f12%2Cf13%2Cf14%2Cf124&fltt=2&invt=2&ut=bd1d9ddb04089700cf9c27f6f7426281",
        ),
    ];

    for (kind, url) in requests {
        let started = std::time::Instant::now();
        let response = tauri::async_runtime::block_on(request_over_ipv4(
            EastmoneyIpv4Request {
                url: url.to_string(),
                headers: Vec::new(),
                request_id: format!("live-eastmoney-{kind}"),
            },
            token.clone(),
            &pool,
        ))
        .unwrap_or_else(|error| panic!("{kind} Windows curl request failed: {error}"));

        assert_eq!(response.status, 200, "{kind}: {}", response.body);
        let payload: Value = serde_json::from_str(&response.body)
            .unwrap_or_else(|error| panic!("{kind} returned invalid JSON: {error}"));

        match kind {
            "quote" => assert_eq!(
                payload["data"]["f57"].as_str(),
                Some("510300"),
                "quote response must identify the requested ETF"
            ),
            "batch_quote" => {
                let rows = payload["data"]["diff"]
                    .as_array()
                    .expect("batch quote response must contain data.diff");
                assert!(rows.iter().any(|row| row["f12"].as_str() == Some("510300")));
            }
            _ => unreachable!(),
        }

        println!(
            "provider=Eastmoney transport=WindowsCurl endpoint={kind} httpStatus={} elapsedMs={} resolvedIpv4={:?}",
            response.status,
            started.elapsed().as_millis(),
            response.resolved_ipv4,
        );
    }

    // These two tail dates and beg values are from the latest main-profile
    // runtime evidence. Each response must include the existing cached tail.
    for (code, beg, expected_tail) in [
        ("510100", "20261213", "2026-12-14"),
        ("510020", "20261210", "2026-12-11"),
    ] {
        let url = format!(
            "https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=1.{code}&fields1=f1%2Cf2%2Cf3%2Cf4%2Cf5%2Cf6&fields2=f51%2Cf52%2Cf53%2Cf54%2Cf55%2Cf56%2Cf57%2Cf58%2Cf59%2Cf60%2Cf61&ut=fa5fd1943c7b386f172d6893dbbd1d0c&klt=101&fqt=0&beg={beg}&end=20500101&lmt=1000"
        );
        let started = std::time::Instant::now();
        let response = tauri::async_runtime::block_on(request_over_ipv4(
            EastmoneyIpv4Request {
                url,
                headers: Vec::new(),
                request_id: format!("live-eastmoney-kline-{code}"),
            },
            token.clone(),
            &pool,
        ))
        .unwrap_or_else(|error| panic!("{code} incremental Windows curl request failed: {error}"));

        assert_eq!(
            response.status,
            200,
            "{code} incremental response: {}",
            response.body
        );
        let payload: Value = serde_json::from_str(&response.body)
            .unwrap_or_else(|error| panic!("{code} returned invalid JSON: {error}"));
        assert_eq!(payload["data"]["code"].as_str(), Some(code));
        let bars = payload["data"]["klines"]
            .as_array()
            .expect("K-line response must include data.klines");
        assert!(
            bars.iter().any(|bar| {
                bar.as_str()
                    .map(|value| value.starts_with(expected_tail))
                    .unwrap_or(false)
            }),
            "{code} response did not contain cached tail {expected_tail}; beg={beg}, resolvedIpv4={:?}, body={}",
            response.resolved_ipv4,
            response.body
        );

        println!(
            "provider=Eastmoney transport=WindowsCurl endpoint=kline code={code} beg={beg} requiredTail={expected_tail} responseBars={} httpStatus={} elapsedMs={} resolvedIpv4={:?}",
            bars.len(),
            response.status,
            started.elapsed().as_millis(),
            response.resolved_ipv4,
        );
    }
}

/// Run from the repository root on Windows:
/// `cargo test --manifest-path src-tauri/Cargo.toml --lib live_szse_curl_returns_official_page_one_over_pinned_ipv4 -- --ignored --nocapture`
#[cfg(windows)]
#[test]
#[ignore = "requires live SZSE access; run explicitly on the target Windows machine"]
fn live_szse_curl_returns_official_page_one_over_pinned_ipv4() {
    let request = EastmoneyIpv4Request {
        url: "https://fund.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1000_lf&TABKEY=tab1&selectJjlb=ETF&PAGENO=1".to_string(),
        headers: vec!["Referer: https://fund.szse.cn/marketdata/etf/".to_string()],
        request_id: "live-szse-http1-page-one".to_string(),
    };
    let pool = EastmoneyIpv4ClientPool::default();
    let started = std::time::Instant::now();
    let response =
        tauri::async_runtime::block_on(request_over_ipv4(request, CancellationToken::new(), &pool))
            .expect("SZSE pinned IPv4 + Windows curl.exe request must succeed");

    assert_eq!(
        response.status,
        200,
        "body prefix: {}",
        response.body.chars().take(300).collect::<String>()
    );
    let payload: serde_json::Value =
        serde_json::from_str(&response.body).expect("SZSE page 1 must return JSON");
    let page = payload
        .as_array()
        .and_then(|rows| rows.first())
        .unwrap_or(&payload);
    let metadata = page
        .get("metadata")
        .expect("SZSE page 1 must contain metadata");
    let record_count = metadata
        .get("recordcount")
        .and_then(serde_json::Value::as_u64)
        .or_else(|| {
            metadata
                .get("recordcount")
                .and_then(serde_json::Value::as_str)
                .and_then(|value| value.parse::<u64>().ok())
        })
        .expect("SZSE page 1 must contain a valid recordcount");
    let rows = page
        .get("data")
        .and_then(serde_json::Value::as_array)
        .expect("SZSE page 1 must contain a data array");
    assert!(!rows.is_empty(), "SZSE page 1 returned no ETF rows");
    assert!(
        record_count >= rows.len() as u64,
        "recordcount cannot be smaller than page rows"
    );

    println!(
        "provider=SZSE transport=WindowsCurl endpoint=1000_lf page=1 httpStatus={} responseRows={} recordCount={} elapsedMs={} resolvedIpv4={:?}",
        response.status,
        rows.len(),
        record_count,
        started.elapsed().as_millis(),
        response.resolved_ipv4,
    );

    // Re-run the proven transport adapter against the exact IPv4 that failed
    // with reqwest. The normal production route above continues to use live DNS.
    let failed_address: std::net::SocketAddr = "113.108.107.138:443"
        .parse()
        .expect("valid diagnostic IPv4");
    let pinned_started = std::time::Instant::now();
    let (pinned_response, attempted) = tauri::async_runtime::block_on(
        crate::windows_curl::request_over_ipv4(
            "https://fund.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1000_lf&TABKEY=tab1&selectJjlb=ETF&PAGENO=1",
            "fund.szse.cn",
            &["Referer: https://fund.szse.cn/marketdata/etf/".to_string()],
            &[failed_address],
            &CancellationToken::new(),
        ),
    )
    .expect("production SZSE curl adapter must succeed on the previously failing IPv4");

    assert_eq!(attempted, vec![failed_address]);
    assert_eq!(pinned_response.status, 200);
    let pinned_payload: serde_json::Value =
        serde_json::from_str(&pinned_response.body).expect("pinned SZSE page 1 must return JSON");
    let pinned_page = pinned_payload
        .as_array()
        .and_then(|page_rows| page_rows.first())
        .unwrap_or(&pinned_payload);
    let pinned_metadata = pinned_page
        .get("metadata")
        .expect("pinned SZSE page 1 must contain metadata");
    let pinned_record_count = pinned_metadata
        .get("recordcount")
        .and_then(serde_json::Value::as_u64)
        .or_else(|| {
            pinned_metadata
                .get("recordcount")
                .and_then(serde_json::Value::as_str)
                .and_then(|value| value.parse::<u64>().ok())
        })
        .expect("pinned SZSE page 1 must contain a valid recordcount");
    let pinned_rows = pinned_page
        .get("data")
        .and_then(serde_json::Value::as_array)
        .expect("pinned SZSE page 1 must contain a data array");
    assert!(!pinned_rows.is_empty());
    assert!(pinned_record_count >= pinned_rows.len() as u64);

    println!(
        "provider=SZSE transport=WindowsCurl endpoint=1000_lf page=1 diagnosticPinnedIpv4={} httpStatus={} responseRows={} recordCount={} elapsedMs={}",
        failed_address,
        pinned_response.status,
        pinned_rows.len(),
        pinned_record_count,
        pinned_started.elapsed().as_millis(),
    );
}
