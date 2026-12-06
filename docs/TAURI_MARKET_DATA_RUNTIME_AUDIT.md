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
