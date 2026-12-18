# P5 国内债券、商品及其他指数 Provider 审计

- 基线：main `b177afe476965ef0db0f6962d3d9aefdc36432a4`
- 本批只新增独立 evidence，不修改 canonical、generated map、生产代码、UI、DB。

## 范围

仅审计 15 个代码：
`000201`、`399300`、`399903`、`399905`、`721638`、`000903/399903`、`931024（港元）/931028（人民币）`、`CBA08201`、`CBA08303`、`CBA11901`、`CBA21801`、`CBC00702`、`DCESMFI`、`AU9999`、`SHAU`。

## 官方检查与结果

- **CSI / CNI 官方 API**：逐代码（含复合代码拆分组件）查询：
  - `000903/399903`：组件 `000903` 由官方 `csindex.com.cn/index-basic-info` 返回精确 `indexCode` 与官方全称（HTTP 200，SHA256 `9258f89e41c111aaf9929b3fe635528a8c9f06ecf2c92012adb81ee5f3915304`）；组件 `399903` 无官方 API 命中。复合代码本身不是单一官方代码，**保留 MISSING（部分组件证据）**。
  - `931024（港元）/931028（人民币）`：两个组件 `931024`、`931028` 均由官方 CSI API 返回精确代码与官方全称（SHA256 `bccfc1836251cb0744e81d4f5991e7708527658e7601f57f90d1f6134e45dbf9`、`1a31e82aa05d126c4ba42790df0ce03f1b4e4eff4273e98c83260e6ebac0b89f`）。复合代码本身不是官方单代码，标准待裁定，**保留 MISSING**。
  - 其余 `000201`、`399300`、`399903`、`399905`、`721638` 无 CSI/CNI 精确命中。
- **中债指数官方站点**：`https://indices.chinabond.com.cn/cbweb-mn/indices/queryTree?locale=zh_CN` HTTP 200，返回 519 个树节点（名称/id）；页面不提供 CBA/CBC 代码列或逐代码匹配，不能把机构首页/名称相似当作代码证据。`CBA08201`、`CBA08303`、`CBA11901`、`CBA21801`、`CBC00702` 全部保持 MISSING。
- **上海黄金交易所**：`https://www.sge.com.cn/` HTTP 200，但页面不包含 `AU9999`/`SHAU` 精确代码映射；`AU9999`、`SHAU` 保持 MISSING，不做前缀推断。
- **大连商品交易所**：`http://www.dce.com.cn/` HTTP 412、`https://www.dce.com.cn/` TLS 超时；`DCESMFI` 保持 MISSING。
- SSE 官方基金列表提供 5 条基准名称参考，但不足以单独确认 provider。
- 不把同一机构首页或代码前缀作为逐代码证据；不修改 canonical。

## 统计

| 项目 | 数量 |
|---|---:|
| 指定代码 | 15 |
| 复合代码 | 2 |
| 官方组件 API 精确命中 | 3 个组件（000903、931024、931028） |
| 直接可确认 provider 的完整单代码候选 | 0 |
| 保持 MISSING | 15 |

- 官方组件响应已作为新增审计证据提交 PR 审核；复合代码在 canonical 中仍保持 MISSING，不自动写入。
- `supplementalCandidates` 为空（没有可直接写入 canonical 的完整单代码候选）；组件级官方响应保留在 `officialApiChecks` 与 `raw/`；未改 canonical。

## 文件

- `audit.json`：15 条逐码 API 检查、复合组件证据、ChinaBond/SGE/DCE 官方探测、MISSING 原因。
- `raw/api_probe.json`：CSI/CNI API 逐码响应元数据。
- `raw/csi_basic_info_000903.json`、`raw/csi_basic_info_931024.json`、`raw/csi_basic_info_931028.json`：官方组件响应原文。
- `raw/chinabond_queryTree.json`：中债官方树节点响应原文。
