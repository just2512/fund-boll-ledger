# P5 ReturnType 官方全称与字段复核（B）

- 基线：main `6ca8247232ee6b0eac8e803c988b89429d11ec2d`
- 当前 canonical：returnType **60 / 498**，缺失 **438**。
- 本批只新增独立 evidence，不修改 canonical、generated map、生产代码、UI、DB 或分组 gate。

## 方法与官方来源

- 从 canonical 精确提取 `returnType == null` 的 438 条记录，按 provider：CSI 288、CNI 70、provider 未归属 66、第三方 14。
- 与已有 60 条 returnType 证据严格去重（60 条 = SSE ZSLB 54 条 + 第三方官方明确标识 6 条）。
- 官方来源：
  - CNI 官方指数主档 xls：`docs/evidence/p5-index-provider/raw/cnindex_index_master_list_20261204.xls`，SHA256 `5c967ee147a0e4e95e1d938f5d0e416c4ebb2f79d9b2b1e1267b1398256001bc`，含官方字段“价格收益”。
  - CSI 官方全指数导出：`docs/evidence/p5-index-provider/raw/csindex_exportExcel_indexAll_CH.xlsx`（SHA256 `7d08a1a2ed4b0b28426de63cb99b5194eea62b8f7d22a40cb74e7fb52ab6dd57`）与 `csindex_exportExcel_indexAll_EN.xlsx`（SHA256 `32891085d875f5471fc84d8e920d3d5afd546eed980f6c9ba5aa606463bcc7fd`）。
  - SSE 官方 ZSLB 全量响应：`docs/evidence/p5-index-provider/returntype-gap-audit-20261218/raw/sse_zslb_full_20261218.json`，560 行，SHA256 `6d9ff9d99770aa551ae886308e96c29b9f58d8bb203f8ca2c3cf97a670ec56b6`。
  - 第三方发布机构官方页面/文件（逐码 URL 记录在 `audit.json` 的 `evidence` 字段）。
- 只接受官方明确字段或官方明确的收益类型标识；不因名称没有“全收益”推断 `price_return`，不使用代码后缀、ETF 名称、历史启发式或非官方转载。

## 逐 provider 复核结果

| provider | 缺失数 | 复核结果 |
|---|---:|---|
| CNI | 70 | 70 条全部匹配官方主档；**68 条官方字段“价格收益”给出候选**：67 条“价格指数”→ `price_return`，1 条“收益指数”（399102）→ `total_return` 候选；2 条“债券指数”（921128、921130）未给出收益类型标识，保持 MISSING |
| CSI | 288 | 官方中英文导出字段无 returnType 字段；287 条在英文目录、全部 288 条在中文目录有官方全称，均无明确 price/total/net 标识；SSE ZSLB 无匹配代码；`price_return` 不因缺少“全收益”推断；288 条保持 MISSING |
| provider unresolved | 66 | canonical 无官方 provider/全称身份；无明确官方 returnType 证据；66 条保持 MISSING |
| 第三方（MSCI 4、恒生 3、Nasdaq 2、S&P 1、FTSE 1、STOXX 1、Euronext 1、Nikkei 1） | 14 | 官方发布机构页面/文件已核验（8 个 HTTP 200、4 个 HTTP 403、2 个超时），官方名称/页面无明确 price/total/net 返回类型标识；N225 页面仅链接独立的 Total Return 变体，不构成基准指数本身证据；14 条保持 MISSING |

## 计数与候选

| 项目 | 数量 |
|---|---:|
| 缺失 returnType 待复核 | 438 |
| 新增可核验候选 | 68 |
| 其中 price_return 候选 | 67 |
| 其中 total_return 候选 | 1（399102，官方字段值“收益指数”） |
| 其中 net_total_return 候选 | 0 |
| 无可接受明确证据 / MISSING | 370 |
| canonical 仍为 MISSING（未合并候选） | 438 |

- 候选严格来自 CNI 官方“价格收益”字段原文，逐条保留官方代码、官方全称、英文名称、字段值与主档 SHA256。
- 399102 的官方字段值为“收益指数”而非“净收益指数”；作为 `total_return` 候选提交审核，未写入 canonical，不将其直接视为已批准值。
- 新增候选尝试仅为证据，canonical 仍 **60 / 498**。

## 文件

- `audit.json`：438 条逐码复核状态、官方字段/来源 SHA256、68 条候选、MISSING 原因分布。
