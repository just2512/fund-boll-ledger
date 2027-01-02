# 股票复权行情真实证据与验证（Batch33 Worker A，2026-12-31）

本目录是 `src/stock-screener/stock-history.ts` 股票复权日线链的真实来源验证证据。
`adjustmentVerification` 仅对 `qfq`（`STOCK_SCREENING_ADJUSTMENT`）声明 `verified`；
`none` 仅作对照样本；`hfq` 未采纳为已验证口径（结论见 §4）。

- 抓取脚本：`verify.mjs`（仅 Node 内置模块 + 内置 fetch，独立于生产 TypeScript 实现，可复跑）。
- 抓取时间：`2026-12-31T07:45:26Z`（`audit.json.capturedAt`）；上海交易日 `2026-12-31`。
- 样本：4 只不同板块 A 股 —— `sh600000` 浦发银行（沪市主板）、`sz000001` 平安银行（深市主板）、
  `sh600519` 贵州茅台（沪市主板）、`sz300750` 宁德时代（深市创业板）。
- 原始响应：`raw/` 共 20 个文件（4 股票 × [newfqkline qfq/hfq/bfq + 旧 fqkline hfq] + 4 条实时行情），
  全部 HTTP 200；逐文件 URL、HTTP、bytes、SHA-256、条数、日期范围、末根收盘价见 `audit.json` 与 `SHA256SUMS`。
- 生产证据指纹：`audit.json`、`SHA256SUMS`、`raw/` 与 `verify.mjs` 同步留存于
  `D:\fund-boll-ledger-data\recovery\verification\batch33-worker-a-stock-history-20261231\`。

## 1. Provider 结论

| Provider | 路径 | 本批结论 |
|---|---|---|
| 东方财富 | `https://push2his.eastmoney.com/api/qt/stock/kline/get`（`fqt=0/1/2`，`fields2=f51..f57`） | 代码已实现（复用既有 `parseEastmoneyScanDailyPage` 与共享限流/重试），**本机直连不可达**：curl（IPv4、HTTP/1.1）报 `schannel: server closed abruptly`，Node fetch 262ms `fetch failed`。与既有 ETF/指数证据一致（生产走 Tauri 原生 IPv4 通道），本批**未做 live 验证**，保持"已实现未实测"；真实证据全部来自腾讯。 |
| 腾讯 | `https://ifzq.gtimg.cn/appstock/app/newfqkline/get`（`bfq`/`qfq`/`hfq`，返回 `day`/`qfqday`/`hfqday`） | **生产回退源，已真实验证**。`ifzq.gtimg.cn` 已在 Tauri HTTP allowlist；返回完整 OHLCV（第 8 列成交额为万元，换算为元）与 `qt` 代码回显。 |
| 腾讯（旧 `fqkline/get`） | `https://ifzq.gtimg.cn/appstock/app/fqkline/get` | **不采用为生产路径**：仅 6 列（无成交额，无法满足股票 OHLCV），且 hfq 最新行实测异常（§4）。仅作审计对照。 |
| BaoStock | `fetch_baostock_etf_daily_history` 仅 `adjustflag=3` | 本批不改 Rust/命令/Tauri 配置；**不支持股票复权，明确不纳入**。 |

腾讯两接口在 `qfq`/`bfq` 上逐行一致（旧接口缺 amount）；`newfqkline/get` 的 `hfq` 与旧接口除最新行外的 640 行一致。
`newfqkline/get` 的 `qfq`/`hfq` 窗口为最近 641 根（2024-05-16..2026-12-31），`bfq` 为 2001 根（2018-10-08..2026-12-31），均 ≥ 120 根。

### 原始响应清单（URL / HTTP / bytes / SHA-256 / 条数 / 日期范围）

| 文件 | HTTP | bytes | SHA-256 |
|---|---|---|---|
| `raw/tencent-quote-sh600000.txt` | 200 | 529 | `4d5d87a83180ec313a15e424f806068df0d5bc917a799dde355285f5efe28df3` |
| `raw/tencent-newfqkline-sh600000-qfq.json` | 200 | 53755 | `4cd408c2b6fd68d52c1bc45420ada768285c64c6e49545501e9b00a17363f226` |
| `raw/tencent-newfqkline-sh600000-hfq.json` | 200 | 57982 | `77c0ae934494cbbe76c2d10862e637ff88362c2424dcbe43386874eedfe416ca` |
| `raw/tencent-newfqkline-sh600000-bfq.json` | 200 | 186482 | `dc51455215d9d070fec8a92c80f4edfa6bee7fbcd41f6aee9a6e56a8ffb81b76` |
| `raw/tencent-fqkline-sh600000-hfq.json` | 200 | 45643 | `f8d0e9a05324fd7d279ff1f75885034337ff2775d8821554c6df53c1b33252e8` |
| `raw/tencent-quote-sz000001.txt` | 200 | 527 | `489e40fd357a6b1d22ee267dd5392a9e6856f272b7353a4a576acf31b0d20963` |
| `raw/tencent-newfqkline-sz000001-qfq.json` | 200 | 55716 | `b60ae294076353971d467ef534a6dceb1b1a2598aaf5bb19166220d025d95351` |
| `raw/tencent-newfqkline-sz000001-hfq.json` | 200 | 61349 | `420337d7dd0415a3a015c5ae8cc74088011fa1d49e42b2106232f8f207c102ff` |
| `raw/tencent-newfqkline-sz000001-bfq.json` | 200 | 192812 | `3ec9d520c139065481b41e1fd24f87c44ead315451ce7731418ab11c0a843606` |
| `raw/tencent-fqkline-sz000001-hfq.json` | 200 | 48749 | `0a70e0b717700d383689d028fb88ba704df54e529ac6ca198717f8944624f862` |
| `raw/tencent-quote-sh600519.txt` | 200 | 544 | `e65ace9c558df73869304b876d277371fe4c79d8846967004c2d1e2dfaaf418c` |
| `raw/tencent-newfqkline-sh600519-qfq.json` | 200 | 60687 | `85e68f4389160cf55061be6a9250a4bba93f4a626eb4dfff9e6bb384ea5752df` |
| `raw/tencent-newfqkline-sh600519-hfq.json` | 200 | 61232 | `0433d3dc1480cd5746d89dc3b5cdb431f9b84080b684c1e58b3452fa23bccab4` |
| `raw/tencent-newfqkline-sh600519-bfq.json` | 200 | 206475 | `f5e2f5976e74c2a3994b0d9340fe22bdde782f34bf4c33f467cea6de10d13b1e` |
| `raw/tencent-fqkline-sh600519-hfq.json` | 200 | 48370 | `224d80430790053211994b1f79cfbb7a2e61d01b82e2fae924fbba4189380d40` |
| `raw/tencent-quote-sz300750.txt` | 200 | 535 | `4b2e947c32fe65acd53b1afd11378e8ba12687c4bce4754eaaf1ae58111dcc7b` |
| `raw/tencent-newfqkline-sz300750-qfq.json` | 200 | 59018 | `516ce13d46c9a00ba2fa69e50637aa52ce34fc9fc831f90f810c4d4a7e085e9d` |
| `raw/tencent-newfqkline-sz300750-hfq.json` | 200 | 59018 | `af2fa5af3c6f7c6e698acc92947d74d5b6c27a2f67a31260478c779adbf09b16` |
| `raw/tencent-newfqkline-sz300750-bfq.json` | 200 | 199643 | `02c9d12530b6d843d1a9fb8e6b4020a87faa50329340864ec63a339a9bd6afb9` |
| `raw/tencent-fqkline-sz300750-hfq.json` | 200 | 45771 | `881f927e24f1ddbcd90d458b529b9d0b0fa3ed40cb0448d5bf6b77f5dad2d254` |

- newfqkline qfq/hfq：4 只股票均 641 根，2024-05-16..2026-12-31。
- newfqkline bfq（不复权）：4 只股票均 2001 根，2018-10-08..2026-12-31。
- 逐文件 URL、行数、日期范围、末根收盘价见 `audit.json.stocksDetail` 与 `audit.json.rawFiles`。

## 2. qfq 口径独立验证

`audit.json.qfqVerification` 逐股票记录以下检查，4/4 全部通过（`qfqAllPassed=true`）：

| 股票 | qfq 条数 | 日期范围 | 最新 qfq 收盘 | 实时行情 `qt.gtimg.cn` | 行情时间 | 一致 | 最大单日 |qfq| 收益 | 与不复权不同根数 | 最小 qfq/none 比 |
|---|---|---|---|---|---|---|---|---|---|
| sh600000 浦发银行 | 641 | 2024-05-16..2026-12-31 | 11.58 | 11.58 | 20261231154511 | 是 | 8.601%（2025-04-07） | 526 | 0.856608 |
| sz000001 平安银行 | 641 | 2024-05-16..2026-12-31 | 12.14 | 12.14 | 20261231154500 | 是 | 10.4987%（2024-10-09） | 576 | 0.799074 |
| sh600519 贵州茅台 | 641 | 2024-05-16..2026-12-31 | 1568.00 | 1568.00 | 20261231154517 | 是 | 10.2367%（2024-09-26） | 631 | 0.894880 |
| sz300750 宁德时代（创业板） | 641 | 2024-05-16..2026-12-31 | 214.77 | 214.77 | 20261231154445 | 是 | 19.8927%（2024-10-08） | 543 | 0.910828 |

逐项证明：

1. **最新交易日 qfq 收盘价 = 真实最新行情**：4/4 与 `qt.gtimg.cn` 实时价完全一致（差值 < 0.005 元），
   且行情时间戳日期（`20261231`）等于 qfq 最后一根日期 `2026-12-31`。
2. **日期/连续性**：4/4 日期严格升序、无重复、无非法日期；以上海交易日 `2026-12-31` 为界**未来日期 0 根**。
3. **数值质量**：4/4 无零值/负价、无 OHLCV 缺字段、无 high/low 边界违例、无负成交量/成交额；
   最大单日 |收益| 均在 A 股涨跌停制度范围内（主板 ≤ 10.5%，创业板 2024-10-08 的 19.89% 未超 20% 涨跌停），
   无异常跳变（旧 fqkline 的 hfq 同日出现 -27.59%/-49.87% 跳变，见 §4）。
4. **与不复权的关系可解释**：qfq 最新交易日与不复权收盘价一致（ratio = 1.000000，2026-12-31 之后无除权）；
   历史上 qfq 对除权除息日之前的价格向下调整（最小比值 0.799~0.911），差异根数 526~631。
   主要除权除息候选日（`qfq/none` 比值跳升 > 1%，且 qfq 收益明显平滑）：
   - sh600000：2024-07-18（ratio +3.73%，qfq +0.63% vs none -2.99%）、2025-07-16（+3.02%，-0.31% vs -3.23%）、2026-07-16（+4.72%，-0.45% vs -4.94%）；
   - sz000001：2024-06-14（+7.32%，+1.16% vs -5.74%）、2024-10-10（+2.64%，+5.28% vs +2.57%，与 10 月大涨叠加）、2025-06-12（+3.36%，+1.88% vs -1.44%）、2025-10-15（+2.06%，+0.56% vs -1.47%）、2026-06-12（+3.36%，+2.81% vs -0.53%）、2026-09-24（+2.20%，-0.44% vs -2.59%）；
   - sh600519：2024-06-19（+2.14%）、2024-12-20（+1.54%）、2025-06-26（+2.01%）、2025-12-19（+1.71%）、2026-06-26（+2.34%）、2026-12-18（+1.72%）；
   - sz300750：2025-04-22（+2.07%，+1.78% vs -0.29%）、2026-04-22（+1.57%，-0.99% vs -2.51%）。
   说明：`audit.json` 中 `exDividendLikeEvents` 为启发式候选（含 2 位小数价格取整在涨跌停大幅波动日产生的伪跳变，
   例如 sz000001 2024-10-09 ratio -1.30%、sz300750 2024-10-08 ratio +1.00%）；上表仅列主要正跳变事件。
5. **单源一致**：每条序列仅来自一个 `newfqkline/get` 响应、单一 `sourceUrl`，无跨源拼接。

结论：`qfq` 在真实数据上通过上述检查，`adjustmentVerification` 为
`{ status: 'verified', adjustment: 'qfq', evidenceRefsByAdjustment: { none: [...], qfq: [...], hfq: [...] } }`
（定义见 `src/stock-screener/stock-history.ts` 的 `STOCK_QFQ_ADJUSTMENT_VERIFICATION`）。

## 3. 不复权口径对照

`audit.json.noneCheck`：4/4 最新不复权收盘价与实时行情一致（11.58 / 12.14 / 1568.00 / 214.77），
各 2001 根（2018-10-08..2026-12-31），日期升序、无未来日期、无零值。
不复权序列保留真实除权除息/送转造成的日历日价格跳变，例如 sz300750 2023-04-26 单日 +41.82%
（2023-04-25 收 385.90 → 2023-04-26 收 224.50，约 0.58 倍，除权/送转级别跳变；该日早于 qfq 窗口起点 2024-05-16）。
因此 `none` 只作对照组：可用但**不采纳**为股票筛选复权口径，`stockAdjustmentVerificationFor('none')` 返回 `unknown`。

## 4. hfq 真实数据质量检查（未采纳为已验证口径）

`audit.json.hfqAudit` 对比腾讯旧 `fqkline/get` 与 `newfqkline/get` 的 `hfq`：

| 股票 | newfqkline hfq 末根收盘 | 旧 fqkline hfq 末根收盘 | 旧接口末根日收益 | newfqkline 末根日收益 | 两接口不一致行数（共 641 行） |
|---|---|---|---|---|---|
| sh600000 | 150.14 | 109.77 | **-27.590%** | -0.963% | 1（仅 2026-12-31） |
| sz000001 | 2392.91 | 1891.53 | **-21.838%** | -1.120% | 1（仅 2026-12-31） |
| sh600519 | 10771.72 | 10026.03 | **-6.923%** | 0.000% | 1（仅 2026-12-31） |
| sz300750 | 426.52 | 214.77（= qfq 值） | **-49.874%** | -0.453% | 1（仅 2026-12-31） |

- 旧 `fqkline/get` hfq 的 2026-12-31 行在 4 只样本中**全部与 newfqkline/get 不一致并产生异常跳变**
  （sh600000 -27.59%、sz000001 -21.84%、sh600519 -6.92%、sz300750 -49.87%；sz300750 旧接口末行 214.77 与其 qfq 末行相同）。
  同一接口 640 条历史行与 newfqkline 一致，异常只出现在最新一根。
- `newfqkline/get` hfq 序列连续（最大单日 |收益|：5.32% / 7.90% / 8.04% / 18.19%，与同期 qfq 涨跌停范围一致），
  但 hfq 没有像实时行情那样的独立锚点可交叉验证绝对水平，且同源旧接口最新行被证实损坏。
- 结论：**hfq 不作为本批已验证口径**。生产链对 `adjustment: 'hfq'` 请求可返回 `newfqkline/get` 数据，
  但 `adjustmentVerification` 固定为 `{ status: 'unknown', reason: 'HFQ_NOT_VERIFIED: ...' }`；
  `evidenceRefsByAdjustment.hfq` 指向本节与 `audit.json#hfqAudit` 说明排除理由，不声称 hfq 已验证通过。

## 5. 未解决 / MISSING / UNKNOWN / BLOCKED

- **东方财富股票 kline live 验证 MISSING**：本机直连失败（与既有 ETF/指数证据一致），代码按既有适配器实现并只做合成测试；
  未在真实网络下验证其股票 `fqt=0/1/2` 响应。生产回退链实际验证的是腾讯 `newfqkline/get`。
- **hfq UNKNOWN**：见 §4；不采纳为已验证筛选口径。
- **none UNKNOWN（筛选口径）**：仅对照样本，未采纳为筛选口径。
- **BaoStock 股票复权 BLOCKED**：当前 Rust 命令仅 `adjustflag=3`，本批不改 Rust/Tauri；不纳入、不假装支持。
- 腾讯 `newfqkline/get` qfq/hfq 仅返回最近 641 根（2024-05-16 起），不提供更早前复权历史；`bfq` 可回溯至 2018-10-08（2001 根）。
