# P5 CSI FX 对冲字段官方来源审计（B）

- 基线：main `1cbcf914053431017edc1827bd1688626dba570a`
- 本批只新增独立 evidence，不修改共享 canonical / map / 生产代码 / 六字段 gate。

## 口径说明

- 当前 canonical 的 `provider_resolved` 是 **432 / 498**：CSI **342** + CNI **70** + 已确认第三方 provider **20**。因此任务描述中的“432 条 CSI provider 记录”在实际 canonical 中对应的是 432 条已归属 provider 记录，其中 CSI 为 **342 条**。本审计对 CSI 全部 342 条逐码检查，其余 90 条非 CSI 记录不属于 CSI 官方字段来源范围。
- 当前 canonical：currency 342/498，fxHedged **0/498**；342 条 CSI 的 `fxHedged` 全部为 null。

## 官方来源检查

逐码请求 CSI 官方公开接口（不使用 WAF 绕过、代理或非官方转载）：

1. `https://www.csindex.com.cn/csindex-home/indexInfo/index-basic-info/<code>`
   - HTTP 200：46 / 342；HTTP 403（WAF 拦截）：296 / 342。
   - 200 响应字段包含 `currencyCn`、`currencyEn`、`ifProtect`、`ifWeightCapped`、`indexType` 等，**没有 hedge / fxHedged 布尔字段**；`ifProtect` 不是汇率对冲字段。所有 200 响应中 `currencyEn` 均为 `CNY`（这 46 条恰好均为人民币指数），不构成对冲状态。
   - 46 条中 `ifProtect` 字段存在，但没有任何一条出现 hedge 关键字或对冲声明；`hedgeKeys=[]`，`hedgeTextMatches=[]`。
2. `https://www.csindex.com.cn/csindex-home/perf/get-derivative-index?indexCode=<code>`
   - HTTP 200：342 / 342；共返回 644 条衍生/关联指数条目。
   - 条目字段只有 `indexCode`、`indexNameCn`、`indexNameEn`；无 hedge 布尔字段、无对冲文本声明。
   - 名称中含 `CNH`、`USD`、`HKD`、`LN` 等标记的条目仅作为名称信息记录，**不据此推断原指数 fxHedged=true/false**。
3. `https://www.csindex.com.cn/csindex-home/indexInfo/index-details-data?indexCode=<code>&fileLang=2`
   - HTTP 200：53 / 342；HTTP 403（WAF 拦截）：289 / 342。
   - 返回编制方案、指数单张、指数估值/权重等文件引用；字段与文件列表中无 hedge 字段或明确对冲声明。
   - 51 条 200 响应返回编制方案 PDF 链接，52 条返回指数单张 PDF 链接。
4. 官方 factsheet 样本全文扫描（`raw/000300factsheet.pdf`、`raw/N20749factsheet.pdf`，各 2 页，完整正文）：
   - 0 条 hedge / 对冲 命中；不存在逐指数明确声明或明确否定的对冲状态文本。

## 计数与结论

| 项目 | 数量 |
|---|---:|
| CSI 待查记录（canonical indexProvider=CSI） | 342 |
| basic-info HTTP 200 / 403 | 46 / 296 |
| derivative-index HTTP 200 | 342 |
| details-data HTTP 200 / 403 | 53 / 289 |
| 含 hedge/fxHedged 布尔字段的响应 | 0 |
| 含明确“对冲/hedge”声明的响应 | 0 |
| factsheet 样本扫描 / 对冲命中 | 2 / 0 |
| 新增 fxHedged=true 候选 | 0 |
| 新增 fxHedged=false 候选 | 0 |
| 仍 MISSING（全量 498） | 498 |

- **新增 fxHedged 证据：0（true 0、false 0）**；498 条全部保持 MISSING。
- 严格遵守：`true` 必须官方明确声明指数为汇率对冲指数；`false` 必须官方明确否定；未提及不等于 false；`currencyCn/En`、`ifProtect`、`CNH/LN/NY/USD/HKD`、衍生指数名称及基金层面对冲说明均不构成指数层证据。
- 本审计未能覆盖的边界：296 条 basic-info 与 289 条 details-data 被官方 WAF HTTP 403 拦截（不绕过），但全部 342 条 derivative-index 均返回且无相关字段；官方接口 schema 与样本 factsheet 均未发现可支持逐指数 true/false 的显式字段/文本。未对 342 份 factsheet 全量扫描。

## 文件

- `audit.json`：342 条逐码 API 状态、URL、HTTP、bytes、SHA256、字段列表、对冲关键字检查结果、`supplementalCandidates: []`。
- `raw/basic_000300.json`、`raw/details_000300.json`、`raw/deriv_000300.json`、`raw/basic_931359.json`、`raw/details_931359.json`、`raw/deriv_931359.json`、`raw/basic_000300USD14.json`、`raw/details_000300USD14.json`、`raw/deriv_000300USD14.json`：官方响应样本。
- `raw/000300factsheet.pdf`、`raw/N20749factsheet.pdf`：官方 factsheet 样本。
