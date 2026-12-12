#!/usr/bin/env python3
"""SZSE (深交所) official ETF metadata probe.

Re-fetches, from the exchange's own hosts only:
  1. fund_etf tab1   fund.szse.cn/api/report/ShowReport/data  (ETF list, 781 rows, 拟合指数)
  2. fund_etf xlsx   fund.szse.cn/api/report/ShowReport       (same list as xlsx)
  3. detail catalogs fund_jjgm / fund_jjjz / fund_jqhq / fund_sgshdls (per-code)
  4. announcements   www.szse.cn/api/disc/info/find/tannInfo  (site-wide latest)

Writes raw/*.json and prints one summary line per endpoint.
Run:  python -I probes/probe_szse.py
"""
import json
import re
import time
import urllib.parse
import urllib.request

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
REF_ETF = "https://fund.szse.cn/marketdata/etf/"
REF_DISC = "https://www.szse.cn/disclosure/fund/etf/index.html?stock=159915"


def get(url, referer=REF_ETF, timeout=30):
    req = urllib.request.Request(url, headers={
        "User-Agent": UA, "Referer": referer, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, r.read()


def fetch_etf_list():
    rows, page = {}, 1
    while True:
        q = urllib.parse.urlencode({"SHOWTYPE": "JSON", "CATALOGID": "fund_etf",
                                    "TABKEY": "tab1", "PAGENO": page})
        st, body = get(f"https://fund.szse.cn/api/report/ShowReport/data?{q}")
        d = json.loads(body.decode("utf-8", "replace"))[0]
        data = d["data"]
        if not data:
            break
        for r in data:
            m = re.search(r">(\d{6})<", r["sys_key"])
            if m:
                rows[m.group(1)] = {
                    "name": re.sub(r"<[^>]+>", "", r["kzjcurl"]).strip(),
                    "nhzs": r["nhzs"].strip()}
        if page >= d["metadata"]["pagecount"]:
            break
        page += 1
        time.sleep(0.2)
    json.dump(rows, open("raw/szse_fund_etf_full_781.json", "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    has = sum(1 for r in rows.values() if r["nhzs"])
    cols = list(d["metadata"]["cols"].keys())
    print(f"[SZSE fund_etf] http={st} rows={len(rows)} cols={cols} "
          f"拟合指数={has}/{len(rows)} pagecount={d['metadata']['pagecount']}")
    return rows


def fetch_xlsx():
    q = urllib.parse.urlencode({"SHOWTYPE": "xlsx", "CATALOGID": "fund_etf",
                                "TABKEY": "tab1", "random": "0.123456"})
    st, body = get(f"https://fund.szse.cn/api/report/ShowReport?{q}")
    open("raw/szse_fund_etf_tab1.xlsx", "wb").write(body)
    print(f"[SZSE xlsx] http={st} size={len(body)} magic={body[:2]!r}")


def fetch_detail(catalog, code, key, extra=""):
    q = urllib.parse.urlencode({"SHOWTYPE": "JSON", "CATALOGID": catalog,
                                "TABKEY": "tab1", "loading": "first",
                                key: code}) + extra
    st, body = get(f"https://fund.szse.cn/api/report/ShowReport/data?{q}")
    open(f"raw/szse_{catalog}_{code}.json", "wb").write(body)
    d = json.loads(body.decode("utf-8", "replace"))[0]
    cols = list((d["metadata"].get("cols") or {}).keys())
    print(f"[SZSE {catalog}] http={st} code={code} cols={cols} rows={len(d['data'])}")


def fetch_tanninfo(code="159915"):
    q = urllib.parse.urlencode({"type": 3, "pageSize": 50, "pageNum": 1, "stock": code})
    req = urllib.request.Request(
        f"https://www.szse.cn/api/disc/info/find/tannInfo?{q}",
        headers={"User-Agent": UA, "Referer": REF_DISC,
                 "X-Requested-With": "XMLHttpRequest"})
    with urllib.request.urlopen(req, timeout=30) as r:
        body = r.read()
        st = r.status
    open("raw/szse_tanninfo_sample.json", "wb").write(body)
    d = json.loads(body.decode("utf-8", "replace"))
    codes = {x["secCode"] for x in d["data"]}
    print(f"[SZSE tannInfo] http={st} announceCount={d['announceCount']} "
          f"rows={len(d['data'])} distinct_secCodes={len(codes)} "
          f"filter_ignored={'159915' not in codes}")


if __name__ == "__main__":
    fetch_etf_list()
    fetch_xlsx()
    fetch_detail("fund_jjgm", "159915", "txtDm")
    fetch_detail("fund_jjjz", "159915", "txtDm")
    fetch_detail("fund_jqhq", "159915", "txtDm")
    fetch_detail("fund_sgshdls", "159915", "jjdm")
    fetch_tanninfo()
