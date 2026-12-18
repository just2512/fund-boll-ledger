# P5 CNI currency 缺口审计（A）

- 基线：main `9dc19492e568aa09a38e52c963b83d24e6c1aa53`
- 当前 canonical：currency **342 / 498**（全部来自 CSI 导出目录“指数币种”列）；CNI 70 条 currency 为 null。
- 本批只新增独立 evidence，不修改共享 canonical / README / merge 脚本 / 生产代码 / 六字段 gate。

## 官方来源核验

- **CNI 官方全量指数列表**（`docs/evidence/p5-index-provider/raw/cnindex_indexList_all_1483.json`，1483 行，SHA256 见 audit.json）：字段无 `currency/币种`，无逐码币种证据。
- **CNI 单指数元数据接口样本**（`cnindex_selectIndexByCode_980017.json`）：字段为 indexcode/indextype/indexsource/indexname/indexename/indexfullename/indexfullcname/jr/realtimemarket/showdetail/dataSource/onlineIndexList，无 currency 字段。
- **CNI 官方方法学 PDF 样本**（`raw/cnindex_gz_399006.pdf`，`https://www.cnindex.com.cn/docs/gz_399006.pdf`，HTTP 200，262,643 字节，9 页，SHA256 见 audit.json）：全文扫描未出现“币种/货币/人民币/计价/currency/CNY/RMB”等明确币种表述。

## 结论

- **新增官方 currency 证据：0**；70 条 CNI currency **全部保持 MISSING**。
- 不从不指数名称、交易市场、ETF 计价币种或代码后缀推断；不将样本结论外推为臆造值。
- 未对 70 条逐只下载方法学 PDF；官方列表/单指数元数据 schema 无 currency 字段，样本 PDF 无币种表述。若后续发现官方逐码币种字段，再补证。

## 文件

- `audit.json`：70 条 CNI 缺口清单、官方源/原始字节 SHA、缺失边界、补充候选（空）。
- `raw/cnindex_gz_399006.pdf`：官方样本 PDF 原始字节。
