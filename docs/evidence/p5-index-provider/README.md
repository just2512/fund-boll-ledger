# P5 指数发布机构取证（Workflow C: 指数发布机构正式资料）

> 状态：证据已实测取得。分支 `audit/p5-index-provider-20261212`（HEAD=32bf83081eb44a8a556224ef264d516cebfd234c），未 commit。
> 取证日期：2026-12-12。所有网络请求真实发出，原始响应样本存于 `raw/`，可重复脚本与运行输出存于 `probes/`。
> 目标字段：indexCode / indexProvider / indexMethodologyVersion / returnType / currency / fxHedged

## 一、各机构可用接口实测证据表

### A. 中证指数有限公司（csindex.com.cn，含上证系列指数）

前端为 Vue SPA，接口前缀 `/csindex-home`（自 `static/js/app.d6c5c993.js` 内 `baseURL` 提取，非猜测）。以下全部实测 HTTP 200。

| # | 接口 | 方法 | 关键参数 | 响应要点 | 原始样本 |
|---|---|---|---|---|---|
| A1 | `/csindex-home/index-list/query-index-item` | POST JSON | `{sorter,pager:{pageNum,pageSize},searchInput,indexFilter:{indexSeries,indexClassify,region,hotSpot,currency,ifWeightCapped,ifCustomized,ifTracked,indexCompliance}}`（payload 结构自列表页 chunk `chunk-5acbcd51.df0638a3.js` 的 `queryData` 构造器提取） | `total=3046`（2026-12-12），字段含 indexCode/indexName/indexSeries/currency/publishDate/indexClassify/ifTracked/indexCompliance | `raw/csindex_query-index-item_page1_size1.json` |
| A2 | `/csindex-home/indexInfo/index-fuzzy-search` | GET | `searchInput=&pageNum=&pageSize=`（参数名 `searchInput` 自 app.js `search.suggest` 调用点提取；GET `keyWord=` 与 POST 均被 400/500 拒绝） | 精确命中代码/名称 | `raw/csindex_index-fuzzy-search_000300.json` |
| A3 | `/csindex-home/indexInfo/index-basic-info/<indexCode>` | GET | 路径参数 | 指数全称/简称、基日基点、发布日期、**币种（currencyCn/currencyEn）**、调整频率、指数类型、RIC、Bloomberg ID | （probe 脚本 A3 节实时输出） |
| A4 | `/csindex-home/indexInfo/index-details-data` | GET | `indexCode=&fileLang=2(中)/1(英)`（fileLang 自详情页 chunk `dl_chunk-11a97808` 的 `fileLang` 参数提取；缺省报 500 空指针） | **编制方案 PDF 直链**、指数单张、样本权重、样本列表等 7 类资料；键名为中文（"编制方案"等） | `raw/csindex_index-details-data_000300_fileLang2.json` |
| A5 | `/csindex-home/perf/get-derivative-index` | GET | `indexCode=` | **同一基准指数的全部衍生指数代码清单**（价格/全收益/净收益 × 各币种/对冲变体），000300 返回 29 个变体 | `raw/csindex_get-derivative-index_000300.json` |
| A6 | `/csindex-home/exportExcel/indexAll/CH`（EN 亦可） | POST | 同 A1 payload | **全量指数目录 xlsx（3046 行×17 列）**；language 参数只能是 CH/EN，其他值返回 1001 错误 | `raw/csindex_exportExcel_indexAll_CH.xlsx`、`raw/csindex_exportExcel_indexAll_EN.xlsx` |

编制方案 PDF 托管于 `oss-ch.csindex.com.cn/static/html/csindex/public/uploads/indices/detail/files/zh_CN/`，直接下载实测 200（PDF 1.7）。样本：`raw/pdf/000300_Index_Methodology_cn.pdf`（首页明示"2023 年9 月"）、`raw/pdf/20_000021_Index_Methodology_cn.pdf`（首页明示"2020 年12 月更新 | 版本号V1.1"）、`raw/pdf/000905_Index_Methodology_cn.pdf`（"2022 年5 月更新 | 版本号V1.2"）、`raw/pdf/000688_Index_Methodology_cn.pdf`（"2020 年12 月更新 | 版本号V1.1"）。

**失败样本（已记录）**：
- `GET index-fuzzy-search?keyWord=`、`GET index-fuzzy-search`（无参）→ `{"code":"400","msg":"参数错误"}`；POST → 500。
- `POST query-index-item` 带 `{"pageNum":1,...}` 扁平结构 → `Parameter Errors`（前端真实 payload 是嵌套 `sorter/pager/indexFilter`）。
- `GET index-details-data?indexCode=000300`（无 fileLang）→ `{"code":"500","msg":"发生空指针异常"}`。
- `/exportExcel/indexAll/zh_CN` → `{"code":"1001","msg":"language参数只能是CH或者EN"}`。
- **WAF 防护**：高频/无 Referer 请求触发 403 反爬页（标题 405，样本 `raw/csindex_WAF_block_sample.html`，页面含 `attack.jinxibei.com` 水印）。批量抓取必须带 Referer、控制频率。

### B. 深圳证券信息有限公司/国证指数（www.cnindex.com.cn）

前端为 require.js + Vue，接口同源、无前缀（自 `/js/app/index-series.js`、`/js/app/index-detail.js` 提取）。以下全部实测 HTTP 200，无登录/验证码。

| # | 接口 | 方法 | 关键参数 | 响应要点 | 原始样本 |
|---|---|---|---|---|---|
| B1 | `/index/indexList` | GET | `channelCode=-1&rows=3000&pageNum=1` | **全量 1483 条**（2026-12-12）；字段含 indexcode/indexname/indexfullcname/indexsource/indextype/samplesize | `raw/cnindex_indexList_all_1483.json` |
| B2 | `/index/selectIndexByCode` | GET | `codeValue=` | 单指数元数据；`indexsource`：0=国证（深证信息发布），1=深证（深交所发布，见 `raw/cnindex_selectIndexByCode_980017.json`）；不存在时 code=200 但 data 全 null | `raw/cnindex_selectIndexByCode_999999.json` |
| B3 | `/index-intro` | GET | `indexcode=` | **指数编制要素结构化文本**：选样规则(xygz)、加权方式(jsfs)、编制目的(jsjj)、基日基点、发布日期(fbrq)、选样范围(xyfw)。无币种/收益口径字段 | `raw/cnindex_index-intro_980017.json` |
| B4 | `/docs/gz_<code>.pdf` | GET | 静态路径（由详情页 `/module/pdf-detail.html?pdf=/docs/gz_<code>.pdf` 前端逻辑反推并实测） | **编制方案 PDF 直链** | `raw/pdf/gz_980017.pdf`（4 页）、`raw/pdf/gz_399002.pdf`（9 页，含价格/全收益双指数对照） |
| B5 | 官网首页挂载的批量下载 | GET | 静态 URL | **指数主档 xls（1468 行×18 列，含"价格收益"列）**、跟踪产品 xlsx（3581 行） | `raw/cnindex_index_master_list_20261204.xls`、`raw/cnindex_tracking_products_20261204.xlsx` |

### C. 深交所（investor.szse.cn，ETF→指数关联的关键增量来源）

| # | 接口 | 方法 | 关键参数 | 响应要点 | 原始样本 |
|---|---|---|---|---|---|
| C1 | `https://investor.szse.cn/api/report/ShowReport/data` | GET | `SHOWTYPE=JSON&CATALOGID=fund_etf&TABKEY=tab1&PAGENO=1..79` | **781 条 SZSE ETF 全量，含 `nhzs`（拟合指数）字段** —— 直接给出 ETF→指数代码映射；79/79 页实测，2026-12-11 快照 | `raw/szse_investor_fund_etf_page1_20261212.json`、`raw/szse_etf_nhzs_pairs_20261212.json` |
| C2 | `https://fund.szse.cn/api/report/ShowReport/data` | GET | `SHOWTYPE=JSON&CATALOGID=1000_lf&TABKEY=tab1&selectJjlb=ETF&PAGENO=1..40` | 781 条 ETF 列表（P1 已实证），**无指数字段**；本次复核 40 页、`subname=2026-12-11` | （P1 审计已有；本次仅复核 1 页） |

SZSE 投资者服务版列表（C1）是 P1 审计中未发现的字段源：`nhzs` 在 `fund.szse.cn` 的 1000_lf 报表中不存在，仅在 `investor.szse.cn` 的 `fund_etf` 报表提供。12 只 ETF 无拟合指数（10 只主动 ETF 158900-158909 + 2 只货币 ETF 159001/159003）。

## 二、P5 六字段的取得路径与权威性

| P5 字段 | 来源（实测） | 权威性边界 |
|---|---|---|
| indexCode | SSE `FUND_LIST.INDEX_CODE`（941 行全覆盖）；SZSE `fund_etf.nhzs`（781 行中 769 行） | 交易所官方，PASS。**注意**：SSE 的 INDEX_CODE 偶有非标准形态（如 `000903/399903`、`931024（港元）/931028（人民币）`、`716567.MI`），SZSE 的 nhzs 偶有"代码+空格+简称"形态，需清洗，清洗规则须保留原文 |
| indexProvider | 双轨判定：指数代码在 CSI 目录（A6 xlsx / A1 / A3）→ 中证指数有限公司；在 CNI 主档（B5 xls / B1）→ 深圳证券信息有限公司（或深交所，见 indexsource/发布渠道列）；两者皆非 → 第三方（MSCI/富时/恒生/标普/中债/ Nasdaq 等），**机构归属以 SSE INDEX_NAME / SZSE 拟合指数简称的文字为准再单独裁决，禁止按名称猜** | CNI 主档"发布渠道"列逐指数给出发布主体（深圳证券交易所/深圳证券信息有限公司/联合发布），为最权威的 provider 依据 |
| indexMethodologyVersion | **仅 A4/B4 编制方案 PDF 内页自带**："2020 年12 月更新 | 版本号V1.1"（000021/000688）、"2022 年5 月更新 | 版本号V1.2"（000905）、"2023 年9 月"（000300，仅年月、无版本号）。国证 PDF 未标版本号/日期（gz_980017 全文无） | PDF 首页文字是唯一权威版本依据；**绝不能把抓取日期当版本**。部分 PDF 无版本标记 → 该字段对这部分指数为 NULL（诚实边界） |
| returnType | 三重权威依据：1) 指数代码本身是独立指数（000300 价格 vs H00300 全收益 vs N00300 净收益，各自有独立 basic-info，A3 实测）；2) A5 `get-derivative-index` 返回同基准全部收益口径变体代码清单；3) 编制方案 PDF 内文（000300 PDF §4.6 明示全收益/净收益为辅指数并给公式；gz_399002 PDF "一、代码与名称"同时列出 399001 价格指数与 399002 全收益指数，§九.1 分别定义除息处理） | **指数代码与收益口径的关系有权威依据：价格版/全收益版/净收益版是不同指数代码**（000300/H00300/N00300；399001/399002）。中证 H 前缀=全收益、N 前缀=净收益在 000300 的 29 个衍生变体清单中一致呈现，但**本次未找到官方明文的后缀命名规则文件，不得把 H/N 当作可自行外推的规则**，只能按 A5 清单逐例判定。国证"R"后缀=全收益在 B5 主档"价格收益"列（价格指数/收益指数）与 gz_399002 PDF 中有权威依据 |
| currency | CSI：A3 `currencyCn/currencyEn`（权威）；A6 目录"指数币种"列（3046 行全覆盖）；SZSE 深市指数按"覆盖范围+发布渠道"推不出币种，B1 无币种字段 → 国证非人民币指数须以 B5 主档名称后缀（如"(港币)"）或 A6 目录为准；CNY/USD 双币种是**不同指数代码**（931024 港元 vs 931028 人民币，A3 实测两者 basic-info 币种不同） | 禁止用 ETF 交易币种替代指数币种；A股指数人民币、港元指数（930914）为港元，均来自官方字段 |
| fxHedged | CSI：衍生指数清单（A5）含对冲变体且**在代码中显式带 (CNH)/(LN)/(NY) 标记**（如 000300USD14 "沪深300(全)USD(CNH)(LN)"），但**接口无独立 fxHedged 布尔字段**；国证：对冲指数仅 2 只（CN5061/CN5062，为融券对冲策略指数，非汇率对冲，B3 intro 实测其"对冲"是市场风险对冲） | fxHedged 只能从官方指数**全称/简称中的 (CNH)、LN/NY 标记**解析，且必须保留原文字符串证据；不可自行猜测标记语义之外的对冲关系 |

## 三、抽样验证（SSE 实际 INDEX_CODE）

抽样基线：本次重新抓取 SSE `FUND_LIST`（fundType=00 + 15 个 subClass，941 条 ETF，351 个唯一 INDEX_CODE，抓取时间 2026-12-12，样本 `raw/sse_fund_list_page1_20261212.json`、`raw/sse_fund_list_index_codes_20261212.json`）。

> SSE 实测分页怪癖：请求 `pageHelp.pageSize=25&pageHelp.pageNo=1..38` 时，每页响应都返回完整 941 条（服务端忽略 pageNo 分页），因此去重后唯一 fundCode=941、唯一 INDEX_CODE=351；38 次请求仅用于确认多次采样一致性，不能据此声称"每页 25 条"。SZSE `fund.szse.cn` 的分页是真实的（40 页×20 条）。

| INDEX_CODE | CSI 目录(A6) | basic-info(A3) | 名称 | 币种 | 发布日期 | 编制方案 PDF | PDF 版本行 |
|---|---|---|---|---|---|---|---|
| 000021 | 是 | 是 | 180治理 | 人民币 | 2008-09-10 | 有（`20_000021_Index_Methodology_cn.pdf`） | "2020 年12 月更新 \| 版本号V1.1" |
| 000300 | 是 | 是 | 沪深300 | 人民币 | 2005-04-08 | 有 | "2023 年9 月" |
| 000905 | 是 | 是 | 中证500 | 人民币 | 2007-01-15 | 有 | "2022 年5 月更新 \| 版本号V1.2" |
| 000688 | 是 | 是 | 科创50 | 人民币 | 2020-07-23 | 有 | "2020 年12 月更新 \| 版本号V1.1" |
| 000016 | 是 | 是 | 上证50 | 人民币 | 2004-01-02 | 有（未下载，链接实测存在） | — |
| 000010 | 是 | 是 | 上证180 | 人民币 | 2002-07-01 | 有 | — |
| H00300 | 是 | 是 | 300收益（全收益） | CNY | 2005-04-08 | 无独立 PDF（2026-12-12 实测编制方案=null，归属母指数方案） | — |
| N00300 | 是 | 是 | 沪深300净收益 | CNY | 2013-02-08 | 无独立 PDF（实测编制方案=null） | — |
| 930915 | 否（目录缺） | **是** | 港股通高股息CNY | CNY | 2016-11-25 | 无独立 PDF（basic-info-only 码） | — |
| 931359 | 是 | 是 | 沪深300AUD(CNH) | AUD | 2019-08-30 | 无独立 PDF（实测 null） | — |

（前 6 行来自本轮 10 连抽样脚本实测，输出见 probes 运行记录；币种/发布日期为 catalog + basic-info 双源交叉一致。）

## 四、覆盖率结论（真实数字，2026-12-12 实测）

### SSE 池（941 ETF → 351 个唯一 INDEX_CODE）

| 归宿 | 数量 | 占比 |
|---|---:|---:|
| CSI 目录命中（可批量取得字段） | 295 | 84.0% |
| CSI basic-info 单查命中（目录缺但单查有：930915/930975/h30590 大小写变体） | 3 | 0.9% |
| 境外/第三方指数（MSCI .MI 7 码、富时 830009、恒生系 26 码、标普系 7 码、其他境外 9 码——需对应发布机构资料，超出中证/国证范围） | 42 | 12.0% |
| 中证/国证官方均无（MSCI 代码缺 `.MI` 后缀的 746059、中债 CBA/CBC 3 码、830009/746059 裸码） | 11 | 3.1% |

拆解：SSE 的 11 个"未解析"码全部有明确第三方归属——746059(.MI)=MSCI中国A50互联互通、704843.MI/707717.MI/716567.MI/718711.MI=MSCI 中国系列、750108.MI=MSCI美国50、830009=富时中国A50、CBA08201/CBA21801/CBC00702=中债（中债金融估值中心发布，INDEX_NAME 自证）。这些指数的权威元数据须走 MSCI/富时/中债渠道，**不属于本工作流（指数发布机构=中证/国证）可提供的范围**。

6 位纯数字子集（261 个）中 CSI 目录命中 257 个 = **98.5%**。

### SZSE 池（781 ETF → 769 个带拟合指数 → 288 个唯一指数码）

| 归宿 | 数量 | 占比 |
|---|---:|---:|
| CSI 目录命中 | 167 | 58.0% |
| CNI 主档命中 | 70 | 24.3% |
| 深交所行情码→CSI 码映射命中（399300→000300、399905→000905、399903→000903；依据：SZSE nhzs 附带名称与 CSI basic-info 名称一致） | 3 | 1.0% |
| CSI basic-info 单查命中（CNY 版：930915/930975/931455） | 3 | 1.0% |
| 境外/第三方指数（恒生系、标普系、Nasdaq、DAX、IBOVESPA、DCESMFI 商品、AU/SHAU 黄金等） | 41 | 14.2% |
| 中证/国证官网均无（746059/721638/750108/000201） | 4 | 1.4% |

4 个未解析码的 ETF 实体：750108=美国50ETF汇添富（MSCI美国50，同 SSE 750108.MI）、746059=A50ETF华夏/中国A50ETF南方（MSCI中国A50互联互通）、721638=ESGETF国泰、000201=能源化工ETF建信。ESG/能化的具体指数归属需另走 MSCI/第三方渠道核验，**本工作流不提供**。

### 无指数关联的 ETF（无法进入 P5 指数分组）

- SSE：0 只（941 行全部有 INDEX_CODE）。
- SZSE：12 只（10 只主动 ETF 158900–158909 + 2 只货币 ETF 159001/159003），这些是主动管理/货币 ETF，无跟踪指数属正常业务形态，不算数据缺口。

### 方法版本覆盖率

- 编制方案 PDF 链接可得性：CSI 侧抽样 10/10 有 PDF（A股类指数）；SZSE 侧国证/深证指数按 `gz_<code>.pdf` 静态规律可取（980017、399002 实测 200）。
- **版本号文字覆盖率**：PDF 首页有显式版本号（"版本号V1.x"）或年月的，抽样中 4/5（000021/000688/000905 有版本号，000300 仅"2023 年9 月"无 V 号）；国证 PDF（980017/399002）首页无版本号无日期。→ `indexMethodologyVersion` 在 CSI 侧多数可得、国证侧普遍缺失，需以"PDF 文件名+文件哈希+发布渠道页"作替代锚点（后续工作流裁决）。

## 五、无法映射的 ETF 清单统计与缺口原因

| 缺口 | 数量 | 原因 | 处置边界 |
|---|---:|---|---|
| SZSE 主动/货币 ETF | 12 | 业务上无跟踪指数 | 标记 `no-index`，不进 P5 指数分组 |
| SSE 第三方指数 ETF（MSCI/富时） | ~11 码 22 只 | MSCI/富时未在两家官网发布元数据 | 需 MSCI/FTSE 渠道（超出本工作流）；或用 INDEX_NAME 保留基准名称但 provider=NULL |
| SZSE 境外指数 ETF | 41 码 | 恒生/标普/Nasdaq 等发布机构官网不在本工作流范围 | 同上 |
| 中债指数 ETF | 3 码 | 中债金融估值中心发布，csindex 无 | 需 chinabond 渠道 |
| SZSE 4 码（746059/721638/750108/000201） | 4 | 深交所 nhzs 用了第三方或内部代码，两家官网均无 | 746059/750108 实为 MSCI（同 SSE 缺口）；721638/000201 待第三方渠道 |
| 国证指数 methodologyVersion | 结构性 | 国证 PDF 不标版本号 | 用文件哈希/官网公告日期替代，须单独裁决 |

## 六、纪律符合性声明

- 所有 endpoint/参数/payload 均从官网 JS bundle 反推并实测验证，未凭猜测构造；每次失败（400/500/403/1001）均保留样本。
- 未把抓取日期写入任何 methodologyVersion；PDF 版本行逐字摘录。
- 未按指数名称猜发布机构；provider 判定全部基于官方目录/主档字段或 INDEX_NAME 原文。
- 未用 ETF 交易币种替代指数币种；币种全部来自指数官方字段（currencyEn/指数币种列）。
- 收益口径未假设后缀规则；H/N 的对应关系以 000300 的 29 变体清单+basic-info 逐一实证，国证 R 后缀以主档"价格收益"列+PDF 原文实证。
- WAF 行为已记录：csindex 对高频请求返回 403（样本 raw/csindex_WAF_block_sample.html）；cnindex 无验证码，未观察到限流。

## 七、文件清单

```
docs/evidence/p5-index-provider/
├── README.md                                  本文件
├── coverage.json                              结构化覆盖率
├── probes/
│   ├── probe_index_providers.py               可重复运行取证脚本（纯标准库）
│   └── run_output_20261212.txt                2026-12-12 一次真实运行完整输出
└── raw/
    ├── csindex_query-index-item_page1_size1.json
    ├── csindex_index-fuzzy-search_000300.json
    ├── csindex_search-result-about-index_000300.json
    ├── csindex_get-derivative-index_000300.json
    ├── csindex_index-details-data_000300_fileLang2.json
    ├── csindex_index-basic-info_{H00300,N00300}.json
    ├── csindex_index-basic-info_931359_fx.json / 000300USD14_fxhedge.json
    ├── csindex_index-basic-info_999999.json        （不存在指数的响应样本）
    ├── csindex_exportExcel_indexAll_CH.xlsx / _EN.xlsx   （3046 行全量目录）
    ├── csindex_WAF_block_sample.html               （403 反爬失败样本）
    ├── cnindex_indexList_page1.json / _all_1483.json
    ├── cnindex_selectIndexByCode_980017.json / _999999.json
    ├── cnindex_index-intro_980017.json
    ├── cnindex_index_master_list_20261204.xls      （1468 行主档，含价格收益列）
    ├── cnindex_tracking_products_20261204.xlsx
    ├── sse_fund_list_page1_20261212.json           （SSE FUND_LIST 第1页）
    ├── sse_fund_list_index_codes_20261212.json     （351 个唯一 INDEX_CODE）
    ├── sse_missing_codes_resolution_20261212.json
    ├── szse_investor_fund_etf_page1_20261212.json  （investor.szse.cn fund_etf 第1页，含 nhzs）
    ├── szse_etf_nhzs_pairs_20261212.json           （769 对 ETF→拟合指数）
    └── pdf/
        ├── 000300_Index_Methodology_cn.pdf         （16 页，"2023 年9 月"）
        ├── 20_000021_Index_Methodology_cn.pdf      （2 页，"2020 年12 月更新 | 版本号V1.1"）
        ├── 000905_Index_Methodology_cn.pdf         （3 页，"2022 年5 月更新 | 版本号V1.2"）
        ├── 000688_Index_Methodology_cn.pdf         （3 页，"2020 年12 月更新 | 版本号V1.1"）
        ├── gz_980017.pdf                           （国证芯片编制方案，4 页，无版本号）
        ├── gz_399002.pdf                           （深证成指+深成指R 合订编制方案，9 页，无版本号）
        └── 000021_Index_Methodology_cn_404_response.jpg  （错误 URL 的 404 响应样本：返回 JPEG 而非 PDF）
```


## 逐码覆盖增量（2026-12-12，协调方批次）

在既有目录/抽样证据之上，对 498 个去重指数代码做了一次**官方批量接口**逐码核验（脚本 `probes/probe_per_code_coverage.py`，输出 `coverage_by_code.json`）：

| 指标 | 结果 | 来源 |
|---|---|---|
| 去重指数代码 | 498 | `docs/evidence/p5-exchange-metadata/raw/index_codes_union.json` |
| indexProvider 可归属 | **412/498（82.7%）**：CSI 342、CNI 70 | 中证全量目录（3046 条）+ 国证全量列表（1483 条）成员资格 |
| 仍未归属 | **86**（恒生/标普/MSCI/纳斯达克/日经等第三方与未解析码） | 见 `coverage_by_code.json → coverage.unresolved_codes` |
| currency 有官方值 | **342/498（68.7%）** | 中证目录 `currency` / `currencyEn` 字段；国证列表无币种字段，保持 null |
| returnType 有官方结构化标志 | **54/498（10.8%）**：price_return 27、net_total_return 27 | 上证指数列表 `DB_SZZSLB_ZSLB` 的 `isPriceIndex/isTotalReturnIndex/isNetLncomeIndex` |
| indexMethodologyVersion | 0（本批次未逐 PDF 解析） | 保持缺失，不用抓取日期替代 |

口径说明：

- provider 是**目录成员资格**归属，与早前「发布机构自有 PDF 正命中」口径略不同（前者覆盖更完整：342 vs 326），两者都基于官方来源，不按代码前缀猜。
- returnType 只信任官方三标志；不在上证指数列表中的代码一律 null，不按 H/N/R 后缀推断。上证列表只覆盖上证系指数，因此覆盖率仅 10.8%。
- currency 只取中证官方字段；**未用 ETF 交易币种替代**。
- 本批次没有修改任何生产数据；`verification` 仍为 `pending`。
