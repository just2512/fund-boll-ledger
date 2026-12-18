# A 股证券扫描执行台账（ETF + 股票）

> 权威实施依据：[ETF 多周期指标扫描执行手册](ETF_SCANNER_EXECUTION_HANDBOOK.md)  
> 历史源码核验基线 SHA：14ea2a0059cb542839665d8c66cf9e4af7c39bb8  
> v1.1 文档分支起点 main SHA：607e603b080e0e52243b6bec76c5601769fde580  
> 当前状态：2026-12-17 已核验生产 main `8eee064ae63dba485950a99ce9297e256bf5fee7`；P0/P1/P2/P8 为 PASS，P1 门槛 5 的三个真实证据批次已合入（名称变更保留无历史交易所名单快照的 caveat）；P3 是当前唯一主线执行阶段，交易日历证据与生产缺口检测仍未闭环；P4 及后续阶段不得越过 P3。P2/P8 的原 profile 双轮运行证据仍绑定 `bdfbdb21`，后续 P1 提交未改动 P2/P8 执行路径。
> v1.2 基线 main SHA：c48cbac4434230d3f444cc4d13d73d76f337d2c9  
> 更新时间：2026-12-16 UTC+8（追加 main c4f19c8 原 profile 双轮证据；Eastmoney history 1053→4 次/轮、全池腾讯单一来源覆盖通过；P2/P8 因第二轮 39.433s > 33.67s 仍 REJECT；追加 PR #268 流式批量报价并行处理修复状态）

本文件跟踪 A 股股票与沪深场内 ETF 扫描器。状态不能仅凭文档或口头报告更新；PASS 必须有准确 commit SHA、GitHub Actions / 专项验收 URL 和测试范围。

## 2026-12-17 P2/P8 首次 PASS 检查点（main bdfbdb2）

- main SHA：`bdfbdb21ec6f1fb3384283e95b9ff44ab106012c`；GitHub main ref 已核实指向该 SHA。
- PR #271（深 Provider 熔断时复用 fresh 候选）、PR #272（严格条件下接受次日开盘前隔夜缓存）、PR #273（缓存校验 memo + 等价日期算术校验）均已合并；#273 merge SHA 即当前 main。
- 精确 main CI：Frontend run [49943966144](https://github.com/just2512/fund-boll-ledger/actions/runs/49943966144) PASS；Native run [49943966632](https://github.com/just2512/fund-boll-ledger/actions/runs/49943966632) PASS。
- Windows 安装产物 SHA256：`8de94dcab5eb49e9cf68447872b64e8d8e6778cea34dab3556d8b12c25454b6f`；已安装版本 SHA 与 main 一致。
- 原 profile 保持：HistoryCache 5038→5038；probe 5→5；仅 4 条 fetchedAt 变化、bar/lastBarDate 变化 0；FilterConfig 完全一致（仅月线启用、minBars 100）；Fund/Trade/PriceSnapshot 4/3/1→4/3/1。
- 运行池 1726 行 / 1726 唯一代码；真实报价有效 1723，失败 3 行保留；daily ready/insufficient/unavailable = 1683/36/7。最终历史来源 Tencent 1723 + none 3，无跨 Provider 拼接。
- scan1 76.828s；scan2 32.726s，≤33.67s 门槛，距首轮完成 6.473s。两轮 Eastmoney history 4/4、bulk quote 35/35、single quote 0；Tencent history 8/8、batch quote 35/35（有效 1723）；BaoStock attempts 2/2。
- cache hit/miss/error = 1731/16/0；checkpoint write failures 0；overlap rejects 0；scan2 cooldownHits 3。
- 性能修复因果：#271 将深 Provider 全熔断且已有 fresh 候选时改为复用 fresh 候选，减少注定失败的深缓存更新；#272 只在次日 09:30 前、距报价交易日 ≤3 天且 lastBarDate 等于报价日时接受隔夜缓存；#273 对 manifest fingerprint 不变的缓存记录复用已完成校验，并以闰年感知算术替代逐 bar regex/Date 校验。未改变缓存键、Provider 顺序、并发、150ms 限速、历史深度或有效性规则。
- 三个原始运行证据：`D:\\fund-boll-ledger\\docs\\ETF_SCANNER_P2_MAIN_BDFBDB2_RUNTIME_EVIDENCE.md` 及 JSON；原始 scan1/scan2、最终 scan2 snapshot、probe、pre/postflight、cache 快照位于 `C:\\Users\\Jerry\\.claude\\jobs\\e17c4833\\tmp\\acc-bdfbdb2\\`。审计明细保留于 `acc-a9068df\\audit-tencent\\` 与 `DIAG_STAGE_TIMINGS.json`。
- P2/P8 本轮首次 PASS。P1 仍 IN_PROGRESS，不得因运行池 1726/1726 覆盖而推断官方在市状态、全部分类或两所同步快照差异已验收。

## 下一阶段唯一优先事项：P1 证券池证据闭环

并行核验但不修改相同文件：
1. SSE 官方列表、SZSE 官方列表与当前 1726 运行池做代码级集合差异；保存每侧 snapshot date / requestedAt / total / unique / duplicate。
2. 对 3 个真实报价失败行和新增代码做公告级抽样；只判定行情失败与上市状态，不以行情失败推断退市。
3. 分类字段逐项列出来源字段、映射规则、UNKNOWN 数量；无官方证据的字段保持 UNKNOWN，不以代码前缀或名称猜测。
4. 对货币 ETF 默认排除/显式纳入口径、跨市场归属、官方名单快照不同步分别给出可复现证据。
5. 只有当官方来源完整性、运行时接入、状态/分类语义和差异处理均有真实证据后，才将 P1 标记 PASS。不得引入股票池、BaoStock 新范围、定时抓取或产品功能。

## 2026-12-16 最新运行检查点（main a9068df）

- main SHA：`a9068df6c8bb861949bf4d92cfa1b24223e13447`；PR #268 已合并（merge SHA 同 main）。
- 精确 main CI：Frontend run [49822142842](https://github.com/just2512/fund-boll-ledger/actions/runs/49822142842) PASS；Native run [49822142392](https://github.com/just2512/fund-boll-ledger/actions/runs/49822142392) PASS。
- Windows 安装产物 SHA256：`644e4a5788c5ec008181b54761f94360d1b3c25d4b5bcead3a88f85ba9f0d46b`；已安装版本 SHA 与 main 完全一致。
- 原 profile 保持：HistoryCache 5038→5038；probe 5→5；101 条 fetchedAt 更新，但 bar / lastBarDate 变化 0；FilterConfig 完全一致（仅月线启用、minBars 100）；Fund/Trade/PriceSnapshot 4/3/1→4/3/1。
- 官方 universe 1723/1723 唯一代码；两轮 issues=0、failed=0。扫描耗时 49.190s / 40.135s，第二轮距首轮完成 6.103s；性能门槛 33.67s，超出 6.465s，P2/P8 均 REJECT。
- 请求：Eastmoney history 4/4；Eastmoney bulk quote 35/35；single quote 0；Tencent batch quote 35/35、有效报价 1723/1723；Tencent history 105/102；BaoStock attempts 2/2。最终历史来源 Tencent 1723（单一来源）；daily ready/insufficient/unavailable = 1683/36/4。
- 缓存与熔断：cache hit/miss/error = 1798/180/0；checkpoint write failures 0；overlap rejects 0；scan1 probePersisted 3；scan2 cooldownHits 3。
- PR #268 流式批次重叠确实降低首轮 74.923→49.190s；第二轮 39.433→40.135s，无改善。第二轮 35 次 Eastmoney bulk quote 累计 17.8s、102 次 Tencent history 累计 21.0s，是已知主要耗时项；不得把流式合并视为 P2/P8 性能 PASS。
- 证据文件（本地保留，不删除）：`D:\\fund-boll-ledger\\docs\\ETF_SCANNER_P2_MAIN_A9068DF_RUNTIME_EVIDENCE.md`、对应 JSON；原始 scan1/scan2 meta、snapshot、probe、pre/postflight 与 cache 快照位于 `C:\\Users\\Jerry\\.claude\\jobs\\e17c4833\\tmp\\acc-a9068df\\`。
- 下一批只做触发原因审计：逐证券分类 102 次 Tencent history 与 180 次 cache miss，记录 provider identity、cache valid/historyComplete/fresh/probe、history request startDate / reason / duration / returned bars / overlap / result；并单独量化 1723 行本地缓存验证、聚合、MACD 和对象构造时间。任何优化须保留 4 并发、150ms Eastmoney 间隔、同源历史、完整校验、缓存与账本隔离，不新增产品功能。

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
| P0 数据契约与条件模型 | PASS（ETF 公式 / 规范化 / 简单条件 / 快照 / 迁移；v1.2 assetType、结果状态及股票复权启用门禁均有契约与测试；真实行情数值敏感性完成；`1e-4 / tolerance-v1` 保留为当前候选） | 保留 MACD v2 条件模型；预留 assetType；冻结 ETF 不复权口径与股票后续启用边界 | 以 main `8be447f79628a54dfc22fa5e33b5b33e991752a2`、P0 专项测试、真实行情敏感性记录和合并后 CI 为证据；股票真实复权研究属于 ETF P0-P4 后的股票扩展前置，不阻塞 ETF P0 |
| P1 证券池 | PASS（main `8eee064ae63dba485950a99ce9297e256bf5fee7`；P1 门槛 1-8 全部 PASS；#275 分类修复及 #277/#278/#279 真实来源回归已合入；exact-main Frontend / Native CI PASS。名称变化样本为公告+当前官方行壳，不是历史名单快照对比；SSE 04/05/07 为明确标记的字段级样本） | 先完成沪深 ETF 池；ETF P0-P4 验收后再扩展 A 股股票池及过滤配置 | 官方 ETF 名单、分类/状态语义、全池行情成功率与单只失败隔离均有可追溯证据；股票池单独验收 |
| P2 历史数据与缓存 | PASS（main `bdfbdb21ec6f1fb3384283e95b9ff44ab106012c`；原 profile 双轮 76.828s / 32.726s，第二轮 ≤33.67s；Tencent history 105→8，cache miss 180→16，error 0；同源历史、缓存隔离、完整校验、150ms 限速及 4 并发保持。PR #271/#272/#273 均已合并；详见 2026-12-17 检查点及原始运行证据） | 当前 ETF 手动扫描所需日线、缓存、限流、取消/恢复、失败隔离；仅用启用周期的 minBars 判断当前快照是否够用 | 生产热刷新在同一 IndexedDB profile 下复测：历史请求数、批量报价请求数、缓存统计、耗时、逐只周期状态、asOf 与 EtfScanSnapshot；必须保留原缓存与 FilterConfig，不得清库或改门槛 |
| P3 周月聚合与指标 | IN_PROGRESS（P0/P1/P2 依赖已满足；当前缺口：交易日历 helper 尚未接入生产快照校验，节假日 / 补班语义测试存在错误样本，须修正并完成官方日历覆盖与 exact-main 真实周月逐根对照） | 先完成 ETF 同源日线聚合、MACD、historyTail；股票启用需先冻结复权 | 真实数据逐根对照、周期确认、历史深度与数据质量测试 |
| P4 条件与策略配置 | HOLD（不得越过 P0–P3 依赖） | 保留 ETF MACD 条件 UI；后续增加策略注册表、资产适用性及股票/ETF 独立参数 | 条件本地重算；策略算法版本、所需字段/指标/历史长度和逐根测试 |
| P5 统一入口、结果视图与 ETF 同指数分组 | HOLD（依赖阶段未完成） | 单页股票/ETF 多选、单次刷新、双池独立进度与统一 SecurityScanRow；同指数分组仍仅 ETF | 空选择阻止；资产池与策略隔离；双池共用限流器；ETF 分组不排名 |
| P6 用户自主加入我的基金 | HOLD（依赖阶段未完成） | 仅用户主动将 ETF 加入基金账本；股票结果只展示 | 股票不调用 newFund；ETF 不覆盖既有 Fund；账本 CRUD / 备份回归 |
| P7 可选手动盘中预览 | HOLD（依赖阶段未完成） | 仅用户主动刷新临时行情；不轮询 | provisional 隔离、不覆盖确认数据、可信时间与三周期同源 |
| P8 手动刷新完整性验收 | PASS（main `bdfbdb21ec6f1fb3384283e95b9ff44ab106012c`；精确 SHA Frontend / Native CI PASS；Windows 安装产物 SHA256 `8de94dcab5eb49e9cf68447872b64e8d8e6778cea34dab3556d8b12c25454b6f` 且安装 SHA 与 main 一致；原 profile 双轮 scan2=32.726s；1726/1726 唯一代码、3 个真实失败行保留、缓存/账本/FilterConfig 隔离通过） | 手动刷新、进度、取消/恢复、失败隔离、性能和数据一致性 | 不含定时扫描、后台调度、飞书推送或市场扫描 Actions schedule |
| P9 同指数 ETF 产品质量比较 | 独立后续阶段（不阻塞 P0–P8；当前未启动） | 独立 ETF 产品质量比较 | 仅 ETF；产品数据源与算法口径核验；不使用 MACD 排名，不阻塞 P0-P8 |

## 阶段证据

### P0
- v1.1 历史状态：PASS（该结论只覆盖 v1.1 MACD 条件模型范围；真实样本容差敏感性按 §13 留待 P2 真实日线）
- v1.2 当前状态：PASS（2026-12-10 main `8be447f79628a54dfc22fa5e33b5b33e991752a2`；ETF P0 数据契约、条件模型、迁移保护、快照不复权约束、assetType / 策略结果状态及股票复权启用门禁已有代码与测试；真实行情敏感性子任务完成；完整 Frontend / Browser E2E / Windows / Android smoke CI 成功）。股票 none/qfq/hfq 真实样本仍 UNKNOWN，但按手册 H 节属于 ETF P0-P4 完成后的股票扩展前置，不阻塞 ETF P0。
- 2026-12-06 新增：PR #30 head `4ee5870244e5510d239a5a204450c4576fc5e54e` 将 `ScannerPage` 现有 ETF 筛选接入 `runStrategyPipeline` → `executeReadyStrategy` → `aggregateStrategyResults`；7/7 专项单测、生产构建 PASS，PR 云端 CI 运行中。
- 已完成实现 SHA：fe2bc71（`types.ts` / `filter.ts` / `migration.ts` / `snapshot.ts` / `presets.ts` v2；`ScannerPage.tsx` 与 e2e fixture 切 schema v2）
- 历史验证：`npm test` 210 passed（2 skipped）；`npx tsc -b` 通过；`npx playwright test` 51 passed
- v1.1 已验证内容：histogram÷2 规范化比较（柱体正负 ≡ DIF/DEA 关系）、lagBars 0～5、abs 变换、显式 cross 容差边界 + withinBars 1～5、连续 N 展开为 N 个原子比较（N+1 根需求）、周期内 / 周期间 AND-OR 三值真值表、historyTail 最近 10 根、v1→v2 确定性幂等迁移 + 损坏/未知版本保护、账本结构未改
- 失败记录：无（v1.0 测试曾修正一次浮点边界取值，未降断言）
- 当前未完成：`1e-4 / tolerance-v1` 是否需要修订尚未裁定；本次分析不提供绝对真值，不据此改动生产默认值。

### P1
- 状态：IN_PROGRESS（官方接口追踪子任务 PASS；证券池产品接入仍待验）
- 实现 SHA：a57e342（`scripts/etf-screener/fetch-universe.mjs`）
- 2026-12-06 新增：SSE `FUND_LIST` 全量 941 条 / 38 页 / 941 唯一代码；SZSE `CATALOGID=1000_lf` 全量 781 条 / 40 页 / 781 唯一代码；跨所代码交集 0，合并 1,722 个唯一代码。详细请求和分页证据见 PR #32 / `docs/ETF_OFFICIAL_UNIVERSE_SOURCE_AUDIT.md`。
- 已验证：东方财富 clist `b:MK0021,b:MK0022` 返回约 1430 只场内 ETF；`f12=代码 / f14=名称 / f13=市场（1=沪市/0=深市）`；验证日期 2026-12-06
- blocker / 未覆盖：上交所 / 深交所官方列表接口仍未定位并实测；assetClass / marketScope / listingDate / instrumentStatus 仍为 unknown，需要官方来源补充；P1 指数基准元数据须逐字段保留 source/evidence，缺失为 pending，不得按名称推断
  - 2026-12-06 curl 实测：SSE `query.sse.com.cn/commonQuery.do` 可达并返回结构化 JSON 封套（POST/GET 皆通），sqlId `COMMON_SSE_ZQPZ_HQ_FUND_LIST` 被识别但 `result:null / total:0`（需正确 sqlId 或隐秘 `validateCode` 参数）；SZSE `www.szse.cn/api/report/ShowReport?SHOWTYPE=JSON&CATALOGID=1945` 返回 50x 维护页。下一步需经浏览器侦察两所基金列表页的真实 XHR（web-access/Scrapling）拿到权威 sqlId/catalogid，不得靠猜 sqlId
  - 2026-12-06 Scrapling 实抓补充：SSE 基金列表页 `www.sse.com.cn/assortment/fund/list/` 为服务端渲染 HTML 表格，页面 HTML 内无 sqlId/commonQuery 数据调用（`DataUrl` 仅是翻译接口 `channelDataUrl`）；SZSE 产品列表页 `www.szse.cn/market/product/list/index.html` 返回空 body（JS 渲染）。官方向要么做 HTML 解析、要么从渲染后网络面板抓真实数据 URL

### P2
- 状态：IN_PROGRESS（共享双池调度链 PR #31；云端 CI / 合并待验）
- 实现 SHA：a57e342（`src/etf-screener/history.ts` + `scripts/etf-screener/fetch-history.mjs`）
- 2026-12-06 新增：PR #31 head `9c0e4c7dc71ca133d1db84c7ae94ebae5b5a730b` 增加 `runDualAssetPools`，全局 FIFO 限流覆盖 pool loader 与 scan worker，进度 / 结果 / 失败 / 取消按池隔离；AbortSignal 贯穿真实 ETF 批量管线的 universe/history fetch 和 retry sleep。6/6 专项单测、生产构建 PASS；3 只 ETF 真实集成 3/3 成功，生成 confirmed-scan.json。
- 已验证：东方财富 `push2his` 使用 `klt=101, fqt=0, lmt<=1000`；以 `end` 参数向前翻页，下一页边界为本页最早交易日减一天；单只 510300 实测取得 2000 根，日期范围 2018-09-04 至 2026-12-04；当时 `node --check` 通过、全量 206 测试通过
- 已有纯函数：分页边界、分页合并 / 重叠冲突检测、缓存键构造；`batch.ts`（30526d5）新增 `mapLimit` 有界并发 + 逐只失败隔离、`planResume` 断点续跑；`scan-batch.live.test.ts`（9756893）落地全市场批量 → confirmed 快照管线（有界并发 / resume / 逐只隔离 / 静态 JSON 发布）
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
- 实现 SHA：f9ee49a（`group-by-index.ts`）
- 验证：`group-by-index.test.ts` 5 用例通过（同指数不同名称归组 / indexCode·returnType·currency·fxHedged·方法版本任一不同不并组 / strategy·replication 不拆组 / 缺失·冲突·待核验·字段不完整→待核实 / 不按名称或代码前缀归组）；`npm test` 228 passed
- 失败记录：无
- 未覆盖：UI 分组视图接入（同组显示全部 match / no_match / unjudgeable / 未配置，不按 MACD 值排序）；指数元数据可靠来源仍待 P1 核验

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

- 官方 ETF 列表接口追踪已取得真实请求并完成全分页：SSE `FUND_LIST` 941 条 / 38 页，SZSE `CATALOGID=1000_lf` 781 条 / 40 页，跨所代码交集 0；P1 接口追踪子任务 PASS。仍待核验：列表的在市 / 退市状态语义、Tauri WebView origin 的 CORS，以及 Native HTTP 运行时接入。东方财富 clist 仍只作为既有临时来源，不替代交易所官方来源。
- 东方财富 `push2his` 的 `end` 分页已在单只 510300 上实测至 2000 根（2018-09-04 至 2026-12-04）；缓存持久化（扁平 `history-*.json`）、断点续跑、有界并发、逐只失败隔离和全市场批量管线已由 `scan-batch.live.test.ts`（9756893）落地。
- 2026-12-06 外部源临时故障（§14.2 BLOCKED）：`push2.eastmoney.com/api/qt/clist/get` 列表接口从本机连接被重置/空返回（DNS 可达，push2his 历史接口同一时刻正常），故全市场 1430 只真实批量暂无法跑通；样本兜底（`ETF_BATCH_SAMPLE=1`）已验管道，恢复后重跑全量。
- 腾讯 320 根之外的历史深度、百度历史覆盖及不复权语义尚未验证；多来源是否完全符合统一不复权口径也尚未验证。
- 指数基准 metadata、净值总收益、费率、规模、盘口 / IOPV 等产品资料源尚未完成核验，归入独立 P9；P1 只允许保存有证据的可空基准字段。
- 扫描数据采用用户手动刷新；不运行常驻服务、定时任务或轮询。现有静态快照管线是否作为最终运行时交付，需按 v1.2 Tauri 宿主能力审计结果确认。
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
- BaoStock 已有 Tauri/Rust 原生 TCP ETF 历史适配；三只 ETF 样本 `adjustflag=3` 实连通过（2,658 / 2,658 / 2,485 根，重复日期 0，量=股、额=元）。该样本只支持 ETF 样本级准入，不代表全沪深 ETF、股票、北交所或指数覆盖通过；不引入 Python sidecar。
- Sequoia-X 的具体策略与代码行为不作为已核实事实；仅在实际检查源码并提取数学定义后，允许用 TypeScript 独立实现和测试。个人本地使用不把许可证审查作为当前阻塞项。

### 新增事实核验与阻断项

| 项目 | 状态 | 处理规则 |
|---|---|---|
| A 股股票池覆盖（含北交所） | UNKNOWN | 逐数据源实测；不得硬编码证券总数或假定 BaoStock 覆盖 |
| 股票复权口径 | UNKNOWN | 比较不复权/前复权/后复权真实样本；冻结前不启用股票指标 MATCH |
| BaoStock 三只 ETF 样本 | PASS（样本级） | PR #204 head `d49ddbbf80d8c1e743ba7f6dd258634abc34839e` 的 Rust live test：510300/159915 各 2,658 根，512000 2,485 根；均 adjustflag=3、重复日期 0、量=股、额=元；不可外推到全池 |
| BaoStock 全量官方 ETF 覆盖 | MISSING | 三只 ETF 样本不能代表全池；逐代码记录覆盖率与失败源，未完成前不标全池 PASS |
| Python sidecar 运行时 | NOT_REQUIRED（当前实现） | BaoStock 通过现有 Tauri/Rust 原生 TCP command 调用，不增加 Python 运行时依赖 |
| RPS 基准池与最低覆盖率 | UNKNOWN | 完整基准池、有效样本、覆盖率阈值冻结前不启用 RPS |
| 股票策略参数 | NOT_STARTED | 与 ETF 分开配置；每项数学定义、单位、历史长度和逐根测试齐备后接入 |

### v1.2 基线提交

- 文档分支起点：main SHA c48cbac4434230d3f444cc4d13d73d76f337d2c9。
- 本次仅修改执行文档，不修改扫描器功能代码。
- 文档分支提交、PR、CI 和合并状态以本次 PR 实际记录为准；不得把文档合并写成 P0-P9 功能 PASS。

## 2026-12-06 多分支并行执行记录（本节为最新状态）

### 基线与前置集成

- 当前 main：\`63f84f05772e8db1dba552de8ef8a2f75e61b500\`。
- PR #24（官方来源审计文档）、PR #25（股票复权 readiness）、PR #26（AbortSignal 取消原语）均已合并；PR #25 merge SHA：\`4923f434ce6a701b3570615b0c2c357ee8269df5\`；PR #26 merge SHA：\`a7da642433de9770fd80e0f3fe35a9c31155a996\`。
- main SHA \`63f84f0\` 的 Frontend Checks：Unit Tests、Browser E2E、TypeScript / production build 全部 PASS；Native manual run \`47654267985\` 的 Windows installer 与 Android ARM64 ephemeral-signed smoke PASS，signed release 按 workflow 设计 SKIPPED。

### P0：真实容差样本与生产策略调用链

- PR #30：<https://github.com/just2512/fund-boll-ledger/pull/30>；head \`4ee5870244e5510d239a5a204450c4576fc5e54e\`；状态 IN_PROGRESS，Frontend Checks 与 Native Build 均覆盖该 head，尚未全部完成。
- 生产调用链：现有 ETF ScannerPage 使用 readiness-aware adapter；summary 与展示结果来自同一 pipeline。N/A 不执行策略、不进入聚合。
- 专项测试：strategy pipeline 3/3、ETF adapter 4/4；生产构建 PASS。
- 真实容差样本：5 只 ETF × 日 / 周 / 月 3 周期共 15 组；每只拉取至少 1,800 根日线以保证月线有效 MACD 历史达到 35 根门槛；候选容差 \`5e-5 / 1e-4 / 2e-4 / 5e-4\` 已输出对照。未修改默认容差，未将候选值直接定为生产策略。
- 股票 none/qfq/hfq 真实对照样本仍 UNKNOWN；未启用股票策略、股票 Provider 或 BaoStock。P0 整体不标 PASS。

### P1：沪深官方 ETF 列表源追踪

- 官方接口追踪子任务：PASS；审计文档更新 PR #32：<https://github.com/just2512/fund-boll-ledger/pull/32>。
- SSE：\`query.sse.com.cn/commonSoaQuery.do\`，\`sqlId=FUND_LIST\`；完整类别查询 941 条 / 38 页，932 条 \`etfApType=0\`、9 条 \`etfApType=1\`；941 个唯一代码，无重复；主动 ETF 9 条子集全部包含于全量。
- SZSE：\`fund.szse.cn/api/report/ShowReport/data\`，\`CATALOGID=1000_lf\`、\`TABKEY=tab1\`、\`selectJjlb=ETF\`；781 条 / 40 页，781 个唯一代码，无重复；metadata \`subname=2026-12-04\`。
- 两所证券代码交集 0，合并 1,722 个唯一代码。
- 未覆盖：退市剔除 / 当前在市语义的公告级抽样；Tauri WebView origin 的 CORS；Native HTTP 产品接入。P1 证券池整体仍 IN_PROGRESS，未把“接口发现”冒充“运行时接入”。

### P2：共享全局限流与双池进度隔离

- PR #31：<https://github.com/just2512/fund-boll-ledger/pull/31>；head \`9c0e4c7dc71ca133d1db84c7ae94ebae5b5a730b\`；状态 IN_PROGRESS，Frontend Checks / Native Build 尚未全部完成。
- \`runDualAssetPools\` 仅加载所选池；pool loader 和 scan worker 共用 FIFO 全局限流；各池的总量、进度、成功、失败、取消和结果独立。
- AbortSignal 已接入现有 ETF 批量调用链，传递到 universe/history HTTP fetch 和重试等待。
- 专项测试 6/6、生产构建 PASS；真实 ETF live integration 3/3 成功、0 失败，生成 confirmed-scan.json。
- 股票池仍未选择或启用；股票数据源未验证前不得加入真实股票 Provider。P2 整体仍 IN_PROGRESS。

### CI 监测与本地差异

- PR #30 Frontend run：\`47655804185\`；Native run：\`47655804143\`。
- PR #31 Frontend run：\`47655808119\`；Native run：\`47655808172\`。
- PR #32 Frontend run：\`47656294436\`。
- 上述 PR 运行状态以 GitHub Actions 对应最新 head SHA 的最终结论为准；本节记录时 PR #30 / #31 仍在运行，PR #32 排队。
- 本地 Windows Node 24.14.1 全量 Vitest 曾出现既有 \`fetch-universe.test.mjs\` loader 的 \`Invalid or unexpected token\`；该现象未作为 PASS 或合并依据。main SHA 的 GitHub-hosted 完整 Unit Tests、Browser E2E 与生产构建已 PASS；各 PR 仍必须以其最新 SHA 的云端 CI 验收。
- 本轮未加入定时扫描、后台调度、飞书推送、未验证 BaoStock 回退、股票基金账本写入或降低测试门槛。

### P1 / P2 剩余验收项补充

- 日期边界：SSE 全量接口于 2026-12-06 请求；SZSE metadata `subname=2026-12-04`。1,722 个唯一代码是两个官方列表的接口发现结果，不是同一有效时点的同步快照。
- P1 未完成：东方财富与官方名单差异清单、交易所分类归一化、货币默认排除 / 可选纳入规则、在市 / 退市状态来源、名称 / 分类 / 新增 / 退市回归样本、指数基准字段来源证据。官方接口追踪 PASS 不等于证券池阶段 PASS。
- P2 未完成：历史分段补齐、缓存有效性与增量更新、重叠校验、100 根月线所需日线深度的真实验证、429 / 超时 / 5xx / 错代码 / 空数据 / 缺口 / 返回结构变化测试、断点续跑和第二次运行仅请求增量。PR #31 只交付共享限流 / 双池进度 / 取消调用链，不把 P2 整体标为 PASS。

### P1 字段级证据与新解析器

- PR #34：<https://github.com/just2512/fund-boll-ledger/pull/34>；head `b937f32167f0b25250c64f57451ac717d6e2708e`；新增 SSE JSONP / SZSE report 分页解析、字段归一化、跨所重复检测、官方名单与 Eastmoney 代码差异 helper；6/6 专项测试与生产构建 PASS，云端 CI 待验。
- SSE 已验证字段：`fundCode`、`fundAbbr`、`secNameFull`、`fundType`、`subClass`、`etfApType`、`listingDate`、`companyName`、`fundManager`、`TRUSTEE_NAME`、`INDEX_CODE`、`INDEX_NAME`。
- SZSE 已验证字段：`sys_key`、`jjjcurl`、`jjlb`、`tzlb`、`ssrq`、`dqgm`、`glrmc`、`zxjjjz`。其中 `dqgm` 暂保留原始规模文本；`zxjjjz` 是净值详情链接，不是 NAV 数值。
- 两所接口均未提供可独立确认的货币分类和在市 / 退市状态；解析器将其保留为 UNKNOWN，不按代码或名称推断。SSE 的指数代码 / 名称可解析；SZSE 当前列表未提供同类字段。
- 日期边界：SSE 全量请求日 2026-12-06；SZSE metadata `subname=2026-12-04`。1,722 个唯一代码不是同一有效时点的同步快照。
- P1 未完成：真实 Eastmoney 差异清单尚未生成；原始分类码到统一分类的映射、货币默认排除规则、状态来源、名称 / 分类 / 新增 / 退市回归样本、指数提供方 / 方法版本证据仍待完成。

### P1 货币 ETF 与 Eastmoney 差异清单更新

- SSE 默认非货币分类查询：941 条 / 38 页；`subClass=05,07` 实测 24 条且全部为 `05`，`07` 为 0。全量显式加入 `05` 后：965 条 / 39 页 / 965 唯一代码；货币子类 24 条。
- 默认官方池（不含货币）：SSE 941 + SZSE 781 = 1,722；Eastmoney clist 1,430；交集 1,406，官方独有 316，Eastmoney 独有 24。
- 显式纳入货币：官方池 1,746；交集 1,430，官方独有 316，Eastmoney 独有 0。Eastmoney-only 24 个代码与 SSE `subClass=05` 完全一致；PR #34 已增加默认排除、显式纳入及 `money_market` 归一化。
- 316 个官方独有代码仍待解释：SSE 169、SZSE 147；SSE 分类码分布 `33=127`、`02=22`、`37=4`、`06=8`、`32=8`。不得因 Eastmoney 未返回就从官方证券池删除。
- 772 个名称差异是简称 `fundAbbr` 与 Eastmoney `f14` 的字段口径直接比较，不构成已确认的名称冲突；需要全称 / 别名归一后再核验。
- P1 仍 IN_PROGRESS：官方接口、分页、货币可选查询 PASS；316 个官方独有项、分类映射、退市 / 在市状态、名称回归、指数元数据和 Tauri 接入仍待完成。
- 本地差异文件：`dist-etf-screener/official-universe-diff.json`，未提交，避免将时效性数据快照混入源码。

### 2026-12-06 并行集成检查点（P0 / P1 / P2）

#### 已进入 main

- PR #30（P0 ETF 策略生产调用链）已合并；合并提交 `6a3ecf91480fe5f0266ee985ac53fb617039eb58`。
- PR #32（官方 ETF 来源审计）已合并；当前 main 为 `6f6b3159c8373197b0f3c98a688b08e44a8db9fd`。
- PR #30 合并后的 Frontend Unit / Production Build 与 Browser E2E 均 PASS；PR #32 合并后的 Frontend Unit / Production Build 与 Browser E2E 均 PASS。
- PR #30 合并提交的 Native App Build 仍在运行；最终代码 PR 合并后仍须以最终 main SHA 重新核验。

#### 并行 PR 状态

| 工作流 | PR / head | 当前证据 | 状态 |
|---|---|---|---|
| P2 共享限流 / 双池隔离实际调用链 | PR #31 / `fae10bf3493e7b7fd14a00d91f49c24fec7a9f03` | Frontend Unit / Build、Browser E2E PASS；Native Windows / Android 仍在运行 | IN_PROGRESS |
| P1 官方名单解析 / 货币可选纳入 | PR #34 / `96754958b2592f83d6a7797c52d650a7ae932c78` | Frontend Unit / Build、Browser E2E PASS；Native Windows / Android 仍在运行 | IN_PROGRESS |

- PR #31 / #34 不得在 Native App Build 未完成前合并。
- 任何工作流失败都要定位到具体 job 和最新 SHA；不得把旧 SHA 的检查结果沿用到新提交。

#### P1 数据结论

- 默认官方池 1,722；货币可选纳入后 1,746；Eastmoney clist 1,430。
- `subClass=05` 的 24 条货币 ETF 与默认比较中的 Eastmoney-only 24 条完全一致；显式纳入后 Eastmoney-only 为 0。
- 316 个官方独有代码仍待分类 / 在市状态核验，保持在差异清单中，不删除、不推断退市。
- P1 来源接口与货币查询规则已验证；P1 整体仍 IN_PROGRESS。

#### 当前主线验收边界

- 当前 main SHA：`6f6b3159c8373197b0f3c98a688b08e44a8db9fd`。
- 最终交付仍以 PR 检查通过、合并进入 main、合并后最终 main SHA 的 CI 全部通过为准。
- P0、P1、P2 阶段不得因为某个子任务 PASS 就整体标记 PASS。


## 2026-12-06 后续并行执行记录（PR #31 / #34 合并及 P1 双分支推进）

### 当前 main 基线与合并后验收

- 当前 main SHA：`39872441c4d5ebf267e419b4b19c717f0ca9d3ff`。
- PR #31（P2 双池共享限流与取消调用链）已合并，merge SHA：`181b953c5b96c706e5455942c3dfc7fd8024805c`。
- PR #34（P1 SSE / SZSE 官方 ETF 列表解析、货币类别 opt-in）已合并，merge SHA：`39872441c4d5ebf267e419b4b19c717f0ca9d3ff`。
- PR #31 合并前：Frontend run `47657659065` 与 Native run `47657659051` 均 success；Android signed release 按 workflow 设计 skipped。
- PR #34 合并前：Frontend run `47657698013` 与 Native run `47657698058` 均 success；Android signed release 按 workflow 设计 skipped。
- 最终 main SHA `39872441c4d5ebf267e419b4b19c717f0ca9d3ff` 的 Frontend run `47659193422`：Unit tests / production build、Browser E2E 均 success。
- 同一最终 main SHA 的 Native run `47659193362`：Windows desktop installer、Android ARM64 ephemeral-signed smoke 均 success；signed release job 按 workflow 设计 skipped。
- 因此该最终 main SHA 的 Frontend + Native 必要验收为 PASS。较早 PR #31 push 触发的另一个 main Native run `47659187676` 曾较晚完成；不以旧 push run 代替最终 SHA 验收。

### P1 并行工作分支与 PR

| 工作流 | PR / head SHA | 本地证据 | 云端状态 |
|---|---|---|---|
| 官方 ETF 分类归一化 | [PR #37](https://github.com/just2512/fund-boll-ledger/pull/37) / `9ec46b9effca9e4506ac4014b9bdc27cc0fde3f5` | 专项 13/13 PASS；生产构建 PASS；diff check PASS | Frontend run `47660312406` success；Native run `47660310635` 运行中 |
| 官方名单快照变化审计 | [PR #38](https://github.com/just2512/fund-boll-ledger/pull/38) / `b38501ee93ff149987875bcfe1bb4fff1daf295f` | 专项 5/5 PASS；生产构建 PASS；diff check PASS | Frontend run `47660317963` success；Native run `47660317947` 运行中 |

- PR #37 的分类映射以 SSE 官方脚本的 `subClass` 说明和 SZSE 全 781 条列表的 `tzlb` 实测值为依据。SZSE 观察到的标签为股票基金、债券基金、货币市场基金、其它基金；不从 `tzlb` 推断 domestic / cross_border。SSE 33/34/35 只证明 cross_border，不证明底层 assetClass，故 assetClass 保持 UNKNOWN。
- PR #38 的 `missingFromLatest` 明确表示当前快照未返回，不代表 delisted；比较要求同一 sourceKey、递增日期、代码唯一。
- PR #38 本地全量 Vitest：305 passed、6 skipped；另有既有 `scripts/etf-screener/fetch-universe.test.mjs` 在本机 Node 24 环境加载时报 `SyntaxError: Invalid or unexpected token`。该结果记为 REJECT / 环境阻断，不记全量 PASS；未删除或修改该测试。
- 两个 PR 的 Native 检查未完成前不合并；必须以各自最新 head SHA 的全部必要 job 结果为准。

### P1 官方名单差异：316 条仍未关闭

- 既有同日成功数据的集合统计继续保留：默认官方非货币池 1,722、Eastmoney 1,430、交集 1,406、官方独有 316、Eastmoney 独有 24；显式加入 SSE `subClass=05` 后官方池 1,746、交集 1,430、官方独有 316、Eastmoney 独有 0。
- 316 条官方独有项仍为 SSE 169、SZSE 147；SSE 子类分布 `33=127`、`02=22`、`37=4`、`06=8`、`32=8`。不删除、不推断退市。
- 772 个旧名称差异仍不能作为名称冲突：原比较将 SSE `fundAbbr` 简称与 Eastmoney `f14` 展示名直接比较，字段语义不等价。
- 本轮重新拉取时，SSE 当前请求返回 JSON（`jsonCallBack=null`），而不是此前脚本预期的 JSONP；Eastmoney 重拉遇到代理连接中断（ProxyError）。本轮没有取得新的 Eastmoney 1,430 条快照，也没有生成新的 316 代码清单。旧的同日成功差异统计保留为历史证据，不冒充本轮重抓成功。
- P1 仍 IN_PROGRESS：分类归一化和快照变化审计在 PR #37 / #38；316 条逐项解释、名称字段语义对齐、在市 / 退市公告抽样、指数元数据来源、Tauri 运行时接入仍未完成。

### 范围与执行纪律

- 未启用 BaoStock；未启用股票池或股票指标；未改变 ETF `fqt=0`；未写入股票基金账本。
- 未增加定时扫描、后台调度、常驻轮询、GitHub Actions schedule 或飞书推送。
- P0 / P1 / P2 整体均不得因子任务 PASS 而标记完成；所有 UNKNOWN 保持 UNKNOWN。


### 2026-12-06 P1 CI 复核与 SSE 请求形态补充

- PR #37 分类归一化的最新 head 已更新为 `578ed592a2e6af196dae4720b3f76b124cffd20b`（在首轮代码提交后补齐 SZSE `tzlb=货币市场基金` 到 `currencyCategory=money_market` 的映射及测试）。最新 Frontend run `47660818659`：Unit tests / production build PASS，Browser E2E 运行中；Native run `47660817664`：Windows 与 Android Smoke 运行中，signed release 按 workflow 设计 skipped。
- PR #38 官方名单快照变化审计 head：`b38501ee93ff149987875bcfe1bb4fff1daf295f`。Frontend run `47660317963` 的 Unit tests / production build、Browser E2E 均 PASS；Native run `47660317947` 的 Windows 与 Android Smoke 运行中，signed release 按 workflow 设计 skipped。
- SSE 请求形态补充核正：本轮本地重拉使用了未带正确 JSONP callback 的请求参数，服务端返回 HTTP 200 JSON envelope（`jsonCallBack=null`）；失败发生在本地采集脚本把响应强制按 JSONP 解包，不代表 SSE 官方接口不可用，也不推翻此前浏览器捕获的 JSONP 页面请求证据。
- Eastmoney clist 本轮重拉遇到代理连接中断（ProxyError），未取得新快照。316 条官方独有项继续使用此前同日成功抓取形成的历史差异统计；不声称本轮重抓成功，不推断退市、不删除记录。
- 文档 PR #39 已合并到本执行文档分支，merge SHA：`35ea6e05ea5a33b891e69b6049e40446ccc57484`。本次只补充状态与请求形态核正，不改变阶段状态：P1 / P2 仍 IN_PROGRESS，UNKNOWN 保持 UNKNOWN。


## 2026-12-06 后续复核（PR #38 合并与 PR #37 重基线）

### 最新主线与合并后验收

- 当前 main merge commit：`85ff98fef5e94f45e51b3b0c7e2ad2074a69dc22`（PR #38）。
- PR #38「官方名单快照变化审计」已合并；合并前 head `b38501ee93ff149987875bcfe1bb4fff1daf295f` 的 Frontend run `47660317963`、Native run `47660317947` 均 success；Native Windows Installer、Android ARM64 Smoke success，signed release 按 workflow 设计 skipped。
- PR #38 合并后准确 main SHA 的 Frontend run `47662249744` 已 success（Unit tests / production build、Browser E2E）；Native run `47662249710` 仍 in_progress。故合并后 main 整体验收尚非 PASS。

### PR #37 分类归一化重基线

- PR #37 分支已重基线到当前 main：base SHA `85ff98fef5e94f45e51b3b0c7e2ad2074a69dc22`，最新 head SHA `c9498d11b116df3a81b07d24855a59559f2ecec8`；compare 结果 ahead 1 / behind 0，PR mergeable=true。
- 旧 head `578ed592a2e6af196dae4720b3f76b124cffd20b` 的 Frontend run `47660818659` 与 Native run `47660817664` 均 success，但不作为新 head 的 CI 证据。
- 新 head 的 Frontend run `47662567137`、Native run `47662567160` 均已触发，当前 in_progress。必须等待这两个 run 的必要 job 对准确 head SHA 全部完成后再合并。

### 316 条官方独有差异的证据边界

- 既有历史统计不变：官方非货币池 1,722、Eastmoney 1,430、交集 1,406、官方独有 316（SSE 169、SZSE 147）、Eastmoney 独有 24；显式纳入 SSE `subClass=05` 后官方池 1,746、交集 1,430、官方独有 316、Eastmoney 独有 0。
- 316 条仍未逐项解释；不删除、不推断退市、不把旧统计冒充本轮重新抓取。
- 本轮检查本地 `dist-etf-screener` 目录仅发现 `universe.json`、confirmed scan 与三只 ETF 历史文件，未发现 `official-universe-diff.json`；因此当前不能声称已重新读取 316 条逐项清单。Eastmoney 本轮重抓仍受此前 ProxyError 阻断。
- SSE `fundAbbr` 与 Eastmoney `f14` 字段语义不等价；772 个旧名称差异不构成真实名称冲突。后续必须分别核对 SSE `secNameFull`、SSE `fundAbbr`、SZSE `jjjcurl` 与 Eastmoney 字段，不做模糊推断。

### 范围约束与资源

- 股票复权、BaoStock、股票 Provider、股票账本写入继续保持未启用；ETF 仍为 `fqt=0`；不增加定时扫描、飞书推送或常驻服务。
- Desktop Commander 最新 usage stats 显示本月 Remote MCP usage 剩余 2%；本轮停止进一步消耗本地调用额度，CI 继续由 GitHub Actions 查询。该资源限制不改变测试门槛，也不将缺失数据记为 PASS。
- P0 / P1 / P2 仍按台账各自状态管理，不因 PR #37 / #38 子任务通过而整体标记 PASS。


## 2026-12-06 本轮并行执行记录（PR #37 合并 / PR #41 对账实现）

### P1 分类归一化集成
- PR #37 已在最新 head `c9498d11b116df3a81b07d24855a59559f2ecec8` 的 Frontend run `47662567137` 与 Native run `47662567160` 必要 job 全部 success 后合并。
- 合并提交：`ad531b92ef355e9a38971647cdcff7fec7d713cd`。
- 合并后 main SHA 的 Frontend run `47664539060` 已 success；Native run `47664539040` 的 Windows / Android smoke 仍 in_progress。故合并后 main 整体验收仍 IN_PROGRESS，不得以 PR CI 代替 main CI。

### P1 官方名单与 Eastmoney 对账代码（独立分支）
- 新增 PR #41：`https://github.com/just2512/fund-boll-ledger/pull/41`，分支 `feat/p1-official-eastmoney-reconciliation-20261206`。
- 文件：`src/etf-screener/official-eastmoney-reconciliation.ts`、`src/etf-screener/official-eastmoney-reconciliation.test.ts`。
- 设计范围：按 SSE / SZSE 单独对账；输出 officialOnly / eastmoneyOnly / common；分别记录 official shortName、official fullName、Eastmoney displayName 的比较结果；保留双方 snapshotDate 与官方分类 provenance；listingStatus 固定 UNKNOWN。
- 不将简称与展示名的差异命名为名称冲突；不从官方列表缺失推断退市；不把代码逻辑 PR 误写成 316 条数据逐项核验完成。
- CI 过程保留：首轮因日期正则转义错误失败；修正后第二轮发现分类来源测试 fixture 不一致；已再次修正，最新 head 为 `ad4f84f1e6ef970154cc30878ca606a1692f7410`。Frontend run `47665041215` 与 Native run `47665041330` 正在执行，未 PASS。
- PR #41 创建时基线为 `85ff98fef5e94f45e51b3b0c7e2ad2074a69dc22`；PR #37 合并后 main 已前进到 `ad531b92ef355e9a38971647cdcff7fec7d713cd`。该分支需在合并前核对 ahead/behind 并对最新 main SHA 重新验收。

### 316 条差异的真实数据状态
- 历史集合统计仍为 SSE 官方独有 169、SZSE 官方独有 147，总计 316；该数据不是本轮新抓取。
- 本轮未使用 Desktop Commander，遵守 usage stats 剩余 2% 的资源限制；本地原始 SSE / SZSE / Eastmoney 快照重抓、公告抽样及本地构建仍交由本地 Claude Code 执行。
- 当前逐项代码存在性、官方分类字段、Eastmoney 筛选范围解释、上市 / 终止上市公告抽样均为 MISSING / UNKNOWN；不删除 316 条，不推断退市，不将 UNKNOWN 改为 PASS。
- PR #41 只提供后续可复核的分所对账逻辑，不构成原始数据证据。

### 范围约束
- 不启用 BaoStock；不扩展股票池；不改变 ETF 不复权口径；不将股票写入基金账本。
- 不恢复定时扫描、后台调度、常驻轮询或飞书推送。
- P1 阶段整体继续 IN_PROGRESS；P0 / P1 / P2 不因单个子任务合并而整体 PASS。


### PR #41 最新基线修正（15:08 UTC）
- PR #37 合并后，PR #41 已重基线到 main 合并提交 `ad531b92ef355e9a38971647cdcff7fec7d713cd`；最新 head `969451774f3c567e4572696b2960655ea7d36f51`。
- compare：ahead 1 / behind 0；仅包含两份对账实现与测试文件。
- 最新 head 的 Frontend push run `47665138745` 正在执行；Native manual workflow 对该准确 SHA 尚无 run 记录，状态 MISSING。不得沿用先前 SHA 的 Native 结果；合并前必须补齐该 SHA 的 Native 必要 job。
- 先前 CI 的两次失败分别由正则转义与测试 fixture provenance 不一致造成，已按日志修复；失败历史保留。
- PR #41 的代码测试不等于原始 316 条数据已核实；SSE 169 / SZSE 147 逐项核验仍 MISSING / UNKNOWN。


## 2026-12-07 PR #41 合并与合并后验收追踪

### PR #41：官方 ETF / Eastmoney 分所对账
- PR #41 已合并：<https://github.com/just2512/fund-boll-ledger/pull/41>。
- 合并提交 / 新 main SHA：`2b7d3bfe287081332681cd77ed386fca833167c0`。
- PR head SHA：`969451774f3c567e4572696b2960655ea7d36f51`；相对 base `ad531b92ef355e9a38971647cdcff7fec7d713cd` 的 compare 为 ahead 1 / behind 0，仅两份对账实现与测试文件。
- PR head Frontend run `47665138745` success；Native run `47665145109` 的 Windows installer 与 Android ARM64 ephemeral-signed smoke 均 success；Android signed release 按 workflow 配置 skipped。
- 实现范围仍仅为确定性对账纯函数：按 SSE / SZSE 分别计算 officialOnly / eastmoneyOnly / common；独立比较简称、全称与 Eastmoney 展示名；保留双方 snapshotDate 与官方分类 provenance；listingStatus 固定 UNKNOWN。
- 该合并不代表 316 条历史差异已逐项核实，不代表官方名单运行时接入完成，也不代表 P1 整体 PASS。

### 合并后 main SHA 验收
- main SHA `2b7d3bfe287081332681cd77ed386fca833167c0` 已触发 Frontend run `47720067611` 与 Native manual run `47720067493`。
- 最近一次轮询：Frontend Unit tests / production build、Browser E2E 均 IN_PROGRESS；Native Windows installer、Android ARM64 smoke 均 IN_PROGRESS；Android signed release skipped（按设计）。
- 因此新 main SHA 的合并后验收仍 IN_PROGRESS，不以 PR head CI 替代 main SHA 验收。

### 仍然未关闭的 P1 证据
- SSE 169 + SZSE 147 共 316 条官方独有差异仍未取得本轮逐项原始快照证据；代码存在性、分类字段、Eastmoney 筛选范围、上市 / 终止上市公告抽样继续 MISSING / UNKNOWN。
- 本地 SSE / SZSE / Eastmoney 原始数据重抓和本地构建继续交由本地 Claude Code；本轮不消耗 Desktop Commander 剩余 2% Remote MCP 额度。
- 不删除官方独有项，不从列表缺失推断退市，不将 UNKNOWN 改为 PASS。
- 不启用 BaoStock、不扩展股票池、不改变 ETF `fqt=0`、不将股票写入基金账本；不恢复定时扫描、后台调度或飞书推送。


## 2026-12-07 并行推进记录（PR #42 / P1 对账适配层）

### 独立代码分支
- PR #42：<https://github.com/just2512/fund-boll-ledger/pull/42>，分支 `feat/p1-official-eastmoney-adapter-20261207`。
- 基线 main SHA：`2b7d3bfe287081332681cd77ed386fca833167c0`。
- PR head SHA：`1000438f1c3d91426046adeb662bd2c1642c695a`。
- 两个独立提交：实现 `babaa7bcb97290895b26592965c663b4416b4444`；测试 `1000438f1c3d91426046adeb662bd2c1642c695a`。
- 文件所有权：`official-eastmoney-adapter.ts` 负责将现有 `OfficialEtfListing` 与 Eastmoney clist 行适配到 PR #41 的对账契约；`official-eastmoney-adapter.test.ts` 只验证适配映射。
- 测试覆盖 SSE/SZSE 市场映射、双市场隔离、显式双源快照日期和非法日期拒绝。未使用本地时钟补造来源日期。
- 当前 PR 状态 OPEN；PR CI 和 Native 对该 head 的必要检查尚未全部取得结果，保持 IN_PROGRESS / MISSING。不得合并或标记 P1 PASS。
- 该适配层不执行网络请求、不引入运行时行情拉取、不改变 ETF `fqt=0`，也不代表316条官方独有数据已逐项复核。

### 合并后主线验收
- main SHA `2b7d3bfe287081332681cd77ed386fca833167c0`：Frontend run `47720067611` 已 PASS（单测 / 生产构建 / Browser E2E）。
- 同 SHA Native run `47720067493`：Android ARM64 smoke PASS；Windows installer 仍 IN_PROGRESS；Android signed release 按 workflow 设计 SKIPPED。
- main 合并后验收整体仍 IN_PROGRESS。不得以 PR #41 检查代替 main SHA 验收。
- 316 条历史官方独有差异、在市状态、分类和公告抽样继续 MISSING / UNKNOWN；本轮未重抓真实数据。
- Desktop Commander 剩余 2% 调用额度继续冻结；本地真实数据重抓和本地构建由本地 Claude Code 执行。


### 2026-12-07 主线 SHA 验收结果补记
- main SHA `2b7d3bfe287081332681cd77ed386fca833167c0` 的 Native run `47720067493` 最终完成：Windows desktop installer PASS；Android ARM64 ephemeral-signed smoke PASS；Android signed release 按 workflow 设计 SKIPPED。
- 同一 main SHA 的 Frontend run `47721810848` 最终 Unit tests / production build PASS、Browser E2E PASS；此前 run `47720067611` 也为 success。
- 因此 PR #41 合并后的 main SHA `2b7d3bfe287081332681cd77ed386fca833167c0` 必需 Frontend + Native 检查现为 PASS。该结论只针对此 main SHA，不代表 P0-P9 阶段整体 PASS，也不覆盖 PR #42。
- PR #42 head `1000438f1c3d91426046adeb662bd2c1642c695a` 的 Unit tests / production build PASS；Browser E2E、Windows installer、Android ARM64 smoke 仍 IN_PROGRESS。


### 第二条并行代码分支：P2 缓存键完整性
- PR #43：<https://github.com/just2512/fund-boll-ledger/pull/43>，分支 `feat/p2-cache-key-integrity-20261207`。
- 基线 main SHA：`2b7d3bfe287081332681cd77ed386fca833167c0`；PR head：`44c2b9558e8f9749a2c0f0dd086fe3ca102c8162`；compare ahead 2 / behind 0。
- 独立文件所有权：`src/etf-screener/history.ts` 与 `src/etf-screener/history.test.ts`，不与 PR #42 文件重叠。
- 变更：缓存键生成拒绝分隔符注入、非法六位代码、非正 schemaVersion、无效日期；合法现有键序列化格式保持不变。
- PR #43 Frontend / Native checks 已排队，尚未取得 PASS；不合并。
- 该变更只加固纯缓存键，不代表缓存持久化、失效策略、断点恢复或 P2 整体完成。


### 2026-12-07 PR #42 / #43 CI 轮询更新
- PR #42 head `1000438f1c3d91426046adeb662bd2c1642c695a`：Frontend Unit tests / production build PASS，Browser E2E PASS；Native Windows installer 与 Android ARM64 smoke 仍 IN_PROGRESS，signed release SKIPPED。
- PR #43 head `44c2b9558e8f9749a2c0f0dd086fe3ca102c8162`：Frontend Unit tests / production build PASS；Browser E2E IN_PROGRESS；Native Windows installer 与 Android ARM64 smoke IN_PROGRESS，signed release SKIPPED。
- 两个 PR 均仍以各自准确 head SHA 验收；当前没有合并。不得以部分 Frontend job 成功替代所有必要检查。
- PR #42 / #43 分别只修改各自任务卡所列文件，没有重叠文件所有权。

## 2026-12-07 多分支并行执行记录（PR #42 / #43 / #44）

### 基线
- 当前 main SHA 复核为 `2b7d3bfe287081332681cd77ed386fca833167c0`；本轮查询未发现 main 漂移。
- PR #42、#43、#44 均以该 main SHA 为 base；均未合并。
- 三条代码分支文件所有权分离：#42 官方名单适配器；#43 `history.ts` 缓存键输入校验；#44 历史缓存持久化记录与安全复用。

### PR #42：P1 官方名单 / Eastmoney 适配器
- PR：<https://github.com/just2512/fund-boll-ledger/pull/42>。
- head SHA：`1000438f1c3d91426046adeb662bd2c1642c695a`。
- Frontend run `47721850016`：Unit tests / production build 与 Browser E2E 均 PASS。
- Native run `47721850029`：Windows installer job `146314836750` PASS；Android ARM64 smoke 首次失败 job `146311065084`，日志显示 Gradle 从 Maven Central 解析 Kotlin 依赖时 HTTP 429 Too Many Requests，属于依赖仓库限流，不是已证实的源码构建错误。
- 已仅重跑失败 Android job；新 job `146314834418` 当前 IN_PROGRESS。Android signed release 按 workflow 设计 SKIPPED。
- PR 保持 OPEN；Native 必需检查未全部完成，不得合并或标记 P1 PASS。

### PR #43：P2 缓存键维度输入校验
- PR：<https://github.com/just2512/fund-boll-ledger/pull/43>。
- head SHA：`44c2b9558e8f9749a2c0f0dd086fe3ca102c8162`。
- Frontend run `47722245666`：Unit tests / production build 与 Browser E2E 均 PASS。
- Native run `47722245736`：Windows installer 和 Android ARM64 smoke 均 IN_PROGRESS；Android signed release 按 workflow 设计 SKIPPED。
- PR 保持 OPEN；Native 必需检查未全部完成，不得合并。该任务只验证缓存键字段，不代表持久化、增量更新或 P2 整体完成。

### PR #44：P2 持久化历史缓存 provenance 与复用校验
- PR：<https://github.com/just2512/fund-boll-ledger/pull/44>。
- 分支：`feat/p2-history-cache-provenance-20261207`；最新已核对 head SHA：`201d0df0871e155275a101f5a5195ad7e5d5c5ef`；compare 相对 main 为 ahead 9 / behind 0（提交数以 PR 最新元数据为准）。
- 文件所有权：
  - `src/etf-screener/history-cache-manifest.ts`：创建和校验带完整身份信息的缓存记录，复用既有 `makeHistoryCacheKey`；
  - `src/etf-screener/history-cache-manifest.test.ts`：覆盖资产 / 交易所 / 代码 / Provider / 复权 / 周期 / schema / parser 维度隔离、日期边界、数据损坏及分隔符注入；
  - `src/etf-screener/scan-batch.live.test.ts`：批量续跑只复用元数据及日线结构验证通过的缓存；旧格式 / 错误来源 / 损坏记录转 cache miss，重新获取后以同目录临时文件 + rename 落盘。
- ETF 数据仍限定 Eastmoney `fqt=0`；未引入其它来源回退、股票启用、定时任务或账本写入。
- 截至本条记录查询，最新 head 尚未检索到对应的 Frontend / Native workflow run，状态 MISSING；不能沿用更早 head 的任何 CI 结果。新 head 的必要检查必须覆盖准确 SHA。
- 本 PR 不证明缓存新鲜度、尾部重叠增量更新、源端修订归因或全市场真实数据完成；这些仍需后续专项验证。

### 本轮阶段状态及边界
- P1、P2 均保持 IN_PROGRESS；任何子任务 PR 的代码落地或局部 CI PASS 不代表阶段整体 PASS。
- 当前仍未合并 PR #42 / #43 / #44；不存在本轮新的 main merge SHA，也不存在合并后 main 验收结论。
- 316 条官方独有差异的本轮逐项复核、真实 SSE / SZSE / Eastmoney 数据重抓、在市状态与公告抽样仍 MISSING / UNKNOWN；不得从 listingDate 或列表缺失推断退市。
- 本地真实数据重抓、本地构建和本地 live 测试继续由本地 Claude Code 执行；本轮没有调用 Desktop Commander，不消耗其剩余 Remote MCP 额度。
- 不启用 BaoStock，不启用股票扫描或股票复权，不将股票写入基金账本；不改变 ETF `fqt=0`；不恢复定时扫描、后台调度、常驻轮询或飞书推送。

### 2026-12-07 并行 CI 复核与 P0 三值语义修复（PR #42–#45）

#### 最新主线
- 本轮复核 main 仍为 `2b7d3bfe287081332681cd77ed386fca833167c0`，没有合并新 PR。
- 以下所有未合并 PR 都以该 main SHA 为 base；PR head SHA 的 CI 不可跨分支、跨 SHA 复用。

#### PR #42 / #43 最新 Native 状态
- PR #42 head `1000438f1c3d91426046adeb662bd2c1642c695a`：Frontend run `47721850016` PASS；Native run `47721850029` 的 Windows job `146314836750` PASS，Android job `146314834418` 仍 IN_PROGRESS。首次 Android job 曾因 Maven Central HTTP 429 失败，已仅重跑失败 job；新 job 仍未完成。Android signed release 按 workflow 设计 SKIPPED。
- PR #43 head `44c2b9558e8f9749a2c0f0dd086fe3ca102c8162`：Frontend run `47722245666` PASS；Native run `47722245736` 的 Android smoke job `146312338663` PASS，Windows job `146312338278` 仍 IN_PROGRESS；signed release 按 workflow 设计 SKIPPED。
- 两个 PR 均保持 OPEN；Native 必需检查未全部完成，不合并。

#### PR #44：P2 持久化历史缓存
- PR：<https://github.com/just2512/fund-boll-ledger/pull/44>；最新 head `327f9c5d02f33a6e312b638d4a334b5b867326ec`；base `2b7d3bfe287081332681cd77ed386fca833167c0`；compare ahead 9 / behind 0；文件仍限定 3 个。
- 首轮 Frontend 的 TypeScript 检查发现 `history-cache-manifest.ts` 对 unknown 类型的 `barCount` 缺少显式 number narrowing，已修复并提交到当前 head。首轮 Browser E2E 随 build server 无法启动而失败；该失败不被覆盖或删除。
- 新 head Frontend run `47723679889`：Unit tests / production build PASS；Browser E2E IN_PROGRESS。
- 新 head Native run `47723679731`：Windows、Android ARM64 smoke IN_PROGRESS；signed release 按 workflow 设计 SKIPPED。
- PR 仍 OPEN，当前 head 的全部必需 CI 尚未 PASS。不得把首次失败抹去，也不得把新 head 的运行中状态标为 PASS。

#### PR #45：P0 ETF 周期级三值结果修复
- PR：<https://github.com/just2512/fund-boll-ledger/pull/45>；分支 `fix/p0-etf-period-tristate-readiness-20261207`；最新 head `0f7d775669129e7fd3a7dedc4847bbcf95ae20da`；base `2b7d3bfe287081332681cd77ed386fca833167c0`；compare ahead 3 / behind 0。
- 复核已合并 PR #30 的 `etf-strategy-adapter.ts` 发现：策略级 readiness 使用所有周期 `every(ready)`，将 `false AND null` / `true OR null` 等周期三值语义提前折叠为 UNKNOWN。
- PR #45 将策略执行门槛调整为至少一个已启用周期有可用 close / historyTail / required indicators；其余周期仍交给既有 `evaluateRow` 按周期产生 true / false / null，再按用户配置 AND / OR 组合。若所有周期均不可用，仍由共享 readiness 阻断。
- 回归测试覆盖：单周期不足保留 null、`false AND null => no_match`、`true OR null => match`、所有周期不可用仍 UNKNOWN、配置 minBars 不被绕过。
- 文件仅 `etf-strategy-adapter.ts` 与 `etf-strategy-adapter.test.ts`。PR OPEN；当前 head Frontend run `47723823440` 与 Native run `47723823451` 尚处于 QUEUED，未有任何 CI PASS 证据。
- 当前 P0 仍 IN_PROGRESS，不因 PR #30 合并或 PR #45 代码落地而提前 PASS。股票 none/qfq/hfq 真实复权证据和股票策略准入继续单独 UNKNOWN。

#### 本轮状态边界
- P1、P2 仍 IN_PROGRESS；PR #42–#44 未合并。
- 本轮未发生 main SHA 变化，没有新的合并后 main 验收结论。
- 真实 SSE / SZSE / Eastmoney 快照重抓、316 条逐项核验、公告抽样仍 MISSING / UNKNOWN。
- 本轮未调用 Desktop Commander；本地真实数据重抓、本地构建和 live 行情专项由本地 Claude Code执行。
- 未启用 BaoStock、股票行情回退、股票账本写入、定时扫描、后台调度、常驻轮询或飞书推送；ETF 仍使用 `fqt=0`。

## 2026-12-07 PR #43 小批量集成及其他分支重基线

### PR #43 合并
- PR #43（P2 缓存键输入校验）已在其准确 head `44c2b9558e8f9749a2c0f0dd086fe3ca102c8162` 的 Frontend / Native 必需 job 全部 success 后 squash 合并。
- merge commit / 当前 main SHA：`9930a2b5de23adf95cadec0e58be6f4f54a2fab1`。
- PR #43 Frontend run `47722245666`：Unit tests / production build、Browser E2E success；Native run `47722245736`：Windows installer 与 Android ARM64 smoke success；Android signed release 按 workflow 设计 skipped。
- main 新 SHA 已触发 Frontend run `47724208743`、Native run `47724208751`；查询时两者 IN_PROGRESS，合并后 main 验收未 PASS。

### 并行分支更新到新 main
- 为避免旧 base 上的检查被误用，PR #42 / #44 / #45 / #46 分支均已通过带双父提交的非冲突基线合并接入 main `9930a2b5de23adf95cadec0e58be6f4f54a2fab1`。
- 四条分支 compare 均为 `behind 0`，文件范围仍与各自任务卡一致；未把 #43 的 `history.ts` / `history.test.ts` 文件修改混入各 PR 的差异文件列表。
- 当前 PR 与最新 head：

| PR | 最新 head SHA | compare | Frontend / Native 新运行 |
|---|---|---|---|
| #42 P1 对账适配器 | `df5326270217c84f9eaa3860edf282f6d9b37beb` | ahead 3 / behind 0 | `47724399674` / `47724399662`，均 QUEUED |
| #44 P2 缓存 provenance | `368b691734af68eb3f70bc77487f93da27243703` | ahead 10 / behind 0 | `47724404532` / `47724404574`，均 QUEUED |
| #45 P0 周期级三值修复 | `7922932fd54a8a2b45ddb6614c016ed771d2e3bc` | ahead 4 / behind 0 | `47724413104` / `47724413119`，均 QUEUED |
| #46 P0 filter 边界矩阵测试 | `c1d9dbf05944556e7f873fe7d07b3e36c509cee3` | ahead 2 / behind 0 | `47724414467` / `47724414456`，均 QUEUED |

- PR #42、#44、#45、#46 均保持 OPEN，最新 head 必需 CI 未完成，不得合并。
- 先前各 PR 旧 head 的 Frontend / Native 运行结果不能替代本表新 head 对应 CI。

### 当前阶段状态
- P0：IN_PROGRESS。PR #45 / #46 尚未通过当前 head CI，ETF P0 不标 PASS；股票复权与策略启用门槛继续 UNKNOWN。
- P1：IN_PROGRESS。PR #42 尚未通过更新基线后的全部必需 CI；316 条差异真实逐项核验继续 MISSING / UNKNOWN。
- P2：IN_PROGRESS。PR #43 的缓存键字段校验子任务已合并；PR #44 持久化 provenance / 安全复用仍待新 head CI，不能将 P2 阶段整体标 PASS。
- 本轮 main SHA 已变化，合并后验收以 `9930a2b5de23adf95cadec0e58be6f4f54a2fab1` 的 Frontend + Native 运行完成情况为准。
- 本轮未使用 Desktop Commander；本地市场数据重抓、真实 live test 和本地构建仍由本地 Claude Code 负责。
- BaoStock、股票池、股票账本写入、自动/定时扫描、后台调度及飞书推送均未启用；ETF 口径仍为 `fqt=0`。

## 2026-12-07 P0 回归矩阵补强（PR #46 / #47）

- PR #46 最新 head 已更新为 `a1b6dc7161e0c8a29812384bb90c450fe35db5ea`，base `9930a2b5de23adf95cadec0e58be6f4f54a2fab1`。在原有 lagBars 0–5、cross withinBars 1–5、N=1–5 展开和 AND/OR 三值真值表测试外，补齐 `eq` 容差闭区间边界；并修正原 schemaVersion 用例传入有效 v2 的无效断言。变更仍只有 `src/etf-screener/filter.test.ts`。
- PR #46 最新 head 对应 Frontend run `47724613907` / Native run `47724613641`，查询时均 QUEUED。
- 新增 PR #47：<https://github.com/just2512/fund-boll-ledger/pull/47>，head `c7274eecbf587fb72f4bc1c210add620d377fd44`，base `9930a2b5de23adf95cadec0e58be6f4f54a2fab1`，仅修改 `src/etf-screener/snapshot.test.ts`。测试日/周/月快照最近 10 根已确认 historyTail 的日期、收盘价、DIF/DEA/histogram 与快照头一致，并验证非 provisional。
- PR #47 Frontend run `47724577517` / Native run `47724577566`，查询时均 QUEUED。
- PR #45 最新 head `7922932fd54a8a2b45ddb6614c016ed771d2e3bc`，Frontend run `47724413104` / Native run `47724413119`，仍 QUEUED。
- 当前 main `9930a2b5de23adf95cadec0e58be6f4f54a2fab1`：合并后 Frontend run `47724208743` 两项 job PASS；Native run `47724208751` 的 Windows / Android ARM64 smoke 仍 IN_PROGRESS，故 main 整体合并后验收仍 IN_PROGRESS。
- PR #42、#44 的新 head CI 同样未完成。由于阶段门槛先 P0，除已合并的 PR #43 缓存键子任务外，P1/P2 其他 PR 暂不提前集成。
- P0 状态仍 IN_PROGRESS；#45/#46/#47 未完成最新 head CI 和合并后验收前不得 PASS。

### 2026-12-07 CI 最新轮询（本轮末）

- main `9930a2b5de23adf95cadec0e58be6f4f54a2fab1`：Frontend run `47724208743` 两个 job success；另一个 push Frontend run `47724559335` QUEUED；Native run `47724208751` 的 Windows installer 与 Android ARM64 smoke 仍 IN_PROGRESS（Gradle 分发预热 / Tauri CLI 安装），signed release SKIPPED。main 合并后验收仍 IN_PROGRESS。
- PR #42 head `df5326270217c84f9eaa3860edf282f6d9b37beb`：Frontend run `47724399674` Unit/build 与 Browser E2E success；Native `47724399662` Windows / Android smoke IN_PROGRESS。
- PR #44 head `368b691734af68eb3f70bc77487f93da27243703`：Frontend run `47724404532` Browser E2E success、Unit/build QUEUED；Native `47724404574` Android smoke IN_PROGRESS、Windows QUEUED。
- PR #45 head `7922932fd54a8a2b45ddb6614c016ed771d2e3bc`：Frontend run `47724413104` Unit/build 与 Browser E2E success；Native `47724413119` Android smoke / Windows installer IN_PROGRESS。
- PR #46 head `62f7f7127d1a23df7dc102c496522d1124e4976d`：新增周期内 AND/OR 三值真值表、启用空规则拒绝和 `eq` epsilon 边界测试；Frontend run `47724766181` 与 Native run `47724766187` 均 QUEUED。
- PR #47 head `c7274eecbf587fb72f4bc1c210add620d377fd44`：Frontend run `47724577517` Unit/build IN_PROGRESS，Browser E2E QUEUED；Native run `47724577566` Android smoke IN_PROGRESS，Windows QUEUED。
- 以上 PR #42 / #44 / #45 / #46 / #47 均未合并；上述检查状态只对各自列出的确切 head SHA 有效。Android signed release 为 workflow 设计 SKIPPED。
- P0、P1、P2 阶段仍分别为 IN_PROGRESS；当前没有足够证据将任何阶段标记 PASS。

### 2026-12-07 #47 精度修正后的 head 与 CI

- PR #47 的 DIF / DEA / histogram 对齐断言已改为 12 位精度比较，避免用浮点二进制完全相等作为契约；日期、close、10 根长度及 non-provisional 仍严格比较。
- PR #47 最新 head：`4b193d3c13fd174d919cf12666a904c8f7f17a90`；base `9930a2b5de23adf95cadec0e58be6f4f54a2fab1`。旧 head `c7274eec...` 的 CI 不再作为当前 head 证据。
- 新 head 的 Frontend run `47724930843`、Native run `47724930819` 均 QUEUED。
- PR #46 最新 head 保持 `62f7f7127d1a23df7dc102c496522d1124e4976d`，覆盖周期内与周期间两层 AND/OR 三值真值表、空规则拒绝、全部 lag/cross 窗口及 eq epsilon 边界；run `47724766181` / `47724766187` 均 QUEUED。
- PR #44 新 head Frontend run `47724404532` 的 Unit/build 与 Browser E2E 均 success；Native `47724404574` 仍 IN_PROGRESS。
- PR #45 Frontend run `47724413104` 两项 job success；Native `47724413119` 两个必需 job仍 IN_PROGRESS。
- PR #42 Frontend run `47724399674` 两项 job success；Native `47724399662` Android build 与 Windows installer 仍 IN_PROGRESS。
- main `9930a2b5de23adf95cadec0e58be6f4f54a2fab1` Native run `47724208751` Windows installer 与 Android smoke 仍 IN_PROGRESS；Frontend run `47724208743` success，后续 push Frontend run `47724559335` QUEUED。

### 2026-12-07 P0 公式门槛与稳定门槛分离验证（PR #48）

- 新增 PR #48：<https://github.com/just2512/fund-boll-ledger/pull/48>；分支 `test/p0-stable-history-gates-20261207`；最新 head `21204b4bef6e888e9c9671030628d668ec4ab70c`；base `9930a2b5de23adf95cadec0e58be6f4f54a2fab1`；仅修改 `src/macd.test.ts`。
- 测试分别锁定 35 根 MACD 公式最低历史与产品稳定发布阈值：34 根 confirmed series 拒绝、35 根公式可计算且第 35 根首次 formulaReady；月线 99/100、周线 159/160、日线 159/160 分别验证不足一根拒绝、正好达到门槛可发布。
- 生成月初 / 周一 / 日线对齐日期，并将 quote context 放在最后已完成周期之后，避免将进行中周期排除行为混进历史根数边界测试。
- PR #48 Frontend run `47725330707` 与 Native run `47725330711` 查询时 QUEUED；Native signed release 按 workflow 设计 SKIPPED。未有该 head 的 CI PASS。
- 本轮最新 Native 轮询：合并后 main run `47724208751` Android ARM64 smoke job `146318587470` PASS，Windows job `146318587264` 正在 Test and build；#42 run `47724399662` Android/Windows 构建中；#44 run `47724404574` Android build 中、Windows Tauri CLI 安装中；#45 run `47724413119` Android build 中、Windows Tauri CLI 安装中；#46 Android job `146320335912` 仍在 Install pinned Tauri CLI。
- #46 Frontend run `47724766181` 两 job 均 QUEUED；#47 Frontend run `47724930843` 两 job 均 QUEUED。#47 Native run `47724930819` 尚 queued。以上均为 IN_PROGRESS / QUEUED，不可标 PASS。

### 2026-12-07 P0 指标 / 历史深度局部门槛及 P1 / P2 Native 进展

#### PR #45 最新 head 修正
- PR #45 已扩展为按周期分别计算自身的指标依赖与历史尾部深度，不再把所有周期的指标并集 / 最大 lagBars / 最大 cross window 施加到每个周期。
- 新增回归：月线 DIF 有效而周线 DEA 缺失时，周线仍为 null、月线仍能决定 OR；月线 lagBars=0 不能被周线 cross withinBars=5 的 6 根尾部要求阻塞。
- 最新 head `3e064e681c267928778e90e6ec53e70f277632dc`；Frontend run `47725588735` / Native run `47725588820` 均 QUEUED。此前 head 的PASS不能沿用。

#### PR #46 最新 head 修正
- 新增五种比较运算符的 epsilon 精确边界断言，以及 cross up/down 的 `±epsilon` 边界断言：恰好落在边界不算穿越，刚越界才算穿越。
- 最新 head `f2a53d99bc9450df2bb90a94fdb561c6ad9607d9`；Frontend run `47725886799` / Native run `47725886735` 均 QUEUED。旧 head CI 不再代表当前变更。

#### PR #48 最新 head 修正
- 除月/周/日产品稳定根数之外，新增 MACD 公式 35 根独立下限：34 根 confirmed history 不发布，35 根可计算且仅第 35 个历史点 formulaReady。
- 最新 head `21204b4bef6e888e9c9671030628d668ec4ab70c`；Frontend run `47725330707` / Native run `47725330711` 均 QUEUED。

#### PR #49：月线宽松 60 预设
- PR：<https://github.com/just2512/fund-boll-ledger/pull/49>；最新 head `9af53f2855d738bd636ed24a2b50dd4d3d143c12`；base `9930a2b5de23adf95cadec0e58be6f4f54a2fab1`。
- 修改：`src/etf-screener/presets.ts`、`src/etf-screener/presets.test.ts`、`src/etf-screener/ScannerPage.tsx`。
- 从 UI 内联配置抽取纯函数，生成 60/160/160 minBars 与原默认 DIF>0 规则；保留用户当前容差与周期间 AND/OR；每周期 rule 对象独立，避免共享引用导致跨周期编辑泄漏；测试验证配置有效且输入对象不变。
- Frontend run `47725820365` / Native run `47725820342` 均 QUEUED。

#### 最新 Native 状态（旧 head 未能替代新 head 的限制仍有效）
- PR #42 当前 head `df5326270217c84f9eaa3860edf282f6d9b37beb`：Frontend PASS；Native run `47724399662` Windows job `146319195068` 与 Android smoke job `146319194323` 均 success。P1 代码检查子任务具备当前 head CI 证据，但因 P0 先决阶段仍 IN_PROGRESS，PR 暂不合并。
- PR #44 head `368b691734af68eb3f70bc77487f93da27243703`：Frontend PASS；Native run `47724404574` Android smoke job `146319209577` success，Windows job `146319210487` 正在 Test and build。
- 合并后 main SHA `9930a2b5de23adf95cadec0e58be6f4f54a2fab1` Native run `47724208751` Android smoke job `146318587470` success，Windows installer job `146318587264` 正在 Test and build；Frontend run `47724208743` success，另一个 push Frontend run `47724559335` 尚有 Browser E2E queued。
- P0、P1、P2 当前仍 IN_PROGRESS；#42 虽 CI 完成，#44 仍未通过 Windows Native，#45/#46/#47/#48/#49 的最新 head CI 未全部通过。

### 2026-12-07 合并后 main 验收通过（PR #43）

- 已确认当前 main HEAD 仍为 `9930a2b5de23adf95cadec0e58be6f4f54a2fab1`。
- 对该 SHA 的 Frontend run `47724208743`：Unit tests / production build 与 Browser E2E 均 success。
- 对该 SHA 的 Native run `47724208751`：Windows desktop installer job `146318587264` success；Android ARM64 ephemeral-signed smoke job `146318587470` success；Android signed release job `146318588727` 按 workflow 设计 skipped。
- 因此 **该 main SHA 合并后 CI 验收 PASS**。这只证明 PR #43 合并后的当前 main，不代表 P0、P1 或 P2 阶段整体完成，也不覆盖其他未合并 PR。

### 2026-12-07 其余分支最新 CI 复核

- PR #42 head `df5326270217c84f9eaa3860edf282f6d9b37beb`：Frontend run `47724399674` 两项 job success；Native run `47724399662` Windows `146319195068` 与 Android ARM64 smoke `146319194323` 均 success。P1 适配器子任务的当前 head CI PASS，但 P0 仍未结项，故不合并。
- PR #44 head `368b691734af68eb3f70bc77487f93da27243703`：Frontend run `47724404532` 两项 job success；Native run `47724404574` Android smoke `146319209577` success，Windows `146319210487` 仍在 Test and build。P2 缓存 provenance 未通过全部当前 head 检查。
- PR #45 最新 head `3e064e681c267928778e90e6ec53e70f277632dc`：Frontend run `47725588735` 两项 QUEUED；Native run `47725588820` Android smoke `146322997454` 正在 Install Android SDK components，Windows `146322997821` QUEUED。
- PR #46 最新 head `f2a53d99bc9450df2bb90a94fdb561c6ad9607d9`：Frontend run `47725886799` 两项 QUEUED；Native run `47725886735` Windows / Android smoke QUEUED，signed release skipped。
- PR #47 head `4b193d3c13fd174d919cf12666a904c8f7f17a90`：Frontend run `47724930843` 两项 QUEUED；Native run `47724930819` Android smoke `146320868113` 正在 Install Linux build dependencies，Windows `146320868491` 正在 Install pinned Tauri CLI。
- PR #48 head `21204b4bef6e888e9c9671030628d668ec4ab70c`：Frontend run `47725330707` 两项 QUEUED；Native run `47725330711` Android smoke `146322183570` 正在 Install pinned Tauri CLI，Windows `146322183102` QUEUED。
- PR #49 head `9af53f2855d738bd636ed24a2b50dd4d3d143c12`：Frontend run `47725820365` 两项 QUEUED；Native run `47725820342` Windows / Android smoke QUEUED，signed release skipped。

### 2026-12-07 新 head CI 校正与 P1/P2 子任务状态

- main `9930a2b5de23adf95cadec0e58be6f4f54a2fab1` 的 Frontend run `47724208743` 与 Native run `47724208751` 所有必需 job 均 success；合并后验收维持 PASS。
- PR #42 当前 head `df5326270217c84f9eaa3860edf282f6d9b37beb`：Frontend `47724399674`、Native `47724399662` 的所有必需 job 均 success；signed release skipped。P1 适配器任务 CI PASS，但 P0 尚未通过，暂不合并。
- PR #44 当前 head `368b691734af68eb3f70bc77487f93da27243703`：Frontend `47724404532`、Native `47724404574` 的所有必需 job 均 success；signed release skipped。P2 provenance 子任务 CI PASS，但 P0/P1 尚未完成，暂不合并。
- PR #45 最新 head 因按周期隔离指标 / history depth 并修复 sourceMismatch 引用，已变更为 `6bf5704a902f60877e6f379daa1afe122cbda628`；新 Frontend `47726179418` / Native `47726179486` 均 QUEUED。不得沿用更早 head CI。
- PR #48 旧 head `21204b4bef6e888e9c9671030628d668ec4ab70c` 的 Android build 曾因测试 fixture 中非法 `source: 'fixture'` 触发 TS2322；该字段不是合法 `TechnicalQuoteSource`。新 head `e282ed29023ded5cef4054c13e4289b7a5b716f8` 已删除不必要 source 字段，并有新 Frontend `47726064841` / Native `47726064943` 两轮排队。旧 head 失败保留，不作为新 head 失败，也不作为新 head PASS。
- PR #46 head `f2a53d99bc9450df2bb90a94fdb561c6ad9607d9`：Frontend `47725886799` / Native `47725886735` QUEUED。
- PR #47 head `4b193d3c13fd174d919cf12666a904c8f7f17a90`：Frontend `47724930843` QUEUED；Native `47724930819` IN_PROGRESS。
- PR #49 head `9af53f2855d738bd636ed24a2b50dd4d3d143c12`：Frontend `47725820365` / Native `47725820342` QUEUED。
- P0 仍 IN_PROGRESS；PR #45/#46/#47/#48/#49 均未通过准确 head 的全部必需 CI。P1/P2 任务的当前 head CI虽已 PASS，仍按 P0→P1→P2 顺序暂缓集成。


## 2026-12-07：P0/P1/P2 并行集成批次（GitHub 复核）

### 本批次主线基线

- 集成前 main SHA：`9930a2b5de23adf95cadec0e58be6f4f54a2fab1`。
- 六个互不重叠文件所有权的 PR 已通过各自 PR Head 的 Frontend Checks 与 Native App Build，并已 Squash Merge。
- 当前 main SHA：`20a3e3184457e4425978f00d81978cff75cc9558`。
- 当前 main 的必需 push CI：Frontend Checks run `47730250202` 已 SUCCESS；Native App Build run `47730250195` 仍 IN_PROGRESS。Main 尚未达到完整 CI PASS。
- 当前 main 的 Live Technical Acceptance and Multi-ETF Calibration run `47730250134` 已 SUCCESS；覆盖该 workflow 实际执行的 510300 真实行情技术验收与多 ETF 校准。该结果不替代扫描器专属 `tolerance-sensitivity.live.test.ts` 的真实行情容差验收，也不证明全市场 ETF 覆盖。

### 已合并代码

| PR | 合并 SHA | 阶段/文件范围 | PR Head CI |
|---|---|---|---|
| #42 | `df24fc034d0d034bf455457cfa74aae86413a002` | P1 ETF 官方列表与 Eastmoney 对账适配；`official-eastmoney-adapter.ts` 及测试 | Frontend PASS；Native PASS |
| #44 | `02c3ea53b23e680bc7d942ec9c0d791da2908f8b` | P2 历史缓存身份、来源溯源、完整性校验；manifest 与批量缓存测试 | Frontend PASS；Native PASS |
| #46 | `1f67acddd283077c6656cdf5326ab37676a98ded` | P0 filter 边界矩阵与三值真值测试 | Frontend PASS；Native PASS |
| #48 | `dcf94a939681eaa79d7be4bc60f0dfe6f0b1af45` | P0 MACD 35 根公式门槛与日/周/月底层历史门槛测试 | Frontend PASS；Native PASS |
| #49 | `b1a615e44e493432aeb162979c96e51304328ba6` | P0 月线宽松 60 预设纯函数化及隔离测试 | Frontend PASS；Native PASS |
| #50 | `20a3e3184457e4425978f00d81978cff75cc9558` | P0 可信源端交易日、同源报价与确认收盘门禁；snapshot/scan-engine/macd 及测试 | Frontend PASS；Native PASS |

以上 PR Head 检查均覆盖其精确 head SHA。最终交付仍须以合并后 main SHA 的必需 CI 终态为准。

### 仍在进行 / 明确不合并

- PR #45：旧 base `9930a2b5...` 的分支已关闭（superseded），不合并旧 head。修正后的两文件变更已基于当前 main `20a3e318...` 重建为 PR #51，head `54539c4758ef2451cda45cf464138dfb246c08b1`，仅涉及 `etf-strategy-adapter.ts` 与对应测试。PR #51 Frontend Checks run `47730968675`、Native App Build run `47730968642` 均 IN_PROGRESS；待两项精确 head CI 终态后再合并。
- 旧 PR #27/#28/#29 仍基于旧 main SHA `4923f434ce6a701b3570615b0c2c357ee8269df5`，且分别存在与当前已合并实现的重复或文件重叠（dual-pool 调度、ScannerPage、批量 live 测试）。不直接合并；须以当前 main 重新拆分文件所有权并核对是否仍有独立增量。
- `pool-orchestrator.ts` / `pool-orchestrator.test.ts` 和 `history.ts` / `history.test.ts` 的 P2 双池全局限流与缓存键实现已在当前 main 存在。旧分支上相同内容不得重复合并或重复实现。

### 阶段状态与未验证项

- P0：继续 IN_PROGRESS。条件边界、公式历史门槛、预设和可信收盘门禁已合并；策略周期局部三值求值 PR #45 待 Native CI 后集成。扫描器专属真实 ETF 容差敏感性实测仍为 MISSING，不能由普通 CI 或 BOLL/MACD 校准 workflow 替代。
- P1：继续 IN_PROGRESS。官方 ETF 适配代码已合并，但交易所列表状态语义、Tauri 运行时接入、完整证券池真实覆盖仍未据此 PASS。
- P2：继续 IN_PROGRESS。缓存 manifest 溯源代码已合并；真实全市场批量、断点续跑与缓存持久化的端到端覆盖仍需独立证据。
- 股票复权 none/qfq/hfq、BaoStock 准入、Python sidecar 均保持 UNKNOWN / NOT_ENABLED；本批次没有启用股票指标 MATCH。
- 股票结果不写基金账本；未恢复定时扫描、后台轮询、飞书推送或市场扫描 Actions schedule。

### 下一批次执行

1. 等待 PR #45 最新 SHA 的 Frontend + Native CI 终态；通过后合并，并对新 main SHA 复核 CI。
2. 对当前 main 的 P0-P4 未完成项继续按独立文件所有权并行推进；不复活旧 PR 的重复调度器。
3. 真实行情容差敏感性由本地 Claude Code 执行，提交原始数据来源、标的、周期、交易日、有效历史根数及结果；在证据进入仓库前维持 MISSING。
4. 只有 ETF 原 P0-P4 达到手册验收标准后，才进入股票池扩展与股票复权准入。


## 2026-12-07 并行执行批次（main 基线 9e708519937e94d771f972f2fc39f4a4fe96df7b）

### 已合并与主线验收
- PR #51 `fix(etf-screener): preserve period-local tri-state composition on current main` 已于 2026-12-07 squash merge，合并 SHA：`9e708519937e94d771f972f2fc39f4a4fe96df7b`；PR Head `54539c4758ef2451cda45cf464138dfb246c08b1` 的 Frontend Checks（run `47730968675`）与 Native App Build（run `47730968642`）均 SUCCESS。
- 合并后 main SHA：`9e708519937e94d771f972f2fc39f4a4fe96df7b`。该 SHA 的 Frontend Checks（run `47732523383`）SUCCESS；Native App Build（run `47732523467`）截至本记录仍 IN_PROGRESS，不得记为 PASS。

### 本轮并行代码分支
- PR #52：`fix/p3-trading-calendar-input-guard-20261207`，Head `2617e4f3cc044de9579474258dd02c08299d5674`，基于上述最新 main；独占文件 `src/etf-screener/trading-calendar.ts`、`src/etf-screener/trading-calendar.test.ts`。修复 `previousNonTradingDay` 遇非法日期 / 非法 lookback 输入时可能在日期序列化阶段抛错的问题；新增非法日期、负数/小数 lookback 与 0 日边界测试。Frontend run `47732751261`、Native run `47732751213` 均 IN_PROGRESS。
- PR #53：`fix/p0-tolerance-relative-epsilon-20261207`，Head `eb67b940c112911b8cb603fd7c241f0cd32d375e`，基于上述最新 main；独占文件 `src/etf-screener/tolerance-sensitivity.live.test.ts`。修正跨越判定对前一根与当前 K 线分别使用各自价格缩放 epsilon；histogram 变化阈值采用相邻两根 epsilon 的较大值。Frontend run `47732768681`、Native run `47732768679` 均 IN_PROGRESS。此改动仅修正专项测量逻辑，不代表已取得真实行情容差敏感性结果，也不修改默认 tolerance。

### 未完成 / 不得提升状态
- P0 真实 ETF 容差敏感性：MISSING（必须由本地 Claude Code 执行真实行情抓取与专项测试，保留标的、数据源、复权口径、周期、有效历史根数和原始输出）。
- P1 官方 ETF 完整在市语义、全市场覆盖与 Tauri 运行时接入：IN_PROGRESS / UNKNOWN，不能用单次网页可达或单标的测试替代。
- P2 全市场批量、断点续跑与持久化端到端：IN_PROGRESS；股票复权 none/qfq/hfq 与 BaoStock 准入：UNKNOWN / NOT_ENABLED。
- 本批次未引入股票扫描启用、股票账本写入、定时扫描、后台轮询或飞书推送。
- 验收顺序：PR #52 / #53 各自 Head Frontend + Native 均 PASS 后分别合并；每次合并后重新读取 main SHA 并验收该 SHA 的 Frontend + Native。禁止把旧 SHA CI 复用到新 SHA。


### 2026-12-07 并行批次追加记录（状态复核）
- PR #52 最新 Head 已更新为 `3a4eda4101117d3f27a528d92c39b5ec4e3d89b4`（基线仍为 `9e708519937e94d771f972f2fc39f4a4fe96df7b`）。首轮 Frontend CI 发现 lookback=0 测试错误地把交易日预期为非交易日；已按“含当日”的函数契约修正为周六样本。修正后 Frontend Checks run `47732945886` SUCCESS；Native Build run `47732945845` IN_PROGRESS。首轮失败记录保留，不把旧 Head 失败覆盖为 PASS。
- PR #53 Head `eb67b940c112911b8cb603fd7c241f0cd32d375e` 的 Frontend Checks run `47732768681` SUCCESS；Native Build run `47732768679` IN_PROGRESS。该 PR 的 live 容差数据仍未执行，不能据代码修正宣称真实样本验收完成。
- 新增 PR #54：`fix/p2-history-adapter-input-contract-20261207`，最新 Head `0ee47296e2fe1b98826a4840674d6e8ceff479e8`，基线 `9e708519937e94d771f972f2fc39f4a4fe96df7b`；独占 `scripts/etf-screener/fetch-history.mjs` 与新增 `scripts/etf-screener/fetch-history.test.mjs`。增加 code / SH|SZ / minBars / maxBarsPerPage 参数门禁，阻止错误市场映射与空历史请求；Frontend run `47733205059` IN_PROGRESS。Native workflow 的路径过滤不覆盖纯 scripts 变更，因此本 PR 当前无 Native run；其变更通过 Frontend 的 Vitest/build 及其他适用检查验收。
- 合并后 main `9e708519937e94d771f972f2fc39f4a4fe96df7b` 的 Frontend run `47732523383` SUCCESS；Native run `47732523467` 仍 IN_PROGRESS。当前不得合并 #52/#53（Native 未终态），也不得宣布该 main SHA 全部验收通过。


### 2026-12-07 并行批次 CI 轮询续记
- PR #52 最新 Head `3a4eda4101117d3f27a528d92c39b5ec4e3d89b4`：Frontend Checks run `47732945886` 已 SUCCESS（Unit tests / production build 与 Browser E2E 均 SUCCESS）；Native Build run `47732945845` 仍 IN_PROGRESS。
- PR #53 Head `eb67b940c112911b8cb603fd7c241f0cd32d375e`：Frontend Checks run `47732768681` 已 SUCCESS（Unit tests / production build 与 Browser E2E 均 SUCCESS）；Native Build run `47732768679` 仍 IN_PROGRESS。
- PR #54 最新 Head `0ee47296e2fe1b98826a4840674d6e8ceff479e8`：Frontend run `47733205059` 的 Unit tests / production build 已 SUCCESS，Browser E2E 仍 IN_PROGRESS。Native Build 不适用：该 PR 只改 `scripts/etf-screener/**`，当前 `.github/workflows/native-build.yml` 的路径过滤不包含该目录；不把 N/A 记为 PASS。
- main SHA `9e708519937e94d771f972f2fc39f4a4fe96df7b`：Frontend SUCCESS；Native Build run `47732523467` 仍 IN_PROGRESS。main、#52、#53 的 Native workflow 当前均在 Tauri CLI 安装阶段，尚未进入最终构建步骤。
- 本轮仍不合并 #52/#53，等待 Native 终态；#54 等待 Frontend E2E 终态。真实 ETF 容差 live 测试未执行，状态保持 MISSING。


## 2026-12-07 并行执行批次续记（main 基线 a3ad6f015160cfe7b1852ca33007b375b2e34dde）

### 已合并代码与精确 SHA
- PR #52（P3 trading calendar input guard）已 squash merge，合并 SHA：`c009cfcd7cb0c79010013d84f9fe69eefa2dd40a`。PR Head `3a4eda4101117d3f27a528d92c39b5ec4e3d89b4` 的 Frontend run `47732945886`、Native run `47732945845` 均 SUCCESS。
- PR #53（P0 tolerance sensitivity measurement correction）已 squash merge，合并 SHA：`0c7cc5ec8233c22512c1921d04e653d9df04fb29`。PR Head `eb67b940c112911b8cb603fd7c241f0cd32d375e` 的 Frontend run `47732768681`、Native run `47732768679` 均 SUCCESS。真实行情容差敏感性仍 MISSING。
- PR #54（P2 history adapter input validation）已 squash merge，合并 SHA：`a3ad6f015160cfe7b1852ca33007b375b2e34dde`。PR Head `0ee47296e2fe1b98826a4840674d6e8ceff479e8` 的 Frontend run `47733205059` SUCCESS；Native workflow 不触发，因仅修改 `scripts/etf-screener/**`，不属于其 paths 过滤范围，记录为 N/A 而非 PASS。
- 当前 main SHA：`a3ad6f015160cfe7b1852ca33007b375b2e34dde`。Frontend push run `47734699366` SUCCESS。该 SHA 的变更相对前一 main 仅增加脚本目录内容，Native workflow 未触发；此前包含 #52/#53 源码变更的 main SHA `0c7cc5ec8233c22512c1921d04e653d9df04fb29` 的 Native run `47734683824` 截至本记录仍 IN_PROGRESS。不得将其写成当前 SHA 的 Native PASS。

### 新增并行代码分支（均以 main `a3ad6f015160cfe7b1852ca33007b375b2e34dde` 为基线，文件所有权互不重叠）
- PR #55：`fix/p1-official-universe-page-contract-20261207`。初始 Head `a8575e095f755183d206d7fa9abda88b2e979d93` 因新增日期校验中的模板字符串转义错误，Frontend run `47735557113` 的 Unit tests/build 与 Browser E2E 均失败；已修复并产生新 Head `ecfa937d25d499ba4b33c4e0da722ec99eef8656`。新 Head Frontend run `47735656270` 与 Native run `47735656314` 均 IN_PROGRESS，旧 Head 失败记录保留，不覆盖为 PASS。独占文件：`src/etf-screener/official-universe.ts`、`src/etf-screener/official-universe.test.ts`。代码增加 SSE/SZSE 上市日期真实日历校验，以及分页页号和返回行数边界校验。
- PR #56：`fix/p2-history-cache-key-enum-guard-20261207`，Head `7a028d9af45c27cf36adf561c09599fbd5d5cc53`。独占文件：`src/etf-screener/history.ts`、`src/etf-screener/history.test.ts`。运行时校验 assetType / exchange / adjustment / timeframe 枚举，防止非法维度污染缓存键。Frontend run `47735560411` 的 Unit tests/build SUCCESS，Browser E2E IN_PROGRESS；Native run `47735560495` IN_PROGRESS。尚未达到 PR Head 全部 CI PASS。

### 阶段状态与边界
- P0：IN_PROGRESS。容差测量逻辑修正已合并，但扫描器专属真实 ETF 容差敏感性数据仍 MISSING；不得将普通 CI 或其他校准 workflow 代替。
- P1：IN_PROGRESS。官方列表解析新增边界校验分支 #55 尚未通过最新 Head CI；官方全市场完整性、上市状态、Tauri 运行时接入仍未验收。
- P2：IN_PROGRESS。历史适配器输入门禁已合并；缓存键运行时枚举校验 #56 尚未完成 CI；全市场批量、断点续跑、持久化缓存端到端仍未验收。
- P3：#52 代码已合并，PR Head CI PASS；阶段整体仍须按手册核验交易日历数据来源和运行时集成，不能仅凭边界函数测试宣布 P3 PASS。
- 股票复权 none/qfq/hfq、BaoStock、Python sidecar 仍 UNKNOWN / NOT_ENABLED；股票池不得提前启用。股票结果不得写入基金账本。
- 未引入定时扫描、后台轮询、飞书推送或市场扫描 Actions schedule。
- 本地真实行情重抓、构建与专项实测由本地 Claude Code 执行；本轮未调用 Desktop Commander。


## 2026-12-07 PR #55 / #56 小批量集成与 main SHA 验收

### 当前基线与代码集成
- 开工时复核 main SHA：`a3ad6f015160cfe7b1852ca33007b375b2e34dde`。
- PR #55（P1 官方 ETF 列表分页 / 日期输入边界校验）最新 head `ecfa937d25d499ba4b33c4e0da722ec99eef8656`；Frontend run `47735656270` 的 Unit/build、Browser E2E 均 success；Native run `47735656314` 的 Windows installer、Android ARM64 smoke 均 success，signed release 按 workflow 设计 skipped。已 squash 合并，merge SHA `7a1e56adfd9fe736c7ece46b210b993352953e2c`。
- PR #56（P2 历史缓存键 assetType / exchange / adjustment / timeframe 运行时枚举校验）最新 head `7a028d9af45c27cf36adf561c09599fbd5d5cc53`；Frontend run `47735560411` 的 Unit/build、Browser E2E 均 success；Native run `47735560495` 的 Windows installer、Android ARM64 smoke 均 success，signed release 按 workflow 设计 skipped。已 squash 合并，merge SHA `1b7c84fd56443a9abe9b402ddab8d897cef579c0`。
- PR #55 与 #56 文件所有权不重叠，分别只修改官方证券池解析文件和历史缓存键文件；合并时采用逐个 squash，避免并行 merge 造成 main SHA 竞争。
- 当前 main 经 compare(main, main) 复核为 `1b7c84fd56443a9abe9b402ddab8d897cef579c0`，与 PR #56 merge SHA 一致。

### 合并后 CI 状态（严格按准确 SHA）
- PR #55 merge SHA `7a1e56adfd9fe736c7ece46b210b993352953e2c`：push Frontend run `47737396371` 的 Unit/build success，Browser E2E 查询时 IN_PROGRESS；Native run `47737396417` 的 Windows / Android ARM64 smoke 查询时 IN_PROGRESS。该 SHA 的 main 验收未 PASS。
- 最新 main SHA `1b7c84fd56443a9abe9b402ddab8d897cef579c0`：本轮 push 事件 workflow runs 查询为空，combined status checks 亦为空。故最新 main SHA 的合并后 CI 状态为 MISSING（尚无可用的准确 SHA push CI 证据），不得沿用 PR head CI 或 PR #55 merge SHA 的结果标记 PASS。
- PR head CI success 只证明各自 PR head；不能替代最新 main SHA 验收。

### P0 容差实测补充（用户提供的本地执行记录）
- 用户报告在本地 Windows 执行 `ETF_TOLERANCE_LIVE=1 npx vitest run ...tolerance-sensitivity.live.test.ts`，结果 1 passed；东方财富 push2his、adjustment=none、tolerance-v1 默认候选 `1e-4`，比较 EPS `[5e-5, 1e-4, 2e-4, 5e-4]`。
- 报告覆盖 5 ETF × 日 / 周 / 月共 15 组；每组具备足够有效历史。用户给出的原始报告路径为本机 `C:\\Users\\Jerry\\.claude\\jobs\\e17c4833\\tmp\\tolerance-report.txt`，本轮未直接读取该本地文件，故在仓库侧记为用户提供的专项结果，不冒充可复核的仓库附件。
- 用户报告的 510300 日线示例显示 EPS 从 `1e-4` 放大到 `2e-4` 时 cross 事件计数显著下降，放大到 `5e-4` 时下降更明显；其他 ETF / 周月样本据报告同向。该证据支持“默认值处于分类敏感区”的判断，但不证明哪个候选 EPS 最优。
- 不修改默认 tolerance `1e-4`，不升级 tolerance version。P0 仍 IN_PROGRESS，需结合敏感性边界、误报 / 漏报语义和策略用途作出明确决策；股票 none/qfq/hfq 真实样本与股票策略准入仍 UNKNOWN。

### 阶段状态与边界
- P0：IN_PROGRESS；ETF 容差敏感性实测已由用户报告完成，但默认值决策未完成，股票复权仍 UNKNOWN。
- P1：IN_PROGRESS；#55 仅完成官方列表解析的日期 / 分页输入边界防护，不等于官方证券池在市状态、Tauri 运行时接入或全量覆盖 PASS。
- P2：IN_PROGRESS；#56 仅完成缓存键枚举维度运行时校验，不等于持久化 provenance、增量更新、缓存新鲜度或全市场历史数据验收 PASS。
- 不启用 BaoStock，不启用股票扫描或股票账本写入；ETF 仍保持 `fqt=0`。不恢复定时扫描、后台轮询、飞书推送或常驻服务。
- 本轮未调用 Desktop Commander / Remote MCP；本地真实数据重抓、本地构建和专项 live 测试继续由本地 Claude Code 执行。


### 2026-12-07 CI 轮询状态更正（追加记录）
- 上一节记录 main SHA `1b7c84fd56443a9abe9b402ddab8d897cef579c0` 的 push runs 查询为空，是该次查询时的瞬时结果；随后重新查询已返回 Frontend run `47737410917` 与 Native run `47737410869`。以本条更正为准，最新 main CI 为 IN_PROGRESS，不是 MISSING。
- main Frontend run `47737410917`：Unit tests / production build success；Browser E2E IN_PROGRESS。
- main Native run `47737410869`：Windows installer、Android ARM64 smoke IN_PROGRESS；Android signed release skipped。
- PR #55 merge SHA `7a1e56adfd9fe736c7ece46b210b993352953e2c`：Frontend run `47737396371` Unit/build success、Browser E2E IN_PROGRESS；Native run `47737396417` Windows / Android smoke IN_PROGRESS，signed release skipped。
- 最新 main `1b7c84fd56443a9abe9b402ddab8d897cef579c0` 的合并后 CI 尚未终态，不得标 PASS。后续只按 run/job 终态更新。


## 2026-12-07 并行推进续批（基线 main 1b7c84fd）

### 主线 CI 终态复核
- 当前 main SHA：`1b7c84fd56443a9abe9b402ddab8d897cef579c0`。
- Frontend push run `47737410917`：Unit tests / production build SUCCESS；Browser E2E SUCCESS。
- Native push run `47737410869`：Windows installer SUCCESS；Android ARM64 smoke SUCCESS；Android signed release SKIPPED（workflow 条件设计）。
- 因此该 main SHA 的全部适用检查已终态通过；signed release 的 SKIPPED 不作为失败，也不伪记为 PASS job。

### 两条独立代码分支（同一 main 基线、文件所有权不重叠）
- PR #59（P1 官方名单与 Eastmoney 对账适配）：分支 `feat/p1-official-eastmoney-adapter-main-20261207`，head `9c9d7138d65e217229d9b8e4e2b00f5531542b09`，base SHA `1b7c84fd56443a9abe9b402ddab8d897cef579c0`。仅修改 `official-eastmoney-reconciliation.ts` 与对应测试；增加规范化官方名单到现有对账契约的适配，按 SSE/SZSE 隔离，显式要求两侧 snapshotDate，listingStatus 继续 unknown，不推断退市。Frontend run `47739431197` 已启动：Browser E2E 查询时 IN_PROGRESS，Unit/build QUEUED；等待该 head 的适用 CI 终态。
- PR #60（P2 历史缓存 provenance manifest）：分支 `feat/p2-history-cache-provenance-main-20261207`，head `1143b8d1a498b4aa049aa024433d4f7b8c21f86d`，base SHA 同上。仅修改 `history.ts` 与对应测试；新增缓存记录身份字段校验（assetType/code/exchange/provider/adjustment/timeframe/schemaVersion/parserVersion）、fetchedAt、barCount、日期边界、严格升序、正收盘价与完整 cacheKey 校验；旧缓存缺少身份元数据时拒绝复用。Frontend run `47739435735`、Native run `47739435790` 查询时均 IN_PROGRESS / QUEUED；等待该 head 的适用 CI 终态。
- 两个 PR 文件所有权互不重叠，均直接基于当前 main 新建分支；不依赖旧分支 SHA。旧 PR #57/#58 因使用落后基线已关闭，由 #59/#60 替代。

### 阶段状态与限制
- P0：IN_PROGRESS。用户提供的 15 组容差敏感性实测仍不足以决定 EPS 最优值；默认 tolerance 维持 `1e-4`，不升级版本。不得用分类计数变化替代误报/漏报标准。
- P1：IN_PROGRESS。#59 仅完成适配层与单测，尚未接入 Tauri 官方名单运行时；官方 listingStatus 仍 unknown，完整在市语义与全市场覆盖未验收。
- P2：IN_PROGRESS。#60 仅完成可复用的 manifest contract 与校验测试，尚未接入持久化缓存读取 / 写入生产调用链；全市场批量、断点续跑、缓存新鲜度仍未验收。
- 股票复权 none/qfq/hfq 与 BaoStock 准入保持 UNKNOWN / NOT_ENABLED；不启用股票扫描或股票基金账本写入。ETF 继续使用不复权口径。未引入定时扫描、后台轮询、飞书推送或市场扫描 Actions schedule。
- 本轮未调用 Desktop Commander / Remote MCP；真实行情重抓、本地构建和 live 专项测试由本地 Claude Code 执行。


### 2026-12-07 PR #59 / #60 CI 轮询与修复续记
- PR #59 Head `9c9d7138d65e217229d9b8e4e2b00f5531542b09`：Frontend run `47739431197` Unit/build 已 SUCCESS，Browser E2E 查询时 IN_PROGRESS；Native run `47739431183` Windows installer 与 Android ARM64 smoke 查询时 IN_PROGRESS，signed release SKIPPED。尚未达到终态验收。
- PR #60 初始 Head `1143b8d1a498b4aa049aa024433d4f7b8c21f86d`：Frontend run `47739435735` 的 Unit tests 失败；日志定位为新 manifest 校验正则误写成双反斜杠，导致合法六位证券代码无法匹配，11 项新测试失败。该失败已保留，不覆盖为 PASS。
- 已在 PR #60 分支修复正则，产生新 Head `a5b4b29d1d5940bc96d3ea7402d321893d375a63`。该准确 Head 的新 Frontend run `47739565813` 与 Native run `47739565778` 已排队；旧 Head 的失败 CI 不覆盖新 Head，新 Head 尚无 PASS 结论。
- PR #59/#60 的 base 均为 main `1b7c84fd56443a9abe9b402ddab8d897cef579c0`，compare 显示均 ahead 2 / behind 0，文件差异分别限定在 P1 reconciliation 两文件与 P2 history 两文件，互不重叠。
- 继续禁止合并，直到各自最新 head 的适用 PR CI 终态通过；合并后必须重新读取 main SHA 并验证该 SHA 的 push CI。


### 2026-12-07 最新 Head 修正与主线 E2E 重跑
- PR #60 第二次失败已定位为测试断言先触发 barCount 长度门禁，未真正进入 malformed-date 分支；已将异常样本的 barCount / firstBarDate / lastBarDate 调整为一致，使测试实际覆盖日期校验。最新 head：`dcd1a75ee683d8f304bb2dd6d6603c5fb6f5eb5b`。该 head 的 Frontend run `47739723680`、Native run `47739723690` 均 QUEUED，等待执行；此前两个 head 的失败不覆盖此新 head。
- PR #59 head `9c9d7138d65e217229d9b8e4e2b00f5531542b09` 的 Frontend run `47739431197` 已整体 SUCCESS（Unit/build 与 Browser E2E）；Native run `47739431183` 的 Windows installer 与 Android ARM64 smoke 查询时仍 IN_PROGRESS，signed release SKIPPED。
- main SHA `1b7c84fd56443a9abe9b402ddab8d897cef579c0` 后续出现 Frontend run `47739132862` 的 Browser E2E 单测失败（53 项中 52 passed，失败为“空状态引导创建第一只基金”超时；Unit/build SUCCESS）。同 SHA 另一 Frontend run `47739128553` 与原 run `47737410917` 均 SUCCESS，Native run `47737410869` SUCCESS。已对失败 run `47739132862` 发起仅重跑失败 job；当前重跑仍 IN_PROGRESS，故 main 最终状态暂记 IN_PROGRESS，待重跑终态后再确认。
- PR #59/#60 继续保持不合并，直到最新 head 的适用 CI 全部终态通过；main 的重跑也不得与 PR Head CI 混为一谈。


## 2026-12-07 并行集成续批（main 基线 1b7c84fd → 4c3a39f9）

### PR #59 / #60 小批量合并
- PR #59（P1 官方名单与 Eastmoney 字段对账适配）Head `9c9d7138d65e217229d9b8e4e2b00f5531542b09`：Frontend run `47739431197` SUCCESS；Native run `47739431183` Windows installer SUCCESS、Android ARM64 smoke SUCCESS，signed release SKIPPED（workflow 条件设计）。已 squash merge，merge SHA：`999cfb7f3b60091db9ea65a91d7cf641eca22f52`。
- PR #60（P2 历史缓存 provenance manifest 校验契约）最新 Head `dcd1a75ee683d8f304bb2dd6d6603c5fb6f5eb5b`：Frontend run `47739723680` Unit/build SUCCESS、Browser E2E SUCCESS；Native run `47739723690` Windows installer SUCCESS、Android ARM64 smoke SUCCESS，signed release SKIPPED。已 squash merge，merge SHA：`4c3a39f9bbf342909401b75a760afdfdd19198ff`。
- 两次均逐个合并；当前 main SHA 经 compare(main, merge SHA) 核对为 `4c3a39f9bbf342909401b75a760afdfdd19198ff`。
- PR #60 只落地 manifest contract 与单元校验，尚未接入生产持久化缓存读写链路；P2 不因此 PASS。

### 合并后 main CI（准确 SHA）
- main SHA `4c3a39f9bbf342909401b75a760afdfdd19198ff` 的 Frontend runs `47741768448` / `47741794672`：Unit tests / production build SUCCESS；Browser E2E 查询时 IN_PROGRESS。
- 同 SHA Native run `47741768503`：Windows installer 与 Android ARM64 smoke 查询时 IN_PROGRESS；signed release SKIPPED。
- 合并后 main CI 尚未全部终态，不能标记 PASS。早前 main SHA `1b7c84fd...` 的 Browser E2E 重跑 run `47739132862` 已 SUCCESS，但不替代当前 main SHA 的 push CI。

### 新一轮并行代码分支（基线均为最新 main 4c3a39f9）
- PR #61（P1 Eastmoney universe → official reconciliation bridge）：分支 `feat/p1-eastmoney-reconciliation-bridge-main-20261207`。独占 `src/etf-screener/eastmoney-reconciliation-adapter.ts` 与对应测试。将 clist 的 SH/SZ 映射为 SSE/SZSE；来源快照日期必须显式传入，不能用客户端 fetchedAt 代替；校验代码、名称、重复项和日期。初始 Head `e30b3bd426ee1d1a22d85fa614f283399e6d8aed` 的 Frontend run `47741830433` 失败：build 报 exchange 推导类型被拓宽为 string，E2E 随 build 失败。已修正并产生最新 Head `300137212176b0e8939af14eb952edf9292b0fbf`；该 Head 尚无可确认的适用 CI 终态，旧 Head 失败记录保留，不覆盖为 PASS。PR: https://github.com/just2512/fund-boll-ledger/pull/61
- PR #62（P3 导出周期键日期验证）：分支 `fix/p3-period-key-date-validation-main-20261207`。独占 `src/etf-screener/aggregate.ts` 与对应测试。导出的 weekKey / monthKey 直接调用时也校验严格日历日期；增加无效日期与闰日测试，不改聚合算法。Head `843ced88eef96e56742f91bd4a881db385b50439`；截至本记录尚无可确认的 CI run。PR: https://github.com/just2512/fund-boll-ledger/pull/62
- #61 与 #62 分别拥有不同源文件，均直接基于 main `4c3a39f9...` 创建；两个分支不共享修改文件，可并行验收。

### 阶段状态与边界
- P0：IN_PROGRESS；真实 ETF 容差敏感性数据不足以决定最优 EPS，默认 `1e-4` 保持不变，不升级 tolerance version。
- P1：IN_PROGRESS；#59 已合并适配基础对账逻辑，#61 只补 Eastmoney clist 到对账模型的桥接；官方列表运行时接入、全量覆盖与 listingStatus 语义仍未验收。
- P2：IN_PROGRESS；#60 manifest contract 已合并，但生产持久化缓存读写接入、缓存刷新与全市场历史验收仍未完成。
- P3：IN_PROGRESS；#62 日期校验修复等待 CI；交易日历来源、真实行情逐根验证与运行时集成仍需按手册验收。
- 股票复权 none/qfq/hfq、BaoStock、Python sidecar、股票池启用与股票账本写入继续 UNKNOWN / NOT_ENABLED；股票不得进入基金账本。
- 未恢复定时扫描、后台轮询、飞书推送或市场扫描 Actions schedule。
- 本轮未调用 Desktop Commander / Remote MCP；真实行情重抓、本地构建和专项 live 测试由本地 Claude Code 执行。


### 2026-12-07 新分支 CI 轮询与 Head 修正（追加）
- PR #61 初始 Head `e30b3bd426ee1d1a22d85fa614f283399e6d8aed` 的 Frontend run `47741830433`：Unit/build FAIL，TypeScript 报 Eastmoney exchange 映射结果被推导为 `string`；Browser E2E 因 webServer build exit 2 失败。失败记录保留。
- PR #61 已显式将映射结果标注为 `EastmoneyReconciliationRow['exchange']`，最新 Head 更新为 `300137212176b0e8939af14eb952edf9292b0fbf`。该 Head push Frontend run `47741946129` 的 Unit/build SUCCESS，Browser E2E QUEUED；PR Frontend run `47741951271` Unit/build IN_PROGRESS、Browser E2E QUEUED；Native run `47741951311` Windows / Android smoke IN_PROGRESS，signed release SKIPPED。最新 Head 仍未达到全部适用 CI PASS。
- PR #62 Head `843ced88eef96e56742f91bd4a881db385b50439`：Frontend run `47741879641` Unit/build SUCCESS、Browser E2E IN_PROGRESS；Native run `47741879668` Windows / Android smoke IN_PROGRESS，signed release SKIPPED。仍等待终态。
- main SHA `4c3a39f9bbf342909401b75a760afdfdd19198ff`：Frontend run `47741794672` Unit/build 与 Browser E2E 均 SUCCESS；另一个同 SHA Frontend run `47741768448` Browser E2E 仍 IN_PROGRESS。Native run `47741768503` Windows / Android smoke 仍 IN_PROGRESS，signed release SKIPPED。故当前 main 合并后验收尚未全部终态。
- 不因同 SHA 的单次 E2E SUCCESS 忽略仍在运行的适用检查；不因最新 Head 的 Unit/build SUCCESS 将 PR #61 标为 PASS。


## 2026-12-07 并行续批：P3 合并、P2 双分支落地与 CI 复核

### 最新主线与已合并变更
- 以 main `4c3a39f9bbf342909401b75a760afdfdd19198ff` 为基线的 PR #62（P3 weekKey/monthKey 严格日历日期验证）已 squash merge，merge SHA `b688ab195e2093b0db830b62de9fe443a3331d0d`。PR Head `843ced88eef96e56742f91bd4a881db385b50439` 的 Frontend run `47741879641`（Unit/build、Browser E2E）SUCCESS；Native run `47741879668`（Windows installer、Android ARM64 smoke）SUCCESS；signed release SKIPPED（条件工作流）。
- 合并后 main SHA `b688ab195e2093b0db830b62de9fe443a3331d0d` 的 Frontend push runs `47743682358`、`47743769507`、`47743886451` 均为 Unit/build SUCCESS、Browser E2E IN_PROGRESS；Native run `47743682367` Windows installer 与 Android ARM64 smoke IN_PROGRESS，signed release SKIPPED。故该 main SHA 合并后 CI 尚未终态，不标 PASS。

### PR #61 最新 Head 与失败原因
- PR #61 Head `300137212176b0e8939af14eb952edf9292b0fbf`：Frontend run `47741951271` Unit/build、Browser E2E SUCCESS；push Frontend run `47741946129` 同样 SUCCESS；Windows installer SUCCESS。
- Native run `47741951311` 的 Android ARM64 smoke 首次失败，日志显示 Gradle 解析 Kotlin 2.0.21 依赖时 Maven Central 返回 HTTP 429 Too Many Requests；Rust/NDK 编译已完成，失败发生在 Gradle buildSrc 外部依赖解析阶段，不是本次 TypeScript 代码错误。已仅重跑失败 job；重跑后的 Android job `146381132232` 当前 IN_PROGRESS，Windows job SUCCESS，signed release SKIPPED。PR #61 暂不合并，等待 Android 重跑终态。

### 新增两条独立 P2 分支（均以 main `b688ab195e2093b0db830b62de9fe443a3331d0d` 为基线）
- PR #63：`feat/p2-persistent-history-cache-store-main-20261207`，Head `701c9cbbb390299e4d699744487137ebaac11a27`。独占 `src/etf-screener/history-cache-storage.ts` / 对应测试。新增独立 IndexedDB 数据库 `fund-boll-ledger-etf-history`，不升级、不打开账本数据库；缓存读写均校验 manifest，旧格式/身份不匹配不复用。Frontend push run `47743864601` IN_PROGRESS；Native run `47743932387` QUEUED（当前 Android setup 已启动）。PR: https://github.com/just2512/fund-boll-ledger/pull/63
- PR #64：`feat/p2-incremental-history-cache-update-main-20261207`，Head `0f142c5bb366186bb6b9966d44c6669f9d290651`。独占 `src/etf-screener/history-cache-update.ts` / 对应测试。仅在相同 identity 的缓存有效且增量页至少有一根相同重叠 K 线时合并；重叠收盘价变化、无重叠、无效输入或旧缓存不合格时要求整只重取。Frontend push run `47743916286` QUEUED；Native run 未发现，需继续核对工作流路径过滤与触发情况。PR: https://github.com/just2512/fund-boll-ledger/pull/64
- #63 与 #64 文件所有权完全不重叠，可并行验收；二者均为 P2 子能力，不代表生产扫描运行时已接线。

### 阶段状态和限制
- P0：IN_PROGRESS；ETF 容差决策与股票复权口径仍未完成，不修改默认 EPS `1e-4`。
- P1：IN_PROGRESS；PR #61 仅 bridge，官方名单运行时接入、全量覆盖和 listingStatus 仍未验收；等待 Native Android 重跑。
- P2：IN_PROGRESS；#63 增加持久化适配器、#64 增加增量更新策略，但二者尚未进入 Tauri 扫描器生产调用链；全市场历史覆盖、断点续跑、缓存刷新和 live 数据验收仍 MISSING。
- P3：IN_PROGRESS；#62 日期键输入验证已合并，但交易日历来源、真实行情逐根核验及运行时集成仍未验收。
- 股票复权、BaoStock、Python sidecar、股票池启用、股票账本写入保持 UNKNOWN / NOT_ENABLED；不启用定时扫描、后台轮询、飞书推送或市场扫描 Actions。
- 未调用 Desktop Commander / Remote MCP；本地真实行情重抓、本地构建和 live 专项测试由本地 Claude Code 执行。


### 2026-12-07 并行分支最新 Head / CI 更正
- PR #64 已补强增量更新约束：不仅要求存在任意重叠，还必须重叠到缓存最新一根 K 线；否则返回 `tail_overlap_missing` 并要求整只重取。最新 Head 为 `032dfff93a9580c48c02b9ba973b63cee7fa69f9`（生产 helper 提交 `a1da0108e3cb285e11f25193affd7c6c0599f730`，测试提交 `032dfff93a9580c48c02b9ba973b63cee7fa69f9`）。Frontend push run `47744037190` 当前 QUEUED；旧 Head `0f142c5bb366186bb6b9966d44c6669f9d290651` 的 CI 不覆盖新 Head。
- PR #63 Frontend push run `47743932411` QUEUED，Native run `47743932387` Windows installer / Android ARM64 smoke 均 IN_PROGRESS；signed release SKIPPED。Head 仍为 `701c9cbbb390299e4d699744487137ebaac11a27`。
- PR #64 当前仅能确认 Frontend push run `47744037190` QUEUED；截至本次查询没有该 Head 的 Native workflow run 记录，Native 适用性状态 MISSING，继续核对，不冒充 PASS。
- PR #61 重跑的 Android job `146381132232` 仍 IN_PROGRESS（Tauri CLI 安装阶段）；Windows installer SUCCESS，Frontend SUCCESS。最初 Android Gradle 失败原因是 Maven Central HTTP 429；重跑尚无终态。
- main SHA `b688ab195e2093b0db830b62de9fe443a3331d0d` 的 Frontend run `47743682358` 与 `47743769507` 的 Unit/build、Browser E2E 均 SUCCESS；run `47743886451` Unit/build SUCCESS、Browser E2E IN_PROGRESS。Native run `47743682367` Windows installer、Android ARM64 smoke IN_PROGRESS。main 合并后 CI 整体仍未终态。
- 当前三条代码 PR 均未合并；#63/#64 同基线、不同文件，可并行；PR #61 以 `4c3a39f9...` 为 base，因 #62 合并已落后 main 一个提交（仅 `aggregate.ts` 变更），合并前须复核 diff 与 mergeability。


## 2026-12-07 本轮续批（PR #61 / #63 / #65 合并，#64 / #66 并行验收）

### 当前主线
- 当前 main SHA：`6154dd945d6360b14c5c36ad2c51b9e6c3485e86`。
- PR #61 已合并，merge SHA `5b0a645bd0a900253428ecd6f4e4024ced0fc376`。新增 Eastmoney clist → reconciliation adapter 与测试；snapshotDate 必须显式来自调用方，不推断 listingStatus，不启用未验证自动回退。
- PR #63 已合并，merge SHA `971104ac131e2d5bf31f4f0d436c6f38034c0995`。新增独立 IndexedDB 历史缓存数据库与 repository，缓存读取/写入均校验完整 identity / manifest；不触碰基金账本数据库。
- PR #65 已合并，merge SHA `6154dd945d6360b14c5c36ad2c51b9e6c3485e86`。新增 Playwright 浏览器端真实 IndexedDB 集成测试：一个 repository 写入后，由新 driver/repository 实例读回；不同 adjustment identity 返回 cache miss。PR #65 Frontend PR run `47755656231` 的 Unit/build 与 Browser E2E 均 SUCCESS。
- 当前 main SHA `6154dd945d6360b14c5c36ad2c51b9e6c3485e86` 的 Frontend run `47755990417`：Browser E2E SUCCESS，Unit/build SUCCESS；Frontend 对当前 main SHA 验收 PASS，但 Native 检查尚未覆盖该 SHA。Native run `47755465479` 是前一 main SHA `971104ac131e2d5bf31f4f0d436c6f38034c0995` 的 Windows / Android smoke，仍 IN_PROGRESS；不得覆盖当前 main 最新 SHA 的验收缺口。

### P2 并行 PR
- PR #64：`https://github.com/just2512/fund-boll-ledger/pull/64`。当前分支 `feat/p2-incremental-history-cache-update-main-20261207`，Head `5c0c1d6296dfc7da56935234cf3fa931890bb8e2`，base SHA 已同步至 main `6154dd945d6360b14c5c36ad2c51b9e6c3485e86`。独占文件：`src/etf-screener/history-cache-update.ts`、`src/etf-screener/history-cache-update.test.ts`。增量页必须严格升序、身份匹配、重叠到缓存最新一根；重叠价格变化、断页、缺尾部重叠或非法数据均要求整只重取。早期 Head `032dfff...` / `27b60c...` 的断言失败均已修正，不能将旧 Head CI 复用到当前 SHA。当前 Head Frontend push run `47756324442` QUEUED；PR Frontend run `47756329717` QUEUED；PR Native run `47756329691` Android ARM64 smoke IN_PROGRESS、Windows QUEUED，signed release SKIPPED。
- PR #66：`https://github.com/just2512/fund-boll-ledger/pull/66`。当前分支 `fix/p2-indexeddb-blocked-open-cleanup-main-20261207`，Head `fa68826d115adbf7407dbdadc24865c771e4ab76`，base SHA 同步至 main `6154dd945d6360b14c5c36ad2c51b9e6c3485e86`。独占文件：`src/etf-screener/history-cache-storage.ts`、`src/etf-screener/history-cache-storage.test.ts`。修复 open request 已向调用方 reject（blocked）但后续才触发 success 时未关闭 DB connection 的资源泄漏；一次性 settle，迟到 success 立即 close。Head `325cec0...` 的 CI 曾因测试漏导入 `createIndexedDbHistoryCacheDriver` 失败，已补齐 import，并将分支同步到当前 main。最新 Head Frontend run `47756244431` Unit/build 与 Browser E2E QUEUED；Native run `47756244414` Windows / Android smoke QUEUED，signed release SKIPPED。尚未验收通过。
- #64 与 #66 分别拥有不同文件集合，可并行构建和验收；不能把一个 PR 的测试结果用于另一个 PR。

### 阶段状态与边界
- P0：IN_PROGRESS；真实 ETF 容差敏感性仍不足以调整默认值，EPS `1e-4` 保持不变。
- P1：IN_PROGRESS；#61 adapter 已合并，但官方名单的全量在市语义、来源快照、运行时调用链及全部差异解释仍未验收。
- P2：IN_PROGRESS；#63 IndexedDB repository 与 #65 真实 IndexedDB 浏览器测试已合并，#64 增量策略和 #66 lifecycle 修复仍待最新 Head CI。缓存模块仍未进入 Tauri 扫描器真实行情调用链；全市场历史深度、分页中断恢复、增量刷新、来源/复权一致性及真实数据 live 验收仍 MISSING。
- P3：IN_PROGRESS；#62 日期键验证已合并；交易日历权威数据源与剩余真实数据验收按实际证据跟踪，不将历史单项逐根对照误写为全部 P3 完成。
- 股票复权 none/qfq/hfq、BaoStock、Python sidecar、股票池启用及股票账本写入继续 UNKNOWN / NOT_ENABLED。
- 未增加定时扫描、后台轮询、飞书推送、市场扫描 Actions schedule 或常驻 Node/sidecar。
- 未使用 Desktop Commander / Remote MCP；本轮 GitHub Actions 和仓库操作只通过 GitHub 端完成。真实行情重抓、本地构建和 live 测试仍交由本地 Claude Code，不记为本轮已执行。



### 2026-12-07 P1 官方分页收集器与最新 CI 轮询

- PR #67：`https://github.com/just2512/fund-boll-ledger/pull/67`，分支 `feat/p1-official-universe-page-collector-main-20261207`，基于 main `6154dd945d6360b14c5c36ad2c51b9e6c3485e86`，Head `88a444c53e7f27fb04c9f77856f43bdc1acf85b7`。新增 `official-universe-page-collector.ts` 与对应测试。该 collector 对调用方提供的 SSE/SZSE 已解析分页执行同一 pageSize/pageCount/total/snapshotDate 校验、页序列校验、空页/超页检查、跨页代码去重和最终 total 对账；请求时间由调用方显式提供，不制造来源快照日期。它不包含 HTTP transport，不声称官方实时名单已经抓取。Frontend push run `47756736918` 与 PR run `47756761153` 均 QUEUED；尚未验收。
- PR #64 当前 Head `5c0c1d6296dfc7da56935234cf3fa931890bb8e2`，base `6154dd945d6360b14c5c36ad2c51b9e6c3485e86`；push Frontend run `47756324442`、PR Frontend run `47756329717` QUEUED；Native PR run `47756329691` Android smoke IN_PROGRESS、Windows QUEUED。旧 Head CI不替代新Head。
- PR #66 当前 Head `fa68826d115adbf7407dbdadc24865c771e4ab76`，base `6154dd945d6360b14c5c36ad2c51b9e6c3485e86`；push/PR Frontend run `47756244431` QUEUED；Native PR run `47756244414` Windows / Android smoke IN_PROGRESS。初始 Head `325cec...` 的测试漏导入问题已补齐并同步至当前 main；等待新 Head CI。
- main `6154dd945d6360b14c5c36ad2c51b9e6c3485e86` 的 Frontend run `47755990417` Browser E2E SUCCESS、Unit/build QUEUED。该 SHA 的变更只增加浏览器测试；Native build run `47755465479` 对前一 main `971104...` 仍 Windows IN_PROGRESS、Android smoke因 Maven Central HTTP 429 FAILED；失败日志确认是远端限流，不是源代码编译错误。当前 Native workflow 尚未结束，GitHub拒绝重跑失败job（run仍有其他job运行），待workflow终态后重试。
- 以上各PR均保持 OPEN，只有PR #61、#63、#65已合并；P1/P2总体均保持 IN_PROGRESS。#67 的纯分页聚合逻辑不等于实时源接入或真实官方池覆盖验收。
- 股票复权、BaoStock、股票池启用、股票账本写入仍 UNKNOWN / NOT_ENABLED；未增加定时扫描、推送或后台服务。



### 2026-12-07 最新状态更正
- main `6154dd945d6360b14c5c36ad2c51b9e6c3485e86` 的 Frontend run `47755990417` 两项（Unit/build、Browser E2E）均已终态 SUCCESS；Frontend 检查 PASS。Native workflow run `47755465479` 对前一源代码基线 `971104ac131e2d5bf31f4f0d436c6f38034c0995` 仍 Windows IN_PROGRESS、Android smoke 因 Maven Central HTTP 429 FAILED。该 e2e-only main 提交未触发 Native path-filter，故当前 main 全体 CI 仍 MISSING/IN_PROGRESS，不能写 PASS。
- PR #64、#66、#67 的最新 Head 分别为 `5c0c1d6296dfc7da56935234cf3fa931890bb8e2`、`fa68826d115adbf7407dbdadc24865c771e4ab76`、`88a444c53e7f27fb04c9f77856f43bdc1acf85b7`，均以 main `6154dd945d6360b14c5c36ad2c51b9e6c3485e86` 为基线且 mergeable=true。各自适用CI尚在 QUEUED/IN_PROGRESS；不合并。


### 2026-12-07 最新 CI 轮询续记
- PR #64 Head `5c0c1d6296dfc7da56935234cf3fa931890bb8e2`：Frontend PR run `47756329717` Unit/build SUCCESS、Browser E2E QUEUED；Native PR run `47756329691` Windows installer 与 Android ARM64 smoke IN_PROGRESS，signed release SKIPPED。
- PR #66 Head `fa68826d115adbf7407dbdadc24865c771e4ab76`：Frontend PR run `47756244431` Unit/build / Browser E2E QUEUED；Native PR run `47756244414` Windows / Android smoke IN_PROGRESS，signed release SKIPPED。
- PR #67 Head `88a444c53e7f27fb04c9f77856f43bdc1acf85b7`：Frontend PR run `47756761153` Unit/build / Browser E2E QUEUED；Native PR run `47756761107` Android ARM64 smoke IN_PROGRESS、Windows QUEUED，signed release SKIPPED。
- main 源代码基线 `971104ac131e2d5bf31f4f0d436c6f38034c0995` 的 Native run `47755465479` 已 Windows SUCCESS；Android job因 Maven Central HTTP 429 FAILED，已在 workflow 结束后成功提交重跑，重跑 job `146422610985` 当前 QUEUED。该重跑仍是前一个源代码 SHA，不覆盖后来仅改动 e2e 文件的 main SHA `6154dd945d6360b14c5c36ad2c51b9e6c3485e86`；当前 main Frontend已PASS，Native依赖PR源代码分支验收和后续合并后main验收。


### 2026-12-07 项目目标复核与范围收敛

#### 端到端目标复核（以当前 main 源码为准）
- **结论：ETF 扫描器尚未达到可交付的基本目标。** `src/etf-screener/ScannerPage.tsx` 的结果区仍要求用户手动加载由 `scripts/etf-screener` 生成的 JSON；页面没有发起市场扫描的手动刷新入口。`scripts/etf-screener/fetch-universe.mjs` / `fetch-history.mjs` 是 Node 开发脚本，不能视为 Tauri 应用内的生产扫描调用链。
- 当前 UI 仅为 ETF 筛选配置和结果展示；统一股票/ETF 多选入口、双池进度/失败隔离、手动刷新和统一 SecurityScanRow 尚未接入。股票池仍 UNKNOWN / NOT_ENABLED。
- P3 聚合与 MACD 快照纯逻辑、P4 条件编辑、ETF 分组和用户主动加入基金已有实现；它们只能处理已加载快照，不能替代端到端扫描。
- 官方 SSE/SZSE 列表解析器已存在，但官方接口自动获取和完整覆盖未实测成功。Eastmoney clist 的历史约 1430 只记录不能替代官方名单验收。
- P2 新增的持久化/增量缓存代码仍未接入 Tauri 扫描调用链。它们是基础设施，不是用户可见功能完成证据。

#### 工程收敛决定
- 不再新增独立缓存层、通用分页抽象、Provider 框架或额外边界测试，除非实际扫描主流程证明有必要。
- 先完成 ETF-only 的单次手动刷新闭环：取得当前 ETF 池 → 同源不复权日线分页 → 收盘日期确认 → 复用现有 aggregate/snapshot/scan-engine → 在现有 ScannerPage 显示结果 → 用户主动加入基金。
- 只保留支撑主流程的必要验证：行情解析/分页与重叠冲突、MACD/周月聚合、数据确认、关键缓存隔离、一个核心 UI E2E，以及 Windows/Android 冒烟。避免为内部 helper 的所有组合重复建立大规模验证矩阵。
- ETF 闭环端到端可用后，才扩展股票池。股票复权和 BaoStock 继续保持 UNKNOWN / NOT_ENABLED，不做预先实现。
- 不恢复定时扫描、后台轮询、飞书推送或任何未经批准的 sidecar。

#### 本轮 GitHub 落地和验收
- PR #64 已 squash 合并，merge/main SHA：`2e7678c873c0cb266d04d6d5210fa952ed457f87`。改动 `history-cache-update.ts` 与测试；PR Head Frontend run `47756329717`、Native run `47756329691` 均成功。该合并仅提供增量更新纯逻辑，仍不代表 P2 生产接入 PASS。
- PR #66 原 base 已因 #64 合并而落后，未强行合并。改动已移植到新分支并建立 PR #68，Head `1671d65ae5fe513216443a2832783192a085045a`，base `2e7678c873c0cb266d04d6d5210fa952ed457f87`；Frontend run `47759336445` 的 Unit/build SUCCESS、Browser E2E IN_PROGRESS；Native run `47759336459` Windows / Android smoke IN_PROGRESS。未终态，不合并。
- PR #67 官方分页通用收集器因其未接入生产调用链、增加抽象层且最新 Head 单测失败（错误的转义正则导致合法六位代码被拒绝），已关闭，不合并；不把此前早期提交的绿灯算作当前 PR 验收。
- 当前 main `2e7678c873c0cb266d04d6d5210fa952ed457f87`：Frontend run `47759093181` Unit/build 与 Browser E2E SUCCESS；Native run `47759093197` Windows / Android smoke IN_PROGRESS。Main 全部 CI 暂未 PASS。


### 2026-12-07 ETF 手动扫描闭环并行实现续记

#### 最新基线与上一批验收
- PR #68（IndexedDB blocked-open 迟到连接清理）Frontend run `47759336445` Unit/build、Browser E2E 均 SUCCESS；Native run `47759336459` Windows installer、Android ARM64 smoke 均 SUCCESS，signed release SKIPPED。已 squash 合并，merge commit / 当前 main 基线：`5c8bf2052cd43e9855f9c3534335310d4002a6e5`。
- 该 main SHA 的 Frontend run `47761354791` SUCCESS；Native run `47761354790` Windows / Android ARM64 smoke 仍 IN_PROGRESS，故 main 全部必需 CI 尚未 PASS。

#### 从同一 main SHA 启动的并行代码分支
- PR #69 `feat/etf-manual-scan-market-source-20261207`：新增 `src/etf-screener/eastmoney-scan-source.ts` 与测试。行情/历史均固定东方财富，历史 fqt=0，分页上限 2,500 根；校验证券代码、源端报价时间和历史 K 线，不允许跨源回退。首轮测试文件因换行转义导致单测编译失败，已修复。最新 Head：`fbc640266f794f7d304d89575ebb5344dfadfb09`；最新 Frontend run 尚待排队/执行。该代码尚未接入 App，也未做实时全市场行情验收。
- PR #70 `feat/etf-manual-scan-page-controls-20261207`：仅修改 `ScannerPage.tsx`，新增可选手动刷新回调、进度、AbortSignal 取消和成功后快照替换。首轮 E2E 因旧空状态文案被修改而失败；已恢复旧文案以保持兼容。最新 Head：`586e85448bccb6dac9b816ac158f5763605c1d62`；修复后 CI 待验。App 尚未传入回调，因此不能声明 UI 已接通真实行情。
- PR #71 `feat/etf-manual-scan-universe-source-20261207`：新增 `eastmoney-universe.ts` 与测试，把现有 Node ETF 列表分页逻辑移入运行时；检查分页总数稳定、代码唯一和交易所映射。分类、市场范围、上市日期和交易状态均保持 unknown。数据源明确为 Eastmoney clist，不冒称交易所官方名单。最新 Head：`9508deb52874821c2677d6ecd592c2b3466f771d`；CI 排队中。
- 三个分支均从 `5c8bf2052cd43e9855f9c3534335310d4002a6e5` 建立，文件所有权分别隔离；PR 均未合并。PR #69 首轮单测失败和 PR #70 首轮 E2E 失败均已定位并提交修复；不沿用修复前 CI 作为验收。

#### 当前阶段状态与未完成边界
- ETF 手动扫描闭环仍 IN_PROGRESS：行情源、ETF 池运行时模块和页面回调契约已分别开始落代码，但尚未由 App.tsx 接通，尚未实现一次手动点击触发全流程、逐只失败隔离和端到端真实行情验收。
- 后续集成顺序：先等待 PR #69/#70/#71 各自最新 Head CI；通过后按独立文件小批量合并，再以合并后的最新 main 建立 App glue 分支，将 universe → 顺序/限流扫描 → scan-engine → ScannerPage 回调接通。缓存只在该调用链证明需要时接入。
- 本轮没有使用 Desktop Commander / Remote MCP。真实行情重抓、本地构建及本地专项验收仍交由本地 Claude Code，不记为已完成。
- 股票池、股票复权、BaoStock、股票正常 MATCH、双池扫描和股票账本写入仍 UNKNOWN / NOT_ENABLED；未恢复定时扫描、后台轮询或飞书推送。


#### 2026-12-07 CI 复核补充
- PR #69 最新 Head 已推进至 `60d977cb55f483baa127c13f2491ac67bfb9be58`：修复测试换行语法，并将未经分类验证的 ETF `marketScope` / `instrumentStatus` 从推断值改为 `unknown`。最新 Frontend run `47762516263` QUEUED；更早 Head `3c29bb...` 的 Unit/build 因测试语法错误 FAIL，不能用于最新 Head 验收。
- PR #70 最新 Head `586e85448bccb6dac9b816ac158f5763605c1d62`：首轮 Browser E2E 因空状态提示文案改变而 FAIL，已恢复旧文案；修复后 Frontend run `47762234064` QUEUED。Unit/build 在修复前 Head 已 SUCCESS，但不替代最新 Head 的整体验收。
- PR #71 Head `9508deb52874821c2677d6ecd592c2b3466f771d`：Frontend run `47762150207` QUEUED。
- main `5c8bf2052cd43e9855f9c3534335310d4002a6e5` Frontend PASS；Native run `47761354790` Windows / Android smoke 仍 IN_PROGRESS。main 尚不能标记全体 CI PASS。


### 2026-12-07 14:42（UTC+8）并行批次 CI 复核与小批量集成

- 最新 main 已依次合并两个文件互不冲突的 PR：PR #70 squash merge SHA `8f85bf318746eba8bfbdd395a2214d5b4f84759e`，PR #71 squash merge SHA / 最新 main 基线 `9deb270ae3d1a9405d6a81425f648ec9378e146b`。#70 的页面回调/进度/取消 UI 与 #71 的 Eastmoney ETF 池运行时数据源已进入 main；两者 PR Head 的 Frontend Unit/build、Browser E2E、Native Windows/Android smoke 均 SUCCESS。合并后的 main CI 必须以各 merge SHA 的 push run 为准，当前 #70 merge run `47766144341` Native、`47766144572` Frontend；#71 merge run `47766155931` Frontend、`47766155948` Native，均 IN_PROGRESS，不能提前标记 main CI PASS。
- PR #69 日期正则缺陷已在原独立分支修复，新增提交 `e06a776fdbd9b5a4c5404859801e45c4c8c21b42`。根因是正则字面量写成双反斜杠，导致合法 YYYY-MM-DD 日期不匹配；修复仅将日期校验恢复为正确的 `\\d` 字符类，不放宽日期/价格断言。该 Head 的 Frontend run `47766054128` 和 Native run `47766054118` 当前 IN_PROGRESS，待终态复核。由于 main 已合并 #70/#71，PR #69 当前 mergeable=false / base 落后；需在 CI 通过后同步最新 main，再重新验收最新 Head，不能直接合并旧基线 PR。
- main 基线从 `5c8bf2052cd43e9855f9c3534335310d4002a6e5` 前进到 `9deb270ae3d1a9405d6a81425f648ec9378e146b`。旧 main 的 Frontend run `47761354791` 与 Native run `47761354790` 均已 SUCCESS；这不覆盖新 merge SHA 的 CI。
- 当前生产闭环仍未完成：App.tsx 尚未把 `fetchEastmoneyEtfUniverse`、`fetchEastmoneyEtfScanInput`、既有 `scan-engine.ts` 与 ScannerPage 的手动刷新回调接通；不能把 #70/#71 单独合并视为端到端 PASS。下一个代码批次仍是 App glue，并必须在 #69 同步 main 后以最新 main 建立独立分支；只做 ETF-only 手动刷新，不提前做股票入口、缓存框架或后台调度。
- 本轮没有使用 Desktop Commander / Remote MCP。真实行情重抓、本地构建和 live 验收仍由本地 Claude Code 执行；未把这些状态记为 PASS。P0 容差敏感性验证继续 IN_PROGRESS，EPS `1e-4` 不变；股票复权、BaoStock、股票池启用、股票 MATCH、双池运行和股票账本写入继续 UNKNOWN / NOT_ENABLED。


### 2026-12-07 14:55（UTC+8）并行批次复核

- 最新 main 基线：`9deb270ae3d1a9405d6a81425f648ec9378e146b`。PR #70（ScannerPage 手动刷新回调/进度/取消）与 PR #71（Eastmoney ETF 池运行时分页）已进入 main。该 SHA 的 Frontend run `47766155931` SUCCESS；Native run `47766155948` Windows / Android ARM64 smoke 仍 IN_PROGRESS，main 不标记全 CI PASS。
- PR #69 行情源分支最新提交 `c60c095a7febf44a12573472fa274dc475eb9c7b`。复核发现上一轮 CI 失败来自日期解析校验未覆盖非法日历日期；已补充严格日期有效性校验和对应回归用例，并修正校验函数接入点。最新 Frontend run `47766885016` SUCCESS；Native run `47766884997` Windows / Android ARM64 smoke IN_PROGRESS。分支相对 main 落后，尚未合并；不能用旧 Head 绿灯替代最新 main 的合并后验收。
- PR #72：`https://github.com/just2512/fund-boll-ledger/pull/72`，分支 `feat/etf-manual-scan-failure-visibility-20261207`，Head `832e2f8a0a48534cd3099b1af7a3992b84e36f35`。仅修改 `ScannerPage.tsx`，按证券代码/名称逐项显示 `issues` 原因，不再只显示失败计数。Frontend run `47767395635`、Native run `47767395036` 已触发，当前 QUEUED / IN_PROGRESS，待最新 Head 终态验收。
- ETF App glue 的实现草稿已在独立分支探索，但该分支基于旧 main，且依赖 PR #69 的行情模块，尚未建立可合并 PR；不得记为生产调用链完成。待 #69 合并后，以最新 main 重建 App glue 分支，接通 ETF 池 → 同源不复权历史 → 既有 scan-engine → ScannerPage 手动刷新回调。
- 第一阶段仍 IN_PROGRESS。缓存生产接入、增量/断点续跑、股票池与双池调度均不得提前宣称完成。P0 容差敏感性 IN_PROGRESS，EPS `1e-4` 不变；股票复权、BaoStock、股票 MATCH、股票账本写入保持 UNKNOWN / NOT_ENABLED。
- 本轮未使用 Desktop Commander / Remote MCP。真实行情重抓、本地构建与本地专项验收仍由本地 Claude Code 执行，未计为 PASS。


#### 2026-12-07 14:58（UTC+8）生产调用链代码分支启动

- PR #69 已关闭（未合并），原因是其行情源与测试已完整移植到以最新 main `9deb270ae3d1a9405d6a81425f648ec9378e146b` 为基线的 PR #73，避免同一文件重复合并。PR #69 的旧 Head CI 不再作为交付验收依据。
- PR #73：`https://github.com/just2512/fund-boll-ledger/pull/73`，分支 `feat/etf-manual-scan-app-glue-20261207`，Head `208b4d11f0ed99f2dd635cabadaf6ebbf43688e0`。改动包括 `src/etf-screener/eastmoney-scan-source.ts`、对应 parser tests、`src/etf-screener/scan-runner.ts`、`src/App.tsx`。App 已传入 ScannerPage 的 `onRefreshScan` 回调；runner 手动获取 ETF 池，逐只请求同源报价与 fqt=0 日线，复用既有 scan-engine 生成月/周/日 MACD 快照，单只失败保留代码、名称和原因，支持 AbortSignal 与进度回调。当前 PR Frontend run `47767826149`、Native run `47767826228` QUEUED；未验收、未合并。真实行情和打包应用本地验收仍 MISSING。
- PR #72：`https://github.com/just2512/fund-boll-ledger/pull/72`，Head `832e2f8a0a48534cd3099b1af7a3992b84e36f35`，只修改 `ScannerPage.tsx`，逐项显示 issues。Frontend run `47767395635` SUCCESS；Native run `47767395036` Windows / Android smoke IN_PROGRESS。PR 未合并。
- 当前 main 仍为 `9deb270ae3d1a9405d6a81425f648ec9378e146b`；Frontend run `47766155931` SUCCESS，Native run `47766155948` Windows / Android smoke IN_PROGRESS。另有该 SHA 的后续 Frontend run `47767714640` IN_PROGRESS；必须确认终态。main 全部 CI 不得标 PASS。
- #72 与 #73 分别独占 `ScannerPage.tsx` 与 `App.tsx` / runner 文件，允许并行验收；合并前检查 PR #73 对 #72 UI 文件无改动，避免文件所有权冲突。


#### PR #73 最新 Head 复核（14:59 UTC+8）

- PR #73 最新 Head 已推进到 `b56035a1a0c3058ae9cfbc591d4fb7451d9b630f`，新增 `src/etf-screener/scan-runner.test.ts`，只覆盖一个关键闭环风险：两只 ETF 分别失败时，代码/名称/各自原因仍进入快照，进度回调的 completed/total/failed 正确。避免再为内部 helper 扩展测试矩阵。
- PR #73 最新 Head Frontend run `47768034367`、Native run `47768034376` 均 QUEUED；此前 Head `208b4d...` 的 CI 不可替代最新 Head 验收。
- PR #73 当前改动文件：行情源与解析测试、扫描 runner 与单一失败隔离测试、`App.tsx`。App glue 尚未通过最新 Head CI，不合并、不宣称端到端 PASS。


### 2026-12-07 15:45（UTC+8）失败可见性合并与手动扫描运行时集成续记

- 当前 main 已从 `b449ca216f8d728bed42eafaad6dc027ca15f3a0` 前进至 `df1255774ec5f36e68c6904545818cca9cde43f4`。PR #72（逐只展示失败证券代码、名称和 issues 原因）已 squash 合并，合并 SHA 为 `df1255774ec5f36e68c6904545818cca9cde43f4`。PR #72 Head `832e2f8a0a48534cd3099b1af7a3992b84e36f35` 的 Frontend 与 Native Windows/Android CI 均 SUCCESS；合并后 main push Frontend run `47774082942`、Native run `47774082890` 均 IN_PROGRESS，main 尚未全 CI PASS。
- PR #73（旧 App glue 实现）已关闭、未合并。其最新 Head `b56035a1a0c3058ae9cfbc591d4fb7451d9b630f` 的 Unit/build SUCCESS、Native SUCCESS，但 Browser E2E 失败：`e2e/scanner-isolation.spec.ts` 仍断言旧空状态文案。该 Head 不能作为交付验收依据。
- PR #74 `work/w1-etf-manual-scan-runtime-20261207` 是当前 ETF 手动扫描集成分支。它接通 `App.tsx` → `runManualEtfScan` → ETF 池 → 同源报价及 fqt=0 日线 → 既有 `scan-engine` → `ScannerPage`；支持进度、取消、单证券失败隔离；增加 runner 单测和真实页面混合成功/失败 E2E，不做定时任务、缓存框架或自动账本写入。
- 为消除 #72 与 #74 同时修改 `ScannerPage.tsx` 的覆盖风险，已把 #72 合并后的失败标的展示改动同步进 #74 分支，并保留 #74 的新手动刷新空状态提示。该分支新 Head：`87aea92fb54678151f99dcb60b32a14aca5966c7`。PR #74 已更新 Task Card 并转为 Ready for review。
- PR #74 原 Head `038a44b957bc15f7f4827692c38b6836eab89d99` 的 Frontend run `47772301359` SUCCESS；Native run `47772301368` 当时 IN_PROGRESS。由于 #72 合并后又产生新 Head `87aea92...`，上述旧 Head CI 不得用于新 Head 验收。当前新 Head 的 PR workflow runs 尚未返回，记为 CI_PENDING / MISSING，不得记 PASS。
- PR #74 与新 main 的代码差异已包含 #72 的失败展示改动；相对 main 仍落后一个合并提交，需确认 PR 可合并性并在新 Head CI 通过后集成。若 CI 未触发，由本地 Claude Code 在该准确 Head 执行并推送触发最新 SHA 检查；不能以旧 run 替代。
- ETF 手动扫描第一阶段仍 IN_PROGRESS。真实 Eastmoney 行情重抓、Windows/Tauri 实机及打包应用验收仍 MISSING，交由本地 Claude Code；GitHub-hosted 构建不等于真实行情可用。
- 缓存生产接入、增量更新 / 断点续跑、股票入口和双池执行均不提前启动。先验收 ETF 手动扫描闭环，再按必要性进入稳定性阶段。股票复权、BaoStock、股票 MATCH、股票账本写入继续 UNKNOWN / NOT_ENABLED；EPS `1e-4` 不变，P0 容差敏感性实测不因本次合并而改变状态。


#### PR #74 新 Head 修正与 CI 轮询补充（2026-12-07 15:50 UTC+8）

- 在 #72 失败展示同步过程中复核发现 #74 的结果过滤默认值为 `match`，会在扫描后隐藏 `NO_MATCH / UNKNOWN` 行；这与“完整显示扫描结果和失败标的”不符。已将默认过滤改为 `all`，用户仍可主动切换单一状态过滤。
- 同时清理同步时产生的重复空状态三元表达式，保留“已接通回调时提示手动刷新；未接通时提示加载快照”的两种文案。
- PR #74 最新 Head 更新为 `32a5c269591bc62ca44def4fbb692c1e87229eae`。该 Head 的 Frontend run `47774392476` 与 Native run `47774392248` 均 IN_PROGRESS，必须等待准确 Head 终态；不能引用 #74 旧 Head 的 run。
- main 仍为 `df1255774ec5f36e68c6904545818cca9cde43f4`：Frontend push run `47774082942` SUCCESS；Native push run `47774082890` IN_PROGRESS。main 全部适用 CI 尚未 PASS。
- #74 与 main 的提交图仍显示落后一个 #72 合并提交；源码已手动携带 #72 的失败标的 UI，但 GitHub 当前报告 mergeable=false。CI 通过后仍须先解决分支同步 / 可合并性，再合并；不可强行把 false 当可合并。
- #74 当前新增的默认显示全部判定状态修复属于第一阶段结果可见性，不扩大扫描范围。缓存、增量续跑、股票入口、BaoStock 仍不启动。


### 2026-12-07 15:58（UTC+8）PR #74 E2E 断言修复与最新 Head 复验

- 当前 main SHA：`df1255774ec5f36e68c6904545818cca9cde43f4`。Frontend push run `47774082942` SUCCESS；Native push run `47774082890` 仍 IN_PROGRESS（Android ARM64 smoke SUCCESS，Windows installer 仍在构建，signed release SKIPPED）。main 全部适用 CI 尚未终态，不标 PASS。
- PR #74 分支 `work/w1-etf-manual-scan-runtime-20261207` 最新 Head：`3d157c593cd6c1dff0a3e912769e346812e1fa4d`。本轮修复 `e2e/scanner-manual-refresh.spec.ts` 的断言目标：生产页面将逐只失败原因渲染在独立的 accessible failure/issues region，而测试此前错误地在结果表格内查找该原因。现改为在名为“扫描失败和数据异常标的”的 region 中断言 HTTP 503 原因。未删除失败场景、未放宽业务断言。
- 前一 Head `32a5c269591bc62ca44def4fbb692c1e87229eae` 的 Frontend Unit/build SUCCESS、Browser E2E FAILED；其失败属于上述断言位置不匹配。前一 Head Native run `47774392248`：Android ARM64 smoke FAILED、Windows installer 当时 IN_PROGRESS；失败日志通过当前 GitHub 日志接口未能读取，原因尚 UNKNOWN，不能擅自归因网络或代码。
- 新 Head `3d157c5...` 已触发 Frontend run `47776124121` 与 Native run `47776124127`，均 IN_PROGRESS；只有准确 Head 终态才能决定是否合并。
- 当前 PR #74 仍 OPEN、mergeable=true。生产调用链实现范围不变：App 手动刷新 → ETF 池 → 东方财富同源报价 / fqt=0 日线 → 既有 scan-engine → 页面结果；单证券失败隔离、进度与取消；不定时、不推送、不自动写基金账本。
- 本轮未启动缓存扩展、股票入口、BaoStock 或股票复权实现。股票池、股票复权、BaoStock、股票正常 MATCH、双池运行及股票账本写入继续 UNKNOWN / NOT_ENABLED；本地真实行情和 Tauri 打包验收仍 MISSING。

#### 主线 CI 终态更正（2026-12-07 15:59 UTC+8）

- main SHA `df1255774ec5f36e68c6904545818cca9cde43f4` 的 Frontend run `47774082942`：Unit/build 与 Browser E2E 均 SUCCESS。
- 同一 main SHA 的 Native run `47774082890`：Windows installer SUCCESS、Android ARM64 ephemeral smoke SUCCESS，signed release SKIPPED（预期）。
- 因此该准确 main SHA 的所有适用 GitHub-hosted CI 已终态成功，可记录为 **CI PASS**。这只表示自动构建 / 自动化测试通过，不代表 ETF 真实行情或本地 Tauri 实机验收 PASS。
- PR #74 最新 Head `3d157c593cd6c1dff0a3e912769e346812e1fa4d` 的 Frontend run `47776124121`：Unit/build SUCCESS、Browser E2E IN_PROGRESS；Native run `47776124127`：Windows 与 Android smoke IN_PROGRESS。PR 仍不得合并，继续轮询准确 Head。

## 2026-12-07 最新执行记录（PR #74 合并及后续修正）

### 基线、PR 与云端验收

- 本轮开始时 main SHA：`df1255774ec5f36e68c6904545818cca9cde43f4`；PR #74 最新 Head：`3d157c593cd6c1dff0a3e912769e346812e1fa4d`。
- PR #74 已合并：`f05420a4e3f1143a082784e00280c07c560abcd0`；合并后 main 指向同一 SHA。
- PR #74 Head 的 Frontend Checks run `47776124121`：Unit tests / production build PASS，Browser E2E PASS。
- PR #74 Head 的 Native App Build run `47776124127`：Windows installer PASS，Android ARM64 ephemeral-signed smoke PASS；Android signed release SKIPPED（workflow 预期行为）。
- PR #74 变更：将 App 手动刷新回调连接到 ETF 扫描 runner；runner 获取 ETF 池、使用东方财富报价与 `fqt=0` 日线历史、复用既有 scan-engine，提供进度、取消和逐只失败保留；页面默认显示全部判定状态并展示失败原因。未增加定时任务、后台轮询、飞书推送、BaoStock、股票启用或自动账本写入。
- 合并后 main SHA `f05420a4e3f1143a082784e00280c07c560abcd0` 的 Frontend run `47778773294` 与 Native run `47778773359` 已触发，当前状态 QUEUED；尚不能记为 main CI PASS。

### 当前阶段判断与边界

- ETF 手动扫描生产调用链：代码已合并，PR Head 的前端、E2E、Windows 和 Android CI 均 PASS。
- ETF 第一阶段整体：仍为 IN_PROGRESS，不能宣称完整 PASS。真实东方财富全池抓取、Tauri WebView 网络行为、真实行情下的周期确认与 Windows 安装包运行验收仍需本地 Claude Code 执行，状态 MISSING。
- PR #74 的 E2E 使用受控网络响应验证混合成功 / HTTP 503 失败；它证明页面调用链和失败隔离，不等于真实行情验收。
- 本轮未启用缓存扩展、增量续跑扩展或股票扩展；这些任务继续冻结，直到 ETF 手动扫描闭环验收。
- 股票复权、BaoStock、双池同时运行及股票正常 MATCH 仍为 UNKNOWN / NOT_ENABLED；不得从 ETF CI 结果推导股票能力 PASS。
- 本轮发现并另开独立代码分支修复取消错误分类：用户主动取消曾被包装成“行情请求超时”。修复分支：`fix/etf-scan-cancel-reason-20261207`；待专项测试与 CI 验收后再决定是否合并。

### 本轮反思

- 当前主要缺口不是缺少新的框架，而是 ETF 扫描真实运行环境验收；停止为未来阶段预建基础设施。
- 验证只保留对闭环有直接证明力的单测、真实浏览器 E2E、CI 构建与本地 Tauri / 真实行情验收；不为纯函数重复构造庞大测试矩阵。
- 不能把 PR Head CI PASS 等同于合并后 main CI PASS；也不能把云端构建成功等同于本地真实行情成功。

### 2026-12-07 补充：取消语义修复 PR #76

- 复核 PR #74 合并后的 eastmoney-scan-source.ts 时发现：外部 AbortSignal 触发后，内部 AbortController 也会中止请求，但原 catch 分支统一报告为“行情请求超时”，把用户主动取消误报为超时。
- 已在独立分支 fix/etf-scan-cancel-reason-20261207 修正错误分类，并新增专项测试；PR #76 Head：b4a14f7f4f69a61508dcc9cc0dd9ad19cc416d77，状态 OPEN、mergeable=true。
- PR #76 Frontend run 47778953792、Native run 47778953978 均 IN_PROGRESS；尚未验收，不合并。
- main f05420a4e3f1143a082784e00280c07c560abcd0 的 Frontend run 47778773294、Native run 47778773359 均 IN_PROGRESS；必须等待合并后 main SHA 的两条 workflow 终态。
- 该修复不改变行情、策略、并发和缓存行为，仅修正取消原因；本地 Tauri / 真实行情验收仍 MISSING。


## 2026-12-07 并行执行记录（PR #76 集成与 PR #77 重基线）

### 当前 main 与 PR #76 验收

- PR #76（`fix(scanner): preserve manual scan cancellation reason`）已合并，合并 SHA：`d7cc8c0bd38f277bb49dc8516de72c68c507cb81`。
- PR #76 Head `b4a14f7f4f69a61508dcc9cc0dd9ad19cc416d77` 的 Frontend run `47778953792`：Unit tests / production build、Browser E2E 均 SUCCESS；Native run `47778953978`：Windows installer 与 Android ARM64 ephemeral smoke 均 SUCCESS；Android signed release 按 workflow 设计 SKIPPED。
- PR #76 仅区分外部 AbortSignal 用户取消和 Provider 内部请求超时；没有修改请求策略、并发、缓存或用户账本。
- 合并后 main SHA `d7cc8c0bd38f277bb49dc8516de72c68c507cb81` 的 Frontend run `47781598344` 与 Native run `47781598290` 已触发，当前为 IN_PROGRESS；必须等两条工作流终态后记录 main 验收。

### P6：ETF 用户主动加入基金 UI 去重修正（独立分支）

- PR #77：<https://github.com/just2512/fund-boll-ledger/pull/77>；分支 `fix/scanner-import-unknown-market-ui-20261207`。
- 初始提交 `90479f2c65bfb7acb9a7847ddec6a14450ceda92` 基于旧 main `f05420a4e3f1143a082784e00280c07c560abcd0`；PR #76 合并后，已将 PR #77 重基线到当前 main `d7cc8c0bd38f277bb49dc8516de72c68c507cb81`。
- 当前 Head：`d9451bcfe0e271b1a705a34e46416869b509b90c`；compare 为 ahead 1 / behind 0。
- 修改文件：`src/etf-screener/ScannerPage.tsx`、`src/etf-screener/import-plan.ts`、`src/etf-screener/import-plan.test.ts`。
- 修正：未知 / 未确认市场不得默认映射为沪市去重键；让同代码未知市场冲突继续进入 ImportPlan 的 `needConfirm` 分支，行级“加入”反馈需确认原因。没有更改 Fund / Trade / IndexedDB schema。
- 回归断言覆盖未知市场不生成 SH/SZ 已加入键、同代码冲突仍为 `needConfirm`。
- 新 Head 的 Frontend run `47781717400`、Native run `47781717380` 当前为 QUEUED；旧 Head `90479f2...` 的运行不作为当前验收证据。尚未本地执行测试，等待新 Head 云端 CI。

### 阶段边界与风险状态

- ETF 手动刷新生产调用链已进入 main；PR #76 的取消原因修正已进入 main；PR #77 的加入基金市场冲突 UI 修正待验收。
- ETF 第一阶段整体仍为 IN_PROGRESS：真实东方财富全池行情、Tauri WebView 网络行为、真实周期确认及 Windows 安装包本地运行仍为 MISSING，交由本地 Claude Code。
- P0～P4 不因单个 PR 合并而整体 PASS；缓存接入、增量续跑与股票扩展继续暂停，直到 ETF 第一阶段真实闭环验收。
- 股票复权与 BaoStock 准入保持 UNKNOWN / NOT_ENABLED；股票指标 MATCH、股票账本写入、定时扫描、后台轮询和飞书推送均未启用。
- 当前只保留与真实业务闭环直接相关的单测、Browser E2E、构建 CI 和本地真实行情 / Tauri 验收；不增加重复测试矩阵或无调用方基础设施。


### PR #77 / 合并后 main 的 CI 轮询更新

- PR #77 当前 Head `d9451bcfe0e271b1a705a34e46416869b509b90c`：Frontend run `47781717400` 的 Unit tests / production build 已 SUCCESS，Browser E2E 为 IN_PROGRESS；Native run `47781717380` 的 Windows installer 与 Android ARM64 smoke 为 IN_PROGRESS，signed release SKIPPED（预期）。
- 合并 PR #76 后 main SHA `d7cc8c0bd38f277bb49dc8516de72c68c507cb81`：Frontend run `47781598344` 的 Unit tests / production build 已 SUCCESS、Browser E2E 为 IN_PROGRESS；Native run `47781598290` 的 Windows installer 与 Android ARM64 smoke 为 IN_PROGRESS，signed release SKIPPED（预期）。
- 两个 SHA 的运行仍未全部终态，暂不将其写为整体 PASS，也不合并 PR #77。


### PR #77 / main CI 后续复核

- main `d7cc8c0bd38f277bb49dc8516de72c68c507cb81` 的 Frontend run `47781598344`：Unit tests / production build、Browser E2E 均 SUCCESS；Native run `47781598290` 的 Windows installer 与 Android ARM64 smoke 仍 IN_PROGRESS。
- PR #77 当前 Head `d9451bcfe0e271b1a705a34e46416869b509b90c` 的 Frontend run `47781717400`：Unit tests / production build SUCCESS，Browser E2E IN_PROGRESS；Native run `47781717380` 的 Windows installer、Android ARM64 smoke IN_PROGRESS。
- 因 PR #77 exact-head E2E / Native 尚未终态，且 main Native 尚未终态，保持 PR #77 OPEN，不合并。


### PR #77 Frontend exact-head 终态

- PR #77 Head `d9451bcfe0e271b1a705a34e46416869b509b90c` 的 Frontend run `47781717400`：Unit tests / production build SUCCESS，Browser E2E SUCCESS。
- Native run `47781717380`：Windows installer 与 Android ARM64 smoke 仍 IN_PROGRESS；签名 release SKIPPED（预期）。
- 合并后 main `d7cc8c0bd38f277bb49dc8516de72c68c507cb81` 的 Frontend run `47781598344`：Unit/build 与 Browser E2E SUCCESS；Native run `47781598290` 的 Windows / Android smoke 仍 IN_PROGRESS。


## 2026-12-07 PR #77 合并与 P2 双分支接入

### 最新 main 基线
- PR #77（ETF 加入基金时的未知市场去重误判）已通过 exact-head Frontend / Browser E2E / Windows / Android smoke，并合并；merge SHA / 当前 main 基线：`8caa99d60a9c29cbf38783b82c5a372a2bbe08a4`。
- 该 main SHA 的 Frontend runs `47784258527`、`47784669126`、`47784673572` 均 SUCCESS；Native run `47784258418` 的 Windows installer 和 Android ARM64 smoke 仍 IN_PROGRESS，不能写成 main 全部 CI PASS。

### P2 并行分支 A：生产扫描链缓存接入
- PR #78：<https://github.com/just2512/fund-boll-ledger/pull/78>；分支 `feat/p2-etf-runtime-cache-integration-20261207`。
- 当前 Head：`7595b33e2c5c8e11a8f6ca00b777956661b93522`；base `8caa99d60a9c29cbf38783b82c5a372a2bbe08a4`；文件所有权为行情源 / 行情源测试 / manual-scan runner / runner 测试。
- 将原本未接入生产链的独立 IndexedDB HistoryCacheRepository 和 `updateHistoryCacheRecord` 接入 `runManualEtfScan`；缓存键绑定 ETF / 证券代码 / 交易所 / Eastmoney / none / 日线 / schema / parser；命中时请求含 lastBarDate 的增量页，重叠变更或缺失时整只完整重取；缓存 I/O 故障降级为本轮完整 live scan；缓存数据独立于账本 DB。
- 旧 Head `73b1636744e3e5255aae65480b524adec0424c1a` 的 Frontend run `47785211069` 曾失败。日志确认原因是新文件中的正则双重转义导致代码、日期和报价时间解析失败，以及 full-history 测试参数缺少显式 undefined。没有隐藏该失败；已修正后更新至当前 Head。
- 当前 Head 的 Frontend run `47785602718`：Unit tests / production build SUCCESS，Browser E2E IN_PROGRESS；Native run `47785602593`：Windows / Android ARM64 smoke IN_PROGRESS，signed release SKIPPED（预期）。
- P2 整体仍 IN_PROGRESS；缓存跨进程断点续跑、真实全市场历史覆盖和 Tauri live 验收仍 MISSING。

### P2 并行分支 B：缓存进度显示
- PR #79：<https://github.com/just2512/fund-boll-ledger/pull/79>；分支 `feat/p2-scanner-cache-progress-ui-20261207`。
- Head：`94c430b51dcee06474236ddf9ab522025f431018`；base 与 PR #78 相同；仅拥有 `src/etf-screener/ScannerPage.tsx`，与 PR #78 的四个文件不重叠。
- 页面新增可选的 cacheHits / cacheMisses / cacheErrors 展示；旧 runner 未提供这些值时不改变既有进度展示。
- Frontend run `47785217129`：Unit/build、Browser E2E 均 SUCCESS；Native run `47785217077`：Windows / Android ARM64 smoke 仍 IN_PROGRESS，signed release SKIPPED（预期）。
- PR #78 / #79 均尚未合并；等待各自 exact-head 的必要 Native job 终态成功。不得从一个 PR 的通过结果推导另一个 PR 或 main 的验收。


### PR #78 / #79 exact-head 最新轮询

- PR #78 当前 Head `7595b33e2c5c8e11a8f6ca00b777956661b93522`：Frontend run `47785602718` 的 Unit/build、Browser E2E 均 SUCCESS；Native run `47785602593` 的 Windows installer 与 Android ARM64 smoke 仍 IN_PROGRESS；signed release SKIPPED（预期）。
- PR #79 UI 进度摘要修正后当前 Head 为 `5f3e8de9d84316c8c475d1b712e0fdf5eb788c4c`；Frontend run `47786363233` 的 Unit/build SUCCESS，Browser E2E IN_PROGRESS；Native run `47786363210` 的 Windows installer / Android ARM64 smoke IN_PROGRESS。
- PR #79 的当前 UI 版本在扫描时显示“扫描进度”，完成后保留“上次扫描”与缓存命中 / 未命中 / I/O 异常摘要；旧 Head `94c430b...` 的 CI 不覆盖新 Head。
- main `8caa99d60a9c29cbf38783b82c5a372a2bbe08a4`：Frontend SUCCESS；Native Android smoke SUCCESS，Windows installer 仍 IN_PROGRESS。
- PR #78 / #79 未合并；两条分支文件所有权不重叠，继续并行验收。P2 尚未 PASS，真实全市场与本地 Tauri 行情仍 MISSING。


### PR #78 / PR #79 前端终态与 main 合并后 Native 终态

- main `8caa99d60a9c29cbf38783b82c5a372a2bbe08a4` 的 Native run `47784258418` 已终态成功：Windows desktop installer SUCCESS、Android ARM64 ephemeral smoke SUCCESS、signed release SKIPPED（预期）。结合 Frontend runs `47784258527` / `47784669126` / `47784673572` 成功，当前该 main SHA 所需 Frontend + Native CI 均 PASS。
- PR #78 当前 Head `7595b33e2c5c8e11a8f6ca00b777956661b93522`：Frontend run `47785602718` 的 Unit/build、Browser E2E 均 SUCCESS；Native run `47785602593` 的 Windows / Android smoke 仍 IN_PROGRESS（Tauri CLI 安装阶段）。
- PR #79 当前 Head `5f3e8de9d84316c8c475d1b712e0fdf5eb788c4c`：Frontend run `47786363233` 的 Unit/build、Browser E2E 均 SUCCESS；Native run `47786363210` 的 Windows / Android smoke 仍 IN_PROGRESS（Tauri CLI 安装阶段）。
- PR #79 Head 的 UI 已修正为扫描完成后保留“上次扫描”统计；旧 Head CI 不用于当前 Head。
- PR #78 与 PR #79 compare 均相对当前 main ahead、behind 0，文件集合不重叠。两条 Native CI 均终态成功前不合并。
- P2 仍为 IN_PROGRESS：本次只把缓存/增量逻辑接入生产调用链并接入进度摘要；真实全池数据、Tauri WebView、跨进程断点续跑专项验证仍 MISSING。


## 2026-12-07 最新复核：缓存接入合并、UI 重基线与 P2 范围收敛

### 当前主线和 exact-SHA CI
- PR #78 已 squash 合并，当前 main SHA：`e47c63e3f07fc19e9aee298d919a930953d374f6`。
- PR #78 Head `7595b33e2c5c8e11a8f6ca00b777956661b93522` 的 Frontend run `47785602718`（Unit/build、Browser E2E）及 Native run `47785602593`（Windows installer、Android ARM64 smoke）均 SUCCESS；Android signed release SKIPPED 为预期。
- 合并后 main 的 Frontend push run `47795222677`：Unit/build 与 Browser E2E 均 SUCCESS。Native push run `47795222764` 在本次最后轮询时 Windows installer 与 Android ARM64 smoke 仍 IN_PROGRESS（均处于 Tauri CLI 安装步骤），signed release SKIPPED（预期）；因此该 main SHA 的 Native 结果未终态，不得记录 main CI 全部 PASS。

### PR #79：缓存统计 UI（独立文件所有权）
- PR：<https://github.com/just2512/fund-boll-ledger/pull/79>；分支 `feat/p2-scanner-cache-progress-ui-20261207`。
- 因 PR #78 合并导致旧 base 漂移，已将唯一拥有的 `src/etf-screener/ScannerPage.tsx` 移植到 main SHA `e47c63e3f07fc19e9aee298d919a930953d374f6`，新 Head 为 `ec4e074789d6085e840530f52a82e30cf41ed04e`；compare ahead 1 / behind 0。
- 新 Head Frontend PR run `47795308007` 的 Unit/build、Browser E2E 均 SUCCESS；Native PR run `47795307987` 的 Windows installer 与 Android ARM64 smoke 在本次最后轮询时仍 IN_PROGRESS；签名 release SKIPPED（预期）。旧 Head CI 不覆盖新 Head。
- 页面在扫描过程中显示进度，扫描结束后保留“上次扫描”与缓存统计；缺少缓存字段的旧 runner 仍兼容。
- P2 真实 Tauri / 真实行情仍 MISSING；该 UI PR 不代表阶段验收。

### PR #80：删除无生产调用的续跑规划器（收敛）
- PR：<https://github.com/just2512/fund-boll-ledger/pull/80>；分支 `chore/p2-remove-unused-resume-planner-20261207`。
- 基于 main `e47c63e3f07fc19e9aee298d919a930953d374f6`，当前 Head `bd7f468adb8bcbfdfbf1c7388c3833846795a599`；compare ahead 2 / behind 0。
- 仅修改 `src/etf-screener/batch.ts` 与 `src/etf-screener/batch.test.ts`：删除只有自测引用、没有生产调用方的 `planResume()` 及其伪续跑单测；保留生产实际调用的 `mapLimit` 并发限制、逐只错误隔离和取消逻辑。
- PR #80 Frontend run `47795785095`：Unit/build SUCCESS、Browser E2E 本次最后轮询时 IN_PROGRESS；Native run `47795785166`：Windows installer 与 Android ARM64 smoke IN_PROGRESS。不得提前记 PASS。

### 功能完成度和未覆盖项（重新按源码核对）
- ETF 用户手动刷新生产调用链已存在于 main：App 回调 → `runManualEtfScan` → ETF 池 → 东方财富报价与 `fqt=0` 日线 → 同源校验 → 现有周/月聚合与 `src/macd.ts` → 页面结果 / 逐只失败 → 用户主动加入基金。
- PR #78 已将独立 IndexedDB 缓存真正接入上述 runner：缓存按 ETF 身份、Eastmoney 来源、不复权、日线、schema/parser 版本隔离；增量请求从缓存尾部日期开始，并验证重叠；重叠发生变化或缺失时整只 ETF 全量重取；缓存读写异常不阻断本轮完整 live scan；缓存与基金账本 DB 分离。
- 当前恢复语义只可表述为“已完成标的的有效历史缓存可在下一次手动刷新复用，未完成或缓存无效的标的重新抓取”。不存在独立的全市场任务游标 / 队列 checkpoint；不能把 `mapLimit` 或历史 `planResume` 单测说成全局断点续跑。
- P2 整体仍 IN_PROGRESS。真实全池分页深度、不同 ETF 类型的历史覆盖、429 / Retry-After / 5xx 等真实源行为、断网 / 重启恢复、缓存 Tauri WebView 持久性和本地运行仍 MISSING；如实由本地 Claude Code 做真实行情、Tauri / Windows 安装验收，不消耗 Remote MCP。
- P3 周/月聚合和 MACD 代码及 fixture 单测存在，但手册要求的 5～10 只真实 ETF 与直接周/月行情逐根对照仍 MISSING；不得从模拟 fixture 得出真实市场 PASS。
- P4 条件编辑 UI 已有实现，但正式阶段验收依赖 P3；需重点对照空配置必须阻止匹配 / 扫描、历史不足 / stale / data_error 不伪装为 no_match、Tauri WebView 展示。未通过真实 P3 前不扩充 P4 或股票功能。
- 股票入口、双池限流、股票复权验证、BaoStock、股票正常 MATCH、股票写入基金账本均保持 NOT_ENABLED / UNKNOWN；不启动。
- 不恢复定时扫描、后台轮询、飞书推送，也不增加新的 Provider 框架、缓存层或独立任务调度器。

### 本轮范围反思
- 之前把“接口或辅助算法存在”误当成“生产能力已实现”的风险已经暴露；本轮把缓存接入生产 runner，删除无调用方的 `planResume()`，纠正“全局断点续跑”表述。
- 后续测试保留对真实产品链直接有证明力的范围：行情解析 / 增量重叠、缓存隔离和失败回退、取消与失败隔离、周月聚合 / MACD 快照、一个手动扫描 E2E、必要的前端及 Native CI，以及本地真实行情 / Tauri 验收。没有实际缺陷证据，不再为内部 helper 扩建重复测试矩阵。
- 阶段总状态不因这几项合并改变：ETF 基本调用链已落入代码并有 fixture CI，但 Phase 1 真实数据和 Tauri 验收仍 IN_PROGRESS / MISSING；P2 生产缓存接入已合并，但 P2 整体仍 IN_PROGRESS；P3 真实数据核对仍 MISSING。


### 本轮后续 P2 代码分支：Eastmoney 有界瞬时重试

- PR #81：<https://github.com/just2512/fund-boll-ledger/pull/81>；分支 `fix/p2-eastmoney-transient-retry-20261207`；当前 Head `de1c70e797d94ba5f20132c5d7d83db0fb867d40`，基于 main `e47c63e3f07fc19e9aee298d919a930953d374f6`，compare ahead 4 / behind 0。
- 代码文件：新增 `src/etf-screener/eastmoney-request.ts` 和其专用测试；修改 `eastmoney-scan-source.ts`、`eastmoney-universe.ts` 两个既有生产请求入口。
- 对瞬时网络失败及 HTTP 408/425/429/500/502/503/504 最多执行 3 次总尝试；解析 Retry-After 秒数或 HTTP 日期，单次等待上限 10 秒；永久 4xx 不重试；等待期间尊重 AbortSignal。未改变 Eastmoney 来源、`fqt=0`、4 路并发、手动刷新入口或账本边界。
- PR #81 Frontend run `47796444392`：Unit/build SUCCESS，Browser E2E 本次最后轮询时 IN_PROGRESS；Native run `47796444454` 的 Windows / Android smoke IN_PROGRESS。尚未验收，不合并。

### 同轮 CI 轮询快照（2026-12-07）
- main `e47c63e3f07fc19e9aee298d919a930953d374f6`：Frontend `47795222677` 全部 SUCCESS；Native `47795222764` 的 Windows 已到 Test and build、Android 已到 Build ARM64 APK，仍 IN_PROGRESS。
- PR #79 Head `ec4e074789d6085e840530f52a82e30cf41ed04e`：Frontend `47795308007` 全部 SUCCESS；Native `47795307987` 的 Android 已到 Build ARM64 APK、Windows 仍在 Install pinned Tauri CLI，仍 IN_PROGRESS。
- PR #80 Head `bd7f468adb8bcbfdfbf1c7388c3833846795a599`：Frontend `47795785095` 的 Unit/build 与 Browser E2E 均 SUCCESS；Native `47795785166` 的 Windows / Android 仍 IN_PROGRESS。
- PR #81 Head `de1c70e797d94ba5f20132c5d7d83db0fb867d40`：Frontend `47796444392` 的 Unit/build SUCCESS、Browser E2E IN_PROGRESS；Native `47796444454` 的 Windows / Android IN_PROGRESS。
- 所有 Native signed release 均按 workflow 设计 SKIPPED；Windows installer / Android ephemeral smoke 才是当前适用的原生构建门槛。上述运行尚未全部终态，不把 IN_PROGRESS 改为 PASS。


## 2026-12-07 10:25 UTC+8：P2 三项合并，P3 真实对照测试收紧

### 当前 main 与合并记录
- PR #79 缓存进度 UI 已 squash 合并，merge SHA：`1e11f7902a86c8d4935c819edc88030acf05eb7a`。
- PR #80 删除无生产调用方的 `planResume()` 已 squash 合并，merge SHA：`7a4cfe27872cb0646d9ff93aa5608ca98303ce33`。
- PR #81 Eastmoney 瞬时请求重试已 squash 合并，merge SHA / 当前 main：`f67a8bc822d7eef337492fc5f2475a111925aa93`。
- 三个 PR 各自 exact-head Frontend（Unit/build + Browser E2E）和 Native（Windows installer + Android ARM64 ephemeral smoke）均 SUCCESS；Android signed release 按 workflow 条件 SKIPPED。
- 合并后 main `f67a8bc822d7eef337492fc5f2475a111925aa93` 的 Frontend push run `47799222545`：Unit/build、Browser E2E 均 SUCCESS；Native run `47799222428`：Windows / Android smoke 最后轮询时仍在 Install pinned Tauri CLI，尚未终态。main 整体 CI 暂为 IN_PROGRESS，不得写 PASS。

### PR #81 生产改动说明
- `fetchWithTransientRetry` 已进入生产 ETF universe、报价、日线及增量请求调用链；只对网络瞬时失败与 HTTP 408/425/429/500/502/503/504 做最多 3 次总尝试，遵守 Retry-After（单次等待上限 10 秒），永久 4xx 不重试，等待期间可被 AbortSignal 取消。
- 保持 Eastmoney 单源、ETF `fqt=0`、现有 4 worker、手动刷新、缓存与账本隔离；没有备用 Provider、定时任务或后台轮询。
- 该改动解决代码层面的瞬时错误重试，但真实东方财富 429 / 5xx / Retry-After 行为仍需本地真实行情验收，不因 fixture 测试或 CI 自动转为 PASS。

### P3 当前核对
- `aggregate.ts` 的周/月聚合与日期、收盘价、同日冲突校验已在 main；`snapshot.ts` 复用 `src/macd.ts`，输出 DIF / DEA / histogram / 最近 10 根 historyTail；确认逻辑排除当前未结束周/月周期。
- `snapshot.test.ts` 和 `snapshot-confirmation.test.ts` 已覆盖三周期快照、历史门槛、historyTail、日线 15:00 确认、周/月当前周期排除和未来日期错误。
- 发现原 live 对照 `aggregate-direct.live.test.ts` 仅覆盖 3 只 ETF，且只比较聚合与直连数据交集，没有最低交集数量门槛；数据源少返回大量 K 线时可能形成假阳性。此为实际验收漏洞，已单独开 PR #82 修复，不改聚合公式或指标实现。

### PR #82：P3 live 对照样本与覆盖门槛
- PR：<https://github.com/just2512/fund-boll-ledger/pull/82>；分支 `test/p3-live-aggregate-coverage-20261207`。
- Base：`f67a8bc822d7eef337492fc5f2475a111925aa93`；Head：`655a061f95f28f9e9dee203538df4ab191a28fcf`；compare ahead 1 / behind 0。
- 唯一修改文件：`src/etf-screener/aggregate-direct.live.test.ts`。
- 样本由 3 只扩展为 6 只：沪深300、创业板、证券、国债、黄金、纳指 ETF；每只要求至少 150 根日线、30 根有效周线交集、12 根有效月线交集，达到覆盖门槛后才比较收盘价一致性。
- PR #82 Frontend run `47799838443`、Native run `47799838499` 在最后轮询时均 IN_PROGRESS；尚未验收，不合并。真实 live 命令仍需本地执行：`ETF_LIVE=1 npx vitest run src/etf-screener/aggregate-direct.live.test.ts`。
- P3 仍 IN_PROGRESS：真实 live 逐根对照、节假日 / 短周 / 月末真实样本差异与 Tauri 运行时确认仍 MISSING。P3 未 PASS 前不启动 P4 / P5 / P6 正式扩展。

### 收敛结论
- P2 代码工作（生产缓存接入、缓存状态展示、清理无调用方续跑规划器、Eastmoney 有界重试）已进入 main；P2 整体仍不能 PASS，因全市场覆盖、断网 / 重启、Tauri IndexedDB 持久性和真实源限流验收尚缺证据。
- 不额外建设任务队列 / 全局 checkpoint 框架；已缓存标的复用有效历史，未完成或无效缓存的标的下次手动刷新重新抓取。完整任务游标没有实现，保持 MISSING。
- 股票扩展继续冻结：双池入口、股票复权、BaoStock、股票 MATCH 和股票写账本不启用；不恢复定时扫描 / 飞书推送。


### PR #82 Head 更新：补齐 P3 MACD / historyTail 逐根对照
- PR #82 最新 Head 已更新为 `142ae12c18811470728fd4226c569ad66aefd120`（前序 Head `655a061...` 的 CI 不覆盖此提交）。
- 除 6 只 ETF 与最低日/周/月交集门槛外，live 测试现在将聚合周/月序列与直连周/月序列按共同周期对齐，要求逐根 lastBarDate / close 一致，并使用仓库正式 `MIN_MACD_BARS` 门槛计算两组 MACD，比较 barsUsed、asOfDate、emaSeedDate、DIF、DEA、原始 histogram 与最近 10 根 historyTail。
- 最新 Head 的 Frontend run `47800341399` 与 Native run `47800341384` 已排队；前序 PR #82 runs `47799838443` / `47799838499` 属旧 Head，不能用于新 Head 验收。
- main `f67a8bc822d7eef337492fc5f2475a111925aa93` 的 Frontend `47799222545` 两项 SUCCESS；Native `47799222428` Windows installer 仍在 Install pinned Tauri CLI、Android ARM64 smoke 已到 Build ARM64 APK，仍 IN_PROGRESS。


### 10:29 UTC+8 轮询更新
- main `f67a8bc822d7eef337492fc5f2475a111925aa93` Frontend run `47799222545`：Unit/build、Browser E2E 均 SUCCESS；Native run `47799222428`：Android 已到 Build ARM64 APK，Windows 仍在 Install pinned Tauri CLI；两者仍 IN_PROGRESS。
- PR #82 最新 Head `142ae12c18811470728fd4226c569ad66aefd120`：Frontend run `47800341399` Unit/build SUCCESS、Browser E2E IN_PROGRESS；Native run `47800341384` Windows / Android smoke IN_PROGRESS。未有失败 job；未达到合并门槛。

## 2026-12-07：P3 live 对照合并与 ETF 手动扫描 UI 缺陷修复

### P3 真实行情对照测试代码已合并
- PR #82 已合并，merge / main SHA：`6e8eeb2af384f0bb581e4d989c58c5090ae7ff14`。
- PR #82 latest Head：`c5ef4e3cfb3c2b6dd2afd7c1d819fec369748693`；Frontend run `47805693922`、Native run `47805693801` 均 SUCCESS；Android signed release SKIPPED（按工作流条件）。
- 合并后 main Frontend push run `47807517528`：Unit/build 与 Browser E2E 均 SUCCESS；Native push run `47807517551`：Windows installer 与 Android ARM64 smoke 在本次记录时仍 IN_PROGRESS（安装 Tauri CLI 阶段）。故该 main SHA 的完整 CI 暂为 IN_PROGRESS，不写 PASS。
- live 对照测试覆盖 6 类 ETF；每只至少 800 根日线、35 根周线和 35 根月线交集；对比直连 / 聚合的周期日期、收盘价、MACD 状态和最近 10 根 historyTail。
- `ETF_LIVE=1 npx vitest run src/etf-screener/aggregate-direct.live.test.ts` 仍须由本地 Claude Code 真实执行。CI 仅说明代码构建和常规测试通过，不能代替东方财富真实行情对照。P3 保持 IN_PROGRESS / live evidence MISSING。

### UI 缺陷修复并行集成
- 发现 `ScannerPage.tsx` 默认空配置虽显示 invalid_config，但仍允许启动手动行情扫描，违反手册 P4 空配置阻止要求。
- 另一个独立分支同时修改相同的两个 UI 文件以补齐取消反馈。为遵守每个文件单一活跃修改者，未保留重叠 PR：PR #84 已关闭，其空配置保护改动已整合进 PR #83。
- PR #83 最新 Head：`a27b7b637b5642186e69fd1619b000ca9cd5ff5c`，基线 main `6e8eeb2af384f0bb581e4d989c58c5090ae7ff14`，compare ahead 5 / behind 0；仅涉及 `ScannerPage.tsx` 和 `e2e/scanner-manual-refresh.spec.ts`。
- PR #83 同时修复：取消后显式显示“扫描已取消”并恢复刷新入口；空配置禁用刷新按钮且 handler 守卫阻止请求；增加对应两条聚焦 E2E。
- PR #83 latest Head Frontend run `47808119279`、Native run `47808119269` 均 IN_PROGRESS；旧 Head CI 不覆盖当前 Head。不得提前合并。
- PR #84 已关闭，理由是同文件改动已整合至 #83，不形成并行冲突。

### 当前范围判断
- ETF 手动扫描、缓存接入、同源不复权日线、周月聚合、MACD、条件筛选、展示与主动加入基金的核心链路已有代码；P2 的全池覆盖、真实源限流、断网 / 重启和 Tauri IndexedDB 持久性证据仍 MISSING。
- 不新增任务队列或全局 checkpoint；未完成标的下次手动刷新重新获取，完整全局任务游标仍 MISSING。
- P3 的生产聚合 / MACD fixture 测试与更严格 live 对照代码已具备；真实行情逐根执行与 Tauri 运行时证据尚缺。
- 股票扩展保持冻结；股票复权、BaoStock、双池入口、股票 MATCH 和股票写账本仍 UNKNOWN / NOT_ENABLED。
- 不恢复定时扫描、后台轮询、飞书推送或市场扫描 Actions schedule。
- 后续测试仅保留能覆盖数据完整性、缓存隔离 / 增量重叠、失败隔离 / 取消、P3 聚合 MACD 和必要 UI 路径的测试，不扩建 helper 测试矩阵。

### 独立 P2 / P3 真实历史深度分支
- PR #85：<https://github.com/just2512/fund-boll-ledger/pull/85>；分支 `test/p2-default-history-depth-live-20261207`。
- 基线 main `6e8eeb2af384f0bb581e4d989c58c5090ae7ff14`，Head `fe8df59d9cacd3f2ba88a208b788ebb427cf2f25`，compare ahead 1 / behind 0；唯一修改 `src/etf-screener/aggregate-direct.live.test.ts`。
- 发现原 live 对照最低只要求 35 根周 / 月历史，等于公式计算下限，但未覆盖手册默认周线 160、月线 100 根；日线还使用测试内的单页请求而非生产分页调用。
- 新分支改用生产 `fetchEastmoneyEtfDailyHistory` 拉取日线分页；要求最少 160 根周线、100 根月线有效交集，直连月线请求上限提高到 120；保留 6 类 ETF、Eastmoney 单源、`fqt=0`、opt-in live 及逐根 MACD/historyTail 比较。
- PR #85 创建后首次 exact-head workflow 查询暂未返回 run；状态为 PENDING / MISSING，需继续查，不得声称 CI 已通过。真实 live 仍由本地 Claude Code 执行。
- PR #83 与 #85 文件所有权不同：#83 只修改 `ScannerPage.tsx` 和 `scanner-manual-refresh.spec.ts`；#85 只修改 `aggregate-direct.live.test.ts`，可并行验收。

### 最新并行关系
- #82 已进入 main。
- #83：手动扫描取消反馈 + 空配置阻止请求，CI 运行中。
- #85：生产分页路径 + 默认历史根数的 opt-in live 对照，等待 CI 触发状态确认。
- #84 已关闭并整合至 #83；没有保留重叠分支对相同文件持续修改。

### PR #83 失败诊断与最新 Head CI 更正
- 前一 Head `a27b7b637b5642186e69fd1619b000ca9cd5ff5c` 的 Frontend run `47808119279`：Unit/build SUCCESS；Browser E2E FAILURE。日志显示原手动刷新 E2E 在默认空配置下仍直接点击刷新按钮；新保护逻辑正确禁用按钮，故用例前置条件过时。取消扫描 E2E 同样无法发起请求。
- 已修复测试前置条件：两条需要实际行情请求的 E2E 均先选择“月线宽松 60 预设”；空配置阻止请求的用例保持默认空配置。生产 guard 不回退。
- PR #83 当前 Head `685a4cea3ef49fbc7a533bcee59166033399cddf`，main 基线仍为 `6e8eeb2af384f0bb581e4d989c58c5090ae7ff14`，compare ahead 6 / behind 0，仅修改两个既有 UI / E2E 文件。
- 当前 Head Frontend run `47808905464`：Unit/build SUCCESS，Browser E2E IN_PROGRESS；Native run `47808905547` QUEUED。最新 Head 尚未验收，不合并。
- 前一 Head 失败保留为真实失败记录；不能因新 Head 已触发 CI 就抹掉旧记录，也不能把运行中的步骤标 PASS。

### PR #85 CI 轮询更新
- Head `fe8df59d9cacd3f2ba88a208b788ebb427cf2f25` 保持 ahead 1 / behind 0，单独拥有 `aggregate-direct.live.test.ts`。
- Frontend run `47808571466`：Unit/build SUCCESS、Browser E2E SUCCESS。
- Native run `47808571411`：Windows installer 与 Android ARM64 smoke 仍 IN_PROGRESS（Tauri CLI 安装阶段）；signed release SKIPPED（预期）。
- 该 PR 只有 live 测试调用路径 / 历史深度门槛改变，真实 `ETF_LIVE=1` 执行仍 MISSING。必须等 Native 完成后才评估合并。

### main CI 轮询
- main SHA `6e8eeb2af384f0bb581e4d989c58c5090ae7ff14`：Frontend run `47807517528` 的 Unit/build、Browser E2E 均 SUCCESS。
- Native run `47807517551`：Windows installer 处于 Test and build；Android ARM64 smoke 处于 Build ARM64 APK；signed release SKIPPED。Native 未终态，main 完整 CI 仍 IN_PROGRESS。

### 11:22 UTC+8 CI 轮询更新（不改变验收等级）
- PR #83 Head `685a4cea3ef49fbc7a533bcee59166033399cddf`：
  - Frontend run `47808905464`：Unit/build SUCCESS，Browser E2E SUCCESS，workflow SUCCESS。
  - Native run `47808905547`：Windows installer、Android ARM64 smoke 仍 IN_PROGRESS；signed release SKIPPED。
  - PR compare ahead 6 / behind 0，mergeable true；尚未合并，等待两个 Native 适用 job。
- PR #85 Head `fe8df59d9cacd3f2ba88a208b788ebb427cf2f25`：
  - Frontend run `47808571466`：Unit/build、Browser E2E 均 SUCCESS，workflow SUCCESS。
  - Native run `47808571411`：Windows / Android ARM64 smoke IN_PROGRESS；signed release SKIPPED。
  - PR compare ahead 1 / behind 0，mergeable true；尚未合并。
- main SHA `6e8eeb2af384f0bb581e4d989c58c5090ae7ff14`：
  - Frontend push run `47807517528` 两项 SUCCESS。
  - Native push run `47807517551`：Android ARM64 smoke SUCCESS；Windows installer仍 IN_PROGRESS（Test and build）；signed release SKIPPED。main 整体仍 IN_PROGRESS。
- PR #83 / #85 文件所有权不冲突：前者只改页面与手动刷新 E2E，后者只改 P3 live 对照测试。

### main Native CI 终态确认
- main SHA `6e8eeb2af384f0bb581e4d989c58c5090ae7ff14`，Native run `47807517551` 已终态：
  - Windows desktop installer SUCCESS；
  - Android ARM64 ephemeral-signed smoke SUCCESS；
  - Android signed release SKIPPED（按 workflow 条件）。
- 与先前记录的 IN_PROGRESS 相比，此为后续轮询确认的终态。main Frontend run `47807517528` 已有 Unit/build、Browser E2E 两项 SUCCESS。故该 SHA 的所有适用 CI job 现在均 SUCCESS。
- 仍不代表 P2/P3 真实行情或本地 Tauri 运行时验收通过。

### 11:26 UTC+8 分支基线复核
- PR #83 Head `685a4cea3ef49fbc7a533bcee59166033399cddf`；当前 main 基线 `6e8eeb2af384f0bb581e4d989c58c5090ae7ff14`；compare ahead 6 / behind 0；mergeable true。
- PR #85 Head `fe8df59d9cacd3f2ba88a208b788ebb427cf2f25`；当前 main 基线相同；compare ahead 1 / behind 0；mergeable true。
- 两个 PR 均尚未合并；PR #83 Frontend workflow SUCCESS、Native workflow IN_PROGRESS；PR #85 Frontend workflow SUCCESS、Native workflow IN_PROGRESS。

### PR #85 已合并，main 基线前移
- PR #85 merge SHA / 新 main：`0ef4f338762fc2d2ed4148dacc446db5697bdaf0`。
- PR #85 exact Head `fe8df59d9cacd3f2ba88a208b788ebb427cf2f25`：Frontend run `47808571466` Unit/build + Browser E2E SUCCESS；Native run `47808571411` Windows installer + Android ARM64 smoke SUCCESS；signed release SKIPPED。PR #85 已于 2026-12-07 19:29 UTC+8 squash merge。
- 合并后 main Frontend run `47810689599` SUCCESS；main Native run `47810689628` 当时仍 IN_PROGRESS。合并后 main 完整 CI 保持 IN_PROGRESS，等 Native 终态。

### PR #83 被新基线替代，新的 PR #87
- PR #83 原 Head `685a4cea3ef49fbc7a533bcee59166033399cddf` 的 Frontend run `47808905464` 和 Native run `47808905547` 最后均 SUCCESS；但 #85 合并后 #83 变成 behind 1，因此没有直接合并。
- 为避免旧基线 CI 被误用，从新 main `0ef4f338762fc2d2ed4148dacc446db5697bdaf0` 新建分支 `fix/scanner-cancelled-notice-main-20261207`，只带入 #83 的两个文件改动，创建 PR #87：<https://github.com/just2512/fund-boll-ledger/pull/87>。
- PR #87 Head `3cb088a25adbba914da9cfbe6aa471b9d2ea15d1`，ahead 2 / behind 0，mergeable true；只修改 `ScannerPage.tsx` 与 `scanner-manual-refresh.spec.ts`。
- PR #87 Frontend run `47811067411`：Unit/build + Browser E2E SUCCESS；Native run `47811067415`：Windows / Android ARM64 smoke IN_PROGRESS；signed release SKIPPED。
- 旧 PR #83 已关闭并注明被 #87 替代，不代表合并或验收失败。

### PR #86：清理未启用股票阶段的双池调度器
- PR #86：<https://github.com/just2512/fund-boll-ledger/pull/86>；base main `0ef4f338762fc2d2ed4148dacc446db5697bdaf0`；当前 Head `e972dcd25ca3dd4ae7b3f701b72db2e671fceb54`，ahead 3 / behind 0，mergeable true。
- 首版 Head `744d0d63152aea3ee8a6bb1aa79cc94a53f03f79` 的 Frontend CI FAILURE：发现唯一隐藏调用点是 opt-in ETF-only `scan-batch.live.test.ts`，其仅选择 etf，却引用了未来双池调度器。故不能仅删除两个模块文件。
- 当前 Head 将该 live-only ETF 批量测试迁移到现有 `mapLimit`，保留并发、逐只隔离、缓存、进度与 snapshot 输出；删除未被生产 App / ETF runner 调用的双池调度器和仅针对该未来框架的独立测试。
- 当前 Head exact CI：Frontend run `47811450238` 的 Unit/build 与 Browser E2E IN_PROGRESS；Native run `47811450401` Windows / Android smoke IN_PROGRESS；signed release SKIPPED。
- 该 PR 不改生产 ETF 手动扫描；若仍有未覆盖 import 或构建失败，不合并。股票扩展达到真实调用时再实现双池共享限流，不预置闲置框架。

### PR #87 / #86 并行状态
- #87 独占 `ScannerPage.tsx` 与 `scanner-manual-refresh.spec.ts`；Frontend 两项 SUCCESS，Native 两项 IN_PROGRESS。
- #86 独占 `pool-orchestrator.ts`、对应测试和 `scan-batch.live.test.ts`；Frontend/Native 均运行中。文件所有权互不重叠。

### 2026-12-07 19:36 UTC+8：P2/P3 并行整合与清理修复后的准确状态

#### 最新 main 与 PR #85
- 当前 main SHA：`0ef4f338762fc2d2ed4148dacc446db5697bdaf0`（PR #85 合并）。
- PR #85 exact Head CI：Frontend `47808571466` Unit/build + Browser E2E SUCCESS；Native `47808571411` Windows installer + Android ARM64 smoke SUCCESS；signed release SKIPPED（预期）。
- 合并后 main：Frontend push run `47810689599` SUCCESS；Native push run `47810689628` Windows / Android ARM64 smoke 当时仍 IN_PROGRESS（均在 Install pinned Tauri CLI）。因此新 main 完整 CI 暂为 IN_PROGRESS，不引用 PR #85 CI 替代。

#### PR #87：空配置 / 取消状态 UI 缺陷
- 当前 Head：`3cb088a25adbba914da9cfbe6aa471b9d2ea15d1`；基线 main `0ef4f338762fc2d2ed4148dacc446db5697bdaf0`；ahead 2 / behind 0，mergeable true。
- 文件所有权：`src/etf-screener/ScannerPage.tsx`、`e2e/scanner-manual-refresh.spec.ts`。
- Frontend run `47811067411`：Unit/build SUCCESS；Browser E2E SUCCESS。
- Native run `47811067415`：Windows installer 与 Android ARM64 smoke 仍 IN_PROGRESS；signed release SKIPPED。
- 旧 PR #83 基于旧 main，虽然其旧 Head Frontend/Native 均最终 SUCCESS，但因 behind 1 未合并；现已关闭，由 #87 新基线替代。

#### PR #86：删掉提前建设的双池调度框架
- 当前 Head：`e972dcd25ca3dd4ae7b3f701b72db2e671fceb54`；基线 main `0ef4f338762fc2d2ed4148dacc446db5697bdaf0`；ahead 3 / behind 0，mergeable true。
- 文件范围：删除 `pool-orchestrator.ts`（165 行）与 `pool-orchestrator.test.ts`（123 行）；修改 `scan-batch.live.test.ts` 34 行，将 ETF-only live 批量调用迁移为已有 `mapLimit`。
- 首版 Head `744d0d63152aea3ee8a6bb1aa79cc94a53f03f79` 的 Unit/E2E FAILURE：错误来自 `scan-batch.live.test.ts` 的唯一隐藏 import。当前版本已修复该调用点，保留 ETF 批量测试、逐只隔离、4 路有界并发、进度和缓存行为。
- 当前 Head Frontend run `47811450238`：Unit/build SUCCESS；Browser E2E IN_PROGRESS。
- 当前 Head Native run `47811450401`：Windows / Android ARM64 smoke IN_PROGRESS；signed release SKIPPED。
- 不合并失败旧 Head；只以当前 Head 的终态和合并后 main CI 为准。

#### 并行状态与下一阶段边界
- #86 与 #87 文件所有权互斥，分别处理未来双池死代码和手动刷新 UI 边界；目前均正在跑自身 Native CI。
- ETF 手动扫描主体链路已实现；P2 缓存接入、增量、单证券失败隔离和取消已有代码。尚缺真实全池历史深度、真实源限流 / 故障恢复、断网重启、Tauri IndexedDB 持久性证据。完整全局任务游标仍 MISSING，不额外建任务队列。
- P3 的 live 测试门槛已调整为周线 160 / 月线 100，并走生产日线分页，但 `ETF_LIVE=1 npx vitest run src/etf-screener/aggregate-direct.live.test.ts` 尚需本地实际执行；真实行情逐根对照仍 MISSING。
- P1 官方池目前只完成来源解析 / 分页追踪和对账组件；实际 App 扫描仍调用 Eastmoney clist。官方名单运行时接入、两所差异逐项解释、状态语义与 Tauri 网络限制仍 IN_PROGRESS / MISSING。下一优先项应是 P1 的官方 ETF 池接入和真实证据，而非股票扩展。
- `runDualAssetPools` 是给尚未启用的双资产池设计的闲置设施；其唯一当前消费者为 ETF-only live 脚本。迁移该脚本使用现有 `mapLimit` 后删除框架，不改变当前 ETF 运行时。只有到股票池实际接入时，才根据真实双池调用链重建最小共享限流实现。
- 不恢复定时扫描、后台轮询、飞书推送、未经验证 BaoStock 或股票写基金账本。所有 UNKNOWN 保持 UNKNOWN。

### 2026-12-07 19:38 UTC+8：最新 CI 轮询
- PR #86 Head `e972dcd25ca3dd4ae7b3f701b72db2e671fceb54`：
  - Frontend run `47811450238` workflow SUCCESS；Unit/build 与 Browser E2E 均 SUCCESS。
  - Native run `47811450401`：Windows `146602597555` 和 Android ARM64 `146602598172` 均 IN_PROGRESS；signed release SKIPPED。
- PR #87 Head `3cb088a25adbba914da9cfbe6aa471b9d2ea15d1`：
  - Frontend run `47811067411` workflow SUCCESS；Unit/build 与 Browser E2E 均 SUCCESS。
  - Native run `47811067415`：Windows `146601274838` 和 Android ARM64 `146601274450` 均 IN_PROGRESS；signed release SKIPPED。
- 当前 main `0ef4f338762fc2d2ed4148dacc446db5697bdaf0`：
  - Frontend push run `47810689599` SUCCESS。
  - Native push run `47810689628`：Android ARM64 `146600010216` IN_PROGRESS（Build ARM64 APK）；Windows `146600010823` IN_PROGRESS（Install pinned Tauri CLI）；signed release `146600012593` SKIPPED。
- PR #86 / #87 与当前 main 均未取得完整 Native 终态；不合并、不标记完整验收 PASS。


## 2026-12-07 20:01 UTC+8：当前轮并行收敛与最新验收状态

### main 基线与 PR #86 已合并
- 开工时重新读取 v1.2 执行手册、执行台账与执行契约；当前 main 基线为 `0ef4f338762fc2d2ed4148dacc446db5697bdaf0`。
- PR #86：<https://github.com/just2512/fund-boll-ledger/pull/86> 已 squash merge，merge SHA / 当前 main：`172fca9eb4530f02e177167bcf64aea41249ef9c`。
- 变更范围：删除无生产调用方的 `pool-orchestrator.ts`（165 行）和 `pool-orchestrator.test.ts`（123 行）；`scan-batch.live.test.ts` 改为直接复用既有 `mapLimit`，保留 ETF live batch 的有界并发、逐只失败隔离、进度和快照输出。
- PR #86 exact-head Frontend run `47811450238`：Unit/build、Browser E2E SUCCESS；Native run `47811450401`：Windows installer、Android ARM64 smoke SUCCESS；Android signed release SKIPPED（工作流条件预期）。
- 该删除不改变 ETF 生产扫描链路；双池调度只在股票阶段有真实生产调用方时再实现。未启用股票池、BaoStock、定时扫描、推送或股票账本写入。

### PR #87 旧基线废弃；PR #88 当前替代分支
- PR #87 以 `0ef4f338762fc2d2ed4148dacc446db5697bdaf0` 为基线。PR #86 合并后 GitHub 将其标记 `mergeable=false`，未强行合并；旧 PR 已关闭，由 #88 替代。
- PR #88：<https://github.com/just2512/fund-boll-ledger/pull/88>；分支 `fix/scanner-cancelled-notice-main-20261207-r2`；base `172fca9eb4530f02e177167bcf64aea41249ef9c`；Head `4b6d1be27219ff6de0ae45579ba83312d22fdad4`；compare ahead 2 / behind 0；最后读取 mergeable true。
- 仅修改 `src/etf-screener/ScannerPage.tsx` 与 `e2e/scanner-manual-refresh.spec.ts`：无效 / 空配置禁用手动刷新，handler 再次守卫；取消后显示“扫描已取消”并恢复刷新入口；E2E 覆盖空配置不请求 ETF 池和有效预设下取消行为。
- PR #88 exact-head Frontend run `47816239546`：Unit/build 与 Browser E2E 均 SUCCESS；Native run `47816239471`：Windows installer 与 Android ARM64 smoke IN_PROGRESS（均在 Install pinned Tauri CLI）；signed release SKIPPED。
- PR #87 的旧 Head CI 不用于 #88 验收。#88 未达到合并门槛。

### 合并后 main CI
- main SHA `172fca9eb4530f02e177167bcf64aea41249ef9c`：Frontend push run `47816081011`，Unit/build 与 Browser E2E 均 SUCCESS；Native push run `47816081159`，Windows installer / Android ARM64 smoke IN_PROGRESS（均在 Install pinned Tauri CLI），signed release SKIPPED。
- 因 main 的 Native 与 E2E 尚未终态，当前 main 完整 CI 为 IN_PROGRESS，不标记 PASS。

### 阶段结论与下一步
- ETF 手动扫描主体链路已具备代码；P2 仍缺真实全池覆盖、真实源限流 / 故障恢复、断网重启和 Tauri IndexedDB 持久性证据。没有全局任务游标；不再预建无调用方任务队列 / checkpoint。
- P3 live 测试代码已合并，已通过生产日线分页拉取，并按默认周线 160 / 月线 100 历史门槛逐根对照；真实行情命令仍必须由本地 Claude Code 执行：`ETF_LIVE=1 npx vitest run src/etf-screener/aggregate-direct.live.test.ts`。未执行前保持 MISSING。
- P1 官方 ETF 池接入仍是 ETF-first 后续优先项；先审计当前生产 App 是否已从 Eastmoney clist 切换到已验证官方池来源，不以解析 / 分页 helper 存在宣称接入完成。
- 股票扩展继续冻结。只有 ETF P0～P4 的必需验收完成后，才进入股票复权、股票池和 BaoStock 准入。
- 本轮继续使用 GitHub 端推进；本地真实行情、Tauri 安装运行、断网 / 重启和本地设备验证交由本地 Claude Code，不调用 Remote MCP。

## 2026-12-07 并行推进续记（PR #88 合并 / PR #89 开发）

### 基线与合并
- 本轮从当前 main 172fca9eb4530f02e177167bcf64aea41249ef9c 复核开始；PR #88 exact head 4b6d1be27219ff6de0ae45579ba83312d22fdad4 的 Frontend run 47816239546 与 Native run 47816239471 均完成 SUCCESS；Windows installer、Android ARM64 smoke、unit/build、Browser E2E 均成功，Android signed release 条件性 SKIPPED。
- PR #88 已按 expected head SHA 合并，merge/main SHA：a631bd3c0d6297c68b02570c58a5562e6e13f35f。
- PR #88 合并后 main SHA 的 Frontend run 47820827966 与 Native run 47820828351 已启动；最后轮询时均 IN_PROGRESS。Android signed release SKIPPED（条件性），不得将 main 完整 CI 标为 PASS。
- 旧 main 172fca9 的 Frontend / Native CI 均 SUCCESS，但不替代合并后新 SHA 的 CI。

### P2 新增生产代码
- PR #89：https://github.com/just2512/fund-boll-ledger/pull/89；分支 fix/etf-history-overlap-conflict-20261207；base SHA a631bd3c0d6297c68b02570c58a5562e6e13f35f；head SHA 19b4876c09fdfa29a682caf57f8305f5edc7c2cb。
- 独占文件：src/etf-screener/eastmoney-scan-source.ts、src/etf-screener/eastmoney-scan-source.test.ts。
- 修复历史分页收集时同一日期重复记录若收盘价不一致，会被 Map 静默覆盖的问题；现在相同日期相同收盘价仍去重，不同收盘价使该标的历史读取失败，避免不透明地选择其中一份价格。
- PR #89 最新 exact-head Frontend run 47821091870、Native run 47821091861 均 IN_PROGRESS；Frontend Unit/build 已 SUCCESS，Browser E2E 仍运行；Windows / Android Native jobs 仍运行。PR 当前 mergeable=true，尚未合并。
- 此变更只覆盖源响应重复日期冲突保护；真实 Eastmoney 多页响应仍需本地 Claude Code 执行 live 验收。

### 继续执行的边界
- P1 官方 ETF 列表 parser 与分类器已存在，但当前生产扫描 manual-scan.ts 仍调用 Eastmoney clist；官方 SSE/SZSE 来源尚未接入产品生产链。官方网页 / API 可访问性线索不等于 Tauri WebView CORS / 请求头 / 分页契约已在运行时验证，不能直接将 parser 存在标为 PASS。
- P2 缓存已进入扫描生产路径；全市场真实缓存、断网 / 重启恢复、Tauri IndexedDB 持久性与失败恢复证据仍 MISSING。
- P3 真实行情逐根对照代码已合并；当前 SHA 的真实行情 live 命令仍交由本地 Claude Code 执行，未收到结果前保持 MISSING。
- 不创建无生产调用方的股票双池调度器、任务队列或后台 checkpoint；股票扩展仍冻结。无定时扫描、飞书推送、BaoStock 未验证回退或股票账本写入。

### PR #89 CI 纠正记录（最新 Head）
- 初始 Head 19b4876 的 Frontend Unit 测试失败：新增用例的第一页只返回 1 根记录，未达到分页继续条件，因此没有触发第二页。失败 job 日志明确定位为测试夹具错误，不是生产构建错误。
- 已修正测试夹具：第一页返回 1,000 根记录，第二页返回同日期但不同收盘价；新 Head 为 19a196910aac962378d0abd11906d18e2561a39c。
- 新 Head Frontend run 47821300549：Unit tests 已 SUCCESS；benchmark 已 SUCCESS；Type-check / production build 已进入后续步骤；Browser E2E 仍 IN_PROGRESS。
- 新 Head Native run 47821300567：Windows installer 与 Android ARM64 smoke 均 IN_PROGRESS；Android signed release 条件性 SKIPPED。
- 旧 Head 的失败 CI 记录保留，不用新 Head 的运行结果覆盖旧记录；PR #89 必须以 19a1969... 对应的 Frontend + Native 终态作为验收依据。


## 2026-12-07 20:55 UTC+8：PR #89 合并与新 main 验收

### PR #89 生产修复已合并
- PR #89：历史分页中同日重复记录若收盘价冲突则拒绝该证券历史；相同价格重复仍可去重。修改文件：`src/etf-screener/eastmoney-scan-source.ts`、`src/etf-screener/eastmoney-scan-source.test.ts`。
- 最新 Head `19a196910aac962378d0abd11906d18e2561a39c` 的 Frontend run `47821300549`：Unit/build、Browser E2E 均 SUCCESS；Native run `47821300567`：Windows installer、Android ARM64 ephemeral smoke 均 SUCCESS；Android signed release SKIPPED（条件性）。
- PR #89 已 squash merge，merge commit / 新 main SHA：`33571be679f24e39c4866be00b605e2c857907f8`。

### 合并后 main CI
- 新 main SHA `33571be679f24e39c4866be00b605e2c857907f8`：Frontend run `47825022654`、Native run `47825022729` 已启动；本次记录时均 IN_PROGRESS。不得用 PR CI 或前一 main SHA 的 CI 代替。
- Android signed release 若因 Secrets 条件跳过，按工作流条件记录 SKIPPED，不列为失败，也不伪装为成功构建。

### 重新确认的产品状态与下一步
- 当前 ETF 手动扫描仍通过 `src/etf-screener/manual-scan.ts` 的 `defaultDependencies.loadUniverse` 调用 `fetchEastmoneyEtfUniverse`；实际生产池仍是 Eastmoney clist。手册中存在交易所官方名单解析/分页的历史描述，不等于运行时已切换。
- 下一项优先任务仍为 P1：先核实官方 SSE/SZSE 列表实现的真实文件、请求参数、分页终止条件、响应字段和 Tauri WebView 网络限制，再决定是否能接入生产扫描。未验证前不修改运行时 provider，不臆造接口，不将官方名单接入标为 PASS。
- P2 的缓存、增量和单标的失败隔离已有生产调用链；全池真实数据覆盖、断网/重启恢复、Tauri IndexedDB 持久性和本地 Tauri 运行仍需本地 Claude Code 证据。完整任务级断点续跑不因已有分页/缓存而宣称完成。
- 股票扩展继续冻结；不恢复 scheduler、任务队列、定时扫描、飞书推送、BaoStock 或股票写入基金账本。


## 2026-12-07 21:xx UTC+8：回归 ETF-first，双分支并行修复

### 当前主线验收
- 当前 main SHA：`33571be679f24e39c4866be00b605e2c857907f8`。
- 合并后 main Frontend run `47825022654`：Unit/build、Browser E2E 均 SUCCESS。
- 合并后 main Native run `47825022729`：Windows installer、Android ARM64 ephemeral smoke 均 SUCCESS；Android signed release 条件性 SKIPPED。
- 因此该 main SHA 的全部适用 CI 已 SUCCESS。Signed release 仍未执行，不作成功声明。

### 两条互不重叠文件的生产修复分支
- PR #90：`fix/etf-confirmed-history-freshness-20261207`，base `33571be679f24e39c4866be00b605e2c857907f8`，head `b31fbcb10b72f5ffa38378a03aab43025d71944d`。
  - 文件所有权：`src/etf-screener/scan-engine.ts`、`src/etf-screener/scan-engine.test.ts`。
  - 收盘后可信报价日期已到，但日线历史缺少该交易日时，拒绝生成 confirmed 周期指标；15:00 前仍按既有确认规则使用上一根已确认日线。
  - Exact-head Frontend Unit/build SUCCESS；Browser E2E 与 Native Windows / Android smoke 当时仍 IN_PROGRESS；未合并。
- PR #91：`fix/official-etf-page-count-contract-20261207`，base `33571be679f24e39c4866be00b605e2c857907f8`，最新 head `f193f10b27041fa199f5f622fd1521392068e4a2`。
  - 文件所有权：`src/etf-screener/official-universe.ts`、`src/etf-screener/official-universe.test.ts`。
  - SSE / SZSE 官方名单分页解析器校验 `pageCount === ceil(total / pageSize)`；不自洽则拒绝响应。该修复只强化解析契约，不代表官方池已接入生产扫描。
  - 首个 head `28616b8f...` 的 Unit job 失败：新校验先于旧的 rowCount 校验触发，导致既有断言期望顺序不符；已调整校验顺序并推送最新 head `f193f10...`。最新 head Unit/build SUCCESS；Browser E2E 与 Native jobs 当时仍 IN_PROGRESS；未合并。

### 过期 / 越界 PR 处置
- PR #27 CLOSED / REJECTED：引入双池共享 scheduler / 队列；当前 ETF-first 阶段无产品调用方，且不符合停止扩建基础设施的要求。
- PR #28 CLOSED / REJECTED：另建 strategy-registry 并替换 ScannerPage adapter；当前 main 已由 `evaluateEtfRowWithStrategyPipeline → runStrategyPipeline → resolveStrategyReadiness` 消费 readiness，避免重复注册和双轨实现。
- PR #29 CLOSED / DEFERRED：仅增加 live test 请求历史深度，没有生产代码；真实行情验收由本地 Claude Code 执行，未执行前 P0 真实容差证据保持 MISSING。
- PR #23 CLOSED / SUPERSEDED：旧 main 的纯台账证据 PR，base SHA 已过期。

### 本轮复核结论与阶段状态
- ETF 手动扫描生产链已包括 Eastmoney clist、同源不复权日线、三周期聚合 / MACD、配置筛选、进度 / 失败展示、用户主动加入基金；缓存和增量更新已接入生产调用链。
- 官方 SSE / SZSE parser 与分类逻辑存在，但生产 `manual-scan.ts` 仍调用 `fetchEastmoneyEtfUniverse`；官方池生产接入、两所差异解释、在市语义和 Tauri WebView 网络限制仍未完成。P1 不得 PASS。
- P2 缓存代码路径存在；全市场历史覆盖、真实限流 / 故障恢复、断网重启、Tauri IndexedDB 持久性及任务级断点续跑证据仍 MISSING。不得为此另建无调用方任务队列。
- P3 真实行情逐根对照、周期聚合真实样本仍需本地执行；未取得本地结果前保持 MISSING。
- 股票扩展冻结；不恢复双池 scheduler、后台队列、定时扫描、飞书推送、BaoStock 或股票账本写入。
- 当前先收尾 PR #90 / #91 的准确 Head CI，再小批量合并；合并后必须对各自新 main SHA 重跑 / 核对适用 CI。


## 2026-12-07 UTC+8：PR #97 合并与双分支续推

### 最新主线与已合并代码
- 本轮开工核对 main 为 `cdd35c05954864a5deb779c94e957f888c96be5a`。该 SHA 的 Frontend Unit/build、Browser E2E，以及 Native Windows installer / Android ARM64 ephemeral smoke 均 SUCCESS；Android signed release 按工作流条件 SKIPPED。
- PR #97（官方 SSE/SZSE parser 分页完整性）exact Head `a1e98c121d628069d68b3401906e748c5b21bc2d` 已通过 Frontend Unit/build、Browser E2E、Native Windows installer、Android ARM64 ephemeral smoke；signed release SKIPPED。
- PR #97 已 squash merge，merge SHA / 新 main：`deb8b95492596505ce83d23dd0aa25c5735ac98e`。该提交只加强官方列表解析器逐页行数完整性校验，不代表官方池已接入生产扫描。
- 合并后 main SHA `deb8b95492596505ce83d23dd0aa25c5735ac98e`：Frontend Unit/build 与 Browser E2E SUCCESS；Native Windows installer / Android ARM64 smoke 尚 IN_PROGRESS（当时均在安装固定版本 Tauri CLI）；signed release SKIPPED。main 全部适用 CI 尚未终态。

### 旧 PR #94 的基线替换
- PR #94 原 Head `7d652d6364f858d48ec60b7c07284c6f040e3848` 的 Frontend 与 Native 适用 Job 已 SUCCESS，但 PR #97 合并后旧 base `cdd35c0...` 落后，GitHub 返回 `mergeable=false`，未强行合并。
- 已关闭旧 PR #94，并在新 main `deb8b954...` 重建同一单文件回归测试为 PR #99。旧 PR 关闭表示基线过期，不表示其测试失败。

### 两个互不冲突的并行分支
- PR #98：`fix/eastmoney-universe-page-completeness-main-deb8b95`，base `deb8b95492596505ce83d23dd0aa25c5735ac98e`，Head `fd54eb8bdcbf988f78f981bbbef11f6293d4edef`。
  - 独占 `src/etf-screener/eastmoney-universe.ts` 与对应测试。
  - 当前生产 ETF 池仍使用 Eastmoney clist；之前只验证页面非空 / 不超过 100 行与累计总数，未验证每一页是否返回该页应有的准确行数。
  - 新代码按 `min(PAGE_SIZE, remaining)` 校验每页行数；新增回归测试模拟中间页少返回、后续页累计后总数仍可能凑齐的情况，要求在短页处立即拒绝。
  - 最新 Head Frontend Unit/build 与 Browser E2E 均 SUCCESS；Native Windows / Android smoke IN_PROGRESS（当前均在安装固定版本 Tauri CLI）；signed release SKIPPED。PR mergeable true，未合并。
- PR #99：`test/p2-cache-resume-after-cancel-main-deb8b95`，base `deb8b95492596505ce83d23dd0aa25c5735ac98e`，Head `62056dd4216e976abd85949c2489bded44908153`。
  - 独占 `src/etf-screener/manual-scan.test.ts`，仅增加一个缓存取消 / 再次手动刷新回归用例。
  - 最新 Head Frontend Unit/build 与 Browser E2E 均 SUCCESS；Native Windows / Android smoke IN_PROGRESS（当前均在安装固定版本 Tauri CLI）；signed release SKIPPED。PR mergeable true，未合并。
- PR #98 / #99 文件所有权互斥，可并行推进；均必须以各自最新 Head 的终态 CI 为合并条件。

### 阶段边界与当前结论
- ETF 手动扫描既有生产链包含 Eastmoney ETF 池、同源不复权历史、缓存 / 增量、月周日聚合、现有 MACD、配置筛选、进度 / 失败展示与用户主动加入基金。PR #98 是当前生产池完整性修复，不改变数据源。
- 官方 SSE/SZSE parser 已有分页契约校验，但仍未接入 `manual-scan.ts` 的生产 Provider。Tauri WebView 请求限制、两所状态语义与运行时网络调用未证实前，不切换生产源。
- 缓存取消恢复的回归正在 PR #99 验收；真实全池历史覆盖、断网 / 重启后的 Tauri IndexedDB 持久性、真实限流故障恢复和本地 Tauri 运行仍 MISSING。
- 股票扩展继续冻结；不新增无调用方双池调度器、任务队列、后台 checkpoint；不恢复定时扫描、飞书推送、未验证 BaoStock 或股票账本写入。
- 本轮 GitHub CI 不能代替本地 Claude Code 的真实行情、Tauri IndexedDB 持久性、断网 / 重启和实机验证。


## 2026-12-07 UTC+8：PR #98 集成、P2/P8 双分支续推

### 主线与 PR #98
- 当前 main 基线：`f73565f4717a54b87bba87d57151180cccdc0322`，由 PR #98 合并产生。
- PR #98 exact Head `fd54eb8bdcbf988f78f981bbbef11f6293d4edef`：Frontend Unit/build + Browser E2E SUCCESS；Native Windows installer + Android ARM64 ephemeral smoke SUCCESS；Android signed release SKIPPED（条件性）。
- PR #98 已 squash merge，merge SHA / 新 main：`f73565f4717a54b87bba87d57151180cccdc0322`。
- 合并后 main Frontend run `47850148877`：Unit/build + Browser E2E SUCCESS；Native run `47850148998`：Windows / Android ARM64 smoke 仍 IN_PROGRESS，signed release SKIPPED。另一个同 SHA Frontend run `47850701950` 的 Unit/build SUCCESS、Browser E2E IN_PROGRESS；以该 SHA 最新运行与主线 Native 终态继续核验，不提前声称 main 完整 CI PASS。

### 旧 PR #99 基线替换
- PR #99 旧 Head `62056dd4216e976abd85949c2489bded44908153` 已在旧 main `deb8b95...` 上通过 Frontend 与 Native 适用 Job，但 PR #98 合并后旧 base 已过期。
- 旧 PR #99 已关闭；同一缓存恢复回归用例以新 main `f73565f...` 重建为 PR #100。关闭旧 PR 表示基线替换，不表示测试失败。

### 当前并行 PR
- PR #100：`test/p2-cache-resume-after-cancel-main-f73565`，base `f73565f4717a54b87bba87d57151180cccdc0322`，Head `5db9ff06934f8c3d5dafdaca385d471a37c391c1`。
  - 独占 `src/etf-screener/manual-scan.test.ts`；验证已完成 ETF 的独立缓存写入后，扫描取消，下一次手动刷新复用该缓存并只请求重叠增量。
  - 最新 Head Unit/build SUCCESS；Browser E2E IN_PROGRESS；Native Windows / Android ARM64 smoke IN_PROGRESS；signed release SKIPPED。
- PR #101：`fix/p8-preserve-stale-snapshot-main-f73565`，base `f73565f4717a54b87bba87d57151180cccdc0322`，Head `84beb0e4b7c2519740d9313792c2ea9a843e8607`。
  - 独占 `src/etf-screener/ScannerPage.tsx` 与 `e2e/scanner-manual-refresh.spec.ts`。
  - 修复 P8 明确要求但当前 UI 缺失的行为：手动刷新失败时保留最后一次成功结果并标 stale；过期状态禁止单行与批量加入基金；刷新成功或加载新快照后清除 stale。取消不伪装成失败。
  - 新增 E2E 覆盖首次刷新成功、第二次 ETF 池请求 HTTP 503、旧结果保留并标记过期、加入基金入口禁用。
  - 最新 Head Unit/build SUCCESS；Browser E2E IN_PROGRESS；Native Windows / Android ARM64 smoke IN_PROGRESS；signed release SKIPPED。
- PR #100 / #101 文件所有权互斥，均从新 main 创建，可并行推进。合并前必须等待各自最新 Head 的 Browser E2E 和两个 Native smoke Job 终态 SUCCESS。

### 阶段边界
- #98 修复的是生产 Eastmoney ETF 池分页实际行数完整性，不改变数据源。
- PR #101 属于 P8 用户可见的数据新鲜度保护，不新增数据模型、账本字段或后台任务。
- PR #100 仅验证现有逐标的缓存恢复行为，不宣称 Tauri IndexedDB 跨进程 / 跨重启已经通过。
- 官方 SSE/SZSE 解析器仍未接入生产 Provider。当前 Tauri 工程尚无 HTTP client plugin；官方接口在目标运行时的请求能力和 URL 权限仍需先完成宿主能力审计。不得仅为绕过 CORS 就未经完整评估添加常驻服务或 sidecar。
- 真实全市场历史深度、真实行情逐根对照、Tauri IndexedDB 跨重启、Windows/Android 实机及断网恢复仍以本地 Claude Code 证据为准，未取得前保持 MISSING / UNKNOWN。
- 股票扫描、股票复权、BaoStock 继续冻结；无定时扫描、后台调度、飞书推送、股票写基金账本。


### 2026-12-07 23:xx UTC+8：PR #100 / #101 前端验收进展
- main SHA `f73565f4717a54b87bba87d57151180cccdc0322`：
  - Frontend run `47850148877`：Unit/build 与 Browser E2E SUCCESS。
  - 同 SHA Frontend run `47850701950`：Unit/build 与 Browser E2E SUCCESS。
  - Native run `47850148998`：Android ARM64 smoke 已进入 APK 构建；Windows 仍在安装固定版本 Tauri CLI；signed release SKIPPED。main Native 尚 IN_PROGRESS。
- PR #100 Head `5db9ff06934f8c3d5dafdaca385d471a37c391c1`：Frontend Unit/build 与 Browser E2E 均 SUCCESS；Native Windows / Android smoke IN_PROGRESS；signed release SKIPPED。
- PR #101 Head `84beb0e4b7c2519740d9313792c2ea9a843e8607`：Frontend Unit/build 与 Browser E2E 均 SUCCESS；新增的“刷新失败保留并标记旧快照 stale、禁止加入基金”浏览器 E2E 已通过；Native Windows / Android smoke IN_PROGRESS；signed release SKIPPED。
- 两条 PR 均无失败 Job；Native 完成前不合并。


### 2026-12-07 23:xx UTC+8：main 验收终态与 P2 三分支并行
- main SHA `f73565f4717a54b87bba87d57151180cccdc0322`：
  - Frontend run `47850148877` 与 `47850701950`：Unit/build、Browser E2E 均 SUCCESS。
  - Native run `47850148998`：Windows installer SUCCESS；Android ARM64 ephemeral smoke SUCCESS；Android signed release 条件性 SKIPPED。
  - 该 main SHA 的全部适用 CI 已 SUCCESS；不代表真实全市场行情或本地 Tauri 实机验收通过。

### PR #100 / #101 Native 轮询
- PR #100 Head `5db9ff06934f8c3d5dafdaca385d471a37c391c1`：
  - Frontend run `47850928209`：Unit/build、Browser E2E SUCCESS。
  - Native run `47850928496`：Android ARM64 smoke 正在 Build ARM64 APK；Windows installer 正在 Test and build；signed release SKIPPED。
- PR #101 Head `84beb0e4b7c2519740d9313792c2ea9a843e8607`：
  - Frontend run `47850936808`：Unit/build、Browser E2E SUCCESS。
  - Native run `47850936892`：Android ARM64 ephemeral smoke SUCCESS；Windows installer 正在 Test and build；signed release SKIPPED。
- 两个 PR 当前均无失败 Job，Native 未全部终态前不合并。

### PR #102：取消不计为行情失败
- PR #102：<https://github.com/just2512/fund-boll-ledger/pull/102>；branch `fix/p2-cancel-not-counted-as-failure-main-f73565`。
- Base `f73565f4717a54b87bba87d57151180cccdc0322`；Head `358a25c1c1df229cda7874cd95289656a223be46`；mergeable true。
- 独占 `src/etf-screener/manual-scan.ts` 和新增 `src/etf-screener/manual-scan.progress.test.ts`。
- 修复 worker catch 将用户主动取消也增加 failed 的计数错误；现在只在当前标的 AbortSignal 未取消时计入 failed。新回归断言取消后 completed=1、failed=0。
- Frontend run `47852467816`：Unit/build、Browser E2E 均 SUCCESS；Native run `47852468479`：Windows / Android ARM64 smoke IN_PROGRESS；signed release SKIPPED。

### PR #103：历史短页后继续补齐
- PR #103：<https://github.com/just2512/fund-boll-ledger/pull/103>；branch `fix/p2-continue-history-after-short-page-main-f73565`。
- Base `f73565f4717a54b87bba87d57151180cccdc0322`；Head `5089f6e4c49e5f0b5da6fe7eac4fe5ad90984378`；mergeable true。
- 独占 `src/etf-screener/eastmoney-scan-source.ts` 与对应测试。
- 修复全量历史抓取把少于 1000 根的非空页当作历史终点的问题；现在继续向更早日期请求，直到遇到空页或达到原有 2500 根缓存 / 历史上限；增量仍只请求最新一页。
- 新增 1000 根 + 200 根短页 + 空页用例，验证得到 1200 根，而不是在第二页提前停止。
- Frontend run `47853078148`：Unit tests 与 Browser E2E 正在执行；Native run `47853078179`：Windows / Android 正在执行；signed release SKIPPED。

### 当前并行结构与集成纪律
- PR #100 独占 `manual-scan.test.ts`。
- PR #101 独占 `ScannerPage.tsx` 与手动刷新 E2E。
- PR #102 独占 `manual-scan.ts` 与新增 progress test。
- PR #103 独占 `eastmoney-scan-source.ts` 与其单测。
- 四项代码改动文件所有权互不重叠，均从 main `f73565f...` 建立。
- 各 PR 最新 Head 的 Frontend + Native 适用 Job 全部成功前不合并。一个 PR 合并后，其他 PR 如 base 落后或不可合并，必须从新 main 重建分支/PR并重新验收，不能复用旧 Head 的 CI。


### 2026-12-07 UTC+8：PR #101 合并 / P2 三项新基线重建

#### PR #101 已进入 main
- PR #101 exact Head `84beb0e4b7c2519740d9313792c2ea9a843e8607`：Frontend Unit/build + Browser E2E SUCCESS；Native Windows installer + Android ARM64 ephemeral smoke SUCCESS；signed release SKIPPED。
- PR #101 已 squash merge，merge/main SHA：`13e2199d0d9e834501d9c0126fae67367eb142ea`。
- 生产行为：手动刷新失败时保留上次成功快照并标记 stale；过期时禁用逐行 / 批量加入基金；成功刷新 / 加载新快照清除 stale；取消不标为失败。

#### PR #100 / #102 / #103 旧基线替换
- PR #101 合并后，旧 PR #100、#102、#103 的 base `f73565f...` 落后并被 GitHub 标记 mergeable=false；没有强行合并。
- 三项改动已分别复制到新 main `13e2199d0d9e834501d9c0126fae67367eb142ea` 的独立分支，并关闭旧 PR。关闭表示基线替换，不表示旧 Head 测试失败。

#### 三条新基线 PR
- PR #104：<https://github.com/just2512/fund-boll-ledger/pull/104>；base `13e2199d0d9e834501d9c0126fae67367eb142ea`；Head `22286218500ff6a72945ed87a7730991696f64c3`；独占 `src/etf-screener/manual-scan.test.ts`。Frontend Unit/build SUCCESS，Browser E2E IN_PROGRESS；Native Windows / Android IN_PROGRESS；signed release SKIPPED。
- PR #105：<https://github.com/just2512/fund-boll-ledger/pull/105>；base 同上；Head `d7f8a72cf65e8f35a3f909193cc6077c3e47b92e`；独占 `manual-scan.ts` 和新增 `manual-scan.progress.test.ts`。修复 user Abort 时 failed 不应增加；FrontEnd Unit/build SUCCESS，Browser E2E IN_PROGRESS；Native Windows / Android IN_PROGRESS；signed release SKIPPED。
- PR #106：<https://github.com/just2512/fund-boll-ledger/pull/106>；base 同上；Head `34065872af2f853e517fb3e13a6e496d11424d8f`；独占 `eastmoney-scan-source.ts` 与对应测试。修复非空短历史页不应被当作历史终点；全量历史继续按日期向前请求，直到空页或达到已有 2500 根上限；增量路径不变。Frontend Unit/build SUCCESS，Browser E2E IN_PROGRESS；Native Windows / Android IN_PROGRESS；signed release SKIPPED。
- PR #104/#105/#106 当前均 base 为最新 main、mergeable=true；文件所有权不重叠。必须以本轮新 Head 的完整 Frontend + Native Job 终态决定合并。

#### 新 main CI 状态
- main SHA `13e2199d0d9e834501d9c0126fae67367eb142ea`：Frontend run `47853844164` 的 Unit/build + Browser E2E SUCCESS；Native run `47853735265` 中 Windows / Android ARM64 smoke 仍 IN_PROGRESS，signed release SKIPPED。main 全部适用 CI 尚未终态。


### PR #106 E2E 失败定位与新 Head 修正（保留旧失败证据）
- 原 Head `34065872af2f853e517fb3e13a6e496d11424d8f` 的 Frontend Unit/build SUCCESS，但 Browser E2E FAILURE（run `47854112480`）。日志显示原有两条手动扫描 E2E 都超时，断言无法看到“扫描完成”。
- 根因：分页生产逻辑现在会在短非空页后继续请求更早历史；原浏览器 mock 无论请求 URL 中的 `end` 参数为何，始终返回同一批 120 根 K 线，使测试桩没有模拟后续历史页 / 空页终点。
- 已在 PR #106 分支修正两处 K 线 mock：`end=20500101` 的首次请求返回 120 根历史；更早页请求返回空 `klines`，使生产分页在明确空页处结束。生产分页行为没有回退。
- 新 Head：`5194828ce688544fe86102ea891479e67248918f`；当前 PR #106 文件为 `eastmoney-scan-source.ts`、对应测试及 `e2e/scanner-manual-refresh.spec.ts`。
- 新 Head Frontend run `47855629755`（Unit/build + Browser E2E）与 Native run `47855629624` 已启动；最后轮询时 Unit/build 在 benchmark、Browser E2E 在安装 Chromium、Windows / Android Native 仍在执行；signed release SKIPPED。必须等新 Head 终态，旧失败 run 保留且不用于新 Head 的验收。


### 2026-12-07 UTC+8：PR #106 新 Head E2E 复验成功
- PR #106 新 Head `5194828ce688544fe86102ea891479e67248918f`：
  - Frontend run `47855629755`：Unit/build SUCCESS；Browser E2E SUCCESS（包含前一 Head 曾因 mock 不模拟后续历史页而超时的两条扫描用例）。
  - Native run `47855629624`：Windows / Android ARM64 smoke 仍 IN_PROGRESS（最后轮询均在安装固定版本 Tauri CLI）；signed release SKIPPED。
  - 原 Head `34065872...` E2E FAILURE 已保留为历史记录，不影响新 Head；新 Head 的 Frontend E2E 已成功。
- PR #105 Head `d7f8a72cf65e8f35a3f909193cc6077c3e47b92e`：Frontend Unit/build + Browser E2E SUCCESS；Native Windows installer SUCCESS；Android ARM64 smoke IN_PROGRESS（Build ARM64 APK）；signed release SKIPPED。
- PR #104 Head `22286218500ff6a72945ed87a7730991696f64c3`：Frontend Unit/build + Browser E2E SUCCESS；Native Windows installer / Android ARM64 smoke IN_PROGRESS（Windows Test and build、Android Build ARM64 APK）；signed release SKIPPED。
- main SHA `13e2199d0d9e834501d9c0126fae67367eb142ea` 的 Frontend Unit/build + Browser E2E、Native Windows installer + Android ARM64 smoke 均 SUCCESS；signed release SKIPPED。该 SHA 的适用 CI 已终态成功。


### 2026-12-07 UTC+8：Native CI 重复工具链安装成本优化（PR #107）
- PR #107：<https://github.com/just2512/fund-boll-ledger/pull/107>；branch `perf/ci-cache-pinned-tauri-cli-main-13e2199`。
- Base `13e2199d0d9e834501d9c0126fae67367eb142ea`；Head `23106ef2a48321eb40a7eb1b4b7d0673f5e49073`；当前 mergeable=true。
- 独占文件：`.github/workflows/native-build.yml`。
- 当前三个 Native job 每次都重复 `cargo install tauri-cli --version 2.11.4 --locked`，Windows / Android 多分支并行时会反复编译同一个固定 CLI，造成明显等待。
- 新增按 runner OS、Rust 编译器版本、Tauri CLI 2.11.4 分键的已安装 `cargo-tauri` 二进制缓存；仅缓存命中时跳过该安装步骤，缓存未命中仍执行原锁定安装。Windows、Android smoke、Android signed release 构建及全部验收 job 均保留，不降低门槛。
- 最新 Head Frontend run `47856629678` 仍 IN_PROGRESS（Unit/build 当前位于 benchmark；Browser E2E 正在安装 Chromium）。尚未看到该 PR Head 的 Native workflow run，需继续核对是否由 workflow 路径过滤触发；不得将缺少 Native 运行记成 PASS。


### 2026-12-07 UTC+8：PR #104 合并 / 后续三项新基线重建

#### PR #104 已合并
- PR #104 exact Head `22286218500ff6a72945ed87a7730991696f64c3`：Frontend Unit/build + Browser E2E SUCCESS；Native Windows installer + Android ARM64 ephemeral smoke SUCCESS；signed release SKIPPED。
- PR #104 已 squash merge，merge SHA / 新 main：`a362e96af411c7ff520d30952998b6773bad8a66`。
- 加入回归测试：已完成 ETF 的独立历史缓存，在扫描取消后保留；下一次手动刷新继续复用并获取尾部增量。测试不代表 Tauri IndexedDB 跨重启实机验收。

#### 旧 PR #105 / #106 / #107 基线替换
- PR #104 合并后旧 PR 的 base `13e2199...` 落后，GitHub 对旧 PR #105/#106/#107 返回 mergeable=false；未强行合并。
- 三项工作分别移植到新 main `a362e96af411c7ff520d30952998b6773bad8a66` 的独立分支，并关闭旧 PR。旧记录保留，关闭只代表基线替换。

#### 当前新 PR
- PR #108：<https://github.com/just2512/fund-boll-ledger/pull/108>；base `a362e96...`；Head `5ed6fa8a276e70e026463fa7d4f12e5b97b8f095`；只改 `manual-scan.ts` 与新增 `manual-scan.progress.test.ts`；取消的标的不得计入行情失败数。
- PR #109：<https://github.com/just2512/fund-boll-ledger/pull/109>；base `a362e96...`；Head `98a35a5fb0d6adf4d6ff1d151aaf85306f680c09`；改 `eastmoney-scan-source.ts`、对应单测及手动扫描 E2E mock；短非空历史页后继续分页，直到空页或达到 2500 根上限。
- PR #110：<https://github.com/just2512/fund-boll-ledger/pull/110>；base `a362e96...`；Head `e116075cde6fb611aa5212a4e544b8f32abe536b`；只改 `.github/workflows/native-build.yml`，为 Tauri CLI 2.11.4 的安装二进制按 runner OS / Rust 版本缓存；不跳过后续 Windows / Android 构建。
- 三条 PR 文件所有权互不重叠，均从新 main 建立，当前 GitHub 均报告 mergeable=true。各自最新 Head CI 均已启动，尚未达到合并门槛。

#### PR #106 新 Head E2E 旧失败纠正
- PR #106 旧 Head `34065872...` 的 E2E 失败根因及修正记录见上一节；新 Head `5194828...` 的 Unit/build、Browser E2E 已 SUCCESS；Native仍运行中。PR #109 是该修复的新 main 基线副本。


### 2026-12-07 UTC+8：PR #110 Native Workflow YAML 失败修正
- PR #110 初始 Head `e116075cde6fb611aa5212a4e544b8f32abe536b` 的 push 触发 Native run `47857401589` FAILED，GitHub 返回该 run `total_count=0`，没有创建任何 job。
- 根因：缓存步骤被插入到 Android 的 `dtolnay/rust-toolchain@stable` 与其 `with: targets: aarch64-linux-android` 中间，导致 Android 原有 `with` 块错误地附在 cache action 下，整个 Native workflow YAML 无效。
- 已修正两个 Android job 的步骤顺序：Rust toolchain 的 `with.targets` 重新紧跟 toolchain action；缓存步骤放在其后。Windows job 原步骤不受影响。
- 修正后的新 Head：`5588020073261899d23d0f57035f5d1f4a55bca7`。
- 新 Head Native run `47858087394` 已成功创建 Windows、Android smoke 两个 job（不再是零 job 的 workflow parse failure），当前仍 IN_PROGRESS；Frontend run `47858087362` 当前仍 IN_PROGRESS。旧 Head 的 Native failure 记录保留，不用于新 Head 验收。

### 新基线 PR #108 / #109 / #110 当前 CI
- main `a362e96af411c7ff520d30952998b6773bad8a66`：Frontend Unit/build + Browser E2E SUCCESS；Native Windows / Android smoke IN_PROGRESS；signed release SKIPPED。
- PR #108 Head `5ed6fa8a276e70e026463fa7d4f12e5b97b8f095`：Frontend Unit/build + Browser E2E SUCCESS；Native Windows / Android smoke IN_PROGRESS；signed release SKIPPED。
- PR #109 Head `98a35a5fb0d6adf4d6ff1d151aaf85306f680c09`：Frontend Unit/build + Browser E2E SUCCESS；Native Windows / Android smoke IN_PROGRESS；signed release SKIPPED。
- PR #110 Head `5588020073261899d23d0f57035f5d1f4a55bca7`：Frontend Unit/build / Browser E2E IN_PROGRESS；Native Windows / Android smoke IN_PROGRESS；signed release SKIPPED。
- 三条 PR 以当前 main 为 base 且互不重叠，mergeable=true；需各自最新 Head 适用 CI 全部成功后再合并。


### 2026-12-07 UTC+8：PR #108 / #109 / #110 Frontend 复验进展
- PR #108 Head `5ed6fa8a276e70e026463fa7d4f12e5b97b8f095`：Frontend Unit/build + Browser E2E 均 SUCCESS；Native Windows / Android smoke 仍 IN_PROGRESS；signed release SKIPPED。
- PR #109 Head `98a35a5fb0d6adf4d6ff1d151aaf85306f680c09`：Frontend Unit/build + Browser E2E 均 SUCCESS；Native Windows / Android smoke 仍 IN_PROGRESS；signed release SKIPPED。
- PR #110 最新 Head `5588020073261899d23d0f57035f5d1f4a55bca7`：Frontend Unit/build + Browser E2E 均 SUCCESS；Native Windows / Android smoke 仍 IN_PROGRESS；signed release SKIPPED。
- PR #110 新 Head Native run `47858087394` 已创建三个 job；Windows / Android smoke 正在安装固定版本 Tauri CLI。两个 job 的 “Identify Rust toolchain” 与 “Cache pinned Tauri CLI” 步骤均 SUCCESS；首次缓存未命中，安装步骤按设计执行。缓存能否缩短后续 main / PR Native 安装，以合并后 main 的 cache hit 为准。
- main SHA `a362e96af411c7ff520d30952998b6773bad8a66`：Frontend Unit/build + Browser E2E SUCCESS；Native Windows / Android smoke 仍 IN_PROGRESS；signed release SKIPPED。


## 2026-12-08 UTC+8：P2 批量小修复合并与 P1 证券状态正确性

### PR #108 已合并（P2）
- 原 base：`a362e96af411c7ff520d30952998b6773bad8a66`；Head：`5ed6fa8a276e70e026463fa7d4f12e5b97b8f095`。
- 改动：扫描请求因用户取消而抛错时，不增加 ETF 行情失败数；取消任务仍计入 completed，保持进度语义。
- PR #108 Frontend run `47857508978`（Unit/build + Browser E2E）SUCCESS；Native run `47857508876`（Windows installer + Android ARM64 smoke）SUCCESS；signed release SKIPPED。
- squash merge SHA / 新 main：`73abb75e423d0846040e52da3e7e8bb47317c197`。
- 合并后 main Frontend run `47948696112`、Native run `47948695956` 已启动；最近轮询 Frontend 和 Native 均 IN_PROGRESS，其中 Native Windows / Android 在安装固定版本 Tauri CLI，signed release SKIPPED。合并后 main 尚未全部终态。

### 旧 PR #109 / #110 基线替换
- #108 合并后旧 PR #109、#110 的 base `a362e96...` 落后；未强行合并。
- 旧 #109/#110 已关闭，仅代表基线替换；其原 Head 的 CI 不用于新分支验收。
- PR #111、#112 在新 main `73abb75...` 上重建，变更范围不重叠。

### 当前并行 PR（均 base = `73abb75e423d0846040e52da3e7e8bb47317c197`，mergeable=true）
- PR #111：`fix/p2-continue-history-after-short-page-main-73abb75`；Head `7cc1032a96cc02f2be0800b5491668b553b8b640`。
  - 独占 `eastmoney-scan-source.ts`、对应 parser 测试、`e2e/scanner-manual-refresh.spec.ts`。
  - 生产修复：短的非空历史页不再被误判为历史末端；继续按游标分页，直到空页或达到 2500 根上限。保留同源不复权、重叠冲突校验。
  - Frontend run `47949008886`、Native run `47949009056` 已启动，最近轮询均 IN_PROGRESS；signed release SKIPPED。
- PR #112：`perf/ci-cache-pinned-tauri-cli-main-73abb75`；Head `e2f88cbc02ddd56fbe5bf0c0f8fc6ddec08ecaf9`。
  - 独占 `.github/workflows/native-build.yml`。
  - 为固定 Tauri CLI 安装二进制做 OS / Rust compiler / CLI version 分键缓存；缓存未命中继续原锁定安装，不删减任何构建门禁。
  - Frontend run `47949011539`、Native run `47949011888` 已启动，最近轮询均 IN_PROGRESS；signed release SKIPPED。
- PR #113：`fix/p1-block-unverified-instrument-status-main-73abb75`；Head `d250421abc5904a4eaa26b05210f97540fdca4c8`。
  - 独占 `strategy-readiness.ts`、`etf-strategy-adapter.ts` 及对应测试。
  - 修复 P1 状态安全门槛：策略执行前必须显式证明 `instrumentStatus=active`；`unknown` / `suspended` / `delisted` / `stale` 返回带原因 UNKNOWN，不可产生正常 MATCH。不能从证券列表出现推断 active。
  - 当前 Eastmoney ETF 列表将状态标为 unknown，因此该修复会让这些标的暂时处于“无法判断”，直至在市状态证据通过；这符合手册，不应放宽为 active。
  - Frontend run `47949020262`、Native run `47949020091` 已启动，最近轮询均 IN_PROGRESS；signed release SKIPPED。

### 本轮主线和范围判断
- 最新 main：`73abb75...`。前端和 Native 的合并后 main CI 尚在执行；以该 SHA 的 run `47948696112` / `47948695956` 终态为准。
- #111/#112/#113 互不重叠，允许并行实施；每条 PR 必须等待准确 Head 的 Frontend、Windows、Android smoke 全部 SUCCESS 后再合并。
- P1 的官方 SSE/SZSE ETF 列表解析仍未进入生产 Provider；在市 / 退市语义、Tauri Windows / Android 的官方源访问仍是 MISSING / UNKNOWN。不得宣称 P1 完成。
- P2 生产分页、缓存、增量、取消、失败隔离持续完善；Tauri IndexedDB 跨重启、真实全池行情与完整源覆盖仍需本地 Claude Code 实测。
- 仅处理 ETF 阶段；股票池、股票复权和 BaoStock 继续冻结。没有定时扫描、后台调度、飞书推送或股票账本写入。


### 2026-12-08 UTC+8：PR #111 / #112 / #113 CI 轮询增量
- main `73abb75e423d0846040e52da3e7e8bb47317c197`：
  - Frontend run `47948696112` Unit/build + Browser E2E SUCCESS。
  - Native run `47948695956` Windows / Android ARM64 smoke 仍 IN_PROGRESS，均停留在安装固定 Tauri CLI；Android signed release SKIPPED。
- PR #111 Head `7cc1032a96cc02f2be0800b5491668b553b8b640`：Unit/build SUCCESS；Browser E2E IN_PROGRESS；Windows / Android smoke IN_PROGRESS；signed release SKIPPED。
- PR #112 Head `e2f88cbc02ddd56fbe5bf0c0f8fc6ddec08ecaf9`：Unit/build SUCCESS；Browser E2E IN_PROGRESS；Windows / Android smoke IN_PROGRESS；signed release SKIPPED。
- PR #113 Head `d250421abc5904a4eaa26b05210f97540fdca4c8`：Unit/build SUCCESS；Browser E2E IN_PROGRESS；Windows / Android smoke IN_PROGRESS；signed release SKIPPED。
- 三条 PR 当前均 base `73abb75...`、mergeable=true，无失败 Job；尚未满足合并门槛。
- 原生 CI 的长耗时主要集中在安装固定版本 Tauri CLI；PR #112 的缓存首次运行仍需 miss + 安装，是否改善后续构建以合并后的 main 后续 Native run cache-hit 证据判断。


## 2026-12-08 UTC+8：#112 合并、#114/#115 新基线并行验收及 P1 宿主审计

### PR #112 合并与 main 后置 CI
- PR #112（Tauri CLI 固定版本缓存）已 squash merge；merge SHA / 新 main：`ea875e926c4ffcb38ee70814b04bb7da22c94eab`。
- 旧 main `73abb75e423d0846040e52da3e7e8bb47317c197` 的合并后 CI 已终态：Frontend `47948696112` SUCCESS；Native `47948695956` Windows installer SUCCESS、Android ARM64 ephemeral smoke SUCCESS；Android signed release SKIPPED。
- 新 main `ea875e9...` 的后置 CI：Frontend run `47951674896` Unit/build + Browser E2E SUCCESS；Native run `47951674704` Windows / Android smoke 最近轮询仍 IN_PROGRESS，signed release SKIPPED。必须继续轮询该准确 SHA。
- PR #112 首次 Windows / Linux Tauri CLI cache key 均 MISS，按设计执行固定版本安装；不能据此声称已节省时间。后续新 main / PR run 必须看到 Tauri CLI cache hit 才能证明优化效果。npm cache hit 与 Tauri CLI cache 是不同缓存。

### 旧基线 PR 迁移
- #112 合并后，旧 PR #111、#113 的 base `73abb75...` 落后并返回 mergeable=false；未强行合并。两者已评论说明后关闭，代码迁移到新 main 基线独立 PR。
- 旧 #111 Android job `147081840230` 曾因 Maven Central 对 Kotlin 2.0.21 artifacts 返回 HTTP 429 而失败（Rust 编译已成功）；已重跑该 job，run `47949009056` 当前重试仍 IN_PROGRESS。旧 PR 已关闭，其旧 SHA CI 不作为新 PR 的验收证据。

### 新基线并行 PR（base 均为 `ea875e926c4ffcb38ee70814b04bb7da22c94eab`）
- PR #114：branch `fix/p2-continue-history-after-short-page-main-ea875e9`；Head `d838c75c6db896fe1193371ddb1dc4904f8bb928`；仅改 `eastmoney-scan-source.ts`、对应单测、手动扫描 E2E。Compare：ahead 1 / behind 0；mergeable=true。Frontend run `47951858569` Unit/build SUCCESS、Browser E2E IN_PROGRESS；Native run `47951858539` Windows / Android smoke IN_PROGRESS；signed release SKIPPED。
- PR #115：branch `fix/p1-block-unverified-instrument-status-main-ea875e9`；Head `10884c71783513a43fe012a8d307208068e271b9`；仅改 strategy readiness、ETF adapter 与对应单测。Compare：ahead 1 / behind 0；mergeable=true。Frontend run `47951922528` Unit/build SUCCESS、Browser E2E IN_PROGRESS；Native run `47951922778` Windows / Android smoke IN_PROGRESS；signed release SKIPPED。
- #114 与 #115 文件集合不重叠，允许并行验收；必须等待每条 PR 最新 Head 的 Frontend、Windows installer、Android ARM64 smoke 全部 SUCCESS 后再合并。合并后验证新 main SHA 的 CI。

### P1 当前源码审计（不是阶段 PASS）
- 当前生产 ETF 池仍由 `manual-scan.ts` 调用 `fetchEastmoneyEtfUniverse()`；该数据源将 assetClass、marketScope、listingDate、instrumentStatus 保守标为 unknown。
- `official-universe.ts` 有 SSE / SZSE 响应 parser、字段规范化和官方 / Eastmoney 差异比较纯函数，但没有生产 fetch/provider 调用链；SSE / SZSE 列表尚未接入生产 ETF 池。
- Tauri 当前 `src-tauri/Cargo.toml` 仅有 Tauri、Dialog、FS 依赖；`src-tauri/src/lib.rs` 仅注册 Dialog / FS 插件，没有 HTTP 插件或行情 native command；`src-tauri/capabilities/default.json` 也未声明 HTTP 插件权限。现有 WebView fetch 对官方域名的 Windows / Android CORS 与实机可用性仍未验证。不得自行添加 Node / Python sidecar、云服务或推断官方列表等于 active。
- 因此 P1 官方列表生产接入、在市 / 停牌 / 退市状态证据、Tauri Windows / Android 官方源访问仍为 MISSING / UNKNOWN / BLOCKED；#115 合并只能修复 fail-closed，不代表 P1 完成。

### 范围回归与后续执行约束
- 当前 ETF 闭环基础能力已存在：池获取、同源不复权日线、周月聚合、复用 MACD、条件筛选、结果 / 进度 / 失败展示、ETF 主动导入；P2 已有 IndexedDB 独立缓存、增量重叠校验、每标的失败隔离、取消和完成标的缓存复用。以上仍需真实全池与 Tauri 实机验收，不能因单测 / mock 视为完全交付。
- 不再扩展 P7 / P9、股票池、BaoStock、定时任务、后台调度、飞书推送或额外常驻基础设施。下一步只补 ETF P1 必需证据及 P2 已定义的缺口；同一需求已有实现时先复用，不新建第二套。
- 本轮不改变 DB schema、Fund / Trade / Snapshot 或现有账本备份结构。真实全池数据、Windows / Android Tauri 运行与 IndexedDB 跨重启仍交由本地 Claude Code 验证；GitHub CI 不替代实机数据验收。


### 2026-12-08 UTC+8：新基线 CI 再轮询
- main `ea875e926c4ffcb38ee70814b04bb7da22c94eab`：Frontend run `47951674896` Unit/build + Browser E2E SUCCESS；Native run `47951674704` Windows installer 与 Android ARM64 smoke 仍 IN_PROGRESS（当前均在固定 Tauri CLI 安装步骤）；signed release SKIPPED。
- PR #114 Head `d838c75c6db896fe1193371ddb1dc4904f8bb928`：Frontend run `47951858569` Unit/build + Browser E2E 均 SUCCESS；Native run `47951858539` Windows / Android smoke IN_PROGRESS；signed release SKIPPED。
- PR #115 Head `10884c71783513a43fe012a8d307208068e271b9`：Frontend run `47951922528` Unit/build + Browser E2E 均 SUCCESS；Native run `47951922778` Windows / Android smoke IN_PROGRESS；signed release SKIPPED。
- 上述三个 Native run 的日志下载在 job 尚未结束时返回 BlobNotFound，不能据此推断失败原因；继续以 job 状态轮询。
- #114 / #115 当前仍需等 Windows installer 与 Android smoke SUCCESS 才具备合并条件。


## 2026-12-08 UTC+8：PR #114 合并、P1 安全门槛与 P2 分页级续跑并行开发

### PR #114 已合并（P2 分页终止条件）
- PR #114 Head `d838c75c6db896fe1193371ddb1dc4904f8bb928`；Front run `47951858569` Unit/build + Browser E2E SUCCESS；Native run `47951858539` Windows installer + Android ARM64 smoke SUCCESS；signed release SKIPPED。
- squash merge SHA / 当前 main：`8dd3962827e24d5ab2d4520a3debb0239ac6d7f4`。
- 代码修复：东方财富历史分页遇到非空短页继续取更早数据；空页或达到 2500 根上限才终止；保留原同源、不复权和分页冲突校验。
- 合并后 main Frontend run `47954689104` Unit/build + Browser E2E SUCCESS；Native run `47954689284` Windows installer + Android ARM64 smoke SUCCESS；signed release SKIPPED。

### PR #116：P1 未验证证券状态禁止正常 MATCH（并行分支）
- Base `8dd3962827e24d5ab2d4520a3debb0239ac6d7f4`；Head `f29f250ba417f5816022836890bd65376d3185f8`；4 个独占文件：strategy readiness、ETF adapter 和两份对应测试。
- Frontend run `47954767244` Unit/build + Browser E2E SUCCESS；Native run `47954767267` Windows installer SUCCESS，Android ARM64 smoke 最近轮询仍 IN_PROGRESS；signed release SKIPPED。
- 旧 PR #115 因 #114 合并后 base 落后而关闭，原有代码迁移到 #116，没有扩大范围。#116 未通过 Android smoke 前不得合并。

### PR #117：P2 按已验证分页段持久化并断点续跑（与 #116 文件独立）
- Base `8dd3962827e24d5ab2d4520a3debb0239ac6d7f4`；最新 Head `e952889c15d8b4756b31a2e0d4119597b907ac48`；branch `fix/p2-page-level-history-resume-main-8dd3962`。
- 仅改 `history.ts`、`eastmoney-scan-source.ts`、`manual-scan.ts` 及三份对应测试；没有改账本 DB schema、Fund / Trade / Snapshot、Tauri 插件、Provider、股票或后台任务。
- 设计：每个验证通过的东方财富不复权历史页写入累计 bars 和更早页 end cursor；取消或请求失败后，下一次手动刷新从该 cursor 恢复；缓存重叠增量路径不变；旧的完整缓存记录缺少新字段时仍按 completed 读取；空页或 2500 根上限才标记完整。
- 首个 Head `2120513f6faad726f29d3de635c0a0f41ae55e36` 的 Unit CI 发现 3 项测试/类型问题：测试引用错误的旧 manifest helper、回调推断返回 number、原有缓存测试导入重复。已修复并提交最新 Head `e952889...`；不能拿旧 Head 的失败覆盖最新 Head，也不能将新 Head 尚未完成的 CI 写成 PASS。
- 最新 Head Frontend run `47955705666`、Native run `47955705677` 均已创建；最新轮询 Frontend Unit/build + Browser E2E IN_PROGRESS，Windows / Android smoke IN_PROGRESS，signed release SKIPPED。以最新 Head 对应 run 终态为准。
- PR #117 与 #116 文件集合不重叠，允许并行开发 / CI。需等两条 PR 各自准确 Head 的 Frontend、Windows、Android ARM64 smoke 全部 SUCCESS 后再小批量集成。

### 缓存优化后续运行实证
- main `8dd3962...` Native run `47954689284` Windows installer SUCCESS；日志显示 Tauri CLI 缓存键 `Windows-tauri-cli-2.11.4-rustc-1.100.1-(20ddd0171-2026-11-25)` 命中并恢复，`Install pinned Tauri CLI` 因缓存命中跳过。此证据说明 #112 的固定 Tauri CLI 缓存已在后续 Windows job 生效；不能把 npm cache hit 当作 Tauri CLI cache 证据。
- 同一 main SHA 的 Android ARM64 smoke SUCCESS；Native signed release SKIPPED。

### 当前剩余边界
- P1 官方 SSE / SZSE parser 仍未进入生产 ETF 池，当前行情列表仍将 instrumentStatus 标为 unknown；#116 只建立 fail-closed 安全门槛，不能代表官方池和 active 状态数据已完成。
- Tauri 仍缺少官方源 native HTTP command / provider 接入证据。不能从浏览器 fixture 或 parser 单测推导 Windows / Android 官方数据可访问。
- P2 #117 若通过 CI，也只证明确定性分页续跑行为。真实全 ETF 历史覆盖、限流/源修订实测、Tauri IndexedDB 跨重启和设备运行仍需本地 Claude Code 验证。
- 股票扩展、BaoStock、股票复权、定时扫描、后台调度、飞书推送和股票账本写入继续冻结。


## 2026-12-08 UTC+8：PR #116 合并及 P2 续跑任务迁移到最新 main

### PR #116 已合并（P1 安全门槛修复）
- PR #116 Head `f29f250ba417f5816022836890bd65376d3185f8`：Frontend run `47954767244` Unit/build + Browser E2E SUCCESS；Native run `47954767267` Windows installer + Android ARM64 smoke SUCCESS；signed release SKIPPED。
- squash merge SHA / 当前 main：`e05eab0220376354314d739add4abc66105be4ff`。
- 实际代码将 ETF row 的 instrumentStatus 传入 strategy readiness gate：仅 active 可产生正常 MATCH；unknown / suspended / delisted / stale 输出原因明确的 UNKNOWN。
- 这只是避免错误 MATCH 的安全门槛，不代表官方证券池和状态来源完成。生产池继续将未验证的 instrumentStatus 标 unknown。

### PR #116 合并后 main CI
- main Frontend run `47956021599`：Unit/build SUCCESS；Browser E2E 最近轮询 IN_PROGRESS。
- main Native run `47956021588`：Windows installer / Android ARM64 smoke 最近轮询 IN_PROGRESS；signed release SKIPPED。
- 必须以这些准确 main SHA 对应 run 的终态为准。

### P2 页级缓存断点续跑 PR #118（由旧 #117 迁移）
- 旧 PR #117 的 base `8dd3962...` 在 #116 合并后与 main 分叉（behind 1 / diverged）；没有强行合并。已评论说明并关闭旧 #117。
- 新 PR #118：<https://github.com/just2512/fund-boll-ledger/pull/118>；branch `fix/p2-page-level-history-resume-main-e05eab0`；base `e05eab0220376354314d739add4abc66105be4ff`；最新 Head `f6efef0ca4237c4a352652757916dde58ecac7bc`。
- Compare：ahead 1 / behind 0；6 文件范围不变：history / eastmoney scan source / manual scan 及三份对应测试；与 #116 的 strategy readiness 文件互不重叠；mergeable=true。
- 代码目标仍是保存已验证的同源不复权分页段和下一页旧游标；取消或错误后下次手动刷新从已保存游标续跑；旧完整缓存记录兼容；保持现有增量重叠更新，不改账本 DB / Fund / Trade / Snapshot，不加 sidecar / scheduler / provider。
- 新 PR #118 Frontend run `47956131301`、Native run `47956131237` 已创建。最近轮询：Unit/build job 已到 Complete job（尚未报告最终结论）；Browser E2E 正在安装 Chromium；Windows 正在 Verify upgrade contract；Android 正在 Install Android SDK components；signed release SKIPPED。需要继续轮询准确最新 Head。
- 旧 #117 最新 Head `e952889...` 的 Unit/build SUCCESS、Browser E2E 尚 IN_PROGRESS；该 Head 因基线落后已不再作为集成候选，不能代替 #118 的新 Head 验收。

### #112 缓存优化的有效性证据
- main SHA `8dd3962...` Native Windows run `47954689284` 已显示 Tauri CLI 缓存 key hit，恢复后 `Install pinned Tauri CLI` 步骤跳过；Windows installer SUCCESS。这证明固定 Tauri CLI cache 在后续 Windows job 实际命中；不把 npm cache 命中混作 Tauri CLI 优化证据。

### P1 官方名单生产接入仍未解除阻塞
- 官方 SSE/SZSE parser 及 normalization 仍是纯函数，没有真实 HTTP fetch/provider，也未接入 manual scan 的生产 ETF universe。
- 当前 Tauri 仍无 HTTP native command/plugin 权限；官方 source Windows/Android 请求能力尚未实证。因此继续保持 MISSING / UNKNOWN / BLOCKED；不以 fixtures/parser 测试、webview fetch 猜测或列表出现推导 active。
- 股票扩展、BaoStock、股票复权、股票账本写入、定时扫描、后台调度、飞书推送和额外 sidecar 继续冻结。


### 2026-12-08 UTC+8：main / PR #118 Frontend 终态及 SSE 官方页面现状补充
- main `e05eab0220376354314d739add4abc66105be4ff`：Frontend run `47956021599` Unit/build + Browser E2E 均 SUCCESS；Native run `47956021588` Windows installer 在 Test and build、Android ARM64 smoke 在 Build ARM64 APK，均 IN_PROGRESS；signed release SKIPPED。
- PR #118 最新 Head `f6efef0ca4237c4a352652757916dde58ecac7bc`：Frontend run `47956131301` Unit/build + Browser E2E 均 SUCCESS；Native run `47956131237` Windows installer 在 Test and build、Android ARM64 smoke 在 Build ARM64 APK，均 IN_PROGRESS；signed release SKIPPED。
- #118 与 main Native 的相关 job 已运行到原生构建步骤，最近轮询无失败 Job；只有终态 SUCCESS 才满足合并门槛。
- 当前上交所官网 ETF 页面 `https://www.sse.com.cn/assortment/fund/etf/list/` 展示主动 / 被动 ETF、股票 / 债券 / 跨境 / 商品分类；另一个上交所 ETF 基金列表 `https://etf.sse.com.cn/fundlist/` 展示基金代码、简称、扩位简称、标的指数、上市日期、最新规模、管理人字段，并在页面引用脚本 `/xhtml/js/fundlist.js?v=V3.1.2_20260630`。这是当前官方页面线索，不是该脚本请求参数或数据响应的验收证据。
- 官方 JS 文件和具体 API 响应未取得可解析内容；旧的 SSE parser 参数不得因页面存在而推定正确。SZSE 页面可确认存在，但本轮未得到可解析 live response。P1 接口参数、分页完整性、沪深差异和 listing status 仍 MISSING / UNKNOWN；不接入生产 provider，不宣称官方 universe PASS。
- 不新增 sidecar / 云服务；Tauri native HTTP command 仍须以经验证的官方请求契约为前提。真实官方接口访问与 Tauri Windows / Android runtime evidence 尚未建立。


## 2026-12-08 UTC+8：PR #118 合并及 P2 ETF 池请求超时修复并行验收

### PR #118 已合并：按分页保存与恢复
- PR #118 最新 Head `f6efef0ca4237c4a352652757916dde58ecac7bc`，base `e05eab0220376354314d739add4abc66105be4ff`；Frontend Unit/build + Browser E2E SUCCESS，Windows installer + Android ARM64 smoke SUCCESS，signed release SKIPPED。
- squash merge SHA / 新 main：`4a2da003911d1a586aba427e4af28064f20928ca`。
- 行为：首次全量历史按验证通过的页段存储累计 bars 和下一个旧分页游标；下次手动刷新从断点续跑；旧完整缓存可兼容；已有增量尾部重叠校验保留。

### #118 合并后 main CI
- main Frontend run `47959437217`：Unit/build SUCCESS、Browser E2E SUCCESS。
- main Native run `47959437356`：Windows installer 与 Android ARM64 smoke 最新轮询仍 IN_PROGRESS；signed release SKIPPED。完成定义仍需该 run 两个必要 job SUCCESS。

### PR #119：P2 ETF 池分页请求超时
- PR：<https://github.com/just2512/fund-boll-ledger/pull/119>；base `4a2da003911d1a586aba427e4af28064f20928ca`。
- branch `fix/p2-etf-universe-page-timeout-main-4a2da00`；最新 Head `b323a55638dec5193a552e9f41ee843368af12ea`；compare ahead 1 / behind 0；mergeable=true。
- 仅两文件：`src/etf-screener/eastmoney-universe.ts`、`src/etf-screener/eastmoney-universe.test.ts`；与 #118 变更文件完全不重叠。
- 缺口：历史报价请求已有 12 秒时限，但 ETF 池 clist 分页请求没有时限，网络悬挂时可能一直停留在加载池阶段。
- 修复：每个 ETF 池分页请求增加 12 秒总时限（包含该页短重试路径）；父 signal 取消仍返回取消语义，超时不会触发重试；查询参数、页大小、最大重试次数、分页完整性和去重规则不变。
- 首个 Head `ce7e88e...` 的 Unit CI 在 496 个测试通过后因测试推进假时钟时未提前挂接 rejection handler，出现 Vitest unhandled rejection，job FAILURE。已把断言 handler 提前挂接，修复提交至最新 Head `b323a556...`；首个 Head 不代表最新 Head 验收。
- 最新 Frontend run `47959819220`：Unit/build SUCCESS；Browser E2E 最近轮询 IN_PROGRESS。
- 最新 Native run `47959819081`：Windows installer、Android ARM64 smoke 最近轮询 IN_PROGRESS；signed release SKIPPED。
- 最新 Head 仍不能合并，直到最新 Frontend E2E、Windows installer、Android smoke 均 SUCCESS；合并后复核 main 新 SHA CI。

### 范围控制
- 本轮没有新建重复历史分页器，也未引入第二套 MACD / 聚合、数据库表、sidecar、云服务、定时任务或消息推送。
- P1 官方 SSE/SZSE 请求契约和 Tauri 原生 HTTP 接入仍 MISSING / UNKNOWN / BLOCKED。官方 API 请求参数未实证，不接入生产 ETF 池；unknown 状态不可产生 MATCH。
- ETF P0-P4 仍是优先主线；股票、BaoStock、股票复权及股票账本写入继续冻结。真实全市场、真实官方数据和 Tauri 实机 / IndexedDB 跨重启仍交给本地 Claude Code。


### 2026-12-08 UTC+8：#118 合并后 Native 及 #119 最新 Head 再轮询
- main `4a2da003911d1a586aba427e4af28064f20928ca`：Frontend run `47959437217` Unit/build + Browser E2E SUCCESS；Native run `47959437356` Windows installer SUCCESS，Android ARM64 smoke 仍 IN_PROGRESS（Build ARM64 APK）；signed release SKIPPED。
- PR #119 最新 Head `b323a55638dec5193a552e9f41ee843368af12ea`：Frontend run `47959819220` Unit/build + Browser E2E SUCCESS；Native run `47959819081` Windows installer 仍 IN_PROGRESS（Test and build），Android ARM64 smoke 仍 IN_PROGRESS（Build ARM64 APK）；signed release SKIPPED。
- PR #119 首个 Head `ce7e88eaa404e16191fa1b4ec2351787b41fb42e` 因测试 rejection handler 时序触发 unhandled rejection 而 Unit job FAILURE；只调整测试为在推进假时钟前挂接 rejection assertion，最新 Head 的 Unit/build 与 E2E 已成功。不得把旧 Head 的失败算作最新 Head 失败，也不得忽略最新 Head 的 Native 未终态。
- 当前 #119 base/head 仍是 `4a2da00...` / `b323a55...`，ahead 2 / behind 0，mergeable=true；只改 2 个文件，与 #118 变更无重叠。必要 Native job 全部 SUCCESS 后才可合并。


## 2026-12-08 UTC+8：PR #119 合并及 P2 两条独立修复并行开发

### PR #119 已合并：ETF 池分页超时
- PR #119 最新 Head `b323a55638dec5193a552e9f41ee843368af12ea` 的 Frontend Unit/build + Browser E2E、Windows installer、Android ARM64 smoke 均 SUCCESS；signed release SKIPPED。
- squash merge / 当前 main SHA：`5201a1dbea35650df81246646eceac0453eec5db`。
- main 合并后 Frontend run `47961295004`：Unit/build job `147124057778` SUCCESS，Browser E2E job `147124058103` SUCCESS。
- main 合并后 Native run `47961294958`：Windows installer job `147124058013` SUCCESS，Android ARM64 smoke job `147124057691` SUCCESS；signed release job `147124060821` SKIPPED。
- 上述四项必要检查全部针对准确 main SHA `5201a1d...` 终态 SUCCESS；长期签名 release 未执行，不标 PASS。

### PR #120：历史分页改为每页独立超时
- PR：<https://github.com/just2512/fund-boll-ledger/pull/120>；branch `fix/p2-history-timeout-per-page-main-5201a1d`；base `5201a1dbea35650df81246646eceac0453eec5db`；当前 Head `6592825f8eb0648d90529d9d9d103ce3817ee36b`。
- 独占文件：`src/etf-screener/eastmoney-scan-source.ts`、`src/etf-screener/eastmoney-scan-source.test.ts`；与 #121 文件不重叠。
- 代码将原先覆盖整次多页回补的 12 秒 timeout 改为逐页 12 秒；保留重试、用户取消和已验证分页 checkpoint。新增多页累计超过 12 秒但每页正常的成功测试，以及后续页挂起超时并保留上一页 checkpoint 的测试。
- 早期 Head 暴露两项测试 / 类型问题：callback 隐式返回 `Array.push()` 的 number；随后日志又发现续跑游标正则被多转义一层，导致合法 `YYYYMMDD` cursor 被拒绝。已分别修正并提交到当前 Head；不能沿用旧 Head 失败作为当前 Head 结论。
- 当前 Head Frontend run `47962510522`：Unit/build job `147128197114` SUCCESS；Browser E2E job `147128196801` IN_PROGRESS。
- 当前 Head Native run `47962510504`：Windows installer job `147128195912` IN_PROGRESS；Android ARM64 smoke job `147128196194` IN_PROGRESS；signed release job `147128198433` SKIPPED。不得合并，等待准确 Head 四项必要 job SUCCESS。

### PR #121：重试前释放失败 HTTP 响应体
- PR：<https://github.com/just2512/fund-boll-ledger/pull/121>；branch `fix/p2-release-retry-response-body-main-5201a1d`；base `5201a1dbea35650df81246646eceac0453eec5db`；当前 Head `3c5824dd973c2a8cd5650d98c14e1da29291bb37`。
- 独占文件：`src/etf-screener/eastmoney-request.ts`、`src/etf-screener/eastmoney-request.test.ts`；与 #120 文件不重叠。
- 非 2xx 响应在 retry / throw 前 best-effort cancel response body，清理失败仍保留原 HTTP 状态作为主错误；未改变 retry 状态集合、Retry-After、最大尝试次数或请求端点。
- 当前 Head Frontend run `47962070682`：Unit/build、Browser E2E 均 SUCCESS。
- 当前 Head Native run `47962070669`：Windows installer job `147126712342` IN_PROGRESS；Android ARM64 smoke job `147126711916` IN_PROGRESS；signed release job `147126714007` SKIPPED。不得沿用其他 Head 的 CI；等待准确 Head 必需 job 终态。

### 阶段和范围边界
- #120 / #121 从同一 main 基线独立并行，文件集合不重叠；当前均未合并。不得以 open PR 或 Frontend 部分成功标记任务完成。
- P0、P1、P2 阶段整体均未取得完整阶段验收证据，不标 PASS。ETF P2 的缓存生产调用链、IndexedDB 独立缓存、增量重叠、逐只失败隔离、取消、分页 checkpoint 续跑已存在；本轮只修复实际发现的请求超时作用域与 retry response 清理缺口，不新建重复缓存 / 分页设施。
- 官方 SSE / SZSE 真实请求契约、生产 ETF 池接入、instrumentStatus 有效状态证据、Tauri Windows / Android 官方源 HTTP 能力仍 MISSING / UNKNOWN / BLOCKED。
- 全 ETF 真实历史深度、源端限流 / 修订行为、Tauri IndexedDB 跨重启与 Windows / Android 实机仍待本地 Claude Code；GitHub CI / fixture 测试不能替代这些验收。
- 股票扫描、股票复权、BaoStock、股票账本写入、P7 / P9 扩展、定时扫描、后台服务、飞书推送、sidecar 均继续冻结。未调用 Desktop Commander / Remote MCP。


## 2026-12-08 UTC+8：PR #120 / #121 集成及 P2 来源级限流并行开发

### PR #120 已合并：每页历史请求超时
- PR #120 Head 6592825f8eb0648d90529d9d9d103ce3817ee36b：Unit/build、Browser E2E、Windows installer、Android ARM64 smoke 全部 SUCCESS；signed release SKIPPED。
- squash merge / main SHA：f216426372bd3d6bd64a18a443b811d9cc0e886c。
- 合并后 main Frontend run 47964359960：Unit/build job 147134435027、Browser E2E job 147134434746 均 SUCCESS。
- 合并后 main Native run 47964360053：Windows installer job 147134435137、Android ARM64 smoke job 147134435530 均 SUCCESS；signed release job 147134437581 SKIPPED。

### PR #121 已合并：重试前释放失败响应体
- PR #121 迁移至 main f216426372bd3d6bd64a18a443b811d9cc0e886c 后的最新 Head befaa52f9b2869a49a69b1215573a6b1ed231e3c：Unit/build、Browser E2E、Windows installer、Android ARM64 smoke 全部 SUCCESS；signed release SKIPPED。
- squash merge / main SHA：37f35cf0703c174a96492b2ccc6885e25cf98208。
- 行为：非 2xx response body 在 retry / throw 前 best-effort cancel；保留原 HTTP status、Retry-After、retry 状态集合和尝试次数。
- 合并后 main Frontend run 47965703852：Unit/build job 147138889964、Browser E2E job 147138889653 均 SUCCESS。
- 合并后 main Native run 47965703866：Windows installer job 147138890347 与 Android ARM64 smoke job 147138890710 最近轮询仍 IN_PROGRESS；signed release job 147138892326 SKIPPED。合并后 main Native 不能写 PASS，须继续轮询准确 SHA。

### PR #122：Eastmoney 来源级全局请求限流
- PR：https://github.com/just2512/fund-boll-ledger/pull/122；branch fix/p2-eastmoney-global-request-limit-main-f216426；base 37f35cf0703c174a96492b2ccc6885e25cf98208；当前 Head 0bf596e36dbe4ed0ef2e55a6059ad2bd2fd62b87。
- 独占文件：eastmoney-request-limit.ts、对应测试、eastmoney-scan-source.ts、eastmoney-universe.ts、对应 universe 测试；与 #121 的 eastmoney-request.ts / eastmoney-request.test.ts 不重叠。
- 缺口：主线此前只有单次扫描 worker=4 的并发限制；ETF 池分页有独立 150ms 间隔；报价 / 历史 / ETF 池入口没有共用来源级限流器。
- 改动：一个 FIFO 调度器覆盖 ETF universe、quote 和 history page，限制同一 Tauri WebView 运行时最多 4 项并行，每次操作启动至少间隔 150ms（复用原 ETF universe 间隔）；等待队列支持取消；请求超时在拿到 permit 后才启动，避免队列时间被误判为网络超时。未声明跨进程 / 多窗口限流。
- 首个 Head a797b815543ec3a533376b4826598b3fefdabf34 的 Unit CI 发现调度器 fake/real clock 回拨导致等待队列卡住、队列取消错误文本不兼容，以及原有假时钟分页测试没有计入新增 150ms 间隔。已修正调度器时钟回拨、保留 ETF 取消语义并调整分页测试时钟推进。
- 当前 Head 0bf596e... Frontend run 47966190013：Unit/build job 147140504220 SUCCESS；Browser E2E job 147140504575 IN_PROGRESS。
- 当前 Head Native run 47966190219：Windows installer job 147140503935、Android ARM64 smoke job 147140503564 IN_PROGRESS；signed release job 147140505577 SKIPPED。不得以首个 Head 失败或新 Head Frontend 部分成功替代 Native 终态。

### 当前阶段边界
- #120 和 #121 已分别合并，合并后 main f216426... 的四项必要 CI 全部 SUCCESS；#121 合并后的 main 37f35cf... Frontend 两项 SUCCESS，Native 两项仍 IN_PROGRESS。
- #122 仅为 P2 来源级调度器加固；即使该 PR 通过，也不能替代真实行情限流 / 源端修订实测。
- P2 缓存、增量、逐只失败隔离、取消、分页断点续跑均已有代码调用链；当前仍需实证全池数据和 Tauri IndexedDB 跨重启。
- 官方 SSE/SZSE 请求契约、生产 ETF 池接入和可核验 listing / instrument status 继续 MISSING / UNKNOWN / BLOCKED；不依据第三方代码仓库推导官方 API 参数或 active 状态。
- 股票扩展、BaoStock、股票复权、股票账本写入、定时扫描、后台调度、飞书推送、sidecar 仍冻结。未调用 Desktop Commander / Remote MCP。


### 2026-12-08 UTC+8：main 37f35cf 合并后 Native 验收终态
- main SHA 37f35cf0703c174a96492b2ccc6885e25cf98208：Frontend run 47965703852 的 Unit/build job 147138889964 与 Browser E2E job 147138889653 均 SUCCESS。
- 同一 main SHA Native run 47965703866：Windows installer job 147138890347 SUCCESS；Android ARM64 smoke job 147138890710 SUCCESS；signed release job 147138892326 SKIPPED。
- main 37f35cf 的四项必要检查现已全部 SUCCESS；长期签名 release 仍为 SKIPPED，不计入必要四项通过。
- PR #122 最新 Head 0bf596e36dbe4ed0ef2e55a6059ad2bd2fd62b87：Frontend Unit/build + Browser E2E 均 SUCCESS；Windows installer job 147140503935 和 Android ARM64 smoke job 147140503564 最近轮询仍 IN_PROGRESS；signed release job 147140505577 SKIPPED。不可合并，直到该准确 Head 的两项 Native job 也 SUCCESS。


## 2026-12-08 UTC+8：PR #122 全局请求限流合并及新 main CI

### PR #122 已合并：Eastmoney 来源级统一限流
- PR #122 base `37f35cf0703c174a96492b2ccc6885e25cf98208`，最新 Head `0bf596e36dbe4ed0ef2e55a6059ad2bd2fd62b87`。
- 最新 Head Frontend run `47966190013`：Unit/build job `147140504220` SUCCESS；Browser E2E job `147140504575` SUCCESS。
- 最新 Head Native run `47966190219`：Windows installer job `147140503935` SUCCESS；Android ARM64 smoke job `147140503564` SUCCESS；signed release job `147140505577` SKIPPED。
- squash merge SHA / 新 main：`ad7a205c67639211da617ec79cb0ba3ee5c087eb`。
- 改动范围 6 文件：新增 `eastmoney-request-limit.ts` 与单测；quote / history page 请求和 ETF universe page 接入共享 FIFO scheduler。当前 Tauri WebView JS runtime 内最多 4 个 provider operation in-flight，操作启动最小间隔 150ms；等待队列取消可用；12 秒网络超时从取得 permit 后起算。未声明跨进程 / 多窗口共享。
- 初次 CI 发现 fake/real clock 切换导致的队列时间状态问题、排队取消错误语义差异和定时测试未计入 150ms 间隔；均已修复于最新 Head。旧 Head 的失败不作为最新 Head 结论。

### PR #122 合并后 main 验收
- main SHA `ad7a205c67639211da617ec79cb0ba3ee5c087eb`。
- Frontend run `47967216518`：Unit/build job `147143951840` SUCCESS；Browser E2E job `147143951451` IN_PROGRESS。
- Native run `47967216669`：Windows installer job `147143952035` IN_PROGRESS；Android ARM64 smoke job `147143952317` IN_PROGRESS；signed release job `147143954458` SKIPPED。
- 新 main SHA 的 E2E、Windows、Android 尚未全部终态；因此 PR #122 的 PR-level 四项通过已成立，但 post-merge main 的四项验收尚未完成。必须继续轮询这些准确 job。

### 阶段边界
- P2 当前已有缓存调用链、增量重叠验证、分页断点续跑、逐只失败隔离、取消、单页超时、失败响应清理和来源级限流代码。全池真实数据深度、源端限流 / 修订行为、Tauri IndexedDB 跨重启仍需本地 Claude Code 实测；不能用 CI fixture 替代。
- P1 官方 SSE/SZSE 生产数据接入、可信 listing / instrumentStatus 状态及 Tauri 原生官方源访问仍 MISSING / UNKNOWN / BLOCKED。官方请求契约未实测前不接入生产 Provider，不猜测 endpoint / 参数。
- 股票扩展、股票复权、BaoStock、股票账本写入、定时扫描、后台调度、飞书推送、sidecar、P7 / P9 扩展继续冻结。


## 2026-12-08 UTC+8：ETF 手动扫描闭环复核与两条并行修复分支

### 本轮基线
- 当前 main SHA：`ad7a205c67639211da617ec79cb0ba3ee5c087eb`；本轮未修改 main。
- 该 main SHA 的 Frontend run `47967216518`：Unit/build job `147143951840` SUCCESS；Browser E2E job `147143951451` SUCCESS。
- 同一 main SHA Native run `47967216669`：Windows installer job `147143952035` SUCCESS；Android ARM64 smoke job `147143952317` SUCCESS；Android signed release job `147143954458` 按 workflow 设计 SKIPPED。当前 main 的四项必需 CI 均 SUCCESS。

### 现状复核（以当前 main 源码为准）
- ETF 手动扫描链已有 Eastmoney ETF 池、同源 `fqt=0` 日线、周/月聚合、既有 MACD、规则筛选、页面进度/失败项/取消、手动加入基金账本。
- P2 缓存已在 `runManualEtfScan` 生产调用链；包括缓存 identity、增量尾部重叠、冲突整只重取、checkpoint、单标失败隔离、取消、有界并发和来源级限流。不得重复搭建第二套缓存/分页/调度框架。全市场真实深度、Tauri IndexedDB 跨重启和源端修订仍需本地实测。
- P1 官方 SSE/SZSE parser、归一化、分类和 Eastmoney 差异适配代码已存在，但 `manual-scan.ts` 当前默认 universe 仍是 Eastmoney clist；交易所官方名单尚未接入实际生产扫描调用链。历史 316 条官方独有代码的逐项解释、listing/instrumentStatus 语义、当前有效快照仍 MISSING / UNKNOWN；不得因 Eastmoney 缺失推断退市。
- 股票多选入口和股票策略扩展尚未开始；按用户批准顺序，先完成 ETF P0-P4。BaoStock、股票复权启用、股票账本写入继续 NOT_ENABLED / UNKNOWN。

### PR #123：Tauri ETF 行情请求使用 Native HTTP
- PR：<https://github.com/just2512/fund-boll-ledger/pull/123>；branch `fix/etf-tauri-native-http-transport`；base `ad7a205c67639211da617ec79cb0ba3ee5c087eb`；当前 head `93cb5199f2a546bc295329a25742d1af7750434f`；ahead 4 / behind 0；7 个文件。
- Tauri 运行时通过 Rust-backed `tauri-plugin-http` 发出 Eastmoney 列表、报价和历史请求；浏览器/PWA 预览仍用浏览器 fetch；保留 `AbortSignal`；capability 只开放三类实际 Eastmoney endpoint。
- 插件 Rust crate 与 npm Guest 包锁定 `2.2.0`；`@tauri-apps/api` 锁定 `2.11.1` 以匹配 Rust `tauri 2.11.5` minor。首轮 CI 的 npm 包版本不存在、锁文件 integrity 编码、Tauri API minor mismatch 均已分别修正；旧 head 失败不替代当前 head 结论。
- 当前 head Frontend run `47972234383`：Unit/build job `147160897627` SUCCESS；Browser E2E job `147160897856` SUCCESS。
- 当前 head Native run `47972234268`：Windows installer job `147160897440` IN_PROGRESS；Android ARM64 smoke job `147160897095` IN_PROGRESS；signed release job `147160898956` SKIPPED。Native 未终态。
- `src-tauri/Cargo.lock` 尚未更新。执行容器无 Cargo 工具链，禁止手工伪造 lock；需由本地 Claude Code 在该分支运行 Cargo 依赖解析、提交真实 lock，并对最终 head 重跑 CI。Windows/Android 实机 Eastmoney 请求及取消行为也需本地验证。上述事项完成前 PR 不合并，未验证平台保持 UNKNOWN。

### PR #124：ETF 入账按最新 AppData 状态去重
- PR：<https://github.com/just2512/fund-boll-ledger/pull/124>；branch `fix/etf-import-latest-state-idempotency`；base `ad7a205c67639211da617ec79cb0ba3ee5c087eb`；当前 head `91aa40c4c6afc024daa634527df47521787178b3`；ahead 1 / behind 0；2 个文件。
- 在 React 状态更新器执行时重新运行 `planFundImports(rows, current.funds)`；候选 ID 在更新器外预先生成，避免 updater 内随机副作用；重复加入请求按最新账本状态幂等跳过。提示不再用旧闭包计划展示可能错误的精确新增计数。
- 当前 head Frontend run `47972518860`：Unit/build job `147161867761` SUCCESS；Browser E2E job `147161867995` SUCCESS。
- 当前 head Native run `47972518855`：Windows installer job `147161868206` IN_PROGRESS；Android ARM64 smoke job `147161867825` IN_PROGRESS；signed release job `147161869758` SKIPPED。Native 未终态。
- #124 与 #123 文件所有权不重叠。PR 保持 OPEN；未取得准确 head 的全部必需 CI 终态，不合并。

### 本轮执行边界与下一步
- 本轮仅通过 GitHub 查询、提交、PR 和 CI 推进；未调用 Desktop Commander / Remote MCP。Local Claude Code 负责 Cargo.lock、本地 Windows/Android 原生请求与取消验证，以及真实全池行情重抓。
- 不新增无调用方的基础设施。先完成 #123 原生行情 transport 阻断，再根据经本地实抓的 SSE/SZSE 原始请求与当前列表数据证据，推进官方 ETF 池实际生产接入；在真实参数、316 条差异及 listing 状态核验前不猜接口、不声明 P1 PASS。
- #123 / #124 均未合并；本轮没有新的合并后 main SHA。当前阶段 P0-P4 仍按台账既有状态管理，任何子任务 CI SUCCESS 不等于阶段整体 PASS。
- 未启用股票扩展、BaoStock、股票复权回退、股票账本写入、定时扫描、后台轮询、飞书推送或 sidecar。

## 2026-12-08 UTC+8：PR #124 集成、PR #123 重基线与 P4 状态展示并行落地

### 主线与已合并代码
- PR #124（ETF 入账基于最新 AppData 状态幂等去重）已 squash merge；merge SHA / main：`b859fe0c9e41245df3cf0a4b761725a608cfbead`。变更 `src/App.tsx` 与 `src/etf-screener/ScannerPage.tsx`；状态更新器中重新按 `current.funds` 计算导入计划，候选 ID 在更新器外生成。
- PR #124 准确 head `91aa40c4c6afc024daa634527df47521787178b3` 的 Unit/build、Browser E2E、Windows installer、Android ARM64 smoke 全部 SUCCESS；Android signed release 按 workflow 设计 SKIPPED。
- 合并后 main Frontend run `47974704722`：Unit/build job `147169125057` SUCCESS；Browser E2E job `147169125288` SUCCESS。
- 合并后 main Native run `47974704557`：Windows installer job `147169124827` SUCCESS；Android ARM64 smoke job `147169124502` 当前 IN_PROGRESS；signed release job `147169126570` SKIPPED。main 四项必需检查暂未全部终态，不标 post-merge CI PASS。

### PR #123：Tauri Native HTTP transport（重基线后继续验收）
- PR：<https://github.com/just2512/fund-boll-ledger/pull/123>；branch `fix/etf-tauri-native-http-transport`；已从原 base `ad7a205c67639211da617ec79cb0ba3ee5c087eb` 更新到当前 main `b859fe0c9e41245df3cf0a4b761725a608cfbead`。
- 更新后 head：`b2c23b4b0ab885ea8ba5a65969d1a9cfe6f132ca`；compare ahead 5 / behind 0；变更文件仍只有 7 个：package/package-lock、Cargo.toml、Tauri capability / Rust plugin registration，以及 Eastmoney request transport 与测试。P6 两个文件已来自 main，不再出现在该 PR diff。
- 更新后 Frontend run `47975006848`：Unit/build job `147170141955` SUCCESS；Browser E2E job `147170142342` SUCCESS。
- 更新后 Native run `47975006851`：Windows installer job `147170142392` 与 Android ARM64 smoke job `147170142043` 当前 IN_PROGRESS；signed release job `147170145001` SKIPPED。旧 head CI 不替代当前 head 的 Native 终态。
- 当前分支 `src-tauri/Cargo.lock` blob `48efc55a7cc8fc35bbf54e449d9e89fa8a5ee81f` 仍不含 `tauri-plugin-http`。必须由本地 Claude Code 在该分支运行 Cargo 解析并提交生成的 lock；不得手工伪造。Cargo.lock 更新后须对新的准确 head 重跑 CI。
- Windows / Android 真机的 Eastmoney HTTP 请求与 AbortSignal 取消仍需本地宿主实测；CI 构建成功不能替代真实行情请求验收。上述 lock 和实机证据补齐前 PR 不合并，相关实机状态保持 UNKNOWN。

### PR #125：P4 结果表显示 instrumentStatus（独立并行分支）
- PR：<https://github.com/just2512/fund-boll-ledger/pull/125>；branch `fix/etf-show-instrument-status-20261208`；base `b859fe0c9e41245df3cf0a4b761725a608cfbead`；head `5d69022b36d92ecbcaaa5dd2671618e620a0d8cf`；2 个文件。
- 现状核对：`EtfScanRow` 已含五态 `active / suspended / delisted / stale / unknown`，但 ScannerPage 结果表此前没有展示状态列。v1.2 手册要求结果展示 instrumentStatus；本 PR 只补 UI 展示，不创造新的状态来源或推断逻辑。
- 结果表新增五态中文显示：在市、停牌、已退市、状态过期、未知（待核验）；UNKNOWN 带说明“数据源尚未提供可核验的在市/退市状态；UNKNOWN 不表示在市”。新增 Browser E2E 校验 unknown 与 active 显示。
- 文件所有权仅 `src/etf-screener/ScannerPage.tsx` 和 `e2e/scanner.spec.ts`；与 #123 的 7 个文件完全不重叠，也未修改已合并的 #124 文件。
- Frontend run `47975346025`：Unit/build job `147171257285`、Browser E2E job `147171256725` 当前 IN_PROGRESS。Native run `47975346040`：Windows installer job `147171256921`、Android ARM64 smoke job `147171257364` 当前 IN_PROGRESS；signed release job `147171260160` SKIPPED。

### 当前并行关系与范围
- 当前开放代码 PR 是 #123（原生 HTTP）和 #125（P4 状态展示）；两个分支基线相同，修改文件不重叠，CI 并行运行。#124 已合并。
- PR #123 / #125 的当前 head 未完成必需 CI 前均不合并。旧 head 的失败 / 通过记录保留，不能覆盖更新后准确 SHA。
- P2 缓存、增量、断点续跑、单 ETF 失败隔离、取消、共享限流已有实际生产调用链；本轮不新建重复设施。官方 SSE/SZSE source parser 与差异适配已存在，但 `manual-scan.ts` 默认 universe 仍走 Eastmoney clist；官方池 production 接入、316 个历史差异解释和 instrumentStatus 来源仍 MISSING / UNKNOWN，不凭官方列表存在就推断在市。
- 股票多选、股票策略和股票复权仍后置；BaoStock NOT_ENABLED。未增加定时扫描、后台轮询、飞书推送或 Python sidecar。
- 本轮仅使用 GitHub 查询、提交、PR 与 Actions；未调用 Desktop Commander / Remote MCP。Cargo.lock 和 Windows/Android 真机请求 / 取消交由本地 Claude Code。
- P0-P4 阶段整体状态沿用台账既有门槛；PR #124 的合并、PR #123/#125 的局部 CI 都不代表 P0-P4 或 P1 整体 PASS。

## 2026-12-08 UTC+8：三条并行分支 CI 续轮询与 main 验收终态

### PR #124 合并后 main 验收完成
- main SHA `b859fe0c9e41245df3cf0a4b761725a608cfbead`。
- Frontend run `47974704722`：Unit/build job `147169125057` SUCCESS；Browser E2E job `147169125288` SUCCESS。
- Native run `47974704557`：Windows installer job `147169124827` SUCCESS；Android ARM64 smoke job `147169124502` SUCCESS；signed release job `147169126570` 按 workflow 设计 SKIPPED。
- 因此 main `b859fe0c...` 的四项必需 CI 已全部 SUCCESS；此结论只适用于该准确 main SHA，不等于 P0-P9 阶段整体完成。

### PR #123：最新 head `b2c23b4b...`
- Frontend run `47975006848`：Unit/build job `147170141955` SUCCESS；Browser E2E job `147170142342` SUCCESS。
- Native run `47975006851`：Windows installer job `147170142392` 与 Android ARM64 smoke job `147170142043` 最近轮询仍 IN_PROGRESS；signed release `147170145001` SKIPPED。
- PR 继续 OPEN，base 为 main `b859fe0...`，compare ahead 5 / behind 0。`src-tauri/Cargo.lock` 尚未包含 `tauri-plugin-http`；本地 Claude Code 生成并提交真实 lock、真机请求和取消测试完成前不得合并。UNKNOWN 保持 UNKNOWN。

### PR #125：最新 head `5d69022b...`
- Frontend run `47975346025`：Unit/build job `147171257285` SUCCESS；Browser E2E job `147171256725` SUCCESS。
- Native run `47975346040`：Windows installer job `147171256921` 与 Android ARM64 smoke job `147171257364` 最近轮询仍 IN_PROGRESS；signed release `147171260160` SKIPPED。
- PR 只改 ScannerPage 结果展示与对应 E2E；五态按现有 instrumentStatus 原样显示，UNKNOWN 明确说明不表示在市。Native 完成前不合并。

### PR #126：最新 head `6a7825c3...`
- 独立分支 `test/etf-ledger-import-end-to-end-20261208`，仅新增 `e2e/scanner-ledger-import.spec.ts`，验证同一 ETF 快速重复加入只产生一条 Fund、价格全空且不产生 Trade / PriceSnapshot。
- 当前 PR Frontend run `47975729176`：Unit/build job `147172510192`、Browser E2E job `147172511550` 最近轮询均 IN_PROGRESS。
- 同一准确 SHA 的 push Frontend run `47975705981`：Unit/build job `147172436143` SUCCESS；Browser E2E job `147172436010` IN_PROGRESS。push run 的部分通过不替代 PR run 的完整结果。
- 该变更仅是 E2E 新文件，未触发 Native App Build path；Native 原生构建不是该测试文件的直接验收项。PR 保持 OPEN，等待 PR run 的 Unit/build 与 Browser E2E 终态。

### 并行文件所有权和状态边界
- PR #123：Tauri HTTP 依赖、Rust plugin、capability、Eastmoney transport；PR #125：`ScannerPage.tsx` + `e2e/scanner.spec.ts`；PR #126：新增独立入账 E2E 文件。三条分支文件集合不重叠，均以 main `b859fe0...` 为基线。
- #123 / #125 的准确 head Native 检查仍 IN_PROGRESS；#126 的准确 head PR Frontend 检查仍 IN_PROGRESS。没有将运行中状态标为 PASS，也没有把旧 head 的结果沿用到新 head。
- P6 入账幂等生产代码已通过 PR #124 合并；#126 增补其 UI / IndexedDB / JSON 导出路径验收。P4 instrumentStatus 显示由 #125 推进。二者均不意味着 P0-P4 或 P1 整体 PASS。
- 本轮未调用 Desktop Commander / Remote MCP。Cargo.lock 和 Windows/Android 真机网络及取消行为仍由本地 Claude Code 执行；禁止伪造 lock 或将未实测平台改为 PASS。

### 2026-12-08 UTC+8：最新 Actions 状态更正
- PR #123 head `b2c23b4b0ab885ea8ba5a65969d1a9cfe6f132ca`：Frontend run `47975006848` 两项 SUCCESS；Native run `47975006851` 的 Windows installer job `147170142392` 已 SUCCESS，Android ARM64 smoke job `147170142043` 仍 IN_PROGRESS；signed release SKIPPED。
- PR #125 head `5d69022b36d92ecbcaaa5dd2671618e620a0d8cf`：Frontend run `47975346025` 两项 SUCCESS；Native run `47975346040` 的 Windows installer job `147171256921`、Android ARM64 smoke job `147171257364` 仍 IN_PROGRESS；signed release SKIPPED。
- PR #126 head `6a7825c31ffaf654ee93fa9d32d340296769e267`：PR Frontend run `47975729176` 的 Unit/build job `147172510192` 已 SUCCESS，Browser E2E job `147172511550` 仍 IN_PROGRESS；push run `47975705981` 的 Unit/build job `147172436143` SUCCESS、Browser E2E job `147172436010` 仍 IN_PROGRESS。以 PR run 终态作为 PR 合并门槛。
- 三条开放分支 compare 当前均 `behind 0`：#123 ahead 5（7 文件）、#125 ahead 1（2 文件）、#126 ahead 1（1 个新增 E2E 文件）。没有互相覆盖的文件所有权。
- main `b859fe0c9e41245df3cf0a4b761725a608cfbead` 的四项必需检查已全部 SUCCESS；Android signed release 按工作流设计 SKIPPED。

## 2026-12-08 UTC+8：#123 Native CI 终态、#125 结果字段补齐、#126 入账 E2E 修复

### PR #123（Tauri Native HTTP）
- 当前 head `b2c23b4b0ab885ea8ba5a65969d1a9cfe6f132ca`：Frontend run `47975006848` Unit/build + Browser E2E SUCCESS；Native run `47975006851` Windows installer job `147170142392` SUCCESS、Android ARM64 smoke job `147170142043` SUCCESS；signed release `147170145001` SKIPPED（按 workflow 设计）。
- 该 head 四项适用 CI 全部 SUCCESS，但仍不得合并：`src-tauri/Cargo.lock` blob `48efc55a7cc8fc35bbf54e449d9e89fa8a5ee81f` 尚无 `tauri-plugin-http` 包条目；必须由本地 Claude Code 运行 Cargo 解析生成真实锁文件，提交后对新 head 重跑 CI。
- Windows / Android 真机 Eastmoney list / quote / kline 请求与 AbortSignal 取消仍未在目标设备实测，状态 UNKNOWN。已在 PR #123 留下评论 ID `7504425494` 明确阻断。

### PR #125（P4 结果状态和问题原因显示）
- 最新 head `7baf13c6dba0891f2de27bb4b698174fac955717`，base main `b859fe0c9e41245df3cf0a4b761725a608cfbead`，2 文件：`ScannerPage.tsx`、`e2e/scanner.spec.ts`。
- 结果表现在显示现有 instrumentStatus 五态，并展示 `row.issues` 与各周期 `reason`。UNKNOWN 明确说明不是 active；没有修改数据源、状态计算、策略 MATCH 门槛或账本。
- Frontend run `47976549532`：Unit/build job `147175226124` SUCCESS；Browser E2E job `147175226494` SUCCESS。
- Native run `47976549640`：Windows installer job `147175227077` 与 Android ARM64 smoke job `147175227339` 最近轮询仍 IN_PROGRESS；signed release `147175229171` SKIPPED。必需 Native 终态之前不合并。

### PR #126（P6 用户入账真实持久化路径 E2E）
- 初始 head `6a7825c31ffaf654ee93fa9d32d340296769e267` 的 Browser E2E FAILURE：58 个其他 E2E 通过，新增用例在 `page.waitForEvent('download')` / 历史备份页导出控件处超时；重复入账本身的基金数量断言已通过。失败不是生产导入代码失败。
- 已修正为读取实际账本 IndexedDB `fund-boll-ledger` / `app-state` / `main` 记录；避免依赖浏览器下载 UI。最新 head `8d7e33b716df2b433f5b62290512564e27592b56`，仅新增 `e2e/scanner-ledger-import.spec.ts`。
- 最新 PR Frontend run `47976465987`：Unit/build 与 Browser E2E 均 SUCCESS；同 SHA push run `47976457948` 的 Unit/build + Browser E2E 也均 SUCCESS。该 PR 仅 E2E 文件，不触发 Native workflow，Native 对这项变更记 N/A，不声称 Native PASS。
- E2E 断言：同一 ETF 快速两次加入后只持久化一条 Fund；市场 / 类别正确；全部价格字段空；Trade 与 PriceSnapshot 均为 0。真实 Windows / Android 本地账本持久性仍需要设备专项验收。

### 当前未完成项（按 v1.2，不改变优先级）
- P0：真实 ETF 容差敏感性专项及 EPS 决策仍 MISSING / IN_PROGRESS；普通 CI 不替代 live 样本结论。
- P1：官方 SSE/SZSE 名单 parser / reconciliation 代码已存在，但生产 `manual-scan.ts` 仍调用 Eastmoney clist；官方接口请求契约、全市场差异逐项解释、listing/instrumentStatus 语义、Tauri 官方源请求仍 MISSING / UNKNOWN / BLOCKED。不得从 ETF 名单出现推断 active。
- P2：缓存、增量重叠、失败隔离、取消、分页 checkpoint 和来源级限流已进入生产调用链；全市场真实覆盖、来源修订/限流 live、Tauri IndexedDB 跨重启与断网恢复仍 MISSING。
- P3：周月聚合 / MACD 代码与 fixture CI 已有；真实官方交易日历 / live 逐根对照仍须本地专项验收，不能只凭 fixture PASS。
- P4：本轮 #125 补齐证券状态和问题原因字段展示；P4 阶段是否 PASS 仍按完整 v1.2 字段与准确 main 验收决定，不因单个 PR 通过自动标 PASS。
- P8：当前 `ScannerPage` 的扫描结果只保存在组件 React state；仓库 `snapshot-publish.ts` 目前是纯函数，未连接持久化生产调用链。v1.2 要求快照本地保存且不进入账本 JSON，故下一条最小生产任务应在现有 `app-meta` 独立 object store 保存 / 恢复最后一次成功 ETF 扫描快照；恢复结果先标 stale，需手动刷新后才可再次入账。不得改变 AppData schema 或账本 JSON。
- 手册同时要求分别统计证券池枚举、历史下载、指标计算和结果落盘进度；当前生产进度 UI 仅显示 completed/total 与 cache counters，分阶段进度仍 MISSING。优先在快照保存任务完成后补齐，不建后台任务队列。
- 股票多选、股票池、股票复权、BaoStock 继续后置；不增加定时扫描、后台轮询、飞书推送、Python sidecar 或无调用方基础设施。

## 2026-12-08 UTC+8：P2 生产缓存 E2E 并行分支与 P4 Native 轮询

### PR #127：手动扫描第二次运行复用真实 IndexedDB 历史缓存
- PR：<https://github.com/just2512/fund-boll-ledger/pull/127>；branch `test/p2-etf-manual-scan-cache-integration-20261208`；base `b859fe0c9e41245df3cf0a4b761725a608cfbead`；head `3a044da54b39cb84cad4574ea942dbeb763d097a`。
- 仅新增 `e2e/scanner-cache-integration.spec.ts`；没有改缓存实现、生产页面、AppData 或其他 PR 文件。
- E2E 第一次手动扫描通过生产 `runManualEtfScan` 触发全量历史回补并写入 IndexedDB；页面 reload 后再次手动刷新，验证从持久化缓存读取，并仅发尾部增量请求（beg=20261207），cacheHits=1、cacheMisses=0。
- PR Frontend run `47977435057`：Unit/build job `147178193130`、Browser E2E job `147178193534` 最近轮询均 IN_PROGRESS；同 SHA push run `47977410423` 也处于 IN_PROGRESS。E2E-only 文件不触发 Native workflow，Native 记 N/A，不记 PASS。
- 该 fixture E2E 只证明产品扫描调用链与浏览器 IndexedDB 缓存复用；真实全市场历史、源端修订、Windows/Android 原生设备持久性仍需本地 live / device evidence。

### PR #125：P4 结果字段展示当前 Native 状态
- head `7baf13c6dba0891f2de27bb4b698174fac955717`；Frontend run `47976549532` Unit/build `147175226124` SUCCESS、Browser E2E `147175226494` SUCCESS。
- Native run `47976549640`：Windows installer `147175227077` SUCCESS；Android ARM64 smoke `147175227339` 最近轮询仍 IN_PROGRESS，当前在 Build ARM64 APK；signed release `147175229171` SKIPPED。
- PR 保持 OPEN，Android smoke 终态之前不合并。

### PR #126：P6 入账 E2E 当前状态
- head `8d7e33b716df2b433f5b62290512564e27592b56`；PR Frontend run `47976465987` Unit/build `147174940560` + Browser E2E `147174940271` 均 SUCCESS。
- 该单文件 E2E-only PR 与 #125/#127 文件无重叠；Native 为 N/A。若 #125 先合并，#126 需要移到新 main 并对新 head 重跑 Frontend。

### 并行关系
- #125：`ScannerPage.tsx` + `e2e/scanner.spec.ts`（两项 Frontend 已通过，Android Native 仍在构建）。
- #126：仅 `e2e/scanner-ledger-import.spec.ts`（Frontend 已通过）。
- #127：仅 `e2e/scanner-cache-integration.spec.ts`（Frontend 正在运行）。
- 三条工作分支文件集合不重叠；当前均以 main `b859fe0...` 为基线。#123 Native 已绿但 Cargo.lock 缺失与目标设备真实网络/取消未验收，仍不合并。

## 2026-12-08 UTC+8：PR #125 合并、P6/P2 E2E 新基线通过、P8 快照持久化落地

### PR #125 已合并（P4 结果字段）
- PR #125 最新 head `7baf13c6dba0891f2de27bb4b698174fac955717` 的 Frontend Unit/build `147175226124`、Browser E2E `147175226494` SUCCESS；Windows installer `147175227077` 与 Android ARM64 smoke `147175227339` SUCCESS；signed release `147175229171` 按设计 SKIPPED。
- 已 squash merge，main merge SHA：`edc439e8d955908cc764715e45e5a4c55ff78559`。
- PR #125 补齐现有五态 instrumentStatus 与 row.issues / 周期 reason 的结果展示；UNKNOWN 明确不等于 active。没有修改数据源或状态推断。
- 合并后 main Frontend run `47977587997`：Unit/build `147178710435`、Browser E2E `147178710694` SUCCESS；main Native run `47977587531` 的 Windows `147178709833`、Android smoke `147178709463` 最近轮询仍 IN_PROGRESS。主线 `edc439e8...` 的 Native 终态完成前不能写 post-merge overall CI PASS。

### PR #126 与 PR #127 已更新到 `edc439e8...` 并通过准确 head Frontend CI
- PR #126 P6 入账路径 E2E：最新 head `c64e52acfa78599a3cbce1d22aa5c62cf0891426`，base `edc439e8...`，behind 0，仅新增 `e2e/scanner-ledger-import.spec.ts`。PR run `47977678368`：Browser E2E `147179021060` SUCCESS；Unit/build `147179021478` SUCCESS。Native 不触发，N/A。
- PR #127 P2 缓存生产调用链 E2E：最新 head `d9d8943d7eb56a3c126419381d9cdc1bd029a57b`，base `edc439e8...`，behind 0，仅新增 `e2e/scanner-cache-integration.spec.ts`。PR run `47977683892`：Unit/build `147179038990` SUCCESS；Browser E2E `147179039355` SUCCESS。Native 不触发，N/A。
- #126 验证快速重复加入后 IndexedDB 中仅一条 Fund、空价格、没有 Trade/PriceSnapshot；#127 验证第一次手动扫描全量回补、reload 后读取独立 IndexedDB 历史缓存、第二次只发尾部增量且 cacheHits=1/cacheMisses=0。

### PR #128：P8 最后一次成功 ETF 扫描快照持久化（生产代码）
- PR：<https://github.com/just2512/fund-boll-ledger/pull/128>；branch `fix/p8-etf-snapshot-persistence-20261208`；base `edc439e8d955908cc764715e45e5a4c55ff78559`；head `21b4992f166c9001bc64511a98735894d0bd0f3d`。
- 独占文件：`src/storage.ts`、`src/etf-screener/ScannerPage.tsx`、新文件 `e2e/scanner-snapshot-persistence.spec.ts`；与 #123/#126/#127 不冲突。
- 使用当前 IndexedDB v2 的 `app-meta` 对象存储单键 `etf-screener-last-successful-snapshot` 保存已校验快照。没有增加 DB version、没有写入 `app-state/main`，不进入 AppData 或 JSON 账本备份。
- 应用重开恢复后先显示为 stale/只读，单只与批量入账均须手动刷新成功后解锁；持久化失败时保留本轮内存结果并明确提示，不谎报扫描失败。恢复逻辑防止与刚加载文件或新扫描结果竞争。
- PR Frontend run `47978048824`：Unit/build `147180255334` SUCCESS；Browser E2E `147180255792` SUCCESS。Native run `47978048813`：Windows installer `147180255667` 与 Android ARM64 smoke `147180255328` 最近轮询仍 IN_PROGRESS；signed release `147180257191` SKIPPED。
- 浏览器 E2E 证明 Web IndexedDB 保存 / reload 恢复 / 过期保护；Windows/Android 原生进程重启仍需本地设备验证，不能从 Browser E2E 推断 PASS。

### PR #123：Native HTTP 分支前移到最新 main
- branch `fix/etf-tauri-native-http-transport` 当前 head `4286d11844256d5678cd738084ae8c8fd00555ce`，base `edc439e8...`，compare ahead 6 / behind 0，仍只改原有 7 个 Native HTTP 文件。
- 新 head Frontend run `47978262903`、Native run `47978262798` 均已触发；最近轮询 Native Windows `147180982403`、Android smoke `147180982005` IN_PROGRESS；Frontend Unit/build `147180982513` 与 Browser E2E `147180981984` IN_PROGRESS；signed release `147180984269` SKIPPED。
- 合并阻断仍在：Cargo.lock blob `48efc55a7cc8fc35bbf54e449d9e89fa8a5ee81f` 不含 `tauri-plugin-http`，必须由本地 Claude Code 真实运行 Cargo 解析后提交；Windows/Android 目标设备 Eastmoney list/quote/kline 与 AbortSignal 取消未实测。CI 构建绿不能取代锁文件和实机证据。

### 当前并行与范围
- 最新开放代码 PR：#123 Native HTTP（7 文件）、#126 P6 入账 E2E（1 个新文件）、#127 P2 cache E2E（1 个新文件）、#128 P8 snapshot persistence（2 个生产文件 + 1 个 E2E 文件）。四条文件所有权不重叠。
- #126/#127 已在 main `edc439e8...` 上通过准确 head Frontend CI；#128 前端已绿、Native 未终态；#123 新基线 CI 在运行。当前不再建立重叠分支，也不提前合并未完成 Native CI 或有本地阻断的 PR。
- 股票多选 / 股票策略仍后置；股票复权与 BaoStock 继续 UNKNOWN / NOT_ENABLED；股票不得进入基金账本。无定时扫描、后台轮询、飞书推送或额外常驻设施。

### 2026-12-08 UTC+8：main `edc439e8...` Android post-merge CI 失败原因定位
- main SHA `edc439e8d955908cc764715e45e5a4c55ff78559` 的 Frontend run `47977587997`：Unit/build `147178710435` SUCCESS、Browser E2E `147178710694` SUCCESS；Native run `47977587531`：Windows installer `147178709833` SUCCESS；Android smoke `147178709463` FAILURE；signed release `147178711784` SKIPPED。
- Android 失败 job 的失败步骤是 `Build ARM64 APK`；Gradle 无法下载 Kotlin 2.0.21 的 `kotlin-stdlib` / `kotlin-gradle-plugin` / `kotlin-gradle-plugins-bom` 等 POM，Maven Central 返回 HTTP 429 Too Many Requests。Android SDK、Rust toolchain、项目初始化和 Gradle distribution warm-up 步骤均 SUCCESS。
- 该错误是外部 Maven Central 限流，不是已识别的 Kotlin 源码编译错误；但 job 明确 FAILURE，main overall CI 不能 PASS。暂不更改 workflow 或加第二套镜像/代理；待当前 PR Native 并行构建结束后，仅 rerun 失败的 Android job `147178709463`，不重复跑已成功的 Windows / Frontend jobs。
- 当前 PR #128 Native run `47978048813` 与 PR #123 Native run `47978262798` 正在并行执行 Android 构建；避免现在同时启动 main 重试以减少相互放大的 Maven 429。
- PR #128 Frontend run `47978048824` 已终态 SUCCESS；该 PR Native Windows `147180255667`、Android `147180255328` 最近轮询仍 IN_PROGRESS。
- PR #123 最新 head `4286d11844256d5678cd738084ae8c8fd00555ce` 的 Native Windows `147180982403` / Android smoke `147180982005` 与 Frontend Unit/build `147180982513` / Browser E2E `147180981984` 最近轮询仍 IN_PROGRESS；signed release SKIPPED。Cargo.lock 与目标设备实测阻断继续不变。

## 2026-12-08 UTC+8：P1 官方 ETF 列表分页获取器并行落地（不切生产默认池）

### P0 / P1 阶段顺序与当前判断
- P0 当前仍 IN_PROGRESS：现有 `tolerance-sensitivity.live.test.ts` 可对 5 只 ETF × 日/周/月 × 4 个 epsilon 候选输出敏感性；现有默认 `1e-4` / `tolerance-v1` 未修改。由于目前没有已认可的 false-positive / false-negative 语义或 ground truth，候选值变动不能自动选出“最优 epsilon”。需本地 Claude Code 输出本轮真实敏感性报告，按手册确认比较语义；在此之前不改变默认值、不提高 P0 为 PASS。
- P1 官方接口审计子项 PASS：SSE `FUND_LIST` 941/941、38/38 页；SZSE `1000_lf` 781/781、40/40 页；总接口审计 1,722 条。P1 整体仍 IN_PROGRESS：生产 `manual-scan.ts` 默认池仍为 Eastmoney clist；316 个历史差异仍未逐项解释；listing/delisting 状态语义和目标设备请求证据仍 MISSING / UNKNOWN。

### PR #123：更新原生 HTTP capability 范围
- branch `fix/etf-tauri-native-http-transport` 当前 head `9eb91bee093287609dba81060cd6e18d831a082f`，base `edc439e8d955908cc764715e45e5a4c55ff78559`。
- `src-tauri/capabilities/default.json` 在原有 Eastmoney clist/quote/kline 三项外，增加 SSE `https://query.sse.com.cn/commonSoaQuery.do*` 与 SZSE `https://fund.szse.cn/api/report/ShowReport/data*` 两个精确 endpoint scope；没有使用全域 `https://*.sse.com.cn/*` / `https://*.szse.cn/*` 通配。
- 新 head Frontend PR run `47980679986`：Unit/build `147188965610` SUCCESS；Browser E2E `147188965321` SUCCESS。Native run `47980680037`：Windows installer `147188965527` 和 Android smoke `147188965766` 最近轮询仍 IN_PROGRESS；signed release `147188967285` SKIPPED。
- 当前 Cargo.lock blob `48efc55a7cc8fc35bbf54e449d9e89fa8a5ee81f` 仍没有 `tauri-plugin-http` 包记录；local Claude Code 必须运行真实 Cargo dependency resolution 并提交 lockfile。Windows/Android 实际设备 Eastmoney 请求与 AbortSignal cancellation 仍 UNKNOWN。该 PR 保持 OPEN / BLOCKED，不合并。

### PR #129：官方交易所 ETF 分页 fetcher（堆叠在 #123）
- PR：<https://github.com/just2512/fund-boll-ledger/pull/129>；branch `feat/p1-official-etf-universe-fetch-20261208`；base branch `fix/etf-tauri-native-http-transport`；base SHA `9eb91bee093287609dba81060cd6e18d831a082f`；head `c2f424c85d83aec7ae37a1700bc552fd4b8ac80c`。
- 仅 4 个文件：`src/etf-screener/official-universe.ts`、新 `official-universe-fetch.ts`、新 `official-universe-fetch.test.ts`、新 `official-universe.live.test.ts`。与 #123 的 capability / Rust transport 文件、#125/#126/#127/#128 文件不重叠。
- 实现用现有 `fetchWithTransientRetry` 与 ETF 共享请求限流器，顺序分页拉取 SSE `FUND_LIST` 与 SZSE `1000_lf`；校验页码、pageCount/total/pageSize、跨页元数据一致性、每所重复代码与源端快照日期；`sourceEvidence.requestParams` 保留 callback、分页参数和其他实际 query。
- 默认 SSE 查询仍为 15 个非货币 `subClass`，不包含 05；货币 `05` 仍为独立 opt-in。所有归一化行的 `listingStatus` 均保持 UNKNOWN；不把列表成员、上市日期、分类或名称转换为 active。
- 新增 mocked endpoint contract tests，以及 opt-in 全量 live test（`ETF_OFFICIAL_UNIVERSE_LIVE=1`）；live test 默认不在 CI 触发，必须由本地 Claude Code 实际运行并保存输出证据。
- PR #129 当前 push Frontend run `47981000243`：Unit/build job `147190011988` SUCCESS；Browser E2E job `147190011522` 最近轮询 IN_PROGRESS。该 PR base 是 #123 分支，因此先等基础分支 exact-head Native CI / lockfile / device evidence；它不能独立直接合并 main。
- 此 PR 不修改 `manual-scan.ts` 默认 provider，不切换生产证券池，不把官方列表出现推断为在市。后续必须执行实时官方列表抓取、与当前 Eastmoney 集合逐项比较、解释历史 316 差异，并通过交易所上市/终止上市公告抽样核实 listingStatus 语义后，再决定是否接入生产扫描。

### 主线 CI 重试终态
- main `edc439e8d955908cc764715e45e5a4c55ff78559` 的 Android ARM64 smoke 初次因 Maven Central HTTP 429（Kotlin 2.0.21 POM 下载限流）失败；只重跑了失败 Android job，没有重跑已通过 Windows / Frontend。
- 重跑后的 main Native attempt 2：Android ARM64 smoke job `147184483312` SUCCESS；Windows job `147184486148` SUCCESS；signed release `147184485209` SKIPPED。加上 main Frontend run `47977587997` 的 Unit/build 与 Browser E2E SUCCESS，main `edc439e8...` 四项必需 CI 全部 SUCCESS。

### 阶段状态与 HOLD 边界
- P1 API audit 子项 PASS，不代表 P1 整体 PASS；官方实时 fetcher PR #129 的 Unit/Build 已 PASS、Browser E2E 仍 IN_PROGRESS，opt-in live test 未实测；status semantics 和 316 differences 仍 MISSING / UNKNOWN。
- #123 是 #129 的基础依赖，Cargo.lock 与 Windows/Android 真机请求 / cancellation evidence 未完成前保持 BLOCKED。
- #126（P6）、#127（P2）、#128（P8）均按 v1.2 路线图保持 HOLD，不因准确 head CI 通过提前合并；#128 生产代码已留在独立 PR，不标阶段完成。
- P0 tolerance decision remains IN_PROGRESS；#129 是并行准备 P1 的分支，不改变 P0 默认 epsilon，不作为跳过 P0 的理由。

### 2026-12-08 UTC+8：PR #129 准确 head Frontend 证据
- PR #129 head `c2f424c85d83aec7ae37a1700bc552fd4b8ac80c` 的 push Frontend run `47981000243` 已终态 SUCCESS：Unit/build job `147190011988` SUCCESS；Browser E2E job `147190011522` SUCCESS。
- Vitest 实际输出：52 test files PASS / 7 skipped；505 tests PASS / 7 skipped；新增 `official-universe-fetch.test.ts` 两个 unit test 均 PASS。
- 新增 `official-universe.live.test.ts` 在默认 CI 中 SKIPPED（未设置 `ETF_OFFICIAL_UNIVERSE_LIVE=1`），所以当前并没有实时官方 API 拉取证据；不能将本轮的 mock 单测写成 live PASS。
- PR #129 base 是 PR #123 分支 `9eb91bee...`，其准确 head仍待 PR #123 的 Windows / Android Native 结果与 Cargo.lock / 设备证据；#129 不直接合并 main。
- PR #123 新 head `9eb91bee093287609dba81060cd6e18d831a082f` 的 Frontend PR run `47980679986` 两项 SUCCESS；Native run `47980680037` 的 Windows installer `147188965527` 与 Android smoke `147188965766` 最近轮询仍 IN_PROGRESS；signed release `147188967285` SKIPPED。
- main `edc439e8d955908cc764715e45e5a4c55ff78559` 的 Android 429 单 job 重试 attempt 2 已 SUCCESS：Android `147184483312`、Windows `147184486148` SUCCESS；Frontend `47977587997` 两项 SUCCESS。因此 main 四项必需 CI 当前全绿。

### 2026-12-08 UTC+8：PR #123 Native CI 终态成功，但 Cargo.lock / 设备证据仍阻断
- PR #123 准确 head `9eb91bee093287609dba81060cd6e18d831a082f` 的 Frontend run `47980679986`：Unit/build `147188965610` SUCCESS，Browser E2E `147188965321` SUCCESS。
- Native run `47980680037` 已终态 SUCCESS：Windows installer `147188965527` SUCCESS，Android ARM64 smoke `147188965766` SUCCESS；signed release `147188967285` 按设计 SKIPPED。
- 因此 PR #123 当前 head 四项适用 GitHub CI 全部 SUCCESS；但 PR 仍 OPEN / BLOCKED，不合并。
- 真实 Cargo.lock blob `48efc55a7cc8fc35bbf54e449d9e89fa8a5ee81f` 经重新检查仍不含 `tauri-plugin-http`。必须本地 Claude Code 运行真实 Cargo dependency resolution 并提交生成锁文件；不能手工伪造。锁文件提交形成新 SHA 后需重新跑全部适用 CI。
- Windows / Android 设备上 Eastmoney list/quote/kline、SSE/SZSE official list 和 AbortSignal cancellation 未取得本地实测证据，继续 UNKNOWN；GitHub build PASS 不能代替设备 HTTP 行为。

### 2026-12-08 UTC+8：PR #129 准确 head Frontend 终态成功
- PR #129 head `c2f424c85d83aec7ae37a1700bc552fd4b8ac80c`，base PR #123 `9eb91bee...`。
- Frontend push run `47981000243` 已终态 SUCCESS：Unit/build `147190011988` SUCCESS、Browser E2E `147190011522` SUCCESS。
- Vitest 输出：52 test files PASS / 7 skipped；505 tests PASS / 7 skipped；`official-universe-fetch.test.ts` 两个新增单测 PASS。
- `official-universe.live.test.ts` 在该 CI 中 SKIPPED（未设置 `ETF_OFFICIAL_UNIVERSE_LIVE=1`）。所以 PR #129 目前只有 mocked API contract / pagination code path 的 CI 证据，没有实时官方全量抓取证据。
- PR #129 仍是 P1 准备工作；默认 `manual-scan.ts` 仍使用 Eastmoney clist，没有切换生产源；listingStatus 继续 UNKNOWN；316 个历史差异未逐项解释。P0 tolerance decision 未完成前不合并 P1 阶段代码到 main。
- #129 依赖 #123 原生 HTTP；#123 的真实 Cargo.lock 与目标设备请求/取消阻断未解除。

### 2026-12-08 UTC+8：本轮最终状态更正（以准确 SHA 的最新终态为准）
- main `edc439e8d955908cc764715e45e5a4c55ff78559`：Frontend run `47977587997` 的 Unit/build + Browser E2E SUCCESS；Native run `47977587531` attempt 2 的 Windows `147184486148` 与 Android smoke `147184483312` SUCCESS；signed release `147184485209` SKIPPED。main 四项必需检查整体 PASS。
- PR #123 head `9eb91bee093287609dba81060cd6e18d831a082f`：Frontend `47980679986` 两项 SUCCESS；Native `47980680037` 已终态 SUCCESS，Windows `147188965527`、Android smoke `147188965766` SUCCESS；signed release `147188967285` SKIPPED。尽管 CI 全绿，Cargo.lock 缺少 `tauri-plugin-http` 和 Windows/Android 真机请求 / 取消证据仍 BLOCKED，因此不合并。
- PR #129 head `c2f424c85d83aec7ae37a1700bc552fd4b8ac80c`：push Frontend run `47981000243` 已终态 SUCCESS；Unit/build `147190011988` + Browser E2E `147190011522` SUCCESS。52 test files / 505 tests PASS，7 个 live tests skipped；新增 official page fetch 单测 2/2 PASS。全量官方 API live test 未运行，生产 `manual-scan` 默认 provider 未切换，listingStatus 未核验，故 P1 仍 IN_PROGRESS。
- PR #126 P6、#127 P2、#128 P8 仍按 v1.2 依赖顺序保持 HOLD，不合并；其已通过的历史准确 head CI 只作为代码/测试准备证据，不改变阶段顺序。
- 本轮开放分支不增加；当前工作集中于 #123 的真实 Cargo.lock + 设备请求证据、#129 的 live official fetch / 316 差异解释，以及先决 P0 tolerance sensitivity 真实报告。

## 2026-12-08 UTC+8：PR #129 官方名单与 Eastmoney 同轮差异报告、排队超时取消修正

### 最新主线与依赖 PR
- main 保持 `edc439e8d955908cc764715e45e5a4c55ff78559`。Frontend run `47977587997` 两项 SUCCESS；Native run `47977587531` attempt 2：Windows `147184486148`、Android smoke `147184483312` SUCCESS；signed release `147184485209` 按设计 SKIPPED。main 四项必需 CI 全 PASS。
- PR #123 Native HTTP base head `9eb91bee093287609dba81060cd6e18d831a082f`：Frontend run `47980679986` 两项 SUCCESS；Native run `47980680037` Windows `147188965527`、Android smoke `147188965766` SUCCESS；signed release `147188967285` SKIPPED。但 `src-tauri/Cargo.lock` blob `48efc55a7cc8fc35bbf54e449d9e89fa8a5ee81f` 仍无 `tauri-plugin-http` 条目，且 Windows/Android 真实目标设备的 Eastmoney + SSE/SZSE 请求及 AbortSignal 取消未实测。PR #123 继续 BLOCKED，不合并。
- PR #123 已把审核过的 SSE `commonSoaQuery.do` 与 SZSE `ShowReport/data` 两条官方 URL 加入 `http:default` 细粒度 allowlist；准确 head `9eb91bee...` 的 Frontend/Native CI 已覆盖该 capability 修改。

### PR #129：官方名单全量获取与差异审计准备（保持 P1，不切生产默认）
- branch `feat/p1-official-etf-universe-fetch-20261208`；base PR #123 `9eb91bee093287609dba81060cd6e18d831a082f`；最新 head `b19f9ab6488dbab19967bdf137afe1dbaf078ded`；compare ahead 6 / behind 0；4 文件：`official-universe.ts`、新 `official-universe-fetch.ts`、新 `official-universe-fetch.test.ts`、新 `official-universe.live.test.ts`。
- 保留真实审计过的 SSE `FUND_LIST` 默认 15 类与 SZSE `1000_lf` 请求契约，按页获取并校验页码、total/pageSize/pageCount、页间元数据一致性、重复代码与 SZSE 源日期；sourceEvidence 保存每页请求参数和抓取时刻。
- 官方名单获取器明确是 P1 证据/对账用途，不连接 `manual-scan.ts` 默认扫描池；所有官方 listingStatus 始终 UNKNOWN；SSE `subClass=05` 货币类仍独立 opt-in。
- 修正排队取消边界：12 秒超时与用户取消组合为同一 AbortSignal，同时控制共享限流 permit 队列和底层 HTTP 请求，避免排队中的请求在超时后继续占位。实现 commit `19ba4aa1c268c9475ff3c9b684ad049fdc8aed06`。
- 最新增加的 opt-in live audit 会在同轮运行抓取 SSE、SZSE 与现有 Eastmoney ETF 池，输出两所各自 official-only、Eastmoney-only、common、重复代码及两侧 fetch 时间；明确 SSE 无源端 snapshotDate，因此不把不同源的请求时间伪称同步快照。
- 最新 live test/report commit `b19f9ab6488dbab19967bdf137afe1dbaf078ded`。准确 head Frontend run `47984326895`：Unit/build job `147200931284`、Browser E2E job `147200930931` 最近轮询均 IN_PROGRESS。旧 head 的绿灯不替代该 SHA。
- mock API contract tests 不等于实时 API 验收；最新 live test 仅 `ETF_OFFICIAL_UNIVERSE_LIVE=1` 时执行。P1 当前仍缺本地全页抓取输出、316 历史差异逐项解释、上市/终止上市公告抽样、目标设备 HTTP/取消实测。

### 仍按依赖顺序处理
- P0 真实容差敏感性仍 MISSING / IN_PROGRESS。由本地 Claude Code 在完整项目环境执行：`ETF_TOLERANCE_LIVE=1 npx vitest run src/etf-screener/tolerance-sensitivity.live.test.ts`；需保留 5 只 ETF × 日/周/月的请求时间、有效 bars、as-of 和各 epsilon 分类差异输出，不能用普通 CI 的 skipped 结果代替。
- P1 官方实时列表及集合比较由本地 Claude Code 执行：`ETF_OFFICIAL_UNIVERSE_LIVE=1 npx vitest run src/etf-screener/official-universe.live.test.ts`；输出须写入审计记录，列出 316 旧差异是否仍存在、当前两源抓取日期差异和所有 official-only / Eastmoney-only 代码。只有列表存在/缺失不能推出 active/delisted。
- P0 决策未完成前，PR #129 保持准备分支，不合并 main；P1 的状态语义与差异原因未核实前，不切换生产 `manual-scan` 默认源。
- PR #126（P6）、#127（P2）、#128（P8）继续按 v1.2 的 ETF-first 依赖顺序 HOLD。PR #128 的准确 head CI 全绿但不能越级合并。
- 本轮不新增 provider 框架、后台任务、调度、飞书、股票池、BaoStock 或第二套缓存基础设施。

### PR #129 最新 CI 轮询更正（2026-12-08）
- 最新 head `b19f9ab6488dbab19967bdf137afe1dbaf078ded` 的 Frontend run `47984326895`：Unit/build job `147200931284` SUCCESS；Browser E2E job `147200930931` 仍 IN_PROGRESS（最近步骤 `Run browser end-to-end tests`）。不把该 run 标记整体 SUCCESS。
- 最新 live audit 测试新增对官方 SSE/SZSE 与 Eastmoney 当前 ETF 池的同轮集合比较，输出逐所 officialOnly / eastmoneyOnly / common 和抓取时间。该文件在普通 CI 中因 opt-in 环境变量未设置而跳过，必须由本地 Claude Code 使用 `ETF_OFFICIAL_UNIVERSE_LIVE=1` 运行。
- latest head `b19f9ab6` 相比 `19ba4aa1` 仅增加 live comparison 输出；timeout/queue composed AbortSignal 修正仍保留。PR base 仍为 #123 `9eb91bee...`，不直接合并 main。

## 2026-12-08 UTC+8：P0 / P1 两条独立测试分支并行落地

### 本轮代码提交
- P0 分支 test/p0-tolerance-invalid-inputs-20261208，PR #130，head 3a6f4318b54bca4326d55ddd095e75e597034704，base main edc439e8d955908cc764715e45e5a4c55ff78559。仅修改 src/etf-screener/filter.test.ts，新增负数 / 非有限 tolerance、非正 / 非有限 close 的 fail-closed 边界断言，并确认零容差有效；不改变生产逻辑和默认 epsilon。
- P1 分支 test/p1-official-pagination-integrity-20261208，PR #131，head 85b94ba05edcb11d03fe1012f46b53a4c78160e3，base PR #129 head b19f9ab6488dbab19967bdf137afe1dbaf078ded。仅修改 src/etf-screener/official-universe-fetch.test.ts，新增同一交易所官方快照重复代码时整批拒绝的断言；不改变生产抓取逻辑、不推断 listingStatus、不切换生产扫描源。
- 两个分支分别拥有不同测试文件，互不冲突；按 P0 / P1 各自范围并行推进，不触碰 P2 之后阶段。

### 准确 SHA CI（最近轮询）
- PR #129 head b19f9ab6488dbab19967bdf137afe1dbaf078ded：Frontend run 47984326895 的 Unit/build 147200931284 SUCCESS、Browser E2E 147200930931 SUCCESS。该结果只证明 mock / CI 测试；opt-in live API 仍未运行。
- PR #130 head 3a6f4318b54bca4326d55ddd095e75e597034704：push Frontend run 47985816970 的 Unit/build SUCCESS、Browser E2E IN_PROGRESS；PR Frontend run 47985846850 的 Unit/build SUCCESS、Browser E2E IN_PROGRESS；Native run 47985846868 的 Windows / Android smoke IN_PROGRESS，signed release SKIPPED。尚未达到准确 SHA 全部必要检查 PASS。
- PR #131 head 85b94ba05edcb11d03fe1012f46b53a4c78160e3：push Frontend run 47985823420 的 Unit/build SUCCESS、Browser E2E IN_PROGRESS。该 PR 仅改测试文件，Native 不适用；E2E 未终态前不标记 CI PASS。
- 所有未完成 job 保持 IN_PROGRESS；不得以 Unit/build 单项通过替代整个 PR 检查通过。

### 阶段与合并边界
- PR #130 是 P0 单元测试边界补齐，不替代真实行情敏感性分析；P0 仍 IN_PROGRESS，仍需本地 Claude Code 执行 ETF_TOLERANCE_LIVE=1 npx vitest run src/etf-screener/tolerance-sensitivity.live.test.ts 并保存真实输出。
- PR #131 是 P1 官方名单完整性测试补齐，不替代官方源 live 抓取、316 条历史差异解释、上市 / 终止上市公告语义核验或 Tauri 设备请求证据；P1 仍 IN_PROGRESS，UNKNOWN 不变。
- PR #131 依赖 PR #129；PR #129 又依赖 PR #123。不能越过依赖合并。PR #123 Cargo.lock 真实生成与目标设备 HTTP / cancellation 证据仍 BLOCKED。
- #126 P6、#127 P2、#128 P8 继续 HOLD；本轮没有提前合并后续阶段。
- 本轮没有新增 Provider、缓存框架、后台任务、定时扫描、飞书推送、BaoStock 或股票账本写入。


## 2026-12-08 UTC+8：P0/P1 并行小批集成与 main 验收

- 开工核对：当前 main 起点为 `edc439e8d955908cc764715e45e5a4c55ff78559`；v1.2 手册、执行台账、执行契约和路线图已重新读取。执行顺序继续按 P0→P1→P2，不提前启动股票扩展；不新增定时扫描、飞书推送、BaoStock 回退或股票账本写入。
- P0 PR #130 已 squash 合并到 main，merge SHA：`85e49650db331c16e28b5070dede098eb37b4406`。仅新增 `filter.test.ts` 对非法 tolerance / close 输入的 fail-closed 断言；不改变生产行为或默认 EPS。PR exact-head Frontend Unit/Build、Browser E2E 与 Native Windows / Android smoke 均 SUCCESS；签名 release SKIPPED（按设计）。
- 合并后 main 已更新为 `85e49650db331c16e28b5070dede098eb37b4406`。该 SHA 的 Frontend run `47987315024`：Unit/Build、Browser E2E 当前 IN_PROGRESS；Native run `47987315284`：Windows、Android smoke 当前 IN_PROGRESS；signed release SKIPPED。合并后 main CI 尚未终态，不能标记 main 验收 PASS。
- P0 阶段仍 IN_PROGRESS：PR #130 只补单元边界，不替代真实行情敏感性。真实数据命令仍为 `ETF_TOLERANCE_LIVE=1 npx vitest run src/etf-screener/tolerance-sensitivity.live.test.ts`，由本地 Claude Code 执行并保留 5 只 ETF × 日/周/月的真实请求时间、bars、as-of 和 epsilon 分类差异。不得将缺失证据改为 PASS。
- P1 PR #131 已 squash 集成到 PR #129 的工作分支，branch merge SHA：`d6100d7bfb4649c7d93c1515fdfcc01d1549161b`。仅新增官方同一交易所快照重复 ETF 代码时整批拒绝的单测；PR #131 exact-head Unit/Build、Browser E2E SUCCESS。该集成更新了 PR #129 分支，必须以新 head 的 CI 重新验收；未合并 main。
- PR #129 当前 head（合并 #131 后）为 `d6100d7bfb4649c7d93c1515fdfcc01d1549161b`，base 仍为 PR #123 分支。它仍不能合并 main：PR #123 的 Cargo.lock 必须由本地真实 Cargo dependency resolution 生成，Windows/Android 实际设备 HTTP 与取消证据仍 UNKNOWN；P1 官方 live fetch、316 差异解释、上市/终止上市状态语义仍待实测。
- PR #126（P6）、#127（P2 E2E）、#128（P8）继续 HOLD，遵守阶段依赖；不以其历史 CI 绿灯提前集成。
- 本轮真实代码落地：#130 已进入 main；#131 已进入 P1 集成分支。并行工作文件所有权分离；下一批只推进当前依赖已满足的 P0/P1 项，不为制造分支数量而扩展测试或基础设施。


## 2026-12-08 UTC+8：P0 配置运行时校验合并；P2 取消边界修复保持 HOLD

- 开工基线：main `85e49650db331c16e28b5070dede098eb37b4406`；重新读取 v1.2 手册、台账、执行契约、路线图与 README。按 P0→P4 ETF 优先执行；本轮不启动股票扩展。
- P0 PR #133 已 squash 合并，merge/main SHA：`9b5ccca0351f3d0e7b4ff367ab1210fde675bb7a`。仅修改 `src/etf-screener/filter.ts` 与 `filter.test.ts`：补齐损坏根配置、周期对象、操作数、比较符、指标、lag、常量、cross 参数的运行时校验；非法持久化配置返回校验错误，不在嵌套字段读取时抛异常。PR 准确 head `48b836b49b45a4bed714f4aacd6a0ac1069891a1` 的 Frontend Unit/Build、Browser E2E、Windows installer、Android ARM64 smoke 均 SUCCESS；signed release SKIPPED（按 workflow 设计）。
- 合并后 main SHA `9b5ccca0351f3d0e7b4ff367ab1210fde675bb7a` 的 Native App Build run `48016429573` 已触发，最近查询为 IN_PROGRESS；尚未取得该 SHA 的完整 post-merge 必需 CI 终态，不得标记 main 验收 PASS。
- P0 阶段仍 IN_PROGRESS：本次生产校验修复不替代真实行情容差敏感性分析。仍需本地 Claude Code 执行 `ETF_TOLERANCE_LIVE=1 npx vitest run src/etf-screener/tolerance-sensitivity.live.test.ts`，保留 5 只 ETF × 日/周/月的真实请求时间、有效 bars、as-of 和 epsilon 分类差异。默认 `1e-4 / tolerance-v1` 不变；没有 ground truth 时不得自动选“最优 epsilon”。
- PR #134 是 P2 取消边界修复，head `1b5dc17e6b4d419f93f293de5ba73f2525ce9d96`，base 仍是旧 main `85e49650...`。准确 head Frontend Unit/Build、Browser E2E、Windows installer、Android ARM64 smoke 均 SUCCESS；signed release SKIPPED。因 P0/P1/P2 阶段依赖尚未满足，该 PR 保持 OPEN / HOLD，不更新基线、不合并、不将其标记为 P2 PASS。
- P1 官方名单、316 条差异、上市状态语义与 Tauri 真实设备请求仍按原记录保持 MISSING / UNKNOWN / BLOCKED；不得推断 active。P6/P8 后续 PR 继续 HOLD。
- 本轮没有新增缓存层、Provider、后台任务、定时扫描、飞书推送、BaoStock、股票账本写入或额外服务。股票扩展未启动。


### P0 follow-up：修复零容差兼容性回归（PR #135）

- 在 PR #133 合并后的 main `9b5ccca0351f3d0e7b4ff367ab1210fde675bb7a` 复核时发现：新运行时校验将 tolerance.value 限制为严格大于 0，与既有 `computeEpsilon(0, close) === 0` 契约及 `filter.test.ts` 断言冲突。
- 已创建独立 PR #135，head `05fde35fe80db27c052bbfa4caa8463eb4b16df3`，仅修改 `filter.ts` 和 `filter.test.ts`：允许零容差，继续拒绝负数和非有限值；增加配置层零容差回归断言。不改变默认 `1e-4`。
- PR #135 Frontend run `48016650195` 最近查询 IN_PROGRESS；Native run `48016650128` QUEUED。未通过准确 head CI 前不合并。
- 该回归说明 PR #133 的代码虽然通过 CI，仍需按数据契约做语义审查；P0 保持 IN_PROGRESS。PR #134 仍为 P2 HOLD，不因其 CI 通过而越级合并。


## 2026-12-08 UTC+8：PR #135 合并与最新 main CI 复核

- PR #135 `fix(p0): allow zero tolerance in persisted filter config` 已 squash 合并；准确 head `05fde35fe80db27c052bbfa4caa8463eb4b16df3`，merge/main SHA `41e2f7154d8115fc2208d6935427dc82404b4b48`。
- PR #135 准确 head Frontend run `48016650195`：Unit/Build、Browser E2E 均 SUCCESS；Native run `48016650128`：Windows installer、Android ARM64 smoke 均 SUCCESS；签名 release SKIPPED（按设计）。修复仅允许非负有限 tolerance，恢复零容差与 `computeEpsilon(0, close) === 0` 的既有契约；不改变默认 `1e-4 / tolerance-v1`。
- 合并后 main `41e2f7154d8115fc2208d6935427dc82404b4b48` 的 Frontend push run `48018056248` 已触发；本次最近查询 Unit/Build 与 Browser E2E 均 IN_PROGRESS。Native push run 尚未在该 SHA 的 Actions 列表中出现。未取得准确 main SHA 的全部必需 CI 终态前，不得写 post-merge PASS。
- P0 仍 IN_PROGRESS：真实行情容差敏感性报告及 EPS 语义决策仍须由本地 Claude Code 执行 `ETF_TOLERANCE_LIVE=1 npx vitest run src/etf-screener/tolerance-sensitivity.live.test.ts` 并保留 5 只 ETF × 日/周/月的请求时间、有效 bars、as-of 与候选 epsilon 分类差异。不得仅凭 PR/CI 绿灯改变默认值或将 P0 标为 PASS。
- PR #134（P2 取消边界）、#127（P2 缓存重启 E2E）、#126（P6 入账 E2E）、#128（P8 快照持久化）继续 OPEN / HOLD；不因各自历史准确 head CI 成功而越级合并。PR #123/#129 的 P1 设备 HTTP、Cargo.lock、官方源差异与 listingStatus 证据仍按既有记录保持 BLOCKED / UNKNOWN / MISSING。
- 本轮只通过 GitHub 远端操作；未调用 Desktop Commander / Remote MCP。没有增加无调用方基础设施、定时扫描、飞书推送、BaoStock 回退或股票账本写入。

## 2026-12-08 UTC+8：本轮本地真实验收补录与 GitHub CI 复核

### 当前 main 准确验收
- 当前 main SHA：`41e2f7154d8115fc2208d6935427dc82404b4b48`（PR #135 merge commit）。
- Frontend run `48018056248`：Unit tests / production build SUCCESS；Browser E2E SUCCESS。
- Native run `48018056310`：Windows desktop installer SUCCESS；Android ARM64 ephemeral-signed smoke SUCCESS；signed release SKIPPED（按 workflow 设计）。
- 因此该 main SHA 的四项必需 CI（Unit/Build、Browser E2E、Windows、Android smoke）均 SUCCESS；签名 release 不属于本轮必需 smoke gate。

### P0 真实容差敏感性（用户提供的本地 Claude Code 实测，2026-12-08）
- 在 main `41e2f71` 执行：`ETF_TOLERANCE_LIVE=1 NODE_OPTIONS=--dns-result-order=ipv4first npx vitest run src/etf-screener/tolerance-sensitivity.live.test.ts`，exit 0。
- 15 组真实样本：5 只 ETF × 日/周/月；runAt `2026-12-08T08:22:56Z`；本地报告 `tolerance-report-main-41e2f71.txt`。
- 默认 `1e-4 / tolerance-v1` 未修改。报告指出该候选值处于分类高敏感区，穿越 / 柱体事件随 epsilon 2×/5× 有明显分类变化。
- 证据状态拆分：本轮 live test 执行 = PASS；“默认 epsilon 是否正确 / 是否应调整”的决策 = UNKNOWN（缺少经认可的 ground truth / false-positive 与 false-negative 判定标准）。因此 P0 阶段仍 IN_PROGRESS，不得将测试执行 PASS 等同于 P0 PASS。
- 环境说明：本机对 Eastmoney / SSE / SZSE live 测试需设置 `NODE_OPTIONS=--dns-result-order=ipv4first`；已定位为本机 Node/undici IPv6 路由不可达而 IPv4 可达。该环境开关不改变产品代码，也不应无证据推广为 GitHub CI 或所有用户的必需配置。

### P1 官方 ETF 名单差异（用户提供的本地实测）
- SSE 941 + SZSE 781 = 官方集合 1,722；Eastmoney 1,430。
- official-only：SSE 169 + SZSE 147 = 316；Eastmoney-only：24（SH）；跨所重复：0。
- 抓取包含 requestedAt/fetchedAt；SSE 端点不提供 snapshot date，不能将两源请求时间解释为同一时点快照。
- 此结果确认集合差异，不证明 316 只仍在市或 24 只已退市。逐项上市 / 终止上市公告核验与 listingStatus 语义仍 MISSING / UNKNOWN；生产 `manual-scan.ts` 继续使用现有 Eastmoney 池，不切换官方池。

### PR #123 Cargo.lock 证据更正
- PR #123 head：`82500b2ee544b4c42c305ce4c04777d75d1cf3c0`；已从该分支实际读取 `src-tauri/Cargo.lock`，确认包含 `tauri-plugin-http 2.2.0`。此前“Cargo.lock 缺少该包”的历史阻断记录已由真实 Cargo 生成提交解决。
- 该 head 的 Frontend run `47988662025`：Unit/Build、Browser E2E SUCCESS；Native run `47988661798`：Windows installer、Android ARM64 smoke SUCCESS；signed release SKIPPED。
- 仍未完成：Windows / Android 目标设备上的 Eastmoney 列表、报价、K 线、SSE/SZSE 官方列表 HTTP 请求，以及 AbortSignal 取消实测。目标设备证据继续 UNKNOWN；Cargo.lock 与 CI 不能替代实机验收。PR #123 暂不标 PASS。

### 相关 PR 与依赖边界
- PR #129 当前 head `b25aa5be8447a7c7f4e6719f472e0db318414baf`，base 为 PR #123 head `82500b2...`；Frontend push run `48009457710` 的 Unit/Build 与 Browser E2E 均 SUCCESS。它仍是官方名单证据 / 对账实现，不接入生产默认池；P0 容差决策、316/24 差异解释、listingStatus 权威核验及目标设备网络证据未齐前不合并 main。
- PR #134（P2 取消边界）head `1b5dc17e6b4d419f93f293de5ba73f2525ce9d96` 的 Frontend 与 Native smoke CI 均 SUCCESS，但 base 为旧 main `85e49650...`，且 P0/P1 前置门槛未完成，继续 OPEN / HOLD。
- PR #127（P2 缓存重启 E2E）、#126（P6 入账 E2E）、#128（P8 快照持久化）继续按 v1.2 依赖顺序 HOLD；不因历史 head CI 绿灯越级合并。
- 本轮未新增生产代码：P0 容差决策和 P1 目标设备 / listingStatus 证据仍有明确阻断，当前没有可在不越级、不猜测数据语义前提下合并的下一阶段生产代码任务。下一批代码工作应在 P0/P1 门槛解除后推进；不得为了满足“每轮代码落地”制造无效或越界改动。


## 2026-12-08 UTC+8：CI 触发去重与当前轮次复核

- 当前 main 基线仍为 `41e2f7154d8115fc2208d6935427dc82404b4b48`；该 SHA 的 Frontend run `48018056248` 与 Native run `48018056310` 均已终态 SUCCESS。Native signed release SKIPPED（按工作流设计），不属于本轮必需 smoke gate。
- 第一性原理复核发现 Frontend Checks 对 `feat/**`、`test/**` 分支 push 和 PR targeting main 同时触发；每个工作分支已有 PR 时，会对同一 head 重复运行 Unit/Build 与 Browser E2E。为减少重复计算但不削弱验收，已在独立分支 `chore/ci-dedupe-frontend-push-main-20261208` 将 push 触发限制为 main，保留 `pull_request: branches: [main]` 和 `workflow_dispatch`；测试内容、顺序、门槛均未更改，Native App Build workflow 未改。
- PR #136：head `271221f5ef675cd94600aa7d34029b0116a4f204`，base main `41e2f7154d8115fc2208d6935427dc82404b4b48`。准确 head Frontend run `48020208714`：Unit/Build SUCCESS；Browser E2E 最近查询 IN_PROGRESS。未取得终态前 PR 检查状态保持 IN_PROGRESS，不合并。
- 旧 PR #132 因 base 停留在旧 main 且与 #136 重复，已关闭；新 PR #136 从当前 main 建立，避免把旧分支的历史 CI 当成当前验收。
- P0/P1 的阻断没有改变：P0 容差默认值正确性仍 UNKNOWN（live 敏感性已执行，但缺少 ground truth 和误判判据）；P1 目标设备 HTTP/AbortSignal 实测仍 UNKNOWN，316/24 官方名单差异的逐项权威状态核验仍 MISSING。PR #123/#129 保持 OPEN；#134/#127 等后续阶段仍 HOLD，不得越级合并。
- 本轮新增的是一项 CI 配置变更（非生产功能代码）；它减少无效重复 CI，不宣称将总开发周期必然缩短 90%。没有启动后台轮询；Actions 状态以本轮最后一次查询为准。


## 2026-12-08 UTC+8：PR #136 合并、主线验收进行中与设备网络证据更新

### CI 去重变更已合并
- PR #136 `ci: avoid duplicate frontend runs on pull request branches` 已 squash 合并。
- 准确 PR head：`271221f5ef675cd94600aa7d34029b0116a4f204`；PR Frontend run `48020208714` 终态 SUCCESS：Unit tests / production build 与 Browser E2E 均 SUCCESS。
- merge/main commit：`553d0663e92758a19191681766c0cb6457ec3ae3`；相对此前 main `41e2f7154d8115fc2208d6935427dc82404b4b48` 仅新增 1 个提交，变更仅为 `.github/workflows/frontend-checks.yml`：push 仅监听 main，保留 pull_request targeting main 与 workflow_dispatch；未删除、跳过、弱化或重排测试，Native workflow 未修改。
- 合并后准确 main SHA `553d0663e92758a19191681766c0cb6457ec3ae3` 的 Frontend push run `48029152322` 最近查询仍 IN_PROGRESS：Unit/Build 与 Browser E2E 均运行中。因此 post-merge main CI 暂不能标 PASS；必须以该 SHA 的终态结果更新。

### P1 设备网络证据（用户提供的设备实测，非应用层验收）
- Android 设备重新接入：设备序列 `b2b45b8f`，OPPO PGU110；此前 adb 空列表的原因是 WSL adb server 与 Windows adb server 争用 5037 端口，停止双方 server 并重启 Windows adb 后恢复连接。
- 设备自带 curl：baidu.com HTTP 200；SZSE `fund.szse.cn/api/report/ShowReport` HTTP 200 / 24KB；SSE `query.sse.com.cn/commonSoaQuery.do` HTTP 000 / 15s timeout；Eastmoney `push2his.eastmoney.com` 与 `push2.eastmoney.com` 均 HTTP 000，连接快速 reset。
- SSE verbose 显示 curl 解析 AAAA 到不可达 IPv6 `2400:8200:8000:110:0:127:0:19`；Windows Node/undici 也观察到相同 IPv6 路径异常。设备 ping 域名走 IPv4 并可达。此设备 curl 是单地址尝试，不能代表 Tauri reqwest / tauri-plugin-http 的 Happy Eyeballs IPv6→IPv4 回落行为。
- Eastmoney reset 是设备网络环境异常的直接证据，但尚未在带 plugin-http 的应用内复现；不得将 curl 结果直接推断为 Tauri 请求必然失败。
- 设备 curl 不覆盖应用扫描按钮、请求响应解析、错误隔离或 AbortSignal 取消。因此 PR #123 的应用层 HTTP 与取消验收仍为 UNKNOWN；网络环境记录为 BLOCKED/受限，不得改成 PASS。若要关闭该验收，仍需本地构建并安装带 plugin-http 的 APK，驱动实际扫描并通过 logcat/可观测输出确认请求及取消行为；不得用 CI APK 构建或 curl 替代。

### P0/P1 阶段边界与后续 PR
- P0：5 ETF × 日/周/月的 15 组容差 live 敏感性测试已在 main `41e2f71` 执行成功；默认 `1e-4 / tolerance-v1` 不变。由于缺少经认可的 ground truth 与误判判据，默认值正确性仍 UNKNOWN，P0 不得标 PASS。
- P1 官方名单：SSE 941、SZSE 781、Eastmoney 1,430；official-only 316、Eastmoney-only 24。SSE 无 source snapshot date；集合差异不是上市/退市状态证明。逐项权威公告核验仍 MISSING，listingStatus 保持 UNKNOWN，生产扫描池不切换。
- PR #123 继续 OPEN / BLOCKED：Cargo.lock 已包含 tauri-plugin-http 2.2.0，PR exact-head CI 与 Cargo check 不能代替设备应用层 HTTP/取消验收。
- PR #129 继续 OPEN / HOLD：依赖 #123；官方抓取与集合差异证据不授权推断 listingStatus，也不授权切换生产池。
- PR #134（P2）、#127（P2 cache E2E）、#126（P6）、#128（P8）继续 HOLD；不得越过 P0/P1 门槛集成。
- 当前没有可安全合并的下一阶段生产代码任务：强行修改 IPv4 优先、切换官方默认池或推进 P2 都会超出证据/阶段授权。下一批并行工作应分成两个互不冲突的本地验收：其一完成 Tauri APK 的真实请求与取消；其二对 316/24 差异逐项关联权威上市/终止上市公告。P0 epsilon 决策须先取得 ground truth / 误判判据，不能靠增加测试数量替代。
- 本轮没有使用 Remote Desktop Commander；没有添加后台扫描、定时任务、飞书推送、BaoStock、股票账本写入或额外基础设施。


---

## 2026-12-08 P4 产品交互纠偏记录

- 发现：当前 ScannerPage.tsx 将通用 Operand / Rule DSL 直接暴露给用户（左右操作数、常数、lagBars、abs、minBars、周期内及周期间 AND/OR）。这与用户明确要求的简单 MACD 条件配置不符。
- 根因：不仅是 UI 文案问题；v1.2 手册原先也将通用规则编辑器写成了产品目标，导致代码按过度通用的抽象实现。
- 规范修正：以手册新增的“v1.2 产品交互纠偏补充：MACD 简单条件模型”为准。P4 目标改为固定简单条件；底层 Rule / evaluator 可作为兼容层，不得继续暴露其 DSL。
- 当前代码证据：main 553d0663e92758a19191681766c0cb6457ec3ae3 的 ScannerPage.tsx 存在 OperandEditor / RuleEditor，filter.ts 存在通用 operand、lag、abs、cross 和 AND/OR 求值。该事实不代表新交互已实现。
- 原 PR #137（仅交叉事件标签）已关闭并由 PR #139 取代，未合并；避免两个分支同时修改 ScannerPage.tsx。
- P4 状态：IN_PROGRESS。完整简化 UI、旧配置无损兼容、连续 N 根变化及其测试均未完成；不得将本条局部修正视为 P4 完成。
- 不变约束：MACD 公式、H/2、容差版本与默认值、确认 K 线、历史不足语义、ETF P0-P4 优先顺序均不因界面简化而改变。


## 2026-12-08 UTC+8：P4 MACD 简化界面代码分支交付

- 以 main `553d0663e92758a19191681766c0cb6457ec3ae3` 为基线创建独立代码分支 `fix/p4-simple-macd-condition-ui-20261208`，PR #139：<https://github.com/just2512/fund-boll-ledger/pull/139>。
- 当前准确 head：`e5203a25986d8b4f526026dbfdd49f78855cd222`；仅修改 `src/etf-screener/ScannerPage.tsx`。
- 已交付：普通用户界面改为 DIF 零轴关系、DIF/DEA 关系、金叉/死叉、柱体数值升降、柱体绝对长度伸缩等业务选项；隐藏左右 Operand、常数、lagBars、abs、minBars、容差值和 AND/OR 编辑器；启用周期及周期内条件固定 AND；保留旧配置无法映射的规则为可见 legacy 项，只有用户主动选择新条件才替换。
- 新启用周期若旧配置历史门槛为 0，自动使用现有系统默认门槛（月 100、周/日 160），不向用户开放门槛编辑。MACD 公式、H/2 归一、容差版本和 evaluator 未修改。
- PR #139 最新准确 head `789f6b1194c4aaede2d6c645a679b6475104ec19`；先前 head `e5203a25986d8b4f526026dbfdd49f78855cd222` 的 Frontend run `48055496932`、Native run `48055496958` 仍在运行，但不能覆盖新 head。新 head 的 CI 待触发 / 待查询。未取得终态前不标记 CI PASS，不合并。
- 当前 main `553d0663e92758a19191681766c0cb6457ec3ae3` 的 Frontend run `48029152322`：Unit/Build、Browser E2E 均 SUCCESS；同 SHA Native run 未查询到，记 MISSING。main 完整验收不能标 PASS。
- P4 尚未完整完成：连续 N 根变化的简化配置与测试仍待实现；旧配置若原先使用 OR，加载时保留原配置并暂停筛选，用户点击确认后才统一为 AND；原规则不丢失。金叉/死叉边界与 epsilon 事件测试仍须专项验证。PR #139 是局部 UI 代码交付，不代表 P4 PASS。
- P0 真实 epsilon 正确性仍 UNKNOWN；P1 设备 HTTP / AbortSignal 仍 UNKNOWN，316 条官方独有差异逐项权威核验仍 MISSING。PR #123/#129 不得合并；P2/P6/P8 PR 继续 HOLD。
- 本轮未启用定时扫描、后台轮询、飞书推送、BaoStock 或股票账本写入；未使用 Remote MCP。本记录只更新状态，不改变阶段门槛。

## 2026-12-08 最新复核：PR #123 真机原生 HTTP 证据、PR #139/#140 P4 交互纠偏

### 当前 main 基线
- 本轮查询 main SHA：`553d0663e92758a19191681766c0cb6457ec3ae3`。本记录不把该 main SHA 的历史 CI 结果外推到后续 PR head。
- 本轮没有合并代码进入 main；PR #139 仍 OPEN，PR #140 的测试改动已 fast-forward 集成到 #139 分支。

### P1 / PR #123：用户提供的 Find N2R 真机证据
- PR #123：`https://github.com/just2512/fund-boll-ledger/pull/123`；代码 head `82500b2ee544b4c42c305ce4c04777d75d1cf3c0`；base 仍需按最新 PR 元数据复核。
- 用户于 2026-12-08 提供 OPPO Find N2R（设备标识 `b2b45b8f`）实测结果：本地同签名 release APK 通过 `adb install -r` 覆盖安装成功，数据保留；App 真机 `isTauri() === true`；Eastmoney clist 请求在界面显示 Rust reqwest 格式 `error sending request for url`，目标为 `push2.eastmoney.com` ETF 列表接口（`pn=1&pz=100`）；连接 reset 后错误被展示，没有静默吞错、伪造成功或以缓存冒充本次结果。
- **子项结论：Native HTTP 路由调用与错误展示——用户提供的真机证据支持 PASS。** reqwest 格式错误与 `isTauri() === true` 联合支持请求进入 Tauri 原生 HTTP 分支；Eastmoney reset 是本次网络结果，不代表服务可达，也不构成原生 HTTP 实现失败。
- 同设备网络对照（用户提供）：SZSE `fund.szse.cn` curl 200；SSE `query.sse.com.cn` IPv6 超时；Eastmoney `push2/push2his` reset。该对照说明不同域名网络结果不同，不能概括为“设备整体网络不通”。
- **仍未完成 / UNKNOWN：**
  1. AbortSignal 在真实进行中的 Tauri reqwest 请求中是否实际取消，仍 UNKNOWN；即时 reset 没有提供可观察的挂起窗口。
  2. SZSE 官方名单在 App 的实际扫描/官方名单抓取路径中成功请求仍 MISSING；设备 curl 成功不能替代 App 路径。
  3. SSE App 请求仍未验证成功；设备 curl 的 IPv6 超时不能推断 App 在所有网络栈/地址族上必然失败。
  4. Eastmoney 列表、报价、K 线在 App 中成功返回仍未验证；本次只证明请求发出和错误处理。
- PR #123 的既有 exact-head CI：Frontend run `47988662025` SUCCESS；Native run `47988661798` SUCCESS（Windows installer、Android smoke PASS，signed release 按设计 SKIPPED）。CI 构建成功不替代上述设备运行时未完成项。
- **P1 阶段整体保持 IN_PROGRESS**。官方名单与 Eastmoney 的 316 / 24 集合差异、上市状态语义、SZSE App 成功路径、AbortSignal 取消均未因本条记录而关闭；不把子项 PASS 扩大为 P1 PASS。

### P4 / PR #139 与 #140：简化条件 UI 和验收同步
- PR #139：`https://github.com/just2512/fund-boll-ledger/pull/139`，分支 `fix/p4-simple-macd-condition-ui-20261208`。
- 初始生产 UI head `789f6b1194c4aaede2d6c645a679b6475104ec19`；Browser E2E 首轮失败 run `48055873456`：Unit tests / production build PASS；Browser E2E 52 passed / 7 failed。失败均集中于旧用例查找已删除的“月线宽松 60 预设”及历史根数输入控件，不是生产构建失败。
- Native run `48055873335` SUCCESS：Windows installer、Android ARM64 ephemeral-signed smoke PASS；Android signed release 按设计 SKIPPED。
- 已创建 PR #140（仅修改 `e2e/scanner.spec.ts`、`e2e/scanner-manual-refresh.spec.ts`、`e2e/scanner-isolation.spec.ts`），把验收操作改为启用月线、添加规则、选择“DIF 在零轴上方”，并验证业务配置持久化，不再依赖已移除的底层控件。
- PR #140 已 fast-forward 集成到 PR #139 分支并关闭为 merged；集成后 head 为 `e1566b208ec6b9d26314bc3a9c6629e93507c721`。PR #139 最新 head 已更新为该 SHA，当前仍 OPEN。
- 最新 head `e1566b208ec6b9d26314bc3a9c6629e93507c721` 的 Frontend run `48058061750` 与 Native run `48058061761` 已触发，最近查询均 IN_PROGRESS；不得沿用旧 head 的 Native success 或旧 head 的 Frontend failure 作为新 head 的最终结果。
- P4 仍 IN_PROGRESS：当前 UI 尚未实现连续 N 根柱体变化和“基本不变”等剩余业务条件；金叉/死叉边界专项验证也需独立覆盖。PR #139 不代表 P4 PASS。
- 本轮未修改 MACD 公式、容差默认值、historyTail、数据库结构或生产 evaluator；不改变 P0/P1 门槛。

### 本轮执行边界
- 没有合并任何 PR 到 main；当前 main 仍为 `553d0663e92758a19191681766c0cb6457ec3ae3`。
- UNKNOWN / MISSING 保持原状态；不得用真机 curl、构建成功或旧 SHA CI 替代 App 路径、取消传播和最新 SHA 验收。
- 不新增调度、BaoStock、股票账本写入、后台轮询、飞书推送或其它手册外能力。

### 2026-12-08 P4 简单条件 UI 与连续柱体条件补充

- PR #139 当前 head：`7e723a706081c8bd74b5d849569973a4cdc45705`；base main：`553d0663e92758a19191681766c0cb6457ec3ae3`；compare ahead 14 / behind 0。
- 生产 UI 仍仅修改 `src/etf-screener/ScannerPage.tsx`；E2E 修改 `e2e/scanner.spec.ts`、`e2e/scanner-manual-refresh.spec.ts`、`e2e/scanner-isolation.spec.ts`。
- PR #140 的 3 个 E2E 文件通过 fast-forward 集成到 #139 分支；PR #140 已 merged，集成 SHA `e1566b208ec6b9d26314bc3a9c6629e93507c721`。
- PR #141 的独立直方图条件编译器与测试通过 fast-forward 集成到 #139 分支；PR #141 已 merged，集成 head `d89146515649fb6f2015974d55217a6810880229`。
- 新增 `histogram-change.ts` / `histogram-change.test.ts`：柱体带符号上升/下降/基本不变、绝对长度扩张/收缩/基本不变；连续 N=1..5 展开为 N 个相邻柱体比较，固定 AND，要求 N+1 根。复用既有 evaluator 的 H/2 归一化与 epsilon，不改 MACD 公式或 tolerance。
- UI 将连续规则作为一个业务条件行显示，次数控件只显示“连续变化次数”；未暴露 lagBars、abs、Operand、minBars、tolerance 或 AND/OR。
- 定向直方图编译器单测 11 项 PASS。
- 当前 head 的 Frontend run `48059866147`：Unit tests PASS、Type-check / production build PASS、Browser E2E 60/60 PASS，整体 SUCCESS。
- 同一 head Native run `48059866169`：Windows desktop installer 与 Android ARM64 smoke 仍 IN_PROGRESS；Android signed release 按设计 SKIPPED。故 PR #139 整体检查仍 IN_PROGRESS，不能合并。
- PR #139 仍 OPEN；P4 整体仍 IN_PROGRESS，后续还须完成已确认 K 线交叉事件语义定向测试、历史不足诊断与旧配置兼容验收。不得将该 UI PR 的局部通过写成 P4 PASS。
- 本轮 main 未变化；没有代码合并进入 main。

### 2026-12-08 P1 PR 基线与 exact-head CI 再核对

- PR #123 head `82500b2ee544b4c42c305ce4c04777d75d1cf3c0`：Frontend run `47988662025` SUCCESS（Unit / Build、Browser E2E）；Native run `47988661798` SUCCESS（Windows installer、Android ARM64 smoke）；signed release 按设计 SKIPPED。
- PR #123 相对当前 main `553d0663e92758a19191681766c0cb6457ec3ae3`：ahead 8 / behind 4，merge base 为 `edc439e8d955908cc764715e45e5a4c55ff78559`。设备证据已补充，但分支仍需在合并前同步当前 main 并对新 head 重跑 CI；AbortSignal 设备中断测试仍 UNKNOWN。
- PR #129 head `b25aa5be8447a7c7f4e6719f472e0db318414baf`，base 为 PR #123 head `82500b2ee544b4c42c305ce4c04777d75d1cf3c0`；相对当前 main ahead 18 / behind 4，merge base 同为 `edc439e8d955908cc764715e45e5a4c55ff78559`。
- PR #129 exact-head Frontend run `48009457710` SUCCESS；未检索到该 exact head 的 Native manual workflow run，Native 状态 MISSING。不得沿用 PR #123 的 Native CI 结果替代 #129。
- PR #129 官方名单 316 条差异逐项核验仍 MISSING / UNKNOWN；用户设备 curl 的 SZSE 成功不是 App 官方名单请求路径的成功证据。
- P1 仍 IN_PROGRESS；两个 PR 均不合并，直到分支同步、exact-head 必需 CI、真实 App 路径及其余数据证据闭环。

### 2026-12-08 P4 / P2 CI 轮询补记

- PR #139 head `7e723a706081c8bd74b5d849569973a4cdc45705`：Frontend run `48059866147` SUCCESS（Unit tests、Type-check / production build、Browser E2E 60/60）；Native run `48059866169` SUCCESS（Windows installer、Android ARM64 ephemeral-signed smoke）；Android signed release 按设计 SKIPPED。
- PR #139 exact-head 必需 CI 现 PASS，PR 仍 OPEN；P0/P1/P2/P3 依赖门槛未整体关闭，因此不将 P4 标记 PASS，也不越级合并。
- P2 取消后缓存回退修复已从旧基线 PR #134 转为当前 main 基线 PR #142：`https://github.com/just2512/fund-boll-ledger/pull/142`；head `2dcee417db0d85371166887cac3d5cfe30c164bb`，base `553d0663e92758a19191681766c0cb6457ec3ae3`，ahead 2 / behind 0，仅修改 `manual-scan.ts` 与其测试。
- PR #142 已触发 Frontend run `48061134481`、Native run `48061134082`，最近轮询均 IN_PROGRESS；PR #134 已关闭并由 #142 取代，不能沿用旧 head CI 作为 #142 的验收。
- 当前 P4 与 P2 两条代码工作流并行运行；无同文件修改冲突。main 未变化，未合并新代码进入 main。


## 2026-12-08 UTC+8：PR #142 / #139 exact-head CI 终态复核

### main 基线
- 当前 main 仍为 `553d0663e92758a19191681766c0cb6457ec3ae3`，本轮没有合并 PR。
- main Frontend push run `48029152322` 已终态 SUCCESS（Unit/Build、Browser E2E）。该 SHA 未检索到 Native workflow_dispatch / push run；main Native 完整验收记为 MISSING，不把 PR 分支 Native CI 外推到 main。

### PR #142：P2 取消后停止缓存回退
- PR head `2dcee417db0d85371166887cac3d5cfe30c164bb`，base main `553d0663e92758a19191681766c0cb6457ec3ae3`，ahead 2 / behind 0。
- 变更严格限定于 `src/etf-screener/manual-scan.ts` 与 `src/etf-screener/manual-scan.test.ts`；新增 3 行生产逻辑、30 行测试，覆盖缓存读取 reject / delayed resolve 在取消后不得触发实时回退，同时保留未取消时 cache I/O 故障的 live fallback。
- Frontend run `48061134481`：Unit tests、Type-check / production build、Browser E2E 均 SUCCESS。
- Native run `48061134082`：Windows installer、Android ARM64 ephemeral-signed smoke 均 SUCCESS；signed release SKIPPED（按工作流设计）。
- PR #142 exact-head 自动检查 PASS；PR 保持 OPEN。P2 阶段及合并仍受 P0/P1 依赖门槛约束，不提前集成。

### PR #139：P4 MACD 简化条件 UI
- PR head `7e723a706081c8bd74b5d849569973a4cdc45705`，base main `553d0663e92758a19191681766c0cb6457ec3ae3`，ahead 14 / behind 0。
- Frontend run `48059866147`：Unit tests、Type-check / production build、Browser E2E 60/60 均 SUCCESS。
- Native run `48059866169`：Windows installer、Android ARM64 ephemeral-signed smoke 均 SUCCESS；signed release SKIPPED（按工作流设计）。
- PR #139 exact-head 自动检查 PASS；PR 保持 OPEN。P4 阶段整体仍受 P0-P3 依赖约束，且历史不足诊断、旧配置兼容及交叉事件语义仍按前述台账要求核验；不得将局部 UI PR 标为 P4 PASS。

### 当前集成决策
- PR #142、#139 均不合并 main：CI 绿灯只证明各自 head 的自动检查，不解除阶段依赖。
- PR #123 相对当前 main 仍 ahead 8 / behind 4；PR #129 ahead 18 / behind 4；PR #127 ahead 3 / behind 3。旧 head CI 不替代同步后 exact-head CI。
- P0 epsilon 正确性继续 UNKNOWN；P1 真实 App 路径取消、SZSE 官方源成功与 316/24 差异权威核验继续 UNKNOWN / MISSING。
- 本轮没有擅自创建越级生产改动。当前可安全推进的代码批次已在 PR #142 / #139 落地并通过 exact-head CI；下一批生产集成需先关闭 P0/P1 的数据与设备证据门槛。不得为制造提交而修改默认容差、推断 listingStatus、切换生产名单或绕过阶段顺序。


## 2026-12-08 UTC+8：P4 histogram cross 规范化边界独立测试分支

- 当前 main 基线仍为 `553d0663e92758a19191681766c0cb6457ec3ae3`。
- 新建独立分支 `test/p4-histogram-cross-normalization-20261208`，PR #143：<https://github.com/just2512/fund-boll-ledger/pull/143>。
- 当前 head：`b863b681645b9786947769e53b99b722e3af2f2b`；base 为当前 main，ahead 1 / behind 0；唯一修改文件 `src/etf-screener/filter.test.ts`，与 PR #139 的文件所有权不重叠。
- 新增三项回归：histogram cross 的 H/2 规范化、严格 ±epsilon 边界、withinBars 最近 N 对窗口边界。未改生产计算、容差默认值、UI、数据源或账本。
- PR #143 exact-head Frontend run `48064535805` 与 Native run `48064535525` 已触发；本次台账更新时两者均 IN_PROGRESS。未取得终态前状态不是 PASS。
- PR #139 exact-head Frontend `48059866147` / Native `48059866169` 均 SUCCESS；PR #142 exact-head Frontend `48061134481` / Native `48061134082` 均 SUCCESS。两者仍 OPEN，阶段整体仍不得越过 P0/P1 依赖门槛。
- main Frontend push run `48029152322` 为 SUCCESS；当前 main SHA 未检索到 Native push / workflow_dispatch run，main Native 记 MISSING。
- P0 epsilon 正确性继续 UNKNOWN；P1 真机应用层请求取消、SZSE App 路径成功仍 UNKNOWN/MISSING，316/24 名单差异的权威逐项核验仍 MISSING。不得调整 `1e-4 / tolerance-v1`、推断 listingStatus 或切换生产名单。
- 本轮新增的是独立自动化回归测试代码，不是生产功能，不宣称 P4 或任何阶段 PASS。下一步在 PR #143 exact-head CI 终态后复核；真实数据与真机验收仍由本地 Claude Code 执行。


### PR #143 exact-head CI 轮询补记

- head `b863b681645b9786947769e53b99b722e3af2f2b` 的 Frontend run `48064535805`：Unit tests / type-check / production build job 已 SUCCESS；Browser E2E job仍 IN_PROGRESS。
- 同一 head Native run `48064535525`：Windows installer 与 Android ARM64 smoke job仍 IN_PROGRESS；Android signed release按工作流设计 SKIPPED。
- 因 Browser E2E 和 Native smoke 尚未终态，PR #143 overall CI 保持 IN_PROGRESS，不合并、不标 PASS。


## 2026-12-08 UTC+8：PR #143 完成验收与 P4 legacy 兼容缺陷修复

### 基线与 main
- 当前 main 仍为 `553d0663e92758a19191681766c0cb6457ec3ae3`，本轮未合并代码。
- main Frontend push run `48029152322`：SUCCESS；该 SHA 的 Native push / workflow_dispatch run 未检索到，记 MISSING。

### PR #143：histogram cross 边界测试
- head `b863b681645b9786947769e53b99b722e3af2f2b)，base main，ahead 1 / behind 0。
- Frontend run `48064535805`：Unit/Build 与 Browser E2E 均 SUCCESS。
- Native run `48064535525`：Windows installer 与 Android ARM64 ephemeral-signed smoke 均 SUCCESS；signed release SKIPPED（按工作流设计）。
- PR #143 exact-head 必需自动检查 PASS；PR 保持 OPEN。该提交只增加 `src/etf-screener/filter.test.ts` 的 H/2、严格 epsilon 边界和 withinBars 窗口测试，不改变生产计算或容差默认值；不代表 P4 阶段 PASS。

### PR #139：legacy 条件占位项缺陷
- 对已验收 UI 代码复核发现：`legacy` 选项对新规则仍可选；选择它会调用默认规则生成器，将规则替换成 DIF > 0，违反旧配置无损保留约束。
- 已修复：`legacy` 仅在当前规则本身为 legacy 时保持可选；新建规则中的 legacy 选项禁用。未改 MACD evaluator、公式、H/2、epsilon、存储结构或行情逻辑。
- 新增独立 E2E 文件 `e2e/scanner-legacy-condition.spec.ts`：以既有 v2 DIF >= 0 规则和 DIF=0 快照验证旧规则仍命中；验证新规则不能选 legacy；删除新规则后原规则仍命中。
- 先在子分支 `fix/p4-preserve-legacy-rule-selection-20261208` 提交，随后 fast-forward 集成到 PR #139 分支；临时 PR #144 已关闭，避免对同一 PR head 的重复集成。
- PR #139 最新 head `dbb7dd9f76a1383c1635e0e8d97604a508ea541c`，base main。Frontend run `48066256559`、Native run `48066256506` 已触发；最近轮询时 Unit/Build、Browser E2E、Windows installer、Android smoke 均 IN_PROGRESS。旧 head `7e723a706081c8bd74b5d849569973a4cdc45705` 的绿色 CI 不替代新 head；新 head 未终态前不标 CI PASS、不合并。
- 本轮新增代码提交：生产 UI 一行行为修复 + 101 行新 E2E；commit `c2a3be1566165763ab3a535e5a5a971eb9751407`、`dbb7dd9f76a1383c1635e0e8d97604a508ea541c`。

### PR #142
- head `2dcee417db0d85371166887cac3d5cfe30c164bb` 的 Frontend run `48061134481` 与 Native run `48061134082` 均 SUCCESS；局部修复自动验收 PASS。
- PR 保持 OPEN；P2 阶段依赖 P0/P1，仍不提前合并。

### 未解除的阶段门槛
- P0：真实行情敏感性执行已 PASS；默认 `1e-4 / tolerance-v1` 正确性因缺少认可 ground truth 和误判判据仍 UNKNOWN。
- P1：官方名单 316 / 24 集合差异逐项权威核验仍 MISSING；listingStatus 仍 UNKNOWN；目标设备 App 路径的请求成功与真实 AbortSignal 中途取消仍 UNKNOWN / MISSING。
- PR #123 / #129 继续受 P1 设备与名单证据门槛约束；P2/P6/P8 继续遵守 ETF-first 依赖顺序。
- 不增加 Provider、缓存基础设施、定时扫描、后台调度、飞书推送、BaoStock 或股票账本写入。


## 2026-12-08 夜间复核：P2/P4 集成、P1 设备证据与取消触达性

### 当前主线与准确 SHA 验收
- 当前 main：`f6dc595a17ce2af52cf8bd8cecdb726c1eecfeeb`；本次提交仅为 PR #145 的台账记录。
- P2 / P4 代码合并主线 SHA：`51a61a714c9cba255e1a28c3474de22f3de28a23`。
- PR #142 合并 SHA：`e67ffb6c766081a2e83dc46fbf7d9adab3a0dff3`；PR #143 合并 SHA：`f14b160fb7c5bf3ff64c9b20d9bef7fba598732d`；PR #139 合并 SHA：`51a61a714c9cba255e1a28c3474de22f3de28a23`。
- 合并后 main SHA `51a61a7...` 的 Frontend run `48070321872`：Unit / Build、Browser E2E 均 SUCCESS；Native run `48070321865`：Windows installer、Android ARM64 smoke 均 SUCCESS，signed release 按工作流设计 SKIPPED。
- 当前 main SHA `f6dc595...` 的 Frontend push run `48072153114` SUCCESS。该 SHA 只增加台账文档；未发现对应 Native push run，不把旧 SHA 的 Native 结果冒充当前 SHA 运行记录。

### P1 设备 / 数据验收更新（用户提供的本轮实测）
- Native HTTP 路由：OPPO Find N2R 上 `isTauri() === true`，Eastmoney 请求呈现 Rust reqwest 格式的 `error sending request for url`，错误被 App 如实显示。该证据支持 App 进入 Tauri native HTTP 路径和错误透传；不证明 Eastmoney 请求成功。
- 官方名单集合：此前一次成功完整抓取统计为 SSE 941、SZSE 781、Eastmoney 1,430；official-only 169 + 147 = 316，Eastmoney-only 24。该统计是历史成功快照证据，不是本轮新抓取。
- 本轮两次 SSE 重抓均被服务端 reset：连接到 `101.226.30.206:443` 后收到 428B，随后对端关闭，`bytesRead=0`。本轮未获得新 SSE 快照；不得把历史统计表述为本轮重抓成功。
- App 路径 SZSE 请求仍 MISSING：生产扫描 UI 没有调用 `fetchOfficialEtfUniverse` 的入口；PR #129 明确保持官方抓取器不接入默认扫描数据源。没有触发点就不能声称 App 路径验证已完成。
- Tauri AbortSignal 设备中途取消仍 UNKNOWN：设备 Eastmoney 请求约 0.13–0.18 秒即 reset；重试等待窗口约 1.3 秒。原取消按钮窄且右对齐，坐标点击存在命中偏差。本轮没有得到有效的进行中请求取消样本，不能判 PASS 或 FAIL。
- P0：15 组容差敏感性测试报告为 PASS；但默认 `1e-4` 是否正确仍 UNKNOWN。缺少已认可 ground truth 和误判判据，不改变生产默认值。

### 本轮远端代码交付：PR #146
- PR #146：`https://github.com/just2512/fund-boll-ledger/pull/146`；分支 `fix/p1-cancel-scan-touch-target-20261208`。
- Base：`f6dc595a17ce2af52cf8bd8cecdb726c1eecfeeb`；head：`ac240f4debc6613fa431e56738f4942210bc44ba`；ahead 2 / behind 0。
- 文件：`src/styles.css`、新增 `e2e/scanner-cancel-touch-target.spec.ts`。
- 将扫描操作按钮统一最小点击区域设为 124 × 44 CSS px；新增浏览器 E2E 通过可访问名称定位取消按钮，不再依赖固定屏幕坐标，并验证取消反馈。
- 该改动只解决按钮触达性和浏览器端交互回归，不证明 Android WebView 设备触控或 reqwest AbortSignal 中途取消。
- Exact-head Frontend run `48075255849` 与 Native run `48075255667` 已触发；最近轮询时 Browser E2E、Unit/Build、Windows installer、Android smoke 均 IN_PROGRESS，signed release 按工作流设计 SKIPPED。未终态前不得标记 CI PASS，也不合并。

### P1 分支状态与产品裁决边界
- PR #123 当前 head `82500b2ee544b4c42c305ce4c04777d75d1cf3c0`；相对当前 main ahead 8 / behind 8。原 PR-head Frontend / Native CI 曾 PASS，但分支需同步后对新 head 重跑。
- PR #129 当前 head `b25aa5be8447a7c7f4e6719f472e0db318414baf`；相对当前 main ahead 18 / behind 8；Frontend exact-head run `48009457710` SUCCESS，Native exact-head 证据 MISSING。官方名单抓取器仍不得接入生产默认池。
- 不擅自增加用户可见的“拉官方名单”按钮。若要验证 SZSE 的 App/reqwest 路径，必须先明确批准一个最小手动触发入口；否则保持 MISSING。
- P1 不因 native HTTP 路由证据而整体 PASS。官方差异解释、listingStatus 语义、SZSE App 路径成功、设备中途取消仍未全部满足。

## 2026-12-08 UTC+8：PR #151 官方 ETF 名单抓取器合并与 CI 复核

### 主线代码交付
- 合并 PR #151：<https://github.com/just2512/fund-boll-ledger/pull/151>，squash merge commit：`c157ed186d11f42713a77fd4fbbf937ee904970c`。
- PR head：`f758a153fefaa4df89827da1dee2eebea62f8ad6`；base main：`74c8c6dd03e382c2eeb4cddb33703f05ac2c5178`。
- 变更仅四个文件：`official-universe.ts`、`official-universe-fetch.ts`、`official-universe-fetch.test.ts`、`official-universe.live.test.ts`。新增 SSE FUND_LIST / SZSE 1000_lf 分页抓取、请求参数证据、分页元数据和 rowCount 校验、交易所身份及重复代码校验、共享限流、取消传播；listingStatus 保持 UNKNOWN，货币 ETF 仍 opt-in。
- 不接入生产手动扫描入口、不切换默认池、不新增按钮、调度、后台任务或通知。

### Exact-head 与合并后 CI
- PR #151 Frontend run `48083910100`：Unit/production build、Browser E2E 均 SUCCESS。
- PR #151 Native run `48083909726`：Windows installer、Android ARM64 ephemeral-signed smoke 均 SUCCESS；长期签名 release 按工作流条件 SKIPPED。
- 合并后 main SHA：`c157ed186d11f42713a77fd4fbbf937ee904970c`。
- 合并后 main Frontend run `48087892400`：本记录时 IN_PROGRESS。
- 合并后 main Native run `48087892235`：本记录时 IN_PROGRESS。
- main 合并后 CI 未终态前不得标记 main 完整验收 PASS；必须继续按准确 SHA 轮询。

### 被替代 PR 清理
- PR #123（Native HTTP）由已合并 PR #149 的同一组 8 个文件变更替代，已关闭，未合并。
- PR #129（旧基线官方名单抓取）和 PR #150（旧基线重建）均由 PR #151 的四文件当前 main 基线实现替代，已关闭，未合并。
- PR #151 合并前已核对 changed files 与 main compare：仅四个目标文件，ahead 4 / behind 0。

### 阶段状态与未完成证据
- P1 官方名单抓取代码：代码已合并；PR exact-head Frontend/Native 自动验收 PASS。
- P1 官方名单真实重抓、官方与 Eastmoney 差异逐项权威解释、App 内官方源成功请求、Tauri 原生请求中途取消：仍按既有状态 MISSING / UNKNOWN，不因 CI 或代码合并升级。
- P0 默认 `epsRel=1e-4` 的 ground-truth 正确性仍 UNKNOWN；不修改默认容差。
- 不启动 P2，也不越级合并 P2/P4 工作；等待 P0/P1 必需真实数据与设备门槛满足后按路线图推进。
- 本轮本地设备实测与真实数据重抓由本地 Claude Code 执行；本轮没有伪称完成本地验收。


## 2026-12-08 UTC+8：P1 官方名单抓取失败联动取消修复（PR #153）

### 代码交付
- 基线 main：`c157ed186d11f42713a77fd4fbbf937ee904970c`。
- 独立分支：`fix/p1-cancel-sibling-official-fetch-20261208`。
- PR #153：<https://github.com/just2512/fund-boll-ledger/pull/153>。
- head / commit：`e7f5b4ac797e26c085a2ed0439dffff8c6c39fbb`；ahead 1 / behind 0。
- 只修改 `src/etf-screener/official-universe-fetch.ts` 与 `src/etf-screener/official-universe-fetch.test.ts`。
- 修复：SSE / SZSE 两路抓取仍保持并行和全量成功才返回；任一路失败时通过共享 AbortController 取消另一条请求，避免失败后继续占用共享限流器。
- 新增定向并发测试：一方失败后，断言另一方在途请求收到 AbortSignal。
- 不改生产扫描池、默认名单、扫描页 UI、上市状态、不引入调度；不启动 P2。

### PR #153 exact-head 自动验收（查询时间：2026-12-08 UTC+8）
- Frontend run `48090687613`：Unit Tests / Type-check / Production Build = SUCCESS；Browser E2E = IN_PROGRESS。
- Native run `48090687575`：Windows installer = IN_PROGRESS；Android ARM64 ephemeral-signed smoke = IN_PROGRESS；signed release = SKIPPED（工作流条件）。
- PR 未合并；exact-head 必需门禁未全部终态前不得合并或记 PASS。

### 当前 main 合并后 CI 复核
- main SHA：`c157ed186d11f42713a77fd4fbbf937ee904970c`。
- Frontend run `48087892400`：SUCCESS（Unit/Build、Browser E2E）。
- Native run `48087892235`：Windows installer SUCCESS；Android ARM64 smoke IN_PROGRESS；signed release SKIPPED。
- 本轮未获得新的 live 数据或真机请求样本；不改变 P0/P1 未决状态。
- 本轮没有连接或执行本地 Claude Code；真实数据、SZSE 80 只覆盖差异和设备专项仍由本地环境执行。


## 2026-12-08 UTC+8：PR #153 合并、PR #155 SZSE 80 条核验完成（本次复核更新）

### 生产代码交付与 exact-head 验收
- PR #153：<https://github.com/just2512/fund-boll-ledger/pull/153>，已 squash 合并。
- 代码 head：`e7f5b4ac797e26c085a2ed0439dffff8c6c39fbb`；merge commit：`2ceae4b90df0a6725723a25a377ed87a7a89d1c1`。
- 变更仅 `src/etf-screener/official-universe-fetch.ts`、`src/etf-screener/official-universe-fetch.test.ts`：SSE / SZSE 任一路失败时取消 sibling 在途请求；保留并行获取与全量成功才发布快照。
- Exact-head Frontend run `48090687613`：Unit / Type-check / Build = SUCCESS；Browser E2E = SUCCESS。
- Exact-head Native run `48090687575`：Windows installer = SUCCESS；Android ARM64 ephemeral-signed smoke = SUCCESS；signed release = SKIPPED（按工作流条件）。
- 因此 PR #153 的 exact-head 必需 CI = PASS；不等同于设备上真实 Eastmoney 请求中途取消 PASS。

### PR #155：官方名单 80 条 SZSE 差异核验
- PR #155：<https://github.com/just2512/fund-boll-ledger/pull/155>，已 squash 合并 main，merge commit：`c5b64b3f261aa371ca879924ebb7db0fda00211c`。
- 证据文档：`docs/ETF_SCANNER_LIVE_EVIDENCE_20261208.md`。
- 对 80 条 SZSE 股票基金 official-only 逐项核验官方 `ssrq` 上市日期与简称：80/80 均为跨境港股 ETF，非港股 0；上市年份 2018–2026，不是新上市滞后。
- 结论：这是 Eastmoney `clist b:MK0021,b:MK0022` 未覆盖跨境港股 ETF 段造成的口径差异，不是 A 股股票 ETF 漏项。
- 已同步修正文档「未关闭」列表，不再把 80 条写为待核验。
- 未推断任何 listingStatus；listingStatus 仍 UNKNOWN。SSE `subClass=33` 的 127 条细分仍需权威分类映射，不能按名称/代码猜测。

### 最新 main 与合并后 CI
- 当前 main：`c5b64b3f261aa371ca879924ebb7db0fda00211c`。
- main 最新 Frontend push run `48094635540`：Unit / Build = SUCCESS；Browser E2E = IN_PROGRESS（查询时）。
- Native run `48094521929` 对应代码 merge commit `2ceae4b90df0a6725723a25a377ed87a7a89d1c1`：Windows installer 与 Android ARM64 smoke 查询时均 IN_PROGRESS；signed release = SKIPPED。该 Native run 的 SHA 比当前 main 少一个仅更新证据文档的提交；不得写成当前 main exact-SHA Native PASS。
- 当前 main SHA `c5b64b3f261aa371ca879924ebb7db0fda00211c` 尚未发现 Native workflow_dispatch run；当前 SHA 的 Native exact-SHA 状态记 MISSING，不用旧 SHA 结果替代。

### P0 / P1 阶段边界（未改变）
- P0 默认 `1e-4 / tolerance-v1`：15 组敏感性测试 PASS；默认值正确性仍 UNKNOWN。敏感性曲线没有自然断点，epsilon 是比较策略参数，不可从样本分布单独推导“唯一正确值”；没有认可的 ground truth / 判据前不改默认值。
- P1 官方接口 curl 原始数据与现有解析器证据已记录：SSE 941、SZSE 781；当前 Node undici live 测试持续遭 SSE IPv4 reset，标 BLOCKED，不等同于解析器失败。
- P1 80 条 SZSE 差异已关闭；24 条 Eastmoney-only 货币 ETF 口径差异已确证；316 条 official-only 其余类别已有分类统计，但 SSE subClass 33 的 127 条仍未完成权威细分映射。
- P1 listingStatus = UNKNOWN；分类和上市日期不能证明当前 active / suspended / delisted。
- P1 App 内官方名单成功请求 = MISSING：抓取器仍未接入生产扫描路径；本轮未增加用户可见按钮、未切换默认池。未经产品授权不得改变这一边界。
- 设备 in-flight AbortSignal = UNKNOWN：本轮新增的 sibling 失败取消是确定性代码级测试；不代表设备上真实请求中途取消已复现。
- P0/P1 必需门槛未全部满足；按手册 15.4 不启动依赖阶段 P2，不合并 P2/P4 后续分支。没有可在不越级、不扩大产品范围前提下独立推进的下一阶段生产代码任务。
- 本轮没有连接或执行本地 Claude Code；没有声称完成本地构建、真实数据重抓或真机验收。

### 流程复核
- 本轮生产代码 PR #153 与官方名单证据 PR #155 分别小批量合并；exact-head CI 与 merge 后 CI 分开记录。
- PR #153 的 exact-head 前端和原生门禁已终态 PASS；main merge 后的 Native 仍在旧于当前 main 一个文档提交的代码 SHA 上运行，当前 main Frontend Browser E2E 仍 IN_PROGRESS。
- 不为满足“并行数量”制造无依赖任务；P2 依赖 P1 阶段门槛，不能并行提前开工。


## 2026-12-09 当前主线复核与 P1 官方名单运行时入口

### 最新主线与已集成修复
- PR #157 已合并，merge SHA：`085c9a0df2a1fd6ca2aa64eff47567574c931744`。修复 ETF 策略 readiness 对缺失 `adjustment` 和缺失 / unknown `instrumentStatus` 的放行问题；缺失证据保持 UNKNOWN，策略 executor 不执行。
- PR #158 已合并，merge SHA / 当前 main：`3180ceaed4930c7ca0dae776f4caca2b707154f5`。127 条 SSE subClass=33 已按官方分类表定性为 `marketScope=cross_border`；`assetClass=unknown` 是官方宽泛跨境分类不揭示底层资产的结果。listingStatus 继续 UNKNOWN。
- PR #157 准确 head `6f70b875f8df7b85fdaaabe83a6ac6adacb71fc1`：Frontend Unit/Build、Browser E2E、Native Windows installer、Android ARM64 ephemeral smoke 均 PASS；Android signed release 按流程 SKIPPED。
- PR #158 准确 head `77f9095dc9c41586ec6eaf3ec16d41bd974d21c4`：Frontend Unit/Build、Browser E2E PASS。两 PR 合并后的 main SHA `3180ceaed4930c7ca0dae776f4caca2b707154f5` 的合并后 Frontend / Native workflow 已触发，当前仍 IN_PROGRESS，未以 PR head CI 替代 main CI。

### P0 状态
- ETF 缺失复权和证券状态证据门禁已由 PR #157 修复并合并。
- 真实样本 15 组的 epsilon 敏感性结果没有自然分界点；默认 `1e-4 / tolerance-v1` 缺 ground truth 与误判判据，继续 UNKNOWN，不调整默认值。
- P0 阶段整体仍 IN_PROGRESS，不因 PR #157 合并而 PASS。

### P1 官方名单与设备
- PR #158 已关闭 subClass=33 分类解释缺口；316 条 official-only 与 24 条 Eastmoney-only 的差异解释按该专项证据记录，不据此推断 listingStatus。
- 新增 PR #159：`https://github.com/just2512/fund-boll-ledger/pull/159`。分支 `feat/p1-official-universe-manual-entry-20261209`，基于最新 main `3180ceaed4930c7ca0dae776f4caca2b707154f5`，head `67b6941f84f4e8972f5282c24cbb6e436baea06c`，compare ahead 1 / behind 0。
- PR #159 在 ETF 扫描页增加用户手动触发的两所官方名单只读核验入口，复用既有 `fetchOfficialEtfUniverse` 与 Tauri HTTP transport，支持取消，展示 SSE / SZSE 页数与条数；失败不改变当前扫描池。E2E 覆盖两所模拟响应和“不写入扫描池”边界。
- PR #159 不将官方名单直接作为生产扫描池；listingStatus 仍 UNKNOWN。其 Frontend / Browser E2E / Native Windows / Android smoke 当前均 IN_PROGRESS；Android signed release 按流程 SKIPPED。必须等待准确 head 的必要 job 完成。
- 设备证据（用户提供）：Native HTTP 路由在设备 commit `b2b45b8f` 已验证；官方名单成功请求此前因无 UI 入口而 MISSING。PR #159 提供了手动触发点，但真机成功请求尚未取得新证据；in-flight 取消仍 UNKNOWN，待设备上形成可取消的挂起请求窗口。
- P1 整体继续 IN_PROGRESS；官方分类专项已完成不等于运行时接入和设备验收完成。

### 阶段顺序
- P0 / P1 阶段门槛未全部 PASS 前，不推进 P2 集成，不合并旧 base 的 #126 / #127 / #128。
- 不启用 BaoStock，不扩展股票池，不更改 ETF 不复权口径，不把股票写入基金账本；不增加定时扫描、后台调度、常驻轮询或飞书推送。


## 2026-12-09 UTC+8：PR #159 合并与 P1 真机证据更新

### 当前主线与 PR #159
- PR #159「核验交易所官方名单」已 squash 合并，merge SHA：8c94286677efadd78b61ef06cf4995c015d83df8；合并前 head：67b6941f84f4e8972f5282c24cbb6e436baea06c。
- Exact-head Frontend run 48228775149：Unit / production build SUCCESS、Browser E2E SUCCESS。
- Exact-head Native run 48228775147：Windows installer SUCCESS、Android ARM64 ephemeral smoke SUCCESS；Android signed release SKIPPED（按工作流条件）。
- PR #159 只提供手动、只读的 SSE/SZSE 官方名单核验入口；不改变生产扫描池，不把官方名单成员资格解释为在市状态。
- 合并后 main SHA 8c94286677efadd78b61ef06cf4995c015d83df8 的 Frontend run 48239189751 与 Native run 48239189715 查询时均 IN_PROGRESS；须继续按该 SHA 轮询，不能用 PR exact-head 结果替代合并后 CI。

### P1 真机证据（用户提供，PR #160 文档变更待同步）
- OPPO b2b45b8f 安装 PR #159 手动入口 release APK，同签名覆盖升级且数据保留。
- App 通过 Tauri reqwest 成功抓取 SSE 941 条 / 1 页、SZSE 781 条 / 40 页，跨所重复代码 0；获取时间 2026-12-09T05:39:07.238Z。此项从 MISSING 更新为 PASS。
- 官方名单请求进行中点击取消，界面确认已取消、按钮复位、未写快照、未改变扫描池；设备 in-flight AbortSignal 取消从 UNKNOWN 更新为 PASS。
- Native HTTP 成功请求路径与原生错误透传均有设备证据。真机截图由用户本地保留，不将截图文件伪称已提交。
- PR #160 因旧基线 mergeability=false，已从当前 main 重建等价证据同步 PR #161（单文件文档变更）；PR #161 exact-head CI 与可合并状态待核验。

### P0 / P1 未决边界
- P1 官方名单分类差异 316 / 24 已按官方字段解释；真机 App 成功请求与 in-flight 取消已 PASS。
- listingStatus 仍 UNKNOWN：分类、上市日期、官方名单成员资格均不能单独证明 active / suspended / delisted；不得把 unknown 改成 active，也不得将官方名单直接并入生产扫描池。
- P1 阶段整体仍 IN_PROGRESS，直至 listingStatus 权威来源与逐项状态语义达到手册门槛。
- P0 默认 1e-4 / tolerance-v1 正确性仍 UNKNOWN：15 组敏感性曲线没有自然分界点，缺少已认可 ground truth / 误判判据；不调整默认值。
- P0/P1 未 PASS 前不提前集成依赖阶段 P2，也不合并 P2/P6/P8 的 HOLD PR。

### MACD 条件界面执行边界
- main 当前界面已有固定语义选项，但仍将 DIF 零轴、DIF/DEA、交叉和柱体变化全部压在单个条件下拉框中；这是交互呈现不足，不是指标计算公式缺失。
- 按手册 §9 / P4 纠偏要求，目标应为固定金融语义条件行：DIF 零轴关系、DIF/DEA 比较关系、金叉/死叉事件、柱体带符号变化、柱体绝对长度变化；比较关系由紧凑比较控件表达，月/周/日独立、全部 AND。内部 Rule/evaluator 继续兼容旧配置，不另写 MACD 计算器。
- P3 当前仍 IN_PROGRESS；依手册 P3 未 PASS 前不得开始新的 P4 正式 UI 工作。本轮不越级提交 UI 改造，先完成 P3 真实数据逐根验收与 P0/P1 阻断项。

## 2026-12-09 UTC+8：P3 live 样本门槛纠错与 CI 复核

### 主线 / CI
- PR #161 已以 squash merge 合并，merge SHA：`a77a4b1c0b1c04e6ffb1067f55275c480a830726`；仅同步 P1 真机官方源成功请求与 in-flight 取消证据文档。被替代的 PR #160 已关闭，未合并。
- main SHA `8c94286677efadd78b61ef06cf4995c015d83df8` 的 Frontend run `48239189751`：Unit/Build、Browser E2E SUCCESS；Native run `48239189715`：Windows installer、Android ARM64 ephemeral smoke SUCCESS；signed release 按工作流设计 SKIPPED。
- merge 后 main SHA `a77a4b1c0b1c04e6ffb1067f55275c480a830726` 的 Frontend push run `48243380554` 在记录时 Browser E2E IN_PROGRESS；Unit/Build SUCCESS。文档变更不需要把旧 SHA Native 结果冒充新 SHA Native 结果。

### 本地专项验收（用户提供）
- main `8c94286677efadd78b61ef06cf4995c015d83df8`：P3 六类 ETF 周/月聚合对照 PASS；6 类、每只周 200 / 月 120 有效交集，合计 1920 组收盘价 0 差异；MACD barsUsed/asOfDate/emaSeedDate、DIF/DEA/histogram 与最近 10 根 historyTail 断言全部通过。
- P3 五只 ETF confirmed snapshot BLOCKED：588000 科创 50 ETF 于 2020-11-16 上市，完整历史 1472 根日线；原测试统一要求每只至少 2100 根，错误地把上市前不存在的数据作为快照构建前提。该失败是测试样本 / 门槛矛盾，不是行情源故障。
- 修复原则：保留五只 ETF 和真实 confirmed 快照检查；快照生成只要求 MACD 公式最低历史根数（`MIN_MACD_BARS`），策略配置的 `minBars` 仍由 filter 阶段独立判定，绝不降低默认策略历史门槛或把不足 100 月线的标的当作策略合格。
- P0 15 组真实容差敏感性测试 PASS；四个 epsilon 的原始计数显示没有自然分界点。默认 `1e-4 / tolerance-v1` 正确性仍 UNKNOWN，不更改公式、默认值或比较规则。

### 代码修复 PR #163
- 基线 main：`a77a4b1c0b1c04e6ffb1067f55275c480a830726`。
- 分支：`test/p3-live-snapshot-listed-history-rebase-20261209`；head：`150f6469019e40c3db7085ea9298fa5e2e536c6e`；PR：<https://github.com/just2512/fund-boll-ledger/pull/163>。
- 只修改 `src/etf-screener/real-data.live.test.ts`：移除统一 2100 日线断言；校验真实历史非空、月线快照达到 MACD 公式最低根数；输出每只 ETF 日 / 周 / 月 barCount。
- 不改生产指标、MACD 公式、`1e-4` 容差、默认策略 `minBars`、数据源或产品范围。
- PR #162 是同一修复在 PR #161 合并前生成的旧基线副本，已关闭未合并；PR #163 是基于最新 main 重建的唯一活动 PR。
- PR #163 exact-head Frontend run `48243663592`、Native run `48243663692` 在记录时均 IN_PROGRESS；需继续轮询，终态 CI 通过后仍需本地重跑 live 专项。

### 阶段门禁（不变）
- P3 聚合逐根对照专项：该组六类样本 PASS；P3 五只真实 confirmed 快照待 PR #163 合并及 live 重跑后复核，阶段整体仍 IN_PROGRESS。
- P1 真机官方名单成功请求与 in-flight 取消：用户设备证据 PASS；`listingStatus` 仍 UNKNOWN，不能从分类 / 上市日期 / 名单成员资格推断 active / suspended / delisted；P1 整体仍 IN_PROGRESS。
- P0 容差默认值正确性仍 UNKNOWN。P0/P1 未 PASS 前，不集成 P2 HOLD PR；P3 未 PASS 前，不启动 P4 正式 UI 纠偏。


## 2026-12-09 UTC+8：P3 真实快照门槛修复合并、策略资格回归与前缀一致性并行验证

### PR #163：五只 ETF 真实 confirmed 快照
- PR #163 已 squash 合并，merge SHA：`3b714f54016980862206c71b3ad8cb2d5131b361`；head：`150f6469019e40c3db7085ea9298fa5e2e536c6e`。
- 用户在精确 head、干净工作树执行 `ETF_LIVE=1 npx vitest run src/etf-screener/real-data.live.test.ts`：exit 0，真实行情测试通过；东方财富 5/5 报价日期为 2026-12-09，confirmed 快照均成功。
- 实测日/周/月 barCount：510300 2999/632/148；159915 2999/632/148；512880 2509/528/124；510500 2999/632/148；588000 1471/310/73。588000 月线 73 根满足 MACD 公式 35 根计算下限，但不满足默认策略 100 根资格。
- Exact-head Frontend run `48243663592` SUCCESS；Native run `48243663692` Windows installer、Android ARM64 smoke SUCCESS，signed release SKIPPED（按工作流条件）。
- 此项关闭了五只样本真实 confirmed 快照门槛错误；不代表 P3 其它验收项已完成。

### PR #164：快照可计算与策略 minBars 分离
- PR #164 已 squash 合并，merge SHA：`616bbe291879d2cce338646a84ee7b35180f6285`；head：`1eabad180826630afd21db627fb2a339951ed12c`。
- 用户在精确 head、干净工作树运行 `npx vitest run src/etf-screener/filter.test.ts`：exit 0，84 passed / 0 failed。
- 新增断言：73 月线 / 默认 minBars=100 → `unjudgeable`；73 月线 / 宽松 minBars=60 → `match`。仅新增 `filter.test.ts` 15 行，无生产逻辑、公式、默认值或 UI 变化。
- Exact-head Frontend run `48246197231` SUCCESS；Native run `48246197237` Windows installer、Android ARM64 smoke SUCCESS，signed release SKIPPED。

### PR #165：P3 前缀一致性回归（进行中）
- 基线 main：`616bbe291879d2cce338646a84ee7b35180f6285`；分支 `test/p3-prefix-invariance-20261209`；head 已重置为基于该 main 的 `77546bcfeb125c173c44e653a22688e44ed801f7`。
- 仅修改 `src/etf-screener/snapshot.test.ts`：追加 5 根未来日线，比较追加前后日/周/月最近 10 根 historyTail 中日期重叠点的 close、DIF、DEA、原始 histogram 与 provisional 标记，锁定共同历史指标不因未来数据变化。
- 不改生产代码、MACD 公式、EMA seed、容差、策略门槛、UI 或存储 schema。
- PR #165 exact-head Frontend / Native CI 待终态；本地定向 Vitest 待 Claude Code 执行。不得在测试和 exact-head CI 通过前合并。

### 阶段门禁
- P3 五只真实快照专项：PASS（只覆盖本节列明的五只 ETF 和当次 2026-12-09 数据）；P3 聚合逐根对照专项：此前六类样本 1920 组 PASS；P3 前缀一致性新回归仍待验收。P3 阶段整体继续 IN_PROGRESS。
- P0 默认 `1e-4 / tolerance-v1` ground-truth 正确性仍 UNKNOWN；P1 listingStatus 仍 UNKNOWN。不得从分类、上市日期或名单成员资格推断在市状态。
- P0/P1 门槛未全部 PASS，P2 HOLD；P3 未整体 PASS，P4 正式 UI 改造 HOLD。不得越级合并 P2/P4 工作。
- PR #163/#164 合并后 main SHA 为 `616bbe291879d2cce338646a84ee7b35180f6285`；其 Frontend push run `48247326678` 与 Native run `48247326700` 查询时均 IN_PROGRESS，须继续按此准确 SHA 轮询。


## 2026-12-09 UTC+8：PR #165 合并、P3 完整历史回归并行推进

### PR #165：最近十根历史尾部前缀一致性
- PR #165 已 squash 合并，合并 SHA：`5e6de0ebf1904902ab6e8ff5b241d8a89a023299`；head：`77546bcfeb125c173c44e653a22688e44ed801f7`。
- 用户在精确 head、干净工作树执行 `npx vitest run src/etf-screener/snapshot.test.ts`：7 passed / 0 failed，exit 0；`npm run build` exit 0。
- 用户复核日 / 周 / 月共享历史尾部点分别为 5 / 9 / 9，close、DIF、DEA、histogram、provisional 全部逐点一致。
- PR exact-head Frontend run `48247439726`：Unit / production build 与 Browser E2E SUCCESS；Native run `48247439727`：Windows installer 与 Android ARM64 ephemeral smoke SUCCESS，signed release SKIPPED。
- 仅新增 / 修订 `src/etf-screener/snapshot.test.ts` 回归断言；生产代码、MACD 公式、EMA seed、容差、策略默认值、UI 和存储 schema 均未改变。

### PR #166：完整已确认历史前缀一致性（新任务）
- PR：`https://github.com/just2512/fund-boll-ledger/pull/166`；分支 `test/p3-full-history-prefix-invariance-20261209`；基线 `5e6de0ebf1904902ab6e8ff5b241d8a89a023299`；当前 head `2d27d4f4edd2efed31db12a426377de83ba1da5e`。
- 新增独立文件 `src/etf-screener/full-history-prefix-invariance.test.ts`，复用现有 `aggregateWeekly/Monthly`、`selectConfirmedMacdBars` 和 `calculateMacdHistoryFromConfirmedSeries`，比较追加未来 5 根日线前后所有共同的已确认日 / 周 / 月 MACD 历史点，不局限于快照导出的最近 10 根。
- 比较前按真实确认边界排除当前未完成周 / 月；同日 15:00 仅确认日线。月线追加五个交易日可能不产生新确认月线，测试允许历史点数相同，但要求所有旧确认点逐点全等。
- 仅新增测试文件；不改生产代码、公式、EMA seed、容差、策略默认值、UI 或 schema。PR #166 首次 CI head `85af9d2503fdb3fb3b8ee61323873a266e777b7e` 的 Frontend / Native job 因新测试文件相对导入路径错误失败；已在 head `2d27d4f4edd2efed31db12a426377de83ba1da5e` 修正导入路径。新 exact-head Frontend run `48253096725` 与 Native run `48253097108` 查询时 IN_PROGRESS；本地精确 SHA 定向验收待用户执行。不得在 exact-head CI 与本地测试 PASS 前合并。

### CI 故障复核与当前主线
- PR #163/#164 合并后 main SHA `616bbe291879d2cce338646a84ee7b35180f6285` 的 Frontend run `48247326678` 最终 SUCCESS；Native run `48247326700` 最终 FAILURE。失败仅发生在 Android ARM64 Gradle 依赖解析：Maven Central 对 Kotlin 2.0.21 相关 POM 返回 HTTP 429 Too Many Requests；Windows installer job SUCCESS，Android signed release SKIPPED。此证据指向依赖仓库限流，不是项目源码编译错误。
- PR #165 合并后 main SHA 为 `5e6de0ebf1904902ab6e8ff5b241d8a89a023299`。其 Frontend push run `48252447362` SUCCESS；Native run `48252447481` 查询时 IN_PROGRESS，须继续轮询。
- PR #165 exact-head CI SUCCESS 不替代合并后 main CI；上一 SHA 的 Native FAILURE 也不能转写成新 SHA 的结论。

### 阶段门禁（更新）
- P3 前缀一致性子项：最近十根 historyTail 前缀一致性 PASS；完整历史前缀一致性 PR #166 IN_PROGRESS。P3 整体仍 IN_PROGRESS。
- P0 默认 `1e-4 / tolerance-v1` ground-truth 正确性仍 UNKNOWN；P1 `listingStatus` 仍 UNKNOWN。
- P0/P1 未全部 PASS，P2 HOLD；P3 未整体 PASS，P4 正式 UI 改造 HOLD。不得越级集成或合并依赖阶段 PR。


### PR #166 首轮 CI 失败修复记录
- 首次 head `85af9d2503fdb3fb3b8ee61323873a266e777b7e` 的 CI 显示新增测试文件误用了相对于仓库根目录的导入路径，导致 Vitest 与 TypeScript 无法解析模块；该失败是本次新测试文件错误，不记为环境问题或 PASS。
- 已将导入修正为相对于 `src/etf-screener/` 的 `./aggregate`、`./history`、`../macd`、`../technical-state/types`，当前 head 为 `2d27d4f4edd2efed31db12a426377de83ba1da5e`。该 SHA 的 exact-head CI 重新运行中，须以新 run 终态验收。
- 旧 main Native run `48247326700` 的 Android Gradle 失败已查明为 Maven Central 对 Kotlin 2.0.21 POM 返回 HTTP 429；不能据此修改项目依赖或将失败归因于代码。


## 2026-12-09 UTC+8：PR #166 合并与 P3 真实行情历史前缀并行验证

### PR #166：完整合成历史前缀一致性已验收并合并
- PR：<https://github.com/just2512/fund-boll-ledger/pull/166>；分支 `test/p3-full-history-prefix-invariance-20261209`。
- 基线 main：`5e6de0ebf1904902ab6e8ff5b241d8a89a023299`；修复后 head：`2d27d4f4edd2efed31db12a426377de83ba1da5e`；squash merge SHA：`382eecfefcb1aa69ba57c82d03afff82576f1198`。
- 用户本地在精确 head、工作树干净情况下验收：`full-history-prefix-invariance.test.ts` 1 passed / 0 failed，exit 0；`npm run build` exit 0。
- 日 / 周 / 月前缀与扩展历史点数：2200 / 2205、439 / 440、101 / 101；共同历史点分别 2200、439、101 个，逐点深比较全等。
- 仅新增 `src/etf-screener/full-history-prefix-invariance.test.ts`；不改生产代码、MACD 公式、EMA seed、容差、策略默认值、UI 或 schema。
- 旧 head `85af9d2503fdb3fb3b8ee61323873a266e777b7e` 的导入路径错误保留为 FAIL 记录；修复 head 的结果独立验收，不覆盖旧失败。
- Exact-head Frontend run `48253096725`：Unit/Build、Browser E2E SUCCESS；Native run `48253097108`：Windows installer、Android ARM64 smoke SUCCESS；signed release 按工作流条件 SKIPPED。
- 合并后 main SHA `382eecfefcb1aa69ba57c82d03afff82576f1198`：Frontend run `48255061634` 的 Unit/Build、Browser E2E SUCCESS；Native run `48255061618` 查询时 Windows installer 与 Android ARM64 smoke IN_PROGRESS，signed release SKIPPED。必须继续按该 main SHA 轮询 Native 终态。

### PR #167：真实行情完整历史前缀一致性（进行中）
- PR：<https://github.com/just2512/fund-boll-ledger/pull/167>；分支 `test/p3-live-history-prefix-parity-20261209`。
- 基线 main：`382eecfefcb1aa69ba57c82d03afff82576f1198`；head：`e60accff8836587761864bedc290bfde9349b317`；compare ahead 1 / behind 0。
- 仅新增 `src/etf-screener/real-history-prefix-invariance.live.test.ts`：复用既有东方财富不复权历史 Provider、周/月聚合和 MACD confirmed-bar 选择逻辑；在真实历史日线尾部切去 5 根，比较所有共同已确认日 / 周 / 月 MACD 历史点。
- 样本复用既有六类逐根对照集合（权益宽基、成长、行业、债券、商品、跨境），并增加 588000 较新上市权益 ETF。分类标签沿用既有 P3 样本定义，不在本测试中推断 listingStatus 或资产底层分类。
- 测试只验证真实价格序列上的历史计算前缀一致性；不把 588000 月线不足默认策略 100 根解释为策略合格，不修改任何策略资格门槛。
- PR exact-head Native run `48255709876` 查询时 Windows installer 与 Android ARM64 smoke 均 IN_PROGRESS；signed release SKIPPED。Frontend exact-head run 尚未从该 SHA 的 workflow 查询结果中确认，状态 MISSING，不能记 PASS。
- 本地真实数据验收尚未执行，状态 MISSING；必须由本地 Claude Code 在精确 head、干净工作树执行 live test 和 build，并报告每个样本日 / 周 / 月 prefix 与 extended 点数、报价日期 / 时间及逐点比较结果。CI PASS 不替代本地真实行情验收。

### 当前阶段门禁
- P3 合成完整历史前缀一致性：PASS（仅覆盖合成数据回归）。
- P3 真实行情多类型聚合与直连逐根对照：既有六类样本的历史证据保留；PR #167 增加真实序列完整历史前缀一致性，仍 IN_PROGRESS。
- P3 整体仍 IN_PROGRESS，不能因 #166 合并或 #167 CI 通过而提前标记 PASS。
- P0 默认 `1e-4 / tolerance-v1` ground-truth 正确性仍 UNKNOWN；P1 `listingStatus` 仍 UNKNOWN。
- P0/P1 未 PASS 前，P2 保持 HOLD；P3 未整体 PASS 前，P4 正式 UI 改造保持 HOLD。不得启用 BaoStock、改变股票复权准入、推断 listingStatus 或扩展功能范围。


### 2026-12-09 UTC+8 追加 CI 轮询结果（PR #167 / main SHA #166）
- PR #167 head `e60accff8836587761864bedc290bfde9349b317` 的 Frontend run `48255709571`：Unit/Build 与 Browser E2E SUCCESS。
- PR #167 Native run `48255709876`：最新轮询时 Windows installer 的 Test and build IN_PROGRESS；Android ARM64 smoke 的 Build ARM64 APK IN_PROGRESS；signed release SKIPPED。Native 尚未终态。
- PR #167 compare 仍为 base `382eecfefcb1aa69ba57c82d03afff82576f1198`、ahead 1 / behind 0、仅新增上述一个 live test 文件。
- PR #166 合并后 main SHA `382eecfefcb1aa69ba57c82d03afff82576f1198` 的 Native run `48255061618`：Windows installer SUCCESS；Android ARM64 smoke 的 Build ARM64 APK IN_PROGRESS；signed release SKIPPED。main Native 尚未全部终态。


### 2026-12-09 UTC+8 二次轮询与 head 更新
- PR #166 合并后 main SHA `382eecfefcb1aa69ba57c82d03afff82576f1198` 的 Native run `48255061618` 已终态 SUCCESS：Windows installer、Android ARM64 ephemeral smoke 均 PASS；signed release SKIPPED。合并后 main Frontend run `48255061634` 亦 SUCCESS。因此 #166 merge 后 main 必需 CI = PASS。
- PR #167 原 head `e60accff8836587761864bedc290bfde9349b317` 的 Frontend run `48255709571` SUCCESS；其 Native run `48255709876` 后续仍在运行。随后为让本地验收输出包含每只样本的东方财富报价日期 / 时间和日线根数，新增一条仅测试日志的提交，原 head 的 CI 不覆盖新 head。
- PR #167 当前 head 更新为 `a0f8bdbb6f5c69c16ca02e8f0a664460fadf63c9`；base 仍为 `382eecfefcb1aa69ba57c82d03afff82576f1198`，compare ahead 2 / behind 0，仍只改一个 live test 文件（107 additions）。
- 当前 head exact-SHA Frontend run `48256282897` 与 Native run `48256282978` 查询时均 IN_PROGRESS；必须等待这两个新 SHA 工作流终态。旧 head `e60accf` 的 Frontend PASS 不得转记为当前 head PASS。


## 2026-12-09 UTC+8：PR #167 真实七样本前缀验收、合并与 PR #168 除息专项

### PR #167：真实行情完整历史前缀一致性 PASS 并合并
- PR：<https://github.com/just2512/fund-boll-ledger/pull/167>；分支 `test/p3-live-history-prefix-parity-20261209`。
- 基线 main：`382eecfefcb1aa69ba57c82d03afff82576f1198`；最终 head：`a0f8bdbb6f5c69c16ca02e8f0a664460fadf63c9`；squash merge SHA / main：`0106366565da7c3d77197c7ca6ca7880099cdcbe`。
- 用户本地精确 HEAD 匹配；执行前后 `git status --porcelain` 均无输出。
- 真实 live 测试：`ETF_LIVE=1 npx vitest run src/etf-screener/real-history-prefix-invariance.live.test.ts`，`TEST_EXIT=0`，1 passed / 0 failed。
- `npm run build`：`BUILD_EXIT=0`（`tsc -b && vite build`）。
- 七只真实样本（均为东方财富不复权 `fqt=0`）：
  | ETF | 源端报价时间（2026-12-09） | 日线总数 / prefix | daily prefix→extended | weekly prefix→extended | monthly prefix→extended |
  |---|---:|---:|---:|---:|---:|
  | 510300 沪深300宽基 | 16:02:11 | 2500 / 2495 | 2495→2500 | 525→526 | 124→124 |
  | 159915 创业板成长 | 15:34:48 | 2500 / 2495 | 2495→2500 | 526→527 | 124→124 |
  | 512880 证券行业 | 16:02:16 | 2500 / 2495 | 2495→2500 | 525→526 | 124→124 |
  | 511010 国债债券 | 16:02:33 | 2500 / 2495 | 2495→2500 | 525→526 | 124→124 |
  | 518880 黄金商品 | 16:02:31 | 2500 / 2495 | 2495→2500 | 525→526 | 124→124 |
  | 513100 纳指跨境 | 16:02:30 | 2500 / 2495 | 2495→2500 | 526→527 | 124→124 |
  | 588000 科创50较新上市 | 16:02:22 | 1472 / 1467 | 1467→1472 | 309→310 | 73→73 |
- 每只、每个周期均将 prefixHistory 的全部点与 extendedHistory 按日期映射后深比较 `toEqual`；日 / 周 / 月共同历史点全部全等。588000 月线保留真实 73 根，不因快照计算成功而将其视为满足默认策略 100 根。
- 文件变更边界：#167 PR 合计仅新增 `src/etf-screener/real-history-prefix-invariance.live.test.ts`；第二个提交 `a0f8bdbb` 仅增加一行逐样本报价时间 / 历史深度日志。无生产代码、MACD 公式、EMA seed、容差、策略默认值、UI 或 schema 变化。
- Exact-head Frontend run `48256282897`：Unit/Build 与 Browser E2E SUCCESS；Native run `48256282978`：Windows installer 与 Android ARM64 smoke SUCCESS；signed release SKIPPED。
- 合并后 main SHA `0106366565da7c3d77197c7ca6ca7880099cdcbe`：Frontend run `48257520339` Unit/Build 与 Browser E2E SUCCESS；Native run `48257520308` 最新轮询：Windows installer SUCCESS；Android ARM64 smoke IN_PROGRESS；signed release SKIPPED。Native 未终态前不写 main 完整 CI PASS。

### P3 分红 / 除息事件官方证据
- 已核实上交所官网公告：华泰柏瑞沪深300ETF（510300）分红公告，送出日期 2024-01-11。
- 公告记载：每 10 份派现 RMB 0.6900（即每份 RMB 0.069）；权益登记日 2024-01-17；除息日 2024-01-18；现金红利发放日 2024-01-23。
- 官方原始公告 PDF：<https://www.sse.com.cn/disclosure/fund/announcement/c/new/2024-01-11/510300_20240111_QQFV.pdf>。
- 因此 510300 是已由官方原始公告确认的真实分红 / 除息历史样本，不再只是类别候选。不能将该金额推算为除息日必然价格跌幅；真实市场收盘价仍以原始行情为准。

### PR #168：除息周期日线聚合 / 直连周月行情 MACD 对照（进行中）
- PR：<https://github.com/just2512/fund-boll-ledger/pull/168>；分支 `test/p3-ex-dividend-period-parity-20261209`。
- 基线 main：`0106366565da7c3d77197c7ca6ca7880099cdcbe`；当前 head：`d11a99b929b62324b1b8f168f72a0705db7b8a22`；ahead 3 / behind 0；只修改 `src/etf-screener/aggregate-direct.live.test.ts`。
- 新断言：确认东方财富 `fqt=0` 日线包含 2024-01-17 权益登记日与 2024-01-18 除息日；确认除息所在周 / 月同时存在于日线聚合与直连 `klt=102/103` 交集；对该事件周期的 close、DIF、DEA、原始 histogram 和规范化 `H/2 = DIF−DEA` 逐项比较。
- 全部仍复用现有 6 类 ETF 周 / 月直连对照，不新建行情管线、不加入模拟行情，不改生产代码、MACD 公式、EMA seed、容差或策略默认值。
- 前一 head `89bc1ae0d78b78c9a7391140b0e3fb6f7428310a` 的 Frontend CI 有真实失败：Unit 测试通过，但 TypeScript 构建在新增可选 MACD 历史字段上报 TS2345；Browser E2E 的 webServer 进程退出码 2。已增加显式 number 守卫；该失败记录保留，不算到修复后 head。
- 当前修复后 head `d11a99b929b62324b1b8f168f72a0705db7b8a22` 的 exact-head Frontend run `48258175293` 查询时 QUEUED；Native run `48258175336` IN_PROGRESS。两条当前 head CI 均未终态，不得合并。
- 本地真实除息对照尚未执行，状态 MISSING；由本地 Claude Code 对当前精确 head 执行 `ETF_LIVE=1 npx vitest run src/etf-screener/aggregate-direct.live.test.ts` 与 `npm run build`，报告全部 6 样本对照、510300 两个官方日期的日线存在性、除息周 / 月周期键及聚合 / 直连 close / DIF / DEA / histogram / H/2 结果。

### P3 阶段门禁（本记录不提前关闭）
- P3 合成历史全前缀一致性：PASS（#166）。
- P3 真实七只 ETF 的日 / 周 / 月完整历史前缀一致性：PASS（#167）。
- P3 6 类 ETF 周 / 月聚合与直连行情历史对照：保留既有 live 证据；本次除息事件周期专项由 #168 补强，仍 IN_PROGRESS。
- P3 整体保持 IN_PROGRESS，待 #168 精确 head CI、本地真实除息日期与周 / 月事件点对照通过后，再按完整 P3 验收表复核；不能因单一除息样本通过自动宣告整个 P3 PASS。
- P0 `1e-4 / tolerance-v1` ground-truth 正确性仍 UNKNOWN；P1 `listingStatus` 仍 UNKNOWN。P0/P1 未 PASS，P2 仍 HOLD；P3 未整体 PASS，P4 正式 UI 改造仍 HOLD。


### 2026-12-09 UTC+8：P3 除息事件专项与全历史 H/2 规范化值并行分支
- PR #168：<https://github.com/just2512/fund-boll-ledger/pull/168>，分支 `test/p3-ex-dividend-period-parity-20261209`，基线 `0106366565da7c3d77197c7ca6ca7880099cdcbe`，当前 head `d11a99b929b62324b1b8f168f72a0705db7b8a22`。
  - 唯一修改文件：`src/etf-screener/aggregate-direct.live.test.ts`。事件由上交所官方 510300 分红公告核验；新增 2024-01-17 登记日、2024-01-18 除息日真实不复权日线存在断言；对除息所在周 / 月聚合与直连周期的 close、DIF、DEA、histogram、H/2 规范化值逐项比较。
  - 初始 head `89bc1ae0d78b78c9a7391140b0e3fb6f7428310a` Exact-head Frontend run `48257834087`：Unit tests SUCCESS，但 TypeScript build FAIL（TS2345，可选 MACD 历史字段未先做 number 守卫）；Browser E2E 的 webServer 进程退出码 2。该失败必须保留。
  - 修复后当前 head `d11a99b929b62324b1b8f168f72a0705db7b8a22`：Frontend run `48258175293` 的 Unit/Build SUCCESS、Browser E2E 查询时 IN_PROGRESS；Native run `48258175336` 的 Windows installer 和 Android ARM64 smoke 查询时均 IN_PROGRESS，signed release SKIPPED。两项 exact-head CI 尚未终态。
  - 本地真实数据验收状态 MISSING；不能把公告本身或 PR CI 当作真实行情逐根对照 PASS。
- PR #169：<https://github.com/just2512/fund-boll-ledger/pull/169>，分支 `test/p3-real-history-normalized-histogram-20261209`，独立基线同为 `0106366565da7c3d77197c7ca6ca7880099cdcbe`，当前 head `9eec050e700bef71173921dd5a02c1eafd065f3e`。
  - 唯一修改文件：`src/etf-screener/real-history-prefix-invariance.live.test.ts`，与 PR #168 修改文件完全不重叠。
  - 对 #167 七只真实 ETF 的日 / 周 / 月 prefix 和 extended 全部历史点增加数值守卫，并验证每一点 `histogram / 2 = DIF - DEA`；继续保留 #167 的所有共同历史点逐点全等断言。
  - Exact-head Frontend run `48258396221` 与 Native run `48258396380` 当前均已触发；最近轮询 Frontend / Native 均 IN_PROGRESS，须继续按当前准确 SHA 轮询。
  - 本地真实行情验收尚未执行，状态 MISSING；需在当前 head 运行原 live 前缀测试与 build，确认 7 样本 × 3 周期的全部历史点规范化恒等式。
- 两个 PR 基线相同、文件所有权不重叠，分别验证 P3 除息事件和真实历史 H/2 规范化要求；没有提前启动 P2、P4 或改变任何生产逻辑。


## 2026-12-09 UTC+8：PR #168 本地真实除息验收并合并；PR #169 真实 H/2 验收完成

### PR #168：除息事件周期对照已合并
- PR #168 head：`d11a99b929b62324b1b8f168f72a0705db7b8a22`；base：`0106366565da7c3d77197c7ca6ca7880099cdcbe`；compare：ahead 3 / behind 0；仅修改 `src/etf-screener/aggregate-direct.live.test.ts`。
- 用户本地精确 HEAD 匹配，执行前后工作树干净；`ETF_LIVE=1 npx vitest run src/etf-screener/aggregate-direct.live.test.ts`：exit 0，1 passed / 0 failed；`npm run build`：exit 0。
- 东方财富 `fqt=0`：六只 ETF 周线每只 200 根、月线每只 120 根，均 0 不一致。
- 510300 上交所公告确认每份派现 RMB 0.069、登记日 2024-01-17、除息日 2024-01-18；两根日线均真实存在。除息周周期键 2024-01-15、最后实际交易日 2024-01-19；除息月周期键 2024-01、最后实际交易日 2024-01-31。事件周期 close / DIF / DEA / 原始 histogram / H/2 与 DIF-DEA 的聚合和直连对照全部一致。
- Exact-head Frontend run `48258175293`：Unit/Build、Browser E2E SUCCESS；Native run `48258175336`：Windows installer、Android ARM64 smoke SUCCESS；signed release SKIPPED。
- 已 squash merge，merge SHA：`a2056ff351ff62d584d78b5aa77d595911c1592f`。该 SHA 的 Frontend run `48260850516`：Unit/Build、Browser E2E SUCCESS；Native run `48260850404`：Windows installer、Android ARM64 smoke 查询时 IN_PROGRESS，signed release SKIPPED。合并后 main CI 尚未全部终态。

### PR #169：真实历史 H/2 规范化本地验收 PASS，Native Android 重试中
- PR #169 head：`9eec050e700bef71173921dd5a02c1eafd065f3e`；基线：`0106366565da7c3d77197c7ca6ca7880099cdcbe`；仅修改 `src/etf-screener/real-history-prefix-invariance.live.test.ts`（+19 行），与 #168 文件所有权不重叠。
- 用户本地精确 HEAD 匹配、工作树干净；live test exit 0，1 passed / 0 failed；build exit 0。七只真实 ETF × 日 / 周 / 月 prefix 与 extended 全部历史点均验证 `histogram / 2 ≈ DIF - DEA`（toBeCloseTo 10）；原有共同历史点逐点深比较仍全等。
- Exact-head Frontend run `48258396221`：Unit/Build、Browser E2E SUCCESS；Native run `48258396380`：Windows installer SUCCESS；Android ARM64 smoke 首次 FAILURE，日志确认 Gradle 从 Maven Central 获取 Kotlin 2.0.21 POM / BOM 时收到 HTTP 429 Too Many Requests；Rust 编译已成功，失败发生于 Gradle 依赖解析，不是仓库代码编译错误。已仅重跑失败的 Android job，重试 job `148154585282` 当前 IN_PROGRESS；signed release SKIPPED。不得将首次 Android FAILURE 覆盖为 PASS，只有重试终态成功后才可合并。
- #168 合并后 main 为 `a2056ff351ff62d584d78b5aa77d595911c1592f`；#169 分支相对新 main ahead 1 / behind 1，文件无冲突迹象；合并前仍须复核 PR head、mergeability 与 exact-head CI。

### 阶段门禁
- P3：#167 七样本完整历史前缀一致性 PASS；#168 六样本周/月逐根对照及 510300 官方除息事件点 PASS；#169 七样本全历史 H/2 规范化恒等式本地 PASS。以上均为 P3 局部证据，不自动将 P3 整体标记 PASS；仍须按手册完整验收表核对交易日历 / 延迟与缺失等边界及依赖阶段状态。
- P0：`1e-4 / tolerance-v1` ground-truth 正确性 / 默认值决策仍 UNKNOWN。
- P1：官方证券池来源解析已有代码，但当前在市 / 退市语义、官方与行情源差异、Tauri 运行时和全量覆盖仍未 PASS；不得推断 `listingStatus`。
- P2：保持 HOLD，直到 P0 / P1 门槛解除；不得提前进入全量历史缓存 / 双池生产验收。
- P4：保持 HOLD，P3 未整体 PASS 前不启动正式条件筛选 UI。未启用 BaoStock、股票复权或股票指标 MATCH；未增加自动扫描、后台调度或飞书推送。


## 2026-12-09 P1 代码推进：PR #169 集成、PR #170 官方名单差异报告

### PR #169 merge / main 基线
- PR #169 head `9eec050e700bef71173921dd5a02c1eafd065f3e` 的本地真实行情测试和构建由用户确认 PASS；Exact-head Frontend run `48258396221` 的 Unit/Build、Browser E2E SUCCESS。
- Native run `48258396380` 首次 Android ARM64 smoke 因 Maven Central HTTP 429 失败；重跑失败 job `148154585282` 后 SUCCESS；Windows installer SUCCESS；signed release SKIPPED。首次失败保留。
- PR #169 已 squash merge，merge SHA：`3b520c186bab144d033bb19ef5ef1852f75b4e64`。
- merge SHA `3b520c1...` 的 Frontend run `48263081291`：Unit/Build SUCCESS、Browser E2E 查询时 IN_PROGRESS；Native run `48263081121`：Windows / Android ARM64 smoke 查询时 IN_PROGRESS，signed release SKIPPED。合并后 CI 未全终态。

### PR #170：P1 官方 SSE/SZSE 与 Eastmoney 差异报告
- PR：<https://github.com/just2512/fund-boll-ledger/pull/170>
- Branch：`feat/p1-official-eastmoney-reconciliation-20261209`
- 初始 base：`a2056ff351ff62d584d78b5aa77d595911c1592f`；最新 head：`6028fd20ed74f9bb4024c1ece51b0eda1f629b22`；compare 最新 main `3b520c186bab144d033bb19ef5ef1852f75b4e64`：ahead 6 / behind 1；mergeable=true。
- 独占文件：`src/App.tsx`、`src/etf-screener/ScannerPage.tsx`、新增 `official-universe-reconciliation.ts`、单测和 live test。
- 复用既有 SSE / SZSE 官方抓取、Eastmoney ETF 列表抓取和 `compareOfficialAndEastmoney`；显示 source timestamp、共同代码、官方独有、Eastmoney 独有、重复和跨所重复代码。仅作只读证据，不改变生产扫描池，不根据官方名单推断 `listingStatus`。
- Exact-head 首轮 Frontend run `48263005704` 的 Unit/Build 失败原因：新文件 unused import（TS6133）；Browser E2E 因 webServer build exit 2 随之失败。已删除 unused import，修正 head 为 `6028fd20...`，保留旧失败。
- 修正 head Frontend run `48263210665`：Unit/Build SUCCESS；Browser E2E 查询时 IN_PROGRESS。Native run `48263210687`：Windows installer、Android ARM64 smoke 查询时 IN_PROGRESS；signed release SKIPPED。
- 本地单测 / build / live reconciliation 验收：MISSING，禁止合并。

### 当前阶段门禁
- P3 局部证据：#167 / #168 / #169 均有用户本地真实行情 PASS；#168 merge main SHA `a2056ff...` 的 Frontend 与 Native 均 SUCCESS；#169 已合并。P3 整体仍不得自动 PASS，须按手册完整核对交易日历、延迟 / 缺失、确认周期等全部验收项。
- P0：`1e-4 / tolerance-v1` 的 ground-truth 正确性和默认策略决策仍 UNKNOWN。
- P1：#170 正在补齐官方名单与 Eastmoney 的真实差异清单；在本地 live 报告、Exact-head CI 和 merge-main CI 完成前，P1 不 PASS。官方源没有独立在市 / 退市状态字段，`listingStatus` 继续 UNKNOWN。
- P2：HOLD，依赖 P0 / P1 门禁；不扩展缓存或全市场扫描。
- P4：正式 UI 阶段仍 HOLD；现有 ScannerPage 不等于 P4 全阶段验收通过。
- 未启用股票扫描 / 股票复权 / BaoStock / Python sidecar；未增加定时扫描、后台调度或飞书推送。


## 2026-12-09 UTC+8：P3 #168/#169 真实验收完成；P1 #170/#171 并行推进

### 主线基线与 P3 合并后复核
- 当前 `main`：`3b520c186bab144d033bb19ef5ef1852f75b4e64`。
- PR #168 已 squash merge：head `d11a99b929b62324b1b8f168f72a0705db7b8a22`，merge SHA `a2056ff351ff62d584d78b5aa77d595911c1592f`。
- PR #169 已 squash merge：head `9eec050e700bef71173921dd5a02c1eafd065f3e`，merge SHA `3b520c186bab144d033bb19ef5ef1852f75b4e64`。
- 两 PR 的本地真实行情测试和构建均由用户在对应精确 HEAD、干净工作树执行并报告 PASS；详见本节各专项记录。两项均仅改 live test，不改生产公式、EMA seed、容差、默认值或存储 schema。
- #168 Exact-head Frontend `48258175293` SUCCESS，Native `48258175336` Windows installer / Android ARM64 smoke SUCCESS；signed release SKIPPED。
- #169 Exact-head Frontend `48258396221` SUCCESS，Native `48258396380` Windows installer / Android ARM64 smoke 经重跑失败 job 后 SUCCESS；首次 Maven Central HTTP 429 失败保留，signed release SKIPPED。
- merge main `3b520c1...` Frontend run `48263081291` Unit/Build 与 Browser E2E SUCCESS；Native run `48263081121` Windows installer 与 Android ARM64 smoke SUCCESS；signed release SKIPPED。

### PR #168：除息事件真实对照（用户本地验收 PASS）
- 精确 HEAD：`d11a99b929b62324b1b8f168f72a0705db7b8a22`；工作树前后干净。
- `ETF_LIVE=1 npx vitest run src/etf-screener/aggregate-direct.live.test.ts`：exit 0，1 passed / 0 failed；`npm run build` exit 0。
- 东方财富 `fqt=0`：沪深300、创业板、证券、国债、黄金、纳指六只 ETF；每只周线对照 200 根、月线 120 根，全部 0 不一致。
- 上交所 510300 官方分红公告：每份现金分红 RMB 0.069，登记日 2024-01-17，除息日 2024-01-18；两日的未复权日线均存在。除息周 key `2024-01-15`、最后交易日 2024-01-19；除息月 key `2024-01`、最后交易日 2024-01-31。
- 事件周 / 月聚合与直接周 / 月行情的 close、DIF、DEA、原始 histogram、H/2 逐项一致；对照有数值类型守卫和数值精度断言。

### PR #169：七只 ETF 全历史规范化值（用户本地验收 PASS）
- 精确 HEAD：`9eec050e700bef71173921dd5a02c1eafd065f3e`；工作树前后干净。
- `ETF_LIVE=1 npx vitest run src/etf-screener/real-history-prefix-invariance.live.test.ts`：exit 0，1 passed / 0 failed；`npm run build` exit 0。
- 七只真实 ETF（510300 / 159915 / 512880 / 511010 / 518880 / 513100 / 588000），各自日 / 周 / 月 prefix 与 extended 历史点全部断言 `histogram / 2 ≈ DIF - DEA`，精度 `toBeCloseTo(..., 10))；此前共同历史点前缀逐点 deep equal 保留。
- 6 只样本日 / 周 / 月根数分别为日 2495→2500、周 525/526→526/527、月 124→124；588000 为日 1467→1472、周 309→310、月 73→73。
- 本地试验复用东方财富 `fqt=0`，未改 MACD 生产实现。

### P1 PR #170：官方交易所名单与东方财富差异报告
- PR：<https://github.com/just2512/fund-boll-ledger/pull/170>；分支 `feat/p1-official-eastmoney-reconciliation-20261209`。
- 原始 head `6028fd20ed74f9bb4024c1ece51b0eda1f629b22` 的 Frontend E2E 曾失败：62/63 通过；官方名单测试仍断言旧状态文案，且未 mock 新增的东方财富列表请求。Unit/Build 成功，Native Windows / Android smoke 成功。该失败保留。
- 已修复 E2E，当前 head：`ccb721927dd2b25a127327bf7ae0aa63c4060b11`。只同步调整 `e2e/scanner.spec.ts`：mock 东方财富两条 ETF 记录；断言 SSE / SZSE / 东方财富数量、共同代码、来源独有代码及无扫描快照副作用。未改产品逻辑。
- 修复 head Frontend run `48265126869`：Unit/Build SUCCESS、Browser E2E SUCCESS。Native run `48265126769` 查询时 Android ARM64 smoke 与 Windows installer 均 IN_PROGRESS，signed release SKIPPED。
- PR 与最新 main 比较 ahead 7 / behind 1；mergeable=true。未合并。
- 本地验收仍 MISSING：需本地 Claude Code 在精确 head 验证 reconciliation live test、reconciliation unit test、build，并报告来源时间、分页 / 条数、共同 / 独有 / 重复代码数与样本；确认扫描池未被改变、listingStatus 保持 UNKNOWN。

### P1 PR #171：货币 ETF 显式纳入参数
- PR：<https://github.com/just2512/fund-boll-ledger/pull/171>；分支 `feat/p1-currency-etf-explicit-opt-in-20261209`；基线为当前 main `3b520c186bab144d033bb19ef5ef1852f75b4e64`；head `64a1c75b8149770b9ff6dbedd04632702fded1e9`；ahead 2 / behind 0；mergeable=true。
- 仅改 `src/etf-screener/official-universe-fetch.ts` 和 `src/etf-screener/official-universe-fetch.test.ts`。为官方 ETF universe fetch API 新增可选 `includeCurrencyEtfs`；默认仍排除 SSE `subClass=05`，显式 true 使用现有 `SSE_ETF_QUERY_WITH_CURRENCY`；请求参数继续进入 sourceEvidence。货币分类保留 money_market，listingStatus 仍为 unknown。
- 新增真实抓取入口 mock 测试：默认不返回 511990 / 请求不含 05；显式 opt-in 返回 511990 / 请求含 05；确认货币分类与 listingStatus 未被误推断。
- Exact-head Frontend run `48265600358` 的 Unit/Build、Browser E2E 查询时 IN_PROGRESS；Native run `48265600335` Windows / Android ARM64 smoke 查询时 IN_PROGRESS，signed release SKIPPED。
- 本地验收 MISSING；需本地运行 `npx vitest run src/etf-screener/official-universe-fetch.test.ts` 与 `npm run build`。当前 PR 未合并。

### 阶段门禁（保持严格）
- P3 #167 / #168 / #169 已补齐七只 ETF 前缀、除息事件与全历史 H/2 证据，但本轮只更新三个专项证据；**P3 整体仍 IN_PROGRESS**，仍需按手册 §13 核对数据延迟 / 缺失、确认边界、historyTail 与所有周期收盘规则，不用局部测试替代整体阶段验收。
- P0 默认 `1e-4 / tolerance-v1` 的 ground-truth 正确性仍 UNKNOWN。
- P1 官方名单 / Eastmoney 差异报告 (#170) 与货币 ETF 显式 opt-in (#171) 仍待本地验收 / 合并后复核；可靠 listingStatus 来源尚未建立，继续 UNKNOWN，绝不按官方名单成员资格、分类或上市日期推断。
- P0 / P1 门槛未全部 PASS，P2 维持 HOLD；P3 未整体 PASS，P4 正式条件 UI、P5 指数分组、P6 加入基金继续 HOLD。
- 未启用股票复权、股票策略 MATCH、BaoStock 或 Python sidecar；未增加自动扫描、定时调度、后台轮询、常驻服务、飞书推送或市场扫描 Actions schedule。


### PR #170 最新基线同步与精确 SHA 复验
- 因 #169 合并后 main 前进一个提交，已将最新 main `3b520c186bab144d033bb19ef5ef1852f75b4e64` 合入 #170 工作分支；保留原六个 PR 文件，并确认 #169 的 `real-history-prefix-invariance.live.test.ts` 仍存在于分支。
- 新分支 HEAD：`b26ca40e12d2a5de2b6ad4a9d766ac6369e831c6`；compare main `3b520c1...`：ahead 8 / behind 0；PR 仍 OPEN / mergeable。
- 新精确 HEAD Frontend run `48266064922`：Unit/Build 与 Browser E2E 查询时均 IN_PROGRESS；Native run `48266064597`：Windows installer 与 Android ARM64 smoke 查询时均 IN_PROGRESS，signed release SKIPPED。
- 之前 head `ccb721927dd2b25a127327bf7ae0aa63c4060b11` 的 Frontend run `48265126869` Unit/Build + Browser E2E SUCCESS，但该旧 SHA 的绿灯不替代新头 `b26ca40...`；旧 head Native run `48265126769` 查询时 still IN_PROGRESS。
- 因分支更新产生新 SHA，本地 Claude Code 必须针对 `b26ca40...` 重新确认工作树、单测、live reconciliation 和 build；之前在 `ccb7219...` 的结果（如有）不得直接作为新 SHA PASS。

### PR #171 最新 CI
- HEAD：`64a1c75b8149770b9ff6dbedd04632702fded1e9`，compare main ahead 2 / behind 0，PR OPEN / mergeable。
- Frontend run `48265600358`：Unit/Build SUCCESS、Browser E2E SUCCESS。
- Native run `48265600335`：Windows installer 与 Android ARM64 smoke 查询时均 IN_PROGRESS；signed release SKIPPED。
- 本地测试 / build 仍 MISSING；无合并动作。


### 2026-12-09 最新 CI 轮询快照（修正上一节运行中状态）
- PR #170 exact head `b26ca40e12d2a5de2b6ad4a9d766ac6369e831c6`：Frontend run `48266064922` Unit/Build SUCCESS，Browser E2E IN_PROGRESS；Native run `48266064597` Windows installer 与 Android ARM64 smoke IN_PROGRESS，signed release SKIPPED。
- PR #171 exact head `64a1c75b8149770b9ff6dbedd04632702fded1e9`：Frontend run `48265600358` Unit/Build SUCCESS、Browser E2E SUCCESS；Native run `48265600335` Windows installer 与 Android ARM64 smoke IN_PROGRESS，signed release SKIPPED。
- 两 PR 均仍 OPEN；由于最新 Native job 未终态，且 #170 Browser E2E 未终态，均不可合并。#170 本地精确头验收 MISSING，#171 本地定向测试 / build MISSING。


## 2026-12-09 UTC+8：PR #170/#171 本地复核与 #171 集成

### PR #170：官方名单 × 东方财富差异报告（BLOCKED，不合并）
- PR：<https://github.com/just2512/fund-boll-ledger/pull/170>；分支 `feat/p1-official-eastmoney-reconciliation-20261209`；精确 HEAD：`b26ca40e12d2a5de2b6ad4a9d766ac6369e831c6`；base：`3b520c186bab144d033bb19ef5ef1852f75b4e64`；相对该 base ahead 8 / behind 0。
- 用户本地精确 HEAD 匹配，工作树前后干净。单测 `official-universe-reconciliation.test.ts`：2 passed；`npm run build` exit 0。
- 真实 live `ETF_UNIVERSE_LIVE=1`：BLOCKED。SSE Node undici 请求收到 `fetch failed / SocketError: other side closed`（远端 61.129.129.196:443，bytesRead=0）；同一时刻 curl 到 SSE 为 HTTP 200 / 721KB。Eastmoney clist curl 同时 HTTP 000 / reset。该失败按环境阻断记录，不归为代码缺陷，也不计 live PASS。
- 先前已记录的历史真实差异 941 / 781 / 1430、316 official-only、24 Eastmoney-only 可作为历史等价证据，但不是本精确 HEAD 的新鲜三源 live 抓取。必须保留这个区别。
- Exact-head Frontend run `48266064922`：Unit/Build 与 Browser E2E SUCCESS；Native run `48266064597`：Windows installer 与 Android ARM64 smoke SUCCESS；Android signed release SKIPPED。
- 改动边界：官方名单与 Eastmoney 只读差异报告；不把官方成员资格当作 active，不注入生产扫描池。P1 live 差异报告仍 BLOCKED，PR 不合并。

### PR #171：货币 ETF 显式 opt-in（已合并）
- PR：<https://github.com/just2512/fund-boll-ledger/pull/171>；分支 `feat/p1-currency-etf-explicit-opt-in-20261209`；精确 HEAD：`64a1c75b8149770b9ff6dbedd04632702fded1e9`；base：`3b520c186bab144d033bb19ef5ef1852f75b4e64`。
- 用户本地精确 HEAD 匹配，工作树前后干净；`official-universe-fetch.test.ts`：5 passed；`npm run build` exit 0。
- 默认请求不包含 SSE `subClass=05)，默认结果排除 511990；显式 `includeCurrencyEtfs: true` 请求包含 05 并纳入 511990；分类为 `money_market`，`listingStatus=unknown)。未改变默认池，也未推断上市状态。
- Exact-head Frontend run `48265600358`：Unit/Build、Browser E2E SUCCESS；Native run `48265600335`：Windows installer、Android ARM64 smoke SUCCESS；Android signed release SKIPPED。
- 已 squash merge，main merge SHA：`144776d76c2506a6ff6ca97c138912ad87945463`。合并后 main push CI：Frontend run `48268992912` QUEUED；Native run `48268992556` IN_PROGRESS（Windows installer、Android ARM64 smoke 尚未终态；signed release SKIPPED）。不得提前写 main CI PASS。

### 阶段状态（按本轮证据更新）
- P0：`1e-4 / tolerance-v1` 的真实 ground-truth 敏感性仍 UNKNOWN；不能因现有边界单测通过而确定默认值正确。
- P1：货币 ETF 显式 opt-in 的实现与测试已合并；官方名单 × Eastmoney 差异报告代码已具备，但本精确 HEAD live 抓取 BLOCKED；独立、可靠的 listingStatus 来源仍 UNKNOWN。官方名单成员资格、资产分类和上市日期均不得推断 active。
- P2：HOLD，P0/P1 依赖门槛未解除。
- P3：#167 / #168 / #169 的真实样本前缀、除息事件和 H/2 证据均已局部 PASS；P3 整体仍 IN_PROGRESS，须继续按手册核对交易日历、确认边界、延迟 / 缺失和 historyTail 等完整验收项。
- P4 正式 UI、P5、P6：继续 HOLD；不越过 P3 门禁。
- 未启用 BaoStock、Python sidecar、股票复权、定时扫描、后台调度或通知。


### 2026-12-09 UTC+8 补充：PR #170 更新到合并后主线基线
- PR #170 在 #171 合并后已更新 base 为 main SHA `144776d76c2506a6ff6ca97c138912ad87945463`，当前精确 head 已推进至 `212e10143919f877d2b03abd4dfc38bbbfb39797`；不再是上一轮本地验收的 `b26ca40e...`。旧 SHA 的本地 unit/build 结果不得直接视为新 SHA 验收。
- 当前 PR 相对旧共同基线 `3b520c...` 的 compare 显示 ahead 2 / behind 0；PR 当前 base 已为新 main。改动包含 #171 已合并的货币 ETF opt-in 文件变化，因此需以当前 PR base/main diff 为准审查，不能将这些文件误计为 PR #170 新增功能。
- 新 exact-head Frontend run `48269491650`：Unit/Build 与 Browser E2E 查询时 IN_PROGRESS；Native run `48269491652`：Windows installer 与 Android ARM64 smoke 查询时 IN_PROGRESS；signed release SKIPPED。
- 新 HEAD `212e101...` 的本地验收尚未提供，状态 MISSING。必须在该精确 SHA 重跑 reconciliation unit、live、build。此前 `b26ca40...` 的 live BLOCKED 仍保留为历史记录；不能移植到新 SHA，也不能自动改成 PASS。
- PR #171 已 squash merge 至 main：`144776d76c2506a6ff6ca97c138912ad87945463`。该 main SHA Frontend run `48268992912` 的 Unit/Build、Browser E2E SUCCESS；Native run `48268992556` 的 Windows installer 与 Android ARM64 smoke 查询时仍 IN_PROGRESS，signed release SKIPPED。


## 2026-12-09 17:15 UTC+8：#168–#171 验收更新与 #170 基线同步

### 已合并的 P3 / P1 PR
- PR #168（除息事件逐根对照）head `d11a99b929b62324b1b8f168f72a0705db7b8a22`：用户本地真实 Eastmoney fqt=0 验收 PASS；六只 ETF 周线各 200 根、月线各 120 根均 0 差异；510300 2024-01-17 登记日 / 2024-01-18 除息日原始日线存在，事件周/月 close、DIF、DEA、histogram、H/2 逐项一致。已合并，merge SHA `a2056ff351ff62d584d78b5aa77d595911c1592f`。Exact-head Frontend run `48258175293` 与 Native run `48258175336` 均 SUCCESS；签名 Release SKIPPED。
- PR #169（七只真实 ETF 全历史 H/2）head `9eec050e700bef71173921dd5a02c1eafd065f3e`：用户本地真实 Eastmoney fqt=0 验收 PASS；七只样本日/周/月 prefix 与 extended 全部历史点满足 H/2 ≈ DIF−DEA，前缀共同历史点仍逐点 deep equal。已合并，merge SHA `3b520c186bab144d033bb19ef5ef1852f75b4e64`。Exact-head Frontend run `48258396221` 与 Native run `48258396380` 均 SUCCESS；签名 Release SKIPPED。
- PR #171（货币 ETF 显式 opt-in）head `64a1c75b8149770b9ff6dbedd04632702fded1e9`：用户本地 unit 5/5、build exit 0；默认排除 subClass=05 / 511990，显式 includeCurrencyEtfs=true 后纳入 511990，分类 money_market，listingStatus unknown。已合并，main merge SHA `144776d76c2506a6ff6ca97c138912ad87945463`。Exact-head Frontend run `48265600358`、Native run `48265600335` 均 SUCCESS；合并后 main Frontend run `48268992912` Unit/Build + Browser E2E SUCCESS，Native run `48268992556` Windows / Android smoke 当时 IN_PROGRESS；签名 Release SKIPPED。

### PR #170（官方名单 × Eastmoney 差异报告）
- 用户本地精确原 head `b26ca40e12d2a5de2b6ad4a9d766ac6369e831c6`：unit 2/2、build exit 0；live `ETF_UNIVERSE_LIVE=1` BLOCKED。原始 Node undici SSE SocketError: other side closed（61.129.129.196:443），Eastmoney clist 同轮 HTTP 000 reset；curl 对 SSE 当时 HTTP 200 不代表 Node live 流程成功。此前 941/781/1430、316 official-only、24 Eastmoney-only 是历史等价证据，不是本 SHA 新鲜三源抓取。此项保持 BLOCKED，不得改记 PASS。
- 已把 #170 的六个变更文件按原 blob 内容移植到最新 main `144776d76c2506a6ff6ca97c138912ad87945463` 之上，未覆盖 #171 的两个独立文件；新 branch head `212e10143919f877d2b03abd4dfc38bbbfb39797`，PR #170 当前 base 为最新 main，compare ahead 1 / behind 0，mergeable=true。
- 新 SHA 的 Frontend run `48269491650` 与 Native run `48269491652` 已触发；Frontend Unit/Build、Browser E2E 和 Native Windows / Android smoke 查询时均 IN_PROGRESS；signed release SKIPPED。旧 SHA 的 CI 不覆盖新 SHA。
- 新 SHA 必须重跑本地 unit、build 和 live；即使新 SHA CI 全绿，live 未成功仍不能宣称 P1 实时对账验收 PASS。

### 当前主线与阶段门禁
- main HEAD：`144776d76c2506a6ff6ca97c138912ad87945463`。
- P0 当前默认 `1e-4 / tolerance-v1` 的真实数据敏感性结论仍 UNKNOWN；现有 opt-in live test `src/etf-screener/tolerance-sensitivity.live.test.ts` 尚需在当前 main 精确 SHA 运行。
- P1：货币 ETF opt-in 子项代码已合并；官方名单 × Eastmoney 对账待 #170 新 SHA 本地 live 成功；可靠 listingStatus 来源仍 UNKNOWN，禁止按官方名单成员资格、资产分类或上市日期推断 active。
- P2 继续 HOLD，直到 P0/P1 前置门槛满足；P3 仍 IN_PROGRESS，#168/#169 只补充除息事件与全历史规范化局部证据，不能替代 §13 完整验收；P4/P5/P6 不提前启动。
- 未启用定时扫描、后台调度、常驻服务、推送、BaoStock 或 Python sidecar。


## 2026-12-09 UTC+8：P0 容差敏感性实测、PR #170 精确头 CI 终态

### P0 真实行情容差敏感性（用户本地报告）
- 精确 main SHA：`144776d76c2506a6ff6ca97c138912ad87945463`；数据源 Eastmoney push2his，ETF 不复权 `fqt=0`，请求时间 `2026-12-09T09:23:52.951Z`。
- 5 只 ETF（510300 / 159915 / 512880 / 510050 / 513100）× 日 / 周 / 月共 15 组真实序列；各组分别 1965 日线、388 周线、65 月线（用户报告的统一根数），覆盖 2018-11 至 2026-12。
- 比较候选 epsilon：5e-5 / 1e-4 / 2e-4 / 5e-4；当前默认仍为 `1e-4 / tolerance-v1`。用户报告 15 组四档分类计数；随 epsilon 增大，零轴附近分类计数增加，部分 crossUp/crossDown 与 histogram 变化事件减少，呈现明确分类敏感性。
- live sensitivity test exit 0：本次“真实数据敏感性测试执行” PASS；但没有独立 ground truth、人工标注或可验证 false-positive / false-negative 标准，因此“默认 1e-4 是否正确”仍 UNKNOWN。不得据分类稳定性或单调趋势自行选择更宽 / 更窄 epsilon；不改默认值。
- 需要保留报告中日线 bars 的原始值：15 组日线各 1965，周线各 388，月线各 65；firstDate / lastDate 以本次本地原始日志为准，不在台账中把近似日期范围替代精确源端字段。

### PR #170：官方名单 × Eastmoney reconciliation
- PR #170 当前 head：`212e10143919f877d2b03abd4dfc38bbbfb39797`；base main：`144776d76c2506a6ff6ca97c138912ad87945463`；PR OPEN / mergeable=true。
- 用户本地对精确 head 的 reconciliation unit：2 passed；build exit 0；真实三源 live exit 1，状态 BLOCKED。SSE undici 错误：`fetch failed / SocketError: other side closed`，remote `47.112.165.11:443`，bytesRead=0；同一轮 Eastmoney clist curl 亦 reset。未取得本轮 SSE / SZSE / Eastmoney source timestamps、总数和差异统计。
- 既有历史 941 / 781 / 1430、316 official-only、24 Eastmoney-only 只作为旧快照参照；本轮未复用为新 SHA 的 live 结果。
- Exact-head Frontend run `48269491650`：Unit/Build SUCCESS，Browser E2E SUCCESS。Native run `48269491652`：Windows installer SUCCESS，Android ARM64 ephemeral-signed smoke SUCCESS；upgrade-compatible signed release SKIPPED（workflow 配置）。
- CI 全绿不能替代本 PR 明确要求的本地真实三源对账；PR 保持 OPEN，不合并，直到同一 head 的 live 验收成功或有经批准的等价新鲜三源执行环境证据。

### 合并后 main CI 与阶段状态
- main SHA 仍为 `144776d76c2506a6ff6ca97c138912ad87945463`。
- Main Frontend run `48268992912`：Unit/Build SUCCESS、Browser E2E SUCCESS。
- Main Native run `48268992556`：Windows installer SUCCESS、Android ARM64 ephemeral-signed smoke SUCCESS；signed release SKIPPED。
- P0：真实敏感性执行 PASS；默认 epsilon 正确性 UNKNOWN。
- P1：货币 ETF 显式 opt-in 已合并；官方名单差异报告代码 CI PASS，但本轮 live BLOCKED；listingStatus 来源 / 语义仍 UNKNOWN。
- P2：HOLD，P0 默认容差决策与 P1 官方名单 live / listingStatus 前置未清。
- P3：现有聚合边界、确认、historyTail、前缀和除息样本局部测试已存在；P3 整体仍 IN_PROGRESS，不能跳过 P2 直接宣布完成。
- P4 / P5 / P6：继续 HOLD。


## 2026-12-09 UTC+8：PR #170 单请求探测与串行请求修正（46933287）

### 前一精确 HEAD 212e101 的第三次 live 复核
- 本地工作树执行前后干净；验收精确 SHA：`212e10143919f877d2b03abd4dfc38bbbfb39797`，随后已返回 main `144776d76c2506a6ff6ca97c138912ad87945463`。
- 轻量单请求探测：SSE `subClass=01` 返回 HTTP 200、响应体 31,959 bytes。
- 完整全类别三源并发 live 仍失败：`LIVE_EXIT=1`；原始异常 `TypeError: fetch failed ← SocketError: other side closed`，remote `43.144.251.121:443`，`bytesWritten=428`、`bytesRead=0`。
- SSE / SZSE / Eastmoney 本轮 requestedAt、snapshotDate、total 全部 MISSING；common、official-only、Eastmoney-only、两源重复和跨所重复统计全部 MISSING；差异样本 MISSING。
- 扫描池未改变；单测 2/2、build exit 0；所有 listingStatus 仍为 `unknown`。未使用 curl、mock、缓存或历史快照替代 live PASS。
- 结论：这次探测说明 SSE 单请求可达，但不能证明全类别查询本身或完整业务流可用；失败发生在原有多个来源并发路径，故将其保留为 BLOCKED，不推断根因已唯一确定。

### PR #170 请求串行化修正
- PR：<https://github.com/just2512/fund-boll-ledger/pull/170>；base：`144776d76c2506a6ff6ca97c138912ad87945463`；branch：`feat/p1-official-eastmoney-reconciliation-20261209`。
- 新提交：`46933287dca1e5a0e4643612718b079ecdad5ac7`，parent：`212e10143919f877d2b03abd4dfc38bbbfb39797`；compare main ahead 2 / behind 0；PR OPEN / mergeable。
- 变更文件：
  - `src/etf-screener/official-universe-fetch.ts`：SSE 完整获取后才请求 SZSE，不再并发获取两所名单；
  - `src/App.tsx`：手动对账流程先完成官方 SSE/SZSE 快照，再请求 Eastmoney；
  - `src/etf-screener/official-universe-fetch.test.ts`：新增请求峰值并发为 1 的测试；失败时验证不启动下一来源；
  - `src/etf-screener/official-universe-reconciliation.live.test.ts`：live 验收采用同一串行请求顺序；
  - `e2e/scanner.spec.ts`：对三家来源加入延迟响应和 inflight 计数，断言手动对账请求峰值并发为 1。
- 不变项：不改 endpoint、查询参数、重试策略、全局限流器、生产扫描池、listingStatus 语义、MACD 公式或账本 schema。该修正只降低手动 P1 证据抓取的并发，不证明全类别 SSE 单请求一定成功；耗时会增加。
- Exact-head Frontend run `48276114501`：Unit tests + production build SUCCESS；Browser E2E SUCCESS。
- Exact-head Native run `48276114349`：最近轮询时 Windows installer、Android ARM64 ephemeral-signed smoke 仍 IN_PROGRESS；signed release SKIPPED（workflow 设计）。
- 新 head 的本地 unit / build / targeted E2E / fresh live 尚未执行，均为 MISSING；不能用 `212e101` 的 unit/build/live 结果代替新提交的本地验收。#170 继续 OPEN，暂不合并。

### P0/P1 门禁（本次不改变）
- P0：真实容差敏感性执行 PASS；`1e-4 / tolerance-v1` 默认正确性仍 UNKNOWN。
- P1：货币 ETF 显式 opt-in 已合并；#170 官方名单差异报告的新请求顺序修正待本地验收及 Native CI 终态；`listingStatus` 独立可靠来源仍 UNKNOWN，禁止推断 active。
- P2：HOLD（P0/P1 前置门禁未解除）。
- P3：既有真实前缀、H/2、除息及周期对照证据为局部 PASS；整体仍 IN_PROGRESS，不能跳过 P2。
- P4/P5/P6：HOLD；#126/#127/#128 不因其旧 SHA CI 变绿而越级合并。


## 2026-12-09 UTC+8：PR #170 Eastmoney clist 故障定位、同源镜像回退与原生权限修正

### 用户本地对精确 HEAD `46933287dca1e5a0e4643612718b079ecdad5ac7` 的补充验收
- 工作区执行前后干净，已回 main `144776d76c2506a6ff6ca97c138912ad87945463`。
- Unit：2 files / 8 passed / 0 failed；Build exit 0；指定 reconciliation Browser E2E 1 passed。
- Live exit 1，原始错误：`TypeError: fetch failed ← SocketError: other side closed`；remote `117.184.38.132:443`、`bytesWritten=428`、`bytesRead=0`。nslookup 指纹为 `push2.eastmoney.com`。
- 串行顺序下 SSE 与 SZSE 已成功通过；用户用 curl 补取 SSE 941 条、SZSE 781 条 / 40 页 / snapshotDate `2026-12-09`。这两份补取不是 live test 输出，不能并入实时 reconciliation 报告。
- Eastmoney clist 本轮 MISSING；common / official-only / Eastmoney-only / 两源重复 / 跨所重复统计全部 MISSING。扫描池未改变，listingStatus 仍全部 `unknown`。
- 结论：前一轮 SSE/SZSE 并发路径问题经串行化修正后已闭环；剩余故障明确定位到 Eastmoney 主机链路。P1 live 仍 BLOCKED，不合并 #170。

### PR #170 后续代码交付与失败修复记录
- 当前 feature branch：`feat/p1-official-eastmoney-reconciliation-20261209`；base main：`144776d76c2506a6ff6ca97c138912ad87945463`。
- 当前精确 HEAD：`e2386a022c0daefe1679c9ab3837d4e23fae6cce`；compare main ahead 6 / behind 0；PR OPEN / mergeable；当前尚未合并。
- 依次提交：
  - `46933287dca1e5a0e4643612718b079ecdad5ac7`：SSE→SZSE→Eastmoney 顺序抓取；新增请求峰值并发为 1 的 unit / E2E 验证。
  - `216e780d37aef2470f07b5a872ddf058f7093154`：P1 人工对账主机失败时，允许从 Eastmoney `push2.eastmoney.com` 切换至同源 `push2delay.eastmoney.com`；每个 host 从 page 1 建立独立完整快照，不允许跨 host 混合分页；只对传输 / 可重试 HTTP 错误 failover，解析、重复代码、分页完整性错误不切换。该 head 首轮 Frontend unit 因改变原 timeout error prefix 而失败，保留失败记录。
  - `bfafe467e2fefcf37078c1ba4b16c2a55d831ae7`：恢复 timeout error 的既有前缀。该 head 首轮 Frontend E2E 因生产手动扫描的 HTTP 503 错误文本被新异常包装改写而失败，保留失败记录。
  - `f955b7a0b3fed9e1d13fddf5a6482b38a7fc763e`：保留原始 HTTP 状态文本（如 `东方财富 ETF 列表 HTTP 503`），只附加主机名。
  - `e2386a022c0daefe1679c9ab3837d4e23fae6cce`：Tauri `src-tauri/capabilities/default.json` 的 `http:default` URL allowlist 增加精确的 `https://push2delay.eastmoney.com/api/qt/clist/get*`，避免 Web/Tauri HTTP 权限层阻断备用 host；不开放整个域名。
- 当前 PR 变更文件 11 个，集中在 P1 对账请求、报告、测试和对应的 Tauri HTTP path scope。生产手动扫描调用仍默认不启用镜像 fallback；只有 P1 人工对账显式传入 `allowDelayMirrorFallback: true`。
- 外部实现证据：AkShare ETF spot list 代码使用 Eastmoney `push2delay.eastmoney.com/api/qt/clist/get`；社区亦报告过该 host 曾出现 502。此证据只用于确认同源 endpoint 合理性，不构成镜像可用性证明。实际是否可用必须由本地精确 HEAD live 验收。
- 精确 head `e2386a0...`：
  - Frontend run `48281321769`：Unit tests / TypeScript build SUCCESS；Browser E2E SUCCESS。
  - Native run `48281321950`：Windows installer、Android ARM64 ephemeral-signed smoke 查询时仍 IN_PROGRESS；upgrade-compatible signed release SKIPPED（workflow 设计）。
  - CI 全部终态前不写 Native PASS；本地真实 P1 live 尚 MISSING。
- 旧 head 的失败保留：`216e780...` 的 unit error-prefix 失败；`bfafe467...` 的生产扫描 HTTP 503 E2E 文案失败。后续修复不能覆盖这些历史失败，也不能将它们改记 PASS。

### 当前阶段状态
- P0：真实容差敏感性执行 PASS；默认 `1e-4 / tolerance-v1` ground-truth 正确性仍 UNKNOWN。
- P1：SSE / SZSE 串行 live 已有用户报告证据；Eastmoney 主机失败后加入同源 delay mirror，仅用于人工对账；新 HEAD 的本地完整三源 live MISSING；listingStatus 独立可靠来源仍 UNKNOWN，保持 unknown。
- P2：HOLD（P0 / P1 门禁未全部通过）。
- P3：已有真实历史前缀、H/2、除息事件及周期逐根对照局部 PASS；整体仍 IN_PROGRESS，不能跳过 P2。
- P4 / P5 / P6 / P7 / P8：按手册保持 HOLD；#126 / #127 / #128 未被本轮推进到可合并状态。
- 未增加定时扫描、后台调度、常驻服务、推送、股票复权、BaoStock 或 Python sidecar。


### 2026-12-09 精确 HEAD e2386a0：Frontend 与 Windows 终态更新
- 当前 PR #170 HEAD：`e2386a022c0daefe1679c9ab3837d4e23fae6cce`；base `144776d76c2506a6ff6ca97c138912ad87945463`；OPEN / mergeable。
- Frontend run `48281321769`：Unit tests / production build SUCCESS；Browser E2E SUCCESS。
- Native run `48281321950`：Windows desktop installer SUCCESS；Android ARM64 ephemeral-signed smoke 仍 IN_PROGRESS（Build ARM64 APK）；upgrade-compatible signed release SKIPPED（workflow 设计）。
- 新 Tauri capability scope 已允许仅 `https://push2delay.eastmoney.com/api/qt/clist/get*`；Native CI build 仍未终态，不能仅凭配置文件写作设备运行时已验证。
- 新 HEAD 本地完整 unit / build / E2E / live 尚 MISSING。Live test 成功只能验证 Node test 环境；还需在 Tauri 桌面运行时手动触发“核验交易所官方名单”操作，验证 plugin-http scope 实际允许 delay host。
- PR #170 不合并，等待当前 Native CI 终态和新 SHA 的本地 live 结果。


## 2026-12-09 UTC+8：PR #170 精确 HEAD e2386a0 本地 live 复验与 Native CI 终态

### 本地精确 SHA 验收（用户 / 本地 Claude Code 报告）
- 验收 SHA：`e2386a022c0daefe1679c9ab3837d4e23fae6cce`；执行前后 `git status --porcelain` 均为空；已恢复 main `144776d76c2506a6ff6ca97c138912ad87945463`，工作区干净。
- 全量 `npm run test`：EXIT=1，527 passed / 9 skipped / 2 test files failed。失败文件为 `scripts/etf-screener/fetch-history.test.mjs` 与 `scripts/etf-screener/fetch-universe.test.mjs`，Vitest transform 报 `SyntaxError: Invalid or unexpected token`；同样失败已在 main 精确基线复现，故登记为仓库既有测试运行问题，不归因于 #170。用户报告 `node --check` 对两个 .mjs 文件通过；不得将全量测试写为 PASS。
- #170 定向单测：2 files / 8 passed；Build EXIT=0；指定 scanner Browser E2E 11 passed。
- Live EXIT=1：主机 `push2.eastmoney.com` 失败后，回退 `push2delay.eastmoney.com` 也失败；最终异常为 `EastmoneyHostUnavailableError: fetch failed（主机 push2delay.eastmoney.com）`，调用链经过 `requestPage → fetchSnapshotFromHost → fetchEastmoneyEtfUniverse`。本轮未提供底层 socket 的 remote IP / bytesWritten / bytesRead，按原始报告不补写。
- SSE → SZSE → Eastmoney 串行阶段已到达 Eastmoney，说明前两来源请求未抛错；但最终异常导致 live 报告未输出。SSE / SZSE 本轮 requestedAt、total、pageCount、snapshotDate 以及 Eastmoney total/pageCount 均 MISSING；common、official-only、Eastmoney-only、重复代码、跨所重复及差异样本全部 MISSING。此前 curl 补取的 941 / 781 不属于本轮 live 输出，不得代替。
- 扫描池未改变；`listingStatus` 保持 `unknown`（定向测试断言）；Tauri 桌面原生窗口无法通过当前本地脚本工具点击操作，实际 plugin-http 权限运行时验证 MISSING。未以 Browser E2E 或 Node fetch 替代。
- 结论：#170 代码和定向自动化验收通过；完整实时三源对账仍 BLOCKED。回退逻辑确实触发，但两 host 在本机均不可达；这不是“备用 host 可用”的证据。PR 不合并。

### 精确 HEAD e2386a0 GitHub Actions 终态
- PR #170：OPEN / mergeable；head `e2386a022c0daefe1679c9ab3837d4e23fae6cce`；base main `144776d76c2506a6ff6ca97c138912ad87945463`。
- Frontend run `48281321769`：Unit / TypeScript production build / Browser E2E 均 SUCCESS。
- Native run `48281321950`：Windows desktop installer SUCCESS；Android ARM64 ephemeral-signed smoke APK SUCCESS；upgrade-compatible signed release SKIPPED（workflow 设计）。
- Actions 全部必需构建 job 已终态成功；该结果不覆盖本地全量 Vitest 的既有失败，不验证真实 Eastmoney 网络可达，也不验证 Tauri 桌面 plugin-http 点击路径。
- P0 默认 `1e-4 / tolerance-v1` ground-truth 正确性仍 UNKNOWN；P1 live 对账 BLOCKED，listingStatus 独立可靠来源仍 UNKNOWN；P2 HOLD；P3 IN_PROGRESS；P4 及以后 HOLD。不得越过 P0/P1 门禁启动 P2 功能实现。
## 2026-12-09 UTC+8：Windows .mjs 行尾修复合并与阶段门禁复核

### PR #172：Windows Vitest transform 行尾修复（已合并）
- 根因由用户在精确 main 基线 `144776d76c2506a6ff6ca97c138912ad87945463` 复现：`core.autocrlf=true` 将工作树 `.mjs` 检出为 CRLF；Vitest/Vite transform 在导入源文件时抛出 `SyntaxError: Invalid or unexpected token`。逐层 probe 的 LF / CRLF 对照验证了根因；两个测试文件自身 `node --check` 均通过。
- PR：https://github.com/just2512/fund-boll-ledger/pull/172；分支 `fix/mjs-lf-line-endings`；head `0dece4f7fc4e6f3d213303dbcda2fcd0121ee3be`；base `144776d76c2506a6ff6ca97c138912ad87945463`。
- 唯一变更文件 `.gitattributes`，唯一规则 `*.mjs text eol=lf`；保留两个 .mjs 测试，不排除、不降范围；没有生产代码、MACD、公式、容差或默认值变更。
- 用户本地精确 head 验收：两个定向 .mjs 测试 2 files / 10 passed；全量 `npm run test` exit 0，532 passed / 8 skipped。
- Exact-head Frontend Actions run `48297736956` SUCCESS。PR 已于 2026-12-09 12:10:51Z squash merge；main merge SHA：`8f7377ae7f76c1d55ae513a3de2a3e3afd826ad3`。
- 合并后 main push run `48298920560`：Unit tests and production build SUCCESS；Browser end-to-end regression SUCCESS；该精确 merge SHA 的 Frontend CI 已全部终态 SUCCESS。

### 当前主线阶段门禁（未因 #172 改变）
- P0：真实容差敏感性执行已有 PASS；默认 `1e-4 / tolerance-v1` 的正确性仍 UNKNOWN，缺独立 ground truth / false-positive 与 false-negative 验证。#172 不涉及此项。
- P1：货币 ETF 显式 opt-in 已合并；官方交易所名单与 Eastmoney 只读差异报告代码已实现，但 PR #170 精确 head `e2386a022c0daefe1679c9ab3837d4e23fae6cce` 的本地完整 live 仍 BLOCKED：主、备用 Eastmoney host 均不可达，完整三源统计 MISSING。#170 Frontend run `48281321769`、Native run `48281321950`（Windows installer / Android ARM64 smoke）均 SUCCESS；这些 CI 不覆盖真实 live。
- P1 元数据：官方列表可解析 listingDate / 部分分类字段；`listingStatus` 仍固定 `unknown`，独立可靠交易状态来源尚未核验。禁止从官方名单成员资格、分类或上市日期推断 active / suspended / delisted。Tauri 桌面实际点击并验证 plugin-http 权限仍 MISSING。
- P2：HOLD；P0 默认容差 ground-truth 与 P1 live / listingStatus 门槛均未解除，不得启动 P2 功能开发。
- P3：IN_PROGRESS 的局部历史聚合、H/2、除息及前缀证据不替代整体验收；依赖顺序要求 P2 完成后再推进。P4～P8 继续 HOLD；P9 独立，不阻塞 P0～P8。
- #172 是跨平台测试环境修复，不计为 ETF 扫描功能阶段完成；本次未新增无依据的 P2/P3 分支或功能。


## 2026-12-09 UTC+8：PR #170 同步 main 后精确 SHA CI 复核

- 当前 main HEAD：`8f7377ae7f76c1d55ae513a3de2a3e3afd826ad3`（PR #172 合并后）。
- PR #170 分支：`feat/p1-official-eastmoney-reconciliation-20261209`；用户本地报告同步后的 head：`c95a30fbfed8a5047ba950683455fd6fe108d294`；相对当前 main：ahead 7 / behind 0；PR OPEN。该 head 相对 main 的 11 个文件 diff 仍只涉及 P1 官方名单/Eastmoney 对账、报告 UI、定向测试和精确 Tauri HTTP allowlist；没有 P0 容差、P2 历史缓存、P3 MACD 或账本 schema 改动。
- 用户本地对精确 head `c95a30f` 验收报告：全量 `npm run test` exit 0（537 passed / 9 skipped，55 files）；`npm run build` exit 0；指定 scanner E2E 11 passed。该记录是用户提供的本地执行结果。
- 精确 head GitHub Actions：Frontend run `48302328445` SUCCESS（Unit tests and production build、Browser end-to-end regression 两个 job 均 SUCCESS）；Native run `48302328527` SUCCESS（Windows desktop installer、Android ARM64 ephemeral-signed smoke 均 SUCCESS；upgrade-compatible signed release SKIPPED，属 workflow 配置）。CI 证据仅覆盖构建和自动化测试。
- 本轮 live 未重跑：用户报告主 / 备用 Eastmoney host 仍 UND_ERR_SOCKET，网络未变化；SSE / SZSE / Eastmoney 本轮完整请求时间、total、pageCount、snapshotDate 和差异统计均 MISSING。历史 941 / 781 不得补入本轮 live 报告。
- Tauri 桌面原生窗口真实点击与 plugin-http 备用 host 权限验证仍 MISSING；Browser E2E、Native build 和 Node fetch 均不能替代。
- 当前门禁：P0 容差敏感性执行 PASS；默认 `1e-4 / tolerance-v1` ground-truth 正确性 UNKNOWN。P1 对账代码及精确 head CI PASS；三源 live BLOCKED，listingStatus 独立可靠来源 UNKNOWN。P2 HOLD；P3 IN_PROGRESS（局部证据，不构成整体验收）；P4～P8 HOLD；P9 独立后续阶段。
- 下一步仅针对 P1 未完成验收：在网络访问路径发生变化后重跑精确 head live；在 Tauri 桌面原生窗口手动点击“核验交易所官方名单”并保存运行日志/报告。P0 ground-truth 必须另有独立标注依据，不能用同一计算器自证。未满足 P0/P1 前置门槛，不启动 P2 功能分支。

## 2026-12-09 UTC+8：PR #170 最新精确 HEAD 复核与桌面 / 网络阻断更新

### 基线与分支差异
- 当前 main：`8f7377ae7f76c1d55ae513a3de2a3e3afd826ad3`；PR #170 用户本地同步后的 head：`c95a30fbfed8a5047ba950683455fd6fe108d294`。
- GitHub compare：ahead 7 / behind 0；PR #170 保持 OPEN。11 个差异文件仍集中于 P1 官方名单 / Eastmoney 只读对账、报告 UI、定向测试和精确 Tauri HTTP allowlist；无 P0 容差、P2 历史缓存、P3 MACD 或账本 schema 改动。
- 已复核实现边界：官方 SSE、SZSE 与 Eastmoney 顺序请求；Eastmoney delay mirror 仅在 P1 对账显式启用，独立从 page 1 建立完整快照，不跨 host 混合分页；报告只读，不修改生产扫描池；`listingStatus` 固定 `unknown`。这属于代码静态复核，不替代 live / Tauri 运行时验收。

### 精确 HEAD 自动化验收
- 用户本地报告：`c95a30f` 全量 `npm run test` exit 0（537 passed / 9 skipped，55 files）；`npm run build` exit 0；指定 scanner E2E 11 passed。
- GitHub Actions 精确 head：
  - Frontend run [48302328445](https://github.com/just2512/fund-boll-ledger/actions/runs/48302328445)：Unit tests and production build、Browser end-to-end regression 两个 job 均 SUCCESS。
  - Native run [48302328527](https://github.com/just2512/fund-boll-ledger/actions/runs/48302328527)：Windows desktop installer、Android ARM64 ephemeral-signed smoke 均 SUCCESS；upgrade-compatible signed release SKIPPED（workflow 条件）。
- 上述 CI 证明构建和自动化测试通过，不证明 Tauri 窗口真实点击、HTTP 权限在运行时生效或实时行情源可达。

### 最新本地阻断证据
- `npm run desktop:dev` 在本地 90 秒限制内被 SIGTERM（exit 143）；release EXE 进程启动，但无法可靠捕获 WebView 内容与按钮状态。**Tauri 桌面点击 = MISSING**，不以进程存在、Browser E2E 或 Native build 替代。
- 主机 `push2.eastmoney.com` 与 `push2delay.eastmoney.com` 探测均为 `UND_ERR_SOCKET`；按网络未变化不重复消耗原则，本轮未重跑 live。SSE / SZSE / Eastmoney 本轮完整 requestedAt、snapshotDate、total、pageCount 与差异统计均 MISSING；历史 941 / 781 不得代入。
- P0 默认 `1e-4 / tolerance-v1` 正确性仍 UNKNOWN：现有 EPS 分类计数来自被测计算器自身，没有独立 ground truth，不能用于判定 false-positive / false-negative。
- `listingStatus` 独立可靠来源仍 UNKNOWN；官方名单成员资格、上市日期或来源差异均不能推断 active / suspended / delisted。

### 阶段门禁与执行决定
- P0：敏感性执行 PASS；默认容差正确性 UNKNOWN，保持 IN_PROGRESS。
- P1：对账实现及精确 HEAD 本地自动化 / GitHub CI PASS；三源 live BLOCKED / MISSING；Tauri 桌面点击 MISSING；listingStatus UNKNOWN。P1 整体 IN_PROGRESS。
- P2：HOLD。不得因代码静态复核或 CI 成功启动 P2 功能开发。
- P3：仅保留既有局部证据，整体 IN_PROGRESS；不得越过 P2。
- P4–P8：HOLD；P9 仍为独立后续阶段。
- 本次没有安全且有证据支持的 P2/P3 生产代码改动，因此没有创建空转工作分支或虚构代码交付。PR #170 是当前唯一有效的 P1 代码候选；在三源 live 与 Tauri 桌面运行时缺口关闭前不合并。


## 2026-12-09 UTC+8：PR #170 原生 reqwest 备用 host 回退缺陷修复

### 精确基线与实机证据
- main 基线：`8f7377ae7f76c1d55ae513a3de2a3e3afd826ad3`。
- PR #170 原始 head：`c95a30fbfed8a5047ba950683455fd6fe108d294`；本地 Tauri release build 成功，真实 UIA WebView 树可访问，并通过 InvokePattern 实际点击“核验交易所官方名单”。
- 实机路径确认 SSE / SZSE 请求已完成；Eastmoney 主 host 返回 reqwest 传输错误 `error sending request for url`。该错误未命中原 `isHostFailoverEligible`，因此 delay mirror 没有被尝试。此为可复现 P1 代码缺陷，不是 HTTP scope 拒绝。
- 点击前后生产扫描池未改变；`listingStatus` 继续为 `unknown`。P0 独立 ground truth 缺失，默认 `1e-4 / tolerance-v1` 正确性保持 UNKNOWN。

### 代码修复与集成
- 独立工作分支：`fix/p1-eastmoney-reqwest-failover-20261209`，基于 PR #170 精确 head `c95a30f...`。
- 实现提交：`48d28c83bbd1dd352d2f25cb10a8168dec2a1c9c`；仅扩展原生 reqwest 传输错误识别。
- 回归测试提交 / 分支 head：`29e6e46f2ed3fada33530458db0d73ab3b774c3e`；仅新增对应测试，验证主 host 三次瞬态重试后切换 delay mirror，并确认生产扫描默认仍只走主 host。
- 代码 diff 仅两个文件：`src/etf-screener/eastmoney-universe.ts`、`src/etf-screener/eastmoney-universe.test.ts`；33 additions / 1 deletion。
- 曾创建堆叠 PR #173。由于仓库 Frontend / Native workflow 的 pull_request 触发条件只包含 base=main，指向 PR #170 分支的堆叠 PR 不触发 CI。按执行契约改为将独立分支快进集成到 PR #170 分支；PR #173 随之关闭（提交已进入 PR #170 head，不是合并到 main）。
- PR #170 当前 head 更新为 `29e6e46f2ed3fada33530458db0d73ab3b774c3e`；相对 main `8f7377a...` ahead 9 / behind 0；PR 保持 OPEN。

### 最新 head 云端 CI（运行中，不能提前标 PASS）
- Frontend run [48329139876](https://github.com/just2512/fund-boll-ledger/actions/runs/48329139876)：Unit tests / production build job 已 SUCCESS；Browser E2E 仍 IN_PROGRESS。
- Native run [48329139701](https://github.com/just2512/fund-boll-ledger/actions/runs/48329139701)：Windows installer 的 Test and build 正在执行；Android ARM64 smoke 正在安装依赖后进入构建；upgrade-compatible signed release 按 workflow 设计 SKIPPED。
- 该 SHA 当前整体 CI 状态为 IN_PROGRESS，不沿用 `c95a30f` 的 CI 作为新 head 验收。

### 当前门禁与下一步
- P1：代码级 reqwest failover 缺陷已修复并有回归测试；准确 head CI 尚未终态；本地 Tauri 新版本必须重新点击核验按钮，观察主 host 失败后是否请求 delay mirror。即使两 host 都不可达，也必须在最终错误中看到 delay host，才证明桌面回退分支实际执行。完整三源差异统计仍 MISSING，P1 整体 IN_PROGRESS。
- P0：真实敏感性执行有既有证据，但独立 ground truth / false-positive / false-negative 评估仍 MISSING，默认容差正确性 UNKNOWN。
- P2：HOLD；P3：仅保留局部实现证据，整体 IN_PROGRESS；P4–P8 HOLD；P9 独立。
- 不改变扫描池，不推断 listingStatus，不调整 EPS，不启动 P2/P3 越级功能；不扩展股票池、BaoStock、缓存、调度或推送。


## 2026-12-10 UTC+8：PR #170 reqwest failover 修复精确 HEAD CI 终态

- PR #170 当前候选 head：`29e6e46f2ed3fada33530458db0d73ab3b774c3e`；相对 main `8f7377ae7f76c1d55ae513a3de2a3e3afd826ad3` ahead 9 / behind 0，11 个差异文件，范围仍限于 P1 官方名单/Eastmoney 只读对账及测试、Tauri HTTP allowlist。
- 原生 reqwest 错误识别修复：`src/etf-screener/eastmoney-universe.ts` 的 `isHostFailoverEligible` 已识别 `error sending request for url`；测试覆盖该错误经过主 host 三次瞬态请求后尝试 delay mirror，并验证默认生产扫描仍只请求主 host。改动提交 `48d28c83bbd1dd352d2f25cb10a8168dec2a1c9c`，测试提交 / 当前 head `29e6e46f2ed3fada33530458db0d73ab3b774c3e`。
- 精确 head Frontend run [48329139876](https://github.com/just2512/fund-boll-ledger/actions/runs/48329139876)：Unit tests / production build、Browser E2E 两个 job 均 SUCCESS。
- 精确 head Native run [48329139701](https://github.com/just2512/fund-boll-ledger/actions/runs/48329139701)：Windows desktop installer、Android ARM64 smoke 均 SUCCESS；upgrade-compatible signed release 按 workflow 设计 SKIPPED。
- CI 终态只证明自动化构建 / 测试；**新 SHA 的 Tauri 桌面真实点击与 reqwest 失败后 delay mirror 实际请求仍待本地复验**。主/备用 host 若均不可达，最终错误或请求日志必须明确包含 `push2delay.eastmoney.com`，才能证明 failover 分支已运行；不能把网络可达性记为 PASS。
- P1 完整 SSE/SZSE/Eastmoney 三源本轮请求时间、snapshotDate、total、pageCount、差异统计仍 MISSING；listingStatus 独立可靠来源 UNKNOWN。
- P0 独立 ground truth / false-positive / false-negative 评估仍 MISSING，默认 `1e-4 / tolerance-v1` 正确性 UNKNOWN。P2 HOLD；P3 不越级启动；P4–P8 HOLD；P9 独立。
- 下一步：本地在精确 head `29e6e46f2ed3fada33530458db0d73ab3b774c3e` 构建 Tauri release 并真实 InvokePattern 点击核验按钮；同时在网络可用性变化后补齐 live 三源报告。不得改扫描池、listingStatus、EPS、行情公式或增加后台任务 / provider。


## 2026-12-10 UTC+8：P0 / P1 剩余证据并行复核（精确基线 29e6e46）

### 基线与远端状态
- 本地验收基线由用户报告：main `8f7377ae7f76c1d55ae513a3de2a3e3afd826ad3`；PR #170 head `29e6e46f2ed3fada33530458db0d73ab3b774c3e`；detached HEAD 精确匹配、工作区 clean、porcelain 0；`git fetch --prune` 后 PR head 未变化。
- GitHub compare 再核验：main → PR #170 为 ahead 9 / behind 0，共 11 个差异文件。PR #170 仍 OPEN，不合并。
- 精确 HEAD Frontend run [48329139876](https://github.com/just2512/fund-boll-ledger/actions/runs/48329139876) SUCCESS；Native run [48329139701](https://github.com/just2512/fund-boll-ledger/actions/runs/48329139701) SUCCESS。Frontend 的单测/生产构建与 Browser E2E 成功；Native Windows installer 与 Android ARM64 smoke 成功，upgrade-compatible signed release 按 workflow 设计 SKIPPED。自动化 CI 不替代 live 数据或独立真值验收。

### P1 三源 live 数据重抓：BLOCKED
- 用户本轮 2026-12-10 10:26:36（UTC+8）本地 curl 复探：SSE `query.sse.com.cn` HTTP 200；SZSE `fund.szse.cn` HTTP 200；Eastmoney `push2.eastmoney.com` 与 `push2delay.eastmoney.com` 均 HTTP 000，curl 报 Schannel server closed abruptly / missing close_notify，属于 TLS/socket reset。
- 按网络未变化不重复消耗原则，本轮未运行 `official-universe-reconciliation.live.test.ts`；不复用历史 941 / 781 / 1430 / 316 / 24 作为本轮数据。
- 本轮仅做可达性探测：扫描池零改动，`listingStatus` 零改动。SSE/SZSE 可达与桌面请求链先行完成相互印证；Eastmoney 双 host 环境不可达不构成新的代码缺陷，PR #170 failover 修复保持已验状态。
- 三源完整请求时间、snapshotDate、total、pageCount、common / source-only / duplicate 差异统计仍 MISSING；P1 三源 live 子任务 BLOCKED。

### P0 默认容差独立真值：MISSING / UNKNOWN
- 用户对精确 SHA 全库 `src/docs/test/scripts/e2e` 的 `.ts/.tsx/.md/.json/.csv` 重扫未找到独立 ground truth、golden 样本、人工标注、独立计算真值或基准真值。命中的 golden 是 MACD 金叉标识；“真值表”是过滤三值逻辑，不是容差标定样本。
- 标准 MACD 公式（EMA12/26/9、DIF、DEA、histogram = 2 × (DIF − DEA)）与公式单测只能验证公式实现，不构成私有分类阈值 `epsRel=1e-4` 的独立正确性判据。
- 项目自有敏感性文档将候选配置定位为研究样本；`anchor-reference-only` 不是推荐默认值。行情源只提供行情，不提供近零穿越事件的人工标签，不能据此计算可信 FP/FN。
- BaoStock / stockdb_MACD 即使能独立重算公式值，也不能给出 `1e-4` 分类阈值的 ground truth；不同来源价格值更不能替代标签。本轮未调用该工具，避免混淆公式复算与容差标注。
- 未修改 `1e-4`、`tolerance-v1`、EMA seed、MACD 公式或 H/2 规范化；未伪造 fixture、标注或通过率。

### 当前阶段裁定
- P0 公式 / 规范化 / 敏感性：局部 PASS（既有证据）；默认 `1e-4 / tolerance-v1` 正确性 UNKNOWN，独立 ground truth MISSING。
- P1 原生 reqwest failover：PASS（精确 SHA 的本地 Tauri 实际点击已观察到主 host 失败后尝试 `push2delay.eastmoney.com`；本轮不重复验收）。
- P1 三源实时完整对账：BLOCKED；`listingStatus` 独立可靠来源 UNKNOWN；P1 整体 IN_PROGRESS。
- P2 HOLD；P3 不越级启动；P4–P8 HOLD；P9 独立。
- 本轮未修改生产代码、未启动 P2/P3、未合并 PR #170、未增加 Provider / 缓存 / 后台任务 / 推送。此记录只固定证据与门禁，不代表生产代码交付或阶段 PASS。

### 下一步唯一有效工作
- P1：等待 Eastmoney 网络路径变化后，只执行一次完整 live reconciliation；保存本轮请求时间、各源 snapshotDate、total、pageCount、完整差异报告及扫描池不变证据。若仍 TLS reset，继续 BLOCKED，不循环重试。
- P0：只有找到真正独立的人工/外部标签样本，才能评估 `1e-4` 的 FP/FN；若没有可取得的独立标签来源，明确记录该验收项长期 MISSING，不得用公式测试替代。
- 前置门禁未解除前，不启动 P2/P3 功能开发，不合并 PR #170。

## 2026-12-10 UTC+8：P1 listingStatus 官方来源补充核查（不改变状态）

- 核查基线：main `8f7377ae7f76c1d55ae513a3de2a3e3afd826ad3`；PR #170 head `29e6e46f2ed3fada33530458db0d73ab3b774c3e`；本台账分支原 head `57ce2987c78ed01a1cccb1696b8ab32634e1239e`。
- 上交所 ETF 基金档案公开页面列出“交易状态”“盘后交易状态”字段，并同时列出基金基本资料。页面可见字段不等于已验证的批量接口：本轮未取得其底层 XHR/API 的稳定 endpoint、请求参数、响应字段、分页完整性和状态枚举，不能据此写生产 Provider。页面：https://etf.sse.com.cn/fundlist/funddetail/index.shtml
- 上交所基金列表页面公开字段包含基金代码、简称、基金管理人、上市日期等，但页面本身未证明提供批量生命周期状态字段：https://etf.sse.com.cn/fundlist/
- 深交所《证券投资基金上市规则》将停牌/复牌与暂停上市/恢复上市/终止上市分别规定；这些法律/业务状态不能不经映射就压成单一 active/suspended/delisted 字段：https://www.szse.cn/lawrules/rule/fund/list/t20101126_565168.html
- 因此本轮仅确认“存在官方交易状态展示入口及官方状态规则”，没有确认可供应用稳定批量读取的状态数据契约；也没有证明 SSE 实时交易状态字段覆盖 delisted / stale 等生命周期语义。不得从名单成员资格、上市日期、行情缺失或页面字段名称推断 instrumentStatus。
- 代码结论：`src/etf-screener/official-universe-fetch.ts` 继续只负责官方 ETF 名单；其注释明确 listingStatus remains UNKNOWN。当前 `EtfScanRow.instrumentStatus` 允许 active / suspended / delisted / stale / unknown，但不得在缺乏来源契约时新增映射或改变默认 unknown。未修改生产代码、未创建重复测试分支。
- P1 listingStatus 来源：UNKNOWN；P1 三源 live：BLOCKED（Eastmoney 双 host TLS reset）；P1 整体 IN_PROGRESS；P0 默认 `1e-4 / tolerance-v1` ground-truth 正确性 UNKNOWN / MISSING；P2 HOLD；P3 不越级启动；P4–P8 HOLD；P9 独立未启动。
- 下一步仅在取得可复核的官方批量接口证据（endpoint、请求参数、响应样例、字段含义、分页/快照语义、状态枚举）后，才创建独立 P1 代码分支；否则维持 UNKNOWN，不增加 Provider、不改变扫描池。

## 2026-12-10 UTC+8：P1 官方生命周期状态接口实测归档（调查完成，UNKNOWN 维持）

### 实测定基线
- 本地在 PR #170 head `29e6e46f2ed3fada33530458db0d73ab3b774c3e` 下只读抓取官方名单原始响应与官方页面脚本，未改任何生产代码。

### SSE 官方名单：14 字段，无生命周期状态
- 实测 `GET https://query.sse.com.cn/commonSoaQuery.do`（`sqlId=FUND_LIST&fundType=00&subClass=…&jsonCallBack=jsonpCallback&pageHelp.pageSize=N`），HTTP 200，返回 `result`。
- 单行实际 14 个字段：`fundCode / fundAbbr / secNameFull / fundType / subClass / etfApType / listingDate / companyName / fundManager / TRUSTEE_NAME / INDEX_CODE / INDEX_NAME / LAW_FIRM / CONTACT_MOBILE`。**不含任何生命周期交易状态字段**（无 status / 上市状态 / 停牌 / 暂停上市 / 恢复上市 / 终止上市 / 退市）。字段清单恒定；条数随日期增长且含 / 不含 `subClass=05` 货币子类口径不同，本记录不固化总数。

### SZSE 官方名单：8 列，无生命周期状态
- 实测 `GET https://fund.szse.cn/api/report/ShowReport/data`（`SHOWTYPE=JSON&CATALOGID=1000_lf&TABKEY=tab1&selectJjlb=ETF&PAGENO=1`），HTTP 200。
- `metadata.cols` 实际 8 列：`sys_key(代码) / jjjcurl(简称) / jjlb(类别) / tzlb(投资类别) / ssrq(上市日期) / dqgm(规模) / glrmc(管理人) / zxjjjz(净值)`。**不含任何交易或生命周期状态字段**。

### SSE 快照“交易状态” = 盘中阶段，非生命周期
- 官方详情页脚本 `funddetail_new.js`（`etf.sse.com.cn/xhtml/js/funddetail_new.js`）中，“交易状态”来自实时快照：`yhq + "/v1/sh1/snap/" + code`（`yhq` 为页面共用行情基址，定义于外层脚本，本记录不固化端口；快照逐只请求）。
- `snap[10]` 为盘中交易阶段，`getTradephaseText` 枚举：`S开市前 / C集合竞价 / D竞价结束 / T连续竞价 / B午间休市 / E闭市 / P停牌 / M熔断可恢复 / N熔断至闭市 / U收盘集合竞价`。`P` 表示**当日盘中停牌**，非“暂停上市”。
- `snap[15]` 为盘后交易阶段：`I开市前 / A集中撮合 / H连续交易 / D闭市 / F停牌`。
- **该枚举不含暂停上市、恢复上市、终止上市、退市等生命周期状态**；退市标的无实时行情，快照取不到，只会落 stale/unknown，无法产出 delisted。

### 代码落地门槛：不满足，不写生产代码
- 两个交易所名单接口均不提供生命周期状态；唯一“交易状态”是 SSE 盘中快照阶段，逐只请求且语义不同（盘中停牌 ≠ 暂停上市）。
- 逐只快照不能未经授权扩展为全市场 Provider 或后台批量机制（违反当前执行边界；且手册规定全市场请求不放 React 页面逐只执行）。
- 因此不新增状态映射、不新增 Provider、不改变 `instrumentStatus` 默认值、不修改扫描池。

### 状态区分（不得把“调查完成”写成“状态功能已实现”）
- 官方生命周期状态来源调查：**调查完成**（结论 = 无可用官方批量生命周期接口，UNKNOWN 是符合手册 §4.5“无法证明时标 unknown”的正确结果）。
- P1 三源实时完整对账：**BLOCKED**（Eastmoney 双 host TLS reset，未重跑）。
- P1 listingStatus 来源：**UNKNOWN**。
- P1 整体：**IN_PROGRESS**。
- P0 默认 `1e-4 / tolerance-v1` 正确性：**UNKNOWN / MISSING**；P2 HOLD；P3 不越级；P4–P8 HOLD；P9 独立未启动。

### 与 PR #170 冲突
- 本轮仅追加本台账记录，未触碰 `official-universe-fetch.ts`、`ScannerPage.tsx` 或 PR #170 任何文件，无冲突。


## 2026-12-10 UTC+8：PR #170 P1 对账元数据与报告 UI 补齐（远端 GitHub 交付）

### 基线与代码集成
- 当前 main：`8f7377ae7f76c1d55ae513a3de2a3e3afd826ad3`。
- PR #170 当前分支：`feat/p1-official-eastmoney-reconciliation-20261209`。
- P1 数据元数据提交：
  - `17cfb873108c3ff9a6dddc05914702bd67bae1a6`：Eastmoney 快照增加 `requestedAt`、`snapshotDate: null`；对账报告透传请求开始时间 / 抓取完成时间 / 源端日期 / 分页字段；补充三页分页断言及时间字段测试。
  - `249778536846ac735940285d250a310e46fde18e`：修正 ISO 时间断言正则的转义；该 SHA 的 Frontend 和 Native CI 均终态成功。
- 独立 UI 分支：`fix/p1-reconciliation-report-ui-20261210`，从准确基线 `249778536846ac735940285d250a310e46fde18e` 创建；文件所有权只包含 `src/etf-screener/ScannerPage.tsx`、`e2e/scanner.spec.ts`。
  - `37489204714886d3152a49e948848f75c175ceef`：在对账 UI 显示三源时间、源端快照日期、总数和分页信息，并增加 Browser E2E 断言。
  - `5e8841b9bca1077198df1067274dbbca3bbbe29b`：明确标注每个来源的 snapshotDate 字段，Eastmoney 的源端日期明确显示“未提供”。
- UI 分支经 fast-forward 集成进 PR #170，没有创建不触发 CI 的堆叠 PR，也没有合入 main。
- PR #170 最终集成 HEAD：`5e8841b9bca1077198df1067274dbbca3bbbe29b`；相对 main ahead 14 / behind 0；PR OPEN / mergeable。

### 精确 HEAD CI（`5e8841b9...`）
- Frontend run `48472829424`：
  - Unit tests and production build：SUCCESS。
  - Browser end-to-end regression：本条归档时 IN_PROGRESS。
- Native run `48472829404`：
  - Windows desktop installer：本条归档时 IN_PROGRESS。
  - Android ARM64 ephemeral-signed smoke APK：本条归档时 IN_PROGRESS。
  - Android ARM64 signed release：SKIPPED（按 workflow 条件设计）。
- 不沿用上一 SHA `2497785...` 的 CI 替代最终集成 HEAD。新 SHA 只有在其所有适用 job 终态后才能记录完整 CI 结果。

### 代码变更边界
- Eastmoney `requestedAt` 在每个 host 的完整快照抓取开始、第一页请求前生成；mirror 成功时使用 mirror 自己的请求开始时间。
- Eastmoney `fetchedAt` 在该 host 全部分页读取、数量完整性及重复代码校验通过后生成。
- Eastmoney clist 当前无源端 snapshotDate，显式输出 `null`；不以请求时间或本机日期伪造源端日期。
- Eastmoney pageCount 按实际成功读完的页码计数；201 条 / 100 条每页测试断言三页。
- UI 分来源展示 SSE / SZSE / Eastmoney 的请求时间、抓取时间（源快照结构支持时）、源端 snapshotDate、total、pageSize、pageCount。
- 没有改动生产扫描池、`instrumentStatus/listingStatus` 默认 UNKNOWN、货币 ETF 默认排除与 opt-in、Provider、限流 / 重试、MACD / EMA / EPS / tolerance、账本 schema。
- 不执行 live test；Eastmoney 双 host TLS/socket 阻断仍按 BLOCKED 处理。

### 阶段门禁
- P0：局部公式 / 规范化 / 敏感性已有 PASS；默认 `1e-4 / tolerance-v1` 独立 ground truth 仍 MISSING，正确性 UNKNOWN。
- P1：报告分页 / 时间元数据 / UI 展示为代码交付；最终集成 HEAD 的 CI 尚未全部终态；三源 live 仍 BLOCKED；listingStatus 来源 UNKNOWN；P1 整体 IN_PROGRESS。
- P2 / P3 / P4–P8：HOLD；P9 独立未启动。
- 本轮没有因 CI 通过而启动 P2/P3，也没有改变阶段门禁。


## 2026-12-10 UTC+8：PR #170 最终原生验收与双 host live 阻断复核

### 准确代码基线与 GitHub 自动验收
- main：`8f7377ae7f76c1d55ae513a3de2a3e3afd826ad3`。
- PR #170 集成 head：`5e8841b9bca1077198df1067274dbbca3bbbe29b`，相对 main ahead 14 / behind 0；本条归档时 PR OPEN。
- 该准确 SHA 的 Frontend run `48472829424`：Unit tests / production build SUCCESS，Browser end-to-end regression SUCCESS，workflow SUCCESS。
- 该准确 SHA 的 Native run `48472829404`：Windows desktop installer SUCCESS，Android ARM64 ephemeral-signed smoke APK SUCCESS；upgrade-compatible signed release SKIPPED（按 workflow 条件设计）；workflow SUCCESS。
- CI 仅证明该 SHA 的自动测试与构建，不代替实时三源请求。

### 用户提供的精确 SHA 本地原生验收（用户报告，非远端推断）
- 工作区 HEAD 与 PR 分支精确匹配 `5e8841b9...`，porcelain 0。
- `cargo tauri build --no-bundle` exit 0；生成新 EXE `src-tauri/target/release/fund-boll-ledger.exe`，16,580,608 bytes。
- 新 EXE 实际启动 Tauri WebView 窗口；UI Automation InvokePattern 实际点击“ETF 扫描”和“核验交易所官方名单”。
- Eastmoney 主 host 与 delay mirror 各探测一次，均 HTTP 000 / schannel server closed abruptly；均未取得有效 JSON。
- 原生按钮点击最终错误 URL 和主机后缀均指向 `push2delay.eastmoney.com`，证明主 host 失败后 failover 到 delay mirror 已实际执行。
- 点击前后扫描池均为空且未变化；`listingStatus` 仍为 `unknown`。
- 因 Eastmoney 失败，对账函数未执行，三源 common / official-only / Eastmoney-only / duplicate 统计均未生成；不引用历史 941 / 781 / 1430 / 316 / 24 代替本轮结果。
- live test 未执行：双 host 均 HTTP 000 / TLS reset，不循环重试。

### P1 阶段裁定
- P1 原生 reqwest failover：**PASS**（精确 SHA 本地 Tauri 实际点击证明 primary 失败后请求 delay mirror）。
- P1 三源实时完整对账：**BLOCKED**（Eastmoney 双 host TLS reset）。
- P1 成功报告路径原生实景渲染：**BLOCKED**（Eastmoney 未成功，reconcile 未执行，因此成功结果对象没有生成；成功报告 UI 和 Browser E2E 代码存在，但本轮没有原生成功路径样本）。
- P1 listingStatus 独立可靠来源：**UNKNOWN**；不从名单成员资格、上市日期、交易阶段或行情缺失推断 active / suspended / delisted。
- P1 整体仍 **IN_PROGRESS**。

### 本轮新增远端回归测试
- 从准确基线 `5e8841b9...` 建立独立工作分支 `test/p1-eastmoney-double-host-failure-ui-20261210`，只拥有 `e2e/scanner.spec.ts`。
- `304224734c7607e84a62faa64fbbee02ee20c195`：增加双 host 同时失败的 Browser E2E，先注入已有扫描快照并记录 summary / 行数，再模拟 SSE/SZSE 成功、Eastmoney primary 与 mirror 失败；断言最终错误包含 mirror host、没有生成部分对账报告、已有扫描 summary 和行数保持不变。
- `036a625253227d47aa4e6d3bc8edda42d6c77821`：移除该测试段的尾随空格；最终工作分支 fast-forward 集成到 PR #170。
- 当前 PR #170 head：`036a625253227d47aa4e6d3bc8edda42d6c77821`，相对 main ahead 17 / behind 0；PR OPEN / mergeable。
- 新 head Frontend run `48476612438`、Native run `48476612388`：本条归档时 IN_PROGRESS；不得沿用 `5e8841b9...` 的成功 CI 作为新 head 的验收。
- 新增测试只验证既有失败契约，不改变生产扫描池、数据源、错误策略、listingStatus、货币 ETF 默认 opt-in 或 P0 容差语义。

### 阶段门禁
- P0：敏感性执行 PASS；默认 `1e-4 / tolerance-v1` 独立 ground truth / FP-FN 判据仍 MISSING，正确性 UNKNOWN。
- P1：reqwest failover PASS；三源 live BLOCKED；listingStatus UNKNOWN；整体 IN_PROGRESS。
- P2 HOLD；P3 按依赖顺序，不越级；P4–P8 HOLD；P9 独立后续阶段。


## 2026-12-10 UTC+8：P1 双 host 失败回归测试与 SZSE 专用数据交换状态源审查

### P1 双 host 失败 UI 回归测试（集成 PR #170）
- 独立分支 `test/p1-eastmoney-double-host-failure-ui-20261210` 从 PR #170 精确 head `5e8841b9bca1077198df1067274dbbca3bbbe29b` 创建，只拥有 `e2e/scanner.spec.ts`。
- `304224734c7607e84a62faa64fbbee02ee20c195` 增加一个 Browser E2E：SSE/SZSE 正常返回、Eastmoney 主 host 与 delay mirror 均失败；断言错误包含 delay mirror、没有生成部分三源报告，已有扫描 summary 和行数前后完全一致。
- `036a625253227d47aa4e6d3bc8edda42d6c77821` 移除尾随空格并作为集成 head 快进到 PR #170。
- PR #170 当前 head：`036a625253227d47aa4e6d3bc8edda42d6c77821`；main `8f7377ae7f76c1d55ae513a3de2a3e3afd826ad3`；ahead 17 / behind 0；PR OPEN / mergeable。
- 精确新 head CI：Frontend run `48476612438`（Unit tests / production build SUCCESS；Browser E2E SUCCESS；workflow SUCCESS）；Native run `48476612388`（Windows installer / Android ARM64 smoke 本条更新时仍 IN_PROGRESS；signed release SKIPPED）。Native 尚未终态，不写本 head 完整 CI PASS。

### 官方生命周期状态源新增线索（只记录，不接入生产）
- 深交所《数据文件交换接口规范》Ver1.34（2022-08）说明：`securities.xml` 是开市前发布的静态交易参考信息文件，包含交易所上市证券的基本信息，每只证券一条记录；文件通过 FTS / 交易所数据交换渠道向证券公司等会员及相关市场参与主体提供，而非公开网页 API。
- 该规范 `Status` 字段枚举包含：1 停牌、8 恢复上市首日 / 重新上市首日、10 退市整理期、14 暂停上市后协议转让、18 退市整理期首日等；字段语义比公开 ETF 名单或行情盘中阶段更接近生命周期状态。
- 但当前没有证据证明个人应用可通过现有公开 HTTPS 接口下载该文件，也没有用户提供的 FTS 访问权限 / 接入契约。该文件不能直接作为本项目生产 Provider，也不能推断所有状态枚举与当前 `active/suspended/delisted/stale/unknown` 五态一一对应。
- 因此：不新增 FTS client、不新增 Provider、不改扫描池或 `listingStatus` 默认值。listingStatus 仍 UNKNOWN；如将来有合法可用的数据分发渠道，再单独审查文件可得性、证券类别覆盖、快照时点、状态枚举和历史回溯语义。
- 官方文档：https://www.szse.cn/marketServices/technicalservice/interface/P020220802614701143418.pdf

### 当前门禁
- P0：真实敏感性执行 PASS；`1e-4 / tolerance-v1` 默认正确性仍因独立 ground truth / FP-FN 标注缺失而 UNKNOWN。
- P1：reqwest primary→delay failover 的本地 Tauri 实证 PASS；三源 live BLOCKED（两 Eastmoney host TLS reset）；listingStatus UNKNOWN；整体 IN_PROGRESS。
- P2 HOLD；P3 不越级；P4–P8 HOLD；P9 独立。


## 2026-12-10 UTC+8：PR #170 HEAD 036a6252 最终 CI 与双 host 故障验收闭环

### 精确 HEAD 与自动验收
- PR #170 head：`036a625253227d47aa4e6d3bc8edda42d6c77821`；main：`8f7377ae7f76c1d55ae513a3de2a3e3afd826ad3`；compare：17 ahead / 0 behind。
- Frontend run `48476612438`：Unit tests / production build SUCCESS；Browser end-to-end regression SUCCESS；workflow SUCCESS。
- Native run `48476612388`：Windows desktop installer SUCCESS；Android ARM64 ephemeral-signed smoke SUCCESS；Android ARM64 signed release SKIPPED（按 workflow 条件）；workflow SUCCESS。
- 本地针对双 host 同时失败的 Playwright E2E：1 passed / 18.3s。断言覆盖 SSE/SZSE 成功、Eastmoney primary 与 delay mirror 均失败、错误包含 mirror、成功报告不渲染、已有扫描快照 summary 与结果行数不变。该结果为用户提供的本地执行证据。

### 代码侧 P1 裁定
- P1 报告成功路径已有 Browser E2E：模拟 SSE/SZSE 与 Eastmoney mirror 成功，核对三源 requestedAt / snapshotDate / total / pageSize / pageCount、差异列表及全局限速串行。
- P1 双 host 失败路径已有 Browser E2E：禁止半成品报告且扫描池不变。
- Native Windows / Android 构建与 Browser E2E 均在精确 HEAD 终态成功；用户本地 Tauri 原生点击另已确认 failover 确实触达 delay mirror。
- 因此本轮不再增加重复的 P1 UI / failover 测试代码。代码层面不等于数据源实时验收。

### 未解除的外部门禁
- Eastmoney `push2.eastmoney.com` 与 `push2delay.eastmoney.com` 本地探测仍 HTTP 000 / TLS reset；三源 live reconciliation 未运行，common / source-only / duplicate 统计本轮仍 MISSING，P1 live BLOCKED。
- SSE / SZSE 名单与 SSE 逐只快照不提供经验证的批量生命周期字段；深交所 securities.xml 需 FTS / 交易所数据交换渠道，当前无公开 HTTPS 获取证据；listingStatus 维持 UNKNOWN。
- P0 默认 `1e-4 / tolerance-v1` 独立 ground truth 与近零穿越标注仍 MISSING；不得用公式单测、历史行情或同公式复算冒充标签。
- P2 / P3 / P4–P8 继续 HOLD；P9 独立未启动。

### 下一步执行门槛
- P1：Eastmoney 任一 host 路径恢复后，由本地在同一精确 HEAD 上只执行一次完整 live reconciliation；若仍 reset，不重复重试。
- P0：先取得可追溯人工标注 TP / FP / FN 样本，再评估默认容差；在标签缺失期间不改 EPS / tolerance。
- 未解除以上门禁前，不合并 PR #170，不启动 P2 / P3 生产功能。


## 2026-12-10 UTC+8：Android Gradle 缓存集成与 PR #170 原生重跑结果

### 远端 CI 维护代码已合并
- PR #176：`ci(android): cache Gradle dependencies across native builds`，分支 `fix/ci-cache-gradle-dependencies-20261210`。
- 精确 PR head：`d2575f88c39403d6b771dbd7927e4473b5a5b6fd`；相对合并前 main `b5eee2d75d2b19d30c4b20a5446816530e1d6c4e` ahead 1 / behind 0；唯一修改文件 `.github/workflows/native-build.yml`（4 additions / 0 deletions）。
- Android debug / release 构建加入 `gradle/actions/setup-gradle@v4` 依赖缓存；未修改应用代码、依赖版本、运行时行为、签名或产物。
- 精确 head Frontend run `48483860042` SUCCESS；Native run `48483859738` SUCCESS：Android ARM64 smoke APK job `148937808799` SUCCESS（Cache Gradle dependencies、Build ARM64 APK 均 SUCCESS），Windows job `148937809287` SUCCESS，签名发布 job `148937810929` SKIPPED（workflow 条件）。
- PR #176 已 squash merge；合并 SHA：`7885bc596071815f372a8f1f16ca1829d2d42e36`。该提交只改善 CI 依赖缓存，不改变任何扫描阶段状态。

### PR #170 当前远端 CI 复核
- PR #170 head 仍为 `24c1a13037cde6f2341e017b70bd4944b32e9873`。
- Frontend run `48483141981` SUCCESS；Native run `48483141985` 最终 SUCCESS：Android ARM64 smoke 重跑 job `148940316399` SUCCESS，Windows job `148940318155` SUCCESS，签名发布 job `148940384156` SKIPPED（workflow 条件）。
- PR #170 相对当前 main `7885bc596071815f372a8f1f16ca1829d2d42e36` ahead 18 / behind 1；behind 仅包含新合入的 CI 缓存提交。PR 未合并。
- 这次 CI 成功不覆盖本地 live 门禁：Eastmoney 双 host TLS/socket reset 未发生网络恢复证据，本轮没有重跑真实行情；三源对账仍 BLOCKED，listingStatus 仍 UNKNOWN。不得使用历史集合数量替代本轮数据。

### 合并后主线验收
- 合并 SHA `7885bc596071815f372a8f1f16ca1829d2d42e36` 的 push Frontend run `48486083486` 在本记录时 QUEUED；Native run `48486083656` IN_PROGRESS。以该 SHA 的完整 job 终态为准，不沿用 PR head CI 替代合并后主线验收。

### 阶段门禁不变
- P0：默认 `1e-4 / tolerance-v1` 独立 ground truth 与误判标注仍 MISSING，正确性 UNKNOWN。
- P1：代码和 exact-head CI 已通过；三源 live reconciliation BLOCKED；listingStatus UNKNOWN；P1 整体 IN_PROGRESS。
- P2 / P3 / P4–P8 继续按依赖关系 HOLD；P9 独立未启动。不得因 CI 缓存 PR 合并而提前启动后续生产阶段。


## 2026-12-10 UTC+8：P0 真值样本准备工具双分支并行交付

### 合并后 main CI 终态
- Main SHA：`7885bc596071815f372a8f1f16ca1829d2d42e36`。
- Frontend run `48486083486`：Unit tests / production build 与 Browser E2E 均 SUCCESS。
- Native run `48486083656`：Windows installer 与 Android ARM64 smoke APK 均 SUCCESS；signed release 按未启用签名条件 SKIPPED。
- Gradle cache 步骤与 Android ARM64 APK 构建均 SUCCESS。该 CI 改善不改变扫描器阶段状态。

### P0 并行代码分支
- 分支 A：`feat/p0-ground-truth-annotation-template-20261210`，PR #177。
  - 基线：`7885bc596071815f372a8f1f16ca1829d2d42e36`。
  - 初始提交：`83704b1ee0ddcc3bb4401007e172ce4046a724b6`；首轮 CI 发现六位证券代码正则多转义，未通过。
  - 修复提交：`1a3f19caf5a56719e7f57e402d118e2e8a411e88`；新 SHA 的 Frontend Unit/build 与 Browser E2E 正在执行，待终态。
  - 新增观测数据转标注模板工具及定向测试。保留来源、证券代码、观测时间、周期、收盘价和原始指标；histogram / 2 规范化；`expectedEqual` 显式为 null，必须独立人工审核，不生成标签。
- 分支 B：`feat/p0-ground-truth-coverage-audit-20261210`，PR #178。
  - 基线：`7885bc596071815f372a8f1f16ca1829d2d42e36`；HEAD `f01720ce6de5d81e85cde2457dcef265a15bebd6`。
  - 新增标注覆盖审计工具及定向测试，按数据源与月/周/日统计已标注/未标注数量、close 和相对差值范围；不选取容差、不推断标签。
  - Frontend Unit/build SUCCESS；Browser E2E 正在执行，待终态。
- 两分支文件所有权完全分离，均为 P0 真值准备工具，不改生产容差、MACD 公式、扫描行为或阶段门禁。

### 阶段状态（不因工具交付而提前 PASS）
- P0：样本准备与覆盖审计工具进入代码验收；真实市场样本与独立人工 expectedEqual 标签仍 MISSING，`1e-4 / tolerance-v1` 正确性仍 UNKNOWN。
- P1：PR #170 代码与原 exact-head CI SUCCESS；三源 live reconciliation 仍 BLOCKED（Eastmoney 双 host TLS/socket reset）；listingStatus 来源 UNKNOWN；PR 未合并。
- P2 / P3 / P4–P8 仍按 v1.2 顺序 HOLD；P9 独立未启动。


### 增量集成结果
- PR #178 已通过 exact-head Frontend Unit/build 与 Browser E2E，已 squash merge。
- PR #178 合并 SHA：`5d1fc21b03f405024aa680a3aa61714958e530f0`。新增覆盖审计脚本及测试进入 main；该合并只增加 P0 证据工具，不改变生产容差或阶段状态。
- 合并后 main Frontend run `48487773471`：Unit/build SUCCESS，Browser E2E 仍 IN_PROGRESS（截至本记录）。
- PR #177 修复后 exact HEAD `1a3f19caf5a56719e7f57e402d118e2e8a411e88`：Unit tests / production build SUCCESS；Browser E2E `148950337442` 仍 IN_PROGRESS（截至本记录）。未提前合并。


### P0 标注模板工具集成
- PR #177 exact HEAD `1a3f19caf5a56719e7f57e402d118e2e8a411e88`：Frontend Unit/build SUCCESS；Browser E2E SUCCESS。
- 首轮失败原因（证券代码校验正则转义错误）已修复并由新 SHA 全量 CI 覆盖；未忽略失败记录。
- PR #177 已 squash merge；merge SHA：`3c6d162f3cdaa1de158174bb7b38be3d479146b6`。
- main 当前已包含 PR #178 覆盖审计和 PR #177 标注模板两项 P0 工具。P0 真值样本仍必须来自真实数据，并由独立审核者设置标签；工具合并不构成 P0 PASS。
- PR #177 合并后主线 CI 尚未取得本记录内的终态；须以 merge SHA 对应的 push run / jobs 为准。


### PR #177 合并后主线 CI 与 P1 分支基线复核
- 当前 main 最新合并 SHA：`3c6d162f3cdaa1de158174bb7b38be3d479146b6`。
- 最新 main Frontend run `48487973971`：Unit tests / production build SUCCESS；Browser E2E IN_PROGRESS（本记录时尚未终态）。
- 前一合并点 run `48487773471`：Unit/build 与 Browser E2E 均 SUCCESS。
- PR #170 仍 OPEN，head `24c1a13037cde6f2341e017b70bd4944b32e9873`；相对当前 main ahead 18 / behind 3。其 exact-head Frontend / Native CI 既有结果 SUCCESS；live 三源对账仍 BLOCKED，未因代码 CI 通过而合并。


## 2026-12-10 UTC+8：并行 P0 证据链加固与当前主线复核

### 当前主线与 CI（以本节记录时点为准）
- main HEAD：`3c6d162f3cdaa1de158174bb7b38be3d479146b6`。
- Frontend run `48487973971`：Unit tests / production build job `148951510233` SUCCESS；Browser end-to-end regression job `148951509843` SUCCESS；workflow SUCCESS。
- 该 SHA 的 CI 只证明当前主线自动化测试与构建通过，不代表 P0 / P1 专项验收完成。

### PR #170 P1 状态纠正
- PR #170 仍为 OPEN，`merged=false`，head `24c1a13037cde6f2341e017b70bd4944b32e9873`。
- 相对 main `3c6d162f3cdaa1de158174bb7b38be3d479146b6`：ahead 18 / behind 3；merge base 为 `b5eee2d75d2b19d30c4b20a5446816530e1d6c4e`。
- GitHub 返回的非空 `merge_commit_sha=91ea2faadf404c8ef16d1f64fb3a086919513ecc` 不是合并事实；PR 的 `merged=false` / `merged_at=null` 才是状态依据。当前 main 的 `src/App.tsx` 尚未接入 `reconcileOfficialAndEastmoney`，也没有 PR #170 新增的 `official-universe-reconciliation.ts`；该实现仍仅存在于 PR 分支。
- PR #170 旧 exact-head Frontend / Native CI 曾 SUCCESS，但不覆盖 main 新 SHA；Eastmoney primary 与 delay mirror 的 TLS/socket reset 未出现网络恢复证据，live 三源对账继续 BLOCKED。不得重跑、不得以历史数据替代。

### P0 两条互不重叠分支并行交付
- 分支 A / PR #179：`fix/p0-tolerance-evaluator-provenance-20261210`，当前 head `c8bd7a17c461a23b014554921f85ad23159ae25d`。
  - 仅修改 `scripts/etf-screener/evaluate-tolerance-ground-truth.mjs` 与对应测试。
  - 评估器改为 fail-closed：拒绝缺失/非法来源、证券代码、ISO 时间、原始指标元数据、非独立布尔标签；校验规范化 DIF-DEA 值与保留原始指标值一致；拒绝重复容差候选；不再静默丢弃坏样本后计算混淆矩阵。
  - 不改生产 EPS、MACD 公式或默认 tolerance，不自动生成标签。
  - Frontend run `48491625353`：Unit/build 与 Browser E2E 均 IN_PROGRESS（记录时点）；待精确 head 终态。

- 分支 B / PR #180：`test/p0-tolerance-ground-truth-pipeline-20261210`，当前 head `78848aa60a7d695e5e37fee97a069007a03f9aa1`。
  - 仅新增 `scripts/etf-screener/tolerance-ground-truth-pipeline.test.mjs`。
  - 覆盖观测数据 → 未标注模板 → 显式审核 fixture → 覆盖审计 → FP/FN 评估；验证原始 histogram 保留且除以 2、工具本身不赋标签。
  - 这是工具链 fixture 集成测试，不是真实行情样本，也不构成容差正确性证据。
  - Frontend run `48491631607`：Unit/build 与 Browser E2E 均 IN_PROGRESS（记录时点）；待精确 head 终态。

### 阶段门禁
- P0：IN_PROGRESS。评估器证据校验与工具链回归正在并行 CI；真实市场样本与独立人工标签仍 MISSING；`1e-4 / tolerance-v1` 正确性 UNKNOWN。
- P1：IN_PROGRESS / BLOCKED。PR #170 代码仍未合并；三源 live reconciliation BLOCKED；`listingStatus` 可靠来源 UNKNOWN。
- P2 / P3 / P4–P8：继续 HOLD，不越级开发生产功能。
- P9：NOT_STARTED。


## 2026-12-10 UTC+8：P0 证据工具两批集成与第三分支验收

### 已完成集成
- PR #180（工具链端到端 fixture）已 squash merge，merge SHA `51c0d5a539789266f82d6aab8cb44daeff19f476`。
  - exact-head run `48491631607`：Unit/build SUCCESS；Browser E2E SUCCESS。
  - 新增测试仅验证现有样本模板、人工审核边界、覆盖审计和 FP/FN evaluator 的组合契约，不产生真实标签。
- PR #179（评估器 fail-closed / provenance）已 squash merge，merge SHA `274a17087e7835dfea1cf7ab542d7d661288f3af`。
  - exact-head run `48491625353`：Unit/build SUCCESS；Browser E2E SUCCESS。
  - 评估器现在要求样本来源、六位证券代码、观测时间、原始指标类型和值、独立布尔标签；规范化差值必须与原始证据一致；无效样本不再被静默排除；重复候选容差拒绝。
  - 不改生产容差、MACD 公式或 EPS 参数。

### 第三条独立分支（文件所有权不重叠）
- PR #181：`fix/p0-tolerance-coverage-provenance-20261210`，head `fe43704f5c51aca260bec320ada836b7a4fe6b70`。
- 仅修改覆盖审计脚本及其测试；与 PR #179 的 evaluator 文件、PR #180 的新增 pipeline 测试均不重叠。
- 覆盖审计要求与 evaluator 相同的原始证据字段，验证差值规范化一致性，拒绝无效 / 重复样本，并输出 evidenceVerifiedCount。
- exact-head run `48491955969`：Unit/build SUCCESS；Browser E2E IN_PROGRESS（记录时点）。
- 该分支相对最新 main 有 4 个独有提交 / 2 个主线提交；改动文件无重叠，PR 当前 mergeable=true。待 Browser E2E 终态后小批量集成。

### 合并后主线自动验收
- PR #180 merge SHA `51c0d5a539789266f82d6aab8cb44daeff19f476`：push run `48492026335`，Unit/build SUCCESS，Browser E2E IN_PROGRESS。
- PR #179 merge SHA `274a17087e7835dfea1cf7ab542d7d661288f3af`（当前 main HEAD）：push run `48492065900`，Unit/build SUCCESS，Browser E2E IN_PROGRESS。
- 不把 PR exact-head 绿灯替代 merge SHA 的主线验收；待两个主线 Browser E2E 终态。

### 阶段门禁
- P0：IN_PROGRESS。工具链证据校验已加强，但真实市场样本及独立人工标签仍 MISSING；`1e-4 / tolerance-v1` 正确性 UNKNOWN。
- P1：IN_PROGRESS / BLOCKED。PR #170 仍 OPEN，ahead 18 / behind 3；Eastmoney 双 host live 阻断未变化。
- P2 / P3 / P4–P8：HOLD；P9：NOT_STARTED。


## 2026-12-10 UTC+8：P0 三分支集成终态复核

### 三个并行 PR 均已合并
- PR #180 → merge SHA `51c0d5a539789266f82d6aab8cb44daeff19f476`；exact-head Frontend run `48491631607` 的 Unit/build、Browser E2E 均 SUCCESS；该 merge SHA 的 main push run `48492026335` 两个 job 均 SUCCESS。
- PR #179 → merge SHA `274a17087e7835dfea1cf7ab542d7d661288f3af`；exact-head Frontend run `48491625353` 的 Unit/build、Browser E2E 均 SUCCESS；该 merge SHA 的 main push run `48492065900` 两个 job 均 SUCCESS。
- PR #181 → merge SHA `8ee9a2d4945b5e2c46c1d04e27fd0cc7e9f6a0b6`；exact-head Frontend run `48491955969` 的 Unit/build、Browser E2E 均 SUCCESS。
- 三个分支文件所有权不重叠：PR #179 只改 evaluator，PR #180 只新增 pipeline 测试，PR #181 只改 coverage audit 及测试。合并顺序为 #180 → #179 → #181。
- 最新 main HEAD：`8ee9a2d4945b5e2c46c1d04e27fd0cc7e9f6a0b6`。其合并后 push run `48492378238` 已创建，记录时点 QUEUED；不得沿用之前 merge SHA 的绿灯替代最新 main 验收。

### 当前 P0 交付边界
- 现在样本模板、覆盖审计、评估器与端到端 fixture 形成一条可执行、证据校验一致的工具链。
- 工具链拒绝无来源 / 无证券代码 / 无观测时间 / 无原始指标证据 / 差值与原始值不一致的样本；评估器还要求独立布尔标签，coverage audit 允许 null 标签以统计未标注覆盖。
- 所有新增代码仍是 P0 证据准备 / 验证工具，不是生产容差参数变更，不是实际市场 ground truth。
- P0 仍 IN_PROGRESS：真实市场样本 MISSING；独立人工 expectedEqual 标签 MISSING；默认 `1e-4 / tolerance-v1` 正确性 UNKNOWN。不得仅凭新工具和绿色 CI 将 P0 改为 PASS。

### 其他阶段
- P1：PR #170 仍 OPEN，head `24c1a13037cde6f2341e017b70bd4944b32e9873`，相对 main 仍需重新 compare；Eastmoney 双 host TLS/socket reset 未出现网络恢复证据，live reconciliation BLOCKED；`listingStatus` UNKNOWN。
- P2 / P3 / P4–P8：HOLD；P9：NOT_STARTED。


### 最新复核补充（2026-12-10 UTC+8）
- main 当前 HEAD 仍为 `8ee9a2d4945b5e2c46c1d04e27fd0cc7e9f6a0b6`。
- 合并后最新 main Frontend run `48492378238`：Unit tests / production build SUCCESS；Browser end-to-end regression IN_PROGRESS（最后轮询时）；因此最新 main workflow 尚未终态。
- PR #170 当前仍 OPEN / merged=false，head `24c1a13037cde6f2341e017b70bd4944b32e9873`；相对最新 main ahead 18 / behind 6，merge base 仍为 `b5eee2d75d2b19d30c4b20a5446816530e1d6c4e`。旧的 ahead 18 / behind 3 已过期。
- P1 live 不重跑：Eastmoney 双 host 无网络恢复证据；待网络恢复后先将 PR #170 分支同步最新 main、以新 SHA 通过 exact-head CI，再执行一次 live reconciliation。


## 2026-12-10 UTC+8：P0 真实样本采集器分支

- PR #182：`feat/p0-tolerance-observation-capture-20261210`，head `4a35561e121ca33368330b6bf0521f6389c9cb22`，base main `8ee9a2d4945b5e2c46c1d04e27fd0cc7e9f6a0b6`。
- 新增 `src/etf-screener/tolerance-ground-truth-capture.live.test.ts`：
  - 复用现有 `scripts/etf-screener/fetch-history.mjs`，不重复实现行情接口或分页；
  - 使用现有周/月聚合与 `src/macd.ts`；
  - 对 5 只 ETF × 日/周/月，在现有候选容差边界两侧选取最近真实观测，去重后写出本地未标注 JSON；
  - 原始 histogram 保留，后续模板工具统一除以 2；
  - 不生成 expectedEqual，不改变生产容差或 MACD。
- 默认 CI 不访问网络；纯边界样本选择单测始终执行。仅设置 `ETF_TOLERANCE_CAPTURE=1` 才会重抓真实行情。
- exact-head Frontend run `48492957636`：Unit/build SUCCESS，Browser E2E IN_PROGRESS；Native run `48492957629`：Windows / Android smoke IN_PROGRESS，signed release SKIPPED。待终态后集成。
- 该采集器只生成候选边界样本，标签仍需独立审核；不能把采样阈值当作 expectedEqual。

### 最新主线
- main HEAD `8ee9a2d4945b5e2c46c1d04e27fd0cc7e9f6a0b6` 的 Frontend push run `48492378238`：Unit/build SUCCESS，Browser E2E SUCCESS；最新 main 自动验收已终态成功。
- PR #170 仍 OPEN / merged=false；相对当前 main ahead 18 / behind 6。Eastmoney 双 host live 仍 BLOCKED，不重试。


## 2026-12-10 PR #182 合并、P0 真实观测采集与 P1 分支重基线

### 主线合并后 CI
- PR #182（P0 容差边界真实观测采集器）已 squash 合并；merge SHA / main 基线：`7f72acdd4a7d57bde952fe0468f85790185df5b1`。
- 合并后 Frontend push run `48520305093`：Unit tests / production build SUCCESS；Browser end-to-end regression SUCCESS。
- 合并后 Native push run `48520304831`：Windows desktop installer SUCCESS；Android ARM64 ephemeral-signed smoke APK SUCCESS；Android signed release SKIPPED（按 workflow 条件设计）。
- 上述结果仅证明该 main SHA 的适用 CI 通过，不构成 P0 容差正确性验收。

### P0 真实行情观测采集（本地执行证据，产物未入库）
- 用户在 worktree `D:\\fund-boll-ledger-p0-capture`、HEAD `7f72acdd4a7d57bde952fe0468f85790185df5b1` 执行真实采集：capture 测试 exit 0（2 passed），annotation template 生成 exit 0，coverage audit exit 0。
- 来源为 Eastmoney `push2his`，5 只 ETF：510300、159915、512880、510050、513100；均为 `fqt=0` 不复权，各取得 2,000 根日线，区间为 2018-09 至 2026-12-10。
- 共形成 84 条去重观测：daily 40、weekly 36、monthly 8。日线、周线四个候选容差的 within / outside 均为 5/5；月线 within 覆盖分别为 0/5、0/5、2/5、2/5，outside 均为 5/5。月线稀疏是当前样本覆盖限制，不补造、不外推。
- observations SHA-256：`8eb9fb5b4731047764be2114d86d46bb9bcc7b24890076448273f87d426cf146`；annotation template SHA-256：`fbc6214287a20e0ec04fb2548fa063c062216818789e36b0b7c00758f83939b9`。
- 84/84 样本均通过原始证据一致性审计（`evidenceVerifiedCount=84`）；template 的 `expectedEqual` 84/84 均为 null，observations 不包含标签字段。当前没有独立人工标签，故候选容差（包括 1e-4）的误报 / 漏报表现仍 UNKNOWN；P0 保持 IN_PROGRESS，不得据此调整默认容差或标记 PASS。
- 两个 JSON 位于本地 gitignored 的 `dist-etf-screener`，未提交仓库。该证据记录不意味着产物已进入版本控制。

### P1 官方名单 / Eastmoney 对账
- PR #170 仍 OPEN；分支 `feat/p1-official-eastmoney-reconciliation-20261209`，最新 HEAD `5022df6406cba5d88fb9465c6334ca8802597510`，base SHA `7f72acdd4a7d57bde952fe0468f85790185df5b1`。
- 该分支已合并最新 main，无冲突；compare 为 ahead 19 / behind 0；工作区 clean（由用户本地执行结果提供）。
- PR #170 准确 HEAD 的 Frontend run `48522302095` 与 Native run `48522302133` 均 SUCCESS。
- Eastmoney `push2` / `push2delay` 列表源仍无 TLS 恢复证据；本轮未执行 live、未重复探测已知失败端点。因此 P1 保持 BLOCKED / IN_PROGRESS，不能以 CI 通过替代三源 live 对账。
- P0、P1 仍按独立证据门槛管理；P2 及后续阶段不得越过手册依赖顺序提前集成。


## 2026-12-10 执行范围纠偏：P0 不要求人工标签或第三方审核

本节依据 v1.2 手册 §3.3 的容差验收要求，纠正此前台账中误加的人工标签门槛；本节优先于此前历史记录中关于“独立 ground truth 标签 / 人工审核 / expectedEqual”的表述。

- P0 的正式要求是：使用真实 ETF 样本，对不同价格量级、日/周/月周期、DIF 接近零、DIF 接近 DEA、柱体接近零及柱体连续变化进行容差敏感性验证；必要时在 P0 结束前修订默认值并升级 tolerance version。
- v1.2 手册没有要求第三方审核者、人工 expectedEqual 标签、标签分布或混淆矩阵。这些不是产品需求，也不是 P0 完成门槛；不得继续要求用户或本地执行者补做。
- 已采集的真实行情数据：5 只 ETF × 每只 2,000 根日线，2018-09 至 2026-12-10；形成 84 条边界观测（daily 40 / weekly 36 / monthly 8）。这证明采集器和边界样本采集已执行，不等于完整敏感性分析已完成。
- 当前待办仅为对已有真实行情序列进行数值敏感性分析，重点检查不同价格量级与周期的误差尺度、候选容差附近的判定变化、柱体 H/2 规范化和连续变化条件；月线样本覆盖不足必须明确报告，不得补造数据。
- 1e-4 / tolerance-v1 在完成上述数值分析前仍为 UNKNOWN；不得仅凭 84 条边界观测自动选定或调整默认值。
- 已合并的模板、覆盖审计和标签评估工具属于历史代码现状，不得据此新增审核工作流或要求用户执行人工标注。是否清理这些既有开发工具不在本次授权内，未经用户明确批准不得删除或扩展。

### 当前阶段状态（覆盖此前相冲突的标签门槛表述）

- P0：IN_PROGRESS。真实行情采集已完成；数值敏感性分析待完成；人工标签 / 第三方审核不适用。
- P1：PR #170 代码与 exact-head Frontend / Native CI 已通过；官方交易所名单与 Eastmoney 的 live 对账仍待一次实际执行结果。此项是专项数据验收，不是新增产品功能。
- P2 及后续阶段：继续遵守 v1.2 阶段依赖，不越级集成。


## 2026-12-10 后续执行结果：P0 数值敏感性与 P1 live 对账

### P0：真实行情数值敏感性分析完成（子任务 PASS；阶段仍 IN_PROGRESS）

- Worktree：`D:\\fund-boll-ledger-p0-capture`；HEAD `7f72acdd4a7d57bde952fe0468f85790185df5b1`；porcelain=0；分析临时脚本已删除，未提交任何本地文件。
- 复用已有 `aggregateWeekly` / `aggregateMonthly` 与 `calculateMacdHistoryFromConfirmedSeries`；不重抓行情、不另写 MACD。
- 原始数据：Eastmoney `push2his`、`fqt=0`；5 只 ETF × 每只 2,000 根日线，覆盖 2018-09 至 2026-12-10；15 个证券 / 周期组合。
- 规范化一致性：15 组 `histogram / 2 == DIF - DEA` 违规数均为 0，判定阈值为 `max(1e-12, |spread|·1e-10)`。
- `abs(DIF - DEA) / close` 的 p50（日 / 周 / 月）：
  - 510300：0.00232 / 0.00470 / 0.01309
  - 159915：0.00368 / 0.00820 / 0.02800
  - 512880：0.00367 / 0.00746 / 0.01318
  - 510050：0.00221 / 0.00409 / 0.01327
  - 513100：0.00269 / 0.00692 / 0.06326
- 按价格量级分桶后，日线 p50 约为 0.002–0.004；归一化结果未显示价格量级导致的系统性偏移。510300 日线仅 50 / 1,965（2.5%）落在 ratio ≤ 1e-4。
- 四档容差敏感性（510300 日线示例）：5e-5 / 1e-4 / 2e-4 / 5e-4 对应 cross up/down 为 63/62、57/54、42/41、10/16；DIF 近零计数为 9、13、26、56；spread 近零计数为 32、50、85、223；band50 为 16、37、70、239。容差增大时交叉事件减少，近零分类增加。
- 带符号 histogram/2 翻转次数与容差无关（5 只日线分别为 158、134、128、161、149）；绝对长度跨阈变化次数随容差变化（510300 日线由 5e-5 下的 927/934 降至 5e-4 下的 547/529），两类变化未混算。
- 月线每组 65 根可计算历史，但阈值附近样本稀疏：513100 / 159915 / 512880 在四档容差下 band50 均为 0；不插值、不外推。月线敏感性明确标记欠采样。
- 分析产物不入库：`C:\\Users\\Jerry\\.claude\\jobs\\e17c4833\\tmp\\p0-sensitivity.json`；SHA-256 `b2fd14ed90a174a986420f968249337628ab580c5c626af2feab661115d91d34`。
- 裁定：P0 数值敏感性分析子任务 PASS；`1e-4 / tolerance-v1` 仍保留为当前候选，不以本次分析宣称其为最优，也不擅自修改默认值。P0 阶段保持 IN_PROGRESS，绝不以人工标签 / 第三方审核作为门槛。

### P1：官方名单 / Eastmoney live 对账实跑失败

- 分支：`feat/p1-official-eastmoney-reconciliation-20261209`；准确 HEAD `5022df6406cba5d88fb9465c6334ca8802597510`；相对 main `7f72acdd4a7d57bde952fe0468f85790185df5b1` ahead 19 / behind 0。
- 准确 HEAD 的 Frontend run `48522302095` 和 Native run `48522302133` 均 SUCCESS（Unit / build、Browser E2E、Windows installer、Android ARM64 smoke；signed release 按 workflow 条件 SKIPPED）。
- 本地 live test 实际 exit 1（不是 tee 管道 exit 0）：SSE / SZSE 官方快照步骤先完成；Eastmoney 主 host `push2.eastmoney.com` 请求失败，切换 `push2delay.eastmoney.com` 后仍失败，最终抛出 `EastmoneyHostUnavailableError`。无 Eastmoney 快照，因此没有三源差异报告。
- 失败日志：`C:\\Users\\Jerry\\.claude\\jobs\\e17c4833\\tmp\\p1-live-5022df64.log`。失败发生在取数阶段；生产扫描池未写入、`listingStatus` 未变更。该 live 测试不重跑，不以旧快照代替。
- 裁定：P1 live reconciliation BLOCKED；代码和 exact-head CI 通过不等于 P1 阶段 PASS。P2 及后续阶段继续 HOLD。

### 本轮 P0 迁移缺陷修复 PR

- PR #185：`https://github.com/just2512/fund-boll-ledger/pull/185`；分支 `fix/p0-reject-invalid-legacy-tolerance-20261210`；head `06c0f3a75fb9536fc35775fd1a311929bdc78829`；已 squash 合并，merge SHA `869fae56bd5f611e77112ecb220b6b2dc4331cd8`。
- 修改仅限 `src/etf-screener/migration.ts` 与 `src/etf-screener/migration.test.ts`：旧版 FilterConfig 迁移拒绝缺失 / 空白 / 非字符串 tolerance version，以及负数 / NaN / Infinity 容差；不改默认 EPS、MACD、筛选行为或存储结构。
- PR #187：`https://github.com/just2512/fund-boll-ledger/pull/187`；分支 `fix/p0-etf-snapshot-unadjusted-only-20261210`；head `74c94e3ede99d5d4f6f70404599b76639c3ca506`；已 squash 合并，merge SHA `8be447f79628a54dfc22fa5e33b5b33e991752a2`。
- 修改仅限 `src/etf-screener/types.ts` 与 `src/etf-screener/scan-engine.ts`：ETF 快照的 adjustment 类型及生成器固定为 `none`，不允许调用方把 ETF 快照标记为 qfq；通用 SecurityScanRow 的股票复权类型未改。
- 两个 PR 的 exact-head Frontend（Unit/build、Browser E2E）及 Native（Windows installer、Android ARM64 smoke）均 SUCCESS；signed release 按 workflow 条件 SKIPPED。
- 最新 main `8be447f79628a54dfc22fa5e33b5b33e991752a2` 的合并后 push CI：Frontend run `48537839485` SUCCESS；Native run `48537839447` SUCCESS（Windows installer、Android ARM64 smoke SUCCESS；signed release SKIPPED）。
- P0 阶段 PASS 仅表示 ETF P0 数据契约与条件模型范围完成；不表示 P1 证券池、P2-P8 或股票数据源 / 股票复权已完成。


## 2026-12-10 主线集成后阶段裁定（main `8be447f79628a54dfc22fa5e33b5b33e991752a2`）

### P0：PASS

- 手册 §13.1 的 P0 范围是 ETF MACD 数据契约与条件模型；v1.2 的 assetType 预留、策略适用性 / N/A / UNKNOWN 结果、股票复权未验证前禁止执行的门禁均已有实现和专项测试（`strategy-results.test.ts`、`strategy-readiness.test.ts`、`strategy-pipeline.test.ts`）。
- 既有 MACD 公式、EMA seed、H/2 规范化、比较 / cross / lag / 连续变化、三值求值、minBars、historyTail、配置迁移及账本隔离测试继续保留；迁移损坏配置保护由 PR #185 补强。
- ETF 历史序列与快照 adjustment 固定为 `none`；PR #187 收紧类型与快照生成器。
- 真实行情敏感性分析已完成，15 组 histogram/2 一致性违规数为 0；四档候选容差变化、符号 / 绝对长度变化和月线欠采样均已如实记录。未证明 `1e-4` 不适用，因此不改默认值、不宣称最优。
- P0 真实敏感性分析记录见本台账前文；该本地分析文件不入库。此 PASS 不依赖人工标签、第三方审核或混淆矩阵。
- PR #185、#187 已合并；main SHA `8be447f79628a54dfc22fa5e33b5b33e991752a2` 的 Frontend / Browser E2E / Windows installer / Android ARM64 smoke 全部 SUCCESS，Android signed release 按 workflow 条件 SKIPPED。
- 股票 none/qfq/hfq 的真实数据研究仍为 UNKNOWN，但手册 H 节明确把股票池与股票复权研究放在 ETF P0-P4 完成之后；当前只保留“证据未验证不得执行股票策略”的门禁，不把股票真实样本错误提升为 ETF P0 的阻塞项。

### P1：BLOCKED

- PR #170 代码 HEAD `5022df6406cba5d88fb9465c6334ca8802597510` 的 Frontend / Native CI 均 SUCCESS；本地 live 对账实际 exit 1，Eastmoney `push2` 与 `push2delay` 均不可用，未生成三源差异报告，生产扫描池未变。
- PR #185 / #187 合并后，PR #170 仍以 `7f72acdd4a7d57bde952fe0468f85790185df5b1` 为 base；相对最新 main ahead 19 / behind 2，GitHub 报告 mergeable=false。其 11 个变更文件与本次 P0 两个修复文件无重叠；但必须先同步最新 main，再由同步后 SHA 触发 CI。
- 不重复请求已失败的 Eastmoney host，不以 CI 通过替代 live 报告。既有 live 失败证据对应旧 HEAD；同步 main 后若 live 测试依赖文件未改变，可引用旧失败证据，不盲目重跑相同失败端点。
- P2 及后续阶段继续 HOLD，直至 P1 完成。


## 2026-12-10：PR #170 / PR #127 最新 SHA 复核与 P2 E2E 修复

### P1：PR #170 exact-head CI PASS；live 对账仍 BLOCKED

- 分支：`feat/p1-official-eastmoney-reconciliation-20261209`；HEAD：`044f5d6dd93cb850f027b42049fcfae96abe312d`；base：main `8be447f79628a54dfc22fa5e33b5b33e991752a2`；compare：20 ahead / 0 behind。
- 原有 11 个 P1 文件仍是 PR 的全部差异文件；PR 同步 main 时只带入 P0 migration / scan-engine / types 文件，没有改变 P1 文件所有权。
- exact-head Frontend run `48540770784`：Unit/build SUCCESS、Browser E2E SUCCESS。
- exact-head Native run `48540770775`：Windows installer SUCCESS、Android ARM64 smoke SUCCESS；signed release 按 workflow 条件 SKIPPED。
- P1 的三源 live 对账仍引用此前准确执行失败证据：SSE / SZSE 已取得快照；Eastmoney primary / delay mirror 均失败，未生成差异报告；扫描池未写入，listingStatus 未改变。本轮未重复请求已知失败端点。
- 裁定：PR #170 代码和 exact-head CI PASS；P1 阶段仍 BLOCKED，不能以 CI 代替 live 对账。

### P2：PR #127 跨 reload 缓存 E2E 预验收

- 分支：`test/p2-etf-manual-scan-cache-integration-20261208`；main 基线：`8be447f79628a54dfc22fa5e33b5b33e991752a2`。
- 首轮同步提交：`737b9aea7386b8f40f40511654a829712092b894`。compare main：0 behind；仅新增 `e2e/scanner-cache-integration.spec.ts`。
- 首轮 run `48547036915`：Unit/build SUCCESS；Browser E2E 63 passed / 1 failed。唯一失败是新增 E2E 使用了当前 ScannerPage 已不存在的“月线宽松 60 预设”按钮及 minBars 输入框选择器；不是生产扫描 / 缓存代码失败。
- 修复仅作用于该 E2E 文件：复用现有页面交互，启用月线并选择已有 `dif-positive` 条件；reload 后验证该条件持久化。没有修改生产代码、缓存实现、请求次数断言或数据契约。
- 修复提交：`3561b10af4fc4d74524f45ba0f150e74da527277`；PR #127 exact-head compare：5 ahead / 0 behind；changed files 仍只有 `e2e/scanner-cache-integration.spec.ts`。
- exact-head Frontend run `48548229907`：Unit/build SUCCESS、Browser E2E SUCCESS。
- 裁定：P2 跨 reload 缓存集成测试已通过准确 SHA 的 CI；这只是 P2 预验收，不是 P2 阶段 PASS。P2 仍 HOLD，等待 P1 阶段门槛；不提前推进 P3 / P4。


---

## 2026-12-10 P1 证据恢复与官方池生产接入进展

### 三源历史差异证据恢复（不等同于当日重新抓取）

- 本地离线审计找到原始产物 `official-universe-report.txt`（8,266 B / 409 行），JSON 中的 `fetchedAt=2026-12-08T04:36:34.502Z`。它是 2026-12-08 同一时点的三源对账输出，不是估算或拼接。
- SSE：官方 941 / Eastmoney 796 / common 772 / officialOnly 169 / EastmoneyOnly 24 / duplicates 0。
- SZSE：官方 781 / Eastmoney 634 / common 634 / officialOnly 147 / EastmoneyOnly 0 / duplicates 0。
- Eastmoney：1,430 行 / 1,430 unique。
- 24 个 Eastmoney-only 均为 511xxx、SSE `subClass=05` 货币 ETF，符合现有默认排除规则。
- 316 个 official-only：SSE `subClass=33` 127、`02` 22、`37` 4、`06` 8、`32` 8；SZSE `股票基金` 80、`其它基金` 48、`债券基金` 19。分类汇总为 unknown 127 / bond 53 / commodity 8 / stock 80 / other 48。
- 316 条 listingDate 均存在；listingStatus 仍全部 UNKNOWN。没有根据名单成员资格推断 active / delisted。
- 316 个旧差异代码与 2026-12-10 官方快照全部匹配；该快照仅补充名称、分类、上市日期。此为“2026-12-08 差异代码 + 2026-12-10 官方元数据”的跨时点 join，不得称为 2026-12-10 同时点三源差异。
- 结论：316 条是 Eastmoney clist `b:MK0021,b:MK0022` 口径之外的官方类别，不构成 parser / 分类映射 / 默认过滤缺陷。不重复访问此前失败的 Eastmoney clist 主机，不改货币 ETF 默认排除语义。

### 生产扫描池接入（PR #190，进行中）

- PR：https://github.com/just2512/fund-boll-ledger/pull/190
- Branch：`feat/p1-official-universe-production-pool-20261210`
- Base：`main` `8be447f79628a54dfc22fa5e33b5b33e991752a2`
- 最新 HEAD：`1f37f51bd48e0f08d0259de6189a3802bb246bf2`（6 commits ahead / 0 behind）。
- 生产手动 ETF 扫描证券池改为现有 SSE / SZSE 官方列表；Eastmoney 保持为既有报价与不复权日线 Provider，不新增数据源、host fallback、定时任务或持久化。
- 货币 ETF 默认排除；仅通过显式 API 参数 `includeCurrencyEtfs: true` 纳入，不增加 UI 开关。证券状态仍 UNKNOWN；基准元数据保持 pending；分类字段、上市日期及源请求证据随扫描行保留。
- 变更文件：`manual-scan.ts`、`manual-scan.test.ts`、`official-scan-universe.ts`、`official-scan-universe.test.ts`、`scan-engine.ts`、`scan-engine.test.ts`、`types.ts`、`presets.ts`、`e2e/scanner-manual-refresh.spec.ts`。
- 最新 SHA `1f37f51bd48e0f08d0259de6189a3802bb246bf2`：Unit tests + TypeScript + production build PASS；Browser E2E PASS（63/63）；Windows desktop installer PASS；Android ARM64 smoke APK PASS；Android upgrade-compatible signed release SKIPPED（按 workflow 条件，不计 PASS）。Frontend run `48573116161` SUCCESS；Native run `48573116065` SUCCESS。
- 真实 Tauri 运行时尚未抽样验证 official-only 代码的 Eastmoney quote / daily-history 覆盖；因此 P1 仍 IN_PROGRESS，PR 不合并，P2 保持 HOLD。

### P1 未完成门槛（只保留实际缺口）

1. PR #190 当前 HEAD 的 Frontend + Windows + Android ARM64 smoke exact-head CI 均已 PASS；不再有远端构建门禁未完成项。
2. 真实 Tauri runtime 对 316 官方独有记录的类别分层样本执行现有 Eastmoney quote + unadjusted daily-history 请求；逐只保留成功/失败结果，不切换 Provider、不增添 fallback、不从失败推断退市。样本通过不等于 316 全量覆盖。
3. 将本台账记录的 GitHub CI 结果更新到最终 exact-head SHA 后，再评估 P1 是否满足合并门槛。

不得再把“缺少完整 Eastmoney 历史差异文件”作为 blocker；不得把 2026-12-08 历史 diff 描述成 2026-12-10 新鲜 live diff。


- E2E 修正说明（HEAD `1f37f51bd48e0f08d0259de6189a3802bb246bf2`）：`scanner-manual-refresh.spec.ts` 原有 3 项仍 mock Eastmoney `clist`，与官方名单生产池切换后的请求链不符；现改为 mock SSE JSONP + SZSE 官方分页响应。新 HEAD Browser E2E 63/63 PASS，覆盖空配置、官方池手动刷新、单只失败隔离、取消、失败后保留旧快照。

- Native exact-head 终态补充：Android ARM64 ephemeral-signed smoke APK（非升级兼容发布包）PASS；Windows installer PASS；Android upgrade-compatible signed release 仍按 workflow 条件 SKIPPED，不计 PASS。至此 `1f37f51bd48e0f08d0259de6189a3802bb246bf2` 的远端 Frontend、Windows、Android smoke 验收全部终态 PASS。


---

## 2026-12-11 P1 全样本原生运行记录与并行推进

### PR #190 原生构建与全量扫描（用户本地执行，HEAD `2cd1502c52393de520e7fe7b3edc898d33d893c5`）

- Worktree：`D:\\fund-boll-ledger-p1-2cd1502`；detached HEAD 与起始工作区均核验 clean。
- `npm ci`、`npm run verify:upgrade-contract`、`npm run test`、`npm run desktop:build` 均 exit 0；单测 568 passed / 10 skipped / 0 failed。
- Windows EXE：`src-tauri/target/release/fund-boll-ledger.exe`，16,899,584 bytes，构建时间 2026-12-11 14:21:05（UTC+8）；NSIS 安装包构建成功。
- 本次完整扫描官方池 1,719 只：成功 618、失败 1,101、成功率 35.95%；缓存命中 72、未命中 655、缓存异常 0。该成功率不能被表述为全市场行情验收 PASS。
- 定向样本：510900 FAIL（本轮 quote 请求传输失败，上一轮曾取得 2,499 根历史）；511010、518600、551500、511360、158000 FAIL；158042 OK（50 根）；159110 OK（292 根）。本轮 8 样本为 2/8 成功。历史不足仍按实际 barCount / 周期呈现，不作网络错误或上市状态推断。
- 8 个样本的 `instrumentStatus` 全部保持 UNKNOWN。
- 临时诊断使用相同 reqwest 0.12.28、IPv4 resolve、12s connect timeout：请求错误链包含 TLS peer closed / unexpected-eof；DNS 解析正常，TCP 已建立，错误不在响应体读取或解码阶段。同 IP curl 与数分钟后的同配置 reqwest 请求恢复 HTTP 200。该证据支持“对端间歇关闭连接”，但不能据此把 1,101 次失败全部归因于单一根因，也不能替代后续稳定性验收。
- 临时诊断 bin 已删除；图标生成产生的文件已 restore；工作区最终 clean；该轮未对生产代码作变更。

### 准确 SHA 的 GitHub Actions

- 原 HEAD `2cd1502c52393de520e7fe7b3edc898d33d893c5`：Frontend run `48723614018` SUCCESS；Native run `48723613998` SUCCESS（Windows installer、Android ARM64 smoke）；Android upgrade-compatible signed release 按条件 SKIPPED，不计 PASS。
- 该状态只证明 2cd1502 的自动构建和测试通过，不证明 1,719 只行情均可用。

### P1 取消资源清理的代码复核与修复

- 对 PR #190 的现有生产调用链复核发现：`requestFetch()` 为 Tauri 原生 Eastmoney 请求在共享 `AbortSignal` 上注册一次性监听器，但请求正常完成或传输失败后未主动移除该监听器。全池任务复用同一 signal，已完成的请求监听器会保留到整轮 signal 结束；随后取消可能对已经结束的 requestId 发出过期 cancel。
- 此缺陷属于既有 P1 原生取消 / 资源清理范围，不增加产品能力，不修改请求端点、重试次数、并发参数、数据源或扫描规则。
- 已在 PR #190 同一文件所有权内修复：保存 abort handler 引用，在 native request race 的 `finally` 中调用 `removeEventListener`；新增回归测试：请求成功后再 abort，不应再发出 `eastmoney_ipv4_cancel`。
- 修复 HEAD：`09871e98f574223f57975af01854fbc076094ae4`；仅改 `src/etf-screener/eastmoney-request.ts` 与 `src/etf-screener/eastmoney-request.test.ts`。该准确 SHA 的 Frontend run `48735958400` 已排队；Native run `48735958398` 执行中，未取得终态时不得标 PASS。
- 该监听器修复解决资源生命周期缺陷，不宣称解决 Eastmoney TLS unexpected-eof。

### P1 当前阶段裁定

- 官方 SSE/SZSE 池接入及 1,719 条池边界：代码与既有多轮运行证据 PASS。
- IPv4 原生请求接入、URL 主机与端口限制、取消 token 清理、空池错误隔离：原 HEAD 自动 CI PASS；新的 JS AbortSignal 监听器清理补丁等待准确 SHA CI。
- Tauri 全样本行情：IN_PROGRESS / BLOCKED。当前 1,719 只只有 618 只本轮成功；8 个定向样本 2/8 成功且跨轮次翻转。没有充分证据证明全样本行情支持稳定。
- 不因外部 TLS 失败而新增 provider、host fallback、并发参数、自动调度或额外重试策略；这些均不属于本轮授权范围。
- P2 继续 HOLD，直到 P1 阶段完整验收通过。P2 PR #127 仅做主线同步和已有 E2E 预验收，不提前集成或宣布阶段 PASS。

### P2 并行预验收分支同步

- PR #127 分支 `test/p2-etf-manual-scan-cache-integration-20261208` 原 HEAD `3561b10af4fc4d74524f45ba0f150e74da527277` 相对最新 main `9d4b93f65141b361a8dbb1d7e4a97e0072da163f` 落后 1 个提交。
- 已通过双父提交把最新 main 作为第一父提交同步进 P2 分支，保留原 P2 E2E 提交作为第二父提交；新 HEAD `b07e9c6e66cca3cfd3e69e14f68ea983f24b2d0f`。
- compare main：6 ahead / 0 behind；唯一文件差异仍为 `e2e/scanner-cache-integration.spec.ts`，没有生产代码变更。
- 该分支保持 OPEN / HOLD。准确 HEAD 的 Frontend CI 尚未观察到 run，不得把同步操作写成 E2E PASS；待 Actions 产生终态后补录。


### 2026-12-11 P2 预验收 CI 终态补充

- PR #127 同步后的 HEAD `b07e9c6e66cca3cfd3e69e14f68ea983f24b2d0f`，相对 main `9d4b93f65141b361a8dbb1d7e4a97e0072da163f` 为 6 ahead / 0 behind，唯一文件差异仍为 `e2e/scanner-cache-integration.spec.ts`。
- Frontend run `48735971083` terminal SUCCESS：Unit tests / production build SUCCESS；Browser E2E SUCCESS。
- 该结果只证明现有 IndexedDB 跨 reload 缓存集成测试在当前 main 基线上通过。P1 尚未完成原生全样本运行验收，因此 PR #127 继续 OPEN / HOLD，不合并、不将 P2 标记 PASS。


### 2026-12-11 PR #190 listener-cleanup patch Frontend CI 终态

- 新 HEAD `09871e98f574223f57975af01854fbc076094ae4` 的 Frontend run `48735958400` terminal SUCCESS：Unit tests / production build SUCCESS；Browser end-to-end regression SUCCESS。
- Native run `48735958398` 截至本记录仍为 IN_PROGRESS（Windows installer 与 Android ARM64 smoke），不得提前记为 PASS。


### 2026-12-11 PR #190 listener-cleanup patch Native CI 终态

- 新 HEAD `09871e98f574223f57975af01854fbc076094ae4` 的 Native run `48735958398` terminal SUCCESS：Windows desktop installer SUCCESS；Android ARM64 ephemeral-signed smoke APK SUCCESS；Android upgrade-compatible signed release 按 workflow 条件 SKIPPED，不计 PASS。
- 同一 SHA 的 Frontend run `48735958400` 已 SUCCESS（Unit/build 与 Browser E2E）。
- 因此该 HEAD 的适用 Frontend / Windows / Android smoke 自动验收全部终态 PASS。该结论仅覆盖代码构建与自动化测试；1,719 只行情运行成功 618 / 失败 1,101，P1 真实行情覆盖仍 IN_PROGRESS / BLOCKED，PR 不合并，P2 不提前集成。


---

## 2026-12-11 P2 independent parallel acceptance branches

### PR #127 — paginated backfill + reload cache integration

- Branch: `test/p2-etf-manual-scan-cache-integration-20261208`.
- Current HEAD: `891594d30aef3f4dd61d5a413045bbe5422c2d45`; compare main `9d4b93f65141b361a8dbb1d7e4a97e0072da163f`: 8 ahead / 0 behind.
- Owned file remains `e2e/scanner-cache-integration.spec.ts` only.
- Fixture increased from 120 to 2,400 weekday bars; exact production path asserts 1,000 + 1,000 + 400 + empty terminal page; reload then asserts one incremental overlap request and durable cache hit.
- Frontend run `48738058265` terminal SUCCESS: Unit/build SUCCESS; Browser E2E SUCCESS.
- Synthetic fixture proves pagination / cache mechanism, not live 100-month data coverage. PR remains OPEN / HOLD pending P1.

### PR #196 — production 2,500-bar cap completion test

- Branch: `test/p2-history-cap-completion-20261211`.
- Current HEAD: `fde4783054ebed0b916738308308ccc5ff112626`; compare main: 3 ahead / 0 behind.
- Owned file: `src/etf-screener/eastmoney-scan-source.test.ts` only; no overlap with PR #190 or #127.
- Added deterministic 2,500 weekday-bar test asserting 1,000 + 1,000 + 500 requests, no fourth request, and checkpoint completion only at 2,500 bars.
- First implementation head `f4d73660a3ab320ea2b809c2eb869331a4aa95a7` failed exact-head Frontend / Windows build because the checkpoint callback returned the numeric result of `Array.push()`; this was corrected with a void block callback in current HEAD. Previous failure is retained, not erased.
- Current exact-head Frontend run `48738558171` and Native run `48738558174` are IN_PROGRESS at this update. Do not mark PASS before terminal results.
- PR remains OPEN / HOLD pending exact-head CI and P1 stage gate.

### Parallel execution boundary

- P1 PR #190 owns its official-universe / native-request files.
- P2 PR #127 owns its standalone Playwright E2E file.
- P2 PR #196 owns the Eastmoney source test file.
- These three independent branches do not edit the same file. Their exact-head CI runs are concurrent; no P2 branch is merged ahead of the P1 dependency.


### 2026-12-11 原生 HTTP 连接池复用代码与 CI 检查

- P1 当前 HEAD：`5a674567786ae568d17a41da580e1826af6915f7`。
- 原生 `request_over_ipv4` 之前每次请求都会新建 `reqwest::Client`，无法跨 quote/history 请求复用该 client 的 keep-alive 连接池。
- 已新增 `EastmoneyIpv4ClientPool`：按允许的 host 与每次实时 DNS 返回的 IPv4 地址集合复用 client；地址集合变化时替换对应 host 的 client；每个请求仍独立设置 headers。没有改变 URL、host allowlist、TLS/SNI/证书校验、connect timeout、重试、并发、数据源或扫描规则。
- 增加 Rust 单测验证相同 host/IP 集合复用同一 Arc client，DNS IP 集合变化时创建新 client，变化后再次请求重新复用。
- Native workflow 增加 `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` 与 `cargo test --manifest-path src-tauri/Cargo.toml --lib`，保证 Rust 单测进入 Native exact-head CI。
- 准确 SHA Frontend run `48738969574`：Unit/build SUCCESS；Browser E2E IN_PROGRESS。Native run `48738969566`：Windows job 正在执行 Rustfmt/Rust 单测，Android ARM64 smoke 正在构建。未终态前不判 PASS。
- 连接池复用旨在减少每次请求都重新建连/TLS 的开销，是可验证的传输优化假设；不能据此宣称 Eastmoney TLS peer-close 已解决。仍需新的原生真实运行数据验证。


### 2026-12-11 PR #196 修正 SHA Frontend CI 终态

- 正确回调类型修复后的 HEAD `fde4783054ebed0b916738308308ccc5ff112626`：Frontend run `48738558171` terminal SUCCESS，Unit/build SUCCESS、Browser E2E SUCCESS。
- 首次失败 SHA `f4d73660a3ab320ea2b809c2eb869331a4aa95a7` 的 TS2322 失败保留在历史中，不覆盖或抹除。
- Native run `48738558174` 在本次更新时仍 IN_PROGRESS，Windows installer / Android ARM64 smoke 未取得终态。


### 2026-12-11 P1 连接池 HEAD Frontend CI 终态

- HEAD `5a674567786ae568d17a41da580e1826af6915f7` 的 Frontend run `48738969574` terminal SUCCESS：Unit/build SUCCESS；Browser E2E SUCCESS。
- Native run `48738969566` 仍 IN_PROGRESS：Windows job 执行新增 Rustfmt / cargo test；Android ARM64 smoke 构建中。
- 不能以 Frontend PASS 替代 Rust 编译/单测或 Tauri 真实运行；外部 TLS peer-close 是否改善仍待原生运行数据验证。


### 2026-12-11 PR #196 修正 SHA Native CI 终态

- HEAD `fde4783054ebed0b916738308308ccc5ff112626` 的 Native run `48738558174` terminal SUCCESS：Windows desktop installer SUCCESS；Android ARM64 ephemeral-signed smoke APK SUCCESS；Android upgrade-compatible signed release 按既有条件 SKIPPED，不计 PASS。
- 同 SHA Frontend run `48738558171` 已 terminal SUCCESS（Unit/build 与 Browser E2E）。
- 因此 #196 精确 SHA 的适用 Frontend / Windows / Android smoke 自动验收全部 PASS。该 PR 只增加 2,500 根上限完成状态的 fixture 单测，不代表真实行情 100 月覆盖；P1 尚未阶段 PASS，PR 继续 OPEN / HOLD。


### 2026-12-11 P1 新增 Rust 子门禁终态

- P1 HEAD `5a674567786ae568d17a41da580e1826af6915f7` 的 Native run `48738969566` 中，新增的 `Verify Rust formatting and unit tests` step 已 terminal SUCCESS，即 `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` 与 `cargo test --manifest-path src-tauri/Cargo.toml --lib` 均通过。
- 同一 Native run 的 Windows `Test and build` 与 Android `Build ARM64 APK` 尚在执行，整个 Native workflow 仍 IN_PROGRESS；不能提前判 Native PASS。


---

## 2026-12-11 ETF 历史行情四源准入与 BaoStock 原生接入预验收

### 一、用户实测的 4 源 × 3 ETF 数据裁定

本节只记录本轮用户提供的真实抓取结果，不把开发环境 Python 测试冒充 Tauri 原生生产链路验收。

| Provider | 510300 / 159915 / 512000 实测 | 当前裁定 | 使用边界 |
|---|---|---|---|
| 东方财富 | 3/3 `RemoteDisconnected`，无 K 线 | `MISSING` | 本轮不可用，不再在同一端点上反复阻塞 |
| 腾讯 | 每只 2,000 根；不复权；成交量单位手；最大 2,000 根 | `PASS`（不复权口径）；默认 100 月深度不足 | 作为不复权历史回退源；是否满足某次筛选由当前 FilterConfig 实际周期根数决定 |
| 百度 | 实测前复权；直连存在 403 | `REJECT`（不复权历史） | 不得进入 ETF 不复权技术序列；报价回退与历史 K 线来源分开 |
| BaoStock | `adjustflag=3`；三只 ETF 分别 2,658 / 2,658 / 2,485 根；成交量股、成交额元；无重复日期 | `PASS`（仅本次 3 ETF 样本） | 原生运行时仍待 Tauri Rust 实连验收；不得据此声称已覆盖全部 ETF、股票或指数 |

补充交叉验证：

- 腾讯与 BaoStock 在三只 ETF 的重叠 2,000 个交易日上，8,000 个 OHLC 值逐值相同，最大相对差为 0；重叠日期集合一致。
- 百度与 BaoStock 的价格序列不一致；510300 定向样本显示百度为前复权，故不得把百度 K 线混入不复权 MACD 序列。
- 腾讯 2,000 根约 93–95 个月，不能满足默认月线 100 根；BaoStock 的三只样本满足该深度。月线 60 根等宽松配置不应无条件请求更深数据。
- 本项是当前 MACD 快照所需的历史覆盖，不是历史回测。所有周期只使用既有已确认 K 线规则。

### 二、代码分支与准确 SHA

#### PR #204 — BaoStock 原生 TCP 传输

- Branch：`feat/baostock-native-kline-transport-20261211`
- HEAD：`d49ddbbf80d8c1e743ba7f6dd258634abc34839e`
- Base：`bd11deace1a2afc5d0e5541e4c1811eaf8aabbcd`
- 文件所有权：`src-tauri/src/baostock.rs`（新增）、`src-tauri/src/lib.rs`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`。
- 已实现 Tauri/Rust 原生 TCP 协议客户端：匿名登录、ETF 日线分页、`adjustflag=3`、响应长度与 zlib 解压、证券代码/日期/价格/成交量/成交额/复权口径验证、重复日期拒绝、超时和请求取消。
- 不引入 Python sidecar、Node 常驻进程或额外行情服务。
- Exact-head Frontend run `48801555431`：Unit/build SUCCESS；Browser E2E SUCCESS。
- Exact-head Native run `48801555365`：Windows installer SUCCESS；Android ARM64 smoke SUCCESS；upgrade-compatible signed release 按现有工作流条件 SKIPPED。
- 自动构建验收：适用任务 PASS。Rust 本地单元测试及三 ETF 真实 TCP 实连：`MISSING`，不得将 CI 编译结果视为 live source PASS。
- PR 保持 DRAFT / HOLD，不启用生产回退，直到本机精确 SHA 实连测试完成。

#### PR #205 — 按当前 FilterConfig 选择不复权历史源

- Branch：`feat/scanner-baostock-history-fallback-20261211`
- HEAD：`6f74447a2d04d986e39cc1e7269b4771e774cba4`
- Base：`bd11deace1a2afc5d0e5541e4c1811eaf8aabbcd`
- 文件：`src/market-data.ts`、`src/market-data.test.ts`、`src/technical-state/types.ts`、`src/etf-screener/manual-scan.ts`、`src/etf-screener/manual-scan.test.ts`、`src/etf-screener/ScannerPage.tsx`、`src/App.tsx`、两处 scanner E2E fixture。
- 已将页面当前 `FilterConfig` 传入手动扫描、缓存深度判断与数据源选择。只对启用的日/周/月周期按各自 `minBars` 验证已确认 K 线根数；禁用周期不增加门槛。
- Eastmoney 优先；BaoStock 与腾讯的先后顺序由当前配置所需深度决定。默认月线 100 根时优先尝试 BaoStock；月线 60 根且腾讯实测覆盖足够时先使用腾讯。最终以实际已确认周期根数决定是否可用。
- 缓存即使成功返回，若不满足当前配置深度，也会整只 ETF 切换至完整单源历史；不同 provider 的 bars 不拼接。全部来源都不足时保留覆盖最多的单一来源，由既有筛选器标记历史不足。
- 百度前复权历史不再进入 ETF 不复权技术序列；报价来源和历史来源仍分开。
- 未修改 MACD 公式、筛选条件、用户 `minBars`、缓存 schema、基金账本、自动调度或回测。
- Exact-head Frontend run `48802915116`：Unit/build SUCCESS；Browser E2E SUCCESS。
- Exact-head Native run `48802914794`：Android ARM64 smoke SUCCESS；Windows installer 在本记录时仍 IN_PROGRESS；upgrade-compatible signed release SKIPPED。整体 Native 状态不得提前标 PASS。
- PR 保持 DRAFT / HOLD；还依赖 PR #204 原生 Tauri 命令及本机真实连接验收。

### 三、依赖与并行集成边界

- P1 PR #190 当前 HEAD：`5a674567786ae568d17a41da580e1826af6915f7`。准确 SHA 的 Frontend run `48738969574` 与 Native run `48738969566` 均已 terminal SUCCESS（Windows、Android ARM64 smoke；签名 upgrade release 按条件 SKIPPED）。
- P1 真实全池行情仍为 618 / 1,719 成功、1,101 失败；定向样本跨轮次翻转。P1 仍为 `BLOCKED`，不能因代码 CI 通过改记 PASS。
- P1 PR #190 相对当前 main `bd11deace1a2afc5d0e5541e4c1811eaf8aabbcd` 为 18 ahead / 1 behind，需先同步基线并重新验收。
- PR #204 与 P1 PR #190 在 `src-tauri/src/lib.rs`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 存在文件重叠；PR #205 与 P1 在 `manual-scan.ts`、`manual-scan.test.ts`、scanner E2E fixture 存在文件重叠。按执行契约，不允许两个分支同时继续修改这些共享文件；P1 基线同步/验收后再做顺序集成与冲突核对。
- 旧 PR #203 已关闭，原因是其百度历史回退路径被本轮复权实测否定，功能分支由 PR #205 替代。
- P2 仍保持 `HOLD`；#204/#205 的代码与自动 CI 预验收不构成 P2 阶段 PASS，也不授权提前合并。
- 本地设备连接在本轮不可用，已向本机 Claude Code 提供 PR #204 精确 SHA 的 Rust 单测及三 ETF 实连命令；结果未回传前，原生 BaoStock 实连状态保持 `MISSING`。

---

## 2026-12-11 BaoStock Rust live admission result and P1/P2 integration reconciliation

### PR #204 — Rust live admission

- User's local exact-SHA test on ancestor `71346bf133c7dc5febc14c57a052e1b2c0bc1a6d`: Rust library tests 6 passed / 0 failed / 1 ignored; explicit ignored live test 1 passed.
- Live bars:
  - `sh.510300`: 2,658 bars, 2016-01-04 → 2026-12-11.
  - `sz.159915`: 2,658 bars, 2016-01-04 → 2026-12-11.
  - `sh.512000`: 2,485 bars, 2016-09-14 → 2026-12-11.
- All three were `adjustflag=3`, duplicateDates=0, volume=shares, amount=CNY; user reports exact agreement with the Python BaoStock reference on bar counts and date ranges.
- Current PR head is `d49ddbbf80d8c1e743ba7f6dd258634abc34839e`, a descendant that changes compressed response parsing to use the declared protocol body length and adds an embedded-separator regression test.
- Current-head Frontend run `48801555431` and Native run `48801555365` are terminal SUCCESS. Windows desktop installer and Android ARM64 smoke are SUCCESS; Android upgrade-compatible signed release is SKIPPED by workflow.
- **Status correction:** ancestor live admission = PASS for the three samples; current-head CI = PASS; current-head `d49ddbb...` live rerun = MISSING pending one targeted local run. Do not claim the current head itself has passed live admission until that run succeeds.

### PR #205 — active FilterConfig depth and provider selection

- Current head `6f74447a2d04d986e39cc1e7269b4771e774cba4`; base `bd11deace1a2afc5d0e5541e4c1811eaf8aabbcd`.
- Exact-head Frontend run `48802915116`: Unit/build SUCCESS and Browser E2E SUCCESS.
- Exact-head Native run `48802914794`: Windows installer SUCCESS and Android ARM64 smoke SUCCESS; upgrade-compatible signed release SKIPPED by workflow.
- Code now consumes the active `FilterConfig`: only enabled periods contribute their configured `minBars`; disabled periods add no history-depth requirement. Deep requirements prefer BaoStock before Tencent; requirements within Tencent's measured depth prefer Tencent. Actual confirmed daily/weekly/monthly counts decide sufficiency.
- A shallow Eastmoney cache is not accepted merely because the request succeeded; the ETF is retried as one complete series from a no-adjust provider. No cross-provider bar splicing is allowed.
- **Integration limitation:** PR #205 currently uses the older Eastmoney ETF universe in its default dependency. P1 PR #190 uses the official SSE/SZSE scan universe and its native IPv4 Eastmoney request adapter. PR #205 must be ported onto the P1 production path; merging it as-is would regress the official-universe integration.
- **Cache limitation:** the existing persistent cache path is Eastmoney-specific. BaoStock/Tencent fallback results are not yet stored and reused under provider-specific cache identities, so repeated fallback scans may refetch the full history. Provider-aware fallback caching remains MISSING for P2 completion.

### P1 dependency and file ownership

- PR #190 remains OPEN, current head `5a674567786ae568d17a41da580e1826af6915f7`, base SHA `9d4b93f65141b361a8dbb1d7e4a97e0072da163f` (one commit behind current main `bd11deace1a2afc5d0e5541e4c1811eaf8aabbcd`).
- PR #190 exact-head Frontend run `48738969574` and Native run `48738969566` are terminal SUCCESS (Windows / Android smoke); Android upgrade-compatible signed release is SKIPPED.
- P1 live full-pool evidence remains 618 / 1,719 successful and 1,101 failed; P1 remains BLOCKED / IN_PROGRESS and is not promoted to PASS by CI.
- File overlap is confirmed:
  - PR #204 and PR #190 both change `src-tauri/src/lib.rs`, `src-tauri/Cargo.toml`, and `src-tauri/Cargo.lock`.
  - PR #205 and PR #190 both change `src/etf-screener/manual-scan.ts` and `src/etf-screener/manual-scan.test.ts`; P1 also owns the manual-refresh E2E file.
- Therefore PR #204 / #205 remain DRAFT / HOLD and must not be merged independently into main. Integration must preserve P1's official universe and IPv4 request adapter while adding the BaoStock commands and active-FilterConfig history selection. After integration, run new exact-head Frontend + Windows + Android CI.
- Immediate local-only verification: run the existing Rust library suite and the ignored three-ETF live test once at current PR #204 head `d49ddbb...`; do not repeat the already passed ancestor test at `71346bf...`.

---

## 2026-12-11 PR #208 — P1 official ETF pool + depth-aware multi-source integration

- PR: `#208` — https://github.com/just2512/fund-boll-ledger/pull/208
- Integration branch: `integration/p1-official-pool-baostock-main-20261211`
- Current SHA: `1e94e67cca50f8f89622b8903c11999e337388e4`
- Base: main `bd11deace1a2afc5d0e5541e4c1811eaf8aabbcd`
- PR remains OPEN / DRAFT / mergeable; not merged.

### What is now in the same main-based candidate

- P1 official SSE/SZSE ETF universe and native IPv4 Eastmoney request path are preserved.
- BaoStock Rust TCP command and Eastmoney IPv4 commands coexist in the Tauri host; Cargo dependencies/lock retain both clients. No Python sidecar.
- The current page `FilterConfig` is passed into the manual scan. Only enabled periods contribute their configured `minBars`.
- Eastmoney remains primary. When its complete history fails or is too shallow, provider order is selected from active history depth: BaoStock first for deep requirements; Tencent first where its 2,000-day measured capacity may be sufficient.
- Provider history is kept as one complete source per ETF. Fallback cache identities are separate: `BaoStock/baostock-rust-v1` and `腾讯行情/tencent-kline-v1`. Incremental updates use the last-bar overlap check; overlap failure causes a full fetch. No cross-provider bars are spliced.
- Quote source and history source are independent, preserving the PR #202 contract. Baidu forward-adjusted history remains excluded from the no-adjust ETF technical series.
- P1 benchmark, sourceEvidence, official-universe reconciliation, request cancellation and manual refresh E2E wiring are retained.

### Exact-head CI — SHA `1e94e67...`

- Frontend run `48811139504`: Unit tests / type-check / production build SUCCESS; 61 test files passed, 9 skipped; 576 tests passed, 10 skipped; Browser E2E SUCCESS (64 passed).
- Native run `48811139622`: Android ARM64 smoke SUCCESS; Windows desktop installer still IN_PROGRESS at the time of this ledger update; upgrade-compatible Android signed release SKIPPED by workflow.
- Do not mark Native CI fully PASS until the Windows installer job is terminal SUCCESS.

### Remaining release gates

- PR #204 current Rust head `d49ddbbf80d8c1e743ba7f6dd258634abc34839e` has Frontend/Windows/Android smoke CI SUCCESS. Its ancestor `71346bf...` has the user-reported 3-ETF live Rust test PASS (2658/2658/2485 bars, all adjustflag=3, duplicates 0, volume=shares, amount=CNY). A targeted live rerun at exact current head `d49ddbb...` is still MISSING.
- Three-ETF live evidence is a targeted provider-admission sample, not proof that the entire official exchange ETF universe has complete BaoStock coverage. Full-pool scan success/failure must remain accurately reported per ETF; no global PASS is inferred.
- PR #204 / #205 remain source branches; do not merge them independently because PR #208 contains their required behavior on top of the P1 official-universe path.
- Keep PR #208 DRAFT / HOLD until the Windows installer is terminal SUCCESS and the exact d49 BaoStock live rerun is reported. After that, perform the final exact-head diff/CI check before requesting review or merging.

### PR #208 Native CI terminal update — 2026-12-11

- PR #208 exact head remains `1e94e67cca50f8f89622b8903c11999e337388e4`, base main `bd11deace1a2afc5d0e5541e4c1811eaf8aabbcd`.
- Frontend workflow run `48811139504`: Unit tests/type-check/production build SUCCESS; 61 test files passed, 9 skipped; 576 tests passed, 10 skipped; Browser E2E SUCCESS (64 passed).
- Native workflow run `48811139622`:
  - Windows desktop installer SUCCESS. Rust fmt/unit tests SUCCESS; release build produced `基金阶梯账本_0.3.0_x64-setup.exe`.
  - Android ARM64 ephemeral-signed smoke APK SUCCESS; debug-only artifact created and uploaded.
  - Android upgrade-compatible signed release SKIPPED by workflow conditions.
- Therefore exact-head required cloud gates Frontend + Browser E2E + Windows installer + Android ARM64 smoke are all terminal SUCCESS.
- Remaining release gate is still the local targeted BaoStock live rerun on current native adapter head `d49ddbbf80d8c1e743ba7f6dd258634abc34839e`; previous 3-ETF live PASS is on its ancestor `71346bf...`. No claim of current-head live PASS until that exact SHA is tested.
- PR #208 stays DRAFT / HOLD pending this local live rerun and final diff review; do not merge automatically from CI success alone.


---

## 2026-12-11 BaoStock exact-head 实连终态与多源扫描性能修正

### PR #204 / BaoStock 原生 adapter — 实连 PASS

- 被测精确 SHA：`d49ddbbf80d8c1e743ba7f6dd258634abc34839e`。
- 本机 Rust library tests：7 passed / 0 failed / 1 ignored；ignored 项为显式 live test。
- `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` 在用户本机 rustfmt 1.10.0 返回 FAIL，差异仅为三处 formatter 输出。
- 同一 BaoStock 源文件在 PR #208 集成候选中的 blob 与该被测分支一致（`a59853a8420edc77401f73f374eb8c946edeca37`）。PR #208 exact-head Windows CI 使用 Rust 1.100.1，新增的 `Verify Rust formatting and unit tests` step 已 PASS；同一步 Rust library tests 为 13 passed / 0 failed / 1 ignored。故记录为**本机旧 formatter 检查 FAIL、PR #208 CI 当前 toolchain 检查 PASS**，不得混写成同一工具链结论。
- 精确 SHA live test exit 0：
  - `sh.510300`：2,658 bars，2016-01-04 至 2026-12-11；
  - `sz.159915`：2,658 bars，2016-01-04 至 2026-12-11；
  - `sh.512000`：2,485 bars，2016-09-14 至 2026-12-11。
- 全部 `adjustflag=3`、duplicateDates=0、volume=shares、amount=CNY；与此前 Python 参考及 ancestor 实测一致。
- 裁定：BaoStock 原生 ETF 历史适配器的三只 ETF 样本级真实准入 PASS；全沪深官方 ETF 全池、股票、北交所和指数覆盖仍 MISSING / UNKNOWN。

### PR #208 — 官方 ETF 池与多源扫描集成候选

- PR #208：`https://github.com/just2512/fund-boll-ledger/pull/208`
- Branch：`integration/p1-official-pool-baostock-main-20261211`
- HEAD：`1e94e67cca50f8f89622b8903c11999e337388e4`，base main `bd11deace1a2afc5d0e5541e4c1811eaf8aabbcd`。
- Exact-head Frontend run `48811139504`：61 test files passed、9 skipped；576 tests passed、10 skipped；Browser E2E 64 passed。
- Exact-head Native run `48811139622`：Windows installer PASS；Android ARM64 smoke PASS；Android upgrade-compatible release 按 workflow 条件 SKIPPED。Windows Rust formatting / library tests step PASS。
- PR 仍 OPEN / DRAFT / 未合并。三 ETF 实连不代表全池扫描通过；此前官方 ETF 全池实测 618 / 1,719 成功、1,101 失败，不得覆盖该失败记录。

### PR #209 — 当前 MACD 手动扫描的并发数据源获取

- PR：`https://github.com/just2512/fund-boll-ledger/pull/209`
- Branch：`perf/scanner-parallel-history-fallback-20261211`
- Base：PR #208 integration HEAD `1e94e67cca50f8f89622b8903c11999e337388e4`。
- 当前代码将腾讯与 BaoStock 不复权历史备用请求改为同一轮并发；首个满足当前启用周期深度的完整单源序列胜出并取消另一请求。若两源都不满足，保留完整历史覆盖最多的单源供原筛选器显示历史不足。
- 保留 provider 独立缓存、重叠更新验证、报价/历史来源独立和禁止 K 线跨源拼接。没有修改 MACD 公式、条件、用户 minBars、界面、schema、定时扫描或回测。
- 同一变更修正缓存路径重复访问东方财富报价的问题：首个东方财富报价失败后直接访问腾讯/百度备用报价，不再在 fallback helper 中重复请求已失败的东方财富端点；百度报价仍须有可信交易日期和时间才能确认快照。
- 新增测试：两个历史 Provider 同轮启动并选择第一个满足深度的序列；direct fallback quote 不重复访问东方财富。PR #209 的目标 base 是 integration 分支，现有 GitHub Actions 仅对 main 目标分支触发，故当前该 PR exact-head CI 为 MISSING；集成到 PR #208 分支后由其 main-target PR 自动跑完整 CI。
- PR #209 代码已通过 fast-forward 进入 PR #208 集成分支，PR #209 因与 base 相同而自动关闭；代码保留在 PR #208 当前候选，不曾合并 main。

### 工具链复核说明

- 用户本机 rustfmt 1.10.0 对 `baostock.rs` 有三处格式差异；PR #208 exact-head CI 的 Rust 1.100.1 已通过同一格式检查。
- 本轮不以旧本机 formatter 的输出为由大范围格式化 Rust 文件，也不修改 CI 测试门槛。需要本机复现云端格式检查时，应使用 Rust 1.100.1 的 rustfmt 运行同一命令。


### PR #208 并发数据源集成 CI 更新 — 2026-12-11

- 最新集成 HEAD：`3d536e427bed45a8ca5ff26f78d475104ef022ae`，base main `bd11deace1a2afc5d0e5541e4c1811eaf8aabbcd`。
- 原 PR #209（`perf/scanner-parallel-history-fallback-20261211`）由独立分支快进集成；最终代码文件为 `src/etf-screener/manual-scan.ts`、`src/etf-screener/manual-scan.test.ts`、`src/market-data.ts`、`src/market-data.test.ts`。另修正 E2E 旧错误文案断言 `e2e/scanner-manual-refresh.spec.ts`。
- PR #208 当前行为：Eastmoney 主链路失败或历史深度不足后，BaoStock / 腾讯不复权历史请求并行启动；首个满足当前启用周期 minBars 的完整单源历史获胜并取消另一个请求；均不足时保留覆盖最大单源，由原有筛选器标记历史不足。缓存身份、重叠更新校验、来源 provenance 保持独立，禁止跨源拼接。
- 报价路径不再在第一次 Eastmoney 失败后重复请求相同主源；直接进入腾讯 / 百度报价回退，且缺少可信交易日期 / 时间仍不得确认快照。
- Exact-head Frontend run `48823318003`：terminal SUCCESS；Unit tests 61 files passed / 9 skipped，578 tests passed / 10 skipped；Browser E2E terminal SUCCESS。
- Exact-head Native run `48823318883`：workflow terminal SUCCESS；Windows `cargo fmt --check` PASS，Rust library tests 13 passed / 0 failed / 1 ignored；Windows 桌面安装包构建 PASS；Android ARM64 debug-only smoke PASS；upgrade-compatible Android signed release 按 workflow 条件 SKIPPED。Artifacts：`fund-boll-ledger-windows-x64`（SHA256 `00332c2128060d52d6301c6819c1810cbcd524c9cd18da749865690479d05d79`）与 `fund-boll-ledger-android-arm64-debug-only`（SHA256 `f4c836e0c10206f99c7f3f7327afe3ef66005ffb7da2b2c97146c350d8ff67e8`）。
- PR #208 仍 OPEN / DRAFT，未合并 main。完整官方 ETF 池历史覆盖仍 MISSING，不能由三只样本或 CI 替代。


### PR #208 Native CI 过程更新 — 2026-12-11

- 精确 SHA 仍为 `3d536e427bed45a8ca5ff26f78d475104ef022ae`。
- Frontend run `48823318003`：workflow terminal SUCCESS；61 test files passed / 9 skipped，578 tests passed / 10 skipped；Browser E2E SUCCESS。
- Native run `48823318883`：workflow terminal SUCCESS；Windows `cargo fmt --check` PASS，Rust library tests 13 passed / 0 failed / 1 ignored，Windows desktop installer PASS；Android ARM64 debug-only smoke PASS；upgrade-compatible release SKIPPED。Windows 与 Android smoke artifacts 已上传。
- PR #208 保持 OPEN / DRAFT；本轮不合并 main。完整官方 ETF 池实时数据覆盖仍待本机真实运行验收。


### PR #208 Native CI 终态 — 2026-12-11

- Exact-head SHA：`3d536e427bed45a8ca5ff26f78d475104ef022ae`。
- Frontend run `48823318003`：SUCCESS；61 test files passed / 9 skipped，578 passed / 10 skipped；Browser E2E SUCCESS。
- Native run `48823318883`：SUCCESS；`cargo fmt --check` PASS；Rust library tests 13 passed / 0 failed / 1 ignored；Windows Tauri NSIS installer `基金阶梯账本_0.3.0_x64-setup.exe` build PASS；Android ARM64 debug-only smoke APK PASS；upgrade-compatible Android signed release SKIPPED（workflow 既定条件）。
- Uploaded artifacts：
  - Windows：`fund-boll-ledger-windows-x64`，9,810,032 bytes，SHA256 `00332c2128060d52d6301c6819c1810cbcd524c9cd18da749865690479d05d79`。
  - Android：`fund-boll-ledger-android-arm64-debug-only`，7,797,569 bytes，SHA256 `f4c836e0c10206f99c7f3f7327afe3ef66005ffb7da2b2c97146c350d8ff67e8`。
- Frontend 与 Native 两个必需 workflow 均覆盖该准确 SHA 并 terminal SUCCESS。PR #208 仍 OPEN / DRAFT，未合并 main。
- 全量官方 ETF 池历史覆盖独立于 CI，仍 MISSING；不能由三只 ETF 样本、CI 构建成功或 fixture E2E 外推为全池 PASS。


### PR #211 / 三条 ETF 不复权历史同轮竞速 — 2026-12-11

- 独立分支：`perf/scanner-race-all-unadjusted-history-20261211`；PR #211 以 integration HEAD `3d536e427bed45a8ca5ff26f78d475104ef022ae` 为基线，仅修改 `src/etf-screener/manual-scan.ts` 与 `src/etf-screener/manual-scan.test.ts`。
- PR #211 已通过 compare 确认 ahead 3 / behind 0，再 fast-forward 集成至 `integration/p1-official-pool-baostock-main-20261211`；当前集成 HEAD 为 `a98c628ca0ddea1a49f7f98e216e6e50966f339e`。PR #211 自动关闭，代码保留在 PR #208 集成分支，未合并 main。
- 当前历史获取行为：东方财富缓存/增量/完整日线请求，与腾讯和 BaoStock 两条不复权历史备用请求同一轮启动；首个满足所有启用周期 minBars 的完整单源胜出并取消其他请求。若都不足，保留 bar 数最多的完整单源。用户取消会同时取消两条请求波次。不同 Provider 的 K 线不拼接。
- 新回归测试将东方财富、腾讯、BaoStock 三个请求同时保持 pending，只释放满足月线 100 根条件的 BaoStock 序列，并断言东方财富与腾讯请求均收到取消信号。
- 本批未改变 quote source、MACD、FilterConfig、用户 minBars、schema、UI、定时任务、股票池或回测。百度前复权历史仍不进入 ETF 不复权技术序列。
- 新 HEAD `a98c628...` 的 exact-head Frontend / Browser E2E / Windows / Android CI 尚待运行结果；不得引用前一 SHA `3d536e4...` 的绿色 CI 为新 HEAD 背书。
- PR #208 继续 OPEN / DRAFT，full official ETF pool 的真实覆盖状态仍 MISSING。


### PR #208 当前 exact-head 验收 — 2026-12-11

- 当前集成 HEAD：`eb7426f81048e436c2ecdb8fd44c469d2eab4fd3`，base main `bd11deace1a2afc5d0e5541e4c1811eaf8aabbcd`。
- PR #211 的三源同轮历史竞速先在 exact head `a98c628ca0ddea1a49f7f98e216e6e50966f339e` 触发 CI；Frontend unit run `150129686247` 曾 FAIL（3 tests）。失败来源是并发后旧测试仍固定期待单源 cacheMiss=1、累计 mock 固定 2 次、以及 BaoStock 必须先胜出。生产代码的三源同轮竞速测试本身启动了三条数据链。
- PR #212 独立测试分支以 `a98c628...` 为 base，only changed `src/etf-screener/manual-scan.test.ts`；将断言改为三源独立缓存统计、隔离 mock 调用、在 BaoStock cache 专项测试中显式延迟 Tencent 到收到取消。Compare ahead 1 / behind 0 后 fast-forward 集成至 PR #208；PR #212 已自动关闭，未合并 main。
- 最新 HEAD `eb7426f...` 的 Frontend run `48828022907`：Unit / production build SUCCESS（61 test files passed / 9 skipped；578 tests passed / 10 skipped），Browser E2E SUCCESS。
- 最新 HEAD Native run `48828022898`：workflow terminal SUCCESS；Windows `cargo fmt --check` PASS；Rust library tests 13 passed / 0 failed / 1 ignored；Windows NSIS 安装包 PASS（9,812,460 bytes）；Android ARM64 debug-only smoke PASS（7,797,754 bytes）；upgrade-compatible signed release SKIPPED。Artifacts 均已上传。
- 本批未改生产行为；仅修正竞速后失效的三条测试预期。完整官方 ETF pool 真实数据覆盖仍 MISSING。


### PR #208 最新集成候选终态 — 2026-12-11

- Exact HEAD：`eb7426f81048e436c2ecdb8fd44c469d2eab4fd3`；base main `bd11deace1a2afc5d0e5541e4c1811eaf8aabbcd`。
- Frontend run `48828022907`：terminal SUCCESS；61 test files passed / 9 skipped；578 tests passed / 10 skipped；production build PASS。
- Browser E2E job `150134489781`：64 passed。
- Native run `48828022898`：terminal SUCCESS；Windows `cargo fmt --check` PASS；Rust library tests 13 passed / 0 failed / 1 ignored；Windows NSIS installer `基金阶梯账本_0.3.0_x64-setup.exe` build PASS；Android ARM64 debug-only smoke APK PASS；upgrade-compatible Android signed release SKIPPED（workflow 已有条件）。
- Build artifacts：
  - Windows `fund-boll-ledger-windows-x64`，9,812,460 bytes，SHA256 `33e497074059a674256c630cffd03bb2238c55fc83b8b8813617c15c40b8d381`，artifact URL `https://github.com/just2512/fund-boll-ledger/actions/runs/48828022898/artifacts/16547327777`。
  - Android `fund-boll-ledger-android-arm64-debug-only`，7,797,754 bytes，SHA256 `a92246cdb74f9e8c16b70c55e3cc7e4a424d57d640b5cfb0f222b22cb8f3623c`。
- Exact-head 前端与 Native 两条必需 workflow 均 SUCCESS。PR #208 仍 OPEN / DRAFT / mergeable，未合并 main。
- 全沪深官方 ETF 池真实网络覆盖仍 MISSING；CI fixture、构建成功或三只 BaoStock 样本不得替代本机真实全池扫描。下一项本地验收只运行现有 ETF 扫描入口并记录真实每源成功/失败，不新增产品功能。


### 2026-12-12 — P2 integrity batch integrated to main; P1 candidate synchronized

- Main baseline after integration: `42378dede990d0bebd95d7228d228b4173002b3a`.
- Five isolated P2 fixes were squash-merged to main after exact-head Frontend + Native CI success and a fresh PR-head/mergeability check:
  - PR #201 `88e81276c3fbd082191a8521137076c6097a0678` → merge commit `1404cefcbfb2504c619e3e451c3a0c39794e1618`: reject stale incremental history results overwriting newer cache.
  - PR #199 `d5b9e7ad5297c08075a3c9c4fcda9ea79ec6aed1` → merge commit `827b9acd1b92a55caf3713825593591975b79f65`: validate every returned history date against the calendar, including non-earliest bars.
  - PR #197 `0336ceabec6b1b7e27c6fb870e336b62c27bdb50` → merge commit `5dcae86c2ac5a3547036ec011002a9f253921f06`: reject incremental cache identity mismatch across provider / adjustment / timeframe.
  - PR #200 `65c312a97abd66b79aee149b3a0ff42c7d2e878a` → merge commit `cb54836c863fc4c9add89600e8488a6e1bb802a8`: reject malformed history resume checkpoints before issuing requests.
  - PR #196 `fde4783054ebed0b916738308308ccc5ff112626` → merge commit `42378dede990d0bebd95d7228d228b4173002b3a`: correctly mark history complete at the 2,500-bar cache cap.
- Shared test-file ownership was respected: #200 and #196 were integrated sequentially because both touched the history pagination test file. Main was checked after each merge; no force push was used.
- Exact main SHA `42378dede990d0bebd95d7228d228b4173002b3a`: Frontend workflow run `48909177056` terminal SUCCESS (unit/build and Browser E2E). Native workflow run `48909176957`: Windows installer and Android ARM64 smoke still IN_PROGRESS at this record; signed upgrade-compatible Android release SKIPPED by workflow condition. Do not mark overall main CI complete until Native reaches terminal state.
- PR #208 candidate was synchronized without force-push. New merge commit `2f449e61be9c8e75e05372c8abb9acf8be71021d`, with first parent old candidate `eb7426f81048e436c2ecdb8fd44c469d2eab4fd3` and second parent current main `42378dede990d0bebd95d7228d228b4173002b3a`. The seven non-overlapping P2 history/cache files were taken from current main; candidate-owned scanner/provider integration files were preserved.
- PR #208 remains OPEN / DRAFT; candidate is now ahead 40 / behind 0 from current main and mergeable. Exact-head pull-request workflows: Frontend run `48909735004` (unit/build SUCCESS at this record, Browser E2E IN_PROGRESS); Native run `48909735035` (Windows installer and Android ARM64 smoke IN_PROGRESS; signed release SKIPPED).
- Product scope unchanged: current manual ETF MACD scan only. No backtest, new provider, scheduled scan, additional pool, sidecar, or schema change was introduced by this batch.
- P1 / P2 real-data gate remains MISSING: three BaoStock ETF samples (510300 / 159915 / 512000) do not establish full official-pool coverage. The existing `scan-batch.live.test.ts` is legacy Eastmoney clist + Eastmoney-only and is not the current production acceptance path.
- Required next live acceptance: run the actual Tauri production `runManualEtfScan` path against the current official SSE/SZSE universe, preserving the existing persisted FilterConfig and current enabled-period minBars; collect per ETF quote/history source, adjustment, barCount, last confirmed bar date, issue, and match/no_match/unjudgeable outcome. Do not substitute mocked HTTP, the legacy batch script, or CI fixtures. The local Desktop Commander device was offline when this record was written, so no local real-data run is claimed.


---

## 2026-12-12 — PR #208 合入主线；全池实连结果替代旧 MISSING 记录

> 本节覆盖本台账前文中“全池真实行情仍 MISSING”的旧状态。之前 618 / 1,719 失败以及三只样本验证均保留为历史事实；本节记录后续准确 SHA 的新一轮全池结果，不删除历史证据。

### PR #208 集成结果

- PR #208 `2f449e61be9c8e75e05372c8abb9acf8be71021d` 已 squash 合入 main。
- 合并提交 / 当前 main：`35abfc09964c3f3d8283916897456a61ac7db7a3`；GitHub main ref 已精确核对指向此 SHA。
- PR #208 变更 23 个相关文件（2,846 additions / 353 deletions），包含官方 SSE/SZSE ETF 池、Tauri Eastmoney IPv4 原生请求、BaoStock Rust TCP 传输、腾讯/BaoStock 并发不复权历史回退、来源隔离缓存和真实扫描调用链；不含历史回测、定时调度、Python sidecar、股票池或账本写入扩展。
- 合并前准确候选 SHA `2f449e6...` 的必需 CI 全部终态成功：
  - Frontend run `48909735004`：Unit / production build SUCCESS；Browser E2E SUCCESS。
  - Native run `48909735035`：Windows installer SUCCESS（含 `cargo fmt --check` 和 Rust library tests）；Android ARM64 smoke SUCCESS；upgrade-compatible Android signed release 按已有条件 SKIPPED。
- 合并后 main SHA `35abfc...` 自动触发三个工作流，run IDs：Frontend `48929759643`、Native `48929759567`、Live Technical Acceptance and Multi-ETF Calibration `48929759596`。台账更新时三个 run 均 IN_PROGRESS；必须按准确 main SHA 继续轮询，不能沿用合并前绿色状态代替合并后 CI。
- 过期重复 PR #190、#204、#205、#207 已关闭并备注由 #208 取代；其代码已包含在当前 main。PR #208 已关闭且 merged，不能再把其旧集成分支当作当前工作基线。

### 2026-12-12 全沪深官方 ETF 实际 Tauri 全池扫描

- 本机 Claude Code 回传：在准确 SHA `2f449e61be9c8e75e05372c8abb9acf8be71021d` 的真实 Tauri WebView（CDP `:9222`）中，通过生产入口 `runManualEtfScan` 完成扫描。不是 Mock HTTP、fixture、普通浏览器或旧 `scan-batch.live.test.ts`。
- 官方池：1,719 / 1,719 只（上证 + 深证官方 ETF 名单，默认排除货币型）；快照 `mode=confirmed`、`asOf=2026-12-11`；1,719 行 `tradingDate` 均等于 `asOf`。
- 扫描行级 `issues=0`；进度 `failed=0`；`cacheErrors=0`。这里的 failed 指单只扫描失败；周期深度不足仍保留在各周期状态中，不得把所有 ETF 说成三个周期全部 ready。
- 周期覆盖：日线 ready 1,682 / insufficient_history 34 / unavailable 3；周线 ready 1,444；月线 ready 843。
- 报价来源：东方财富 3、腾讯 1,716。历史来源：东方财富 3、腾讯 1,315、BaoStock 401。各来源历史条数合计 1,719。
- 关键裁定：本次全池首次真实获取由多源机制完成；东财报价和历史只覆盖 3 / 1,719，不能将东财端点记为本次运行 PASS。其余行情由腾讯与 BaoStock 回退承接。
- `instrumentStatus` 全 1,719 行为 `unknown`。这是刻意保留 UNKNOWN，不将官方名单成员资格错误推断成当前在市状态。
- FilterConfig：本地 app-meta 没有保存用户 FilterConfig（只有 `database-schema` 键）。本次使用 `defaultFilterConfig()`：月 100 / 周 160 / 日 160，规则数组为空。该次运行证明全池取数和三周期计算快照，不证明真实用户条件的 MATCH / NO_MATCH；无有效筛选规则时不报告筛选命中率，不得把该默认预设写成用户保存配置。
- 首轮 SZSE 端点曾瞬时返回空回复，生产 reqwest 路径随后恢复 HTTP 200 并完成重扫。只记录观察事实，不宣称该网络瞬时故障已被代码永久消除。
- 本机报告文件（由本机执行者报告已落盘，当前没有上传到仓库，远端 Agent 未直接读取文件字节）：
  - `D:\fund-boll-ledger\docs\ETF_SCANNER_LIVE_EVIDENCE_20261212_2f449e6.md`（约 5.5 KB）。
  - `D:\fund-boll-ledger\docs\ETF_SCANNER_LIVE_EVIDENCE_20261212_2f449e6.json`（约 823 KB，1,719 行）。
  - `D:\fund-boll-ledger\docs\acceptance-etf-pool-2f449e6.raw.json`（约 9.6 MB，含三周期指标与 historyTail）。
- 本机执行者另报告：已删除两条已合并本地分支 `feat/etf-screener-p0`、`feat/native-windows-android-app`，执行 worktree prune（清除 4 个 prunable 条目），删除本次临时脚本目录和日志并停止本次 Tauri/dev 进程，释放 CDP 9222。远端无法直接验证本机文件系统状态，后续仍须在本机每轮执行收尾核验。

### 阶段裁定（仅按已提供证据）

| 阶段 / 子项 | 当前状态 | 依据 / 尚缺证据 |
|---|---|---|
| P1：官方 ETF 池实际枚举 | PASS（本次 1,719 全池枚举） | 1,719/1,719 生产扫描行，所有 tradingDate 与 asOf 一致；instrumentStatus 保持 UNKNOWN，不推断在市状态。 |
| P2：首次全池真实数据获取 | PASS（首次全量取数子项） | 1,719/1,719 行，来源分布已记录，行级 issues 0、扫描 failed 0、cacheErrors 0。 |
| P2：增量缓存与恢复完整性 | IN_PROGRESS | 本次回报未提供第二次扫描的 cache hit、增量请求根数、重叠校验、断点恢复与实际耗时；不得据首次全量扫描把整项 P2 标为 PASS。 |
| P3：周月聚合及 MACD 对照 | IN_PROGRESS | 真实全池已输出日/周/月状态、MACD 快照和 historyTail；仍缺手册要求的 5–10 只 ETF 逐根参考对照（close、barCount、DIF、DEA、原始 histogram、H/2、lastBarDate、historyTail）。 |
| P4：用户条件筛选 | HOLD | 已有条件 UI 代码；本次空规则 defaultFilterConfig 不是用户有效筛选配置，也不代表实际条件求值验收。按手册 P3 证据门槛完成后再裁定。 |
| P5 及后续 | HOLD | 不提前开始，不增加新功能。 |

### 下一步唯一实施重点

1. 继续轮询合并后 main SHA `35abfc...` 的 Frontend / Native / Live Technical Acceptance 三条 Actions，分别记录 job 终态。
2. 以本机原始快照与现有 IndexedDB 历史缓存为输入，完成手册 §13 P3 的 5–10 只真实 ETF 逐根 MACD / 周月聚合对照；优先使用不同资产类别、不同上市年限及跨境样本。只做验证，不增加生产功能、不更改公式与数据契约。
3. 在同一准确 main SHA 进行第二次手动扫描，记录每 Provider 的缓存命中、增量请求、重叠日期验证、实际新增 bar 数、耗时和失败原因，以补齐 P2 增量验收。不得为制造缓存命中而清理真实数据库或覆盖旧缓存。
4. 当前没有已保存用户 FilterConfig；不创建默认买卖条件、不伪造用户配置。真实用户条件的 MATCH / NO_MATCH 只在已有合法用户配置时验收。
5. 每轮本地执行结束都删除本轮临时脚本 / 日志、停止本轮启动进程、释放端口，并删除所有已合入 main 的本地分支；只保留未合入且仍在实施的工作分支。主工作区不得被 reset / clean 覆盖。


---

## 2026-12-12 — 合并后 main CI 与 P2 腾讯增量优化复核

- 当前 main 保持 `35abfc09964c3f3d8283916897456a61ac7db7a3`；没有发生新的 main 代码提交。
- 合并后 Frontend run `48929759643`：Unit / production build SUCCESS；Browser E2E SUCCESS。
- 合并后 Native run `48929759567`：Windows installer job `150488860698` 和 Android ARM64 smoke job `150488860898` 已完成 Rust fmt / Rust library tests / Android toolchain准备，构建步骤当时仍 IN_PROGRESS；Android signed upgrade-compatible release SKIPPED。不得提前标 Native overall PASS。
- 合并后 Live Technical Acceptance run `48929759596`：单标的 510300 真实日/周/月技术验收 SUCCESS；多 ETF calibration step FAILURE。首次与只重跑失败 job 一次后均得到相同外部数据错误：Eastmoney HTTP 503、Tencent HTTP 503；Baidu ETF history is forward-adjusted and correctly rejected by the no-adjust contract。该失败属于现有多 ETF 技术状态校准网络取数失败，不是 manual ETF full-pool Tauri scan failure，也不能据此放宽 Baidu 复权规则或改变 ETF MACD 数据口径。Artifacts retained: `https://github.com/just2512/fund-boll-ledger/actions/runs/48929759596/artifacts/16596729607`.
- 独立源码复核发现 P2 重复刷新性能缺口：`fetchNoAdjustTechnicalHistoryFromProvider(..., startDate)` 将 `startDate` 传给 BaoStock，但 Tencent 分支的 `fetchTencentCloses()` 未接收该参数，始终请求固定最近 2,000 根。Tencent 是本次全池 1,315/1,719 只历史来源；缓存命中后的重复扫描仍会重复下载大量已经缓存的日线。
- 已建立单一、无代码提交的独立分支 `fix/p2-tencent-incremental-history-window-20261212`，base SHA 与当前 main 相同（`35abfc...`）。该分支仅用于验证并在通过后修复现有 Tencent no-adjust K 线的 count 增量；不引入新 Provider，不改变接口族、复权、缓存身份或历史合并校验。
- 优先采用现有 `kline/kline` 的 count 参数，而不切换到未经验证的 `fqkline/get` 日期区间接口。候选根数：`min(2000, max(30, ceil(calendarDays * 1.8) + 20))`，其中 calendarDays 是缓存 `lastBarDate` 至报价 `tradingDate` 的自然日跨度；此算法仅是候选，必须先由真实接口返回长度及重叠 OHLCV 逐值比较证明足够覆盖。
- 未取得本地 HTTP 实测和精确重叠证据之前，禁止修改生产代码。若实测通过，最多修改 `src/market-data.ts` 和 `src/market-data.test.ts`；若失败则不提交代码，删除未使用分支。
- P3 逐根对照与 P2 增量缓存代表样本验收已交给本机 Claude Code，要求只读读取既有历史 IndexedDB、同源同复权单序列比较、独立复算日/周/月 MACD 与 historyTail；不得创建/升级/清理缓存数据库，不得生成默认用户筛选规则。
- 当前 P2 首次全池取数子项 PASS；P2 增量完整性、P3 真实参考对照仍 IN_PROGRESS。无有效保存 FilterConfig，P4 用户条件筛选 MATCH/NO_MATCH 不作伪验收。


### 2026-12-12 后续轮询补记

- main `35abfc09964c3f3d8283916897456a61ac7db7a3` 的 Frontend run `48929759643`：Unit/build 与 Browser E2E 均 terminal SUCCESS。
- Native run `48929759567`：Android ARM64 ephemeral smoke job `150488860898` 已 terminal SUCCESS；Windows installer job `150488860698` 仍 IN_PROGRESS；signed upgrade-compatible Android release `150488862192` SKIPPED。Native 整体暂不判 PASS。
- Live calibration run `48929759596` 的单标的 real technical acceptance SUCCESS；多 ETF calibration 在首次及一次失败 job 重跑后均因 Eastmoney/Tencent HTTP 503 失败，记录为外部数据源暂不可用；未修改数据契约。


---

## 2026-12-12 — P2 腾讯增量窗口与 P3 逐根对照补证

### P2 腾讯增量窗口（代码待远端 CI 验收）

- 基线 main：`35abfc09964c3f3d8283916897456a61ac7db7a3`。
- 独立分支：`fix/p2-tencent-incremental-history-window-20261212`；提交：`c1b00da0a95a0970f962a56c4799d807a1832d96`；PR #213：`https://github.com/just2512/fund-boll-ledger/pull/213`。
- Compare main：ahead 1 / behind 0；仅修改 `src/market-data.ts`、`src/market-data.test.ts`（+136 / -4）。
- 本机实连证据（执行者回报，尚未由远端直接读取原始文件）：sh510300、sz159915、sh512000 三只 ETF 的 Tencent daily count=30/100/2000 均 HTTP 200、返回条数精确；重叠 OHLCV 逐字段 0 差异；1999/2000 可用，2001/2500/3000 返回 param error。
- 生产刷新样本：8/8 完成、failed=0、cacheErrors=0、cacheHits=16、cacheMisses=8、耗时 13.9 秒；588000 实际请求 count=30、overlap=30/30，缓存历史根数不变；无跨 Provider 拼接。
- 实现：仅对 Tencent 日线增量请求按缓存末根日期至可信报价 tradingDate 计算 count，范围 30..2000；首次仍 2000，周/月仍 320；缺失或非法日期回退 2000。缓存重叠校验与 full-refresh fallback 保持不变。
- 本机回报测试：定向 33/33、全量 Vitest 597 passed / 10 skipped、生产 build PASS、Rust lib 13 passed。未修改的 `baostock.rs` 存在 cargo fmt 基线格式差异，不能把本机 cargo fmt --check 记作 PASS。
- PR #213 exact-head CI：Frontend run `48941692806`（Unit/build job `150527966775` SUCCESS；Browser E2E job `150527966996` 当时 IN_PROGRESS）；Native run `48941692823`（Windows job `150527966790`、Android ARM64 smoke job `150527967021` 当时 IN_PROGRESS；签名升级兼容 release SKIPPED）。未完成终态前不合并。

### P3 日/周/月逐根对照与 P2 第二次刷新

- 本机回报：8 只 ETF（510300、510500、159915、588000、513100、518880、511010，以及覆盖短上市年限的 588000 样本）日/周/月逐根独立复算，0 差异，数值序列化容差 1e-10；属于 8 只样本级 PASS，不外推全池。
- IndexedDB 只读读取既有 `fund-boll-ledger-etf-history` v1 / `history-records`，共 3,419 条（BaoStock 1,697 / Tencent 1,719 / Eastmoney 3）；未清空、升级或覆盖。
- P2 第二次生产刷新：8/8 完成、cacheHits=16、cacheMisses=8、cacheErrors=0、13.9 秒；真实 Tauri WebView 生产入口；未使用 Mock/fixture；本次读取不证明全池第二轮刷新。
- P3 状态：8 只样本逐根参考对照 PASS；全池逐根参考对照仍未执行，不得标全池 PASS。

### 阶段状态校正

- P2 首次全池取数：保留 PASS（1,719/1,719 的既有证据）。
- P2 增量缓存：8 只代表样本第二次刷新已 PASS；腾讯增量窗口代码仍等待 PR #213 exact-head Frontend + Native CI 终态及合并后 main CI。
- P3：8 只样本逐根参考对照 PASS；全池指标逐根对照未要求、未声称。
- P4：HOLD。扫描器已有 FilterConfig 加载/保存和条件求值代码，但本轮本地 app-meta 没有用户保存配置，空配置不能产生用户真实 MATCH / NO_MATCH 验收。不得伪造默认条件或自动写入配置。
- P5 及后续：按手册依赖顺序保持 HOLD，不提前扩展。


### 2026-12-12 远端轮询补记（main CI 终态 / PR #213 进行中）

- Main `35abfc09964c3f3d8283916897456a61ac7db7a3`：
  - Frontend run `48929759643` terminal SUCCESS（Unit/build + Browser E2E）。
  - Native run `48929759567` terminal SUCCESS；Windows installer job `150488860698` SUCCESS；Android ARM64 smoke job `150488860898` SUCCESS；Android upgrade-compatible signed release job `150488862192` SKIPPED（既有 workflow 条件）。
  - Live acceptance run `48929759596` terminal FAILURE：510300 单标的真实技术验收 SUCCESS；多 ETF calibration job `150489438816` 因 Eastmoney / Tencent HTTP 503 FAILURE；百度前复权 ETF 历史按不复权契约拒绝。该 run 不覆盖 PR #213 代码，也不改变已完成的 Tauri 全池首轮实扫结论。
- PR #213 exact head `c1b00da0a95a0970f962a56c4799d807a1832d96`：
  - Frontend run `48941692806`：Unit/build job `150527966775` terminal SUCCESS；Browser E2E job `150527966996` 仍 IN_PROGRESS（最近轮询时）。
  - Native run `48941692823`：Windows job `150527966790` 的 Rust fmt/unit-test step 正在执行；Android ARM64 smoke job `150527967021` 已进入 APK build，仍 IN_PROGRESS；upgrade-compatible signed release `150527968145` SKIPPED。
  - PR #213 保持 OPEN / 未合并；只在两条必需 workflow exact-head terminal SUCCESS 后复核并集成。
- v1.2 台账分支本次追加提交：`848d80180ef85ac36fc3f9a49f745f34247410ae`；仅更新本执行台账，不改产品代码。


### 2026-12-12 PR #213 已合并；合并后 main CI 轮询中

- PR #213（腾讯日线增量请求窗口）exact head `c1b00da0a95a0970f962a56c4799d807a1832d96` 已通过全部适用 exact-head CI：
  - Frontend run `48941692806` terminal SUCCESS：Unit/build `150527966775` SUCCESS；Browser E2E `150527966996` SUCCESS。
  - Native run `48941692823` terminal SUCCESS：Windows installer `150527966790` SUCCESS；Android ARM64 smoke `150527967021` SUCCESS；signed upgrade-compatible Android release `150527968145` SKIPPED（workflow 既有条件）。
- 已 squash merge PR #213，合并提交 / 当前 main SHA：`de826ddddfd92edc59e73d9baab1ca510f5b2711`。已核对 main 与该 SHA identical；PR #213 merged。
- 合并后 main 自动触发：
  - Frontend run `48942581365`：Unit/build job `150530823037` SUCCESS；Browser E2E job `150530823301` 当时 IN_PROGRESS。
  - Native run `48942581333`：Windows installer `150530822887` 与 Android ARM64 smoke `150530823130` 当时 IN_PROGRESS；signed release `150530824106` SKIPPED。
  - Live acceptance run `48942581343`：Real-data acceptance and multi-ETF calibration job `150530822863` FAILURE（仅 live multi-ETF calibration step 失败）；该外部实盘校准失败不能覆盖 P2 已完成的 Tauri 全池首次扫描和 P2 增量样本证据。保留失败事实，不反复重跑相同 503 job。
- 源码复核当前 main 的数据源并行策略：`loadFallbackHistory` 在同一波并行启动所有已准入且符合 no-adjust 契约的 Provider（BaoStock / Tencent），缓存键按 provider 分离；Eastmoney 历史与备用 Provider 组并行竞速；第一个满足当前已启用周期及其 minBars 的完整单源序列胜出并取消兄弟请求。若所有来源都不满足深度，保留完整度最高的单源序列，短周期由既有 evaluator 标记无法判断；不跨源逐根拼接。Provider 优先顺序由当前 FilterConfig 的启用周期深度决定，不是写死只用一个来源。
- P4 源码复核：现有页面从 app-meta 读取 `etf-screener-filter-config`，通过简单业务选项编辑 DIF 零轴关系、DIF/DEA 关系、金叉/死叉、柱体变化；周期条件固定 AND；`updateConfig` 保存到 app-meta；`evaluated` 直接在当前 snapshot 上重算，不重新请求行情。手册要求的核心用户路径已有代码，不需要另造筛选功能。
- 本地本轮 IndexedDB 没有已保存的有效 FilterConfig，页面会从空配置开始；这是实际配置未建立的验收缺口，不是筛选器代码不存在。不得把空配置或人为默认规则冒充用户真实配置；可以用临时测试规则做 UI / evaluator 技术 smoke，但必须明确是测试数据，并在结束时恢复/删除测试键，不能覆盖用户配置。
- 当前阶段校正：P1 PASS；P2 首次全池取数 PASS；P2 增量刷新样本 PASS，腾讯增量窗口代码已合并、等待合并后 main CI 终态；P3 8 只 ETF 日/周/月逐根参考对照 PASS（样本级）；P4 实现路径已存在，真实用户规则 MATCH/NO_MATCH 验收仍 MISSING；P5+ 继续 HOLD。


### 2026-12-12 PR #213 合并后 CI 轮询纠正

- main SHA `de826ddddfd92edc59e73d9baab1ca510f5b2711` 与 `origin/main` 核对一致。
- 合并后 Frontend run `48942581365`：Unit/build job `150530823037` terminal SUCCESS；Browser E2E job `150530823301` terminal SUCCESS；Frontend workflow SUCCESS。
- 合并后 Native run `48942581333`：Windows installer `150530822887` 与 Android ARM64 smoke `150530823130` 在最近一次轮询仍 IN_PROGRESS；upgrade-compatible signed release `150530824106` SKIPPED。不得提前判 Native PASS。
- 合并后 Live acceptance run `48942581343` 的唯一失败步骤为既有 `src/technical-state/real-data.calibration.live.test.ts` 多 ETF BOLL historical calibration。日志明确：Eastmoney HTTP 503、Tencent HTTP 503，Baidu 前复权历史按 no-adjust 契约拒绝；4 个常规 calibration tests PASS。该测试不是 ETF Scanner 的当前状态 MACD 过滤流程，也不是 PR #213 的增量窗口回归。失败原样保留，不改为宽松口径、不重复重跑相同外部 503。
- PR #213 exact-head Frontend + Native 均 terminal SUCCESS，PR 已合并；合并后 Frontend SUCCESS。合并后 Native 尚待终态。


### 2026-12-12 合并后 main Native CI 终态补记

- main SHA：`de826ddddfd92edc59e73d9baab1ca510f5b2711`。
- 合并后 Native workflow run `48942581333` 已终态：Windows desktop installer job `150530822887` SUCCESS；Android ARM64 ephemeral-signed smoke APK job `150530823130` SUCCESS；Android upgrade-compatible signed release job `150530824106` SKIPPED（既有签名 Secrets / workflow 条件）。Native workflow 适用检查终态 SUCCESS。
- 合并后 Frontend workflow run `48942581365`：Unit/build job `150530823037` SUCCESS；Browser E2E job `150530823301` SUCCESS；workflow SUCCESS。
- Live acceptance run `48942581343` 保留 FAILURE：唯一失败为既有 `src/technical-state/real-data.calibration.live.test.ts` 多 ETF BOLL historical calibration；Eastmoney/Tencent HTTP 503，Baidu ETF 前复权序列按不复权契约拒绝；4 个常规 calibration tests PASS。此失败不属于当前 ETF Scanner MACD 条件筛选流程，也不作为相同 503 的重复重跑理由。
- PR #213 exact-head Frontend / Native 均 SUCCESS，PR 已 squash merge；main 当前 SHA 与合并提交一致。
- 阶段结论不变：P1 PASS；P2 首轮全池取数 PASS、增量刷新 8 只样本 PASS；P3 日/周/月逐根对照 8 只样本 PASS（非全池）；P4 现有配置 UI / evaluator / 本地重算路径已存在，但本地实际用户 FilterConfig 缺失，真实用户条件 MATCH / NO_MATCH 仍 MISSING；P5+ 按依赖顺序 HOLD。


### 2026-12-12 P4 真实验收缺陷修复并行批次启动

- 验收依据：本地真实 Tauri WebView2 对官方 ETF 池快照 `asOf=2026-12-11`、`1719` 行执行临时日线 `DIF>0` 条件；原 FilterConfig 不存在，测试后已删除临时键并确认 IndexedDB 键集恢复。行情域请求 0 次，Fund / Trade / PriceSnapshot 写入 0 次，快照未修改。
- P4 原结果：MATCH=0、NO_MATCH=0、UNJUDGEABLE=1719；独立逐行复算为 MATCH=458、NO_MATCH=1224、UNJUDGEABLE=37。反证仅在内存把状态替为 active 后，生产 adapter 得 MATCH=397、NO_MATCH=1052、UNJUDGEABLE=270。结论：readiness 的资产状态门与正式 ETF 池状态模型冲突；adapter 的统一 requiredBars 门也遮蔽逐周期 evaluator 的历史不足分类。
- 按 §4.5 澄清：ETF `instrumentStatus=unknown` 仅表示状态未获可靠来源证实，不得推断为 active；但它不能单独阻止独立有效的 ETF MACD 技术计算。stale / suspended / delisted 仍阻止执行；股票 unknown 仍阻止股票 readiness。UI 保留 unknown 标签，不改写证券状态。
- 并行工作流 A：分支 `fix/p4-etf-unknown-status-readiness-20261212`，基线 `de826ddddfd92edc59e73d9baab1ca510f5b2711`；修改 `strategy-readiness.ts`、`strategy-readiness.test.ts`、`etf-strategy-adapter.test.ts`。只调整 ETF unknown 状态门及相应测试，保留股票、stale、suspended、delisted 门。
- 并行工作流 B：分支 `fix/p4-period-specific-readiness-floor-20261212`，同一基线；修改 `etf-strategy-adapter.ts`，新增独立回归文件 `etf-strategy-period-readiness.test.ts`。通用 readiness 仅检查存在可用指标证据（requiredBars=1）；各周期 minBars 继续由既有 `evaluateRow` 分别执行并按既有三值逻辑合并。没有改变用户配置、历史门槛、MACD 算法或 Provider。
- 两分支文件所有权不重叠，可分别运行 exact-head CI；完成后小批量集成并验证合并后 main SHA。
- 当前状态：两个分支已创建并提交代码；CI / 运行验收待 exact-head 终态，暂不标 PASS。没有增加产品功能或额外运行时依赖。


### 2026-12-12 P4 修复批次 CI 轮询与兼容性修正

- PR #214 / 分支 `fix/p4-etf-unknown-status-readiness-20261212`，exact head `f36e64bf573c2fa39cd8ffae030836e9fa872c58`：Frontend Unit/build job `150551363687` terminal SUCCESS；Browser E2E job `150551363982` 当时 IN_PROGRESS；Native Windows `150551363897` 与 Android ARM64 smoke `150551364072` 当时 IN_PROGRESS；signed release `150551365742` SKIPPED。不得提前将完整 CI 标 PASS。
- PR #215 初始 head `6b90fb62d77db8bf3ee24f63afd422cfe3528da4`：Frontend Unit job `150551370142` FAILURE，62 个测试文件中 61 passed / 1 failed；全量用例 597 passed / 1 failed / 10 skipped。唯一失败为既有 `etf-strategy-adapter.test.ts` 仍要求统一 readiness 的 `INSUFFICIENT_HISTORY` 原因。新逻辑已经进入逐周期 evaluator，返回 `FILTER_DATA_UNJUDGEABLE`，暴露了诊断兼容性要求，不是新回归断言应被删除。
- PR #215 已在其独占文件 `etf-strategy-adapter.ts` 内补回逐周期诊断：对启用周期汇总 `INSUFFICIENT_HISTORY:period=available/required`，不恢复全局门槛；新增测试同步断言 `INSUFFICIENT_HISTORY:daily=159/160`。当前修正 head：`1817e239d0ade1d3af686b50bc8723857bf744de`；新 exact-head CI 尚待终态。
- 两条工作流仍按独立文件所有权推进；PR #214 未包含 PR #215 文件，PR #215 未修改 PR #214 所属测试文件。没有删除或放宽已有断言。


### 2026-12-12 P4 双分支 exact-head CI 最新轮询

- PR #214 当前 head `f36e64bf573c2fa39cd8ffae030836e9fa872c58`：Frontend run `48948961302` Unit/build `150551363687` SUCCESS、Browser E2E `150551363982` SUCCESS；Native run `48948961326` Windows `150551363897`、Android ARM64 smoke `150551364072` 仍 IN_PROGRESS；签名升级 release SKIPPED。PR #214 尚未集成。
- PR #215 当前 head `8f5ae304318f0afc332041e4246a6c1af765df4c`：上一 exact head `1817e239d0ade1d3af686b50bc8723857bf744de` 的单测发现一个历史诊断断言差异：混合周期存在一个不足周期时，现有契约仍要求 `FILTER_DATA_UNJUDGEABLE`，不应被改成整体历史不足。
- PR #215 最新实现已限制诊断变化范围：仅当所有启用周期均因 barCount / period status 历史不足而无法判断时，返回逐周期 `INSUFFICIENT_HISTORY`；混合周期仍保留 `FILTER_DATA_UNJUDGEABLE`。对应修订在独占文件 `etf-strategy-adapter.ts`，不触碰 PR #214 的测试文件。
- PR #215 最新 exact-head CI：Frontend run `48949162823` Unit/build job `150552000611` SUCCESS，Browser E2E `150552000450` IN_PROGRESS；Native run `48949162804` Windows `150552000481`、Android ARM64 smoke `150552000336` IN_PROGRESS；signed release `150552001696` SKIPPED。
- 两个批次均尚未取得各自 Native + Frontend 全部必需 job 终态，不合并、不标 P4 PASS。PR #214 与 #215 的文件变更清单无重叠。


### 2026-12-12 P4 修复批次最新 head 状态（诊断边界收紧后）

- PR #214 head `f36e64bf573c2fa39cd8ffae030836e9fa872c58`：Frontend run `48948961302` Unit/build + Browser E2E 均 SUCCESS；Native run `48948961326` Windows job `150551363897`、Android ARM64 smoke `150551364072` 仍 IN_PROGRESS；签名升级 release SKIPPED。
- PR #215 head 已更新至 `9ebf7d94cf664e8a3b618e0881d2c4fc92fae66a`，仅再次收紧 `etf-strategy-adapter.ts` 的原因分类：`unavailable/data_error` 不得被错误标注为 `INSUFFICIENT_HISTORY`；只有 `insufficient_history`，或 `ready` 但低于该周期 minBars，才计入历史不足。仍要求所有启用周期都历史不足时才汇总为 INSUFFICIENT_HISTORY；混合周期仍保留 FILTER_DATA_UNJUDGEABLE。
- PR #215 前一 head `8f5ae304318f0afc332041e4246a6c1af765df4c` 的 Frontend Unit/build 已 SUCCESS：63 test files passed / 9 skipped，598 tests passed / 10 skipped；生产 build SUCCESS。但此 head 已被 `9ebf7d94` 替代，不能代替最新 head 验收。
- PR #215 最新 exact-head runs：Frontend `48949309800`（Unit/build `150552466987` QUEUED；Browser E2E `150552467318` IN_PROGRESS）；Native `48949309792`（Windows `150552466888` QUEUED；Android ARM64 smoke `150552467101` IN_PROGRESS；signed release `150552467961` SKIPPED）。
- 两 PR 尚未合并；需等待各自最新 head 的 Frontend + Native 适用 job 终态成功，再小批量按非重叠文件集成；合并后仍须核对 main SHA 并验证 main 自动 CI。P4 全池真实 Tauri 验收尚待本地组合 worktree 回报。


### 2026-12-12 P4 结项与 P5 分组 / 元数据取证集成（main `021a23a`）

本节为追加记录，不覆盖上文历史记录与失败证据。

#### 已合并批次（四个 PR，exact-head CI 后小批量集成）

| PR | 内容 | 合并提交 | 文件范围 |
|---|---|---|---|
| #214 | ETF `unknown` 状态不再阻断技术计算 | `3a3e9c436c1b2c325f2e5c21bc32cd06c9b64238` | `strategy-readiness.ts` + 两个测试 |
| #215 | 各周期独立执行 `minBars` 历史门槛 | `32bf83081eb44a8a556224ef264d516cebfd234c` | `etf-strategy-adapter.ts` + 独立测试 |
| #216 | P5 分组显示与 React key 修复 | `4aabae68205ea986cb945a0b1bdfdf4d9440e925` | 仅 `ScannerPage.tsx`、`e2e/scanner.spec.ts` |
| #217 | 交易所元数据取证 | `56b8a24239d0fe61e6784f66875d65cf49ad3b5d` | `docs/evidence/p5-exchange-metadata/` |
| #218 | 基金正式文件取证 | `fe853134cdd27d88340761fe4f02502bc8cc2c63` | `docs/evidence/p5-fund-documents/` |
| #219 | 指数发布机构取证 | `021a23a09e831d1ab89e6a6d9db46da69583e460` | `docs/evidence/p5-index-provider/` |

- PR #216 的 Frontend、Windows、Android ARM64 smoke exact-head 必需 job 均 SUCCESS；Android 签名升级 release 按既有条件 SKIPPED。
- PR #217 / #218 / #219 均为 `docs/evidence` 纯文档，无生产代码改动；各自 Frontend CI 均 PASS。
- main 合并后 Frontend run `48970823301`：Unit/build 与 Browser E2E 均 SUCCESS。
- 未导入任何 indexCode，未修改任何生产元数据，未改变 verification。

#### P4：PASS（结项）

- 本地真实 Tauri WebView 全池验收：**1719 行**，MATCH **397** / NO_MATCH **1052** / UNJUDGEABLE **270**，逐行独立复算差异 **0/1719**；计数和 397+1052+270=1719 等于实际行数。
- 改条件零行情请求、账本实体零写入、原始快照字节未改、临时配置恢复为原状态（原状态为不存在）。
- main Frontend PASS；main Native Windows 与 Android ARM64 smoke PASS；Android 签名升级版 SKIPPED（既有条件）。
- P4 不再标记 HOLD 或 MISSING。

#### P5 UI 子项：PASS

- PR #216 仅两个文件；分组 React key 现含完整六字段（`indexProvider/indexCode/indexMethodologyVersion/returnType/currency/fxHedged`），与 `group-by-index.ts` 权威键一致；组标题显示方法版本。
- 分组视图逐只展示 `strategyType` / `replicationMethod`；缺失或 unknown 显示「未核实」，不按名称或代码前缀推断；平铺列表列结构不变。
- E2E `e2e/scanner.spec.ts` 12 passed；全量测试 603 passed / 0 failed / 10 skipped；生产 build PASS。
- **UI 子项 PASS 不等于 P5 整体 PASS。**

#### 修正：元数据字段结论（上级轮汇总有误，按已合并证据纠正）

上一轮汇总曾把 `currency` 记为「0 / 完全没有批量来源」，**该结论错误，现予纠正**。经对已合并的 `docs/evidence/p5-index-provider/` 样本复核，并由协调方以独立请求重新验证中证接口：

- `indexCode` / `indexName`：交易所官方字段可取得 **1693/1719（98.5%）**（SSE `INDEX_CODE` 924/941；SZSE `fund_etf.nhzs` 769/781）。这只是**来源可用率**，不代表生产字段已 verified。
- `indexProvider`：CSI / CNI 主档可归属约 406/498 个去重指数代码；**102 个仍未归属**（第三方或未解析）。
- `currency`：**并非 0%**。CSI 全量目录 3046 行含 `currency` / `currencyEn`（实测 page1 10/10 有值，如 `人民币` / `CNY`），`index-basic-info` 另有 `currencyCn` / `currencyEn`。这是**指数币种**证据，不得与 ETF 交易币种混同。CNI 与第三方覆盖仍不完整。
- `returnType`：**有权威取得路径**。CSI `get-derivative-index` 返回同基准的官方变体代码（`000300` 实测返回 29 个，含 `H00300` / `N00300`），且 `index-basic-info` 的指数全称逐字区分口径（实测：`沪深300指数` = 价格、`沪深300全收益指数` = 全收益、`沪深300净收益指数` = 净收益）。**不得仅凭 H/N/R 前缀自行推断，必须使用官方变体映射与全称文本作为依据。** 该判别属文本判别而非结构化字段，须逐码留存证据。
- `indexMethodologyVersion`：**部分可得**。CSI 编制方案 PDF 有明确版本号或年月；CNI PDF 普遍无版本标记。无版本证据的指数保持缺失，**不得用抓取日期补齐**。
- `fxHedged`：**无独立批量布尔字段**。指数名称中的 `(CNH)` / `LN` / `NY` 标记未经官方语义定义，不得直接转换成 true/false。
- `strategyType` / `replicationMethod`：13 只样本均有基金正式文件证据，批量下载渠道存在；但**全池字段提取、覆盖率与错误率尚未验收**。不得声称全池 PASS。

#### P5 阶段状态：MISSING

- 结论不是「完全没有元数据可用」，而是：**已有多项字段的权威来源和可自动化路径，但 P5 六字段分组键尚未达到全池可核验覆盖，生产接入也尚未实施。**
- 因此 P5 仍为 MISSING。**不得把「来源已发现」写成「数据已导入」**，也不得据此放宽六字段分组门槛或把 `verification` 从 `pending` 提升为 `verified`。
- 下一步是「生产接入代码级范围与验收条件」的只读审计（见本轮交付，不含代码改动）；实际导入需单独授权。

### 2026-12-12 P5 元数据生产接入审计：补充勘误（生产 SZSE 端点不含 nhzs）

本节纠正上一条 P5 记录中一处易被误读的表述，并记录生产接入的真实前提。追加，不覆盖历史。

- 上一条记录写「SZSE `fund_etf.nhzs` 769/781」为来源可用率，**表述正确但不完整**：`nhzs` 来自 `CATALOGID=fund_etf` 报表，而**生产代码当前抓的是 `CATALOGID=1000_lf`**。
- 实测（2026-12-12，两个 host 均验证）：
  - `fund.szse.cn` / `investor.szse.cn` 的 `CATALOGID=1000_lf`（生产现用）：每页 20、共 55 页，字段 `dqgm,glrmc,jjjcurl,jjlb,ssrq,sys_key,tzlb,zxjjjz` — **不含 `nhzs`**。
  - 同两 host 的 `CATALOGID=fund_etf`：每页 10、共 79 页，字段 `cxjqhq,dlqs,dqgm,glrmc,kzjcurl,nhzs,sys_key,zxjjjz` — 含 `nhzs`，但**不含 `jjlb` / `tzlb` / `ssrq` / `jjjcurl`**。
  - 两个 host 的 `fund_etf` 首行 byte-identical、recordcount 均 781、subname 均 `2026-12-11`。
  - 分页大小不可调：`pageSize` / `pagesize` 参数实测被忽略。
- 影响：`fund_etf` **不能替代** `1000_lf`（后者提供 ETF 校验 `jjlb`、分类 `tzlb`、上市日期 `ssrq`、名称 `jjjcurl`）。接入 SZSE indexCode 的真实最小路径是**新增一次 `fund_etf` 抓取（79 个请求）并按 ETF 代码合并**，而不是仅改 normalize。每轮扫描将额外产生 79 个交易所请求，需在验收中显式计入。
- 另纠正一处审计过程错误：本轮早前的只读审计曾引用 `manual-scan.ts:209`、`official-scan-universe.ts:31` 等行号，这些行号来自本机 `D:/fund-boll-ledger` 的旧检出 `044f5d6`（该检出不含 `official-scan-universe.ts`），**不是 origin/main `021a23a`**。origin/main 的实际行号为 `manual-scan.ts:551`、`official-universe.ts:255/282/283`；`official-scan-universe.test.ts` 在 origin/main **确实存在**（184 行 4 例，PR #208 引入）。以 v2 审计文档为准。
- 生产接入的实际代码范围（仅 indexCode/indexName、verification 仍 pending）：`official-universe-fetch.ts`（新增 fund_etf 抓取与合并）+ `official-universe.ts`（normalize 接收映射、nhzs 首 token 解析）+ 两个测试文件。`types.ts` / 分组键 / 分组门 / 存储 schema 均不需改。
- 本轮仍未授权、也未实施任何生产代码改动；`verification` 保持 `pending`，P5 仍为 MISSING。

### 2026-12-13 P5 并行证据与 SZSE 生产补充接入批次（远端复核）

本节追加记录，不覆盖此前历史状态。所有结论绑定下列实际提交与 exact-head CI。

#### 已集成到 main

| PR | 交付 | 分支 head | 合并提交 | 状态 |
|---|---|---|---|---|
| #220 | SZSE 官方 `fund_etf` 报表补充 `benchmark.indexCode/indexName`；主名单仍以 `1000_lf` 为准 | `4d80b34753cc644b75d501e0593b707bba238d0b` | `876952033b217db6555769877395874e5714cad4` | 已合入 |
| #221 | 498 个去重指数代码的 provider / currency / returnType 官方覆盖明细 | `7233e984c348b190955da1be49b10d3070ed251a` | `ec8f067ced27bbba291d8685a2afe3075833a3d1` | 已合入 |

#220 的 exact-head Frontend（run `49042627232`）Browser E2E 与 Unit/build 均 SUCCESS；Native（run `49042627240`）Windows installer 与 Android ARM64 smoke 均 SUCCESS；Android upgrade-compatible signed release 按既有签名条件 SKIPPED。

#221 的 exact-head Frontend（run `49041013824`）Browser E2E 与 Unit/build 均 SUCCESS。

#### #220 实际落地范围与运行证据

- 生产调用链已从 `fetchOfficialEtfScanUniverse` 启用补充适配器；主名单仍来自 SSE 与 SZSE `1000_lf`，另抓 SZSE `fund_etf` 79 页，仅提取 `nhzs` 后按 ETF 六位代码合并。
- 首次运行请求 79 页，映射 769/781；12 条无指数关联记录保留缺失。相同源端日期再次扫描 0 个补充请求；日期变化重新抓取 79 页。
- 缓存仅在补充源日期与主名单 `1000_lf` 源端日期完全相同时可用；不一致、分页不完整或请求失败不得使用旧缓存，失败时保留主名单扫描结果。
- 仅填充 `benchmark.indexCode/indexName`；不改 `types.ts`、`group-by-index.ts`、六字段分组门、`verification`、DB version 或账本实体。
- 真实 Tauri WebView2 证据：扫描池 1719 行；同日期缓存命中 0 请求；过期缓存重抓 79 请求；账本 funds/trades/snapshots 均为 0；样本 verification 仍 pending。
- `nhzs` 实测存在数字、字母数字、纯字母及“代码+名称”形态。使用保守 token 解析避免丢弃 135 个非六位官方代码；不得把它们强制截断或按名称另作推断。

#### #221 官方字段覆盖实测

498 个去重指数代码：provider 已归属 412（CSI 342、CNI 70），86 个第三方或未解析；currency 有官方值 342；上证结构化标志支持 returnType 54；本批次 methodologyVersion 未逐 PDF 提取（0）。这些均为证据覆盖，不代表生产字段已导入。未知值仍保持 null，不按 ETF 交易币种、代码前缀或抓取日期推断。

#### P5 当前状态

- P5 UI：PASS（既有结论不变）。
- SZSE `indexCode/indexName` 生产补充接入：代码批次已合入；等待合并后 main 的 Frontend E2E 与 Native 终态后，才将该子项提升为 PASS。
- P5 整体：MISSING。六字段全池证据与生产接入仍未完成；`verification` 仍必须按六字段证据门保持 pending，缺证不可升级。
- #222 全池正式文件可用性报告：1719/1719 有招募说明书，1718/1719 有产品资料概要，查询失败 0；但当前 PR 把两个 `__pycache__/*.pyc` 运行生成物提交进仓库，且分支落后最新 main。已在 PR 评论要求只删除这两个字节码文件、rebase 到最新 main、保留 JSON/脚本/README 原证据并对新 head 重跑 Frontend CI；修复前不合入。

#### 合并后 main CI（本记录写入时）

main 最新 SHA 为 `ec8f067ced27bbba291d8685a2afe3075833a3d1`。#220 代码合并提交 `876952033b217db6555769877395874e5714cad4` 的 main push Frontend run `49044409153`：Unit/build SUCCESS，Browser E2E IN_PROGRESS；Native run `49044409186`：Windows installer、Android ARM64 smoke IN_PROGRESS，签名升级版 SKIPPED。#221 最新 main push Frontend run `49044414552`：Unit/build SUCCESS，Browser E2E IN_PROGRESS。不得以进行中 job 标记 main CI PASS。

#### 并行下一批（不改生产字段和验收门）

- 工作线 A：全池正式文件字段提取。只在 `docs/evidence/p5-fund-documents/field-extraction/` 新增证据和可复跑脚本，覆盖 `strategyType/replicationMethod`；每条结果必须保留 ETF 代码、官方 PDF URL、文件标识或版本、页码、原文摘录与字段判定。不得按基金名称推断，不重新发起已经完成的 1719 只公告可用性查询。
- 工作线 B：指数六字段官方证据补全。只在 `docs/evidence/p5-index-provider/coverage_by_code.json` 的独立增量输出目录新增脚本和结果；复用 498 码清单与已固化官方响应，重点完成 CSI 派生指数 29 变体的官方全称/收益口径映射、币种、provider 和方法 PDF 正文版本提取。CNI PDF 未明确标注版本的继续留空；第三方机构必须有其自身官方来源证据。
- `fxHedged` 在没有官方明确布尔字段及定义前保持 MISSING/null；不把名称标记自动翻译成 true/false。
- 两工作线文件所有权隔离；均为证据工作，不改 `src/`、分组键、verification 门槛、数据库、MACD、扫描器 UI 或用户功能。



### 2026-12-13 P5 并行批次续审：#223 证据纠偏、#224 合并、#225 方法学回退探测

本节追加，不覆盖历史记录。

#### main 与已合并证据批次

- 当前 main：`c9c0c721e143a0e49dfdfc1a5a76fa5da6f43c68`。
- PR #222 已清理两个 pyc 后合并（main 先前 SHA `1f89032de83f0a6f2ce441fe2cec40656eee41cd`）。
- PR #224（head `97723f4d63b478dbadc947a4f25a8c8c83210e67`）已 squash 合并为 `c9c0c721e143a0e49dfdfc1a5a76fa5da6f43c68`；exact-head Frontend Unit/build 与 Browser E2E SUCCESS；合并后 main Frontend run `49051416436` 的两个 job 均 SUCCESS。
- #224 只增加 `docs/evidence/p5-index-provider/field-completion/` 证据、脚本和 README；无生产文件改动。字段结果仍为 provider 412/498、currency 342/498、returnType 412/498、methodologyVersion 51/498、fxHedged 0/498。

#### PR #223 真实差异修复及验收状态

- 原 head `baf46eafa96832ad6231fe289f0e6a20500f122a` 经远端检查发现两个证据表达缺陷：1719 个池记录中只有 1718 份产品资料概要实际存在；代码 158067 的公告索引无产品资料概要；另有 1440 条原文摘录超过 README 声明的 140 字。
- 在原 PR 分支直接修复，未新建分支、未改生产代码：新 head `1eb73474eb3da8027ac4b7b3ef24d38561850e23`。结构化证据明确区分 universe rows=1719、实际 PDF=1718、158067 缺概要；1548 条摘录检查最大长度 140，完整 match 原文保留。
- 因 #224 随后合入，PR #223 分支已基于最新 main `c9c0c721e143a0e49dfdfc1a5a76fa5da6f43c68` 重放，当前 head 为 `a3cff5272d56dde8821567e8883cfff974c2a311`，与 main ahead 1 / behind 0，仍仅修改三个 field-extraction 证据文件。
- 新 head run `49051618402` 第一次尝试：Unit/build SUCCESS；Browser E2E FAILURE（68 个用例中 67 PASS、1 FAIL）。唯一失败为既有 `e2e/app.spec.ts:15`「空状态引导创建第一只基金」，在点击“新增基金档案”时 30 秒超时；其余 67 个用例均成功。失败发生于原有应用端到端测试，不涉及本 PR 三个证据文件。
- 已只重跑失败 Browser E2E job（run attempt 2），当前仍 IN_PROGRESS；不得用第一次旧 head 或 attempt 1 的结果判定该 head PASS。PR #223 暂不合并，等待 attempt 2 终态；如再次失败，优先提取 trace/error-context 定位，不改业务行为、不放宽测试超时。

#### 新并行工作线 B2：PR #225

- 新分支：`audit/p5-sse-methodology-fallback-20261213`。
- PR #225 head：`7885847d0773bb70316aa6e162f7a68fe950bdc2`，base `c9c0c721e143a0e49dfdfc1a5a76fa5da6f43c68`，仅新增 `docs/evidence/p5-index-provider/sse-methodology-fallback/` 下的 Python 探测脚本与 README。
- 探测策略：一次调用 SSE 官方 `DB_SZZSLB_ZSLB` 全量目录；只下载其中有 methodologyName 且现有版本缺失的 CSI / CSI+CNI 代码 PDF；限制为 SSE 官方域名、单线程、请求间隔 1.5 秒；403/429 立即停止；临时 PDF 始终删除；输出独立 JSON，不覆盖 #224 canonical 数据。
- 该脚本尚待本地 AST 检查、3 只 PDF smoke 和受控全量取证；目前不能声称任何新增 methodologyVersion 覆盖。
- PR #225 exact-head Frontend Unit/build SUCCESS，Browser E2E IN_PROGRESS；未合并。

#### 当前阶段状态与并行边界

- P5 UI：PASS（既有结论）。
- 已合并元数据来源与文件证据：按本台账列出的真实覆盖数记录；这些证据仍不代表生产字段导入。
- P5 整体：MISSING；verification 仍 pending；六字段分组键和门槛未改变。
- 不新增产品功能；所有未完成工作仅限 docs/evidence 独立路径。下一批仍可将 prospectus follow-up、SSE methodology fallback、third-party publisher evidence 三线分配到不同 worktree / 不同文件目录；不可同时改同一文件。任何无官方依据的字段继续留空。


### 2026-12-13 P5 并行批次最新集成状态（#223 合并、#225/#226 新分支）

本节为追加状态，不覆盖历史。生产实现、分组门和 verification 不在本批次修改范围内。

#### 当前 main 与正式集成

- main 当前 SHA：`25f36601cf7a0302a0f41f67d92c8333628292c6`。
- PR #223 已按 exact head `a3cff5272d56dde8821567e8883cfff974c2a311` 合并，squash commit 即 main `25f36601cf7a0302a0f41f67d92c8333628292c6`。
- #223 最终 exact-head Frontend run `49051618402` attempt 2：Unit/build SUCCESS，Browser E2E SUCCESS。attempt 1 的单例首屏点击超时已通过只重跑失败 job 在相同 SHA 上复验；没有改测试、延长超时或修改应用行为。
- #223 只改 `docs/evidence/p5-fund-documents/field-extraction/` 三个证据文件。当前字段覆盖仍为 strategyType 173/1719、replicationMethod 1375/1719；1719 个 ETF 记录中实际解析产品资料概要 1718 份；158067 缺概要并显式标记；1548 条摘录最长 140 字。
- 合并后 main Frontend run `49052458366` SUCCESS。

#### PR #225：SSE 方法学 PDF 回退探测

- 分支 `audit/p5-sse-methodology-fallback-20261213`，最新 head `a92f3a6c2883c9a48b8c507c053feb5dcfb2d5bf`，base main `25f3660`。
- 仅新增 `docs/evidence/p5-index-provider/sse-methodology-fallback/` 的探测脚本和执行边界说明，无生产代码。
- 脚本先检查 PyMuPDF 可用，再请求一次上交所官方 `DB_SZZSLB_ZSLB` 目录；只处理精确匹配且缺 methodologyVersion 的 CSI / CSI+CNI 指数官方 PDF；单线程 1.5 秒间隔；遇 403/429 立即停止；临时 PDF 删除；输出独立结果文件，不覆盖 #224 canonical coverage。
- 修复了一个本地依赖安全问题：缺少 PyMuPDF 时应在任何 PDF 请求前退出，而不是下载后才发现 blocked。
- 最新 exact-head Frontend run `49052692129`：Unit/build 与 Browser E2E 均 IN_PROGRESS（本台账记录时）。本地 AST、3 只 PDF smoke 和完整受控取证尚未执行；methodologyVersion 覆盖不得据此增加。

#### PR #226：第三方发布机构候选交叉表

- 分支 `audit/p5-thirdparty-index-provider-20261213`，最新 head `438b00cb253b8588be46b075c2781448ec58c1d8`，base main `25f3660`。
- 仅新增 `docs/evidence/p5-index-provider/third-party-publisher-coverage/` 三个文件；候选清单锁定上游三个输入文件 Git blob SHA。
- 在 canonical 498 指数码的 86 个 provider unresolved 中，基于交易所清单代码/名称及发布机构官方 URL，建立 **23 条候选**；余下 63 条保持 unresolved。
- 每条候选状态均为 `REQUIRES_REVIEW_NOT_CANONICAL`。DAX / NDXTMC 只有交易所侧裸代码，必须人工复核；带 `.MI` 后缀的 MSCI 代码也保留后缀与官方数字代码来源差异，不可自动提升 canonical provider 字段。
- 最新 exact-head Frontend run `49052759097`：Unit/build 与 Browser E2E 均 IN_PROGRESS（本台账记录时）。没有更新 `coverage_by_code.json` 或生产 metadata。

#### P5 当前裁定

- P5 UI：PASS（既有状态）。
- 已合并的策略/复制方式证据和指数 metadata 证据只代表各字段当前覆盖情况，不代表生产数据已导入。
- P5 整体：MISSING。
- `benchmark.verification` 仍 pending；六字段分组门不变；`fxHedged` 仍 0/498，不得由 CNH/LN/NY 等名称片段推断。
- 本批新增工作均为 docs/evidence；没有新增产品功能，也没有修改 MACD、Provider、复权口径、数据库、账本或扫描 UI。



#### 2026-12-13 09:xx PT — exact-head 修正记录（覆盖本节上一轮 IN_PROGRESS 的 head 记录）

- PR #225 分支的第一轮提交 `d6342c6` 已因执行器预检修正被后续提交替代；当前 exact head 为 `a92f3a6c2883c9a48b8c507c053feb5dcfb2d5bf`，base 为 main `25f36601cf7a0302a0f41f67d92c8333628292c6`。Unit/build SUCCESS；Browser E2E IN_PROGRESS。该 head 的探测脚本在发出任何 PDF 请求前检查 PyMuPDF 可导入，防止无解析器仍批量下载。
- PR #226 的登记 JSON 已增加三份输入文件的 Git blob SHA；当前 exact head 为 `438b00cb253b8588be46b075c2781448ec58c1d8`，base 同为 main `25f3660`。Unit/build SUCCESS；Browser E2E IN_PROGRESS。候选清单仍 23 条，全部 REQUIRES_REVIEW_NOT_CANONICAL；canonical provider 未升级。
- 上述两个 PR 的 E2E job 在本次轮询时仍运行中；不得以旧 head/attempt 的 SUCCESS 代替当前 SHA 的 E2E 终态。
- 本地执行器下一批应在独立 worktree 并行运行 #225 的 AST + 3-PDF smoke/受控全量取证，以及 #226 的离线 crosswalk 生成/一致性检查。二者输出目录不重叠。Python 运行必须设置 PYTHONDONTWRITEBYTECODE=1 且使用 -B；不得安装新依赖、绕过 WAF 或修改生产源文件。


#### 2026-12-13 — PR #225 合并与 PR #226 第三方证据复核（本轮增补）

- 主线 main 已从 `25f36601cf7a0302a0f41f67d92c8333628292c6` 前进至 `0fe194e110ec3c2fa434a2ed995a88e424bffab5`。PR #225（SSE 方法学 PDF 回退）已按 exact head `09465f4cb8c8d104cfa777083d75b21883475261` squash 合并；合并提交为 `0fe194e110ec3c2fa434a2ed995a88e424bffab5`。PR exact-head run `49056629207` 的 Unit/build 与 Browser E2E 均 SUCCESS；合并后 main run `49056862708` 两项均 SUCCESS。
- #225 将 canonical `methodologyVersion` 从 51/498 提升为 70/498：SSE 官方 PDF 新增 19 条明确版本（V1.0×9、V1.1×7、V1.2×3），4 条 PDF 无版本标记。23 条均与 canonical CSI code/name 逐码匹配，来源保留官方 URL、SHA-256、页码、摘录；原 `methodology` 首轮 CSI/CNI 证据未被覆盖，回退证据单列 `methodologyFallback`。412 次唯一指数代码尝试数不变，失败数由 361 降至 342。
- PR #226（第三方发布机构候选）已重基到 main `0fe194e110ec3c2fa434a2ed995a88e424bffab5`，当前 head `0c9af4b24484be63031eeb2822989380ade978f0`，OPEN、mergeable；ahead 6、behind 0。变更 9 个文件，全部位于 `docs/evidence/`，没有生产代码或运行时元数据变化。
- #226 将原 23 个第三方候选逐条复核为 20 个官方 provider 有证据、3 个 ChinaBond 代码级官方出处缺失并继续 MISSING。canonical provider 当前拟从 412/498 至 432/498，剩余 66。20 个证据记录包括发布机构角色、官方 URL、指数身份/代码映射和摘录；3 条 ChinaBond 未写入 canonical。
- 对 returnType 按手册重新审查：旧 412 条只有 `official index full name: ...` 字符串，不能证明其收益版本。已撤销这 412 条名称推断，当前只保留 6 条有明确官方收益版本依据：NDX、SPX、DJIA、CSPSADRP、TPX 为 `price_return`，IBOVESPA 为 `total_return`。其余 492 条保持 null/unknown；不能把历史字段有值数误报为经官方口径核实的覆盖率。
- #226 canonical 目标汇总：provider 432/498；currency 342/498（不变）；returnType 6/498（明确来源）；methodologyVersion 70/498；fxHedged 0/498（不变）。3 条 ChinaBond 仍 MISSING，另 63 条 provider unresolved；20 条新增第三方 provider 未纳入本批方法 PDF 尝试。六字段全池核验仍未完成。
- #226 最新 exact-head CI run `49057951022`：Unit/build SUCCESS；Browser E2E IN_PROGRESS（台账更新时）。该 head 未取得 Browser E2E 终态；不得拿较早 head 的 SUCCESS 代替。离线合并器 `merge_third_party_publisher_coverage.py --check` 尚需在本地专用 worktree 实跑，不能以脚本存在替代运行结果。
- P5 裁定维持：P5 UI 既有 PASS；P5 整体 MISSING；`verification` 仍 pending；六字段分组门未修改。没有新增产品功能，没有修改 MACD、数据 Provider、复权口径、数据库、账本数据或扫描 UI。


#### 2026-12-13 — PR #226 exact-head CI 终态补记

- PR #226 当前 exact head `0c9af4b24484be63031eeb2822989380ade978f0`，base main `0fe194e110ec3c2fa434a2ed995a88e424bffab5`；PR 仍 OPEN、mergeable。
- Exact-head Frontend run `49057951022` 已终态 SUCCESS：Unit tests and production build SUCCESS；Browser end-to-end regression SUCCESS。
- CI 通过不替代离线合并器的实际运行。合并前仍须在本地专用 worktree 执行两个 Python AST + `--check`，并核对 diff 仅 `docs/evidence/`、工作区 clean；没有完成该本地验收前不合并 PR #226。
- P5 仍 MISSING；本记录不改变 `verification`、六字段分组门或任何生产功能。


#### 2026-12-13 — PR #226 最新 exact-head CI 终态（幂等校验修复后）

- PR #226 当前 exact head：`a8af376f3a3912786252f08c56df3866b8240d44`；base main：`0fe194e110ec3c2fa434a2ed995a88e424bffab5`；PR OPEN、mergeable，ahead 7 / behind 0。
- 最新 exact-head run `49058357531`：Unit tests and production build SUCCESS；Browser end-to-end regression SUCCESS。此前 `0c9af4b2` 和 `5e2fc6f6` 等较早 head 的 CI 不替代当前 head 结果。
- 本次 head 修复 `merge_third_party_publisher_coverage.py` 的幂等校验：可识别 main 基线中 412 条名称推断待撤销记录，也可识别 PR 目标中已撤销、summary 已记 412 的状态；不接受部分撤销状态。
- 合并前本地验收尚未执行：必须在 `D:\fund-boll-ledger-p5-thirdparty` 的当前 head 上运行两个 evidence merge 脚本的 AST 与 `--check`；在本地结果 PASS 前保持 PR OPEN。
- 当前证据汇总（仅证据覆盖，不是生产字段导入）：provider 432/498；currency 342/498；明确收益口径 returnType 6/498；methodologyVersion 70/498；fxHedged 0/498。此前 412 条只由指数全称缺少全收益/净收益词语推断的 `price_return` 已撤销，其余未知值保持 null。
- P5 整体 MISSING；`verification` pending；六字段 grouping gate 不变；未修改产品功能、生产代码、数据库、MACD、Provider 运行时或扫描 UI。

### 2026-12-13 P1 live-source network split and independent evidence capture

本节为追加记录，不覆盖既有阶段状态、历史差异数据或验收门槛。

- 代码基线 main：`0fe194e110ec3c2fa434a2ed995a88e424bffab5`。本轮只在既有分支 `ci/p1-live-universe-audit-20261210` 修正 P1 专项测试与临时 live-audit workflow；最新提交 `4b999a418b6a1eccc4a43642dfa943e26fc1eb42`，相对 main ahead 11 / behind 0，差异仅 `.github/workflows/p1-live-universe-audit.yml` 与 `src/etf-screener/official-universe-reconciliation.live.test.ts`。未修改生产行情、扫描池、缓存、MACD、数据库或 UI。
- 测试由原先顺序执行并在最终报告之前短路，改为 SSE/SZSE 官方组合与 Eastmoney 独立并行取数（`Promise.allSettled`）。每个成功来源分别记录 requestedAt / fetchedAt、分页、总数、唯一代码及逐代码记录；失败来源输出完整错误和网络 cause。任一必需来源失败仍为 FAIL；没有放宽断言，也没有将失败改为 skip。
- workflow 仅由相关代码 push 或手动触发；无 schedule。live 测试日志在失败时仍上传 artifact。依赖安装 `npm ci` 在 GitHub runner 成功。
- GitHub runner run `49084667410`（head `f2f7d7a89e8ae5a606a3967f2574145cfe3baaf9`）观察到 Eastmoney 主源可达：`push2.eastmoney.com`，15 页，1430 条 / 1430 唯一代码；同一 run 的 SZSE 请求 IPv4 连接超时、IPv6 网络不可达，故整个官方快照未取得。
- 最新逐代码输出版本 run `49084911827`（head `4b999a418b6a1eccc4a43642dfa943e26fc1eb42`，attempt 1 与 2 均 FAIL）：GitHub runner 对 SZSE `fund.szse.cn` 发生 IPv4 `ETIMEDOUT`、IPv6 `ENETUNREACH`；Eastmoney 在该次时窗返回 `HTTP 502`（delay mirror）。该 run 没有形成完整来源行清单，不能用于差异计数。
- 用户本机报告：`push2.eastmoney.com` 与 `push2delay.eastmoney.com` 均 Schannel 连接被关闭（HTTP 000），且原脚本未打印来源元数据。该结果证明本机 Eastmoney 连接失败；不据此补写本机 SSE/SZSE 的页数或行数。
- 当前证据说明两个来源的可达性随网络出口和请求时窗变化：至少一个 GitHub runner 时窗取得 Eastmoney 完整 1430 条；本机报告为 Eastmoney 不可达；GitHub runner 的 SZSE 官方接口多次不可达。不同时间/网络获取的清单不得伪称同步快照。
- **P1 状态仍 IN_PROGRESS；本次 P1-LIVE 验收为 FAIL/BLOCKED。** `common`、`officialOnly`、`eastmoneyOnly` 与重复代码差异尚无同一可用批次的完整证据，不能标记 P1 PASS。官方名单成员不推断为在市；`listingStatus` 继续 UNKNOWN。
- 下一步按同一 live 测试在官方源可达的本机网络上采集 SSE/SZSE 逐代码记录；在 Eastmoney 可达的 runner 时窗采集 Eastmoney 逐代码记录；保留各自 requestedAt / fetchedAt 和源端 snapshotDate，再执行离线代码集合对账并显式标注非同步时间边界。不得换用未授权第三方源、代理或推断分类/状态。

#### 2026-12-13 — P1 live-capture exact-head build and Eastmoney source artifact

- P1 专项分支最新 head 更新为 `0ba18c176b215a99f3542be7a589562195f57771`，相对 main `0fe194e110ec3c2fa434a2ed995a88e424bffab5` ahead 12 / behind 0；仍仅修改 P1 live workflow 与 live test 两个文件。
- 对逐代码采集字段进行 TypeScript 类型复核，修正为真实类型 `listingStatus: 'unknown'`；live workflow 增加 `npm run build`。Exact-head run `49085257064`：`npm ci` SUCCESS，TypeScript + production build SUCCESS。
- 同一 run 的 live test 为 FAIL，原因是官方 SZSE 请求网络不可达（IPv4 `ETIMEDOUT 114.94.127.138:443`，IPv6 `ENETUNREACH`）；Eastmoney 主列表来源 fulfilled，`https://push2.eastmoney.com/api/qt/clist/get`，15 页 × 100，1430 rows / 1430 unique / 0 duplicate。requestedAt `2026-12-13T08:06:38.757Z`，fetchedAt `2026-12-13T08:06:49.003Z`，source snapshotDate null。
- 已将这次 Eastmoney 单源 normalized row capture（code/name/exchange，1430 条）保存至 `docs/evidence/p1-live-reconciliation/2026-12-13-eastmoney-push2-1430.json`。该文件记录 workflow run `49085257064`、exact commit 与采集时间；仅为交叉核验输入，不是官方池，也未写入生产数据。
- 本文件只有 Eastmoney 单源数据；当前 runner 没有 SSE/SZSE 完整快照。因此 `common` / `officialOnly` / `eastmoneyOnly` 仍未计算，不能把 1430/1430 的单源完整性当作 P1 对账通过。
- 后续本机执行应使用同一 exact-head live test，一次性取得 SSE/SZSE 两份逐代码快照；再与上述 Eastmoney capture 做离线集合对账，明确记录两端 requestedAt / fetchedAt 的时间差。若来源时间不同步，差异项只能作为待核查差异，不能推断为名单缺陷或在市状态。
- P1 仍 IN_PROGRESS；P1-LIVE 整体验收仍 FAIL/BLOCKED。P2/P5 独立分支状态不变；未合并任何 PR。

### 2026-12-13 P1 官方名单与 Eastmoney 离线集合对账补记

本节根据本轮本机真实采集和离线集合比较结果追加；不覆盖历史记录，不改变阶段门槛。

- SSE：requestedAt `2026-12-13T08:25:47.108Z`；snapshotDate null；941 条 / 1 页 / 941 唯一；内部重复 0。
- SZSE：requestedAt `2026-12-13T08:25:47.405Z`；snapshotDate `2026-12-11`；781 条 / 40 页 / 781 唯一；内部重复 0。
- 官方池合计 1,722；SSE 与 SZSE 交叉重复 0。
- Eastmoney：requestedAt `2026-12-13T08:06:38.757Z`，fetchedAt `2026-12-13T08:06:49.003Z`；15 页、1,430 条、1,430 唯一、内部重复 0。对应 GitHub Actions run `49085257064`、代码 head `0ba18c176b215a99f3542be7a589562195f57771`；完整 Eastmoney 单源 1,430 行已保存在 `docs/evidence/p1-live-reconciliation/2026-12-13-eastmoney-push2-1430.json`。
- 离线集合比较：common 1,406；officialOnly 316（SSE 169、SZSE 147）；eastmoneyOnly 24；沪深交叉重复 0。24 条 Eastmoney-only 均为 SH `511xxx` 货币类 ETF；按手册默认货币排除规则，这不是删除官方 ETF 的依据。
- 时间边界：官方请求时间比 Eastmoney 晚 1,148.351 秒；官方完成时间比 Eastmoney 晚 1,144.879 秒，约 19 分钟。SSE 和 Eastmoney 均无源端 snapshotDate，因此不能将这组结果作为同步时点全量差异验收。
- 子项裁定：官方 SSE/SZSE 本机采集 PASS；Eastmoney 单源远端采集 PASS；离线集合对比已计算，但**完整 316 / 24 逐代码差异表未持久化**（临时 artifact 已删除），因此可复核证据仍 MISSING，P1 整体维持 IN_PROGRESS，不能 PASS。
- `listingStatus` 仍为 UNKNOWN；没有因名单成员身份推断 active，也没有改变扫描池。
- 本轮汇总证据文件：`docs/evidence/p1-live-reconciliation/2026-12-13-offline-set-summary.json`。文件仅保存采集元数据和集合计数，不冒充完整逐代码差异清单。下一次本机采集时必须在临时目录删除之前，把逐代码差异清单写入独立证据文件并校验条数及唯一性。



### 2026-12-13 P1 完整逐码差异证据补齐（异步离线对账）

- 新证据提交：`74f7a75fe65ceb6909be2ae65a92b7ca4b33c63c`（推送前 docs 分支 head 为 `a2110579bf60c4746c505080e8d77cd10164d56b`）；证据文件 `docs/evidence/p1-live-reconciliation/2026-12-13-offline-code-diff.json`，UTF-8 文件大小 137,297 bytes，包含 316 条官方独有代码和 24 条 Eastmoney 独有代码的完整逐码记录。
- 数据源计数：SSE 941/941，SZSE 781/781，官方合计 1,722/1,722；Eastmoney 1,430/1,430。common 1,406；officialOnly 316（SSE 169、SZSE 147）；eastmoneyOnly 24，24 条均为 SH `511xxx` 货币类 ETF。
- 唯一性：SSE、SZSE、Eastmoney 内部重复均为 0；沪深跨所重复为 0；officialOnly 316 条和 eastmoneyOnly 24 条各自唯一，合计 340 条无重复。
- 时间边界：官方 SSE 请求比 Eastmoney 晚 2,344.072 秒，SZSE 请求晚 2,344.417 秒；官方完成时间晚 2,340.559 秒（约 39 分钟）。SSE 与 Eastmoney 未提供 source snapshotDate，SZSE source snapshotDate 为 2026-12-11。此证据是异步离线交叉核查，不是同步时点名单验收。
- 未知字段计数：官方全量 1,722 条中 assetClass UNKNOWN 129、marketScope UNKNOWN 793、listingStatus UNKNOWN 1,722、classificationSource 缺失 0；officialOnly 316 条中 assetClass UNKNOWN 127、marketScope UNKNOWN 159、listingStatus UNKNOWN 316、classificationSource 缺失 0。官方名单成员身份不推断 active；不因本次差异修改生产扫描池。
- P1 live Actions run `49085257064` 在该 head 的 npm ci 与生产构建成功，但 GitHub runner 的 SZSE 连接因 IPv4 ETIMEDOUT / IPv6 ENETUNREACH 失败；Eastmoney 取得完整 1,430 条。该网络失败仍保留为失败证据，不能降格为 PASS；本机官方源采集结果作为独立离线证据。
- 子项裁定：完整逐码差异证据由 MISSING 改为 PASS（仅证据落盘与唯一性核验）；官方/Eastmoney 名单异步交叉检查 PASS（非同步）；P1 证券池整体仍 IN_PROGRESS。剩余实质门槛是分类/状态语义和全池实际行情扫描覆盖、逐只失败隔离；不得以名单交叉表替代全池扫描验收。


### 2026-12-13 P2 生产手动扫描路径与旧 live 批处理测试边界复核

- 生产手动扫描入口已核实：`src/App.tsx` 的 `handleRefreshEtfScan` 调用 `runManualEtfScan(signal, onProgress, undefined, filterConfig)`；该函数基线 blob `83f99cdf420080b781fb7e8409ea7685ba629b8a`。
- 生产路径：`fetchOfficialEtfScanUniverse` 形成官方池；当前每批 4 个标的有界执行；报价使用 Eastmoney，必要时回退到带可信时间的 Tencent quote；历史先尝试 Eastmoney，再以完整单源不复权序列竞速 Tencent / BaoStock；历史缓存按代码、交易所、provider、复权、parserVersion 独立隔离，存放在扫描专用 IndexedDB；逐只失败保留为 unavailable 行，取消不发布部分快照。
- `src/etf-screener/scan-batch.live.test.ts` 当前 blob `7a932345d4038040c0b0c2dc3a79471469b8c3a1` 不是上述生产路径：它自行用 Eastmoney clist `b:MK0021,b:MK0022` 获取池、仅请求 Eastmoney `push2his` 的 `fqt=0` 日线、用 `dist-etf-screener/history-*.json` 文件缓存并直接调用 `buildEtfScanSnapshot`。它不经过官方 SSE/SZSE 池、`runManualEtfScan`、生产 IndexedDB 缓存、Tencent/BaoStock 整段回退或生产报价可信时间链。因此其 3 只冒烟或 1,430 只旧批处理结果均不得作为生产手动扫描 P2 全池验收。
- PR #127 的 exact-head Browser E2E run `49079056846`（head `55b58861a00312057ce8688163a09b54018b87ad`）通过 69 项，测试经过生产手动扫描路径验证跨重载 IndexedDB 缓存复用和增量请求；但请求响应由 Playwright fixture 控制，不是实时市场来源，不证明官方全池覆盖或真实 100 月深度。
- 当前可确认的 P2 子项：生产入口与源码链路存在；生产路径确定性 E2E 缓存复用 PASS；逐只失败隔离/取消/来源隔离有单元测试。P2 整体仍 IN_PROGRESS。
- P2 剩余验收：必须在真实 Tauri 运行环境使用用户当前已保存的筛选配置，沿生产“手动刷新扫描”入口对当次官方池实际执行；逐只记录代码、quote/history provider、可信交易日、日/周/月 barCount 与 lastBarDate、状态/失败阶段和原因、缓存 hit/miss、总数/成功/失败/历史不足，保留运行代码 SHA。不得用旧 Eastmoney clist 静态文件管线替代；不得改用户筛选配置、导入账本或启动定时任务。


### 2026-12-13 P1/P2 — SZSE Tauri 生产传输阻断与并行修复

#### 生产失败证据

- 用户在现有生产 Tauri origin http://tauri.localhost 使用已保存筛选配置（月线启用、minBars=100、DIF>0）手动触发一次扫描；运行代码 SHA 为 main 0fe194e110ec3c2fa434a2ed995a88e424bffab5。
- 扫描在 fetchOfficialEtfUniverse 的 SZSE 官方名单第一页请求中失败：fund.szse.cn/api/report/ShowReport/data，底层错误为 error sending request for url。
- 官方证券池阶段失败，进度 0；没有生成快照，也没有进入逐只报价、历史抓取或 IndexedDB 历史缓存阶段。因此 SUCCESS / UNAVAILABLE / INSUFFICIENT_HISTORY、来源分布和 cache hit/miss 均为 MISSING，而不是 0 成功率。
- 本次真实 Tauri P2 生产手动扫描尝试判定 FAIL（运行时传输阻断）；P2 阶段继续 IN_PROGRESS。用户本机 tsc、Vite production build、cargo release build 均 PASS；没有改筛选配置、账本和持仓，没有新增本地分支；原工作区 HEAD/status/worktree 数量恢复一致。

#### 根因定位

- main src/etf-screener/eastmoney-request.ts 原先只将 push2.eastmoney.com 与 push2his.eastmoney.com 路由至 Rust eastmoney_ipv4_fetch。Tauri 下其他域名走 @tauri-apps/plugin-http。
- main src-tauri/src/eastmoney_ipv4.rs 原先仅允许上述两个 Eastmoney 主机；即便 TypeScript 改为调用现有命令，Rust 也会拒绝 fund.szse.cn。
- 因而生产 SZSE 名单请求没有复用现成的 IPv4 固定 reqwest 路径。Node live 在同机可达而 Tauri plugin-http 请求失败，与该运行时路径差异相符。当前能确认的是请求路由差异；是否由 IPv6 地址选择单独造成，仍须真实目标运行时复测确认，不预先声称已验证。

#### 两条互不冲突的并行修复线

| PR | 分支 / exact head | 文件所有权 | 变更 | CI |
|---|---|---|---|---|
| #228 | fix/p1-szse-ipv4-native-transport-20261213 / d3494f64c22497accdd79a78a739b19147c7ecf5 | 仅 src-tauri/src/eastmoney_ipv4.rs | 允许 fund.szse.cn 使用现有原生 IPv4 client；仅允许 /api/report/ShowReport/data 路径；保留 HTTPS/443、系统 DNS IPv4、原始 host/SNI/certificate validation、取消；新增 Rust allowlist/path 测试。 | Frontend run 49096409819 Unit/build SUCCESS、Browser E2E IN_PROGRESS；Native run 49096409805 Windows Rust fmt/unit、Windows build、Android smoke IN_PROGRESS；Android signed release SKIPPED（按现有条件）。 |
| #229 | fix/p1-szse-native-fetch-routing-20261213 / b5bdb8502247c0a64a0fbd47f0f9880a5816126b | 仅 src/etf-screener/eastmoney-request.ts 与 src/etf-screener/eastmoney-request.test.ts | 仅对 SZSE 官方 ETF 报表精确 URL 使用已有 eastmoney_ipv4_fetch；保留 Referer、原有 retry / Retry-After / AbortSignal；SSE 与其他 host/path 不改路由；新增 TypeScript 路由及 allowlist 边界测试。 | Frontend run 49096412487 Unit/build SUCCESS、Browser E2E IN_PROGRESS；Native run 49096412462 Windows Rust fmt/unit、Windows build、Android smoke IN_PROGRESS；Android signed release SKIPPED（按现有条件）。 |

- 两条分支均从 main 0fe194e110ec3c2fa434a2ed995a88e424bffab5 创建，没有文件所有权重叠；无新增依赖、Tauri command、capability、页面、设置、数据源或用户可见功能。未合并，保持 OPEN。
- GitHub Actions exact-head Frontend Unit/build 两个 PR 均 SUCCESS；Browser E2E 与 Native Windows/Android 构建在本次台账追加时仍运行中。终态以准确 head 的 job 结束结果为准。

#### 复测与阶段门槛

- 先要求 #228 Rust allowlist/路径测试、#229 TypeScript 路由测试、两 PR exact-head Frontend/Native CI 全部终态成功；修复合并后用新 main SHA 重新构建真实 Tauri 生产包。
- 再使用用户原有生产 origin 和已保存筛选配置，只手动刷新一次；验收 SSE/SZSE 官方池是否完整解析（SZSE 781 条）、是否进入逐只行情、并记录完整逐只数据与失败原因。不得新增备用证券池、不得降级为 Eastmoney clist、不得跳过 SZSE、不得修改配置来绕开问题。
- 真实 Tauri 请求如果仍失败，下一步采集 native IPv4 DNS 解析地址、HTTP 状态/响应头或 reqwest 底层 cause，区分 DNS 无 IPv4、连接超时、TLS、HTTP 与响应解析；按实际错误修复，不以“换成 IPv4”推断已经 PASS。
- 只有官方两所名单获取成功并进入逐只生产扫描后，才有资格继续核验 P2 的历史深度、provider、缓存及逐只失败隔离。P1 / P2 阶段整体状态暂不升级。


#### PR #228 Rust 编译失败修正（append-only）

- PR #228 初始 head d3494f64c22497accdd79a78a739b19147c7ecf5 的 Native run 49096409805 中，Windows Rust fmt/unit 步骤失败，具体编译错误 E0658：stable Rust 不支持 str::as_str()。失败不是 allowlist 逻辑或第三方网络错误，原始失败记录保留。
- 已在同一 PR、同一 Rust 文件内作最小修正：将 ALLOWED_NATIVE_IPV4_HOSTS.contains(&host.as_str()) 改为稳定的 ALLOWED_NATIVE_IPV4_HOSTS.contains(&host)，无其他逻辑变化。
- PR #228 新 exact head：671f6984e86f57a8c06679a1265db7be7a6da1ef。新 Frontend run 49096845853、Native run 49096845947 均已启动；当前尚无终态，旧 head 的 CI 不覆盖新 head。
- PR #229 head 仍为 b5bdb8502247c0a64a0fbd47f0f9880a5816126b；Frontend run 49096412487 已 SUCCESS，Native run 49096412462 仍运行中。


#### 两个传输修复 PR 的 exact-head CI 进展补记

- PR #229 exact head b5bdb8502247c0a64a0fbd47f0f9880a5816126b：Frontend run 49096412487 已终态 SUCCESS（Unit/build 与 Browser E2E 均 SUCCESS）；Native run 49096412462 的 Android ARM64 ephemeral-signed smoke 已 SUCCESS，Windows desktop installer 的 Test/build 仍 IN_PROGRESS；Android signed release 按现有工作流条件 SKIPPED。
- PR #228 修正后 exact head 671f6984e86f57a8c06679a1265db7be7a6da1ef：Frontend run 49096845853 的 Unit/build SUCCESS，Browser E2E 仍 IN_PROGRESS；Native run 49096845947 的 Windows Rust fmt/unit 与 Android ARM64 smoke 构建仍 IN_PROGRESS，Android signed release 按现有工作流条件 SKIPPED。
- 上述 CI 仅覆盖代码与构建；两个 PR 均保持 OPEN，尚未合并。真实 Tauri 生产 SSE/SZSE 官方池成功抓取和 P2 逐只扫描仍需合并后本地运行证据。

#### PR #228/#229 当前 exact-head CI 轮询（2026-12-13）

- PR #228 最新 head 已从 671f6984e86f57a8c06679a1265db7be7a6da1ef 前进至 4450a23601f7609f4682b676afb083dbf44388f0。本次新增改动仅是同一 Rust 文件的 rustfmt 稳定格式修正；不改变 allowlist、URL path gate、请求、TLS、IPv4、取消或响应逻辑。
- PR #228 新 exact-head Frontend run 49097142292：Unit/build SUCCESS；Browser E2E IN_PROGRESS。Native run 49097142311：Windows Rust fmt/unit IN_PROGRESS、Windows installer 后续步骤未开始；Android ARM64 smoke 正在 Build ARM64 APK；Android upgrade-compatible signed release SKIPPED。不得将前一 head 671f6984 的 CI 结果移作当前 head 终态。
- PR #229 exact head b5bdb8502247c0a64a0fbd47f0f9880a5816126b：Frontend run 49096412487 SUCCESS；Native run 49096412462 SUCCESS（Windows desktop installer 与 Android ARM64 ephemeral-signed smoke 均 SUCCESS）；Android upgrade-compatible signed release SKIPPED。
- #229 暂不单独合并，因为它调用的现有 Rust 原生命令尚未在 main allowlist 中允许 SZSE host。集成顺序固定为：#228 准确 head 的 Frontend + Browser E2E + Native 全部终态成功后先合入 #228；核验新 main CI，再合入独立文件路径的 #229 并核验其合并后 main CI。
- 两 PR 均保持 OPEN；P1/P2 阶段状态不变。真实 Tauri 生产 origin 下 SZSE 781 条完整官方池抓取及后续逐只扫描必须在两个修复集成后的 main 包上重新验收。


### 2026-12-13 — PR #228 已合并；合并后 main 门禁与 #229 集成状态

本节为 append-only 状态记录，不覆盖既有失败证据、阶段状态或验收门槛。

- PR #228（Rust 原生 IPv4 allowlist）以 exact head `4450a23601f7609f4682b676afb083dbf44388f0` squash 合并；GitHub 返回 merge SHA `e3c07083ffc40577e18864857a4d5b7ccbe90b58`。合并后 `origin/main` 已核实为该 SHA。
- PR #228 exact-head CI 的必需 job 均终态 SUCCESS：Frontend Unit/build、Browser E2E、Windows desktop installer、Android ARM64 ephemeral-signed smoke。Android upgrade-compatible signed release 按既有 workflow 条件 SKIPPED。
- 合并后 main 的 Frontend run `49098477914` 与 Native run `49098477909` 均覆盖 merge SHA `e3c07083ffc40577e18864857a4d5b7ccbe90b58`。截至本条记录时：Unit/build SUCCESS；Browser E2E、Windows desktop installer、Android ARM64 smoke 均 IN_PROGRESS；Android signed release SKIPPED。主线验收尚未 PASS。
- PR #229 仍 OPEN，exact head `b5bdb8502247c0a64a0fbd47f0f9880a5816126b` 未变化，GitHub 当前报告 mergeable=true / clean。它只修改 `src/etf-screener/eastmoney-request.ts` 与对应测试；与 #228 的 Rust 文件所有权不重叠。其 PR exact-head Frontend Unit/build、Browser E2E、Windows installer、Android ARM64 smoke 均 SUCCESS；Android signed release SKIPPED。
- 集成顺序不变：先等待 #228 merge SHA 的 Frontend E2E、Windows、Android smoke 全部终态 SUCCESS；再合并 #229；随后必须对 #229 新 merge SHA 的 main push CI 完整验收。PR checks 不能替代合并后 main checks。
- 本次只完成 #228 已批准的 P1 生产传输修复集成；没有更改产品功能、扫描配置、数据源范围、MACD、数据库或用户账本。P1 / P2 阶段状态维持 IN_PROGRESS，不能因传输代码合并或 CI 成功直接升级。
- 两项 main 合并后门禁通过后，仍需用户本机以合并后的 main 构建 Tauri production 包，在 `http://tauri.localhost` 用原保存配置手动刷新一次，验证 SSE/SZSE 官方列表（含 SZSE 781 行）并记录生产逐只扫描证据。真实 Tauri 请求和逐只数据结果目前仍 MISSING。


#### PR #228 merge SHA 的 CI 轮询增补

- 主线仍为 `e3c07083ffc40577e18864857a4d5b7ccbe90b58`，未发生漂移。
- Frontend run `49098477914`：Unit tests / production build SUCCESS；Browser E2E 已转为 SUCCESS。
- Native run `49098477909`：Windows desktop installer 的 Rust fmt/unit 已通过前置步骤，当前处于 `Test and build`；Android ARM64 smoke 已完成环境与工程初始化，当前处于 `Build ARM64 APK`。两项均 IN_PROGRESS，尚无失败 job。
- PR #229 仍 OPEN，head `b5bdb8502247c0a64a0fbd47f0f9880a5816126b`，GitHub 报告 mergeable=true / clean；按既定顺序继续等待 #228 合并后 main 的 Windows 与 Android smoke 终态，不提前合并。


---

### 2026-12-13 — PR #229 合并与 P2 缓存 E2E 同步（最新状态）

本节为 append-only 状态修正；保留此前 #228/#229 的历史过程与失败记录，不将代码合并等同于生产验收。

- PR #229（SZSE 官方 ETF 报表原生 IPv4 精确路由）已以 squash 合并；GitHub 返回 merge SHA：`fa7132875f44bd5c780bb12ceec130f4299b735d`，其第一父提交为 #228 合并后的 main `e3c07083ffc40577e18864857a4d5b7ccbe90b58`。当前 `origin/main` 已核实等于 `fa7132875f44bd5c780bb12ceec130f4299b735d`。
- main 已同时包含两项必要修复：Rust 原生 IPv4 allowlist 允许 `fund.szse.cn`，并将路径严格限制为 `/api/report/ShowReport/data`；TypeScript 仅对该 host + path 调用既有 `eastmoney_ipv4_fetch`。SSE、其他 host 和其他 SZSE path 仍走原有路径；未增加命令、依赖、capability、数据源、页面、设置或用户功能。
- PR #229 exact-head Frontend run `49096412487` 与 Native run `49096412462` 均 SUCCESS；Android upgrade-compatible signed release 按既有 workflow 条件 SKIPPED。
- 合并后 main Frontend run `49100003419` 已 terminal SUCCESS（Unit tests / production build 与 Browser E2E 均 SUCCESS）。合并后 main Native run `49100003373` 最近核查仍 IN_PROGRESS：Windows desktop installer 与 Android ARM64 ephemeral-signed smoke 均运行中；Android signed release SKIPPED。未完成前不得将 main Native 标记 PASS。
- 既有 P2 PR #127（跨重载 IndexedDB 缓存 E2E）已同步到新 main，文件所有权仍只有 `e2e/scanner-cache-integration.spec.ts` 一个新增文件，无生产代码变更。当前分支 head：`ec4cd3286e2933125c1568b41a0c7cb86336c7eb`；第一父提交基于新 main，同树双父提交保留原始测试 head `55b58861a00312057ce8688163a09b54018b87ad`。最新 exact-head Frontend run `49100512061` 正在执行；此前 head `980167f80f054335c71a05fb8b5dc7e3ca56b3b8` 的 run `49100085131` SUCCESS 已被新的历史保全提交取代，不作为当前 SHA 的最终验收。
- #127 保持 OPEN / HOLD。2,400 根合成 weekday bars 只验证生产调用链的分页、跨重载缓存与增量重叠请求，不代表真实市场 100 月历史深度，不替代真实 Tauri 运行。
- 生产手动扫描唯一调用链仍为 `src/App.tsx:handleRefreshEtfScan` → `runManualEtfScan` → 官方 SSE/SZSE pool → 每只 ETF quote/history/provider/cache → snapshot/evaluator。不得使用旧 Eastmoney clist live batch 测试替代。
- 当前真实生产门槛：必须在新 main SHA `fa7132875f44bd5c780bb12ceec130f4299b735d` 构建 Windows Tauri production 包，在原 `http://tauri.localhost` origin、原已保存筛选配置下手动执行一次扫描；核对 SZSE 官方名单能否正常取回，并记录逐只 quote/history provider、可信交易日、日/周/月 barCount 与 lastBarDate、状态/失败原因、缓存 hit/miss 和总数。不得修改用户筛选配置、用户账本、持仓或缓存；不得新增导出/持久化/日志功能；不启动定时任务。
- 本次尚未取得新 main SHA 的真实 Tauri 生产运行证据。P1/P2 整体不得因 PR 合并或 CI 成功自动升级；旧 SHA `0fe194e` 的 SZSE 传输失败记录继续保留，等待上述新 SHA 运行证据作后续裁定。


#### 2026-12-13 exact main / P2 E2E CI 终态补记

- main SHA `fa7132875f44bd5c780bb12ceec130f4299b735d`：
  - Frontend run `49100003419` terminal SUCCESS：Unit tests / production build SUCCESS；Browser E2E SUCCESS。
  - Native run `49100003373` terminal SUCCESS：Windows desktop installer job `151035703961` SUCCESS；Android ARM64 ephemeral-signed smoke job `151035703625` SUCCESS；Android upgrade-compatible signed release job `151035705365` SKIPPED（workflow 既有条件）。
  - Windows job 的 Rust formatting / Rust library tests、Verify upgrade contract、生产打包和 Artifact upload 均 SUCCESS。
  - Windows Artifact `fund-boll-ledger-windows-x64`：artifact id `16670259342`，9,825,412 bytes；Android debug-only artifact `fund-boll-ledger-android-arm64-debug-only`：artifact id `16670378559`，7,792,370 bytes。Android 临时签名 APK 不可作为可升级 release。
- PR #127 当前 exact head `ec4cd3286e2933125c1568b41a0c7cb86336c7eb`：Frontend run `49100512061` terminal SUCCESS（Unit/build、Browser E2E）。该 PR 仍只有 `e2e/scanner-cache-integration.spec.ts` 一个新增文件；无生产代码变更；仍保持 OPEN / HOLD，直到其 P1/P2 阶段依赖门槛满足。
- 代码集成门禁现已满足：#229 已合并，合并后 main Frontend / Native 适用 jobs 均 terminal SUCCESS。剩余阻塞转为本机真实 Tauri 生产 origin 复测，而不是 GitHub CI。
- P1/P2 阶段状态不因 CI 终态成功自动升级。尚未在 main `fa7132875f44bd5c780bb12ceec130f4299b735d` 的 Windows Tauri production 包上取得 SZSE 官方列表成功获取、逐只扫描、provider / 周期历史深度 / cache 证据；不得把 GitHub Windows installer Artifact 当作本机生产运行验收。


---

## 2026-12-13 21:21 UTC+8 — fa713287 Tauri 全池扫描中断与 P2 内存有界修复

### 本机真实运行结果（执行者报告）

- 生产代码 SHA：`fa7132875f44bd5c780bb12ceec130f4299b735d`；origin 为 `http://tauri.localhost`。
- 官方来源获取：SSE HTTP 200，941/941 unique；SZSE HTTP 200，40 页、781/781 unique，源端快照日 2026-12-11；跨所重复 0。SZSE 原生 IPv4 连接解析到 `59.36.189.138:443`。
- 官方池合计 1,719；进入逐只阶段 PASS；进度到 884/1,719，failed=0。随后 Tauri 进程被系统在内存压力下终止，未形成完整 `EtfScanSnapshot`。因此 Provider 分布、逐只周期深度、全池统计和证据文件仍 MISSING；不得把 884 行当作完整交付。
- 中断时部分计数：cacheHits=53、cacheMisses=1,956、cacheErrors=0。这些是中间值，不是全池终值。
- 本次筛选配置摘要：`1ecece02a9628983ec6633aad9dc7d5e5df1bbc3b40818f0ff6f64b02c7e3653`，月线启用。扫描前账本：4 基金 / 3 交易 / 1 价格快照。扫描后复核 UNKNOWN；进程被杀后未取得最终复核。
- 原始中断证据仅在执行者临时目录 `C:\Users\Jerry\.claude\jobs\e17c4833\tmp\retest-interrupted-evidence.json`，SHA256 `14f99a8eaba9a5d38531f0a5d186517fae60459eaf6a635d844c4c0ddc738372`；文件未进入仓库。未生成 `docs/ETF_SCANNER_LIVE_EVIDENCE_20261213_fa713287.md/json`。
- 本机临时 worktree、进程、CDP 9222、Vite 5173 与本轮脚本/日志已按执行者报告清理。主工作区 HEAD `044f5d6...`、14 个未跟踪文件和 worktree 数与运行前一致。执行者报告 `git branch --merged origin/main` 只有 main，因此没有可安全删除的已合并本地工作分支；本地总分支数 19 不等于 19 个分支都应删除。

### 源码根因定位（基于 main fa713287）

- `runManualEtfScan` 原先先通过 `mapLimit` 获取全池 `ScanInputRow[]`，再计算全局 asOf，最后统一调用 `buildEtfScanSnapshot`。
- 每个成功的 `ScanInputRow` 都持有完整 `daily: DailyBar[]`；因此即使网络并发限制为 4，已经完成的 ETF 历史仍留在 `results` 中，直到最慢的最后一只完成。
- 当前每只缓存上限为 2,500 根；1,719 × 2,500 = 4,297,500 根日线对象。该乘积是上界估算，不是实际成功取得的根数，也不是内存字节实测；但足以解释为何并发 4 仍可能出现随完成数持续上升的宿主内存占用。
- 原始中断报告没有 heap dump / working-set 时间序列，因此精确字节峰值、GC 行为和最终系统杀进程策略仍 UNKNOWN。不要把结构性保留证据说成完整的内存剖析。

### 两条互不重叠的 P2 修复分支

**PR #230 — 每只完成后立即压缩历史，不等待全池再计算指标**

- 分支：`fix/p2-stream-compact-scan-results-20261213`
- Base：`fa7132875f44bd5c780bb12ceec130f4299b735d`
- 当前 head：`73e3cba89c6cba65b11efcc341df93a9a88e2531`
- 文件所有权：`src/etf-screener/manual-scan.ts`、`src/etf-screener/scan-engine.ts`、`src/etf-screener/manual-scan.test.ts`。
- Worker 完成单只 ETF 后立即构建现有三周期快照行；批次结果只保留紧凑的 `EtfScanRow` 与交易日期，不再保留每只完整日线数组。全局 asOf 仍在全池完成后确定；日期不同的行统一降为原语义下的 unavailable；失败行、来源、缓存、取消、并发 4 和账本隔离保持不变。
- 新增测试覆盖“一个 ETF 已压缩、另一个仍未完成”及跨 ETF asOf 不一致的原有拒绝语义。
- PR：`#230`。CI runs：Frontend `49115365376`、Native `49115365373`；本记录时 Unit/build 已 SUCCESS，Browser E2E、Windows installer、Android smoke 仍运行中。

**PR #231 — 日线快照移除只读数据的重复数组分配**

- 分支：`perf/p2-zero-copy-daily-snapshot-20261213`
- Base：`fa7132875f44bd5c780bb12ceec130f4299b735d`
- 当前 head：`fea89a35c14e2cd9181c7fd66f685a1bc80d9403`
- 文件所有权：`src/etf-screener/snapshot.ts`、`src/etf-screener/snapshot.test.ts`。
- 日线周期此前复制整个数组 `[...daily]`；MACD 确认选择器只读输入。现在日线路径直接传入 readonly 数组；周/月聚合、收盘确认、MACD 公式和 historyTail 均不变。
- 新增冻结输入回归测试，确保不修改输入序列。
- PR：`#231`。CI runs：Frontend `49115369650`、Native `49115369670`；本记录时 Unit/build 已 SUCCESS，Browser E2E、Windows installer、Android smoke 仍运行中。

- 两个 PR 的文件交集为空；不得把第二项小型优化当作解决全池 OOM 的主修复。主修复是 #230 的结果生命周期压缩。
- 当前两个 PR 均 OPEN，均以旧的同一 main SHA 为基线。必须先按各自 exact head 完成 CI；按小批次顺序集成后，另行核对新 main SHA 的 Frontend/Native CI。
- PR #127 跨重载缓存 E2E 仍 OPEN / HOLD，不与本轮内存修复混为一个批次。

### P2 下一次真实 Tauri 验收策略

- 不清理、不重建、不覆盖 `fund-boll-ledger-etf-history` IndexedDB；中断前已完成标的的逐来源缓存和分页断点应由既有缓存校验后复用。
- 新代码合并后以新 main SHA 生产构建重跑现有手动刷新入口。全池枚举仍为当次官方 SSE/SZSE 名单；此前完成标的从现有有效缓存请求增量尾页，未完成标的按现有断点逻辑续跑。
- 原 FilterConfig 摘要必须与原值一致；用户 Fund / Trade / PriceSnapshot 不得变化。禁止降低周期历史门槛、改变 Provider 顺序/复权口径、增加工作队列/定时任务或新导出功能。
- 记录完整扫描的总时间、进度、working set / private bytes 峰值、逐只 Provider、可信交易日、日/周/月 barCount / lastBarDate、issue、cache hit/miss/error 和最终 snapshot。指标仅作验收观测，不新增产品界面。
- 若仍出现内存终止，保留本轮 partial cache，不清理；基于采样到的 Tauri/WebView working set 与堆增长再做定点修复，不盲目降低并发或改变数据语义。
- 当前 P2 子项结论：官方池获取 PASS；进入逐只阶段 PASS；本轮全池完成与快照 MISSING；P2 整体不能 PASS。


#### P2 内存修复 PR Frontend exact-head CI 轮询补记

- PR #230 exact head `73e3cba89c6cba65b11efcc341df93a9a88e2531`：
  - Frontend run `49115365376`：Unit tests / production build SUCCESS；Browser E2E SUCCESS。
  - Native run `49115365373`：Windows installer、Android ARM64 smoke 尚 IN_PROGRESS；upgrade-compatible Android release SKIPPED。
- PR #231 exact head `fea89a35c14e2cd9181c7fd66f685a1bc80d9403`：
  - Frontend run `49115369650`：Unit tests / production build SUCCESS；Browser E2E SUCCESS。
  - Native run `49115369670`：Windows installer、Android ARM64 smoke 尚 IN_PROGRESS；upgrade-compatible Android release SKIPPED。
- 两个分支均独立以 main `fa7132875f44bd5c780bb12ceec130f4299b735d` 为基线；文件所有权无重叠。Frontend exact-head 已通过，不代表 Native exact-head 完成，也不代表 P2 真实全池运行通过。


#### P2 内存修复小批次集成：#230 已合入；#231 同步最新 main

- PR #230（逐只完成后立即压缩结果）exact-head Frontend run `49115365376` SUCCESS（Unit/build + Browser E2E）；Native run `49115365373` SUCCESS（Windows desktop installer、Android ARM64 smoke 均 SUCCESS；Android upgrade-compatible signed release 按既有条件 SKIPPED）。
- PR #230 已 squash merge；合并提交与新 `origin/main`：`4306322d3e0f6b774ab62ad5fda97348446a6eda`。核心 OOM 修复已进入主线。
- 合并后 main CI 当前 run：Frontend `49116218256`、Native `49116218265`，本记录时均 IN_PROGRESS。Frontend Unit/build 已 SUCCESS，Browser E2E 仍 IN_PROGRESS；Native Windows installer 和 Android ARM64 smoke 仍 IN_PROGRESS，Android signed release SKIPPED。新 main 必须以这两条 exact-SHA workflow 的终态判定。
- PR #231 原始 head `fea89a35c14e2cd9181c7fd66f685a1bc80d9403` 的 Frontend CI SUCCESS，Android smoke SUCCESS，但 Windows job当时尚运行；为避免拿旧 base CI 代表新基线，已将其同步到 #230 合并后的 main，保留原始分支 head 为第二父提交。
- PR #231 当前 exact head：`dd557481f2566811bdf36281bd7a1a39c85b297c`；compare 新 main：ahead 2 / behind 0；仍只有 `src/etf-screener/snapshot.ts` 与 `src/etf-screener/snapshot.test.ts` 两个文件变化，无文件所有权冲突。新 exact-head Frontend run `49116249388`、Native run `49116249411` 正在执行；旧 head CI 不覆盖新 head。
- PR #231 不阻塞主 OOM 修复；它只消除日线周期的一次冗余数组复制。待新 main CI 和 PR #231 新 exact-head CI 终态成功后，再合入该独立小批次。
- 新 main `4306322d...` 仍未取得 1,719 只生产 Tauri 全池扫描完成证据；本地下一轮必须在新 main 上执行，保留原有 IndexedDB 历史缓存与 FilterConfig，不能把旧 SHA 884/1,719 中断记录或 PR CI 当作 P2 PASS。


#### P2 内存修复 #230 集成后主线与 #231 新 exact-head 门禁（追加）

- PR #230 exact-head 两条 workflow 均 terminal SUCCESS：Frontend `49115365376`（Unit/build + Browser E2E）；Native `49115365373`（Windows desktop installer + Android ARM64 smoke）；Android upgrade-compatible signed release SKIPPED。
- PR #230 已 squash 合并，merge SHA / 当前 main：`4306322d3e0f6b774ab62ad5fda97348446a6eda`。合并后 main 的 Frontend run `49116218256`：Unit/build SUCCESS，Browser E2E 仍 IN_PROGRESS；Native run `49116218265`：Windows installer 与 Android ARM64 smoke 仍 IN_PROGRESS，signed release SKIPPED。必须等待新 main 的完整终态。
- PR #231 已同步到新 main，保留原始 head `fea89a35c14e2cd9181c7fd66f685a1bc80d9403` 为第二父提交；当前 head `dd557481f2566811bdf36281bd7a1a39c85b297c`，compare main ahead 2 / behind 0，修改文件仍仅 `snapshot.ts` 和 `snapshot.test.ts`。
- PR #231 新 exact-head Frontend run `49116249388`：Unit/build SUCCESS，Browser E2E IN_PROGRESS；Native run `49116249411`：Windows installer / Android ARM64 smoke IN_PROGRESS，signed release SKIPPED。旧 head `fea89a35` 的 CI 不覆盖当前新 head。
- 当前 main 的 OOM 主修复已落地，但合并后 main CI 尚未全部终态；P2 全池 Tauri 运行仍 MISSING。下一轮不得在旧 SHA 上重试；待 #231 新 exact-head 和 #230 合并后 main 门禁按既定流程通过，再在其最终 main SHA 上单次真实运行。



#### P2 内存修复两项合并及最终 main 门禁记录（2026-12-13）

- PR #231 已于 2026-12-13T13:57:28Z 合并；PR merge SHA：`bc0b15c632fef768af7afaa2ad7d34ce26e090a9`。
- PR #231 精确 head：`dd557481f2566811bdf36281bd7a1a39c85b297c`。该 SHA 的 Frontend workflow `49116249388`：Unit tests / production build SUCCESS、Browser E2E SUCCESS；Native workflow `49116249411`：Windows desktop installer SUCCESS、Android ARM64 ephemeral-signed smoke SUCCESS；Android upgrade-compatible signed release SKIPPED（按既有工作流条件）。
- PR #231 相对已集成 #230 的 main 差异仅 `src/etf-screener/snapshot.ts` 与 `src/etf-screener/snapshot.test.ts`。日线周期直接复用只读输入数组，不再创建重复的全量日线数组；周/月聚合和 MACD 计算语义不变。
- 当前 main / merge SHA：`bc0b15c632fef768af7afaa2ad7d34ce26e090a9`。此提交包含 #230 的逐只 ETF 完成即压缩完整日线结果，以及 #231 的日线只读零复制优化。
- 新 main exact-SHA workflows：Frontend run `49118396008`、Native run `49118396018`。本次台账追加时两组 workflow 均 IN_PROGRESS；须继续轮询到终态。不可拿 PR head CI 或旧 main CI 代替该 SHA 的最终门禁。
- P2 真实运行结论仍为：官方 SSE/SZSE ETF 池 1,719 项获取 PASS；此前生产 Tauri 扫描在 884/1,719 中断；本次新 main 的完整 1,719 项扫描、最终 EtfScanSnapshot、全量逐只 Provider / barCount / lastBarDate 证据仍 MISSING。不得把代码合并、单元测试、浏览器 E2E 或 CI 绿灯上升为 P2 PASS。
- 本次报告的主机资源快照：总物理内存 13.86 GB、空闲 1.16 GB、commit 余量约 7 GB；用户进程（Chrome、WSL、其他 Claude 实例）未被关闭。主机资源不足是当前生产全池验收的执行门禁，不是扫描代码功能缺陷。待资源门禁满足后，必须在上述最终 main SHA 上按标准 `npm ci` + `scripts/build-windows.ps1` 构建生产 Tauri，保留原 IndexedDB 历史缓存与 FilterConfig，执行现有手动刷新，并保存 5 秒间隔内存样本和完整扫描证据。
- 不清理 `fund-boll-ledger-etf-history`，不改变 ETF 池范围、Provider 顺序、复权口径、历史资格门槛、并发和 MACD 语义；不增加 UI、定时任务、通知、导出或其他产品功能。
- 状态：#230 合并 PASS；#231 合并 PASS；#231 exact-head CI PASS；最终 main CI UNKNOWN（运行中）；P2 全池真实 Tauri 扫描 MISSING。



#### P2 最新生产失败复现与 SZSE 原生 IPv4 修复批次（2026-12-13）

- 生产基线：main `bc0b15c632fef768af7afaa2ad7d34ce26e090a9`；该 SHA 的 Frontend run `49118396008` 与 Native run `49118396018` 均 terminal SUCCESS，Windows / Android 构建产物已由本机生产 Tauri 实际运行。
- 本机生产 Tauri 两次手动刷新均在 SZSE 官方 ETF 列表第 1 页失败，请求 URL：`https://fund.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1000_lf&TABKEY=tab1&selectJjlb=ETF&PAGENO=1`。原生 reqwest 报泛化 `error sending request for url`；同机 `curl -4` 对同一 URL 返回 HTTP 200（观察到 IPv4 `113.108.107.138`），默认 IPv6 请求为空响应。两次都没有进入 ETF 逐只行情阶段：池总数在本次 Tauri 运行未成功取得，完成 0、失败 0、最终 `EtfScanSnapshot` MISSING。
- 本轮 5 秒内存采样 616 样本：Tauri 主进程 Working Set 峰值 43.0 MB / Private 7.2 MB；WebView2 Working Set 峰值 143.7 MB / Private 209.1 MB；最低系统可用物理内存 415.6 MB；没有 OOM。由于扫描没有进入逐只阶段，该样本不能证明 1,719 只全池时的峰值内存。
- 数据隔离 PASS：FilterConfig 摘要运行前后均为 `1ecece02a9628983ec6633aad9dc7d5e5df1bbc3b40818f0ff6f64b02c7e3653`；Fund / Trade / PriceSnapshot 数量保持 4 / 3 / 1；未清理 `fund-boll-ledger-etf-history`，未更改筛选配置和账本数据。
- PR #232：`https://github.com/just2512/fund-boll-ledger/pull/232`；工作分支 `fix/szse-ipv4-bounded-retry-20261213`；基线 `bc0b15c632fef768af7afaa2ad7d34ce26e090a9`；当前精确 head `9810c602d0b31bd827936ed4062998c65b12dbcc`。生产文件所有权仅 `src-tauri/src/eastmoney_ipv4.rs`；独立回归测试 `src-tauri/src/eastmoney_ipv4_retry_tests.rs` 已通过 PR #233 合并进入该工作分支，最终候选仅修改这两个文件。
- 修复范围：按系统 DNS 返回顺序保留 IPv4 地址并去重；每个 reqwest client 只 pin 一个 IPv4 地址，确保重试实际切换边缘 IP；最多尝试 3 个 IPv4 地址；每次发送保留 reqwest 完整 error source chain；单节点 connect/send 限时 3 秒，以便三个候选在现有 TypeScript 12 秒页面超时内完成；保留原 HTTPS hostname / TLS SNI / 证书校验与 AbortSignal 取消。只对现有 GET 请求生效。
- 明确不变：ETF 官方名单 URL / 参数 / 解析与校验、行情 Provider 顺序、来源和复权契约、历史缓存、缓存键、分页、并发、MACD 公式及筛选门槛、UI、账本结构和任何用户可见功能均未改变；没有引入自动调度、通知、导出或其他功能。
- PR #232 exact head `9810c602d0b31bd827936ed4062998c65b12dbcc`：Frontend run `49124962325`，Unit/build SUCCESS、Browser E2E SUCCESS；Native run `49124962343`，Windows Rustfmt + `cargo test --lib` SUCCESS，Windows installer 与 Android ARM64 smoke build 在本记录时 IN_PROGRESS；Android signed release SKIPPED。不得把先前 superseded head 的 CI 当作当前 head 结果。
- 下一验收顺序：先等待 #232 当前精确 head 的 Windows installer 与 Android ARM64 smoke 全部 SUCCESS；合并后核对新 main SHA 的 Frontend / Native CI；仅在最终 main 生产 Tauri 上先单次调用现有原生 SZSE 请求验证第一页（含 Referer），HTTP 200 且报表分页元数据可解析后，再启动现有手动全池扫描。若单页仍失败，保存每个 attempted IPv4 和完整 source chain，禁止启动 1,719 全池扫描。单页通过也不等于 P2 PASS，完整快照与逐只历史证据仍必须真实落盘。
- P2 状态：历史完整全池扫描 MISSING；本轮官方池生产请求 REJECT；SZSE 修复 PR #232 IN_PROGRESS；P2 整体 IN_PROGRESS，不得宣称 PASS。



#### P2 SZSE 原生 IPv4 修复合入记录（2026-12-13）

- PR #232：`https://github.com/just2512/fund-boll-ledger/pull/232`，已于 2026-12-13T15:07:20Z squash merge。
- PR exact head：`9810c602d0b31bd827936ed4062998c65b12dbcc`；merge SHA / 新 main：`771511fc86e0b9c60552bf0d075d0d5f1e35e36f`。
- 文件范围：`src-tauri/src/eastmoney_ipv4.rs`（生产原生 IPv4 请求路径）及 `src-tauri/src/eastmoney_ipv4_retry_tests.rs`（同 crate Rust 回归测试）；PR diff 只有这两个文件。
- PR exact-head CI：Frontend run `49124962325` Unit/build SUCCESS + Browser E2E SUCCESS；Native run `49124962343` Windows desktop installer SUCCESS（含 Rustfmt + `cargo test --lib`）、Android ARM64 smoke SUCCESS；Android signed upgrade-compatible release SKIPPED（既有条件）。
- 合并后 main exact SHA `771511fc86e0b9c60552bf0d075d0d5f1e35e36f`：Frontend run `49125665291` QUEUED；Native run `49125665239` IN_PROGRESS（本条追加时）。必须以该 main SHA 的完整 Frontend / Native 终态作为最终代码门禁。
- 修复行为：尊重系统 DNS 返回顺序、筛选并去重 IPv4；逐地址 pin 独立 reqwest client，保证实际切换 IP；最多三次不同 IPv4；单次发送 3 秒超时，使三次尝试落在原有 12 秒 TS 页面预算内；保留 reqwest source chain、已尝试地址、原域名 TLS SNI / 证书验证和取消行为。
- 独立回归测试已经在 Native `cargo test --lib` 门禁执行并通过，覆盖 DNS 顺序 / IPv4-only / 去重 / 最多三次 / 第一地址失败切至第二地址 / 全部失败 / 预取消 / 嵌套 error source。
- 本修复不改变名单 API / 查询参数 / Referer、名单解析与分页、Provider 顺序、来源与复权、历史缓存、缓存键、并发、MACD、FilterConfig、账本 schema 或 UI；无新增用户可见功能。
- 下一步严格分两段：① 等待 merge main 的 exact-SHA Frontend / Native 两组 CI 终态 SUCCESS；② 使用新 main 的生产 Tauri，先单次请求现有 SZSE 官方列表第一页，核验 HTTP 200、响应解析和分页元数据，再启动现有全池手动扫描。单页成功只关闭传输门禁，不代表全池 P2 PASS。
- 旧 main `bc0b15c6...` 的两次生产失败记录继续有效：都发生在 SZSE 第1页，扫描完成 0、最终快照 MISSING。此前 616 次 5 秒内存采样的内存峰值不能代表全池运行；1,719 项最终快照 / 逐只历史 / Provider / barCount / lastBarDate / cache hit-miss 仍 MISSING。



#### P2 两条独立工作线同步推进：原生 IPv4 修复与缓存持久化 E2E（2026-12-13）

- 当前 main：`771511fc86e0b9c60552bf0d075d0d5f1e35e36f`（PR #232 合并后）。
- 主线 Frontend run `49125665291`：Unit/build SUCCESS、Browser E2E SUCCESS，workflow terminal SUCCESS。
- 主线 Native run `49125665239`：Windows desktop installer、Android ARM64 smoke 在本记录时 IN_PROGRESS；Android upgrade-compatible signed release SKIPPED。只有 Native terminal SUCCESS 后才允许本地生产 Tauri 单页实连。
- P2 独立测试分支 PR #127：未修改生产代码；仅 `e2e/scanner-cache-integration.spec.ts` 一文件。覆盖 2,400 根确定性 fixture 分页（1,000 + 1,000 + 400 + 空终止页）、应用 reload 后 IndexedDB 缓存命中，以及仅请求增量重叠窗口。
- PR #127 已从旧 head `ec4cd3286e2933125c1568b41a0c7cb86336c7eb` 同步到新 main，保留原测试历史为第二父提交；新 head `1634b751db2d56394206fca5b8e460d33db27409`，对 main ahead 6 / behind 0，改动文件仍只有该 E2E 测试。
- PR #127 新 exact-head Frontend run `49126076834`：Unit/build SUCCESS；Browser E2E IN_PROGRESS。旧 head run `49100512061` SUCCESS 不覆盖新 head。
- PR #127 继续 OPEN / HOLD：只证明 mock fixture 下的生产调用链、分页与 IndexedDB 持久化行为，不是实时行情或真实月线历史深度证据；不得因其 CI 通过而越过 P1 集成门禁或宣布 P2 PASS。
- 并行边界：PR #232 生产文件已合并；PR #127 仅 E2E 测试文件，无生产文件交集。两个 CI 批次并行执行；生产 Tauri 真实验收仍需按“Native CI → SZSE 单页实连 → 全池扫描”依赖顺序。
- 当前阻塞与解法：本轮代码问题已通过 #232 提供有界 IPv4 逐地址切换和完整 reqwest 错误链；剩余不是再开代码分支，而是等待最终 main Native CI，然后在本机通过现有 `eastmoney_ipv4_fetch` IPC 单独请求 SZSE 第 1 页，确认 HTTP 200、JSON 元数据可解析和已尝试 IPv4 列表。单页通过后才启动全池手动刷新；失败则据实际 attempted IPv4 和 source chain 定点修复。
- 状态：#232 merge PASS；main Frontend PASS；main Native IN_PROGRESS；PR #127 exact-head Unit/build PASS / Browser E2E IN_PROGRESS / PR HOLD；生产 SZSE 单页 MISSING；全池扫描 MISSING。



#### P2 并行 CI 终态补记（2026-12-13）

- main `771511fc86e0b9c60552bf0d075d0d5f1e35e36f` Frontend run `49125665291` terminal SUCCESS：Unit tests / production build SUCCESS；Browser E2E SUCCESS。
- 同一 main SHA 的 Native run `49125665239` 在本次检查时仍 IN_PROGRESS：Windows desktop installer 的 Test and build、Android ARM64 ephemeral-signed smoke 的 Build ARM64 APK 均在运行；Android signed upgrade-compatible release SKIPPED。不得将 PR #232 exact-head Native SUCCESS 代替 main merge 后 Native run。
- PR #127 当前 exact head `1634b751db2d56394206fca5b8e460d33db27409` 的 Frontend run `49126076834` terminal SUCCESS：Unit/build SUCCESS；Browser E2E SUCCESS。
- PR #127 相对 main `771511fc...` ahead 6 / behind 0，变更仍仅一个测试文件 `e2e/scanner-cache-integration.spec.ts`；内容覆盖 fixture 分页、重载后 IndexedDB 缓存命中和增量重叠请求。
- PR #127 继续 OPEN / HOLD。测试是确定性 fixture，不证明真实交易所历史深度；当前 P1 仍 IN_PROGRESS，不得因该 PR 绿灯合并越过阶段门禁。
- 下一步：等待 main Native run `49125665239` terminal SUCCESS；之后用该 SHA 对应生产 Tauri 首先单测现有 native SZSE 第 1 页请求，记录 HTTP status、JSON pagination metadata、resolvedIpv4 / attempted addresses 与完整错误链。单页通过后再执行现有全池手动刷新；失败则只对实测 DNS 地址与底层错误做定点修复。
- 当前状态：#232 merge PASS；main Frontend PASS；main Native IN_PROGRESS；#127 exact-head CI PASS / integration HOLD；生产 SZSE 单页 MISSING；P2 全池完整扫描 MISSING。



#### P2 SZSE IPv4 修复最终 main CI 终态与构建产物（2026-12-13）

- 最终 main：`771511fc86e0b9c60552bf0d075d0d5f1e35e36f`（PR #232 merge SHA）。
- main exact-SHA Frontend run `49125665291`：terminal SUCCESS；Unit tests / production build SUCCESS；Browser E2E SUCCESS。
- main exact-SHA Native run `49125665239`：terminal SUCCESS；Windows desktop installer SUCCESS；Android ARM64 ephemeral-signed smoke SUCCESS；Android signed upgrade-compatible release SKIPPED（既有条件未启用）。
- Windows CI artifact：ID `16681510399`，名称 `fund-boll-ledger-windows-x64`，大小 9,816,272 bytes，未过期。它包含该 main SHA 构建的 `fund-boll-ledger.exe` 与 NSIS installer；本地正式验收优先使用此产物，不重复执行 Cargo 编译。
- Android smoke artifact：ID `16681402109`，名称 `fund-boll-ledger-android-arm64-debug-only`，大小 7,795,907 bytes；仅一次性 smoke，不具备升级兼容性，不作为用户升级包。
- PR #127 的 exact head `1634b751db2d56394206fca5b8e460d33db27409` Frontend run `49126076834` terminal SUCCESS（Unit/build + Browser E2E）；compare main ahead 6 / behind 0，唯一差异文件为 `e2e/scanner-cache-integration.spec.ts`。该 PR 仍 OPEN / HOLD，不得在 P1 gate 前集成。
- 当前远端 P2 代码 / CI 门禁：PASS。实际生产通路尚待本机验收：必须先对生产 Tauri IPC `eastmoney_ipv4_fetch` 请求 SZSE 第 1 页，校验 HTTP 200、`metadata.pageno/pagesize/pagecount/recordcount/subname` 与 `data.length`；将 `resolvedIpv4` 和运行错误完整留证。此单页通过只关闭传输门禁，并非全池 PASS。
- 单页通过后执行现有手动扫描 1,719 项，保留 IndexedDB 历史缓存与 FilterConfig；记录各只来源、barCount、lastBarDate、cacheHits/cacheMisses/cacheErrors、最终 asOf / EtfScanSnapshot 和 5 秒内存采样。若单页失败，不启动全池；使用返回的实际 IP 尝试顺序和完整 source chain 继续定点排查。
- 不改变 Provider 顺序、复权口径、历史门槛、并发、MACD、FilterConfig、缓存 schema、UI 或任何产品功能。
- 当前状态：#232 merge PASS；main Frontend PASS；main Native PASS；#127 exact-head CI PASS / OPEN-HOLD；SZSE 生产单页 MISSING；P2 真实全池扫描 MISSING。



#### P2 SZSE same-IP connection-close reproduction and Windows system TLS candidate (2026-12-13)

- Production baseline remains main `771511fc86e0b9c60552bf0d075d0d5f1e35e36f`; Frontend run `49125665291` PASS and Native run `49125665239` PASS from the previous round.
- Latest exact production Tauri page-1 smoke returned `valid=false`; it did not receive HTTP 200. Actual resolved / attempted endpoint: `59.36.189.138:443`, one attempt out of one because system DNS returned only one IPv4 A record.
- Full error chain supplied by the local run: `请求失败：所有 IPv4 节点尝试均失败（尝试 1/1）：59.36.189.138:443: error sending request for url (https://fund.szse.cn/api/report/ShowReport/data?...PAGENO=1) -> client error (SendRequest) -> connection closed before message completed`.
- Same host/IP control: `curl -4 --resolve` to `59.36.189.138` and `113.108.107.138` returned HTTP 200; omitting User-Agent also returned HTTP 200. The prior user report did not provide `curl.exe -V` TLS backend output, so curl success alone does not prove which TLS stack it used.
- The previously merged #232 address fallback behaved as designed. It cannot switch to a second endpoint when only one A record is returned. Repeating the same IP in the Rust layer is not selected as the first fix because the existing TypeScript transient retry wrapper already retries a failed idempotent transport request; stacking additional same-IP retries would multiply the request budget without addressing a deterministic backend mismatch.
- PR #234: `https://github.com/just2512/fund-boll-ledger/pull/234`; branch `fix/szse-windows-schannel-transport-20261213`; base main `771511fc86e0b9c60552bf0d075d0d5f1e35e36f`; exact head `8d452a5c6f306eaea847f0917246933fb83deb8c`; 3 files only: `src-tauri/Cargo.toml`, `src-tauri/src/eastmoney_ipv4.rs`, `src-tauri/src/eastmoney_ipv4_retry_tests.rs`.
- Code scope: Windows selects reqwest native TLS / Schannel only for `fund.szse.cn`; existing Eastmoney quote/history hosts explicitly remain Rustls; Android and all non-Windows builds remain Rustls. Original URL, Referer, IP pinning, hostname/SNI and certificate verification, GET semantics, timeout and cancellation remain unchanged. No UI, provider, cache, data schema, MACD, concurrency or new product behavior.
- Platform-specific unit coverage asserts that Windows chooses Schannel only for SZSE and Rustls for both Eastmoney hosts; non-Windows asserts Rustls for every allowlisted host.
- Exact-head CI triggered: Frontend run `49129568771`, Native run `49129568804`; both IN_PROGRESS at this ledger update. This candidate must also commit the Cargo.lock actually generated by Windows Cargo before merge; do not hand-write transitive package versions or checksums.
- Local run safety: the failed one-page probe did not start the ETF full-pool scan; 1,719 total, per-symbol results, Provider distribution, bar depth, cache counts and final snapshot remain MISSING. Memory peak for the scan is also MISSING because no scan ran. FilterConfig digest remained `1ecece02a9628983ec6633aad9dc7d5e5df1bbc3b40818f0ff6f64b02c7e3653`; Fund/Trade/PriceSnapshot remain 4/3/1 at pre-scan observation; post-close re-read is UNKNOWN. No cache/ledger/config mutation was reported.
- Required next gate: PR #234 Windows Cargo resolution + Rust unit tests + Windows installer SUCCESS; Android ARM64 Rustls-only build SUCCESS; Frontend CI SUCCESS; Cargo.lock update committed; then merge and verify new main exact-SHA CI. After that, repeat exactly one production Tauri SZSE page-1 IPC request while capturing `curl.exe -V` as diagnostic context. Only HTTP 200 plus parse-valid pagination metadata permits the 1,719-item scan.
- Status: #232 IPv4 fallback implementation PASS; latest production SZSE page-1 request REJECT; PR #234 implementation IN_PROGRESS; PR #234 exact-head CI IN_PROGRESS; Cargo.lock update MISSING; full pool scan MISSING; P2 overall IN_PROGRESS.



#### 2026-12-14 P2 全池真实扫描完成及性能优化并行批次

- 本节追加并校正旧记录，不删除此前 1,719 项、PR #234 未合并等历史状态。当前实现基线为 main `b0fe3e6b6b0898f6d4c7452660cf216cbbcbab38`；PR #234 已合并。用户提供的 exact-SHA CI：Frontend run [49139528342](https://github.com/just2512/fund-boll-ledger/actions/runs/49139528342) SUCCESS；Native run [49139528266](https://github.com/just2512/fund-boll-ledger/actions/runs/49139528266) SUCCESS。
- Windows 产物：EXE SHA256 `3a6929367460fe8d779f03a582e707ff1582c94d37c41bc38fa92c1010387762`；Installer SHA256 `a17d07a91ed1951e38fc56294772431efa18015b31d5590063e20b6a0f25a4c3`；Tauri origin `http://tauri.localhost`。
- PR #234 Schannel 生产 SZSE 单页真实验收 PASS：HTTP 200、`valid=true`、resolved IPv4 `59.36.189.138:443`（1/1）；metadata `pageno=1/pagesize=20/pagecount=40/recordcount=781/subname=2026-12-11`；data length 20；requestId `schannel-szse-page1-1797205244514`。这只证明 SZSE 第一页生产传输和分页元数据可用。
- 全池真实手动扫描已实际完成：实际证券池 / 扫描行 / 唯一代码均为 1,721；`asOf=2026-12-14`，`generatedAt=2026-12-14T02:05:14.026Z`，扫描耗时约 2,253 秒（37 分 33 秒）。这是实测耗时，不应以旧口头估算 75 分钟替代。
- 扫描结果如实保留：daily ready 1,685；请求失败 1（526020，Eastmoney / Tencent / BaoStock 历史均失败）；daily unavailable 2（526020、562630）；daily insufficient_history 34；任一周期 unavailable 5（均在 monthly）。周期状态：daily ready/insufficient/unavailable = 1,685/34/2；weekly = 1,451/268/2；monthly = 844/872/5。月线 minBars=100 是本轮 FilterConfig 的实际门槛，历史不足保持 insufficient，不伪造为 ready。
- Provider 分布：报价 Eastmoney 1,141 / Tencent 579 / missing 1；历史 Eastmoney 1,003 / Tencent 368 / BaoStock 349 / missing 1。
- 缓存统计：hits 3,461 / misses 1,270 / errors 0。缓存已经工作，但该轮仍耗时约 37 分 33 秒；原因待由新性能批次的同日重复扫描复测，不可仅凭缓存 hit 数推算加速倍数。
- 内存（5 秒采样、3,437 样本）：Tauri Working Set 40.0 MB / Private 13.6 MB；WebView2 Working Set 653.0 MB / Private 655.6 MB；最低系统可用物理内存 1,266.2 MB；未发生 OOM。
- 用户数据隔离 PASS：FilterConfig 摘要前后均为 `1ecece02a9628983ec6633aad9dc7d5e5df1bbc3b40818f0ff6f64b02c7e3653`；Fund / Trade / PriceSnapshot `4/3/1 → 4/3/1`；未清缓存、未改条件、未写账本。
- 最终 EtfScanSnapshot 未包含 MATCH / NO_MATCH / UNJUDGEABLE，筛选判定状态保持 MISSING；SSE 原始条数本轮未单独枚举，保持 UNKNOWN；SZSE 页 metadata 证明其该报表记录数为 781；全池扫描总量以本轮实际 1,721 行为准。
- 用户保留的证据文件：
  - `docs/ETF_SCANNER_LIVE_EVIDENCE_20261213_b0fe3e.json`，1,292,949 bytes，SHA256 `749483fcd617b526b55f16ee503bd8949be1c7022cc418b0d75465da3ade4fd5`。
  - `docs/ETF_SCANNER_LIVE_EVIDENCE_20261213_b0fe3e.md`，SHA256 `c7f8bfd1b36ed63f390da54025ec2a8ef8badc16e01d79e20bc6fa09f7756f9c`。
  - 完整快照 `tmp/p2-scan-snapshot.json`，SHA256 `e0bab839f42dc46d98461ff8ffcd00e18a8f7848542922b5059b5b6c2fc4db0e`。
- 本轮本地清理（用户提供）：PID 324 经路径校验后停止；本次相关进程 0；9222/5173 无监听；本轮临时 CI 产物、脚本、日志和采样停止文件已删除；主工作区 HEAD `044f5d6…`、worktree 10 个未变化；未跟踪文件 16（原 14 + 2 个证据文件）；`git branch --merged origin/main` 只含 main，本轮删除已合并分支 0 条。不得据此声称清理了其它未合并分支。

#### 2026-12-14 P2 性能优化批次（保持数据契约不变）

- PR #235 [perf(scanner): reuse IndexedDB history cache connection](https://github.com/just2512/fund-boll-ledger/pull/235) 已 squash merge，merge/main SHA `fff8282feecfac99b91a779f9b23fb44b376c4d4`。精确 PR head `c7394fb29f378ba64195630c625e9abd87c362fa`；Frontend run `49198153896` SUCCESS；Native run `49198153917` SUCCESS（Windows installer / Rust 单测、Android ARM64 smoke；长期签名 release 按既有条件 SKIPPED）。仅修改 `src/etf-screener/history-cache-storage.ts` 和其测试：重复 get/put 复用同一 IndexedDB 连接，versionchange 时关闭并失效；数据库名称、版本、object store、缓存 key / record schema 均未改变。
- PR #236 [perf(scanner): batch quotes and reuse validated history caches](https://github.com/just2512/fund-boll-ledger/pull/236) 当前 OPEN；最新 exact head `fffa8f9ef5ecb605c710f9f54358dc4c500b4638`，base main `fff8282feecfac99b91a779f9b23fb44b376c4d4`。仅修改四个 ETF 扫描源 / 编排 / 对应测试文件；未修改 UI、FilterConfig、账本、缓存 schema / key、Provider 顺序、复权、历史门槛、全局并发或限流。
- PR #236 性能实现范围：
  1. 通过现有 Eastmoney `ulist.np/get` 以 50 只为一批批量获取报价时间 / 名称，1,721 只最多约 35 次批量请求；批量行按交易所 + 代码核对，缺失 / 无可信时间戳 / 整批失败时仅相应证券回退现有单只 quote 请求。批量使用 `f124`（Unix 秒）更新时间字段；`f86` 仍只用于原单只 `stock/get` 路径。批量上限固定为 50，避免依赖未证实的大批量响应上限。
  2. 当同一来源历史缓存完整且满足当前启用周期深度时，优先复用该来源缓存，不再每次都无条件竞速请求多个 Provider；缓存过期时仅刷新所选单一来源，校验重叠数据；冷缓存 / 不足缓存继续走既有验证过的回退路径。严禁混合不同 Provider 的日线。
  3. 同一交易日 15:00 前，只有报价交易日期、缓存 fetchedAt 同日且完整 / 深度充分时才复用历史；15:00 后要求缓存抓取时间不早于 15:00 且 `lastBarDate` 等于报价交易日，否则必须更新历史。该条件防止把盘前 / 盘中缓存当作收盘确认 K 线。
- 关键回归覆盖：批量响应映射 / 重复与非法代码 / 50 只分页 / 部分返回单证券回退 / f124 缺失单证券回退 / 取消；同日 15:00 前缓存复用；15:00 后必须获取当日确认 K 线；保留原缓存、分页、重叠、取消和失败隔离测试。
- 首轮 CI 曾暴露参数顺序、测试工厂漏导入和 TypeScript 联合类型收窄问题，均已根据失败日志修复；旧 SHA 的失败记录不得覆盖最新 SHA 状态。
- 最新 head `fffa8f9e…` 的 exact-head Frontend run `49200370139` 和 Native run `49200370106` 已启动；本次台账写入时两条仍在运行，不标 PASS。等待 E2E、Windows installer / Rust 单测及 Android ARM64 smoke 终态后再集成。
- PR #236 merge 后必须用新 main exact-SHA Windows CI 产物，在保留 IndexedDB 缓存的情况下对同一 1,721 只官方池做第二次同交易日手动扫描，记录 wall time、quote batch 次数 / 单只回退数、K 线历史请求数、Provider 分布、cache hit/miss/error、asOf / EtfScanSnapshot、内存与账本隔离。只有实测结果可用于宣称加速倍数。
- P2 状态边界：全池真实扫描执行 PASS（本轮 1,721 行完整返回，逐只失败 / 历史不足如实保留）；筛选判定状态 MISSING；P1 官方名单 / listingStatus 语义仍 IN_PROGRESS / UNKNOWN；P2 性能加速效果 MISSING（等待 #236 merge 后重复扫描实测）。不得把扫描执行完成升级为所有 ETF 数据 ready 或整个 P0–P4 PASS。



#### 2026-12-14 PR #236 最新 exact-head CI 状态补记

- PR #236 当前 exact head：`693ac9ab738bce959f51325e5bf3ea60ce1424ba`，base main `fff8282feecfac99b91a779f9b23fb44b376c4d4`；差异文件 5 个：四个扫描实现 / 测试文件，以及 `e2e/scanner-manual-refresh.spec.ts`（用于验证批量缺行后回退到单只报价路径）。
- Frontend run [49200911529](https://github.com/just2512/fund-boll-ledger/actions/runs/49200911529)：Unit tests / production build SUCCESS；Browser end-to-end SUCCESS。
- Native run [49200911461](https://github.com/just2512/fund-boll-ledger/actions/runs/49200911461)：Windows Rustfmt + `cargo test --lib` SUCCESS；Windows `Test and build` 仍 IN_PROGRESS；Android ARM64 build 仍 IN_PROGRESS；Android signed upgrade-compatible release SKIPPED（既有条件）。
- E2E 修复依据：首轮在旧测试中发现新增 `ulist.np/get` 未被 stub，导致 159915 通过真实批量路径成功，不再进入原有单只失败回退路径。测试现已显式 stub 批量响应仅返回 510300，漏掉 159915，确认 159915 走原单只 quote 路径并被失败隔离；原断言未降低。
- 当前不集成 PR #236，直到 Native Windows installer 与 Android ARM64 smoke 均 terminal SUCCESS，且精确 head 未变化。



#### 2026-12-14 PR #236 合并及 main CI 复验

- PR #236 [perf(scanner): batch quotes and reuse validated history caches](https://github.com/just2512/fund-boll-ledger/pull/236) 已于 2026-12-14 squash merge。合并前 exact head `693ac9ab738bce959f51325e5bf3ea60ce1424ba`；merge commit / new main `5a4421bf4bb329fc80f9497062b6fc8ef96d40b4`。
- PR #236 exact-head Frontend run [49200911529](https://github.com/just2512/fund-boll-ledger/actions/runs/49200911529) terminal SUCCESS（Unit/build + Browser E2E）；Native run [49200911461](https://github.com/just2512/fund-boll-ledger/actions/runs/49200911461) terminal SUCCESS（Windows installer / Rustfmt / Rust 单测 + Android ARM64 smoke；signed upgrade-compatible release SKIPPED）。
- 合并后 main exact SHA `5a4421bf4bb329fc80f9497062b6fc8ef96d40b4`：Frontend run [49201790313](https://github.com/just2512/fund-boll-ledger/actions/runs/49201790313) Unit/build SUCCESS、Browser E2E IN_PROGRESS；Native run [49201790304](https://github.com/just2512/fund-boll-ledger/actions/runs/49201790304) Windows / Android jobs IN_PROGRESS，signed release SKIPPED。必须以 main SHA 的两条 workflow 终态为准。
- PR #236 实现和边界见上一节。批量报价 call count 与缓存路径优化已经进入 main，但运行时速度提升仍 MISSING，直到新 main Windows CI artifact 上保留 IndexedDB 的同日重复 1,721 只扫描取得真实耗时和请求数。
- PR #127 当前已同步 main `5a4421bf…`，exact head `359e11a7bb13f4b15a712b8f4b95cc990e67ba5a`；compare 9 ahead / 0 behind，唯一差异仍为 `e2e/scanner-cache-integration.spec.ts`；Frontend Unit/build 与 Browser E2E 正在运行。继续 OPEN / HOLD，P1 gate 未通过前不合并。



#### P2 生产全池首轮实扫结果（2026-12-14，main b0fe3e6；性能优化前基线）

- 生产构建基线：main `b0fe3e6b6b0898f6d4c7452660cf216cbbcbab38`；对应 Frontend run `49139528342` SUCCESS、Native run `49139528266` SUCCESS。Windows EXE SHA256 `3a6929367460fe8d779f03a582e707ff1582c94d37c41bc38fa92c1010387762`；Installer SHA256 `a17d07a91ed1951e38fc56294772431efa18015b31d5590063e20b6a0f25a4c3`。
- Schannel SZSE 官方列表第一页实连 PASS：HTTP 200；resolved IPv4 `59.36.189.138:443`；metadata pageno=1 / pagesize=20 / pagecount=40 / recordcount=781 / subname=2026-12-11；data.length=20。
- 全池扫描完整结束：实际官方扫描池 1,721 行、1,721 唯一代码。结果不是“全部行情成功”：daily ready 1,685；请求失败 1（526020，Eastmoney / Tencent / BaoStock 历史请求均失败）；daily unavailable 2（526020、562630）；daily insufficient_history 34。Weekly ready 1,451 / insufficient 268 / unavailable 2；monthly ready 844 / insufficient 872 / unavailable 5（启用的月线 minBars=100 按配置执行）。
- Provider：报价 Eastmoney 1,141 / Tencent 579 / missing 1；历史 Eastmoney 1,003 / Tencent 368 / BaoStock 349 / missing 1。
- 原始运行缓存统计 cacheHits=3,461 / cacheMisses=1,270 / cacheErrors=0；5 秒内存采样 3,437 个样本，Tauri Working Set 40.0 MB / Private 13.6 MB，WebView2 Working Set 653.0 MB / Private 655.6 MB，最低系统可用物理内存 1,266.2 MB，未 OOM。该次扫描 generatedAt=`2026-12-14T02:05:14.026Z`，总耗时 2,253 秒，即 37 分 33 秒。该数值是 PR #235/#236/#239 合并前的实测基线，不代表优化后热刷新耗时，也不是“每次刷新必然耗时”。
- 数据隔离 PASS：FilterConfig digest 前后均为 `1ecece02a9628983ec6633aad9dc7d5e5df1bbc3b40818f0ff6f64b02c7e3653`；Fund / Trade / PriceSnapshot 维持 4 / 3 / 1；未清缓存、未改配置、未写账本。
- 用户提供的本地证据文件：`docs/ETF_SCANNER_LIVE_EVIDENCE_20261213_b0fe3e6.json` SHA256 `749483fcd617b526b55f16ee503bd8949be1c7022cc418b0d75465da3ade4fd5`；`docs/ETF_SCANNER_LIVE_EVIDENCE_20261213_b0fe3e6.md` SHA256 `c7f8bfd1b36ed63f390da54025ec2a8ef8badc16e01d79e20bc6fa09f7756f9c`；完整 snapshot `p2-scan-snapshot.json` SHA256 `e0bab839f42dc46d98461ff8ffcd00e18a8f7848542922b5059b5b6c2fc4db0e`。这些是用户本机保留证据，本条不声称它们已提交到 Git。
- `EtfScanSnapshot` 未包含 MATCH / NO_MATCH / UNJUDGEABLE；本次不推断筛选命中状态，P4 对应验收仍 MISSING。
- P2 子项结论：SZSE 单页传输 PASS；1,721 行全池扫描执行与逐只失败隔离 PASS（保留 1 个源失败、34 条历史不足）；缓存热刷新性能尚未 PASS，必须在保留现有 IndexedDB 的新 main 构建上再次运行全池并记录真实耗时、HTTP 请求计数、历史 provider 调用和 cacheHits/misses/errors。不得清理 `fund-boll-ledger-etf-history`。

#### P2 缓存与批量请求优化集成（2026-12-14）

- PR #235 `perf(scanner): reuse IndexedDB history cache connection`：head `c7394fb29f378ba64195630c625e9abd87c362fa`；merge `fff8282feecfac99b91a779f9b23fb44b376c4d4`。将扫描专用 IndexedDB 连接在读写间复用；DB name/version、store、cache key、schema、验证规则不变。Exact-head Frontend run `49198153896` SUCCESS；Native run `49198153917` SUCCESS。
- PR #236 `perf(scanner): batch quotes and reuse validated history caches`：head `693ac9ab738bce959f51325e5bf3ea60ce1424ba`；merge / main `5a4421bf4bb329fc80f9497062b6fc8ef96d40b4`。Eastmoney quote 使用现有批量接口，每批最多 50 个代码；批量 quote 时间字段逐行校验，缺失项保留既有逐只 fallback；完整、满足要求且符合收盘确认时点的同源日线缓存直接复用；跨日只对选定历史源请求增量重叠，不再每次刷新同时竞速三家历史源。Cold / incomplete cache 仍保留原始回补、provider fallback 和失败隔离。Exact-head Frontend `49200911529` SUCCESS、Native `49200911461` SUCCESS。
- PR #239 `perf(scanner): refresh only dominant stale cache for insufficient history`：head `a195a2200d1246284ae6ddb1d9a378b74cf254e9`；merge / current main `fbafc1acd7da810a923ba44ac2be83968a2a529c`。对所有完整但仍不足 minBars 的 provider cache，仅当某一完整同源序列在 bar 数、lastBarDate 和日期覆盖上严格支配所有竞争缓存时，才更新该主导来源；缓存不齐、无法支配或重叠验证失败仍进入原有 provider race / full refresh。Exact-head Frontend `49220013884` SUCCESS、Native `49220014017` SUCCESS。
- 当前 main `fbafc1acd7da810a923ba44ac2be83968a2a529c`：Frontend push run `49221132645` SUCCESS；Native push run `49221132701` SUCCESS。
- PR #240 `perf(scanner): batch Tencent fallback quotes for missing Eastmoney symbols`：基于旧全池报价分布 Eastmoney 1,141 / Tencent 579 / missing 1，将缺失 quote 的 Tencent fallback 按最多 50 个证券批量请求、最多 4 个批次并发；保留 GBK 解码、市场前缀 / 代码 / 字段数 / 价格 / 源端时间验证及逐只失败回退，不改历史 provider、复权、缓存键、数据契约或 UI。首个 head `70fe2c176b15b50aced21c263ee10f367ddc53d7` 的 Frontend / Android 构建被测试 fixture 的 source 字段宽化为 string 阻断；已在同一 PR 修复为字面量类型，当前 head `ccf360c7fd2750486991437f10a56b41c99a6f73`。当前 Frontend run `49222762210` terminal SUCCESS；Native run `49222762364` 在本条写入时 Windows / Android ARM64 jobs IN_PROGRESS，signed Android release SKIPPED。不得提前 merge。
- PR #127 cache integration E2E 已同步当前 main `fbafc1a...`；当前 head `adad2cf3f51017df656e59d424f838191f8f4640`，相对 main ahead 11 / behind 0，diff 仍只有 `e2e/scanner-cache-integration.spec.ts`。新 exact-head Frontend run `49223007617` 运行中。继续 OPEN / HOLD，不越过 P1 gate，也不以 fixture 测试替代实时市场历史验收。
- 运行时性能结论仍为 MISSING。下一次本地验证必须用 PR #240 合并后的新 main Windows CI 产物，保留之前完整全池缓存和 FilterConfig，重复同一 1,721 只扫描，记录启动时间、结束时间、全部请求 URL/分组计数、每家历史 source 请求数、逐只结果、cache hits/misses/errors、asOf 和 EtfScanSnapshot digest；扫描前后检查 Fund/Trade/PriceSnapshot 与 FilterConfig digest，不许删除或重置缓存。只有这次真实重复运行才能证明是否达到秒级 / 分钟级。



#### P2 PR #240 合并、main CI 与独立缓存 E2E 对齐（2026-12-14）

- PR #240 `perf(scanner): batch Tencent fallback quotes for missing Eastmoney symbols` 已于 2026-12-14 squash merge。合并前 exact head `ccf360c7fd2750486991437f10a56b41c99a6f73`；merge commit / new main `500dc3bfd6e375dc0b037b538cf3acad57c3e3dd`。
- PR #240 exact-head Frontend run `49222762210` terminal SUCCESS：Unit tests / production build SUCCESS、Browser E2E SUCCESS。Native run `49222762364` terminal SUCCESS：Windows desktop installer SUCCESS（Rustfmt / Rust 单测 / 安装包）、Android ARM64 smoke SUCCESS；Android upgrade-compatible signed release SKIPPED（原有条件未启用）。首个 head `70fe2c17...` 的类型失败由测试 fixture `source` 字面量 widening 导致，已在同一分支改为字面量类型；旧失败记录保留，不算当前 head 验收。
- PR #240 性能变更只覆盖 quote 缺失回退：Eastmoney quote batch 仍先执行；遗漏行用 Tencent 多证券批量接口，50 只 / 请求、最多 4 个批次并发；逐行验证证券代码、字段完整度、价格和可信交易日期 / 时间；无效或缺失行仍回到既有 per-security fallback。无新增用户功能，不改变 history provider 顺序、复权、缓存键、FilterConfig、MACD、UI 或账本。
- 合并后 main exact SHA `500dc3bfd6e375dc0b037b538cf3acad57c3e3dd`：Frontend run `49224111225` terminal SUCCESS（Unit/build + Browser E2E）；Native run `49224111185` terminal SUCCESS（Windows desktop installer / Rustfmt / Rust 单测 + Android ARM64 smoke）；Android signed upgrade-compatible release SKIPPED（既有条件未启用）。Windows artifact `16722461960`，名称 `fund-boll-ledger-windows-x64`，大小 9,940,671 bytes，SHA256 `53f22c8ebc697b041b87b9ccaf9ee4a2fdae61406fd267d6e48bb181bd7f28ef`，workflow run 对应 head SHA `500dc3bfd6e375dc0b037b538cf3acad57c3e3dd`。
- 同一 main push 自动触发 Live Technical Acceptance / Multi-ETF Calibration run `49224111180`。其中单标的 510300 真实日/周/月技术验收 PASS，数据来自腾讯：日线 2,000 根、周线 320 根、月线 175 根，asOf 2026-12-11；计算回放测试通过。独立的多 ETF calibration job 因 Eastmoney / Tencent 两个源均返回 HTTP 503、百度历史已验证为 qfq 且不能用于 ETF 不复权序列，按正确数据契约拒绝 fallback。单次重跑仍返回相同 503。该 job 不属于本次 PR #240 代码构建门禁；记录为实时外部源 MISSING / BLOCKED，不允许将百度 qfq 混入，也不允许通过跳过真实数据测试掩盖。其 log artifact IDs 为 `16721617974`（首次）和 `16722281421`（重跑）。
- 独立 P2 cache E2E PR #127 已同步 main `500dc3bfd6e375dc0b037b538cf3acad57c3e3dd`；exact head `9cc3747f5cd291258291380c892ba2db7f7f8998`，compare main ahead 12 / behind 0，改动仍只有 `e2e/scanner-cache-integration.spec.ts`。最新 Frontend run `49224249423` terminal SUCCESS（Unit/build + Browser E2E）。保持 OPEN / HOLD，直到 P1 gate 允许集成；fixture 仍不是实际全池历史深度验收。
- 当前仍未通过的关键性能门禁：必须在 #240 合并后的新 main Windows artifact 上、同一 Tauri WebView / 同一 IndexedDB profile 中保留已有 1,721 证券历史缓存及 FilterConfig，完成第二次全池刷新。不得清理 `fund-boll-ledger-etf-history`。必须记录 start/end/elapsed、quote batch call count、逐 provider history request count、per-symbol source / barCount / lastBarDate / daily-weekly-monthly 状态、cacheHits/misses/errors、asOf、snapshot digest、内存与账本隔离；只有此真实重复运行才能证明缓存热路径耗时，不用 mock / 单测 / CI 替代。




#### P2 预收盘缓存复用修正与合并后 CI（2026-12-14）

- PR #241 [perf(scanner): reuse prior confirmed history cache before close](https://github.com/just2512/fund-boll-ledger/pull/241) 基线 main `500dc3bfd6e375dc0b037b538cf3acad57c3e3dd`，exact head `c16e623962c3c7d557ed710ca5bd0123c4cb664e`，仅改 `src/etf-screener/manual-scan.ts` 与其单测文件。
- 根因：原 `isHistoryCacheFreshForQuote` 在 15:00 前也要求 `fetchedAt` 必须是当前报价交易日，导致周五已确认完整缓存于周一早盘被判 stale；尽管快照生成器会排除当前未收盘日线，扫描仍会触发逐只历史增量请求。
- 修复：15:00 前允许复用完整、已验证、最后一根日期不晚于报价日且距报价日不超过 3 个自然日的同源缓存（覆盖周五→周一）。超过 3 天仍按原增量/全量更新路径执行，长假不会被猜测为缓存新鲜。15:00 后维持原严格条件：缓存必须在当天 15:00 后获取且包含当天确认 K 线。
- 测试：增加 Friday 16:00 缓存→Monday 10:05 报价的真实编排回归；断言 Eastmoney / BaoStock / Tencent 缓存均完整可复用且不调用逐只 quote/history/fallback；5 个自然日间隔及 Monday 15:00 但无当天确认 K 线均拒绝复用。未改 Provider 顺序、复权、minBars、并发、公式、缓存 key/schema/数据库、FilterConfig、账本和 UI。
- PR #241 exact-head Frontend run `49226631604` terminal SUCCESS（Unit/build + Browser E2E）；Native run `49226631433` terminal SUCCESS（Windows installer / Rustfmt / Rust 单测 + Android ARM64 smoke；upgrade-compatible Android release SKIPPED）。Squash merge SHA / new main 为 `bf2c32a314b8dfaf23686fc2b8609c1d136eff61`。
- 新 main exact-SHA Frontend run `49227837967` terminal SUCCESS（Unit/build + Browser E2E）；Native run `49227838008` terminal SUCCESS（Windows installer / Rust 单测 + Android ARM64 smoke；signed release SKIPPED）。Windows artifact `16723814626`，`fund-boll-ledger-windows-x64`，9,940,270 bytes，artifact ZIP SHA256 `ac2551ee3cdfde0884b437c859e431a4a26ca894808896b51f7436743aee3706`，run head SHA 与当前 main 一致。
- 独立 P2 cache integration E2E PR #127 已同步新 main；head `6bbe70283f825fefbbefaa50c2d807cbba586ce6`，ahead 13 / behind 0，唯一差异文件仍为 `e2e/scanner-cache-integration.spec.ts`。Frontend run `49227998652` terminal SUCCESS（Unit/build + Browser E2E）。保持 OPEN / HOLD，直到 P1 gate 允许集成；fixture 不替代真实数据验收。
- **性能运行时结论仍 MISSING**：PR #241 与 CI 只证明缓存资格规则/构建回归正确，不证明 1,721 只真实刷新达到秒级或分钟级。必须使用 main `bf2c32a...` 的 Windows artifact，在之前使用的相同 Tauri WebView / IndexedDB profile 中保留 `fund-boll-ledger-etf-history`、FilterConfig，做全池热刷新并记录每一类请求计数和 wall-clock 时间。不得清理缓存或切换新 profile。


#### 2026-12-14 P2 热刷新实测 REJECT 与收盘后单源增量修复（main bf2c32a）

- 验收版本：main `bf2c32a314b8dfaf23686fc2b8609c1d136eff61`；Frontend run `49227837967` SUCCESS，Native run `49227838008` SUCCESS（Windows installer / Rust 单测 / Android ARM64 smoke；signed Android SKIPPED 为既有条件）。Windows EXE SHA256 `5fd00d71963bbdeecaa60fa03e36ebcaa8c378464aabe7fe34c66a8b6992669d`；Installer SHA256 `cc5ed9ef641b5f9ba7da705f6da1a1c936b2946c67d85b688991d0d80af9432b`。
- 真实热刷新在保留 `fund-boll-ledger-etf-history` 与用户 FilterConfig 的 Windows Tauri 生产 origin `http://tauri.localhost` 上完成：1721/1721 行、1721 唯一代码；`generatedAt=2026-12-14T08:22:08.097Z`。从 probe start `07:26:00.973Z` 至 snapshot 生成耗时 **3367.1 秒（56 分 07 秒）**，比首次全池 2253 秒更慢。
- IPC 请求实测 10,570 次：Eastmoney 历史 K 线 `push2his...kline/get` **8,812 次**（仅 33 只成为最终历史源）、BaoStock 历史原生命令 **1,679 次**、SZSE 官方名单 40 次、Eastmoney 批量报价 `ulist.np/get` 35 次覆盖 1,721 代码、plugin-http 3 次、cancel 1 次。缓存 `cacheHits=3,291 / cacheMisses=163 / cacheErrors=0`；历史缓存记录数 5,010 → 5,034。高 cacheHits 并未消除历史网络请求，不能作为性能验收指标。
- 质量分布：daily ready 1,479 / unavailable 206 / insufficient 36；weekly 1,245 / 208 / 268；monthly 663 / 211 / 847。历史来源 Tencent 1,482 / BaoStock 206 / Eastmoney 33；报价全部 Eastmoney。203 只因“收盘后报价日期 2026-12-14 缺少对应日线，最新历史为 2026-12-11，拒绝确认该序列”被判 unavailable（另有 2026-12-04 / 2026-11-13 / 2026-11-24 各 1 只）。不得把 12-11 旧数据伪造为 12-14 已确认。
- 数据隔离 PASS：FilterConfig digest 前后均为 `1ecece02a9628983ec6633aad9dc7d5e5df1bbc3b40818f0ff6f64b02c7e3653`；Fund / Trade / PriceSnapshot 维持 4 / 3 / 1；未清缓存、未改配置、未写账本。内存部分采样（采集器在 1601/1721 时被宿主内存压力回收）：Tauri WS 39.4 MB / Private 12.1 MB，WebView2 WS 228.8 MB / Private 190.5 MB，最低可用物理内存 2666.3 MB，无 OOM。
- 用户本地证据（未提交 Git）：`docs/ETF_SCANNER_HOT_REFRESH_EVIDENCE_20261214_bf2c32a.json` SHA256 `939d38669565029bfdd842120c338e2bdb8574cb4a7325b9128544651b53769f`；`.md` SHA256 `c4d8d9beeffa947f29dc690d1234cbf217869a652db34eb3c34a27a87a46c891`；完整快照 `p2-hot-snapshot.json` SHA256 `59fce8b3688730e1b2d26fa0c1c59d06a5bd525ee75c5d873790faf4ef52ff47`。
- 结论：**P2 热刷新专项 REJECT**。`EtfScanSnapshot` 未包含 MATCH/NO_MATCH/UNJUDGEABLE，筛选判定仍 MISSING。P2 不得标记 PASS，P3 及以后继续 HOLD。
- 待实施最小修复：收盘后暖缓存只对选定同源执行一次有界增量；增量失败时最多尝试一个已批准 Provider 的受控增量；不得重新进入三源竞速或完整历史回补；仍无当日确认 K 线则保留 unavailable。冷缓存、不完整缓存、checkpoint/resume、四并发、不复权、MACD、FilterConfig、IndexedDB 与账本隔离不变。
- 下一轮真实运行门槛：修复合并后的新 main Windows artifact，在相同 WebView/IndexedDB profile 与 FilterConfig 下再次执行 1721 只扫描，记录每类历史请求数、耗时、逐只来源/barCount/lastBarDate/周期状态、缓存计数、snapshot digest 与账本隔离；只有真实运行通过才能解除 P2 热刷新 REJECT。


## 2026-12-15：P2 传输门槛关闭，源分片规则与实测对齐

### Provider 调度规则校正

- 最新明确执行目标是不同 ETF 首轮分配给不同的不复权历史源并行获取，而不是为每只 ETF 同时向三家 Provider 重复抓取完整历史。
- v1.2 第 11.8 节 E.3 已同步为“不同证券分源并行、失败证券交叉补位”：初始按交易所 / 资产类别分层形成互斥 cohort；同一证券首轮只走一个来源；全局并发上限 4；首轮统计 Provider 的 assigned / valid / sufficient 覆盖；失败或历史不足项再按首轮实测覆盖率逐轮补位；同一证券同一时刻不并发请求多个来源。
- 此规则保留单一 Provider 完整 K 线、不复权口径、启用周期 minBars、历史不足三值判断和单证券失败隔离；不新增用户功能或运行时依赖。百度前复权历史仍不进入 ETF MACD。

### PR #242 最新候选实测

- 当前候选 SHA：`e8a72061dbc4586fafa707f2c9df8d0285dd0ac6`；PR #242 指向 `main`，状态 OPEN，精确 head 可合并。
- 目标 Windows 实机：`cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` 退出码 0；`cargo test --manifest-path src-tauri/Cargo.toml --lib` 退出码 0，25 passed / 0 failed / 2 ignored。
- 生产 SZSE curl 探针退出码 0，1 passed。动态 DNS 请求与固定诊断请求均命中 `113.108.107.138:443`，均返回 HTTP 200、20 行、recordCount 781；耗时分别 360 ms / 351 ms。
- PR #242 exact-head Frontend run `49465309147` SUCCESS：unit / typecheck / production build、Browser E2E 均 PASS。
- PR #242 exact-head Native run `49465309171` SUCCESS：Windows fmt + Rust unit tests + installer、Android ARM64 smoke 均 PASS；Android signed release 按现有工作流条件 SKIPPED。
- Windows 的格式检查门禁已经修复为显式检查 `$LASTEXITCODE`，fmt 或 Rust 单测失败都会立即使 job 失败，不再被后续命令覆盖。

### 尚未验收

- 新版 artifact 安装：MISSING。
- 保留原用户 Tauri WebView / IndexedDB profile 的完整官方 ETF 池刷新：MISSING。
- 全池成功 / 历史不足 / unavailable 的逐代码分布和三源请求计数：MISSING。
- 同日第二次完整手动刷新耗时：UNKNOWN；33.67 秒目标尚无运行证据。
- P2 / P8 总结论：仍为 REJECT，直至合并后的 main artifact 在原 profile 完成真实完整池验收。不得清空历史缓存、切换 profile 或用测试样本替代全池。

## 2026-12-15：P2 传输修复合并、热路径收尾优化及当前门槛

### PR #242：收盘后增量与 SZSE Windows 传输修复

- PR #242 已于 2026-12-15 合并，head e8a72061dbc4586fafa707f2c9df8d0285dd0ac6，merge/main SHA 1fb3da3a10cdf4228250b6965ec08cbfcb765f4b。
- Windows 生产适配器探针在动态 DNS 与固定地址两段均实际命中 113.108.107.138:443；均为 HTTP 200、20 行、recordCount 781、有效 JSON，耗时分别 360ms / 351ms。设备端 cargo fmt --check 退出码 0；Rust 单测 25 passed / 0 failed / 2 ignored。
- PR exact-head Frontend run 49465309147 SUCCESS；Native run 49465309171 SUCCESS（Windows Rust fmt / 单测 / Installer，Android ARM64 Smoke；Android signed release 按现有条件 SKIPPED）。
- 合并后的 main 1fb3da3a10cdf4228250b6965ec08cbfcb765f4b Frontend run 49476941425 SUCCESS，Native run 49476941396 SUCCESS。Windows artifact 16850256709 对应该 SHA，artifact ZIP SHA256 ba33637a469e8e54f558fd55e7e982d6bece81f500ca245dccdc4433b556aaa1。
- 同次 push 触发的 Live Technical Acceptance / Multi-ETF Calibration run 49476941394 因东方财富与腾讯历史接口均返回 HTTP 503 失败；百度历史此前确认是前复权，按不复权契约被拒绝。这是独立技术状态校准流程的外部行情源失败，不是 ETF 扫描构建或单测失败；不得改变复权口径以使该工作流通过。

### PR #247：同日官方 ETF 名单缓存

- PR #247 已于 2026-12-15 合并，head 3c2bb15ebc9dbe9131f33f5ae5d3fd889f417184，merge/main SHA e6319764496c7cfb0518067d98a1c3a2efb834d7。
- 仅修改 src/etf-screener/official-scan-universe.ts、对应缓存单测与手动刷新 E2E。同一进程、同一上海自然日和同一货币 ETF 纳入配置复用官方成员清单；应用重启或跨上海自然日重新读取；调用方获得深拷贝；取消信号优先；自定义补充缓存适配器不走该生产缓存。
- 不缓存行情、历史 K 线、技术指标和扫描结果；不跳过逐只 ETF 扫描，不改用户配置、IndexedDB 历史缓存、MACD、FilterConfig 或账本。
- PR #247 exact-head 3c2bb15e Frontend run 49479966155 SUCCESS，Native run 49479966193 SUCCESS。合并后 main e6319764 的 Frontend / Native CI 已启动，待精确 SHA 终态记录后补充。
- 该优化只减少同日重复拉取沪深官方 ETF 成员列表的网络请求，不能替代 ETF 行情、历史增量和指标处理，也不能据此声称达到 33.67 秒目标。

### 当前真实运行验收

- 生产 SZSE 传输探针：PASS。
- main 1fb3da3a 的前端 / Windows / Android 构建门禁：PASS。
- main e6319764 合并 PR #247 后的全量 CI：当前仍需以该 SHA 的最新 run 终态为准。
- 将合并后 main 构建安装到原 Windows Tauri 应用并保留原 WebView / IndexedDB profile：MISSING。
- 使用原历史缓存 fund-boll-ledger-etf-history 和 FilterConfig 完整扫描官方 1,721 / 1,722 ETF 池：MISSING。
- 新运行的逐 Provider history request、报价批次、cache hit/miss/error、逐代码来源 / barCount / lastBarDate / 周月日状态和耗时：MISSING。
- 同日第二次完整手动刷新 wall-clock：UNKNOWN；33.67 秒目标尚无新 main 运行证据。
- P2 / P8 继续 REJECT。不得清空缓存、切换 profile、缩小官方池、放宽历史不足判断或用 fixture / CI 代替真实全池验收。


### PR #247 合并后 main e6319764 精确 CI 与 Windows 构建产物

- main SHA：`e6319764496c7cfb0518067d98a1c3a2efb834d7`（PR #247 same-day official universe memory cache merge）。
- Frontend run `49482924727` terminal SUCCESS：Unit tests / typecheck / production build SUCCESS，Browser E2E SUCCESS。
- Native run `49482924687` terminal SUCCESS：Windows desktop installer SUCCESS（Rust fmt + Rust unit tests + frontend desktop build），Android ARM64 ephemeral-signed smoke SUCCESS；Android signed release 按既有 signing flag 条件 SKIPPED。
- 当前 main SHA 的 Windows artifact：ID `16851239530`，名称 `fund-boll-ledger-windows-x64`，大小 9,994,991 bytes，SHA256 `f068f0243d77864c5cef47d81344b05f09407f7af16e105f6c6b9c64cadd9b86`，workflow run `49482924687`，artifact 期限至 2026-12-29。
- 当前 main SHA 的 Android debug-only smoke artifact：ID `16853615181`，名称 `fund-boll-ledger-android-arm64-debug-only`，大小 7,800,705 bytes，SHA256 `41dff913fa8fb0558c23577252b748e79e2b1b256aa28a6722dddf8207e21686`。该临时签名 APK 不具备升级兼容性，不作为正式 Android 更新包。
- 因此合并后 main 的代码级构建 / 单测 / E2E 门禁均 PASS；仍未取得本地原 Tauri profile 的安装后全池实测数据，不能将 P2/P8 改为 PASS。
- 后续运行门槛仍为：在原 Windows 用户安装和原 WebView / IndexedDB profile 上安装本 artifact，保留 `fund-boll-ledger-etf-history` 与 FilterConfig，执行完整官方 ETF 池手动刷新和同日第二次刷新；记录真实行数、请求计数、来源、历史深度、各周期状态、耗时及账本 / 配置隔离。未获得这些数据前 P2 / P8 维持 REJECT。


## 2026-12-15：main e6319764 原 Tauri profile 双轮全池实测（P2/P8 未通过）

### 测试基线与数据安全

- 安装来源：main `e6319764496c7cfb0518067d98a1c3a2efb834d7`，Windows artifact ID `16851239530`，artifact SHA256 `f068f0243d77864c5cef47d81344b05f09407f7af16e105f6c6b9c64cadd9b86`；应用版本 0.3.0。
- 在原 Tauri/WebView2 profile、原 IndexedDB 和原 FilterConfig 下完成两轮手动扫描。未卸载应用、未清理缓存、未切换 profile、未删除 unavailable。
- ETF 历史缓存记录数 `5,036 → 5,037`，仅增加一条新官方 ETF 的腾讯缓存；无清空或重置。
- 账本 digest `1dc3437c…` 前后不变；Fund / Trade / PriceSnapshot 数量保持 `4 / 3 / 1`；FilterConfig 保持月线启用 minBars=100、周线/日线禁用。
- 本次实际官方池为 **1,722 行 / 1,722 个唯一代码**。先前文档中的 1,721 是旧实测基线；后续必须以每次官方名单合并、去重后的实时总数验收，禁止写死 1,721。

### 第一轮全池扫描

| 指标 | 实测 |
|---|---:|
| 总行数 / 唯一代码 / 失败 | 1,722 / 1,722 / 0 |
| 耗时 | 669.861 s |
| 日线 ready / insufficient_history / unavailable | 654 / 16 / 1,052 |
| 最终 historySource | BaoStock 1,052 / 腾讯 669 / 东方财富 1 |
| 东方财富历史请求 | 1,073 |
| BaoStock 历史请求 | 1,236 |
| 腾讯历史请求 | 0 |
| 报价批次 | 35 |
| 官方名单请求 | SSE 1 / SZSE 119 |
| cache hit / miss / error | 1,904 / 1,072 / 0 |

### 第二轮同进程、同交易日全池扫描

| 指标 | 实测 |
|---|---:|
| 总行数 / 唯一代码 / 失败 | 1,722 / 1,722 / 0 |
| 耗时 | 700.851 s |
| 日线 ready / insufficient_history / unavailable | 655 / 16 / 1,051 |
| 最终 historySource | 腾讯 669 / BaoStock 437 / 东方财富 616 |
| 东方财富历史请求 | 1,052 |
| BaoStock 历史请求 | 1,081 |
| 腾讯历史请求 | 0 |
| 报价批次 | 35 |
| 官方名单请求 | SSE 0 / SZSE 0 |
| cache hit / miss / error | 1,040 / 1,763 / 0 |

### 结论与代码定位

- 官方名单同日缓存：**PASS**，第二轮 SSE / SZSE 请求均为 0。
- 全池覆盖：**PASS**，两轮均处理 1,722 / 1,722，唯一代码无重复，失败 0。
- 历史来源隔离与不复权契约：**PASS**，单只 ETF 只发布一个完整 Provider 序列；百度前复权历史未进入 ETF MACD。
- 当日数据诚实性：**PASS**。扫描 asOf 为 2026-12-15，但行情源没有返回 2026-12-15 确认日线，最新日线仍为 2026-12-14；系统没有伪造 12-15 K 线，仍将无当日确认数据的项目标为 unavailable。
- 热刷新性能：**FAIL**。第二轮 700.851 s，目标 33.67 s，约为目标耗时的 20.8 倍。
- 第二轮仍请求东方财富 1,052 次 + BaoStock 1,081 次，共 **2,133 次历史请求**；缓存 miss 从第一轮 1,072 增至 1,763。问题不是官方名单缓存未命中，而是盘后暖缓存路径在源端尚未发布当日新 K 线时，下一次手动刷新仍重复探测同一来源。
- 源码定位：`src/etf-screener/manual-scan.ts` 的 `refreshWarmCacheAfterClose.updateCandidate` 在每次刷新对选中来源执行增量查询；成功的同源尾部重叠校验会写回缓存 `fetchedAt`，但原逻辑没有利用该时间判断同一交易日近期已经完成的有效查询，因此第二次刷新重复发请求。

### 最小修复批次状态

- PR #250：[`perf(scanner): reuse validated no-new-bar probes during same-session refresh`](https://github.com/just2512/fund-boll-ledger/pull/250)，head `92fd64208e73b9d6b4eade6f96bb8fd2c06274f5`，base `e6319764496c7cfb0518067d98a1c3a2efb834d7`。
- 修复方案：复用现有缓存 `fetchedAt`，当缓存完整、最新 K 线早于可信报价交易日、且缓存是在同一上海交易日 15:00 收盘后写入时，在 15 分钟窗口内复用已验证的缓存结果；过期后下一次用户手动刷新重新探测。
- 该短路不新增 IndexedDB 字段或版本、不迁移/清理原缓存；网络错误、取消、空响应、重叠缺失/变化和写缓存失败不推进时间戳，仍允许重试。旧日期 K 线继续 unavailable，不伪造当日 bar，不混接 Provider，不放宽 minBars。
- PR #250 当前精确 HEAD 的 Frontend Checks run `49493926655` 已终态 SUCCESS（单测、类型检查、生产构建、Browser E2E）；Native run `49493927110` 在记录本条台账时仍 IN_PROGRESS。Android signed release 按现有工作流签名条件 SKIPPED。
- PR 未合并、Native 未终态前，不得将修复写成 main 已交付。即使 PR 合并，仍需在原 profile 安装新 main artifact，重复双轮 1,722 行真实全池验收，才能判断 33.67 s 是否达成。

### 本轮最终状态

| 验收项 | 状态 |
|---|---|
| 原 profile / IndexedDB / FilterConfig 保留 | PASS |
| 1,722 / 1,722 全池覆盖（两轮） | PASS |
| 账本与用户数据隔离 | PASS |
| 官方名单同日复用 | PASS |
| 当日无确认 K 线时不伪造数据 | PASS |
| 第二轮 33.67 s | REJECT（700.851 s） |
| P2 / P8 | **REJECT**，等待 PR #250 CI、合并及原 profile 复测 |


## 2026-12-15：盘后无新日线短期复用修复已合并

- 代码 PR #250 已合并到 main，merge commit / main SHA：`f1f7c4b93b88f23ae154a1fa150f55deec81dd88`。
- PR #250 精确 HEAD `92fd64208e73b9d6b4eade6f96bb8fd2c06274f5`：Frontend run `49493926655` terminal SUCCESS（unit / typecheck / production build / Browser E2E）；Native run `49493927110` terminal SUCCESS（Windows Rust fmt / Rust unit tests / Tauri desktop build + installer，Android ARM64 smoke）。Android signed release 按现有签名条件 SKIPPED。
- 合并后 main 的 Frontend run `49495849146` 已 terminal SUCCESS；main Native run `49495849172` 在本条台账记录时仍 IN_PROGRESS，必须再按主线 SHA 确认 Windows installer 与 Android smoke 终态。
- 变更文件严格限定为 `src/etf-screener/manual-scan.ts`、`src/etf-screener/manual-scan.test.ts`、`src/etf-screener/manual-scan.post-close-cache.test.ts`。没有改 IndexedDB schema、数据层、FilterConfig、MACD 公式或 UI。
- 现有缓存 `fetchedAt` 被用于同交易日盘后短期探测结果复用；成功的数据获取与校验后才会写入，失败和取消不推进该时间。旧日期 K 线仍按真实日期判定，不会被升级成当日 ready。
- 新规则已补入本手册 §5.4。它是手动刷新时的缓存策略，不是定时扫描、后台轮询或消息推送。
- 代码合并与 CI 通过仍不代表 P2/P8 PASS。必须安装该 main SHA 的 Windows artifact，在原 Tauri/WebView2 profile、原 IndexedDB 与原 FilterConfig 下复测完整官方池；以每次实时官方名单去重数为准，本轮基线为 1,722。只有同日第二轮 wall-clock ≤33.67 s，且原数据隔离检查继续通过，才可调整 P2/P8 状态。


## 2026-12-15：main f1f7c4b9 合并后 CI 与 Windows artifact 终态

- main HEAD：`f1f7c4b93b88f23ae154a1fa150f55deec81dd88`（PR #250 squash merge）。
- Frontend run `49495849146`：terminal SUCCESS；Unit tests / typecheck / production build SUCCESS，Browser E2E SUCCESS。
- Native run `49495849172`：terminal SUCCESS；Windows desktop installer SUCCESS（包括 Rust fmt、Rust unit tests、Tauri desktop test/build 与 artifact 上传），Android ARM64 ephemeral-signed smoke SUCCESS；Android signed release 按既有 signing 条件 SKIPPED。
- 对应 main SHA 的 Windows artifact：ID `16857189302`，名称 `fund-boll-ledger-windows-x64`，大小 `9,993,881` bytes，SHA256 `16218b3adc38ad291466234c9f1318a22be5cfc60e8c576c6c49bb524a4a8067`，Native run `49495849172`。
- 对应 main SHA 的 Android debug-only smoke artifact：ID `16858495486`，名称 `fund-boll-ledger-android-arm64-debug-only`，大小 `7,800,794` bytes，SHA256 `497783c6ae727bdc79a68dd78005a94650b971db61c53ddc781d84dc05747a43`。该临时签名 APK 不具备升级兼容性，不作为正式 Android 更新包。
- 至此，PR #250 exact-head CI 和合并后 main f1f7c4b9 的 Frontend / Windows / Android smoke 构建门禁均 PASS。
- **仍未验收：** 尚无新 main f1f7c4b9 artifact 在原 Tauri/WebView2 profile 上的双轮真实全池运行证据。P2 / P8 仍 REJECT；必须保留现有 `fund-boll-ledger-etf-history`、FilterConfig、Fund / Trade / PriceSnapshot，按实时官方名单扫描全部证券，并证明同日第二次刷新 wall-clock ≤ 33.67 s，才可转 PASS。


## 2026-12-15：main f1f7c4b9 原 profile 双轮实测纠正（P2/P8 继续 REJECT）

本节为 PR #250 合并后的真实设备运行补充；覆盖 PR #250 的 fixture 与 CI 证据，但不删除历史记录、不改变既有门槛。

### 环境与数据保护

- 安装包：main `f1f7c4b93b88f23ae154a1fa150f55deec81dd88` 对应 Windows artifact `16857189302`，原位置覆盖安装 0.3.0。
- 原 Tauri / WebView2 profile 与 IndexedDB 保留；历史缓存记录数 5,037 → 5,037；FilterConfig 前后相同（月线 minBars=100，周/日禁用）；账本 digest 前后一致；Fund / Trade / PriceSnapshot 分别为 4 / 3 / 1 且前后不变。
- 没有清缓存、切换 profile、删除 unavailable、重置数据库或改动用户数据。
- 生产扫描池：两轮均为 1,722 行 / 1,722 唯一代码 / 0 扫描失败。数量以本轮实时官方名单为准，不沿用历史 1,721 基线。

### 双轮真实运行

| 指标 | 第一轮 | 第二轮（同进程、同交易日） |
|---|---:|---:|
| 全池行数 / 唯一代码 / 失败 | 1,722 / 1,722 / 0 | 1,722 / 1,722 / 0 |
| wall-clock | 474.032 s | 523.032 s |
| daily ready / insufficient / unavailable | 660 / 16 / 1,046 | 660 / 16 / 1,046 |
| 最终 historySource：腾讯 / 东方财富 / BaoStock | 669 / 910 / 143 | 669 / 910 / 143 |
| 东方财富历史请求 | 1,051 | 1,045 |
| BaoStock 历史请求 | 1,077 | 1,076 |
| 腾讯历史请求 | 0 | 0 |
| 报价批次 | 35 | 35 |
| 官方名单请求 SSE / SZSE | 1 / 40 | 0 / 0 |
| cache hit / miss / error | 677 / 2,122 / 0 | 677 / 2,121 / 0 |

### 冷却失败的运行证据

- 第二轮开始时，1,046 条缺少当日确认 K 线的证券均再次发出历史请求；这些证券共消耗 2,091 次历史请求，未命中冷却的证券数为 1,046 / 1,046，cooldown hit = 0。
- 代码路径复核发现，`hasRecentHistoryProbe` 只读取历史缓存记录的 `fetchedAt`；冷缓存分片首轮路径在 `coldProvider` 分支提前返回，未经过盘后暖缓存的 cooldown；其他 fallback / segmented 路径也未统一经过该门禁。因此 #250 的 warm-cache fixture 不能代表生产完整调用链。
- 此次运行进一步证明：将历史数据写入时间 `fetchedAt` 同时当作独立的“最近成功探测时间”不足以覆盖所有路径。下一批修复应保留真实行情记录时间，并单独持久化同源成功探测时间与对应交易日；所有可增量探测的完整缓存入口共享门禁。历史未完成的分页 / 断点续传必须继续，不得被冷却阻断。
- 只有非空、格式有效且同源重叠校验通过的探测可以推进成功探测时间；请求异常、超时、取消、空响应、解析失败、缺少 / 冲突重叠、缓存写入失败不能推进。无新增 K 线时保留原 bars 与原 lastBarDate，不生成当日 K 线。
- 不延长 15 分钟窗口，不改变 minBars，不跨 Provider 拼接，不将百度前复权历史加入 ETF 不复权序列。

### 运行终态

- 全池处理、数据隔离、官方名单同日缓存：PASS。
- 15 分钟 cooldown：REJECT（0 次命中）。
- 第二轮 33.67 s 目标：REJECT（523.032 s，约为目标耗时的 15.5 倍）。
- P2 / P8 热刷新性能验收：REJECT；不得因 PR #250 CI 或 fixture 测试通过而升级。
- main `f1f7c4b9` 的 Frontend run `49495849146`、Native run `49495849172` 均 SUCCESS；Windows artifact / Android ARM64 smoke PASS，Android signed release 按既有签名条件 SKIPPED。构建 CI 不替代设备端性能验收。
- 已在 PR #250 讨论区追加本次运行的 REJECT 记录：<https://github.com/just2512/fund-boll-ledger/pull/250#issuecomment-7732149299>。



## 2026-12-15：PR #254 独立成功探测检查点修正与 CI 复核

- 代码 PR：<https://github.com/just2512/fund-boll-ledger/pull/254>；目标 main 基线 `f1f7c4b93b88f23ae154a1fa150f55deec81dd88`；当前集成分支 `work/p2-probe-checkpoint-integration-20261215`。
- 生产独立分支初始 HEAD：`ac21c30291e33fabb554f13cae6949a7115f3d5a`；测试独立分支初始 HEAD：`840ca90c2e0212691117f19b72082a2dd79410b1`；集成初始 HEAD：`1bd68fade290865ad85172b9e5d082493e11158c`。
- 本次远端复核发现初始集成代码存在一处验收矛盾：无新增 K 线的 `updateHistoryCacheRecord` 路径仍以当前时间覆盖历史数据 `fetchedAt`，且首条回归断言错误地要求其更新。该实现不符合独立行情时间 / 探测时间的契约，故未批准原集成 HEAD 合并。
- 已直接在集成分支修复六条增量更新入口：将更新后 bars 与更新前 bars 按日期 / 收盘值逐项比较；完全相同时恢复原 `fetchedAt`，仅保存独立探测检查点；bars 实际改变时才保留新的数据获取时间。原始缓存 bars、lastBarDate 与由其派生的 cacheKey 在无新增数据时保持不变。
- 修复提交：`5dab297af0afc968b422050af300706a5e6498b5`；修正后的测试提交：`fb91244c57e91dd4e92d763fdb5bfc8aed6d5b05`。该提交是 PR #254 当前 exact HEAD，PR 仍 OPEN / 未合并。
- 当前 head 的 Frontend run `49541557508` terminal SUCCESS：Unit / typecheck / production build SUCCESS（73 test files passed / 9 skipped；701 tests passed / 10 skipped）；Browser E2E SUCCESS。
- 当前 head 的 Native run `49541557511` 查询时仍 IN_PROGRESS：Windows installer 与 Android ARM64 smoke 正在运行；Android upgrade-compatible signed release 按既有签名条件 SKIPPED。必须等待该准确 head 的 Native workflow terminal status，不得沿用更早 head 的 CI。
- 原 profile 安装与双轮全池运行尚未执行：冷却实机命中 UNKNOWN；第二轮 33.67 秒目标 UNKNOWN；P2 / P8 继续 REJECT。必须在 PR 合并、main 新 SHA 的必需 CI 与 Windows artifact 产生后，使用原 profile / IndexedDB / FilterConfig 完成真实双轮扫描，才能验收。
- 本 PR 未改变 Provider 名单、复权口径、MACD、minBars、UI、账本 schema 或后台调度；百度前复权历史仍不得加入 ETF 不复权序列。


### PR #254 冷缓存分片根因回归补充

- 对 #254 的进一步复核发现，虽然生产代码已覆盖冷 Provider 分片路径，但此前新增测试没有直接执行“首轮冷缓存分配至 BaoStock、成功取得旧日期完整历史并持久化探测、同日第二轮复用”的真实扫描编排路径。
- 已新增该场景回归：两只同交易所 / 同类别冷 ETF 首轮分别分配东方财富与 BaoStock；BaoStock 标的首轮成功后写入探测检查点；第二轮仍保持旧 K 线 unavailable 且不重复请求 BaoStock。
- 新测试提交：`39e81f60e50a305a78aad164680166d5d19c4e50`；PR #254 当前 exact HEAD 已更新至该 SHA。此前 `fb91244c57e91dd4e92d763fdb5bfc8aed6d5b05` 的 CI 不覆盖新增用例，不能沿用。
- 新 exact-head Frontend run `49542476337` 与 Native run `49542476283` 查询时均 IN_PROGRESS；必须等待终态。PR 仍 OPEN / 未合并，P2/P8 原 profile 双轮实机验收仍 MISSING / REJECT。


### PR #254 exact HEAD 更新：冷分片测试断言修正

- 当前集成 PR #254 exact HEAD：`41e5ed2fc07588439a7468dca513964333287598`；生产 `manual-scan.ts` 保持在已审核的 `5dab297af0afc968b422050af300706a5e6498b5`，新增测试提交为 `39e81f60e50a305a78aad164680166d5d19c4e50`，随后只修正了测试首轮请求次数断言并提交 `41e5ed2fc07588439a7468dca513964333287598`。
- 新增冷 Provider cohort 用例首次 CI 运行中，测试错误地要求首轮只调用一次历史接口；生产调度允许对失败 / 历史不足的证券按既有覆盖率执行后备 Provider，因此首轮请求数允许超过一次。该失败是测试期望错误，不代表可以减少后备源尝试。
- 修正后测试记录首轮实际全部请求总数和 Provider 调用序列，并要求同日第二轮不再增加任何请求；未改变生产调度、Provider 分配或回退次数。
- 最新 exact-head Frontend Unit / build job `152535985425`：73 test files passed / 9 skipped；702 tests passed / 10 skipped；benchmark、typecheck、production build 均 SUCCESS。
- 最新 Frontend Browser E2E job `152535985930` 查询时 IN_PROGRESS；Native Windows job `152535984010` 的 Rust format / unit step IN_PROGRESS；Android ARM64 smoke job `152535983433` 正在 Build ARM64 APK；upgrade-compatible signed release 按既有条件 SKIPPED。
- Frontend run `49542750608`、Native run `49542750004` 均在当前 exact HEAD 上，尚未终态；不得合并或宣布 CI PASS。
- P2/P8 原 profile 双轮实机验收仍 MISSING / REJECT；原 profile、缓存、FilterConfig 和基金账本数据必须原样保留。


### PR #254 当前 exact-head CI 校正（HEAD `41e5ed2fc07588439a7468dca513964333287598`）

- Frontend run `49542750608` terminal SUCCESS：Unit / typecheck / benchmark / production build SUCCESS；Browser E2E SUCCESS。全量测试为 73 files passed / 9 skipped，702 tests passed / 10 skipped。
- Native run `49542750004` 查询时仍 IN_PROGRESS：Windows desktop installer job `152535984010` 与 Android ARM64 smoke job `152535983433` 尚未终态；Android upgrade-compatible signed release job `152535986093` SKIPPED（既有签名条件）。
- PR #254 仍 OPEN / 未合并；不得用 Frontend SUCCESS 覆盖 Native IN_PROGRESS。main 仍是 `f1f7c4b9...`。
- 新冷 Provider cohort 回归已包含在该 exact head 的 702 项测试中；上一 head `39e81f60...` 的失败是测试错误要求首轮只调用一次历史 Provider，已改为比较第二轮是否新增请求；该历史失败记录保留。
- 原 profile 双轮扫描、15 分钟实机 cooldown 命中数与 33.67 秒目标仍 MISSING / UNKNOWN；P2/P8 继续 REJECT。


### PR #254 Native 子任务进展补充（exact HEAD `41e5ed2fc07588439a7468dca513964333287598`）

- Native run `49542750004` 的 Android ARM64 ephemeral-signed smoke job `152535983433` 已 terminal SUCCESS；ARM64 APK build、debug signing、artifact upload 均 SUCCESS。
- Android 临时 artifact：ID `16881611110`，名称 `fund-boll-ledger-android-arm64-debug-only`，大小 `7,801,278` bytes。仅是 debug-only smoke APK，不具升级兼容性，不作为 Android 正式更新包或原 profile 数据迁移验收。
- Windows desktop installer job `152535984010` 仍 IN_PROGRESS，当前处于 `Test and build`；Windows artifact 尚未产生。
- Frontend run `49542750608` 已 terminal SUCCESS（Unit/build 与 Browser E2E 全部成功）。
- Native workflow 整体仍 IN_PROGRESS；Windows job 未终态前 PR #254 不合并。P2/P8 原 profile 双轮真实扫描仍 MISSING / REJECT。

## 2026-12-15：PR #254 原 profile 验收与增量重叠边界修复（P2/P8 继续 REJECT）

### main 与安装 / 数据隔离
- PR #254 已合并；main 为 `f1765e3e95aafb1c84f78a0a2d991b0e18222624`。合并后 Frontend run `49545293049`、Native run `49545293052` 均 SUCCESS。
- Windows artifact：ID `16881869026`，`fund-boll-ledger-windows-x64`，9,994,169 bytes，SHA256 `a6ac0358711120149aecbb134bff265fefa32a5f473fa903e64ac7aba4e7063a`；原位置覆盖安装 0.3.0 PASS。
- 原 Tauri / WebView2 profile 复用；历史缓存 5,037 → 5,037；FilterConfig（月线 minBars=100，周/日禁用）前后一致；账本 digest `1dc3437c…` 一致；Fund / Trade / PriceSnapshot 为 4 / 3 / 1，前后未变。未清缓存、未切换 profile、未删除 unavailable、未重置数据库。

### 两轮全池真实运行
- 两轮均处理官方池 1,722 行 / 1,722 唯一代码 / 0 扫描失败，asOf = `2026-12-15`。
- 第一轮 473.237 s；第二轮（同进程、同交易日）576.267 s。目标 33.67 s，第二轮 REJECT（约 17.1 倍目标耗时）。
- daily ready / insufficient / unavailable 两轮均为 660 / 16 / 1,046。
- 最终 historySource：腾讯 669 / 东方财富 910 / BaoStock 143；历史请求：东方财富 1,046、BaoStock 1,076、腾讯 0；报价请求 36 / 35；缓存 hit / miss / error 两轮均为 676 / 2,122 / 0。
- 官方名单请求：首轮 SSE / SZSE = 1 / 40；第二轮 = 0 / 0，PR #247 同日名单缓存 PASS。
- 1,046 条未取得 12 月 15 日确认日线的 ETF 继续保持 unavailable，未伪造当日 K 线、未放宽 minBars、未使用百度前复权历史、未跨 Provider 拼接。

### PR #254 探测命中失败与代码根因
- 第一轮后带成功探测字段的缓存记录为 0 / 5,037；1,046 条缺当日线 ETF 在第二轮全部再次请求，合计 2,091 次历史请求，cooldown hit = 0。
- 原因不是 15 分钟窗口过短，也不是 `fetchedAt` 语义，而是增量请求把缓存 `lastBarDate` 原样作为起点；当 Provider 将 startDate 作为排他边界，响应不包含缓存最后一根 K 线，`updateHistoryCacheRecord` 按契约拒绝 `tail_overlap_missing`，于是不能合法写入探测检查点。
- PR #255 修复：增量请求统一从缓存尾日前一个自然日开始，确保响应有机会带回尾日；原有同源日期、收盘价与尾部重叠校验仍是唯一接受门槛。无重叠 / 空响应 / 冲突 / 网络错误继续不写 checkpoint。
- 同批修正 BaoStock 超时条件：所有缓存增量请求仍受 15 秒上限约束；首次全量历史请求保持原有全量请求路径。并移除初次全量拉取 / 整只全量回补时伪写成功探测时间的行为；只有增量校验通过并持久化后才能记录 probe。
- PR #255：`https://github.com/just2512/fund-boll-ledger/pull/255`；当前 exact HEAD `418db17b6efd9ee21221503bc2bef612910f872d`。Frontend run `49559069577` 的 Unit / typecheck / benchmark / production build 全部 SUCCESS（73 files passed / 9 skipped；705 tests passed / 10 skipped），Browser E2E SUCCESS；Native run `49559069720` 的 Windows installer 与 Android ARM64 smoke 查询时 IN_PROGRESS，Android upgrade-compatible signed release 按既有签名条件 SKIPPED。不得沿用更早失败 head 或旧 SHA CI。

### 当前门禁
- 全池完整处理、profile / 用户数据隔离、数据真实性：PASS。
- PR #254 独立探测字段实现与原 profile 实测 cooldown：REJECT（成功探测 0）；第二轮 33.67 s：REJECT（576.267 s）。
- PR #255 代码修复：CI 尚未终态；即使 CI 通过，也必须在 main 新 SHA 安装后使用原 profile 重新执行全池两轮，确认成功探测字段确实写入且第二轮不再重复历史请求，才可重判 P2 / P8。

### PR #255 已合并与 main exact-SHA CI（main `343222c4ef48db8aa8c6ebcf0210119333107605`）

- PR #255 <https://github.com/just2512/fund-boll-ledger/pull/255> 已以 exact head `418db17b6efd9ee21221503bc2bef612910f872d` 合并，squash merge commit 为 `343222c4ef48db8aa8c6ebcf0210119333107605`；GitHub main ref 已核实指向同一 SHA。
- PR exact-head Frontend run `49559069577`：Unit / typecheck / benchmark / production build SUCCESS（73 test files passed / 9 skipped；705 tests passed / 10 skipped），Browser E2E SUCCESS。
- PR exact-head Native run `49559069720`：Windows installer SUCCESS；Android ARM64 ephemeral-signed smoke SUCCESS；Android upgrade-compatible signed release 按既有签名条件 SKIPPED。PR artifact 不用于生产安装验收。
- main push Frontend run `49560636380` terminal SUCCESS：Unit / typecheck / benchmark / production build job `152599062001` SUCCESS；Browser E2E job `152599062575` SUCCESS。
- main push Native run `49560636140` terminal SUCCESS：Windows installer job `152599061598` SUCCESS；Android ARM64 ephemeral-signed smoke job `152599061242` SUCCESS；upgrade-compatible signed release job `152599064892` 按既有签名条件 SKIPPED。
- main Windows artifact：ID `16889272533`，名称 `fund-boll-ledger-windows-x64`，大小 `9,996,023` bytes，archive SHA256 `fab1e07dde9636162358f24e89a348e5bdd87d5ff297586bcfd31f14e508e3d7`。Android debug-only smoke artifact ID `16891276407`，大小 `7,801,281` bytes，不作为升级包。
- main Live Technical Acceptance run `49560636513` 首次执行：510300 真实数据验收 PASS；多 ETF calibration 失败，错误为东方财富 HTTP 503、腾讯 HTTP 503，百度历史因已验证为前复权而被正确拒绝。该失败是当次外部数据源不可用，不得改变不复权数据源准入规则或用百度前复权替代。
- 已仅重跑失败的多 ETF calibration job；重试 job `152600440442` 再次以完全相同错误终止：东方财富 HTTP 503、腾讯 HTTP 503，百度前复权继续被正确拒绝。Live multi-ETF calibration 最终 REJECT（外部行情源 503），不改数据口径、不加百度前复权回退；510300 单 ETF 真实数据验收两次均 SUCCESS。
- main PR 修复范围仍是 7 个文件，未改 Provider 列表、来源分片策略、MACD/minBars、UI、数据库 schema/version、后台刷新或用户账本。
- 原 profile 安装后的同日双轮真实运行尚未执行：cooldown 命中与 33.67 秒目标仍 MISSING / REJECT；PR CI / main push CI 不能替代这项设备验收。

## 2026-12-15：main 343222c 原 profile 再测与 Windows Eastmoney TLS 阻塞

### 安装和数据保护
- main SHA：`343222c4ef48db8aa8c6ebcf0210119333107605`；Windows main artifact `16889272533`，原安装位置覆盖安装：`C:\\Users\\Jerry\\AppData\\Local\\基金阶梯账本\\fund-boll-ledger.exe`。
- 原 WebView2 profile：`C:\\Users\\Jerry\\AppData\\Local\\com.just2512.fundbollledger\\EBWebView`；未清缓存、未切换 profile、未卸载重装、未删除 unavailable。
- 历史缓存记录 5,037 → 5,037；Fund / Trade / PriceSnapshot = 4 / 3 / 1；账本 digest `1dc3437c…` 前后一致；FilterConfig（月线 minBars=100，周/日禁用）不变。

### 两轮结果
| 指标 | 第一轮 | 第二轮（同进程、同交易日） |
|---|---:|---:|
| 官方池行数 / 唯一代码 / 失败 | 1,722 / 1,722 / 0 | 1,722 / 1,722 / 0 |
| asOf | 2026-12-15 | 2026-12-15 |
| ready / insufficient / unavailable | 665 / 16 / 1,041 | 669 / 18 / 1,035 |
| wall-clock | 444.695 s | 706.662 s |
| historySource：腾讯 / 东方财富 / BaoStock | 669 / 911 / 142 | 669 / 911 / 142 |
| Eastmoney K 线请求 | 1,046 | 1,041 |
| BaoStock 请求 | 1,072 | 1,065 |
| Tencent 历史请求 | 0 | 0 |
| 报价请求 | 35 | 35 |
| cache hit / miss / error | 682 / 2,112 / 0 | 687 / 2,100 / 0 |
| 官方名单 SSE / SZSE | 1 / 40 | 0 / 0 |

### 成功探测和请求失败
- scan1 后成功探测记录 1 / 5,037；scan2 后仍为 1 / 5,037。
- scan2 时缺当日线 ETF 1,035 只，全部再次请求历史；重复历史请求合计 2,070；cooldown 命中 0。
- inclusive 起点已生效：510100 缓存尾日 2026-12-14 → Eastmoney 请求 beg=20261213；510020 缓存尾日 2026-12-11 → beg=20261210。
- 定向复核显示生产 Windows/Tauri 原生 IPC 对 `push2.eastmoney.com` / `push2his.eastmoney.com` 的 reqwest+Rustls 传输在两个 IPv4 节点均返回 `peer closed connection without sending TLS close_notify`。请求边界已修复，但由于没有取得有效同源响应，不能写入成功探测检查点。
- Provider 响应分类和每节点成功/失败明细没有进入持久证据，记为 UNKNOWN；progress 的 error=0 不代表 Provider 请求成功。
- 33.67 秒：REJECT（706.662 s，约为目标的 21.0 倍）；P2/P8 继续 REJECT。

### 下一批修复：PR #256 Windows Eastmoney TLS transport
- 根因已定位：Tauri 前端原本已经通过 `eastmoney_ipv4_fetch` 原生 IPC；Windows 原生请求仍强制 `reqwest + rustls`。现有 Windows `curl.exe` 受限传输此前只用于 `fund.szse.cn`，而两个 Eastmoney host 未纳入。
- PR #256：<https://github.com/just2512/fund-boll-ledger/pull/256>；将 Windows curl IPv4 固定传输扩展到精确 host `push2.eastmoney.com` 和 `push2his.eastmoney.com`。保持 `--resolve` 固定 IPv4、原 hostname/SNI、remote_ip 校验、HTTP/1.1、3 秒节点超时、4 秒进程 watchdog、取消终止和临时文件 RAII 清理；其他 host 拒绝走 curl。
- Android / 非 Windows 仍使用原 Rustls 路径。未更改数据源名单、复权口径、请求 URL/parser、全局限流、缓存检查点、cooldown、MACD、minBars、UI、数据库或用户账本。
- 当前集成分支 `work/p2-win-eastmoney-curl-integration-20261215`，PR exact head 以 GitHub 最新返回 SHA 为准；Frontend 与 Native CI 已触发，等待终态。CI 通过不证明 curl 可从原机真实获取 Eastmoney 数据。
- 原机 live 验收必须先确认两个 Eastmoney host 至少一个节点成功取得非空响应、remote_ip 等于固定目标、HTTP 200、JSON/日线 parser 正确；然后再次运行同源尾部重叠验证和同日双轮。只有真实写入 probe 后 cooldown 才有可验收基础。

### 清理
- 原 profile、账本、FilterConfig 和历史缓存保持。
- 应用已关闭；临时 ZIP / NSIS / probe 脚本 / 快照目录已清理。
- 已合并本地分支清理、worktree prune、36 项既有未跟踪证据保留均由本机报告；没有执行 `git clean`。
- 主仓本地 HEAD `044f5d6`，status 36 项未跟踪；本轮远端操作未访问或修改用户本地文件。

### 当前最终状态
- 全池处理：PASS。
- 用户数据隔离：PASS。
- inclusive overlap 请求边界：PASS。
- 成功探测 / cooldown 实际命中：REJECT（1 条历史 probe、0 次本轮 cooldown hit）。
- Eastmoney Windows IPC 请求：REJECT（两个 IPv4 节点 Rustls peer closed）。
- 第二轮 33.67 秒：REJECT（706.662 s）。
- P2 / P8：REJECT；PR #256 CI 与原机 live 复验未完成。

### PR #256 exact-head CI 修复记录（截至 HEAD `6237bda5c24c5180d556c3515f4e44b0776586d1`）
- PR #256 当前 exact HEAD：`6237bda5c24c5180d556c3515f4e44b0776586d1`，仍 OPEN，base 为 main `343222c4ef48db8aa8c6ebcf0210119333107605`。
- Frontend run `49580563664` terminal SUCCESS：Unit / production build 与 Browser E2E 均 SUCCESS。
- Native run `49580563703` 查询时仍 IN_PROGRESS：Windows job `152670487016`（Rust fmt / unit tests / Windows installer）与 Android smoke job `152670487736` 尚未终态；Android upgrade-compatible signed release job `152670490805` SKIPPED（既有签名条件）。
- 此 PR 的 exact-head Native 修复过程：`c66e557` 首次 Windows Rust gate 因 rustfmt 格式失败；`da20a9c` 更新过时的 `only_szse_uses_the_windows_curl_transport` 测试后，第二轮 Rust gate 又因该测试新断言的行宽格式失败；`6237bda` 已按 rustfmt 给出的格式调整。两个旧失败 head 的结果保留，当前 head 必须重新终态验收。
- 新 head 目标是验证 27 项左右的 Windows Rust library tests（此前 `c66e557` 日志为 26 pass / 1 fail / 2 ignored；唯一失败为旧断言，且没有生产代码编译错误）。不得仅因新测试文件通过而忽略原有测试。
- PR 未合并、未生成新 main artifact；即使 CI PASS，仍需使用原 profile 做两个 Eastmoney host 的真实 curl 请求验证和全池双轮实测。当前 P2/P8 继续 REJECT。

### PR #256 已合并与 main exact-head 验收（main `9afcd1d0f5bb20d4819a3fcaaae87bd48974930b`）

- PR #256 <https://github.com/just2512/fund-boll-ledger/pull/256> 已以 exact head `6237bda5c24c5180d556c3515f4e44b0776586d1` squash 合并，merge commit 为 `9afcd1d0f5bb20d4819a3fcaaae87bd48974930b`；GitHub main ref 已核实指向该 SHA。
- PR exact-head Frontend run `49580563664` terminal SUCCESS：Unit / production build 与 Browser E2E 全部 SUCCESS。
- PR exact-head Native run `49580563703` terminal SUCCESS：Windows Rust fmt / `cargo test --lib` / installer SUCCESS；Android ARM64 ephemeral-signed smoke SUCCESS；Android upgrade-compatible signed release 按既有签名条件 SKIPPED。
- PR main 代码变化 6 个文件：Windows allowlist curl host、Tauri module test registration、旧测试断言更新、新 Windows 路由测试、Cargo/transport 注释。无新增依赖、服务、数据库结构、数据源或产品功能。
- Windows PR artifact：ID `16902000355`，`fund-boll-ledger-windows-x64`，9,995,277 bytes，archive SHA256 `490ef03049761fb82f0422fc57e67b8681e8d0f83ac784392c725287311d14fb`；仅为 PR 验证产物，不作为 main 安装验收包。Android debug-only artifact ID `16901635314`，不具升级兼容性。
- main push Frontend run `49582381991` terminal SUCCESS：Unit / production build 与 Browser E2E 均 SUCCESS。
- main push Native run `49582382044` 查询时 IN_PROGRESS：Windows installer job `152677040605`、Android ARM64 smoke job `152677041051` 仍在构建；Android upgrade-compatible signed release job `152677043204` SKIPPED。main Windows artifact 尚未产生。
- PR #256 只证明 Windows 路由选择和编译/单测正确，不证明 Windows 系统 curl 对 Eastmoney 实际连通。必须等待 main Native artifact，覆盖安装原位置并复用原 profile，再验证 `push2.eastmoney.com` 与 `push2his.eastmoney.com` 的真实 HTTP 状态、remote IPv4、JSON/日线解析、同源尾部重叠和成功 probe 写入。
- 在上述 live 请求通过并完成同日全池双轮前，cooldown 命中与第二轮 33.67 秒继续为 REJECT；P2/P8 不得因 PR merge 或 CI 通过而标记 PASS。

### main `9afcd1d` 合并后 CI 与 Windows artifact 终态

- main SHA：`9afcd1d0f5bb20d4819a3fcaaae87bd48974930b`，由 PR #256 squash merge。
- Frontend run `49582381991` terminal SUCCESS：Unit / production build 与 Browser E2E 均 SUCCESS。
- Native run `49582382044` terminal SUCCESS：Windows Rust fmt / `cargo test --lib` / upgrade contract / installer build / artifact upload SUCCESS；Android ARM64 smoke SUCCESS；upgrade-compatible Android signed release 按既有签名条件 SKIPPED。
- main Windows artifact：ID `16901117846`，名称 `fund-boll-ledger-windows-x64`，大小 9,994,635 bytes，archive SHA256 `cad5b7525850a47294265e06c38b9bfd94f5c0882502f9b0202c02ad724b5cdf`。
- main Android debug-only smoke artifact：ID `16901087802`，大小 7,801,070 bytes，SHA256 `ff693dd2de27812484516c4a2c82c8c4029f81fbf52eae61e9221ab448476495`；不作为升级兼容正式包。
- PR #256 与 main 两套 CI 均通过，但这只证明 Windows route tests、Rust library tests 和 installer build 正确；不能替代原 Windows 机器的 Eastmoney live HTTP/JSON/尾部重叠验收。
- 下一项是使用 main artifact 覆盖安装原位置并复用原 WebView2 profile，不清缓存、不切换 profile、不删除 unavailable；先对 `push2.eastmoney.com` / `push2his.eastmoney.com` 做真实请求，核验 HTTP status、curl 实际 remote IPv4 与 parser，再执行 1,722 只 ETF 同日双轮。只有成功持久化 probe 和第二轮 cooldown 命中后才重判 P2/P8；33.67 秒门槛仍由实测判定。

### PR #257：Windows Eastmoney 精确接口限制与 live overlap 验收

- PR：<https://github.com/just2512/fund-boll-ledger/pull/257>；基线 main `9afcd1d0f5bb20d4819a3fcaaae87bd48974930b`；当前 exact HEAD `df0740eb3b7f75b9bfea9c5198e59ac3eb77cfb9`。
- 补齐 #256 合并后仍未显式约束的 native Eastmoney URL 路径：`push2.eastmoney.com` 只允许现有单只报价和批量报价接口；`push2his.eastmoney.com` 只允许现有 K 线接口；不扩大 host allowlist。
- 新增 Windows ignored live acceptance，直接调用生产 IPv4 pinning + 系统 curl transport；验证单只报价、批量报价和真实增量 K 线尾部重叠：
  - `510100`：`beg=20261213`，必须包含缓存尾日 `2026-12-14`。
  - `510020`：`beg=20261210`，必须包含缓存尾日 `2026-12-11`。
- 当前 exact head Frontend run `49676279763` terminal SUCCESS：73 test files passed / 9 skipped；705 tests passed / 10 skipped；Browser E2E SUCCESS。
- 当前 exact head Native run `49676279744` 查询时 IN_PROGRESS：Windows installer job `153013410711` 仍处于 Test and build；Android ARM64 debug smoke job `153013421346` 仍处于 Build ARM64 APK；upgrade-compatible signed release 按既有签名条件 SKIPPED。上一 head `e06bf035...` 的 Windows 失败原因为 rustfmt 格式不匹配，已在当前 head 修正；不得混用旧 head CI。
- ignored live test 不由 GitHub CI 自动执行；必须在原 Windows 机器上手动运行，确认真实 HTTP 200、请求 JSON parser、实际 IPv4、K 线尾部重叠。即便 live test 通过，仍须在原 profile 对 1,722 只 ETF 双轮扫描，才能验收实际 probe/cooldown 和 33.67 秒目标。
- PR 未合并、未生成新的 main artifact；P2/P8 原 profile 实测仍 REJECT。不得将 #256 的 main artifact 或 CI 通过等同于 #257 的 live transport 已验收。

### PR #257 已合并与 main push CI（main `220ffa1be727505f568692228fc495f13ab8d2fa`）

- PR #257 <https://github.com/just2512/fund-boll-ledger/pull/257> 已以 exact head `df0740eb3b7f75b9bfea9c5198e59ac3eb77cfb9` 合并，squash merge commit 为 `220ffa1be727505f568692228fc495f13ab8d2fa`；GitHub main ref 已核验指向该 SHA。
- PR exact-head Frontend run `49676279763` terminal SUCCESS：73 test files passed / 9 skipped；705 tests passed / 10 skipped；Browser E2E SUCCESS。
- PR exact-head Native run `49676279744` terminal SUCCESS：Windows Rust fmt / `cargo test --lib` / Windows installer SUCCESS；Android ARM64 debug smoke SUCCESS；upgrade-compatible Android signed release 按既有签名条件 SKIPPED。
- PR Windows artifact：ID `16944013130`，`fund-boll-ledger-windows-x64`，9,997,792 bytes，archive SHA256 `d6822eacf2cb06872339749fd6817e3e0d1b2bd9502bdecf25c1d69d62f238e6`。Android debug-only smoke artifact ID `16942424306`，7,801,270 bytes，不作为可升级正式包。
- main push Frontend run `49677434499` terminal SUCCESS：Unit / typecheck / benchmark / production build 与 Browser E2E 全部成功（705 tests PASS / 10 SKIPPED）。
- main push Native run `49677434352` 查询时仍 IN_PROGRESS：Windows job `153017457145` 仍在 `Test and build`；Android smoke job `153017456679` 仍在 `Build ARM64 APK`；Android upgrade-compatible signed release job `153017458926` 按既有签名条件 SKIPPED。main artifact 尚未产生。
- PR #257 的 ignored Windows live test 不由 CI 自动执行。必须在目标 Windows 主机用 main artifact / 原 profile 完成真实 HTTP、remote IPv4、JSON parser 和缓存尾日重叠验证，再执行 1,722 ETF 原 profile 双轮。当前 P2/P8 仍 REJECT，33.67 秒门槛没有新设备证据。

### main `220ffa1` 的合并后 Frontend / Native CI 与 Windows artifact

- GitHub main ref 已核验指向 `220ffa1be727505f568692228fc495f13ab8d2fa`（PR #257 squash merge）。
- Frontend run `49677434499` terminal SUCCESS：Unit / typecheck / benchmark / production build 与 Browser E2E 全部 SUCCESS；73 test files passed / 9 skipped，705 tests passed / 10 skipped。
- Native run `49677434352` terminal SUCCESS：Windows Rust fmt / `cargo test --lib` / Windows installer / artifact upload SUCCESS；Android ARM64 debug smoke SUCCESS；upgrade-compatible signed release 按既有签名条件 SKIPPED。
- main Windows artifact：ID `16944033092`，名称 `fund-boll-ledger-windows-x64`，大小 9,997,097 bytes，archive SHA256 `0bb7c02fae655ce22d06b26814fcdea7fd746e430efe992f4533f0428eb0e111`。
- main Android debug-only smoke artifact：ID `16944387599`，大小 7,801,268 bytes，SHA256 `d6bc15bc143a2e629f5b07fb6c57116aeefad83fde9a8a58f828a34aa6579e92`；非升级兼容正式包。
- PR #257 live Windows curl 测试是 ignored，CI 只验证其编译、Rust 单测和 installer 构建；它仍需在目标 Windows 主机运行后才能证明 Eastmoney 两个 IPv4 节点的实际可达性、HTTP/JSON 解析与缓存尾部重叠。
- 原 profile 用户数据保护仍沿用本轮设备报告：不得清缓存、切换 WebView2 profile、删除 unavailable、改变 FilterConfig 或基金账本。main 新 artifact 尚未在原 profile 安装并完成新的 1,722 ETF 双轮，因此成功 probe / cooldown 与 33.67 秒目标继续 REJECT/MISSING，P2/P8 不升级 PASS。



## 2026-12-16：Windows Eastmoney history Schannel 实测 REJECT 与 TLS 隔离批次

### 目标设备真实传输探针（基线 main `220ffa1be727505f568692228fc495f13ab8d2fa`）

- 用户在原 Windows/Tauri 机器运行生产原生 IPv4 curl 探针。单只 quote：HTTP 200，remote IPv4 `43.144.251.121:443`，413 ms；batch quote：HTTP 200，286 ms。
- history host `push2his.eastmoney.com` 解析并尝试 `120.79.243.12:443`、`120.79.123.125:443`；两个节点均为 curl exit code 56：`schannel: server closed abruptly (missing close_notify)`。history 无 HTTP 响应，K 线解析未开始。
- 结论：quote / batch quote transport PASS；Windows Schannel history transport REJECT；缓存尾部 overlap UNKNOWN（无 K 线响应，不能证明 510100 / 510020 重叠）；本次未启动全池扫描。原 WebView profile、5,037 条历史缓存、FilterConfig、Fund / Trade / PriceSnapshot 未触碰。
- 用户本机保留的原始证据路径：`docs/ETF_SCANNER_P2_EASTMONEY_CURL_PROBE_20261216_220ffa1.md`。该文件本次未在 GitHub main 上找到，不将其描述为已提交仓库证据。
- 失败定位：DNS 解析与 TCP 连接已达；TLS Schannel 被对端异常关闭；HTTP / JSON / K 线 / overlap 均未到达。不得用 quote HTTP 200 推断 history 可用，也不得清缓存、改 cooldown 或放宽 overlap。

### PR #258 Provider 诊断已合并

- PR #258 exact head `c273ee8ec112c232fe4ba00847d3a79abfe01d0a` 的 Frontend 与 Native exact-head CI 均 SUCCESS；Windows installer 与 Android ARM64 smoke SUCCESS，Android upgrade-compatible signed release 按既有签名条件 SKIPPED。
- PR #258 已 squash 合并，main merge commit：`03fa8f86de56206bf337118627b66a8f435f48d2`。
- 变更在既有扫描进度中暴露 Provider attempts、非空 / 空响应、超时、传输错误、无效响应、重叠拒绝、探测持久化、检查点写入失败与 cooldown 命中；不改变 Provider 选择、缓存 schema、MACD、minBars 或用户数据。
- main Frontend run `49693378161` terminal SUCCESS；main Native run `49693378115` 当时仍 IN_PROGRESS，后续终态需按 exact main SHA 追加，不从 PR CI 外推。

### PR #259：仅隔离 push2his TLS 后端

- PR：<https://github.com/just2512/fund-boll-ledger/pull/259>；base main `03fa8f86de56206bf337118627b66a8f435f48d2`。
- 当前提交：`f0590bc21b2ee6984a399a7f24523d6c1bccb615`；独立分支 `fix/p2-eastmoney-openssl-history-transport-20261216`。
- Windows quote `push2.eastmoney.com` 与 SZSE `fund.szse.cn` 保持原 System32 curl / Schannel 路径；只有 `push2his.eastmoney.com` 要求本机已存在并经 `curl.exe --version` 识别为 OpenSSL / LibreSSL / BoringSSL 的 curl。
- 只检查已有 Git for Windows / MSYS2 常见安装位置和 PATH；不下载、不捆绑、不新增 runtime dependency。若不存在替代 TLS 栈，返回 `EASTMONEY_TLS_BACKEND_UNAVAILABLE`，跳过同一确定性配置错误的通用重试，让现有 Tencent / BaoStock 补位流程接手。
- 保持原 host/path allowlist、HTTPS hostname/SNI、证书验证、IPv4 pin、HTTP/1.1、请求 URL 与 K 线参数、响应 remote IP 校验、超时、取消和临时文件 RAII。
- 新增 Windows ignored live test：同一 push2his IPv4 / URL / `beg` / `end` 对比 Schannel 与 OpenSSL-compatible curl，并验证 510100 `beg=20261213` 包含缓存尾日 2026-12-14、510020 `beg=20261210` 包含缓存尾日 2026-12-11。
- 运行命令：`cargo test --manifest-path src-tauri/Cargo.toml --lib live_compare_eastmoney_kline_schannel_and_openssl_tls -- --ignored --nocapture`。
- 旧 PR head `05bc0cecf57f4730fd6a0dce4c897ff0e9f581f7` 的 Windows Native job 因 10 处 rustfmt 格式差异失败；未进入 Cargo 单测 / Windows installer 步骤。已按 CI rustfmt diff 修正并生成新 exact head `f0590bc`，新 head Frontend / Native CI 已触发，终态待补。
- CI 通过不等于 OpenSSL history 实际连通。只有目标 Windows 设备的替代 TLS 请求取得 HTTP 200、正确代码与非空 K 线，并通过两只 ETF overlap，才允许进入原 profile 的全池双轮验收。

### 当前门禁

- 原始 Schannel quote / batch quote：PASS。
- 原始 Schannel push2his history：REJECT。
- 原始 history K 线与 overlap：UNKNOWN。
- PR #258 Provider 诊断：已合并；PR #259 TLS 隔离：IN_PROGRESS，等待新 exact-head CI 与目标 Windows live comparison。
- P2 / P8：继续 REJECT。不得因 PR #258 合并、PR #259 CI 通过或单只 TLS 探针通过就标记 P2/P8 PASS。
- 下一次生产验收必须在 PR #259 合并及新 main artifact 生成后，复用原安装位置 / 原 WebView2 profile / 原 IndexedDB / 原 FilterConfig；先运行单只 history + overlap live gate，再运行 1,722 只双轮全池。不得清缓存、切换 profile、删除 unavailable、改变 FilterConfig 或基金账本。

## 2026-12-16：Eastmoney history TLS 能力缺失分类、快速失败集成与主线重验

### 目标 Windows 主机 OpenSSL-compatible curl live test

- 测试基线 main：`220ffa1be727505f568692228fc495f13ab8d2fa`；测试工作树对应 PR #259 exact head：`f0590bc21b2ee6984a399a7f24523d6c1bccb615`。
- 真实检查识别到 `C:\\WINDOWS\\System32\\curl.exe` 为 Schannel；本机另一个 Git mingw64 `curl.exe` 也为 Schannel。扫描到的 curl 可执行文件仅有这两份，没有 OpenSSL / LibreSSL / BoringSSL 后端。
- ignored comparison 在替代 TLS 后端前置条件检查处停止，耗时 0.24 s；未解析 IPv4、未发出 quote / history HTTP 请求、未读取 K 线、未执行 overlap。结论严格记为 **MISSING（目标机缺少被要求的传输能力）**，不是本轮传输 REJECT，也不是 PASS。
- 上一轮 main `220ffa1` 的 Schannel 实测仍保留独立结论：quote / batch quote HTTP 200；history 两 IPv4 的 TLS 连接被对端关闭，无 HTTP 响应；K 线 / overlap UNKNOWN。不得合并两轮证据，将本轮 MISSING 误写成再次 TLS 失败。
- 目标机证据文件由用户本地保存：`docs/ETF_SCANNER_P2_OPENSSL_TLS_LIVE_20261216.md` 与同名 `.raw.txt`；SHA256 前缀分别为 `f2b3c9f6` / `a7ab8aac`。文件尚未证明已提交仓库，不将它们标记为 main tracked artifact。
- 本轮不安装、不下载、不捆绑任何新工具；没有发起全池扫描；没有更改原 WebView2 profile、5,037 条历史缓存、FilterConfig、Fund / Trade / PriceSnapshot。用户报告本轮临时 detached worktree 已移除并 prune（11 → 10），本机可安全删除的已合并分支为 0；没有执行 `git clean`。

### PR #259 exact-head CI 与合并范围

- PR #259：`https://github.com/just2512/fund-boll-ledger/pull/259`；base main `03fa8f86de56206bf337118627b66a8f435f48d2`；exact head `f0590bc21b2ee6984a399a7f24523d6c1bccb615`。
- Exact-head Frontend run `49694004110` terminal SUCCESS：Unit / production build 与 Browser E2E 全部 SUCCESS。
- Exact-head Native run `49694004096` terminal SUCCESS：Windows Rust tests / installer 与 Android ARM64 ephemeral-signed smoke SUCCESS；Android upgrade-compatible signed release 按既有签名条件 SKIPPED。
- 由于目标机没有 OpenSSL-compatible curl，本 PR 不可解释为 Eastmoney history TLS 已修复。经 PR 描述补充并按此范围 squash 合并：只合入已存在的传输能力识别、缺少后端时返回 `EASTMONEY_TLS_BACKEND_UNAVAILABLE`、跳过该确定性错误的重复 transient retry，让既有分源队列与 BaoStock / 腾讯补位继续执行；同时保留本机以后已有兼容 TLS 后端时的隔离传输路径。
- PR #259 merge SHA：`dbd0b3cade9276ebe970a9fbb806146a87a64466`；合并后 GitHub main ref 已核验指向该 SHA。
- 本次没有改 Provider 名单、cohort 分配/覆盖率排序、单证券单 Provider 序列、不复权约束、缓存 schema / probe / overlap、minBars、MACD、全池范围、用户数据或后台调度。

### 合并后 main exact-SHA CI（仍待终态）

- Main SHA：`dbd0b3cade9276ebe970a9fbb806146a87a64466`。
- Main push Frontend run `49701620639` 与 Native run `49701620697` 均已按该精确 SHA 触发；本条记录写入时两者均 IN_PROGRESS。不得引用 PR #259 exact-head CI 替代合并后 main CI；终态必须另行追加。
- main Native 的 Android upgrade-compatible signed release 按既有签名条件 SKIPPED；不能将其描述为可升级 Android 正式包已构建。

### P2 / P8 当前判断与后续门禁

- Eastmoney history transport：本机兼容后端 **MISSING**；历史服务实际 TLS 可用性仍未恢复证明。百度 ETF 前复权历史继续拒绝，不作为第四个不复权 Provider。
- 合规历史源仍为东方财富、BaoStock、腾讯三个。v1.2 §11.3 的互斥 cohort 并行 + 失败标的按首轮实测 sufficient / valid 覆盖率补位规则，在 main 已有生产实现；不得把设计误写成待新建功能，也不得改成“每只 ETF 同时请求所有源”。
- main 当前已有 IndexedDB 独立历史缓存、批量预加载、来源身份校验、同源增量及尾部 overlap、Eastmoney 分页 checkpoint / resume、15 分钟成功 probe cooldown。已有机制不等于性能 PASS；不得仅因 cache 模块、单测或 CI 存在而判定热刷新已优化到位。
- 最近有台账证据的完整原 profile 测试仍显示 1,722 只双轮第二轮 576.267 s（2026-12-15，main `f1765e3e...`），以及历史运行 706.662 s；均未达到 33.67 s。当前 `dbd0b3c` 尚无原 profile 生产 fallback smoke 或全池双轮数据。
- 因此全池数据覆盖、源隔离和旧数据保护的历史 PASS 不代表本次合并后通过；P2 / P8 继续 **REJECT**。必须先在新 main artifact / 原 profile 验证 Eastmoney 缺少后端时立即走已准入 Tencent / BaoStock 补位，检查 Provider attempts、非空响应、历史深度、失败原因、cache hit/miss、checkpoint 与数据隔离，再运行官方实时池双轮；第二轮 wall-clock 必须 ≤ 33.67 s。禁止清缓存、切换 profile、重置数据库、删除 unavailable、放宽 minBars 或修改 FilterConfig。

### 2026-12-16 文档边界澄清与独立回归测试

- README 旧基金 BOLL 行情回退描述仍保留；在“证券扫描器执行标准”中明确区分 ETF 扫描历史 Provider：仅东方财富、BaoStock、腾讯三个不复权来源；百度前复权不进入 ETF MACD，也不作为第四个准入 Provider。提交：`5dd4276ba10637a96f6f81f33f4042cdc70560b2`（docs branch）。
- PR #260：`https://github.com/just2512/fund-boll-ledger/pull/260`；base `dbd0b3cade9276ebe970a9fbb806146a87a64466`；head `b9835e9d0b94f84235fb94b022d66c81c40c45a4`。只修改 `src/etf-screener/manual-scan.provider-cohorts.test.ts`，新增确定性 TLS backend MISSING 后不重试 Eastmoney、按现有覆盖率排名由单个备用 Provider 补位的回归测试；不改生产代码。
- PR #260 Frontend run `49701839793` terminal SUCCESS：单测 / build / browser E2E 均 SUCCESS；新增测试已进入通过的单测任务。Native run `49701839745` 的 Rust fmt / unit test SUCCESS、Android ARM64 smoke SUCCESS；Windows installer `Test and build` 在本记录更新时 IN_PROGRESS；Android upgrade-compatible release SKIPPED。必须待 Native 整体终态后再决定是否合并。
- 合并后 main `dbd0b3cade9276ebe970a9fbb806146a87a64466` 的 Frontend run `49701620639` terminal SUCCESS；Native run `49701620697` 的 Rust fmt / unit test SUCCESS、Android ARM64 smoke SUCCESS；Windows installer `Test and build` 更新时仍 IN_PROGRESS；upgrade-compatible release SKIPPED。main Windows artifact 尚未产出。

### PR #260 合并及第二次 main exact-SHA 重验

- PR #260 exact-head Frontend run `49701839793` terminal SUCCESS；Native run `49701839745` terminal SUCCESS。Windows desktop installer / Rust fmt + unit tests / Android ARM64 ephemeral-signed smoke 均 SUCCESS；Android upgrade-compatible signed release 按现有仓库签名条件 SKIPPED。
- PR #260 squash merge SHA：`4ed4be02099966d55ef21ec53b7d0a07d47ee75f`；已核验 main ref 指向该 SHA。PR 只增加 `manual-scan.provider-cohorts.test.ts` 一条确定性 TLS MISSING → 不重复请求 Eastmoney → 单个 coverage-ranked BaoStock fallback 的回归测试，不改生产代码。
- 新 main exact-SHA Frontend run `49703102956`、Native run `49703102945` 已触发；写入本条记录时均 QUEUED。必须继续核验该 SHA 的终态 CI。较早 main `dbd0b3c` 的 Frontend run `49701620639` 已 SUCCESS；其 Native run `49701620697` 当时仍处于 Windows installer Test and build，不可代替新 main run。
- PR #260 / main CI 通过仅证明 MISSING 快速失败和扫描层回退逻辑有自动化回归保护；真实 Provider 覆盖、原 profile 双轮 33.67 s 仍未验证，P2 / P8 保持 REJECT。

## 2026-12-16：main 4ed4be0 原 profile 双轮复测与下一轮报价重试优化

### main exact-SHA CI / 安装

- 本轮生产验收精确 main SHA：`4ed4be02099966d55ef21ec53b7d0a07d47ee75f`。
- Frontend run `49703102956` terminal SUCCESS：Unit / production build / Browser E2E 全部 PASS。
- Native run `49703102945` terminal SUCCESS：Windows fmt / Rust unit tests / Windows installer / Android ARM64 debug smoke PASS；Android upgrade-compatible signed release 按仓库现有签名条件 SKIPPED。
- Windows artifact ID `16956018142`，`fund-boll-ledger-windows-x64`，大小 10,030,334 bytes；用户报告原安装路径覆盖安装成功，artifact SHA256：`2057ce660a87c6267872148e404cd097101120d77e87b7f2841491179c52d75d`。

### 原 profile 真实双轮扫描结果（用户设备证据）

- 两轮实时官方 ETF 池：`1,723 行 / 1,723 唯一代码`；相对前一次 1,722 基线新增 1 只。本轮以及以后验收都以实时官方名单去重数为准，不固定写死 1,721 / 1,722。
- 第一轮 `87.183 s`；第二轮（同进程、同日）`45.861 s`。相对 `33.67 s` 门槛，第二轮 REJECT，超过门槛 `12.191 s`（约 36.2%）。P2 / P8 继续 **REJECT**。
- 月 / 周 / 日周期结果（两轮相同）：月线 `ready / insufficient / unavailable = 844 / 871 / 8`；周线 `1450 / 268 / 5`；日线 `1685 / 36 / 2`。
- 最终历史来源：东方财富 `867`（日 ready `847`）、BaoStock `227`、腾讯 `627`（日 ready `611`、日 insufficient `16`）、无可用来源 `2`。两只无法取得有效数据的证券：`563280`（A50 增强 ETF）、`158060`（创业板金融科技 ETF 长城）；不得因全池逐项处理完成而将两只数据失败改成 PASS。
- Provider history attempts / responses：东方财富 `64 attempts / 0 non-empty / 0 empty / 0 timeout / 64 transport errors`；BaoStock `7 attempts / 0 non-empty / 0 empty / 0 timeout / 0 transport errors / 7 invalid`；腾讯 `4 attempts / 2 non-empty / 0 empty / 1 timeout / 0 transport errors / 1 invalid`。
- Eastmoney TLS 快速失败生效：两轮 Eastmoney history 请求分别约 `449 ms` / `316 ms`，返回 `EASTMONEY_TLS_BACKEND_UNAVAILABLE`；旧版对 1,046 只反复进行 Eastmoney 无效请求的路径没有重现。TLS 不可用已不再主导本轮耗时。
- 缓存：`hit / miss / error = 1725 / 26 / 0`；IndexedDB history record 数 `5,037 → 5,037`，probe 记录 `1 → 3`。成功 probe 持久化 2 次，cooldown hit 0；两条腾讯 probe（`512970`、`530080`，probeDate `2026-12-16`）。Eastmoney 因能力 MISSING 没有有效同源 overlap；checkpoint 写失败 0、overlap 拒绝 0。
- 数据保护：原 profile 保留；FilterConfig 前后完全一致（仅月线启用，minBars=100）；Fund / Trade / PriceSnapshot 保持 `4 / 3 / 1`；未清缓存、未切换 profile、未修改账本。两轮快照差异只出现在易变报价时间 / 报价来源 / fetchedAt 字段；bar / period 变化 0，无伪造当日 K 线、无跨 Provider 拼接。
- 本轮设备报告：`D:\\fund-boll-ledger\\docs\\ETF_SCANNER_P2_MAIN_4ED4BE0_RUNTIME_EVIDENCE.md` 与对应 JSON；原始 scan1 / scan2 meta、snapshot、probe、pre/postflight、cache snapshots 位于 `C:\\Users\\Jerry\\.claude\\jobs\\e17c4833\\tmp\\acc-4ed4be0\\`。这些是用户本机证据，未自动等同为 Git-tracked 文件。
- 本机清理报告：已合并本地分支 `0`（当前仅 main，按规则保留）；本轮临时 worktree `0`；临时文件清理 `0`（安装包、原始快照作为验收证据保留）；`git clean` 未使用。未删除任何用户证据。

### 45.861 秒第二轮的实测耗时定位

- 主要可优化项 A：Eastmoney bulk quote `push2` 本轮 `104 requests / 22.9 s cumulative`。主线 `src/etf-screener/eastmoney-scan-source.ts` 将全池拆成每批 50 只，1,723 只理论首轮为 `ceil(1723 / 50) = 35` 批；每批目前走通用 3-attempt transient retry。104 与 `35 × 3 = 105` 极接近，推测重复瞬态重试占主要请求量。注意这是基于批次数的强线索，不在没有 HTTP status / request correlation 的情况下把推测写成已证实根因。
- 主要可优化项 B：BaoStock `7 attempts / 9.77 s cumulative / 7 invalid`。该指标说明是响应内容被判为 invalid，不是 timeout 或 transport error；在获得每只 ETF 对应的原始 BaoStock 返回错误前，不得调小 timeout、跳过校验或降低历史深度。
- 本轮第二轮 `45.861 s` 中，Eastmoney history TLS 仅 `316 ms`，不应再围绕 TLS 做并发或重试改动。先减少报价批次重复请求，再用原 profile 双轮实测决定是否已达到 `33.67 s`；剩余 BaoStock invalid 需按代码及原始错误定位。
  
### PR #261：Eastmoney 可回退批量报价单次尝试（待 exact-head CI）

- PR：`https://github.com/just2512/fund-boll-ledger/pull/261`；base main `4ed4be02099966d55ef21ec53b7d0a07d47ee75f`；branch `perf/etf-bulk-quote-failover-20261216`；exact head `b08d4e97809139fbe7568fce8e4b12744cb97230`。
- 仅修改 `src/etf-screener/eastmoney-scan-source.ts` 与对应测试：批量 `ulist.np/get` 报价预取使用 `maxAttempts=1`；失败或部分结果仍被视为不可信，并进入现有腾讯批量报价回退。只改变这个可替代的批量预取请求预算。
- 保留单证券报价 3 次重试、Eastmoney 所有历史请求重试策略、4 并发 / 150 ms 启动间隔、数据解析、源可信时间、市场代码校验、腾讯 fallback、全池范围、MACD / minBars、历史数据、用户 profile / cache / ledger。
- 增加 HTTP 503 批量请求只发起一次且返回空可信报价映射的回归测试；Frontend / Native exact-head CI run `49736675261` / `49736675224` 已触发，创建时 QUEUED，须等待终态。
- PR #261 不得因 CI PASS 就合并后宣布性能目标达成。目标设备下一轮须记录 Eastmoney quote batch requests 是否由 104 降至不超过 35 个批次请求（成功批次每批最多 1 次；失败也最多 1 次），Tencent fallback 请求数与耗时、全池第二轮 wall-clock 及数据源可信日期。只有原 profile 第二轮 ≤33.67 s 且所有原数据隔离 / 深度 / overlap 门槛 PASS，P2/P8 才可升级。

### PR #262：首轮 Provider 覆盖率冻结与可观测

- PR：`https://github.com/just2512/fund-boll-ledger/pull/262`；base main `4ed4be02099966d55ef21ec53b7d0a07d47ee75f`；branch `diag/etf-first-round-coverage-20261216`；exact head `4bc6da189c7a6d0a0edfbaecff770021a8f96fa7`。
- 主线已有 `ProviderCoverage` 汇总与首轮 cohort 统计，但原来只在局部 Map 中用于 fallback 排序，没有出现在 `ManualEtfProviderDiagnostic` / `ScannerPage`。本 PR 将 `firstRoundAssigned / firstRoundValid / firstRoundSufficient` 接入原有诊断，不创建新页面或新扫描能力。
- 原 fallback 代码在每轮后调用 `recordCoverage`，把补位结果回写同一 Map；手册要求每一轮都按首轮实测 rates 排序。本 PR 在首轮结束时冻结 `firstRoundCoverage`，所有补位轮次使用该快照，后续请求结果不再改写首轮指标。
- 增加两类回归断言：首轮全成功时每个 Provider 的三项计数与互斥 cohort 分配完全一致；Eastmoney 首轮 MISSING、BaoStock 补位成功时，BaoStock 的首轮 assigned/valid/sufficient 仍为 0，不把补位成功误计为首轮覆盖。
- Frontend run `49737297283`、Native run `49737297339` 已对 exact head 触发，写入时均 QUEUED；必须终态后才可集成。此 PR 不改变 provider priority、cohort assignment、4 并发、history/cache/minBars/MACD、用户数据或 P2/P8 门槛。

### PR #261 已合并：Eastmoney 批量报价单次尝试

- PR #261 exact head `b08d4e97809139fbe7568fce8e4b12744cb97230` 的 Frontend run `49736675261` terminal SUCCESS；Native run `49736675224` terminal SUCCESS：Windows fmt / Rust tests / installer 与 Android ARM64 smoke PASS；upgrade-compatible Android signed release 按现有仓库条件 SKIPPED。
- PR #261 squash merge SHA：`d8c20c4d21ba9ab33c20c6d39295551cbdfe4379`；已核验 GitHub main ref 指向该 SHA。
- Main exact-SHA Frontend run `49738173413` 与 Native run `49738173340` 已触发；记录本条时 Unit / production build SUCCESS，Browser E2E IN_PROGRESS；Native Windows Rust fmt / tests IN_PROGRESS，Android smoke IN_PROGRESS，signed-upgrade SKIPPED。仍须等待两条主线工作流终态。
- 该批次只把可选 Eastmoney `ulist.np/get` 每 50 只 ETF 的批量报价预取重试预算从通用 3 次调整为 1 次；失败/部分响应继续转入现有腾讯批量报价回退。单证券报价、Eastmoney history、BaoStock / 腾讯历史、共享 4 并发 / 150 ms 限流、验证规则、数据契约均不变。
- 运行证据中 `104` 次 `push2` 请求接近 35 批 × 3 次重试，是减少重复请求的依据；真实节省量仍须在下一个原 profile 双轮运行中测得，不能从代码变更或 CI 推断 P2/P8 PASS。

### PR #262 exact-head 验收（head `6fa1779d54bea7f194b9a8758e3232d0031a9169`）

- 最新 Head 已加入“首轮冷标的”标签澄清，旧 Head `4bc6da...` 的 CI 不再作为当前验收。
- Frontend run `49737703043` terminal SUCCESS：Unit / production build / Browser E2E 均 PASS。
- Native run `49737703039` 的 Windows Rust fmt / unit tests PASS，Windows installer `Test and build` 与 Android ARM64 APK build 本记录时仍 IN_PROGRESS；upgrade-compatible signed release 按原仓库条件 SKIPPED。未终态前不合并。
- PR #262 保持独立于 PR #261 的文件范围；首轮覆盖率诊断和 fallback rank 修正未改变扫描池、Provider 名单、并发、历史缓存、数据深度或用户数据。

### PR #262 已合并：首轮覆盖率冻结与可观测

- PR #262 exact head `6fa1779d54bea7f194b9a8758e3232d0031a9169` 的 Frontend run `49737703043` terminal SUCCESS；Native run `49737703039` terminal SUCCESS：Windows Rust fmt / tests / installer 与 Android ARM64 smoke 均 PASS；Android upgrade-compatible signed release 按仓库既有签名条件 SKIPPED。
- PR #262 squash merge SHA：`1628d582ac6c25af7c30b796690a873a9f43c7ab`；已核验 main ref 指向该 SHA。
- PR #262 变更范围仅为 `manual-scan.ts`、`ScannerPage.tsx`、`manual-scan.provider-cohorts.test.ts`。冻结首轮 `assigned / valid / sufficient` 统计，所有 fallback 排序轮使用首轮快照；补位结果不再写回首轮覆盖率；现有 Provider 诊断展示这三项首轮冷标的计数。
- 新 main exact SHA `1628d582ac6c25af7c30b796690a873a9f43c7ab` 已触发 Frontend run `49738889013`（QUEUED）与 Native run `49738889074`（IN_PROGRESS）。必须等待两条终态。
- PR #261 / PR #262 的 PR-level CI 均通过；PR #261 exact Native run `49736675224` terminal SUCCESS；PR #262 exact Native run `49737703039` terminal SUCCESS。合并后 main SHA 的验收必须另用 `49738889013` / `49738889074`，不得沿用 PR 或旧 main 的 CI。
- 当前原机性能数据仍是 main `4ed4be0` 第二轮 `45.861 s`，P2/P8 REJECT。批量报价单次失败切换和首轮覆盖率修复尚无合并后新 artifact 的原 profile 双轮结果，不得先升 PASS。

### main `1628d582` 合并后 exact-SHA CI（终态待 Native）

- Main SHA：`1628d582ac6c25af7c30b796690a873a9f43c7ab`（PR #262 squash merge）。
- Frontend run `49738889013` terminal SUCCESS：Unit / production build / Browser E2E 全部 PASS。
- Native run `49738889074` 更新本条时仍 IN_PROGRESS。Windows desktop installer job `153222545590`：`Verify Rust formatting and unit tests` terminal SUCCESS，`Test and build` IN_PROGRESS；Android ARM64 ephemeral-signed smoke job `153222545276`：`Build ARM64 APK` IN_PROGRESS；upgrade-compatible signed release job `153222548061` 按既有签名条件 SKIPPED。
- 未产生本 SHA 的 Windows installer artifact；不得在其产出并验证 SHA256 前覆盖安装，也不得开始本轮原 profile 双轮扫描。

### main `d8c20c4` CI 与 Windows artifact 终态

- main `d8c20c4d21ba9ab33c20c6d39295551cbdfe4379` 的 Frontend run `49738173413` terminal SUCCESS；Native run `49738173340` terminal SUCCESS：Windows desktop installer / Rust fmt + unit tests / Android ARM64 smoke PASS；upgrade-compatible Android signed release 按现有仓库条件 SKIPPED。
- Windows artifact ID `16971212533`，`fund-boll-ledger-windows-x64`，大小 10,025,679 bytes；Android debug-only smoke artifact ID `16972005384`，7,801,352 bytes（不可升级）。
- main 随后因 PR #262 合并更新至 `1628d582ac6c25af7c30b796690a873a9f43c7ab`；该 SHA Frontend run `49738889013` terminal SUCCESS；Native run `49738889074` 更新本条时仍 IN_PROGRESS（Windows `Test and build`、Android `Build ARM64 APK`）。不得把 `d8c20c4` 的 artifact 当作 `1628d582` 的 Windows artifact。

## 2026-12-16: main 9c10419 runtime result and Eastmoney history TLS circuit

### Exact main runtime evidence (user-device original profile)

- Runtime main SHA: \`9c104194ff91e0615fcd9f34baaf7aaf8f4ac581\`; installed artifact SHA matched this main SHA.
- Frontend exact-main run \`49778431991\` and Native exact-main run \`49778432234\`: PASS.
- The live official ETF universe contained \`1,723 / 1,723\` unique codes in both runs; no scan issues and failed rows were 0.
- Scan 1: \`193.168 s\`; scan 2: \`179.763 s\`, same process and same trading day, with only \`6.25 s\` between runs. This is a valid immediate second-run sample.
- Eastmoney bulk quotes: \`35\` requests per run for 1,723 symbols; per-symbol Eastmoney quote requests: \`0\`. Tencent batch quotes: \`35\` requests per run and \`1,723 / 1,723\` valid quotes.
- BaoStock blacklist circuit: attempts fell from \`1,089\` to \`4\`; invalid responses fell from \`1,089\` to \`0\`. The four remaining attempts were the first already-in-flight requests when the circuit tripped; later securities did not log in again.
- History cache counters on both runs: \`670 / 2,136 / 0\` (hit / miss / error). Cache records remained \`5,038 → 5,038\`; only 30 \`fetchedAt\` values changed, with no bar or \`lastBarDate\` changes. Probe count stayed \`3 → 3\`; no new successful probe was persisted.
- FilterConfig remained byte-for-byte semantically identical (monthly only, \`minBars=100\`). Fund / Trade / PriceSnapshot remained \`4 / 3 / 1\`. Original profile and user evidence were preserved.
- P2 and P8 remain **REJECT**. The second run \`179.763 s\` is still above the \`33.67 s\` acceptance ceiling.

### Remaining measured bottleneck

- Eastmoney history started \`1,053\` requests in the second run. Together with \`35\` Eastmoney bulk quote requests, this is \`1,088\` request starts.
- The existing shared Eastmoney scheduler remains at four in-flight requests and a \`150 ms\` minimum start interval. The corresponding start-spacing lower bound is \`1,088 × 150 ms = 163.2 s\`; observed wall-clock was \`179.763 s\`.
- The BaoStock account-level blacklist is no longer the dominant repeated cost. The remaining redundant requests are caused by deterministic \`EASTMONEY_TLS_BACKEND_UNAVAILABLE\` from the Eastmoney **history transport** not being represented in the scan-local Provider health map.
- Eastmoney bulk quote requests are a separate working path and must remain enabled. A history TLS circuit must not disable the healthy batch quote prefetch.

### PR #265: scan-local Eastmoney history capability circuit

- PR: https://github.com/just2512/fund-boll-ledger/pull/265
- Base: \`9c104194ff91e0615fcd9f34baaf7aaf8f4ac581\`; current implementation head at this ledger update: \`3a5d8cf7b1a614dc884b6d7cf57b9d6c4d0d681f\`.
- Branch: \`fix/etf-eastmoney-history-circuit-20261216\`.
- Exclusive file ownership: \`src/etf-screener/manual-scan.ts\` and \`src/etf-screener/manual-scan.provider-cohorts.test.ts\`; no overlap with another code branch.
- The existing scan-scoped health map now recognises \`EASTMONEY_TLS_BACKEND_UNAVAILABLE\` for Eastmoney history, alongside the existing \`BAOSTOCK_BLACKLISTED\` condition. Only the explicit deterministic capability marker trips the Eastmoney circuit; HTTP 503, ordinary timeouts, transport errors and per-security data failures do not.
- The gate is applied to cold/full history, incremental history, warm-cache refresh, fallback race, and non-cache input paths. The healthy Eastmoney bulk quote prefetch is untouched.
- If an Eastmoney warm-cache refresh trips the history circuit, the scan continues through the existing admitted no-adjust history providers instead of treating the stale Eastmoney cache as a successful current refresh. Each resulting history series remains single-provider; adjustment, overlap, date confirmation, period depth and MACD validation are unchanged.
- A first exact-head regression run exposed an invalid test fixture: the test expected \`ready\` with fallback bars ending before the trusted quote date. The fixture was corrected so the cached Eastmoney series ends on the prior trading day while the fallback series reaches the quote trading date. No production validation was weakened.
- Exact-head CI for \`3a5d8cf7...\` at this update: Frontend Unit / production build **PASS**; Browser E2E **IN_PROGRESS**; Windows installer and Android ARM64 smoke **IN_PROGRESS**; upgrade-compatible signed release **SKIPPED** under the repository's existing signing condition. PR CI is not yet terminal and the PR is not merged.
- Real Windows original-profile double-run is still required after merge and installation. Revalidate all 1,723 live symbols, source attempts, response validity, confirmed history depth, single-provider provenance, cache and ledger isolation, and second-run wall-clock. Do not clear cache, change profiles, change FilterConfig, modify minBars, or remove unavailable results.
- P2 / P8 remain **REJECT** until the exact merged-main artifact passes the original-profile runtime acceptance, including second-run wall-clock \`≤ 33.67 s\`.

## 2026-12-16: main c4f19c8 original-profile runtime result

### Exact main runtime evidence (user-device original profile)

- Runtime main SHA: `c4f19c8703cf01884cac074d40944659cd81dbb9`; installed Windows artifact matched this exact SHA.
- Frontend exact-main run `49801093850` and Native exact-main run `49801094050`: terminal SUCCESS.
- Windows artifact SHA256: `3f5dc2f5cf8bb7271d8325cf43c1c1822fc17a11ffe63ad4153a1a27ceeef37e`.
- Official ETF universe: `1,723 / 1,723` unique codes; both scans had zero issues and zero failed rows.
- Scan 1: `74.923 s`; scan 2: `39.433 s`; same process and same trading day; only `7.654 s` between scans.
- Original profile preserved. History cache records `5,038 → 5,038`; probe records `3 → 5`; 1,049 records were updated with the 2026-12-16 K line. FilterConfig remained unchanged (monthly only, `minBars=100`). Fund / Trade / PriceSnapshot remained `4 / 3 / 1`.
- Eastmoney history requests fell from `1,053 / 1,053` to `4 / 4` (only already-in-flight requests); Eastmoney batch quote requests remained `35 / 35`; single-security Eastmoney quote requests remained `0 / 0`.
- Tencent batch quotes: `35 / 35`, with `1,723 / 1,723` valid quotes. Tencent history requests: `1,083 / 101`. BaoStock attempts: `4 / 2`; its account blacklist circuit remains effective.
- Final history source: Tencent for all `1,723` ETFs, without cross-Provider bar splicing. Daily states: ready `1,683`, insufficient `36`, unavailable `4`.
- Cache hit / miss / error: scan 1 `2,776 / 2,136 / 0`; scan 2 `1,798 / 180 / 0`. Checkpoint write failures `0`; overlap rejections `0`. Scan 1 successful probes persisted `4`; scan 2 cooldown hits `4`.
- P2 / P8 remain **REJECT** because scan 2 `39.433 s` exceeds the unchanged `33.67 s` ceiling by `5.763 s`.

### Measured remaining performance gap

- Eastmoney history transport is no longer the wall-clock bottleneck: only four already-in-flight history requests were observed, with approximately `92 ms` history-side elapsed time.
- The runtime trace identified approximately `21 s` from click to first completed row, while the 35 Eastmoney batch quote requests were still being completed. The current coordinator awaited the entire `loadQuotes()` promise before starting its bounded row worker pool.
- After row processing began, 101 Tencent history requests and processing/finalizing 1,723 rows consumed approximately another `18 s`.
- Do not increase the Eastmoney four-in-flight / 150 ms scheduler, loosen validation, or change the 33.67 s gate to address this gap.

### PR #268: stream quote batches into the existing bounded worker pool

- PR: https://github.com/just2512/fund-boll-ledger/pull/268
- Base SHA: `c4f19c8703cf01884cac074d40944659cd81dbb9`.
- Branch: `perf/etf-stream-quote-processing-20261216`.
- Owned files: `src/etf-screener/manual-scan.ts`, `src/etf-screener/eastmoney-scan-source.ts`, and their focused tests.
- The validated 50-symbol quote batches now publish independently. The existing four-worker pool can begin processing rows from a completed batch while the remaining batch requests continue. The full quote result remains awaited before snapshot completion.
- Missing or invalid quote rows remain unresolved until the existing Tencent batch fallback completes; any remaining missing rows retain the per-security quote fallback.
- Provider request concurrency, 150 ms Eastmoney start spacing, data source priority, same-provider history cache keys, overlap validation, history depth, adjustment policy, confirmed-date rules, and single-provider history provenance are unchanged.
- Exact-head Frontend / Native CI and regression results are required before merge. The PR is not evidence of P2/P8 PASS.
- After merge, install only the exact merged-main Windows artifact and repeat the original-profile immediate double scan. Keep P2/P8 REJECT unless scan 2 is `≤ 33.67 s` and every existing data-integrity gate passes.



## 2026-12-17：P1 三方审计与门槛 5 自动化回归收尾

### main 与合并证据

- 当前生产 main 基线：`60b5de050c66a26b01942c9c844f893f5f30be1b`。
- PR #275 已合并，merge SHA 与上述 main SHA 一致；改动仅涉及 SSE 官方分类映射及其测试。
- Frontend CI run `49962931814`、Native CI run `49962931872` 均对精确 main SHA 终态 SUCCESS。
- P2 / P8 沿用 `bdfbdb21ec6f1fb3384283e95b9ff44ab106012c` 原 profile 双轮实测 PASS；本次分类 / 货币映射变更未触及其运行链路，不把本次 CI 作为重新执行 P2/P8 实测的替代。

### P1 三方审计状态

- 官方名单实时对账：SSE 945/945；SZSE 40 页、784/784；合并默认官方集合 1,729，跨所重复 0。运行池 1,726 与默认官方集合 common 1,726、official-only 0、runtime-only 0；生产 `fetchOfficialEtfScanUniverse` 映射与运行池一致。
- 货币 ETF 边界：SSE 默认排除 24、显式纳入 24；SZSE 源内 3；默认运行池 1,726，显式纳入 1,753，差 27。Eastmoney 本轮对照为 UNKNOWN，不参与官方成员资格裁决。
- 状态公告：562210、158091、158110 的上市日期为 2026-12-17；扫描 asOf 为 2026-12-16，因此当日运行池未包含它们不构成漏项。159895 有 2026-12-22 终止上市及 2026-12-15 起停牌证据。530080、563280、512970 仅保留停牌 / 清算证据，未命中终止日期；510300 无状态公告。没有明确证据的状态保持 UNKNOWN，不从报价失败推断退市。
- 分类：SSE subClass 01/02/03/04/05/06/07/08/09/31/32/33/34/35/36/37/38 与官方标签逐项对应；SZSE tzlb 四类有来源，混合 / 未知值保持 unknown。PR #275 修正 SSE 04 为 unknown/cross_border、07 为 money_market；etfStyle 仅 SSE etfApType 可赋值，SZSE 保持 unknown。benchmark 的 provider、methodologyVersion、returnType、currency、fxHedged 缺少字段级证据时保持 null。
- P1 门槛 1、2、3、4、6、7、8：PASS；门槛 5：PARTIAL。P1 整体继续 IN_PROGRESS（7/8 门槛 PASS），不得虚报 PASS。

### 门槛 5 唯一剩余工作与受限执行方案

- 真实样本现状：新增 ETF 样本已有（562210、158091、158110）；退市 / 停牌样本已有（159895、530080、563280、512970）；分类映射已具备逐类官方来源，但 SSE subClass 04 本轮 live 行数为 0；尚未发现可验证的真实名称变化前后样本；现有自动化测试主要验证合成对象 / 映射函数，未把上述原始真实公告与交易所原始记录固定为回归夹具。
- 先从本机保留的 P1 原始官方响应、公告 PDF/TXT、历史快照和审计 JSON 中检索真实名称变更前后记录；仅当同一证券代码的两个官方来源快照 / 公告均可追溯时，才建立名称变化 fixture。若历史证据中不存在真实名称变化，继续记录 MISSING，不得编造名称或用模拟数据冒充真实样本。
- 将已有真实新增、终止上市 / 停牌公告与分类来源样本转成最小、脱敏且可追溯的 fixture；自动化测试必须经过生产解析 / 归一化 / 映射函数，断言代码、名称、上市日期、分类及状态 UNKNOWN / 已证实状态的边界。不得只测试手写的最终对象。
- 文件所有权拆分：新增 / 退市公告 fixture 与解析回归；分类真实来源 fixture 与分类映射回归；名称历史快照检索及真实样本回归。每个工作区只允许一个 Agent 修改其拥有的文件；测试共享入口 / 汇总文档由集成批次单独修改，避免同文件冲突。
- 验收必须同时具备：fixture 来源 URL / 抓取日期 / 原始文件 SHA256 / 原始字段片段；生产函数调用链测试；新增 / 退市 / 分类边界断言；若找到真实名称变化，再增加名称前后快照断言；全量单测、build、精确 head Frontend / Native CI。缺少名称变化真实样本时，门槛 5 仍 PARTIAL，P1 仍 IN_PROGRESS。
- 禁止新增生产功能、数据源、UI、状态枚举、后台任务或审计产品；仅补齐既有 P1 规则的证据夹具和回归测试。P1 未 PASS 前不得越过手册阶段依赖启动后续正式阶段。

### 设备端清理与能力边界

- 本节的本地工作区 / 分支 / 临时文件清理仍须由目标 Windows 主机上的 Claude Code 实际执行并报告；远端 GitHub 工具不能证明本机 worktree / 分支 / 临时文件已删除。
- 保留 P1 原始公告、官方响应、审计 JSON 和可追溯证据；不得使用 `git clean -fdx`，不得删除用户证据、安装包或未合并正式分支。


## 2026-12-17：P1 8/8 门槛关闭与 P3 当前阻塞重定位（main `8eee064`）

### P1 最终合入及精确 SHA 验收

- 当前生产 main：`8eee064ae63dba485950a99ce9297e256bf5fee7`；GitHub main ref 已核验指向该 SHA。
- PR #275：`60b5de0`，SSE 官方分类修正，已合入。
- PR #277：`48262c15b1e93b295c915c997714186fe16fc3e1`，新增 / 终止上市 / 停牌样本真实原始行回归，已合入。
- PR #278：`d2edbe654ac85dd613a78bcb7668ecaa4043d74b`，SSE / SZSE 分类真实来源回归，已合入。
- PR #279：`8eee064ae63dba485950a99ce9297e256bf5fee7`，同代码名称变更回归，已合入。
- exact-main Frontend run [49979732776](https://github.com/just2512/fund-boll-ledger/actions/runs/49979732776) 与 Native run [49979732774](https://github.com/just2512/fund-boll-ledger/actions/runs/49979732774) 均 completed / success，且 head SHA 与 main 完全一致。
- PR #277 / #278 / #279 均只增加真实来源 fixture 和回归测试（#275 为既有分类映射的最小生产修复），没有修改报价、历史数据、缓存、MACD、扫描调度、数据库或账本路径。
- 用户目标机提供的实时名单对账：SSE 945/945、SZSE 784/784、官方合计 1,729；运行池 1,726，common 1,726 / official-only 0 / runtime-only 0；货币 ETF 默认池 1,726，显式纳入 1,753（差异 27）。Eastmoney 对照 UNKNOWN，不参与官方成员资格裁决。实时原始审计资料由目标机路径 `docs/ETF_SCANNER_P1_AUDIT_20261217.md` 和对应本地证据目录保留；未把本机路径描述为仓库已跟踪文件。
- 门槛 5 真实样本：562210 / 158091 / 158110 新上市，159895 终止上市公告，530080 / 563280 / 512970 停牌 / 清算相关公告；公告不直接覆盖生产状态，未证实状态继续 UNKNOWN。分类 fixture 中 SSE 04/05/07 及 SZSE 无真实完整行的样本明确标为字段级构造，不冒充真实完整证券行。
- 名称变化样本 159193 的新旧法律名称、公告日期和 URL 可追溯，并经生产 `normalizeSzseEtfRow`；**限制：没有 2026-05/09 历史 SZSE 名单快照，变更前行壳来自当前官方行并替换公告所载旧名称。因此这是官方公告支持的名称变更回归，不是两份历史交易所名单逐代码差异回归。**
- 基于上述门槛证据，P1 记录为 8/8 PASS；不能把名称快照限制、字段级分类样本或 UNKNOWN 状态擦除。
- P2/P8 最近一次原 profile 双轮实测仍为 main `bdfbdb21ec6f1fb3384283e95b9ff44ab106012c`，scan1 76.828s / scan2 32.726s，≤33.67s；P2/P8 保持 PASS。比较 `bdfbdb2..8eee064` 为 4 个提交，生产代码改动仅限 P1 分类映射文件，其余均为 P1 测试 / fixture；没有触及 P2/P8 执行链。此记录不声称在 `8eee064` 上重新执行了原 profile 全池双轮。

### P3 当前真实 blocker（不得跳到 P4）

- 当前实现已有 `aggregate.ts`、`snapshot.ts`、`scan-engine.ts`、`trading-calendar.ts`，并有合成边界测试与 `ETF_LIVE=1` 真实数据对照测试；真实对照测试覆盖 510300、159915、512880、511010、518880、513100，使用同源不复权日线聚合与直连周 / 月线，比较收盘价、MACD 与 historyTail，并覆盖 510300 除息日期。
- 当前 `trading-calendar.ts` 的单测把 2026-10-10 填入 `makeupDays`，但上交所 2026-09-17 正式公告明确 2026-10-10 是周末休市；交易所交易日历不能直接继承国家机关 / 社会单位调休上班日。官方依据：[上交所 2026 年中秋节、国庆节休市公告](https://www.sse.com.cn/disclosure/announcement/general/c/c_20260915_10832273.shtml)、[上交所 2026 年年度休市安排](https://www.sse.com.cn/disclosure/dealinstruc/closed/)、[深交所 2026 年中秋节、国庆节休市通知](https://www.sse.org.cn/www/disclosure/notice/general/t20260917_622911.html)。
- 当前已读生产调用链中，`snapshot.ts` → `buildPeriodSnapshot` 与 `scan-engine.ts` → `buildEtfScanRow` 没有消费 `TradingCalendar`；仅有一个纯函数 helper 不能证明“缺少应有交易日 K 线时返回 stale/data_error”已在生产链落地。须在代码库全局核实所有 calendar 调用点。
- P3 下一批只处理：修正 2026-10-10 错误交易日 fixture；基于交易所正式通知核验日历语义（周末不开市，只有交易所明确公告才允许周末开市）；为已具备来源覆盖的日期构建可追溯日历输入；将应有交易日缺口检查接入现有 P3 快照生产链，未知日历覆盖范围不得当作完整日历；运行现有六只 ETF 周 / 月对照与五只 ETF confirmed snapshot live tests。
- 任何真实接口失败均记录 BLOCKED / MISSING，不得将 `ETF_LIVE` 测试跳过、重试后无原始记录或手工样本当作 PASS。不得新增第三方依赖、常驻服务、行情源、扫描功能或调度；不得放宽 confirmed 周 / 月规则和 MACD 公式。
- 在 P3 PASS 之前，P4 正式条件 UI、P5 指数分组、P6 加入基金及其旧 OPEN PR 均保持 HOLD；不得因 PR 已有代码或 CI 绿灯跳过依赖。



## 2026-12-17 P3-A / P3-C 集成与合并检查点（main `8f7f7051`）

### 已合入生产 main

- P3-A PR #281：https://github.com/just2512/fund-boll-ledger/pull/281；squash merge SHA `05ec1ad9ecf89f0a3f0bf71d3bad5e222d29b832`。
- P3-C PR #283：https://github.com/just2512/fund-boll-ledger/pull/283；squash merge SHA `8f7f7051ac9569a869838e1c886c5524bbd54e9c`。
- 当前 GitHub `main` ref 已核验指向 `8f7f7051ac9569a869838e1c886c5524bbd54e9c`。
- P3-C 的集成分支 head `e46b5416876a92bbc6e2c3378e83913c51b7b250` 是原腾讯 live 测试提交 `8aa2af5` 与 P3-A main `05ec1ad9` 的正常双父合并。其 Git tree `b93eae813ffe50bcdaf22f628a974492d2cfacf3` 与最终 squash merge commit 的 Git tree 完全相同；合并未改写被 live 测试的代码内容。
- 两个 PR 的生产变更边界：#281 负责官方交易日历来源、日历缺口生产校验与回归；#283 只新增 `tencent-period-parity.live.test.ts`，不改生产 Provider / MACD / UI / DB / 账本。

### P3-A 官方日历与生产缺 K 校验

- 两所覆盖：SSE / SZSE 均为 2018-01-01 至 2026-12-31；`provenance.json` 22/22 VERIFIED、MISSING=0。
- SSE 2026 主公告：<https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml>；2025-12-22 发布，上证公告〔2025〕45号；raw fixture 29,180 bytes，SHA256 `8adf4e5e2c283c886c169bc95f89b23a25c82f8e74bb94520d7e308a5723959d`。
- 生产规则：SH → SSE，SZ → SZSE；覆盖外工作日 UNKNOWN；盘后可信报价日期落在已核验开市日而最新日线缺失时，复用现有 `data_error` 阻断三周期 ready 指标；不推断停牌、不更改 `instrumentStatus`。
- 本地交付记录：日历 / snapshot / scan-engine 定向 39 passed；4 个 manual-scan 回归文件 40 passed；全量 `npm test` 753 passed / 10 skipped；`npm run build` exit 0。
- PR #281 exact head `b6f236a3bcba394a8f26e9b9f0b9b220e00aa276`：Frontend Unit/Build、Browser E2E SUCCESS；Native Windows installer、Android ARM64 smoke SUCCESS；Android upgrade-compatible release 按既定签名条件 SKIPPED。

### P3-C 腾讯同源真实周 / 月对照

- 集成 head：`e46b5416876a92bbc6e2c3378e83913c51b7b250`；其最终合并 tree 与 main `8f7f7051` 一致。
- 集成后目标机真实复测：`ETF_LIVE=1 npx --no-install vitest run src/etf-screener/tencent-period-parity.live.test.ts --silent=false --reporter=verbose`；Test Files 1 passed / Tests 1 passed；Duration 5.94s；exit 0；无 mock、无 skip、无 MISSING、无重试。
- 六只 ETF（510300、159915、512880、511010、518880、513100）：周线 overlap 均 319、diff 均 0；月线 overlap 均 120、diff 均 0；日线生产数据 2,000 根，扩展重叠 15–17 根、OHLC diff 均 0。门槛 weekly ≥160、monthly ≥100 未降低。
- 510300 除息样本：2024-01-17 close 3.292；2024-01-18 close 3.268；cashPerUnit 0.069；除息周期周/月计算与直连源一致。
- 588000：confirmed 月线 73 根，小于 minBars=100；最终 overall `unjudgeable`，没有误报 MATCH。
- 本地日志路径：`D:/fund-boll-ledger-p3-integrated-evidence/20261217/Tencent-live-e46b5416.log`；27,758 bytes；SHA256 `5b7b25a8c42cc57263852e140ae62ad61d79cff626d58b42a4a18ee34225e4a4`。该文件为目标机正式证据，不是仓库已跟踪文件。

### PR / 合并后 CI

- PR #283 exact head `e46b5416876a92bbc6e2c3378e83913c51b7b250`：Frontend run [50050326818](https://github.com/just2512/fund-boll-ledger/actions/runs/50050326818) SUCCESS；Native run [50050326828](https://github.com/just2512/fund-boll-ledger/actions/runs/50050326828) SUCCESS。Android upgrade-compatible release SKIPPED（条件性跳过，不计为升级包验收）。
- PR #281 合并后 main `05ec1ad9`：Frontend run [50050149821](https://github.com/just2512/fund-boll-ledger/actions/runs/50050149821) SUCCESS；Native run [50050149850](https://github.com/just2512/fund-boll-ledger/actions/runs/50050149850) SUCCESS。Android upgrade-compatible release SKIPPED。
- 最终 main `8f7f7051ac9569a869838e1c886c5524bbd54e9c` 的合并后验收正在执行：Frontend run [50068431435](https://github.com/just2512/fund-boll-ledger/actions/runs/50068431435)；Native run [50068431442](https://github.com/just2512/fund-boll-ledger/actions/runs/50068431442)。本节追加时两条 run 均未终态，故不把最终 main CI 标为 PASS。
- 阶段裁决：P3-A 子项 PASS；P3-C 真实数据与 PR 精确 head CI PASS；P3 总体暂维持 IN_PROGRESS，待最终 main `8f7f7051` 的 Frontend / Native 必需 job 全部终态 SUCCESS 后再更新 PASS。P4 保持 HOLD，不越过 P3 门禁。

### P4 只读预审（不得提前修改生产代码）

- 目标机审计基线为 main `05ec1ad9`，未修改源码、未创建 PR。
- REJECT：OR 配置可通过任意 `updateConfig` 编辑路径静默强制 AND 并覆盖原配置；迁移失败 / 损坏 / 未知配置缺少保留与显式处理，空配置可能覆盖原存储配置；结果视图缺逐周期 histogram、H/2、historyTail、barCount、minBars、lastBarDate、来源与状态原因。
- PASS：confirmed 生产路径下交叉判断使用已确认历史；柱体数值变化与绝对长度变化使用不同映射；连续 N 展开为 N 条相邻比较（需要 N+1 根）。
- MISSING：简单条件映射的专门 UI 回归；扫描器自身窄屏测试；Tauri WebView 实际容器回归。既有 `foldable.spec.ts` 仅覆盖通用主页面，不能替代扫描器窄屏验收；Playwright 未启动 Tauri 外壳 / WebView2。
- 目标机报告：`D:/fund-boll-ledger-p4-preaubit-evidence/20261217/P4_READONLY_AUDIT.md`，保留于目标机证据目录。
- P4 最小文件责任边界：`ScannerPage.tsx`（配置门禁 / 迁移锁 / 详情接入）、新增 `ScanResultDetails.tsx`、必要时 `styles.css`、`e2e/scanner.spec.ts`、`e2e/scanner-legacy-condition.spec.ts`、新增 `e2e/scanner-narrow.spec.ts`；`filter.ts` 仅在确需纯函数 explainPeriod 时修改。不得新增 MACD 算法、配置 DSL、Provider、数据源、DB schema 或其它产品功能。

## 2026-12-17 P3 最终 main 验收关闭 / P4 并行批次启动（main 8f7f7051）

### P3 最终门禁结论：PASS

- 验收基线：GitHub main 精确指向 8f7f7051ac9569a869838e1c886c5524bbd54e9c。
- 最终 main Frontend workflow [run 50068431435](https://github.com/just2512/fund-boll-ledger/actions/runs/50068431435)：Unit tests and production build job 154357232737 = SUCCESS；Browser end-to-end regression job 154357232265 = SUCCESS。
- 最终 main Native workflow [run 50068431442](https://github.com/just2512/fund-boll-ledger/actions/runs/50068431442)：Windows desktop installer job 154357231715 = SUCCESS；Android ARM64 ephemeral-signed smoke APK (not upgradeable) job 154357231216 = SUCCESS；Android ARM64 signed release (upgrade-compatible) job 154357234927 = SKIPPED（签名条件未启用，不计作升级包验收）。
- P3-A PR #281 已合并，官方日历及缺 K 生产门禁证据见上文；P3-C PR #283 已合并，腾讯同源周/月真实对照证据见上文。P3-C 集成 head e46b5416876a92bbc6e2c3378e83913c51b7b250 与最终 main 合并提交的 Git tree 一致。
- P3-A、P3-C 子项和最终 main 的必要 CI 均满足。P3 总体状态更新为 PASS。Android 可升级 release 仍为 SKIPPED，未将其包装为通过。

### P4 启动裁决与范围冻结

- P4 起点固定为 main 8f7f7051ac9569a869838e1c886c5524bbd54e9c。
- 依据手册 §9、路线图 2026-12-08 P4 交互纠偏及既有实现，产品交互限定为简单 MACD 条件：月/周/日独立启停，启用周期与周期条件固定 AND；内部 Rule DSL 只作兼容，不向普通用户开放。禁止重新引入 OR 配置编辑器、通用表达式编辑器或新增条件类型。
- P4 本批只关闭既有审计发现：①旧 OR 配置必须显式确认后才能转换，任何普通编辑不得暗中覆盖；②损坏 / 未知版本 / 无法读取的持久化配置必须保留，只有用户明确清空配置才允许替换；③结果行可展开查看三个周期的原始 DIF / DEA / histogram、DIF−DEA / H/2、historyTail、barCount / 当前 minBars、lastBarDate、source、状态及 reason。
- 已有 ScannerPage.tsx 仍是本批唯一配置状态与详情接入文件；已有 PeriodMetricSnapshot、EtfScanRow 和 FilterConfig 不改 schema、不改指标计算、不改 Provider / 行情 / 缓存 / DB / 账本调用链。缺少某项数据时显示缺失，不合成数据。
- 先前 P4 只读审计以 main 05ec1ad9 为基线；P3-C 合入只新增真实周/月对照 live test。当前 main 的 ScannerPage blob 1b702f3f834d1606d74dc79aaa2227d2dc2f6b64，上述风险仍在；故按当前 main 重新进入执行，不把旧审计直接当作当前验收证据。

### P4 三条互不重叠工作流（同一 main 基线）

| 分支 | 唯一文件所有权 | 最小交付 |
|---|---|---|
| fix/p4-config-preservation-20261217 | src/etf-screener/ScannerPage.tsx | 读取状态 / OR 显式转换 / 错误配置保全 / 防止普通编辑写穿；集成 PeriodDetails 组件 |
| feat/p4-period-details-20261217 | 新增 src/etf-screener/ScanResultDetails.tsx | 纯展示三个周期原始值、规范化值、历史尾部和来源 / 状态 / 原因；不得修改现有页面或样式文件 |
| test/p4-scanner-regression-20261217 | e2e/scanner.spec.ts、e2e/scanner-legacy-condition.spec.ts、新增 e2e/scanner-narrow.spec.ts | 覆盖 OR / 损坏配置保全、显式重置、详情字段、条件只重算、窄屏布局与简单条件映射 |

- 三分支统一 base SHA：8f7f7051ac9569a869838e1c886c5524bbd54e9c。允许在独立 worktree 并行修改；禁止重叠写入。A 依赖 B 的固定组件 Props：row: EtfScanRow、requiredBars: Record<PeriodKey, number>、mode: ScanMode、asOf: string。B 对组件提供 data-testid="scanner-period-detail-{monthly|weekly|daily}" 和 history-tail 稳定标识；A 在集成分支中 cherry-pick B 后再构建。C 按此测试契约编写，不增加依赖。
- 小批量集成顺序：B 组件提交 → A 页面保护与接入提交 → C 回归提交 → 集成候选分支定向测试 / 全量测试 / build / Playwright → PR 指向 main → 精确 PR head CI → 合入后精确 main CI。PR 分支若无 workflow run，不计为 CI PASS。
- 浏览器窄屏自动化可由 Playwright 验证；真实 Tauri WebView2 壳层未运行前保持 UNKNOWN，不得用普通 Chromium E2E 替代。
- P4 当前状态：IN_PROGRESS。除以上文件及其必要测试外，不做 CSS 全局重构、无关格式化、DB/schema/Provider/行情/缓存改造，不启动 P5/P6。

## 2026-12-18 P4 本地批次集成与远端 CI 检查点（PR #284）

- P4 集成 head：`871dee70cd2a84c12d06cd37d8a5da8c632aabee`；main 基线：`8f7f7051ac9569a869838e1c886c5524bbd54e9c`。PR [#284](https://github.com/just2512/fund-boll-ledger/pull/284) 已创建为 Draft，未合并。
- 独立分支证据：B `e23c48d408ef1468cd2ea446be32425df0658632` 只新增 `src/etf-screener/ScanResultDetails.tsx`；C `900b705aa9ff14ccb439ab85cbf6c380148f60f3` 只修改 `e2e/scanner.spec.ts`、`e2e/scanner-legacy-condition.spec.ts`、`e2e/scanner-narrow.spec.ts`；A 集成后相对 main 仅五文件，GitHub compare 统计 1301 additions / 50 deletions，未越界。
- A 页面实现配置加载状态（loading / ready / OR pending / migration failed / corrupted / read failed），旧 OR 配置必须显式确认 AND 后保存；迁移失败、损坏和未知 schema 阻止编辑和自动覆盖；明确清空才可重置。保存拒绝时显示错误并恢复上次持久化状态。
- B 详情组件只读取现有 EtfScanRow / PeriodMetricSnapshot，展示月周日状态、原因、DIF/DEA/histogram、DIF−DEA/H/2、barCount/minBars/lastBarDate、来源、historyTail、confirmed/preview/asOf；缺失值不补零。C 覆盖根级/周期级 OR、v1 迁移失败、损坏与未知 schema、显式清空、详情字段、条件变更不发行情请求及 360/390/720 视口。
- 本地交付方报告：execution-contract 和 upgrade-contract 检查 exit 0；Vitest 753 passed / 11 skipped；build exit 0；Playwright 79 passed。该证据来自本地 Claude Code 报告，非远端 CI 日志，不能代替远端验收。
- Tauri WebView2：UNKNOWN。真实 Windows WebView2 shell 启动并渲染已验证，但没有在 WebView2 中实际操作扫描器控件；Chromium Playwright 不替代该验证。
- PR #284 精确 head 已触发 CI：Frontend run [50190179543](https://github.com/just2512/fund-boll-ledger/actions/runs/50190179543)，Native run [50190179741](https://github.com/just2512/fund-boll-ledger/actions/runs/50190179741)。截至本记录时 Unit/Build、Browser E2E、Windows installer、Android smoke 均 IN_PROGRESS；Android upgrade-compatible release 为 SKIPPED（签名条件未启用）。
- P4 状态保持 IN_PROGRESS；不得合并或宣告 PASS，直至精确 PR head 必需 CI 终态成功、差异复核通过，且 Tauri WebView2 的 UNKNOWN 被如实保留为未验收项。若需要完整端到端产品 PASS，须补齐 WebView2 扫描器实际交互证据；本轮不擅自扩展为新增自动化基础设施。


## 2026-12-18 P4 合并后纠偏与 P5 接续门禁（main `0cab808e`）

### P4 合并后状态（本节覆盖此前 P4 IN_PROGRESS / HOLD 的旧状态，不删除历史记录）

- 当前 GitHub main ref：`0cab808e4d88ec9d44caa9a51c583a9811126a0c`。
- PR #284 已 MERGED（squash）；PR head `871dee70cd2a84c12d06cd37d8a5da8c632aabee` 与合并后 main tree 一致，差异为空；范围仅五个文件：`ScannerPage.tsx`、新增 `ScanResultDetails.tsx`、三个扫描器 E2E 文件。
- PR #284 exact-head Frontend / Browser E2E / Windows installer / Android smoke 均 SUCCESS；Android upgrade-compatible release 因签名条件 SKIPPED，不计为升级包验收。
- 合并后 main exact SHA 的 Frontend run `50192831559`、Native run `50192831653` 均 completed / success；Native 中 Windows installer 与 Android smoke SUCCESS，Android upgrade-compatible release SKIPPED。
- 配置保护路径（旧 OR 显式确认、损坏 / 未知 schema / migration failed 保留、显式清空、保存失败恢复）已有 E2E / 代码审查证据。IndexedDB 写入失败注入仍缺专门回归，记录为测试覆盖缺口，不推断生产路径失败。
- Tauri WebView2 扫描器真实交互仍 UNKNOWN：只验证真实 shell 启动与渲染，没有在 WebView2 内实际点击扫描器控件；Chromium Playwright 不替代该验证。
- P4 代码批次与必要 CI：PASS。完整产品级 WebView2 交互验收：UNKNOWN。Android 可升级安装验收：SKIPPED。
- 本次清理证据由目标机 Claude Code 报告：A 分支已删除；B/C 分支虽已集成进 #284，但尚未删除，worktree 干净且保留。后续本地清理应先验证 B/C 的全部提交均已进入当前 main、worktree 干净且无用户文件，再正常移除 worktree 和使用 `git branch -d`；不得强制删除。54 个未跟踪用户证据文件和证据目录必须保留。

### 阶段状态纠偏

- P3：PASS，沿用 main `8f7f7051ac9569a869838e1c886c5524bbd54e9c` 的 P3-A / P3-C 专项证据及精确 main CI；P4 合并没有改动 P3 数据链。
- P4：PASS（代码批次与必要 CI）；WebView2 实际扫描器交互 UNKNOWN，不能扩大为整套原生交互 PASS。
- P0 / P1 / P2 / P8：沿用各自原始 SHA 与证据，不因 main 前进而声称重新执行全量 live 验收。
- P5：MISSING / HOLD，不能因为 P4 已完成就直接把分组 UI 合入。P5 必须先满足手册要求的六字段权威分组键与缺失 / 冲突隔离。

### P5 现有远端证据与阻塞

- P5 规范：按 `indexProvider`、`indexCode`、`indexMethodologyVersion`、`returnType`、`currency`、`fxHedged` 分组；任何关键字段缺失 / 冲突必须进入“指数信息待核实”，不得按名称或代码前缀猜测。strategyType / replicationMethod 只作为产品属性，不加入六字段分组键；不得排名、打分或自动推荐。
- 现有 PR #226 的证据批次：第三方 provider 已从 412/498 增至 432/498，仍有 66 条 unresolved（其中 3 条 ChinaBond 缺代码级来源）；明确 returnType 仅 6/498，其余 492 缺失；methodologyVersion 70/498；currency 342/498；fxHedged 0/498。PR #226 仍 OPEN，且其验证记录基于旧 main `0fe194e`，不能直接合入当前 main。
- 现有 PR #227 的生成映射基于旧 main `0fe194e` 和旧证据快照；其说明中的 map coverage 与 #226 更新后的 canonical evidence 不一致。必须在当前 main 上重放证据生成器、重新生成 map 并运行 `--check`，不得直接合并旧 map。
- 当前 P5 的真实 blocker 是六字段证据覆盖与 verification gate 尚未满足，而不是缺少分组 UI。先并行补齐可追溯官方证据、确定性合并器和生产映射回归；没有来源的值保持 null / pending。只有分组字段语义和缺失隔离通过验收后，才允许 P5 UI 接入。
- 本批不新增数据源、产品功能、字段、数据库 schema、UI 或新的分组规则；不降低六字段 gate，不从名称推断 returnType / fxHedged / methodologyVersion。

### 下一批并行任务边界（P5 证据闭环，不提前开发 UI）

1. 第三方 provider 证据：复核现有 `audit/p5-thirdparty-index-provider-20261213` 与 PR #226；只处理尚未有官方发布机构来源的代码，保留 3 条 ChinaBond MISSING，避免重复抓取已核验 20 条。
2. 六字段覆盖盘点：复核 `audit/p5-index-field-coverage-20261213`、`audit/p5-index-provider-20261212`、`audit/p5-exchange-metadata-20261212`、`audit/p5-fund-field-extraction-20261213` 等既有分支；按字段建立缺口清单和来源证据，不修改生产 UI。
3. 证据到运行时映射：复核 PR #227 与 `scripts/generate-p5-metadata-map.mjs`；以当前 main 和最新 canonical evidence 重放生成，验证幂等、来源校验、缺失值不填补、六字段 grouping gate 不变。
4. 并行验收：各分支只拥有互不重叠的 evidence 文件 / 测试文件；共享生成器、汇总入口和台账由单一集成批次修改。CI 绿灯不能替代官方来源证据。
5. P5 UI 继续 HOLD，直至六字段验证状态和 grouping gate 达到手册验收条件；不得为制造进度先做 UI 再补数据。



### P5 既有 PR 相对当前 main 的基线复核（2026-12-18）

- 当前比较基线：main `0cab808e4d88ec9d44caa9a51c583a9811126a0c`。
- PR #226 branch `audit/p5-thirdparty-index-provider-20261213` head `5f35b5551706c69056e93fa29fa64dcc1f957cfa`；相对当前 main：8 commits ahead / 48 behind，compare status `diverged`。文件范围为 9 个 `docs/evidence/p5-index-provider/**` 文件，无生产代码。
- PR #227 branch `feat/p5-metadata-dataflow-20261213` head `66e5fe266d60e3503758572d097b6a546ec23b65`；相对当前 main：1 commit ahead / 48 behind，compare status `diverged`。文件范围为生成器、`official-scan-universe.ts`、对应测试和 6,062 行生成映射。
- 两条 PR 的 base 均为旧 SHA `0fe194e110ec3c2fa434a2ed995a88e424bffab5`。GitHub mergeable=true 仅表示 GitHub 未检测到不可自动合并冲突，不代表证据与当前 main 兼容；不得直接合并。
- #226 应先在当前 main 上重放证据合并脚本与 `--check`，审计 canonical JSON 差异和来源链；#227 必须在最新 evidence 合入后重新运行生成器，验证生成结果幂等并检查六字段 gate，不能沿用旧 map。
- 本节仅记录复核结果；PR #226 / #227 仍 OPEN，P5 仍 MISSING / HOLD，未宣称代码或证据已完成。



### P5 当前 main 源码门禁核验（main `0cab808e`）

- `src/etf-screener/group-by-index.ts`（blob `b88cf810f2e299ab7c99b521cebf1d8c3d5dd711`）已有纯函数分组实现：仅接受 `verification === 'verified'` 且六字段完整的 benchmark；待核验 / 缺失 / 冲突统一进入 unresolved；strategyType / replicationMethod 不参与分组键。
- `src/etf-screener/group-by-index.test.ts`（blob `88be203fe3b376685537d6ece8e2d4f0200c5d42`）已有同指数不同名称归组、六字段差异不误并组、产品属性不拆组、缺失 / 冲突 / pending 隔离测试。
- `src/etf-screener/official-scan-universe.ts`（blob `027bfd43be39eeb4df35a9a655ba05bc22ee501a`）当前仅将官方列表中的 indexCode / indexName 放入 benchmark，并固定设置 `verification: 'pending'`；尚未把有来源的六字段 canonical evidence 映射到扫描行。因此当前生产路径尚不能形成 verified index groups。
- `src/etf-screener/official-scan-universe.test.ts`（blob `9ea57248b6c71f0082d92b0272b2981fd7e6c753`）当前 fixture 中其余 benchmark 字段为 null，符合缺失值不猜测的边界。
- P5 的核心纯函数与基础单测已经存在；当前缺口是 canonical evidence → runtime metadata 的可追溯映射及最终视图接入，不是重新实现分组算法。先修复证据和映射，不能复制第二套分组算法，也不能先做会把全部产品放入空 unresolved 列表的表面 UI。
- 本轮仅做源码只读核验，没有修改生产代码或宣称 P5 完成。



## 2026-12-18 P5 证据集成批次：PR #226 已合并，#227 堆叠差异待重建

### PR #226 合并结果

- PR #226 `audit/p5-thirdparty-index-provider-20261213` head `d4ca47d384da5ebe68accca42f921be8135e28cc` 已按 squash 合并。
- 当前 main：`6a7b4d87710004be9c20d6f3c03bd28f0e174362`；merge commit `6a7b4d87710004be9c20d6f3c03bd28f0e174362`。
- 合并前 compare 证明 head 相对 `0cab808e` 为 9 commits ahead / 0 behind，9 个文件全部在 `docs/evidence/p5-index-provider/**`；无生产代码变更。
- Exact-head PR run `50209124623` Frontend Unit/Build 与 Browser E2E SUCCESS；合并器本地 `--check` 两项 PASS（结果由本地 Claude Code 报告）。
- canonical 结果：provider 432/498（20 条第三方正式来源新增，3 条 ChinaBond 继续 MISSING，另 63 unresolved）；显式 returnType 6/498；methodologyVersion 70/498；currency 342/498；fxHedged 0/498。撤销 412 条仅凭指数名称缺少“全收益/净收益”标记推断的 price_return。
- PR #226 的合并不代表 P5 完成；不提升 verification，不改变六字段分组门槛。

### PR #227 当前状态及阻塞

- PR #227 head 仍为 `87cc220100f25f62156f73bebb0d0ee8c4e0e19b`，原始分支含一个 #226 的 merge/replay commit 和一个 metadata-map commit。
- PR #226 squash 后，PR #227 与新 main 的 compare 显示 diverged，12 commits ahead / 1 behind，差异仍显示 13 个文件（9 个已合并 evidence 文件 + 4 个映射文件）。这是 squash merge 与堆叠分支历史造成的重复差异，不能直接合并。
- 必须从当前 main `6a7b4d87710004be9c20d6f3c03bd28f0e174362` 建立新分支，只重放 PR #227 的映射提交 `87cc220100f25f62156f73bebb0d0ee8c4e0e19b`（其父提交为 #226 replay merge），让新 PR diff 精确收敛为 4 个映射文件：生成器、生成 map、official-scan-universe.ts、对应测试。不得 force-push 覆盖旧分支；新 PR exact-head CI 通过后再关闭旧 #227。
- PR #227 旧 exact-head run `50213701969` Frontend Unit/Build + Browser E2E SUCCESS；run `50213702067` Windows installer + Android smoke SUCCESS，Android upgrade-compatible release SKIPPED。上述结果不覆盖重建后的新 SHA。
- 合并 #226 后 main Frontend run `50216312324` 已启动；Unit/Build 与 Browser E2E 当前 IN_PROGRESS，必须等待终态。

### P5 gate 与不变约束

- 运行时映射只补入有来源的字段；`verification` 必须保持 pending，直到六字段完整、同一指数 identity 的来源与冲突核验均满足手册要求。
- 当前六字段覆盖仍不足：provider 432/498、methodologyVersion 70/498、returnType 6/498、currency 342/498、fxHedged 0/498。P5 分组视图仍 HOLD；不能仅因 metadata map 生成成功而开放分组 UI。
- 不增加数据字段、数据源、DB schema、缓存语义、MACD 逻辑、自动扫描或推送。strategyType / replicationMethod 仅为 ETF 产品属性，不进入六字段分组键。
- 当前本地证据工作流报告：B `1b04064eb078039574d8b22d4dfa5704b4ae25f2`；C `7eaae64c75797df74fffce2988733b40dd8260d1`。B/C 的审计结论只作为缺口证据，不得把无官方来源字段升级为已核验值。
- P4 B/C 本地分支和 worktree 已按本地报告正常删除；`D:/worktrees/fund-p4-c-tests` 空目录仍因进程占用无法普通删除，保留到占用释放后重试，不强制删除。54 个未跟踪用户证据文件未触碰。



## 2026-12-18 P5 后续批次：审计归档合并，映射 PR exact-head CI

### PR #286 审计归档

- PR #286 `audit/p5-field-gaps-20261218` 已 squash 合并，merge commit `955978d60b46ba4332fd0a6804ce08b767e16f65`。
- 只新增 6 个 `docs/evidence/**` 审计文件：methodology/returnType、currency/fxHedged、fund-level strategy/replication。未修改 canonical coverage 或生产代码。
- 已从 PR head 读取并成功解析 3 个 audit JSON；审计报告引用的基线为 `0cab808e`，canonical evidence 为 #226 重放 head `d4ca47d`。其审计数据在 #226 合并后归档，不代表对 #226 后的所有数据重新 live 取证。
- 最新 main：`955978d60b46ba4332fd0a6804ce08b767e16f65`。

### PR #285 映射代码

- 为避免旧 PR #227 的 squash ancestry 重复差异，已从 #226 合并后的 main 重建干净分支 `feat/p5-metadata-dataflow-main-20261218`，创建 PR #285。
- PR #285 exact diff 已核实仅 4 个文件；相对基线 `6a7b4d87` 为 4 commits ahead / 0 behind。无 #226 的 9 个 evidence 文件重复差异。
- Exact head `d9602b7bc7a0d67390f9c7460191cc471e9c94b5`：Frontend Unit/Build SUCCESS；Browser E2E IN_PROGRESS；Windows installer IN_PROGRESS；Android smoke IN_PROGRESS；Android upgrade-compatible release SKIPPED。
- 合并 #286 后 main 前进到 `955978d6`，PR #285 当前 base 尚停留 `6a7b4d87`，GitHub 暂时报告 mergeable=false。该变化仅增加 6 个审计文档文件，不涉及 PR #285 生产代码；必须将最新 main 合入 PR 分支并触发新 exact-head CI，再审核合并。不能沿用旧 head 的绿灯直接合并。
- 旧 stacked PR #227 已 CLOSED / superseded；其 4 个映射文件完整重建于 #285，没有丢弃代码。#227 不再作为验收对象。

### 当前 main CI

- main `6a7b4d87710004be9c20d6f3c03bd28f0e174362` 的 Frontend run `50216312324` Unit/Build 与 Browser E2E 均 SUCCESS。
- #286 合并后的 main `955978d6` push workflow 尚需复核是否触发；若无新 run，不能把 `6a7b4d87` 的 run 误标为 `955978d6` 的 exact-SHA CI。

### 当前状态

- P5 evidence batch A：PR #226 MERGED。
- P5 audit archive B/C：PR #286 MERGED。
- P5 runtime mapping：PR #285 IN_PROGRESS，等待将最新 main 合入分支、重新 CI。
- P5 grouping UI：仍 HOLD；六字段未齐且无 fxHedged 官方布尔证据，verification 仍 pending。不得通过改 gate、默认值或推断制造分组。
- 不改变 MACD、行情源、缓存、DB schema、调度或用户功能范围。



### 2026-12-18 PR #285 最新 main 同步（exact head 重验中）

- #286 已合并后 main 为 `955978d60b46ba4332fd0a6804ce08b767e16f65`。
- 已将该 main tree 同步进 #285 分支，生成 merge commit `e8307580c84429c248b0dab12212f2ff62538f89`；PR diff 仍严格为 4 个映射文件，compare 当前 main 为 5 commits ahead / 0 behind。
- #285 当前 base = `955978d6`，head = `e8307580`，GitHub mergeable=true。
- 新 exact-head workflows 已触发：Frontend run `50216868168` queued；Native run `50216868320` in_progress。旧 head `d9602b7` 的 CI 不再作为当前验收依据。
- 等待新 head 的 Unit/Build、Browser E2E、Windows installer、Android smoke 终态；Android upgrade-compatible release 若按签名条件 SKIPPED，仍不计升级包验收。


## 2026-12-18 P5：SSE ZSLB 54 条 returnType 证据并入候选 PR

### 主线基线与 PR #285 收尾
- main 基线：`9dc19492e568aa09a38e52c963b83d24e6c1aa53`。
- PR #285 已按用户提供的验收记录合并；当前 main Frontend run `50222775854`（Unit/Build、Browser E2E）SUCCESS；Native run `50222775821`（Windows installer、Android smoke）SUCCESS。Android upgrade-compatible release SKIPPED（签名条件），不计为升级安装验收 PASS。
- PR #285 合并后本地已清理的五个 P5 worktree/分支，依据用户本轮提供的本地执行报告记录；剩余三条未合并审计分支继续保留。54 个用户未跟踪证据文件未触碰。

### PR #287：SSE 官方 returnType 证据合并
- 新建分支 `feat/p5-sse-returntype-canonical-20261218`，首个提交 `b226ae2b311fb516252fe5b64865cef9a2027418`；后续加入生成 map 提交，当前 head `f0f0de379e6748e7f520cad03e1f1eb1e59e730c`。
- PR #287：`https://github.com/just2512/fund-boll-ledger/pull/287`，当前 OPEN，尚未合并。
- 变更范围 6 个文件：canonical coverage、SSE 合并脚本、审计 README/JSON、原始 SSE ZSLB 响应、生成的 runtime metadata map。未改 UI、DB、六字段分组键、verification、MACD、provider、缓存或调度。
- 原始官方响应 SHA256：`6d9ff9d99770aa551ae886308e96c29b9f58d8bb203f8ca2c3cf97a670ec56b6`；560 行，1,884,764 bytes。
- 54 条逐码候选均满足：canonical code 与 SSE `indexCode` 精确一致、全称精确一致、官方 `isPriceIndex == 1`、合并前 canonical returnType 为 null。逐码证据写入 `returnTypeEvidence`，含官方 URL、原始 SHA、摘录和审计引用。
- canonical 显式 returnType 从 6 增至 60（本批新增 54 条 price_return；合并后 price_return 59、既有 total_return 1）；其余 438 条继续 null/MISSING。provider 432/498、methodologyVersion 70/498、currency 342/498、fxHedged 0/498 不变。
- 严格区分 base index 与 total/net variants：`isTotalReturnIndex` / `isNetLncomeIndex` 只表示指数族存在变体；变体代码必须通过 `tIndexCode` / `nIndexCode` 精确匹配。本次没有把基指数标成 total_return/net_total_return。
- 新增 `scripts/merge-p5-sse-returntype-evidence.mjs`，离线校验 raw SHA256、字节数、560 行、498 分母、54 条 code/name/provider/flag 以及变体代码约束；支持 `--check`。生成的 `p5-metadata-map.generated.ts` 已按现有生成器逻辑更新，当前预期统计：432 index codes、1,424 fund codes、60 explicit returnType、0 fxHedged。
- 当前 PR exact-head Frontend run `50233242711` QUEUED；Native run `50233242628` IN_PROGRESS。必须等当前 head `f0f0de37` 的 Unit/Build、Browser E2E、Windows installer、Android smoke 终态，再审查本地运行 `merge... --check`、`generate... --check`、全量测试与 Playwright。不能使用前一 head `b226ae2b` 的状态替代。
- PR #287 合并门槛：全部必要 exact-head CI SUCCESS；两个确定性 `--check` PASS；全量测试/build/Playwright PASS；审查确认 generated map 只增加 54 条 returnType 映射、未改变 verification 和六字段分组 gate。Android upgrade-compatible SKIPPED 仍保持 SKIPPED，不得标 PASS。

### P5 当前结论
- 已完成：PR #285 runtime mapping 合并；SSE 54 条候选证据确定性合并 PR 已提交但未验收。
- 仍 MISSING/HOLD：provider 66、methodologyVersion 428、returnType 438、currency 156、fxHedged 498（按 498 个指数分母；字段缺失之间可能重叠，不能相加当作不同指数数量）。
- P5 分组 UI / verified 状态继续 HOLD；verification 不升级；不改变六字段 gate。无证据项继续 MISSING。


### PR #287 exact-head CI 轮询记录（head `f0f0de37`）
- Frontend run `50233242711`：Unit/Build SUCCESS；Browser E2E 当前 IN_PROGRESS（尚未取得最终结论）。
- Native run `50233242628`：Windows installer 当前 IN_PROGRESS；Android ARM64 smoke 当前 IN_PROGRESS；Android upgrade-compatible release SKIPPED（签名条件）。
- 静态差异复核：runtime map 相对 main 恰好 54 个指数代码发生变化，变化字段仅 `returnType`；canonical 同样仅 54 个代码的 `returnType` 与证据对象由 null 变更。未改变其他 metadata 字段、verification 或分组键。
- 当前 head 的本地确定性脚本、全量测试与 Playwright 结果仍待目标机 Claude Code 实际执行；未将未执行项标记 PASS。


## 2026-12-18 P5 批次集成更正：PR #287–#290 已合并

### 远端主线结果
- PR #287 squash merge：`4410cffc6af0a4afec9c99cb66cd362717011d85`。
  - exact-head Frontend run `50233242711`：Unit/Build SUCCESS、Browser E2E SUCCESS。
  - exact-head Native run `50233242628`：Windows installer SUCCESS、Android ARM64 ephemeral smoke SUCCESS、Android upgrade-compatible release SKIPPED（签名条件）。
  - 用户提供的目标机本地验收：merge 脚本 `--check` PASS；map generator `--check` PASS；定向测试 16 passed；全量测试最终 758 passed / 11 skipped；build PASS；Playwright 79 passed；diff/status clean。首次全量测试 1 failure 未复现，后续重跑通过。
  - canonical returnType 6→60（price_return 59、total_return 1），其余 438 仍 MISSING；generated map 只有 54 个 code 的 returnType 字段变化。
- PR #288 CNI currency 审计 squash merge：`d61446ab7ae14c84179f19fbae550194076df180`。新增独立证据 3 文件；新增 currency 0，CNI 70 仍 MISSING。
- PR #289 unresolved provider / third-party currency 审计 squash merge：`5a5f930552bba801515059b88efa169a8151a2ed`。新增独立证据 2 文件；新增 provider/currency 0；provider 66 与第三方 currency 20 仍 MISSING，3 条 ChinaBond 延续 MISSING。
- PR #290 methodologyVersion 缺口审计 squash merge：`1cbcf914053431017edc1827bd1688626dba570a`。新增独立证据 6 文件；4 份 SSE PDF 全文扫描无版本标记，270 条 CSI 403 不绕过 WAF；新增版本值 0，428 仍 MISSING。
- 当前 main：`1cbcf914053431017edc1827bd1688626dba570a`。上述四个 PR 均 CLOSED / MERGED；四个 PR exact-head Frontend checks 均 SUCCESS。main push run `50238358087`：Unit/Build SUCCESS；Browser E2E 当前 IN_PROGRESS，不能提前标 PASS。

### P5 真实代码与界面复核
- v1.2 手册 P5（同指数分组视图）验收仍是：六字段完整且 `verification === 'verified'` 才能进入组；缺失/冲突/待核验进入“指数信息待核实”；同组显示全部状态 ETF，不排序、不比较、不排名。
- main 的 `src/etf-screener/group-by-index.ts` 已实现六字段严格分组与 unresolved 分流；`src/etf-screener/ScannerPage.tsx` 已调用 `groupByIndex` 并渲染分组区和“指数信息待核实”区。P5 视图代码已落地，不等于当前数据达到可分组条件。
- main 的 `src/etf-screener/official-scan-universe.ts` 仍将基准 `verification` 明确设为 `pending`；PR #287 只增加显式 returnType 证据，不将 verification 提升为 verified。
- 因此当前真实运行结果应是 ETF 行进入“指数信息待核实”区域；在没有六字段完整且逐码验证的证据前，不会生成已核验同指数组。不得为了让界面出现组而放宽门槛。

### 当前字段覆盖（498 个指数分母）
- indexProvider 432/498，缺 66。
- methodologyVersion 70/498，缺 428。
- returnType 60/498，缺 438。
- currency 342/498，缺 156。
- fxHedged 0/498，缺 498。
- strategyType 173/1719、replicationMethod 1375/1719 为基金产品属性，不参与六字段指数分组键。
- 字段缺失数之间可能重叠，不可相加为不同指数数量；verification 仍 pending；P5 完整分组验收仍 HOLD。

### 下一批执行边界
- 已经完成的 A/B/C 审计结论是“无新增官方证据”，不再重复下载/扫描同一批资料。
- 下一批应优先检查 P5 尚未验证的根因：逐码官方证据的可达性与证据模型能否支持 verification 的确定性提升；仅在实际官方证据齐备时才更新 canonical。fxHedged 498 条缺口不能靠基金币种、指数名称、代码后缀或市场推断。
- 并行拆分仅限独立官方来源与独立证据目录；canonical 和生成 map 仍由单一集成分支串行写入，避免并发覆盖。生产代码不得为提高覆盖率而降低验证门槛。
- P5 视图当前已落地；下一阶段重点是证据覆盖，而不是重写 groupByIndex 或重复做文档。P9 产品质量比较不在本批范围。


## 2026-12-18 P5 审计分类纠正与主线 CI 终态

### PR #287–#290 合并后 main 验收
- main `1cbcf914053431017edc1827bd1688626dba570a` 的 push workflow run `50238358087`：Unit tests and production build SUCCESS；Browser end-to-end regression SUCCESS。
- PR #287 exact-head Frontend / Native 必需任务均 SUCCESS；Android upgrade-compatible release SKIPPED（签名条件），不作为 PASS。
- PR #288/#289/#290 exact-head Frontend Unit/Build 与 Browser E2E 均 SUCCESS。

### PR #290 methodologyVersion 缺口分类纠正
- 直接读取 main canonical `coverage_completion.json` 的 498 条记录，按 `indexProvider` 和 primary `methodology.error` 互斥重新分组，确认 428 missing 的正确分解为：
  - CSI HTTP 403：270
  - CSI no version marker：2（`000001`、`000300`）
  - CNI no version marker：68
  - CNI HTTP 404：2（`CN5075`、`CN5082`）
  - no methodology attempt：86（provider unresolved 66 + 已确认第三方 provider 20）
  - 合计：428。
- PR #290 原审计将 CNI no-version-marker 写成 70，并遗漏 CSI no-version-marker 2；总缺失数 428 和已解析数 70/498 未错，但子分类错误。
- 已新建修正 PR #291：`https://github.com/just2512/fund-boll-ledger/pull/291`，分支 `fix/p5-methodology-gap-breakdown-20261218`，head `4ad06989ca9e79bd15e5d834c84ae6f02e392fcc`。仅修改原审计 README / audit.json，新增互斥分类、精确代码清单和 total=428 自校验；不改 canonical、generated map、生产代码、verification 或分组 gate。
- PR #291 创建时 compare 为 2 commits ahead / 0 behind，2 个文件；mergeable=true。当前尚未取得该 head 的 CI run，必须待 CI 结果后再决定合并。
- 这次纠正说明：以后审计分解必须以 canonical 每条记录的 provider + primary error 字段机器分组，并验证子分类互斥且合计等于缺失总数；不能只根据早期摘要手工相加。



## 2026-12-18 P5：PR #291/#292 集成及 P5 真实状态复核

### 主线集成
- PR #291（methodologyVersion 缺口分类纠正）已 squash 合并，merge commit：`bbd82bfd1c254322d8490406868708f59c96d6e4`。
  - exact-head PR run `50238895506`：Unit/Build SUCCESS；Browser E2E SUCCESS。
  - 互斥分类：CSI HTTP 403 270；CSI no version marker 2（000001、000300）；CNI no version marker 68；CNI HTTP 404 2；no methodology attempt 86；合计 428。
- PR #292（CNI 70 条官方 PDF 全文审计）已 squash 合并，merge commit：`6ca8247232ee6b0eac8e803c988b89429d11ec2d`。
  - exact-head PR run `50257863918`：Unit/Build SUCCESS；Browser E2E SUCCESS。
  - 70 条全部复核；68 条 HTTP 200 全文扫描、2 条 HTTP 404；发现 2 条“债券币种为人民币”候选（921128、921130），没有 methodologyVersion 新证据。
  - 本 PR 仅增加独立审计证据和原始 PDF；未改 canonical / generated map / 生产代码。
- 最新 main HEAD：`6ca8247232ee6b0eac8e803c988b89429d11ec2d`。
- 合并后 main push runs：PR #291 merge run `50258876314`、PR #292 merge run `50258896930`。截至本记录：两次 Unit/Build 均 SUCCESS；两次 Browser E2E 均 IN_PROGRESS，不能提前标记 main CI 全部 PASS。必须继续轮询至终态。

### CNI 两条币种候选的语义边界
- canonical 规则明确：`currency` 只接受 CSI 官方导出表的“指数币种”字段；CNI 官方指数列表没有该字段。
- 921128 / 921130 的官方 PDF 表述是“债券币种为人民币”，证明债券样本币种，但不是 CNI 官方指数币种字段。
- 因此两条证据保留为 supplemental candidates，不写入 canonical，不增加 currency 覆盖数；不得把成分债券币种自动等同于指数计价币种。
- 当前 canonical 覆盖仍为：provider 432/498；methodologyVersion 70/498；returnType 60/498；currency 342/498；fxHedged 0/498。PR #291/#292 均为 evidence-only，以上数字不变。

### P5 生产代码核验
- main `src/etf-screener/group-by-index.ts`：仅当 `verification === 'verified'` 且六字段完整时分组；缺失、冲突、pending 或字段不完整进入 unresolved；不按名称/代码推断。
- main `src/etf-screener/official-scan-universe.ts`：当前仍显式设置 `verification: 'pending'`。
- P5 分组函数与 UI 调用链已经存在；当前没有已核验六字段数据，故不能产生 verified groups。此状态是证据 gate 的结果，不是通过放宽 gate 或改 UI 可以修复的代码缺陷。
- P5 总体继续 MISSING/HOLD；不修改六字段键、不默认 `fxHedged=false`、不将 pending 升级为 verified。

### 下一批并行审计边界（待本地 Claude Code 执行）
- CSI factsheet 全量审计：对 342 条 CSI 指数逐码寻找官方 factsheet/产品说明中的明确外汇对冲布尔语义；不从币种、指数名称或交易市场推断。
- returnType 精确名称复核：对 canonical 仍缺失的 438 条逐码检查官方目录原始全称，仅接受官方全称明确标注“全收益/净收益”等规则允许的语义；不使用代码后缀、名称近似或历史启发式。
- CSI methodologyVersion 官方公开入口审计：针对 primary HTTP 403 的 270 条，只检查公开、无需登录且无需绕过 WAF 的官方页面/文档/CDN 入口；不切换代理、不绕过访问控制、不使用非官方转载。
- 三项使用独立 worktree 和独占 evidence 目录；不修改 canonical、generated map、生产代码或彼此文件。只有出现新增可核验官方证据才提交 PR；零新增则报告 MISSING 并清理临时 worktree/文件。



## 2026-12-18 P5：PR #293 CNI ReturnType 官方字段审计证据集成

### PR #293 合并与验收
- PR #293：`https://github.com/just2512/fund-boll-ledger/pull/293`，标题 `docs(evidence): audit returnType official names`。
- 原始 exact head：`05b98eea7fe8a05d00463a431124f12d1c2b251c`。
- squash merge commit：`eb9718b955750f0940d1b8cb54369e20c2ddc998`。
- exact-head workflow run `50277071180`：Unit tests and production build SUCCESS；Browser end-to-end regression SUCCESS。Browser E2E 首轮曾有 1 failed / 78 passed（首只场内基金可见性 30s timeout），同一 exact head 重跑后 SUCCESS；首次失败保留为历史，不抹除。
- PR 只增加 `docs/evidence/p5-index-provider/returntype-official-name-audit-20261218b/README.md` 和 `audit.json`，没有修改 canonical、generated map、生产代码、UI、DB 或分组 gate。
- audit.json 机器复核：438 条缺失记录；68 个唯一候选代码（67 `price_return` / 1 `total_return`）；无重复代码；CNI 官方字段值计数为“价格指数”67、“收益指数”1。
- 候选包括 399102（官方字段“收益指数”）及 67 条“价格指数”；921128、921130 两条债券指数没有收益类型字段，继续 MISSING。
- 语义边界：canonical 当前规则仍记录为“官方指数全称明确标注净收益/全收益”，而本 PR 新发现的是官方主档结构化字段“价格收益”。因此本次仅合并为 supplemental candidates，不写入 canonical；尤其 399102 不自动映射为 `total_return`。需要后续单独完成官方字段定义与 canonical 规则的一致性审核，不能仅凭候选统计提升覆盖率。
- PR 合并后 main 最新 commit：`eb9718b955750f0940d1b8cb54369e20c2ddc998`。main push workflow 当前尚未返回对应 run（`fetch_commit_workflow_runs(event=push)` 返回空）；合并后 main CI 状态保持 UNKNOWN，后续需轮询，不以 PR exact-head CI 替代 main CI。

### P5 canonical 状态
- 本 PR 为 evidence-only，canonical 仍 returnType 60/498（缺失 438）；其余字段覆盖保持 provider 432/498、methodologyVersion 70/498、currency 342/498、fxHedged 0/498。
- 六字段分组门槛与 `verification === 'verified'` 条件未变；P5 总体仍 HOLD。



### PR #293 合并后 main CI 轮询补记
- main HEAD `eb9718b955750f0940d1b8cb54369e20c2ddc998` 的 push workflow run：`50279461484`（run number 1666）。
- Unit tests and production build：SUCCESS。
- Browser end-to-end regression：最近一次轮询仍 IN_PROGRESS；因此 main post-merge CI 总体状态暂记 UNKNOWN / IN_PROGRESS，不能以 PR #293 exact-head CI SUCCESS 替代。
- 后续必须继续轮询 run `50279461484` 至 Browser E2E 终态，再追加记录。


## 2026-12-18 个人使用方案修订说明

本次修订只调整后续实施优先级和执行方式，不修改任何既有阶段状态、数据证据或验收结论：
- 项目定位为个人 ETF / A 股股票辅助筛选工具，不以商业级工程规范为目标。
- Sequoia-X 的策略源码纳入正式评估范围；共用策略可在 ETF 数据条件满足时先用于 ETF，股票专属策略只用于股票。
- 既有 PASS / REJECT / MISSING / UNKNOWN 状态及历史证据保持原样；文档修订本身不代表任何功能新增或阶段 PASS。
- 具体约束以本手册为准。
