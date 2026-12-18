mod baostock;
mod eastmoney_ipv4;
#[cfg(windows)]
mod szse_curl;

#[cfg(all(test, windows))]
#[path = "windows_market_transport_tests.rs"]
mod windows_market_transport_tests;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .manage(eastmoney_ipv4::EastmoneyIpv4Registry::default())
        .manage(eastmoney_ipv4::EastmoneyIpv4ClientPool::default())
        .manage(baostock::BaoStockRequestRegistry::default())
        .invoke_handler(tauri::generate_handler![
            eastmoney_ipv4::eastmoney_ipv4_fetch,
            eastmoney_ipv4::eastmoney_ipv4_cancel,
            baostock::fetch_baostock_etf_daily_history,
            baostock::cancel_baostock_request,
        ])
        .run(tauri::generate_context!())
        .expect("基金阶梯账本启动失败");
}
