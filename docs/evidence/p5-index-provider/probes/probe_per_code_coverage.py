#!/usr/bin/env python3
"""P5 工作流 C 增量：对 498 个去重指数代码做逐码 provider / currency / returnType 覆盖核验。

全部使用官方批量接口，一次取全，避免逐码请求触发 WAF：
- 中证指数全量目录 query-index-item（pageSize 5000，3046 条，含 currency/currencyEn）
- 上证指数列表 commonSoaQuery.do?sqlId=DB_SZZSLB_ZSLB（pageSize 1000，560 条，含
  isPriceIndex / isTotalReturnIndex / isNetLncomeIndex / tIndexCode / nIndexCode）
- 国证指数全量列表（复用本目录已固化的官方响应 raw/cnindex_indexList_all_1483.json）
- 去重指数代码全集（复用 docs/evidence/p5-exchange-metadata/raw/index_codes_union.json）

returnType 只信任官方三标志，不按 H/N 前缀推断：
  isNetLncomeIndex=1 → net_total_return
  isPriceIndex=0 且 isTotalReturnIndex=1 → total_return
  isPriceIndex=1 → price_return（该指数可另有一条 tIndexCode 全收益变体）
不在上证指数列表中的代码一律记 null（保持缺失）。
currency 只取中证官方目录字段；国证目录无币种字段时记 null。
"""

import json
import os
import urllib.parse
import urllib.request

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
CSI_BASE = "https://www.csindex.com.cn/csindex-home"
SSE_QUERY_URL = "https://query.sse.com.cn/commonSoaQuery.do"
HERE = os.path.dirname(os.path.abspath(__file__))
EVIDENCE = os.path.dirname(HERE)
WORKSPACE = os.path.abspath(os.path.join(EVIDENCE, "..", "..", ".."))
UNION_FILE = os.path.join(WORKSPACE, "docs/evidence/p5-exchange-metadata/raw/index_codes_union.json")
CNI_FILE = os.path.join(EVIDENCE, "raw/cnindex_indexList_all_1483.json")
OUT_FILE = os.path.join(EVIDENCE, "coverage_by_code.json")


def http_json(url, payload=None, referer="https://www.csindex.com.cn/", timeout=60):
    headers = {"User-Agent": UA, "Referer": referer}
    data = None
    if payload is not None:
        data = json.dumps(payload).encode()
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers)
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.status, response.read().decode("utf-8", "replace")


def fetch_csi_catalog():
    status, text = http_json(
        CSI_BASE + "/index-list/query-index-item",
        {"sorter": {"sortField": "null", "sortOrder": None},
         "pager": {"pageNum": 1, "pageSize": 5000},
         "indexFilter": {}},
    )
    payload = json.loads(text)
    rows = payload.get("data") or []
    print(f"CSI catalog: http={status} rows={len(rows)} total={payload.get('total')}")
    return {str(row.get("indexCode", "")).strip().upper(): row for row in rows if row.get("indexCode")}


def fetch_sse_index_list():
    params = {
        "sqlId": "DB_SZZSLB_ZSLB",
        "jsonCallBack": "jsonpCallback",
        "pageHelp.pageSize": "1000",
        "pageHelp.pageNo": "1",
        "isPagination": "true",
    }
    url = SSE_QUERY_URL + "?" + urllib.parse.urlencode(params)
    status, text = http_json(url, referer="https://www.sse.com.cn/")
    body = text.strip()
    if body.startswith("jsonpCallback"):
        body = body[body.index("(") + 1:body.rindex(")")]
    payload = json.loads(body)
    rows = payload.get("result") or []
    print(f"SSE index list: http={status} rows={len(rows)}")
    return {str(row.get("indexCode", "")).strip().upper(): row for row in rows if row.get("indexCode")}


def classify_return_type(row):
    if not row:
        return None
    if str(row.get("isNetLncomeIndex")) == "1":
        return "net_total_return"
    price = str(row.get("isPriceIndex")) == "1"
    total = str(row.get("isTotalReturnIndex")) == "1"
    if not price and total:
        return "total_return"
    if price:
        return "price_return"
    return None


def main():
    with open(UNION_FILE, encoding="utf-8") as handle:
        union = json.load(handle)
    codes = sorted({str(code).strip() for code in union if str(code).strip()})
    print(f"union codes: {len(codes)}")

    csi = fetch_csi_catalog()
    sse_indices = fetch_sse_index_list()
    with open(CNI_FILE, encoding="utf-8") as handle:
        cni_payload = json.load(handle)
    cni_rows = (cni_payload.get("data") or {}).get("rows") or []
    cni = {str(row.get("indexcode", "")).strip().upper(): row for row in cni_rows if row.get("indexcode")}
    print(f"CNI list: rows={len(cni_rows)} unique={len(cni)}")

    stats = {"provider_csi": 0, "provider_cni": 0, "provider_dual": 0,
             "provider_unresolved": 0, "currency": 0, "return_type": 0}
    result = {}
    unresolved = []
    for code in codes:
        entry = {"indexCode": code}
        upper = code.upper()
        in_csi = upper in csi
        in_cni = upper in cni
        if in_csi and in_cni:
            entry["indexProvider"] = "CSI+CNI"
            stats["provider_dual"] += 1
        elif in_csi:
            entry["indexProvider"] = "CSI"
            stats["provider_csi"] += 1
        elif in_cni:
            entry["indexProvider"] = "CNI"
            stats["provider_cni"] += 1
        else:
            entry["indexProvider"] = None
            stats["provider_unresolved"] += 1
            unresolved.append(code)

        if in_csi:
            row = csi[upper]
            if row.get("currency"):
                entry["currency"] = row["currency"]
                entry["currencyEn"] = row.get("currencyEn")
                entry["currencyEvidence"] = "csindex query-index-item"
                stats["currency"] += 1
            else:
                entry["currency"] = None
        else:
            entry["currency"] = None

        return_type = classify_return_type(sse_indices.get(upper))
        if return_type:
            entry["returnType"] = return_type
            entry["returnTypeEvidence"] = "SSE DB_SZZSLB_ZSLB isPriceIndex/isTotalReturnIndex/isNetLncomeIndex"
            stats["return_type"] += 1
        else:
            entry["returnType"] = None

        entry["methodologyVersion"] = None
        entry["methodologyVersionEvidence"] = "pending: official methodology PDF not parsed per code in this batch"
        result[code] = entry

    coverage = {
        "denominator_unique_index_codes": len(codes),
        "provider": {
            "csi": stats["provider_csi"],
            "cni": stats["provider_cni"],
            "dual": stats["provider_dual"],
            "unresolved": stats["provider_unresolved"],
            "resolved": stats["provider_csi"] + stats["provider_cni"] + stats["provider_dual"],
        },
        "currency_with_official_value": stats["currency"],
        "returnType_with_official_flags": stats["return_type"],
        "methodologyVersion_with_version": 0,
        "unresolved_codes": sorted(unresolved),
    }
    output = {
        "task": "p5-index-provider-per-code-coverage",
        "workflow": "C",
        "probed_at": "2026-12-12",
        "sources": {
            "csi_catalog": CSI_BASE + "/index-list/query-index-item",
            "sse_index_list": SSE_QUERY_URL + "?sqlId=DB_SZZSLB_ZSLB",
            "cni_list": "raw/cnindex_indexList_all_1483.json (official CNI response)",
            "union_codes": "docs/evidence/p5-exchange-metadata/raw/index_codes_union.json",
        },
        "coverage": coverage,
        "codes": result,
    }
    with open(OUT_FILE, "w", encoding="utf-8") as handle:
        json.dump(output, handle, ensure_ascii=False, indent=1)
    print(json.dumps(coverage, ensure_ascii=False, indent=1))
    print("WROTE", OUT_FILE)


if __name__ == "__main__":
    main()
