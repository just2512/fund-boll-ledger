# A 股证券多周期技术形态扫描执行手册

> 版本：1.2（个人使用修订版，2026-12-18）  
> 状态：v1.2 产品与执行基线；实现状态以执行台账为准，文档更新不代表新增能力已实现  
> 仓库：just2512/fund-boll-ledger  
> 历史源码核验基线 SHA：14ea2a0059cb542839665d8c66cf9e4af7c39bb8  
> v1.1 文档分支起点 main SHA：607e603b080e0e52243b6bec76c5601769fde580  
> 本轮已复核：当前 main 的 src/macd.ts（blob 83a29288a442f16564beffc53a7740ab1f72f81e）仍使用 histogram = 2 × (DIF − DEA)；其他源码基线事实必须在 P0 启动前逐项对当前 main 复核  
> v1.2 基线 main SHA：c48cbac4434230d3f444cc4d13d73d76f337d2c9  
> 日期：2026-12-06

**个人使用修订优先级（2026-12-18）：** 本手册末尾“个人使用最终实施约束”是对 v1.2 既有工程流程、策略顺序和 Sequoia-X 借鉴范围的最新修订；如与前文旧模板、旧流程或旧策略排序冲突，以该修订为准。它不改变既有功能定义、数据正确性门槛或台账中的历史验收状态。

本手册是 A 股股票与沪深场内 ETF 多周期技术形态扫描器的唯一实施依据。任何 Agent、开发者或恢复会话都必须先读取本手册及配套执行台账，再核对当前 main、源码、分支和 CI。不得仅凭聊天摘要推断接口、计算规则、功能状态或验收结论。

**本手册冻结的是产品范围、数据契约、阶段顺序和验收标准，不代表 P0～P9 已经实现。** 任何 PASS 都必须由实际代码、对应提交 SHA、测试和可追溯证据支持。

> **v1.2 执行优先级声明**：本手册保留 v1.1 中仍适用的 MACD 公式、容差、条件求值、快照、账本隔离和历史验收规则；v1.2 新增章节对资产范围、运行方式、阶段顺序和数据源决策具有更高优先级。凡 v1.1 旧章节仍出现“仅 ETF”“自动调度 / 定时扫描 / 轮询”“后台发布”等与 v1.2 冲突的描述，一律以 v1.2 为准。Agent 必须按 v1.2 修订冲突文字，不得同时实现相互矛盾的运行方式。


---

## 0. 权威关系和恢复执行

### 0.1 本手册的授权范围

本手册约束新增 A 股证券扫描工作流：沪深场内 ETF 与 A 股股票池、日线历史获取与缓存、周月聚合、复用现有 MACD、资产适配的策略条件、单页多选、手动刷新、结果展示，以及 ETF 用户主动加入基金。股票与 ETF 分阶段启用；具体顺序以本手册 v1.2 章节为准。

既有基金账本、交易、持仓、费用、BOLL + MACD 单基金页面及其确认规则继续由原有文档和源码约束。本手册不授权重写或放宽既有功能。

### 0.2 文档权威关系和冲突处理

1. 本手册是 ETF 扫描器的唯一产品 / 数据 / 技术 / 阶段 / 验收规范；任何 Agent 不得以聊天记录、PR 描述、路线图摘要或自行理解替换本手册。
2. `docs/ETF_SCANNER_EXECUTION_LEDGER.md` 是阶段状态和证据的唯一权威记录；状态必须反映当前代码、SHA、测试和 CI，手册中的历史案例不自动构成当前 PASS。
3. `docs/EXECUTION_CONTRACT.md` 负责仓库通用变更治理和 Agent 工作流程；ETF 扫描器的具体范围、阶段编号和技术规则以本手册为准。
4. `docs/ROADMAP.md` 只是项目级索引，不是实施验收依据；如路线图文字与本手册 / 台账不一致，以本手册和台账为准。
5. 本手册允许扫描器拥有独立数据管线和页面；正式运行宿主为现有 Tauri 应用。Node 脚本仅作开发期工具，未经批准不得新增常驻 Node 服务或 sidecar。
6. 若出现未定义的复权口径、周期确认、交易所状态、来源兼容、不可逆账本迁移或数据冲突，停止受影响的修改并记录 BLOCKED / UNKNOWN，不得自行猜测。
7. 不得以降低门槛、跳过失败、伪造行情、删除测试或更改验收标准制造通过结果。

### 0.3 每个 Agent / 新会话必读

开始工作前按顺序读取以下文档和代码；不得只阅读摘要或只挑选与当前任务直接相关的一段：

1. 本手册：docs/ETF_SCANNER_EXECUTION_HANDBOOK.md
2. 执行台账：docs/ETF_SCANNER_EXECUTION_LEDGER.md
3. docs/EXECUTION_CONTRACT.md
4. docs/TECHNICAL_STATE_COMPUTATION_CONTRACT.md
5. docs/DATA_AND_FORMULAS.md
6. docs/MACD_EMA_SEED_SENSITIVITY.md
7. src/macd.ts、src/market-data.ts、src/technical-state/series.ts、src/technical-state/engine.ts
8. src/types.ts、src/storage.ts、src/App.tsx
9. .github/workflows/frontend-checks.yml 和相关测试

随后重新核对当前 main SHA、工作分支和工作区、相关 PR 的 base/head/diff/ahead-behind、MACD 签名与 EMA seed、收盘确认规则、行情源参数和历史覆盖、IndexedDB 结构、Fund 写入调用链，以及覆盖当前 SHA 的 CI。逐一检查手册和台账中的代码路径、函数名、接口参数和已有实现是否仍存在；旧 PR、旧绿灯和聊天记录不能代替核验。若相关文件已被改动，先以当前 main 重新建立事实基线，再编写阶段任务卡。

---

## 1. 产品目标与职责边界

新增 A 股股票与沪深场内 ETF 多周期技术形态扫描器。用户通过同一多选入口选择资产类型并手动刷新；第一批优先完成 ETF 的月线、周线、日线 MACD 条件扫描，再按 v1.2 顺序扩展股票池、数据源适配和技术形态策略。

后台负责股票池、行情、指标和快照；前端负责条件配置、条件求值、结果展示；只有用户主动选择后，才把 ETF 基本资料加入现有基金档案。

| 子系统 | 负责 | 不负责 |
|---|---|---|
| 数据与指标引擎 | 股票池、日线、缓存、周月聚合、MACD、快照 | 不按用户条件裁剪全市场数据 |
| 条件筛选器 | 对完整快照按用户条件求值 | 不逐只请求行情，不重新计算 MACD |
| 我的基金账本 | 保存用户主动加入的基金和原有交易 | 不自动接收扫描结果，不保存指标快照 |

每次用户手动刷新时获取所选资产池未按用户筛选条件裁剪的市场指标数据。用户改变已有缓存可计算的比较符、周期开关或历史门槛时，前端立即重新筛选，不重新抓行情。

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

本节区分历史基线与当前 main 的验证结果，防止把历史限制误写成当前代码事实。

历史基线 SHA `14ea2a0059cb542839665d8c66cf9e4af7c39bb8` 已核实：

- 东方财富历史 K 线使用 `fqt=0`，即不复权；
- 东方财富历史请求使用 `lmt=1000`；
- 腾讯历史请求当时使用 320 根；
- 原有单基金行情流程按单只基金和周期调用，不是全市场批量扫描；
- 原有来源回退不授权逐根混合来源；
- 百度报价缺少可信源端日期时，不参与确认收盘判断；
- 当时尚无已验证的历史分页实现。

当前 main 分支起点 SHA `607e603b080e0e52243b6bec76c5601769fde580` 已额外核实：

- `scripts/etf-screener/fetch-history.mjs` 已实现东方财富 `push2his` 历史日线分页：`klt=101`、`fqt=0`、单页 `lmt<=1000`；
- 后续分页使用本页最早交易日减一天作为 `end`，向更早日期获取；
- 2026-12-06 对单只 ETF `510300` 实测取得 2000 根，范围为 2018-09-04 至 2026-12-04；
- `src/etf-screener/history.ts` 已有分页边界、分页合并、重叠冲突检测和缓存键纯函数；
- 当前网络脚本仍是单只 ETF 命令，最多循环 20 页；该结果只证明这只标的该次分页成功，不能推导全市场覆盖、任意上市历史完整或长期源稳定。

仍未证明：

- 全市场批量获取和所有 ETF 的历史覆盖；
- 持久化缓存、断点续跑、有界并发、逐只失败隔离；
- 腾讯超过当前已知 320 根请求的历史覆盖；
- 百度历史深度及其复权语义；
- 不同来源能否严格满足同一不复权序列契约；
- 官方上交所 / 深交所 ETF 列表是否已有稳定可用的自动化接入。

不得把单只 510300 的 2000 根实测扩大解释为全市场分页验收。P1 / P2 后续必须按实际当前 main 重新核验源码和真实请求结果。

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

### 2.5 当前 main 已有 ETF 扫描代码（v1.1 实施前必须复用与差异核对）

截至 v1.1 文档分支起点 main SHA `607e603b080e0e52243b6bec76c5601769fde580`，仓库已存在以下纯函数 / 单标的适配代码：

| 文件 | 当前能力 | 仍未覆盖 |
|---|---|---|
| `src/etf-screener/types.ts` | v1 FilterConfig / 快照类型 | v2 Operand、lag、abs、cross、AND/OR、historyTail |
| `src/etf-screener/filter.ts` | 五比较符、相对容差、AND 三值求值 | v2 新规则与周期组合求值 |
| `src/etf-screener/aggregate.ts` | 日线聚合周线 / 月线 | 交易日历核验、真实样本逐根验收 |
| `src/etf-screener/snapshot.ts` | 调用现有 `macd.ts`，生成单周期 DIF / DEA / histogram / difMinusDea 快照 | 最近 10 根历史尾部、确认数据质量和真实源验收 |
| `src/etf-screener/scan-engine.ts` | 从单只日线和基础资料构建三周期行与快照头字段 | 全市场扫描调度、持久化和发布 |
| `src/etf-screener/history.ts` | 分页边界、合并、重叠差异检测、缓存键纯函数 | 持久化缓存、断点续跑、并发调度 |
| `scripts/etf-screener/fetch-universe.mjs` | 东方财富 ETF 列表拉取 | 交易所官方数据、分类和状态核验 |
| `scripts/etf-screener/fetch-history.mjs` | 单只 ETF 东方财富不复权历史拉取与分页 | 全市场批量和故障恢复 |
| `src/etf-screener/import-plan.ts` | 用户选择行转成去重 / 冲突处理计划 | UI、AppData 写入及备份回归 |

当前 `snapshot.test.ts` 和 `scan-engine.test.ts` 共覆盖 8 个单元测试；输入由本地测试 fixture 生成，不是实时行情验证。现有快照只输出最新指标值，没有 historyTail；不能将 v1.1 设计字段误写为已实现能力。

实施时先在当前 main 重新读取这些文件和对应测试，增量扩展既有实现，不得平行重写第二套 MACD、聚合、历史分页或导入计划。原文件内的阶段注释可能仍沿用旧 P5 等编号，阶段归属以本 v1.1 手册和最新台账为准。

--- 

## 3. 统一数据契约

### 3.1 第一阶段复权

P0～P8 的价格序列扫描沿用当前不复权口径；P9 的基金净值总收益比较是独立数据序列，不得混入 MACD 价格序列：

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

展示、快照和导出继续保留项目原始柱体值；规则求值统一使用规范化比较尺度：

- DIF、DEA、difMinusDea 的比较值保持原值；
- histogram 在进入比较器前先转换为 histogram / 2，即 DIF − DEA；
- abs 变换在上述规范化之后执行；
- 用户界面输入柱体数值阈值时，负责按同一规则转换，不能把展示单位直接当成内部比较单位；
- 规范化后所有比较值都处于价格差值尺度，容差只定义一次，避免 histogram 的两倍系数造成阈值不一致。

因此，“柱体正负”与“DIF/DEA 关系”完全等价：`histogram > 0` 与 `DIF > DEA` 同义，`histogram < 0` 与 `DIF < DEA` 同义；柱体穿越零轴也对应 DIF / DEA 线关系穿越。柱体零轴与 DIF/DEA 关系不能被界面描述为两份相互独立的趋势证据，不能因同时满足而重复计作双重确认。项目 histogram 的实际展示口径仍然是两倍，不得为了比较方便改写快照值。

### 3.3 版本化容差

v1 初始候选策略：

- mode = relative-to-close
- epsRel = 1e-4
- eps = epsRel × abs(close)

容差统一定义在规范化后的 DIF − DEA 价格差值尺度上。DIF / DEA 比较、柱体比较、abs 变换后的比较和 cross 事件都先转换到该尺度，再使用同一周期的 eps。histogram 原始值先除以 2；不能直接拿原始两倍柱体值与未放大的 eps 比较。

close 是同一周期最后一根实际参与计算的正数收盘价。比较两个规范化数值 a、b，令 d=a-b：

| 比较符 | 规则 |
|---|---|
| gt | d > eps |
| gte | d >= -eps |
| eq | abs(d) <= eps |
| lte | d <= eps |
| lt | d < -eps |

常数 Operand 使用规范化价格差值尺度存储；UI 若按柱体展示单位输入，应先除以 2 再写入配置。比较器不得因 UI 展示格式不同而重新定义 EPS。

1e-4 是 v1 候选值，不是已验证的最优值。P0 必须以不同价格量级、周期、DIF 接近零、DIF 接近 DEA、柱体接近零和柱体连续变化的真实 ETF 样本做敏感性验证。若不合适，P0 结束前修订默认值并升级 tolerance version，不得在不同模块私设 EPS。

变化条件和零轴条件不另设未经验证的固定容差。只有数据测试证明需要不同容差族时，才允许新增独立 tolerance policy/version，并提供冲突边界和回归样本；不能在 UI 或扫描服务里私设 magic number。

界面展示的 DIF / DEA / histogram 精度必须足以核对实际判定，并同时说明容差尺度、换算规则和版本。格式化只影响展示，不影响比较。

### 3.4 可配置条件数据模型

条件是配置数据，不是固定编码。建议类型：

~~~typescript
export type CompareOp = 'gt' | 'gte' | 'eq' | 'lte' | 'lt';
export type MacdMetric = 'dif' | 'dea' | 'histogram';
export type MetricTransform = 'identity' | 'abs';
export type LagBars = 0 | 1 | 2 | 3 | 4 | 5;

export type Operand =
  | {
      kind: 'metric';
      metric: MacdMetric;
      lagBars: LagBars;
      transform?: MetricTransform;
    }
  | {
      kind: 'constant';
      value: number;
      unit: 'canonical-price-difference';
    };

export type Rule =
  | {
      kind: 'compare';
      left: Operand;
      op: CompareOp;
      right: Operand;
    }
  | {
      kind: 'cross';
      metric: 'dif' | 'histogram';
      direction: 'up' | 'down';
      withinBars: 1 | 2 | 3 | 4 | 5;
    };

export interface PeriodCondition {
  enabled: boolean;
  minBars: number;
  combine: 'and' | 'or';
  rules: Rule[];
}

export interface FilterConfig {
  schemaVersion: 2;
  monthly: PeriodCondition;
  weekly: PeriodCondition;
  daily: PeriodCondition;
  periodCombine: 'and' | 'or';
  tolerance: {
    version: string;
    mode: 'relative-to-close';
    value: number;
  };
}
~~~

字段语义：

- lagBars=0 表示当前快照模式下最新一根指标 K 线；1 表示前一根，依次类推；
- confirmed 模式的历史尾部只包含已确认 K 线；preview 模式可包含临时最新 K 线，且必须带 provisional 标记；
- compare 的左右双方都可以独立指定 metric、lagBars 和 transform；
- transform='abs' 表示对规范化后的指标值取绝对值；
- cross 是明确的零轴穿越事件，不用单次滞后比较模拟；
- withinBars=N 表示检查最近 N 对相邻指标值，至少需要 N+1 根历史值；
- cross up 要求前值低于 -eps、后值高于 +eps；cross down 反之。穿越必须离开容差带，不能把在零轴附近抖动当作有效穿越；
- cross 的 withinBars=N 检查最近 N 对相邻指标值：任一对满足穿越条件即为 true；全部 N 对均有有效数据且没有穿越才为 false；历史不足或存在无法核验的数据且没有已确认穿越时为 null。
- cross 不可判断所需历史不足时返回 null，而不是 false。

柱体变化的 UI 应使用不歧义的名称：

| UI 名称 | 编译后的条件 |
|---|---|
| 柱体上升（带符号） | H0 > H1 |
| 柱体下降（带符号） | H0 < H1 |
| 远离零轴 | abs(H0) > abs(H1) |
| 靠近零轴 | abs(H0) < abs(H1) |
| 柱体基本不变 | abs(H0-H1) <= eps（在规范化尺度求值） |

说明：负柱从 -0.05 变为 -0.02 时，柱体数值上升但绝对值缩小；从 -0.05 变为 +0.03 时，发生向上穿越，但绝对值也缩小。UI 必须分别解释带符号方向、绝对值变化和穿越事件，不能把三者合并成“动能增强 / 减弱”。

连续 N 次变化不是单个比较。它必须编译为 N 个原子比较并在该连续条件内部取 AND：

- 连续 N 次上升：H0>H1、H1>H2……H(N-1)>HN；
- 连续 N 次下降：反向比较；
- 连续 N 次远离零轴：对 abs(H) 展开 N 个连续比较；
- 连续 N 次靠近零轴：对 abs(H) 展开 N 个连续比较。

N 的 v1 范围为 1～5。N 次连续变化需要 N+1 根指标值。不得把“连续 5 次变化”解释成 5 根 K 线。

组合逻辑：

1. 月、周、日分别启用 / 停用；每周期独立配置 minBars、rules 和周期内 combine；
2. 周期内 AND / OR 可配置，默认 AND；
3. 启用周期之间的 AND / OR 可配置，默认 AND；
4. 对 AND：任一子项 false 则 false；全部 true 才 true；其余为 null；
5. 对 OR：任一子项 true 则 true；全部 false 才 false；其余为 null；
6. disabled 周期不参与整体求值，也不因其历史不足阻止判断；
7. 已启用周期没有有效规则时，配置无效；
8. 全部周期未启用或没有有效规则时，禁止默认匹配全部 ETF；
9. 改变条件只重新执行前端求值，不重新抓行情；
10. FilterConfig 与市场指标快照分开保存。

历史不足以支撑任一 lag 或 cross window 时，该规则为 null。其他规则和周期仍需完整求值并保留诊断，不能短路丢失审计信息。

#### v1 → v2 配置迁移

当前 main 已存在 `FilterConfig schemaVersion: 1` 的类型和求值器。升级到 v2 不能只改 TypeScript interface；必须提供确定性迁移函数和测试：

- `schemaVersion: 1` 映射为 `schemaVersion: 2`；
- 旧 `combine: 'and'` 映射为 `periodCombine: 'and'`；
- 每个旧 `PeriodCondition` 的组合映射为 `combine: 'and'`；
- 旧规则左值指标转换为 `{ kind: 'metric', metric: oldLeft, lagBars: 0, transform: 'identity' }`；
- 旧右值 `{ kind: 'zero' }` 转换为 `{ kind: 'constant', value: 0, unit: 'canonical-price-difference' }`；
- 旧右值 `{ kind: 'metric', metric }` 转换为 `{ kind: 'metric', metric, lagBars: 0, transform: 'identity' }`；
- 比较符和 tolerance 的数值 / version 原样保留；迁移不得暗中调整用户原有阈值；
- 旧配置全部关闭或启用周期无有效规则时，迁移后仍标为无效配置，不得自动匹配全部 ETF；
- 未知 schemaVersion、字段损坏或无法完整映射时，保留原始配置数据并报告迁移失败 / 需人工处理，不得静默覆盖。

P0 验收必须覆盖 v1→v2 正常迁移、重复迁移幂等、损坏配置保护、未知版本保护、迁移前后既有规则语义一致。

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

P1 同时为同指数分组预留可空资料字段。只有可信产品资料明确支持时才能赋值：

~~~typescript
export interface EtfBenchmarkMetadata {
  verification: 'verified' | 'pending' | 'conflict';
  indexProvider?: string;
  indexCode?: string;
  indexName?: string;
  indexMethodologyVersion?: string;
  returnType?: 'price_return' | 'total_return' | 'net_total_return' | 'unknown';
  currency?: string;
  fxHedged?: boolean;
  strategyType?: 'passive' | 'enhanced' | 'leveraged' | 'inverse' | 'other' | 'unknown';
  replicationMethod?: 'full' | 'sampling' | 'synthetic' | 'other' | 'unknown';
  evidenceSource?: string;
  sourceUpdatedAt?: string;
  verifiedAt?: string;
}
~~~

规则：

- 指数编制机构 + 指数代码是识别基准的必要字段；名称相似不能作为归组依据；
- 价格指数、全收益 / 净收益指数、计价币种、汇率对冲状态和指数方法版本必须明确；
- passive / enhanced / leveraged / inverse 等策略类型与复制方式必须单独记录，不能仅凭指数相同推断产品策略相同；
- 资料缺失时 verification='pending'，冲突时为 conflict；不得补零、猜测或自动归组；
- 每个关键字段必须能追溯到来源和更新时间；来源证据不足时保持 unknown / pending；
- 这些字段是可选元数据，不得成为 P0～P4 全市场 MACD 扫描的前置依赖。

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

当前 main 已有单只标的分页实测，不应再把“完全没有分页实现”当作现状：

- 东方财富 `push2his`：`klt=101`、`fqt=0`、`lmt<=1000`；
- 翻页方式：下一页 `end = 本页最早交易日 - 1 天`；
- 实测样本：510300，2000 根，2018-09-04 至 2026-12-04，记录于 2026-12-06；
- 对应实现：`scripts/etf-screener/fetch-history.mjs`；分页与合并纯函数位于 `src/etf-screener/history.ts`。

该实测只能证明单只 510300 在该次运行中取到 2000 根，不能证明所有 ETF 都能取到相同深度，也不能证明目标上市以来的完整历史。当前脚本尚无持久化缓存、断点续跑、有界并发、单只失败隔离和全市场扫描。

P2 仍需实测不同上市年份、不同资产类别的历史深度、分页边界和返回缺口；同时验证重叠日期、错误代码、空页、限流、源端修订和中断恢复。腾讯、百度不得沿用东方财富的分页参数或语义，必须分别验证。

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

后台不执行用户条件过滤，发布完整指标快照。前端根据用户本地 FilterConfig 求值。建议类型：

~~~typescript
export type ScanMode = 'confirmed' | 'preview';
export type PeriodKey = 'monthly' | 'weekly' | 'daily';

export type PeriodDataStatus =
  | 'ready' | 'insufficient_history' | 'data_error' | 'unavailable';

export interface MacdHistorySnapshotPoint {
  date: string;
  close: number;
  dif: number;
  dea: number;
  histogram: number;
  provisional: boolean;
}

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
  historyTail: MacdHistorySnapshotPoint[];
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
  benchmark?: EtfBenchmarkMetadata;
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

快照历史尾部规则：

- P0 v1 最多支持 lagBars / withinBars=5；每周期必须至少保存最近 6 根指标值；
- 实际快照统一保留最近 10 根作为实现余量，且 schema / UI 不得允许超过快照能力的 lookback；
- barCount 表示参与本次指标计算的完整有效历史根数，不等于 historyTail.length；
- historyTail 只保存用于近期条件判断的末端指标，不代替完整历史计算，也不承担前端重新计算 EMA；
- 若将来 lookback 最大值提高，必须同步提高尾部长度、升级 schemaVersion 并增加边界测试；
- historyTail 中每根都记录日期、close、DIF、DEA、原始 histogram 和 provisional；
- confirmed 快照的 historyTail 全部 provisional=false；preview 只允许最新临时 K 线标 provisional=true；
- 任何 lag / cross 所需值缺失时，相关规则返回 null；
- 缺失数值不写 0，指标历史不足不补值。

整体条件结果是用户配置的派生值，不属于市场数据。禁止在 EtfScanRow / EtfScanSnapshot 持久化 overall、match、no_match、unjudgeable、matchedRules 或针对某个用户的筛选结果。FilterConfig 也不得写入市场快照。

asOf 是指标确认 / 预览数据日期，不能用生成时间代替；generatedAt 单独记录任务生成时间。historySource 和 quoteSource 分开；lastBarDate 是实际最后参与计算的 K 线日期；adjustment、公式版本、EMA seed、聚合版本和容差版本必须显式记录。

confirmed 和 preview 使用不同文件、缓存 key、存储槽；不得互相覆盖。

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

至少支持：

- 月 / 周 / 日启用开关、各周期 minBars；
- DIF / DEA / histogram 指标选择；
- 比较规则左右 Operand 的 lagBars 和 identity / abs 变换；
- 大于、大于等于、等于、小于等于、小于；
- cross up / down 与 withinBars；
- 柱体上升 / 下降、远离零轴 / 靠近零轴、连续 N 次变化的可读预设；
- 周期内 AND / OR、启用周期之间 AND / OR；
- 规范化容差说明及配置版本；
- confirmed / preview 模式标记和临时数据说明。

FilterConfig 保存于 IndexedDB app-meta 独立键，不进入 AppData / 账本 JSON。schemaVersion 从 v2 起包含 lagBars、transform、cross、规则组合逻辑和容差规范化口径。

建议预设：空白配置、三周期同一条件、三个周期分别配置、月线宽松 60 根、柱体变化条件、用户自定义配置。预设只是配置模板，不改变公式或快照。

结果显示名称、代码、交易所、资产类别、国内 / 跨境、指数核验状态、三周期当前值及近期历史尾部、barCount / requiredBars、lastBarDate、来源、源端报价时间、instrumentStatus、问题原因和是否已加入。

支持代码 / 名称搜索、类型和市场范围过滤、overall 状态过滤、指标排序。overall 由前端实时派生：match / no_match / unjudgeable。历史不足、stale、data_error 或历史尾部缺失不能伪装成 no_match。

改动 FilterConfig 不得触发行情请求；摘要和逐行结果必须一致。

## 10. P6：用户自主加入我的基金

扫描器只发现 ETF；只有用户明确点击单只加入或批量加入，才创建 Fund。加入是把产品登记到个人基金档案，不是买入操作，也不代表当前 MACD 条件满足。match / no_match / unjudgeable 均不得自动触发加入；用户可从任一状态的有效标的明确选择加入。不得扫描到就自动创建。

### 10.1 交互

支持单只加入、多选批量加入、已加入标记、“仅看尚未加入”过滤，以及新增 / 已存在 / 需确认数量反馈。MACD 状态应作为独立信息显示；不因 no_match 或 unjudgeable 隐藏产品，也不把 match 当成导入资格证明。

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

## 11. P7：盘中预览

预览与确认模式是两套独立数据生命周期。

预览以已确认日线为底；获取可信最新报价；未收盘时追加 / 替换临时日线；从同一份日线生成日、周、月输入。三个周期使用同一最新价格，进行中周期标 provisional。缺少可信源端日期 / 时间时不得生成临时 K 线。

预览调用现有 MACD 纯计算函数，使用独立包装层，不修改已确认引擎。

confirmed / preview 使用独立快照、文件 / 缓存 key、asOf、quoteTime。preview 不覆盖 confirmed，页面明确标注临时。预览不生成确认事件，不写入账本或账本备份。

盘中预览（如启用）仅由用户手动触发，不运行盘中轮询。预览必须依据可信源端日期 / 时间和交易日历；假期、收盘或报价源异常时明确拒绝或降级。不得承诺公开行情源 SLA。

---

## 12. P8：手动刷新完整性与数据一致性验收

P8 不执行收盘后自动扫描或后台调度。用户手动点击刷新后，系统按所选资产池完成行情读取、历史增量、指标计算和本地快照更新；未确认 K 线不得覆盖确认快照。失败时保留上次成功结果并标注 stale / UNKNOWN 原因。

验收覆盖：取消与断点续跑、单证券失败隔离、双资产池独立进度、全局并发限流、重复刷新幂等、缓存有效性、来源 / 复权口径一致性、结果快照校验与回滚。GitHub Actions 只执行代码 CI 和用户明确触发的构建 / 测试，不运行市场扫描；禁止 schedule 事件、cron、Worker 常驻任务和消息推送。

---

## 13. P0～P9 阶段和门槛

阶段顺序不可跳过。P0～P8 是 MACD 全市场扫描主线；P9 同指数 ETF 产品质量比较依赖额外产品资料源，单独排期，不得阻塞 P0～P8。需要并行时按文件边界拆分短生命周期分支，依赖已冻结契约。

### P0：数据契约和条件模型

范围：MACD 公式 / EMA seed / 35 根公式下限；不复权口径；规范化比较尺度与版本化容差；lagBars / abs / compare / cross 条件模型；连续 N 次变化的原子规则展开；周期内与周期间 AND / OR；三值判定；历史门槛；快照 schema；近期历史尾部；配置、快照与账本隔离。

验收：公式与 histogram 原始两倍定义；histogram / 2 规范化比较；五种比较符及容差边界；不同指标与常数的规范化；lagBars=0～5；abs 变换；cross up / down 的容差边界和 withinBars=1～5；连续 N 的展开与 N+1 根需求；周期内 / 周期间 AND / OR 的三值真值表；disabled / 空规则 / 全空配置；minBars<35 拒绝；100/160/160 默认及月60宽松预设；最近 10 根尾部快照；真实数据容差敏感性；AppData / Fund / Trade / PriceSnapshot 结构不变。

P0 交付必须包含可执行纯函数、测试、契约、运行说明和台账证据，不能只有 interface 类型。

### P1：ETF 股票池与基准元数据

接入上交所、深交所官方列表；东方财富交叉核验；分类 / 上市日期 / 交易状态来源；股票池版本；为 indexProvider、indexCode、indexMethodologyVersion、returnType、currency、fxHedged、strategyType、replicationMethod 预留可空字段及来源证据。

验收：官方接口真实成功、沪深分别验证、字段可解析、分类可追溯、差异清单存在、货币默认排除但可纳入、不确定状态为 unknown、新增 / 退市 / 名称 / 分类变化有回归样本。指数字段只有来源证据充分才标 verified；资料缺失为 pending，冲突为 conflict。不得硬编码预期数量充当全量验收。指数元数据缺失不能阻断 MACD 股票池扫描。

### P2：日线、缓存与限流

实测历史深度和分页；分段补齐；断点续跑；增量更新；重叠校验；统一来源与复权；有界并发和逐只错误隔离。

验收：覆盖不同上市时间和类型；真实验证 100 根月线所需日线深度；不足的 ETF 如实标记；来源切换整段重取；无逐根跨源混用；中断可恢复；第二次运行只请求增量和必要重叠；429、超时、5xx、错代码、空数据、缺口和返回结构变化有测试；逐只统计成功 / 失败 / 历史不足。

### P3：周月聚合与 MACD 对照

从同一日线聚合周月；复用 MACD；收盘确认；输出完整确认快照和最近 10 根指标历史尾部。

验收：5～10 只真实 ETF 逐根对照，覆盖股票、债券、商品、跨境、较新上市和有分红 / 除息历史的样本（实际存在时）；比较周期键、lastBarDate、close、barCount、DIF、DEA、原始 histogram、规范化比较值和最近历史尾部；与当前直接周 / 月行情对照；说明节假日、短周、月末差异；测试周末、周一、短周、月末最后交易日、次月首个交易日、数据延迟和缺失；批量与前缀计算一致；未来 K 线不改变过去结果；真实样本不得用模拟值替代。

**P3 未 PASS 前，不开始 P4 正式条件 UI，也不开始 P5 指数分组视图或 P6 加入基金。**

### P4：可配置条件筛选 UI

条件编辑、预设、lag / abs / cross、连续 N 条件、规则 AND / OR、配置保存、前端求值、三种 overall、搜索排序和数据质量显示。

验收：改条件不产生行情请求；周期独立启停；周期内 / 周期间 AND / OR 正确；空配置阻止；历史不足和 lag 不足判为 unjudgeable；显示 raw 指标与规范化判定说明、historyTail、barCount、minBars、lastBarDate 和来源；历史不足 / stale / data_error 不伪装成 no_match；摘要与逐行一致；桌面、窄屏和 Tauri WebView 回归；Playwright 覆盖条件操作。

### P5：同指数分组视图（只分组，不比较、不排名）

根据已核验的指数基准元数据建立分组视图。核心分组键至少包括 indexProvider、indexCode、indexMethodologyVersion、returnType、currency、fxHedged；不能只按名称或代码前缀归组。

strategyType 和 replicationMethod 作为产品属性明确展示。增强、杠杆、反向、汇率对冲或复制方式不同的产品，不得在界面上被暗示为完全同质的可比产品；后续比较阶段须按策略 / 复制方式分层。

验收：同一指数不同名称仍能按权威字段分组；指数代码、收益口径、币种、对冲状态或方法版本不同不得误并组；信息缺失 / 冲突进入“指数信息待核实”区域；同组同时显示 match、no_match、unjudgeable 和未配置条件的 ETF，不得只显示当前 MACD 命中行；不按原始 MACD 值排序、不打分、不自动选唯一产品。

### P6：用户自主加入我的基金

单只加入、批量加入、ImportPlan、去重、冲突确认、字段映射和已加入状态。任何 MACD overall 状态都不自动触发加入；只有用户主动选择才写账本。

验收：交易所+代码唯一；已有 Fund 不变；market 未确认进入 needConfirm；批次去重和重复点击幂等；用户可从 match / no_match / unjudgeable 的有效产品中主动加入；价格全空；不产生交易 / 快照 / 持仓；JSON 备份及现有账本 CRUD / 盈亏回归；无不必要 IndexedDB schema 变更。

### P7：可选手动盘中预览

仅在用户主动刷新时读取可信最新报价并生成临时日线；不轮询、不自动刷新。临时日线与确认历史 / 快照隔离。

验收：confirmed 不被覆盖；三周期同一价格输入；provisional 标记正确；无可信时间拒绝生成；不写账本；真实快照回放。

### P8：手动刷新完整性验收

验收手动刷新、全局限流、双池独立进度、取消、断点续跑、失败隔离、缓存命中、重复刷新幂等、来源 / 复权一致性、快照校验与失败回滚。不配置定时扫描、收盘调度、常驻服务或消息推送。

### P9：同指数 ETF 产品质量比较（独立后续阶段）

该阶段不参与 MACD 命中判断，不用同指数产品比较替换 MACD 技术筛选，也不阻塞 P0～P8。必须先完成产品资料来源核验，只有字段可追溯时才开发相应指标；来源尚未验证的字段保持 MISSING / UNKNOWN。

数据与口径：

1. 基金端使用考虑分红的复权单位净值收益序列，或经核实确实按分红再投资口径计算的累计净值序列。不得把场内交易价格的前复权 K 线直接当作基金净值总收益。若累计净值口径、分红处理方式或再投资假设无法核实，该基金总收益为 UNKNOWN。
2. 指数端必须使用与基金跟踪基准完全一致的指数编制机构、指数代码、方法版本、收益口径（价格 / 全收益 / 净收益）、币种和日期区间。价格指数只能与价格指数口径比较，全收益 / 净收益指数也必须严格对应。
3. 对固定观察窗口，跟踪偏离 TD = ETF 净值总收益 − 同口径指数收益。展示有符号值和绝对值，并标明观察窗口、起止日期、数据根数和更新时间。正负号用于描述过去实际相对收益方向；绝对值用于描述偏离幅度。不要把“偏离数值越低”写成适用于所有目的的结论。
4. 跟踪误差 TE 使用对齐日度主动收益差的标准差年化：`TE = std(activeDailyReturns) × sqrt(annualizationTradingDays)`，其中 `activeDailyReturn = ETF total-NAV daily return − index daily return`。样本标准差口径（例如 ddof）、日收益对齐规则、最小有效样本数和年化交易日因子必须写入同一 metricsVersion。年化因子 v1 可先以 252 作为候选；在 P9 开工前统一锁定一个因子，所有产品和页面共用，不得有的用 250、有的用 252。因子只改变年化尺度，不改变未年化的日主动收益序列。
5. TD / TE 计算所用的历史净值和指数收益必须日期对齐、币种一致、分红处理一致。缺少任何必要输入、停牌 / 休市造成非同步、样本不足或来源不可信时，应返回 MISSING / UNKNOWN，不得用零填充或向前填补来制造连续收益序列。
6. 历史跟踪偏离已经反映过去实际发生的费用影响；管理费、托管费、指数使用费和其他公开运营费率应作为未来持有成本单独展示，不能再对历史收益重复扣减或重复计分。费率需保留生效日期和来源，不能只显示一个未注明期间的当前数值。
7. 交易质量展示近 20 / 60 个交易日的日均成交额、买卖价差统计、盘口深度、折溢价和采样时间。成交额不能替代价差或深度；单次盘口快照不能代表长期流动性。用户的典型订单规模若未配置，不得推断其可成交性。成交额、价差、深度的窗口定义必须版本化且采样时间可追溯。
8. 折溢价必须展示参考值类型（IOPV / NAV / 其他）、参考值时间戳及对应市场时段。跨境 ETF 遇到境外休市、时差或参考净值陈旧时，必须标记 stale / reference-market-closed，不能把不可靠折溢价解释为实时套利信号。
9. AUM、成立时间、费率、流动性和跟踪数据均保留原始字段、来源、时间窗口和更新时间。缺失值不能填零；官方披露时间和当前市场时间不可混为一谈。

比较界面以同指数组呈现原始数据及样本口径，不设加权总分、不自动排名、不自动推荐唯一产品。不同策略类型或复制方式需要分层显示。不得横向比较不同 ETF 的原始 MACD 柱体大小；MACD 只用于单只产品自身的时机条件。

## 14. 测试、证据和状态

### 14.1 测试范围

单测必须覆盖 MACD 公式 / EMA seed、histogram 规范化比较、五种比较符、lagBars、abs、cross、连续 N 原子规则展开、周期内 / 周期间 AND / OR 三值逻辑、v1→v2 配置迁移 / 幂等 / 损坏保护、空配置、禁用周期、历史尾部不足、日期归一化、周月聚合、节假日 / 短周、进行中周期、stale、来源隔离、缓存重叠、断点续跑和 ImportPlan。P9 另测收益口径对齐、复权净值 / 分红、跟踪偏离符号、跟踪误差年化、年化因子版本、缺失数据、盘口采样时间和跨境参考值 stale。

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
- 不创建没有明确职责和文件边界的额外 Reviewer / Integrator 角色；
- 如果任务没有真实并行价值，使用一个分支完成，避免制造长期互等依赖。

### 15.2 强制任务卡（每个 Agent 开始前必须形成）

任务卡至少包含：

| 字段 | 必填内容 |
|---|---|
| 阶段 | P0～P9 的唯一目标阶段；跨阶段任务须拆成多个可验收批次 |
| 基线 | 当前 main SHA、工作分支 base SHA |
| 目标 | 本批次可验证的最小交付，不写宽泛目标 |
| 文件所有权 | 本分支唯一可修改的路径清单；同时列出明确禁止修改路径 |
| 前置依赖 | 依赖的已 PASS 阶段、契约版本、上游提交 SHA |
| 验收 | 精确命令、fixture / live 样本、预期断言及 CI job |
| 失败策略 | 如何保留失败证据、恢复或标记 BLOCKED |
| 交付 | commit SHA、PR、测试 / CI / live 证据、未覆盖范围 |

缺少前置依赖或文件所有权有冲突时，不开始受影响的代码写入；可先完成不冲突的源码审计、测试设计或数据源验证。

### 15.3 工作流拆分建议

| 工作流 | 文件范围 | 不得修改 |
|---|---|---|
| 股票池适配 | universe provider、分类、股票池测试 | MACD 公式、账本类型 |
| 日线 Provider / Cache | 历史抓取、分页、缓存、限流 | UI、账本 |
| 聚合与指标适配 | 周月聚合、MACD adapter、指标测试 | 行情来源实现、Fund |
| 条件求值 / 配置迁移 | filter、FilterConfig、迁移函数、纯函数测试 | 行情抓取、账本 |
| 前端筛选与导入 | 扫描 UI、用户配置 UI、ImportPlan 调用链 | MACD 公式、行情抓取 |
| 同指数分组 / 产品比较 | benchmark metadata、分组视图、P9 指标适配 | MACD 筛选逻辑、账本 |
| 集成负责人 | 合并、冲突处理、全回归、台账 | 不得臆造分支验收结果 |

只在确实有并行收益时拆分；P0 契约和 P3 输出结构未冻结前，不启动依赖这些字段的长期 UI / Provider 分支。P9 不得成为 P0～P8 的前置依赖。

### 15.4 阶段执行顺序与停止条件

1. 按 P0 → P1 → P2 → P3 → P4 → P5 → P6 → P7 → P8 顺序推进；每阶段必须满足手册验收门槛后才能进入依赖阶段。
2. P0～P4 构成 MACD 扫描主链；P5 同指数分组依赖 P1 已核验的基准字段和 P4 的结果视图；P6 用户导入依赖已完成的产品选择 / 导入流程，但不以 match 作为唯一入选条件；P7/P8 依赖 confirmed / preview 快照契约。
3. P9 是独立后续能力；数据源核验未通过时保留 MISSING / UNKNOWN，不得阻塞 P0～P8。
4. 遇到单标的 live 失败，隔离该标的并记录原因，不得让它伪装成 no_match；遇到数据源普遍故障，保留失败证据并 BLOCKED，其他无依赖任务可继续。
5. 若变更涉及账本 schema、历史数据破坏、来源 / 复权规则变更或确认边界放宽，必须先形成独立变更提案与迁移 / 回归证明，不得混入当前小批次。

### 15.5 分支交付字段

每个分支交付必须包含分支名、base SHA、负责范围、实际变更文件、新增测试、定向测试结果、完整构建结果、阻断和未覆盖范围、commit SHA。

集成后检查 PR diff、ahead / behind、冲突和重复实现。

### 15.6 CI 和完成声明

- 新提交必须有针对准确 SHA 的 CI；
- CI 运行时可继续推进无文件冲突的其他任务；
- 失败定位到具体 job / step 和日志，做最小修复；
- 不删除测试、不降低断言、不把失败改成 skip；
- merge 后核对 main merge commit 及其 CI；
- PR open、CI green、已提交、已合并是不同状态；
- 只有已合并且必需的合并后门禁通过，阶段才能标 PASS；
- live 专项必须记录来源、请求时刻、asOf、样本代码、K 线数量、日期范围和当前 head SHA；fixture 测试不能替代 live 专项；
- 每次状态变更都同步台账；失败记录不得删除，恢复后追加新的证据而不是抹掉历史。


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

### 核心 MACD 扫描器完成定义（P0～P8）

核心扫描器必须同时满足：

1. P0～P8 必需验收均 PASS；
2. 当前 main 包含相应实现；
3. 合并后 CI 覆盖准确 main SHA；
4. 真实行情专项证据可追溯；
5. 股票池、历史覆盖、来源、复权和确认范围如实披露；
6. 月 / 周 / 日条件可独立配置，且连续条件历史完整；
7. 用户可从任一有效技术状态中主动选择单只或批量加入 ETF；
8. 加入操作不覆盖、不污染原账本；
9. confirmed / preview 完全隔离；
10. 不存在未解决的必需 FAIL、BLOCKED、MISSING 或 UNKNOWN。

### 同指数产品比较完成定义（P9，独立后续范围）

P9 只有在指数元数据、复权净值总收益、费率、规模、流动性和折溢价的数据源与时间语义均得到验证后，才可单独宣布完成。P9 不阻塞核心扫描器 P0～P8；P9 未完成时，不得宣称同指数产品质量比较已可用。

未满足对应范围的门槛时按真实状态报告，不得以“基本完成”替代证据。

**最终产品行为：后台维护不按用户条件裁剪的市场指标快照，用户自行定义技术条件；同指数分组展示产品关系，但不以 MACD 柱体大小代替产品质量；用户主动决定哪些 ETF 加入个人基金档案。**

---

## v1.2 当前有效基线（覆盖所有冲突的 v1.1 旧条款）

本节是 v1.2 的执行性规范。旧章节中的 MACD 数学契约、数据质量原则、账本隔离和证据要求继续有效；旧章节中与本节冲突的产品范围、调度、证券类型和阶段说明均被本节替代。

### A. 产品范围与唯一交互入口

1. 扫描对象包括 **A 股股票** 与 **沪深场内 ETF**。股票池和 ETF 池分别维护，不得混用证券元数据或将指数代码当作股票代码。
2. UI 只有一个扫描入口、一个证券类型多选器和一个“刷新扫描”动作。用户可以只选股票、只选 ETF，也可以同时选择两者。
3. selectedAssets 为空时显示明确校验提示，不启动证券池加载、行情请求或策略执行。
4. 用户只选一种资产时，系统不得加载另一种资产池；同时选择时，两池分别记录进度、成功数、失败数和结果。任一池失败不得中断另一池。
5. 两池共用全局行情请求限流器、缓存适配器和取消令牌；不得各自建立互不协调的并发池。
6. 结果在同一页面展示，按 assetType 标记或分组；内部证券行统一为 SecurityScanRow。ETF 专属字段（基金资产类别、跨境属性、指数基准元数据等）放入可选扩展，不得污染股票通用字段。
7. 策略必须先按 assetType 过滤，再执行。N/A 策略不进入执行、不参与 AND/OR、不计入命中或未命中统计。
8. 股票池必须显式提供 ST、北交所、退市整理期、新上市证券过滤选项，不能把这些规则隐藏在 Provider 或代码默认值中。
9. 股票和 ETF 的策略启用项、参数、阈值和筛选配置分别持久化，互不覆盖；通用指标公式可以复用，但资产参数不得共用隐式默认值。
10. 股票扫描结果只展示，不得调用 newFund() 或写入 AppData.funds。只有 ETF 可以由用户明确操作加入基金账本；加入行为不得自动发生，也不得覆盖既有档案。股票自选列表不在本阶段范围内。

统一配置最低契约：

~~~typescript
export type AssetType = 'stock' | 'etf';

export interface ScanConfig {
  selectedAssets: AssetType[];
  enabledStrategyIds?: Partial<Record<AssetType, string[]>>;
}
~~~

扫描入口示意（Agent 应接入现有架构，不得照抄后另建第二套扫描器）：

~~~typescript
for (const assetType of config.selectedAssets) {
  const universe = await loadUniverse(assetType, signal);
  const strategies = getApplicableStrategies(assetType, config);
  await scanAssetPool({ assetType, universe, strategies, signal });
}
~~~

### B. 手动刷新与运行形态

1. 生产产品行为只由用户手动点击“刷新扫描”触发。一次点击可以并行处理所选资产池，但不产生定时扫描、后台自动调度、消息队列、飞书推送或常驻轮询。
2. P7 盘中预览如未来启用，也只能由用户主动刷新触发；不得恢复自动轮询。临时行情必须标记 provisional，不得覆盖确认 K 线或确认快照。
3. P8 不再代表收盘后调度或自动发布；P8 改为手动刷新完整性、性能、取消 / 断点续跑和数据一致性验收。
4. GitHub Actions 仅用于代码 CI、测试和用户明确触发的构建 / 验收，不运行市场扫描，不配置 schedule 事件，不将 Actions 当作行情服务。
5. 正式交互宿主是现有 Tauri 应用（Windows / Android）；React 页面负责配置、进度和展示。浏览器 PWA 仅为可选预览，不能假设行情接口在浏览器中没有 CORS 限制。
6. 行情网络访问必须经过可替换的本地数据访问边界 MarketDataProvider，由当前 Tauri 宿主支持的 HTTP / native command 能力承载。开工前必须核对现有 Tauri 网络权限、Android / Windows 能力和调用约束；不得未经批准引入常驻 Node 服务或额外 Python 运行时。
7. Node 脚本可用于开发期数据核验、批量任务和测试，不因此成为产品运行时依赖。若当前 Tauri 宿主无法在目标平台稳定请求行情，先提交运行时能力审计并标记 BLOCKED；不得偷偷改为浏览器直连、常驻 Node sidecar 或云端服务。
8. 扫描缓存、用户筛选配置和结果快照全部本地保存。缓存使用独立存储适配器 / 独立 object store，不得进入账本 JSON 备份、AppData.funds、Trade 或价格快照实体。IndexedDB 是优先候选，但任何数据库版本升级必须先审计迁移与账本数据保留。
9. 用户改变已有缓存可计算的条件时，只在本地重算，不请求行情。新条件需要超出缓存历史长度时，显示 UNKNOWN / INSUFFICIENT_HISTORY，等待用户下一次手动刷新补取。
10. 扫描可取消、可恢复。首次补齐必须展示每个资产池的独立进度；单只证券失败隔离；继续 / 重试不得重新下载已校验且仍有效的历史。

### C. 数据模型、缓存键与数据来源

通用证券行目标语义如下，必须增量演进现有代码，不得建立平行第二套扫描模型：

~~~typescript
export interface SecurityScanRow {
  assetType: AssetType;
  exchange: string;
  symbol: string;
  name: string;
  instrumentStatus: 'active' | 'suspended' | 'delisted' | 'stale' | 'unknown';
  source: string;
  adjustment: 'none' | 'qfq' | 'hfq';
  quotedAt?: string;
  lastBarDate?: string;
  provisional?: boolean;
  strategyResults: StrategyResult[];
  etf?: {
    assetClass?: string;
    marketScope?: 'domestic' | 'cross_border';
    benchmark?: EtfBenchmarkMetadata;
  };
}
~~~

缓存键至少包含资产类型、交易所、代码、来源、复权口径、周期和 schema 版本：

~~~typescript
export interface MarketDataCacheKey {
  assetType: 'stock' | 'etf' | 'index';
  exchange: string;
  symbol: string;
  provider: string;
  adjustment: 'none' | 'qfq' | 'hfq';
  timeframe: '1d' | '1w' | '1mo';
  schemaVersion: number;
}
~~~

1. 周线、月线优先由同一证券、同一 Provider、同一复权口径的日线序列聚合；不得将不同来源的日线逐根拼接。
2. 每条历史序列记录 Provider、复权口径、证券身份、最后交易日、获取时间、数据版本和完整性状态。
3. 同一证券切换 Provider 或 adjustment 时，必须隔离缓存；只有整段历史通过日期、OHLC、成交量单位和复权口径校验后才能重算，不能静默混接。
4. 共享一个全局有界并发 / 限流器，覆盖股票和 ETF 的所有行情请求；处理 429、5xx、超时、无效代码、数据缺口和取消。
5. 首次全市场补齐支持进度、取消、断点续跑和单证券失败隔离。进度分别统计证券池枚举、历史下载、指标计算和结果落盘。
6. 股票池过滤配置至少包括 includeST、includeBeijingExchange、includeDelistingPeriod、includeNewListings，并明确显示当前设置。默认值必须写入版本化配置和 UI，不得在代码中隐式决定；首版默认建议全部关闭，用户可主动启用。
7. 股票与 ETF 的证券身份必须包括 assetType + exchange + symbol；指数身份不能复用股票身份。证券列表覆盖范围由真实来源验证，不得硬编码预期总数作为 PASS 门槛。

### D. 复权口径：ETF 与股票分别决策

1. ETF 当前 MACD / BOLL 扫描序列继续沿用仓库已核实的东方财富 fqt=0 不复权口径；本次扩展股票不得顺带改变 ETF 口径。
2. 股票不复权价格在送转、配股等公司行为附近可能出现非市场价格跳变，直接影响 EMA、MACD、BOLL、RSI 和 N 日高低点。因此股票启用前必须完成独立复权评估。
3. 股票评估至少比较 none、前复权 qfq、后复权 hfq 三种口径，并选取真实除权、送转、配股和长期历史样本进行逐根对照。前复权是候选方案，不是已批准默认值。
4. 前复权历史会随最新公司行为变化。若采用 qfq，缓存必须记录复权因子 / 数据版本 / 最近校验时间；发生公司行为或 Provider 修订时，失效受影响序列并按规则整段重取、重算。
5. 在复权研究通过并冻结股票 adjustment contract 前，股票池可以进行证券列表和基础资料验证，但不得把未确认复权口径的股票 MACD / BOLL 结果标为正常 MATCH。
6. 复权变更必须提升缓存 schema 或 adjustment version；不得覆盖 ETF 不复权缓存，不得把不同口径历史混成一条序列。

### E. MarketDataProvider 与 BaoStock 准入

1. 先完成现有东方财富数据调用链审计，再抽象 MarketDataProvider；Provider 抽象不得改变已验证的 ETF 行情参数、复权语义或 MACD 结果。
2. 东方财富继续作为当前首选源。BaoStock 仅列为候选备选源，在实测通过前状态为 NOT_ENABLED / UNKNOWN，不得写成已经支持股票、北交所或 ETF。
3. BaoStock 准入测试必须逐类覆盖：沪市股票、深市股票、北交所股票、沪深场内 ETF（按 ETF 分类抽样）、指数；记录证券覆盖率、缺失代码、日期范围、字段、停牌 / 上市 / 退市边界、成交量与成交额单位、复权字段和历史连续性。
4. 同证券同日期与东方财富对照，至少核验交易日期、OHLC、成交量、成交额、复权口径和除权事件。无法证明口径一致的 Provider 不得回退到同一历史序列。
5. BaoStock 是 Python 库。若启用必须单独评估 Python 运行时 / 侧车进程的部署、跨平台打包、进程生命周期、通信协议、错误隔离和版本固定；没有用户明确接受运行时依赖前，不引入 Python sidecar。
6. 若 Python sidecar 不适合当前 Tauri Windows / Android 运行形态，BaoStock 可仅用于开发期离线核验，生产扫描继续使用已验证 Provider。不得为了“有备选源”而制造未验证回退。
7. Provider 切换按整只证券 / 完整序列执行，不允许逐根 K 线混接。失败时保留明确 UNKNOWN / SOURCE_UNAVAILABLE，不能伪造数据或用零值填充。

### F. 策略适用性与结果状态

策略定义必须声明资产适用范围、算法版本、所需字段、指标、历史长度和参数：

~~~typescript
export interface StrategyDefinition {
  id: string;
  name: string;
  algorithmVersion: string;
  supportedAssets: AssetType[];
  requiredFields: string[];
  requiredIndicators: string[];
  requiredBars: number;
  parametersByAsset: Partial<Record<AssetType, Record<string, unknown>>>;
}
~~~

1. 先以 supportedAssets 过滤，再校验字段 / 历史，再执行策略。未支持的策略不执行。
2. 策略结果状态统一为 MATCH | NO_MATCH | UNKNOWN | N/A。N/A 在执行前确定，不进入 AND / OR 组合，不计入命中统计；NO_MATCH 表示数据充分但条件不满足；UNKNOWN 必须附具体原因。
3. UNKNOWN 原因至少包括 INSUFFICIENT_HISTORY、MISSING_FIELD、STALE_DATA、SOURCE_MISMATCH、LOW_UNIVERSE_COVERAGE、SOURCE_UNAVAILABLE。
4. 股票与 ETF 的参数分别保存；成交额门槛、放量倍数、最小上市天数等不得共享隐式固定阈值。
5. 第一批候选形态：MA 金叉 / 死叉 / 排列、成交量放大 / 缩量、N 日新高 / 新低突破、BOLL 收口 / 开口 / 突破、RSI 超买 / 超卖。每项必须先写数学定义、参数单位、边界处理和逐根测试，再接入生产策略注册表。
6. MACD 多周期与柱体条件是原有优先目标，先完成 ETF 的 P0～P4 既定目标；策略形态引擎不得提前扩张并推迟原目标。
7. RPS 是横截面排名，不是单证券指标。股票与 ETF 分池计算；必须冻结基准池（过滤后证券集合）、有效样本数、覆盖率分母 / 分子、最低覆盖率和计算日期。覆盖率不足输出 UNKNOWN / LOW_UNIVERSE_COVERAGE。最低覆盖率阈值未通过真实数据敏感性验证前，RPS 不得启用为正式筛选条件。
8. 高紧旗形等参数敏感策略放在基础形态验收之后；策略适用性需分别验证股票与 ETF，不得仅因技术形态名称相同就复用同一参数。
9. Sequoia-X 只作为待核验的策略思路来源。不得引用聊天摘要中的策略清单、源代码行为或数据语义作为事实；Agent 必须实际读取目标仓库的对应实现后，记录数学规则、参数和适用资产。只重写经过核验的数学定义，不移植其行情同步、数据库、通知或自动任务层。个人本地使用项目不把商业分发许可审查列为当前实施阻塞项。
10. 股票专属策略（例如依赖股票涨跌停制度或公司公告的形态）不得进入 ETF 策略执行；ETF 不适用策略不输出空白结果，不参与组合条件。

### G. RPS 与股票池覆盖率

1. RPS 排名基准池必须显式定义：先按资产类型和用户股票池过滤配置生成基准池，再在该完整基准池上计算横截面排名；不能只对当前页面已加载 / 用户临时勾选的少量结果排名。
2. 记录 universeId、基准池版本、计划证券数、有效证券数、覆盖率、计算日期和算法版本。
3. 证券缺失数据不进入有效排名分子，但必须保留在覆盖率分母；不得用零收益补齐。
4. 最低覆盖率参数必须配置化，并通过真实全池 / 缺失模拟测试确定。阈值未冻结前 RPS 状态为 UNKNOWN，不得显示为正式百分位。
5. 股票和 ETF 分别排名；跨资产的 RPS 数值不得直接混合比较。

### H. 执行顺序：先完成 ETF 既定目标，再扩展股票与形态

1. 第一批先完成原 ETF P0～P4：数据契约、ETF 池、历史缓存、周月聚合 / MACD / historyTail、条件筛选 UI。assetType 字段可以预留，但不得在股票复权口径未冻结时提前启用股票指标。
2. ETF P0～P4 验收后，再完成股票池扩展：证券列表、ST / 北交所 / 退市整理期 / 新股过滤配置、股票复权研究与历史深度验证。
3. 股票数据契约稳定后，再抽象并验收 MarketDataProvider；BaoStock 只有通过 E 节准入测试才可启用。
4. 最后实施策略形态引擎：先 MA、成交量、N 日突破、BOLL、RSI；RPS 和高紧旗形后置。
5. 各步骤可并行准备不互相冲突的资料审计和测试夹具，但同一文件只能有一个活跃修改者；不得让后续策略 UI 反向改变 P0 数据模型。
6. P5 同指数分组、P6 ETF 用户加入基金、P7 手动盘中预览、P8 手动刷新验收、P9 同指数质量比较继续保持各自边界，不得因股票扩展而混入股票账本或指数产品比较。

### I. 原 P0～P9 阶段编号的 v1.2 解释

| 阶段 | v1.2 执行定义 | 关键边界 |
|---|---|---|
| P0 | ETF MACD 条件模型与数据契约；预留 assetType，股票复权作为后续启用前置决策 | v1.1 已完成内容保留历史证据；股票扩展不倒灌改变 ETF 口径 |
| P1 | 沪深 ETF 池与元数据；ETF P0～P4 后增加股票池扩展子任务 | 股票池单独核验，不把 BaoStock 覆盖当事实 |
| P2 | ETF 日线历史、缓存、限流、断点续跑；后续增加股票历史与 Provider 准入 | 一个全局限流器；缓存键含 assetType/exchange/symbol/provider/adjustment |
| P3 | 同源日线聚合周月、MACD 快照与近期历史 | 复用现有 MACD；股票需先冻结复权 |
| P4 | ETF 条件配置与筛选 UI；完成 ETF 目标后扩展策略注册表和股票 / ETF 分别配置 | 不适用策略不执行；策略算法版本化 |
| P5 | ETF 同指数分组 + 单页双资产多选 / 统一结果视图 | 同指数分组仅 ETF；股票不参与 |
| P6 | 用户主动将 ETF 加入基金账本 | 股票永不调用 newFund() |
| P7 | 可选手动盘中预览 | 用户主动刷新，不轮询、不覆盖确认数据 |
| P8 | 手动刷新完整性、性能、取消 / 恢复和数据一致性验收 | 不做定时扫描、后台调度或飞书推送 |
| P9 | 独立 ETF 同指数产品质量比较 | 只适用于 ETF，不以 MACD 数值排名 |

### J. v1.2 验收清单（每项必须有代码 / 测试证据）

- [ ] 空 selectedAssets 阻止扫描，并显示可理解提示。
- [ ] 只选股票不加载 ETF 池、不请求 ETF 行情、不执行 ETF 策略；只选 ETF 反向同理。
- [ ] 同时选择时共用一个刷新入口和全局限流器；两个池的进度、失败和结果独立。
- [ ] 单池失败不取消另一池；取消后可从已校验缓存断点续跑。
- [ ] 缓存键含 assetType + exchange + symbol + provider + adjustment + timeframe + schemaVersion，股票 / ETF / 指数不会串数据。
- [ ] 股票过滤配置显式展示 ST、北交所、退市整理期、新上市证券选项。
- [ ] 股票复权三口径评估完成前，不把股票指标结果标为正常 MATCH。
- [ ] BaoStock 覆盖、字段、单位、复权和 Python sidecar 决策均有实测记录；未通过则保持未启用。
- [ ] 策略先按资产类型过滤；N/A 不执行、不参与 AND / OR、不计统计。
- [ ] 股票和 ETF 策略参数独立保存。
- [ ] UNKNOWN 有明确原因；NO_MATCH 只用于数据充分但条件不满足。
- [ ] RPS 使用完整、版本化的同资产基准池；覆盖率不足返回 UNKNOWN。
- [ ] 股票结果不调用 newFund()；ETF 加入基金必须由用户明确点击且不覆盖既有档案。
- [ ] 同指数分组和产品质量比较只作用于 ETF。
- [ ] 一次手动刷新触发所选资产池；无定时任务、无后台轮询、无飞书推送、无市场扫描 Actions schedule。
- [ ] 本地缓存与扫描结果不进入基金账本 JSON 备份。
- [ ] 所有测试绑定准确 head SHA；CI、真实行情和全市场覆盖分别报告，不互相替代。

### K. Agent 交付模板（每个任务 / PR 必须填写）

~~~markdown
## Task Card
- Workstream / Phase:
- Goal:
- Base SHA:
- Branch:
- Owned files (one active modifier per file):
- Explicitly out of scope:
- Dependencies / blockers:
- Acceptance commands:
- Expected evidence:

## Delivery
- Head SHA:
- Changed files and responsibility:
- Tests executed (exact command and result):
- Typecheck / build / E2E:
- Live-data scope (symbols, dates, source, adjustment):
- CI run / job URLs for this exact SHA:
- PASS / REJECT / MISSING / UNKNOWN:
- Remaining gaps:
- Ledger update:
~~~


---

## 个人使用最终实施约束（v1.2 修订，2026-12-18）

本节是后续所有开发、恢复执行和方案取舍的最高优先级约束。它修订本手册中偏向团队协作、商业交付和完整工程治理的要求；与前文冲突时以本节为准。它不删除已批准的产品功能，不降低行情、指标、缓存、账本隔离和结果判断的正确性要求，也不改变执行台账记录的实际状态。

### 1. 产品本质

本项目是用户个人使用的 ETF / A 股股票辅助筛选工具，不是商业软件、多人协作平台、量化交易平台或工程规范示范项目。

唯一目标：以现有资源和尽可能少的复杂度，帮助用户手动筛选 ETF 和股票，提供可信的行情、指标、策略命中结果及必要依据。

开发取舍顺序：

1. 用户实际筛选价值；
2. 数据与计算正确；
3. 运行稳定、不误导；
4. 足够容易修改和维护；
5. 工程规范完整度。

不得为了追求架构完整、测试覆盖率、文档齐全或流程统一而增加没有实际收益的代码、依赖、服务、阶段和审批。

### 2. 功能范围不缩水

继续保留并完成已批准的功能：
- 既有基金账本、交易、持仓、费用、备份及 BOLL + MACD 功能；
- ETF 多周期 MACD 条件筛选、ETF 同指数分组、用户主动加入基金；
- A 股股票池与 ETF 池的手动扫描；
- 股票与 ETF 的策略筛选、统一结果展示及各自适用的策略；
- 已批准的缓存、增量更新、取消 / 恢复和数据来源隔离能力。

股票扫描结果不得写入基金账本；只有用户主动选择的 ETF 可以加入。不得以“个人项目简化”为由删除上述能力、降低历史数据要求或改变现有 MACD 公式、容差、确认 K 线及 UNKNOWN 语义。

不新增自动扫描、定时任务、后台推送、自动交易、券商连接、云同步、策略回测或其他未授权产品功能。

### 3. 统一策略体系：Sequoia-X 策略必须纳入评估

此前将 Sequoia-X 的选股策略整体排除在借鉴范围之外是不正确的。Sequoia-X 不只是行情数据和工程实现参考，也是股票策略的重要参考来源。后续必须审阅其真实策略源码和数学定义，不得只根据名称或聊天摘要照搬。

策略按适用范围分为三类：

| 类别 | 候选策略 / 规则 | 处理原则 |
|---|---|---|
| 股票与 ETF 可共同评估 | MACD、均线排列 / 交叉、均线放量、N 日高低点突破、海龟突破、BOLL、RSI、量价条件 | 共用计算逻辑；股票与 ETF 参数、数据口径和适用性分别验证 |
| 需要分别验证后决定 | RPS、 高窄旗形等 | RPS 按股票池和 ETF 池分别排名；高窄旗形分别验证形态定义和参数，不因名称相同默认适用 |
| 股票专属 | 涨停洗盘、跌停反包及依赖个股公告、公司行为或股票涨跌停制度的策略 | 仅用于股票；不得机械移植到 ETF |

以上是候选分类，不表示每项策略已经实现或已证明有效。策略名称、公式、参数、所需历史长度和资产适用范围必须以实际源码审阅及本项目数据验证为准。

**实施要求：**
1. 先盘点 Sequoia-X 中真实存在且有价值的策略，逐项提取公式、参数、输入字段、历史窗口、边界处理和适用资产。
2. 先复用本项目已有行情与指标；同一数学计算只实现一次，策略参数允许按股票 / ETF 分开。
3. 对可共用策略，不得等股票专属策略全部完成后才允许 ETF 使用；当 ETF 数据和计算前置条件满足时，可以先落地其 ETF 适用版本。
4. RPS 必须分别在股票和 ETF 基准池内计算，不能混池排名；覆盖不足必须明确 UNKNOWN，不用不完整样本伪造排名。
5. 涨停洗盘、跌停反包等股票专属策略不得因为 ETF 也存在涨跌幅限制就直接套用。
6. 不移植 Sequoia-X 的整套 Python 运行环境、数据库、行情同步、通知和自动任务；只复用经过核验的策略思想与必要算法，使用本项目现有技术栈实现。

### 4. 架构取舍：优先复用，不为抽象而抽象

- 保留现有 Tauri + React / TypeScript + Rust 技术栈；没有明确收益，不增加 Python sidecar、服务端、数据库或新运行时。
- 先检查现有代码是否已能完成目标；能直接复用就不新建平行实现。
- MACD、周月聚合、行情缓存、Provider、策略计算等已有能力，不得重复造轮子。
- 只在股票与 ETF 确实需要共享时抽取最小公共逻辑；不要预先建设通用策略 DSL、插件市场、复杂策略编排器或多层抽象。
- Provider 保持足够简单：统一必要的数据字段和调用方式，能正确获取、识别来源、口径和失败原因即可。没有真实需求，不建设完整 Provider 注册平台或多级准入体系。
- 缓存只保留防止数据串用、重复请求和错误覆盖所必需的身份与校验；不增加没有使用场景的缓存评分、复杂观测平台或独立运维体系。
- 允许质疑并删除没有调用者、没有用户价值、已被更简单实现替代的工作；删除前必须确认不会损害既有功能、数据和备份兼容。

### 5. 数据正确性底线（不可简化）

以下不是工程装饰，必须保留：
- 股票与 ETF 的资产身份、交易市场和复权口径不能混淆；ETF 现有不复权口径不得被股票扩展改变。
- 同一证券的一段历史序列不得逐根混接不同 Provider 或不同复权口径。
- 行情失败、历史不足、来源不一致、数据过期和计算不可判定必须如实呈现；不能用零值、旧数据或推断值伪装成功。
- 缓存不能把其他资产、其他来源、其他复权口径或旧版本数据当成当前数据。
- MACD 继续复用现有实现；不得改变 EMA seed、MACD(12,26,9)、histogram = 2 × (DIF − DEA)、H/2 比较尺度、容差和已确认 K 线语义。
- 数据不足为 UNKNOWN，不等于 NO_MATCH；策略不适用为 N/A，不参与组合判断。
- 股票池和 ETF 池分别定义；RPS 等横截面策略必须有明确基准池和覆盖情况。
- 账本、交易、持仓、备份与扫描缓存保持既有隔离和兼容。

### 6. 简化后的实施顺序

不再把“ETF 完成后，才开始研究股票策略”作为限制。策略研究与不冲突的数据准备可以并行，但不能打断当前核心功能交付。

1. **先完成 ETF 核心筛选目标：** P0～P4 的数据契约、ETF 池、历史、周月聚合、MACD、historyTail 和简单条件 UI。保留已有 P5～P9 功能边界和历史状态。
2. **并行盘点策略：** 在不改动核心生产代码的前提下审阅 Sequoia-X 策略源码，形成简短策略清单；标注公式、参数、数据要求、股票 / ETF 适用性和复用价值。
3. **实现共用策略：** 在行情和指标数据具备条件后，优先落地对股票与 ETF 都有意义的均线、量价、N 日突破、海龟等策略；按资产类型分别设置参数和过滤规则。ETF 不必等待股票池全部完成才可使用已验证的共用策略。
4. **完成股票数据能力：** 股票池、复权口径、历史深度和来源验证。只验证当前策略实际需要的数据，不为了抽象完整而接入额外 Provider。
5. **实现股票专属策略：** 涨停洗盘、跌停反包等依赖股票制度或个股事件的策略，仅在股票数据条件满足后实现。
6. **RPS / 高窄旗形等专项：** 在对应资产池覆盖和规则定义可验证时再启用；未满足条件就保持 UNKNOWN / 暂不启用，不阻塞其他策略。

阶段编号 P0～P9 继续作为历史追踪索引；实际任务可以按上述依赖关系并行准备。不得为了阶段编号而人为串行化无依赖工作，也不得跳过真实数据前置条件。

### 7. 个人项目的最小验收

每项修改只验证它实际影响的范围，不再要求所有任务执行同一套重量级验收：

- **纯计算 / 策略修改：** 验证公式、边界、历史不足和代表性逐根样本；运行相关单测、类型检查和生产构建。
- **行情 / Provider / 缓存修改：** 额外验证真实请求、来源、日期、复权、字段单位、失败回退和缓存隔离。
- **UI / 交互修改：** 验证相关用户流程和受影响页面；需要时运行对应 E2E。
- **账本 / 持久化 / 迁移修改：** 验证旧数据、备份导入导出和原有账本不受损。
- **文档修改：** 检查链接、范围、状态和前后约束一致性，不要求运行无关构建。

不再要求每个小改动都运行全平台 Windows / Android 构建、全量 E2E、全市场行情扫描或完整故障注入。只有修改触及对应平台、用户流程或数据路径时才执行相应验证。任何实际交付仍必须验证修改本身，不能仅凭代码已提交宣称可用。

### 8. 执行方式与禁止事项

- 先读取本手册、台账和本次任务涉及的源码；不要求每次恢复都机械重读所有无关文档和整个仓库。
- 开工先确认当前 main SHA、相关分支 / PR 和工作区，避免基于过期代码或旧 SHA 修改。
- 优先在现有主线或一个清晰工作分支完成小批次；只有任务相互独立、文件不冲突且确实能缩短时间时才并行开分支 / worktree，不为“并行”制造额外集成工作。
- 不要求每个小任务填写冗长 Task Card、审计报告或多层审批；明确目标、改动文件、验证结果和未解决问题即可。
- 不做无关重构、格式化、命名统一、重复文档、指标看板、标签体系或额外测试框架。
- 不新增用户没有批准的产品功能、数据字段、存储结构、依赖、服务和策略。对本手册已经明确列出的策略候选，按适用性和数据条件实施，不视为擅自扩展。
- 遇到阻塞先给出可执行的最优处理方案；普通网络或 CI 等待不得阻止其他不依赖该结果的工作。
- 不得伪造 PASS。状态沿用 PASS / REJECT / MISSING / UNKNOWN；证据不足就保留 MISSING / UNKNOWN。
- 每轮只需说明实际完成内容、验证结果、当前真正阻塞和下一项可执行工作。不得用进度播报、文档堆积或重复审计代替代码交付。

### 9. 最终判断标准

只要用户日常能可靠地选择股票 / ETF、执行适用策略、看懂命中原因，且原有账本与技术状态功能没有退化，就达到个人使用目标。没有实际使用价值的工程规范、服务、抽象、报告和验收步骤不属于交付目标。

本节不授权新增自动交易、回测、推送、云服务或其他未列出的产品能力。
