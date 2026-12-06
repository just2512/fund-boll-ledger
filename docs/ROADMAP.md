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


## 已批准规划：A 股 ETF 多周期指标扫描器（分阶段实施中）

本工作流已批准独立实施。当前部分纯函数、单标的数据适配和扫描组装代码已经存在，但尚未完成全市场扫描、条件 UI、指数分组、用户导入 UI、盘中预览和收盘调度。实际阶段状态与证据只看执行台账，不以本路线图勾选或文字推断完成。

- 唯一实施规范：[ETF_SCANNER_EXECUTION_HANDBOOK.md](ETF_SCANNER_EXECUTION_HANDBOOK.md)
- 唯一阶段状态与证据：[ETF_SCANNER_EXECUTION_LEDGER.md](ETF_SCANNER_EXECUTION_LEDGER.md)
- 通用 Agent 约束：[EXECUTION_CONTRACT.md](EXECUTION_CONTRACT.md)

任何 Agent 在修改 ETF 扫描器前，必须先读取上述三份文件并核对当前 main SHA、源码、工作分支、PR 和 CI。路线图只作阶段索引；与执行手册或台账冲突时，以执行手册和台账为准。
- P0：数据契约、histogram÷2 规范化比较与容差、lagBars / abs / cross / 连续条件、AND-OR 与历史尾部
- P1：沪深官方 ETF 股票池与分类核验，并为指数基准元数据预留可空字段
- P2：日线历史分段获取、缓存、增量与限流
- P3：日线聚合周月、复用 MACD、最近 10 根指标历史与逐根真实数据对照
- P4：用户自定义条件筛选界面
- P5：基于已核验指数元数据的分组视图（只分组，不比较、不排名）
- P6：用户自主单只 / 批量加入我的基金
- P7：独立盘中预览
- P8：收盘确认扫描调度与快照发布
- P9：复权净值、跟踪偏离 / 误差、费率、规模、流动性和折溢价等同指数产品质量比较（独立后续阶段，不阻塞 P0～P8）

原有“自动行情”延期事项继续适用于既有单基金手动刷新流程；ETF 扫描器只按上述独立手册授权的公开市场数据管线实施。新增 Fund 仅由用户明确选择触发，不允许自动批量加入或覆盖已有账本数据。MACD overall 只描述时机条件，不限制用户登记产品；同指数产品质量比较独立于 MACD，缺少可靠资料时明确显示不可判断，不自动排名或推荐。
