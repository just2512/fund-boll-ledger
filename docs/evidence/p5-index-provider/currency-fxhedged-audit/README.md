# P5 currency / fxHedged 证据审计（C）

- 基线：main `0cab808e4d88ec9d44caa9a51c583a9811126a0c`
- 最新 canonical 参考：`audit/p5-thirdparty-index-provider-20261213` @ `d4ca47d`
- 分母：498 个唯一指数代码
- 本批只新增审计文件，不修改共享 canonical / README / merge 脚本 / 生产代码。

## 结论

- **currency：342 / 498 有官方证据，156 保持 MISSING。**
  - 342 条全部来自中证官方导出目录的“指数币种”列（`csindex exportExcel 指数币种 column`）。
  - 156 条缺失：CNI 70 条（官方全量列表无币种字段）、provider 未归属 66 条、第三方 provider 20 条（现有证据无官方币种字段）。
  - 不从 ETF 交易币种、指数名称或代码后缀推断；CNI/第三方缺失保持 null/MISSING。
- **fxHedged：0 / 498，全部保持 MISSING。**
  - 现有中证/国证官方批量响应没有“是否汇率对冲”的显式布尔字段及语义定义。
  - 不从 CNH / LN / NY / USD 等名称标志推断 true/false；官方基本信息的 `currencyCn/En` 只说明币种，不等于对冲标记。
  - 若未来获得官方显式布尔字段/定义，再补证；本次不新增值。

## 来源检查

- 中证原始基本信息字段示例：`indexFullNameCn/En`、`currencyCn/En`、`indexType` 等，无 returnType/fxHedged 布尔字段。
- 国证全量列表字段：`indexcode/indexname/indexfullcname/indexfullename/...`，无 currency / hedge 字段。
- 现有 `coverage_completion.json` 的 `currencyEvidence` / `fxHedgedEvidence` 与上述边界一致。

## 文件

- `audit.json`：currency/fxHedged 计数、缺失按 provider 分布、来源边界、补充候选（空）。
