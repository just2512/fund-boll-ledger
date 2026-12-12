#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""P5 取证脚本 B：上交所(SSE) 基金正式文件批量入口探测。

用法:
  python -I probe_sse.py 510300 512000 588000 [--download]

真实链路:
  1) GET https://query.sse.com.cn/commonQuery.do
     sqlId=COMMON_PL_JJXX_JJGG_NEW_L&SECURITY_CODE=<代码>&type=inParams
     -> 该基金全部公告(含招募说明书/产品资料概要官方 PDF 相对 URL)
     参数取自上交所页面 JS: /xhtml/home/2021public/querySearch/search_fundInformation_2021.js
  2) PDF: https://www.sse.com.cn/disclosure/fund/announcement/c/new/<date>/<code>_<date>_<hash>.pdf
  3) 注意: 直链受 acw_sc__v2 JS 挑战保护(返回 <script>arg1=... 的 HTML)。
     本脚本内置求解: posList 重排 + 与固定 mask 逐字节 XOR，得到 cookie 后重试即得 PDF。
     算法来自挑战页内联 JS 本体（非猜测）。

已知边界:
  - 公告列表接口无验证码，直接 JSON 返回；仅 PDF 直链有 WAF。
  - 覆盖沪市全部基金（含 ETF/QDII/债券/黄金）。
"""
import gzip
import json
import re
import sys
import urllib.parse
import urllib.request

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36"
QUERY = ("https://query.sse.com.cn/commonQuery.do?isPagination=true"
         "&pageHelp.pageSize=50&pageHelp.pageNo=1"
         "&type=inParams&sqlId=COMMON_PL_JJXX_JJGG_NEW_L"
         "&TITLE=&SECURITY_CODE={code}&BULLETIN_TYPE=&START_DATE=&END_DATE=&DATE_DESC=1")

POS_LIST = [0xf, 0x23, 0x1d, 0x18, 0x21, 0x10, 0x1, 0x26, 0xa, 0x9, 0x13, 0x1f,
            0x28, 0x1b, 0x16, 0x17, 0x19, 0xd, 0x6, 0xb, 0x27, 0x12, 0x14, 0x8,
            0xe, 0x15, 0x20, 0x1a, 0x2, 0x1e, 0x7, 0x4, 0x11, 0x5, 0x3, 0x1c,
            0x22, 0x25, 0xc, 0x24]
MASK = "3000176000856006061501533003690027800375"


def solve_acw(arg1):
    out = [None] * len(arg1)
    for i, ch in enumerate(arg1):
        for j, p in enumerate(POS_LIST):
            if p == i + 1:
                out[j] = ch
    s = "".join(c for c in out if c)
    res = ""
    for i in range(0, min(len(s), len(MASK)), 2):
        x = format(int(s[i:i + 2], 16) ^ int(MASK[i:i + 2], 16), "02x")
        res += ("0" + x if len(x) == 1 else x)
    return res


def fetch(url, referer="https://www.sse.com.cn/disclosure/fund/announcement/"):
    def _open(cookie=None):
        h = {"User-Agent": UA, "Referer": referer, "Accept-Encoding": "gzip"}
        if cookie:
            h["Cookie"] = f"acw_sc__v2={cookie}"
        req = urllib.request.Request(url, headers=h)
        r = urllib.request.urlopen(req, timeout=90)
        d = r.read()
        if r.headers.get("Content-Encoding") == "gzip":
            d = gzip.decompress(d)
        return r.status, d

    st, data = _open()
    m = re.search(rb"arg1='([0-9A-F]+)'", data)
    if m:
        st, data = _open(solve_acw(m.group(1).decode()))
    return st, data


def list_bulletins(code):
    url = QUERY.format(code=code)
    req = urllib.request.Request(url, headers={"User-Agent": UA,
                                               "Referer": "https://www.sse.com.cn/"})
    with urllib.request.urlopen(req, timeout=40) as r:
        d = json.loads(r.read().decode("utf-8"))
    return d["pageHelp"]["total"], d["pageHelp"]["data"] or []


PROBE_KWS = ["标的指数为", "标的指数", "业绩比较基准", "完全复制", "抽样复制",
             "复制法", "汇率", "币种", "价格指数", "净价指数", "总收益"]


def extract_hits(pdf_path):
    try:
        import fitz
    except ImportError:
        return []
    doc = fitz.open(pdf_path)
    hits, seen = [], set()
    for i in range(len(doc)):
        flat = doc[i].get_text().replace("\n", "")
        for kw in PROBE_KWS:
            if kw in flat and kw not in seen:
                seen.add(kw)
                idx = flat.find(kw)
                hits.append((i + 1, kw, flat[max(0, idx - 60):idx + 260]))
    return hits


def main():
    codes = [a for a in sys.argv[1:] if not a.startswith("--")]
    do_dl = "--download" in sys.argv
    if not codes:
        print(__doc__)
        return 1
    for code in codes:
        print("=" * 60)
        total, rows = list_bulletins(code)
        pro = [r for r in rows if ("招募" in r.get("TITLE", "") or "概要" in r.get("TITLE", ""))]
        print(f"[{code}] total={total} prospectus-like={len(pro)}")
        for r in pro[:1]:
            print(f"  {r['SSEDATE']} {r['TITLE'][:50]} | {r['URL']}")
        if not pro:
            continue
        r0 = pro[0]
        url = "https://www.sse.com.cn" + r0["URL"]
        print(f"  PDF: {url}")
        if do_dl:
            st, data = fetch(url)
            ok = data[:4] == b"%PDF"
            print(f"  HTTP={st} bytes={len(data)} is_pdf={ok}")
            if ok:
                path = f"{code}_sse_pros.pdf"
                open(path, "wb").write(data)
                for p, k, seg in extract_hits(path)[:8]:
                    print(f"    p{p} [{k}] {seg[:150]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
