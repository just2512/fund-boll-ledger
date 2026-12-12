#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""P5 取证脚本 A：巨潮资讯网(cninfo) 深市基金正式文件批量入口探测。

用法:
  python -I probe_cninfo.py 159915 159919 159922 [--download]
  python -I probe_cninfo.py --code-file codes.txt [--download]

流程（全部为真实网络请求，无登录）:
  1) POST https://www.cninfo.com.cn/new/information/topSearch/query
     keyWord=<基金代码> -> orgId
  2) POST https://www.cninfo.com.cn/new/hisAnnouncement/query
     column=fund, stock=<code>,<orgId>, searchkey=招募说明书 / 产品资料概要
  3) 取最新一条，拼 http://static.cninfo.com.cn/finalpage/<date>/<id>.PDF 直接下载
  4) 可选：pymupdf 抽取标的指数/业绩比较基准/复制方式段落

已知边界:
  - column=fund 仅覆盖深市基金；沪市(5/6 开头)返回 0，须走上交所接口(probe_sse.py)
  - static.cninfo.com.cn 直链无验证码、无登录，HTTP 200
"""
import json
import re
import sys
import urllib.parse
import urllib.request

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36"
HDRS = {"User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "Referer": "https://www.cninfo.com.cn/"}


def post(url, data):
    body = urllib.parse.urlencode(data).encode()
    req = urllib.request.Request(url, data=body, headers=HDRS)
    with urllib.request.urlopen(req, timeout=40) as r:
        return json.loads(r.read().decode("utf-8"))


def get_org_id(code):
    r = post("https://www.cninfo.com.cn/new/information/topSearch/query",
             {"keyWord": code, "maxNum": 10})
    for item in r:
        if item.get("code") == code:
            return item.get("orgId"), item.get("zwjc")
    return None, None


def query_announcements(code, org_id, keyword):
    d = post("https://www.cninfo.com.cn/new/hisAnnouncement/query",
             {"pageNum": 1, "pageSize": 30, "column": "fund", "tabName": "fulltext",
              "stock": f"{code},{org_id}", "searchkey": keyword, "seDate": "",
              "sortName": "", "sortType": "", "isHLtitle": "true"})
    return d.get("totalRecordNum", 0), (d.get("announcements") or [])


def pdf_url(adjunct):
    return "http://static.cninfo.com.cn/" + adjunct


def download(url, path):
    # 注意: 该静态站对 python-urllib 请求返回 204(空)，curl 返回 200。
    # 实测可靠做法 = curl 子进程；无 curl 时回退 urllib。
    import shutil
    import subprocess
    if shutil.which("curl"):
        subprocess.run(["curl", "-s", "-m", "90", "-A", UA, "-o", path, url], check=True)
        with open(path, "rb") as f:
            data = f.read()
        return 200, len(data), data[:4] == b"%PDF"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=90) as r:
        data = r.read()
        code = r.status
    with open(path, "wb") as f:
        f.write(data)
    return code, len(data), data[:4] == b"%PDF"


PROBE_KWS = [
    "标的指数为", "标的指数：指", "标的指数", "业绩比较基准",
    "完全复制", "抽样复制", "优化抽样复制", "复制法", "汇率", "币种",
]


def extract_hits(pdf_path):
    """返回 [(page, keyword, 摘录)]"""
    try:
        import fitz
    except ImportError:
        return [("N/A", "pymupdf", "未安装 pymupdf，跳过文本抽取")]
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
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    do_dl = "--download" in sys.argv
    if "--code-file" in sys.argv and args:
        args = [l.strip() for l in open(args[0], encoding="utf-8") if l.strip()]
    if not args:
        print(__doc__)
        return 1
    for code in args:
        print("=" * 60)
        print(f"[{code}] topSearch ...")
        org_id, name = get_org_id(code)
        print(f"  orgId={org_id} name={name}")
        if not org_id:
            print("  FAIL: cninfo 无此代码（沪市代码不在 column=fund 覆盖范围）")
            continue
        for kw in ("招募说明书", "产品资料概要"):
            total, rows = query_announcements(code, org_id, kw)
            print(f"  searchkey={kw} total={total}")
            if rows:
                r0 = rows[0]
                url = pdf_url(r0["adjunctUrl"])
                print(f"    latest: {r0['announcementTitle'][:52]} | {url}")
                if do_dl:
                    path = f"{code}_{'pros' if '招募' in kw else 'sum'}.pdf"
                    st, size, is_pdf = download(url, path)
                    print(f"    HTTP={st} bytes={size} is_pdf={is_pdf} -> {path}")
                    if is_pdf:
                        for p, k, seg in extract_hits(path)[:8]:
                            print(f"      p{p} [{k}] {seg[:150]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
