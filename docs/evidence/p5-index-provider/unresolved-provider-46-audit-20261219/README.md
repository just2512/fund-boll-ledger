# P5 unresolved provider 46 条逐码审计（2026-12-19）

- 基线：main `e0ec01fbec92676e3d2abcc0f42978c2c493a335`
- 起点：canonical `indexProvider` **452 / 498**，MISSING **46**；本批从最新 canonical 重新计算 46 条缺口，未复用旧 66 条清单。
- 本批只新增官方证据、确定性 merge 脚本与 generated map 更新；不改 `currency`、`returnType`、`methodologyVersion`、`fxHedged`、UI、DB 或生产索引逻辑。

## 结果

- 新增官方逐码精确证据：**13 条**（ChinaBond 5 + Hang Seng 6 + SGX 1 + SGE 1）。
- canonical `indexProvider`：**452 → 465 / 498**；provider unresolved：**46 → 33**。
- 分母保持 **498**；`currency=342`、`returnType=127`、`methodologyVersion=70`、`fxHedged=0` 不变。
- generated map 用既有 `scripts/generate-p5-metadata-map.mjs` 更新：`indexCodes=465`、`returnTypes=127`、`fxHedged=0`。

## 新增官方证据（13 条）

### ChinaBond（5 条）

官方入口：`https://indices.chinabond.com.cn/cbweb-mn/indices/queryTree?locale=zh_CN`（HTTP 200，519 节点）→ 按指数全称精确匹配节点 id → 官方编制说明 PDF `downloadIndexBzfa?id=<nodeId>&locale=zh_CN`（HTTP 200，`%PDF`）。

| 代码 | 官方指数全称 | 官方代码标签 | 原始 PDF SHA256 |
|---|---|---|---:|
| CBA08201 | 中债-7-10年政策性金融债指数 | 财富指数代码：CBA08201 | `f58f3a2f8b6e9df2bab30b8e868a2a81676a4ab6f9b014de93364a64b71d5bce` |
| CBA08303 | 中债-1-5年国开行债券指数 | 全价指数代码：CBA08303 | `99ee6f20999af2bb5510d134d6955ce894c5ae0fb815931ded09c9153cd23ecc` |
| CBA11901 | 中债-0-3年国开行债券指数 | 财富指数代码：CBA11901 | `486e363cb32f757ce7d2a7130216f290d8d2b270490374a2fab240877b4ec814` |
| CBA21801 | 中债-30年期国债指数 | 财富指数代码：CBA21801 | `fe6696bffd0520c9fb8df6991762615f9b52061c93a92edd9f2380819ec4008d` |
| CBC00702 | 中债-中高等级公司债利差因子指数 | 净价指数代码：CBC00702 | `10bdd04fbfa878ef5be9344da8b2d060858c9878c886dc6ed9ca402f58d7fedf` |

- 5 份 PDF 第 1 页均载明发布机构法律名称：**中债金融估值中心有限公司 / ChinaBond Pricing Center Co., Ltd.**，并逐条列出中文名称和精确代码；原始字节与全文保存于 `raw/chinabond_<code>.pdf` / `.txt`。

### Hang Seng Indexes（6 条：5 factsheet + 1 官方目录）

官方 factsheet（en-hk/zh-hk 均 HTTP 200）：

| 代码 | 官方英文名称 | 官方中文名称 | en-hk SHA256 | zh-hk SHA256 |
|---|---|---|---|---:|
| HSBIO | Hang Seng Biotech Index | 恒生生物科技指數 | `f01567674900f5b2ac555db2cb07f9dbe3dbdd68e8b4a72e8bc117ab0506448d` | `97e401b84cfb05aac5395b1c8664d0ce3508d3b235765999b594d4bb6cf25745` |
| HSMCHYI | Hang Seng SCHK Chinese Mainland Companies High Dividend Yield Index | 恒生港股通中國內地企業紅利指數 | `39bca11127f93d8d06e7f5b617541d230323e45624649e90714271a65285e456` | `01410dd62f1e2747a870369b71f351557df75a0750684ed181f7377883f70bfa` |
| HSSCID | Hang Seng SCHK Innovative Drug Index | 恒生港股通創新藥指數 | `4f9491461efdbd17cf4a8798cbfca2ec4af42f4090170afc8f7d0c83767241f7` | `911eb1c88de846ff1385efdb9710ad4bf80c92b661ddc47b179af741b3610724` |
| HSSCPB | Hang Seng SCHK Innovative Drug Select Index | 恒生港股通創新藥精選指數 | `a7c1bbda2e7a264b40f04602bdf4e496c6d5782f297ce3f583a50c5752b68ff8` | `a94eb7ce5ae2207b78b006eca299e8b9995bb37cf907b88455c4bff1fc66dfab` |
| HSSCSOY | Hang Seng SCHK China Central SOEs High Dividend Yield Index | 恒生港股通中國央企紅利指數 | `40d6c2624c0528a2a432c5b969ef01202013a25ba2cd7544f2ca44570ef7e7da` | `36099f6f5e03b2719dfdbba557da531195f4513781705406348cec38f340fd02` |

- 每份 PDF 均出现精确代码、官方中/英文标题和发布机构声明（en：Hang Seng Indexes Company Limited；zh：恒生指數有限公司）；原始字节与全文保存于 `raw/hsi_<code>_<lang>.pdf` / `.txt`。

HSI 官方目录 1 条：

- `HSFML25`：官方 **Hang Seng Family of Indexes - Index Catalogue**（`https://www.hsi.com.hk/content/dam/wpb/hsil/index/index_catalogue.pdf`，HTTP 200，1,050,469 bytes，13 页，SHA256 `a6265d0ce1261df48bf2b55f048af843af10a6a7b00150eaab3ec1b57a4229e1`，更新日期 2026-11-30）第 5 页精确列出行：`Hang Seng China (Hong Kong-listed) 30 Index / 恒生中國(香港上市)30指數 / .HSFM25 / HSFML25 / 03-01-2000 / 20-01-2003`；`HSFML25` 位于 Bloomberg Ticker 列（word coordinates 已核验）。第 13 页免责声明载明 `Hang Seng Indexes Company Limited` / `恒生指數有限公司`。
- 说明：HSI allIndexes API 未出现字符串 `HSFML25`（同名条目 indexShortName 为 `HSMLF-25`），`hsfml25.pdf` factsheet HTTP 404；本批按官方目录 PDF 精确代码+官方名称行接受，并在 `audit.json` 保留原始 PDF/全文/页码/上下文。原始文件：`raw/hsi_index_catalogue.pdf` / `.txt`。

### SGX（1 条）

- `ASIATECN`：官方 SGX 逐码指数 API `https://api.sgx.com/indices/v1.0/pid/ASIATECN/`（HTTP 200，387 bytes，SHA256 `3431f79fd7ac4ddb5bf1e1f7a5cfc77cc9b3b07fe25f4bd0d208b199ae6a8b69`，`application/json`）返回 `pid=ASIATECN`，`n=iEdge SE ASIA+ TECH Index(Net Total Return)`。官方 SGX 站点 `https://www.sgx.com/`（HTTP 200，15,743 bytes，SHA256 `c31740957145bc52a7eeb8dfb2574e80cab79dc1219f32927f29e8ef6fc7a086`）meta description 载明 `Singapore Exchange Ltd`。原始文件：`raw/sgx_api_pid_ASIATECN.json`、`raw/sgx_home.html`。

### SGE（1 条）

- `SHAU`：官方 SGE 黄金 ETF 页面 `https://www.sge.com.cn/cpfw/hjetf/1000000011`（HTTP 200，54,877 bytes，SHA256 `f753c42dcf8cc475b1315ea5451754e14501fcc5a9da78a284656f233a23ab9a`，`text/html;charset=UTF-8`）原文：“另类跟踪上海黄金交易所上海金集中定价合约（合约代码：SHAU）价格”，官方合约名称 `上海金集中定价合约`、合约代码 `SHAU`。官方英文站 `https://en.sge.com.cn/`（HTTP 200，66,339 bytes，SHA256 `2be9eb239340fe7763319aeb5ed272531b7acb666c13cf8051ca5feeb2205acf`）页脚载明 `Copyright © 2016 Shanghai Gold Exchange All rights reserved`；provider 写入 `Shanghai Gold Exchange`。原始文件：`raw/sge_gold_etf_1000000011.html`、`raw/sge_en_home.html`。

## 保持 MISSING（33 条）

- `000201`、`000903/399903`、`399300`、`399903`、`399905`、`721638`、`931024（港元）/931028（人民币）`：CSI/CNI 官方接口无完整复合/标准代码命中；复合代码不是单一官方代码，不拆分替代。
- `746059`、`746059.MI`、`750108`、`750108.MI`：MSCI 官方页面为 JS Anti-bot Challenge/非代码内容（HTTP 200 但 1,886–1,890 bytes challenge page）；未取得官方代码+名称；不绕过。
- `SP5CSSUP`、`SPAHLVCP`、`SPAHLVHP`、`SPCADMCP`、`SPCLLHCP`、`SPNCSCHN`、`SPSIBI`、`SPXNTR`：S&P DJI 官方入口 HTTP 403 WAF；不绕过。
- `GDAXI`：STOXX `https://stoxx.com/index/GDAXI` HTTP 404；`https://stoxx.com/index/DAX/` HTTP 200 但无 `GDAXI` 精确字符串；`dax-indices.com` TLS handshake failure；保持 MISSING。
- `GPCCH003`、`GPCSP006`、`WISAUNT`：FTSE 官方 factsheet 下载端点 HTTP 200 PDF，但正文和原始字节均不含精确代码字符串；按精确代码门槛不写入。
- `HSHKBIO`：HSI allIndexes API 与官方 catalogue PDF 均无 `HSHKBIO`；factsheet 404。
- `HSISC.HK`、`HSSCAM.HI`：HSI 官方仅返回基础代码 `HSISC` / `HSSCAM`，无带点完整后缀，不做后缀推断。
- `EMASIAUP`：SGX 官方 `pid/EMASIAUP/` 返回空 data（totalItems=0）；官方列表仅有 `EMASIAUN` / `.EMASIAUN`，无精确 `EMASIAUP`。
- `AU9999`：SGE 官方页面为 `Au99.99`（8 处）；原始 HTML/可见文本无 `AU9999`，不以大小写/标点归一化推断。
- `DCESMFI`：DCE 官方入口 HTTP 412/TLS 超时，无精确代码证据。
- `FCFQCD`、`FSSAULM`、`IMCI`、`Y00198`：仅 SZSE ETF→指数代码配对，未取得官方逐码页面/文件；保持 MISSING。

逐条原因和先前审计引用保存在 `audit.json` 的 `missingCodesDetailed`；原始来源、HTTP 状态、bytes、SHA256 与上下文均保存在 `audit.json` 与 `raw/`。

## 确定性校验

- 合并脚本：`scripts/merge-p5-unresolved-provider-evidence-20261219.mjs`（支持 `--check`），只写 `indexProvider`、`indexFullName`、`providerEvidence`，校验原始字节 SHA256/bytes、官方原文、官方名称/机构身份、禁用字段未变和分母 498。
- 测试：`scripts/merge-p5-unresolved-provider-evidence-20261219.test.mjs`（幂等、逐类恢复、字段保留、篡改/非 200/冲突/名称不一致拒绝）。
- 既有 CSI / HSI merge 脚本与测试同步更新当前 provider 总数（465 / 33），保持全仓校验一致。
