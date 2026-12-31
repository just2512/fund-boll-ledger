# 股票证券池官方来源证据（Batch32 Worker C，2026-12-31）

本目录是 `src/stock-screener/` 官方 A 股证券池模块的真实来源验证证据。

- 抓取方式：`fetchOfficialStockUniverse()`（`src/stock-screener/official-stock-universe-fetch.ts`）注入 curl（`-4`，IPv4）传输，真实请求沪深官方接口。
- 抓取时间：`2026-12-31T04:14:29Z` – `2026-12-31T04:14:54Z`（`fetchedAt=2026-12-31T04:14:54.432Z`）。
- 原始响应：`raw/` 下 148 个文件（SSE 2 页 + SZSE 146 页），共 6,026,064 bytes；逐文件 SHA-256 见 `SHA256SUMS`，请求 URL/HTTP/bytes/SHA-256/page 见 `audit.json` 的 `requests` 与 `rawFiles`。
- 全部 148 个请求 HTTP 200。
- 合成单测只用于分页/重复/错误/过滤边界；真实响应样本另存 `src/stock-screener/__fixtures__/`（文件名、SHA-256 如下）。

## 1. 上交所（SSE）

- 接口：`https://query.sse.com.cn/sseQuery/commonQuery.do`
- 参数：`sqlId=COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L&isPagination=true&pageHelp.cacheSize=1&pageHelp.beginPage=N&pageHelp.endPage=N&pageHelp.pageSize=2000&pageHelp.pageNo=N`
- 请求头：`Referer: https://www.sse.com.cn/`
- 分页：`pageSize=2000`（实测上限 2000，请求 3000 时回落到 2000），`pageCount=2`，`total=2523`；第 1 页 2000 行，第 2 页 523 行，合计 2523 = total。
  - 第 1 页：2,280,364 bytes，SHA-256 `d34c661b8eea513f6a3509711f5b2ef53d8ada75dab8ea400a37f031d14d1e0c`
  - 第 2 页：605,278 bytes，SHA-256 `c2a74cb62e3fb8013472cb9da786e2e44c8a349100026334cda51593e6cc9561`
- 响应结构：纯 JSON（无 JSONP），分页元数据在 `pageHelp`（`pageNo`/`pageSize`/`pageCount`/`total`/`data`）；顶层 `queryDate` 为空，接口不提供源端快照日期 → `responseSnapshotDate=null`。
- 字段语义（官方页面脚本 `/xhtml/home/2021public/querySearch/search_stocksDepositoryReceipts_2021.js` 注释 + 实测相关性）：
  - `STOCK_TYPE`：`1`=主板 A 股，`2`=主板 B 股，`8`=科创板 A 股。
  - `LIST_BOARD`：`1`=主板，`2`=科创板。
  - `STATE_CODE`/`STATE_CODE_STOCK`：`2/4`=正常上市；`7/8`=风险警示（简称均带 `ST`/`*ST` 前缀）；`3/6`=终止上市（`DELIST_DATE` 有值，简称列为 `-`，用 `COMPANY_ABBR` 兜底）。
  - 其他状态码/组合：`listingStatus=unknown`、`stStatus=unknown`，不猜测。
- A/B 股与交易所归属：全量 2523 行中 `STOCK_TYPE=2` 的 B 股行 54 行（其中 10 行为纯 B 股、`A_STOCK_CODE='-'`），显式计数 `excludedNonAShareRowCount=54` 后排除；A 股 2469 行 = 1845 主板 + 624 科创板。`STOCK_TYPE` 缺失/非法显式报错。
- 状态结果：`listed=2319`（`not_st=2240`，`st=79`），`delisted=150`（`stStatus=unknown`）；`delistingPeriod=unknown`、`suspensionStatus=unknown`（该列表无对应官方字段）。
- 重复/归属：A 股代码 2469 个全部唯一；代码段校验 `^(60|68)\d{4}$`。同一公司 A/B 行共享 `A_STOCK_CODE` 的 44 组重复仅出现在被排除的 B 股行中，A 股池无重复。
- 异常/ST 样本：
  - ST：`600053 *ST九鼎`、`600079 ST人福`、`600080 ST金花`、`600084 *ST尼雅`。
  - 退市样本：`600001 邯郸钢铁`（`STATE_CODE=3`，`SEC_NAME_CN='-'` → 名称取 `COMPANY_ABBR`）、`600002 齐鲁退市`、`600003 ST东北高`（已退市历史简称带 ST，但当前状态 `delisted` → `stStatus=unknown`）。
  - 官方列表为动态快照：同日 11:20 本地探测时 `STATE_CODE=7` 为 80 行，12:14 正式验证为 79 行；模块不做跨日/跨次比较，每次抓取必须完整对齐 `total`。

## 2. 深交所（SZSE）

- 接口：`https://www.szse.cn/api/report/ShowReport/data`
- 参数：`SHOWTYPE=JSON&CATALOGID=1110&TABKEY=tab1&PAGENO=N`
- 请求头：`Referer: https://www.szse.cn/`
- 分页：报表固定 `pagesize=20`（传 `PAGESIZE=100` 无效）；`pageCount=146`，`recordcount=2907`；146 页逐页抓取，前 145 页每页 20 行、末页 7 行，合计 2907 = recordcount。
  - 第 1 页：21,479 bytes，SHA-256 `f2241e393a30cdddff5eab2caf7b04c765a9defc2d08308e64c28da8fbd1bd46`
  - 第 146 页及全量清单见 `audit.json` / `SHA256SUMS`。
- 响应结构：JSON 数组 4 个表（tab1 A股列表、tab2 B股列表、tab3 CDR、tab4 A+B），本模块只接受 `catalogid=1110` 且 `tabkey=tab1`；元数据在 `metadata`（`pageno`/`pagesize`/`pagecount`/`recordcount`/`subname`），`subname` 为源端快照日期（`2026-12-31`）。
- 字段语义：
  - `agdm` A 股代码、`agjc` A 股简称（HTML `<u>` 内文本）、`agssrq` 上市日期、`bk` 板块（`主板` / `创业板`）。
  - 该报表名为「A股列表」，只列当前上市 A 股（无已退市样本、无退市整理期/停牌字段）：成员资格 → `listingStatus=listed`；ST 仅按官方简称前缀 `ST`/`*ST` → `stStatus`；`delistingPeriod=unknown`、`suspensionStatus=unknown`。
- 状态结果：`listed=2907`（`not_st=2794`，`st=113`）；板块 `main=1493`、`chinext=1414`。
- 重复/归属：2907 个代码全部唯一；代码段校验 `^(00|30)\d{4}$`；无北交所 `8xxxxx`/`4xxxxx` 代码。
- ST 样本：`000010 *ST美丽`、`000056 *ST皇庭`、`000078 ST海王`、`000488 ST晨鸣`。

## 3. 合并池与过滤（本次真实数据）

- 合并：SSE A 股 2469 + SZSE 2907 = 5376 只；跨交易所重复代码 0。
- 交易所覆盖：`SSE=SUPPORTED`、`SZSE=SUPPORTED`、`BSE=BLOCKED`（北交所官方来源本批未核实，不猜测、不混入）。
- 默认过滤（`DEFAULT_STOCK_UNIVERSE_FILTER_POLICY`：排除 ST、退市整理期、停牌、已退市；不启用新股窗口；UNKNOWN 保留并计数）：`included=5034`，`excluded=342`（`st=192` = SSE 79 + SZSE 113，`not_listed=150`）；`unknownStatusCounts`：`stStatus=150`（已退市行）、`delistingPeriod=5376`、`suspensionStatus=5376`、`listingStatus=0`。
- 复权闸门：`STOCK_TECHNICAL_SCREENING_GATE.adjustmentBasis='UNFROZEN'`，`technicalScreeningAllowed=false`，`strategyMatchAllowed=false`；本模块不输出技术筛选结果/策略 MATCH。
- 结论：沪深两个市场官方列表均已完成真实全量验证；SSE 分页 2/2 页、SZSE 146/146 页，行数与官方 `total`/`recordcount` 精确一致。

## 4. 真实 fixture 样本

| 文件 | 来源 | bytes | SHA-256 |
|---|---|---|---|
| `src/stock-screener/__fixtures__/sse-stock-page-1.json` | SSE `pageSize=25&pageNo=1` 真实响应 | 29172 | `8e82fe57eb8ee876f967d0e9f0133e683612a082feb974c1f443e34df23b12c3` |
| `src/stock-screener/__fixtures__/sse-stock-page-3.json` | SSE `pageSize=25&pageNo=3` 真实响应（含 ST 行） | 28194 | `e8ce047bb32741bece70d2f3d33ceec75f4abf0f8f121c7f21425f13f1d02ff9` |
| `src/stock-screener/__fixtures__/szse-stock-page-1.json` | SZSE `CATALOGID=1110&TABKEY=tab1&PAGENO=1` 真实响应（含 `000010 *ST美丽`） | 21479 | `f2241e393a30cdddff5eab2caf7b04c765a9defc2d08308e64c28da8fbd1bd46` |

## 5. 未解决 / 集成事项

- 北交所（BSE）：官方列表来源未核实 → BLOCKED，不在本模块证券池内。
- 停牌、退市整理期：沪深这两个官方列表均无对应字段 → 统一 `unknown`；需要另行核实官方停牌/退市整理期来源后补充。
- SSE 不提供源端快照日期（`queryDate` 为空）→ `snapshotDate=null`，以 `requestedAt`/`fetchedAt` 记录时间边界，不宣称与 SZSE 同一时点快照。
- 生产 Tauri 接入需要主集成处理：Tauri HTTP allowlist 增加 `query.sse.com.cn`、`www.szse.cn`；现有 `fetchWithTauriTransport` 的 Rust IPv4 固定仅覆盖 `fund.szse.cn`，本机实测 `www.szse.cn` 走 IPv6 时返回空响应（curl 强制 `-4` 后 200），建议为 `www.szse.cn/api/report/ShowReport/data` 增加同样的 IPv4 固定路径，并评估 `query.sse.com.cn`。
- 股票复权口径（none/qfq/hfq）、K 线历史与策略筛选仍未冻结/未实现（另行验证）。
