#!/usr/bin/env python3
"""Resolve index provider (CSI vs CNI) for every distinct index code found in
the SSE / SZSE official ETF pools.

Evidence-only probe. Input : raw/index_codes_union.json
Output: raw/index_provider_resolution.json + printed summary.

Method (both are official provider sites):
  CSI (中证指数, csindex.com.cn): GET /csindex-home/indexInfo/index-feature/<code>
      -> JSON {"code":"200","success":true} means the code exists at CSI.
  CNI (国证指数, cnindex.com.cn): HEAD /docs/gz_<code>.pdf
      -> 200 means CNI publishes a methodology PDF for the code.

A code can only be attributed to a provider when that provider *positively*
answers; no name/prefix guessing is used.
"""
import json
import sys
import urllib.request
import urllib.error
import concurrent.futures

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
CSI_URL = "https://www.csindex.com.cn/csindex-home/indexInfo/index-feature/{code}"
CNI_URL = "https://www.cnindex.com.cn/docs/gz_{code}.pdf"


def fetch(url, timeout=12, referer="https://www.csindex.com.cn/"):
    req = urllib.request.Request(url, headers={
        "User-Agent": UA, "Referer": referer, "Accept": "*/*"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read(4096)
            return r.status, body
    except urllib.error.HTTPError as e:
        return e.code, b""
    except Exception as e:  # noqa: BLE001 - classify as network error
        return -1, str(e).encode()


def probe_csi(code):
    """A hit requires data.indexCode to echo back non-null (the endpoint
    returns code=200 success=true with all-null data for unknown codes)."""
    st, body = fetch(CSI_URL.format(code=code))
    if st != 200:
        return False
    try:
        j = json.loads(body.decode("utf-8", "replace"))
    except Exception:  # noqa: BLE001
        return False
    data = j.get("data") or {}
    return bool(data.get("indexCode"))


def probe_cni(code):
    st, _ = fetch(CNI_URL.format(code=code), referer="https://www.cnindex.com.cn/")
    return st == 200


def main():
    codes = json.load(open(sys.argv[1], encoding="utf-8"))
    out = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        csi_fut = {ex.submit(probe_csi, c): c for c in codes}
        cni_fut = {ex.submit(probe_cni, c): c for c in codes}
        csi = {c: f.result() for f, c in csi_fut.items()}
        cni = {c: f.result() for f, c in cni_fut.items()}
    for c in codes:
        prov = []
        if csi[c]:
            prov.append("CSI")
        if cni[c]:
            prov.append("CNI")
        out[c] = {"csi": csi[c], "cni": cni[c], "provider": prov or ["UNRESOLVED"]}
    json.dump(out, open(sys.argv[2], "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    from collections import Counter
    cnt = Counter(tuple(v["provider"]) for v in out.values())
    print("codes:", len(codes))
    for k, v in cnt.most_common():
        print(" ", "+".join(k), v)


if __name__ == "__main__":
    main()
