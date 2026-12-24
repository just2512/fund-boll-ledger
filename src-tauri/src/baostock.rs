use flate2::read::ZlibDecoder;
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::State;

const SERVER_HOST: &str = "public-api.baostock.com";
const SERVER_PORT: u16 = 10030;
const CLIENT_VERSION: &str = "00.9.10";
const MESSAGE_SEPARATOR: u8 = 0x01;
const HEADER_LENGTH: usize = 21;
const PAGE_SIZE: usize = 10_000;
const MAX_PAGES: usize = 4;
const MAX_RESPONSE_BYTES: usize = 32 * 1024 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const READ_TIMEOUT: Duration = Duration::from_millis(250);
const WRITE_TIMEOUT: Duration = Duration::from_secs(8);
const RESPONSE_END: &[u8] = b"<![CDATA[]]>\n";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BaoStockBar {
    pub date: String,
    pub open: String,
    pub high: String,
    pub low: String,
    pub close: String,
    pub volume: String,
    pub amount: String,
}

#[derive(Default)]
pub(crate) struct BaoStockRequestRegistry {
    requests: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

impl BaoStockRequestRegistry {
    fn register(&self, request_id: &str, cancel: Arc<AtomicBool>) -> Result<(), String> {
        let mut requests = self
            .requests
            .lock()
            .map_err(|_| "BaoStock 请求注册表不可用".to_string())?;
        if requests.contains_key(request_id) {
            return Err("BaoStock 请求 ID 重复".to_string());
        }
        requests.insert(request_id.to_string(), cancel);
        Ok(())
    }

    fn remove(&self, request_id: &str) {
        if let Ok(mut requests) = self.requests.lock() {
            requests.remove(request_id);
        }
    }

    fn cancel(&self, request_id: &str) -> bool {
        let requests = match self.requests.lock() {
            Ok(requests) => requests,
            Err(_) => return false,
        };
        if let Some(flag) = requests.get(request_id) {
            flag.store(true, Ordering::SeqCst);
            true
        } else {
            false
        }
    }
}

#[tauri::command]
pub(crate) async fn fetch_baostock_etf_daily_history(
    request_id: String,
    code: String,
    market: String,
    start_date: String,
    end_date: String,
    registry: State<'_, BaoStockRequestRegistry>,
) -> Result<Vec<BaoStockBar>, String> {
    if request_id.trim().is_empty() || request_id.len() > 128 {
        return Err("BaoStock 请求 ID 无效".to_string());
    }
    validate_code_and_dates(&code, &market, &start_date, &end_date)?;
    let cancel = Arc::new(AtomicBool::new(false));
    registry.register(&request_id, Arc::clone(&cancel))?;
    let registry_inner = Arc::clone(&registry.requests);
    let cleanup_id = request_id.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let result =
            fetch_etf_daily_history(&code, &market, &start_date, &end_date, Arc::clone(&cancel));
        if let Ok(mut requests) = registry_inner.lock() {
            requests.remove(&cleanup_id);
        }
        result
    })
    .await
    .map_err(|error| format!("BaoStock 工作线程失败：{error}"))?
}

#[tauri::command]
pub(crate) fn cancel_baostock_request(
    request_id: String,
    registry: State<'_, BaoStockRequestRegistry>,
) -> bool {
    registry.cancel(&request_id)
}

fn validate_code_and_dates(
    code: &str,
    market: &str,
    start_date: &str,
    end_date: &str,
) -> Result<(), String> {
    if !code.bytes().all(|byte| byte.is_ascii_digit()) || code.len() != 6 {
        return Err("BaoStock ETF 代码必须为六位数字".to_string());
    }
    if market != "sh" && market != "sz" {
        return Err("BaoStock ETF 市场必须为 sh 或 sz".to_string());
    }
    if !is_calendar_date(start_date) || !is_calendar_date(end_date) || start_date > end_date {
        return Err("BaoStock 历史日期范围无效".to_string());
    }
    Ok(())
}

fn is_calendar_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    if !bytes
        .iter()
        .enumerate()
        .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit())
    {
        return false;
    }
    let year = value[0..4].parse::<i32>().unwrap_or(0);
    let month = value[5..7].parse::<u32>().unwrap_or(0);
    let day = value[8..10].parse::<u32>().unwrap_or(0);
    if year < 1990 || !(1..=12).contains(&month) {
        return false;
    }
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    (1..=days).contains(&day)
}

fn sort_and_validate_unique_dates(bars: &mut Vec<BaoStockBar>) -> Result<(), String> {
    bars.sort_by(|left, right| left.date.cmp(&right.date));
    if bars.windows(2).any(|pair| pair[0].date == pair[1].date) {
        return Err("BaoStock 返回重复交易日期，拒绝发布历史序列".to_string());
    }
    Ok(())
}

fn fetch_etf_daily_history(
    code: &str,
    market: &str,
    start_date: &str,
    end_date: &str,
    cancel: Arc<AtomicBool>,
) -> Result<Vec<BaoStockBar>, String> {
    validate_code_and_dates(code, market, start_date, end_date)?;
    check_cancelled(&cancel)?;

    let symbol = format!("{market}.{code}");
    let mut stream = connect(&cancel)?;
    let login = "login\u{1}anonymous\u{1}123456\u{1}0";
    let login_response = exchange(&mut stream, "00", login.as_bytes(), &cancel)?;
    let login_body = response_body(&login_response)?;
    let user_id = interpret_login_response(&login_body)?;

    let field_list = "date,code,open,high,low,close,volume,amount,adjustflag";
    let mut output = Vec::new();

    for page in 1..=MAX_PAGES {
        check_cancelled(&cancel)?;
        let body = format!(
            "query_history_k_data_plus{sep}{user_id}{sep}{page}{sep}{page_size}{sep}{symbol}{sep}{fields}{sep}{start}{sep}{end}{sep}d{sep}3",
            sep = MESSAGE_SEPARATOR as char,
            page_size = PAGE_SIZE,
            fields = field_list,
            start = start_date,
            end = end_date,
        );
        let packet = exchange(&mut stream, "95", body.as_bytes(), &cancel)?;
        let decoded = response_body(&packet)?;
        let (rows, has_more) = parse_history_page(&decoded, &symbol)?;
        output.extend(rows);
        if !has_more {
            break;
        }
        if page == MAX_PAGES {
            return Err("BaoStock 历史记录超过当前安全分页上限".to_string());
        }
    }

    check_cancelled(&cancel)?;
    sort_and_validate_unique_dates(&mut output)?;
    if output.is_empty() {
        return Err("BaoStock 未返回该 ETF 的日线历史".to_string());
    }
    Ok(output)
}

fn connect(cancel: &AtomicBool) -> Result<TcpStream, String> {
    check_cancelled(cancel)?;
    let addresses = (SERVER_HOST, SERVER_PORT)
        .to_socket_addrs()
        .map_err(|error| format!("BaoStock 地址解析失败：{error}"))?;
    let mut last_error = None;
    for address in addresses {
        check_cancelled(cancel)?;
        match TcpStream::connect_timeout(&address, CONNECT_TIMEOUT) {
            Ok(stream) => {
                stream
                    .set_read_timeout(Some(READ_TIMEOUT))
                    .map_err(|error| error.to_string())?;
                stream
                    .set_write_timeout(Some(WRITE_TIMEOUT))
                    .map_err(|error| error.to_string())?;
                return Ok(stream);
            }
            Err(error) => last_error = Some(error),
        }
    }
    Err(format!(
        "BaoStock TCP 连接失败：{}:{}；{}",
        SERVER_HOST,
        SERVER_PORT,
        last_error
            .map(|error| error.to_string())
            .unwrap_or_else(|| "未解析到服务器地址".to_string())
    ))
}

fn exchange(
    stream: &mut TcpStream,
    message_type: &str,
    body: &[u8],
    cancel: &AtomicBool,
) -> Result<Vec<u8>, String> {
    check_cancelled(cancel)?;
    let request = build_request(message_type, body);
    stream
        .write_all(&request)
        .map_err(|error| format!("BaoStock 请求发送失败：{error}"))?;
    let marker = if message_type == "95" {
        RESPONSE_END
    } else {
        b"\n"
    };
    read_until_marker(stream, marker, cancel)
}

fn build_request(message_type: &str, body: &[u8]) -> Vec<u8> {
    let header = format!(
        "{version}{separator}{message_type}{separator}{body_length:010}",
        version = CLIENT_VERSION,
        separator = MESSAGE_SEPARATOR as char,
        body_length = body.len(),
    );
    let mut payload = Vec::with_capacity(HEADER_LENGTH + body.len() + 16);
    payload.extend_from_slice(header.as_bytes());
    payload.extend_from_slice(body);
    let checksum = crc32fast::hash(&payload);
    payload.push(MESSAGE_SEPARATOR);
    payload.extend_from_slice(checksum.to_string().as_bytes());
    payload.push(b'\n');
    payload
}

fn read_until_marker(
    stream: &mut TcpStream,
    marker: &[u8],
    cancel: &AtomicBool,
) -> Result<Vec<u8>, String> {
    let mut response = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        check_cancelled(cancel)?;
        match stream.read(&mut chunk) {
            Ok(0) => return Err("BaoStock 服务端提前关闭连接".to_string()),
            Ok(count) => {
                response.extend_from_slice(&chunk[..count]);
                if response.len() > MAX_RESPONSE_BYTES {
                    return Err("BaoStock 响应超过安全大小上限".to_string());
                }
                if contains_bytes(&response, marker) {
                    return Ok(response);
                }
            }
            Err(error)
                if error.kind() == std::io::ErrorKind::WouldBlock
                    || error.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(error) => return Err(format!("读取 BaoStock 响应失败：{error}")),
        }
    }
}

fn response_body(packet: &[u8]) -> Result<Vec<u8>, String> {
    if packet.len() < HEADER_LENGTH {
        return Err("BaoStock 响应头长度不足".to_string());
    }
    let header = std::str::from_utf8(&packet[..HEADER_LENGTH])
        .map_err(|_| "BaoStock 响应头不是 UTF-8".to_string())?;
    let header_fields: Vec<&str> = header.split(MESSAGE_SEPARATOR as char).collect();
    if header_fields.len() < 3 {
        return Err("BaoStock 响应头字段不足".to_string());
    }
    let message_type = header_fields[1];
    let body = &packet[HEADER_LENGTH..];

    if message_type == "96" {
        let compressed_length = header_fields[2]
            .parse::<usize>()
            .map_err(|_| "BaoStock 压缩响应长度字段无效".to_string())?;
        if compressed_length == 0
            || compressed_length > MAX_RESPONSE_BYTES
            || body.len() < compressed_length
        {
            return Err("BaoStock 压缩响应长度超出范围或数据不完整".to_string());
        }
        // The protocol header length is authoritative. Never search for 0x01 inside
        // compressed bytes because arbitrary compressed content may contain that byte.
        let compressed = &body[..compressed_length];
        let decoder = ZlibDecoder::new(compressed);
        let mut decoded = Vec::new();
        decoder
            .take(MAX_RESPONSE_BYTES as u64)
            .read_to_end(&mut decoded)
            .map_err(|error| format!("BaoStock K 线解压失败：{error}"))?;
        if decoded.len() >= MAX_RESPONSE_BYTES {
            return Err("BaoStock 解压数据超过安全大小上限".to_string());
        }
        Ok(decoded)
    } else {
        let crc_separator = body.iter().rposition(|byte| *byte == MESSAGE_SEPARATOR);
        let end = crc_separator.unwrap_or(body.len());
        Ok(body[..end].to_vec())
    }
}

fn split_protocol_fields(body: &[u8]) -> Vec<&str> {
    body.split(|byte| *byte == MESSAGE_SEPARATOR)
        .map(|field| std::str::from_utf8(field).unwrap_or(""))
        .collect()
}

const BLACKLIST_LOGIN_ERROR_CODE: &str = "10001011";
const BLACKLIST_LOGIN_ERROR_PREFIX: &str = "BAOSTOCK_BLACKLISTED";

/// Classifies the login reply before enforcing the success-shape field count.
/// A rejected login carries only `code<sep>message`, so the server error must be
/// read before the four-field success check, otherwise it is reported as malformed.
fn interpret_login_response(body: &[u8]) -> Result<String, String> {
    let fields = split_protocol_fields(body);
    let code = fields.first().copied().unwrap_or("");
    if code.is_empty() {
        return Err("BaoStock 登录响应格式无效".to_string());
    }
    if code != "0" {
        let message = fields
            .get(1)
            .copied()
            .filter(|value| !value.is_empty())
            .unwrap_or("未知错误");
        if code == BLACKLIST_LOGIN_ERROR_CODE {
            return Err(format!("{BLACKLIST_LOGIN_ERROR_PREFIX}: {code} {message}"));
        }
        return Err(format!("BaoStock 登录失败：{message}"));
    }
    if fields.len() < 4 {
        return Err("BaoStock 登录响应格式无效".to_string());
    }
    Ok(fields[3].to_string())
}

fn parse_history_page(
    body: &[u8],
    expected_symbol: &str,
) -> Result<(Vec<BaoStockBar>, bool), String> {
    let fields = split_protocol_fields(body);
    if fields.len() < 13 {
        return Err("BaoStock 历史 K 线响应字段不足".to_string());
    }
    if fields[0] != "0" {
        return Err(format!("BaoStock 历史 K 线查询失败：{}", fields[1]));
    }
    if fields[7] != expected_symbol {
        return Err(format!(
            "BaoStock 返回证券代码不匹配：期望 {expected_symbol}，实际 {}",
            fields[7]
        ));
    }

    let field_names: Vec<&str> = fields[8].split(',').collect();
    let find_index = |name: &str| {
        field_names
            .iter()
            .position(|field| *field == name)
            .ok_or_else(|| format!("BaoStock K 线缺少字段：{name}"))
    };
    let date_index = find_index("date")?;
    let code_index = find_index("code")?;
    let open_index = find_index("open")?;
    let high_index = find_index("high")?;
    let low_index = find_index("low")?;
    let close_index = find_index("close")?;
    let volume_index = find_index("volume")?;
    let amount_index = find_index("amount")?;
    let adjustment_index = find_index("adjustflag")?;

    #[derive(serde::Deserialize)]
    struct RecordSet {
        #[serde(default)]
        record: Vec<Vec<String>>,
    }
    let record_set: RecordSet = serde_json::from_str(fields[6])
        .map_err(|error| format!("BaoStock K 线 JSON 无效：{error}"))?;
    let mut bars = Vec::with_capacity(record_set.record.len());
    for record in &record_set.record {
        let value = |index: usize, field: &str| {
            record
                .get(index)
                .map(String::as_str)
                .ok_or_else(|| format!("BaoStock K 线记录缺少 {field}"))
        };
        let date = value(date_index, "date")?.to_string();
        if !is_calendar_date(&date) {
            return Err(format!("BaoStock 返回非法交易日期：{date}"));
        }
        if value(code_index, "code")? != expected_symbol {
            return Err("BaoStock K 线记录包含其他证券代码".to_string());
        }
        if value(adjustment_index, "adjustflag")? != "3" {
            return Err("BaoStock 返回的 K 线不是不复权 adjustflag=3".to_string());
        }

        let open = value(open_index, "open")?.to_string();
        let high = value(high_index, "high")?.to_string();
        let low = value(low_index, "low")?.to_string();
        let close = value(close_index, "close")?.to_string();
        let volume = value(volume_index, "volume")?.to_string();
        let amount = value(amount_index, "amount")?.to_string();
        for (name, raw) in [
            ("open", &open),
            ("high", &high),
            ("low", &low),
            ("close", &close),
        ] {
            let number = raw
                .parse::<f64>()
                .map_err(|_| format!("BaoStock {name} 数值无效"))?;
            if !number.is_finite() || number <= 0.0 {
                return Err(format!("BaoStock {name} 数值必须为正数"));
            }
        }
        for (name, raw) in [("volume", &volume), ("amount", &amount)] {
            let number = raw
                .parse::<f64>()
                .map_err(|_| format!("BaoStock {name} 数值无效"))?;
            if !number.is_finite() || number < 0.0 {
                return Err(format!("BaoStock {name} 数值不能为负数"));
            }
        }
        bars.push(BaoStockBar {
            date,
            open,
            high,
            low,
            close,
            volume,
            amount,
        });
    }
    Ok((bars, record_set.record.len() == PAGE_SIZE))
}

fn contains_bytes(haystack: &[u8], needle: &[u8]) -> bool {
    find_bytes(haystack, needle).is_some()
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn check_cancelled(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::SeqCst) {
        Err("BaoStock 请求已取消".to_string())
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::ZlibEncoder;
    use flate2::Compression;
    use std::io::Write;

    const FIELDS: &str = "date,code,open,high,low,close,volume,amount,adjustflag";

    fn valid_history_body(symbol: &str, adjustment: &str) -> Vec<u8> {
        format!(
            "0{sep}{sep}query_history_k_data_plus{sep}uid{sep}1{sep}10000{sep}{{\"record\":[[\"2026-12-10\",\"{symbol}\",\"4.0000\",\"4.1000\",\"3.9000\",\"4.0500\",\"120000\",\"480000\",\"{adjustment}\"]]}}{sep}{symbol}{sep}{FIELDS}{sep}2000-01-01{sep}2026-12-11{sep}d{sep}3",
            sep = MESSAGE_SEPARATOR as char,
        ).into_bytes()
    }

    #[test]
    fn request_header_and_crc_use_baostock_wire_contract() {
        let request = build_request("00", b"login\x01anonymous\x01123456\x010");
        assert_eq!(request[0..7], *b"00.9.10");
        assert_eq!(request[8..10], *b"00");
        assert_eq!(request[10], MESSAGE_SEPARATOR);
        assert_eq!(request[11..21], *b"0000000024");
        assert_eq!(request.last(), Some(&b'\n'));
        let checksum_separator = request[..request.len() - 1]
            .iter()
            .rposition(|byte| *byte == MESSAGE_SEPARATOR)
            .unwrap();
        let expected = crc32fast::hash(&request[..checksum_separator]).to_string();
        assert_eq!(
            std::str::from_utf8(&request[checksum_separator + 1..request.len() - 1]).unwrap(),
            expected
        );
    }

    #[test]
    fn blacklist_login_rejection_is_classified_from_type_04_packet() {
        // Real server reply: header 00.9.10<sep>04<sep>0000000022, body
        // 10001011<sep>黑名单用户，请与管理员联系 (no compression on type 04).
        let mut packet = format!(
            "{version}\x01{message_type}\x01{length:010}",
            version = CLIENT_VERSION,
            message_type = "04",
            length = 22,
        )
        .into_bytes();
        assert_eq!(packet.len(), HEADER_LENGTH);
        packet.extend_from_slice("10001011\x01黑名单用户，请与管理员联系".as_bytes());
        packet.push(MESSAGE_SEPARATOR);
        packet.extend_from_slice(b"12345");
        packet.extend_from_slice(RESPONSE_END);

        let body = response_body(&packet).unwrap();
        let error = interpret_login_response(&body).unwrap_err();
        assert_eq!(
            error,
            "BAOSTOCK_BLACKLISTED: 10001011 黑名单用户，请与管理员联系"
        );
    }

    #[test]
    fn blacklist_login_rejection_is_classified_from_two_field_body() {
        let error = interpret_login_response("10001011\x01黑名单用户，请与管理员联系".as_bytes())
            .unwrap_err();
        assert!(error.starts_with("BAOSTOCK_BLACKLISTED"));
    }

    #[test]
    fn regular_login_rejection_keeps_login_failure_wording() {
        let error = interpret_login_response("10001012\x01账号不存在".as_bytes()).unwrap_err();
        assert_eq!(error, "BaoStock 登录失败：账号不存在");
    }

    #[test]
    fn successful_login_returns_user_id() {
        let user_id =
            interpret_login_response("0\x01anonymous\x01123456\x01user-42".as_bytes()).unwrap();
        assert_eq!(user_id, "user-42");
    }

    #[test]
    fn malformed_login_reply_is_a_format_error() {
        assert!(interpret_login_response(b"")
            .unwrap_err()
            .contains("格式无效"));
        assert!(interpret_login_response("0\x01only-two".as_bytes())
            .unwrap_err()
            .contains("格式无效"));
    }

    #[test]
    fn parses_only_verified_unadjusted_etf_bars() {
        let (bars, has_more) =
            parse_history_page(&valid_history_body("sh.510300", "3"), "sh.510300").unwrap();
        assert!(!has_more);
        assert_eq!(bars.len(), 1);
        assert_eq!(bars[0].date, "2026-12-10");
        assert_eq!(bars[0].close, "4.0500");
        assert_eq!(bars[0].volume, "120000");
        assert_eq!(bars[0].amount, "480000");
    }

    #[test]
    fn rejects_forward_adjusted_history() {
        let error =
            parse_history_page(&valid_history_body("sh.510300", "2"), "sh.510300").unwrap_err();
        assert!(error.contains("不复权"));
    }

    #[test]
    fn rejects_mismatched_security_and_duplicate_dates() {
        assert!(
            parse_history_page(&valid_history_body("sz.159915", "3"), "sh.510300")
                .unwrap_err()
                .contains("不匹配")
        );
        let mut bars = vec![
            BaoStockBar {
                date: "2026-12-10".to_string(),
                open: "4.0".to_string(),
                high: "4.1".to_string(),
                low: "3.9".to_string(),
                close: "4.05".to_string(),
                volume: "120000".to_string(),
                amount: "480000".to_string(),
            },
            BaoStockBar {
                date: "2026-12-10".to_string(),
                open: "4.0".to_string(),
                high: "4.1".to_string(),
                low: "3.9".to_string(),
                close: "4.05".to_string(),
                volume: "120000".to_string(),
                amount: "480000".to_string(),
            },
        ];
        assert!(sort_and_validate_unique_dates(&mut bars)
            .unwrap_err()
            .contains("重复交易日期"));
    }

    #[test]
    fn decompresses_type_96_response() {
        let body = valid_history_body("sh.510300", "3");
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(&body).unwrap();
        let compressed = encoder.finish().unwrap();

        let header = format!(
            "{version}\x01{message_type}\x01{length:010}",
            version = CLIENT_VERSION,
            message_type = "96",
            length = compressed.len(),
        );
        assert_eq!(header.len(), HEADER_LENGTH);
        let mut packet = header.into_bytes();
        packet.extend_from_slice(&compressed);
        packet.push(MESSAGE_SEPARATOR);
        packet.extend_from_slice(b"12345");
        packet.extend_from_slice(RESPONSE_END);

        let decoded = response_body(&packet).unwrap();
        assert_eq!(decoded, body);
    }

    #[test]
    fn validates_market_and_calendar_dates() {
        assert!(validate_code_and_dates("510300", "sh", "2000-01-01", "2026-12-11").is_ok());
        assert!(validate_code_and_dates("510300", "sz", "2000-01-01", "2026-12-11").is_ok());
        assert!(validate_code_and_dates("51030x", "sh", "2000-01-01", "2026-12-11").is_err());
        assert!(validate_code_and_dates("510300", "sh", "2026-02-30", "2026-12-11").is_err());
        assert!(validate_code_and_dates("510300", "sh", "2026-12-11", "2026-01-01").is_err());
    }

    #[test]
    #[ignore = "requires a live BaoStock TCP connection; run explicitly for ETF source admission"]
    fn live_etf_samples_return_long_unadjusted_histories() {
        let cases = [("sh", "510300"), ("sz", "159915"), ("sh", "512000")];
        for (market, code) in cases {
            let bars = fetch_etf_daily_history(
                code,
                market,
                "2016-01-01",
                "2026-12-11",
                Arc::new(AtomicBool::new(false)),
            )
            .unwrap();
            assert!(
                bars.len() >= 2_000,
                "{market}.{code}: only {} bars",
                bars.len()
            );
            assert!(bars.windows(2).all(|pair| pair[0].date < pair[1].date));
            assert!(bars.iter().all(|bar| {
                bar.close
                    .parse::<f64>()
                    .map(|close| close.is_finite() && close > 0.0)
                    .unwrap_or(false)
            }));
            let first = bars.first().expect("history is non-empty");
            let last = bars.last().expect("history is non-empty");
            println!(
                "provider=BaoStock code={market}.{code} adjustment=3 barCount={} firstDate={} lastDate={} duplicateDates=0 volumeUnit=shares amountUnit=CNY",
                bars.len(), first.date, last.date
            );
        }
    }

    #[test]
    fn compressed_response_uses_header_length_not_embedded_separator_bytes() {
        // The protocol length field, not an arbitrary 0x01 in compressed bytes,
        // determines the exact zlib payload boundary.
        let body = valid_history_body("sh.510300", "3");
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(&body).unwrap();
        let compressed = encoder.finish().unwrap();
        let mut packet = format!(
            "{version}\x01{message_type}\x01{length:010}",
            version = CLIENT_VERSION,
            message_type = "96",
            length = compressed.len(),
        )
        .into_bytes();
        packet.extend_from_slice(&compressed);
        packet.extend_from_slice(b"\x0112345<![CDATA[]]>\n");

        assert_eq!(response_body(&packet).unwrap(), body);
    }

    #[test]
    fn registry_cancel_flags_the_registered_request_and_removes_it() {
        let registry = BaoStockRequestRegistry::default();
        let cancel = Arc::new(AtomicBool::new(false));
        registry.register("req-1", Arc::clone(&cancel)).unwrap();
        assert!(registry
            .register("req-1", Arc::new(AtomicBool::new(false)))
            .is_err());
        assert!(!registry.cancel("missing"));
        assert!(registry.cancel("req-1"));
        assert!(cancel.load(Ordering::SeqCst));
        registry.remove("req-1");
        assert!(!registry.cancel("req-1"));
    }

    #[test]
    fn cancelled_worker_exits_before_any_network_io() {
        let cancel = Arc::new(AtomicBool::new(true));
        let error = fetch_etf_daily_history(
            "510300",
            "sh",
            "2000-01-01",
            "2026-12-25",
            cancel,
        )
        .unwrap_err();
        assert_eq!(error, "BaoStock 请求已取消");
    }

    #[test]
    fn blocking_read_loop_observes_cancel_flag_and_exits() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            // Keep the socket open without sending a response marker so the
            // client stays in the polling read loop until cancelled.
            std::thread::sleep(std::time::Duration::from_millis(600));
            let _ = stream.write_all(b"late");
        });
        let mut client = TcpStream::connect(address).unwrap();
        client.set_read_timeout(Some(READ_TIMEOUT)).unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let worker_cancel = Arc::clone(&cancel);
        let started = std::time::Instant::now();
        let worker =
            std::thread::spawn(move || read_until_marker(&mut client, RESPONSE_END, &worker_cancel));
        std::thread::sleep(std::time::Duration::from_millis(100));
        cancel.store(true, Ordering::SeqCst);
        let result = worker.join().unwrap();
        let elapsed = started.elapsed();
        assert_eq!(result.unwrap_err(), "BaoStock 请求已取消");
        assert!(
            elapsed < std::time::Duration::from_secs(2),
            "blocking read loop should exit promptly after cancel, took {elapsed:?}"
        );
        server.join().unwrap();
    }
}
