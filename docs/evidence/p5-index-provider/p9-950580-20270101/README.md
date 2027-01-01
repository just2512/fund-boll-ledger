# P9 CSI/950580 价格指数接入 CSIndex（Batch39 Worker B）

- 日期：2027-01-01
- 基线：`9621491f592a36ba6d832815744beba28e20854f`
- 范围：为 `CSI/950580`（上证580指数）新增 **CSIndex-only** `price_return` 映射；`seriesCode=950580`、`csindexCode=950580`，不提供 eastmoney/tencent 来源。`950580CNY010`/`950580CNY020` 仍只用于 `total_return`/`net_total_return`，未被当作价格序列。
- 前置证据：`docs/evidence/p5-index-provider/p9-950580-20261231/`（当时 950580 仅作对照、未加入映射；东方财富 `1.950580` 返回 `rc=100 data=null`、腾讯 `sh950580` 返回 `code=0 day=[]`）。

## 生产代码改动（`src/etf-screener/index-level-source.ts`）

- `VerifiedPriceMapping`：`eastmoneySecid` / `tencentSymbol` / `csindexCode` 按需可选，但类型层联合要求至少存在一个来源字段。
- 新增 `resolvePriceSources(price)`：仅按实际存在的已核实来源字段构造 sources，顺序保持 `eastmoney → tencent → csindex`；空/空白映射返回 `[]`，`resolveIndexTarget` 对空 sources 显式失败（不产生无来源 target）。
- `CSI/950580.priceReturn = { seriesCode: '950580', csindexCode: '950580' }`：仅请求 `https://www.csindex.com.cn/csindex-home/perf/index-perf?indexCode=950580&startDate=19900101&endDate=20991231`，使用 `parseCsindexIndexPerf(payload, '950580')`；不请求/解析 CNY010/CNY020，不出现 Eastmoney/Tencent 请求。
- 000300/000016/000010/000688/000009/000021/399006 的 price/total/net 映射与来源顺序不变。

## 官方响应实测（2027-01-01，真实网络，Node v24.14.1）

传输方式：生产 `fetchIndexLevels()` 默认 `fetchWithTransientRetry → fetchWithTauriTransport`（Node 下 `isTauri()=false`）→ `globalThis.fetch`。

| 序列 | 中文名 | HTTP | bytes | SHA-256 | 条数 | 日期范围 | 首 close | 末 close |
|---|---|---|---|---|---|---|---|---|
| 950580（价格） | 上证580指数 | 200 | 649290 | `dc1f47f47f687c0b4f575a5de4131e57c95e4304df23431c86c99c1127265a6f` | 1943 | 19900101..20261231 | 1000 | 1617.51 |
| 950580CNY010（全收益，对照） | 上证580全收益指数 | 200 | 712099 | `c26741b2a43a8621ea79007119c15f875776de47b4c55b6ce35c912f9c44136e` | 1943 | 19900101..20261231 | 1000 | 1759.28 |
| 950580CNY020（净收益，对照） | 上证580净收益指数 | 200 | 721808 | `29df488c78242ee61e65e3448ad66a65d139d83d2e655e7d4ac01463efc489d7` | 1943 | 19900101..20261231 | 1000 | 1744.01 |

- 三条序列均 `indexCode` 全部一致、日期严格升序、无重复、close 有限正数。
- 与 P9 前序证据（2026-12-31 抓取，1942 行，末日 2026-12-30，SHA `31cc0db5...37b2cc`）对比：新增 2026-12-31 一个交易日，前 1942 行逐行完全一致，因此整文件 SHA 变化属正常追加。
- 首日之后官方数据从 2018-12-28 恢复；1990-01-01（基期）及 2018-12-28..2019-04-09（尚无分红差异的初始区间）价格与全收益数值相等，自 2019-04-10 起逐日不同。

## 生产函数真实验证（`fetchIndexLevels`）

- `fetchIndexLevels({ indexProvider:'CSI', indexCode:'950580', returnType:'price_return' })` → `ok:true`
  - HTTP 200，最终 URL `https://www.csindex.com.cn/csindex-home/perf/index-perf?indexCode=950580&startDate=19900101&endDate=20991231`
  - `indexCode=950580`、`seriesCode=950580`、`returnType=price_return`、`sourceId=csindex`
  - 1943 行，首 `1990-01-01 / 1000`，末 `2026-12-31 / 1617.51`，日期严格升序且唯一，close 全为有限正数
  - `responseBytes=649290`、`responseSha256=dc1f47f47f687c0b4f575a5de4131e57c95e4304df23431c86c99c1127265a6f`，与另一次独立抓取的原始响应字节数/SHA-256 完全一致；解析出的 series 与原始响应逐点一致。

## 同日不同口径对比

| 日期 | 950580（价格） | 950580CNY010（全收益） | 950580CNY020（净收益） |
|---|---|---|---|
| 1990-01-01（共同基期） | 1000 | 1000 | 1000 |
| 2022-12-28 | 1500.33 | 1562.86 | 1556.28 |
| 2026-12-29 | 1600.73 | 1740.89 | 1725.8 |
| 2026-12-30 | 1582.28 | 1720.87 | 1705.94 |
| 2026-12-31 | 1617.51 | 1759.28 | 1744.01 |

非基期共享日期 1942 个中：价格与全收益不同 1877 天、价格与净收益不同 1877 天、全收益与净收益不同 1875 天；全区间价格序列与全收益序列不相同。价格口径未被混淆。

## 测试与检查

- `npx vitest run src/etf-screener/index-level-source.test.ts src/etf-screener/ProductComparePanel.test.ts src/etf-screener/product-compare-runtime.test.ts`：3 files / 85 tests passed。
- `npx tsc -b --pretty false`：Exit 0。
- `git diff --check`：Exit 0。
- 新增覆盖：950580 price 目标解析为 csindex-only 且 URL/indexCode=950580、不含 CNY010/CNY020/eastmoney/tencent；真实官方 950580 响应经 `fetchIndexLevels` 返回 1943 点与 metadata bytes/SHA 一致；CNY010/CNY020 响应、错序、重复、伪造/坏值响应一律拒绝；空/空白 price 来源映射不构造 sources；同日三口径数值对比；既有 000300/000016/000010/000688/000009/000021/399006 行为保持。

## 文件

- `README.md`：本说明。
- `audit.json`：映射、官方响应指标、生产函数真实验证结果、口径对比、前序证据 SHA 对比。
- `raw/csindex_perf_950580.json`、`raw/csindex_perf_950580CNY010.json`、`raw/csindex_perf_950580CNY020.json`：官方 `index-perf` 原始响应字节。
- `raw/csindex_perf_*.headers.json`：对应响应 URL/HTTP 状态/headers/bytes/SHA-256。
