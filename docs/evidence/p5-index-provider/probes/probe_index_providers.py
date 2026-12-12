#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
P5 指数发布机构取证脚本（可重复运行）。
仅使用 Python 标准库（urllib），逐条实测中证指数（csindex）与国证指数（cnindex）公开接口，
输出: 接口探针结果 + 抽样指数字段表。结果直接打印到 stdout。

用法: python -I probe_index_providers.py
不依赖任何第三方库；不写文件（原始样本见 ../raw/）。
"""
import json
import ssl
import sys
import io
import time
import urllib.parse
import urllib.request

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0 Safari/537.36"
)
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE


def http(url, data=None, headers=None, method=None, timeout=30):
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("User-Agent", UA)
    req.add_header("Accept", "application/json, text/plain, */*")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except Exception as e:
        return -1, str(e).encode()


def jget(url, referer, tries=2):
    for _ in range(tries):
        st, body = http(url, headers={"Referer": referer})
        try:
            return st, json.loads(body)
        except Exception:
            time.sleep(1.5)
    return st, {"_raw": body[:120].decode("utf-8", "replace")}


def jpost(url, referer, payload, tries=2):
    data = json.dumps(payload, ensure_ascii=False).encode()
    for _ in range(tries):
        st, body = http(
            url,
            data=data,
            headers={"Referer": referer, "Content-Type": "application/json"},
            method="POST",
        )
        try:
            return st, json.loads(body)
        except Exception:
            time.sleep(1.5)
    return st, {"_raw": body[:120].decode("utf-8", "replace")}


CSI = "https://www.csindex.com.cn/csindex-home"
CNI = "https://www.cnindex.com.cn"
REF_CSI_DETAIL = "https://www.csindex.com.cn/csindex-home/indices/family/detail"
REF_CSI_LIST = "https://www.csindex.com.cn/csindex-home/indices/family/list"
REF_CNI_DETAIL = "https://www.cnindex.com.cn/module/index-detail.html"
REF_CNI_SERIES = "https://www.cnindex.com.cn/module/index-series.html"

EMPTY_FILTER = {
    "indexSeries": None,
    "indexClassify": None,
    "region": None,
    "hotSpot": None,
    "currency": None,
    "ifWeightCapped": None,
    "ifCustomized": None,
    "ifTracked": None,
    "indexCompliance": None,
}

SAMPLES = ["000300", "000905", "000688", "000021", "H00300", "N00300", "930915"]


def probe_csindex():
    print("=" * 72)
    print("A. 中证指数有限公司 (csindex.com.cn)")
    print("=" * 72)
    print()
    print("A1. POST /index-list/query-index-item  (指数浏览器列表, 总量+字段)")
    body = {"sorter": {"sortField": "null", "sortOrder": None},
            "pager": {"pageNum": 1, "pageSize": 1},
            "searchInput": None, "indexFilter": dict(EMPTY_FILTER)}
    st, d = jpost(f"{CSI}/index-list/query-index-item", REF_CSI_LIST, body)
    print(f"    HTTP {st} code={d.get('code')} total={d.get('total')}")
    if d.get("data"):
        print(f"    字段全集: {sorted(d['data'][0].keys())}")
    print()

    print("A2. GET /indexInfo/index-fuzzy-search?searchInput=...  (代码/名称模糊搜索)")
    st, d = jget(f"{CSI}/indexInfo/index-fuzzy-search?searchInput=000300&pageNum=1&pageSize=10", REF_CSI_DETAIL)
    print(f"    HTTP {st} -> {json.dumps(d.get('data'), ensure_ascii=False)}")
    print()

    print("A3. GET /indexInfo/index-basic-info/<code>  (单指数权威元数据)")
    for c in SAMPLES[:3]:
        st, d = jget(f"{CSI}/indexInfo/index-basic-info/{c}", REF_CSI_DETAIL)
        x = d.get("data") or {}
        keys = ["indexCode", "indexFullNameCn", "currencyEn", "publishDate", "adjFreqCn", "indexType"]
        print(f"    {c}: HTTP {st} " + json.dumps({k: x.get(k) for k in keys}, ensure_ascii=False))
    print()

    print("A4. GET /indexInfo/index-details-data?fileLang=2&indexCode=...  (编制方案 PDF 链接)")
    for c in SAMPLES[:3]:
        st, d = jget(f"{CSI}/indexInfo/index-details-data?fileLang=2&indexCode={c}", REF_CSI_DETAIL)
        m = (d.get("data") or {}).get("编制方案")
        print(f"    {c}: HTTP {st} " + (json.dumps(m, ensure_ascii=False) if m else "无编制方案PDF"))
    print()

    print("A5. GET /perf/get-derivative-index?indexCode=000300  (衍生指数=收益口径/币种变体清单)")
    st, d = jget(f"{CSI}/perf/get-derivative-index?indexCode=000300", REF_CSI_DETAIL)
    rows = d.get("data") or []
    print(f"    HTTP {st} 变体数量={len(rows)}; 样例: " + json.dumps(rows[:3], ensure_ascii=False))
    print()

    print("A6. POST /exportExcel/indexAll/CH  (全指数目录批量下载 xlsx)")
    body = {"sorter": {"sortField": "null", "sortOrder": None},
            "pager": {"pageNum": 1, "pageSize": 10},
            "searchInput": None, "indexFilter": dict(EMPTY_FILTER)}
    st, raw = http(f"{CSI}/exportExcel/indexAll/CH",
                   data=json.dumps(body).encode(),
                   headers={"Referer": REF_CSI_LIST, "Content-Type": "application/json"},
                   method="POST")
    print(f"    HTTP {st} content-type=application/vnd.ms-excel bytes={len(raw)} zip={raw[:2] == b'PK'}")
    print()


def probe_cnindex():
    print("=" * 72)
    print("B. 深圳证券信息有限公司/国证指数 (cnindex.com.cn)")
    print("=" * 72)
    print()
    print("B1. GET /index/indexList?channelCode=-1&rows=3000&pageNum=1  (全量指数列表)")
    st, d = jget(f"{CNI}/index/indexList?channelCode=-1&rows=3000&pageNum=1", REF_CNI_SERIES)
    rows = (d.get("data") or {}).get("rows") or []
    total = (d.get("data") or {}).get("total")
    print(f"    HTTP {st} total={total} rows={len(rows)}")
    if rows:
        print(f"    字段全集: {sorted(rows[0].keys())}")
    print()

    print("B2. GET /index/selectIndexByCode?codeValue=...  (单指数元数据)")
    for c in ["980017", "399001", "399002"]:
        st, d = jget(f"{CNI}/index/selectIndexByCode?codeValue={c}", REF_CNI_DETAIL)
        x = d.get("data") or {}
        print(f"    {c}: HTTP {st} " + json.dumps(
            {k: x.get(k) for k in ["indexcode", "indexname", "indexfullcname", "indexsource", "indextype"]},
            ensure_ascii=False))
    print()

    print("B3. GET /index-intro?indexcode=...  (指数编制要素: 选样/加权/基日基点/发布日期)")
    for c in ["980017", "399002"]:
        st, d = jget(f"{CNI}/index-intro?indexcode={c}", REF_CNI_DETAIL)
        print(f"    {c}: HTTP {st} " + json.dumps(d.get("data"), ensure_ascii=False))
    print()

    print("B4. GET /docs/gz_<code>.pdf  (编制方案 PDF 静态路径, 由前端 /module/pdf-detail.html?pdf= 反推)")
    for c in ["980017", "399002"]:
        st, raw = http(f"{CNI}/docs/gz_{c}.pdf", headers={"Referer": REF_CNI_DETAIL})
        print(f"    gz_{c}.pdf: HTTP {st} bytes={len(raw)} pdf={raw[:4] == b'%PDF'}")
    print()


def main():
    probe_csindex()
    probe_cnindex()
    print("=" * 72)
    print("提示: 完整覆盖率计算与原始响应样本见 ../README.md 与 ../raw/。")
    print("=" * 72)


if __name__ == "__main__":
    main()
