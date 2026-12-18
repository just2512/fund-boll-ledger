# P5 剩余 unresolved provider 官方来源核验（A）

- 基线：main `9dc19492e568aa09a38e52c963b83d24e6c1aa53`
- 当前 canonical：provider_resolved **432 / 498**，provider_unresolved **66**（其中 3 条 ChinaBond 明确 deferred：CBA08201、CBA21801、CBC00702）。
- 本批只新增 provider audit 证据，不改 canonical / README / merge 脚本 / 生产代码；不重复核验已确认的 20 条第三方记录。

## 官方来源核验记录

- **中证官方指数浏览器目录** `raw/csi_catalog_live.json`（2,346,598 字节，SHA256 `cedcb480…`，3,048 行）：对 66 条 unresolved 做精确 `indexCode` 匹配，**命中 0**；未从目录缺失/近似推断 provider。
- **中证 index-feature 探针**：`930915/930975/931455` 的响应返回的是相邻/不同 `indexCode`（930914/930965/931454），与请求码不一致，**拒绝使用**。
- **恒生页面**：`raw/hsi_home.html` 等 3 份均为同一 3,755 字节 HTML 壳/挑战内容，无逐码 provider 证据，未使用。
- **MSCI 746059 页面**：`raw/msci_746059.html`（1,829 字节）非逐码官方证据，未使用。
- **S&P DJI 目录**：`raw/spdji_index_directory.pdf`（479 字节）为 Access Denied 页面，未使用。
- **SGE / SGX 官网首页**：仅作来源探针留痕，非逐码 provider 证据，未使用。

## 66 条 unresolved 的代码形态分组（不据此写 provider）

| 代码形态 | 数量 | 说明 |
|---|---|---|
| `HS*` 形态 | 26 | 恒生相关形态；本次官方页面未取得逐码证据，全部保持 MISSING |
| `SP*` 形态 | 8 | S&P 相关形态；官方目录 Access Denied，全部 MISSING |
| ChinaBond 形态（CBA/CBC） | 5 | 含 3 条明确 deferred（CBA08201/CBA21801/CBC00702），全部 MISSING |
| 6 位数字 | 10 | CSI 目录中无精确匹配；保持 MISSING |
| 其它字母/数字 | 13 | 无逐码官方来源；保持 MISSING |
| 复合/异常代码 | 4 | 000903/399903、931024(港元)/931028(人民币)、746059.MI、750108.MI；不拆猜、保持 MISSING |

- **新增 provider 值：0**；`supplementalCandidates` 为空。
- 规则：只有逐码官方发布机构来源（URL/HTTP/原始字节/SHA/摘录）才可写 provider；不按代码前缀推断；不绕过 WAF/登录。

## 文件

- `audit.json`：66 码逐条状态、形态分组、raw API/页面探针结果与 SHA、仍 MISSING 原因、补充候选（空）。
- `raw/`：本轮抓取的官方响应/页面原始字节。
