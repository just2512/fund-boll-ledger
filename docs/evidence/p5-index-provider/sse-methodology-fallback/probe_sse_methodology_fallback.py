#!/usr/bin/env python3
"""P5 evidence probe: official SSE methodology-PDF fallback.

One bulk DB_SZZSLB_ZSLB request, then only official SSE PDFs for codes already
CSI-attributed and still missing methodologyVersion. Stop on HTTP 403/429.
All temporary PDFs are deleted.
"""
import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from urllib.parse import urljoin, urlparse

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
EVIDENCE = os.path.dirname(HERE)
WORKSPACE = os.path.abspath(os.path.join(EVIDENCE, "..", "..", ".."))
INPUT = os.path.join(WORKSPACE, "docs/evidence/p5-index-provider/field-completion/coverage_completion.json")
OUTPUT = os.path.join(HERE, "sse_methodology_fallback.json")
API = "https://query.sse.com.cn/commonSoaQuery.do"
REFERER = "https://www.sse.com.cn/market/sseindex/overview/"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36"
DELAY = 1.5
TIMEOUT = 45
MAX_PAGES = 12
PATTERNS = [
    ("version", re.compile(r"版本号\s*[:：]?\s*(V?\d+(?:\.\d+)*)", re.I)),
    ("month", re.compile(r"(\d{4})\s*年\s*(\d{1,2})\s*月(?:份)?\s*(?:更新|修订|版)", re.I)),
    ("update_month", re.compile(r"更新日期\s*[:：]?\s*(\d{4})\s*年\s*(\d{1,2})\s*月", re.I)),
]


def get(url, referer, timeout=TIMEOUT):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": referer, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=timeout) as response:
        return response.status, response.read()


def parse_jsonp(raw):
    text = raw.decode("utf-8", "replace").strip()
    if text.startswith("{"):
        return json.loads(text)
    left, right = text.find("("), text.rfind(")")
    if left < 0 or right <= left:
        raise ValueError("invalid SSE JSONP envelope")
    return json.loads(text[left + 1:right])


def fetch_catalogue():
    query = urllib.parse.urlencode({
        "sqlId": "DB_SZZSLB_ZSLB",
        "isPagination": "false",
        "jsonCallBack": "jsonpCB",
    })
    url = API + "?" + query
    status, raw = get(url, REFERER)
    rows = parse_jsonp(raw).get("result")
    if not isinstance(rows, list) or len(rows) < 100:
        raise ValueError(f"SSE catalogue incomplete: {len(rows) if isinstance(rows, list) else 'not-list'}")
    result = {}
    blank_rows = 0
    for row in rows:
        code = str(row.get("indexCode") or "").strip().upper()
        if not code:
            blank_rows += 1
            continue
        if code in result:
            raise ValueError(f"SSE catalogue contains duplicate code: {code!r}")
        result[code] = row
    if len(result) + blank_rows != len(rows):
        raise ValueError("SSE catalogue row/code count mismatch")
    return status, url, result, blank_rows


def official_pdf_url(path):
    if not isinstance(path, str) or not path.strip():
        return None
    url = urljoin("https://www.sse.com.cn/", path.strip())
    parsed = urlparse(url)
    if parsed.scheme != "https" or parsed.hostname not in {"www.sse.com.cn", "sse.com.cn"} or not parsed.path.lower().endswith(".pdf"):
        raise ValueError(f"non-official or non-PDF methodology URL rejected: {url}")
    return url


def inspect_pdf(url):
    entry = {"status": "pending", "url": url, "sha256": None, "bytes": None,
             "version": None, "page": None, "excerpt": None, "error": None}
    fd, path = tempfile.mkstemp(suffix=".pdf")
    os.close(fd)
    try:
        status, body = get(url, "https://www.sse.com.cn/")
        entry["bytes"] = len(body)
        if not body.startswith(b"%PDF"):
            entry.update(status="invalid_response", error=f"not a PDF (http={status})")
            return entry
        entry["sha256"] = hashlib.sha256(body).hexdigest()
        with open(path, "wb") as handle:
            handle.write(body)
        try:
            import fitz
        except ImportError:
            entry.update(status="blocked", error="PyMuPDF is not installed")
            return entry
        doc = fitz.open(path)
        try:
            for page_no in range(min(len(doc), MAX_PAGES)):
                text = re.sub(r"\s+", " ", doc[page_no].get_text().replace("\n", " ")).strip()
                for kind, pattern in PATTERNS:
                    match = pattern.search(text)
                    if not match:
                        continue
                    value = match.group(1).upper() if kind == "version" else f"{match.group(1)}年{int(match.group(2))}月"
                    start = max(0, match.start() - 55)
                    entry.update(status="version_found", version=value, page=page_no + 1,
                                 excerpt=text[start:min(len(text), match.end() + 70)][:180])
                    return entry
        finally:
            doc.close()
        entry.update(status="no_version_marker", error=f"no explicit marker in first {MAX_PAGES} pages")
        return entry
    except urllib.error.HTTPError as error:
        entry.update(status="waf_blocked" if error.code in (403, 429) else "http_error",
                     error=f"HTTP {error.code}: {error.reason}")
        return entry
    except Exception as error:
        entry.update(status="error", error=f"{type(error).__name__}: {error}"[:240])
        return entry
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass


def save(result, summary, catalogue_meta, candidate_count, stop_reason):
    status_counts = {}
    for row in result.values():
        status = row["methodology"]["status"]
        status_counts[status] = status_counts.get(status, 0) + 1
    data = {
        "task": "p5-sse-official-methodology-pdf-fallback",
        "workflow": "B2",
        "probed_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "input": {
            "coverage_file": "docs/evidence/p5-index-provider/field-completion/coverage_completion.json",
            "denominator_unique_index_codes": summary.get("denominator_unique_index_codes"),
        },
        "source": {**catalogue_meta, "pdf_host": "www.sse.com.cn"},
        "scope": {
            "candidate_count": candidate_count,
            "processed_count": len(result),
            "stop_reason": stop_reason,
            "pdf_delay_seconds": DELAY,
        },
        "status_counts": status_counts,
        "codes": result,
    }
    with open(OUTPUT, "w", encoding="utf-8") as handle:
        json.dump(data, handle, ensure_ascii=False, indent=1)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=None, help="smoke-test only the first N candidate PDFs")
    args = parser.parse_args()
    try:
        import fitz  # noqa: F401
    except ImportError as error:
        raise SystemExit("PyMuPDF (fitz) is required; install it before starting any PDF requests") from error

    with open(INPUT, encoding="utf-8") as handle:
        base = json.load(handle)
    codes = base.get("codes")
    if not isinstance(codes, dict) or len(codes) != 498:
        raise ValueError("expected canonical 498-index-code denominator")

    http_status, catalogue_url, catalogue, catalogue_blank_rows = fetch_catalogue()
    candidates = []
    for code, item in codes.items():
        if item.get("methodologyVersion") or item.get("indexProvider") not in {"CSI", "CSI+CNI"}:
            continue
        row = catalogue.get(str(code).upper())
        if row is None:
            continue
        pdf_url = official_pdf_url(row.get("methodologyName"))
        if pdf_url:
            candidates.append((str(code), row, pdf_url))
    candidates.sort(key=lambda item: item[0])
    if args.limit is not None:
        candidates = candidates[:max(0, args.limit)]

    meta = {"catalogue_url": catalogue_url, "catalogue_http_status": http_status,
            "catalogue_rows": len(catalogue), "catalogue_blank_rows": catalogue_blank_rows}
    result, stop_reason = {}, None
    for index, (code, row, pdf_url) in enumerate(candidates):
        if index:
            time.sleep(DELAY)
        method = inspect_pdf(pdf_url)
        result[code] = {
            "indexCode": code,
            "indexFullName": row.get("indexFullName"),
            "methodologyName": row.get("methodologyName"),
            "methodology": method,
            "methodologyVersion": method.get("version"),
            "evidenceSource": "SSE DB_SZZSLB_ZSLB methodologyName -> official SSE PDF body",
        }
        if method["status"] in {"waf_blocked", "blocked"}:
            stop_reason = f"PDF processing stopped: {method['error']}; remaining PDF requests stopped"
            save(result, base.get("summary", {}), meta, len(candidates), stop_reason)
            break
        if (index + 1) % 10 == 0:
            save(result, base.get("summary", {}), meta, len(candidates), stop_reason)
            print(f"processed {index + 1}/{len(candidates)}")
    save(result, base.get("summary", {}), meta, len(candidates), stop_reason)
    print(json.dumps({
        "catalogue_rows": len(catalogue),
        "candidate_count": len(candidates),
        "processed_count": len(result),
        "stop_reason": stop_reason,
        "output": OUTPUT,
    }, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
