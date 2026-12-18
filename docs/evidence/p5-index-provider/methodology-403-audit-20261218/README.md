# P5 methodologyVersion 428 缺口审计（C：CSI 403 与 SSE fallback 4）

- 基线：main `9dc19492e568aa09a38e52c963b83d24e6c1aa53`
- 当前 canonical：methodologyVersion **70 / 498**，缺失 **428**。按 canonical 每条记录的 provider 与 primary methodology 状态重新核算：CSI HTTP 403 **270**、CSI 无版本标记 **2**（000001、000300）、CNI 无版本标记 **68**、CNI HTTP 404 **2**、未尝试 **86**（provider unresolved 66 + 已确认第三方 provider 20）。
- 本批只新增独立 evidence，不修改共享 canonical / README / merge 脚本 / 生产代码 / 六字段 gate。

## SSE fallback 4 条全文复核

对 SSE 官方 PDF 重新下载并做**全文**（非仅前 12 页）扫描；4 份 PDF 均 2 页，SHA256 与 canonical `methodologyFallback` 记录完全一致，未出现任何版本标记（`000001`、`950041`、`H00140`、`H11077`），保持 MISSING：

| code | URL | bytes | SHA256 | pages | version hits |
|---|---|---|---|---|---|
| 000001 | `https://www.sse.com.cn/market/sseindex/indexlist/indexdetails/indexmethods/c1/000001_000001hbook_CN.pdf` | 183917 | `8cdbcf94766f651640199be5b2f0b52b1bde55683280b4d0916dc44ee56fa47c` | 2 | 0 |
| 950041 | `https://www.sse.com.cn/market/sseindex/indexlist/indexdetails/indexmethods/c1/950041_950041hbook_CN.pdf` | 210242 | `b5f0164eeedf6b14bf7261bbd4e3e5081e60f842372864bd8559c12e86331c00` | 2 | 0 |
| H00140 | `https://www.sse.com.cn/market/sseindex/indexlist/indexdetails/indexmethods/c1/H00140_H00140meth_CN.pdf` | 280097 | `a0dfd545f7fa4e5f81205a03548c68eed517c2e3c933b3de143ff9f85a83206d` | 2 | 0 |
| H11077 | `https://www.sse.com.cn/market/sseindex/indexlist/indexdetails/indexmethods/c1/H11077_h11077meth_CN.pdf` | 230610 | `3b13ded712c12d1506310c21afbec0f3949feca0f825de14a8b90a73f0bfdba2` | 2 | 0 |

## CSI HTTP 403 270 条

- 现有 canonical 记录均为官方 PDF HTTP 403；本批不绕过 WAF、不切换代理、不使用非官方转载；**270 条保持 MISSING**。
- 未找到可逐码验证的官方替代版本证据。

## 结论

- **新增 methodologyVersion 证据：0**；428 条全部保持 MISSING。缺口分解合计严格为 428，避免把 CNI 70 条总缺口误写成 70 条无版本标记。
- 版本必须来自官方 PDF 正文（URL/SHA256/页码/原文摘录）；未用抓取日期或名称推断。
- `supplementalCandidates` 为空；P5 仍 MISSING/HOLD，`verification` 保持 pending。

## 文件

- `audit.json`：428 缺口分解、4 条 SSE 全文复核、270 CSI 403 处理边界。
- `raw/sse_*.pdf`：4 份官方 PDF 原始字节。
