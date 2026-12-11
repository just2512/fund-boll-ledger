# 迭代路线图

## 已有 Web MVP（现有功能）

- [x] Fund / Trade / Snapshot 数据模型和 IndexedDB 本地保存
- [x] 五个基准价、手动当前价、五基准对比
- [x] 双向 1%—10% 阶梯及越档定位
- [x] 基金档案、交易新增/编辑/删除、费用拆分
- [x] 加权平均成本、已实现/浮动盈亏
- [x] 价格快照、JSON 备份恢复、CSV 交易导出
- [x] 公式单元测试、网页 Playwright 测试初稿

## 当前分支：原生应用化

- [x] Tauri Windows 桌面窗口骨架
- [x] Tauri Android ARM64 工程构建骨架
- [x] BAT 优先启动已构建 EXE，不再打开默认浏览器
- [x] Windows NSIS 安装包构建脚本
- [x] Android ARM64 APK 构建脚本
- [x] 手动触发的 Windows / Android 构建工作流，避免 push 自动耗费 Actions 用量
- [x] 折叠屏外屏、展开内屏、横屏、桌面视口回归测试
- [x] 在 GitHub-hosted Windows 工具链上完成完整原生构建（EXE + NSIS Artifact；Actions run `42576011666`）
- [x] 在 GitHub-hosted Android API 36 环境完成 ARM64 ephemeral-signed smoke APK 构建（该临时签名仅供一次性冒烟安装，不具备覆盖升级保证；Actions run `42576011666`）
- [ ] 在 OPPO Find N2 PUG110 实机验证 Android 系统、软键盘和折叠切换
- [ ] 按真实东方财富交割单核对佣金与其他费用

## 原生验收后增强

- [x] 备份导入前验证结构、枚举、日期、价格、费用、关联 ID、交易时序与持仓；校验失败时列出具体字段原因且不替换当前账本
- [x] 交易筛选、按日期/基金/买卖方向搜索及关键词检索；跨基金编辑/删除保持原基金关联
- [x] 历史快照按同基金上一条记录展示上轨、中轨、下轨、昨收、上次成交价五个基准的绝对变化与涨跌幅；缺失值和零基准明确降级
- [x] IndexedDB v1→v2 采用只增不改的元数据迁移，保留原账本记录；本地完整 JSON 导出提醒按 7 天周期触发并持久化导出发起时间
- [x] 统一 0.2.0 版本号、Android versionCode=2000、Windows currentUser 安装身份，并加入升级契约检查
- [x] Android 长期签名密钥本地生成/复用脚本、GitHub Secrets 配置流程和可升级 release job（需配置 4 项 Secrets 与 ANDROID_RELEASE_SIGNING_ENABLED=true 后才会执行）
- [ ] Windows 旧版覆盖安装保留 IndexedDB 的真实安装验收
- [ ] Android 长期签名 release 构建、同签名覆盖升级和 OPPO Find N2 数据保留实机验收

## 明确推迟

- 云端多设备同步、账号系统、服务端备份。
- 自动行情与东方财富登录/账户接口。
- 自动交易、交易信号、策略回测。
- 自动推断不同基金或账户对应的手续费/税费。

任何同步功能都必须先明确数据授权、加密、冲突处理、删除语义和服务成本，不能将本地账本无提示上传。


## 已批准规划：A 股证券多周期技术形态扫描器（v1.2）

本工作流已批准设计基线；**股票扫描、全市场行情和任何未验收阶段均不视为已实现**。具体状态只看执行台账。

- 唯一实施规范：[ETF_SCANNER_EXECUTION_HANDBOOK.md](ETF_SCANNER_EXECUTION_HANDBOOK.md) v1.2
- 唯一阶段状态与证据：[ETF_SCANNER_EXECUTION_LEDGER.md](ETF_SCANNER_EXECUTION_LEDGER.md)
- 通用 Agent 约束：[EXECUTION_CONTRACT.md](EXECUTION_CONTRACT.md)

任何 Agent 在修改扫描器前，必须读取上述三份文件，核对当前 main SHA、源码、分支、PR 和 CI。路线图只作阶段索引；与执行手册或台账冲突时，以执行手册和台账为准。

### 产品范围与交互

- 一个扫描入口；用户在同一多选器中选择 A 股股票、场内 ETF 或两者。
- 用户手动点击一次“刷新扫描”；空选择不执行。
- 股票池与 ETF 池分别维护；双池进度、失败和结果独立，共用全局限流、缓存、取消和断点续跑。
- 策略按资产类型适用性过滤；股票和 ETF 策略参数分别保存。
- 股票结果仅展示；只有用户主动选择的 ETF 可加入基金账本。
- 同指数分组和产品质量比较仅适用于 ETF。

### 执行顺序

1. **原 ETF P0-P4 优先**：数据契约、沪深 ETF 池、日线历史与缓存、周月聚合 / MACD / historyTail、条件筛选 UI。预留 assetType，不因股票扩展推迟原目标。
2. **股票池扩展**：显式配置 ST、北交所、退市整理期和新上市证券；验证股票历史深度和复权口径。
3. **ETF Provider 与历史深度**：东方财富保留现有主链路；腾讯用于其已验证的不复权历史覆盖范围；BaoStock 已有 Tauri/Rust 原生 TCP ETF 历史适配，三只 ETF 的 adjustflag=3 实连样本 PASS。全沪深 ETF 覆盖仍须逐代码验收；不引入 Python sidecar。股票 Provider / 复权口径另行评估。
4. **基础技术形态引擎**：先 MA、成交量、N 日突破、BOLL、RSI；每项先定义数学规则和逐根测试。RPS、高紧旗形后置。
5. P5 统一结果视图并保留 ETF 同指数分组；P6 仅 ETF 用户主动加入基金；P7 可选手动盘中预览；P8 手动刷新完整性验收；P9 独立 ETF 产品质量比较。

### 明确不做

- 不做定时扫描、收盘后后台调度、消息队列、飞书推送、常驻轮询或 GitHub Actions 市场扫描。
- 不把股票扫描结果写入基金账本，不自动创建或覆盖 Fund。
- 不把不同数据源或复权口径逐根混接。
- 不将 Sequoia-X 的行情同步、数据库或通知层整体移植；只允许在实际核验数学定义后用 TypeScript 独立实现策略。
- BaoStock 的 ETF 原生数据路径已通过三只样本实连，但不得宣称全池覆盖；股票 BaoStock 覆盖与股票复权仍为待验证事项。

阶段编号、具体数据契约、验收门槛和状态均以 v1.2 执行手册与执行台账为准。原有 P0-P9 历史证据继续保留，但不自动证明 v1.2 新增范围 PASS。


### 2026-12-08 P4 交互纠偏

P4 的 MACD 筛选交互采用手册新增的简单条件模型：DIF 零轴关系、DIF/DEA 关系、金叉/死叉、柱体数值变化、柱体绝对长度变化及连续 N 根；月/周/日独立设置，条件固定 AND。通用 Operand / Rule DSL 只允许作为内部兼容层，不向普通用户展示。历史门槛与容差由系统管理。该修正不改变 P0-P4 阶段顺序，也不改变 MACD 公式和数据验收标准。
