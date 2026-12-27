# A 股证券扫描执行台账（ETF + 股票）

> 权威实施依据：[ETF 多周期指标扫描执行手册](ETF_SCANNER_EXECUTION_HANDBOOK.md)  
> 历史源码核验基线 SHA：14ea2a0059cb542839665d8c66cf9e4af7c39bb8  
> v1.1 文档分支起点 main SHA：607e603b080e0e52243b6bec76c5601769fde580  
> 当前校准基线 main SHA：00b75ac71c612fc4839d71bb83e9d82269721599\
> 当前状态：main 已落地 ETF 官方池/分类元数据、历史缓存与 Provider 回退/限流冷却、周月聚合与 MACD、ETF MACD 条件与 MaVolume/TurtleTrade、ETF 同指数分组、手动刷新/取消/失败隔离；RPS 基准池生产接入、股票池/复权、P6 端到端与原生持久化、P7 生产接入、P9 产品数据、main 精确 SHA 下 SSE 与 SZSE 官方证券池同时完成真实端到端抓取的全池证据仍为 MISSING；未合并 PR 均不计入 main PASS\
> v1.2 基线 main SHA：c48cbac4434230d3f444cc4d13d73d76f337d2c9  
> 更新时间：2026-12-28（上次：2026-12-27；2026-12-28 增量见文末）

本文件跟踪 A 股股票与沪深场内 ETF 扫描器。状态不能仅凭文档或口头报告更新；PASS 必须有准确 commit SHA、GitHub Actions / 专项验收 URL 和测试范围。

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

| 阶段 | 当前状态 | v1.2 主要交付 | 完成门槛 |
|---|---|---|---|
| P0 数据契约与条件模型 | IN_PROGRESS（main ETF v1.1 条件模型 PASS；v1.2 股票契约未完成） | 保留 MACD v2 条件模型；预留 assetType；冻结 ETF 口径与股票扩展边界 | v1.1 既有测试证据保留；v1.2 资产身份、结果状态和股票复权启用门槛需补契约与测试 |
| P1 证券池 | IN_PROGRESS（main ETF 官方池 PASS；股票池未实现） | 先完成沪深 ETF 池；ETF P0-P4 验收后再扩展 A 股股票池及过滤配置 | ETF 官方列表与元数据证据；股票证券池、ST/北交所/退市整理期/新股配置单独验收 |
| P2 历史数据与缓存 | IN_PROGRESS（main ETF 缓存/回退实现与单测已合入；实时全池验收 MISSING；股票复权未做） | 日线历史、缓存、全局限流、进度、取消、断点续跑；后续接入股票和 Provider 适配 | 缓存键完整；同源同复权；股票复权研究；BaoStock 实测准入 |
| P3 周月聚合与指标 | IN_PROGRESS（main ETF 聚合/指标 PASS；股票复权未做） | 先完成 ETF 同源日线聚合、MACD、historyTail；股票启用需先冻结复权 | 真实数据逐根对照、周期确认、历史深度与数据质量测试 |
| P4 条件与策略配置 | IN_PROGRESS（main ETF MACD + MaVolume/TurtleTrade PASS；RPS/HighTightFlag/股票策略未接入） | 保留 ETF MACD 条件 UI；后续增加策略注册表、资产适用性及股票/ETF 独立参数 | 条件本地重算；策略算法版本、所需字段/指标/历史长度和逐根测试 |
| P5 统一入口、结果视图与 ETF 同指数分组 | IN_PROGRESS（main ETF 分组 PASS；股票/ETF 统一入口 MISSING；#335 未合并） | 单页股票/ETF 多选、单次刷新、双池独立进度与统一 SecurityScanRow；同指数分组仍仅 ETF | 空选择阻止；资产池与策略隔离；双池共用限流器；ETF 分组不排名 |
| P6 用户自主加入我的基金 | IN_PROGRESS（main 生产写入路径 + 单测；端到端幂等/原生证据 MISSING；#126 HOLD） | 仅用户主动将 ETF 加入基金账本；股票结果只展示 | 股票不调用 newFund；ETF 不覆盖既有 Fund；账本 CRUD / 备份回归 |
| P7 可选手动盘中预览 | IN_PROGRESS（仅纯函数/测试；生产调用与数据源 MISSING） | 仅用户主动刷新临时行情；不轮询 | provisional 隔离、不覆盖确认数据、可信时间与三周期同源 |
| P8 手动刷新完整性验收 | IN_PROGRESS（main 手动刷新/取消/失败保留代码 + E2E；实时全池性能验收 MISSING） | 手动刷新、进度、取消/恢复、失败隔离、性能和数据一致性 | 不含定时扫描、后台调度、飞书推送或市场扫描 Actions schedule |
| P9 同指数 ETF 产品质量比较 | IN_PROGRESS（仅 product-compare 纯函数/测试；生产调用和产品数据源 MISSING） | 独立 ETF 产品质量比较 | 仅 ETF；产品数据源与算法口径核验；不使用 MACD 排名，不阻塞 P0-P8 |

## 阶段证据

> 说明：下方 2026-12-06 至 2026-12-18 的小节是保留的历史证据与失败记录，不删除；其中已被后续 main 合并覆盖的阻塞结论只作历史，最新状态以本表及文末“2026-12-27 校准”节为准。

### P0
- v1.1 历史状态：PASS（该结论只覆盖 v1.1 MACD 条件模型范围；真实样本容差敏感性按 §13 留待 P2 真实日线）
- v1.2 当前状态：IN_PROGRESS（股票 / ETF 统一资产契约、股票复权门槛和手动刷新边界尚需实现与验收）
- 已完成实现 SHA：fe2bc71（`types.ts` / `filter.ts` / `migration.ts` / `snapshot.ts` / `presets.ts` v2；`ScannerPage.tsx` 与 e2e fixture 切 schema v2）
- 历史验证：`npm test` 210 passed（2 skipped）；`npx tsc -b` 通过；`npx playwright test` 51 passed
- v1.1 已验证内容：histogram÷2 规范化比较（柱体正负 ≡ DIF/DEA 关系）、lagBars 0～5、abs 变换、显式 cross 容差边界 + withinBars 1～5、连续 N 展开为 N 个原子比较（N+1 根需求）、周期内 / 周期间 AND-OR 三值真值表、historyTail 最近 10 根、v1→v2 确定性幂等迁移 + 损坏/未知版本保护、账本结构未改
- 失败记录：无（v1.0 测试曾修正一次浮点边界取值，未降断言）
- 未覆盖：真实 ETF 样本容差敏感性待 P2/P3 真实日线数据

### P1
- 状态：IN_PROGRESS
- 实现 SHA：a57e342（`scripts/etf-screener/fetch-universe.mjs`）
- 已验证：东方财富 clist `b:MK0021,b:MK0022` 返回约 1430 只场内 ETF；`f12=代码 / f14=名称 / f13=市场（1=沪市/0=深市）`；验证日期 2026-12-06
- 完整性保护：PR #13（合并 SHA `860c3e2292819a096674cded1c3e4da35907a2bf`）将列表解析器升为 `clist-v2`，增加分页总数稳定、空页 / 超页 / 页容量、代码唯一性、名称和市场代码校验；异常时拒绝生成快照。新增脚本测试已纳入 `npm test`，PR 检查及合并后 main CI（run `47636400828`）均 PASS。该证据只证明解析完整性保护，不证明当前 Eastmoney 实时列表持续可用，也不替代交易所官方证券池。
- blocker / 未覆盖：上交所 / 深交所官方列表接口仍未定位并实测；assetClass / marketScope / listingDate / instrumentStatus 仍为 unknown，需要官方来源补充；P1 指数基准元数据须逐字段保留 source/evidence，缺失为 pending，不得按名称推断
  - 2026-12-06 curl 实测：SSE `query.sse.com.cn/commonQuery.do` 可达并返回结构化 JSON 封套（POST/GET 皆通），sqlId `COMMON_SSE_ZQPZ_HQ_FUND_LIST` 被识别但 `result:null / total:0`（需正确 sqlId 或隐秘 `validateCode` 参数）；SZSE `www.szse.cn/api/report/ShowReport?SHOWTYPE=JSON&CATALOGID=1945` 返回 50x 维护页。下一步需经浏览器侦察两所基金列表页的真实 XHR（web-access/Scrapling）拿到权威 sqlId/catalogid，不得靠猜 sqlId
  - 2026-12-06 后续直接 HTTP 复核（Windows 终端，User-Agent=Mozilla/5.0）修正前述初步判断：
    - SSE ETF 列表页 `https://www.sse.com.cn/assortment/fund/etf/list/` 返回 HTTP 200、HTML 26,170 bytes；页面包含分类控件和空表格骨架，原始 HTML 未包含样本代码 510050 / 159915，不能按静态 SSR 表格直接解析。页面加载 `/xhtml/js/app/sse_menufun_2021.js`、`/xhtml/js/app/main_2021`、RequireJS 等脚本；真正数据模块 / 请求 URL 尚未定位。
    - SZSE 投资者基金入口 `https://investor.szse.cn/fund/dynamic/index.html` 返回 HTTP 200、HTML 67,808 bytes；页面导航指向官方 ETF 列表 `https://investor.szse.cn/fund/marketdata/etf/index.html`。该 ETF 列表页返回 HTTP 200、HTML 10,660 bytes，但只有 `data-s-catalog-id="fund_etf"`、空 `data-s-data-url` 的 report 容器及脚本引用，没有 ETF 代码行；数据需由前端报表模块加载。对 `investor.szse.cn/modules/report/js/report_new.js` 的直接探测返回 404 页面，不能据此推断正确脚本主机 / 路径。
    - 结论：两所官方页面可达，但本轮没有取得可解析的完整官方证券列表或可复现的数据接口；P1 官方列表来源继续 UNKNOWN / BLOCKED。不得把 HTTP 200、页面导航或代码区间规范当作完整在市 ETF 清单。下一步必须从浏览器实际加载的脚本 / XHR 追踪数据 URL，再对比分页、总数、沪深样本代码和在市状态。

### P2
- 状态：IN_PROGRESS
- 实现 SHA：a57e342（`src/etf-screener/history.ts` + `scripts/etf-screener/fetch-history.mjs`）
- Tauri 宿主审计：PR #12（合并 SHA `cf03b6c119f5979c7e22cf9f223d6272740a61f2`）新增 `docs/TAURI_MARKET_DATA_RUNTIME_AUDIT.md`。当前 Cargo 未声明 HTTP 插件 / reqwest，Rust Builder 未注册行情 native command，capability 未授权 Tauri HTTP 插件；Native HTTP = MISSING。WebView fetch 及 Windows / Android 实包请求能力 = UNKNOWN，尚无目标平台实测，不得把开发浏览器可用等同于桌面 / Android 可用。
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
- 实现 SHA：f9ee49a（`group-by-index.ts`）+ 01e9f88（`ScannerPage.tsx` 分组视图 + e2e）
- 验证：`group-by-index.test.ts` 5 用例通过（同指数不同名称归组 / indexCode·returnType·currency·fxHedged·方法版本任一不同不并组 / strategy·replication 不拆组 / 缺失·冲突·待核验·字段不完整→待核实 / 不按名称或代码前缀归组）；e2e 新增分组回归（同指数不同名归同组、无基准进待核实、同组显示全部判定态）；全量 Playwright 52 通过；`npm test` 248 passed
- 失败记录：无（修正「分组视图按判定态过滤致同组漏 no_match」语义 bug：分组基于仅搜索过滤的全集）
- 未覆盖：指数元数据可靠来源仍待 P1 核验（当前 benchmark 来自快照，未核验进待核实区）；单页股票/ETF 多选入口与统一 SecurityScanRow 为 v1.2 股票扩展后置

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
- 未覆盖：手动触发预览的数据源、可信时间判定（交易日历）、三周期同源预览、缓存隔离；不得实现交易时段自动轮询

### P8
- 状态：IN_PROGRESS
- 实现 SHA：9756893（`scan-batch.live.test.ts`）+ 59672c8（`snapshot-publish.ts`）
- 验证：`ETF_LIVE=1 ETF_BATCH_SAMPLE=1 ETF_BATCH_LIMIT=3` 端到端产出 `dist-etf-screener/confirmed-scan.json`（mode=confirmed、日线 2000/周线 422/月线 100/historyTail 10）；`snapshot-publish.test.ts` 5 用例（结构校验 / 校验和决定论 / same-asOf 幂等 noop / same-asOf 冲突 / 更旧拒）；`npm test` 全量 243 passed / 5 skipped
- 历史实现形态（2026-12-06）：静态快照文件管线可供手动读取；该记录不授权定时生成、后台调度或常驻服务，v1.2 最终运行时按 Tauri 宿主能力审计
- 失败记录：无
- 未覆盖：手动刷新完整性、取消/恢复、失败保留上次成功结果并标 stale、JSON/本地快照一致性与回滚；不实施收盘调度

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
- 扫描数据采用用户手动刷新；不运行常驻服务、定时任务或轮询。Tauri 运行时审计已完成源码核验，但 WebView fetch 与 Windows / Android 实包网络请求仍为 UNKNOWN；静态快照管线不能据此认定为最终运行时交付。
- P0 v1.1 的规范化柱体比较、lag/abs/cross、连续 N、AND-OR、historyTail 和 v1→v2 迁移已于 fe2bc71 落地并测试通过；仅真实样本容差敏感性仍待 P2/P3 真实数据。
- P3 聚合、snapshot（含 historyTail）、scan-engine 纯函数和 P6 ImportPlan 纯函数已有实现；P0 条件模型 v2、v1→v2 迁移、P4 筛选 UI、P6 逐行加入 UI 已落地。确认扫描、全市场批量、官方股票池、指数分组、盘中预览和调度仍未完成。
- P0～P9 的阶段状态以本台账表格为准；文档更新本身不代表功能完成。


## v1.2 设计基线与新增验证状态

本节记录 v1.2 设计已批准的边界，不代表新增能力已实现。准确实现状态仍由上方阶段表和下方证据决定。

### 已冻结的产品约束

- 一个扫描入口、一个股票/场内 ETF 多选器、一次手动刷新；空选择阻止执行。
- 股票池和 ETF 池分别维护；只加载用户选择的池；同时选择时两池进度、失败、结果独立。
- 两池共用全局限流器、缓存适配器和取消/恢复机制。
- 策略先按 assetType 过滤；N/A 不执行、不进入 AND/OR、不计命中统计。
- 结果统一为 SecurityScanRow；ETF 专属元数据可选；股票只展示，只有 ETF 可由用户主动加入基金账本。
- 同指数分组和产品质量比较仅适用于 ETF。
- 不做定时扫描、后台调度、市场扫描 Actions schedule、消息队列或飞书推送。
- 现有 ETF MACD / BOLL 数据口径保持不复权；股票复权须独立评估 none/qfq/hfq 后才允许启用股票指标。
- BaoStock 为未启用候选源。ETF、北交所、成交量单位、复权字段和 Python sidecar 均未实测前不得宣称支持。
- Sequoia-X 的具体策略与代码行为不作为已核实事实；仅在实际检查源码并提取数学定义后，允许用 TypeScript 独立实现和测试。个人本地使用不把许可证审查作为当前阻塞项。

### 新增事实核验与阻断项

| 项目 | 状态 | 处理规则 |
|---|---|---|
| A 股股票池覆盖（含北交所） | UNKNOWN | 逐数据源实测；不得硬编码证券总数或假定 BaoStock 覆盖 |
| 股票复权口径 | UNKNOWN | 比较不复权/前复权/后复权真实样本；冻结前不启用股票指标 MATCH |
| BaoStock 股票 / ETF 覆盖 | UNKNOWN / NOT_ENABLED | 完成覆盖、字段、单位、复权和历史连续性对照后再准入 |
| Python sidecar 运行时 | NOT_APPROVED | 未经用户明确接受不引入产品运行时 Python 依赖 |
| Tauri Windows / Android 行情网络能力 | Native HTTP=MISSING；WebView fetch=UNKNOWN | 见 `docs/TAURI_MARKET_DATA_RUNTIME_AUDIT.md`；先完成 Windows / Android 同 URL 实测，不得擅自引入常驻 Node 服务 |
| RPS 基准池与最低覆盖率 | UNKNOWN | 完整基准池、有效样本、覆盖率阈值冻结前不启用 RPS |
| 股票策略参数 | NOT_STARTED | 与 ETF 分开配置；每项数学定义、单位、历史长度和逐根测试齐备后接入 |

### v1.2 基线提交

- 文档分支起点：main SHA c48cbac4434230d3f444cc4d13d73d76f337d2c9。
- 本次仅修改执行文档，不修改扫描器功能代码。
- 文档分支提交、PR、CI 和合并状态以本次 PR 实际记录为准；不得把文档合并写成 P0-P9 功能 PASS。


## 2026-12-06：P0 集成复核增量记录

本节为本轮合并后的证据补充，不覆盖上文历史记录，也不改变 P0 的阶段门槛。

### 已合并的 P0 子范围

| PR | 合并 SHA | 变更范围 | 当前可确认的证据 |
|---|---|---|---|
| #16 | `6e9f0ec8da7a495174c8e1556bad41dc4cddc110` | `strategy-readiness.ts` 与对应测试；资产适用性、参数/字段/指标/历史长度/source/staleness 门禁；UNKNOWN 不执行 executor | 合并后 main SHA 的 Frontend Checks 与 Native App Build 均 PASS（run `47642504853`、`47642504857`）；长期签名 Android release 按 workflow 条件 SKIPPED |
| #17 | `e6043f8045bd9a1aabd3097363128b793e96d350` | 新增 opt-in 真实 ETF 容差敏感性测试工具；不改变生产默认容差 `1e-4` | PR Head 的单测/构建、E2E、Android smoke、Windows installer 检查均 PASS；合并后 Frontend Checks PASS（run `47645748608`）；合并后 Native App Build run `47645748667`：Android ARM64 ephemeral-signed smoke APK PASS；Windows desktop installer PASS；Android ARM64 signed release 按 workflow 条件 SKIPPED |
| #18 | `fb9212758e3166e19f9b1305df93b28589921c20` | 新增配置持久化、快照内存隔离、账本/JSON 备份边界 E2E | PR Head 的单测/构建与 E2E PASS；合并后 main Frontend Checks PASS（run `47645762996`）。该 PR 只改 E2E 测试文件，本 SHA 没有对应 Native App Build run |

### 当前准确主线（PR #21 合并后复核更新）

- 当前 main SHA：`1eb3d31db4a742f510fdb85994d551b89720ce46`（PR #21 squash merge）。
- 该 main SHA 的 Frontend Checks：run [47649779792](https://github.com/just2512/fund-boll-ledger/actions/runs/47649779792)，终态 SUCCESS：
  - Unit tests and production build：PASS（单测、BOLL/MACD history reuse benchmark、type-check / production build、执行契约与技术状态需求矩阵）。
  - Browser end-to-end regression：PASS（Playwright E2E）。
- 该 SHA 的 push workflow runs 复核仅发现 Frontend Checks run `47649779792`；没有发现对应 Native App Build push run。PR #21 为文档证据纠偏变更，不将其他 SHA 的 Native run 冒充当前 SHA 验收。
- PR #17 合并 SHA `e6043f8045bd9a1aabd3097363128b793e96d350` 的 Native App Build run `47645748667` 仍只证明该历史 SHA：Android ARM64 ephemeral-signed smoke APK PASS、Windows desktop installer PASS、Android signed release 按 workflow 条件 SKIPPED。
- PR #10 合并基线 `19835059bb6302c34130c7cebeb155f6be0ad3f9` 的历史 Frontend / Native 必需检查证据继续保留，但不覆盖当前 main SHA。

### P0 尚未关闭的事项

- **真实行情容差敏感性实测：MISSING。** PR #17 只提交了 opt-in 测试工具；尚无 `ETF_TOLERANCE_LIVE=1 npx vitest run src/etf-screener/tolerance-sensitivity.live.test.ts` 的真实执行输出。必须取得 5 只 ETF × 日/周/月的请求时间、有效 bar 数、as-of 日期及容差分类对照结果，才能将该子项改为 PASS。
- **生产策略调用链接入状态：MISSING（单独跟踪，不作为本轮 P0 容差验收的替代项）。** PR #16 交付的是独立 readiness helper；当前 ETF 扫描主流程仍是既有 MACD 条件筛选，尚无通用策略注册表消费该 helper。资产策略统一执行属于后续策略执行阶段，不能把 helper 单测写成生产接入 PASS。
- 因上述未完成项，P0 继续保持 **IN_PROGRESS**；不得把 PR 合并或普通 CI 通过解释为 P0 完成。
- 本轮没有启动 P1-P4 股票扩展；没有启用 BaoStock、定时扫描、飞书推送或股票账本写入。


### 2026-12-06：PR #21 合并后主线证据纠偏

- PR #21 squash merge 后 main SHA：`1eb3d31db4a742f510fdb85994d551b89720ce46`。
- 合并后 main Frontend Checks run [47649779792](https://github.com/just2512/fund-boll-ledger/actions/runs/47649779792) 终态 SUCCESS：Unit tests and production build、Browser end-to-end regression、执行契约与技术状态矩阵、BOLL/MACD history reuse benchmark 均 PASS。
- 当前 SHA 未发现 Native App Build push run；本次台账仅文档修订，不将历史 SHA 的 Native 结果移作当前 SHA 证据。
- P0 真实行情容差敏感性实测仍为 MISSING；普通 CI 对 opt-in live test 的默认跳过不构成实测证据。P0 保持 IN_PROGRESS。
- PR #14 的 P1/P2 运行时证据已从其旧 head 提取；旧 PR 已关闭，不再作为可合并候选。有效证据已并入本台账。


## 2026-12-08：P2 取消边界与 P4 MACD 简化界面集成记录

本节以当前 main 基线 `51a61a714c9cba255e1a28c3474de22f3de28a23` 为起点，补充本轮实际合并记录；不覆盖真实行情、设备运行时或阶段整体验收门槛。

### 已合并代码

| PR | 合并 SHA | 实际变更 | 准确 PR-head CI |
|---|---|---|---|
| #142 | `e67ffb6c766081a2e83dc46fbf7d9adab3a0dff3` | P2：缓存读取失败或延迟返回后，如果扫描已取消，则不再启动实时行情回退；未取消时仍保留原有回退行为。 | Frontend run `48061134481` SUCCESS；Native run `48061134082` SUCCESS |
| #143 | `f14b160fb7c5bf3ff64c9b20d9bef7fba598732d` | P4：补充 histogram H/2 归一化、epsilon 严格边界和最近 N 对 cross 检查的回归测试；仅修改 filter.test.ts。 | Frontend run `48064535805` SUCCESS；Native run `48064535525` SUCCESS |
| #139 | `51a61a714c9cba255e1a28c3474de22f3de28a23` | P4：MACD 条件界面简化；连续柱体变化编译为 N 个相邻比较；保留旧配置执行语义，禁止新规则选择 legacy 占位项。 | Frontend run `48066256559` SUCCESS；Native run `48066256506` SUCCESS |

### 合并后主线验收

- 合并后 main：`51a61a714c9cba255e1a28c3474de22f3de28a23`。
- Frontend Checks run `48070321872`：Unit tests / execution contract / upgrade contract / benchmark / production build 已 SUCCESS；Browser E2E 仍 IN_PROGRESS，不能标记整体 PASS。
- Native App Build run `48070321865`：Windows installer 与 Android ARM64 smoke 正在执行；signed release 按 workflow 条件 SKIPPED。最终状态以该 SHA 对应 job 终态为准。
- PR-head 的绿色 CI 不替代合并后 main SHA 的完整验收。

### 阶段状态修正

- P2：取消后的缓存回退缺陷已合并；P2 整体仍 IN_PROGRESS，缓存完整性、恢复、真实数据覆盖和运行时验收不得由此推定完成。
- P4：MACD 简化条件界面和 cross 关键边界测试已合并；P4 整体仍 IN_PROGRESS，需继续核对手册规定的所有业务条件、历史配置兼容和目标 WebView 表现。
- P0：真实 ETF 容差敏感性仍 IN_PROGRESS。2026-12-08 的 15 个样本/周期组显示候选 `epsRel=1e-4` 存在分类敏感性；没有授权据此直接更改生产默认值。
- P1：官方 SSE/SZSE 拉取代码已存在 PR #129，但 316 个官方独有代码与 24 个 Eastmoney-only 代码的逐项解释、上市状态语义和同步快照仍未完成；官方抓取器不得接入生产默认池。PR #129 相对本轮 main ahead 18 / behind 7，必须先同步并对新 head 重新验收。
- P1 Tauri 运行时：PR #123 的原生 HTTP 实现已具备 PR-head CI 证据；OPPO Find N2R 的 App 内请求曾触发 reqwest connection reset，不能据此证明行情请求成功。SSE/SZSE App 路径成功及 in-flight AbortSignal 取消仍为 MISSING / UNKNOWN。
- P0～P4 的阶段状态均不得因本轮三个 PR 合并而整体标记 PASS；股票池、BaoStock、定时扫描、后台轮询、飞书推送和股票账本写入仍不在当前实施范围。

### 下一批并行工作边界

- 远端：继续复核 PR #123 / #129 的分支差异与 CI；只在解决真实依赖后同步分支，不以强制合并处理 behind。
- 本地 Claude Code：执行真实 ETF 容差敏感性重抓、官方名单 316/24 差异逐项核验、Windows/Android App 路径 HTTP 与取消测试；记录原始请求参数、源端日期、返回行数和失败原文。
- 远端实现与本地数据验收分离；真实数据未取得时保持 MISSING / UNKNOWN，不以 fixture 或 CI 替代。



## 2026-12-08：P0/P1 最新实测与取消可测性增量

本节基于 main `f6dc595a17ce2af52cf8bd8cecdb726c1eecfeeb` 及用户提供的本轮设备/真实数据结果。只修正证据状态，不降低原验收门槛。

### P0 容差敏感性

- 15 组样本/周期容差敏感性执行：**PASS（执行完成）**，以本轮用户提供的实测报告为证据。
- 生产默认 `epsRel=1e-4` 的正确性：**UNKNOWN**。分类对候选容差敏感，但尚无 ground truth 与误判判据；不得据此调整默认值或宣称策略正确性通过。
- 因默认值正确性仍是必需决策，P0 阶段保持 IN_PROGRESS。

### P1 官方 ETF 名单与 App 原生 HTTP

- 官方名单历史成功抓取证据：SSE 941、SZSE 781、Eastmoney 1430；SSE official-only 169、Eastmoney-only 24；SZSE official-only 147、Eastmoney-only 0；合计 official-only 316、Eastmoney-only 24，跨交易所重复 0。
- 上述 316/24 是不同来源集合差异，不等于上市/退市状态。SSE 缺少 snapshot date，SZSE 有日期，非同步快照不能支持 ACTIVE 推断；逐项解释与状态语义仍未闭环。
- 本轮 SSE 重抓两次均因服务端连接重置失败（用户报告：101.226.30.206:443，收到 428B 后对端关闭，bytesRead=0）。这是本轮数据获取失败，不推翻此前成功抓取，也不能用历史数据冒充本轮重抓成功。
- OPPO Find N2R 真机证据：`isTauri() === true`，请求由 Rust reqwest 路由发出；连接重置时错误以 reqwest `error sending request for url` 形式展示。**Native HTTP 路由与错误透传：PASS（路由/错误处理子项）**；Eastmoney 成功访问、SSE/SZSE 官方名单在 App 内成功访问：仍 MISSING。
- PR #129 的官方名单 fetcher 仍未接入生产手动扫描 UI，且明确保持非默认数据源。扫描页没有触发入口，因此不能把 App 路径请求验收标为 FAIL；状态为 MISSING（无产品触发路径）。本节不授权增加按钮或接入默认池。
- AbortSignal 原生 in-flight 取消：UNKNOWN。设备端 Eastmoney 请求在 0.13–0.18s 内 reset，现有重试窗口约 1.3s，未形成可稳定命中的进行中请求窗口；adb 坐标点击还受取消按钮触控区域偏小影响。

### 取消控件可测性改进（PR #146）

- PR #146：`fix/p1-cancel-scan-touch-target-20261208`，head `ac240f4debc6613fa431e56738f4942210bc44ba`，base `f6dc595a17ce2af52cf8bd8cecdb726c1eecfeeb`。
- 仅修改 `src/styles.css` 并新增 `e2e/scanner-cancel-touch-target.spec.ts`：扫描操作按钮统一最小 124×44 CSS px；E2E 通过 accessible name 定位取消按钮，检查尺寸、点击并验证取消提示。
- Exact-head Frontend run `48075255849`：Unit tests / production build 与 Browser E2E 均 SUCCESS。
- Exact-head Native run `48075255667`：Windows installer 与 Android ARM64 smoke 在本次记录时仍 IN_PROGRESS；signed release 按条件 SKIPPED。不得提前标记 Native PASS。
- 此 PR 只证明浏览器 UI 可触达和取消反馈，不证明 Android Tauri reqwest 的 AbortSignal 传播。实机 in-flight 取消仍需单独验收。

### 当前主线 CI 与后续边界

- main `f6dc595a17ce2af52cf8bd8cecdb726c1eecfeeb`：Frontend run `48072153114` SUCCESS（单测/生产构建、Browser E2E）；该 SHA 未发现 Native App Build push run，Native 当前 SHA 状态 MISSING。
- PR #129 保持官方 fetcher 非默认池策略；不得因本轮历史数据成功而推断差异已解释，也不得擅自增加扫描页产品入口。
- 下一步：等待 PR #146 Native exact-head CI 终态；在 UI 控件修复合并后由本地 Claude Code 用真实设备复测取消控件可触达性。App 官方名单入口是否增加属于产品裁决，未获批准前不实施。
- 交易所端点重抓、真实 ground truth 判据和 Android 原生取消属于本地真实环境验收；GitHub CI/fixture 不得替代。


## 2026-12-15：P2 手动刷新性能与 SZSE Windows 传输修复

本节追加当前实际实现和设备实测证据；不覆盖前述历史状态，不把代码或普通 CI 通过等同于全池运行验收。

### 同 IP 对照与根因定位

- 设备端将 `fund.szse.cn` 固定到 `113.108.107.138`，使用 HTTP/1.1 和官方 ETF 列表第 1 页 URL。
- Windows `curl.exe` 返回 HTTP 200，`remote_ip=113.108.107.138`，协议 1.1，响应体 24,418 bytes，内容为有效 JSON。
- 生产 Rust reqwest + Schannel HTTP/1.1 探针在同 IP、同 URL 下仍报 `connection closed before message completed`。因此 Schannel/HTTP/1.1 方案判定无效，不再将其作为修复方向。
- 上述结果定位为 Windows Rust HTTP 客户端与 SZSE 节点间的传输差异；不能归因于 SZSE 地址不可达，也不能推断所有其他行情源有相同问题。

### 已落地的传输修复候选

- PR #242 当前候选 head：`c8670074b084a5109fc792dce657ec9c0182101d`。
- 仅 Windows、仅精确主机 `fund.szse.cn`（仍受原有 `/api/report/ShowReport/data` 路径白名单限制）使用系统 `%SystemRoot%\\System32\\curl.exe`；其他主机和非 Windows 平台保持原 reqwest 路径。
- 每次请求仍使用系统 DNS 解析出的 IPv4 地址，并通过 curl `--resolve` 固定；校验 `remote_ip` 与目标 IP 完全一致、HTTP 版本为 1.1。
- 保留最多三个不同 IPv4 节点尝试、请求取消、连接/总超时、原 Tauri 响应结构；临时响应文件通过作用域清理。
- 不改变行情字段、复权口径、历史缓存键、Provider 分片/回退逻辑、MACD、FilterConfig、IndexedDB schema、Fund/Trade/PriceSnapshot 与账本隔离。
- 真实 Rust 探针改为通过生产 `request_over_ipv4` 调用链运行，名称：`live_szse_curl_returns_official_page_one_over_pinned_ipv4`。该测试仍为 opt-in / ignored，普通 CI 不会执行它。

### 精确 SHA 验收状态

- Frontend unit tests / production build：PASS（PR #242 head `c8670074`）。
- Browser E2E：执行中（本节记录生成时）。
- Windows desktop installer：执行中（本节记录生成时）。
- Android ARM64 ephemeral-signed smoke APK：执行中（本节记录生成时）；signed release 按 workflow 条件 SKIPPED。
- Windows 设备真实 Rust curl 探针：MISSING，必须在目标 Windows 设备执行后才能转为 PASS。
- 新构建安装、完整官方 ETF 池扫描行数、各来源请求量/覆盖数、失败明细：MISSING。
- 同日第二次刷新是否达到 33.67 秒：UNKNOWN / MISSING；不得使用单元测试、浏览器 E2E 或小样本替代。

### 下一步门槛

1. PR #242 精确 head 的 Frontend E2E、Windows installer、Android smoke 全部达到终态 PASS。
2. 目标 Windows 设备运行：
   `cargo test --manifest-path src-tauri/Cargo.toml --lib live_szse_curl_returns_official_page_one_over_pinned_ipv4 -- --ignored --nocapture`
   并核对 HTTP 200、实际 remote IPv4、recordCount、页面行数和耗时。
3. 上述门槛通过后，才在保留原 Tauri 用户数据和 IndexedDB profile 的前提下安装新构建；不清缓存、不更换空 profile。完成完整官方池刷新，逐项记录 universe count、成功/不足/失败数、各 Provider 覆盖与请求数、总耗时。
4. 同一交易日立即再次手动刷新，核实仅执行必要增量、缓存命中和目标耗时。未取得真实 1,721/1,722 行完整证据前，P2 和 P8 不得标记 PASS。

当前结论：P2 继续 IN_PROGRESS；SZSE 传输候选修复尚待设备端生产调用链探针；全池和性能验收仍 MISSING。不得将本节代码变更或 CI 绿灯解释为真实运行完成。


## 2026-12-18 个人使用方案修订说明

本次修订只调整后续实施优先级和执行方式，不修改任何既有阶段状态、数据证据或验收结论：
- 项目定位为个人 ETF / A 股股票辅助筛选工具，不以商业级工程规范为目标。
- Sequoia-X 的策略源码纳入正式评估范围；共用策略可在 ETF 数据条件满足时先用于 ETF，股票专属策略只用于股票。
- 既有 PASS / REJECT / MISSING / UNKNOWN 状态及历史证据保持原样；文档修订本身不代表任何功能新增或阶段 PASS。
- 具体约束以执行手册末尾“个人使用最终实施约束”为准。

## 2026-12-18：PR #294 / #295 合并与 CSI 3 条 provider 证据集成

- PR #294（`feat/p5-cni-returntype-pricefield-20261218`，head `b1881fec8e1eb09e5ce631e9b6d98ec91518ff40`）已合并：CNI 官方主档 `价格收益=价格指数` 67 条写入 canonical，returnType 从 60/498 提升至 127/498（price_return 126、total_return 1、MISSING 371）；squash 合并 SHA `dd28f6cb00f8981d76b900a71e47aaca0623e772`。
- PR #295（`audit/p5-provider-unresolved-66-20261218`，head `943062df9fa21a27dcd957d41c4367a5d0f72060`）已合并：新增 unresolved provider 66 条逐码审计；官方 CSI API 返回 3 条精确代码及官方名称候选（930915、930975、931455），未改 canonical；squash 合并 SHA `b177afe476965ef0db0f6962d3d9aefdc36432a4`。
- 本批分支 `feat/p5-csi-provider-3-20261218`：以 3 条 CSI 官方 `index-basic-info` 原始响应 SHA256 与官方中文全称逐条精确匹配，确定性合并写入 `indexProvider=CSI`、`indexFullName` 与 `providerEvidence`；provider 从 432/498 提升至 **435/498**（缺失 66→63）。不改 returnType/currency/methodologyVersion/fxHedged；未改 UI/DB/MACD/provider/缓存/调度/六字段 gate。
- generated map 使用 `scripts/generate-p5-metadata-map.mjs` 重新生成：`indexCodes=435`、`fundCodes=1424`、`returnTypes=127`、`fxHedged=0`。

## 2026-12-27：v1.2 执行台账真实状态校准（main 00b75ac）

### 校准口径

- 校准日期：2026-12-27；main `00b75ac71c612fc4839d71bb83e9d82269721599`（origin/main 同 SHA）。
- 输入：`ETF_SCANNER_EXECUTION_HANDBOOK.md`、本台账历史记录、`EXECUTION_CONTRACT.md`；main 的 `src/etf-screener`、`src/App.tsx`、`src-tauri` 实际代码与测试；全部 OPEN PR 的 head/base/diff/依赖/CI；已有验收证据目录。
- 状态规则：PASS 只用于 main 已合并且有对应实现与验收/测试证据的事项；OPEN PR 只记 IN_PROGRESS/BLOCKED/MISSING，不写成 main PASS；SKIPPED/NOT_APPLICABLE 不作为 PASS；缺证据记 MISSING，无法判断记 UNKNOWN。
- 本轮只做文档校验，不重跑全量 `npm test`、E2E、Windows 或 Android 构建；因此以下 PASS 是“main 已合入代码 + 既有测试/验收记录 + 现有证据文件核对”的结论，不是本轮重新执行结果。

### 1. main 当前实现与证据（只对明确标 PASS 的 ETF/子范围计入）

| 阶段 / 事项 | 状态 | main 证据与边界 |
|---|---|---|
| P0 ETF MACD v2 条件模型、迁移与 UI | PASS（main ETF v1.1 范围） | main `00b75ac` 含 `types.ts`/`filter.ts`/`migration.ts`/`snapshot.ts`/`presets.ts` 与 `ScannerPage.tsx`；合并实现见 `fe2bc71` 等；`filter.test.ts`、`migration.test.ts`、`snapshot.test.ts`、`presets.test.ts` 与 scanner e2e 用例在 main；历史验收记录保留在本台账 P0 节；股票统一资产契约与复权未实现。 |
| P1 ETF 官方证券池、分类与 P5 元数据 | PASS（main ETF 范围；股票池 MISSING） | main 含官方池抓取/校验/映射合并链（含 #275/#277/#278/#285/#294/#295/#304/#307/#308 等合并记录及 `9dc1949`、`e0ec01f` 等代码）；`official-scan-universe.ts` 调用 `fetchOfficialEtfUniverse`；旧记录 435/498 为 2026-12-18 历史值，当前证据 `docs/evidence/p5-index-provider/field-completion/coverage_completion.json`：`provider_resolved 465/498`、`unresolved 33`、`currency 342`、`returnType 127`、`methodologyVersion 70`、`fxHedged 0`。边界：股票证券池、ST/北交所/退市整理期/新股配置未实现；main 精确 SHA 下 SSE/SZSE 官方证券池全流程端到端证据见第 3 节 MISSING。 |
| P2 ETF 历史数据、IndexedDB 缓存与 Provider 回退/冷却 | IN_PROGRESS（main ETF 实现/单测已合入；当前实时全池验收 MISSING，不是整体 PASS） | main 含 `697e495`（OHLCV 缓存）、`1d0538e`（#306 Rust HTTP 传输）、`7bd3165`（#309）、`9bc7804`（#311）、`00b75ac`（#312）、`599d476`、`7441f14`、`6b44a96` 等；`history-cache-storage.ts`、`manual-scan.ts`、`official-universe-fetch.ts`、`eastmoney-*.ts` 及 `history.test.ts`、`ohlcv-cache-integration.test.ts`、`manual-scan.*.test.ts` 在 main；`cacheIdentity` 区分 provider/解析版本，未把 v1 close-only 缓存当 v2 命中。边界：main 精确 SHA 的当前实时全池运行与性能验收 MISSING；股票复权未做；#331/#332/#333 等优化仍只在未合并 PR。 |
| P3 ETF 日线聚合、MACD 与 historyTail | PASS（main ETF 范围） | `aggregate.ts`/`history.ts` 与 `aggregate.test.ts`、`history.test.ts`、`full-history-prefix-invariance.test.ts` 在 main；`c8b1788` 等提交合并；历史 378 组逐根对照证据保留在本台账；股票复权启用门槛未满足。 |
| P4 ETF MACD 条件 UI 与 Sequoia-X MaVolume/TurtleTrade | PASS（main ETF 范围；RPS 生产策略未启用） | `etf-production-strategies.ts` 的 `APPROVED_ETF_STRATEGY_DEFINITIONS` 仅 `MA_VOLUME_STRATEGY_DEFINITION`、`TURTLE_TRADE_STRATEGY_DEFINITION`；`29b36cb`（#303）、`91989cf`（#305）、`a066ae8`/`a2e320b`（#318 恢复策略范围）已合入；`etf-production-strategies.test.ts`、`sequoia-strategies.test.ts`、`strategy-pipeline.test.ts`、e2e 手动扫描在 main；`rps.ts`/`f43d8ac`、`preview.ts`、`product-compare.ts` 只有纯函数与测试，无生产调用；`ScannerPage.tsx:742` 明示“RPS 基准池与最低覆盖率尚未冻结，暂不启用”；HighTightFlag、股票专属策略未接入。 |
| P5 ETF 同指数分组与元数据展示 | PASS（main ETF 范围；股票/ETF 统一入口 MISSING） | `group-by-index.ts`、`group-by-index.test.ts`、e2e 分组用例在 main；P5 字段覆盖见上；`types.ts` 有 `AssetType='stock' 或 'etf'`，但 `etf-strategy-adapter.ts:140` 明确无 stock provider/UI，页面没有股票池、统一多选或双池进度；#335 结果渲染隔离仍 OPEN。 |
| P6 加入基金账本（生产写入路径与单测） | IN_PROGRESS（不是 PASS） | `src/App.tsx:576-586` 已接 `onAddFunds`/`planFundImports`，`import-plan.test.ts` 在 main；但 main 缺端到端账本导入幂等与原生持久化验收证据，#126 仍 OPEN/HOLD，故不记 PASS。 |
| P8 手动刷新、进度、取消与失败隔离（ETF 交互） | PASS（main 交互与测试范围；全池实时性能验收 MISSING） | `manual-scan.ts`、`ScannerPage.tsx` 与 `manual-scan.progress.test.ts`、`manual-scan.provider-cooldown.test.ts`、`strategy-readiness.test.ts`、`e2e/scanner-manual-refresh.spec.ts` 在 main；2026-12-26 实际扫描中 SSE 实时请求成功（952 条证券记录），SZSE 全池使用运行时注入分页（非实时官方抓取），`fund.szse.cn` 本机当次请求 Empty reply（具体根因 UNKNOWN），腾讯行情与历史数据正常；局部接口失败不能推导为整体网络故障，main 精确 SHA 下 SSE/SZSE 官方池全流程端到端证据与全池性能验收仍 MISSING。 |

### 2. 只存在于未合并 PR 的能力（不计入 main PASS）

截至 2026-12-28，OPEN PR 共 **31** 个（GitHub 当前列表，包含本台账 PR #337、#338 与新建集成 PR #339）。`CI` 记录其当前 head 的检查状态；`NONE` 表示 base 不是 main、未触发 PR CI，不等于失败，也不能当 PASS。`4 PASS + signed SKIPPED` 指 Windows desktop、Browser E2E、Unit tests/build、Android smoke 通过，Android signed release 按条件 SKIPPED。

#### 2.1 基于 main 的独立 / 集成 PR（12 个，含本 PR #337）

| PR | head SHA | base | 文件 / 差异 | CI | 依赖 / 备注 |
|---|---|---|---|---|---|
| #319 技术校准 provider 策略 | `1e43a529503305a7a158c881ff74614e67a91a8e` | main | 1 file (+29/-26) | 4 PASS + signed SKIPPED | 无；opt-in live calibration 调整 |
| #320 P1 官方池证据门禁回归 | `ba5727ec1833f5c4d731e871ac0180017b86f048` | main | 343 files (+12345/-88) | 4 PASS + signed SKIPPED | 无；含大量生成证据文件，评审/数据边界单独处理 |
| #321 SSE 货币 ETF 07 子类 opt-in | `848c0ad37a65728ffa19d2c06353042e7e50b7f5` | main | 3 files (+10/-7) | 4 PASS + signed SKIPPED | 无；opt-in 子类改动，未合入，其真实数据验收仍 MISSING |
| #323 RPS min-periods 修复 | `4f8f6aa659151deb2fd674e1b92b65009fbf796b` | main | 2 files (+69/-21) | 4 PASS + signed SKIPPED | 无；RPS 生产接入的前置修复 |
| #325 HighTightFlag 纯计算 | `26b4b89cc9e0ba6dd0c5721eaf604cb929223e4d` | main | 2 files (+315/-0) | 4 PASS + signed SKIPPED | 无；仅纯函数/测试，无生产调用与股票数据 |
| #328 Eastmoney 批量行隔离 | `1d1523a25b4a51146e3600cfc20c2b4fe44d0c88` | main | 2 files (+167/-16) | 4 PASS + signed SKIPPED | 无；独立缺陷修复 |
| #334 批次执行契约文档 | `a76931f6d5c6c61b9efb279d581fe58bb959dfd7` | main | 1 file (+160/-0) | Frontend 2 PASS | 无；纯文档，不计产品阶段 |
| #335 结果表渲染隔离（P0 性能） | `487d007332e208edeabacca989de3bfe600de036` | main | 5 files (+628/-197) | 4 PASS + signed SKIPPED | 无；新增 `ScannerResultsPanel`，未合入 main，不计 main PASS |
| #336 Tauri CLI 缓存稳定键 | `2ade5cee8ab77cdab338b33623d67fe1c8203bd9` | main | 1 file (+66/-24) | 4 PASS + signed SKIPPED | 无；CI 单文件改动，未合入 main；纯 cache-miss 仅本地测试，signed release SKIPPED |
| #337 台账校准（本 PR） | 本 PR 文档分支当前 head | main | 1 file (+132/-12 基准) | Frontend 2 PASS（更新前 head c5dbc35）；本次提交后以 GitHub 当前 head 为准 | 仅 `docs/ETF_SCANNER_EXECUTION_LEDGER.md`；2026-12-28 更新 OPEN PR 统计、依赖图与状态日期 |
| #338 本地执行存储治理 | `8d8c8b1daec70618ce510b3a9028bc6d0d11e1b8` | main | 3 files (+1402/-0) | 4 PASS + signed SKIPPED | 非产品范围；正常 finish 保留 branch Cargo target，新增显式 `-PurgeCargoTarget` 安全条件；未合入 main |
| #339 行情缓存依赖链集成 | `452e6432e58639e7fc05ab2cac5572fe24903502` | main | 26 files (+5703/-538) | 4 PASS + signed SKIPPED | 集成 #322→#324→#326→#327→#329→#330→#331→#333 + #332；原 PR 保持 OPEN；未合并 main，不计 product PASS |

#### 2.2 依赖链 A：缓存/回退/扫描性能栈（9 个，前一个为后一个 base）

| PR | head SHA | base | 文件 / 差异 | CI | 依赖 / 备注 |
|---|---|---|---|---|---|
| #322 BaoStock 回退保留 OHLCV | `4150af1f416c7c165c9756b680c71071de9e6973` | main | 9 files (+123/-25) | 4 PASS + signed SKIPPED | 链根；可先评审 |
| #324 Tencent close-only 回归测试 | `4af1a7cb41ddf8025b17d92635d8c6a9ffa328c2` | #322 | 1 file (+54/-0) | NONE | 依赖 #322 |
| #326 回退要求 strategy-ready OHLCV | `ab8990dcbd2fbbf60759e6e722a62cd967c38721` | #324 | 9 files (+453/-119) | NONE | 依赖 #324；需链式 CI/评审 |
| #327 策略 ready 需确认日线 | `2018eb965f3b5c9162ca786f8651416b6acfdc4c` | #326 | 4 files (+153/-40) | NONE | 依赖 #326 |
| #329 单次扫描 Provider 尝试复用 | `58372a148c10f457d632503f6a53971c0f3093c2` | #327 | 2 files (+547/-54) | NONE | 依赖 #327 |
| #330 策略准备 ISO 日期快路径 | `329dc2007566c7eaf9e9874ad9bc33191d25c84a` | #329 | 2 files (+32/-15) | NONE | 依赖 #329 |
| #331 IndexedDB 有界缓存加载 | `2835d0dc674662b0be44a073c8e7c153ccdbf391` | #330 | 9 files (+1019/-155) | NONE | 依赖 #330；针对 main `history-cache-storage.ts`，不与 main 重复 |
| #332 单次扫描行情/结果复用与缓存块 | `2f543db2f23f81468440f47efe2a86d2d1231b9a` | #331 | 19 files (+2668/-152) | NONE | 依赖 #331；与 #333 在 `src/market-data.ts` 及测试预期上重叠，不能盲目并行合并 |
| #333 BaoStock 全历史 deadline | `b3bbff99cf11d5e8ac49ee294bf5af6e528f4c0a` | #331 | 3 files (+730/-54) | NONE | 依赖 #331；与 #332 为兄弟分支且重叠；已纳入集成 PR #339（原 PR 仍 OPEN） |

#### 2.3 依赖链 B：P0 live tolerance 证据测试栈（5 个，同一文件）

| PR | head SHA | base | 文件 / 差异 | CI | 依赖 / 备注 |
|---|---|---|---|---|---|
| #313 live tolerance 语义对齐 | `5635916d79a29dc1f00e47255d22f4ebef2a39fb` | main | 1 file (+63/-8) | 4 PASS + signed SKIPPED | 链根；`tolerance-sensitivity.live.test.ts` |
| #314 live 证据边界加固 | `7c2dd9623aabd4b43abe551bfd70d770ef319e8c` | #313 | 1 file (+553/-78) | NONE | 依赖 #313；同一文件 |
| #315 live 失败证据保留 | `be56760e0b5b243c5a3be1e88e8fada2a2f29e20` | #314 | 1 file (+225/-62) | NONE | 依赖 #314；同一文件 |
| #316 live 失败报告结构恢复 | `9e16bea85ecf9805ce0acf54c0dcf1363ee2c95f` | #315 | 1 file (+166/-19) | NONE | 依赖 #315；同一文件 |
| #317 live 历史走生产多源链 | `ed8d07509cebc4bb72049459611d613ac8b9af8b` | #316 | 1 file (+894/-333) | NONE | 依赖 #316；五层同文件叠加，应作为一个交付单元整理，不是 5 个独立任务 |

#### 2.4 历史 HOLD / Draft / 冲突 PR（5 个）

| PR | head SHA | base | 文件 / 差异 | CI | 依赖 / 备注 |
|---|---|---|---|---|---|
| #126 ETF 账本导入幂等端到端测试 | `c64e52acfa78599a3cbce1d22aa5c62cf0891426` | main | 1 file (+127/-0) | Frontend PASS（存在重复 check 记录） | HOLD；不把 OPEN 当 P6 PASS |
| #127 ETF 手动扫描持久缓存复用测试 | `6bbe70283f825fefbbefaa50c2d807cbba586ce6` | main | 1 file (+145/-0) | Frontend 2 PASS | HOLD；Fork 交付状态待决定 |
| #128 ETF 扫描快照持久化 | `21b4992f166c9001bc64511a98735894d0bd0f3d` | main | 3 files (+165/-2) | 旧 head 4 PASS + signed SKIPPED | HOLD；当前 `CONFLICTING/DIRTY`，需 rebase/修正 |
| #198 旧文档分支 P1/P2 更新 | `6ca7f5d9c2536336755013734f5520fb619a1e53` | `docs/etf-screener-execution-v1.2` | 1 file (+165/-0) | NONE | 旧文档分支、`CONFLICTING/DIRTY`；已被本校准取代，OBSOLETE |
| #282 P3 实时 parity 证据扩展 | `831d380aa3169ae9be5c305a49c8a483c3eb1f99` | main | 2 files (+125/-5) | 4 PASS + signed SKIPPED | Draft；依赖真实 live 数据，当前阻塞 |

### 3. 去重、依赖与不再需要的任务

- **已经完成、不要重复立项**：P0 ETF MACD v2 模型/迁移/UI；P1 ETF 官方池与 P5 元数据映射；P2 ETF 缓存/Provider 回退/冷却核心；P3 ETF 聚合/MACD；P4 ETF MaVolume/TurtleTrade；P5 ETF 同指数分组；P8 ETF 手动刷新/取消/失败隔离交互。历史失败记录保留，但旧阻塞不再当作当前未开工项目。
- **应合并为一个交付单元（重复/叠加，不删除）**：
  - #313→#314→#315→#316→#317：同一 `tolerance-sensitivity.live.test.ts` 五层叠加，只有链根触发过 PR CI；合并为一次 review/merge，不能拆成五个任务重复排期。
  - #322→#324→#326→#327→#329→#330→#331→#332/#333：链式依赖，只有 #322 有 main-based CI；2026-12-28 已形成集成 PR #339（base main，head `452e6432e58639e7fc05ab2cac5572fe24903502`，26 files +5703/-538），包含完整 #333 链与 #332；自动合并无文本冲突；原 PR 保持 OPEN、未合并 main，不计 PASS。
  - #331 已是“IndexedDB 有界缓存加载”的在途实现，不要另开同题任务；#335/#336 已在途，不重复实现渲染隔离或 Tauri CLI 缓存。
- **判为 OBSOLETE / 不再需要**：
  - #198：基于旧 `docs/etf-screener-execution-v1.2` 分支追加台账，冲突且无 CI，事实已被本校准节和 main 合并取代；建议关闭为 superseded（本轮未关闭任何 PR）。
  - 历史阻塞“官方列表接口未定位”“Tauri native HTTP MISSING”“P2 只能依赖旧浏览器/flat cache”：已被 main 的官方池抓取、`1d0538e` Rust HTTP 传输、IndexedDB/OHLCV 缓存合并覆盖，仅保留为历史失败记录，不再作为当前任务。
- **可并行（互不依赖、可分别评审；但均不是 main PASS）**：#319、#321、#323、#325、#328、#334、#335、#336；#322 作为链根也可先独立评审。#320 因 343 文件/生成证据体量较大，应单独做数据证据审查后再决定。
- **BLOCKED（具体 blocker）**：
  - P1 股票证券池：依赖股票官方来源、assetClass/listingDate/instrumentStatus/上市状态语义契约；当前只有 ETF 池。
  - P2/P3 股票复权：依赖股票复权口径与原源选择决策，不能在 ETF 未复权口径里混用。
  - P4 RPS 生产策略：依赖 #323 先评审/合并，以及“RPS 基准池/最低覆盖率/历史长度”冻结；HighTightFlag 依赖 #325 评审及资产适用性、参数和历史门槛，不能直接当股票策略上线。
  - P5 股票/ETF 统一入口：依赖股票池与 stock adapter；现在只有 `AssetType` 占位，无 stock provider/UI。
  - P6 端到端：依赖 #126 HOLD 与原生持久化/幂等验收证据；#127/#128 也因 HOLD/冲突阻塞。
  - P7 生产预览：依赖可信盘中数据源、可信时间与三周期同源证据；只有 `preview.ts` 纯函数。
  - P8 全池性能：受 main 精确 SHA 下 SSE/SZSE 官方证券池同时完成真实端到端抓取证据缺失与无全池运行验收阻塞（SSE 2026-12-26 实时请求成功 952 条；SZSE 使用运行时注入分页，非实时官方抓取；`fund.szse.cn` 当次 Empty reply 根因 UNKNOWN；不代表整体网络故障或多源回退失效）。
  - P9 产品比较：依赖产品数据源与算法口径核验；只有 `product-compare.ts` 纯函数。
  - #198 冲突旧文档；#282 Draft 等真实 live 数据；#332/#333 互相重叠且无 PR CI。
- **MISSING / UNKNOWN**：
  - **MISSING**：main 精确 SHA 下 SSE 与 SZSE 官方证券池同时完成真实端到端抓取的全池证据与性能验收（SSE 2026-12-26 实时请求成功 952 条；SZSE 使用运行时注入分页，非实时官方抓取；`fund.szse.cn` 当次 Empty reply 根因 UNKNOWN；不代表整体网络故障或多源回退失效）；P6 端到端导入幂等/原生持久化；P7 生产接入与数据源；P9 产品数据源；股票池与股票复权；RPS 冻结参数与生产评估；HighTightFlag 生产接入与参数；#336 的纯 cache-miss 远端 CI 路径与 Android signed release；#128 当前冲突修复；#313～#317 链的当前 PR CI。
  - **UNKNOWN**：容差默认 epsRel 的真实全池敏感性仍按历史 P0 记录待真实数据确认；RPS 基准池/最低覆盖率的选择；股票复权口径；#332/#333 合并后的真实测试预期与性能收益。
  - **2026-12-26 数据证据边界**：SSE 实时请求成功，取得 952 条证券记录；SZSE 全池使用运行时注入分页，不是实时官方接口端到端抓取；`fund.szse.cn` 本机当次请求 Empty reply，具体根因 UNKNOWN；腾讯行情与历史数据正常。局部接口请求失败不能推导为整体网络故障，也不代表多源行情回退失效。当前 main 精确 SHA 下 SSE 和 SZSE 官方证券池同时完成真实端到端抓取的全流程证据仍为 MISSING。
  - 已有 2026-12-26 **未合并分支** 证据（`D:\fund-boll-ledger-data\recovery\verification\render-isolation-20261226\`、`D:\fund-boll-ledger-data\recovery\verification\render-fix-20261226\`、`D:\fund-boll-ledger-data\recovery\verification\fullscan-20261226-160711\`）：浏览器 A/B harness 在 main 基线上 baseline wall 71.07s、修复跑 18.82s/23.78s；Tauri 修复分支 `487d007` 实跑 cold 87.95s/1,722 行、warm 7.80s/1,722 行。该 Tauri 证据为 branch build，含运行时注入数据（warm 35 次腾讯报价为 live）；它只支持 #335 验收讨论，不是 main 精确 SHA PASS，也不是当前官方源全流程端到端 PASS。
  - Tauri CLI 缓存证据（`D:\fund-boll-ledger-data\recovery\verification\pr336-tauri-cache-20261226\`）：PR #336 第二次运行命中 `Windows-tauri-cli-2.11.4`/`Linux-tauri-cli-2.11.4` 主键并跳过安装，验证 `tauri-cli 2.11.4`；Windows/Android smoke 通过，Android signed release SKIPPED。该证据属于 OPEN PR #336，不计入产品阶段 PASS。

### 4. 台账直答（六问）

1. **哪些功能已经真正落地？** main 已落地：P0 ETF MACD v2 条件模型/迁移/UI；P1 ETF 官方池与分类/P5 元数据；P3 ETF 聚合与 MACD；P4 ETF MaVolume/TurtleTrade；P5 ETF 同指数分组与元数据；P8 ETF 手动刷新/取消/失败隔离交互。P2 的 ETF 历史缓存/Provider 回退/限流冷却代码与单测已合入，但实时全池验收 MISSING，整体仍 IN_PROGRESS；P6 只有代码路径与单测，不算完成。
2. **哪些功能只存在于未合并 PR？** 渲染隔离 #335、Tauri CLI 缓存 #336、缓存/回退/性能链 #322～#333（已汇总为集成 PR #339，尚未合并）、P0 live tolerance 测试栈 #313～#317、RPS min-periods 修复 #323、HighTightFlag 纯计算 #325、Eastmoney 行隔离 #328、SSE 07 opt-in #321、P1 证据门禁 #320、P6/P2/P8 测试与快照 #126/#127/#128、P3 live parity #282、#338 本地执行存储治理等 31 个 OPEN PR；全部不计入 main PASS。
3. **哪些任务已经没有继续存在的必要？** #198（旧文档分支追加，冲突且被本校准取代）；旧“官方接口未定位/Tauri HTTP 缺失”等历史阻塞已被 main 合并覆盖，不再作为当前立项；#313～#317 应合并成一个交付单元；#332/#333 已汇总为 #339 集成 PR，不再单独排期。
4. **哪些任务有依赖，可以并行？** 依赖链 A：#322→#324→#326→#327→#329→#330→#331→#332/#333；依赖链 B：#313→#314→#315→#316→#317。可独立并行评审：#319、#321、#323、#325、#328、#334、#335、#336、#322 链根；链内子 PR 必须等前置/整体验收，不能并行合并且当前多为 CI NONE。
5. **当前最值得启动的下一个产品开发任务是什么？** 先不新增范围，优先评审/整合在途交付（#335/#336 与链 A 的 #331/#332/#333；#313～#317 合并）；若启动新功能，推荐 **P4 ETF 策略收口：冻结 ETF RPS 基准池与最低覆盖率并接入 ETF 生产评估**（前置 #323），因为 main 已有 RPS helpers、官方 ETF 池与历史缓存，UI 明示该阻塞；不同时混入股票池、复权或 HighTightFlag。若目标是稳定性/成本，优先消费 #331/#332/#333 与 #335 的既定收益，而不是另开功能。
6. **哪些工作缺少真实数据、暂时不能做？** main 精确 SHA 下 SSE 与 SZSE 官方证券池同时完成真实端到端抓取的全池证据与性能复验；股票证券池/复权；RPS 冻结基准池与覆盖率（参数未冻结）；HighTightFlag 的资产适用性与真实股票数据；P7 可信盘中源/可信时间；P9 产品数据源与口径；P6 端到端/原生持久化证据；#282 live parity 与 #313～#317 live tolerance 的当前真实数据；#336 的纯 cache-miss 远端 CI 路径（第二次运行主键 cache-hit 已验证，纯 cache-miss 仅本地行为测试）与 Android signed release。

### 5. 下一项建议与验收边界

- **近期交付队列（不新增产品代码）**：评审 #339 集成 PR（链 A #322→#333 + #332 已合并为一个交付单元）；#335/#336 复核保留等待评审/合并；将链 B 压平为一个 PR；独立小修复 #321/#323/#328 可并行 review；#320 单独做数据/生成文件审查；#126/#127/#128 维持 HOLD，先解决 #128 冲突与是否继续的决定。
- **推荐的新产品任务**：P4 ETF RPS 生产接入。前置条件：评审/合并 #323；明确 ETF 基准池、最低覆盖率、最短历史长度与同源未复权要求；复用现有官方 ETF 池与历史缓存；验收需有纯函数跨截面排名测试、ETF-only 策略范围测试及真实全池数据证据（实时源不可用时只能用历史证据并显式标记 MISSING）。不把 `HighTightFlag`、股票策略或 P9 一起带入本任务。
- **CI 候选备注（非 v1.2 产品阶段）**：`frontend-checks.yml` 的 Playwright Chromium 安装当前约 159s，是下一项 CI 优化候选；需要先拆分真实日志（npm/浏览器下载/依赖安装/启动）再决定缓存，未纳入本轮台账修改或产品 PASS。


## 2026-12-28：Batch10 依赖链集成、PR 统计与台账状态更新（main 00b75ac）

- 校准日期：2026-12-28；main `00b75ac71c612fc4839d71bb83e9d82269721599`（origin/main 同 SHA）；GitHub OPEN PR 共 **31** 个（包含本 PR #337、#338、新建集成 PR #339）。
- **#338 本地执行存储治理**（OPEN，base main，head `8d8c8b1daec70618ce510b3a9028bc6d0d11e1b8`，3 files）：正常任务 finish 始终清理 job temp 与便宜重建输出，但 KEEP 当前 branch-scoped `CARGO_TARGET_DIR` 作为增量编译缓存；新增独立 `-PurgeCargoTarget`，仅在 branch 已合并入 origin/main、无独有提交/开放 PR、非保护、无 active/UNKNOWN job、无进程占用、D 盘严格路径匹配且非 reparse 时删除。精确 head CI：Frontend run `52140066981` success；Native run `52140066957` success（Windows installer、Android smoke；signed release SKIPPED）。非产品阶段，不改变 v1.2 产品 PASS 状态。
- **#339 行情缓存依赖链集成**（OPEN，base main，head `452e6432e58639e7fc05ab2cac5572fe24903502`，26 files +5703/-538）：从 main fast-forward 集成 #333（`b3bbff99cf11d5e8ac49ee294bf5af6e528f4c0a`，完整包含 #322→#324→#326→#327→#329→#330→#331→#333），再 merge #332（`2f543db2f23f81468440f47efe2a86d2d1231b9a`）；自动合并无文本冲突，`src/market-data.ts` 人工核对保留 #333 BaoStock deadline/cancel 与 #332 Tencent bfq OHLCV/legacy fallback。定向测试 17 files/243 passed（1 live parity skipped）+ 策略/Eastmoney 6 files/77 passed；`npm run build` PASS；精确 head CI：Frontend run `52144145562` success、Native run `52144145553` success（Windows installer、Android smoke；signed release SKIPPED）。原 PR #322～#333 均保持 OPEN，未修改/关闭；#339 未合入 main，不计 product PASS。
- **#335 / #336 复核保留**：#335（head `487d007332e208edeabacca989de3bfe600de036`）精确 head CI 4 PASS + signed SKIPPED；保留真实性能数据（浏览器 harness baseline main 00b75ac wall 71.07s/Task 70.74s；#335 修复 18.82s/23.78s、Task 13.75s/18.09s、Script 50.58s→约 0.41s；1730 progress updates 0 panel render、finish 1 render）及其边界（branch build/浏览器 harness；Tauri 证据含运行时注入 SSE/SZSE 数据、warm 35 次 live 腾讯报价；不是 main 生产同环境全池前后对照）。#336（head `2ade5cee8ab77cdab338b33623d67fe1c8203bd9`）精确 head CI 4 PASS + signed SKIPPED；run `51970919477` Windows 与 `51970919231` Android 第二次运行均 `cache-hit=true`，命中主键 `Windows-tauri-cli-2.11.4`/`Linux-tauri-cli-2.11.4` 且不重复保存缓存；价值限于减少 Tauri CLI 工具重复安装，纯 cache-miss 仅本地行为测试。
- **P4 ETF RPS 前置检查**：#323（`fix/rps-high-min-periods-20261222`，base main，head `4f8f6aa659151deb2fd674e1b92b65009fbf796b`，2 files +69/-21，OPEN）精确 head CI Frontend `51033019541` success / Native `51033019538` success（4 PASS + signed SKIPPED），diff 已审查：高字段不完整的有效 trailing-return 标仍进入 RPS 分母，`min_periods` 按可用 high 数判断，未弱化 UNKNOWN。main 已有 `src/etf-screener/rps.ts` 纯函数（默认 period=120，需 ≥121 bars；highWindow=120、highMinPeriods=60；threshold=90；breakoutRatio=0.90；stock/etf 按 assetType 分池独立排名；缺失最新 bar/历史不足/high 不足/重复等返回 UNKNOWN），但 **ETF RPS 基准池定义、最低覆盖率阈值、最短历史长度产品配置尚未冻结**（台账显示 UNKNOWN；生产 UI 明示暂不启用；`etf-production-strategies.ts` 仅接 MaVolume/TurtleTrade）。下一批 P4 计划：评审/合并 #323 后，先冻结 ETF 基准池/最低覆盖率/历史与 high 门槛及 UNKNOWN 口径，再以 ETF-only adapter 接入生产评估并保留真实全池数据边界；不混入股票池/复权/HighTightFlag。
