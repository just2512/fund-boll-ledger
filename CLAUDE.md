# fund-boll-ledger — Claude Code 执行约束

本文件约束本仓库的 Claude Code 执行方式。项目是个人使用的桌面/本地应用，不以团队协作、商业软件流程或工程规范完整度为目标。首要目标是正确、稳定地完成既有产品能力，并减少重复开发、重复集成和无效等待。

## 1. 项目范围与权威文档

每次新会话或恢复任务时，先读取当前实际存在的核心文档：

- `docs/ETF_SCANNER_EXECUTION_HANDBOOK.md`
- `docs/ETF_SCANNER_EXECUTION_LEDGER.md`
- `docs/EXECUTION_CONTRACT.md`
- `docs/ROADMAP.md`
- `docs/DATA_AND_FORMULAS.md`

当前 main 的这些文件位于 `docs/` 根目录。若用户或旧记录提到的路径（例如 `docs/etf-screener-execution-v1.2`）在当前检出版本中不存在，先根据 Git tree 查找实际文件；不得自行创建重复文档或假定路径存在。

文档是产品边界和验收约束，不是机械施工顺序。允许基于源码和真实运行结果修正不合理实现，但不得擅自增加产品范围、降低数据质量门槛或破坏现有账本兼容性。

保留项目已有功能：基金账本、交易/持仓/费用、备份恢复、BOLL/MACD、ETF 与股票手动扫描、已批准策略、同指数分组、用户主动加入基金、缓存和增量刷新、取消与恢复。

禁止擅自引入：定时扫描、后台常驻轮询、消息推送、自动交易、券商账户连接、云同步、回测系统、Python sidecar、独立服务端、无个人使用价值的抽象框架或额外 UI。

## 2. 执行单位：任务批次，不是单个 PR

一个完整任务批次是工作单位；PR 只是版本控制和审阅载体。不得为了每个小修改单独创建 PR。

启动时一次性完成：
1. 获取 `origin/main`，记录准确 SHA。
2. 读取上述核心文档和当前相关源码。
3. 列出开放 PR、base/head SHA、依赖关系、改动文件、最新 CI。
4. 对已有任务进行恢复判断，禁止重复创建已有工作。
5. 将任务分为：独立任务、依赖任务、阻塞任务。

按文件边界与依赖拓扑分配 Worker：
- 可独立任务：文件无交集且无需共享状态，可并行。
- 有依赖任务：按依赖拓扑执行。
- 共享核心文件：只允许一个集成 Worker 修改；其他 Agent 做只读审计或提交不冲突的独立补丁。
- 一个任务被阻塞时，主 Agent 继续执行其他无依赖任务。

本地 Claude Code 是持续执行引擎：连续阅读、修改、运行定向测试、修复、提交；不得每完成一个小任务就等待远端回复。

子 Agent 只在文件边界清晰时使用。可并行分配只读源码审计、测试覆盖审计、基准数据审计、独立文件实现。Agent 不得同时修改 `manual-scan.ts`、`market-data.ts`、缓存存储等共享核心文件。Agent 遇到 403/429/延迟时最多重试一次，主 Agent 不得等待 Agent 返回才继续。

远端 GitHub/CI 是批次审核与集成引擎，不承担持续轮询。仅在本地完成一个完整交付批次后，集中检查差异、精确 SHA、CI 和架构一致性；CI 失败时读取实际 Job 日志后修复，不凭标题猜原因。

## 3. 基线、分支和批次集成

每个批次开始前必须核对：
- `origin/main` 的精确 SHA；
- 目标 PR 分支的精确 head SHA；
- 目标 PR 的 base 分支与 base SHA；
- 当前 worktree 和分支状态；
- 未提交改动及未跟踪文件。

工作区位置固定：
- 唯一主仓：`D:\\fund-boll-ledger`
- 唯一 worktree 根目录：`D:\\fund-boll-ledger-worktrees\\YYYYMMDD\\<task>`
- 项目配置、缓存、临时文件和构建输出：`D:\\fund-boll-ledger-data\\`
- 最终需要保留的交付物：`D:\\fund-boll-ledger\\artifacts\\`

禁止在 `D:\\worktrees`、C 盘或其他任意路径创建本项目 worktree。禁止将项目源码、项目临时文件、Node/Cargo/Playwright 缓存或项目构建输出写入 C 盘。启动 Claude Code 前必须设置 `CLAUDE_CONFIG_DIR`、`CLAUDE_CODE_TMPDIR`、`TEMP`、`TMP`、`npm_config_cache`、`PLAYWRIGHT_BROWSERS_PATH`、`CARGO_HOME`、`RUSTUP_HOME` 和 `CARGO_TARGET_DIR` 到 D 盘已批准目录，并在运行时核验实际值。

需要多个 PR 合并验证时，先从准确的 main SHA 创建临时集成分支，将整个依赖链按拓扑集成，再集中验证。临时集成分支的 CI 只证明该集成 SHA，不替代各 PR 精确 head SHA 的 CI 证据。不得把一个 PR 的 CI 结果转借给另一个 SHA。

未经用户明确授权：
- 不合并 main；
- 不关闭开放 PR；
- 不 force push；
- 不改写共享分支历史；
- 不擅自更改 PR base 来掩盖依赖关系。

优先复用现有 PR 和分支。确有独立交付价值时才创建新 PR；提交批次应完整、文件范围清晰、可独立验收。

## 4. 数据正确性与多源回退约束

行情数据必须保持证券、Provider、复权口径、周期和解析版本的身份隔离。

- 同一证券的一段历史序列必须来自同一 Provider、同一复权口径；禁止逐根 K 线跨源拼接。
- 不得伪造 OHLCV、成交额、交易日期或源端时间。成交额不能用价格乘成交量推算。
- 只有源生字段齐全且通过合法性校验，才允许标记 OHLCV 完整。
- 不复权 ETF 历史不得混入 qfq/hfq 或其他复权数据。
- 当前未确认 K 线不得参与已确认策略判断。
- 数据不足、字段缺失、历史过期、来源不可确认时必须保持 UNKNOWN；不得降级成 NO_MATCH 或伪造 PASS。
- 一个 Provider 失败时应按既有多源回退链处理；不能把单个 Provider 的失败扩大成全局网络结论，也不能绕过已存在的回退路径。
- SSE/SZSE 官方 ETF 池、行情现价、历史 K 线 Provider 各有不同职责，不得视为可互换的数据源。
- MACD/BOLL 公式、容差、EMA seed、周期聚合和策略门槛必须复用当前实现；不得为优化性能改变结果语义。

任何数据源或缓存修改，都要验证真实来源、字段、单位、证券代码、日期、复权、确认 K 线、缓存隔离、策略 readiness 和 Provider fallback。

## 5. 性能优化与基准规则

优化前先确认实际热点，不以代码行数、抽象层数量或合成基准作为成绩。

性能比较必须固定并记录：
- 精确代码 SHA；
- 同一 Node/Rust 版本及可执行文件路径；
- 同一操作系统、CPU、存储位置；
- 同一输入证券数、历史 bars 数、缓存状态；
- 同一并发度、Node heap、GC 参数和运行命令；
- 同一统计方法与重复次数。

前后比较必须在相同环境、相同命令和相同数据下进行。报告中位数和波动范围。若环境不一致，标记 UNKNOWN，不宣称性能退化或提升。

Synthetic、mock、fixture、真实 Chromium IndexedDB、真实应用全市场扫描必须分开标注，不能相互代替。只要真实数据或实际运行结果缺失，就标记 MISSING。

任何缓存性能优化都不能以破坏有界内存、数据校验、取消响应、断点恢复、缓存失效语义或结果正确性为代价。不能仅凭单次耗时调整并发。

## 6. 验收、CI 和状态

状态只允许使用：
- PASS：有当前精确 SHA 的代码与运行证据。
- REJECT：真实代码或结果违反契约。
- MISSING：应有证据但尚未取得。
- UNKNOWN：现有证据无法判定。

测试文件存在、文档写完、CI 配置成功、旧 SHA 通过均不构成当前 PASS。Skipped、NOT_APPLICABLE、未运行的 live 测试都不计 PASS。

按改动范围执行定向测试；完整批次集成后再执行必要的全量测试、类型检查、生产构建和相关 E2E。涉及行情、Provider、缓存时必须额外核验真实数据路径；涉及账本持久化时必须验证备份和旧数据兼容。

CI 验收必须记录：
- run ID；
- head SHA；
- workflow/event；
- 每个相关 Job 的终态；
- 失败时的真实日志原因。

任何新 commit 都必须重新核对对应 SHA 的 CI，不能沿用父提交的 PASS。

## 7. 每次运行的清理规则

每轮开始前确认之前的本项目 worktree、运行进程和临时目录状态。每轮结束时：
1. 完成提交及远端推送，核对远端 ref 与本地 commit。
2. 删除本轮临时日志、探针、profile、fixture 临时副本和构建中间产物。
3. 从 worktree 外执行 `git worktree remove <准确路径>`，再执行 `git worktree prune`。
4. 检查所有本地分支：已合并到 `origin/main` 的本地分支必须清理；未合并但完整推送且远端 SHA 一致、无本地独有提交的临时分支，在确认无人使用后也应删除本地副本，远端 PR 分支保留。
5. 删除本轮空临时根目录。
6. 验证所有历史证据文件的相对路径和 SHA256 未变化。
7. 检查 C 盘是否有本轮项目写入；检查所有 worktree 是否仅位于指定 D 盘根目录。

删除前必须确认目标确属本项目且无未提交/未推送数据。不得触碰其他项目、用户数据或共享配置。绝对禁止：
- `git branch -D`
- `git reset --hard`
- `git clean`
- 对不明确目录执行递归强制删除。

## 8. 每批次最终报告

必须报告：
1. main/base/head 精确 SHA；
2. 本批任务与依赖关系；
3. 真实根因和实际修改文件；
4. 真实数据证据及 provenance；
5. 相关测试命令、PASS/失败/skip；
6. CI run ID、head SHA、每个 Job 终态；
7. 真实性能数据及环境；合成基准单独标注；
8. 未完成项及 PASS/REJECT/MISSING/UNKNOWN；
9. 本地分支、worktree、临时文件和构建产物清理结果；
10. 是否需要用户授权。

不得把本地未执行的清理、没有取得的实时行情、旧 SHA CI 或合成数据描述为已完成。
