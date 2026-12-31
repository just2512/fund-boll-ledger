# P9 CSI/950580 仅总收益映射与官方序列验证（Batch33 Worker C）

- 日期：2026-12-31
- 基线：`427d40cceb7cd845ed1e38e880acf9c39587b878`
- 范围：为 `CSI/950580`（上证580指数）新增已核实 `total_return` / `net_total_return` 映射；价格源未核实，不提供 `priceReturn`，P9 `price_return` 请求显式失败。
- 前置证据：`docs/evidence/p5-index-provider/fxhedged-audit-20261231/`（950580 六字段完整 verified；价格源东方财富 `1.950580` 返回 `rc=100 data=null`、腾讯 `sh950580` 返回 `code=0 day=[]`，因此此前未加入 P9 映射）。

## 已核实映射（`src/etf-screener/index-level-source.ts`）

| indexProvider | indexCode | priceReturn | total_return | net_total_return |
|---|---|---|---|---|
| CSI | 950580 | **未提供**（未核实价格源，不猜 secid/腾讯代码） | `950580CNY010`（sourceId=csindex） | `950580CNY020`（sourceId=csindex） |

`fetchIndexLevels` 对 `CSI/950580` 的语义：

- `total_return` → 请求 `csindex-home/perf/index-perf?indexCode=950580CNY010&startDate=19900101&endDate=20991231`，校验响应 `indexCode` 与序列代码一致。
- `net_total_return` → 同上，`indexCode=950580CNY020`。
- `price_return` → 解析阶段显式失败，不发起任何网络请求：
  `未核实 CSI/950580 的 price_return 价格指数代码映射（不猜测 market/secid 或腾讯代码，不把总收益指数冒充价格指数）`。
- 其它既有映射（000300/000016/000010/000688/000009/000021/399006）行为不变；无 `totalReturn` 的映射仍失败（如 000021 `net_total_return`、399006 `net_total_return`）。

## 官方响应实测（2026-12-31，真实网络）

请求 URL：`https://www.csindex.com.cn/csindex-home/perf/index-perf?indexCode=<code>&startDate=19900101&endDate=20991231`，GET，HTTP 200。

| 序列 | 中文名 | HTTP | bytes | SHA-256 | 条数 | 日期范围 | 首 close | 末 close | 校验 |
|---|---|---|---|---|---|---|---|---|---|
| 950580CNY010 | 上证580全收益指数 | 200 | 711730 | `cacd9ff18cb42047d25147dbf7ac0ce31fb05c54e54a91b59e1489f96496d84c` | 1942 | 19900101..20261230 | 1000 | 1720.87 | `indexCode` 全部一致；日期严格升序、无重复；close 有限正数 |
| 950580CNY020 | 上证580净收益指数 | 200 | 721434 | `259690c75c3a6a289a80eae3ce2e8396b9cfc63094bf369c5a840c102803f7e2` | 1942 | 19900101..20261230 | 1000 | 1705.94 | 同上 |
| 950580（对照，价格） | 上证580指数 | 200 | 648953 | `31cc0db5de1334037e07f02c70170300840ecada5505acd244de90172237b2cc` | 1942 | 19900101..20261230 | 1000 | 1582.28 | 同上；**仅作对照，不加入 P9 价格映射** |

原始响应字节：`raw/csindex_perf_950580CNY010.json`、`raw/csindex_perf_950580CNY020.json`、`raw/csindex_perf_950580.json`；完整审计数据见 `audit.json`。

## 生产函数真实验证（`fetchIndexLevels`）

在 Node 下用生产 `fetchIndexLevels`（默认 `fetchWithTransientRetry` → `fetchWithTauriTransport` → 全局 fetch）真实网络调用，结果保存于 `live-verify.json`、`audit.json` 的 `liveProductionVerification`：

- `fetchIndexLevels({ indexProvider:'CSI', indexCode:'950580', returnType:'total_return' })` → `ok:true`，`seriesCode=950580CNY010`，`sourceId=csindex`，URL 正确；series **1942** 点，与官方原始响应逐点一致（日期+close 全等），首 `1990-01-01 / 1000`，末 `2026-12-30 / 1720.87`。
- `fetchIndexLevels({ ... returnType:'net_total_return' })` → `ok:true`，`seriesCode=950580CNY020`，series **1942** 点，与官方响应逐点一致，首 `1990-01-01 / 1000`，末 `2026-12-30 / 1705.94`。
- `fetchIndexLevels({ ... returnType:'price_return' })` → `ok:false`，显式返回上述未核实价格映射错误，未发起请求。

## 测试与检查

- `npx vitest run src/etf-screener/index-level-source.test.ts src/etf-screener/ProductComparePanel.test.ts src/etf-screener/product-compare-runtime.test.ts`：3 files passed，63 tests passed。
- `npx tsc -b --pretty false`：Exit 0。
- `git diff --check`：Exit 0（仅 LF/CRLF 提示，无空白错误）。
- 新增覆盖：950580 `total_return`/`net_total_return` 目标解析与 URL/解析器；`price_return` 显式失败且不请求；无 `priceReturn` 映射不导致其它 returnType 崩溃或猜测回退；既有 000300/399006 等不回归；`ProductComparePanel.test.ts` 覆盖 950580 无 priceReturn 已验证组在 `total_return` 下 TD/TE 正常计算、指数失败只让 TD/TE MISSING、单只失败隔离与未核验组不请求保持。

## 文件

- `README.md`：本说明。
- `audit.json`：映射、官方响应逐项指标、生产函数真实验证结果。
- `live-verify.json`：生产 `fetchIndexLevels` 真实验证原始输出。
- `raw/`：官方 `index-perf` 原始响应字节（950580CNY010 / 950580CNY020 / 950580）。
