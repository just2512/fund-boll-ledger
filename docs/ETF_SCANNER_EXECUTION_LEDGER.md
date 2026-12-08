# A 股证券扫描执行台账（ETF + 股票）

> 权威实施依据：[ETF 多周期指标扫描执行手册](ETF_SCANNER_EXECUTION_HANDBOOK.md)  
> 历史源码核验基线 SHA：14ea2a0059cb542839665d8c66cf9e4af7c39bb8  
> v1.1 文档分支起点 main SHA：607e603b080e0e52243b6bec76c5601769fde580  
> 当前状态：v1.1 原有实现证据保留；v1.2 股票扩展、多选入口、策略适用性与手动刷新约束尚未实现，具体状态按下表与新增记录  
> v1.2 基线 main SHA：c48cbac4434230d3f444cc4d13d73d76f337d2c9  
> 更新时间：2026-12-06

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
| P4 条件与策略配置 | IN_PROGRESS | 保留 ETF MACD 条件 UI；后续增加策略注册表、资产适用性及股票/ETF 独立参数 | 条件本地重算；策略算法版本、所需字段/指标/历史长度和逐根测试 |
| P5 统一入口、结果视图与 ETF 同指数分组 | IN_PROGRESS | 单页股票/ETF 多选、单次刷新、双池独立进度与统一 SecurityScanRow；同指数分组仍仅 ETF | 空选择阻止；资产池与策略隔离；双池共用限流器；ETF 分组不排名 |
| P6 用户自主加入我的基金 | IN_PROGRESS | 仅用户主动将 ETF 加入基金账本；股票结果只展示 | 股票不调用 newFund；ETF 不覆盖既有 Fund；账本 CRUD / 备份回归 |
| P7 可选手动盘中预览 | IN_PROGRESS | 仅用户主动刷新临时行情；不轮询 | provisional 隔离、不覆盖确认数据、可信时间与三周期同源 |
| P8 手动刷新完整性验收 | IN_PROGRESS | 手动刷新、进度、取消/恢复、失败隔离、性能和数据一致性 | 不含定时扫描、后台调度、飞书推送或市场扫描 Actions schedule |
| P9 同指数 ETF 产品质量比较 | IN_PROGRESS | 独立 ETF 产品质量比较 | 仅 ETF；产品数据源与算法口径核验；不使用 MACD 排名，不阻塞 P0-P8 |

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

## 2026-12-08 当日复核记录（main 基线 `85e49650db331c16e28b5070dede098eb37b4406`）

本节仅记录本轮可追溯证据；不以本节文字替代阶段验收，也不把 UNKNOWN 改为 PASS。

### P0 — 真实容差敏感性

- 用户本地在基线 `edc439e8d955908cc764715e45e5a4c55ff78559` 执行：`ETF_TOLERANCE_LIVE=1 npx vitest run src/etf-screener/tolerance-sensitivity.live.test.ts`，15 组（5 只 ETF × 日/周/月）执行成功。
- 实测表明候选默认 `epsRel=1e-4` 处于分类敏感区；用户报告的 510300 日线案例中，EPS 放大 2 倍时约 26% 分类穿越，放大 5 倍时约 80% 分类穿越。
- 结论：专项采样执行成功，不等于容差策略已验收。默认值、算法和 tolerance version 仍为 IN_PROGRESS；不得因敏感性结果自行改为 1e-5 或其他数值。需先解释当前规则的相对容差定义及样本边界，再形成可追溯决策。

### P1 — 官方 ETF 名单实测与差异

- 用户本地执行官方名单 live test：SSE 941 条、SZSE 781 条、Eastmoney 1,430 条。
- SSE 对 Eastmoney 沪市集合：交集 772、官方独有 169、Eastmoney 独有 24。
- SZSE 对 Eastmoney 深市集合：交集 634、官方独有 147、Eastmoney 独有 0。
- 汇总：官方独有 316、Eastmoney 独有 24、跨交易所重复代码 0。
- 以上仅为两组来源集合差异；SSE 未提供源端快照日期，SZSE 有源端快照日期，不能将两组结果描述为严格同步快照。316/24 仍需逐项解释，不能据此推断在市/退市状态。
- `official-universe-fetch.ts` 保持官方名单作为审计/对照来源，不接入生产 `manual-scan.ts` 默认池；`listingStatus` 保持 UNKNOWN。不得把官方名单成员直接标记为 ACTIVE。

### P1 — Tauri Native HTTP 依赖与 CI

- PR #123 `fix/etf-tauri-native-http-transport` 当前 head：`82500b2ee544b4c42c305ce4c04777d75d1cf3c0`。
- 用户本地 `cargo check --manifest-path src-tauri/Cargo.toml` 成功；提交 `82500b2` 由 Cargo 工具链生成 `tauri-plugin-http 2.2.0` 及传递依赖的 Cargo.lock 更新，原“Cargo.lock 缺少插件”阻断已解决。
- 精确 head CI：Frontend run `47988662025` SUCCESS；Native run `47988661798` SUCCESS（Windows installer、Android ARM64 smoke 均 SUCCESS；签名 release 按设计 SKIPPED）。
- Windows/Android 实机 Eastmoney list/quote/kline、SSE/SZSE official-list 请求及 AbortSignal 取消仍 UNKNOWN；构建成功不等于实机网络验收。

### P1 — 官方抓取分支同步

- PR #129 `feat/p1-official-etf-universe-fetch-20261208` 已通过 Git merge commit `bcc724954d7b2d36fc9837e09a28789475422594` 纳入 PR #123 的 Cargo.lock 提交 `82500b2`，不再基于旧的 `9eb91bee` 依赖快照。
- PR #129 当前 base 为 PR #123 head `82500b2`；当前 head `bcc7249`。
- 精确 head Frontend run `48008524645`：Unit/Production Build SUCCESS；Browser E2E 当时仍 IN_PROGRESS。必须等该 head 的 Browser E2E 终态，不得沿用旧 head 的 CI 结论。
- 真实名单差异已如上记录；官方列表状态语义和 316/24 差异未解决，PR #129 不切换生产数据源。

### 当前主线与阶段边界

- 本轮 main SHA：`85e49650db331c16e28b5070dede098eb37b4406`。
- 该 SHA Frontend run `47987315024` SUCCESS；Native run `47987315284`：Windows installer SUCCESS，Android ARM64 smoke job 重试后仍 FAILURE，signed release SKIPPED。main 的原生验收因此不是全绿。
- 当前 `src/etf-screener/manual-scan.ts` 已在生产手动扫描调用链使用 IndexedDB 历史缓存、增量更新、未完成历史续取和逐只隔离；缓存 I/O 失败时回退到当次可用的实时数据，不丢弃扫描结果。P2 仍需按台账要求完成端到端重启/复用证据，不能仅凭源码存在宣告 PASS。
- PR #127（P2 缓存集成 E2E）、#126（P6 ETF 导入端到端）、#128（P8 快照持久化）继续按依赖顺序 HOLD；不得提前合并。
- 本轮不新增定时扫描、后台调度、飞书推送、股票账本写入或 BaoStock fallback；不因“每轮提交”要求擅自变更默认 EPS、生产行情池或扩展股票阶段。

### 2026-12-08 CI 轮询补充（覆盖本节前述“last poll”状态）

- PR #129 当前实现与台账 head `bc223550e4645da78bbdd3362086b7e2782f8f66` 的 Frontend run `48008867082` 已终态：Unit/Production Build SUCCESS，Browser E2E SUCCESS。该结果覆盖该准确 head。
- PR #127 P2 缓存重启 E2E 分支已同步 main `85e49650db331c16e28b5070dede098eb37b4406`，同步提交 head `e337a1dfa269fd06c402909e6158fdb54a9003af`。Frontend run `48009022558` 已终态：Unit/Production Build SUCCESS，Browser E2E SUCCESS。PR #127 仍按阶段依赖 HOLD，不提前合并。
- 以上 CI 只证明对应分支提交的自动化检查通过，不解除 P0 容差决策、P1 官方名单差异 / 状态语义和 Native 实机网络 UNKNOWN。
