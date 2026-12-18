# P5 methodologyVersion 428 缺口审计（B）

- 基线：main `9dc19492e568aa09a38e52c963b83d24e6c1aa53`
- 分母：498；当前 canonical：methodologyVersion **70 / 498** 有官方逐码证据，**428** 缺失。
- 本批只新增 audit 证据，不修改 canonical / README / merge 脚本 / 生产代码 / 六字段 gate。

## 缺口分解（428）

- CSI 官方 PDF HTTP 403（WAF/禁止）：**270**
- CNI 官方 PDF 前 12 页无版本标记：**70**
- CNI 官方 PDF HTTP 404：**2**
- 无 methodology 尝试记录：**86**（66 个 provider-unresolved + 20 个 third-party provider-resolved 但未做 methodology 尝试）
- SSE 官方 PDF 回退：23 个候选，19 个取得明确版本号、4 个无版本标记（`000001`、`950041`、`H00140`、`H11077`）；SSE ZSLB 的 `methodologyName` 覆盖 54 个 canonical 码（54/54 有路径），其中 50 个已有版本，4 个无版本标记，无新增候选。

## 规则与边界

- 版本号必须来自官方 PDF 正文（URL/SHA256/页码/原文摘录），不得用抓取日期、名称或推断；不绕过 WAF/403、不切换代理。
- 现有 `sse-methodology-fallback` 与 Evidence 分支（#224/#225）已合并入 main；本审计未重新抓取 270 个 CSI 403 或 70 个 CNI 无标记 PDF。
- **新增官方版本值：0**；剩余 428 全部保持 MISSING/UNKNOWN。`supplementalCandidates` 为空。
- P5 仍 MISSING / HOLD；`verification` 保持 pending。

## 文件

- `audit.json`：缺口计数、SSE ZSLB overlap 状态、来源清单、未执行项。
