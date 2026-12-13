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
| `indexMethodologyVersion` | **51（10.2%）** | 447 | 51 个从官方编制方案 PDF 正文提取到「版本号V1.x」；70 个国证 PDF 无版本标记；**287 个被中证 PDF 站 WAF 403 拦截**；2 个 404；2 个非 ASCII 代码 |
| `fxHedged` | **0** | 498 | 无官方布尔字段与语义定义，保持 null，未把 CNH/LN/NY 名称标志转成 true/false |

## 口径与失败记录

- **provider** 是官方目录成员资格归属，不按名称或代码前缀猜。
- **currency** 只取指数机构字段；**未用 ETF 交易币种替代**。
- **returnType** 只按官方指数全称判定：含「净收益」→ `net_total_return`，含「全收益」→ `total_return`，否则 `price_return`；**不用 H/N/R 前缀推断**。本批 498 个“被 ETF 跟踪的指数码”全为价格指数口径。
- **methodologyVersion** 只从编制方案 PDF 正文提取版本号/年月；**不用抓取日期**。中证 PDF 站对连续下载约 50 份后返回 HTTP 403（1.5 秒间隔仍触发），已停止继续请求官方站点；287 个未取得的码如实记为 WAF 阻塞，不用其它来源冒充。
- 没有修改任何生产数据；`verification` 仍为 `pending`；分组门未变。

## 边界（不得外推）

- 本批次把可一次性批量获取的字段（provider / currency / returnType）做到了逐码覆盖，但 **methodologyVersion 只有 51/498**，`fxHedged` 为 0。
- 第三方的 86 个指数码需要对应发布机构官方渠道，本批次未做。
- P5 整体仍 MISSING：六字段分组键的全池权威覆盖未完成，生产数据未导入。
