# P5 未解决 provider 与境外第三方 currency 缺口审计（B）

- 基线：main `9dc19492e568aa09a38e52c963b83d24e6c1aa53`
- 当前 canonical：provider_resolved 432/498，unresolved **66**；currency 342/498（CSI only，缺失 156 = CNI 70 + provider unresolved 66 + 境外第三方 20）。
- 本批只新增独立 evidence，不修改共享 canonical / README / merge 脚本 / 生产代码 / 六字段 gate。

## 核验结果

- **provider unresolved 66**：沿用 `audit/p5-provider-remaining-20261218` @ `5ea6f10` 的逐码审计；中证官方目录精确匹配 0，CSI index-feature 返回相邻/不同代码已拒绝，恒生/MSCI/S&P 官方页面为挑战/拒绝/非逐码内容；**本轮新增 provider 值 0**，66 条保持 MISSING。
- **3 条 ChinaBond**（CBA08201、CBA21801、CBC00702）：延续既有 MISSING，无新的官方逐码证据。
- **20 条已核验境外第三方 provider**：不重复核验；其 currency 仍为 null。`publisher_official_source_verification.json` 仅包含 provider/returnType 证据，无 currency 证据。
- **境外第三方 currency**：20 条已确认 provider 的境外第三方代码均无官方逐币种证据；provider 未确认的 66 条按规则不得写 currency。**新增 currency 值 0**。
- 不把相邻/相似代码或名称相似视为同一指数；不从名称/后缀/市场推断。

## 结论

- 66 个 unresolved provider 与 20 个境外第三方 currency 全部保持 **MISSING**；`supplementalCandidates` 为空。
- P5 六字段 gate / verification 未变；未改生产代码。

## 文件

- `audit.json`：66 条 unresolved 与 20 条境外第三方清单、officialChecks、缺失边界、未执行项。
