# P5 Hang Seng 官方来源审计

- 基线：main `b177afe476965ef0db0f6962d3d9aefdc36432a4`
- 本批只新增独立 evidence，不修改 canonical、generated map、生产代码、UI、DB。

## 方法

- 仅审计用户指定 26 个 Hang Seng 相关代码。
- 仅使用 Hang Seng 官方站点 `www.hsi.com.hk` 的公开 factsheet 入口；不绕过 HTTP 403，不按 `HS` 前缀推断。
- 对 HTTP 200 的官方 PDF 使用 PyMuPDF 全文提取全部页面，逐字搜索精确 `indexCode`（大小写不敏感，但要求代码字符串完整出现），并记录官方名称、URL、HTTP、bytes、SHA256、页数、命中上下文和页码。
- 无精确代码证据或请求失败的记录保持 MISSING；带点跨市场后缀代码必须在文档正文中出现完整后缀才算匹配，不以基础代码代替。

## 覆盖统计

| 项目 | 数量 |
|---|---:|
| 指定审计代码 | 26 |
| HTTP 200 官方 factsheet 并完成全文扫描 | 19 |
| 正文出现精确代码的候选 | 17 |
| HTTP 403（未绕过） | 5 |
| HTTP 404 | 2 |
| 200 但正文无完整后缀代码（HSISC.HK、HSSCAM.HI） | 2 |
| 保持 MISSING | 9 |

## 新增官方候选证据（17 条）

以下代码的官方 Hang Seng factsheet PDF 正文包含精确代码及官方指数名称（官方名称与逐条 SHA256/页码/原文见 `audit.json`）：

`HSCAUPG`、`HSCGSI`、`HSCSOE`、`HSCSSE`、`HSHCI`、`HSHYLV`、`HSIDI`、`HSIII`、`HSISC`、`HSSC50`、`HSSCAM`、`HSSCHI`、`HSSCHKY`、`HSSCITI`、`HSSCNE`、`HSSCT`、`HSSSHID`

- 证据类型：`CANDIDATE_PROVIDER_HSI`，候选机构为 `Hang Seng Indexes Company Limited`。
- 依据：官方 factsheet 正文标题/描述中精确出现代码（如 `("HSCAUPG")`）及官方指数名称，并包含官方 vendor code；每条保留 URL、HTTP 200、bytes、SHA256、页数与命中摘录。
- 上述均为候选证据，未写入 canonical。

## 保持 MISSING（9 条）

- HTTP 403：`HSBIO`、`HSMCHYI`、`HSSCID`、`HSSCPB`、`HSSCSOY`（未绕过）
- HTTP 404：`HSFML25`、`HSHKBIO`
- 带点后缀无正文精确代码：`HSISC.HK`、`HSSCAM.HI`（仅获取到基础代码 factsheet，正文未出现完整后缀，不按后缀推断）

## 文件

- `audit.json`：26 条逐码官方 PDF 检查、17 条候选、MISSING 原因、`pdf_scan` 证据元数据。
- `pdf_scan.json`：19 份 HTTP 200 官方 PDF 的全文扫描摘要（页数、SHA256、命中摘录）。
