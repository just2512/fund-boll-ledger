use crate::eastmoney_ipv4::resolve_ipv4;
use crate::szse_curl::{request_over_ipv4, uses_curl_for_host};
use std::time::Instant;
use tokio_util::sync::CancellationToken;

#[test]
fn windows_curl_transport_covers_the_approved_eastmoney_endpoints() {
    assert!(uses_curl_for_host("push2.eastmoney.com"));
    assert!(uses_curl_for_host("push2his.eastmoney.com"));
}

#[test]
fn windows_curl_transport_keeps_exact_host_matching() {
    assert!(uses_curl_for_host("fund.szse.cn"));
    assert!(!uses_curl_for_host("push2.eastmoney.com.evil.example"));
    assert!(!uses_curl_for_host("push2his.eastmoney.com.evil.example"));
    assert!(!uses_curl_for_host("fund.szse.cn.evil.example"));
    assert!(!uses_curl_for_host("example.com"));
}

/// Run on the target Windows PC after closing the application:
/// cargo test --manifest-path src-tauri/Cargo.toml --lib live_eastmoney_curl_keeps_cached_tail_overlap -- --ignored --nocapture
///
/// This deliberately exercises the same pinned-IPv4 + system curl transport
/// that the Tauri command uses. It verifies both Eastmoney quote endpoints and
/// the exact incremental beg/tail pairs observed in the latest profile run.
#[test]
#[ignore = "requires live Eastmoney access; run explicitly on the target Windows machine"]
fn live_eastmoney_curl_keeps_cached_tail_overlap() {
    use serde_json::Value;

    let pool = crate::eastmoney_ipv4::EastmoneyIpv4ClientPool::default();

    let quote_requests: [(&str, &str, &str, fn(&Value) -> bool); 2] = [
        (
            "quote",
            "push2.eastmoney.com",
            "https://push2.eastmoney.com/api/qt/stock/get?secid=1.510300&fields=f57%2Cf58%2Cf86",
            |payload: &Value| payload["data"]["f57"].as_str() == Some("510300"),
        ),
        (
            "batch_quote",
            "push2.eastmoney.com",
            "https://push2.eastmoney.com/api/qt/ulist.np/get?secids=1.510300&fields=f12%2Cf13%2Cf14%2Cf124&fltt=2&invt=2&ut=bd1d9ddb04089700cf9c27f6f7426281",
            |payload: &Value| payload["data"]["diff"].as_array()
                .map(|rows| rows.iter().any(|row| row["f12"].as_str() == Some("510300")))
                .unwrap_or(false),
        ),
    ];

    for (kind, host, url, validates) in quote_requests {
        let addresses = resolve_ipv4(host).expect("Eastmoney quote host must resolve to IPv4");
        let started = Instant::now();
        let (response, attempted) = tauri::async_runtime::block_on(request_over_ipv4(
            url,
            host,
            &[],
            &addresses,
            &CancellationToken::new(),
        ))
        .unwrap_or_else(|error| panic!("{kind} Windows curl transport failed: {error}"));
        assert_eq!(response.status, 200, "{kind} response: {}", response.body);
        let payload: Value = serde_json::from_str(&response.body)
            .unwrap_or_else(|error| panic!("{kind} response JSON invalid: {error}"));
        assert!(
            validates(&payload),
            "{kind} did not return the requested 510300 row"
        );
        println!(
            "provider=Eastmoney transport=WindowsSystemCurl endpoint={kind} httpStatus={} elapsedMs={} ipv4Attempts={:?}",
            response.status,
            started.elapsed().as_millis(),
            attempted,
        );
    }

    for (code, beg, expected_tail) in [
        ("510100", "20261213", "2026-12-14"),
        ("510020", "20261210", "2026-12-11"),
    ] {
        let host = "push2his.eastmoney.com";
        let addresses = resolve_ipv4(host).expect("Eastmoney history host must resolve to IPv4");
        let url = format!(
            "https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=1.{code}&fields1=f1%2Cf2%2Cf3%2Cf4%2Cf5%2Cf6&fields2=f51%2Cf52%2Cf53%2Cf54%2Cf55%2Cf56%2Cf57%2Cf58%2Cf59%2Cf60%2Cf61&ut=fa5fd1943c7b386f172d6893dbbd1d0c&klt=101&fqt=0&beg={beg}&end=20500101&lmt=1000"
        );
        let started = Instant::now();
        let (response, attempted) = tauri::async_runtime::block_on(request_over_ipv4(
            &url,
            host,
            &[],
            &addresses,
            &CancellationToken::new(),
        ))
        .unwrap_or_else(|error| panic!("{code} incremental Windows curl request failed: {error}"));

        assert_eq!(
            response.status, 200,
            "{code} HTTP error with beg={beg}: {}",
            response.body
        );
        let payload: Value = serde_json::from_str(&response.body)
            .unwrap_or_else(|error| panic!("{code} response JSON invalid: {error}"));
        assert_eq!(payload["data"]["code"].as_str(), Some(code));
        let bars = payload["data"]["klines"]
            .as_array()
            .expect("Eastmoney K-line response must contain data.klines");
        assert!(
            bars.iter().any(|bar| {
                bar.as_str()
                    .map(|value| value.starts_with(expected_tail))
                    .unwrap_or(false)
            }),
            "{code}: missing cached tail {expected_tail}; beg={beg}; IPv4={attempted:?}; body={}",
            response.body
        );
        println!(
            "provider=Eastmoney transport=WindowsSystemCurl endpoint=kline code={code} beg={beg} cachedTail={expected_tail} bars={} httpStatus={} elapsedMs={} ipv4Attempts={:?}",
            bars.len(),
            response.status,
            started.elapsed().as_millis(),
            attempted,
        );
    }
}
