#!/usr/bin/env python3
"""SSE (上交所) official ETF metadata probe.

Re-fetches, from the exchange's own hosts only:
  1. FUND_LIST         query.sse.com.cn/commonSoaQuery.do  (ETF master list, 941 rows)
  2. ETFGM             query.sse.com.cn/commonQuery.do      (ETF 规模列表, 941 rows, ETF_TYPE)
  3. ZSLB              query.sse.com.cn/commonSoaQuery.do   (SSE-published index list, 560 rows)
  4. ETF detail JBXX   query.sse.com.cn/commonQuery.do      (申购赎回清单基本信息)
  5. ETF announcements query.sse.com.cn/commonQuery.do      (per-code bulletin list)

Writes raw/*.json and prints one summary line per endpoint.
Run:  python -I probes/probe_sse.py
"""
import json
import sys
import time
import urllib.parse
import urllib.request

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
REF = "https://www.sse.com.cn/assortment/fund/etf/list/"
SOA = "https://query.sse.com.cn/commonSoaQuery.do"
QRY = "https://query.sse.com.cn/commonQuery.do"


def get(url, referer=REF, timeout=30):
    req = urllib.request.Request(url, headers={
        "User-Agent": UA, "Referer": referer, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, r.read()


def jsonp(body):
    s = body.decode("utf-8", "replace")
    return json.loads(s[s.index("(") + 1:s.rindex(")")])


def fetch_fund_list():
    sub = "01,02,03,04,06,08,09,31,32,33,34,35,36,37,38"
    rows, page = {}, 1
    while True:
        q = urllib.parse.urlencode({
            "sqlId": "FUND_LIST", "fundType": "00", "subClass": sub,
            "jsonCallBack": "jsonpCB", "pageHelp.pageSize": 100,
            "pageHelp.pageNo": page, "pageHelp.beginPage": page,
            "pageHelp.cacheSize": 1, "pageHelp.endPage": page}, safe=",")
        st, body = get(SOA + "?" + q)
        ph = jsonp(body)["pageHelp"]
        data = ph["data"]
        if not data:
            break
        for r in data:
            rows[r["fundCode"]] = r
        # NOTE: with pageSize=100 the endpoint returns all 941 rows and
        # pageCount=1, i.e. it ignores pageNo. Terminate on pageCount, not on
        # an empty page (an empty page never arrives).
        if page >= (ph["pageCount"] or 1) or len(rows) >= (ph["total"] or 0):
            break
        page += 1
        time.sleep(0.25)
    json.dump(rows, open("raw/sse_fund_list_full_941.json", "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    fields = sorted(next(iter(rows.values())).keys())
    has_idx = sum(1 for r in rows.values() if (r.get("INDEX_CODE") or "").strip())
    print(f"[SSE FUND_LIST] http={st} rows={len(rows)} fields={fields} "
          f"INDEX_CODE={has_idx}/{len(rows)}")
    return rows


def fetch_etfgm():
    rows, page = {}, 1
    while True:
        q = urllib.parse.urlencode({
            "sqlId": "COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L",
            "isPagination": "true", "pageHelp.pageSize": 25,
            "pageHelp.pageNo": page, "pageHelp.beginPage": page,
            "pageHelp.cacheSize": 1, "pageHelp.endPage": page,
            "STAT_DATE": "", "jsonCallBack": "jsonpCB"})
        st, body = get(QRY + "?" + q)
        d = jsonp(body)["pageHelp"]
        if not d["data"]:
            break
        for r in d["data"]:
            rows[r["SEC_CODE"]] = r
        if page >= d["pageCount"]:
            break
        page += 1
        time.sleep(0.25)
    json.dump(rows, open("raw/sse_etfgm_full_941.json", "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    from collections import Counter
    print(f"[SSE ETFGM] http={st} rows={len(rows)} "
          f"fields={sorted(next(iter(rows.values())).keys())} "
          f"ETF_TYPE={dict(Counter(r['ETF_TYPE'] for r in rows.values()))}")
    return rows


def fetch_index_list():
    q = urllib.parse.urlencode({"sqlId": "DB_SZZSLB_ZSLB", "isPagination": "false",
                                "jsonCallBack": "jsonpCB"})
    st, body = get(SOA + "?" + q, referer="https://www.sse.com.cn/market/sseindex/overview/")
    j = jsonp(body)
    json.dump(j, open("raw/sse_indexlist.json", "w", encoding="utf-8"),
              ensure_ascii=False)
    res = j["result"]
    d = {r["indexCode"]: r for r in res}
    json.dump([{k: r.get(k) for k in
                ("indexCode", "indexName", "methodologyName", "isPriceIndex",
                 "isTotalReturnIndex", "isNetLncomeIndex", "tIndexCode", "nIndexCode")}
               for r in res],
              open("raw/sse_indexlist_condensed.json", "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    print(f"[SSE ZSLB] http={st} indexes={len(d)} "
          f"methodologyName={sum(1 for r in res if r.get('methodologyName'))} "
          f"fields={sorted(res[0].keys())}")
    return d


def fetch_jbxx(code="510300"):
    q = urllib.parse.urlencode({
        "sqlId": "COMMON_SSE_CP_JJLB_ETFJJGK_GGSGSHQD_JBXX_C",
        "isPagination": "false", "FUNDID2": code, "jsonCallBack": "jsonpCB"})
    st, body = get(QRY + "?" + q,
                   referer="https://www.sse.com.cn/assortment/fund/etf/list/etftradequa/index.shtml?FUNDID=" + code)
    open(f"raw/sse_etf_jbxx_{code}.json", "wb").write(body)
    r = jsonp(body)["result"][0]
    print(f"[SSE JBXX] http={st} code={code} fields={len(r)} "
          f"benchmark_fields={[k for k in r if 'INDEX' in k or 'CURRENCY' in k]}")


def fetch_announcements(code="510300"):
    q = urllib.parse.urlencode({
        "sqlId": "COMMON_SSE_PL_JJXX_ETFGG_L", "isPagination": "true",
        "pageHelp.pageSize": 100, "pageHelp.pageNo": 1, "pageHelp.beginPage": 1,
        "pageHelp.cacheSize": 1, "pageHelp.endPage": 1,
        "SECURITY_CODE": code, "BEGIN_DATE": "2000-01-01",
        "END_DATE": "2026-12-12", "DATE_DESC": "1", "jsonCallBack": "jsonpCB"})
    st, body = get(QRY + "?" + q,
                   referer="https://www.sse.com.cn/disclosure/fund/announcement/")
    j = jsonp(body)
    json.dump(j, open(f"raw/sse_etf_announcements_{code}_sample.json", "w",
                      encoding="utf-8"), ensure_ascii=False)
    d = j["pageHelp"]
    zmsm = [r for r in d["data"] if "招募说明" in r["TITLE"]]
    print(f"[SSE ETFGG] http={st} code={code} total={d['total']} "
          f"prospectus_on_page1={len(zmsm)} "
          f"latest={zmsm[0]['SSEDATE'] if zmsm else '-'}")


if __name__ == "__main__":
    fetch_fund_list()
    fetch_etfgm()
    fetch_index_list()
    fetch_jbxx()
    fetch_announcements()
