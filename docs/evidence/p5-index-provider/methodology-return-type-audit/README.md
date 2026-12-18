# P5 methodology / returnType 证据缺口审计（B）

- 基线：main `0cab808e4d88ec9d44caa9a51c583a9811126a0c`
- 最新 canonical 参考：`audit/p5-thirdparty-index-provider-20261213` @ `d4ca47d`（#226 在 main 上重放后的 `coverage_completion.json`）
- 分母：498 个唯一指数代码
- 本批只新增审计文件，不修改共享 canonical / README / merge 脚本 / 生产代码。

## 结论

- **methodologyVersion：70 / 498 有官方证据，428 保持 MISSING。**
  - 失败/缺失分解：CSI PDF `HTTP 403`（WAF/禁止）270；CNI PDF 前 12 页无版本标记 70；CNI PDF `HTTP 404` 2；86 个 provider 未归属码未进入尝试。
  - SSE 官方 PDF 回退：23 个候选，19 个取得明确版本号，4 个正文无版本标记（其中 17 条解决 CSI 403、2 条解决非 ASCII URL 抓取失败）。
  - 规则：版本号必须来自官方 PDF 正文，带 URL/SHA256/页码/原文摘录；不得用抓取日期代替；不绕过 WAF、不切换代理；无官方来源保持 null。
- **returnType：显式官方证据 6 / 498，492 保持 MISSING。**
  - #226 已撤销旧 main 的 412 条“官方指数全称未含全收益/净收益 ⇒ price_return”启发式推断；该推断不满足“显式来源”规则。
  - 显式 6 条：NDX、SPX、DJIA、CSPSADRP、TPX（price_return）；IBOVESPA（total_return），均带官方 URL、标记和原文摘录。
  - 对 498 个指数全称检查：含“全收益”或“净收益”标记的为 0；现有 CSI basic-info / CNI list 原始响应无显式 returnType 字段。未新增推断值。

## 缺口边界

- 不新增指数字段、不改变六字段分组键、不改生产映射。
- 本次未对 270 个 CSI 403 做绕过重试；未对 70 个 CNI 无版本 PDF 用名称/日期补版本；未对 492 个无显式 returnType 的代码按名称/前缀/代码后缀推断。
- 新发现官方显式来源时才可补证；否则保持 MISSING。

## 文件

- `audit.json`：498 码缺口计数、methodology 失败分解、returnType 缺失按 provider 分布、显式 6 条证据清单、补充候选（空）。
- 参考证据：`docs/evidence/p5-index-provider/field-completion/coverage_completion.json`、`docs/evidence/p5-index-provider/sse-methodology-fallback/`、`docs/evidence/p5-index-provider/raw/`。
