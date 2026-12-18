# P5 fund metadata 审计（C）

- 基线：main `0cab808e4d88ec9d44caa9a51c583a9811126a0c`
- 本批只新增审计文件，不修改共享证据、生产代码或六字段分组键。

## 全池字段提取（1719 只 ETF）

- 分母/核对：1719 / 1719；官方产品资料概要下载并解析 1718 份；158067 无概要文件保持缺失；解析错误 0。
- `strategyType`：173 有值 / 1546 缺失（passive 140、enhanced 33）。
- `replicationMethod`：1375 有值 / 344 缺失（full 1301、sampling 74）。
- 两字段同时取得：124 只；文档冲突：0。
- 规则：只取正式文件明示表述（如“本基金被动型/增强型”“完全复制/抽样复制”），不从基金名称/同类经验推断；缺失保持 null。

## 正式文件抽样审计（13 只 ETF）

- `docs/evidence/p5-fund-documents/coverage.json` 的字段结果：
  - indexProvider 13、indexCode 1、indexMethodologyVersion 0、returnType 4、currency 3、fxHedged 3、strategyType 13、replicationMethod 13（抽样级，不等同全池）。
- **字段映射边界**：
  - 六字段分组键：`indexProvider / indexCode / indexMethodologyVersion / returnType / currency / fxHedged`。
  - `strategyType`、`replicationMethod` 只是产品属性，不参与六字段分组。
  - 基金文件中的 fund-level currency / fxHedged 描述（如 QDII 汇率调整、无对冲表述）不能直接替代指数级 currency / fxHedged 布尔字段；仅作来源线索，不写入 canonical 六字段。
  - 13 只抽样不能外推为 1719 只全池覆盖。

## 文件

- `audit.json`：全池与抽样计数、字段映射边界、缺失口径。
- 原始证据：`docs/evidence/p5-fund-documents/coverage.json`、`docs/evidence/p5-fund-documents/field-extraction/field_extraction.json`。
