# P5 工作线 B2：上交所官方方法学 PDF 回退取证

状态：已完成本地真实运行（2026-12-13）。候选 23 个码，19 个从官方 PDF 正文取到版本号，4 个无版本标记，0 个 403/429。

## 结果（真实运行）

| 项目 | 数值 |
|---|---|
| SSE 官方目录 | HTTP 200，560 行，其中 1 行 indexCode 为空（跳过并记录），559 个可用代码 |
| 候选码（CSI 归属且缺 methodologyVersion，且有 SSE methodologyName） | 23 |
| version_found | 19（V1.0×9、V1.1×7、V1.2×3，均第 1 页） |
| no_version_marker | 4 |
| HTTP 403 / 429 | 0 |
| 其他错误 | 0 |
| PDF 域名 | 23/23 为 www.sse.com.cn |
| 成功条目的 URL / SHA256 / 页码 / 摘录 | 19/19 齐全 |

空 indexCode 行（1 条，名称字段亦为空）无法映射到 498 个码，脚本跳过并写入 `catalogue_blank_rows`，重复代码仍会直接报错。版本号均来自 PDF 正文（如「版本号V1.2」），不是抓取日期。

## 目的

PR #224 的 indexMethodologyVersion 当前为 51/498。CSI PDF 站对连续请求返回 HTTP 403 后已停止抓取。上交所 DB_SZZSLB_ZSLB 官方批量目录提供 methodologyName（官方编制方案 PDF 相对路径）；本批次只用它补查已由 CSI 官方目录归属、且仍缺 indexMethodologyVersion 的指数代码。

## 边界

- 先请求一次 SSE 官方批量目录，至少 100 条且代码唯一；不按代码逐条请求目录。
- PDF 只请求 www.sse.com.cn 官方域名，逐个下载、解析、立即删除临时 PDF。
- 每次 PDF 请求间隔 1.5 秒，最多扫描 12 页提取明确版本号或年月。
- 发出 PDF 请求前先确认 PyMuPDF 可导入；缺依赖立即退出，不能先下载再报告 blocked。
- HTTP 403 / 429 时立即停止后续 PDF 请求并记录失败；不切换代理、不绕过 WAF、不继续刷站。
- 只输出独立 sse_methodology_fallback.json，不修改 canonical coverage_completion.json，不触碰 src、types.ts、分组门或 verification。
- 无 PDF、无版本标记、访问失败均保留 MISSING / UNKNOWN；不得使用抓取日期代替版本。

## 本地执行

先运行 3 只 smoke：

    $env:PYTHONDONTWRITEBYTECODE = "1"
    python -B docs/evidence/p5-index-provider/sse-methodology-fallback/probe_sse_methodology_fallback.py --limit 3

核对输出 URL、PDF SHA、页码、版本与原文摘录。通过后再对候选集执行全量。脚本会每 10 只写一次增量结果；中断后先读取现有结果，不要覆盖或删除已有证据。

## 验收

- 固定 498 个指数码分母，不能改变。
- 每个成功字段必须保留 SSE PDF URL、SHA256、页码、版本值和原文摘录。
- 全量报告候选数、成功数、无版本、403/429、其他错误与未尝试数。
- 不得宣称 P5 PASS；生产数据接入和六字段门槛未完成前，阶段保持 MISSING。
