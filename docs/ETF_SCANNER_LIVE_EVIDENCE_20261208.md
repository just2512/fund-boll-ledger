# ETF 扫描器真实数据证据（2026-12-08，本地 Claude Code 执行）

> 目的：把「只在本地可复现的真实数据证据」落成仓库文档，供远端 Agent 核验。原始大数据不提交（手册禁止提交数据文件；均附可复现命令）。
> 基线 main：f6dc595（本地执行时）。执行环境：Windows + WSL(Ubuntu) + OPPO Find N2R（USB adb）。
> 声明：本文件是证据记录，不等于阶段 PASS；P0/P1 的未决项见文末「未关闭」。

## 0. 必读的环境结论（复现前必须知道）

1. **本机 Node(undici) 到境内行情端点会优先解析不可达 IPv6**（如 `query.sse.com.cn` 的 AAAA `2400:8200:8000:110:…`、`push2his` 的 `2406:d440:…`），连接 10s 超时；而 curl（IPv4）/设备 ping（IPv4 `202.122.113.77` 14.6ms）正常。**所有本地 live 测试必须加 `NODE_OPTIONS=--dns-result-order=ipv4first`**，否则随机 `fetch failed`/`请求超时`。这是本机网络栈问题，不是代码 bug、不是源站故障。
2. **`@tauri-apps/plugin-http` 需 `npm install` 落到 node_modules**：`eastmoney-request.ts` 无条件静态 import 它，缺包会在 import 期直接 `Cannot find package`（PR #123 已在 package.json 声明 2.2.0）。
3. **Eastmoney `push2.eastmoney.com`/`push2his` 在本机与设备上间歇被 reset**（`other side closed`，`bytesRead=0`）；SSE/SZSE curl 稳定可达。

## 1. P0 真实容差敏感性（15 组）

- 命令：`ETF_TOLERANCE_LIVE=1 NODE_OPTIONS=--dns-result-order=ipv4first npx vitest run src/etf-screener/tolerance-sensitivity.live.test.ts`
- 结果：**1 passed**。源=Eastmoney push2his，adjustment=`none`，默认 `tolerance-v1`=1e-4，候选 EPS=`[5e-5, 1e-4, 2e-4, 5e-4]`。
- 样本：510300/159915/512880/510050/513100 × 日/周/月 = 15 组（价格量级 0.96→4.18；日线每只 1965 根、周 387/388、月 65）。
- 关键结论：**1e-4 处于分类高敏感区**。以 510300 日线（1965 根）为例：

| EPS | crossUp | crossDown | histogramUp | histogramDown | spreadNearZero |
|---|---|---|---|---|---|
| 5e-5 | 63 | 62 | 930 | 932 | 33 |
| **1e-4（默认）** | **57** | **54** | **885** | **879** | **51** |
| 2e-4 | 42 | 41 | 786 | 776 | 86 |
| 5e-4 | 11 | 16 | 551 | 531 | 224 |

放大 2× 穿越事件 −26%、柱体 −11%；放大 5× 穿越 −80%。其余 4 只同向同量级。

## 2. P1 官方名单差异（316 / 24）逐项对账

- 抓取（curl，绕过 undici reset）：SSE `commonSoaQuery.do?sqlId=FUND_LIST&fundType=00&subClass=01,02,03,04,06,08,09,31,32,33,34,35,36,37,38`（1 页全量，721KB / 941 只）；SZSE `fund.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1000_lf&TABKEY=tab1&selectJjlb=ETF&PAGENO=1..40`（781 只）。
- 抓取时间：2026-12-08 21:58 CST。Eastmoney 池：1430（来自本会话早前一次成功抓取；当前 clist 被 reset 无法重抓）。
- 用现有解析器（`parseSseEtfPage`/`normalizeSseEtfRow`/`parseSzseEtfPage`/`normalizeSzseEtfRow`）解析，316 条 official-only 全部命中官方解析（0 条未解析）。

### 316 official-only 按交易所官方分类字段

| 数量 | 交易所 | 官方分类 | assetClass |
|---|---|---|---|
| 127 | SSE | subClass **33** | cross_border（SSE 官方跨境宽泛类别；assetClass 不揭示底层） |
| 80 | SZSE | **股票基金** | stock |
| 48 | SZSE | 其它基金 | other |
| 22 | SSE | subClass 02 | bond |
| 19 | SZSE | 债券基金 | bond |
| 8 | SSE | subClass 06 | commodity（黄金） |
| 8 | SSE | subClass 32 | bond |
| 4 | SSE | subClass 37 | bond |

按代码前缀：159xxx 144、513xxx(跨境) 72、520xxx 46、511xxx(国债) 22、551xxx 12、518xxx(黄金) 8、526xxx 8、158xxx 3、510xxx 1。

### 24 eastmoney-only

**100% 确证为 SSE `subClass=05` 货币 ETF**（511600/511620/…/511990 全部出现在 subClass=05 查询；官方共 48 只货币 ETF）。官方默认查询主动排除货币类（`SSE_ETF_CURRENCY_SUBCLASS_CODES` 为 opt-in）。**不是真实缺口，是双方口径差异。**

### 80 只 SZSE 股票基金逐项核验（2026-12-08 追加）

对 80 条 SZSE「股票基金」official-only 逐项核对官方 `ssrq`（上市日期）与简称，结论：

- **80/80 全部是「港股/港股通/恒生/恒指/香港」跨境 ETF**（如 港股通科技、港股创新药、港股红利、恒生中国企业、恒生生物科技），**非港股 0 条**。
- 上市年份跨 2018–2026（2018:1 / 2021:7 / 2022:3 / 2023:2 / 2024:10 / 2025:34 / 2026:23），**不是「新上市滞后」**。
- **判定**：这 80 条不是"A 股股票 ETF 漏项"，而是 Eastmoney clist `b:MK0021,b:MK0022` 不覆盖的**跨境港股 ETF 段**。属于双方口径差异，不是真实缺口。

### 127 条 SSE subClass=33 权威定性（2026-12-09 追加）

- 权威依据：`src/etf-screener/official-classification.ts` 的 `SSE_SUBCLASS_CLASSIFICATION['33'] = { assetClass: 'unknown', marketScope: 'cross_border' }`，来源 URL = SSE 官方 `search_fund_2021.js`。即 **subClass 33 是 SSE 官方的「跨境宽泛类别」**。
- `assetClass: unknown` 是 SSE 宽泛跨境类别本身不揭示底层 stock/bond 的正常结果（代码注释：Broad cross-border SSE categories do not reveal the underlying asset class），**不是分类缺失或按名称猜测**。
- 原始数据核验：SSE 941 条中 subClass=33 共 **129 条**（其中 127 为 official-only，2 在 Eastmoney）；129 条里 **120 条名称含跨境关键词**（日经225/港股科技/恒指/中概/德国/法国/海外…），与官方 cross_border 映射相互印证。
- **判定**：127 条 = **跨境宽泛类别 ETF**，非分类缺失。未按名称单独定类；名称仅作交叉印证。

### 结论

316 official-only 的构成：**跨境类（127 SSE subClass=33 cross_border + 80 SZSE 港股ETF + 72 513xxx）**、债券(53)、黄金(8)、其它(48) —— 主要都是 Eastmoney clist `b:MK0021,b:MK0022` **不覆盖的跨境/债券/黄金/新发类别**；24 eastmoney-only 是官方默认排除的货币 ETF。**未据此推断任何上市/退市状态；listingStatus 仍 UNKNOWN。**

## 3. P1 App 原生 HTTP（真机）

- 设备：OPPO `b2b45b8f`（PGU110 / Find N2R），Windows adb=`D:\platform-tools\adb.exe`。
- 构建：WSL Ubuntu 用 `RUSTUP_HOME=D:\ProgramData\rustup CARGO_HOME=D:\ProgramData\cargo` 等工具链，`cargo tauri android build --apk --target aarch64 --ci`（含 `tauri-plugin-http 2.2.0`），产物 `app-universal-release.apk`（21MB）。
- 安装：release keystore 同签名 → `adb install -r` **Success**（原地升级，用户真实账本数据保留）。
- 实测：进入「ETF 扫描」→「手动刷新扫描」，真机显示
  `扫描失败：error sending request for url (https://push2.eastmoney.com/api/qt/clist/get?…pn=1&pz=100…)`
  —— `error sending request for url` 是 **reqwest 报错格式**（非浏览器 fetch 的 `TypeError`），坐实 `isTauri()=true` 走 native HTTP；错误如实展示，未伪装成功、未静默、未 fallback 缓存冒充。
- 网络层同设备对照：SZSE curl 200/0.40s；SSE curl 走不可达 IPv6 15s 超时；Eastmoney 两 host reset。

## 3.1 P1 设备官方源成功请求 + in-flight 取消（2026-12-09，PR #159 手动入口）

真机 `b2b45b8f` 装入含「核验交易所官方名单」按钮的 release APK（同签名 `adb install -r` 升级，用户数据保留），在「ETF 扫描 → 核验交易所官方名单」实测：

- **成功请求 PASS**：界面显示
  `核验成功：SSE 941条 / 1页；SZSE 781条 / 40页；跨所重复代码 0。获取时间 2026-12-09T05:39:07.238Z。此结果仅作来源核验，不代表证券在市状态，也未改变当前扫描池。`
  → 真机 `tauri-plugin-http`(reqwest) **同时成功抓取 SSE 941 + SZSE 781**。reqwest Happy Eyeballs 回落 IPv4 成功，而设备 curl 因 IPv6 超时失败——坐实 native HTTP 成功路径可用，不只是错误路径。
- **in-flight 取消 PASS**：重开「核验」启动抓取（SSE 1 页 + SZSE 40 页，约 15s 窗口），窗口内点「取消官方名单核验」，界面显示 `官方名单核验已取消；当前扫描池未改变。`，按钮复位、未写快照、未改扫描池。
  → 这是此前 UNKNOWN 的「设备真实中途取消」证据：AbortSignal 在 in-flight 原生请求上生效，状态正确回滚。
- 证据截图（本地）：`ou-check.png`（成功）、`cancel159.png`（取消）。

## 4. 未关闭（如实标注，不得改 PASS）

- **P0 默认 1e-4 正确性 = UNKNOWN**：缺 ground truth 和误判判据，未改默认值。
- **P1 listingStatus = UNKNOWN**：316/24 只做了官方分类归类，未核验逐项上市/退市状态。
- **P1 App 官方源成功请求 = PASS（2026-12-09 真机）**：SSE 941 + SZSE 781 均由 reqwest 成功抓取，见 §3.1。
- **P1 设备 in-flight 取消 = PASS（2026-12-09 真机）**：官方名单抓取窗口内取消生效、状态回滚，见 §3.1。
- **80 只 SZSE 股票基金覆盖差异 = 已核验**：80/80 全部为跨境港股 ETF，属于 Eastmoney clist 覆盖口径差异，不是 A 股股票 ETF 漏项；逐项依据见本节第 2 部分。

## 5. 复现命令

```bash
# P0 容差（15 组）
ETF_TOLERANCE_LIVE=1 NODE_OPTIONS=--dns-result-order=ipv4first npx vitest run src/etf-screener/tolerance-sensitivity.live.test.ts

# P1 官方名单（SSE+SZSE+Eastmoney；本机 clist 被 reset 时可能失败，保留失败证据）
ETF_OFFICIAL_UNIVERSE_LIVE=1 NODE_OPTIONS=--dns-result-order=ipv4first npx vitest run src/etf-screener/official-universe.live.test.ts
```
