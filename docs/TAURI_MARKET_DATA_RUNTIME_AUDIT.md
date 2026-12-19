# Tauri 行情网络运行时能力审计

> 审计基线：`cadf30f25a8f04e36146d25a8c4862aa8773fdb9`（2026-12-06）
> 范围：仅核对当前仓库 Tauri 配置与依赖；不代表 Windows / Android 真机网络验收。

## 1. 当前源码事实

| 文件 | 核验事实 | 结论 |
|---|---|---|
| `src-tauri/Cargo.toml` | Tauri 2.11.5；仅声明 `tauri-plugin-dialog`、`tauri-plugin-fs`；未声明 `tauri-plugin-http` 或 `reqwest` | 当前没有显式的原生 HTTP 客户端依赖 |
| `src-tauri/src/lib.rs` | Builder 只注册 dialog / fs 插件；没有注册行情相关 native command | 当前没有自定义行情网络命令 |
| `src-tauri/capabilities/default.json` | `core:default`、dialog open/save、fs read/write text-file；没有 HTTP 插件权限 | 当前 capability 未授权 Tauri HTTP 插件调用 |
| `src-tauri/tauri.conf.json` | CSP 为 null，`withGlobalTauri=true` | 不能据此证明目标 WebView 对行情源的跨域请求可用 |

## 2. 状态判定

- **Native HTTP：MISSING。** 当前依赖、Rust Builder 和 capability 均未配置原生 HTTP 请求链路。
- **Tauri WebView fetch：UNKNOWN。** 标准 WebView 网络请求是否能稳定访问东方财富行情接口，仍受 Windows WebView2 / Android WebView 的 CORS、TLS、DNS、代理和源站策略影响；当前仓库没有对应的目标平台实测证据。
- **Windows / Android 运行时兼容：UNKNOWN。** 尚无同一请求在 Windows 桌面包与 Android 真机包中的对照记录。
- **Node 常驻服务 / Python sidecar：NOT_APPROVED。** 本审计不引入、不建议以其作为默认产品运行时。

不得把“配置中没有 HTTP 插件”扩大解释为“WebView fetch 必然不可用”；也不得把开发浏览器成功扩大解释为 Tauri Windows / Android 已通过。

## 3. 后续准入任务

在 P2 行情 Provider 进入产品接入前，先完成一个独立的运行时验证任务：

1. 在现有 Tauri Windows 打包产物与 Android 真机包中，对同一只 ETF 的同一东方财富历史日线 URL 发起只读请求。
2. 记录请求 URL（去除无关动态参数）、HTTP 状态、响应字段结构、耗时、CORS / TLS / DNS 错误、设备与系统版本、构建 SHA。
3. 对照浏览器开发环境，确认差异来自 WebView / 平台 / 网络环境，而不是解析器。
4. 只验证当前主数据源，不启用 BaoStock，不做来源自动回退，不把不同来源的 K 线逐根拼接。
5. 若 WebView fetch 在目标平台不稳定，再单独提交原生 HTTP 方案：依赖选择、最小 capability、请求超时、取消、限流、错误映射和安全边界。任何新增依赖必须通过锁文件、安全检查和 Windows / Android 构建验收。

## 4. 任务所有权与验收

- 文件所有权：本审计文档只记录运行时能力证据；实际网络接入代码另开分支，单个源文件同一时刻只允许一个活跃修改者。
- 最小范围：只验证 HTTP GET 行情读取，不做 Provider 全面抽象，不做股票接入，不做后台任务。
- 定向测试：目标平台分别完成同 URL、同标的、同日期范围的请求与解析测试。
- 回归命令：`npm test`、`npx tsc -b`、`npm run build`；如改动 Rust / capability，再执行 Windows 与 Android 对应 Tauri 构建。
- PASS 条件：两类目标运行时的真实请求证据、解析结果、构建 SHA 和 CI 均可追溯。缺任一项保持 UNKNOWN / MISSING，不得标 PASS。

## 5. 禁止越界

本审计不授权：
- 常驻 Node 服务、Node sidecar 或 Python sidecar；
- 定时扫描、后台轮询、收盘调度或飞书推送；
- BaoStock 自动回退；
- 股票指标启用或股票写入基金账本；
- 放宽行情确认、复权或来源一致性规则。

## 2026-12-19 运行时复核与最小修复（基线 main `87fd6e2`）

### 源码事实核对

- `src-tauri/Cargo.toml` 已包含 `tauri-plugin-http 2.2.0` 与 `reqwest 0.12.28`；`src-tauri/src/lib.rs` 已注册 `eastmoney_ipv4_fetch` / `eastmoney_ipv4_cancel`、`fetch_baostock_etf_daily_history` / `cancel_baostock_request`，并注册 dialog / fs / http 插件。
- `src/etf-screener/eastmoney-request.ts` 现在导出 `fetchWithTauriTransport`：Tauri 环境下，`push2.eastmoney.com`、`push2his.eastmoney.com`、`fund.szse.cn` 的既有白名单路径走 Rust IPv4 command；其余 URL 走 `@tauri-apps/plugin-http`（Rust reqwest）而非 WebView fetch；浏览器环境仍使用 `globalThis.fetch`。
- `src/market-data.ts` 的报价、历史 K 线、腾讯批量报价与百度直连/CDN 兜底全部改为经过 `fetchWithTauriTransport`，保留原有 Provider 优先级、同源/不复权口径、超时和取消逻辑；`src-tauri/capabilities/default.json` 的 `http:default` 仅补充腾讯 `qt.gtimg.cn` / `ifzq.gtimg.cn` 与百度 `finance.pae.baidu.com` / `sp0.baidu.com` 的明确 URL scope。

### 实机/实包证据

- Windows 目标机：Windows 11，当前分支 Debug 与 Release Tauri 构建（`cargo tauri build --debug --no-bundle`、`cargo tauri build --no-bundle`）启动 WebView2 真实应用；通过 WebView2 CDP 与界面操作核验。
  - 修复前 WebView fetch：东方财富 `push2` / `push2his` 为 `net::ERR_EMPTY_RESPONSE`，百度 `finance.pae.baidu.com` 被 CORS 拒绝（无 `Access-Control-Allow-Origin`），腾讯 `qt.gtimg.cn` / `ifzq.gtimg.cn` 返回 HTTP 200。
  - Rust native IPv4 command：`fund.szse.cn/api/report/ShowReport/data` 返回 HTTP 200（`113.108.107.138`）；当前网络下东方财富系统 `curl.exe`（Schannel）被源站关闭，且本机无 OpenSSL 兼容 curl，`push2his` 返回 `EASTMONEY_TLS_BACKEND_UNAVAILABLE`。
  - 修复后 `plugin-http` 实测：腾讯 `https://qt.gtimg.cn/q=sh513020` HTTP 200（0.718）、腾讯历史 `https://ifzq.gtimg.cn/appstock/app/kline/kline?param=sh513020,day,,,3` HTTP 200；百度 `https://finance.pae.baidu.com/vapi/v1/getquotation?...` 在 Debug 构建返回 HTTP 200，Release 复核返回业务层 HTTP 403（captcha 风控，已不是 CORS/网络层失败）；点击界面“刷新行情”成功显示来源腾讯行情、行情时间 `2026-12-18 16:14:55（北京时间）`、日线日期 `2026-12-18`，K 线与现价均为腾讯行情，控制台无 CORS/ERR_* 错误。
- Android 真机：OPPO PGU110（`b2b45b8f`），Android 16，arm64-v8a。分支源码在 WSL 使用 release keystore 构建 ARM64 APK（与已安装应用签名 SHA-256 `215cc3368c6631f7b9ed7579f730c1bb391a0dc2eb334c2345b00e5850b445dc` 一致），`adb install -r` 原地升级成功，原有账本数据保留。
  - 点击界面刷新后成功显示来源腾讯行情、行情时间 `2026-12-18 16:14:55（北京时间）`、日线日期 `2026-12-18`、K 线来源腾讯行情；本次网络下东方财富 IPv4 节点返回空响应，由既有腾讯兜底接管。
- 以上只证明本次目标平台真实请求与修复范围；未把单元测试、浏览器开发环境或模拟器结果替代真机结论。东方财富在当前网络/主机上的 TLS/reset 仍为环境侧未决项，不因本修复宣称其转绿。
