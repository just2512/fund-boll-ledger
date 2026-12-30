# P5 fxHedged 官方定义证据审计（Batch30 Worker A）

- 日期：2026-12-30 / 2026-12-31
- 基线：`a1343dbe7552099713b1f55969fee598ab87a5e5`
- 分母：498 个唯一指数代码
- 范围：`000016`、`000010`、`000688` 六字段证据门完成；`399006` 复核仍缺 currency / methodologyVersion / fxHedged；`950580` 仅检查未合并。

## 结论

| 指数 | 真实 ETF 池（SSE 主名单） | provider | currency | methodologyVersion | returnType | fxHedged | 六字段 |
|---|---:|---|---|---|---|---|---|---|
| 000016 上证50 | 11 只（510050 等） | CSI | 人民币 | 版本号V1.1 | price_return | **false** | **PASS** |
| 000010 上证180 | 10 只（510180 等） | CSI | 人民币 | 版本号V1.2 | price_return | **false** | **PASS** |
| 000688 科创50 | 20 只（588000 等） | CSI | 人民币 | 版本号V1.1 | price_return | **false** | **PASS** |
| 399006 创业板 | 深市 17 只 | CNI | MISSING | MISSING | price_return | MISSING | 未通过 |
| 950580 上证580 | 2 只 | CSI | 人民币 | 版本号V1.0 | price_return | 未合并 | 未通过（本批范围外） |

`fxHedged=false` 的推导链（三只指数同构，逐条可复核）：

1. 官方中证基本信息接口 `index-basic-info/<code>` HTTP 200，`data.currencyCn="人民币"`、`data.currencyEn="CNY"`（JSON 原始字段逐字摘录，原始字节与 SHA256 见 `audit.json`）。
2. 官方编制方案 PDF（URL/HTTP/bytes/SHA256 见 `audit.json`）第 1 页定义样本空间为上海证券交易所上市证券（上证50 以上证180 为样本空间；上证180 为沪市 A 股及红筹存托凭证；科创50 为科创板上市证券），第 2 页指数公式仅用「证券价格×调整股本数（×权重因子）」计算调整市值。
3. 对编制方案全部页面做 PyMuPDF 全文提取，检索 `汇率 / 对冲 / 外币 / hedge / currency / CNY / RMB`，命中数 **0**；方案中没有外币计价、汇率折算或对冲工具条款。
4. 因此该指数为纯人民币在岸股票价格指数，不具备外汇敞口或汇率对冲安排，`fxHedged=false` 可由官方货币字段 + 官方样本空间 + 官方公式 + 全文无对冲条款审计证明。未从指数名称、代码前缀或 ETF 交易币种推断。

合并规则：`fxHedged` 布尔值必须同时带有上述结构化证据，才会被 `scripts/generate-p5-metadata-map.mjs` 输出到 `p5-metadata-map.generated.ts`。`--merge-fxhedged` 会先校验原始文件 bytes/SHA256、provider/currency 一致性与证据 schema，再确定性写入 canonical。

## 官方序列映射证据（index-level-source）

| 指数 | 价格 | 全收益 | 净收益 | 官方实测 |
|---|---|---|---|---|
| 000016 | 000016 | H00016 | N00016 | `index-perf` 三码 HTTP 200，中文名分别为 上证50指数 / 上证50全收益指数 / 上证50净收益指数；SSE `DB_SZZSLB_ZSLB` 的 `tIndexCode=H00016`、`nIndexCode=N00016` |
| 000010 | 000010 | H00010 | N00010 | `index-perf` 三码 HTTP 200；SSE `tIndexCode=H00010`、`nIndexCode=N00010` |
| 000688 | 000688 | 000688CNY01 | N00688 | `index-perf` 三码 HTTP 200；SSE `tIndexCode=000688CNY01`、`nIndexCode=N00688` |

价格序列同时实测腾讯 `fqkline`（`sh000016` / `sh000010` / `sh000688`）HTTP 200 与东方财富 `push2his` `secid=1.000016` HTTP 200。原始响应保存在 `raw/`。

## 399006 复核（未合并）

- `cni-currency-audit-20261218` 与 `cni-fulltext-currency-audit-20261218` 已确认：CNI 官方全量列表与 `selectIndexByCode` 无 currency 字段；`gz_399006.pdf` 全文无币种/版本标记。
- canonical `399006`：`indexProvider=CNI`、`returnType=price_return` 有官方主档证据；`currency=null`、`methodologyVersion=null`、`fxHedged=null`。
- 因此 399006 仍保持 `pending` / unresolved，不降低六字段分组门。本批 UI 真实闭环改用已满足六字段且有官方 H 码映射的 000016（及 000010 / 000688）。

## 文件

- `audit.json`：逐码证据（URL、HTTP、bytes、SHA256、页码、原文摘录）、fx 关键词检索结果、序列映射证据、`399006`/`950580` 复核记录。
- `raw/`：官方 PDF / JSON / 腾讯日线原始响应字节。
