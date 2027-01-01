mod baostock;
mod eastmoney_ipv4;
#[cfg(windows)]
mod szse_curl;

#[cfg(all(test, windows))]
#[path = "windows_market_transport_tests.rs"]
mod windows_market_transport_tests;

/// Windows WebView2 data directory holding IndexedDB, localStorage, caches and
/// history. Kept on the D drive so ledger data survives C-drive cleanup.
#[cfg(any(windows, test))]
const WINDOWS_WEBVIEW_DATA_DIR: &str =
    r"D:\fund-boll-ledger-data\app-data\com.just2512.fundbollledger";

#[cfg(any(windows, test))]
fn windows_webview_data_dir() -> std::path::PathBuf {
    std::path::PathBuf::from(WINDOWS_WEBVIEW_DATA_DIR)
}

/// On Windows `tauri.windows.conf.json` sets the main window `create` to
/// `false`, and the main window is rebuilt here so its WebView2 data directory
/// can be pointed at the absolute D-drive path. `tauri.conf.json`'s relative
/// `data_directory` cannot express an absolute path.
#[cfg(windows)]
fn create_windows_main_window<R: tauri::Runtime>(
    app: &tauri::App<R>,
) -> Result<(), Box<dyn std::error::Error>> {
    let main_window = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .cloned()
        .ok_or("main window config not found; cannot create Windows main window")?;
    tauri::WebviewWindowBuilder::from_config(app.handle(), &main_window)?
        .data_directory(windows_webview_data_dir())
        .build()?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .manage(eastmoney_ipv4::EastmoneyIpv4Registry::default())
        .manage(eastmoney_ipv4::EastmoneyIpv4ClientPool::default())
        .manage(baostock::BaoStockRequestRegistry::default())
        .setup(|app| {
            #[cfg(windows)]
            create_windows_main_window(app)?;
            #[cfg(not(windows))]
            let _ = app;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            eastmoney_ipv4::eastmoney_ipv4_fetch,
            eastmoney_ipv4::eastmoney_ipv4_cancel,
            baostock::fetch_baostock_etf_daily_history,
            baostock::cancel_baostock_request,
        ])
        .run(tauri::generate_context!())
        .expect("基金阶梯账本启动失败");
}

#[cfg(test)]
mod windows_data_directory_tests {
    use super::*;
    use std::path::Component;

    #[test]
    fn windows_webview_data_dir_is_absolute_d_drive_path() {
        let dir = windows_webview_data_dir();
        let text = dir.to_string_lossy().to_ascii_lowercase();
        assert!(text.starts_with(r"d:\fund-boll-ledger-data\app-data\"));
        assert!(text.ends_with(r"\com.just2512.fundbollledger"));
        assert!(!text.contains("c:"));
        assert!(!dir
            .components()
            .any(|component| matches!(component, Component::ParentDir)));
        #[cfg(windows)]
        assert!(dir.is_absolute());
    }

    #[test]
    fn windows_config_disables_auto_create_and_preserves_main_window_fields() {
        let base: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("base config JSON");
        let windows: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.windows.conf.json"))
                .expect("windows config JSON");
        let base_window = &base["app"]["windows"][0];
        let windows_window = &windows["app"]["windows"][0];
        assert_eq!(windows_window["label"], "main");
        assert_eq!(windows_window["create"], serde_json::Value::Bool(false));
        for (key, value) in base_window.as_object().expect("base window object") {
            assert_eq!(&windows_window[key], value, "window field {key} mismatch");
        }
    }
}
