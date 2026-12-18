# P5 CSI methodologyVersion 官方替代来源审计（C）

- 基线：main `1cbcf914053431017edc1827bd1688626dba570a`
- 当前 canonical：methodologyVersion **70 / 498**，缺失 **428**。
- 本批只新增独立 evidence，不修改共享 canonical / map / 生产代码 / 六字段 gate。

## 270 条 CSI HTTP 403 记录提取

- 自动从 canonical 精确过滤：`indexProvider == 'CSI'`、`methodologyVersion == null` 且 `methodology.error` 含 `HTTP Error 403: Forbidden` → **270 条**（与 PR #291 缺口分类一致）。
- 428 缺口分解（不重复计数）：CSI HTTP 403 **270** + CSI 无版本标记 **2**（000001、000300）+ CNI 无版本标记 **68** + CNI HTTP 404 **2** + 未尝试 **86**（provider 未归属 66 + 已确认第三方 20）= **428**。
- 每条的 canonical 信息、官方替代接口检查结果见 `audit.json` 的 `codes`。

## 官方替代来源检查结果

- **官方 derivative-index API**（`https://www.csindex.com.cn/csindex-home/perf/get-derivative-index?indexCode=<code>`）：
  - 270 / 270 返回 HTTP 200；每条仅含 `indexCode`、`indexNameCn`、`indexNameEn` 字段。
  - 全文/版本标记扫描：**0 条命中**；无任何方法学版本号。
- **官方 basic-info API**（`https://www.csindex.com.cn/csindex-home/indexInfo/index-basic-info/<code>`）：
  - 270 / 270 返回 HTTP 403（WAF）；不绕过 WAF、不切换代理；无可提取版本内容。
- **官方 details-data API**（`https://www.csindex.com.cn/csindex-home/indexInfo/index-details-data?indexCode=<code>&fileLang=2`）：
  - 270 / 270 返回 HTTP 403（WAF）；未取得替代 CDN 编制方案链接；不绕过 WAF、不使用非官方转载。
- **canonical primary methodology PDF**：270 条原状态即 HTTP 403；本批不绕过 WAF，保持 MISSING。

## 000300 官方 PDF 全文复核

- 官方方法学 PDF：`https://oss-ch.csindex.com.cn/static/html/csindex/public/uploads/indices/detail/files/zh_CN/000300_Index_Methodology_cn.pdf`
  - HTTP 200，1,184,619 字节，**16 页全文**（PyMuPDF 提取全部页面，不只前 12 页），SHA256 `de6491e03e5d57ecf1aca104b1412543643a59e387a5343c9bd21ecbbdeba5b6`。
  - 版本标记正则全文命中：**0 条**；无页码、无原文摘录；确认确实无明确版本标记，保持 MISSING。不用发布日期、抓取时间或文件名推断版本。
- 附：官方 factsheet 样本全文扫描（`000300factsheet.pdf`、`N20749factsheet.pdf`，各 2 页）：版本标记命中 0 条。

## 计数与结论

| 项目 | 数量 |
|---|---:|
| 提取的 CSI HTTP 403 记录 | 270 |
| derivative-index HTTP 200 / 版本命中 | 270 / 0 |
| basic-info HTTP 403 | 270 |
| details-data HTTP 403 | 270 |
| 000300 方法学 PDF 全页扫描 | 16 页 / 版本命中 0 |
| 新增 methodologyVersion 证据 | 0 |
| 仍 MISSING（全量） | 428 |

- **新增 methodologyVersion 证据：0**；428 条全部保持 MISSING；`supplementalCandidates: []`。
- 未执行项：未对 270 条 403 主 PDF 做任何 WAF 绕过、代理或非官方转载尝试；未取得官方替代 CDN 版本 PDF 正文；因此不能声称已排除全部官方替代源，只能报告本轮可访问官方接口与 000300 全文未发现明确版本证据。

## 文件

- `audit.json`：270 条逐码过滤清单、官方接口 HTTP/bytes/SHA/字段/版本命中状态、000300 全页复核、`supplementalCandidates: []`。
- `raw/000300_Index_Methodology_cn.pdf`、`raw/000300factsheet.pdf`、`raw/N20749factsheet.pdf`：官方原始 PDF。
