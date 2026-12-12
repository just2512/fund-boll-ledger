#!/usr/bin/env python3
"""P5 工作流 B 增量：1719 只官方 ETF 池的正式文件“可用性”全覆盖核验。

只查询公告列表（不下载 PDF、不解析正文），目的回答：
  - 每只 ETF 是否存在可检索的「招募说明书」与「产品资料概要」公告；
  - 最新一条的标题、日期、官方 PDF 链接。

来源：
  - 沪市：上交所 query.sse.com.cn commonQuery.do，TITLE=招募说明书 / 产品资料概要
  - 深市：巨潮资讯网 topSearch -> hisAnnouncement(column=fund, searchkey=...)

输出 full_pool_availability.json；每 25 只增量落盘，避免中断丢全部进度。
字段级提取（strategyType / replicationMethod 等）仍以样本 PDF 为准，本脚本不声称全池字段通过。
"""

import json
import os
import sys
import time
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
EVIDENCE = os.path.dirname(HERE)
WORKSPACE = os.path.abspath(os.path.join(EVIDENCE, "..", "..", ".."))
POOL_FILE = "D:/fund-boll-ledger/docs/acceptance-etf-pool-2f449e6.raw.json"
OUT_FILE = os.path.join(EVIDENCE, "full_pool_availability.json")
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36"
HDRS = {"User-Agent": UA, "Referer": "https://www.cninfo.com.cn/"}

SSE_QUERY = ("https://query.sse.com.cn/commonQuery.do?isPagination=true"
             "&pageHelp.pageSize=50&pageHelp.pageNo=1"
             "&type=inParams&sqlId=COMMON_PL_JJXX_JJGG_NEW_L"
             "&TITLE={title}&SECURITY_CODE={code}&BULLETIN_TYPE=&START_DATE=&END_DATE=&DATE_DESC=1")


def post(url, data):
    body = urllib.parse.urlencode(data).encode()
    request = urllib.request.Request(url, data=body, headers=HDRS)
    with urllib.request.urlopen(request, timeout=40) as response:
        return json.loads(response.read().decode("utf-8"))


def get_org_id(code):
    payload = post("https://www.cninfo.com.cn/new/information/topSearch/query",
                   {"keyWord": code, "maxNum": 10})
    for item in payload:
        if item.get("code") == code:
            return item.get("orgId")
    return None


def query_cninfo(code, org_id, keyword):
    payload = post("https://www.cninfo.com.cn/new/hisAnnouncement/query",
                   {"pageNum": 1, "pageSize": 30, "column": "fund", "tabName": "fulltext",
                    "stock": f"{code},{org_id}", "searchkey": keyword, "seDate": "",
                    "sortName": "", "sortType": "", "isHLtitle": "true"})
    total = payload.get("totalRecordNum", 0)
    items = payload.get("announcements") or []
    latest = items[0] if items else None
    return total, latest


def query_sse(code, title):
    request = urllib.request.Request(SSE_QUERY.format(code=code, title=urllib.parse.quote(title)),
                                     headers={"User-Agent": UA, "Referer": "https://www.sse.com.cn/"})
    with urllib.request.urlopen(request, timeout=40) as response:
        payload = json.loads(response.read().decode("utf-8"))
    page_help = payload.get("pageHelp") or {}
    total = page_help.get("total", 0)
    items = page_help.get("data") or []
    latest = items[0] if items else None
    return total, latest


def cninfo_latest(latest):
    if not latest:
        return None
    return {
        "title": latest.get("announcementTitle"),
        "date": latest.get("announcementTime"),
        "url": "http://static.cninfo.com.cn/" + str(latest.get("adjunctUrl") or ""),
    }


def sse_latest(latest):
    if not latest:
        return None
    return {
        "title": latest.get("TITLE"),
        "date": latest.get("SSEDATE"),
        "url": "https://www.sse.com.cn" + str(latest.get("URL") or ""),
    }


def main():
    with open(POOL_FILE, encoding="utf-8") as handle:
        raw = json.load(handle)
    rows = json.loads(raw["resultJson"])["rows"]
    print(f"pool rows: {len(rows)}")
    result = {}
    if os.path.exists(OUT_FILE):
        with open(OUT_FILE, encoding="utf-8") as handle:
            result = json.load(handle).get("codes", {})
        print(f"resume from {len(result)} codes")

    processed = 0
    for row in rows:
        code = row["code"]
        if code in result:
            continue
        exchange = row.get("exchange")
        entry = {"exchange": exchange, "prospectus": None, "summary": None, "errors": []}
        try:
            if exchange == "SH":
                total, latest = query_sse(code, "招募说明书")
                entry["prospectus"] = {"total": total, "latest": sse_latest(latest)}
                time.sleep(0.08)
                total, latest = query_sse(code, "产品资料概要")
                entry["summary"] = {"total": total, "latest": sse_latest(latest)}
                time.sleep(0.08)
            else:
                org_id = get_org_id(code)
                entry["orgId"] = org_id
                time.sleep(0.08)
                if org_id:
                    total, latest = query_cninfo(code, org_id, "招募说明书")
                    entry["prospectus"] = {"total": total, "latest": cninfo_latest(latest)}
                    time.sleep(0.08)
                    total, latest = query_cninfo(code, org_id, "产品资料概要")
                    entry["summary"] = {"total": total, "latest": cninfo_latest(latest)}
                else:
                    entry["errors"].append("orgId not found")
        except Exception as error:  # network or parse failure on one code must not stop the sweep
            entry["errors"].append(f"{type(error).__name__}: {error}"[:200])
        result[code] = entry
        processed += 1
        if processed % 25 == 0:
            write_output(result, rows)
            print(f"processed {processed} codes (total {len(result)})")

    write_output(result, rows)
    print("WROTE", OUT_FILE)


def write_output(result, rows):
    def has(entry, key):
        return bool(entry.get(key) and entry[key].get("latest"))

    summary = {
        "pool_rows": len(rows),
        "checked": len(result),
        "with_prospectus": sum(1 for e in result.values() if has(e, "prospectus")),
        "with_summary": sum(1 for e in result.values() if has(e, "summary")),
        "with_both": sum(1 for e in result.values() if has(e, "prospectus") and has(e, "summary")),
        "without_either": sum(1 for e in result.values() if not has(e, "prospectus") and not has(e, "summary")),
        "with_errors": sum(1 for e in result.values() if e.get("errors")),
        "by_exchange": {},
    }
    for entry in result.values():
        stats = summary["by_exchange"].setdefault(entry.get("exchange"), {"checked": 0, "with_both": 0})
        stats["checked"] += 1
        if has(entry, "prospectus") and has(entry, "summary"):
            stats["with_both"] += 1
    with open(OUT_FILE, "w", encoding="utf-8") as handle:
        json.dump({"task": "p5-fund-documents-full-pool-availability",
                   "workflow": "B", "probed_at": "2026-12-13",
                   "sources": {
                       "sse": SSE_QUERY,
                       "cninfo": "https://www.cninfo.com.cn/new/hisAnnouncement/query (column=fund)",
                   },
                   "note": "availability only; field extraction remains sample-based",
                   "summary": summary, "codes": result},
                  handle, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
