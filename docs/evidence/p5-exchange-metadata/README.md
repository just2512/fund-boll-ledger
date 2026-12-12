# P5 交易所官方 ETF 元数据取证（工作流 A）

- 仓库/分支：`D:/fund-boll-ledger-p5-exchange`，`audit/p5-exchange-metadata-20261212`
- HEAD：`32bf83081eb44a8a556224ef264d516cebfd234c`（未改动）
- 取证日期：2026-12-12（所有请求当日实发，字段/总数均为当日实测值）
- 范围：只探测沪深交易所官方域（sse.com.cn / szse.cn），补充验证交易体系指数机构（csindex.com.cn 中证指数、cnindex.com.cn 国证指数）。**未**把 ETF 交易币种当指数币种、**未**把抓取日期当 methodologyVersion、**未**按证券名称猜 strategyType/replicationMethod。

---

## 1. 结论（1-3-1）

**结论：交易所官方站点可以批量、可追溯地给出的只有 `indexCode`（含 `indexName`）；P5 其余六字段在交易所侧没有结构化批量字段。`indexProvider` 只能靠指数发布机构自有文档做正向归属（覆盖 326+69/498 个去重指数代码），`returnType` 只有上证系指数有结构化标志（覆盖 226/941 只沪市 ETF），`indexMethodologyVersion` / `currency` / `fxHedged` / `strategyType` / `replicationMethod` 全部 MISSING。**

3 个要点：

1. **SSE 侧有 4 个可用官方入口**：`FUND_LIST`（941 只，14 字段，INDEX_CODE 924/941）；`ETFGM`（941 只，6 字段，含交易所 ETF_TYPE 分类）；`ZSLB`（560 只上证系指数，含编制方案 PDF 路径 560/560、`isPriceIndex/isTotalReturnIndex/isNetLncomeIndex` 标志、总收益/净收益变体代码）；`ETFGG`（按代码查公告，510300 有 261 条且招募说明书 PDF 可下载）。
2. **SZSE 侧真正的 ETF 列表 CATALOGID 是 `fund_etf`（不是已知的 `1000_lf`）**：781 只，8 列，其中 `nhzs`（拟合指数）有值 769/781；xlsx 导出同样含拟合指数但只 5 列。详情类 catalog（规模/净值/行情/申赎券商）与 `tannInfo` 公告接口均无 benchmark 字段，且 `tannInfo` 忽略代码过滤（返回全站最新 50 条）。
3. **缺口是结构性的，不是没找对入口**：交易所列表 API 没有币种、对冲、策略、复制方式、方法学版本任何字段；唯一能拿到这些信息的是招募说明书/编制方案 PDF（SSE 招募说明书 PDF 与中证/国证编制方案 PDF 均已验证可下载），但属于文档解析，不是批量元数据。

**行动方案（1 条）：** P5 若坚持"交易所官方单源"，只能把 `indexCode`（+`indexName`）作为可交付字段，其余字段显式标 UNKNOWN；若要补齐，需新增"文档解析链"（SSE ETFGG 逐码取招募说明书；中证/国证按代码取编制方案 PDF）或引入商业数据源，并保留字段级 provenance。

---

## 2. 接口实测证据表

> 所有请求均带 `User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36`；`query.sse.com.cn` 必须带 Referer（缺 Referer 返回 `success:false, errorMsg:"null"`）。响应样本见 `raw/`。

### 2.1 上交所（SSE）

| # | 接口 | URL 全文（含参数） | HTTP | 字段全集 | 分页/总数 | 能提供的 P5 字段 |
|---|------|-------------------|------|---------|-----------|------------------|
| S1 | ETF 主列表 `FUND_LIST` | `https://query.sse.com.cn/commonSoaQuery.do?sqlId=FUND_LIST&fundType=00&subClass=01,02,03,04,06,08,09,31,32,33,34,35,36,37,38&jsonCallBack=jsonpCB&pageHelp.pageSize=100&pageHelp.pageNo=1`（Referer: `https://www.sse.com.cn/assortment/fund/etf/list/`） | 200 | fundCode, fundAbbr, secNameFull, etfApType, subClass, listingDate, companyName, fundManager, TRUSTEE_NAME, LAW_FIRM, CONTACT_MOBILE, INDEX_CODE, INDEX_NAME, fundType = **14** | 941 行；pageSize=100 时 pageCount=1（接口忽略 pageNo，一次返回全部） | indexCode（924/941）、indexName（924/941）、主动/被动标志（etfApType: 主动 9 / 被动 932） |
| S2 | ETF 规模列表 `ETFGM` | `https://query.sse.com.cn/commonQuery.do?sqlId=COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L&isPagination=true&pageHelp.pageSize=25&pageHelp.pageNo=N&STAT_DATE=`（Referer 同上） | 200 | STAT_DATE, ETF_TYPE, SEC_CODE, NUM, SEC_NAME, TOT_VOL = **6** | 941 行，38 页 × 25（末页 16） | 无 benchmark 字段；ETF_TYPE 交易所分类：单市 213 / 跨市 567 / 跨境 129 / 其他 32 |
| S3 | 上证系指数列表 `ZSLB` | `https://query.sse.com.cn/commonSoaQuery.do?sqlId=DB_SZZSLB_ZSLB&isPagination=false`（Referer: `https://www.sse.com.cn/market/sseindex/overview/`） | 200 | **40 字段**，关键：indexCode, indexName, indexFullName, methodologyName, isPriceIndex, isTotalReturnIndex, isNetLncomeIndex, tIndexCode, nIndexCode, intro, updateTime | 560 只指数；methodologyName 560/560；tIndexCode 有值 269、nIndexCode 113 | `returnType`（仅上证系指数）；`indexMethodologyVersion` 仅有 PDF 路径、**无版本号字段** |
| S4 | ETF 申购赎回清单基本信息 `JBXX` | `https://query.sse.com.cn/commonQuery.do?sqlId=COMMON_SSE_CP_JJLB_ETFJJGK_GGSGSHQD_JBXX_C&isPagination=false&FUNDID2=510300`（Referer: `.../etftradequa/index.shtml?FUNDID=510300`） | 200 | **26 字段**：NAV, FUND_NAME, FUND_COMP_NAME, ETF_TYPE, TRADE_CODE, CREATION_REDEMPTION_*, TRADING_DAY, RECORD_NUM… | 单只 1 行 | 无；26 字段中 `INDEX/CURRENCY` 命中 0 |
| S5 | ETF 公告（逐码）`ETFGG` | `https://query.sse.com.cn/commonQuery.do?sqlId=COMMON_SSE_PL_JJXX_ETFGG_L&isPagination=true&pageHelp.pageSize=100&SECURITY_CODE=510300&BEGIN_DATE=2000-01-01&END_DATE=2026-12-12&DATE_DESC=1`（Referer: `https://www.sse.com.cn/disclosure/fund/announcement/`） | 200 | SSEDATE, NUM, TITLE, BULLETIN_YEAR, FUND_EXPANSION_ABBR, SECURITY_CODE, BULLETIN_TYPE, URL | 510300 共 261 条；首页含招募说明书 7 条，最新 2026-08-13 | 文档入口（招募说明书/年报），非结构化字段 |
| S6 | ETF 详情页（概况） | `https://www.sse.com.cn/assortment/fund/list/etfinfo/basic/index.shtml?FUNDID=510300` | 200 | 页面"基金概况"由 **FUND_LIST** 渲染，无新增字段 | — | 无新增 |
| S7 | 指数编制方案 PDF | `https://www.sse.com.cn/market/sseindex/indexlist/indexdetails/indexmethods/c1/000001_000001hbook_CN.pdf`（路径来自 S3 methodologyName） | 200（183,917 B PDF） | PDF 文档 | 560/560 有 methodologyName | methodology 文档；**版本号只在 PDF 正文内** |

### 2.2 深交所（SZSE）

| # | 接口 | URL 全文（含参数） | HTTP | 字段全集 | 分页/总数 | 能提供的 P5 字段 |
|---|------|-------------------|------|---------|-----------|------------------|
| Z1 | ETF 列表 `fund_etf`（页面实际使用） | `https://fund.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=fund_etf&TABKEY=tab1&PAGENO=N`（Referer: `https://fund.szse.cn/marketdata/etf/`） | 200 | sys_key, kzjcurl, **nhzs（拟合指数）**, dqgm, glrmc, cxjqhq, zxjjjz, dlqs = **8** | 781 行，79 页 × 10 | indexCode + indexName（`nhzs` 形如 `"399330 深证100"`，769/781 有值） |
| Z2 | 同上 xlsx 导出 | `https://fund.szse.cn/api/report/ShowReport?SHOWTYPE=xlsx&CATALOGID=fund_etf&TABKEY=tab1&random=0.123456` | 200（36,408 B，PK 头） | 证券代码, 证券简称, 拟合指数, 当前规模(份), 基金管理人 = **5** 列 | 782 行（表头+781） | 同 Z1（列更少） |
| Z3 | 基金列表 `1000_lf`（已知旧入口） | `https://fund.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1000_lf&TABKEY=tab1&selectJjlb=ETF&PAGENO=N` | 200 | sys_key, jjjcurl, jjlb, tzlb, ssrq, dqgm, glrmc, zxjjjz = **8** | 781 行 | **无任何指数字段**（复核已知事实属实） |
| Z4 | 基金规模 `fund_jjgm` | `.../data?SHOWTYPE=JSON&CATALOGID=fund_jjgm&TABKEY=tab1&loading=first&txtDm=159915` | 200 | size_date, fund_code, security_short_name, current_size = **4** | 单只 11 期 | 无 |
| Z5 | 净值 `fund_jjjz` | `.../CATALOGID=fund_jjjz&TABKEY=tab1&loading=first&txtDm=159915` | 200 | nav_date, fund_code, security_short_name, nav_per_share = **4** | 单只 10 期 | 无 |
| Z6 | 近期行情 `fund_jqhq` | `.../CATALOGID=fund_jqhq&TABKEY=tab1&txtDm=159915` | 200 | jyrq, zqdm, zqjc, qss, ss, sdf, cjje = **7** | 单只 10 期 | 无 |
| Z7 | 申赎代理券商 `fund_sgshdls` | `.../CATALOGID=fund_sgshdls&TABKEY=tab1&jjdm=159915` | 200 | member_name, member_name1, member_name2 = **3** | 26 行 | 无 |
| Z8 | 行情快照 `1815_stock_lf_snapshot` | `.../CATALOGID=1815_stock_lf_snapshot&TABKEY=tab1&loading=first`（Referer: `.../marketdata/trade/index.html?code=159915`） | 200 | jyrq, zqdm, zqjc, qss, ss, sdf, cjje = **7** | 当日 10 行 | 无 |
| Z9 | 公告 `tannInfo` | `https://www.szse.cn/api/disc/info/find/tannInfo?type=3&pageSize=50&pageNum=1&stock=159915`（XHR，Referer: `https://www.szse.cn/disclosure/fund/etf/index.html?stock=159915`） | 200 | id, title, publishTime, attachPath, attachFormat, attachSize, secCode, secName = **8** | 返回全站最新 50 条（announceCount=120），**stock 参数被忽略**（49 个不同 secCode） | 无结构化字段；PDF 可用 `https://disc.szse.cn` + attachPath 下载（实测 200，107,994 B） |
| Z10 | 公告 PDF | `https://disc.szse.cn/disc/disk03/finalpage/2026-12-12/<uuid>.PDF`（`http://www.szse.cn` 同路径 403；`reportdocs.static.szse.cn` 404） | 200 | PDF | — | 文档入口 |

### 2.3 指数发布机构（交易所体系的指数公司，用于 `indexProvider`/编制方案）

| # | 接口 | URL | HTTP | 字段/结果 | 覆盖 |
|---|------|-----|------|----------|------|
| I1 | 中证指数 单指数快照 | `https://www.csindex.com.cn/csindex-home/indexInfo/index-feature/<code>` | 200 | indexCode, tradeDate, consNum, calMkv* = **7**；**未知代码返回全 null，不能当命中** | 逐码查询 |
| I2 | 中证指数 编制方案 PDF 模式 | `https://oss-ch.csindex.com.cn/static/html/csindex/public/uploads/indices/detail/files/zh_CN/<code>_Index_Methodology_cn.pdf` | 200/404 | PDF | 000300/000905/000852/931594/H30269/H30590/H11146 → 200；970081/HSTECH → 404 |
| I3 | 国证指数 列表 | `https://www.cnindex.com.cn/index/indexList?channelCode=<100/200/300/500>&rows=500&pageNum=1` | 200 | indexcode, indexname, indexfullcname, samplesize… = **26** | 100(深证)51 + 200(国证)58 + 300(央视)16 + 500(中华)24 = 149 |
| I4 | 国证指数 搜索 | `POST https://www.cnindex.com.cn/index/search`，form: `content=<code>&rows=5&pageNum=1` | 200 | 同上 26 字段 | 逐码查询（970081 命中「创业板电池指数」） |
| I5 | 国证指数 编制方案 PDF 模式 | `https://www.cnindex.com.cn/docs/gz_<code>.pdf` | 200/404 | PDF | 399330/399006/970081/980017 → 200；H30269/HSTECH → 404 |
| I6 | 中证指数 详情页（HTML） | `https://www.csindex.com.cn/#/indices/family/detail?indexCode=000300`（浏览器渲染） | 200 | 页面含 **指数币种=人民币**、指数全称、发布日期、基日、合规、基点、样本数量 | 逐指数页面，**非批量接口** |

**provider 归属方法（可追溯、不猜）**：对每个去重指数代码，只有"发布机构自有域名下的编制方案 PDF 正命中"才记为归属；CSI 与 CNI 都命中记 CSI+CNI；都不命中记 UNRESOLVED。498 个去重代码结果：**CSI 326 / CNI 69 / CSI+CNI 1 / UNRESOLVED 102**。UNRESOLVED 主要是恒生系（HSTECH/HSCEI/HSI…）、海外（N225/DAX/GDAXI/SPX/NDX/IBOVESPA）、MSCI/S&P 定制码（FSSAULM、SPAHLVHP…）及少量债券/定制 6 位码。

---

## 3. 字段覆盖率（按 ETF 只数）

| P5 字段 | SSE（941 只） | SZSE（781 只） | 判定 |
|---------|---------------|----------------|------|
| indexCode | **924（98.2%）** | **769（98.5%）** | AVAILABLE |
| indexName | 924（98.2%） | 769（`nhzs` 第二段） | AVAILABLE |
| indexProvider | 793 CSI + 131 UNRESOLVED + 17 无代码 | 396 CSI + 271 CNI + 1 CSI+CNI + 101 UNRESOLVED + 12 无代码 | **PARTIAL**（交易所无此字段，靠发布机构 PDF 正向命中） |
| returnType | 226/941（仅上证系指数有 `isPriceIndex/isTotalReturnIndex/isNetLncomeIndex` + `tIndexCode/nIndexCode`） | 0/781 | **PARTIAL** |
| indexMethodologyVersion | 0（`methodologyName` 只是无版本 PDF 路径，560/560） | 0 | **MISSING** |
| currency | 0 | 0 | **MISSING**（中证详情页有"指数币种"，逐页 HTML，非批量字段） |
| fxHedged | 0 | 0 | **MISSING** |
| strategyType | 仅主动/被动（etfApType：主动 9、被动 932） | 0 | **MISSING**（主动≠策略类型） |
| replicationMethod | 0 | 0 | **MISSING** |

### 缺失代码清单

- **SSE 无 INDEX_CODE（17 只）**：`518600, 518660, 518680, 518800, 518850, 518860, 518880, 518890`（黄金 ETF），`581000, 581010, 581020, 581030, 581050, 581060, 581070, 581080, 581090`（主动 ETF）。
- **SZSE 无拟合指数（12 只）**：`158900–158909`（9 只主动 ETF）+ `159001, 159003, 159005`（货币 ETF）。
- **SSE INDEX_CODE 格式异常（2 个）**：`000903/399903`、`931024（港元）/931028（人民币）`（一个字段塞两个代码/币种，使用时需拆分规则；SZSE 侧无此问题）。
- **UNRESOLVED 指数代码（102 个去重）**：见 `coverage.json → index_codes.unresolved_sample`（含恒生/海外/MSCI/标普定制/部分债券定制码）；这些代码在交易所列表里有值，但无法用中证/国证自有 PDF 正向确认发布机构。

---

## 4. 失败样本（已记录，勿重复踩坑）

| 请求 | 结果 | 原因 |
|------|------|------|
| `query.sse.com.cn/commonSoaQuery.do?sqlId=COMMON_SSE_ZQPZ_ETFZL_*` | `success:false, errorMsg:"SOA service is null！"` | ETFZL 系列 sqlId 只在 `commonQuery.do` 上 |
| `commonSoaQuery.do?sqlId=FUND_LIST` 不带 Referer | `success:false, errorMsg:"null"` | Referer 必需 |
| `commonQuery.do?sqlId=FUND_LIST` | `total=0` | FUND_LIST 只在 `commonSoaQuery.do` 上 |
| `www.szse.cn/api/disc/announcement/searchQuery`（POST JSON/form） | HTTP 500 | 压缩 JS 中的请求体形状未能复现；SZSE 逐码公告检索 **未解决** |
| `fund.szse.cn/api/report/ShowReport/data` 直写 Windows 路径偶发 0 字节 | 200 空 body | Varnish 缓存 + curl `-o` 组合的偶发现象；改用 urllib/临时目录即正常 |
| `csindex.com.cn/index-list/query-index-item`、`indexInfo/index-fuzzy-search` | HTTP 200 但 body `code=500` | 批量列表/模糊搜索 payload 被拒；逐码 `index-feature` 可用 |
| `cnindex.com.cn/docs/gz_H30269.pdf` | 404 | H 前缀为 CSI 发布，国证无此 PDF |

---

## 5. 复现方式

```bash
cd docs/evidence/p5-exchange-metadata
python -I -u probes/probe_sse.py          # 重新抓 SSE 全量，重建 raw/*.json
python -I -u probes/probe_szse.py         # 重新抓 SZSE 全量，重建 raw/*.json
python -I -u probes/probe_index_provider.py raw/index_codes_union.json raw/index_provider_resolution.json
python -I -u probes/build_coverage.py     # 生成 coverage.json
```

注意：为控制仓库体积，`raw/` 只保留截断样本；`probe_sse.py`/`probe_szse.py` 会重新生成全量文件，`build_coverage.py` 依赖这些全量文件。一次真实运行的输出摘要见 `probes/run_sse_output.txt`、`probes/run_szse_output.txt`、`probes/run_coverage_output.txt`。

## 6. 文件清单

- `README.md` — 本文件
- `coverage.json` — 结构化覆盖率（接口、池、字段判定、缺失/失败清单）
- `probes/probe_sse.py` — SSE 4 个入口 + 公告的可重复脚本（含 UA/Referer）
- `probes/probe_szse.py` — SZSE 列表/xlsx/详情/公告脚本
- `probes/probe_index_provider.py` — 498 个指数代码的发布机构正向归属
- `probes/build_coverage.py` — 由 raw 生成 coverage.json
- `probes/run_*_output.txt` — 真实运行输出摘要
- `raw/` — 各接口截断样本、xlsx 导出、编制方案 PDF 样本、失败样本（`failure_samples.json`）
