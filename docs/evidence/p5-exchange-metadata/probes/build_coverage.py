#!/usr/bin/env python3
"""Build coverage.json from the raw evidence files.

Inputs (all produced by probe_sse.py / probe_szse.py / probe_index_provider.py):
  raw/sse_fund_list_full_941.json
  raw/szse_fund_etf_full_781.json
  raw/sse_indexlist.json
  raw/index_provider_resolution.json
  raw/csi_case_fixed.json

Output: coverage.json (repo root of this evidence dir)

Rules:
  * indexCode comes only from the exchange list endpoints.
  * indexProvider is attributed only on positive evidence from the index
    publisher's own site (CSI methodology PDF / CNI methodology PDF), never
    from code prefixes or names.
  * A field the exchange does not publish is reported MISSING with a reason.
Run: python -I probes/build_coverage.py
"""
import json
import re
from collections import Counter

OUT = "coverage.json"


def load(path):
    return json.load(open(path, encoding="utf-8"))


def load_jsonp(path):
    """Tolerate raw JSONP bodies left by older probe runs."""
    s = open(path, encoding="utf-8").read().lstrip()
    if s.startswith("jsonp") or s.startswith("("):
        s = s[s.index("(") + 1:s.rindex(")")]
    return json.loads(s)


def main():
    sse = load("raw/sse_fund_list_full_941.json")
    szse = load("raw/szse_fund_etf_full_781.json")
    zslb_rows = load_jsonp("raw/sse_indexlist.json")["result"]
    zslb = {r["indexCode"]: r for r in zslb_rows}
    prov = load("raw/index_provider_resolution.json")
    casefix = load("raw/csi_case_fixed.json")

    # SSE pool
    sse_codes = {c: (r.get("INDEX_CODE") or "").strip() for c, r in sse.items()}
    sse_with = {c: v for c, v in sse_codes.items() if v}
    sse_blank = sorted(c for c, v in sse_codes.items() if not v)

    # SZSE pool
    szse_codes = {}
    for c, r in szse.items():
        v = r["nhzs"].strip()
        szse_codes[c] = v.split()[0] if v else ""
    szse_with = {c: v for c, v in szse_codes.items() if v}
    szse_blank = sorted(c for c, v in szse_codes.items() if not v)
    szse_malformed = sorted({v for v in szse_codes.values()
                             if v and not re.fullmatch(r"[A-Za-z0-9]{1,15}", v)})

    def provider_of(code):
        code2 = casefix.get(code, code)
        p = prov.get(code2, {}).get("provider", ["UNRESOLVED"])
        if p == ["CSI", "CNI"]:
            return "CSI+CNI"
        return p[0]

    def dist(codes):
        c = Counter(provider_of(v) for v in codes.values())
        return dict(c)

    sse_dist = dist(sse_with)
    szse_dist = dist(szse_with)
    sse_dist["NO_INDEX_CODE"] = len(sse_blank)
    szse_dist["NO_INDEX_CODE"] = len(szse_blank)

    # SSE-published index list gives structured return-type variants.
    sse_idx_in_zslb = {c: v for c, v in sse_codes.items() if v in zslb}
    zslb_cons = [r for r in zslb_rows if r.get("isTotalReturnIndex") is not None]
    tr_variants = sum(1 for r in zslb_rows if r.get("tIndexCode"))
    nr_variants = sum(1 for r in zslb_rows if r.get("nIndexCode"))

    # ETF_TYPE (exchange classification, not a P5 benchmark field)
    etfgm = load("raw/sse_etfgm_full_941.json")
    etf_type = dict(Counter(r["ETF_TYPE"] for r in etfgm.values()))
    active = sum(1 for r in sse.values() if r.get("etfApType") == "1")

    # distinct index codes
    union = sorted(set(sse_with.values()) | set(szse_with.values()))
    prov_dist = dict(Counter(provider_of(c) for c in union))

    coverage = {
        "probed_at": "2026-12-12",
        "sources": {
            "SSE_FUND_LIST": {
                "url": "https://query.sse.com.cn/commonSoaQuery.do?sqlId=FUND_LIST&fundType=00&subClass=01,02,03,04,06,08,09,31,32,33,34,35,36,37,38",
                "http": 200, "rows": len(sse),
                "fields": sorted(next(iter(sse.values())).keys()),
                "pagination": "one call with pageHelp.pageSize=100 returns all 941 rows (pageCount=1; pageNo ignored)",
            },
            "SSE_ETFGM": {
                "url": "https://query.sse.com.cn/commonQuery.do?sqlId=COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L",
                "http": 200, "rows": len(etfgm),
                "fields": sorted(next(iter(etfgm.values())).keys()),
                "etf_type_dist": etf_type,
            },
            "SSE_ZSLB": {
                "url": "https://query.sse.com.cn/commonSoaQuery.do?sqlId=DB_SZZSLB_ZSLB",
                "http": 200, "indexes": len(zslb_rows),
                "methodology_name": sum(1 for r in zslb_rows if r.get("methodologyName")),
                "total_return_variant_codes": tr_variants,
                "net_return_variant_codes": nr_variants,
                "note": "covers SSE-published (上证系) indexes only; CSI/CNI indexes are absent",
            },
            "SZSE_fund_etf": {
                "url": "https://fund.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=fund_etf&TABKEY=tab1&PAGENO=N",
                "http": 200, "rows": len(szse), "pages": 79, "page_size": 10,
                "cols": ["sys_key", "kzjcurl", "nhzs", "dqgm", "glrmc",
                         "cxjqhq", "zxjjjz", "dlqs"],
                "note": "this is the catalog the rendered ETF list uses; 1000_lf has no 拟合指数",
            },
            "SZSE_xlsx": {
                "url": "https://fund.szse.cn/api/report/ShowReport?SHOWTYPE=xlsx&CATALOGID=fund_etf&TABKEY=tab1",
                "http": 200, "rows": 782,
                "cols": ["证券代码", "证券简称", "拟合指数", "当前规模(份)", "基金管理人"],
            },
        },
        "pools": {
            "SSE": {
                "etfs": len(sse),
                "indexCode": f"{len(sse_with)}/{len(sse)}",
                "indexCode_pct": round(100 * len(sse_with) / len(sse), 1),
                "indexName": f"{len(sse_with)}/{len(sse)}",
                "indexProvider": sse_dist,
                "returnType_structured": {
                    "covered": len(sse_idx_in_zslb),
                    "of": len(sse),
                    "source": "SSE ZSLB isPriceIndex/isTotalReturnIndex/isNetLncomeIndex + tIndexCode/nIndexCode",
                },
                "strategyType_active_flag": {
                    "etfApType=1(主动)": active,
                    "etfApType=0(被动)": len(sse) - active,
                    "note": "active/passive only, not strategy (红利/低波/成长等)",
                },
                "blank_index_code": sse_blank,
            },
            "SZSE": {
                "etfs": len(szse),
                "indexCode": f"{len(szse_with)}/{len(szse)}",
                "indexCode_pct": round(100 * len(szse_with) / len(szse), 1),
                "indexName": f"{len(szse_with)}/{len(szse)} (nhzs includes name)",
                "indexProvider": szse_dist,
                "returnType_structured": {"covered": 0, "of": len(szse),
                                          "source": "SZSE exposes no return-type field"},
                "blank_index_code": szse_blank,
                "malformed_index_code": szse_malformed,
            },
        },
        "index_codes": {
            "distinct_union": len(union),
            "provider_resolution": prov_dist,
            "unresolved_sample": [c for c in union if provider_of(c) == "UNRESOLVED"][:40],
            "method": "positive hit on publisher-owned methodology PDF (CSI: oss-ch.csindex.com.cn; CNI: cnindex.com.cn/docs), plus CNI search API for CNI names",
        },
        "p5_fields": {
            "indexProvider": {
                "status": "PARTIAL",
                "exchange_sources": "MISSING as a field; attribution only via publisher-site evidence",
                "coverage_sse": sse_dist,
                "coverage_szse": szse_dist,
                "caveats": "unresolved covers HSI/overseas/MSCI/S&P codes (e.g. HSTECH, HSCEI, N225, SPX, FSSAULM) and a few bond/custom codes",
            },
            "indexCode": {"status": "AVAILABLE",
                          "SSE": f"{len(sse_with)}/{len(sse)}",
                          "SZSE": f"{len(szse_with)}/{len(szse)}"},
            "indexMethodologyVersion": {
                "status": "MISSING",
                "reason": "no exchange API exposes a methodology version; SSE methodologyName/CSI/CNI links are unversioned PDF paths; version only exists inside the PDF text",
            },
            "returnType": {
                "status": "PARTIAL",
                "sse": f"ZSLB flags+variant codes cover {len(sse_idx_in_zslb)}/{len(sse)} SSE ETFs",
                "szse": "MISSING",
            },
            "currency": {
                "status": "MISSING",
                "reason": "no currency field in any exchange list/detail API; CSIndex detail HTML shows 指数币种 per page but is not a batch field; ETF trading currency must not be used as index currency",
            },
            "fxHedged": {"status": "MISSING",
                         "reason": "not exposed by SSE or SZSE in any probed endpoint"},
            "strategyType": {
                "status": "MISSING",
                "partial": "SSE etfApType distinguishes active(9)/passive(932) only; no 红利/低波/成长 strategy field; SZSE none",
            },
            "replicationMethod": {"status": "MISSING",
                                  "reason": "not exposed by SSE or SZSE in any probed endpoint"},
        },
        "failed_probes": [
            {"endpoint": "query.sse.com.cn/commonSoaQuery.do (ETFZL sqlIds)",
             "result": '{"success":"false","errorMsg":"SOA service is null！"}',
             "note": "these sqlIds are served by commonQuery.do, not commonSoaQuery.do"},
            {"endpoint": "query.sse.com.cn/commonQuery.do?sqlId=FUND_LIST",
             "result": "total=0", "note": "FUND_LIST is served by commonSoaQuery.do"},
            {"endpoint": "query.sse.com.cn/commonSoaQuery.do without Referer",
             "result": '{"success":"false","errorMsg":"null"}', "note": "Referer required"},
            {"endpoint": "www.szse.cn/api/disc/announcement/searchQuery",
             "result": "HTTP 500", "note": "POST body shape not reproducible from minified JS; per-stock bulletin search unresolved"},
            {"endpoint": "fund.szse.cn 1000_lf (ETF filter)",
             "result": "8 fields, no index fields", "note": "use CATALOGID=fund_etf instead"},
            {"endpoint": "www.csindex.com.cn index-list/query-index-item & index-fuzzy-search",
             "result": "HTTP 200 body code=500", "note": "batch list API rejects probe payload; per-code index-feature works"},
        ],
        "documents": {
            "SSE_ETFGG": "https://query.sse.com.cn/commonQuery.do?sqlId=COMMON_SSE_PL_JJXX_ETFGG_L&SECURITY_CODE=<code>&BEGIN_DATE=2000-01-01&END_DATE=2026-12-12",
            "SSE_prospectus_pdf_sample": "https://www.sse.com.cn/disclosure/fund/announcement/c/new/2026-08-13/510300_20260813_FPSL.pdf (HTTP 200)",
            "SSE_index_methodology_sample": "https://www.sse.com.cn/market/sseindex/indexlist/indexdetails/indexmethods/c1/000001_000001hbook_CN.pdf (HTTP 200)",
            "CSI_index_methodology_pattern": "https://oss-ch.csindex.com.cn/static/html/csindex/public/uploads/indices/detail/files/zh_CN/<code>_Index_Methodology_cn.pdf",
            "CNI_index_methodology_pattern": "https://www.cnindex.com.cn/docs/gz_<code>.pdf",
            "SZSE_announcement_pdf": "https://disc.szse.cn + attachPath (e.g. /disc/disk03/finalpage/2026-12-12/<uuid>.PDF, HTTP 200)",
            "SZSE_per_stock_bulletin": "UNRESOLVED (tannInfo ignores filters; searchQuery 500)",
        },
    }
    json.dump(coverage, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print("wrote", OUT)
    print("SSE indexCode", coverage["pools"]["SSE"]["indexCode"],
          "| provider", sse_dist)
    print("SZSE indexCode", coverage["pools"]["SZSE"]["indexCode"],
          "| provider", szse_dist)
    print("union codes", len(union), "| provider", prov_dist)
    print("SSE ETFs mapped into ZSLB (returnType structured):", len(sse_idx_in_zslb))


if __name__ == "__main__":
    main()
