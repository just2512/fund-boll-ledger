# P9 销售服务费率与费率证据语义 —— 真实基金样本核验（2026-12-31）

## 结论

- 真实样本 6 只 ETF（东方财富 `fundf10.eastmoney.com/jjfl_{code}.html` + `fund.eastmoney.com/pingzhongdata/{code}.js`，均 HTTP 200）实时抓取并保存原始响应（`raw/`，SHA-256 见 `samples.json`）：
  - **明确披露 0.00%**：`511990` 华宝添益ETF → `销售服务费率 0.00%（每年）` → 生产解析 `salesServicePercentPerYear: 0`（`disclosed`，不填 0 冒充未披露）。
  - **未披露（absent）**：`510300` 沪深300ETF华泰柏瑞、`159915` 创业板ETF易方达、`510040` 上证180ETF鹏华、`510180` 上证180ETF华安 → 运作费用表格**无“销售服务费率”行** → 生产解析 undefined（MISSING，`absent`）。
  - **非零销售服务费率（找到）**：`511660` 货币ETF建信 → `销售服务费率 0.25%（每年）` → 生产解析 `salesServicePercentPerYear: 0.25`（`disclosed`）。
- 现有生产解析器对真实页面的三项费率（管理/托管/销售服务）全部识别正确：页面结构与 2026-12-29 fixture 一致（`<h4>...<label>运作费用</label>...<table class="w770 comm jjfl">` 中 `<td class="th w110">销售服务费率</td><td class="w135">...</td>`）；未发现漏解析/误解析，未改动费率数值解析规则。
- 真实缺口是**语义**：原实现把“页面已读取但未披露”和“格式无法解析/抓取失败”合并为同一原因文案，且 profile/UI 未携带逐项费率状态、原始单元格证据与来源/日期/单位。本次已补齐（见下）。
- 货币市场 ETF（511990/511660）的 `pingzhongdata` 不含 `Data_netWorthTrend` / `Data_ACWorthTrend`（货币基金以万份收益/7 日年化披露），原有解析对 `totalReturnSeries` / `cumulativeNavSeries` 显式返回 MISSING（不伪造），本次未改该口径。

## 样本明细（抓取时间 2026-12-31 20:29–21:05 +08:00，curl HTTP/1.1；HTTP Date 为响应头原值）

| 代码 | 名称 | 费率页 URL / HTTP / bytes / SHA-256 | 资料页 URL / HTTP / bytes / SHA-256 | 原始运作费用表格行 | 生产解析结果 | 证据状态 |
|---|---|---|---|---|---|---|
| 511990 | 华宝添益ETF | https://fundf10.eastmoney.com/jjfl_511990.html · 200 · 44845 · `08cfc9210e63e5ee1f641d16e6013cda39bdc3aa4594e1b5470afb0dedd5d22e` | https://fund.eastmoney.com/pingzhongdata/511990.js · 200 · 423035 · `28a26096fa9cec4e71f0e8d974ad0e7956d327c55e61bf5ee18e04837125c729` | 管理费率 0.35%（每年）；托管费率 0.09%（每年）；销售服务费率 0.00%（每年） | `{management:0.35, custodian:0.09, salesService:0}` | 3 项均 `disclosed`；销售服务费 `sourceEvidence="0.00%（每年）"` |
| 510300 | 沪深300ETF华泰柏瑞 | https://fundf10.eastmoney.com/jjfl_510300.html · 200 · 42899 · `f45c6d89f4b85c404420f83a9b982cd29809a5e07a8c401d0b66a7a3bfcb7184` | https://fund.eastmoney.com/pingzhongdata/510300.js · 200 · 553397 · `0a081236b0915dce9c2d38ed5e9524e907238e62693d61f1446788fe4eff83ce` | 管理费率 0.15%（每年）；托管费率 0.05%（每年）；**无销售服务费率行** | `{management:0.15, custodian:0.05}` | 销售服务费 `absent`；原因 `费率页已读取但未披露销售服务费率（运作费用表格无“销售服务费率”行）` |
| 159915 | 创业板ETF易方达 | https://fundf10.eastmoney.com/jjfl_159915.html · 200 · 43934 · `456666cfc1ee76ba59b8d4f6c1a70387028830e78d14479d3b2cc2bfb711ef3f` | https://fund.eastmoney.com/pingzhongdata/159915.js · 200 · 564859 · `fae36392c060f382592ab6f6a948518c8c3d2ef691d1cdec651a2ab90adc188e` | 管理费率 0.15%（每年）；托管费率 0.05%（每年）；**无销售服务费率行** | `{management:0.15, custodian:0.05}` | 销售服务费 `absent` |
| 510040 | 上证180ETF鹏华 | https://fundf10.eastmoney.com/jjfl_510040.html · 200 · 42751 · `d1c273f966f3d6a9d73420f7980c6ae5e58c9b431e20fae2b7e4f82792a9cecf` | https://fund.eastmoney.com/pingzhongdata/510040.js · 200 · 85730 · `27b778fe6efd3d3854acbec0a11d457829f53826f869dd76fbc518c9b55fec33` | 管理费率 0.15%（每年）；托管费率 0.05%（每年）；**无销售服务费率行** | `{management:0.15, custodian:0.05}` | 销售服务费 `absent` |
| 510180 | 上证180ETF华安 | https://fundf10.eastmoney.com/jjfl_510180.html · 200 · 42858 · `922ad38e0c5ad65174631812a9b458eb505c13da5a5a13cef271d191269fadec` | https://fund.eastmoney.com/pingzhongdata/510180.js · 200 · 684529 · `b506de91884fb21a374436a8cb91ebdaaf60a465b80ff66541a83bafd36ac864` | 管理费率 0.15%（每年）；托管费率 0.05%（每年）；**无销售服务费率行** | `{management:0.15, custodian:0.05}` | 销售服务费 `absent` |
| 511660 | 货币ETF建信 | https://fundf10.eastmoney.com/jjfl_511660.html · 200 · 44449 · `d7ab52bb9fec27a9d38049046c22eab76ae52d9e0f1ade8914e5d3e028377505` | https://fund.eastmoney.com/pingzhongdata/511660.js · 200 · 345489 · `6ecb721026052a28d6a3b5446ef7a535a6d5aacea0a4fb8c6f9f555e0129863e` | 管理费率 0.25%（每年）；托管费率 0.08%（每年）；销售服务费率 0.25%（每年） | `{management:0.25, custodian:0.08, salesService:0.25}` | 3 项均 `disclosed`；销售服务费 `sourceEvidence="0.25%（每年）"` |

完整机器可读结果（URL/HTTP/响应头/bytes/SHA-256/原始单元格/生产解析/证据状态）：`samples.json`。
原始响应与响应头：`raw/`（同一份副本另存 `D:\fund-boll-ledger-data\recovery\verification\batch34-worker-c-p9-sales-fee-20261231\`）。

## 生产改动（向后兼容）

1. `src/etf-screener/fund-product-source.ts`
   - 新增 `FundFeeStatus = 'disclosed' | 'absent' | 'parse_error' | 'fetch_error'`、`FundFeeEvidence`（`field/label/status/percentPerYear?/unit/sourceUrl/fetchedAt/sourceEvidence`）、`FUND_FEE_UNIT = '%（每年）'`、`feeEvidenceMissingReason()`。
   - `parseFundProductProfile()` 新增不可变 `feeEvidence`（3 项费率各一条）：
     - 明确披露 → `disclosed`（含数值与单位，0 为有效披露值）；
     - 运作费用表格已读取但无该行 → `absent`（不填 0）；
     - 表格存在但单元格非 `N%（每年）`（如 `--`）或页面无“运作费用”表格 → `parse_error`（保留原始单元格）；
     - 费率页抓取失败/响应缺失 → `fetch_error`（保留错误信息）。
   - `missing` 原因按状态区分：`费率页已读取但未披露…` / `费率页已读取但…格式无法解析（原始内容：…）` / `费率页抓取失败：…`；既有字段 `fees`、`sources`、`fetchedAt`、`missing` 结构与抓取流程不变。
2. `src/etf-screener/product-compare-runtime.ts`
   - `ProductCompareResult` 新增 `feeEvidence`（透传 profile 证据，旧 profile 无证据时为空数组）；费率缺失回落原因使用证据状态，确保未披露/解析失败/抓取失败可区分。`fees` 结构未变，不排名、不填 0。
3. `src/etf-screener/ProductComparePanel.tsx`
   - 费率单元格保留既有显示与 MISSING 文案，新增 `data-fee-status` 状态属性（`disclosed/absent/parse_error/fetch_error`）；
   - 结果表下方新增 `product-compare-fee-source` 区块，逐只展示 `费率来源 URL ｜ 抓取时间 fetchedAt ｜ 单位 %（每年）`；
   - 新增导出辅助 `feeStatusOf()` / `formatFeeEvidenceSource()`。

## Fixtures

`src/etf-screener/__fixtures__/p9-product-compare/` 新增真实裁剪样本：
- `511660.jjfl.trimmed.html`、`511660.pingzhong.trimmed.js`（非零销售服务费 0.25%）
- `511990.jjfl.trimmed.html`（已有）、`511990.pingzhong.trimmed.js`（0.00% 销售服务费的真实资料页）

`parse_error` / `fetch_error` 由测试内合成页面/注入错误覆盖（真实页面未出现解析失败，不伪造真实失败样本）。

## 测试

- `npx vitest run src/etf-screener/fund-product-source.test.ts src/etf-screener/product-compare-runtime.test.ts src/etf-screener/ProductComparePanel.test.ts`：3 files / 62 tests passed。
- `npx tsc -b --pretty false`：Exit 0。
- `git diff --check`：Exit 0。
- UI SSR 断言：511990 显示 `0.00%（每年）`（`disclosed`）；510300 未披露显示 `MISSING` + 未披露原因（`absent`）；`parse_error`/`fetch_error` 显示不同原因与状态；费率来源/抓取时间/单位可见；511660 显示 `0.25%（每年）`。

## 仍未取得 / MISSING（不伪造）

- IOPV、折溢价、流动性（成交量/成交额/换手率）：无已验证公开数据源，保持固定 MISSING。
- 货币市场 ETF（511990/511660）`totalReturnSeries` / `cumulativeNavSeries`：`pingzhongdata` 未提供 `Data_netWorthTrend` / `Data_ACWorthTrend`，显式 MISSING。
- `parse_error` 真实样本：本次 6 只真实 ETF 费率页均结构正常，未遇到真实 `parse_error`；仅合成边界测试覆盖。
