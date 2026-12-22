# P1 官方 ETF 名称变更证据（2026-12-22）

- 工作树：`D:\worktrees\fund-p1-name-change-20261222`（分支 `audit/p1-name-change-20261222`，基线 `origin/main=00b75ac71c612fc4839d71bb83e9d82269721599`）
- 目标：核实既有 159193 样本的真实官方证据，并补充新的真实基金名称变更样本
- 边界：只访问官方公告/官方基金列表接口；未请求行情报价/历史接口，未设置 live 行情环境变量

## 一、既有样本 159193 核实结论：真实

### 1. 2026-05-06 公告（变更前）

- URL：`http://static.cninfo.com.cn/finalpage/2026-05-06/1225274713.PDF`
- 实测 2026-12-22：HTTP 200，143,421 字节，`%PDF-` 开头
- SHA256：`c291c0d498ee096b2ed25bd8dcea271e63be5d718be5d33a6ae1a412b47a28bf`
- 标题（PDF p1）：`关于银华国证新能源电池交易型开放式指数证券投资基金上市交易提示性公告`
- 原文摘录（PDF p1）：`场内简称：新能源电池ETF 银华，代码：159193`
- 落款日期：2026 年 5 月 6 日

### 2. 2026-09-21 公告（名称变更）

- URL：`http://static.cninfo.com.cn/finalpage/2026-09-21/1225572013.PDF`
- 实测 2026-12-22：HTTP 200，70,653 字节，`%PDF-` 开头
- SHA256：`25b439046dfe0c5cdc2ed42f35743f2c81f8f259a7c7ac3f8f794f26b2c74681`
- 标题（PDF p1 / 巨潮元数据）：`银华基金管理股份有限公司关于旗下部分基金变更基金名称并修订基金合同等法律文件的公告`
- 原文摘录（PDF p1）：`场内简称由“新能源电池ETF 银华”变更为“储能电池ETF 银华”，基金代码保持不变。`
- 同时明确基金全称由 `银华国证新能源电池交易型开放式指数证券投资基金` 调整为 `银华国证储能电池交易型开放式指数证券投资基金`，自 2026-09-21 起生效
- 落款日期：2026 年 9 月 21 日
- 巨潮元数据查询（`POST https://www.cninfo.com.cn/new/hisAnnouncement/query`，`column=fund`，`stock=159193,jjjl0000042`，`searchkey=变更基金名称`）：total=1，`secName=新能源电池ETF银华`，`adjunctUrl=finalpage/2026-09-21/1225572013.PDF`，HTTP 200

### 3. SZSE 官方列表当前行核实（2026-12-22）

- 请求：`GET http://fund.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1000_lf&TABKEY=tab1&selectJjlb=ETF&PAGENO=12`
- 响应：HTTP 200，24,315 字节，`subname=2026-12-22`，`recordcount=783`，`PageSize=20`，`pagecount=40`
- 落盘：`raw/159193-szse-1000_lf-p12.json`，SHA256 `08d152dc05f3d1713ab2806fc9a8601c65807ad23051923c63c29cbeb6bd165b`
- 该页 159193 行：`jjjcurl` 锚文本 `<u>储能电池ETF银华</u>`，`jjlb=ETF`，`tzlb=股票基金`，`ssrq=2026-05-06`，`glrmc=银华基金管理股份有限公司`

### 4. fixture 与实测差异/说明

- fixture 中 `currentOfficialRow` 的代码/简称/类别/上市日/管理人/链接与当前官方行一致；仅 `dqgm`（当前规模）为 2026-12-17 快照值 `26,108.03`，2026-12-22 已变为 `25,908.03`（规模为时点数据，非名称变更证据的一部分）。
- fixture 明确声明（`rowSampleKind`、`snapshotCaveat`）：2026-05-06/2026-09-21 无本地历史 SZSE 列表快照；`before` 行壳是当前官方行 + 公告中的旧简称替换，不是历史列表原始响应。测试中的 `withOfficialShortName` 同样只替换名称锚文本。
- 结论：名称、全称、日期、公告标题、URL、公告原文引文均真实可追溯并可复现下载；证据链无虚构。唯一构造成分是 `before` 行壳的名称替换，且已在 fixture 与测试中如实标注。

## 二、新增真实样本：159638（深市，嘉实）

选中理由：与 159193 同一交易所但不同指数主题/不同管理人，名称变更幅度大（高端装备细分50 → 智选航空航天科技），且公告表格同时给出变更前/后基金全称与场内简称，SZSE 当前官方行与公告后简称一致。

### 1. 官方公告（巨潮，证监会指定信息披露网站）

- 巨潮 topSearch：`POST https://www.cninfo.com.cn/new/information/topSearch/query`，`keyWord=159638&maxNum=10` → HTTP 200，返回 `code=159638, orgId=jjjl0000037, zwjc=航空航天ETF嘉实`（落盘 `raw/159638-cninfo-topSearch.json`，SHA256 `cefd3e9da59db1e2a91a9975e8928ed767c39bf29dabe0ded1b8a57d812be8fb`）
- 巨潮公告列表：`POST https://www.cninfo.com.cn/new/hisAnnouncement/query`
  - 参数：`pageNum=1&pageSize=100&column=fund&tabName=fulltext&stock=159638,jjjl0000037&searchkey=&seDate=2026-08-01~2026-09-30&sortName=&sortType=&isHLtitle=true`
  - 响应：HTTP 200，5,150 字节，`totalRecordNum=6`；落盘 `raw/159638-cninfo-hisAnnouncement-2026-08-01_2026-09-30.json`，SHA256 `18259fa58304f0932bcace0dc3953a56ad1a6f60a1b679b5f193c33b9e23c098`
  - 目标记录：`announcementTime=1787760000000`（2026-08-27 00:00 +08:00），`secCode=159638`，`secName=高端装备ETF嘉实`，`announcementTitle=关于嘉实中证高端装备细分50交易型开放式指数证券投资基金及其联接基金变更基金名称并修改法律文件的公告`，`adjunctUrl=finalpage/2026-08-27/1225512449.PDF`
- PDF：`http://static.cninfo.com.cn/finalpage/2026-08-27/1225512449.PDF`
  - 实测 2026-12-22T05:33:51Z：HTTP 200，255,550 字节，`Content-Type: application/pdf`，`Last-Modified: Wed, 26 Aug 2026 11:32:21 GMT`，响应头 `Date: Tue, 22 Dec 2026 05:33:51 GMT`
  - SHA256：`4d3fc5fa3b9382fa9e2a077cf89fca813f3da58c13147dea8c529c65db901de5`
  - 落盘：`raw/159638-announcement-2026-08-27-1225512449.pdf`、`raw/159638-announcement.headers.txt`
  - PDF 标题（p1）：`关于嘉实中证高端装备细分50 交易型开放式指数证券投资基金及其联接基金变更基金名称并修改法律文件的公告`（落款 2026 年 8 月 27 日，自 2026 年 8 月 28 日起生效）
  - PDF p1 变更事项表原文（PyMuPDF 抽取，保留换行）：
    - 基金全称：变更前 `嘉实中证高端装备细分50交易型开放式指数证券投资基金` → 变更后 `嘉实中证智选航空航天科技交易型开放式指数证券投资基金`
    - 基金简称：变更前 `嘉实中证高端装备细分50ETF` → 变更后 `嘉实中证智选航空航天科技ETF`
    - 场内简称：变更前 `高端装备ETF 嘉实` → 变更后 `航空航天ETF 嘉实`
  - 注：该公告 PDF 正文未出现 6 位代码字符串；代码归属由巨潮元数据 `secCode=159638` 及 SZSE 列表行共同锁定同一只基金。

### 2. SZSE 官方列表当前行核实（2026-12-22）

- 请求：`GET http://fund.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1000_lf&TABKEY=tab1&selectJjlb=ETF&PAGENO=26`
- 请求时间：2026-12-22T05:33:00Z；响应头 `Date: Tue, 22 Dec 2026 05:33:00 GMT`，`Age: 45`，`X-Cache: cached`；HTTP 200，24,205 字节，耗时约 0.152s
- 元数据：`subname=2026-12-22`，`pagesize=20`，`pageno=26`，`pagecount=40`，`recordcount=783`
- 落盘：`raw/159638-szse-1000_lf-p26.json`（SHA256 `a52168de295717157e590f88e9d2816fe37465c5bcf8515a57c3b92f0ac457a5`）、`raw/159638-szse-1000_lf-p26.headers.txt`
- 该页 159638 行：`jjjcurl` 锚文本 `<u>航空航天ETF嘉实</u>`（name 参数同为 `航空航天ETF嘉实`），`jjlb=ETF`，`tzlb=股票基金`，`ssrq=2022-08-12`，`glrmc=嘉实基金管理有限公司`，`dqgm=132,634.19`

### 3. 传输层备注

- 批量翻页时 `https://fund.szse.cn/api/report/ShowReport/data` 一度返回 `curl (52) Empty reply from server`；同一路径改用 `http://fund.szse.cn/api/report/ShowReport/data` 与 `https://www.szse.cn/api/report/ShowReport/data` 均 HTTP 200 且响应体字节一致。fixture 的 `currentOfficialRowSource.endpoint` 仍记为规范地址 `https://fund.szse.cn/api/report/ShowReport/data`，实际取证使用的 http URL 已记录于本节与第 2 小节。
- 2026-12-22 单页一次瞬时 HTTP 500（SZSE 50x 页面），重试即 200；不影响上述已落盘快照。

## 三、SSE 新样本检索

- 尝试 `GET https://query.sse.com.cn/commonQuery.do?isPagination=true&type=inParams&sqlId=COMMON_PL_JJXX_JJGG_NEW_L&TITLE=变更基金名称&SECURITY_CODE=&BULLETIN_TYPE=&START_DATE=&END_DATE=&DATE_DESC=1`：HTTP 200，`total=0`（该接口不支持跨代码标题模糊检索，只适合逐代码查询）。
- 未对上交所全部 ETF 逐只扫描；本次新样本取自深市巨潮官方公告 + SZSE 官方列表，已满足「新真实样本」要求。

## 四、修改文件

- `src/etf-screener/__fixtures__/p1-name-change/159638-szse-name-change.json`（新增 fixture）
- `src/etf-screener/official-name-change-regression.test.ts`（改为对 159193/159638 两个 fixture 跑同一组断言；未放宽既有断言强度，改为同时校验 sourceQuote 覆盖变更前后简称并含明确变更措辞）
- `docs/evidence/p1-name-change-20261222/**`（本文件与 raw 取证底稿）
- 未修改生产源码
