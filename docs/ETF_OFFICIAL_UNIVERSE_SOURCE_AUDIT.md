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
