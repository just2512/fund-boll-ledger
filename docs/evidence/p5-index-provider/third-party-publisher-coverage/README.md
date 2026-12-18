# P5 工作线 C：第三方指数发布机构候选交叉核验

状态：候选证据批次。尚未写入 canonical provider coverage，不能直接计入正式覆盖率。

输入与方法：
- 固定指数全集 498 个代码；86 个 unresolved 码来自已合并 coverage_by_code.json。
- 复用上交所 941 条 ETF 官方名单及深交所 769 条 nhzs 映射，不重新查询 ETF 清单。
- 逐项比对交易所代码、官方指数名称和发布机构官方页面/文件。
- 只有代码存在且官方名称相符，或发布机构官方页面明确使用同一裸代码，才生成候选记录。
- 涉及 MSCI、Hang Seng Indexes、Nasdaq、S&P Dow Jones Indices、STOXX、Euronext、B3、Nikkei、JPX、FTSE 与 ChinaBond。

边界：
- 本批输出 23 条 candidate crosswalk；其余 63 个 unresolved 保持未解决。候选数不等于正式覆盖数。
- 每条记录保留指数代码、ETF 代码、交易所原始名称/字段、发布机构官方 URL 和依据摘要。
- DAX、NDXTMC 在交易所源中只有裸代码，本批仅按发布机构官方相同 ticker 生成候选，必须人工复核。
- 部分代码含 .MI 等交易所侧后缀，候选仍需审查代码映射含义。
- 探测脚本只处理固化 JSON，不联网；不覆盖 coverage_by_code.json。
- 不修改生产代码、types.ts、group-by-index.ts、verification、存储或账本。
- 未审查候选保持 REQUIRES_REVIEW_NOT_CANONICAL；不能升级 canonical provider 字段。

本地复核命令：
    $env:PYTHONDONTWRITEBYTECODE = "1"
    python -B docs/evidence/p5-index-provider/third-party-publisher-coverage/probe_third_party_publisher_crosswalk.py

预期检查：分母 498、初始 unresolved 86、候选 23、余下 unresolved 63。逐条核验 publisherUrl 与 exchangeEvidence 后，才决定升级已核验字段。


## 2026-12-13：发布机构官方材料复核补充

- 23 条候选中，20 条经发布机构官方 index profile、index catalogue、benchmark statement 或 methodology 文件确认；3 条 ChinaBond 只有平台首页材料，继续 MISSING。
- 20 条 provider 的代码映射、指数名称、机构角色、官方 URL 和摘录均记录在 `publisher_official_source_verification.json`。S&P、STOXX、Nikkei、FTSE 原探针遇 WAF/HTTP 530 的，使用可索引的官方出版物核验，**没有绕过 WAF 或重试受限站点**。
- 收益类型仅写入 6 个官方明确值（5 个 `price_return`、1 个 `total_return`），其余仍为 null。
- `python -B docs/evidence/p5-index-provider/third-party-publisher-coverage/merge_third_party_publisher_coverage.py --check` 核验；`--write` 执行幂等合并。范围仅限 `docs/evidence/`。
