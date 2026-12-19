# ETF 官方证券池来源调查（P1）

> 状态：调查进行中；本文件记录来源发现，不代表官方自动化数据接口已接入或 P1 已通过。  
> 调查日期：2026-12-06  
> 最新复核基线：main SHA `4923f434ce6a701b3570615b0c2c357ee8269df5`（PR #25/#26 合并后）  
> 初始调查基线：PR #22 merge SHA `368a4e40bf7841b569940bbc0913be162f6dc0c1`

## 目标与边界

为现有 ETF 证券池解析器寻找可复现的上交所、深交所官方来源，核验完整性、分页、在市状态和元数据字段。东方财富 clist 当前约 1430 条的实测结果只作临时数据源，不替代交易所官方证券池。

本调查只处理 ETF P1，不扩展股票池，不启用 BaoStock，不改行情复权口径，不接触基金账本，也不新增定时抓取或后台任务。

## 已发现的官方入口

### 上交所

- 官方 ETF 列表页：<https://www.sse.com.cn/assortment/fund/etf/list/>
- 官方基金列表页（ETF 分类）：<https://www.sse.com.cn/assortment/fund/list/?type=5>
- 上交所 ETF 专栏：<https://www.sse.com.cn/assortment/fund/>

2026-12-06 的公开页面索引结果可见 ETF 列表表格数据，包括基金代码、扩位简称和管理人；ETF 列表页同时展示主动/被动、股票/债券/跨境/商品等分类入口。基金列表页的 ETF 分类结果也可见证券代码、扩位简称、ETF 细分类型和基金管理人。

但此前 Windows 直接 HTTP 检查显示 ETF 列表页原始 HTML 只有分类控件和空表格骨架，未包含样本代码；因此搜索引擎可见的渲染表格不能直接证明原始 HTML 可供稳定解析。实际数据模块、XHR URL、参数、分页和总数字段仍待浏览器网络请求追踪。

参考页面：
- <https://www.sse.com.cn/assortment/fund/etf/list/>
- <https://www.sse.com.cn/assortment/fund/list/?type=5>

### 深交所

- 官方投资者基金入口：<https://investor.szse.cn/fund/dynamic/index.html>
- 官方 ETF 列表入口：<https://investor.szse.cn/fund/marketdata/etf/index.html>
- 官方基金市场数据目录：<https://investor.szse.cn/market/periodical/index.html>

官方入口导航明确列出“ETF列表”，但目前检索到的 ETF 列表页仍需前端报表模块加载数据；此前原始 HTML 仅发现 `data-s-catalog-id="fund_etf"` 和空 `data-s-data-url` 报表容器，尚未取得可复现的真实 XHR 请求。先前猜测的 `www.szse.cn/api/report/ShowReport?SHOWTYPE=JSON&CATALOGID=1945` 返回 50x，不能继续当作有效接口。

深交所公开技术资料明确区分本市场股票 ETF、跨市场股票 ETF、跨境 ETF、债券 ETF、黄金 ETF、货币 ETF、商品期货 ETF 等证券类别；这些类别定义可辅助分类，但不能替代当前在市证券列表。

参考页面与资料：
- <https://investor.szse.cn/fund/dynamic/index.html>
- <https://investor.szse.cn/fund/marketdata/etf/index.html>
- <https://investor.szse.cn/marketServices/technicalservice/interface/P020260918540945321375.pdf>

## 当前结论

| 来源 | 官方入口可达 / 可检索 | 原始数据接口已定位 | 完整在市证券池已复现 | 当前状态 |
|---|---|---|---|---|
| SSE | 是 | 否 | 否 | UNKNOWN |
| SZSE | 是 | 否 | 否 | UNKNOWN |
| Eastmoney clist | 已有约 1430 条历史实测 | 是 | 当前源持续可用性未证明 | 临时来源；不替代官方池 |

## 下一步调查任务

1. 使用可观察浏览器网络面板访问 SSE ETF 列表页，记录实际 XHR/fetch 请求的完整 URL、方法、query/body、请求头中必要的非敏感字段、响应结构和分页参数；不得猜测 sqlId。
2. 对 SZSE ETF 列表页执行相同追踪，定位报表模块实际加载的脚本和请求 URL；不得把 50x 的旧猜测接口作为数据源。
3. 对两个来源分别保存原始响应样本及抓取时间，核验总数、分页边界、空页、重复代码、市场标识、名称和上市状态。
4. 对比 SSE / SZSE 样本代码与 Eastmoney clist，调查沪深跨市场 ETF 的归属规则，避免因交易所归属与基金跟踪市场混淆而重复或漏项。
5. 在来源可复现前，保持 P1 官方证券池 UNKNOWN / BLOCKED；不得将分类规范、页面可达或搜索引擎渲染结果升级为 PASS。

## 明确禁止

- 不以名称、代码前缀或历史名单推断当前在市状态。
- 不将搜索引擎索引表格当作已验证的原始 API。
- 不用 Eastmoney clist 替代交易所官方证券池验收。
- 不启用 BaoStock、股票池或股票复权功能。
- 不添加定时扫描、后台调度、GitHub Actions schedule 或飞书推送。


## 2026-12-06 后续公开页面复核

- SSE 官方 ETF 列表页的搜索索引摘要可见证券行（例如 581000、581010 等），基金列表 ETF 分类页的索引摘要也可见代码、扩位简称、细分类型和管理人。
- 对同一 SSE ETF 列表页执行直接页面打开后，正文只显示分类入口与导航，未呈现证券行或数据请求信息。搜索索引摘要与可直接复核页面内容不一致，不能据此断言搜索摘要来自当前可复现的 XHR，也不能将其当作接口原始响应。
- 因此新增证据只证明官方页面在某些索引渲染路径下能呈现 ETF 行，不证明 API URL、方法、参数、分页、总数或当前完整在市列表。SSE 接口仍 UNKNOWN。
- SZSE 仍未取得可复现的真实 XHR URL / 请求体 / 响应及分页证据；保持 UNKNOWN。
- 本次复核未修改扫描器数据源、解析器或默认证券池，也未把搜索引擎渲染结果提升为 PASS。

## 2026-12-06：SZSE ETF 列表接口实测增量

本节修正此前“SZSE 官方 ETF 列表接口尚未定位”的结论。只更新已取得真实请求证据的部分，不将其扩大为沪深完整证券池 PASS。

### SZSE 官方页面与请求链

- 官方 ETF 列表入口：<https://fund.szse.cn/marketdata/etf/>
- 页面直接请求：HTTP 200，HTML 10,660 bytes；原始 HTML 含 `data-s-catalog-id="1000_lf"` 与 `curCatalogId = '1000_lf'`，数据容器为 report 模块动态加载。
- 已复现数据接口：`https://fund.szse.cn/api/report/ShowReport/data`
- 请求方法：GET
- 请求参数：
  - `SHOWTYPE=JSON`
  - `CATALOGID=1000_lf`
  - `TABKEY=tab1`
  - `selectJjlb=ETF`
  - `PAGENO=1..40`
- 请求 Referer：`https://fund.szse.cn/marketdata/etf/`
- 首页面响应：HTTP 200，`application/json`；metadata 返回 `subname=2026-12-04`、`pagecount=40`、`recordcount=781`、`pagesize=20`、`pageno=1`。
- 全分页复核：40/40 页请求成功；第 1–39 页各 20 条，第 40 页 1 条；累计 781 条、781 个唯一证券代码、无重复；所有记录 `jjlb=ETF`；各页 metadata 的快照日期、总页数和总记录数保持一致。
- 代码和名称分别从 `sys_key`、`jjjcurl` 字段中的 HTML 链接 / `<u>` 文本提取。其他可见字段包括基金类别、投资类别、上市日期、当前规模、管理人和净值详情入口；其中 `dqgm` 是带 HTML 链接的规模文本，单位尚未核验；`zxjjjz` 是净值详情链接参数，不是净值数值。
- 非 Origin 请求未观察到 `Access-Control-Allow-Origin`；尚未从 Tauri WebView 的实际 origin 做 CORS 验证。官方页面与 API 同源，但应用运行时跨源访问能力仍 UNKNOWN。Native HTTP 当前仍未具备已验收实现，故本次不接入产品运行时。

### 结论修正

| 来源 | 官方入口 | 真实数据请求 | 分页完整性 | 当前结论 |
|---|---|---|---|---|
| SSE | 可达 | 未定位 | 未验证 | UNKNOWN |
| SZSE fund portal | 可达 | 已定位并实测 | 781/781、40/40 页 | 接口响应完整性 VERIFIED；当前在市语义及产品运行时接入仍 UNKNOWN |
| Eastmoney clist | 已有历史实测 | 已定位 | 约 1430 条历史样本 | 临时来源，不替代交易所官方池 |

**P1 整体继续 IN_PROGRESS / UNKNOWN。** 当前仅证明 SZSE ETF 列表页对应接口可复现并完整翻页；尚未证明该 781 条记录的在市状态语义、退市剔除规则、跨市场 ETF 归属，以及与 SSE 池合并后的沪深完整性。

### 下一步

1. 继续追踪 SSE ETF 分类页的浏览器实际请求，不能用搜索索引摘要代替原始响应。
2. 以 SZSE 上市 / 终止上市公告抽样核对 ETF 列表的当前在市语义。
3. 评估 Tauri Native HTTP 或其他已批准的同源访问方案；未完成前不把该接口接入 WebView。
4. 保持 BaoStock 未启用，不扩展股票池，不改变行情复权口径。



## 2026-12-06：SSE 官方 ETF XHR 捕获及全量分页复核

本节修正此前“SSE ETF 数据接口未定位”的结论；原先 UNKNOWN 仅对未捕获接口的阶段有效。

### SSE 页面与脚本证据

- 官方 ETF 列表页：<https://www.sse.com.cn/assortment/fund/etf/list/>
- 浏览器实际加载脚本：<https://www.sse.com.cn/xhtml/home/2021public/querySearch/search_fund_2021.js?v=ssesite_V3.8.5>
- 浏览器 Network 捕获到页面实际请求：`https://query.sse.com.cn/commonSoaQuery.do`
- SQLID：`FUND_LIST`，返回 JSONP，数据在 `pageHelp.data`，分页元数据在 `pageHelp`。
- 页面脚本明确包含 ETF 分类值与 `etfApType` 分组；浏览器实际捕获的主动股票 ETF 请求参数为：
  - `fundType=00`
  - `subClass=01,03,08,09,31`
  - `etfApType=1`
  - `pageHelp.pageSize=25`
  - `pageHelp.pageNo=1`
- 主动 ETF 子集返回 9 条，证券代码为 581000、581010、581020、581030、581050、581060、581070、581080、581090。

### SSE 全量 ETF 查询复核

使用页面脚本中的完整 `subClass` 集合，执行同一 `FUND_LIST` 接口请求，省略 `etfApType` 限制，分页获取全量列表：

- `fundType=00`
- `subClass=01,02,03,04,06,08,09,31,32,33,34,35,36,37,38`
- `pageHelp.pageSize=25`
- `pageHelp.pageNo=1..38`
- 返回总数：941
- 总页数：38
- 页大小：第 1–37 页各 25 条，第 38 页 16 条
- 全分页实际取得 941 条、941 个唯一证券代码，无重复；每条记录 `fundType=00)，且 `etfApType` 均为 0 或 1。
- 分类统计：`etfApType=0` 共 932 条，`etfApType=1` 共 9 条；主动 ETF 子集的 9 个代码全部包含于全量结果。
- 可用字段包括 `fundCode`、`secNameFull`、`fundAbbr`、`subClass`、`etfApType`、`fundManager`、`companyName`、`listingDate`、`TRUSTEE_NAME`、`INDEX_NAME`、`INDEX_CODE`。

### 沪深两所官方列表合并核对

| 来源 | 返回条数 | 分页 | 唯一代码 | 重复 |
|---|---:|---:|---:|---:|
| SSE `FUND_LIST` | 941 | 38/38 | 941 | 0 |
| SZSE `CATALOGID=1000_lf` | 781 | 40/40 | 781 | 0 |
| 合并 | 1,722 | 78 页 | 1,722 | 0 |

SSE 与 SZSE 两个集合的证券代码交集为 0，合并后 1,722 个唯一代码。SZSE 接口返回的 `subname` 为 2026-12-04；SSE 数据以 2026-12-06 实测请求日记录。

### 状态边界

- **官方接口追踪及分页完整性：PASS。** 两所官方页面的真实请求、参数、JSON/JSONP 结构、分页总数、唯一代码和跨所交集均已实测。
- **当前在市语义：仍需公告抽样核验。** 两个列表返回上市日期等字段，但未提供独立的退市状态字段；本次不声称已验证全部退市剔除规则。
- **产品运行时接入：UNKNOWN。** SSE 请求在官方页面 origin 下可成功；尚未验证 Tauri WebView origin。SZSE 也尚未验证应用 origin 的 CORS。Native HTTP 仍无已验收实现。
- **P1 不因接口发现而自动等同于产品集成完成。** 后续按执行手册继续做在市语义核验与受控接入，不启用 BaoStock，不改变股票复权规则。

### 补充边界：日期与 P1 剩余验收项

- SSE 全量请求于 2026-12-06 执行；SZSE metadata 的 `subname` 为 2026-12-04。两者合并的 1,722 个唯一代码用于接口发现和代码交集核对，不代表同一有效时点的同步证券池。
- P1 尚未完成：东方财富与官方名单差异清单、交易所分类归一化、货币默认排除规则、在市 / 退市状态来源、名称 / 分类 / 新增 / 退市回归样本，以及指数基准元数据来源证据。
- 因此本审计只将“两所官方接口请求及分页完整性”标为 PASS，不将 P1 整体标为 PASS。


### 字段级核验与不可推断项

| 字段 | SSE `FUND_LIST` | SZSE `ShowReport/data` | 处理边界 |
|---|---|---|---|
| 证券代码 / 名称 | `fundCode`、`fundAbbr`、`secNameFull` | `sys_key`、`jjjcurl`（HTML 链接文本） | 可解析；保留原始字段 |
| 基金类别 / 分类 | `fundType`、`subClass`、`etfApType` | `jjlb`、`tzlb` | 保留原始代码 / 标签；标准化映射待单独验收 |
| 上市日期 | `listingDate` | `ssrq` | 可解析；日期格式不同 |
| 管理人 | `companyName`、`fundManager`、`TRUSTEE_NAME` | `glrmc` | 可解析；字段语义分别保留 |
| 指数基准 | `INDEX_CODE`、`INDEX_NAME` | 当前列表响应未见对应字段 | SSE 可取代码 / 名称；指数提供方、方法版本等仍缺 |
| 当前规模 | 当前列表响应未见统一可用数值字段 | `dqgm` | 仅保留原始链接文本；单位和数值口径待核验 |
| 净值 | 当前列表响应未见可直接使用的统一字段 | `zxjjjz` | 该字段是详情链接参数，不是 NAV 数值 |
| 货币分类 | 未见可确认字段 | 未见可确认字段 | UNKNOWN；不得从代码或名称猜测 |
| 在市 / 退市状态 | 未见独立状态字段 | 未见独立状态字段 | UNKNOWN；不得仅因出现在列表就生成显式状态值 |

SSE 的 `INDEX_CODE` / `INDEX_NAME` 可用于基准身份的部分填充；SZSE 当前列表接口未提供对应指数字段。两所数据均不提供足以独立证明货币分类或退市状态的字段。

## 2026-12-06：货币 ETF 可选纳入及 Eastmoney 差异复核

### 官方分类证据

- 默认 SSE 查询使用 15 个非货币 `subClass`：`01,02,03,04,06,08,09,31,32,33,34,35,36,37,38`，返回 941 条 / 38 页。
- 另行请求 `subClass=05,07` 返回 24 条 / 1 页，24 条全部为 `subClass=05`、`etfApType=0`；`subClass=07` 返回 0 条。
- 这 24 条的官方简称 / 全称均对应货币 ETF / 货币基金类别；代码集合与此前成功取得的 Eastmoney-only 24 条完全一致。
- 使用默认 15 类加 `subClass=05` 的 SSE 查询，全量结果为 965 条 / 39 页 / 965 个唯一代码；分类计数为 956 条 `etfApType=0`、9 条 `etfApType=1`。
- 因此，默认池排除 `subClass=05`，显式启用货币时再加入 `05`；不把无记录的 `07` 加入查询。解析器 PR #34 已提供默认查询、货币单独查询和显式合并查询，并将 SSE `subClass=05` 标为 `money_market`。

### 与 Eastmoney clist 的集合差异

此前成功的同日 Eastmoney clist 实测为 1,430 条。按证券代码集合核对：

| 对比口径 | 官方集合 | Eastmoney | 交集 | 官方独有 | Eastmoney 独有 |
|---|---:|---:|---:|---:|---:|
| 默认排除货币 | 1,722 | 1,430 | 1,406 | 316 | 24 |
| 显式纳入货币 | 1,746 | 1,430 | 1,430 | 316 | 0 |

- 默认口径下 Eastmoney-only 的 24 个代码与 SSE `subClass=05` 完全一致；显式纳入货币后，Eastmoney-only 降为 0。
- 仍有 316 个官方代码不在 Eastmoney clist 结果中：SSE 169 个、SZSE 147 个。SSE 官方独有项按 `subClass` 计数：`33=127`、`02=22`、`37=4`、`06=8`、`32=8`。这 316 项仍需核验分类、当前在市语义及 Eastmoney 过滤范围，不得直接删除。
- 772 个名称差异来自把 SSE `fundAbbr`（简称）与 Eastmoney `f14`（展示名称）直接比较，不是已确认的名称冲突；需用 `secNameFull`、SZSE 官方名称及别名归一后再判断。
- 生成的本地差异文件：`dist-etf-screener/official-universe-diff.json`（仅本地审计产物，不提交数据快照）。后续 Eastmoney 重拉遇到代理连接中断；上述 1,430 条比较使用此前成功的同日实测及保存的差异结果。

### P1 结论更新

- 官方接口定位、分类参数识别、全分页和货币可选查询：PASS。
- Eastmoney 差异清单已生成，但 316 个官方独有代码仍未解释；名称别名、在市 / 退市状态、货币分类回归和 Tauri 运行时接入仍待完成。
- P1 整体保持 IN_PROGRESS；不得把官方接口追踪 PASS 扩大为证券池整体 PASS。

## 2026-12-19：生产官方 ETF 池实盘复核

本节记录当前分支（基线 main `87fd6e2`）对生产官方 ETF 池链路及两所页面的独立复核；不修改既有历史结论。

- **SSE 页面与请求**：官方 ETF 列表页 `https://www.sse.com.cn/assortment/fund/etf/list/` 加载 `/xhtml/home/2021public/querySearch/search_fund_2021.js`；脚本确认 `commonSoaQuery.do`、`sqlId=FUND_LIST`、`fundType=00`、`subClass=01,02,03,04,06,08,09,31,32,33,34,35,36,37,38`。本次实测请求 HTTP 200，响应 `pageHelp.pageSize=946, pageCount=1, total=946`，946 个唯一代码（与请求参数中的 `pageHelp.pageSize=25` 不同，解析器按响应元数据校验通过）；默认查询排除 `subClass=05` 货币 ETF。
- **SZSE 页面与请求**：官方 ETF 列表页 `https://fund.szse.cn/marketdata/etf/` 当前 `data-s-catalog-id="fund_etf"`、`curCatalogId='fund_etf'`；页面真实报表 `CATALOGID=fund_etf&SHOWTYPE=JSON&TABKEY=tab1` 返回 `subname=2026-12-18, pagesize=10, pagecount=79, recordcount=784`，784 个唯一代码。生产主名单同时使用官方基金列表报表 `CATALOGID=1000_lf&TABKEY=tab1&selectJjlb=ETF`（`PAGENO=1..40`，`pagesize=20`，同快照日期 2026-12-18，784 个唯一代码），再用 `fund_etf` 的 `nhzs` 补充指数代码；两者代码集合一致，`fund_etf` 不替代主名单分类/上市日期/基金简称。
- **生产入口实测**：`fetchOfficialEtfScanUniverse` 在带内存 supplement cache 的真实请求下取得 1,727 行扫描池（SSE 946 + SZSE 781，已按源分类排除 SZSE 3 只货币市场基金），1,727 个唯一代码，`instrumentStatus` 全为 `unknown`；SZSE 772 只映射到指数代码，9 只无指数代码（不计 3 只被排除的货币基金），单次耗时约 18.9 秒；`benchmark.verification` 保持 `pending`，未推断在市状态。
- **与东方财富交叉核对边界**：2026-12-19 通过 Android 真机 ADB curl 可取得 clist 第 1 页 HTTP 200 且 `data.total=1437`，但后续分页请求反复 `Empty reply from server`，未取得完整 1,437 行快照；历史 2026-12-08 完整报告（SSE 941 / SZSE 781 / Eastmoney 1430，official-only 316、eastmoney-only 24）保留为历史证据，不作为 2026-12-19 同期结论。本次完整东方财富差异核对标记 **MISSING / UNKNOWN**，未用未完成分页生成差异结论。
- **边界**：`scripts/etf-screener/fetch-universe.mjs` 仍为东方财富静态快照脚本；生产手动扫描使用官方 `fetchOfficialEtfScanUniverse` 链路。本次未改变 MACD、历史行情、缓存、Provider 或账本逻辑；`fetchOfficialEtfUniverse` 的每个分页响应现在显式拒绝非 2xx HTTP 状态后再解析，并补充了非 2xx、分页元数据变化、提前空页和非分页 SSE 封套回归测试。
