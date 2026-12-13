# P5 工作流 B：498 个指数代码的官方元数据补全

> 批次：2026-12-13
> 分支：`audit/p5-index-field-coverage-20261213`
> 输出：`coverage_completion.json`

## 输入（除 methodology PDF 外，均为已固化的官方批量数据）

- `docs/evidence/p5-exchange-metadata/raw/index_codes_union.json` — 498 个去重指数代码（分母）
- `docs/evidence/p5-index-provider/raw/csindex_exportExcel_indexAll_CH.xlsx` — 中证官方全量目录，3046 行 × 17 列，含**指数全称 / 指数币种 / 发布时间**
- `docs/evidence/p5-index-provider/raw/cnindex_indexList_all_1483.json` — 国证官方响应，含 `indexname / indexfullcname`
- 中证 `index-details-data`、国证 `/docs/gz_<code>.pdf` — 逐码编制方案 PDF（仅用于版本号）

## 结果（498 / 498 已检查）

| 字段 | 已取得官方证据 | 缺失 | 说明 |
|---|---|---|---|
| `indexProvider` | **412（82.7%）** | 86 | CSI 342、CNI 70；86 个为恒生/标普/MSCI/纳斯达克/日经等第三方或未解析码 |
| `currency` | **342（68.7%）** | 156 | 人民币 320、港元 22，全部来自中证目录「指数币种」列；国证无该字段 → null |
| `returnType` | **412（82.7%）** | 86 | 全部为 `price_return`（官方指数全称未含「全收益」「净收益」）；缺失 86 个=未归属码 |
| `indexMethodologyVersion` | **70（14.1%）** | 428 | 原批次 51 个 + SSE 官方 PDF 回退新增 19 个；剩余 428 个包括 86 个 provider 未归属、68 个 CNI PDF 无版本标记、2 个 CNI PDF 404、270 个 CSI PDF WAF 403、2 个 CSI PDF 无版本标记 |
| `fxHedged` | **0** | 498 | 无官方布尔字段与语义定义，保持 null，未把 CNH/LN/NY 名称标志转成 true/false |

## 口径与失败记录

- **provider** 是官方目录成员资格归属，不按名称或代码前缀猜。
- **currency** 只取指数机构字段；**未用 ETF 交易币种替代**。
- **returnType** 只按官方指数全称判定：含「净收益」→ `net_total_return`，含「全收益」→ `total_return`，否则 `price_return`；**不用 H/N/R 前缀推断**。本批 498 个“被 ETF 跟踪的指数码”全为价格指数口径。
- **methodologyVersion** 只从编制方案 PDF 正文提取明确版本号；**不用抓取日期**。中证 PDF 站仍有 270 个 HTTP 403；SSE 官方 PDF 回退新增 23 条逐码证据，其中 17 条解决原 CSI PDF 403、2 条解决原非 ASCII URL 抓取失败，4 条 PDF 正文没有显式版本标记。剩余 CNI PDF 为 68 条无版本标记、2 条 HTTP 404；另有 2 条 CSI PDF 无版本标记。
- 没有修改任何生产数据；`verification` 仍为 `pending`；分组门未变。

## 边界（不得外推）

- 本批次把可一次性批量获取的字段（provider / currency / returnType）做到了逐码覆盖，但 **methodologyVersion 已补充至 70/498**，`fxHedged` 为 0。
- 第三方的 86 个指数码需要对应发布机构官方渠道，本批次未做。
- P5 整体仍 MISSING：六字段分组键的全池权威覆盖未完成，生产数据未导入。


## 2026-12-13：SSE 官方 PDF 回退合并记录

- 498 码中逐码核对 23 个 SSE 候选：全部存在于 canonical，`indexProvider=CSI`，交易所目录指数全称与 canonical 完全一致；原 `methodologyVersion` 均为空，没有覆盖既有版本。
- 19 条 PDF 正文明确包含「版本号Vx.y」：V1.0 × 9、V1.1 × 7、V1.2 × 3；4 条正文无版本标记。19 条均有 `www.sse.com.cn` 官方 URL、SHA-256、页码和原文摘录。
- canonical `methodologyVersion` 从 51/498 更新为 **70/498**；412 个已尝试指数码中的未取得数从 361 降为 **342**。86 个 provider 未归属码仍未计入尝试，也未被推断。
- 每个代码新增 `methodologyFallback`，保留本次 SSE URL / SHA-256 / 页码 / 摘录 / 版本或失败原因；原 `methodology` 对象不覆盖，保留第一次 CSI/CNI 取证轨迹。
- `methodologyAttempts` 仍表示 412 个唯一指数代码；另记录 23 次回退候选、19 条版本和 4 条无版本标记。无生产代码、ETF 元数据字段、六字段分组门或 `verification` 改动。
