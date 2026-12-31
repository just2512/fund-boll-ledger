# P5 fxHedged 官方定义证据审计（Batch32 Worker B）

- 日期：2026-12-31
- 基线：`d8a58de2265e3ec24d561a4182ca2ccd349cb827`
- 分母：498 个唯一指数代码
- 范围：在 Batch30（000016 / 000010 / 000688）基础上新增 `000009`、`000021`、`950580` 三个指数；三者均已有 provider=CSI、currency=人民币、methodologyVersion、returnType=price_return 的官方证据，本批补充 `fxHedged=false` 及结构化 `fxHedgedEvidence`。
- 真实 ETF 基准映射：三者均出现在官方 SSE `FUND_LIST` 抓取结果（2026-12-12，941 条 ETF / 351 个唯一 INDEX_CODE，`docs/evidence/p5-index-provider/raw/sse_fund_list_index_codes_20261212.json`）中；`950580` 在 Batch30 README 记录中对应 2 只真实 ETF。

## 结论

| 指数 | 官方名称 | provider | currency | methodologyVersion | returnType | fxHedged | 六字段 |
|---|---|---|---|---|---|---|---|
| 000009 | 上证380指数 | CSI | 人民币 | 版本号V1.2 | price_return | **false** | **PASS** |
| 000021 | 上证180公司治理指数 | CSI | 人民币 | 版本号V1.1 | price_return | **false** | **PASS** |
| 950580 | 上证580指数 | CSI | 人民币 | 版本号V1.0 | price_return | **false** | **PASS** |

`fxHedged=false` 推导链（逐条可复核）：

1. 中证官方基本信息接口 `https://www.csindex.com.cn/csindex-home/indexInfo/index-basic-info/<code>` HTTP 200，`data.currencyCn="人民币"`、`data.currencyEn="CNY"`；原始 JSON、bytes、SHA-256 见 `audit.json` 与 `raw/csindex_basic_info_*.json`。
2. 官方编制方案 PDF（000009 / 000021 为 `oss-ch.csindex.com.cn` 官方 PDF；950580 为 `www.sse.com.cn` 官方 PDF，与 canonical `methodologyFallback` 的 SHA-256 一致）第 1 页定义样本空间为沪市证券（000009 / 950580 同上证180 指数样本空间；000021 为上证180 指数样本和上证公司治理指数样本），第 2 页指数公式仅以「证券价格×调整股本数（×权重因子）」计算调整市值。
3. 对编制方案全部 2 页做 PyMuPDF 全文提取，检索 `汇率 / 对冲 / 外币 / hedge / Hedge / currency / Currency / CNY / RMB`，命中数 **0**；方案中没有外币计价、汇率折算或对冲工具条款。
4. 因此三只指数均为纯人民币在岸股票价格指数，不具备外汇敞口或汇率对冲安排，`fxHedged=false` 可由官方货币字段 + 官方样本空间 + 官方公式 + 全文无对冲条款审计证明。未从指数名称、代码前缀或 ETF 交易币种推断。

合并通过 `node scripts/generate-p5-metadata-map.mjs --merge-fxhedged` 确定性完成：生成器读取 `FX_AUDIT_SOURCES`（20261230 + 20261231 两个审计文件），逐条校验原始文件 bytes/SHA-256、provider/currency 一致性与证据 schema 后写入 canonical；`methodology` 的 SHA-256 允许匹配 canonical 的 `methodology` 或 `methodologyFallback`（950580 的 CSI 直连 URL 返回 403，使用 SSE 官方 PDF 回退，SHA 与 canonical 一致）。

## 官方序列映射证据（index-level-source）

| 指数 | 价格 | 全收益 | 净收益 | 官方实测 |
|---|---|---|---|---|
| 000009 | 000009 | H00009 | N00009 | `index-perf` 三码 HTTP 200，中文名分别为 上证380指数 / 上证380全收益指数 / 上证380净收益指数；SSE `tIndexCode=H00009`、`nIndexCode=N00009`；腾讯 `sh000009`、东方财富 `1.000009` HTTP 200 |
| 000021 | 000021 | H00021 | MISSING | `index-perf` 价格/全收益 HTTP 200；SSE `tIndexCode=H00021`、`nIndexCode=''`，净收益无官方代码，保持不支持；腾讯 `sh000021`、东方财富 `1.000021` HTTP 200 |
| 950580 | 950580 | 950580CNY010 | 950580CNY020 | `index-perf` 三码 HTTP 200，中文名分别为 上证580指数 / 上证580全收益指数 / 上证580净收益指数；SSE `tIndexCode=950580CNY010`、`nIndexCode=950580CNY020`；**未加入 P9 映射**：东方财富 `secid=1.950580` 返回 `rc=100 data=null`，腾讯 `sh950580` 返回 `code=0` 且 `day=[]`，价格多源链路无法实测，P9 对该组保持 MISSING |

2026-12-31 实测原始响应保存在 `raw/csindex_perf_*.json`、`raw/tencent_sh*.json`、`raw/eastmoney_1.*.json`。

## 未合并 / 保持 pending

- `399006`：与 Batch30 复核一致，CNI 官方无 currency 字段、编制方案无版本标记，仍缺 currency / methodologyVersion / fxHedged，保持 `pending`。
- `000015`：本批实测中证编制方案 PDF HTTP 200 但 SHA-256 为 `5a7960b4beed2877b170fea45c669edd4d9615ed7a64bc82d2886a80b7a90fdf`，与 canonical `methodology.sha256`（`41b2dd7508b4d79a38e051e1dd71414f31f4c47d2d486f345f678334fc110c60`）不一致（官方 PDF 已更新），未合并，待重新核对版本证据后再处理。

## 文件

- `audit.json`：逐码证据（URL、HTTP、bytes、SHA-256、页码、原文摘录）、fx 关键词检索结果、官方序列映射证据。
- `raw/`：官方 basic-info JSON、编制方案 PDF、`index-perf` / 腾讯 / 东方财富原始响应字节。
