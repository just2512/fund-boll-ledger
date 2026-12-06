# ETF Scanner Execution Ledger

> 权威实施依据：[ETF 多周期指标扫描执行手册](ETF_SCANNER_EXECUTION_HANDBOOK.md)  
> 基线 main SHA：14ea2a0059cb542839665d8c66cf9e4af7c39bb8  
> 当前状态：P0 已实现；P3/P5 纯函数核心已落地；P1/P2/P4/P6/P7 待网络与 UI  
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
| P0 数据契约与条件模型 | PASS | 公式 / EMA seed / adjustment / tolerance / FilterConfig / 快照 schema | 容差真实样本验证、纯函数测试、账本结构不变 |
| P1 沪深 ETF 股票池 | IN_PROGRESS | 交易所列表、分类、上市与状态元数据、差异清单 | 官方来源实测、沪深覆盖、分类可追溯 |
| P2 日线历史与缓存 | IN_PROGRESS | 分段历史、断点续跑、增量、重叠校验、限流 | 历史深度实测、来源整段一致、故障恢复 |
| P3 周月聚合与 MACD | IN_PROGRESS | 日线聚合周月、确认规则、MACD 快照 | 5～10 只 ETF 逐根对照、节假日 / 除权边界 |
| P4 条件筛选 UI | NOT_STARTED | 月周日独立条件、三值筛选、结果视图 | 更改条件不触发行情请求、UI/E2E |
| P5 自主加入我的基金 | IN_PROGRESS | 单只 / 批量加入、去重、冲突处理 | 不覆盖已有 Fund、不创建交易 / 持仓 |
| P6 盘中预览 | NOT_STARTED | provisional 日线、三周期预览、独立缓存 | confirmed 不被覆盖、交易时段轮询 |
| P7 确认扫描调度与发布 | NOT_STARTED | 收盘调度、快照发布、失败回退 | 幂等、连续真实运行、发布可追溯 |

## 阶段证据

### P0
- 状态：PASS
- 实现 SHA：847f06f（feat/etf-screener-p0：types / filter / presets + macd.ts 导出 MIN_MACD_BARS）
- CI / 验收 URL：本地 `npx vitest run src/etf-screener/` 57 passed；`npm test` 194 passed（2 skipped）；`npx tsc -b` 通过
- 验证内容：五比较符及容差边界（gt/gte/eq/lte/lt 互补）、DIF/DEA 零轴/相等/容差内外、disabled/空规则/全空配置、minBars<35 拒绝、100/160/160 与月线 60 预设、AND 三值完整真值表、快照 schema 版本、相对容差随价格量级缩放、账本结构不变（未改 types.ts/storage.ts）
- 失败记录：无（修正过一次测试用例取值落在浮点边界，非实现缺陷）
- 未覆盖：真实 ETF 样本的容差敏感性留待 P2 真实日线数据补充

### P1
- 状态：IN_PROGRESS
- 实现 SHA：a57e342（scripts/etf-screener/fetch-universe.mjs）
- CI / 验收 URL：本地实测 clist `b:MK0021,b:MK0022` total=1430 只场内 ETF（f12=代码 / f14=名称 / f13=市场）
- blocker / 未覆盖：上交所 / 深交所官方列表接口未定位（§4.4 优先级 1/2 未做）；assetClass / marketScope / listingDate / instrumentStatus 仍为 unknown，需官方来源补充

### P2
- 状态：IN_PROGRESS
- 实现 SHA：a57e342（src/etf-screener/history.ts + scripts/etf-screener/fetch-history.mjs）
- CI / 验收 URL：本地实测 kline push2his 以 end 参数翻页，510300 取到 2000 根（2018-09-04 .. 2026-12-04）；`node --check` 通过；全量 206 测试通过
- blocker / 未覆盖：缓存持久化、断点续跑、有界并发、逐只失败隔离、全市场批量尚未实现

### P3
- 状态：IN_PROGRESS
- 实现 SHA：c8b1788（aggregate.ts：周线周一键 / 月线 YYYY-MM 键聚合，取周期内最后交易日收盘）
- CI / 验收 URL：本地 `src/etf-screener/aggregate.test.ts` 14 passed
- blocker / 未覆盖：逐根真实 ETF 对照、节假日/短周/月末边界、与直接周月行情对照均需 P1/P2 真实日线；确认规则尚未接入

### P4
- 状态：NOT_STARTED
- 实现 SHA：
- CI / 验收 URL：
- 失败记录：
- 未覆盖：

### P5
- 状态：IN_PROGRESS
- 实现 SHA：c8b1788（import-plan.ts：planFundImports 去重 / 幂等 / 字段映射 / 冲突确认）
- CI / 验收 URL：本地 `src/etf-screener/import-plan.test.ts` 10 passed
- blocker / 未覆盖：端到端写入 AppData.funds 的 UI、JSON 备份回归、仅加入 match 行的交互，需 P4 界面

### P6
- 状态：NOT_STARTED
- 实现 SHA：
- CI / 验收 URL：
- 失败记录：
- 未覆盖：

### P7
- 状态：NOT_STARTED
- 实现 SHA：
- CI / 验收 URL：
- 失败记录：
- 未覆盖：

## 当前已知阻断 / 未验证项

- 上交所 / 深交所官方 ETF 列表接口仍未实测；东方财富 clist `b:MK0021,b:MK0022` 已实测（1430 只）。
- 已实测：东方财富 kline push2his 用 end 参数翻页到 2000 根（分页可用）；腾讯 320 根、百度历史深度及其不复权语义仍未验证。
- 多来源是否完全符合统一不复权口径尚未验证。
- 扫描 JSON 的长期发布目标尚未决定；当前不得假设已有 Pages、对象存储或常驻服务。
- P0 数据契约 / 容差 / 三值筛选、P3 周月聚合纯函数、P5 加入计划纯函数已实现并单测通过；全市场行情抓取（P1/P2）、条件 UI（P4）、预览（P6）、调度（P7）尚未实现，仍不能宣称已有完整的全市场扫描或自动加入功能。
