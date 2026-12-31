# 股票筛选有界并发真实样本对照（Batch34 Worker A，2026-12-31）

本目录记录 `src/stock-screener/StockScreeningPanel.tsx` 中 `screenStocks()` 从逐只串行 `await loader` 改为**有界并发**后的真实网络对照验证。

## 1. 生产实现

- 并发上限常量：`STOCK_SCREENING_CONCURRENCY_LIMIT = 4`（`StockScreeningPanel.tsx`），默认与最大值均为 4，不超过 Provider 共享限流（`runWithEastmoneyRequestLimit`：4 in-flight / 150ms 起点间隔）；每次 loader 调用仍由其内部现有 limiter 限流，未新增/修改限流器，未跨 Provider 拼接 K 线。
- 调用方/测试可通过 `ScreenStocksInput.concurrency` 调小并发（`resolveStockScreeningConcurrency`）；传入更大值、`Infinity`、`NaN` 均被钳制回 4，不提供无限放大并发的路径。
- 固定数量 worker 从 `nextIndex` 取任务；结果写入按输入下标定位的 `rows[index]`，返回顺序与输入 `listings` 顺序一致。
- `onProgress` 每完成一行调用一次，`completed` 单调递增至 `total`，不超过 `total`。
- 取消：入口与每个任务开始前检查 `signal.aborted`，已取消则快速抛出 `STOCK_SCREENING_ABORTED` 且不再启动新任务；在途 loader 收到同一 `signal`；取消后到达的成功/失败结果均不写入行、不转成普通 `UNKNOWN`；所有 worker settle 后统一抛出 `STOCK_SCREENING_ABORTED`，无未处理 rejection。
- 单只 loader 抛错（非 abort）只转该行为 history 失败（既有 `HISTORY_UNAVAILABLE` → `UNKNOWN` 语义），不影响其他行。

## 2. 真实样本对照方法

脚本：`verify.mjs`（本目录；不匹配 vitest 默认 include，不进入默认测试套件）。

- **真实源码**：通过 `vite` 的 `ssrLoadModule` 直接加载当前仓库 `src/stock-screener/StockScreeningPanel.tsx`（`screenStocks`）、`src/stock-screener/stock-history.ts`（`fetchStockDailyHistory`）、`src/stock-screener/official-stock-universe.ts`（官方行 parse/normalize），无 mock/fake。
- **真实 listing**：读取仓库已保存的官方原始响应 `docs/evidence/stock-screener/raw/`（SSE 2 页 + SZSE 146 页，共 5376 只 A 股），用生产 `parseSseStockPage` / `parseSzseStockPage` / `normalize*StockRow` 重建 `OfficialStockListing`；20 个样本代码全部在官方池中且 `listingStatus=listed`、`stStatus=not_st`。
- **同一真实 loader**：串行与并发均使用 `fetchStockDailyHistory`（真实网络；东方财富主源 → 腾讯行情回退链，单一序列来自单一 Provider）。
- **串行 vs 并发**：`serial = screenStocks({ listings, loader, asOfDate, concurrency: 1 })`；`concurrent = screenStocks({ listings, loader, asOfDate })`（默认上限 4）。同组使用相同代码列表与同一 `asOfDate`（脚本运行日上海日期 `2026-12-31`，非伪造数据）。
- 为观测 in-flight 仅在脚本侧对 loader 做计数包装，不改变 loader 行为。
- 每组先跑串行、紧接着跑并发（同一时段）；输出 `raw-results.json`（逐组耗时、逐行 status/verdict/策略结果/barCount/失败信息/一致性 diff）。

运行：`node docs/evidence/stock-screener/screening-concurrency-20261231/verify.mjs`

## 3. 对照结果（2026-12-31T12:48Z–12:49Z，Node v24.14.1）

| 样本组 | 代码数 | serial 耗时 | concurrent 耗时 | 加速比 | serial max in-flight | concurrent max in-flight | 结果一致性 |
|---|---|---|---|---|---|---|---|
| 2 只：600000、000001 | 2 | 3097.4 ms | 1669.8 ms | 1.85× | 1 | 2 | 完全一致（diff=0） |
| 10 只：600000、600519、600036、601318、600030、000001、000002、000333、000651、000858 | 10 | 15133.3 ms | 5002.0 ms | 3.03× | 1 | 4 | 完全一致（diff=0） |
| 20 只：上述 10 只 + 601166、600276、601888、600887、600309、002415、002594、300750、300059、300760 | 20 | 30485.2 ms | 8810.4 ms | 3.46× | 1 | 4 | 完全一致（diff=0） |

- 每组串行/并发均为 `loaderCalls == 样本数`，`progressMonotonic=true`（completed 依次 1..N，total=N），无未处理 rejection。
- 一致性比较字段（串行 vs 并发逐行）：输入顺序、`verdict`、`aggregate.status`、各策略 status（`sequoia-ma-volume` / `sequoia-turtle-trade` / `sequoia-high-tight-flag` / `ma-alignment`）、`barCount`、`firstBarDate`、`lastBarDate`、`provider`、`adjustment`、复权验证状态、失败集合；2/10/20 三组 diff 均为 0。
- 20 只组共同事实：全部 `provider=腾讯行情`、`adjustment=qfq`、`adjustmentVerification=verified`、`barCount=640`、首末 bar `2024-05-17..2026-12-31`；综合 verdict 全部 `NO_MATCH`（`ma-alignment` 部分为 `MATCH`，其余策略 `NO_MATCH`/`high-tight-flag` 为 `N/A`，AND 聚合后仍 `NO_MATCH`）；`UNKNOWN=0`、`EXCLUDED=0`。
- 请求失败情况：三组串行与并发均无 history 失败行（`failedHistory=false`，`unknownReasonCounts={}`）。所有行 provider 均为腾讯行情，说明本机网络下东方财富主源未成功、由既有 Provider 回退链使用腾讯单一来源（未跨源拼接）。
- 时段说明：同组串行与并发紧邻执行，期间行情/交易日未变化（两次运行 bar 范围与根数一致，均为 640 根、最新 2026-12-31）；`asOfDate` 固定为同一上海日期 `2026-12-31`，未伪造数据。

## 4. 未解决 / 说明

- 真实网络结果受运行时刻影响；本证据只声明上述运行时段内的事实。
- 东方财富股票 kline 主源在本机 Node 直连仍未成功（Batch33 已记录为 MISSING），本批沿用既有回退链，未改变 Provider 逻辑。
- 并发收益来自 loader 网络等待重叠；共享限流 4 in-flight / 150ms 未被放宽或绕过。
