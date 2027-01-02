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
| `indexProvider` | **432（86.7%）** | 66 | CSI 342、CNI 70、第三方官方机构 20；3 条 ChinaBond 代码级来源仍缺失，另 63 条继续 unresolved |
| `currency` | **342（68.7%）** | 156 | 人民币 320、港元 22，全部来自中证目录「指数币种」列；国证无该字段 → null |
| `returnType` | **6（1.2%）** | 492 | 6 条有官方明确收益版本：5 条 `price_return`、1 条 `total_return`；撤销 412 条仅凭指数全称缺少收益标记而推断的 `price_return` |
| `indexMethodologyVersion` | **70（14.1%）** | 428 | 原批次 51 个 + SSE 官方 PDF 回退新增 19 个；未取得的 428 个包括 66 个 provider 未归属、20 个已确认第三方 provider 但未纳入方法 PDF 批次、68 个 CNI PDF 无版本标记、2 个 CNI PDF 404、270 个 CSI PDF WAF 403、2 个 CSI PDF 无版本标记 |
| `fxHedged` | **0** | 498 | 无官方布尔字段与语义定义，保持 null，未把 CNH/LN/NY 名称标志转成 true/false |

## 口径与失败记录

- **provider** 是官方目录成员资格归属，不按名称或代码前缀猜。
- **currency** 只取指数机构字段；**未用 ETF 交易币种替代**。
- **returnType** 只有发布机构官方明确的收益版本依据才可填写：`Price Return` → `price_return`，`Total Return` → `total_return`，`Net Total Return` → `net_total_return`；官方指数全称中明确的「全收益」「净收益」可作为同等级依据。**仅凭指数名称未出现「全收益/净收益」不能推出 `price_return`，也不能按 H/N/R 代码前缀推断。**已撤销此前 412 条仅以 `official index full name: ...` 作为理由的 `price_return` 赋值，保留原始判断于 Git 历史；当前只保留 6 条可逐条回到官方收益版本文件/页面的记录（NDX、SPX、DJIA、CSPSADRP、TPX 为 `price_return`；IBOVESPA 为 `total_return`）。
- **methodologyVersion** 只从编制方案 PDF 正文提取明确版本号；**不用抓取日期**。中证 PDF 站仍有 270 个 HTTP 403；SSE 官方 PDF 回退新增 23 条逐码证据，其中 17 条解决原 CSI PDF 403、2 条解决原非 ASCII URL 抓取失败，4 条 PDF 正文没有显式版本标记。剩余 CNI PDF 为 68 条无版本标记、2 条 HTTP 404；另有 2 条 CSI PDF 无版本标记。
- 没有修改任何生产数据；`verification` 仍为 `pending`；分组门未变。

## 边界（不得外推）

- provider 已取得 432/498、currency 342/498；`returnType` 只有 6/498 有官方明确收益版本证据，`methodologyVersion` 70/498，`fxHedged` 0/498。不能把有值数等同于六字段全池核验通过。
- 第三方 86 个原未归属指数码中，20 个本批已由发布机构官方材料核实，3 个 ChinaBond 代码仍缺代码级官方来源，另 63 个尚未逐码复核。
- P5 整体仍 MISSING：六字段分组键的全池权威覆盖未完成，生产数据未导入。


## 2026-12-13：SSE 官方 PDF 回退合并记录

- 498 码中逐码核对 23 个 SSE 候选：全部存在于 canonical，`indexProvider=CSI`，交易所目录指数全称与 canonical 完全一致；原 `methodologyVersion` 均为空，没有覆盖既有版本。
- 19 条 PDF 正文明确包含「版本号Vx.y」：V1.0 × 9、V1.1 × 7、V1.2 × 3；4 条正文无版本标记。19 条均有 `www.sse.com.cn` 官方 URL、SHA-256、页码和原文摘录。
- canonical `methodologyVersion` 从 51/498 更新为 **70/498**；412 个已尝试指数码中的未取得数从 361 降为 **342**。86 个 provider 未归属码仍未计入尝试，也未被推断。
- 每个代码新增 `methodologyFallback`，保留本次 SSE URL / SHA-256 / 页码 / 摘录 / 版本或失败原因；原 `methodology` 对象不覆盖，保留第一次 CSI/CNI 取证轨迹。
- `methodologyAttempts` 仍表示 412 个唯一指数代码；另记录 23 次回退候选、19 条版本和 4 条无版本标记。无生产代码、ETF 元数据字段、六字段分组门或 `verification` 改动。


## 2026-12-13：第三方发布机构官方材料交叉核验

- 86 个 provider 未归属代码中的 23 个候选，本批核验 20 个发布机构；3 个 ChinaBond 代码仍只有平台首页材料，继续保持 unresolved。
- provider 覆盖从 412/498 增至 **432/498**；剩余 66 个未归属（原 63 个 + 3 个 ChinaBond 代码）。
- `returnType` 规则复核发现，旧 412 条赋值只有「官方指数全称」文本，不足以证明价格收益口径；依手册要求撤销 412 条推断赋值。新增官方明确来源 6 条，当前 `returnType` 有效值为 **6/498**（5 `price_return`、1 `total_return`），其余保持 null/unknown。
- 不更新币种、方法版本、汇率对冲状态；`currency` 342/498、`methodologyVersion` 70/498、`fxHedged` 0/498 保持。未修改生产 ETF 元数据、分组门、`verification` 或 UI/扫描功能。

## 2026-12-18：CNI 官方字段“价格收益=价格指数”67 条合并记录

- 来源：PR #293 审计 `docs/evidence/p5-index-provider/returntype-official-name-audit-20261218b/audit.json` 与官方原始 XLS `docs/evidence/p5-index-provider/raw/cnindex_index_master_list_20261204.xls`（SHA256 `5c967ee147a0e4e95e1d938f5d0e416c4ebb2f79d9b2b1e1267b1398256001bc`）。
- 确定性合并脚本 `scripts/merge-p5-cni-returntype-evidence.mjs` 逐条验证：候选 67 条、唯一、仅 `field=价格收益` 且 `fieldValue=价格指数`、canonical code/provider/官方全称精确匹配；未纳入 `399102`（收益指数）、`921128`、`921130`（无收益类型字段）。
- canonical `returnType` 从 **60/498** 增至 **127/498**（`price_return` 126、`total_return` 1），MISSING 从 438 降至 **371**；每条的 `returnTypeEvidence` 保留来源 URL/原始 SHA256/官方代码/全称/英文名/字段/值。规则更新为允许官方逐指数结构化收益类型字段；不因名称缺少“全收益”推断。
- 使用既有 `scripts/generate-p5-metadata-map.mjs` 更新 `src/etf-screener/p5-metadata-map.generated.ts`（returnTypes 127）；六字段分组门、`verification`、UI/DB/生产组索引未改。

## 2026-12-18：CSI 3 条 provider 官方 API 证据合并记录

- 来源：`docs/evidence/p5-index-provider/unresolved-provider-66-audit-20261218/audit.json` 与 `raw/csi_basic_info_{930915,930975,931455}.json`。
- 官方 `csindex.com.cn` `index-basic-info` 响应逐条精确匹配 indexCode 与官方中文/英文全称；确定性合并脚本 `scripts/merge-p5-csi-provider-evidence.mjs` 写入 `indexProvider=CSI`、`indexFullName`、`providerEvidence`（含 URL、raw SHA256、官方代码与全称）。
- canonical `indexProvider` 从 432/498 提升至 **435/498**，provider unresolved 从 66 降至 **63**；不改其余字段、分组门或生产代码。
- generated map 更新为 `indexCodes=435`、`returnTypes=127`、`fxHedged=0`。

## 2026-12-19：Hang Seng 17 条 provider 官方 factsheet 证据合并记录

- 来源：`docs/evidence/p5-index-provider/hsi-provider-audit-20261218/audit.json` 与独立复核 `verification.json`；对 17 个候选逐一下载官方 `www.hsi.com.hk` en-hk 与 zh-hk factsheet，全部 HTTP 200，en SHA256/bytes 与审计记录一致，逐条确认精确代码、官方英文/中文标题、PDF 页码与发布机构 `Hang Seng Indexes Company Limited` 声明；未绕过 WAF。
- 复核发现 `HSSSHID` 原候选英文名截断（缺少末尾 `Index`），以官方 PDF 标题与正文完整名称 `Hang Seng Shanghai-Shenzhen-Hong Kong Innovative Drug Select 50 Index` 纠正；其余 16 条英文名一致。中文全称取自官方 zh-hk factsheet 标题，写入 canonical `indexFullName`。
- 确定性合并脚本 `scripts/merge-p5-hsi-provider-evidence.mjs` 逐条验证 17 条证据、精确代码/官方名称/发布机构、SHA256 与 URL HTTP 200，仅写入 `indexProvider`、`indexFullName`、`providerEvidence`；不改 `returnType`、`currency`、`methodologyVersion`、`fxHedged` 或其他字段。
- canonical `indexProvider` 从 435/498 提升至 **452/498**（provider unresolved 63→46）；分母保持 498，仅这 17 条变化。使用既有 `scripts/generate-p5-metadata-map.mjs` 更新生成 map（`indexCodes=452`、`returnTypes=127`、`fxHedged=0`）；未改 UI、DB、provider、回测、调度或通知。

## 2026-12-31：fxHedged 官方定义证据合并（000016 / 000010 / 000688）

- 来源：`docs/evidence/p5-index-provider/fxhedged-audit-20261230/audit.json` 与 `raw/` 官方原始字节。
- 三个指数在 canonical 中已有 provider=CSI、currency=人民币、methodologyVersion、returnType=price_return（均为官方证据）；本批仅补充 `fxHedged=false` 及结构化 `fxHedgedEvidence`。
- 逐码证据链：中证官方 `index-basic-info` JSON 明确 `currencyCn=人民币` / `currencyEn=CNY`；官方编制方案 PDF 第 1 页样本空间为沪市/科创板上市证券，第 2 页公式仅以「证券价格×调整股本数（×权重因子）」计算调整市值；对全部页面全文检索「汇率 / 对冲 / 外币 / hedge / currency / CNY / RMB」命中 0；据此审计证明该指数为纯人民币在岸股票价格指数、无外汇敞口或对冲安排。
- 确定性合并通过 `node scripts/generate-p5-metadata-map.mjs --merge-fxhedged` 完成：先校验原始文件 bytes/SHA256、provider/currency 与证据 schema，再写入 canonical。`fxHedged` 从 0/498 提升至 **3/498**；`--check` PASS（`indexCodes=465`、`returnTypes=127`、`fxHedged=3`、`completeSixFields=3`）。
- `399006` 复核仍缺 currency / methodologyVersion / fxHedged（CNI 官方无对应字段与版本标记），保持 MISSING 与 `pending`；未降低六字段分组门。
- 生产链路同步：`official-scan-universe.ts` 仅当生成元数据六字段齐全时标 `verified`；`index-level-source.ts` 新增 000016/000010/000688 官方价格与 H/N 全收益/净收益序列映射（实测 HTTP 200）；P9 UI 对复权净值总收益产品序列统一请求 `total_return` 指数序列（不再用组基准价格口径请求价格指数）。

## 2026-12-31：fxHedged 官方定义证据扩展（000009 / 000021 / 950580）

- 来源：`docs/evidence/p5-index-provider/fxhedged-audit-20261231/audit.json` 与 `raw/` 官方原始字节（basic-info JSON、编制方案 PDF、index-perf / 腾讯 / 东方财富响应）。
- 三个指数在 canonical 中已有 provider=CSI、currency=人民币、methodologyVersion、returnType=price_return；本批仅补充 `fxHedged=false` 及结构化 `fxHedgedEvidence`，且三者均有官方 ETF 池基准映射（000009 上证380、000021 上证180公司治理、950580 上证580）。
- 逐码证据链：中证官方 `index-basic-info` JSON 明确 `currencyCn=人民币` / `currencyEn=CNY`；官方编制方案 PDF 第 1 页样本空间为沪市证券、第 2 页公式仅以「证券价格×调整股本数（×权重因子）」计算调整市值；对全部页面全文检索「汇率 / 对冲 / 外币 / hedge / currency / CNY / RMB」命中 0。
- 确定性合并通过 `node scripts/generate-p5-metadata-map.mjs --merge-fxhedged` 完成（读取 20261230 + 20261231 两个审计文件，逐条校验 bytes/SHA-256 与 schema）；`methodology` SHA-256 允许匹配 canonical 的 `methodology` 或 `methodologyFallback`（950580 为 SSE 官方 PDF 回退）。`fxHedged` 从 3/498 提升至 **6/498**；`--check` PASS（`indexCodes=465`、`returnTypes=127`、`fxHedged=6`、`completeSixFields=3→6`）。
- `399006` 仍缺 currency / methodologyVersion / fxHedged，保持 `pending`；`000015` 官方 PDF 已更新致 SHA-256 与 canonical 不一致，本批未合并。
- P9：`index-level-source.ts` 新增 000009（价格 000009 / 全收益 H00009 / 净收益 N00009）与 000021（价格 000021 / 全收益 H00021，无净收益官方码）官方序列映射，均实测 HTTP 200；`950580` 因东方财富/腾讯无价格序列数据未加入映射，仅进入 verified 分组，P9 指数水平保持 MISSING。
