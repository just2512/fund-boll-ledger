# P5 returnType：SSE ZSLB 逐码证据并入 canonical

- 审计基线：main `9dc19492e568aa09a38e52c963b83d24e6c1aa53`
- 原始审计：`audit.json`，记录合并前 498 个代码、6 个显式 returnType、492 个缺口的快照。
- 官方原始响应：`raw/sse_zslb_full_20261218.json`；HTTP 200，1,884,764 bytes，SHA256 `6d9ff9d99770aa551ae886308e96c29b9f58d8bb203f8ca2c3cf97a670ec56b6`。
- 本 PR 的确定性合并工具：`scripts/merge-p5-sse-returntype-evidence.mjs`。

## 本次变更

54 个 canonical 代码同时满足：
1. SSE 官方 ZSLB 原始行的 `indexCode` 与 canonical code 精确相等；
2. `indexFullName` 与 canonical `indexFullName` 完全一致；
3. 官方 `isPriceIndex == 1`；
4. 合并前 canonical `returnType == null`；
5. 逐码保留官方 URL、原始响应 SHA256、证据摘录与审计路径。

因此这 54 条写入 `returnType=price_return` 和结构化 `returnTypeEvidence`。不根据名称、后缀、前缀或是否存在全收益变体推断。

## 字段语义保护

- `isPriceIndex` 是该行代码本身的价格指数标志。
- `isTotalReturnIndex` / `isNetLncomeIndex` 只表示该指数族存在对应变体；变体代码分别是 `tIndexCode` / `nIndexCode`。
- 本次没有将基指数误标为 total_return 或 net_total_return；没有 canonical code 命中官方变体代码。
- 原始审计中的 438 条其他缺口保持 null/MISSING；没有补造 provider、methodologyVersion、currency 或 fxHedged。

## 可复现验收

```bash
node scripts/merge-p5-sse-returntype-evidence.mjs --check
node scripts/generate-p5-metadata-map.mjs --check
```

预期 canonical 显式 returnType 从 6 增至 60（54 条新增），498 分母不变。运行时生成器只会输出满足既有显式证据门槛的字段；verification 和六字段分组门禁不在本次变更范围内。
