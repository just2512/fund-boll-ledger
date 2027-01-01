# A 股证券扫描执行台账（ETF + 股票）

> 权威实施依据：[ETF 多周期指标扫描执行手册](ETF_SCANNER_EXECUTION_HANDBOOK.md)  
> 历史源码核验基线 SHA：14ea2a0059cb542839665d8c66cf9e4af7c39bb8  
> v1.1 文档分支起点 main SHA：607e603b080e0e52243b6bec76c5601769fde580  
> 当前状态：v1.1 原有实现证据保留；v1.2 股票扩展、多选入口、策略适用性与手动刷新约束尚未实现，具体状态按下表与新增记录  
> v1.2 基线 main SHA：c48cbac4434230d3f444cc4d13d73d76f337d2c9  
> 更新时间：2026-12-30（Batch 27 真实运行 / Batch 28 三线交付 / Batch 29 D 盘迁移与 exact-SHA 实机复验校准见文末）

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
| P0 数据契约与条件模型 | IN_PROGRESS（v1.1 子范围 PASS） | 保留 MACD v2 条件模型；预留 assetType；冻结 ETF 口径与股票扩展边界 | v1.1 既有测试证据保留；v1.2 资产身份、结果状态和股票复权启用门槛需补契约与测试 |
| P1 证券池 | IN_PROGRESS | 先完成沪深 ETF 池；ETF P0-P4 验收后再扩展 A 股股票池及过滤配置 | ETF 官方列表与元数据证据；股票证券池、ST/北交所/退市整理期/新股配置单独验收 |
| P2 历史数据与缓存 | IN_PROGRESS | 日线历史、缓存、全局限流、进度、取消、断点续跑；后续接入股票和 Provider 适配 | 缓存键完整；同源同复权；股票复权研究；BaoStock 实测准入 |
| P3 周月聚合与指标 | IN_PROGRESS | 先完成 ETF 同源日线聚合、MACD、historyTail；股票启用需先冻结复权 | 真实数据逐根对照、周期确认、历史深度与数据质量测试 |
| P4 条件与策略配置 | IN_PROGRESS（#339 集成分支含 MaVolume/TurtleTrade/HighTightFlag + RPS 生产实现；待合并 main） | 保留 ETF MACD 条件 UI；后续增加策略注册表、资产适用性及股票/ETF 独立参数 | 条件本地重算；策略算法版本、所需字段/指标/历史长度和逐根测试 |
| P5 统一入口、结果视图与 ETF 同指数分组 | IN_PROGRESS | 单页股票/ETF 多选、单次刷新、双池独立进度与统一 SecurityScanRow；同指数分组仍仅 ETF | 空选择阻止；资产池与策略隔离；双池共用限流器；ETF 分组不排名 |
| P6 用户自主加入我的基金 | IN_PROGRESS | 仅用户主动将 ETF 加入基金账本；股票结果只展示 | 股票不调用 newFund；ETF 不覆盖既有 Fund；账本 CRUD / 备份回归 |
| P7 可选手动盘中预览 | IN_PROGRESS（#339 集成生产实现；Tauri 1740 只真实验收完成；待合并 main） | 仅用户主动刷新临时行情；不轮询 | provisional 隔离、不覆盖确认数据、可信时间与三周期同源 |
| P8 手动刷新完整性验收 | IN_PROGRESS（#339 Tauri 1740 只真实验收 + 首日新上市修复；Batch29 exact-SHA 1740 行 0 失败；剩余长尾 MISSING） | 手动刷新、进度、取消/恢复、失败隔离、性能和数据一致性 | 不含定时扫描、后台调度、飞书推送或市场扫描 Actions schedule |
| P9 同指数 ETF 产品质量比较 | IN_PROGRESS（#339 产品数据源/比较运行时/UI + 指数水平源；Batch29 CNI/399006 total_return→399606 生产函数实算；真实 UI 分组仍待核验；部分口径 MISSING） | 独立 ETF 产品质量比较 | 仅 ETF；产品数据源与算法口径核验；不使用 MACD 排名，不阻塞 P0-P8 |

## 阶段证据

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
- 状态：IN_PROGRESS（最新生产实现与真实验收见文末 2026-12-30 校准；本段保留历史纯函数记录）
- 实现 SHA：f9ee49a（`preview.ts`）
- 验证：`preview.test.ts` 4 用例通过（晚于确认最后一根→生成 / 不覆盖确认 K 线 / 非法价拒绝 / isProvisionalNewer）；`npm test` 228 passed
- 失败记录：无
- 未覆盖：手动触发预览的数据源、可信时间判定（交易日历）、三周期同源预览、缓存隔离；不得实现交易时段自动轮询

### P8
- 状态：IN_PROGRESS（最新真实验收与历史覆盖修复见文末 2026-12-30 校准）
- 实现 SHA：9756893（`scan-batch.live.test.ts`）+ 59672c8（`snapshot-publish.ts`）
- 验证：`ETF_LIVE=1 ETF_BATCH_SAMPLE=1 ETF_BATCH_LIMIT=3` 端到端产出 `dist-etf-screener/confirmed-scan.json`（mode=confirmed、日线 2000/周线 422/月线 100/historyTail 10）；`snapshot-publish.test.ts` 5 用例（结构校验 / 校验和决定论 / same-asOf 幂等 noop / same-asOf 冲突 / 更旧拒）；`npm test` 全量 243 passed / 5 skipped
- 历史实现形态（2026-12-06）：静态快照文件管线可供手动读取；该记录不授权定时生成、后台调度或常驻服务，v1.2 最终运行时按 Tauri 宿主能力审计
- 失败记录：无
- 未覆盖：手动刷新完整性、取消/恢复、失败保留上次成功结果并标 stale、JSON/本地快照一致性与回滚；不实施收盘调度

### P9
- 状态：IN_PROGRESS（最新数据源/运行时/UI 与指数水平源见文末 2026-12-30 校准；本段保留历史纯函数记录）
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

## 2026-12-30：Batch 27 真实运行与 Batch 28 三线产品交付校准（#339 集成分支，非 main PASS）

- 基线：`origin/main` 仍为 `00b75ac71c612fc4839d71bb83e9d82269721599`；本记录位于 Open PR #339 分支 `integrate/scan-cache-chain-20261228`，**未合入 main，全部状态不计 main PASS**。Batch 27 集成基线为 `af47bf80494e56468417ee28b8ae451e3e7f58f4`；Batch 28 集成代码提交为 `3ae9726`（合并 A/B/C 交付并修复共享测试与预览文案）。
- **Batch 27 真实 Tauri 运行（1740 只 ETF，无 SZSE 注入，live 生产传输）**：exact-SHA CI Windows artifact `fund-boll-ledger.exe`（run `52655144262`，SHA-256 `08cf9c5a1183e5841939bd786476efdc590783087c3705d1ac9a792097e4b3fa`）；复制 C 盘生产 profile 到 D 盘运行，源 profile 未改写。首轮 113.1s，1740 行、1 失败（589670 首日新上市）、汇总匹配 12/不匹配 0/无法判断 1728；官方源 live SSE 1 call ok、SZSE 119 calls ok；Eastmoney quote 35（1 ok/34 fail）→ Tencent quote 34 ok；Eastmoney history 2 fail、BaoStock 1 fail → Tencent history 1740 ok；同日再次 45.7s，缓存命中 1739，Tencent history 仅 6 calls；取消扫描 6.8s 后保留原 1740 行；证据：`D:\fund-boll-ledger-data\recovery\verification\batch27-real-acceptance-20261230\`。
- **P7 生产实现与真实验收**：`preview-scan.ts` / `preview-runtime.ts` / `ScannerPage.tsx` 提供手动盘中预览；Tauri 实测 11.9s、1740 临时行、详情 `mode=preview` 与 provisional 标记，预览 IDB 1740 次只读事务且写事务 0，未增加基金/未写账本，退出恢复原 confirmed 汇总与 rows；预览行禁用加入文案已在 Batch 28 集成为“预览不可加入”。
- **P8 真实缺口与修复**：48 只 `barCount<35` 经逐只核验均为真实新上市短历史（首根 2026-11-17～2026-12-29），保留 `insufficient_history`/UNKNOWN；真实缺缓存为 1 只（589670；原统计 5 只中 4 只因 DOM “（已加入）”后缀误判）。589670 根因是首日只有当日未收盘单根 K 线时 `manual-scan.ts` 将 `INSUFFICIENT` 当错误；修复提交 `933982f`（PR #348）保留可信报价与 tradingDate、空确认序列不写缓存、输出 `unavailable`/UNKNOWN，不伪造已确认 bar。
- **P9 生产数据源/运行时/UI 与指数水平**：`fund-product-source.ts` 提供费率/规模/复权净值总收益 `equityReturn` 复利序列；`ProductComparePanel.tsx` 仅对 verified 同指数组开放、用户选择 ≥2 只并点击后请求；`index-level-source.ts`（提交 `8c5059a`，PR #349）增加经核实的指数水平映射与多源回退（CSI/000300 价格 `000300`、总收益 `H00300`、净总收益 `N00300`；CNI/399006 价格 `399006`；东方财富→腾讯→中证官网），严格口径校验并把 `indexLevels` 传入既有 `compareProductProfile`。真实临时对照：510300+CSI/000300 price_return TD +18.03%（n=2000，2018-09-28～2026-12-29）、TE 0.41%、年化 4.49%；159915+CNI/399006 price_return TD +8.75%、TE 0.35%、年化 6.57%；510300+CSI/000300 total_return TD -16.84%（n=3552）、TE 0.66%；CNI/399006 total_return、IOPV、折溢价、流动性仍 MISSING，不冒充 PASS。
- **ETF 策略生产链**：提交 `5adac6b` + 测试修复 `96d30b2`（PR #347）将经 PR #325 核验的 Sequoia-X HighTightFlag 五条件以 ETF-only 参数、`requiredFields=[close,high,low,volume]`、40 bars 接入 `APPROVED_ETF_STRATEGY_DEFINITIONS`，经 `evaluateEtfProductionStrategyPipeline → runStrategyPipeline → executeReadyStrategy` 真实调用；缺少 OHLCV/不足历史为 UNKNOWN、不降门槛、不新增第二套计算器；MaVolume/TurtleTrade/RPS 保留。
- **本地分支/Worktree 清理**：按 #339 HEAD 包含关系清理本地 6 个已完整集成且干净分支/Worktree（`feat/batch27-p9-compare-ui-20261230` `79ae92c`、`integrate/batch27-core-product-20261230` `1755e97`、`feat/p7-manual-intraday-preview-20261229` `3022400`、`feat/p9-fund-product-compare-source-20261229` `2fcb2f5`、`worktree-agent-ad7a4ae88829d3c74` `7dbe975`、`worktree-agent-af568efbc4e62e9d1` `901d8d7`），分支 16→10、Worktree 13→7；#335 因仍有独立提交 `6aaa173` 未完整包含于 #339 而保留，其余 OPEN PR/独立提交/保护分支保留；未删除远程分支或关闭 PR。
- **本轮集成验证（#339 工作区）**：`npm test` 99 passed / 11 skipped files、1103 passed / 12 skipped tests，Exit 0；`npm run build` Exit 0；相关 Playwright scanner E2E 32 passed；`git diff --check` 通过。Batch 28 Worker PR CI 与 #339 最终 head CI 以 GitHub 精确 head 终态为准：SKIPPED（Android signed release）不算 PASS。

## 2026-12-30：Batch 29 三线产品交付、D 盘迁移与 exact-SHA 实机复验（#339 集成分支，非 main PASS）

- 基线：`origin/main` 仍为 `00b75ac71c612fc4839d71bb83e9d82269721599`；PR #339 Open 未合入 main；PR #338 工具分支 head 更新为 `cc38e549a7f875f672957244c8f5ed29a9b193a9`；PR #340 的强制并行代码交付约束（§8.1/§10）已纳入 #339 的 `docs/ETF_SCANNER_EXECUTION_HANDBOOK.md` 与 `docs/EXECUTION_CONTRACT.md`（提交 `372f693`），未覆盖既有台账。
- **Batch 29 三 Worker 真实并行交付（唯一调度入口 `run-parallel-delivery.ps1`，MaxConcurrency=3；预建干净 worktree 规避已知初始化竞态，A/B/C 同时运行）**：
  - Worker A（D 盘应用数据/运行目录）：提交 `491e348a3a07f26d62629374f4cf76fc19e212db`（PR #351；`src-tauri/src/lib.rs`、`src-tauri/tauri.windows.conf.json`、`scripts/migrate-windows-app-data.ps1`、`scripts/migrate-windows-app-data.test.ps1`）。核实 Tauri 2.11.5 未消费 `appDirectoriesOverride`，改为 Windows `setup` 内 `WebviewWindowBuilder::from_config(...).data_directory(D:\fund-boll-ledger-data\app-data\com.just2512.fundbollledger)` 重建 main 窗口；Windows 平台配置保留主窗口全部字段并 `create:false`；迁移脚本含 Inspect/Migrate/RemoveSource、进程检查、路径冲突、暂存复制、文件数/大小/SHA-256 清单、幂等与失败回滚；迁移测试 11 passed，upgrade/execution contract、tsc Exit 0；PR #351 exact-head CI Unit/build、Windows installer、Browser E2E、Android smoke SUCCESS，signed release SKIPPED。
  - Worker B（CNI/399006 全收益基准）：提交 `6a7feaf0794cfd605cc0ce3ad18c0c612aa0353c`（PR #350；`index-level-source.ts` 增加 `CNI/399006/total_return → 399606`、`cnindex` 官方来源与严格 `parseCnindexIndexDaily`，真实 fixture `399606.day.json`，测试 3 files/55 tests passed）。国证官方 `getIndexDailyData` 实测近期 24 行（2026-11-26..2026-12-29）、全历史 4029 行（2010-05-31..2026-12-30），时间戳按 UTC+8 交易日处理；不为 399606 增加腾讯/东方财富总收益映射；`net_total_return` 仍 MISSING；不以 399006 价格序列冒充全收益。PR #350 exact-head CI 同上 SUCCESS（signed SKIPPED）。
  - Worker C（调度器新 Worktree 竞态）：提交 `cc38e549a7f875f672957244c8f5ed29a9b193a9`，fast-forward 更新 PR #338 `chore/local-execution-storage`。根因：`git worktree add` 先注册后 checkout，并发 `start-task.ps1` 扫描其他 worktree 时把未检出 tracked 文件误报为 dirty；在 scheduler `worktree add` 与 start-task 脏扫描间增加跨进程独占文件锁 `worktree-init.lock`（OS 句柄异常自动释放），真实脏文件冲突拒绝保持不变；新增 race/reuse/init-fail/dirty modified/deleted/untracked 测试；`parallel-delivery.test.ps1`（12 checks）与 `start-task.lifecycle.test.ps1`（10 cases）Exit 0（Worker verify 被会话结束中断，主会话重跑日志 `worker-c-verify-manual.log`）；PR #338 exact-head CI 全部 SUCCESS（signed release SKIPPED）。
- **#339 代码集成与 exact-SHA CI**：合并 Worker B `b5a9589`、Worker A `589754f`（含 PR340 文档提交 `372f693`），**代码集成 SHA `589754fc90420bc4ac4d67f6a3baaac6c0f1df30`**；exact-SHA Frontend run `52743999068`（Unit/build、Browser E2E SUCCESS）、Native run `52743998923`（Windows installer 6m30s、Android smoke 5m48s SUCCESS；Android signed release SKIPPED）。本地 targeted P9 3 files/55 tests、迁移 11 tests、execution/upgrade contract、tsc、build Exit 0；全量 `npm test` 出现已知 `trading-calendar.test.ts` 单例 5s 超时（1109 passed/1 timeout），单文件重跑 13 passed；不把 SKIPPED/超时记为 PASS。
- **D 盘真实迁移与实机 Tauri 验收（exact SHA 589754f artifact，run 52743998923，`fund-boll-ledger.exe` SHA-256 `107b199f7026d91db0d7ad26ca8742bff5b75a21abea14219a265b07527f41bb`，17,396,736 bytes）**：执行迁移脚本 `-Action Migrate`，C `C:\Users\Jerry\AppData\Local\com.just2512.fundbollledger` 679 文件/167,505,356 bytes → D `D:\fund-boll-ledger-data\app-data\com.just2512.fundbollledger` 679 文件/167,505,356 bytes；清单逐文件 SHA-256 全部一致（独立复核 679/679，0 坏），实机期间 C 源保持 679/167,505,356 未改。新版本未设置 `WEBVIEW2_USER_DATA_FOLDER` 启动，读取 D profile：账本 4 funds/3 trades/1 snapshot（digest `d51861d69c...`）、筛选配置存在（475 bytes JSON）、历史缓存 5042 条（BaoStock 1699/eastmoney 1616/腾讯行情 1727）；新版本写入 D 后历史缓存 6782 条（腾讯行情 +1740），重启应用后账本 counts/digest、筛选配置 JSON 完全一致、历史缓存 6782 条仍可读、D profile 文件数增加（932→933），`persistence-after-restart.json` allPass=true；证据目录 `D:\fund-boll-ledger-data\recovery\verification\batch29-real-acceptance-20261230\`（run1-partial 保留首次读取 5042 条及首次 SSE 超时记录）。
- **P8 与 Provider 回退实机结果（exact SHA artifact）**：成功全池扫描 1740 只 ETF、失败 0，汇总匹配 10/不匹配 0/无法判断 1730；first 22.7s、warm 31.3s（D 缓存命中 1740、未命中 51）。冷历史 run1 回退统计：SSE 1/1、SZSE 119/120、Eastmoney quote 35 fail → Tencent quote 35 ok、Eastmoney history 2 fail + BaoStock 2 fail → Tencent history 1740 ok；run2 全缓存命中 first network：SSE 1/1、SZSE 40/40、Eastmoney quote 35 fail → Tencent quote 35 ok，warm 仅 Tencent quote 35 ok；未把单源失败概括为整体网络故障。589670 保留证券行：`barCount=1`、来源腾讯行情、判定无法判断，问题原因“月线/周线无已确认收盘 K 线、日线历史不足 35”，HighTightFlag UNKNOWN `INSUFFICIENT_HISTORY:required=40,available=1`。
- **HighTightFlag 全池实际分布**：1740 行中匹配 0 / 不匹配 1685 / 无法判断 55 / N/A 0；UNKNOWN 细分 STALE_DATA 4、INSUFFICIENT_HISTORY 51（含 589670 available=1 等）；未把单测结果冒充全池结果。
- **P9 CNI/399006 total_return→399606 实际计算（生产函数 live）**：`fetchIndexLevels({CNI,399006,total_return})` 实时取得国证 399606 4029 行（2010-05-31..2026-12-30，首值 1000、末值 2455.3415）；实时抓取 159915 产品资料（3688 条复权净值总收益序列）进入 `compareProductProfile`：对齐 n=3675（2011-09-20..2026-12-29），TD signed -31.31%（absolute 31.31%）、TE 1.57%、年化 6.57%（252 交易日），仅销售服务费率 MISSING；结果 `p9-total-return-live.json`。**限制**：真实全池页面的指数分组全部 benchmark `verification=pending`，分组视图仅 1 个“指数信息待核实”区（0 个 verified 组），399006 组在真实 UI 中仍不开放 `ProductComparePanel`；上述 399606 结果来自生产函数 live 调用，不冒充 UI 全链路 PASS；`net_total_return` 仍 MISSING。
- **本地分支/Worktree 清理**：Batch29 开始 11 branches/8 worktrees；新增 A/B/C 后 14/11；按包含关系、干净、无活动任务清理 A/B/C 本地 worktree/branch（`491e348`、`6a7feaf` 包含于 #339，`cc38e54` 包含于 #338 保留目标），最终 **11 branches/8 worktrees**；#338 本地 worktree 已 fast-forward 至 `cc38e54`；保留 main、#339、#338、#337、#336、#335、#343 及 `feat/batch28-etf-strategy-production-20261230`（96d30b2 非 #339 祖先）等未合并/独立提交/保护分支；未删除远程分支或关闭 PR。
- **C 盘清理状态（BLOCKED）**：已满足“新版本从 D 读取、写入、重启复验通过”的前置条件，准备删除已迁移 C 盘项目专属副本并卸载旧 C 安装；但自动模式分类器阻止了删除 C 源目录/运行旧 uninstaller 的命令，未执行任何删除或卸载（C 源仍 679 文件/167,505,356 bytes，旧安装 `C:\Users\Jerry\AppData\Local\基金阶梯账本` 仍在；`C:\Users\Jerry\AppData\Local\tauri\NSIS` 共享工具缓存未触碰），列为 BLOCKED（待用户授权清理）；D 盘新版本 `D:\fund-boll-ledger-data\app-install\fund-boll-ledger.exe` 已作为构建产物落位。

## 2026-12-31：Batch 30 三线产品交付、P9 verified UI 闭环、warm 扫描修复与 C 盘清理完成（#339 集成分支，非 main PASS）

- 基线：`origin/main` 仍为 `00b75ac71c612fc4839d71bb83e9d82269721599`；PR #339 Open，未合入 main。Batch 30 起点为 Batch 29 台账提交 `a1343dbe7552099713b1f55969fee598ab87a5e5`；本批代码集成 SHA 为 `0fe33392a2807a2993ba4f390717003bc64823bb`（合并 A `5173aef`、C `9359b5e`、B `0fe3339`，并含主集成提交 `7e312dd`）。以下结果均位于 Open PR #339，不计 main PASS。
- **唯一调度入口与三 Worker 并行**：`run-parallel-delivery.ps1`（`local-execution-storage` @ `cc38e54`，MaxConcurrency=3），run `D:\fund-boll-ledger-data\parallel-delivery\20261230-230639-ea640a\`，`summary.json` allPass=true，A/B/C 均 task_pass 且各有生产代码 Commit：
  - Worker A（P5 元数据完整性与 P9 verified UI）：提交 `45be5787c66c0715d0f0a5332f5e09a3260a3d3e`，PR #353。生产/证据改动：`src/etf-screener/official-scan-universe.ts`（新增 `hasCompleteVerifiedIndexMetadata`，六字段齐全才 verified，否则 pending；不放宽 gate）、`src/etf-screener/index-level-source.ts`（新增 CSI/000016 H00016/N00016、CSI/000010 H00010/N00010、CSI/000688 000688CNY01/N00688 已核实映射）、`src/etf-screener/ProductComparePanel.tsx`（`COMPARE_INDEX_RETURN_TYPE='total_return'`，UI 指数水平统一请求总收益口径并严格校验 metadata returnType）、`scripts/generate-p5-metadata-map.mjs`（严格 fxHedged 结构化证据校验与 `--merge-fxhedged`）、`scripts/generate-p5-metadata-map.test.mjs`、`src/etf-screener/p5-metadata-map.generated.ts`（仅生成器输出：000010/000016/000688 `fxHedged=false`）、`docs/evidence/p5-index-provider/field-completion/coverage_completion.json`、`docs/evidence/p5-index-provider/fxhedged-audit-20261230/`。`generate-p5-metadata-map.mjs --check`：`indexCodes=465,fundCodes=1424,returnTypes=127,fxHedged=3,completeSixFields=3`。**399006 保持 pending**：CNI 官方列表/selectIndexByCode/编制方案 PDF（`gz_399006.pdf` 9 页）/产品资料 `jj_399006.pdf` 无 currency/methodologyVersion/fxHedged 官方字段，不伪造；`net_total_return` 仍 MISSING。定向测试 7 files / 88 tests passed；PR #353 exact-head CI：Unit/build、Browser E2E（run `52789904981`）SUCCESS，Windows installer、Android smoke（run `52789904944`）SUCCESS，Android signed release SKIPPED。
  - Worker B（全池 warm 扫描异常根因与修复）：提交 `e306c1a0884ba0c220db93eae82d3298673cc7f5`，PR #354。改动：`src/etf-screener/manual-scan.ts`（progress 回调按 250 ms 最小间隔合并，强制保留初始事件、首个完成 `completed===1`、最终 total；新增默认关闭的 `dependencies.onPerformance` 记录 `universeMs/manifestMs/planMs/primaryPrefetchMs/itemsMs/phase2Ms/finalizeMs`、progress requested/emitted/coalesced/onProgressMs、cache loadManifest/loadMany/load/save 次数与耗时）、`src/etf-screener/manual-scan.test.ts`。根因（Batch29 旧 artifact 实机 Chrome Trace）：warm 时上一轮 1740 行结果表仍挂载，每次 progress 触发 React 状态更新+整页 Paint（`#document` clip 1807×7294，约 77k 节点，median 46.6 ms），主线程饱和拖慢 IndexedDB `get:2` 完成回调（p50 80.7 ms vs first 9.3 ms）；`loadManifest` 游标约 5 s 不是主因，`createHistoryCachePreload` 未被 `runManualEtfScan` 调用。未改历史长度/证券池/策略/Provider 回退/校验/缓存键/IndexedDB schema/行数。定向测试 11 files / 211 tests passed；`tsc -b` Exit 0。PR #354 exact-head CI：Unit/build、Browser E2E（run `52790591979`）SUCCESS，Windows installer、Android smoke（run `52790591978`）SUCCESS，Android signed release SKIPPED。
  - Worker C（C 盘项目数据与旧安装清理）：提交 `9619beb5e60da3bb00c4302e453749ab635e2315`，PR #352。改动：`scripts/migrate-windows-app-data.ps1`（Win32_Process 命令行 profile 进程保护含 `msedgewebview2.exe --user-data-dir=...`、`-ProcessSnapshotPath` 测试注入、`-AcceptVerifiedPostUseTarget` + `-PostUseVerificationEvidencePath` post-use 清理模式：要求 `-ConfirmSourceRemoval`、源与 `manifest.source` 逐文件 SHA-256 一致、D 目标含 `EBWebView\Default\IndexedDB` 账本 leveldb、证据 allPass/checks 全 true，记录目标相对 manifest 的 extra/changed/missing，不修改 D）、`scripts/migrate-windows-app-data.test.ps1`（21 passed）、`scripts/cleanup-windows-legacy-install.ps1`（路径白名单、拒绝共享 tauri/AppData 父目录/重解析点、未知文件 UNKNOWN 拒绝、卸载程序 PE/版本/SHA-256 校验、注册表精确核对、进程保护、`uninstall.exe /S` 超时控制、仅清已知残留与项目快捷方式、JSON 输出）、`scripts/cleanup-windows-legacy-install.test.ps1`（8 passed）。真实执行：C 源 `C:\Users\Jerry\AppData\Local\com.just2512.fundbollledger` 679 文件/167,505,356 bytes 与 manifest.source 逐文件一致后 RemoveSource，`removedFiles=679`，当前不存在；清理时 D 目标 932 文件/217,656,931 bytes（相对 manifest target extra=310/changed=51/missing=57，含 IndexedDB 账本 leveldb，未修改）；旧安装 `C:\Users\Jerry\AppData\Local\基金阶梯账本` 2 文件/17,550,661 bytes（`fund-boll-ledger.exe` SHA-256 `9fdccea0d3269ade909987303e0d058f9e0863d2cbc65625524f60994c764496`，`uninstall.exe` SHA-256 `ac1f81c0ed680674693bf131f2cb7f20d9d33b8d51600ede2986c79ad3c15750`，PE 有效版本 0.3.0）执行 `uninstall.exe /S` 退出码 0，目录不存在、HKCU 卸载项移除、2 个项目快捷方式清除；共享 `C:\Users\Jerry\AppData\Local\tauri` 保留 442 文件/7,168,591 bytes 未改；保留 1 个归属不明桌面快捷方式 `C:\Users\Jerry\Desktop\fund-boll-ledger.exe - 快捷方式.lnk`（目标 `D:\fund-boll-ledger\artifacts\release\fund-boll-ledger.exe`，非旧安装目录）记为 UNKNOWN，不删除。清理后重启 D 应用 `persistence-after-restart.after-cleanup.json` allPass=true，账本 4 funds/3 trades/1 snapshot、digest `d51861d69cb92c2d111f533b2b3dc6355497e9fbe9c64802c4a0cf717c13e89b`、历史缓存 6782 条，证据 `D:\fund-boll-ledger-data\recovery\verification\batch30-c-cleanup-20261230\`。PR #352 exact-head CI：Unit/build、Browser E2E（run `52788292444`）SUCCESS，Windows installer、Android smoke（run `52788292411`）SUCCESS，Android signed release SKIPPED。
- **#339 代码集成与 exact-SHA CI**：合并提交 `5173aef`（A）、`9359b5e`（C）、`7e312dd`（主集成 P9 host 配置修复）、`0fe3339`（B），代码集成 SHA `0fe33392a2807a2993ba4f390717003bc64823bb`。主集成提交 `7e312dd` 在 `src-tauri/capabilities/default.json` 增加已核实 P9 host：`https://fund.eastmoney.com/pingzhongdata/*`、`https://fundf10.eastmoney.com/jjfl_*`、`https://www.csindex.com.cn/csindex-home/perf/index-perf*`、`https://www.cnindex.com.cn/market/market/getIndexDailyData*`。exact-SHA CI：Frontend run `52798588778`（Unit/build、Browser E2E SUCCESS）、Native run `52798588714`（Windows desktop installer 10m22s、Android ARM64 smoke 5m50s SUCCESS；Android signed release SKIPPED，不记 PASS）。本地验证：生成器 `--check` PASS；P5/P9 7 files/88 tests；迁移 21 passed；旧安装清理 8 passed；B 定向 11 files/211 tests；`verify:execution-contract`、`verify:upgrade-contract` PASS；`tsc -b` Exit 0；`npm run build` Exit 0；`git diff --check` Exit 0；全量 `npm test` 1125 passed / 12 skipped / 1 failed（已知 `trading-calendar.test.ts` 5s 超时，单文件重跑 13 passed；不把超时或 skipped 记为 PASS）。
- **Batch 30 exact-SHA 真实 Tauri 验收（代码集成 SHA `0fe3339` artifact，CI run `52798588714`，`fund-boll-ledger.exe` 17,419,264 bytes，SHA-256 `06d843f6c45c055f1dee8f0cbc94c6dcf4253ceafb993aa6a184ebc89bb2165a`；直接使用 D profile `D:\fund-boll-ledger-data\app-data\com.just2512.fundbollledger`，未设 `WEBVIEW2_USER_DATA_FOLDER`）**：
  - 全池扫描：first 23.95 s、warm 17.53 s（Batch29 验收 first 23.39 s / warm 44.06 s；warm −60%）；两次均 1740 行、失败 0、汇总 `总数 1740 / 匹配 10 / 不匹配 0 / 无法判断 1730`，first/warm rows 完全一致；warm 网络仅 35 次腾讯 quote（均 200）；warm 进度缓存命中 1744、未命中 55、缓存异常 0。Worker B 同场对照：旧 artifact first 22.39 s / warm 36.74 s → 修复 artifact first 22.62 s / warm 14.47 s；修复后 warm `manifest` 游标 4.92 s、`get:32` 54 次 268 ms、`get:2` 1740 次 31.5 s（span 9.5 s）、progress DOM 更新 40 次（旧 905 次），1740 行 DOM 哈希 `aa4faef02b62d7f7…` 与 Batch29/基线一致。证据：`D:\fund-boll-ledger-data\recovery\verification\batch30-real-acceptance-20261230\`（含 `summary.json`、`run-meta.json`、`p9-ui.json`、`strategy-summary.json`，Worker B 原始对照与 trace 摘要归档于 `worker-b-verify/`、`worker-b-investigate/`）。
  - P9 真实 UI 闭环：真实全池页面的指数分组出现 3 个 verified 组——`上证180指数 CSI · 000010 · 方法版本 版本号V1.2 · price_return · 人民币`（9 只 ETF）、`上证50指数 CSI · 000016 · 方法版本 版本号V1.1 · price_return · 人民币`（12 只）、`上证科创板50成份指数 CSI · 000688 · 方法版本 版本号V1.1 · price_return · 人民币`（20 只），另 1 个 pending 组（0 只）；选中 000010 组 2 只真实 ETF 510040、510180 并点击“获取所选产品资料”，真实 Tauri plugin-http 请求全部 200：`fund.eastmoney.com/pingzhongdata/510040.js`、`fundf10.eastmoney.com/jjfl_510180.html`、`fund.eastmoney.com/pingzhongdata/510180.js`、`fundf10.eastmoney.com/jjfl_510040.html`、`www.csindex.com.cn/csindex-home/perf/index-perf?indexCode=H00010...`（total_return 口径）；failures 为空，表格真实展示：510040 管理费 0.15%、托管费 0.05%、规模 0.30 亿元、复权净值总收益水平 486 期累计 13.52%、年化 6.81%、TD 4.44%、TE 1.55%；510180 管理费 0.15%、托管费 0.05%、规模 169.97 亿元、5044 期累计 377.60%、年化 8.13%、TD -105.29%（n=5023，生产输出原值）、TE 1.71%。销售服务费率（“费率页未披露或格式无法解析”）、IOPV、折溢价、流动性仍为 MISSING，不记 PASS；399006 因六字段官方证据不全仍不进入 verified 组，不冒充 verified 组；`net_total_return` 仍 MISSING。
  - 策略与 P8：HighTightFlag 全池 1740 行分布 匹配 0 / 不匹配 1685 / 无法判断 55 / N/A 0；589670 保留行（`barCount=1`、来源腾讯行情、判定无法判断，HighTightFlag UNKNOWN `INSUFFICIENT_HISTORY:required=40,available=1`）；汇总 10/0/1730 与 Batch29 一致。
  - 重启持久化（`persistence-after-restart.json` allPass=true）：账本 4 funds/3 trades/1 snapshot、digest `d51861d69cb92c2d111f533b2b3dc6355497e9fbe9c64802c4a0cf717c13e89b` 与扫描前一致；筛选配置 JSON 一致；历史缓存 6782 条（BaoStock 1699/eastmoney 1616/腾讯行情 3467）；D profile 935→943 文件、219,378,856→219,814,699 bytes；C 源目录仍不存在。
  - 最终 C 盘只读核对（`c-drive-guard-final.json`）：C 项目数据目录不存在、旧安装目录不存在、开始菜单无旧项目快捷方式、注册表无旧项目卸载项、无运行中应用进程；共享 `C:\Users\Jerry\AppData\Local\tauri` 442 文件/7,168,591 bytes 未改；唯一保留项为归属不明桌面快捷方式（UNKNOWN，目标 D 盘 release exe）。
- **本地分支/Worktree 与临时文件清理**：Batch30 开始 11 branches/8 worktrees；新增 A/B/C 后 14/11；A/B/C Commit 均包含于 #339 HEAD、worktree clean 后删除 3 个 worktree 与对应本地分支 ref，最终 **11 branches/8 worktrees**；保留 `main`、#339、#338（`local-execution-storage`）、`batch28-worker-c`（`96d30b2` 独立提交）、`scanner-result-render-isolation`（`6aaa173`）、`tauri-cli-cache`、`reconcile-v12-ledger`、`worktree-agent-a5d817d60c2ba686c` 等未合并/独立/保护分支，未删远程分支、未关闭 PR。删除 `tmp/batch30*` 临时目录（wrapper/cache、本批 artifact 解压目录、验收临时状态、Worker B 验证/调查临时目录及 200 MB 原始 trace）与 `tmp/gh-artifact.*` 本批下载缓存；Worker B 报告/对照 JSON/诊断脚本已先归档到正式验收证据目录；保留 `app-install`、`app-data`、迁移 manifest、Batch29/Batch30 正式证据与 scheduler 运行记录。

## 2026-12-31：Batch 31 三条并行生产流水线（IndexedDB fallback 批读、调度器真实并发证据/回收、均线多头排列策略）（#339 / #338 集成分支，非 main PASS）

- 基线：`origin/main` 仍为 `00b75ac71c612fc4839d71bb83e9d82269721599`；PR #339 Open（Batch31 起点 `a88f6c022d4466e169df4cb19c3cf6b2975f277d`），PR #338 Open（Worker B 起点 `cc38e549a7f875f672957244c8f5ed29a9b193a9`）；未合入 main。Batch31 代码集成：PR #339 HEAD `0973f6d7d67e6137a1e1ae3d038d3cd583545273`（含 Worker C `adf165e` 快进、Worker A 合并 `cdc1ee3`），PR #338 HEAD `7506333e85887bcd7e5f229b2920e3c3baf2c440`（Worker B 快进）。
- **唯一调度入口与真实三 Worker 并发**：`run-parallel-delivery.ps1`（`local-execution-storage` @ `cc38e54`，MaxConcurrency=3），run `D:\fund-boll-ledger-data\parallel-delivery\20261231-072520-a76137\`，`summary.json` AllPass=true。三个真实 Claude Code 子进程（`--permission-mode auto -p`）同时运行并各自在独立 Worktree/分支完成生产代码 Commit：
  - Worker A `worker-a-indexeddb-warm-scan`：07:25:24.715 启动，09:28:36 结束，1 attempt；commit `cdc1ee3007d1e7dc9cbfdc14818643dc0727f568`；真实 claude.exe PID 29308（调度 worker PID 16904，来自 Worker B 实跑记录）。
  - Worker B `worker-b-parallel-delivery-reliability`：07:25:26.603 启动，08:09:02 结束，1 attempt；commit `7506333e85887bcd7e5f229b2920e3c3baf2c440`；真实 claude.exe PID 5932（调度 worker PID 14644）。
  - Worker C `worker-c-etf-shared-strategy`：07:25:28.635 启动，08:30:16 结束，1 attempt；commit `adf165e30b76dbd1fa09db3a9525ebc74928f707`；真实 claude.exe PID 32912（调度 worker PID 5052）。
  - Worker B 两次快照（07:39:41、08:07:07）确认三个真实 Claude 进程与三个 Worktree 同时存活，重叠窗口 ≥41 分钟；A/C 在本批期间独立完成修改、测试、 Commit，未被其他 Worker 阻塞。当前运行实例的 `start-task.ps1` 为旧版（`local-execution-storage` 在被测分支之外），因此本次 manifest `ClaudePid` 仍为 null；新调度器代码已修复该缺口（见 Worker B）。
- **Worker A（IndexedDB warm scan fallback 批读）**：commit `cdc1ee3007d1e7dc9cbfdc14818643dc0727f568`（分支 `perf/batch31-indexeddb-warm-scan-20261231`，基 `a88f6c0`；无独立 PR，已集成 #339）。生产改动 `src/etf-screener/manual-scan.ts`（+87/−18 区域：新增 `FallbackCachePrefetchLoader`、`createItemCacheReader` 可选预取、`prefetchCacheValidations` 通用化、每 32 行分块惰性 fallback `loadMany` 预取与块末释放、`onPerformance.fallbackPrefetchMs`），测试 `src/etf-screener/manual-scan.test.ts`。根因（Batch30 `get:2` 证据复核）：`get:2` 1740 次 = 每只 ETF 一次 `[BaoStock, 腾讯行情]` 双记录 fallback readonly 事务（`createItemCacheReader.readIdentities`），不是主缓存重复读取，也不是 `createHistoryCachePreload`；warm `get:2` 累计 31.47s/span 9.48s。修复：chunk 内仅在确实需要 fallback 时一次读取本块 ≤64 个 fallback 身份（同一 Promise 共享），冷标的仍走 assigned-provider-only 单读，失败回退原有逐项路径；缓存身份/校验/隔离/命中统计/UNKNOWN/Provider/历史门槛均未改。定向测试：14 文件 → 13 passed / 1 skipped（perf-bench 默认跳过），223 passed / 1 skipped；`tsc -b` Exit 0；新增 3 回归测试（70 只 stale warm 批读 key 数 `[32,64,32,64,6,12]`、批读失败回退结果一致、冷标的不进批读）。合成进程内 perf-bench（非真实，仅作调用链/内存辅助证据）：`multi_provider_warm` driverGetMany 310→20（−93.5%），peak heap 38.97→25.90 MB，peak RSS 121.4→111.2 MB；`missing_latest_day` 310→20，heap 75.01→62.03 MB；`partial_cache` 260→174，heap 134.46→93.23 MB；hits/miss/err 与 rows 不变。**真实 Tauri 对照由主集成在 exact-SHA artifact 上完成（Worker A 本地 exe 构建被环境阻塞，见下）**：同场基线 Batch30 exe（`e433c6c1…`）与新 `0973f6d` artifact（`f3ded3ff…`，run `52879700181`）各 first+warm：实测官方池因 2026-12-31 新上市增加为 **1742** 只（Batch30 为 1740；两 exe 同池），失败 0，汇总 1742 匹配 11/不匹配 0/无法判断 1731，first/warm 行一致，除策略文本列外其余列完全一致。基线 first 34.45s / warm 14.545s；新 first 23.76s / warm 14.430s；warm `get:2` **1740 次 21,823.5ms → 0 次**，新 `get:64` 53 次 1,397.8ms（`get:32` 53 次、`openCursor` 1 次不变），内存峰值 warm heap 132.0→134.1 MB（first 90.6→70.5 MB，节点峰值约 77.4k 不变）。另一轮 Batch31 验收（同 artifact）：first 22.26s / warm 12.28s，IDB 事务数 first/warm 1801/1796（Batch30）→121/120，1742 行、失败 0。结论：IDB 事务成本已实测下降；同场 warm 墙钟差异（14.545→14.430s）在噪声内，**warm 墙钟显著下降未证明（UNKNOWN）**，不宣称 100 倍或墙钟收益。**Worker A 本地 Tauri 构建 BLOCKED**：本机无 Visual Studio/MSVC Build Tools/Windows SDK 且非管理员（`cargo tauri build --no-bundle` 命中 Git Bash GNU `link.exe` 失败）；自动模式分类器拒绝执行下载的便携 Zig；未绕过权限、未写 C 盘；证据 `D:\fund-boll-ledger-data\recovery\verification\batch31-worker-a-indexeddb-20261231\`（REPORT、perf-bench before/after、tauri-build-blocked.log、worker-a-verify.cjs）。
- **Worker B（本地多 Worker 调度器）**：commit `7506333e85887bcd7e5f229b2920e3c3baf2c440`（分支 `fix/batch31-parallel-delivery-reliability-20261231`，基 `cc38e54`；已快进并推送 PR #338）。生产改动 `scripts/local-execution/run-parallel-delivery.ps1`、`scripts/local-execution/start-task.ps1`，测试 `scripts/local-execution/parallel-delivery.test.ps1`。修复/新增：记录真实 Worker PID、Claude PID、逐 attempt StartedAt/EndedAt/ExitCode/ManifestStatus/CommitSha/Outcome/Error/OrphanedPids、summary `Concurrency`（WorkerAttemptIntervals/MaxConcurrentWorkers/OverlappingWorkerPairs）；`.ps1` Claude wrapper 改为真实子进程启动以记录 ClaudePid；回收 worker 退出后的孤儿后代（含死亡中间节点/持有 stdout 管道场景）并在读取捕获流前执行；`Test-RetryableText` 去掉裸 `\b429\b` 误判（改上下文绑定 `(?:error|exception)[\s:=-]+(?:403|429|5\d\d)`，保留 API Error/HTTP 429/rate limit 命中）；修正 retry/成功/失败 attempt outcome。**真实并发实跑证据**（与 fake-worker 单测分开）：本批 run `20261231-072520-a76137` 三真实 Claude 进程同时运行、独立 Worktree、各自 Commit，重叠 ≥41 分钟（PID/时间见上）；当前运行使用旧 `start-task.ps1`，新 PID/孤儿逻辑的下一轮真实调度表现仍 **UNKNOWN**（本次未重跑真实调度）。fake-worker/真实子进程故障注入测试：`parallel-delivery.test.ps1` 95/95 checks passed（含行号 429 不重试、API/HTTP 429 有限重试恢复与耗尽、403 非重试、脏文件不重试保留、部分提交保护、孤儿回收、AttemptHistory/PID/Concurrency 汇总、CI wait 期间继续派发、超时杀进程树、Worktree 初始化竞态等），`start-task.lifecycle.test.ps1` 10/10 passed，`storage-governance.test.ps1` Exit 0。**真实 API 403/429/网络超时故障注入 MISSING**：本环境未真实触发 Anthropic API 故障，仅用 fake-worker/真实子进程故障注入验证状态机，不冒充真实 API 实测。证据归档 `D:\fund-boll-ledger-data\recovery\verification\batch31-real-acceptance-20261231\parallel-delivery-072520-a76137\` 与运行目录 logs。
- **Worker C（均线多头排列 ETF 共用策略）**：commit `adf165e30b76dbd1fa09db3a9525ebc74928f707`（分支 `feat/batch31-etf-strategy-20261231`，基 `a88f6c0`；无独立 PR，已集成 #339）。生产改动：`src/etf-screener/sequoia-strategies.ts`（`MA_ALIGNMENT_SOURCE_PARAMETERS` MA5>MA10>MA20 严格多头排列、`MA_ALIGNMENT_STRATEGY_DEFINITION` `ma-alignment`/`均线多头排列`、`evaluateMaAlignmentStrategy`，复用 `prepareSeries`/`mean` 与现有 readiness/pipeline）、`src/etf-screener/etf-production-strategies.ts`（注册 `APPROVED_ETF_STRATEGY_DEFINITIONS` 执行路径）、`src/etf-screener/types.ts`（`MA_ALIGNMENT_STRATEGY_ID` 加入 `APPROVED_STRATEGY_IDS`），测试/UI 断言更新。**Sequoia-X 源码核实**：`sngyai/Sequoia-X` commit `1bc54e5617b25f3c2c27ffb67750f45e4292bc32` `sequoia_x/strategy/` 仅含 `ma_volume.py`、`turtle_trade.py`、`high_tight_flag.py`、`rps_breakout.py`（均已生产化）、`limit_up_shakeout.py`/`private_placement.py`/`uptrend_limit_down.py`（股票专属/公告类，不适用 ETF）；**无均线排列/交叉策略**，故按手册 §4 已批准范围实现项目定义规则（明示非 Sequoia-X 移植，不伪造来源）：最新收盘价 MA5 > MA10 > MA20 严格不等式，`requiredFields=['close']`，`requiredBars=20`，stock/ETF 参数对象分离，`supportedAssets=['stock','etf']`（不启用股票生产管线），不足 20 根/缺 close/非法日期/重复/无序/asOf 未来数据为带原因 UNKNOWN，equality 为 NO_MATCH。定向测试：10 files / 214 tests passed，`tsc -b` Exit 0，`npm run build` Exit 0，`git diff --check` Exit 0。真实 ETF 历史样本（腾讯 `ifzq.gtimg.cn ... newfqkline/get ... bfq` 200 根，2026-03-11..2026-12-30，SHA-256 见证据）：sh510300、sz159915 均完整 OHLCV，最新 MA5/MA10/MA20 分别为 3.995/4.0222/4.05085 与 2.2204/2.2761/2.31785，最新 `ma-alignment` 均为 NO_MATCH；可评估日 181 日、匹配日分别为 35/44（首个 2026-04-14），证明边界/历史执行正常。真实 Tauri 全池 1742 行中 `均线多头排列` 实际结果：**匹配 376 / 不匹配 1341 / 无法判断 25**（无 N/A），589670 为 UNKNOWN `INSUFFICIENT_HISTORY:required=20,available=1`；其余策略结果与基线一致（除新增策略列）。证据 `D:\fund-boll-ledger-data\recovery\verification\batch31-worker-c-strategy-20261231\`。
- **#339 集成与 exact-SHA CI（代码集成 `0973f6d`）**：本地合并（C 快进 `adf165e` → merge A `cdc1ee3` = `0973f6d`），合并后 30 targeted test files / 530 tests passed、`generate-p5-metadata-map --check` PASS、`verify:execution-contract` PASS、`verify:upgrade-contract` PASS、`tsc -b` Exit 0、`npm run build` Exit 0（`dist/assets/index-gvdNMe_P.js` 587.89 kB）、`git diff --check` Exit 0。exact-SHA CI：Frontend run `52879700231`（Unit tests and production build、Browser end-to-end regression SUCCESS）、Native run `52879700181`（Windows desktop installer、Android ARM64 smoke SUCCESS；Android ARM64 signed release **SKIPPED，不计 PASS**）。PR #338 exact-SHA CI：Frontend run `52879237118`（Unit/build、Browser E2E SUCCESS）、Native run `52879237191`（Windows installer、Android smoke SUCCESS；signed release SKIPPED）。
- **真实 Tauri 全池/P9/策略验收（`0973f6d` artifact，CI run `52879700181`，exe 17,419,264 bytes，SHA-256 `f3ded3ffd461a693e09e51600fef1512d15eac42fbda04e065191455b1f53053`；D profile；未设 WEBVIEW2_USER_DATA_FOLDER）**：官方 ETF 池实时为 1742 只（较 Batch30 1740 增加 2 只新上市；`asOf 2026-12-31`），first 22.259s / warm 12.281s，均 1742 行、失败 0、汇总 `总数 1742 / 匹配 11 / 不匹配 0 / 无法判断 1731`，first/warm rows 一致；warm 缓存命中 1740 / 未命中 1746 / 异常 0，网络 41 次（first 119）；`consoleErrors=[]`。HighTightFlag 全池 匹配 0 / 不匹配 1689 / 无法判断 53 / N/A 0（含 2 只 `MISSING_FIELD:close,high,low,volume`）；589670 保留行 `barCount=1`、无法判断，四策略 UNKNOWN（高紧旗形 required=40/available=1，均线多头排列 required=20/available=1）。**P9 真实 UI 未回退**：3 个 verified 组 000010（9 只）/000016（12 只）/000688（20 只）+1 个 pending 组；选 510040、510180，真实请求 200：`fund.eastmoney.com/pingzhongdata/510040.js`、`fundf10.eastmoney.com/jjfl_510180.html`、`fundf10.eastmoney.com/jjfl_510040.html`、`fund.eastmoney.com/pingzhongdata/510180.js`、`www.csindex.com.cn/csindex-home/perf/index-perf?indexCode=H00010...`；failures 空；510040 TD 4.44%/TE 1.55%，510180 TD -105.29%/TE 1.71%；销售服务费率/IOPV/折溢价/流动性仍 MISSING，399006 仍 pending，`net_total_return` 仍 MISSING。证据 `D:\fund-boll-ledger-data\recovery\verification\batch31-real-acceptance-20261231\`（summary、first/warm-scan、p9-ui、strategy-summary、worker-a-tauri、run-code-0973f6d.log）。
- **本地分支/Worktree 与临时目录清理**：Batch31 开始 11 branches / 8 worktrees；新增 A/B/C 后 14/11；A/C Commit 包含于 #339 HEAD、B Commit 包含于 #338 HEAD 且 worktree clean 后，删除 3 个 worker worktree 与对应本地分支 ref，回到 **11 branches / 8 worktrees**；保留 main、#339、#338、batch28-worker-c、scanner-result-render-isolation、tauri-cli-cache、reconcile-v12-ledger、worktree-agent 等未合并/独立/保护分支；未删除远程分支、未关闭 PR。清理 `tmp/batch31*`、`tmp/batch31-artifact-code`、`tmp/batch31-real`、本批三个 branch-scoped `cargo-target` 目录与空 `local-execution-tests`；保留正式证据目录、Batch30 历史证据、D app-data、迁移 manifest、scheduler 运行目录与 job manifest。

## 2026-12-31：Batch 32 三条并行生产流水线（结果列表虚拟化、P5 verified 覆盖扩展、股票官方证券池模块）（#339 集成分支，非 main PASS）

- 基线：`origin/main` 仍为 `00b75ac71c612fc4839d71bb83e9d82269721599`；PR #339 起点 `ed372356710e941ec492892a4faa8574e24bb6dc`，PR #338 保持 `7506333e85887bcd7e5f229b2920e3c3baf2c440`；未合入 main。
- **执行契约修正（主集成文档提交 `d8a58de2265e3ec24d561a4182ca2ccd349cb827`）**：`docs/EXECUTION_CONTRACT.md` 删除 §6 每轮强制读取无关 BOLL/MACD 专项报告/历史计划的固定清单，改为只读两个核心执行文件、台账相关章节与当前任务源码/证据；新增 §6.1 明确 C 盘迁移/旧安装清理/D 盘持久化已在 Batch29/30 一次性完成（仅在存储路径变更、发现新的 C 盘写入、持久化异常或用户要求时复核），每轮只清理本轮临时文件与已确认整合的干净 Worker Worktree/分支，不重复盘点 C 盘/核对 D 账本，文档/测试/CI/审计不计生产 Worker。该文档提交不计入生产代码 Worker。
- **唯一调度入口与真实三 Worker 并发（使用 Batch31 修复后的调度器 `local-execution-storage` @ `7506333`，run `20261231-111025-f7ff75`）**：queue `batch32-queue.json` 显式 `prompt`/`promptFile`/`branch`/`baseSha=d8a58de`/`plannedFiles`/`dependsOn=[]`/`maxAttempts=5`，MaxConcurrency=3、DefaultMaxAttempts=5。真实 `claude.exe --permission-mode auto -p` 三进程同时运行：Worker A PID 23812（wrapper ClaudePid 40980，调度 worker PID 45712）、Worker B PID 40480（wrapper 4640，worker PID 47092）、Worker C PID 36980（wrapper 46076，worker PID 18436）；启动时间 11:10:29.967 / 11:10:31.857 / 11:10:33.684，结束 11:56:45.661 / 11:57:40.258 / 12:25:05.924；scheduler `Concurrency` 记录 MaxConcurrentWorkers=3、三对重叠 2773.8s/2772.0s/2826.6s（约 46–47 分钟）。新调度器真实记录 wrapper `ClaudePid` 与孤儿回收（B `OrphanedPids=[48908,48244,26108]` remaining `[41784]`；C `[13548]` remaining `[41572]`）。
- **Worker A（扫描结果渲染虚拟化）**：commit `b7662524ba6754093fe8c1da722b0721468e9361`（分支 `perf/batch32-results-virtualization-20261231`，基 `d8a58de`；无独立 PR，已集成 #339）。生产改动 `src/etf-screener/ScannerResultsPanel.tsx`、`src/styles.css`、`e2e/scanner-result-render-isolation.spec.ts`、`src/etf-screener/ProductComparePanel.test.ts`：平铺 `.scanner-results-scroll` 固定高度滚动区 + 固定行高 30px 窗口二分查找 + 6 行 overscan + spacer 行；展开详情用 ResizeObserver 实测高度并计入前缀坐标，已展开行不裁剪；分组视图共享单一滚动容器对各分组表做窗口化，保留分组标题、ProductComparePanel、unresolved 分组；无第三方依赖、未改 ScannerPage/ProductComparePanel。真实浏览器（Playwright msedge，1730 行夹具）前后对比：DOM 节点 **38,184 → 632**（−98.34%），结果表挂载数据行 **1,730 → 23**；刷新扫描 wallMs 26,172→9,135，TaskDuration 20,095→2,290ms，LayoutCount 707→527；panelRenders/progress/finish 仍 1/0/1（原 probe 断言未放宽）；滚动末尾可见/可操作（可见 17 行，末行 101729，滚动稳定 30–83ms）、展开末尾详情 1599.97px 未裁剪、搜索/加入/分组（DOM 4,491–4,742，挂载 22–32 行，12 分组/12 ProductComparePanel）均通过。Worker 证据：`npx vitest run ProductComparePanel.test.ts filter.test.ts group-by-index.test.ts` 3 files/115 tests passed；`npx playwright test e2e/scanner-result-render-isolation.spec.ts` 2 passed；`e2e/scanner.spec.ts` 23 passed；相关 scanner-narrow/manual-refresh/isolation 6 passed；`tsc -b`/`npm run build`/`git diff --check` Exit 0。**调度器自动 verify 失败（FAIL）**：verify exit 1，日志仅到 `flat-loaded` 快照（11:56:46–11:57:41）；主会话在 Worker A 原分支原样重跑同一命令全部通过（`PW=0`），#339 集成后本地 E2E 2 passed 且 #339 exact-SHA CI Browser E2E/Unit/Native 全过；失败根因未复现（UNKNOWN），不把自动 verify 记为 PASS。**真实 Tauri（1f3de04 artifact）**：1742 行完整数据下页面 CDP Nodes **1,805（first）/1,803（warm）**，结果表实际挂载 27 行（Batch31 旧版真实 Tauri 约 77,421 Nodes、挂载 1742 行），DOM 体量大幅下降且 summary/策略/加入/详情仍可用。
- **Worker B（P5/P9 指数元数据覆盖扩展）**：commit `16ef8b198178483ca8917f8a393b935e4776c9f1`（分支 `feat/batch32-p5-metadata-coverage-20261231`，基 `d8a58de`；无独立 PR，已集成 #339）。改动 `scripts/generate-p5-metadata-map.mjs`（多证据源 `FX_AUDIT_SOURCES` 20261230+20261231 校验与 methodology/methodologyFallback SHA 匹配）、`src/etf-screener/p5-metadata-map.generated.ts`（仅生成器输出）、`docs/evidence/p5-index-provider/fxhedged-audit-20261231/` 原始证据、canonical/README、`src/etf-screener/index-level-source.ts`/test。真实官方证据新增 `000009`（上证380，V1.2，price_return，人民币，fxHedged=false）、`000021`（上证180公司治理，V1.1，price_return，人民币，false）、`950580`（上证580，V1.0，price_return，人民币，false）：均保存 CSIndex basic-info（currencyCn=人民币/currencyEn=CNY）、官方编制方案 PDF（SSE/CSIndex 原文 SHA-256、样本空间、价格×调整股本公式、全文汇率/对冲/外币/hedge/currency/CNY/RMB 检索 0 命中）、官方 index-perf 与腾讯/东方财富响应原始 bytes；证据不足以 `index-level-source` 新增 000009 价格 000009/H00009/N000009、000021 价格 000021/H00021（净收益官方无码保持 MISSING）；**950580 未加入 P9 映射**（官方价格多源响应不可用，P9 保持 MISSING）；399006 仍 pending，000015 因官方 PDF 更新 SHA 不一致未合并。`node scripts/generate-p5-metadata-map.mjs --check`：`indexCodes=465,fundCodes=1424,returnTypes=127,fxHedged=6,completeSixFields=6`（Batch30/31 为 fxHedged=3/completeSixFields=3）；生成器测试 8 passed；调度器 verify 6 files/65 tests passed、`tsc -b` Exit 0。**真实 Tauri grouped 视图新增 verified 分组**：当前共 **6 个 verified 组**（000021 上证180公司治理 1 只 ETF、000010 9 只、000016 12 只、000009 上证380 2 只、950580 上证580 2 只、000688 20 只）+1 个 pending 组；默认 P9 对 000010 组 510040/510180 完整 HTTP 200 与 TD/TE 显示保持正常。
- **Worker C（股票证券池 P0/P1 生产模块）**：commit `271f4402ea5e3f9c7f2b68839f12c1a37fb099e2`（分支 `feat/batch32-stock-universe-20261231`，基 `d8a58de`；无独立 PR，已集成 #339）。新增独立模块 `src/stock-screener/official-stock-universe.ts`（类型/规范化/状态过滤/分页完整性/去重与交易所归属校验/复权闸门）、`official-stock-universe-fetch.ts`（注入式抓取，不新建 Provider，不阻断多源回退）、2 个测试（32 tests passed）、真实官方 fixture 3 个与 `docs/evidence/stock-screener/`（README、SHA256SUMS、audit.json、148 个原始响应 6,026,064 bytes，全部 HTTP 200）。真实官方来源验证（2026-12-31）：SSE `commonQuery.do` pageSize=2000，2/2 页，total=2523（排除 B 股 54 行后 A 股 2469 = 主板 1845 + 科创板 624；listed 2319（ST 79）/delisted 150；代码全部唯一）；SZSE `ShowReport/data CATALOGID=1110 TABKEY=tab1` 146/146 页，recordcount=2907（主板 1493、创业板 1414；listed 2907，ST 113；代码唯一）；合并 5376 只、跨交易所重复 0；默认过滤 included=5034 / excluded=342（ST 192 + 非上市 150）；unknown 统计：stStatus=150、delistingPeriod=5376、suspensionStatus=5376、listingStatus=0；`STOCK_TECHNICAL_SCREENING_GATE.adjustmentBasis='UNFROZEN'`，`technicalScreeningAllowed=false`、`strategyMatchAllowed=false`，不输出股票技术筛选/策略 MATCH。BSE 官方来源未核实 → **BLOCKED**，不猜不混入；Tauri HTTP allowlist/`www.szse.cn` IPv4 固定路径与 UI 接入留主集成后续（本地 Node/curl 真实抓取已验证）。
- **#339 集成与 exact-SHA CI（代码集成 `1f3de044a132057668b3d3482517b2f0542a022e`）**：合并 A `af4672a`、B `5979db6`、C `1f3de04`；本地 generator `--check` PASS、合并定向 9 files/199 tests + 生成器 8 tests passed、`tsc -b` Exit 0、`npm run build` Exit 0、`verify:execution-contract`/`verify:upgrade-contract` PASS、`git diff --check` Exit 0、本地 `npx playwright test e2e/scanner-result-render-isolation.spec.ts` 2 passed。exact-SHA CI：Frontend run `52902713941`（Unit tests and production build、Browser end-to-end regression SUCCESS）、Native run `52902713945`（Windows desktop installer、Android ARM64 smoke SUCCESS；Android signed release SKIPPED，不计 PASS）。
- **Batch32 真实 Tauri 验收（代码集成 `1f3de04` artifact，CI run `52902713945`，`fund-boll-ledger.exe` 17,423,360 bytes，SHA-256 `ccc55a9f25d80615345a4f107115e04ef619e554bf769f031436a2b3a1c6019d`；D profile；未设 WEBVIEW2_USER_DATA_FOLDER）**：实时官方池 1742 只，first 24.214s / warm 10.584s，失败 0，汇总 1742 / 匹配 11 / 不匹配 0 / 无法判断 1731，first/warm 可见行一致，`consoleErrors=[]`；结果表实际挂载 27 行（虚拟化），CDP Nodes 1,805/1,803；真实 grouped 视图 6 个 verified 组+1 pending；P9 默认 000010 组 510040/510180 真实请求全部 200、failures 空、TD 4.44%/TE 1.55%（510040）与 TD -105.29%/TE 1.71%（510180）保持；HighTightFlag/策略全池统计沿用现有口径（虚拟化只保留窗口行，完整 1742 行由 summary 与滚动窗口验证）。证据 `D:\fund-boll-ledger-data\recovery\verification\batch32-real-acceptance-20261231\`（run-code-1f3de04、scheduler 归档、worker 证据）、`batch32-worker-a-virtualization-20261231\`、`batch32-worker-c-stock-universe-20261231\` 与仓库 `docs/evidence/stock-screener/`、`docs/evidence/p5-index-provider/fxhedged-audit-20261231/`。
- **增量清理**：Batch32 开始 11 branches/8 worktrees → 新增 A/B/C 后 14/11 → 校验三 Commit 包含于 #339 HEAD 且 worktree clean 后删除 3 个 worker worktree/本地分支 ref（C 残留 node_modules 符号链接目录已清）→ **11 branches/8 worktrees**；未删远程分支、未关闭 PR；未重复 C 盘盘点/D 账本持久化验收；清理 `tmp/batch32*` 与本批 3 个 branch-scoped cargo-target 目录，保留正式证据、D app-data、迁移 manifest、Batch31 证据与 scheduler 运行/job 记录。
- **本批 FAIL / MISSING / UNKNOWN / BLOCKED / SKIPPED**：Worker A 调度器自动 verify FAIL（exit 1，主会话原样重跑全过，#339 CI 全过，根因 UNKNOWN）；Worker B 950580 P9 映射 MISSING、000021 仅 1 只 ETF 无法比较（真实分组但无 ≥2 对象）、000015 官方 PDF 更新未合并、399006 仍 pending；Worker C BSE 官方来源 BLOCKED、停牌/退市整理期官方字段缺失（全池 unknown）、SSE snapshotDate=null、股票复权未冻结（不输出技术筛选结果）、Tauri HTTP allowlist/IPv4 固定/UI 接入尚未完成；所有 exact-SHA CI Android signed release SKIPPED。

## 2026-12-31：Batch 33 三条产品流水线（股票复权行情数据链、股票筛选引擎与应用入口、P9 950580 全收益比较闭环）（#339 集成分支，非 main PASS）

- 基线：`origin/main` 仍为 `00b75ac71c612fc4839d71bb83e9d82269721599`；PR #339 起点 `d5e1f3876868304c0464378b7d054390adc3c634`，PR #338 保持 `7506333e85887bcd7e5f229b2920e3c3baf2c440`；未合入 main。Batch33 集成共享股票历史契约提交 `427d40cceb7cd845ed1e38e880acf9c39587b878`（`src/stock-screener/stock-history-contract.ts`，仅类型/验证契约，不含 Provider/缓存/策略/UI 实现）；代码集成 SHA `a00ccc058dd7dfc567ed5b56a7445dc278754f45`（合并 A `87bae34`、B `94d2a49`、C `c359360`，主集成接线提交 `798e060` + rustfmt 修复 `a00ccc0`）。
- **唯一调度入口与真实三 Worker 并发（调度器 `local-execution-storage` @ `7506333`，run `20261231-144506-be3d17`）**：queue `batch33-queue.json` 三任务同时启动，MaxConcurrency=3、DefaultMaxAttempts=5；真实 `claude.exe --permission-mode auto -p` 与 wrapper PID：
  - Worker A `worker-a-stock-history-adjustment`：attempt1 14:45:10.678–15:03:53.194（wrapper ClaudePid 3440，调度 pid 23144，真实 claude.exe 37164）因 API 429（`API Error: Request rejected (429) · Too many requests`）exit 1、无 commit；调度器按有限重试策略 15:03:55.415 启动 attempt2（调度 pid 37096，wrapper ClaudePid 35944，真实 claude.exe 49128），16:13:26.625 结束，Attempts=2，Retries=1，Pass；commit `17180a36e37c5132ccc7d89581e4f7a43a1010c4`。
  - Worker B `worker-b-stock-screening-entry`：14:45:12.652–15:51:01.415（调度 pid 23232，wrapper 32384，真实 claude.exe 46788），Pass；commit `2268439ee514859e3a459107ec6e1399884413fc`。
  - Worker C `worker-c-p9-950580-mapping`：14:45:15.892–15:16:03.770（调度 pid 25124，wrapper 45904，真实 claude.exe 42760）；commit `5869d1974de65c98d02b7984df365966cce2a8e4`；任务自动 verify 失败（见下）。
  - `Concurrency` 记录 MaxConcurrentWorkers=3；A attempt1/B/C 三者重叠约 18.6 分钟（14:45:15–15:03:53），A attempt2 与 B 重叠约 47.1 分钟、与 C 重叠约 12.1 分钟，B/C 重叠约 30.8 分钟；A 重试后 B/C 继续运行未被阻塞。
- **Worker A（真实股票复权行情链）**：commit `17180a36e37c5132ccc7d89581e4f7a43a1010c4`。新增生产模块 `src/stock-screener/stock-history.ts`、`stock-history-providers.ts`、`stock-history-validation.ts`（不改任何既有文件；`fetchStockDailyHistory(request)` 实现共享契约 `StockHistoryLoader`）：复用既有网络工具/请求限流/超时/AbortSignal，东方财富 `push2his kline`（fqt=0/1/2，代码实现，复用既有解析器）+ 腾讯 `ifzq.gtimg.cn/appstock/app/newfqkline/get`（bfq/qfq/hfq，生产实测回退源）多源回退，单源整条序列、不跨源拼接；严格校验代码/交易所、日期升序无重复、未来日期、OHLCV 边界/数值、空/不足 120 根/解析错误/复权标记。真实证据 `docs/evidence/stock-screener/history-adjustment-20261231/`（20 个原始响应全 HTTP 200 + SHA256SUMS + audit.json + verify.mjs）：4 只股票 sh600000/sz000001/sh600519/sz300750，qfq 各 641 根（2024-05-16..2026-12-31），最新 qfq 收盘 11.58/12.14/1568.00/214.77 与 `qt.gtimg.cn` 实时行情完全一致，最大单日 |收益| 8.60%/10.50%/10.24%/19.89% 均在涨跌停制度内，与不复权关系可解释（526–631 根历史差异、除权日比值跳升），无未来 K 线；`adjustmentVerification` 为 `{status:'verified', adjustment:'qfq', evidenceRefsByAdjustment:{none,qfq,hfq}}`（qfq 已验证；none 仅对照不采纳，hfq 因旧 fqkline 最新行异常且无独立锚点保持 `unknown: HFQ_NOT_VERIFIED`，不声称已验证）。**限制**：东方财富股票 kline 本机直连不可达（`MISSING`，仅合成测试）；BaoStock 当前 Rust 命令只支持 adjustflag=3 ETF，不支持股票复权（`BLOCKED`）；腾讯 newfqkline qfq/hfq 仅返回最近 641 根（`bfq` 2001 根至 2018-10-08）。测试：`npx vitest run src/stock-screener` 4 passed/1 skipped files，70 passed/1 skipped tests（live test 默认跳过，Worker 已单独运行 live 证据），`tsc -b` Exit 0；调度器 attempt2 verify exit 0。
- **Worker B（股票筛选引擎、结果模型、现有应用入口）**：commit `2268439ee514859e3a459107ec6e1399884413fc`。新增 `src/stock-screener/stock-screening.ts`（复用 `runStrategyPipeline`/`executeReadyStrategy`/`resolveStrategyReadiness`/`aggregateStrategyResults` 与现有 MaVolume/TurtleTrade/HighTightFlag/MA_ALIGNMENT 定义；只消费冻结 `StockHistoryResult`；复权未验证/口径不一致/历史失败/身份不符/非法 asOf → 适用策略全部 UNKNOWN 带原因；HighTightFlag 对 stock 恒 N/A；ST/退市/停牌/退市整理期按官方状态排除并计数，unknown 不猜测；AND 聚合保持现有语义；结果冻结可序列化）、`src/stock-screener/StockScreeningPanel.tsx`（官方股票池加载、代码列表/勾选上限 20 只、逐只有界 `StockHistoryLoader`、明确 loader 缺失/错误/UNKNOWN 状态、结果仅展示不写 Fund）、`ScannerPage.tsx` ETF/股票切换（默认 ETF、可选 `stockHistoryLoader` prop）、`styles.css`、测试 4 files/74 tests（`stock-screening.test.ts`、`stock-screening-panel.test.ts` 等）、`e2e/stock-screening.spec.ts`、证据 `docs/evidence/stock-screener/screening-20261231/README.md`。调度器 verify exit 0、`tsc -b`/`npm run build` Exit 0。**主集成接线**：`src/App.tsx` 将 Worker A `fetchStockDailyHistory` 作为默认 `stockHistoryLoader` 传入 `ScannerPage`；更新 `e2e/stock-screening.spec.ts` 为已接入 loader 的真实入口（本地 `npx playwright test e2e/stock-screening.spec.ts` 1 passed）；补充 `src/stock-screener/official-stock-universe-fetch` 的 Tauri 主机/IPv4 支持：`capabilities/default.json` 新增 `https://query.sse.com.cn/sseQuery/commonQuery.do*`、`https://www.szse.cn/api/report/ShowReport/data*`，Rust/TS 原生 IPv4 allowlist 增加 `www.szse.cn`（`eastmoney_ipv4.rs`/`szse_curl.rs`/`eastmoney-request.ts`/test），确保真实 Tauri 加载官方股票池。**真实股票筛选执行（主集成）**：Node 真实运行（官方 raw listing 600000/600519/000001 + 生产 `fetchStockDailyHistory` 实时腾讯 qfq 640/641 根 + `evaluateStockScreening`）结果为 600000 MA_ALIGNMENT MATCH（其余 no-match，HighTightFlag N/A，综合 NO_MATCH）、600519 同、000001 全部 no-match（综合 NO_MATCH），qfq verified、provider 腾讯行情，证据 `batch33-real-acceptance-20261231/real-stock-screening-results.json`。**真实 Tauri 股票 UI 全链路**（a00ccc0 artifact）：点击 ETF 扫描→股票筛选→加载官方股票池（Tauri HTTP 真实请求，耗时 33.58s）显示 **共 5376 只（上交所 2469 / 深交所 2907）**，输入 `600519 000001` 在官方池定位后运行筛选，真实结果 2 行：600519 贵州茅台/000001 平安银行，均为上交所/深交所主板、正常上市、`qfq · 已验证(qfq)`、来源腾讯行情；600519 均线放量 不匹配/海龟突破 不匹配/高紧旗形 不适用/均线多头排列 匹配/综合不匹配；000001 全部不匹配/综合不匹配；summary 共 2 只/匹配 0/不匹配 2/无法判断 0/已排除 0/复权口径 qfq；页面无 console/page 错误，不写 Fund。证据 `batch33-real-acceptance-20261231/stock-ui/stock-ui-result.json`。
- **Worker C（P9 950580 全收益比较映射）**：commit `5869d1974de65c98d02b7984df365966cce2a8e4`。`src/etf-screener/index-level-source.ts`：`VerifiedIndexMapping.priceReturn` 改为可选；`resolveIndexTarget` 对无 `priceReturn` 的 `price_return` 请求返回明确失败且不猜价格源；新增 `CSI/950580` 映射 total_return=`950580CNY010`、net_total_return=`950580CNY020`（sourceId=csindex），不提供 priceReturn（东方财富 1.950580/腾讯 sh950580 价格源此前实测不可用）。真实官方证据 `docs/evidence/p5-index-provider/p9-950580-20261231/`：CSIndex index-perf 950580CNY010/950580CNY020/950580 均 HTTP 200，全收益/净收益各 1942 条（1990-01-01..2026-12-30，首值 1000、末值 1720.87/1705.94，SHA 已存），生产 `fetchIndexLevels(CSI/950580/total_return)` 真实返回 1942 点且与官方原始响应逐点一致，net 同理，price_return 显式失败且不发请求。测试 3 files/63 tests passed（仓库内手动精确重跑；调度器自动 verify 失败原因见下），`tsc -b` Exit 0。**真实 Tauri P9**：a00ccc0 artifact 验收定向 950580 组（530100/530530）5 个真实请求全部 200（含 `index-perf?indexCode=950580CNY010...`），failures 空；530100 费率 0.15%/0.05%、规模 1.34 亿元、296 期累计 -11.15%、年化 -9.61%、TD 5.33%/TE 3.06%；530530 费率 0.15%/0.05%、规模 1.39 亿元、327 期累计 -13.31%、年化 -10.45%、TD 0.41%/TE 2.34%；销售服务费率/IOPV/折溢价/流动性仍 MISSING；6 个 verified 分组保持。
- **#339 集成与 exact-SHA CI**：主集成接线提交 `798e060`、rustfmt 修复 `a00ccc0`；首次推送 `798e060` Native run `52938678270` Windows job 因 `cargo fmt --check` 失败（`szse_curl.rs` 换行），已按实际 job 日志修复 rustfmt 并重推 `a00ccc0`。`a00ccc0` exact-SHA CI：Frontend run `52941139816`（Unit tests and production build、Browser end-to-end regression SUCCESS）、Native run `52941139788`（Windows desktop installer、Android ARM64 smoke SUCCESS；Android signed release SKIPPED）。本地：合并测试 `npx vitest run src/stock-screener src/etf-screener/index-level-source.test.ts src/etf-screener/ProductComparePanel.test.ts src/etf-screener/product-compare-runtime.test.ts src/etf-screener/eastmoney-request.test.ts` → 10 passed/1 skipped files、194 passed/1 skipped tests；`tsc -b`/`npm run build`/contracts/`git diff --check` Exit 0；`e2e/stock-screening.spec.ts` 1 passed；`cargo fmt --check` Exit 0。
- **真实 Tauri ETF 验收（代码集成 `a00ccc0` artifact，CI run `52941139788`，17,446,400 bytes，SHA-256 `e9683780ff0e8cf04f10e3bd25924e5603441586bb9b04ba92ce11e58ef518ee`）**：实时官方池 1742 只，first 88.773s（1861 次网络、1750 未命中，网络冷启动波动）/ warm 10.854s，失败 0，汇总 `总数 1742 / 匹配 10 / 不匹配 0 / 无法判断 1732`（较 Batch32 的 11/1731 少 1 个匹配，受实时行情变化影响），结果挂载 27 行，`consoleErrors=[]`；6 个 verified 组（000021/000010/000016/000009/950580/000688）+1 pending；950580 组 P9 真实 5 请求 200 与 TD/TE 见上。
- **增量清理**：Batch33 开始 11 branches/8 worktrees → 新增 A/B/C 后 14/11 → 校验三 Commit 包含于 #339 HEAD、worktree clean 后删除 3 个 worker worktree 与本地分支 ref → **11 branches/8 worktrees**；未删远程分支、未关闭 PR；未重复 C 盘盘点/D 账本持久化验收；清理本批临时目录与 branch-scoped cargo-target，保留正式证据、D app-data、迁移 manifest、Batch31/32 证据与 scheduler/job 记录。
- **本批 FAIL / MISSING / UNKNOWN / BLOCKED / SKIPPED**：Worker C 调度器自动 verify FAIL（exit1 原因：worker 退出后 worktree 缺 `node_modules`，`vitest` 无法启动；工作区恢复依赖后主会话在 C 原分支原样重跑 3 files/63 tests + tsc 全过，#339 exact-SHA CI 全过；scheduler `AllPass=false`）；Worker A attempt1 API 429 经调度器有限重试 attempt2 PASS（记录为恢复，不是最终 FAIL）；Worker A 东方财富股票 kline live 验证 MISSING、BaoStock 股票复权 BLOCKED、hfq 未验证 UNKNOWN、none 仅对照不采纳；股票筛选 UI 单次最多 20 只（有界请求，完整 5376 只逐只行情未在单次 UI 运行；全池官方池加载已验证 5376 只）、停牌/退市整理期官方字段 unknown、BSE 仍 BLOCKED；950580 price_return 显式 MISSING；399006 仍 pending；所有 exact-SHA CI Android signed release SKIPPED。

## 2026-12-31：Batch 34 三条产品流水线（股票筛选有界并发、股票官方状态来源、P9 费率证据语义）与隔离受限验收（#339 集成分支，非 main PASS）

- 基线：`origin/main=8c448b1a9f884961a33aeb875fc1e8502056ec11`；PR #339 起点 `5e329153895f3bf220fbb6a89e6988931f5aff3f`（已将 main 合入集成分支）；PR #338 保持 `7506333e85887bcd7e5f229b2920e3c3baf2c440`；本地 `main` 原为 `00b75ac71c612fc4839d71bb83e9d82269721599`，为满足现有调度器本地 main=origin/main 基线校验先执行 `git update-ref refs/heads/main 8c448b1a9f884961a33aeb875fc1e8502056ec11`（未 reset/force，未合入 PR）。Batch34 代码集成 SHA `9844a89cb7850165cf3e10955623a99a57fd403c`（顺序合并 A `2518dd3f70351a7a9b6c9513059de422c17da517`、C `4151e1148152acbee3a45e77812e3a5e541f0ecf`、B `9844a89cb7850165cf3e10955623a99a57fd403c`）；未新建 PR，未合并 main。
- **唯一调度入口与真实三 Worker 并发（调度器 `local-execution-storage` @ `7506333`，run `20261231-202645-2cdb8e`，summary `AllPass=true`）**：queue `batch34-queue.json` 三任务同时启动，MaxConcurrency=3、DefaultMaxAttempts=5；三 Worker 均 attempt1 成功、各有生产代码 Commit，调度器 test verify 均 exit 0。真实 `claude.exe --permission-mode auto -p`（由 PS wrapper 子进程启动）PID/时间：
  - Worker A `worker-a-stock-screening-concurrency`：调度 WorkerPid 22468、wrapper 42088、真实 `claude.exe` PID **46104**；启动 20:26:50.844（manifest ClaudeProcess 20:26:59.034，claude.exe 进程创建 20:26:59.683），wrapper 结束 20:59:37.563，worker exit 21:00:34.481，Pass/commit `e1e2387dbc2dd3dc497febdb5c7b84c426015895`。
  - Worker B `worker-b-stock-official-status`：WorkerPid 39108、wrapper 44012、真实 `claude.exe` PID **49148**；启动 20:26:53.079（claude.exe 创建 20:27:01.581），wrapper 结束 22:33:25.415，worker exit 22:33:56.276，Pass/commit `ea689a57e106811c5133e8494988397a95e79da6`。
  - Worker C `worker-c-p9-sales-service-fee`：WorkerPid 41236、wrapper 44712、真实 `claude.exe` PID **38376**；启动 20:26:55.682（claude.exe 创建 20:27:04.322），wrapper 结束 21:15:43.917，worker exit 21:16:15.476，Pass/commit `e913a05fc2a09bc3017c506e2ffeb4fe64b33d0c`。
  - `Concurrency`：MaxConcurrentWorkers=3；A/B 重叠 2021.401s（33m41s）、A/C 2018.799s（33m39s）、B/C 2959.794s（49m20s）；三真实 claude.exe 同时运行重叠 20:27:04.322–20:59:37.563（约 32m33s）。注：调度器 manifest 的 `ClaudePid` 记录的是 wrapper PowerShell PID，真实 claude.exe PID 由启动时进程快照经父子关系核实。
- **Worker A（股票筛选有界并发）**：commit `e1e2387dbc2dd3dc497febdb5c7b84c426015895`。实际 `screenStocks()` 位于 `src/stock-screener/StockScreeningPanel.tsx`（非 `stock-screening.ts`）；改为固定 worker 池有界并发，默认/最大 `STOCK_SCREENING_CONCURRENCY_LIMIT=4`（调用方只可调小，不能放大），每只 loader 仍走既有共享 limiter（4 in-flight / 150ms），结果按输入顺序写入固定下标、progress 单调完成计数、取消时在途任务收同一 signal 且全部 settle 后抛 `STOCK_SCREENING_ABORTED`、取消结果不写成普通 UNKNOWN、单只 loader 异常仍隔离为 UNAVAILABLE/UNKNOWN；未改策略口径/Provider/限流器/ETF 口径。测试新增并发重叠上限≤4、乱序返回顺序、进度、取消/在途取消、20 只上限、失败隔离，调度器 verify 通过、`tsc -b` Exit 0；证据 `docs/evidence/stock-screener/screening-concurrency-20261231/` 与 `D:\fund-boll-ledger-data\recovery\verification\batch34-worker-a-stock-concurrency-20261231\`。**真实样本**（真实官方 raw listing + 生产 `fetchStockDailyHistory` 实时网络，串行 concurrency=1 vs 并发默认 4，同一 asOfDate 2026-12-31）：2 只 serial 3097.4ms / concurrent 1669.8ms（1.85×，max in-flight 1→2，diff=0）；10 只 15133.3ms / 5002.0ms（3.03×，1→4，diff=0）；20 只 30485.2ms / 8810.4ms（3.46×，1→4，diff=0）；20 只全部腾讯行情 qfq verified、640 根、综合 NO_MATCH（ma-alignment 部分 MATCH）、UNKNOWN=0、EXCLUDED=0、无 history 失败行，结果逐行与串行一致。
- **Worker B（股票官方状态字段，禁止名称推断 ST）**：commit `ea689a57e106811c5133e8494988397a95e79da6`。生产改动 `src/stock-screener/official-stock-universe.ts`、`official-stock-universe-fetch.ts`：移除深交所按简称前缀推断 ST；接入深交所风险警示板官方报表 `CATALOGID=fxjsb`（tab1 风险警示股票，2026-12-31 recordcount=115 = A 股 113 + B 股 2；tab2 退市整理股票 recordcount=0）作 ST/退市整理期代码成员资格，严格校验信封/分页/代码/快照日期/A 股列表交叉一致性；接入上交所官方停复牌接口 `commonSoaQuery.do sqlId=GW_PL_JYTS_TFPXX`（2026-12-31 total=14，A 股当日停牌 4 只：600180/603213/603359/688066；按北京时间当日区间过滤，未来起始/已结束区间不算；仅上市 A 股得出 suspended/trading）；上交所 `STATE_CODE/STATE_CODE_STOCK` 语义由官方公司概况 `STATE_CODE_A_DESC` 抽检核实（600000 上市/600079 风险警示/600180 风险警示/600001 摘牌），简称仅冲突降级、不正向推断。保留 UNKNOWN：深交所停牌全部 2907 只（仅有公告列表与空 1793_ssgs 报表，无结构化官方逐股停牌字段）、上交所退市整理期全部 2469 只（官方状态码无该分类）、上交所已退市行 ST unknown 150、深交所退市整理股票 ST unknown（当前 0）；BSE 仍 BLOCKED。真实证据 `docs/evidence/stock-screener/official-status-20261231/`（raw 官方响应 + SHA256SUMS + audit.json + live-run.json）：生产 `fetchOfficialStockUniverse()` 实测 156 请求全 HTTP 200、6,056,311 bytes、45.6s；合并 5376 只（SSE A 2469 / SZSE 2907）；SSE listed 2319（st 79、not_st 2240）、delisted 150（st unknown 150）、suspension suspended 4/trading 2315/unknown 150、delistingPeriod unknown 2469；SZSE listed 2907、st 113/not_st 2794、delistingPeriod yes 0/no 2907、suspension unknown 2907。测试 `official-stock-universe.test.ts` 29 passed（调度器 verify 覆盖）；合并后 `official-stock-universe.test.ts` + `official-stock-universe-fetch.test.ts` 2 files/45 tests passed。
- **Worker C（P9 销售服务费率与费率证据语义）**：commit `e913a05fc2a09bc3017c506e2ffeb4fe64b33d0c`。核对现状：原 `fund-product-source.ts` 已解析三项费率、原 UI 已展示销售服务费；本批不重复造轮子，补齐逐项证据状态 `disclosed/absent/parse_error/fetch_error`、来源 URL、抓取时间 fetchedAt、单位 `%（每年）`、原始单元格/缺失依据 `sourceEvidence`，区分“已读取未披露”“格式无法解析”“抓取失败”，不填 0/不估算；`product-compare-runtime.ts`/`ProductComparePanel.tsx` 透传证据并在结果中展示费率来源/抓取时间/单位及每项 `data-fee-status`，保持缺失显式 MISSING。真实基金样本（`docs/evidence/p9-product-compare/sales-service-fee-20261231/` raw 原始响应 + samples.json）：511990 明确披露 `0.00%（每年）→0`；510300/159915/510040/510180 页面已读取但未披露（absent，MISSING 不填 0）；**511660 真实非零销售服务费率 0.25%（每年）** 成功解析（nonzero 例已核验）；真实生产函数抓取验证与解析结果一致。测试 `fund-product-source.test.ts`/`product-compare-runtime.test.ts`/`ProductComparePanel.test.ts` 3 files/62 tests passed（调度器 verify）、`tsc -b` Exit 0。IOPV/折溢价/流动性继续 MISSING，不伪造。
- **#339 合并后本地验证与 exact-SHA CI**：合并后（`9844a89`）本地 `npx vitest run src/stock-screener src/etf-screener/fund-product-source.test.ts src/etf-screener/product-compare-runtime.test.ts src/etf-screener/ProductComparePanel.test.ts src/market-data.baostock-single-day-timeout.test.ts src/etf-screener/manual-scan.provider-cohorts.test.ts` → 11 passed/1 skipped files、244 passed/1 skipped tests；`npx tsc -b --pretty false`、`npm run build`、`git diff --check` Exit 0；`e2e/stock-screening.spec.ts` 1 passed。精确 SHA `9844a89` CI：Frontend run `52984374721`（Unit tests and production build、Browser end-to-end regression SUCCESS）；Native run `52984374716`（Windows desktop installer、Android ARM64 ephemeral-signed smoke APK SUCCESS；Android ARM64 signed release **SKIPPED**，不记 PASS）。本地独立重跑 `official-stock-universe*.test.ts` 2 files/45 tests passed（补足调度器 testCommand 未覆盖的 fetch 测试）。
- **当前 HEAD 真实 Tauri 验收：MISSING（按用户隔离约束停止）**：已下载精确 `5e32915` Windows artifact（Native run `52957150690`，artifact ID `18326459310`，`fund-boll-ledger.exe` 17,446,400 bytes，SHA-256 `152c4c4198e345a1926ff0509b29ba4dd6f43071c8a306f2911ff2fc178469df` 与 PR 描述一致；NSIS installer SHA-256 `14127cb026530ce126ac05389623a963460072df6ea773a2d4558addefdec088`）。核对当前源码 `src-tauri/src/lib.rs`：Windows 窗口 `.data_directory("D:\\fund-boll-ledger-data\\app-data\\com.just2512.fundbollledger")` 硬编码绝对路径，无 env/CLI 覆盖；wry `CreateCoreWebView2EnvironmentWithOptions` 显式传入该目录，`WEBVIEW2_USER_DATA_FOLDER` 不生效；用仅替换 61 字节 data_directory 常量的安全探针副本实测 `--user-data-dir` 附加参数被忽略（探针数据目录写入 165 files/6,377,742 bytes，附加参数目录 0 files），未触碰生产 profile。按“不能隔离用户数据时停止该项并报告 MISSING，不得冒险操作生产数据”的要求，**未运行未修改的精确 artifact**（也未临时移动/改写生产 profile 或用户账本），该项 `MISSING`；以下补充分享经验证不能记为精确 artifact PASS。
- **补充隔离运行（非精确 artifact，明确不计 PASS）**：对上述精确 artifact 的副本仅修改硬编码 data_directory 常量为全新测试目录（原 artifact SHA `152c4c…`，补丁副本 SHA-256 `1f8e1282d261b25ee415829a38339a6197ca3b354c5fbf36e89341cbd8390f106`，patch offset 11979261/61 bytes/14 个差异字节），使用生产 profile 的只读复制作为测试种子（原生产 profile 931 files/220,472,519 bytes，前后哈希 digest `096646…` 完全一致；测试副本结束删除；证据 `batch34-supplementary-isolated-20261231/`）：Tauri ETF 扫描 first 21.8459s / warm 9.9579s，1741 行、失败 0、汇总 10 match/0 no_match/1731 unknown，DOM 27 行、consoleErrors=[]；P9 950580 组 530100/530530 5 个真实请求全 HTTP 200（含 CSIndex `950580CNY010`），TD 5.45%/3.06% 与 0.39%/2.33%，表格显示旧 artifact 的销售服务费 MISSING（该 artifact 早于 Worker C 合并，不代表合并后 UI 未验证，见 CI）；股票池 5376（SSE 2469/SZSE 2907）加载 29.984s；错误输入 999999/abc 明确提示；600519/000001 筛选完成 2/2、两行结果（综合不匹配）与旧版一致；ETF 取消显示“扫描已取消”；股票取消点击返回按钮无 error；Fund/Trade ledger 前后均 4 funds/3 trades/1 snapshot、digest `d51861…` 完全一致。该补充运行仅证明当前源码功能在 Tauri 窗口可执行，不替代精确 SHA 验收。
- **BaoStock 120s 超时校准：精确 artifact 校准 MISSING / 超时保持 PROVISIONAL**：因精确 artifact 不能隔离运行，未取得精确 artifact 成功全历史耗时分布；补丁副本（同一 Rust 命令代码）真实调用 20 只 ETF 全历史（2000-01-01..2026-12-31）全部失败 `BAOSTOCK_BLACKLISTED: 10001011 黑名单用户`（success 0/20），失败耗时 min 18.8ms / p50 30.1ms / p90 2337.4ms / p95 2478ms / max 2562.9ms；额外取消实测（`batch34-cancel-extra.json`）：立即取消 `cancelAccepted=true`→“BaoStock 请求已取消”11.8ms，5ms 取消 true/35.2ms，50ms 取消 true/1030ms，200ms 时请求已先失败（cancel false/217.9ms）。现有 `market-data.baostock-single-day-timeout.test.ts` + `manual-scan.provider-cohorts.test.ts` 当前代码 2 files/48 tests passed（超时/取消/回退确定性行为）；无足够成功真实样本，不修改生产 `BAOSTOCK_FULL_HISTORY_TIMEOUT_MS=120000`（保持 PROVISIONAL），真实校准仍 MISSING。
- **Phase 2 并发 8 实验：精确 artifact 溯源 MISSING；补丁副本同源码 A/B 实验通过（明确非精确 artifact）**：精确 artifact 不能隔离运行，历史实验不作为当前证据；使用精确 `5e32915` 源码构建两个诊断 bundle（仅插入诊断标记，candidate8=`PHASE2_FALLBACK_CONCURRENCY=8` 即生产值，baseline4=仅该常量改 4；bundle SHA baseline `f51eef…` / candidate `c320041c…`）注入补丁副本（`1f8e1282…`）在全新隔离 profile 跑真实冷/暖扫描（`batch34-supplementary-isolated-20261231/phase2-ab-analysis.json`）：1741 行、baseline cold 134244.2ms→candidate 98788.1ms（-26.41%），Phase2 wall 69611.2ms→35357.5ms（-49.21%），warm 7315.5ms→7193.3ms；round0 retries 1224、round1 187，逻辑并发上限 baseline 4 / candidate 8，真实 HTTP 并发上限 baseline 4 / candidate 8（Phase2 history 请求）；retry 失败 250（round0 63 / round1 187）两侧一致；单 ETF 跨 Provider 重叠 0 次、同轮同代码重复 Provider 0 次（Provider 互斥）；baseline vs candidate 冷/暖快照忽略 quoteTime 后完全一致，candidate 冷/暖快照完全一致；结果一致性 PASS（仅限该补丁数据目录副本，不冒充精确 artifact）。
- **增量清理**：Batch34 开始 12 branches/8 worktrees → 新增 3 Worker 后 15/11 → 三 Commit 均包含于 #339 后删除 3 个 batch34 worker worktrees、3 个本地分支（`git branch -d`，非 -D）与 3 个 branch-scoped cargo-target 目录 → **12 branches/8 worktrees**；保留远端 PR 分支、未知/未合并分支、Batch28 等既有 worktree、正式证据、用户账本/D app-data、迁移 manifest 与 scheduler/job 记录；本轮临时目录 `D:\fund-boll-ledger-data\tmp\batch34*` 在最终验收后清理；未重复 C 盘盘点；C 盘已知关键路径 guard 未变化。
- **本批 FAIL / MISSING / UNKNOWN / BLOCKED / SKIPPED**：**当前精确 HEAD 真实 Tauri 运行 MISSING**（artifact 硬编码生产 profile 且无隔离覆盖；未冒险改生产数据）；BaoStock 精确 artifact 120s 成功耗时分发校准 MISSING/PROVISIONAL（补丁副本 20/20 黑名单失败，取消实测通过）；Phase2 精确 artifact 溯源 MISSING（同源码补丁副本 A/B 通过，不计精确 artifact）；SSE 退市整理期 2469 UNKNOWN、SZSE 停牌 2907 UNKNOWN、SSE 已退市 ST 150 UNKNOWN、SZSE 退市整理 ST unknown（当前 0）、BSE BLOCKED；Worker C IOPV/折溢价/流动性仍 MISSING；950580 price_return MISSING、399006 pending；ETF 全池 1741 行为实时状态（非精确 artifact 补充运行）；所有 exact-SHA CI Android signed release SKIPPED。

## 2027-01-01：Batch 35 双流水线（Tauri 隔离 profile 启动能力、股票筛选批量工作流）与精确 artifact 实机验收（#339 集成分支，非 main PASS）

- 基线：`origin/main=8c448b1a9f884961a33aeb875fc1e8502056ec11`；PR #339 起点 `60d231d705ec558b1b24fdf62183a08ce225952e`；PR #338 HEAD `2d8e0524724f39c8b05e73157fb8279be01933a6`（已同步 main；其描述 head 已从旧 `03c0924` 更正为 `2d8e052`，CI 引用更新为 `52993028591`/`52993028592`；未合并 main）。开放 PR 45 个。本地 main=origin/main。Batch35 代码集成 SHA `fd05e7e41b3f159efef371744d48d04971f9b2ac`（先合并 B `424d771eab0e7c46974a3587aa6544449d489bc4` 并推送，A 完成后再合并 `fd05e7e`；未新建 PR，未合并 main）。
- **唯一调度入口与真实双 Worker 并发（调度器 `local-execution-storage` @ `2d8e052`，run `20270101-002210-5f2b5b`，AllPass=true）**：queue `parallel-delivery/batch35/queue.json` 两任务同时启动；MaxConcurrency=2、DefaultMaxAttempts=8、RetryBaseDelaySeconds=10、RetryMaxDelaySeconds=60、TotalTimeoutSeconds=14400。真实 `claude.exe --permission-mode auto -p`（wrapper 子进程）PID/时间：
  - Worker A `worker-a-tauri-isolated-profile`：调度 WorkerPid 55532、wrapper `54524`、真实 `claude.exe` PID **52692**；启动 00:22:14.946（wrapper ClaudeProcess 00:22:20.794，claude.exe 进程创建 00:22:21.355），wrapper 结束 00:47:17.612，worker exit 00:47:54.946，attempt1 Pass/commit `8dd7c2e110c15ce6c34223a6f4ea4b35970f75e0`。
  - Worker B `worker-b-stock-screening-batch`：WorkerPid 50280、wrapper `53464`、真实 `claude.exe` PID **48972**；启动 00:22:17.239（wrapper ClaudeProcess 00:22:22.236，claude.exe 创建 00:22:22.997），wrapper 结束 00:37:19.872，worker exit 00:37:50.049，attempt1 Pass/commit `67194cfee8ba9b7773af13d91d95bd9f76411eb3`。
  - 并发：MaxConcurrentWorkers=2；wrapper 重叠 932.811s（15m33s），真实 claude.exe 同时运行约 00:22:22.997–00:37:19.872（约 14m57s）。B 先完成后立即集成并推送 `424d771` 启动 CI（Frontend `53002102781`、Native `53002102764` 均 success），A 继续运行未被阻塞。
- **Worker A（Tauri 隔离 profile 启动能力）**：commit `8dd7c2e110c15ce6c34223a6f4ea4b35970f75e0`，仅修改 `src-tauri/src/lib.rs`（+611/-1）。默认生产目录 `D:\fund-boll-ledger-data\app-data\com.just2512.fundbollledger` 完全不变；新增 `--isolated-profile <绝对路径>`（兼容 `--isolated-profile=...`），无参数保持默认，参数缺失/重复/非法时启动失败且不回退生产目录。校验：仅允许 `D:\fund-boll-ledger-data\test-runs\fund-boll-ledger\` 严格子目录；拒绝空/空白/首尾空白/NUL/控制字符、相对路径、C:/E: 等非 D 盘、UNC、`\\?\`、盘符后冒号、非法字符、`.`/`..`、空路径段、段末点/空格、等于允许根、组件前缀越界、生产目录及其子目录；组件级比较大小写不敏感；检查从盘符根到目标每一已存在前缀的 symlink/Windows `FILE_ATTRIBUTE_REPARSE_POINT`/junction 与非目录文件，目标缺失时校验父链后创建并复验。Rust 单元测试覆盖默认路径、合法嵌套/大小写/斜杠/等号形式、非安全路径全集、缺值/空值/重复参数、组件探测 mock symlink/reparse/文件、Unix 真实 symlink 与 Windows junction/symlink 检查（本机无 MSVC 链接未能 cargo test，WSL rustc 抽取 harness 7 passed；CI Native Windows job `Verify Rust formatting and unit tests` 实际通过）；`cargo fmt --check --manifest-path src-tauri/Cargo.toml` Exit 0。
- **Worker B（股票筛选批量工作流）**：commit `67194cfee8ba9b7773af13d91d95bd9f76411eb3`，修改 `src/stock-screener/StockScreeningPanel.tsx`、`stock-screening-panel.test.ts`。移除 `MAX_STOCK_SCREENING_CODES=20` 硬截断；`parseStockCodeList` 默认不截断（仅显式传 maxCodes 时截断）；新增 `BULK_CONFIRMATION_THRESHOLD=20` 与 `requiresBulkConfirmation`/`decideStockScreeningRun`：≤20 直接开始，>20 点击后只显示二次确认 UI（`stock-screening-confirm-dialog` / `stock-screening-confirm` / `stock-screening-confirm-cancel`，取消/改选/清空/重新加载池清除确认），确认后才开始；新增 `STOCK_SCREENING_BATCH_SIZE=10`、`screenStocksInBatches`：每批串行、批内并发保持 ≤4（`STOCK_SCREENING_CONCURRENCY_LIMIT=4`）、不一次创建大量任务/Promise、每只 loader 仍经共享 limiter、结果按输入顺序拼接、进度分子跨批累计分母始终总数量、取消停止下一批并等待在途 settle 后抛 `STOCK_SCREENING_ABORTED`、单只失败隔离 UNKNOWN 不转 NO_MATCH、空选择不请求；保留重复/非法/未找到提示与不写 Fund/Trade 账本。调度器 verify 2 files/68 tests passed + `tsc -b` Exit 0；合并后本地定向 `11 passed/1 skipped files，261 passed/1 skipped tests`，`tsc -b`、`npm run build`、`git diff --check` Exit 0。
- **最终集成 exact-SHA CI（代码 SHA `fd05e7e41b3f159efef371744d48d04971f9b2ac`）**：Frontend run `53003201263` success（Unit tests and production build、Browser end-to-end regression）；Native run `53003201334` success（Windows 桌面构建 job：`Verify Rust formatting and unit tests` success、`Test and build` success、`Windows desktop installer` success；Android ARM64 smoke success；Android ARM64 signed release **SKIPPED**，不记 PASS）。最终 Windows artifact ID `18346570189`，`fund-boll-ledger.exe` 17,481,728 bytes SHA-256 `146042dce9213e2d9f7447f8cf60ff72474af9494aad346945b0af58ed4c33c8`，NSIS installer SHA-256 `4c14bca199d562907e199b1ed47060866f0cd794b0d97ff46a8ef93a2a48df59`。
- **精确 artifact 隔离实机验收（PASS）**：使用上述未修改最终 artifact（SHA `146042…`），参数 `--isolated-profile D:\fund-boll-ledger-data\test-runs\fund-boll-ledger\batch35-exact-20270101-0111`；在运行中的进程快照确认 `fund-boll-ledger.exe --isolated-profile ...` 与 msedgewebview2 `--user-data-dir="D:\fund-boll-ledger-data\test-runs\fund-boll-ledger\batch35-exact-20270101-0111\EBWebView"`，未触碰生产路径。测试目录以生产 profile 只读复制为种子：测试 profile 931 files/220,472,519 bytes/digest `096646…` → 验收后 943 files/230,171,266 bytes/digest `41680d…`，验收后已删除（`testProfileRemoved=true`）。**正式生产 profile 运行前/首次脚本后/全部结束后均为 931 files/220,472,519 bytes/digest `096646c090fae27c6efed3f48dca3c27f8b1ad64ad0056b3c499c2a9928c2645`，完全未变**；测试副本 Fund/Trade ledger 4 funds/3 trades/1 snapshot，运行前后 digest `d51861…` 一致。实机操作：ETF 扫描 first 22.272s / warm 9.659s，1741 行、失败 0、汇总 10 匹配/0 不匹配/1731 无法判断，DOM 27 行，consoleErrors=[]；P9 950580 组 530100/530530 5 个真实 HTTP 200，销售服务费显示新 absent 原因“费率页已读取但未披露销售服务费率（运作费用表格无“销售服务费率”行）”，TD 5.45%/3.06% 与 0.39%/2.33%，failures=[]；股票池 5376（SSE 2469/SZSE 2907）加载 34.534s，新状态计数 ST unknown 150、停牌 unknown 3057、退市整理期 unknown 2469、上市 unknown 0；错误输入 999999/abc 明确提示；600519/000001 筛选完成 2/2、两行综合不匹配；ETF 取消显示“扫描已取消”，股票取消点击后返回按钮无 error；无页面/console 错误。证据 `D:\fund-boll-ledger-data\recovery\verification\batch35-real-acceptance-20270101\exact-isolated-acceptance-result.json` 与日志/扫描/P9/UI JSON。
- **清理（本轮增量）**：Batch35 开始 12 branches/8 worktrees；本轮新增 2 Worker 后为 14/10，期间外部/未知新增 `worktree-project-claude-md-constraint-injection`（locked）与 detached `D:\fund-boll-ledger-skill-verify-20270101` 保留不删；本轮删除已完成并包含于 #339 的 2 个 worker worktrees、2 个本地分支（`git branch -d`，非 -D）与 2 个 branch-scoped cargo-target 目录（A 21MB、B 0）、`D:\fund-boll-ledger-data\tmp\batch35*` 临时目录、测试 run 目录；清理后 **13 branches/10 worktrees**（含上述 2 个外部/未知 worktree）。保留远端 PR 分支、PR #352/#353/#354 OPEN、未合并/未知分支、正式证据、生产 app-data/迁移 manifest、共享 node_modules/Cargo 缓存/Playwright 缓存；未执行 reset --hard/clean/force/branch -D；未做全盘 C 盘扫描，仅沿用已知路径 guard（Batch35 worker c-drive guard unchanged）。
- **本批 FAIL / MISSING / UNKNOWN / BLOCKED / SKIPPED**：本批无 FAIL（scheduler AllPass=true，两 Worker attempt1 Pass；精确 artifact 实机验收 PASS；CI Frontend/Rust fmt+unit/Windows installer/Android smoke PASS）。**SKIPPED**：Android signed release（#339 与 #338）。**UNKNOWN/MISSING（仍在范围外或既有）**：SSE 退市整理期 2469、SZSE 停牌 2907/合计停牌 unknown 3057、SSE 已退市 ST 150、SZSE 退市整理 ST（当前 0）；BSE BLOCKED；950580 price_return MISSING、399006 pending、IOPV/折溢价/流动性 MISSING；Eastmoney 股票历史 live MISSING、BaoStock 股票复权 BLOCKED、HFQ UNKNOWN；BaoStock 120s 成功耗时校准 MISSING/PROVISIONAL（生产超时未改）；Phase2 历史并发实验 exact-artifact 溯源仍 MISSING（Batch34 补丁副本 A/B 记录保留为补充，不计精确 artifact）；股票筛选单次无数量硬上限但 >20 需确认且人工提交，不等于全市场自动扫描。

## 2027-01-01：Batch 36 双流水线（官方股票池分页并行、删除股票筛选批次屏障）与精确 artifact 实机回归（#339 集成分支，非 main PASS）

- 基线：`origin/main=f12fcba300138b98137b3903e10c18f4da541895`；PR #339 起点 `3118837697943584134ae9b9291be73d1757af53`（相对 main 121 ahead/3 behind）；PR #338 HEAD `2d8e0524724f39c8b05e73157fb8279be01933a6`；开放 PR 45 个。未合并 main、未同步新 main 到 #339、未关闭历史 PR。Batch36 代码集成 SHA `49f33b8c0fb082a28903dcf25523be09c45e7d2c`（先合并 B `8ec9c4fcce1a6fe2124a21e0cb30ba9370a1be53`，再合并 A `49f33b8`；未建 Worker PR）。
- **唯一调度入口与真实双 Worker 并发（调度器 `local-execution-storage` @ `2d8e052`，run `20270101-085610-0dd172`，AllPass=true）**：queue `parallel-delivery/batch36/queue.json` 两任务同时启动，MaxConcurrency=2、DefaultMaxAttempts=8、RetryBaseDelaySeconds=10、RetryMaxDelaySeconds=60、TotalTimeoutSeconds=14400；ExpectedMainSha=f12fcba，BaseSha=3118837。
  - Worker A `worker-a-stock-universe-parallel`：WorkerPid 60372、wrapper `41748`、真实 `claude.exe` PID **51904**；启动 08:56:15.639（wrapper ClaudeProcess 08:56:21.371，claude.exe 创建 08:56:21.879），wrapper 结束 09:49:52.013，worker exit 09:50:27.965，attempt1 Pass/commit `85d898b9e945b8bee56a83c1c04375f5c27afded`。
  - Worker B `worker-b-stock-screening-no-barrier`：WorkerPid 51752、wrapper `59432`、真实 `claude.exe` PID **58432**；启动 08:56:17.871（wrapper ClaudeProcess 08:56:22.742，claude.exe 创建 08:56:23.301），wrapper 结束 09:32:05.901，worker exit 09:32:45.869，attempt1 Pass/commit `54c7d31c17a5ea7aba670db73790c8db7b85873d`。
  - 并发：MaxConcurrentWorkers=2；wrapper 重叠 2187.998s（36m28s）；真实 claude.exe 同时运行约 08:56:23.301–09:32:05.901（约 35m43s）。B 先完成后立即集成并推送 `8ec9c4f` 启动 CI（Frontend `53070303233`、Native `53070303228` success），A 继续运行未被阻塞。
- **Worker A（官方股票池分页并行）**：commit `85d898b9e945b8bee56a83c1c04375f5c27afded`，仅修改 `src/stock-screener/official-stock-universe-fetch.ts` + 对应测试。SSE 股票列表先取第 1 页建立分页契约，后续页复用 `fetchRemainingPages()`（4 worker）；SSE 停复牌同样先第 1 页（支持 pageCount=0 空报表）再复用 worker pool；按页码顺序逐页校验 `assertPageSequence` 并按页序输出（非完成序）；保留 requestedAt/requestParams/snapshotDate/B 股排除计数/total 完整性/取消语义。`fetchOfficialStockUniverse()` 改用 `Promise.all` 并行获取 SSE 与 SZSE，共享同一父 signal；任一失败/取消 abort 另一市场并 `await Promise.allSettled` 后拒绝整个快照，绝不返回部分池；合并顺序、状态字段、覆盖/闸门保持不变；未改共享 limiter（4 in-flight / 150ms）与 Provider/数据源。测试：新增 SSE 股票/停复牌多页、乱序返回顺序、页码/元数据/总数失败、并行发起、max in-flight≤4、某市场失败取消在途、父 signal 取消等；`npx vitest run src/stock-screener/official-stock-universe-fetch.test.ts src/stock-screener/official-stock-universe.test.ts` → **2 files/55 tests passed**；`tsc -b`/`git diff --check` Exit 0；调度器 verify exit 0。**真实官方对比**（curl -4 --http1.1 真实请求 query.sse.com.cn/www.szse.cn，经生产 requestPage/共享 limiter；证据 `D:\fund-boll-ledger-data\recovery\verification\batch36-worker-a-stock-universe-parallel-20270101\`）：基线 25,416.0ms → 优化 24,771.5ms（−644.5ms，−2.54%）；请求数均 156（SSE 3 + SZSE 153）、全 HTTP 200、总字节 6,056,311 一致；请求包装观测 max in-flight 3→4（均≤4）；SSE 2 页/2000/2523 行/排除 B 股 54/输出 2469 行、ST not_st 2240/st 79/unknown 150、suspension suspended 4/trading 2315/unknown 150、delistingPeriod unknown 2469、snapshotDate null；SZSE 146 页/2907 行、snapshotDate 2026-12-31、st 113/not_st 2794、delisting no 2907、suspension unknown 2907；合并 5376 行、代码集合 SHA-256 `d1494e4e7d973881e45d1cd0536a860a8daba7997bd1e298290349f6a9833bc6`、顺序 SHA-256 `a44eed9ee59fa9b9385172c1efb03741cb1f3871bf73a1815a7a36fd65f32efc`、状态计数 not_st 5034/st 192/unknown 150、suspended 4/trading 2315/unknown 3057；除 requestedAt 时间戳外 SSE/SZSE/合并逐项严格一致。收益受共享 limiter 4 in-flight/150ms FIFO 地板限制；未放宽请求限制。
- **Worker B（删除股票筛选批次屏障）**：commit `54c7d31c17a5ea7aba670db73790c8db7b85873d`，修改 `src/stock-screener/StockScreeningPanel.tsx` 与对应测试。经 grep 确认无其他生产调用方后删除 `STOCK_SCREENING_BATCH_SIZE`、`resolveStockScreeningBatchSize`、`ScreenStocksInBatchesInput`、`screenStocksInBatches` 及 UI“每批 10 只/分批”文案；`startScreening` 将整个 listings 直接交给既有 `screenStocks()` 固定 worker pool（≤4 worker、不一次性创建 N 个 Promise、结果输入顺序、进度分母固定总数、取消后停止新索引并等待在途 settle 后抛 `STOCK_SCREENING_ABORTED`、单只失败隔离 UNKNOWN 不转 NO_MATCH、空选择不调用 loader）；保留 >20 二次确认 `BULK_CONFIRMATION_THRESHOLD=20`（确认 UI/取消确认/改选清空）、重复/非法/未找到提示、不写 Fund 账本；未改 Provider/限流/复权/策略。测试：删除批次测试，新增 1/4/10/20/21/50/100 只直接有界调度、无批次屏障慢任务（25 只中 call 0 pending 时其余 24 只越过旧 10 只边界完成，max in-flight 4）、50/30/25 只取消、部分失败隔离、确认阈值/解析/SSR 文案等；`npx vitest run src/stock-screener/stock-screening-panel.test.ts src/stock-screener/stock-screening.test.ts` → **2 files/66 tests passed**；`tsc -b`/`git diff --check` Exit 0；调度器 verify exit 0。合并后本地全量定向 `11 passed/1 skipped files，269 passed/1 skipped tests`，`tsc -b`、`npm run build`、`git diff --check` Exit 0。**原实现 vs 新实现同样本实测**（真实执行脚本，证据 `D:\fund-boll-ledger-data\recovery\verification\batch36-worker-b-stock-screening-no-barrier-20270101\`）：可控延迟 loader（每 10 只首个任务 500ms、其余 15ms）20 只旧 1017.4ms→新 600.8ms（1.69×）、50 只 2541.9→1101.5ms（2.31×）、100 只 5098.7→1860.6ms（2.74×），旧/新 max in-flight 均 4、调用数/输入顺序/结果签名/进度最终值一致；旧实现 index10 均在 index0 完成后才启动，新实现 index10 在 46.9–86.1ms 启动（index0 pending 时已启动 ≥10 后续索引 10/21/21 个），证明无批次屏障；真实网络 `fetchStockDailyHistory` 12 只样本（跨旧批次边界）旧 6652.5ms vs 新 5622.1ms（1.18×），max in-flight 4，逐行结果一致。
- **最终代码集成 exact-SHA CI（`49f33b8c0fb082a28903dcf25523be09c45e7d2c`）**：Frontend run `53072242076` success（Unit tests and production build、Browser E2E）；Native run `53072242252` success（Windows desktop installer、Android ARM64 smoke；Android signed release **SKIPPED**，不记 PASS）。Windows artifact ID `18374374264`，`fund-boll-ledger.exe` 17,481,728 bytes SHA-256 `2ef882e7f75a1b48bb3ab943f27d17ecf2523277392de6ba786161e9df96ae2e`。
- **精确 artifact 隔离实机回归（PASS）**：使用上述未修改最终 artifact（SHA `2ef882…`），参数 `--isolated-profile D:\fund-boll-ledger-data\test-runs\fund-boll-ledger\batch36-exact-20270101-1018`；测试目录由生产 profile 只读复制种子：931 files/220,472,519 bytes → 943 files/230,176,496 bytes/digest `0e5373…`，验收后已删除；**正式生产 profile 前后（及中途）均 931 files/220,472,519 bytes/digest `096646c090fae27c6efed3f48dca3c27f8b1ad64ad0056b3c499c2a9928c2645`，完全未变**；测试副本 Fund/Trade ledger 4 funds/3 trades/1 snapshot digest `d51861…` 前后一致。实机：ETF 扫描 1741 行、失败 0、汇总 10 匹配/0 不匹配/1731 无法判断，first 25.521s / warm 11.603s，DOM 27 行，consoleErrors=[]；P9 950580 组 530100/530530 5 个真实 HTTP 200、failures=[]；股票池 5376（SSE 2469/SZSE 2907）加载 **25.398s**（较 Batch35 同环境 36.123s 实测下降），ST unknown 150/停牌 unknown 3057/退市整理期 unknown 2469/上市 unknown 0；错误输入 999999/abc 提示；600519/000001 筛选完成 2/2、两行综合不匹配；ETF 取消“扫描已取消”，股票取消返回按钮无 error；无页面/console 错误。证据 `D:\fund-boll-ledger-data\recovery\verification\batch36-real-acceptance-20270101\exact-isolated-acceptance-result.json`。
- **清理（本轮增量）**：Batch36 开始 13 branches/10 worktrees（含 Batch35 期间外部/未知新增的 2 个 worktrees 保留）；本轮新增 2 Worker 后 15/12；已删除本轮 2 个已集成且 clean 的 worker worktrees、2 个本地分支（`git branch -d`，非 -D）、2 个 branch-scoped cargo-target 目录（均 0 字节）、`D:\fund-boll-ledger-data\tmp\batch36*`、测试 run 目录；清理后 **13 branches/10 worktrees**（外部 `project-claude-md-constraint-injection` locked 与 `D:\fund-boll-ledger-skill-verify-20270101` detached 保留不删）。清理 Worker node_modules 链接时曾导致 integration worktree 被忽略的 `node_modules` 目录为空，已立即从完好的主仓 `D:\fund-boll-ledger\node_modules`（64 包）复制恢复，主仓 node_modules 未被删除；其余证据/用户账本/D app-data/迁移 manifest/共享 Cargo/Playwright 缓存保留；未执行 reset --hard/clean/force/branch -D；未全盘扫描 C 盘。
- **本批 FAIL / MISSING / UNKNOWN / BLOCKED / SKIPPED**：本批无 FAIL（scheduler AllPass=true，两 Worker attempt1 Pass，精确 artifact 实机回归 PASS，CI 全绿）。**SKIPPED**：Android signed release。**MISSING/UNKNOWN/BLOCKED（既有范围外）**：SSE 退市整理期 2469、SZSE 停牌 2907（合计停牌 unknown 3057）、SSE 已退市 ST 150、SZSE 退市整理 ST 0；BSE BLOCKED；950580 price_return MISSING、399006 pending、IOPV/折溢价/流动性 MISSING；Eastmoney 股票历史 live MISSING、BaoStock 股票复权 BLOCKED、HFQ UNKNOWN；BaoStock 120s 成功耗时校准 MISSING/PROVISIONAL；Phase2 exact-artifact 实验溯源 MISSING；本批官方 SSE 仅 2 页股票+1 页停复牌，分页并行收益受共享 limiter 4/150ms 限制（真实耗时 −2.54%），不宣称大幅加速。
