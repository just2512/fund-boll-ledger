# P5 unresolved provider 66 条逐码审计

- 基线：main `eb9718b955750f0940d1b8cb54369e20c2ddc998`
- 当前 canonical：indexProvider **432 / 498**，MISSING **66**。
- 本批只新增独立 evidence，不修改 canonical、generated map、生产代码、UI、DB 或分组 gate。

## 方法

- 从 `docs/evidence/p5-index-provider/field-completion/coverage_completion.json` 精确提取 `indexProvider == null` 的 66 条记录（全部 `indexFullName` 也无值）。
- 逐码请求 CSI 官方 `index-basic-info/<code>` API 与 CNI 官方 `selectIndexByCode?codeValue=<code>` API；同时检查官方 SSE 基金列表中的基准名称（仅作为官方基金基准资料参考，不单独证明 provider）。
- 仅接受官方发布机构目录/页面中的精确代码匹配；不使用代码前缀、后缀、名称相似、基金发行人、行情软件标签推断 provider。复合代码、跨市场带点代码、非标准字母代码分别标记。
- 无法确认的记录保持 MISSING；所有请求记录 URL、HTTP、bytes、SHA256 与结果。

## 结果统计

| 项目 | 数量 |
|---|---:|
| 待审计 unresolved provider | 66 |
| 代码形态：标准数字 / 复合 / 带点跨市场 / 字母非标准 | 10 / 2 / 4 / 50 |
| CSI 官方 API 精确代码命中候选 | 3（930915、930975、931455） |
| CNI 官方 API 精确代码命中候选 | 0 |
| 仍 MISSING | 63 |
| 官方 SSE 基金列表含基准名称参考 | 39 |

## 新增官方候选证据（3 条，仅候选）

官方 `csindex.com.cn` `index-basic-info` API 对以下代码返回精确 `indexCode` 与官方中英文全称；但 canonical 当前 `indexFullName` 为 null，无法进行“代码 + 全称”双向精确相等校验，因此只记录为 `CANDIDATE_PROVIDER_CSI`，不写入 canonical：

- `930915`：官方中文名/英文名见 `audit.json` 与 `raw/csi_basic_info_930915.json`，HTTP 200，bytes 860，SHA256 `727c30c8d3c2a0d56292fd11ae983dad0c3bd2a6a39c9d794a3073098f57c8a6`。
- `930975`：HTTP 200，bytes 840，SHA256 `b3c678679dee34727431195c52f0318106f6bfa7b96b71d07c75659694c74ecf`。
- `931455`：HTTP 200，bytes 845，SHA256 `9883dabc593241ad0323fa37b3906921bc22224565275b899fb65fd13aa61009`。

## 缺失边界与官方入口探测

- CSI 官方 API：66 条全部请求，62 条未返回有效索引数据（HTTP 200 但 `data` 为空），1 条复合代码返回 HTTP 404；仅上述 3 条命中。
- CNI 官方 API：66 条全部请求，均返回空 `data`。
- Hang Seng 官方站点（`www.hsi.com.hk` 指数列表/样本页面）：HTTP 403；未绕过，无法逐码确认 HS* 机构身份。
- MSCI 官方页面（`www.msci.com/indexes/index/746059`、`750108`）：HTTP 200 返回 Challenge Validation 页面，非索引内容；未绕过。
- ChinaBond 官方站点首页与单指数查询页：HTTP 200，但页面/静态资源未提供 CBA*/CBC* 精确代码匹配；不将平台首页当作代码级证据。
- SSE 官方基金列表提供 39 条基准名称参考，但名称/基金发行人不足以单独确认 provider；因此不转化为 provider 结论。
- 63 条保持 MISSING；未从代码前缀（HS*/SP*/CBA* 等）、后缀（.MI/.HK/.HI）或名称相似推断。

## 文件

- `audit.json`：66 条逐码 API 状态、URL/HTTP/bytes/SHA256、官方名称、代码形态、基准参考、判定依据、3 条候选。
- `raw/csi_basic_info_930915.json`、`raw/csi_basic_info_930975.json`、`raw/csi_basic_info_931455.json`：官方 API 响应原文。
- `raw/hsi_sample_hsbio.bin`、`raw/msci_746059.bin`、`raw/chinabond_single_query.bin`：官方入口受阻/无代码证据的响应样本。
