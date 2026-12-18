# P5 returnType 缺口审计：SSE ZSLB 官方标志（C）

- 基线：main `9dc19492e568aa09a38e52c963b83d24e6c1aa53`
- 分母：498 个唯一指数代码
- 本批只新增证据文件，不修改 canonical / README / merge 脚本 / 生产代码 / 六字段分组键。

## 官方原始来源

- URL：`https://query.sse.com.cn/commonSoaQuery.do?sqlId=DB_SZZSLB_ZSLB&isPagination=false`
- HTTP：200；原始响应归档：`raw/sse_zslb_full_20261218.json`
- 字节：1,884,764；SHA256：`6d9ff9d99770aa551ae886308e96c29b9f58d8bb203f8ca2c3cf97a670ec56b6`
- 响应 `pageHelp.data` 560 行，559 个非空唯一 `indexCode`（1 空行异常已记录），`jsonCallBack: null`，`updateTime: 20261211`。

## JSON 字段语义

- `isPriceIndex`：该行 `indexCode` 是否为所在指数族的价格指数（1/0）。
- `isTotalReturnIndex`：该指数族是否存在全收益变体；变体代码是 `tIndexCode`，不是本行代码。
- `isNetLncomeIndex`（SSE 原文拼写）：该族是否存在净收益变体；变体代码是 `nIndexCode`。
- 因此不能把基指数行按 `isTotalReturnIndex=1` 直接标为 total_return；只有 canonical 代码本身等于 `tIndexCode`/`nIndexCode` 时才是相应收益类型。

## 与 498 canonical 的逐码对应

- 与 498 码精确匹配（`indexCode` 一致且 `indexFullName` 完全一致）：**54 个**。
- 54/54 的 `isPriceIndex == 1`；54/54 当前 canonical `returnType` 为 null。
- 候选：`price_return` 54；`total_return` 0；`net_total_return` 0（无 canonical 码出现在 `tIndexCode`/`nIndexCode` 中）。
- 逐码证据见 `audit.json → candidates.perCode`（含 `rawFields`、`excerpt`、`evidenceRef`）。
- 仍缺失 438：CSI 不在 SSE ZSLB 288、CNI 无 return-type 字段 70、provider unresolved 66、境外第三方无显式标志 14。
- 不得从名称/后缀/前缀推断；不得因为存在 total/net 变体就把基指数当成 total/net。

## 结论

本审计为 54 个指数提供逐码官方布尔标志 + 原始响应 SHA 的 `price_return` 候选；是否写入 canonical 需由后续确定性合并脚本/评审决定。其余 438 保持 MISSING。P5 仍 MISSING/HOLD。
