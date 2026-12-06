# A 股 ETF 多周期指标扫描执行手册

> 版本：1.0  
> 状态：设计基线已批准；实施尚未开始  
> 仓库：just2512/fund-boll-ledger  
> 基线 SHA：14ea2a0059cb542839665d8c66cf9e4af7c39bb8  
> 日期：2026-12-06

本手册是新增 A 股场内 ETF 扫描器的唯一实施依据。任何 Agent、开发者或恢复会话都必须先读取本手册及配套执行台账，再核对当前 main、源码、分支和 CI。不得仅凭聊天摘要推断接口、计算规则、功能状态或验收结论。

**本手册冻结的是产品范围、数据契约、阶段顺序和验收标准，不代表 P0～P7 已经实现。** 任何 PASS 都必须由实际代码、对应提交 SHA、测试和可追溯证据支持。

---

## 0. 权威关系和恢复执行

### 0.1 本手册的授权范围

本手册只约束新增 ETF 扫描工作流：沪深 ETF 股票池、日线历史获取与缓存、日线聚合周月、复用现有 MACD 计算、用户可配置条件、确认和预览快照、扫描结果展示、用户自主加入基金、自动扫描调度及其验收。

既有基金账本、交易、持仓、费用、BOLL + MACD 单基金页面及其确认规则继续由原有文档和源码约束。本手册不授权重写或放宽既有功能。

### 0.2 文档冲突处理

1. 新 ETF 扫描器的专属范围以本手册为准。
2. 既有账本和单基金技术状态继续遵守 EXECUTION_CONTRACT.md、TECHNICAL_STATE_COMPUTATION_CONTRACT.md 等原有约束。
3. 本手册允许扫描器拥有独立数据管线、独立页面、独立 Node 扫描任务；这不是对既有单基金行情流程、账本或存储结构的授权变更。
4. 若出现未定义的复权口径、周期确认、交易所状态、来源兼容、不可逆账本迁移或数据冲突，停止受影响的修改并记录 BLOCKED / UNKNOWN，不得自行猜测。
5. 不得以降低门槛、跳过失败、伪造行情、删除测试或更改验收标准制造通过结果。

### 0.3 每个 Agent / 新会话必读

开始工作前按顺序读取：

1. 本手册：docs/ETF_SCANNER_EXECUTION_HANDBOOK.md
2. 执行台账：docs/ETF_SCANNER_EXECUTION_LEDGER.md
3. docs/EXECUTION_CONTRACT.md
4. docs/TECHNICAL_STATE_COMPUTATION_CONTRACT.md
5. docs/DATA_AND_FORMULAS.md
6. docs/MACD_EMA_SEED_SENSITIVITY.md
7. src/macd.ts、src/market-data.ts、src/technical-state/series.ts、src/technical-state/engine.ts
8. src/types.ts、src/storage.ts、src/App.tsx
9. .github/workflows/frontend-checks.yml 和相关测试

随后重新核对当前 main SHA、工作分支和工作区、MACD 签名与 EMA seed、收盘确认规则、行情源参数和历史覆盖、IndexedDB 结构、Fund 写入调用链，以及覆盖当前 SHA 的 CI。旧 PR、旧绿灯和聊天记录不能代替核验。

---

## 1. 产品目标与职责边界

新增独立的 A 股场内 ETF 多周期指标扫描器，从沪市和深市 ETF 股票池获取历史数据，计算月线、周线、日线 MACD 指标，并允许用户独立配置每个周期的比较条件。

后台负责股票池、行情、指标和快照；前端负责条件配置、条件求值、结果展示；只有用户主动选择后，才把 ETF 基本资料加入现有基金档案。

| 子系统 | 负责 | 不负责 |
|---|---|---|
| 数据与指标引擎 | 股票池、日线、缓存、周月聚合、MACD、快照 | 不按用户条件裁剪全市场数据 |
| 条件筛选器 | 对完整快照按用户条件求值 | 不逐只请求行情，不重新计算 MACD |
| 我的基金账本 | 保存用户主动加入的基金和原有交易 | 不自动接收扫描结果，不保存指标快照 |

后台发布未按用户筛选条件过滤的全市场指标快照。用户改变比较符、周期开关或历史门槛时，前端立即重新筛选，不重新抓行情。

### 1.1 明确不做

- 自动下单、委托、成交、买卖建议、仓位建议；
- 券商登录、券商 API、交割单读取；
- 策略收益、胜率、回撤、资金占用和回测；
- 云端账本同步或上传用户交易、持仓、备注和备份；
- 扫描命中后自动创建基金档案；
- 自动修改既有 Fund、Trade、PriceSnapshot；
- 把盘中临时结果写成确认信号。

扫描器可以新增独立页面，不改变现有价格计算页和交易账本的信息架构。

---

## 2. 现有源码基线（必须重新核对）

以下事实已在基线 SHA 14ea2a0059cb542839665d8c66cf9e4af7c39bb8 核实。实施开始时如当前 main 已变化，必须按当前源码更新本节或在台账记录差异。

### 2.1 MACD

当前 src/macd.ts 已导出：

- calculateMacdHistoryFromConfirmedSeries(series)
- calculateMacdFromConfirmedSeries(series, history?)

现有公式：

- MACD(12,26,9)
- DIF = EMA12 − EMA26
- DEA = DIF 的 EMA9
- 柱体 histogram = 2 × (DIF − DEA)
- 另一个不同量是 difMinusDea = DIF − DEA，不能把它叫作项目 MACD 柱体。

现有 EMA 以输入序列首值作为 seed：快慢线使用首个收盘价，信号线使用首个 DIF。公式计算最低为 35 根。既有技术状态发布门槛为日160、周160、月100。

扫描器必须调用现有纯计算能力，不得另写一套 MACD 或改变 EMA seed。扫描器自己的 minBars 是独立的历史资格门槛，不得直接调用既有引擎内部固定门槛决定扫描资格。

### 2.2 行情源

当前 src/market-data.ts 已核实：

- 东方财富历史 K 线使用 fqt=0，即不复权；
- 东方财富当前历史请求 lmt=1000；
- 腾讯历史接口当前请求 320 根；
- 当前行情流程按单只基金和周期调用，不是全市场批量扫描；
- 现有回退是按请求序列切换来源，不授权逐根混合来源；
- 百度报价缺少可信源端日期时，不参与确认收盘判断；
- 当前代码没有证明任一来源已支持任意长度日线分页。

不得把完整上市以来历史、1000 根以上分页、来源复权一致或全市场接口稳定性写成现成功能；P1 / P2 必须实测。

### 2.3 收盘确认

当前 src/technical-state/series.ts 采用保守规则：

- 日线：若最新 K 线日期等于可信源端交易日期，必须有同日北京时间时间戳且不早于 15:00，否则排除该根；
- 周线：最新周线与报价交易日属于同一周时，排除进行中周线；
- 月线：最新月线与报价交易日属于同一月时，排除进行中月线；
- 周中 15:00 不能证明周线收盘；
- 月末自然日不能单凭日历日期证明月线已经确认；
- 不使用设备本地时钟代替可信行情日期。

扫描器确认模式第一阶段沿用该兼容规则。放宽确认规则必须是独立版本变更并通过对照验收。

### 2.4 账本与存储

当前 src/types.ts：

- Fund.market 为沪市 / 深市 / 其他未确认；
- FundCategory 为 ETF / LOF / 债券ETF / 货币ETF / 其他场内基金；
- newFund() 能创建空档案；
- EMPTY_PRICES 默认所有价格字段为空。

当前 src/storage.ts：

- IndexedDB 名为 fund-boll-ledger；
- DB version 为 2；
- app-state 存 AppData；
- app-meta 存备份与迁移元数据；
- AppData 包含 funds、trades、snapshots。

筛选配置可以放入 app-meta 独立键；扫描指标快照应使用独立存储适配器。不得将扫描指标写进 AppData 或修改现有账本 JSON 备份结构。

---

## 3. 统一数据契约

### 3.1 第一阶段复权

P0～P3 沿用当前不复权口径：

- 当前东方财富 fqt=0 是基线；
- 扫描器不得自行改为前复权；
- 每条 ETF 历史序列必须来自同一来源和同一复权口径；
- 不允许在同一序列内逐根拼接东方财富、腾讯和百度；
- 备用源必须证明其复权口径符合目标契约，否则不得用于该序列回退。

前复权是未来独立数据契约变更。切换前必须验证除权除息、历史修订、EMA 起点敏感性、扫描器与既有 BOLL/MACD 页面一致性，并重新生成带新 adjustment/version 的缓存。不得静默切换。

### 3.2 原始精度和公式

MACD 值在计算和比较阶段保持原始 number 精度，不得先格式化或四舍五入。

- DIF = EMA12 − EMA26
- DEA = EMA9(DIF)
- difMinusDea = DIF − DEA
- histogram = 2 × (DIF − DEA)

如需筛选 difMinusDea，必须作为独立指标字段；histogram 必须沿用项目现有两倍定义。改变公式或 EMA seed 属于算法版本变更，不属于扫描器实现。

### 3.3 版本化容差

v1 初始候选策略：

- mode = relative-to-close
- epsRel = 1e-4
- eps = epsRel × abs(close)

close 是同一周期最后一根实际参与计算的正数收盘价。比较两个数 a、b，令 d=a-b：

| 比较符 | 规则 |
|---|---|
| gt | d > eps |
| gte | d >= -eps |
| eq | abs(d) <= eps |
| lte | d <= eps |
| lt | d < -eps |

gt / lte 和 gte / lt 在容差边界上分别互补；eq 表示容差带内。

1e-4 是 v1 候选值，不是已验证的最优值。P0 必须以不同价格量级、周期、DIF 接近零、DIF 接近 DEA 的真实 ETF 样本做敏感性验证。若不合适，P0 结束前修订默认值并升级 tolerance version，不得在不同模块私设 EPS。

界面展示的 DIF / DEA 精度必须足以核对实际判定，并同时说明容差数值或版本。格式化只影响展示，不影响比较。

### 3.4 可配置条件数据模型

条件是配置数据，不是固定编码。建议类型：

~~~typescript
export type CompareOp = 'gt' | 'gte' | 'eq' | 'lte' | 'lt';
export type MacdMetric = 'dif' | 'dea' | 'histogram';

export type RuleRight =
  | { kind: 'zero' }
  | { kind: 'metric'; metric: MacdMetric };

export interface CompareRule {
  left: MacdMetric;
  op: CompareOp;
  right: RuleRight;
}

export interface PeriodCondition {
  enabled: boolean;
  minBars: number;
  rules: CompareRule[];
}

export interface FilterConfig {
  schemaVersion: 1;
  monthly: PeriodCondition;
  weekly: PeriodCondition;
  daily: PeriodCondition;
  combine: 'and';
  tolerance: {
    version: string;
    mode: 'relative-to-close';
    value: number;
  };
}
~~~

规则：

1. 月、周、日分别启用 / 停用；
2. 每个已启用周期可配置一条或多条条件，同周期规则取 AND；
3. 指标可相对零轴，也可互相比较；
4. 运算符包含大于、大于等于、等于、小于等于、小于；
5. 未启用周期不约束筛选，也不因其历史不足阻止判断；
6. 已启用周期没有有效规则时，配置无效；
7. 全部周期未启用或没有有效规则时，禁止默认匹配全部 ETF；
8. 第一阶段整体组合固定 AND，OR 不在本期范围；
9. 改变条件只重新执行前端求值，不重新抓行情；
10. FilterConfig 与市场指标快照分开保存。

第一期 UI 必须覆盖 DIF 与零轴、DIF 与 DEA 的全部比较符；类型应允许以后增加 DEA 与零轴、柱体与零轴等条件，不得把规则逻辑写成不可扩展的字符串拼接。

### 3.5 历史门槛

扫描器的历史资格门槛可由用户按周期调整。初始预设：

| 周期 | 默认 | 宽松预设 |
|---|---:|---:|
| 月线 | 100 | 60 |
| 周线 | 160 | 160 |
| 日线 | 160 | 160 |

- 用户可分别调整三个周期的 minBars；
- 门槛不得低于公式最低 35 根；
- 公式能计算不代表达到用户历史门槛；
- 60 / 100 / 160 是历史资格门槛，不是未来方向概率或收益保证；
- 现有 EMA seed 敏感性报告显示 100 根在部分样本中仍有分类差异，不得宣称 100 根已证明完全稳定；
- 快照提供真实 barCount，前端按用户当前 minBars 判断；
- 实际数据不足时显示实际数量，不补值、不伪造。

### 3.6 三值求值

每周期规则结果：

- true：所有启用规则满足；
- false：至少一条规则明确不满足；
- null：历史不足、数据异常、stale、来源不可信或指标不可用，无法判断；
- disabled 周期不参与整体判断。

整体判定：

| 条件 | overall |
|---|---|
| 任一启用周期为 false | no_match |
| 所有启用周期都为 true | match |
| 没有 false，至少一个周期为 null | unjudgeable |
| 没有任何启用周期或有效规则 | 配置错误，不执行 |

出现一个 false 时可以确定 overall=no_match，但其他周期数据和问题原因仍必须保留，不能短路丢弃审计信息。

摘要至少统计总数、match、no_match、unjudgeable、历史不足、数据异常、stale、停牌和各来源数量。

---

## 4. 股票池、分类和状态

### 4.1 分类采用两个维度

跨境不是独立资产类别。一个跨境 ETF 可以同时是股票 ETF。

~~~typescript
export type EtfAssetClass =
  | 'stock' | 'bond' | 'commodity' | 'money' | 'other';

export type EtfMarketScope = 'domestic' | 'cross_border';
export type EtfExchange = 'SH' | 'SZ';
~~~

### 4.2 基础资料

至少保留 code、name、exchange、assetClass、marketScope、listingDate、instrumentStatus、classificationSource、sourceUpdatedAt、firstSeenAt、lastSeenAt。

官方来源未提供的字段必须标 unknown，不得通过代码名称猜测。

### 4.3 默认范围

默认纳入股票 ETF、债券 ETF、跨境股票 ETF、商品 ETF；默认排除货币 ETF，但用户可显式勾选纳入。其他类别默认关闭但可选。assetClass 和 marketScope 必须独立过滤。

### 4.4 股票池来源

来源优先级：

1. 上交所官方 ETF / 基金列表；
2. 深交所官方 ETF / 基金列表；
3. 东方财富列表用于交叉核验。

接口必须先实测。不得凭印象编造 endpoint、参数或响应字段。记录来源、抓取日期、原始响应摘要、解析版本，并生成官方列表与补充来源的差异清单。新增、退市、名称变化和分类变化必须可追溯。不得把预期总数硬编码为全量验收。

### 4.5 交易状态

状态为 active / suspended / delisted / stale / unknown。

- 只有可靠交易所或行情状态明确证明停牌时才标 suspended；
- 没有 K 线不等于停牌；
- 无法证明时标 unknown；
- 退市标的退出 active 股票池，但可保留历史元数据；
- 最新有效日线落后于交易日历下最后应有的完成交易日才标 stale；
- 周末和假期不能简单标 stale；
- stale / unknown / suspended 不得成为正常 match；
- instrumentStatus 与周期指标状态分开保存。

---

## 5. 日线历史、缓存和数据来源

### 5.1 单只 ETF 单一序列来源

一只 ETF 的完整日线历史必须是同一 code、exchange、historySource、adjustment、日期规范和 parserVersion。来源切换时，整只 ETF 从备用源重新获取目标历史，经校验后原子替换，禁止把新来源最近一根接到旧来源历史上。

现价源和历史 K 线源可以不同，但必须分别记录。

### 5.2 历史深度与分页

月线 100 根约需 8 年以上自然月历史，粗略折算 2000 根以上交易日日线；月线 60 根通常也需约 1200 根以上日线。这里只是规划估算，不是行情接口保证。

P2 必须实测东方财富、腾讯、百度实际可取历史长度、分页参数、日期范围、缺失行为和复权语义。当前东方财富 1000 根、腾讯 320 根请求上限不能视为已有完整历史分页能力。

### 5.3 首次补齐与断点续跑

必须支持按真实验证的分页 / 分段参数取数；逐段校验 code、日期、收盘价和来源；去重、排序、缺口检测；中断后从最后完整段恢复；单只 ETF 失败不终止全批；只发布验证通过的序列。

缺口不得以零、前值或模拟数据补齐。达不到用户历史门槛时保留真实 barCount 并标记 insufficient_history。不得逐根切换来源以凑足数量。

### 5.4 增量和缓存

每次更新：

1. 读取缓存元数据；
2. 获取新增日线；
3. 重取尾部重叠日期；
4. 比较日期、收盘和来源元数据；
5. 区分正常修订、复权变化、源端修正和解析错误；
6. 无法解释时整只重取或标 data_error；
7. 校验通过后原子写入。

缓存键至少包括 code、exchange、historySource、adjustment、schemaVersion、parserVersion、lastBarDate。不得只按 code 命中缓存。

缓存、原始数据和生成快照不得直接提交到 main。不得把凭据写入日志或 JSON。

---

## 6. 周线 / 月线聚合与收盘确认

### 6.1 聚合口径

P3 只采集日线，由同一序列聚合：

- 日线：原始有效日线；
- 周线：每个交易周最后一根实际交易日线的收盘价；
- 月线：每个自然月最后一根实际交易日线的收盘价。

MACD 只依赖收盘价。周线以周一作为周期键，月线以 YYYY-MM 作为周期键；lastBarDate 必须记录该周期实际最后交易日。短周、节假日周不要求周五有交易，按交易日历最后实际交易日处理。

### 6.2 确认模式

沿用现有保守规则：

- 日线需要可信源端日期和北京时间 15:00 后时间；
- 当前周的周线不确认；
- 当前月的月线不确认；
- 报价日期进入下一周 / 月后，上一周期才可确认；
- 不能用本机日期伪造源端日期；
- 交易日历用于识别假期、应有交易日和周期边界；
- 按日历应已存在的 K 线缺失时标 stale / data_error，不能把旧值称为最新。

第一阶段不得仅因周五 15:00 或自然月最后一天就放宽周期确认。任何放宽必须建立独立规则版本并对照现有引擎。

### 6.3 预览输入

预览以已确认日线为底，用可信实时报价追加 / 替换当日临时日线，再从同一条日线构造日、周、月输入。当前日、周、月的未完成周期均标 provisional。无可信报价日期 / 时间时不得伪造临时 K 线。

---

## 7. 指标快照契约

后台不执行用户条件过滤，发布完整指标快照。建议类型：

~~~typescript
export type ScanMode = 'confirmed' | 'preview';
export type PeriodKey = 'monthly' | 'weekly' | 'daily';

export type PeriodDataStatus =
  | 'ready' | 'insufficient_history' | 'data_error' | 'unavailable';

export interface PeriodMetricSnapshot {
  period: PeriodKey;
  status: PeriodDataStatus;
  dif?: number;
  dea?: number;
  difMinusDea?: number;
  histogram?: number;
  close?: number;
  barCount: number;
  lastBarDate?: string;
  provisional: boolean;
  source?: string;
  reason?: string;
}

export interface EtfScanRow {
  code: string;
  name: string;
  exchange: 'SH' | 'SZ';
  assetClass: EtfAssetClass;
  marketScope: EtfMarketScope;
  listingDate?: string;
  instrumentStatus:
    | 'active' | 'suspended' | 'delisted' | 'stale' | 'unknown';
  periods: Record<PeriodKey, PeriodMetricSnapshot>;
  historySource?: string;
  quoteSource?: string;
  quoteTime?: string;
  fetchedAt: string;
  issues: string[];
}

export interface EtfScanSnapshot {
  schemaVersion: number;
  mode: ScanMode;
  asOf: string;
  generatedAt: string;
  adjustment: 'none' | 'qfq';
  macdFormulaVersion: string;
  emaSeedPolicy: string;
  aggregationVersion: string;
  comparisonPolicyVersion: string;
  sourceUniverseVersion: string;
  rows: EtfScanRow[];
}
~~~

要求：

- asOf 是指标确认 / 预览数据日期，不能用生成时间代替；
- generatedAt 单独记录任务生成时间；
- historySource 和 quoteSource 分开；
- lastBarDate 是实际最后参与计算的 K 线日期；
- barCount 是真实输入根数，不补齐；
- confirmed 中 provisional 必须为 false；preview 当前未完成周期为 true；
- 缺失数值不写 0；
- reason / issues 保留历史不足、来源错误、stale 等原因；
- adjustment、公式版本、EMA seed、聚合版本和容差版本必须显式记录；
- FilterConfig 不写入市场快照。

confirmed 和 preview 使用不同文件、缓存 key、存储槽；不得互相覆盖。

---

## 8. 扫描执行架构、限流与发布

### 8.1 Node 后台

全市场请求不能放在 React 页面逐只执行。Node 扫描进程 / Worker 负责股票池、缓存、日线、质量校验、周月聚合、现有 MACD 函数、快照和运行摘要。React 只读取快照，执行用户条件筛选并处理用户主动加入。

### 8.2 JSON 发布

项目当前是本地优先应用，没有已确认的扫描服务端、云数据库或静态数据域名，不得假设 Pages / 对象存储已经存在。

首个交付路径必须提供 Node 本地 / CI 可执行扫描任务、版本化 JSON、可配置的输出 / 缓存目录及 SnapshotProvider / 文件加载适配器；初始本地验收可通过用户选择 JSON 加载。生成的数据不能提交到源码分支。

后续使用 Actions 发布时，必须先确认实际发布目标、访问权限、保留期和回滚。Actions 临时 artifact 不能未经验证当作永久数据库。远程只允许发布公开市场数据和指标，绝不发布用户基金、交易、持仓、备注、筛选偏好或备份。

### 8.3 有界并发

并发初始 4～6，实际值按真实源压测调整。必须有有界队列、超时、429 / 超时 / 可重试 5xx 指数退避、Retry-After、最大重试次数、来源级限流、逐只失败隔离和断点续跑。确定性 4xx / 错代码不无限重试。不得在全市场使用无界 Promise.all。

### 8.4 每次运行摘要

记录 runId、mode、startedAt、finishedAt、asOf、股票池版本、总标的数、成功 / 失败 / 历史不足 / stale / 停牌 / unknown 数量、来源分布、请求数、重试数、cache hit / miss、逐只失败阶段及原因、输出快照文件名与 checksum、运行代码 SHA。不能只有“扫描完成”一句话。

---

## 9. P4：条件筛选 UI

P0～P3 不改现有 UI。P4 新增扫描页面和条件编辑器。

至少支持月 / 周 / 日启用开关、每周期一条或多条指标比较、五种比较符、零轴 / 其他指标作为右值、各周期 minBars、容差说明、有效规则摘要。空配置时禁止筛选。

FilterConfig 保存于 IndexedDB app-meta 独立键，不进入 AppData / 账本 JSON。

建议预设：空白配置、三周期同一条件、三个周期分别配置、月线宽松 60 根、用户自定义配置。预设只是配置模板，不改变公式或快照。

结果显示名称、代码、交易所、资产类别、国内 / 跨境、三周期状态、DIF / DEA / histogram、barCount / requiredBars、lastBarDate、来源、源端报价时间、instrumentStatus、问题原因和是否已加入。

支持代码 / 名称搜索、类型和市场范围过滤、overall 状态过滤、指标排序。默认显示 match，可切换显示 no_match / unjudgeable。历史不足、stale、data_error 不能伪装成 no_match。

---

## 10. P5：用户自主加入我的基金

扫描器只发现 ETF；只有用户明确点击单只加入或批量加入，才创建 Fund。默认只允许从 overall=match 的行加入。不得扫描到就自动创建。

### 10.1 交互

支持单只加入、多选批量加入、已加入标记、“仅看尚未加入”过滤，以及新增 / 已存在 / 需确认数量反馈。

### 10.2 去重

主键是交易所 + 六位代码。

- 同市场同代码已存在：跳过，不写入任何字段；
- 相同代码而已有档案市场为其他 / 未确认：进入 needConfirm，用户确认前不创建；
- 同批重复代码只创建一次；
- 重复点击必须幂等；
- 创建前按最新 AppData 再检查，不得只依赖旧 React state；
- 不得只按名称去重。

先用纯函数生成 ImportPlan：toAdd / alreadyAdded / needConfirm，再执行写入。

### 10.3 字段映射

| Fund 字段 | 导入值 |
|---|---|
| id | 现有 createId / newFund |
| name | 股票池权威名称 |
| code | 六位 ETF 代码 |
| market | SH→沪市；SZ→深市 |
| category | 按现有 FundCategory 安全映射 |
| tickSize | 沿用 newFund 当前默认 0.001 |
| prices | EMPTY_PRICES 全空 |
| ladderBasis / ladderDirection | newFund 默认值 |
| notes | 留空 |
| createdAt / updatedAt | 创建时生成 |

当前 FundCategory 不含独立跨境或商品分类。不得为扫描器直接扩大 Fund / FundCategory / AppData schema。映射规则：债券 ETF→债券ETF；货币 ETF→货币ETF；已确认的股票 / 跨境 / 商品 ETF→ETF；无法确认的品种要求确认或拒绝导入。

### 10.4 禁止副作用

加入不得自动录入现价 / 昨收 / BOLL 轨道，不得导入指标，不得创建 Trade、PriceSnapshot 或持仓，不得覆盖用户原有字段，不得向扫描服务器上传用户数据。

导入只向 AppData.funds 增加用户选择的新档案，其他现有数据保持不变。

---

## 11. P6：盘中预览

预览与确认模式是两套独立数据生命周期。

预览以已确认日线为底；获取可信最新报价；未收盘时追加 / 替换临时日线；从同一份日线生成日、周、月输入。三个周期使用同一最新价格，进行中周期标 provisional。缺少可信源端日期 / 时间时不得生成临时 K 线。

预览调用现有 MACD 纯计算函数，使用独立包装层，不修改已确认引擎。

confirmed / preview 使用独立快照、文件 / 缓存 key、asOf、quoteTime。preview 不覆盖 confirmed，页面明确标注临时。预览不生成确认事件，不写入账本或账本备份。

只有 preview 需要盘中轮询。只在沪深交易时段运行，依据交易日历和可信时间；间隔受来源限流约束。假期、收盘、页面离开或报价源异常时停止或降级。不得承诺公开行情源 SLA。

---

## 12. P7：确认扫描与调度

确认模式不需要盘中轮询。每个交易日收盘后执行一次日线确认扫描；周 / 月数据是否更新取决于可信源端日期、交易日历和真实 K 线是否确认。未确认时保留上次快照并标注未更新原因。

运行环境可为本地 Node / cron、GitHub Actions scheduled workflow 或已配置 Worker，由实际可用环境决定。Actions 必须固定 Node 和 lockfile、最小权限、记录失败和重试、校验 schema / checksum / completeness；不把快照提交到 main，不把临时 artifact 当永久存储。远程发布必须有明确目标、读取方式、权限、保留期和回滚方式。

---

## 13. P0～P7 阶段和门槛

阶段顺序不可跳过。需要并行时按文件边界拆分短生命周期分支，依赖已冻结契约。

### P0：数据契约和条件模型

范围：MACD 公式 / EMA seed / 35 根公式下限；不复权口径；版本化容差；FilterConfig / CompareRule / 三值判定；历史门槛；快照 schema；配置、快照与账本隔离。

验收：公式与 histogram 定义；五种比较符及容差边界；DIF / DEA 为零、相等、容差内外；disabled / 空规则 / 全空配置；minBars<35 拒绝；100/160/160 默认及月60宽松预设；AND 三值完整真值表；JSON schema 版本测试；真实数据容差敏感性；AppData / Fund / Trade / PriceSnapshot 结构不变。

P0 交付必须包含可执行纯函数、测试、契约、运行说明和台账证据，不能只有 interface 类型。

### P1：ETF 股票池

接入上交所、深交所官方列表；东方财富交叉核验；分类 / 上市日期 / 交易状态来源；股票池版本。

验收：官方接口真实成功、沪深分别验证、字段可解析、分类可追溯、差异清单存在、货币默认排除但可纳入、不确定状态为 unknown、新增 / 退市 / 名称 / 分类变化有回归样本；不得硬编码预期数量充当全量验收。

### P2：日线、缓存与限流

实测历史深度和分页；分段补齐；断点续跑；增量更新；重叠校验；统一来源与复权；有界并发和逐只错误隔离。

验收：覆盖不同上市时间和类型；真实验证 100 根月线所需日线深度；不足的 ETF 如实标记；来源切换整段重取；无逐根跨源混用；中断可恢复；第二次运行只请求增量和必要重叠；429、超时、5xx、错代码、空数据、缺口和返回结构变化有测试；逐只统计成功 / 失败 / 历史不足。

### P3：周月聚合与 MACD 对照

从同一日线聚合周月；复用 MACD；收盘确认；输出确认快照。

验收：5～10 只真实 ETF 逐根对照，覆盖股票、债券、商品、跨境、较新上市和有分红 / 除息历史的样本（实际存在时）；比较周期键、lastBarDate、close、barCount、DIF、DEA、histogram；与当前直接周 / 月行情对照；说明节假日、短周、月末差异；测试周末、周一、短周、月末最后交易日、次月首个交易日、数据延迟和缺失；批量与前缀计算一致；未来 K 线不改变过去结果；真实样本不得用模拟值替代。

**P3 未 PASS 前，不开始 P4 正式条件 UI，也不开始 P5 加入基金。**

### P4：条件筛选 UI

条件编辑、预设、配置保存、前端求值、三种 overall、搜索排序、数据质量显示。

验收：改条件不产生行情请求；周期独立启停；空配置阻止；显示 raw 指标、barCount、minBars、lastBarDate 和来源；历史不足 / stale / data_error 不伪装成 no_match；摘要与逐行一致；桌面、窄屏和 Tauri WebView 回归；Playwright 覆盖条件操作。

### P5：自主加入我的基金

单只加入、批量加入、ImportPlan、去重、冲突确认、字段映射和已加入状态。

验收：交易所+代码唯一；已有 Fund 不变；market 未确认进入 needConfirm；批次去重和重复点击幂等；只加入用户选择的 match；价格全空；不产生交易 / 快照 / 持仓；JSON 备份及现有账本 CRUD / 盈亏回归；无不必要 IndexedDB schema 变更。

### P6：盘中预览

批量报价、临时日线、同源日线预览、快照隔离、交易时段轮询。

验收：confirmed 不被覆盖；三周期同价格；provisional 正确；无可信时间拒绝临时 K 线；交易时段外停止；限流和退避；不写账本；真实快照回放。

### P7：确认调度和发布

收盘扫描、周月确认、定时、JSON 校验、发布与回滚。

验收：以交易日历调度；任务幂等；同一 asOf 不重复污染；失败保留上次成功结果并标 stale；schema / 来源 / asOf / adjustment / 版本 / checksum 可核验；不提交数据文件到 main；发布地址可追溯；连续多次真实调度有记录；一次成功不等于长期稳定。

---

## 14. 测试、证据和状态

### 14.1 测试范围

单测必须覆盖 MACD 公式 / EMA seed、五种比较符、相对容差、空配置、禁用周期、三值 AND、历史不足、日期归一化、周月聚合、节假日 / 短周、进行中周期、stale、来源隔离、缓存重叠、断点续跑和 ImportPlan。

集成测试必须覆盖股票池→日线→缓存→聚合→MACD→快照；快照→FilterConfig→overall；match→ImportPlan→AppData.funds；confirmed / preview 隔离；单只失败不影响全批；AppData 不包含扫描指标。

### 14.2 真实行情专项

普通 CI 使用固定 fixture；live 专项验证真实来源、历史覆盖和解析。live 失败不得自动 skip 或改记 PASS。外部源临时故障保留失败证据并标 BLOCKED，恢复后重跑。报告写来源、请求时间、asOf、K 线数量、时间范围和提交 SHA。样本不够就报告样本不足，不推测全市场。

### 14.3 状态枚举

沿用现有执行契约：

- NOT_STARTED
- IN_PROGRESS
- PASS
- FAIL
- BLOCKED
- MISSING
- UNKNOWN

只有当前代码、测试、对应 SHA 的 CI / 专项验收均满足，才能标 PASS。PR checks 排队或运行中不是 PASS；旧 SHA 绿灯不代表新 SHA；单测通过不等于 live 通过；单只 ETF 通过不等于全市场通过；文档完成不等于功能完成；原生构建不等于设备安装验收。

---

## 15. Agent 并行实施和变更治理

采用“主线基线 + 独立工作分支 + 小批量集成 + 自动验收”。

### 15.1 文件所有权

- 同一文件同一时间只能有一个活跃修改者；
- 并行分支不得同时修改相同文件；
- 共享类型和数据契约先冻结，再启动依赖分支；
- 跨分支接口通过已合并契约或固定 commit SHA；
- 不创建没有明确职责和文件边界的额外 Reviewer / Integrator 角色。

### 15.2 工作流拆分建议

| 工作流 | 文件范围 | 不得修改 |
|---|---|---|
| 股票池适配 | universe provider、分类、股票池测试 | MACD 公式、账本类型 |
| 日线 Provider / Cache | 历史抓取、分页、缓存、限流 | UI、账本 |
| 聚合与指标适配 | 周月聚合、MACD adapter、指标测试 | 行情来源实现、Fund |
| 前端筛选与导入 | 扫描 UI、FilterConfig、ImportPlan | MACD 公式、行情抓取 |
| 集成负责人 | 合并、冲突处理、全回归、台账 | 不得臆造分支验收结果 |

只在确实有并行收益时拆分；不要将强依赖任务拆成长期互等分支。

### 15.3 分支交付字段

每个分支交付必须包含分支名、base SHA、负责范围、实际变更文件、新增测试、定向测试结果、完整构建结果、阻断和未覆盖范围、commit SHA。

集成后检查 PR diff、ahead / behind、冲突和重复实现。

### 15.4 CI 和完成声明

- 新提交必须有针对准确 SHA 的 CI；
- CI 运行时可继续推进无文件冲突的其他任务；
- 失败定位到具体 job / step，做最小修复；
- 不删除测试、不降低断言、不把失败改成 skip；
- merge 后核对 main merge commit 及其 CI；
- PR open、CI green、已提交、已合并是不同状态；
- 只有已合并且必需的合并后门禁通过，阶段才能标 PASS。

---

## 16. 建议模块边界

先检查当前仓库，不得为了套用目录结构大规模搬迁。

可考虑：

- src/etf-screener/types.ts：类型；
- src/etf-screener/filter.ts：纯条件求值；
- src/etf-screener/filter.test.ts：条件测试；
- src/etf-screener/aggregate.ts：周月聚合；
- src/etf-screener/aggregate.test.ts：周期测试；
- src/etf-screener/import-plan.ts：基金加入计划；
- src/etf-screener/import-plan.test.ts：去重 / 幂等测试；
- scripts/etf-screener/：Node 扫描任务；
- scripts/etf-screener/tests/：Provider / cache / integration 测试；
- docs/ETF_SCANNER_EXECUTION_LEDGER.md：阶段状态与证据。

Provider、cache、snapshot repository、scheduler 用适配器隔离。纯函数不得直接请求网络或写文件。需要复用 MACD 时调用现有函数；若需调整导出，只做最小兼容修改并保留原有行为测试。

---

## 17. 完成定义

全部交付必须同时满足：

1. P0～P7 必需验收均 PASS；
2. 当前 main 包含实现；
3. 合并后 CI 覆盖准确 main SHA；
4. 真实行情专项证据可追溯；
5. 股票池、历史覆盖、来源、复权和确认范围如实披露；
6. 月 / 周 / 日条件可独立配置；
7. 用户可单只或批量自主加入 ETF；
8. 加入操作不覆盖、不污染原账本；
9. confirmed / preview 完全隔离；
10. 不存在未解决的必需 FAIL、BLOCKED、MISSING 或 UNKNOWN。

未满足时按真实状态报告，不得以“基本完成”替代证据。

**最终产品行为：后台维护全市场指标快照，用户自行定义筛选条件，筛选器呈现可判断结果，用户主动决定哪些 ETF 加入个人基金档案。**
