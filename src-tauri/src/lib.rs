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

/// CLI flag enabling an isolated, non-production WebView2 data directory.
#[cfg(any(windows, test))]
const ISOLATED_PROFILE_FLAG: &str = "--isolated-profile";

/// Only strict subdirectories of this root may be used for isolated profiles.
#[cfg(any(windows, test))]
const ISOLATED_PROFILE_ROOT: &str = r"D:\fund-boll-ledger-data\test-runs\fund-boll-ledger";

#[cfg(any(windows, test))]
const ISOLATED_PROFILE_ROOT_SEGMENTS: [&str; 3] =
    ["fund-boll-ledger-data", "test-runs", "fund-boll-ledger"];

#[cfg(any(windows, test))]
const PRODUCTION_DATA_DIR_SEGMENTS: [&str; 3] = [
    "fund-boll-ledger-data",
    "app-data",
    "com.just2512.fundbollledger",
];

#[cfg(any(windows, test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PathEntryKind {
    Missing,
    Directory,
    Symlink,
    ReparsePoint,
    OtherFile,
}

#[cfg(any(windows, test))]
#[derive(Debug, Clone, PartialEq, Eq)]
struct IsolatedProfilePath {
    path: std::path::PathBuf,
    /// Every prefix from the drive root down to the target, for component-wise
    /// symlink / reparse point checks.
    prefixes: Vec<std::path::PathBuf>,
}

#[cfg(any(windows, test))]
fn parse_isolated_profile_path(raw: &str) -> Result<IsolatedProfilePath, String> {
    if raw.is_empty() {
        return Err("--isolated-profile 路径不能为空".to_string());
    }
    if raw.trim().is_empty() {
        return Err("--isolated-profile 路径不能仅为空白".to_string());
    }
    if raw.trim() != raw {
        return Err("--isolated-profile 路径不得包含首尾空白".to_string());
    }
    if raw
        .chars()
        .any(|ch| ch == '\0' || (ch as u32) < 0x20 || ch == '\u{7f}')
    {
        return Err("--isolated-profile 路径不得包含 NUL 或控制字符".to_string());
    }
    if raw.starts_with(r"\\") || raw.starts_with("//") {
        return Err("--isolated-profile 路径不允许 UNC 或 \\\\?\\ 前缀".to_string());
    }
    if raw.starts_with('\\') || raw.starts_with('/') {
        return Err("--isolated-profile 路径必须是带盘符的绝对路径".to_string());
    }
    let bytes = raw.as_bytes();
    if bytes.len() < 3 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' {
        return Err("--isolated-profile 路径必须是带盘符的绝对路径（如 D:\\...）".to_string());
    }
    if !(bytes[0] == b'D' || bytes[0] == b'd') {
        return Err(format!(
            "--isolated-profile 路径只允许 D: 盘，收到 {}:",
            bytes[0] as char
        ));
    }
    if bytes[2] != b'\\' && bytes[2] != b'/' {
        return Err("--isolated-profile 路径盘符后必须是目录分隔符".to_string());
    }
    for ch in raw[2..].chars() {
        match ch {
            '\\' | '/' => {}
            ':' => {
                return Err("--isolated-profile 路径中盘符之后不允许出现 ':'".to_string());
            }
            '<' | '>' | '"' | '|' | '?' | '*' => {
                return Err(format!("--isolated-profile 路径包含非法字符 {ch:?}"));
            }
            _ => {}
        }
    }
    let normalized = raw[2..].replace('/', "\\");
    let trimmed = normalized
        .strip_prefix('\\')
        .unwrap_or(&normalized)
        .trim_end_matches('\\');
    if trimmed.is_empty() {
        return Err("--isolated-profile 路径不能是盘符根目录".to_string());
    }
    let segments: Vec<&str> = trimmed.split('\\').collect();
    for segment in &segments {
        if segment.is_empty() {
            return Err("--isolated-profile 路径包含空路径段（连续分隔符）".to_string());
        }
        if *segment == "." || *segment == ".." {
            return Err("--isolated-profile 路径不允许 . 或 .. 路径穿越".to_string());
        }
        if segment.ends_with('.') || segment.ends_with(' ') {
            return Err(format!(
                "--isolated-profile 路径段 {segment:?} 不能以点或空格结尾"
            ));
        }
    }
    let matches_prefix = |expected: &[&str]| {
        expected.len() <= segments.len()
            && expected
                .iter()
                .zip(segments.iter())
                .all(|(left, right)| left.eq_ignore_ascii_case(right))
    };
    if matches_prefix(&PRODUCTION_DATA_DIR_SEGMENTS) {
        return Err("--isolated-profile 路径不允许指向生产数据目录或其子目录".to_string());
    }
    if !matches_prefix(&ISOLATED_PROFILE_ROOT_SEGMENTS) {
        return Err(format!(
            "--isolated-profile 路径必须位于 {ISOLATED_PROFILE_ROOT} 之下（按路径组件比较）"
        ));
    }
    if segments.len() == ISOLATED_PROFILE_ROOT_SEGMENTS.len() {
        return Err(format!(
            "--isolated-profile 路径必须是 {ISOLATED_PROFILE_ROOT} 的严格子目录，不能等于根目录"
        ));
    }
    let mut current = String::from(r"D:\");
    let mut prefixes = vec![std::path::PathBuf::from(&current)];
    for segment in &segments {
        if current.len() > 3 {
            current.push('\\');
        }
        current.push_str(segment);
        prefixes.push(std::path::PathBuf::from(&current));
    }
    Ok(IsolatedProfilePath {
        path: std::path::PathBuf::from(&current),
        prefixes,
    })
}

#[cfg(any(windows, test))]
fn check_profile_path_components(
    prefixes: &[std::path::PathBuf],
    probe: &dyn Fn(&std::path::Path) -> Result<PathEntryKind, String>,
) -> Result<(), String> {
    for prefix in prefixes {
        match probe(prefix)? {
            PathEntryKind::Missing | PathEntryKind::Directory => {}
            PathEntryKind::Symlink => {
                return Err(format!(
                    "--isolated-profile 路径包含符号链接，已拒绝: {}",
                    prefix.display()
                ));
            }
            PathEntryKind::ReparsePoint => {
                return Err(format!(
                    "--isolated-profile 路径包含重解析点/junction，已拒绝: {}",
                    prefix.display()
                ));
            }
            PathEntryKind::OtherFile => {
                return Err(format!(
                    "--isolated-profile 路径组件已存在但不是普通目录: {}",
                    prefix.display()
                ));
            }
        }
    }
    Ok(())
}

#[cfg(any(windows, test))]
fn probe_path_entry(path: &std::path::Path) -> Result<PathEntryKind, String> {
    match std::fs::symlink_metadata(path) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(PathEntryKind::Missing),
        Err(err) => Err(format!(
            "无法读取隔离 profile 路径元数据 {}: {err}",
            path.display()
        )),
        Ok(metadata) => {
            let file_type = metadata.file_type();
            if file_type.is_symlink() {
                return Ok(PathEntryKind::Symlink);
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
                if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                    return Ok(PathEntryKind::ReparsePoint);
                }
            }
            if file_type.is_dir() {
                Ok(PathEntryKind::Directory)
            } else {
                Ok(PathEntryKind::OtherFile)
            }
        }
    }
}

#[cfg(any(windows, test))]
fn parse_isolated_profile_arg<I, S>(args: I) -> Result<Option<IsolatedProfilePath>, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let args: Vec<String> = args
        .into_iter()
        .map(|arg| arg.as_ref().to_owned())
        .collect();
    let mut raw_value: Option<String> = None;
    let mut index = 0;
    while index < args.len() {
        let arg = &args[index];
        let is_inline_flag = arg.strip_prefix("--isolated-profile=");
        if (arg == ISOLATED_PROFILE_FLAG || is_inline_flag.is_some()) && raw_value.is_some() {
            return Err(format!("{ISOLATED_PROFILE_FLAG} 不能重复指定"));
        }
        let value = if arg == ISOLATED_PROFILE_FLAG {
            let next = args
                .get(index + 1)
                .ok_or_else(|| format!("{ISOLATED_PROFILE_FLAG} 缺少路径参数值"))?;
            index += 2;
            next.clone()
        } else if let Some(value) = is_inline_flag {
            index += 1;
            value.to_owned()
        } else {
            index += 1;
            continue;
        };
        raw_value = Some(value);
    }
    raw_value
        .as_deref()
        .map(parse_isolated_profile_path)
        .transpose()
}

/// Resolve the WebView2 data directory from process arguments. No
/// `--isolated-profile` argument keeps the production default; a present but
/// invalid argument returns an error and never falls back to production data.
#[cfg(any(windows, test))]
fn resolve_windows_webview_data_dir_from_args<I, S>(args: I) -> Result<std::path::PathBuf, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    match parse_isolated_profile_arg(args)? {
        None => Ok(windows_webview_data_dir()),
        Some(profile) => {
            check_profile_path_components(&profile.prefixes, &probe_path_entry)?;
            Ok(profile.path)
        }
    }
}

/// Validate the already-resolved isolated directory chain and create it if
/// missing, re-validating the parent chain afterwards.
#[cfg(any(windows, test))]
#[cfg_attr(not(windows), allow(dead_code))]
fn ensure_isolated_profile_directory(path: &std::path::Path) -> Result<(), String> {
    let prefixes: Vec<std::path::PathBuf> = path
        .ancestors()
        .filter(|ancestor| !ancestor.as_os_str().is_empty())
        .map(std::path::Path::to_path_buf)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    check_profile_path_components(&prefixes, &probe_path_entry)?;
    match probe_path_entry(path)? {
        PathEntryKind::Directory => Ok(()),
        PathEntryKind::Missing => {
            std::fs::create_dir_all(path)
                .map_err(|err| format!("创建隔离 profile 目录失败 {}: {err}", path.display()))?;
            check_profile_path_components(&prefixes, &probe_path_entry)?;
            match probe_path_entry(path)? {
                PathEntryKind::Directory => Ok(()),
                other => Err(format!(
                    "隔离 profile 目录创建后不是普通目录: {} ({other:?})",
                    path.display()
                )),
            }
        }
        other => Err(format!(
            "隔离 profile 路径已存在但不是普通目录: {} ({other:?})",
            path.display()
        )),
    }
}

/// On Windows `tauri.windows.conf.json` sets the main window `create` to
/// `false`, and the main window is rebuilt here so its WebView2 data directory
/// can be pointed at the absolute D-drive path. `tauri.conf.json`'s relative
/// `data_directory` cannot express an absolute path.
#[cfg(windows)]
fn create_windows_main_window<R: tauri::Runtime>(
    app: &tauri::App<R>,
) -> Result<(), Box<dyn std::error::Error>> {
    let data_dir = resolve_windows_webview_data_dir_from_args(std::env::args().skip(1))?;
    if data_dir != windows_webview_data_dir() {
        ensure_isolated_profile_directory(&data_dir)?;
    }
    let main_window = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .cloned()
        .ok_or("main window config not found; cannot create Windows main window")?;
    tauri::WebviewWindowBuilder::from_config(app.handle(), &main_window)?
        .data_directory(data_dir)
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

    const VALID_ROOT: &str = r"D:\fund-boll-ledger-data\test-runs\fund-boll-ledger";

    fn resolve(args: &[&str]) -> Result<std::path::PathBuf, String> {
        resolve_windows_webview_data_dir_from_args(args.iter().copied())
    }

    fn parsed_prefixes(raw: &str) -> Vec<std::path::PathBuf> {
        parse_isolated_profile_path(raw)
            .expect("valid isolated path")
            .prefixes
    }

    #[test]
    fn default_without_isolated_arg_keeps_production_directory() {
        assert_eq!(resolve(&[]).expect("default"), windows_webview_data_dir());
        assert_eq!(
            windows_webview_data_dir(),
            std::path::PathBuf::from(WINDOWS_WEBVIEW_DATA_DIR)
        );
        assert_eq!(
            resolve(&["--other-flag", "value"]).expect("unrelated args"),
            windows_webview_data_dir()
        );
    }

    #[test]
    fn isolated_profile_accepts_safe_subdirectories() {
        let dir = format!(r"{VALID_ROOT}\run-20270101-a");
        let resolved = resolve(&["--isolated-profile", &dir]).expect("space form");
        assert_eq!(resolved.to_string_lossy(), dir);

        let nested = format!(r"{VALID_ROOT}\run-a\nested\deeper");
        let resolved = resolve(&["--isolated-profile", &nested]).expect("nested");
        assert_eq!(resolved.to_string_lossy(), nested);

        let eq_form = format!("--isolated-profile={VALID_ROOT}\\run-b");
        let resolved = resolve(&[&eq_form]).expect("equals form");
        assert_eq!(resolved.to_string_lossy(), format!(r"{VALID_ROOT}\run-b"));

        let lowered = r"d:\fund-boll-ledger-data\test-runs\fund-boll-ledger\run-c";
        let resolved = resolve(&["--isolated-profile", lowered]).expect("lower drive");
        assert_eq!(resolved.to_string_lossy(), format!(r"{VALID_ROOT}\run-c"));

        let mixed = r"D:\Fund-Boll-Ledger-Data\TEST-RUNS\Fund-Boll-Ledger\Run-D";
        let resolved = resolve(&["--isolated-profile", mixed]).expect("mixed case");
        assert!(resolved
            .to_string_lossy()
            .to_ascii_lowercase()
            .ends_with(r"\fund-boll-ledger\run-d"));

        let slashes = "D:/fund-boll-ledger-data/test-runs/fund-boll-ledger/run-e";
        let resolved = resolve(&["--isolated-profile", slashes]).expect("forward slashes");
        assert_eq!(resolved.to_string_lossy(), format!(r"{VALID_ROOT}\run-e"));

        let trailing = format!(r"{VALID_ROOT}\run-f\");
        let resolved = resolve(&["--isolated-profile", &trailing]).expect("trailing separator");
        assert_eq!(resolved.to_string_lossy(), format!(r"{VALID_ROOT}\run-f"));
    }

    #[test]
    fn isolated_profile_rejects_unsafe_paths() {
        let cases: Vec<(String, &str)> = vec![
            (String::new(), "不能为空"),
            ("   ".to_string(), "空白"),
            (format!(" {VALID_ROOT}\\run-a"), "首尾空白"),
            (format!("{VALID_ROOT}\\run-a "), "首尾空白"),
            ("run-20270101-a".to_string(), "带盘符的绝对路径"),
            (
                r"test-runs\fund-boll-ledger\run-a".to_string(),
                "带盘符的绝对路径",
            ),
            (
                r"C:\fund-boll-ledger-data\test-runs\fund-boll-ledger\run-a".to_string(),
                "只允许 D:",
            ),
            (
                r"E:\fund-boll-ledger-data\test-runs\fund-boll-ledger\run-a".to_string(),
                "只允许 D:",
            ),
            (r"\\server\share\run-a".to_string(), "UNC"),
            ("//server/share/run-a".to_string(), "UNC"),
            (
                r"\\?\D:\fund-boll-ledger-data\test-runs\fund-boll-ledger\run-a".to_string(),
                "UNC",
            ),
            ("D:run-a".to_string(), "目录分隔符"),
            (r"D:\".to_string(), "盘符根目录"),
            (format!("{VALID_ROOT}\\..\\evil"), "穿越"),
            (format!("{VALID_ROOT}\\.\\run-a"), "穿越"),
            (
                format!("{VALID_ROOT}\\run-a\\..\\..\\com.just2512.fundbollledger"),
                "穿越",
            ),
            (VALID_ROOT.to_string(), "严格子目录"),
            (format!("{VALID_ROOT}\\"), "严格子目录"),
            (
                r"D:\fund-boll-ledger-data\test-runs\fund-boll-ledger-evil\run-a".to_string(),
                "必须位于",
            ),
            (
                r"D:\fund-boll-ledger-data\test-runs\other\run-a".to_string(),
                "必须位于",
            ),
            (r"D:\other\run-a".to_string(), "必须位于"),
            (
                r"D:\fund-boll-ledger-data\app-data\com.just2512.fundbollledger".to_string(),
                "生产数据目录",
            ),
            (
                r"d:\FUND-BOLL-LEDGER-DATA\APP-DATA\COM.JUST2512.FUNDBOLLLEDGER".to_string(),
                "生产数据目录",
            ),
            (
                r"D:\fund-boll-ledger-data\app-data\com.just2512.fundbollledger\sub".to_string(),
                "生产数据目录",
            ),
            (format!("{VALID_ROOT}\\run:a"), "盘符之后不允许出现 ':'"),
            (format!("{VALID_ROOT}\\run*a"), "非法字符"),
            (format!("{VALID_ROOT}\\run?a"), "非法字符"),
            (format!("{VALID_ROOT}\\run|a"), "非法字符"),
            (format!("{VALID_ROOT}\\run\u{0}a"), "NUL"),
            (format!("{VALID_ROOT}\\run-a."), "以点或空格结尾"),
            (format!("{VALID_ROOT}\\run-a\\\\sub"), "空路径段"),
        ];
        for (raw, expected) in cases {
            let err = resolve(&["--isolated-profile", &raw])
                .expect_err(&format!("path should be rejected: {raw:?}"));
            assert!(
                err.contains(expected),
                "error for {raw:?} should contain {expected:?}, got {err:?}"
            );
        }
    }

    #[test]
    fn isolated_profile_rejects_missing_empty_and_duplicate_values() {
        assert!(resolve(&["--isolated-profile"])
            .unwrap_err()
            .contains("缺少"));
        assert!(resolve(&["--isolated-profile", ""])
            .unwrap_err()
            .contains("不能为空"));
        assert!(resolve(&["--isolated-profile="])
            .unwrap_err()
            .contains("不能为空"));

        let dir_a = format!(r"{VALID_ROOT}\run-a");
        let dir_b = format!(r"{VALID_ROOT}\run-b");
        let err =
            resolve(&["--isolated-profile", &dir_a, "--isolated-profile", &dir_b]).unwrap_err();
        assert!(err.contains("重复"), "{err}");
        let eq_b = format!("--isolated-profile={dir_b}");
        let err = resolve(&["--isolated-profile", &dir_a, &eq_b]).unwrap_err();
        assert!(err.contains("重复"), "{err}");
        let err = resolve(&["--isolated-profile", &dir_a, "--isolated-profile"]).unwrap_err();
        assert!(err.contains("重复"), "{err}");
    }

    #[test]
    fn component_check_allows_missing_and_existing_directories() {
        let prefixes = parsed_prefixes(&format!(r"{VALID_ROOT}\run-a"));
        check_profile_path_components(&prefixes, &|_| Ok(PathEntryKind::Missing))
            .expect("missing components are allowed");
        check_profile_path_components(&prefixes, &|_| Ok(PathEntryKind::Directory))
            .expect("existing plain directories are allowed");
    }

    #[test]
    fn component_check_rejects_symlink_reparse_point_and_non_directory_entries() {
        let prefixes = parsed_prefixes(&format!(r"{VALID_ROOT}\run-a"));
        let target = prefixes.last().expect("target prefix").clone();
        let ancestor = std::path::PathBuf::from(r"D:\fund-boll-ledger-data\test-runs");

        let err = check_profile_path_components(&prefixes, &|path| {
            if path == ancestor.as_path() {
                Ok(PathEntryKind::Symlink)
            } else {
                Ok(PathEntryKind::Missing)
            }
        })
        .unwrap_err();
        assert!(err.contains("符号链接"), "{err}");

        let err = check_profile_path_components(&prefixes, &|path| {
            if path == ancestor.as_path() {
                Ok(PathEntryKind::ReparsePoint)
            } else {
                Ok(PathEntryKind::Missing)
            }
        })
        .unwrap_err();
        assert!(err.contains("重解析点"), "{err}");

        let err = check_profile_path_components(&prefixes, &|path| {
            if path == target.as_path() {
                Ok(PathEntryKind::Symlink)
            } else {
                Ok(PathEntryKind::Directory)
            }
        })
        .unwrap_err();
        assert!(err.contains("符号链接"), "{err}");

        let err = check_profile_path_components(&prefixes, &|path| {
            if path == target.as_path() {
                Ok(PathEntryKind::ReparsePoint)
            } else {
                Ok(PathEntryKind::Missing)
            }
        })
        .unwrap_err();
        assert!(err.contains("重解析点"), "{err}");

        let err = check_profile_path_components(&prefixes, &|path| {
            if path == target.as_path() {
                Ok(PathEntryKind::OtherFile)
            } else {
                Ok(PathEntryKind::Missing)
            }
        })
        .unwrap_err();
        assert!(err.contains("不是普通目录"), "{err}");

        let err = check_profile_path_components(&prefixes, &|_| Err("metadata denied".to_string()))
            .unwrap_err();
        assert!(err.contains("metadata denied"), "{err}");
    }

    #[cfg(unix)]
    #[test]
    fn real_directory_symlink_is_rejected() {
        use std::os::unix::fs::symlink;
        let base =
            std::env::temp_dir().join(format!("fund-boll-batch35-worker-a-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let real = base.join("real");
        std::fs::create_dir_all(&real).expect("create real dir");
        let link = base.join("link");
        symlink(&real, &link).expect("create directory symlink");
        let err = check_profile_path_components(
            &[base.clone(), real.clone(), link.clone()],
            &probe_path_entry,
        )
        .unwrap_err();
        assert!(err.contains("符号链接"), "{err}");
        let _ = std::fs::remove_file(&link);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(windows)]
    #[test]
    fn real_directory_link_is_rejected_on_windows() {
        let base = std::path::PathBuf::from(format!(
            r"D:\fund-boll-ledger-data\tmp\batch35\worker-a-link-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).expect("create temp base");
        let real = base.join("real");
        std::fs::create_dir_all(&real).expect("create real dir");

        // Symlink creation needs Developer Mode or admin; skip when unavailable.
        let link = base.join("link");
        match std::os::windows::fs::symlink_dir(&real, &link) {
            Ok(()) => {
                let err =
                    check_profile_path_components(&[real.clone(), link.clone()], &probe_path_entry)
                        .unwrap_err();
                assert!(
                    err.contains("符号链接") || err.contains("重解析点"),
                    "{err}"
                );
                let _ = std::fs::remove_dir(&link);
            }
            Err(err) => eprintln!("skip symlink check: symlink creation not permitted ({err})"),
        }

        // Directory junction via `mklink /J` does not require admin.
        let junction = base.join("junction");
        let output = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&real)
            .output();
        match output {
            Ok(out) if out.status.success() => {
                let err = check_profile_path_components(
                    &[real.clone(), junction.clone()],
                    &probe_path_entry,
                )
                .unwrap_err();
                assert!(
                    err.contains("符号链接") || err.contains("重解析点"),
                    "{err}"
                );
                let _ = std::fs::remove_dir(&junction);
            }
            _ => eprintln!("skip junction check: mklink /J unavailable"),
        }

        let file_target = base.join("not-a-dir");
        std::fs::write(&file_target, b"x").expect("create file");
        let err =
            check_profile_path_components(&[real.clone(), file_target.clone()], &probe_path_entry)
                .unwrap_err();
        assert!(err.contains("不是普通目录"), "{err}");

        let _ = std::fs::remove_dir_all(&base);
    }
}
