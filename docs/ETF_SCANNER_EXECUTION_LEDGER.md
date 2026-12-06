# ETF Scanner Execution Ledger

> 权威实施依据：[ETF 多周期指标扫描执行手册](ETF_SCANNER_EXECUTION_HANDBOOK.md)  
> 历史源码核验基线 SHA：14ea2a0059cb542839665d8c66cf9e4af7c39bb8  
> v1.1 文档分支起点 main SHA：607e603b080e0e52243b6bec76c5601769fde580  
> 当前状态：v1.1 契约扩展待实现；保留 v1.0 已有阶段证据，状态按新阶段重新映射  
> 更新时间：2026-12-06

本文件仅跟踪 ETF 扫描器。状态不能仅凭文档或口头报告更新；PASS 必须有准确 commit SHA、GitHub Actions / 专项验收 URL 和测试范围。

## 恢复执行顺序

1. 阅读 ETF_SCANNER_EXECUTION_HANDBOOK.md。
2. 阅读 EXECUTION_CONTRACT.md 与 TECHNICAL_STATE_COMPUTATION_CONTRACT.md。
3. 获取当前 main SHA、工作分支、PR、diff 和 CI。
4. 核对当前代码是否仍符合手册记录的基线；过期事实先修正。
5. 从依赖已满足的第一个未完成阶段继续。
6. 每个阶段完成后更新本台账的状态和证据；不得删除失败记录。

## 状态枚举

NOT_STARTED / IN_PROGRESS / PASS / FAIL / BLOCKED / MISSING / UNKNOWN。

- IN_PROGRESS、BLOCKED 必须写具体 blocker。
- PASS 必须写实现 commit SHA、验证 URL、验证内容和测试范围。
- 排队 / 运行中的 CI 不算 PASS。
- 旧 SHA 的 CI 不覆盖新提交。
- 单标的验证不代表全市场验证。

## 阶段状态

| 阶段 | 当前状态 | 主要交付 | 完成门槛 |
|---|---|---|---|
| P0 数据契约与条件模型 | IN_PROGRESS | v1.0 基础比较器已 PASS；v1.1 增加 histogram÷2 规范化 / lagBars / abs / cross / 连续条件展开 / AND-OR / 10 根指标尾部 | 扩展模型与实现通过边界 / 三值 / schema 测试，完成真实样本容差敏感性，保持账本隔离 |
| P1 沪深 ETF 股票池 | IN_PROGRESS | 东方财富列表已实测；官方交易所列表、分类、状态元数据和可空指数基准字段仍待完善 | 官方来源实测、沪深覆盖、分类与指数资料可追溯 |
| P2 日线历史与缓存 | IN_PROGRESS | 单只标的 2000 根分页已实测；缓存持久化、断点续跑、批量并发和逐只隔离待完成 | 历史深度实测、统一来源、故障恢复和全市场批量 |
| P3 周月聚合与 MACD | IN_PROGRESS | 周月聚合、单周期 snapshot、三周期 scan-engine 纯函数已落地；确认规则、真实样本逐根对照、10 根历史尾部待完成 | 节假日 / 短周 / 月末和真实数据逐根对照 |
| P4 条件筛选 UI | NOT_STARTED | lag / abs / cross / 连续 N / AND-OR / 三值筛选界面 | 条件变更不触发行情请求、UI/E2E |
| P5 同指数分组视图 | NOT_STARTED | 基于已核验指数元数据分组，并显示所有 MACD 状态 | 不按名称猜测、不误并组、不排名、不隐藏 no_match / unjudgeable |
| P6 用户自主加入我的基金 | IN_PROGRESS | ImportPlan 纯函数已落地；导入 UI、账本写入和回归待完成 | 由用户主动选择；不覆盖已有 Fund；match 状态不作为唯一导入门槛 |
| P7 盘中预览 | NOT_STARTED | provisional 日线、三周期预览、独立缓存 | confirmed 不被覆盖、交易时段轮询 |
| P8 确认扫描调度与发布 | NOT_STARTED | 收盘调度、快照发布、失败回退 | 幂等、连续真实运行、发布可追溯 |
| P9 同指数 ETF 产品质量比较 | NOT_STARTED | 复权净值总收益、跟踪偏离 / 误差、费率、规模、流动性和折溢价 | 产品资料源经核验；缺失不填零；不排名、不自动推荐；不阻塞 P0～P8 |

## 阶段证据

### P0
- 当前状态：IN_PROGRESS（v1.1 扩展范围）；v1.0 基础范围历史状态：PASS
- 已完成实现 SHA：847f06f（feat/etf-screener-p0：types / filter / presets + macd.ts 导出 MIN_MACD_BARS）
- 历史验证：本地 `npx vitest run src/etf-screener/` 57 passed；`npm test` 194 passed（2 skipped）；`npx tsc -b` 通过
- v1.0 已验证内容：五比较符及容差边界、DIF/DEA 零轴/相等/容差内外、disabled/空规则/全空配置、minBars<35 拒绝、100/160/160 与月线 60 预设、AND 三值真值表、快照 schema、相对容差随价格量级缩放、账本结构未改
- v1.1 尚未覆盖：histogram÷2 规范化比较；lagBars 0～5；abs 变换；显式 cross；连续 N 展开为 N 个原子比较；周期内 / 周期间 AND-OR；historyTail 最近 10 根；真实 ETF 样本容差敏感性
- 失败记录：原 v1.0 测试曾修正一次浮点边界测试取值，未降低断言；实现缺陷未报告
- 未覆盖：v1.1 新契约尚未编码与测试；真实样本容差敏感性待 P2 数据支持

### P1
- 状态：IN_PROGRESS
- 实现 SHA：a57e342（`scripts/etf-screener/fetch-universe.mjs`）
- 已验证：东方财富 clist `b:MK0021,b:MK0022` 返回约 1430 只场内 ETF；`f12=代码 / f14=名称 / f13=市场（1=沪市/0=深市）`；验证日期 2026-12-06
- blocker / 未覆盖：上交所 / 深交所官方列表接口仍未定位并实测；assetClass / marketScope / listingDate / instrumentStatus 仍为 unknown，需要官方来源补充；P1 指数基准元数据须逐字段保留 source/evidence，缺失为 pending，不得按名称推断

### P2
- 状态：IN_PROGRESS
- 实现 SHA：a57e342（`src/etf-screener/history.ts` + `scripts/etf-screener/fetch-history.mjs`）
- 已验证：东方财富 `push2his` 使用 `klt=101, fqt=0, lmt<=1000`；以 `end` 参数向前翻页，下一页边界为本页最早交易日减一天；单只 510300 实测取得 2000 根，日期范围 2018-09-04 至 2026-12-04；当时 `node --check` 通过、全量 206 测试通过
- 已有纯函数：分页边界、分页合并 / 重叠冲突检测、缓存键构造；脚本当前为单只 ETF 命令，不等于全市场批量管线
- blocker / 未覆盖：缓存持久化、断点续跑、有界并发、逐只失败隔离、全市场批量尚未实现；单只 2000 根验证不证明任意标的完整历史；腾讯 320 根之外、百度历史深度和复权语义仍未验证

### P3
- 状态：IN_PROGRESS
- 已有实现：`aggregate.ts`（周线周一键 / 月线 YYYY-MM 键聚合）、`snapshot.ts`（复用现有 `macd.ts` 输出 DIF / DEA / histogram / difMinusDea）、`scan-engine.ts`（从单只 ETF 日线构建三周期 EtfScanRow / EtfScanSnapshot）
- 实现 SHA：`aggregate.ts` / `import-plan.ts` 既有记录为 c8b1788；当前 main 上 `snapshot.ts` blob `cc9a27c7cb96cab8d835bce8cb730e0760d3b179`，`scan-engine.ts` blob `2d5e168b8cc44b7bfe153900fc29cf89cfa13bdd`
- 验证：`aggregate.test.ts` 14 passed；`snapshot.test.ts` 5 tests；`scan-engine.test.ts` 3 tests（合计 8 个 fixture 单元测试，非实时行情专项）
- 当前快照范围：仅存每周期最新 DIF / DEA / histogram / difMinusDea；尚无 historyTail，不能满足 v1.1 lag / 连续 N 条件需求
- blocker / 未覆盖：逐根真实 ETF 对照、节假日 / 短周 / 月末边界、与直接周月行情对照均待真实日线数据；交易日历确认流程尚未接入；v1.1 最近 10 根指标历史尾部尚未实现

### P4
- 状态：NOT_STARTED
- 实现 SHA：
- CI / 验收 URL：
- 失败记录：
- 未覆盖：

### P5
- 状态：NOT_STARTED
- 实现 SHA：
- CI / 验收 URL：
- 失败记录：
- 未覆盖：指数编制机构、指数代码、收益口径、计价币种、汇率对冲、方法版本和策略 / 复制方式的可靠资料来源尚未接入；不得以名称相似代替归组依据

### P6
- 状态：IN_PROGRESS
- 实现 SHA：c8b1788（`src/etf-screener/import-plan.ts`：`planFundImports` 去重 / 幂等 / 字段映射 / 冲突确认）
- 验证：本地 `src/etf-screener/import-plan.test.ts` 10 passed
- blocker / 未覆盖：端到端写入 `AppData.funds` 的 UI、JSON 备份回归仍待完成；v1.1 要求用户可从 match / no_match / unjudgeable 的有效产品主动加入，现有交互约束需调整；不得自动导入

### P7
- 状态：NOT_STARTED
- 实现 SHA：
- CI / 验收 URL：
- 失败记录：
- 未覆盖：

### P8
- 状态：NOT_STARTED
- 实现 SHA：
- CI / 验收 URL：
- 失败记录：
- 未覆盖：

### P9
- 状态：NOT_STARTED
- 实现 SHA：
- CI / 验收 URL：
- 失败记录：
- 未覆盖：

## 当前已知阻断 / 未验证项

- 上交所 / 深交所官方 ETF 列表自动化接口及参数尚未实测；东方财富 clist `b:MK0021,b:MK0022` 已实测约 1430 只场内 ETF，但不能替代交易所官方来源。
- 东方财富 `push2his` 的 `end` 分页已在单只 510300 上实测至 2000 根（2018-09-04 至 2026-12-04）；不代表全市场覆盖或无限历史。当前脚本仍缺缓存持久化、断点续跑、有界并发、逐只失败隔离和全市场批量。
- 腾讯 320 根之外的历史深度、百度历史覆盖及不复权语义尚未验证；多来源是否完全符合统一不复权口径也尚未验证。
- 指数基准 metadata、净值总收益、费率、规模、盘口 / IOPV 等产品资料源尚未完成核验，归入独立 P9；P1 只允许保存有证据的可空基准字段。
- 扫描 JSON 长期发布目标尚未决定；不得假设已有 Pages、对象存储或常驻服务。
- 现有 P0 PASS 只覆盖 v1.0 基础条件模型；v1.1 新增的规范化柱体比较、lag/abs/cross、连续 N、AND-OR 和 historyTail 尚未实现。不得把旧 PASS 沿用到扩展范围。
- P3 聚合、snapshot、scan-engine 纯函数和 P6 ImportPlan 纯函数已有基础实现；但 snapshot 仅输出当前值，不含 historyTail。确认扫描、全市场扫描、条件 UI、指数分组、导入 UI、盘中预览和调度均未完成。
- P0～P9 的阶段状态以本台账表格为准；文档更新本身不代表功能完成。
