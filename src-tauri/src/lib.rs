mod eastmoney_ipv4;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .manage(eastmoney_ipv4::EastmoneyIpv4Registry::default())
        .manage(eastmoney_ipv4::EastmoneyIpv4ClientPool::default())
        .invoke_handler(tauri::generate_handler![
            eastmoney_ipv4::eastmoney_ipv4_fetch,
            eastmoney_ipv4::eastmoney_ipv4_cancel,
        ])
        .run(tauri::generate_context!())
        .expect("基金阶梯账本启动失败");
}
