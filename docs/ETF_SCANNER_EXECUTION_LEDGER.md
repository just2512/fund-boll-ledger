# ETF Scanner Execution Ledger

> 权威实施依据：[ETF 多周期指标扫描执行手册](ETF_SCANNER_EXECUTION_HANDBOOK.md)  
> 历史源码核验基线 SHA：14ea2a0059cb542839665d8c66cf9e4af7c39bb8  
> v1.1 文档分支起点 main SHA：607e603b080e0e52243b6bec76c5601769fde580  
> 当前状态：设计已固化；P0～P9 所有功能阶段尚未开始  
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
| P0 数据契约与条件模型 | NOT_STARTED | 公式 / EMA seed / histogram÷2 规范化 / 容差 / lagBars / abs / cross / 连续条件展开 / AND-OR / 10 根指标尾部 | 比较口径敏感性、三值组合测试、schema 与账本隔离 |
| P1 沪深 ETF 股票池 | NOT_STARTED | 交易所列表、分类、上市与状态元数据、可空指数基准字段、差异清单 | 官方来源实测、沪深覆盖、分类与指数资料可追溯；缺失字段保持 pending |
| P2 日线历史与缓存 | NOT_STARTED | 分段历史、断点续跑、增量、重叠校验、限流 | 历史深度实测、来源整段一致、故障恢复 |
| P3 周月聚合与 MACD | NOT_STARTED | 日线聚合周月、确认规则、MACD 快照及最近 10 根历史尾部 | 5～10 只 ETF 逐根对照、节假日 / 除权边界、尾部完整性 |
| P4 条件筛选 UI | NOT_STARTED | lagBars / abs / cross / 连续 N / 周期内与周期间 AND-OR / 三值筛选 | 历史不足不可判断、条件变化不触发行情请求、UI/E2E |
| P5 同指数分组视图 | NOT_STARTED | 基于已核验指数元数据分组，显示全部 MACD 状态 | 不按名称猜测、不误并组、不排名、不隐藏 no_match / unjudgeable |
| P6 用户自主加入我的基金 | NOT_STARTED | 单只 / 批量加入、去重、冲突处理 | 用户主动操作；match / no_match / unjudgeable 均不自动导入；不覆盖已有 Fund |
| P7 盘中预览 | NOT_STARTED | provisional 日线、三周期预览、独立缓存 | confirmed 不被覆盖、交易时段轮询 |
| P8 确认扫描调度与发布 | NOT_STARTED | 收盘调度、快照发布、失败回退 | 幂等、连续真实运行、发布可追溯 |
| P9 同指数 ETF 产品质量比较 | NOT_STARTED | 复权净值总收益、跟踪偏离 / 误差、费率、规模、流动性和折溢价 | 产品资料源经核验；缺失不填零；不排名、不自动推荐；不阻塞 P0～P8 |

## 阶段证据

### P0
- 状态：NOT_STARTED
- 实现 SHA：
- CI / 验收 URL：
- 失败记录：
- 未覆盖：

### P1
- 状态：NOT_STARTED
- 实现 SHA：
- CI / 验收 URL：
- 失败记录：
- 未覆盖：

### P2
- 状态：NOT_STARTED
- 实现 SHA：
- CI / 验收 URL：
- 失败记录：
- 未覆盖：

### P3
- 状态：NOT_STARTED
- 实现 SHA：
- CI / 验收 URL：
- 失败记录：
- 未覆盖：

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
- 未覆盖：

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

- 官方交易所 ETF 列表的自动化接口及参数尚未实测。
- 东方财富日线 1000 根以上的真实分页参数尚未验证。
- 腾讯当前 320 根历史请求之外的深度尚未验证。
- 百度历史覆盖及其不复权语义尚未验证。
- 多来源是否完全符合统一不复权口径尚未验证。
- 扫描 JSON 的长期发布目标尚未决定；当前不得假设已有 Pages、对象存储或常驻服务。
- 同指数 ETF 的产品资料接口（指数元数据、复权净值、费率、规模、盘口 / IOPV）尚未完成来源核验，归入独立 P9。
- 跟踪误差年化因子只允许版本化统一配置，v1 的 252 为候选，须在 P9 固化并记录版本。
- P0～P9 均未实现，不能宣称已有全市场扫描、条件筛选、同指数比较或自动加入功能。
