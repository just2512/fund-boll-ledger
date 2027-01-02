# CNI/399006 官方指数证据与 P5 六字段核验（Batch38 Worker B）

- 日期：2027-01-01
- 基线：`6a50b02e86cb45371f350e58416f285aa72e292c`
- 范围：只核验 `CNI/399006`（创业板指数）；不扩展到其他指数，不改动既有已核实指数证据。
- 结论：**399006 六字段仍不完整，继续 `pending`/unresolved，不开放产品比较。**
  `returnType=price_return` 与 `indexProvider=CNI` 保留；`indexMethodologyVersion`、`currency`、`fxHedged`
  三项官方证据不足，保持 MISSING，不猜、不硬填。

## 官方来源（原始响应真实抓取，去掉跟踪参数 `act_menu=2`）

请求方式：`curl -sS -L`；原始响应字节、HTTP headers、抽取文本均保存在 `raw/`；逐项 URL / HTTP / bytes / SHA-256
见 `fetch-metadata.json`。

| 文件 | URL | HTTP | Content-Type | bytes | SHA-256 |
|---|---|---|---|---|---|
| `raw/gz_399006.pdf` | `https://www.cnindex.com.cn/docs/gz_399006.pdf` | 200 | application/pdf | 262643 | `23858b1ec7c4ecb8b9befa590d514f0049f9e5e6c981cc1d93e775839c8a78ac` |
| `raw/notice_20261106.pdf` | `https://www.cnindex.com.cn/zh_information/notices_news/2026/202611/P020261106683336733126.pdf` | 200 | application/pdf | 122991 | `0dc56d90b26284169bc34477741079d843ea27c05466df17ab5604a469c12cac` |
| `raw/fx_notice_20210426.html` | `https://www.cnindex.com.cn/zh_information/notices_news/2021/202104/t20210426_17296.html` | 200 | text/html | 20650 | `341189f5028bcd4c44c047109b5d542a66c4680ebbac5321809753d29e75881c` |

PDF 文本抽取（PyMuPDF，逐页，带页码标记）保存在 `raw/gz_399006.txt`、`raw/notice_20261106.txt`；
HTML 抽取文本保存在 `raw/fx_notice_20210426.txt`，可逐段复核。

## 官方事实（逐条摘录，均可复核）

1. **399006 = 创业板价格指数；399606 = 创业板全收益指数**（`raw/gz_399006.pdf` 第 1 页）：
   - 指数名称：创业板指数；指数简称：创业板指；英文名称：ChiNext Index；指数代码：**399006**
   - 指数名称：创业板全收益指数；指数简称：创业板R；英文名称：ChiNext Total Return Index；指数代码：**399606**
   - 第 10 条「指数的调整计算」进一步区分：全收益指数在除权除息日调整母项，价格指数现金分红在除息日不作除权调整。
2. **2026-12-14 生效的编制方案修订**（`raw/notice_20261106.pdf` 第 1 页，公告日期 2026-11-06）：
   - 唯一命中句：`本次修订于2026 年12 月14 日定期调整时生效。`
   - 修订内容：将单只样本股权重上限逐步调整至 15%；公告全文**没有任何版本号/版本标记**（「版本号」0 次、「版本」0 次、「修订」4 次）。
   - 现行 `raw/gz_399006.pdf`（9 页）第 7 页已含修订后条款：`在指数计算中，设置权重调整因子，使单只样本股权重在\n每次定期调整时不超过15%。`
3. **外币计价指数是另行发布的独立代码**（`raw/fx_notice_20210426.html`）：
   - 公告标题「关于发布创业板指外币计价指数的公告」，2021-04-26 发布港币/美元计价的
     `970006` 创业板指(港币)(CNH)、`970007` 创业板指(美元)(CNH)、`470006` 创业板R(港币)(CNH)、`470007` 创业板R(美元)(CNH)。
   - 公告只证明存在港币/美元计价变体，**未对 399006 给出任何 currency 字段或币种声明**。

## P5 六字段逐项结论

| 字段 | 结论 | 依据 / 原因 |
|---|---|---|
| `indexProvider` | `CNI`（既有，保留） | 官方国证指数网发布，既有证据已核实。 |
| `returnType` | `price_return`（既有，保留） | 官方 399006=创业板指数（价格指数）编制方案第 1 页 + 既有官方主列表「价格收益=价格指数」结构化证据。 |
| `indexMethodologyVersion` | **MISSING** | 官方编制方案 9 页全文 0 次出现「版本号/版本」；2026-11-06 修订公告只给出生效日期 `2026-12-14`，无版本号。生效日期证据 ≠ 版本证据，按严格门槛不硬填。 |
| `currency` | **MISSING** | CNI 主列表无 currency 字段；外币计价公告只能证明存在港币/美元变体（970006/970007/470006/470007），不能据此推断 399006 为人民币。禁止猜 `人民币`/`CNY`。 |
| `fxHedged` | **MISSING** | 现有门槛要求官方 currency 字段 + 样本空间 + 公式 + 全文无 FX/对冲词；399006 缺 currency 字段，且编制方案全文「汇率/对冲/外币/currency/hedge/CNY/RMB」0 命中也不能替代 currency 字段，不从名称/代码/本币推断。 |

补充：`coverage_completion.json` 中 399006 记录的旧编制方案 SHA-256 为
`02f76513f29ee502570053034051aa5644cc0ae0560b702deabea4a16f0666b8`；2027-01-01 官方现行 PDF
`Last-Modified: 2026-12-21`，SHA-256 为 `23858b1e…78ac`（已被官方更新为含 15% 权重上限的修订版，9 页）。
canonical 证据文件不在本任务允许修改范围，未改动；现行官方文件同样无版本标记，结论不变。

## 生成器严格证据路径（`scripts/generate-p5-metadata-map.mjs`）

新增 `revisionVersionEvidenceValid` / `mergeMethodologyRevisionEvidence` 与 `REVISION_AUDIT_SOURCE`
（本目录 `revision-audit.json`）：

- 只接受结构化官方修订/编制方案证据：`https` URL、`httpStatus=200`、原始文件 `bytes`/`sha256`（合并时逐文件重新读取哈希校验）、
  `page>=1`、`fetchedAt`、`version`、`effectiveDate`，且官方 `excerpt` **字面**同时包含：
  - 带 V 数字的版本标记（`版本号V2.0` 等，名称/纯日期不算版本）；
  - 与 `effectiveDate` 一致的中文日期且出现「生效」；
  - 指数代码或 canonical 官方全称（`399006` 或 `创业板指数`）。
- 缺失 SHA、伪造/不匹配版本、空值、仅名称、仅日期、缺指数身份、空 excerpt 一律拒绝；未通过门槛的 code 不写入任何字段。
- 本目录 `revision-audit.json` 的 399006 条目 `versionEvidence=null`（官方无版本标记），合并后 canonical 不变，
  `p5-metadata-map.generated.ts` 不新增字段，`--check` 保持 PASS（`completeSixFields:6`）。
- 现有 `versionEvidenceValid`、`explicitReturnTypeValid`、`fxHedgedEvidenceValid` 与
  `hasCompleteVerifiedIndexMetadata` 六字段门槛**未放宽**。

## 399006 → 399606 映射与官方序列实测（2027-01-01，真实网络）

- 生产 `fetchIndexLevels({ indexProvider:'CNI', indexCode:'399006', returnType:'total_return' })`
  只请求 `https://www.cnindex.com.cn/market/market/getIndexDailyData?indexCode=399606&startDate=1990-01-01&endDate=2099-12-31`，
  返回 `seriesCode=399606`，4030 点（`2010-05-31=1000` .. `2026-12-31=2490.9795`）。
- 生产 `fetchIndexLevels({ CNI, 399006, price_return })` 实测经腾讯 `sz399006` 返回 2000 点价格指数序列
  （`2026-12-31=2227.2`），`seriesCode=399006`，不请求也不误用 399606；同日数值与 399606 全收益不同。
- `net_total_return` 无已核实映射，显式失败（不猜）。
- **官方 API 偶发原样重复响应（本次发现并修正生产解析器）**：全量区间请求 399606 时，国证 API 在多次实测中
  返回 8060 行 = 同一份 4030 行日线原样拼接两次（前半与后半逐行完全相等），例如
  `raw/cnindex_getIndexDailyData_399606_20270101_8060rows_doubled.json`（948435 bytes，
  SHA-256 `82f66fd3246dfb2c77d02d17b3e9d830292c3aab026de3694e829e2cd45cbdca`），正常响应为
  `raw/cnindex_getIndexDailyData_399606_20270101_4030rows.json`（474376 bytes，
  SHA-256 `093a83560393c04ac383a9d8d206ccf5795b5a8f3a989c535fb80aaec9cde3a3`）。
  修正前 `parseCnindexIndexDaily` 以「日期重复」整条拒绝，导致 `CNI/399006 total_return` 实测间歇失败；
  修正后 `src/etf-screener/index-level-source.ts` 仅在「前半与后半逐元素完全相同」时折叠为一半，
  值不同/顺序不同/相邻重复/三份拼接仍一律拒绝（见 `index-level-source.test.ts` 回归测试）。
  两种响应均返回同一 4030 点序列与真实响应 SHA-256（metadata 记录实际接收字节数与 SHA，不伪造）。

## 文件

- `README.md`：本说明。
- `fetch-metadata.json`：抓取 URL/最终 URL/HTTP/headers/bytes/SHA-256/抽取方式。
- `revision-audit.json`：生成器读取的严格结构化官方修订证据（含生效日期证据、编制方案无版本标记检索结果、外币公告边界说明）。
- `raw/`：官方原始响应（PDF/HTML/国证 399606 日线 JSON）、curl `-D` headers、抽取文本。
  - `raw/cnindex_getIndexDailyData_399606_20270101_4030rows.json`、`raw/cnindex_getIndexDailyData_399606_20270101_8060rows_doubled.json`：国证 399606 日线正常/偶发原样重复响应。
  - `raw/cnindex_getIndexDailyData_399606_normal.headers.txt`、`raw/cnindex_getIndexDailyData_399606_doubled.headers.txt`：对应类型响应的 HTTP headers。
