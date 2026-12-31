# 股票官方状态字段证据（Batch34 Worker B，2026-12-31）

本目录是 `src/stock-screener/official-stock-universe*.ts` 官方状态字段的真实来源验证证据。
核心改动：**深交所 ST 不再按证券简称前缀推断**，改用深交所风险警示板官方报表
`CATALOGID=fxjsb`（tab1 风险警示股票 / tab2 退市整理股票）的代码成员资格；上交所停牌
接入官方停复牌接口 `GW_PL_JYTS_TFPXX` 当日列表；其余无法核实的字段保留 `UNKNOWN`。

- 抓取方式：真实 HTTPS 请求（curl `-4`，IPv4），请求头 `Referer` 与官网页面一致。
- 抓取日期：2026-12-31（北京时间）。
- 原始响应：`raw/`；逐文件 SHA-256 见 `SHA256SUMS`；请求 URL/HTTP/bytes/SHA/字段语义见 `audit.json`。
- 端到端实测：`live-run.json`（用生产模块 `fetchOfficialStockUniverse()` 真实抓取 156 个请求，全部 HTTP 200，总计 6,056,311 bytes，耗时 45.6s）。

## 1. 字段与官方来源

| 字段 | 交易所 | 官方来源 / 字段 | 状态映射 | 是否可核验 |
|---|---|---|---|---|
| `listingStatus` | SSE | `commonQuery.do sqlId=COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L`，`STATE_CODE/STATE_CODE_STOCK`；官方公司概况 `STATE_CODE_A_DESC` 实测 2/4=上市、7/8=风险警示、3/6=摘牌 | 2/4、7/8 → listed；3/6 → delisted；其他 → unknown | 是（官方字段） |
| `listingStatus` | SZSE | `ShowReport/data CATALOGID=1110&TABKEY=tab1`（A股列表）成员资格 | listed | 是（官方列表） |
| `stStatus` | SSE | 只取 `STATE_CODE/STATE_CODE_STOCK`：7/8 → st，2/4 → not_st；证券简称前缀**仅作冲突检测**（与官方状态码矛盾→unknown），不独立正向推断 | 官方状态码；冲突/未知码 → unknown | 是（官方字段） |
| `stStatus` | SZSE | `CATALOGID=fxjsb&TABKEY=tab1`「风险警示股票」官方列表（2026-12-31：recordcount=115，其中 A 股 113、B 股 2） | A 股代码在表内 → st；在 1110 A 股列表内但不在表内 → not_st；退市整理股票不在 tab1 → unknown | 是（官方列表成员资格） |
| `delistingPeriod` | SZSE | `CATALOGID=fxjsb&TABKEY=tab2`「退市整理股票」官方列表（2026-12-31：recordcount=0） | 在表内 → yes；A 股列表内但不在表内 → no | 是（官方列表成员资格） |
| `suspensionStatus` | SSE | `commonSoaQuery.do sqlId=GW_PL_JYTS_TFPXX`（官网 /disclosure/dealinstruc/suspension/stock/ 交易提示页使用） | 当日（北京时间）停牌集合命中 → suspended；未命中 → trading；仅对 `listingStatus='listed'` 行生效；缺失上下文/非上市 → unknown | 是（官方接口） |
| `delistingPeriod` | SSE | 检查了 /assortment/stock/list/delisting/（暂停/终止上市公司）与 /services/information/delisting/（已退市公司信息）；主列表实测仅 2/4、7/8、3/6 三种状态码，无逐股退市整理期官方字段 | 保持 unknown | 否 → UNKNOWN |
| `suspensionStatus` | SZSE | 检查了 /market/stock/suspend/index.html（目录 1793_ssgs「暂停/终止上市」，tabs 均为空）与 /disclosure/notice/temp/index.html（停复牌为公告列表，非结构化逐股状态） | 保持 unknown | 否 → UNKNOWN |

### 1.1 深交所风险警示板（fxjsb）

- 发现页：`https://www.szse.cn/disclosure/listed/warn/index.html`（风险警示板说明：风险警示板股票包括风险警示股票和退市整理股票）。
- 接口：`https://www.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=fxjsb&TABKEY=tab1|tab2&PAGENO=N`，`Referer: https://www.szse.cn/`，HTTP 200。
- 实测（2026-12-31）：
  - tab1「风险警示股票」：pagesize=20，pagecount=6，recordcount=115，subname=`2026-12-31 `；6 页全部抓取（`raw/szse-fxjsb-tab1-page-1..6.json`）。115 个代码 = 113 个 A 股（00/30）+ 2 个 B 股（`200056 *ST皇庭B`、`200488 ST晨鸣B`）。
  - tab2「退市整理股票」：recordcount=0，pagecount=0，subname 为空串（官方空报表不返回日期）。
- 与既有 Batch32 深市 A 股列表（`docs/evidence/stock-screener/raw/szse-1110-tab1-page-001..146.json`，2907 只）交叉核对：
  - fxjsb A 股代码不在 A 股列表：0；
  - A 股列表内简称前缀匹配 `^\*?ST`：113 只，与 fxjsb A 股集合**完全一致**（fxjsb A 股无 ST 前缀：0；ST 前缀不在 fxjsb：0）。
  - 结论：官方列表本身即可完整核验 ST，无需名称推断；生产代码改为只读官方列表成员资格，不再读简称前缀。
- 解析校验：响应信封所有表的 `catalogid` 必须为 `fxjsb`；目标 `tabkey` 必须存在；`pageno/pagesize/pagecount/recordcount` 与行数一致（空报表要求 pagecount=0、pageno=1、0 行）；`zqdm` 必须 6 位且属于深市号段 `^(00|30|20)\d{4}$`；页内重复 → `DUPLICATE_CODE`。
- 抓取校验：fxjsb 表内 A 股代码必须存在于 1110 A 股列表（否则 `OFFICIAL_STATUS_MISMATCH`）；非空 fxjsb 报表快照日期必须与 1110 A 股列表同为 `2026-12-31`（否则 `OFFICIAL_STATUS_MISMATCH`）；tab1 风险警示股票列表为空视为异常上游响应（`INVALID_OFFICIAL_PAYLOAD`），拒绝把全部 A 股据此判为 `not_st`。

### 1.2 上交所停复牌（GW_PL_JYTS_TFPXX）

- 发现页：`https://www.sse.com.cn/disclosure/dealinstruc/suspension/stock/`（交易提示 / 停复牌信息；前端脚本 `/xhtml/home/2021public/querySearch/search_tradeTip_2021.js`）。
- 接口：`https://query.sse.com.cn/commonSoaQuery.do?sqlId=GW_PL_JYTS_TFPXX&isPagination=true&pageHelp.cacheSize=1&pageHelp.beginPage=N&pageHelp.endPage=N&pageHelp.pageSize=200&pageHelp.pageNo=N&productCode=&keyWords=&startStopDate=YYYYMMDD&endStopDate=`，`Referer: https://www.sse.com.cn/`，HTTP 200。
- 实测（startStopDate=20261231，endStopDate 为空）：pageSize=200，pagecount=1，total=14，其中上交所 A 股 4 只：
  - `688066 *ST航图` 20261231-（LXTP，未结束）
  - `600180 *ST瑞茂` 20261215-（LXTP）
  - `603359 *ST东珠` 20261215-（LXTP）
  - `603213 镇洋发展` 20261204-20270105（LXTP，stopReason=终止上市）
  - 其余 10 行为可转债（controlType=GB/GP，代码 `11xxxx`/`118xxx`），不进入 A 股停牌集合。
- 字段语义（逐字段实测 + 官网脚本）：`productCode` 证券代码、`productName` 证券简称、`controlType` 业务类型（TR=股票，GB/GP=可转债/转股）、`type`（实测 LXTP=连续停牌）、`startStopDate` 停牌起始日、`endStopDate` 停牌终止日（空=未结束）、`stopTime`、`stopReason`/`endStopReason`。
- 区间语义：接口按停牌区间返回（含未来起始日与已结束区间）。生产代码仅把 `startStopDate <= 当日` 且 `endStopDate` 为空或 `>= 当日` 的记录视为当日停牌；当日取 `requestedAt` 的北京时间日期（UTC+8）。测试用 20261227（周日）实测返回未来起始日 20270112 等记录，验证了必须按日期过滤。
- 解析校验：`pageHelp` 元数据与行数一致（空结果 pagecount=0、total=0）；A 股行起止日期必须为合法 YYYYMMDD；日期非法 → `INVALID_DATE`。

### 1.3 上交所状态码语义核验（公司概况 STATE_CODE_A_DESC）

- 接口：`https://query.sse.com.cn/sseQuery/commonQuery.do?isPagination=false&sqlId=COMMON_SSE_CP_GPJCTPZ_GPLB_GPGK_GSGK_C&COMPANY_CODE=<code>`（官网公司概况页使用，逐股查询，仅用于语义核验，不用于全量抓取）。
- 实测样本（`raw/sse-company-overview-*.json`）：
  - `600000 浦发银行`：`STATE_CODE_A_DESC=上市`（主列表 2/4）
  - `600079 ST人福`：`STATE_CODE_A_DESC=风险警示`（主列表 7/8）
  - `600180 *ST瑞茂`：`STATE_CODE_A_DESC=风险警示`（主列表 7/8，且当日停牌）
  - `600001 邯郸钢铁`：`STATE_CODE_A_DESC=摘牌`（主列表 3/6）

### 1.4 已排查但未接入的官方来源（保留 UNKNOWN 的依据）

- 深交所停牌：`https://www.szse.cn/market/stock/suspend/index.html`（标题「暂停/终止上市」，`data-s-catalog-id="1793_ssgs"`）→ 接口 `CATALOGID=1793_ssgs&TABKEY=tab1` 实测「暂停上市」「终止上市」两 tab recordcount 均为 0，且字段为 `zqdm/zqjc/ssrq/ztrq|zzrq`，不是逐股停牌状态（原始响应 `raw/szse-1793-ssgs-page-1.json`）。`https://www.szse.cn/disclosure/notice/temp/index.html`（停复牌）为公告文章列表，无结构化逐股字段。
- 上交所退市整理期：`https://www.sse.com.cn/assortment/stock/list/delisting/`（暂停/终止上市公司：暂停上市/终止上市两类列表）与 `https://www.sse.com.cn/services/information/delisting/`（已退市公司信息）；主列表全量 2523 行实测仅出现 `STATE_CODE/STATE_CODE_STOCK` = 2/4、7/8、3/6，无逐股退市整理期官方字段。

## 2. 真实 fixture / 测试引用

单元测试直接读取本目录 `raw/` 下的真实官方响应（不复制、不伪造）：

- `raw/szse-fxjsb-tab1-page-1.json` → `parseSzseStatusListPage(..., 'tab1')` 分页/字段/代码校验；测试继续读取 page-2..6 验证 115 个代码与 A/B 拆分。
- `raw/szse-fxjsb-tab2-page-1.json` → 空报表（pagecount=0、recordcount=0、subname 空）解析。
- `raw/sse-suspension-stocks-page-1.json` → 停牌页解析与当日过滤（得到 688066/600180/603359/603213）。

## 3. 端到端真实抓取验证（live-run.json）

用生产模块 `fetchOfficialStockUniverse()` 配合 curl `-4` 传输注入执行（临时脚本在 `D:\fund-boll-ledger-data\tmp\batch34\worker-b-live\`，不入库）：

- `fetchedAt=2026-12-31T14:07:37.233Z`，`elapsedMs=45614`，`requestCount=156`，`allHttp200=true`，`totalBytes=6,056,311`。
- SSE：`total=2523`，排除 B 股 54 行，A 股 2469；listed 2319（st 79、not_st 2240），delisted 150（st unknown 150）；`suspensionStatus`：suspended 4（600180、603213、603359、688066）、trading 2315、unknown 150（已退市行）；`delistingPeriod=unknown` 2469。
- SZSE：`total=2907`，listed 2907；st 113、not_st 2794（来自 fxjsb 官方列表，不再来自简称）；`delistingPeriod`：yes 0、no 2907（fxjsb tab2 官方空列表）；`suspensionStatus=unknown` 2907（无结构化官方来源）。
- 合并 5376 只；`technicalScreening` 保持 `adjustmentBasis='UNFROZEN'`、`technicalScreeningAllowed=false`、`strategyMatchAllowed=false`。

## 4. 保留的 UNKNOWN 及原因

| 字段 | 范围 | 原因 |
|---|---|---|
| `suspensionStatus` | SZSE 全部 2907 只 | 未找到结构化官方逐股停牌来源（仅公告列表与空的暂停/终止上市报表） |
| `delistingPeriod` | SSE 全部 2469 只 | 未找到逐股官方退市整理期字段/列表；主列表状态码无该分类 |
| `stStatus` | SSE 已退市行 150 只 | 官方状态码 3/6=终止上市，不推断当前 ST |
| `stStatus` | SZSE 退市整理股票（当前 0 只） | 官方 tab2 与 tab1 互斥分类，未列于 tab1 不推断 not_st |
| `stStatus`/`delistingPeriod` | 未提供 fxjsb 上下文的规范化调用 | 缺失官方字段时必须保持 unknown（禁止名称推断） |

## 5. 哈希（关键文件）

| 文件 | bytes | SHA-256 |
|---|---|---|
| `raw/szse-fxjsb-tab1-page-1.json` | 3913 | `41535886523d3a3764295796a1392eb65e7d7cf90ee3f39ceaebcfd991d4ac62` |
| `raw/szse-fxjsb-tab1-page-6.json` | 3218 | `025ab2576d33e83145ffab905bc69e325be959da54eabc67f7c96c1cffd46225` |
| `raw/szse-fxjsb-tab2-page-1.json` | 1133 | `aac59b2863f882588456090de2e0ffc93c22ed0df8fdc6ad7e9466e00acf081c` |
| `raw/sse-suspension-stocks-page-1.json` | 6301 | `0c2ff20d1cfda5540e97905aa1bf5c63f214897d0314b6ca2dcb0eec8d84d753` |
| `raw/szse-1793-ssgs-page-1.json` | 2305 | `cfe83c7283fb85ffc82bbd3dfa47dd78701c161e2605dd204173e5fbd56e89d1` |
| `live-run.json` | 28204 | `e60122a071ae035f9811e5224177e10c02585200bedab0b05369c0d5e26c142b` |

完整清单见 `SHA256SUMS`（`sha256sum -c SHA256SUMS` 通过）。

## 6. 未解决 / 后续

- 深交所停牌：如需覆盖，需另行核实交易所官方逐股停牌结构化接口（目前仅公告）。
- 上交所退市整理期：如需覆盖，需另行核实官方逐股分类字段。
- Tauri HTTP allowlist 若需接入新接口，主集成需增加 `query.sse.com.cn/commonSoaQuery.do` 与 `www.szse.cn/api/report/ShowReport/data`（现有 1110 已允许同一路径，`CATALOGID=fxjsb` 复用同一 URL 路径）。
