# ETF Scanner Execution Ledger

> 权威实施依据：[ETF 多周期指标扫描执行手册](ETF_SCANNER_EXECUTION_HANDBOOK.md)  
> 历史源码核验基线 SHA：14ea2a0059cb542839665d8c66cf9e4af7c39bb8  
> v1.1 文档分支起点 main SHA：607e603b080e0e52243b6bec76c5601769fde580  
> v1.2 基线 main SHA：c48cbac（PR #9 分支 `docs/etf-screener-execution-v1.2`，待合并）；ETF P0~P9 原目标不变、股票后置、不做定时扫描  
> 当前状态：P0 v1.1 PASS；P3/P4/P5 已落地+实测；P2 管线+缓存键(assetType/timeframe)已落地；P6/P7/P9 纯函数已落地；P1 BLOCKED(官方源)
> 更新时间：2026-12-06

本文件仅跟踪 ETF 扫描器。状态不能仅凭文档或口头报告更新；PASS 必须有准确 commit SHA、GitHub Actions / 专项验收 URL 和测试范围。

## 恢复执行顺序

1. 阅读 ETF_SCANNER_EXECUTION_HANDBOOK.md。
2. 阅读 EXECUTION_CONTRACT.md 与 TECHNICAL_STATE_COMPUTATION_CONTRACT.md。
3. 获取当前 main SHA、工作分支、PR、diff 和 CI。
4. 核对当前代码是否仍符合手册记录的基线；过期事实先修正。
5. 从依赖已满足的第一个未完成阶段继续。
6. 每个阶段完成后更新本台账的状态和证据；不得删除失败记录。

## 状态枚举

NOT_STARTED / IN_PROGRESS / PASS / FAIL / BLOCKED / MISSING / UNKNOWN。

- IN_PROGRESS、BLOCKED 必须写具体 blocker。
- PASS 必须写实现 commit SHA、验证 URL、验证内容和测试范围。
- 排队 / 运行中的 CI 不算 PASS。
- 旧 SHA 的 CI 不覆盖新提交。
- 单标的验证不代表全市场验证。

## 阶段状态

| 阶段 | 当前状态 | 主要交付 | 完成门槛 |
|---|---|---|---|
| P0 数据契约与条件模型 | PASS | v1.1：histogram÷2 规范化 / lagBars / abs / cross / 连续条件展开 / AND-OR / 10 根指标尾部 / v1→v2 迁移 | 边界 / 三值 / schema 测试通过；真实样本容差敏感性留待 P2/P3 |
| P1 沪深 ETF 股票池 | IN_PROGRESS | 东方财富列表已实测；官方交易所列表、分类、状态元数据和可空指数基准字段仍待完善 | 官方来源实测、沪深覆盖、分类与指数资料可追溯 |
| P2 日线历史与缓存 | IN_PROGRESS | 单只标的 2000 根分页已实测；缓存持久化、断点续跑、批量并发和逐只隔离待完成 | 历史深度实测、统一来源、故障恢复和全市场批量 |
| P3 周月聚合与 MACD | IN_PROGRESS | 周月聚合、单周期 snapshot、三周期 scan-engine 纯函数已落地；确认规则、真实样本逐根对照、10 根历史尾部待完成 | 节假日 / 短周 / 月末和真实数据逐根对照 |
| P4 条件筛选 UI | IN_PROGRESS | lag / abs / cross / 连续 N / AND-OR / 三值筛选界面已落地 | 条件变更不触发行情请求、UI/E2E 已过；窄屏与打包产物回归待补 |
| P5 同指数分组视图 | IN_PROGRESS | groupByIndex 纯函数按已核验指数元数据分组，缺失/冲突/待核验→待核实区 | UI 分组视图接入 + 不按名称猜测、不排名、不隐藏 no_match / unjudgeable |
| P6 用户自主加入我的基金 | IN_PROGRESS | ImportPlan + 逐行「加入」UI 已落地；账本写入与回归待打包实测 | 由用户主动选择；不覆盖已有 Fund；任意 overall 均可主动加入 |
| P7 盘中预览 | IN_PROGRESS | buildProvisionalBar 临时日线纯函数核心（不覆盖确认 K 线） | 交易时段轮询、限流退避、可信时间判定、三周期同源预览 |
| P8 确认扫描调度与发布 | IN_PROGRESS | 静态 confirmed-scan.json 快照管线（用户手动刷新，无常驻服务）；JSON 校验、失败回退待补 | 幂等、连续真实运行、发布可追溯 |
| P9 同指数 ETF 产品质量比较 | IN_PROGRESS | TD/TE/折溢价/年化(252) 纯函数数学核心 + 缺省 MISSING | 产品资料源经核验；费率/规模/流动性数据接入；不排名、不自动推荐；不阻塞 P0～P8 |

## 阶段证据

### P0
- 当前状态：PASS（v1.1 扩展范围完成；真实样本容差敏感性按 §13 留待 P2 真实日线）
- 已完成实现 SHA：fe2bc71（`types.ts` / `filter.ts` / `migration.ts` / `snapshot.ts` / `presets.ts` v2；`ScannerPage.tsx` 与 e2e fixture 切 schema v2）
- 历史验证：`npm test` 210 passed（2 skipped）；`npx tsc -b` 通过；`npx playwright test` 51 passed
- v1.1 已验证内容：histogram÷2 规范化比较（柱体正负 ≡ DIF/DEA 关系）、lagBars 0～5、abs 变换、显式 cross 容差边界 + withinBars 1～5、连续 N 展开为 N 个原子比较（N+1 根需求）、周期内 / 周期间 AND-OR 三值真值表、historyTail 最近 10 根、v1→v2 确定性幂等迁移 + 损坏/未知版本保护、账本结构未改
- 失败记录：无（v1.0 测试曾修正一次浮点边界取值，未降断言）
- 未覆盖：真实 ETF 样本容差敏感性待 P2/P3 真实日线数据

### P1
- 状态：IN_PROGRESS
- 实现 SHA：a57e342（`scripts/etf-screener/fetch-universe.mjs`）
- 已验证：东方财富 clist `b:MK0021,b:MK0022` 返回约 1430 只场内 ETF；`f12=代码 / f14=名称 / f13=市场（1=沪市/0=深市）`；验证日期 2026-12-06
- blocker / 未覆盖：上交所 / 深交所官方列表接口仍未定位并实测；assetClass / marketScope / listingDate / instrumentStatus 仍为 unknown，需要官方来源补充；P1 指数基准元数据须逐字段保留 source/evidence，缺失为 pending，不得按名称推断
  - 2026-12-06 curl 实测：SSE `query.sse.com.cn/commonQuery.do` 可达并返回结构化 JSON 封套（POST/GET 皆通），sqlId `COMMON_SSE_ZQPZ_HQ_FUND_LIST` 被识别但 `result:null / total:0`（需正确 sqlId 或隐秘 `validateCode` 参数）；SZSE `www.szse.cn/api/report/ShowReport?SHOWTYPE=JSON&CATALOGID=1945` 返回 50x 维护页。下一步需经浏览器侦察两所基金列表页的真实 XHR（web-access/Scrapling）拿到权威 sqlId/catalogid，不得靠猜 sqlId
  - 2026-12-06 Scrapling 实抓补充：SSE 基金列表页 `www.sse.com.cn/assortment/fund/list/` 为服务端渲染 HTML 表格，页面 HTML 内无 sqlId/commonQuery 数据调用（`DataUrl` 仅是翻译接口 `channelDataUrl`）；SZSE 产品列表页 `www.szse.cn/market/product/list/index.html` 返回空 body（JS 渲染）。官方向要么做 HTML 解析、要么从渲染后网络面板抓真实数据 URL

### P2
- 状态：IN_PROGRESS
- 实现 SHA：a57e342（`src/etf-screener/history.ts` + `scripts/etf-screener/fetch-history.mjs`）
- 已验证：东方财富 `push2his` 使用 `klt=101, fqt=0, lmt<=1000`；以 `end` 参数向前翻页，下一页边界为本页最早交易日减一天；单只 510300 实测取得 2000 根，日期范围 2018-09-04 至 2026-12-04；当时 `node --check` 通过、全量 206 测试通过
- 已有纯函数：分页边界、分页合并 / 重叠冲突检测、缓存键构造（0493321 起含 assetType/timeframe，对齐 v1.2 §C）；`batch.ts`（30526d5）新增 `mapLimit` 有界并发 + 逐只失败隔离、`planResume` 断点续跑；`scan-batch.live.test.ts`（9756893）落地全市场批量 → confirmed 快照管线（有界并发 / resume / 逐只隔离 / 静态 JSON 发布）
- blocker / 未覆盖：全市场 1430 只真实批量仍受阻于列表源（见下）；缓存持久化目前是扁平 `history-*.json` + resume，无版本溯源/失效；受限并发下对 429/5xx/错代码的逐源测试仍待验；腾讯 320 根之外、百度历史深度和复权语义仍未验证

### P3
- 状态：IN_PROGRESS
- 已有实现：`aggregate.ts`（周线周一键 / 月线 YYYY-MM 键聚合）、`snapshot.ts`（复用现有 `macd.ts` 输出 DIF / DEA / histogram / difMinusDea）、`scan-engine.ts`（从单只 ETF 日线构建三周期 EtfScanRow / EtfScanSnapshot）
- 实现 SHA：`aggregate.ts` / `import-plan.ts` 既有记录为 c8b1788；当前 main 上 `snapshot.ts` blob `cc9a27c7cb96cab8d835bce8cb730e0760d3b179`，`scan-engine.ts` blob `2d5e168b8cc44b7bfe153900fc29cf89cfa13bdd`
- 验证：`aggregate.test.ts` 19 passed（30526d5 增补跨年周 / 月末周末 / 次月首交易日 / 数据缺口 / 未来 K 线不改过去）；`snapshot.test.ts` 5 tests；`scan-engine.test.ts` 3 tests；`real-data.live.test.ts` 1 passed（ETF_LIVE=1 实测 5 只真实 ETF：日线 1000 根 → 周线 211 根 / 月线 51 根，historyTail=10，MACD 计算成功，产出 `dist-etf-screener/confirmed-scan.live.json`）；`aggregate-direct.live.test.ts` 1 passed（4838e8b：沪深300 / 创业板 / 证券 3 只 ETF 各对齐周线 100 根 + 月线 26 根，378 组收盘价与直连 klt=102/103 全一致，0 不一致）
- 当前快照范围：每周期最新 DIF / DEA / histogram / difMinusDea + 最近 10 根 historyTail（fe2bc71，满足 v1.1 lag / 连续 N 条件需求）
- blocker / 未覆盖：交易日历判定机制已落地（ab9b1f，`trading-calendar.ts` 周末/法定假/调休补班），但节假日数据源未接入；逐根对照已用真实数据关闭（378 组全一致）

### P4
- 状态：IN_PROGRESS
- 实现 SHA：fe2bc71（`ScannerPage.tsx` 切 schema v2）+ 48164af（逐行加入）
- CI / 验收 URL：本地 `npx playwright test` 51 passed（scanner.spec：空配置阻止 / 预设求值 / 改条件不触发行情请求）
- 失败记录：无
- 未覆盖：窄屏 / Tauri WebView 打包产物回归；连续 N、cross 的图形编辑仍需在 UI 中补齐（当前可配置 compare 与 cross）

### P5
- 状态：IN_PROGRESS
- 实现 SHA：f9ee49a（`group-by-index.ts`）+ 01e9f88（`ScannerPage.tsx` 分组视图）
- 验证：`group-by-index.test.ts` 5 用例通过（同指数不同名称归组 / indexCode·returnType·currency·fxHedged·方法版本任一不同不并组 / strategy·replication 不拆组 / 缺失·冲突·待核验·字段不完整→待核实 / 不按名称或代码前缀归组）；e2e 新增分组视图回归（同指数不同名称归同组、无基准进待核实、同组显示全部判定态）；全量 Playwright 52 通过；`npm test` 247 passed
- 失败记录：无（修正「分组视图按判定态过滤致同组漏显示 no_match」语义 bug：分组基于仅搜索过滤的全集）
- 未覆盖：指数元数据可靠来源仍待 P1 核验（当前 benchmark 来自快照，未核验进待核实区）

### P6
- 状态：IN_PROGRESS
- 实现 SHA：c8b1788（`planFundImports`）+ 48164af（逐行「加入」按钮，用户可从任意 overall 主动加入）
- 验证：本地 `import-plan.test.ts` 10 passed；E2E 覆盖加入入口
- blocker / 未覆盖：端到端写入 `AppData.funds` 后 JSON 备份与账本 CRUD / 盈亏回归需打包产物实测

### P7
- 状态：IN_PROGRESS
- 实现 SHA：f9ee49a（`preview.ts`）
- 验证：`preview.test.ts` 4 用例通过（晚于确认最后一根→生成 / 不覆盖确认 K 线 / 非法价拒绝 / isProvisionalNewer）；`npm test` 228 passed
- 失败记录：无
- 未覆盖：交易时段轮询、限流/退避、可信时间判定（交易日历）、三周期同源预览、缓存隔离

### P8
- 状态：IN_PROGRESS
- 实现 SHA：9756893（`scan-batch.live.test.ts`）+ 59672c8（`snapshot-publish.ts`）
- 验证：`ETF_LIVE=1 ETF_BATCH_SAMPLE=1 ETF_BATCH_LIMIT=3` 端到端产出 `dist-etf-screener/confirmed-scan.json`（mode=confirmed、日线 2000/周线 422/月线 100/historyTail 10）；`snapshot-publish.test.ts` 5 用例（结构校验 / 校验和决定论 / same-asOf 幂等 noop / same-asOf 冲突 / 更旧拒）；`npm test` 全量 243 passed / 5 skipped
- 发布目标（2026-12-06 裁决）：静态快照文件，用户自行刷新获取，无常驻服务、无轮询
- 失败记录：无
- 未覆盖：交易日历调度（收盘确认，机制 ab9b1f 已落地、假日数据源待接）、失败保留上次成功结果并标 stale、JSON 发布与回滚、连续多次真实运行记录

### P9
- 状态：IN_PROGRESS
- 实现 SHA：f9ee49a（`product-compare.ts`）
- 验证：`product-compare.test.ts` 9 用例通过（日度收益 / 对齐非同步跳过不填零 / 跟踪偏离符号·绝对值·n / 观测不足·同日期冲突→undefined / 跟踪误差 std×sqrt(252) / 折溢价参考值 0 拒绝 / 跨境参考值 staleness / 年化）；`npm test` 228 passed
- 失败记录：无
- 未覆盖：产品资料源（复权净值总收益 / 费率 / AUM / 流动性 / IOPV）尚未核验接入；年化因子 252 为候选值，P9 开工前须统一锁定；策略 / 复制方式分层展示

## 当前已知阻断 / 未验证项

- 上交所 / 深交所官方 ETF 列表自动化接口及参数尚未实测成功；东方财富 clist `b:MK0021,b:MK0022` 已实测约 1430 只场内 ETF，但不能替代交易所官方来源。2026-12-06 curl 探测：SSE `query.sse.com.cn/commonQuery.do` 可达（结构化 JSON），但 sqlId `COMMON_SSE_ZQPZ_HQ_FUND_LIST` 返回空（result:null/total:0）；SZSE report API 返回 50x 维护页。正确 sqlId/catalogid 待浏览器侦察核实。
- 东方财富 `push2his` 的 `end` 分页已在单只 510300 上实测至 2000 根（2018-09-04 至 2026-12-04）；缓存持久化（扁平 `history-*.json`）、断点续跑、有界并发、逐只失败隔离和全市场批量管线已由 `scan-batch.live.test.ts`（9756893）落地。
- 2026-12-06 外部源临时故障（§14.2 BLOCKED）：`push2.eastmoney.com/api/qt/clist/get` 列表接口从本机连接被重置/空返回（DNS 可达，push2his 历史接口同一时刻正常），故全市场 1430 只真实批量暂无法跑通；样本兜底（`ETF_BATCH_SAMPLE=1`）已验管道，恢复后重跑全量。
- 腾讯 320 根之外的历史深度、百度历史覆盖及不复权语义尚未验证；多来源是否完全符合统一不复权口径也尚未验证。
- 指数基准 metadata、净值总收益、费率、规模、盘口 / IOPV 等产品资料源尚未完成核验，归入独立 P9；P1 只允许保存有证据的可空基准字段。
- 扫描 JSON 发布目标已定（2026-12-06 裁决）：静态快照文件，用户自行刷新获取，无常驻服务、无轮询。
- P0 v1.1 的规范化柱体比较、lag/abs/cross、连续 N、AND-OR、historyTail 和 v1→v2 迁移已于 fe2bc71 落地并测试通过；仅真实样本容差敏感性仍待 P2/P3 真实数据。
- P3 聚合、snapshot（含 historyTail）、scan-engine 纯函数和 P6 ImportPlan 纯函数已有实现；P0 条件模型 v2、v1→v2 迁移、P4 筛选 UI、P6 逐行加入 UI 已落地。确认扫描、全市场批量、官方股票池、指数分组、盘中预览和调度仍未完成。
- P0～P9 的阶段状态以本台账表格为准；文档更新本身不代表功能完成。
