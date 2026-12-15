use crate::szse_curl::uses_curl_for_host;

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
