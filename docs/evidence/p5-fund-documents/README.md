# P5 证据取证：基金管理人正式产品文件（工作流 B）

- 日期：2026-12-12
- 分支：`audit/p5-fund-documents-20261212`（HEAD `32bf83081eb44a8a556224ef264d516cebfd234c`，未改动代码）
- 目标：为沪深官方 ETF 池验证「基金管理人正式产品文件」能否批量、可追溯地提供
  `indexProvider / indexCode / indexMethodologyVersion / returnType / currency / fxHedged / strategyType / replicationMethod`

## 一、批量入口是否存在（全部实测，含 HTTP 状态）

### 结论：存在，且两条官方渠道合计覆盖沪深全部 ETF，可全自动批量取得。

### 1. 巨潮资讯网 cninfo（证监会指定信息披露网站，法定渠道）

- orgId 查询：`POST https://www.cninfo.com.cn/new/information/topSearch/query`（keyWord=基金代码）
  实测 `159915 → jjjl0000041 / 创业板ETF易方达`，HTTP 200
- 公告列表：`POST https://www.cninfo.com.cn/new/hisAnnouncement/query`
  关键参数 **`column=fund`**（`column=szse/sse` 均返回 0）
  实测 `159915` 共 511 条公告，`searchkey=招募说明书` 62 条、`产品资料概要` 33 条
- PDF 直链：`http://static.cninfo.com.cn/finalpage/<日期>/<公告ID>.PDF`，无登录无验证码，HTTP 200
- **边界**：`column=fund` 只收录深市基金。沪市代码（510300/513100/511010/518880…）topSearch 无结果、列表 0 条。
- 坑：JSON 为 GBK；静态 PDF 对 python-urllib 返回 204 空体，必须 curl/浏览器头。

### 2. 上交所官网 SSE

- 公告列表（官方接口，参数取自页面 JS `search_fundInformation_2021.js`）：
  `GET https://query.sse.com.cn/commonQuery.do?isPagination=true&type=inParams&sqlId=COMMON_PL_JJXX_JJGG_NEW_L&SECURITY_CODE=<代码>&DATE_DESC=1`
  实测 HTTP 200：510300 total=261、512000=132、588000=246、511010=230、518880=210、513100=999，
  每条含官方 PDF 相对路径 `/disclosure/fund/announcement/c/new/<日期>/<代码>_<日期>_<哈希>.pdf`
- PDF 直链：`https://www.sse.com.cn/disclosure/fund/announcement/c/new/...`，HTTP 200。
  受 **acw_sc__v2 JS 挑战**（返回内嵌 `arg1` 的 HTML）。挑战算法已在挑战页 JS 中解出并实现于 `probe_sse.py`
  （posList 重排 + 固定 mask 异步 XOR → cookie，重试即得 PDF）；`static.sse.com.cn` 同理。
- 实测失败的入口（记录备查）：`queryCompanyBulletinNew.do`（股票基金均 total=0）、
  `static.sse.com.cn/disclosure/listedinfo/...`（基金公告不走该目录，404）、`fund.sse.com.cn`（连接失败）。

### 3. 深交所官网 SZSE

- 按代码公告页：`http://www.szse.cn/disclosure/fund/etf/index.html?stock=<代码>`（公告表格动态加载，
  50 行公告随页面渲染返回；浏览器渲染或 Scrapling 可取）
- PDF 直链：`http://disc.static.szse.cn/disc/disk03/finalpage/<日期>/<uuid>.PDF`，无验证码，HTTP 200 实测
  （159915 更新招募说明书 2026-12-10，1,245,399 字节）。
- 与巨潮同文件互证：页数 143=143，首页文本一致 → 二选一即可。

### 4. 基金管理人官网

未逐一对接。产品资料概要末页均印管理人官网（如 `www.huatai-pb.com`）。交易所渠道已全覆盖，无必要逐家对接。

## 二、抽样字段表（13 只，含全部 7 只指定代码）

每字段完整证据（文件 URL/版本/页码/原文摘录）见 `samples/<代码>_*.txt` 与 `coverage.json`。

| ETF | indexProvider | indexCode | indexMethodologyVersion | returnType | currency | fxHedged | strategyType | replicationMethod |
|---|---|---|---|---|---|---|---|---|
| 510300 华泰柏瑞沪深300 | 中证指数有限公司（招书p9） | 缺（仅名称） | 缺（指向csindex网站） | 价格指数（p51） | 人民币 | 不适用（非跨境） | 被动（p48跟踪目标） | 完全复制（p48「主要采取完全复制法」） |
| 159915 易方达创业板 | 深圳证券信息有限公司（p3 www.cnindex.com.cn） | 缺 | 缺 | 未明示口径（MISSING，文件只写「标的指数收益率」） | 人民币 | 不适用 | 被动 | 完全复制（概要p2） |
| 159919 嘉实沪深300 | 中证指数有限公司（p7释义） | 缺 | 缺 | 价格指数（p78「派许加权综合价格指数」） | 人民币 | 不适用 | 被动 | 完全复制（p75） |
| 159922 嘉实中证500 | 中证指数有限公司（p7） | 缺 | 缺 | 价格指数（p82「派许加权综合价格指数」） | 人民币 | 不适用 | 被动 | 完全复制（p79） |
| 159949 华安创业板50 | 深圳证券信息有限公司（p2） | 缺 | 缺 | 价格指数（p2「派氏加权法」） | 人民币 | 不适用 | 被动 | 完全复制（p2「主要采用完全复制法」） |
| 159920 华夏恒生 | 恒生指数有限公司（p16） | 缺 | 缺 | 基准=经人民币汇率调整的恒生指数收益率（概要p2）；指数本身口径未明示=MISSING | **港币**（p16「恒生指数以港币计价」） | 基准含汇率项、未见对冲操作（p19） | 被动（p9「被动跟踪标的指数」） | 复制法+替代性策略（p17） |
| 159941 广发纳指100 | NASDAQ OMX 集团（p10/p58清单含目标指数代码 **NDX**） | NDX（申购赎回清单p58） | 缺 | 基准=经汇率调整后的标的指数收益率（p22）；总收益口径未明示 | 美元（p4「投资于…以美元计价的金融工具」） | 基准含汇率调整，无对冲表述 | 被动（p3） | 完全复制（p3/p14） |
| 513100 国泰纳指100 | NASDAQ OMX 集团（p11释义） | 缺 | 缺 | **总收益指数收益率+经汇率调整**（p21） | 美元（同上型态表述） | 基准含汇率调整（p21）；汇率风险章无对冲操作（p18） | 被动（p5） | 完全复制（p5/p11） |
| 511010 国泰上证5年国债 | 中证指数有限公司（p8释义） | 缺 | 缺 | **净价指数收益率**（p34明示） | 人民币（债券币种人民币，p3） | 不适用 | 被动（指数基金，p32） | **优化抽样复制**（p4/p8/p32） |
| 518880 华安黄金 | 非指数基金：上海黄金交易所 Au99.99（p2/p7） | 不适用 | 不适用 | 基准=国内黄金现货价格收益率（Au99.99，p59） | 人民币（Au99.99以人民币计价） | 不适用（商品ETF；文件列「汇率风险」仅指境外金价敞口） | 商品被动（黄金现货合约≥90%，p2） | 不适用（持有现货合约非复制） |
| 512000 华宝券商 | 中证指数有限公司（p2 www.csindex.com.cn） | 缺 | 缺 | 未明示口径=MISSING | 人民币 | 不适用 | 被动 | 复制法+替代性策略（p40） |
| 588000 华夏科创50 | 上交所+中证指数体系（文件仅称「上证科创板50成份指数」；发布机构原文未具名=部分MISSING） | 缺 | 缺 | 基准=上证科创板50成份指数收益率（招书p67）；口径未明示 | 人民币 | 不适用 | 被动 | 完全复制（p63「主要采取完全复制法」） |
| 561550 华泰柏瑞中证500增强 | 中证指数有限公司（p2/p45） | 缺 | 缺 | 基准=标的指数收益率（p45）；口径未明示 | 人民币 | 不适用 | **增强**（p41「定量投资模型…力争实现超越业绩比较基准」多因子alpha模型） | 不适用（增强非复制；控制跟踪误差前提下主动偏离） |

字段判定原文摘录全部落盘于 `samples/`（页码+原文）；脚本运行记录见 `probes/run_probe_*.txt`。

## 三、可批量性结论

**能批量：约 1722 只 ETF 可自动取得同类正式文件。**

- 深市：巨潮 `column=fund` + topSearch orgId，纯 HTTP JSON + PDF 直链，无登录。
- 沪市：SSE `COMMON_PL_JJXX_JJGG_NEW_L` 接口 + PDF 直链（需解 acw_sc__v2 挑战，算法已固化在 `probe_sse.py`）。
- 无需人工逐只下载；未见验证码/封禁（礼貌限速建议 1s/请求）。
- 每只 ETF 取「最近一期招募说明书 + 最近一期产品资料概要」两个文件即可覆盖 8 字段中的 6 个。

**天然缺口（非渠道问题，是基金文件本身不含）：**
1. `indexCode`：招募书只写指数名称；仅 159941 在申购赎回清单出现 `NDX`。要代码需接中证指数/国证指数/恒指官网（另源）。
2. `indexMethodologyVersion`：基金文件只引用「编制方案详见发布机构网站」，无版本号。属指数机构文件字段。
3. `returnType` 口径：A股宽基/行业 ETF 多数只写「标的指数收益率」，价格/全收益需指数机构文件或指数代码后缀（如 H00300 全收益）补证；本次 4 只明示（价格/净价/总收益）。
4. 上交所科创50（588000）招募书未具名指数发布机构（仅「指数编制机构」泛称）；发行机构需另行从指数官网补证。

## 四、目录说明

- `README.md` 本文件
- `coverage.json` 结构化覆盖率（13 只 × 8 字段，含原文出处）
- `probes/probe_cninfo.py` 巨潮批量取证脚本（可重复运行，实测通过）
- `probes/probe_sse.py` 上交所批量取证脚本（含 acw_sc__v2 挑战求解，实测通过）
- `probes/run_probe_*.txt` 一次真实运行输出
- `samples/<代码>_<基金名>_excerpt.txt` 每只 ETF 的关键页摘录（页码+原文，非整 PDF）

## 五、纪律声明

- 未按名称推断 strategyType/replicationMethod：561550 的「增强」、511010 的「优化抽样复制」均取自投资策略章节原文；518880 判「商品非指数」取自「黄金现货合约≥90%」原文。
- 未把 ETF 交易币种当指数币种：159920 记港币（指数计价原文）、513100/159941 记美元（标的资产计价原文）。
- 未把抓取日期当 methodologyVersion：该字段全部标 MISSING。
- 上交所官方 PDF 已下载落盘于 `probes/samples/`（510300 招募书+概要、588000 概要等），仅作取证底稿，未批量入库。


## 全池公告可用性（2026-12-13，协调方批次）

对当前官方池 **1719 只 ETF**（SH 941 + SZ 778）逐一查询官方公告列表，回答“正式文件是否可检索”，**不下载 PDF、不解析正文**。脚本：`probes/probe_full_pool_availability.py`；输出：`full_pool_availability.json`。

| 指标 | 结果 |
|---|---|
| 检查只数 | **1719 / 1719** |
| 有「招募说明书」 | **1719 / 1719（100%）** |
| 有「产品资料概要」 | **1718 / 1719（99.94%）** |
| 两者都有 | **1718 / 1719** |
| 均为空 | 0 |
| 查询失败 | **0** |
| 分交易所 | SH 941/941 两者都有；SZ 777/778 两者都有 |

唯一缺「产品资料概要」的是 `158067`（万家创业板金融科技ETF，仅检索到招募说明书）。

来源：沪市 `query.sse.com.cn/commonQuery.do?sqlId=COMMON_PL_JJXX_JJGG_NEW_L&TITLE=...`；深市 `www.cninfo.com.cn/new/hisAnnouncement/query?column=fund&searchkey=...`。

边界（不得外推）：

- 本批次只证明**公告可检索与官方 PDF 链接存在**，不代表已逐份下载并抽取字段。
- `strategyType` / `replicationMethod` 的全池字段覆盖仍未完成；现有字段证据仍是样本级（13 只逐字段带页码原文）。
- 因此 P5 元数据仍不能标 PASS；本证据只消除了“文件是否存在/可批量获取”这一层不确定性。
