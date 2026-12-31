# Batch33 Worker B — 股票筛选引擎、结果模型与现有应用入口（2026-12-31）

分支：`feat/batch33-stock-screening-20261231`（基线 `427d40c`，含冻结契约
`src/stock-screener/stock-history-contract.ts`）。

## 交付范围

- `src/stock-screener/stock-screening.ts`：生产引擎 + 结果模型。
  - 复用 `runStrategyPipeline` / `executeReadyStrategy` / `resolveStrategyReadiness` /
    `aggregateStrategyResults` 与现有策略定义（MaVolume、TurtleTrade、HighTightFlag、
    MA_ALIGNMENT），不新建指标、策略或行情 Provider。
  - 复权前置门槛：`history.ok === true`、`history.adjustment === 'qfq'`、
    `adjustmentVerification.status === 'verified'`、verification 口径与 series 一致且
    evidence refs 完整、history 代码/交易所与官方 listing 一致；任一不满足 → 适用策略
    全部 UNKNOWN（`HISTORY_UNAVAILABLE:*` / `STOCK_ADJUSTMENT_MISMATCH:*` /
    `STOCK_ADJUSTMENT_UNVERIFIED:*` / `STOCK_IDENTITY_MISMATCH:*`），不输出 MATCH/NO_MATCH。
  - `asOfDate` 非法 → `INVALID_AS_OF_DATE`；合法 → 过滤未来 bars 后计算。
  - 状态策略复用 `filterStockUniverse` 默认策略：ST / 退市 / 停牌 / 退市整理期被排除
    （verdict `EXCLUDED`，排除行不保留 MATCH/NO_MATCH，策略结果改写为
    `STOCK_STATUS_EXCLUDED:*` 或保留 readiness 的 `INSTRUMENT_DELISTED` /
    `INSTRUMENT_SUSPENDED`）；不存在官方依据的字段保持 UNKNOWN 并计入
    `unknownStatusCounts`，不猜测。
  - 缺 OHLCV（含 close-only）→ availableFields 为空 → `MISSING_FIELD:*` UNKNOWN；
    历史不足 → `INSUFFICIENT_HISTORY:*`；非法/重复/无序日期由现有 `prepareSeries` 给出
    `INVALID_HISTORY:*`。HighTightFlag 对股票恒为 N/A。
  - 结果 `StockScreeningRow` / `StockScreeningSummary` / `StockScreeningResult`
    全部 `Object.freeze`，可 JSON 序列化；汇总含 verdict / 排除原因 / UNKNOWN 原因 /
    官方状态 unknown 计数。
- `src/stock-screener/StockScreeningPanel.tsx`：股票筛选 UI。加载
  `fetchOfficialStockUniverse` 官方股票池（可注入），支持代码列表（默认上限 20 只）或
  勾选（同样上限），逐只有界调用注入的 `StockHistoryLoader` 并调用
  `evaluateStockScreening`；未注入 loader 时显示明确不可用。结果只展示，不写 Fund。
- `src/etf-screener/ScannerPage.tsx`：新增 ETF / 股票入口切换，默认仍 ETF；新增可选
  prop `stockHistoryLoader?: StockHistoryLoader`；未注入时股票入口显示未配置，不影响 ETF。
- `src/styles.css`：仅新增资产切换与股票结果表样式；未改动既有规则。
- `src/App.tsx` 未修改（主集成在合并 Worker A 后负责把 `fetchStockDailyHistory` 作为
  `stockHistoryLoader` 透传）。
- 测试：
  - `src/stock-screener/stock-screening.test.ts`：确定性地毯 fixture（21 根完整 OHLCV，
    bars 0..10 close=20、11..19 close=10、bar20 close=120 放量 amount 2 亿）产出
    真实 MaVolume/TurtleTrade/MA_ALIGNMENT MATCH；横盘 fixture 产出 NO_MATCH；
    20 根上升 fixture 产出 MA_ALIGNMENT MATCH + 其余 INSUFFICIENT_HISTORY → AND UNKNOWN。
  - `src/stock-screener/stock-screening-panel.test.ts`：SSR（`renderToStaticMarkup`）
    + `parseStockCodeList` / `resolveListingsByCodes` / `screenStocks`（fake loader，含
    抛错、未验证复权、abort、顺序/进度）。
  - `e2e/stock-screening.spec.ts`：真实浏览器验证默认 ETF、切换到股票筛选显示未配置 loader、
    切回 ETF 正常。

## 验证结果（本地，2026-12-31）

- `npx vitest run src/stock-screener/stock-screening.test.ts src/stock-screener/stock-screening-panel.test.ts`
  → 2 files / 42 tests passed。
- 相关既有测试（ProductComparePanel、filter、strategy-readiness、strategy-results、
  strategy-pipeline、etf-production-strategies、official-stock-universe）→ 9 files /
  246 tests passed。
- `npx tsc -b --pretty false` → Exit 0；`npm run build` → Exit 0；`git diff --check` → Exit 0。
- `npx playwright test e2e/stock-screening.spec.ts` → 1 passed；
  `npx playwright test e2e/scanner.spec.ts` → 23 passed；scanner-narrow / legacy-condition /
  result-render-isolation 均通过。`e2e/scanner-isolation.spec.ts` 1 例失败于历史与备份页
  （页面重载后基金档案消失，与股票筛选改动无调用关系）。
- 全量 `npx vitest run`：103 files / 1218 tests passed，1 例
  `trading-calendar.test.ts` 在并发负载下 5s 超时，单独重跑 13/13 passed。

## 明确未在本 Worker 完成（待主集成）

- 真实股票复权历史 loader（`fetchStockDailyHistory`，Worker A 所有）未在本分支 import；
  本分支所有结果为确定性 fixture / fake loader 单测，**不含真实行情运行**。
- `App.tsx` 向 `ScannerPage` 透传默认 `stockHistoryLoader`、真实官方股票池 + 真实复权历史
  的端到端股票筛选运行由主集成在 A+B 合并后完成。
- BSE 官方来源、停牌/退市整理期官方字段缺失、真实复权验证证据均不在本 Worker 范围。
