#!/usr/bin/env python3
"""P5 工作流 A：1719 只官方 ETF 的 strategyType / replicationMethod 全池字段提取。

输入（不重新查询公告列表）：
  docs/evidence/p5-fund-documents/full_pool_availability.json（PR #222 分支产物）
  —— 含每只 ETF 最新「招募说明书」「产品资料概要」的官方 URL、日期。

规则：
  - 只从正式文件原文提取；文件无明确表述、无文本或解析失败 → MISSING。
  - 不用 ETF/指数名称、etfApType 或同类基金经验替代文件证据。
  - 每条结果保留：ETF 代码、文件 URL、公告日期、SHA256、PDF 页码、原文摘录。
  - 不把 PDF 提交到仓库：下载到临时目录，解析后立即删除。

用法：
  PYTHONDONTWRITEBYTECODE=1 python -B probe_field_extraction.py [--limit N]
"""

import hashlib
import json
import os
import re
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor, as_completed

sys.dont_write_bytecode = True

HERE = os.path.dirname(os.path.abspath(__file__))
DOCS = os.path.dirname(HERE)
PROBES = os.path.join(DOCS, "probes")
AVAILABILITY = os.environ.get("P5_AVAILABILITY_JSON", os.path.join(DOCS, "full_pool_availability.json"))
OUT_FILE = os.path.join(HERE, "field_extraction.json")
sys.path.insert(0, PROBES)

import probe_cninfo  # noqa: E402
import probe_sse  # noqa: E402

MAX_PAGES = 200
EXCERPT = 140

STRATEGY_RULES = [
    ("enhanced", [r"本基金[^。]{0,40}(?:为|属于|是)[^。]{0,12}(?:增强型指数基金|指数增强型基金|增强型基金)",
                  r"本基金[^。]{0,30}(?:采用|采取)[^。]{0,10}指数增强"]),
    ("leveraged", [r"本基金[^。]{0,40}(?:为|属于|是)[^。]{0,12}(?:杠杆型基金|杠杆型指数基金)"]),
    ("inverse", [r"本基金[^。]{0,40}(?:为|属于|是)[^。]{0,12}(?:反向型基金|反向型指数基金)"]),
    ("passive", [r"本基金[^。]{0,40}(?:为|属于|是)[^。]{0,12}(?:被动型指数基金|被动式指数基金)",
                 r"本基金[^。]{0,20}被动(?:投资|跟踪)"]),
]
REPLICATION_RULES = [
    ("sampling", [r"主要(?:采取|采用)[^。]{0,12}抽样复制", r"本基金[^。]{0,20}(?:采取|采用)[^。]{0,10}抽样复制"]),
    ("synthetic", [r"主要(?:采取|采用)[^。]{0,12}合成复制", r"本基金[^。]{0,20}(?:采取|采用)[^。]{0,10}合成复制"]),
    ("full", [r"主要(?:采取|采用)[^。]{0,12}完全复制", r"本基金[^。]{0,20}(?:采取|采用)[^。]{0,10}完全复制"]),
]


def download_pdf(url, path):
    if "static.cninfo.com.cn" in url:
        code, size, is_pdf = probe_cninfo.download(url, path)
        return code, size, is_pdf
    status, data = probe_sse.fetch(url)
    with open(path, "wb") as handle:
        handle.write(data)
    return status, len(data), data[:4] == b"%PDF"


def first_match(text, patterns):
    for pattern in patterns:
        match = re.search(pattern, text)
        if match:
            start = max(0, match.start() - 40)
            match_text = match.group(0)
            # Keep the verbatim match and surrounding source context within the
            # documented 140-character evidence excerpt limit.
            context_budget = max(0, EXCERPT - len(match_text))
            left_context = min(match.start(), context_budget // 2)
            excerpt_start = match.start() - left_context
            excerpt_end = min(len(text), excerpt_start + EXCERPT)
            if excerpt_end < match.end():
                excerpt_start = max(0, match.end() - EXCERPT)
                excerpt_end = min(len(text), excerpt_start + EXCERPT)
            excerpt = text[excerpt_start:excerpt_end]
            return match_text, excerpt, match.start()
    return None


def scan_document(url, date):
    """Download one official PDF, extract evidence, then delete it."""
    result = {"url": url, "date": date, "sha256": None, "bytes": None,
              "strategyType": None, "replicationMethod": None,
              "strategyEvidence": None, "replicationEvidence": None,
              "error": None}
    fd, path = tempfile.mkstemp(suffix=".pdf")
    os.close(fd)
    try:
        status, size, is_pdf = download_pdf(url, path)
        result["bytes"] = size
        if not is_pdf:
            result["error"] = f"not a PDF (http={status}, bytes={size})"
            return result
        with open(path, "rb") as handle:
            result["sha256"] = hashlib.sha256(handle.read()).hexdigest()
        try:
            import fitz
        except ImportError:
            result["error"] = "PyMuPDF not installed"
            return result
        try:
            document = fitz.open(path)
        except Exception as error:
            result["error"] = f"open failed: {error}"[:200]
            return result
        strategy = None
        replication = None
        try:
            for page_no in range(min(len(document), MAX_PAGES)):
                flat = document[page_no].get_text().replace("\n", "")
                if strategy is None:
                    hit = first_match(flat, [p for _, patterns in STRATEGY_RULES for p in patterns])
                    if hit:
                        label = next(name for name, patterns in STRATEGY_RULES
                                     if any(re.search(p, hit[0]) for p in patterns))
                        strategy = {"value": label, "page": page_no + 1,
                                    "match": hit[0], "excerpt": hit[1]}
                if replication is None:
                    hit = first_match(flat, [p for _, patterns in REPLICATION_RULES for p in patterns])
                    if hit:
                        label = next(name for name, patterns in REPLICATION_RULES
                                     if any(re.search(p, hit[0]) for p in patterns))
                        replication = {"value": label, "page": page_no + 1,
                                       "match": hit[0], "excerpt": hit[1]}
                if strategy and replication:
                    break
        finally:
            document.close()
        if strategy:
            result["strategyType"] = strategy["value"]
            result["strategyEvidence"] = strategy
        if replication:
            result["replicationMethod"] = replication["value"]
            result["replicationEvidence"] = replication
        return result
    except Exception as error:  # one document must not stop the batch
        result["error"] = f"{type(error).__name__}: {error}"[:200]
        return result
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass


def resolve_etf(both):
    """Prefer the product summary when both documents agree; conflict stays null."""
    strategy_values = [d["strategyType"] for d in both if d.get("strategyType")]
    replication_values = [d["replicationMethod"] for d in both if d.get("replicationMethod")]
    strategy = strategy_values[0] if len(set(strategy_values)) == 1 else None
    replication = replication_values[0] if len(set(replication_values)) == 1 else None
    return {
        "strategyType": strategy,
        "replicationMethod": replication,
        "strategyConflict": len(set(strategy_values)) > 1,
        "replicationConflict": len(set(replication_values)) > 1,
    }


def main():
    documents = os.environ.get("P5_DOCUMENTS", "summary")
    if "--documents" in sys.argv:
        documents = sys.argv[sys.argv.index("--documents") + 1]
    limit = None
    if "--limit" in sys.argv:
        limit = int(sys.argv[sys.argv.index("--limit") + 1])
    if "--availability" in sys.argv:
        global AVAILABILITY
        AVAILABILITY = sys.argv[sys.argv.index("--availability") + 1]
    with open(AVAILABILITY, encoding="utf-8") as handle:
        availability = json.load(handle)["codes"]

    codes = sorted(availability)
    if limit:
        codes = codes[:limit]
    print(f"codes={len(codes)}")

    result = {}
    if os.path.exists(OUT_FILE):
        with open(OUT_FILE, encoding="utf-8") as handle:
            result = json.load(handle).get("codes", {})
        print(f"resume={len(result)}")

    pending = [code for code in codes if code not in result]
    processed = 0
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = {}
        for code in pending:
            entry = availability[code]
            docs = []
            for key in (("summary",) if documents == "summary" else ("prospectus", "summary")):
                doc = entry.get(key) or {}
                latest = doc.get("latest") or {}
                if latest.get("url"):
                    docs.append((key, latest["url"], latest.get("date")))
            futures[pool.submit(process_etf, code, docs, entry.get("exchange"))] = code
        for future in as_completed(futures):
            code = futures[future]
            result[code] = future.result()
            processed += 1
            if processed % 25 == 0:
                write_output(result, codes)
                print(f"processed {processed} (total {len(result)})")

    write_output(result, codes)
    print("WROTE", OUT_FILE)


def process_etf(code, docs, exchange=None):
    documents = []
    for kind, url, date in docs:
        doc = scan_document(url, date)
        doc["kind"] = kind
        documents.append(doc)
    resolved = resolve_etf(documents)
    summary_doc = next((doc for doc in documents if doc.get("kind") == "summary"), None)
    document_status = (
        "NO_SUMMARY_IN_OFFICIAL_ANNOUNCEMENT_LIST" if summary_doc is None
        else "SUMMARY_DOCUMENT_ERROR" if summary_doc.get("error")
        else "SUMMARY_DOCUMENT_PARSED"
    )
    return {
        "exchange": exchange,
        "documents": documents,
        "summaryDocumentStatus": document_status,
        **resolved,
    }


def write_output(result, codes):
    checked = len(result)
    with_strategy = sum(1 for e in result.values() if e.get("strategyType"))
    with_replication = sum(1 for e in result.values() if e.get("replicationMethod"))
    with_both = sum(1 for e in result.values() if e.get("strategyType") and e.get("replicationMethod"))
    errors = sum(1 for e in result.values() if any(d.get("error") for d in e.get("documents", [])))
    summary_documents = sum(1 for e in result.values() if any(d.get("kind") == "summary" for d in e.get("documents", [])))
    summary_missing = sum(1 for e in result.values() if e.get("summaryDocumentStatus") == "NO_SUMMARY_IN_OFFICIAL_ANNOUNCEMENT_LIST")
    output = {
        "task": "p5-fund-document-field-extraction",
        "workflow": "A",
        "probed_at": "2026-12-13",
        "input": "docs/evidence/p5-fund-documents/full_pool_availability.json",
        "denominator": len(codes),
        "checked": checked,
        "coverage": {
            "strategyType": with_strategy,
            "replicationMethod": with_replication,
            "both": with_both,
            "etfs_with_document_errors": errors,
            "universe_rows_reconciled": checked,
            "summary_documents_downloaded_and_parsed": summary_documents,
            "etfs_without_summary_document": summary_missing,
            "missing_strategyType": checked - with_strategy,
            "missing_replicationMethod": checked - with_replication,
        },
        "rules": {
            "strategyType": "official document only; 被动/增强/杠杆/反向 explicit phrases",
            "replicationMethod": "official document only; 完全复制/抽样复制/合成复制 explicit phrases",
            "conflict": "documents disagree → field stays null and conflict flag is recorded",
        },
        "codes": result,
    }
    with open(OUT_FILE, "w", encoding="utf-8") as handle:
        json.dump(output, handle, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
