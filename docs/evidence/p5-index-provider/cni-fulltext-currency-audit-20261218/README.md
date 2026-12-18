# P5 CNI 70 条官方 PDF 全文审计（A）

- 基线：main `1cbcf914053431017edc1827bd1688626dba570a`
- 当前 canonical：currency **342 / 498**，CNI 70 条 currency 为 null。
- 本批只新增独立 evidence，不修改共享 canonical / map / 生产代码 / 六字段 gate。

## 方法与覆盖

- 自动从 `docs/evidence/p5-index-provider/field-completion/coverage_completion.json` 提取 70 条 `indexProvider=CNI` 且 `currency` 为 null 的记录。
- 逐条下载该记录已有的官方 PDF URL（CNI `https://www.cnindex.com.cn/docs/gz_<code>.pdf`），使用 PyMuPDF 提取**全部页面**（不只前 12 页），扫描明确币种、计价币种、货币与方法版本标记。
- 每条保留 URL、HTTP 状态、字节数、SHA256、PDF 页数；命中项记录页码、匹配词与原文摘录；无法获取的记录保留 MISSING。
- 仅接受明确对应当前 indexCode 的官方表述；不从指数名称、成分、交易市场或 ETF 交易币种推断。

## 覆盖计数

| 状态 | 数量 |
|---|---:|
| 提取的 CNI currency 缺失记录 | 70 |
| HTTP 200 且完成全文扫描 | 68 |
| 无任何币种/版本关键词命中 | 60 |
| 仅命中非指数币种语境（港元流动性门槛） | 6 |
| 明确“债券币种为人民币”候选 | 2 |
| HTTP 404（CN5075、CN5082） | 2 |
| 其他 HTTP 失败 / 解析失败 | 0 |

- 版本标记命中：**0 条**（70 条中无任何明确方法学版本号）。
- 仍 MISSING：**70 条**（其中 2 条有新增候选证据，待后续合并；68 条无新增证据）。

## 新增官方候选证据（2 条）

两条均为官方 CNI 方法学 PDF 第 2 页明确表述“债券币种为人民币”，属于逐指数明确币种声明；仅作为候选，未写入 canonical。

| indexCode | 字段 | 值 | URL | HTTP | bytes | SHA256 | pages | page | 原文摘录 |
|---|---|---|---|---:|---:|---|---:|---:|---|
| 921128 | currency | 人民币 | `https://www.cnindex.com.cn/docs/gz_921128.pdf` | 200 | 466190 | `3ba7cb5597861e538737520301c738a0ce8f53a91fcdaf089964e9cfc15cc48b` | 4 | 2 | 指数以在深圳证券交易所上市流通的信用债为备选范围。**债券币种为人民币**。 |
| 921130 | currency | 人民币 | `https://www.cnindex.com.cn/docs/gz_921130.pdf` | 200 | 424450 | `e2c6aea593777e74ab7ff8a1ef4f5f4a6034c60b93d8962860925d7c3bc14f24` | 4 | 2 | 指数以在深圳证券交易所上市流通的公募科技创新公司债为备选范围。**债券币种为人民币**。 |

原始 PDF 保存在 `raw/921128.pdf`、`raw/921130.pdf`。

## 已排除的关键词命中（6 条）

980001、987008、987016、987018、987022、987024 的“港元”命中均出现在选样方法中的成交额/流动性门槛（如“1000 万港元”“2000 万港元”“5000 万港元”），不是指数计价币种声明，不计为币种证据。

## 缺失与失败边界

- **CN5075、CN5082**：官方 PDF 返回 HTTP 404，保持 MISSING，不猜测补值。
- 其余 60 条全文无币种/版本明确标记，保持 MISSING。
- 未从指数名称、成分、交易市场或 ETF 交易币种推断。
- 未修改共享 canonical / map / 生产代码；未绕过 WAF/登录。

## 文件

- `audit.json`：70 条逐码状态、URL、HTTP、bytes、SHA256、pages、命中/摘录，以及 `supplementalCandidates`（2 条）。
- `raw/921128.pdf`、`raw/921130.pdf`：候选证据的官方 PDF 原始字节。
