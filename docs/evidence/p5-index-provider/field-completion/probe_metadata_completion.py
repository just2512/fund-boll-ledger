#!/usr/bin/env python3
"""P5 工作流 B：498 个去重指数代码的官方字段补全。

输入（全部为已固化的官方批量数据，除 methodology PDF 外不新增逐码请求）：
  - docs/evidence/p5-exchange-metadata/raw/index_codes_union.json（498 个代码）
  - docs/evidence/p5-index-provider/raw/csindex_exportExcel_indexAll_CH.xlsx
      （3046 行 × 17 列：指数简称/指数全称/指数币种/发布时间）
  - docs/evidence/p5-index-provider/raw/cnindex_indexList_all_1483.json
      （国证官方响应：indexname / indexfullcname）

字段规则：
  - indexProvider：官方目录成员资格（CSI/CNI/双归属/未归属）。
  - currency：只取中证目录「指数币种」；国证无该字段 → null。禁止用 ETF 交易币种。
  - returnType：只按官方「指数全称」文本判定（含「净收益」→ net；含「全收益」→ total；
    否则 price）。不用 H/N/R 前缀推断。
  - indexMethodologyVersion：逐码下载官方编制方案 PDF，正文提取版本号或明确年月；
    无版本信息 → null（禁止用抓取日期）。
  - fxHedged：没有官方布尔字段与语义定义 → 恒 null。

用法：
  PYTHONDONTWRITEBYTECODE=1 python -B probe_metadata_completion.py [--limit N] [--skip-pdf]
"""

import hashlib
import json
import os
import re
import sys
import tempfile
import time
import urllib.request

sys.dont_write_bytecode = True

HERE = os.path.dirname(os.path.abspath(__file__))
EVIDENCE = os.path.dirname(HERE)
WORKSPACE = os.path.abspath(os.path.join(EVIDENCE, "..", "..", ".."))
UNION_FILE = os.path.join(WORKSPACE, "docs/evidence/p5-exchange-metadata/raw/index_codes_union.json")
CSI_XLSX = os.path.join(EVIDENCE, "raw/csindex_exportExcel_indexAll_CH.xlsx")
CNI_JSON = os.path.join(EVIDENCE, "raw/cnindex_indexList_all_1483.json")
OUT_FILE = os.path.join(HERE, "coverage_completion.json")

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
CSI_HOME = "https://www.csindex.com.cn/csindex-home"
VERSION_PATTERNS = [
    r"版本号\s*[:：]?\s*(V?\d+(?:\.\d+)?)",
    r"(\d{4})\s*年\s*(\d{1,2})\s*月(?:份)?(?:更新|版)",
    r"更新日期\s*[:：]?\s*(\d{4})\s*年\s*(\d{1,2})\s*月",
]


def http_get(url, referer="https://www.csindex.com.cn/", timeout=40):
    request = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": referer})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.status, response.read()


def load_csi_xlsx():
    import openpyxl
    workbook = openpyxl.load_workbook(CSI_XLSX, data_only=True)
    sheet = workbook[workbook.sheetnames[0]]
    rows = sheet.iter_rows(values_only=True)
    header = list(next(rows))
    index = {name: position for position, name in enumerate(header)}
    mapping = {}
    for row in rows:
        code = str(row[index["指数代码"]] or "").strip().upper()
        if not code:
            continue
        mapping[code] = {
            "shortName": row[index["指数简称"]],
            "fullName": row[index["指数全称"]],
            "currency": row[index["指数币种"]],
            "publishDate": row[index["发布时间"]],
            "series": row[index["指数系列"]],
        }
    workbook.close()
    return mapping


def load_cni():
    with open(CNI_JSON, encoding="utf-8") as handle:
        payload = json.load(handle)
    rows = (payload.get("data") or {}).get("rows") or []
    return {str(row.get("indexcode", "")).strip().upper(): row for row in rows if row.get("indexcode")}


def classify_return_type(full_name):
    if not full_name:
        return None
    if "净收益" in full_name:
        return "net_total_return"
    if "全收益" in full_name:
        return "total_return"
    return "price_return"


def find_pdf_url(code):
    url = f"{CSI_HOME}/indexInfo/index-details-data?indexCode={code}&fileLang=2"
    status, data = http_get(url)
    text = data.decode("utf-8", "replace")
    match = re.search(r"https?://[^\"\s]+?\.pdf", text)
    return status, (match.group(0) if match else None)


def extract_pdf_version(code, pdf_url):
    record = {"url": pdf_url, "sha256": None, "page": None, "excerpt": None,
              "version": None, "error": None}
    fd, path = tempfile.mkstemp(suffix=".pdf")
    os.close(fd)
    try:
        status, data = http_get(pdf_url, referer="https://www.csindex.com.cn/")
        if not data[:4] == b"%PDF":
            record["error"] = f"not a PDF (http={status})"
            return record
        record["sha256"] = hashlib.sha256(data).hexdigest()
        with open(path, "wb") as handle:
            handle.write(data)
        try:
            import fitz
        except ImportError:
            record["error"] = "PyMuPDF not installed"
            return record
        try:
            document = fitz.open(path)
        except Exception as error:
            record["error"] = f"open failed: {error}"[:160]
            return record
        try:
            for page_no in range(min(len(document), 12)):
                flat = document[page_no].get_text().replace("\n", "")
                for pattern in VERSION_PATTERNS:
                    match = re.search(pattern, flat)
                    if match:
                        record["version"] = match.group(0).strip()
                        record["page"] = page_no + 1
                        start = max(0, match.start() - 50)
                        record["excerpt"] = flat[start:match.start() + 120]
                        return record
            record["error"] = "no version marker in first 12 pages"
            return record
        finally:
            document.close()
    except Exception as error:
        record["error"] = f"{type(error).__name__}: {error}"[:160]
        return record
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass


def cni_pdf_url(code):
    return f"https://www.cnindex.com.cn/docs/gz_{code.lower()}.pdf"


def retry_forbidden(result, codes):
    targets = [code for code, entry in result.items()
               if entry.get("methodology") and "Forbidden" in str(entry["methodology"].get("error", ""))]
    print(f"retry forbidden: {len(targets)}")
    for index, code in enumerate(targets):
        entry = result[code]
        url = entry["methodology"].get("url")
        if not url:
            continue
        time.sleep(1.5)
        entry["methodology"] = extract_pdf_version(code, url)
        entry["methodologyVersion"] = entry["methodology"].get("version")
        if (index + 1) % 20 == 0:
            write_output(result, codes)
            print(f"retried {index + 1}/{len(targets)}")
    write_output(result, codes)


def main():
    limit = None
    if "--limit" in sys.argv:
        limit = int(sys.argv[sys.argv.index("--limit") + 1])
    skip_pdf = "--skip-pdf" in sys.argv
    retry = "--retry-forbidden" in sys.argv

    with open(UNION_FILE, encoding="utf-8") as handle:
        codes = sorted({str(code).strip() for code in json.load(handle) if str(code).strip()})
    if limit:
        codes = codes[:limit]
    csi = load_csi_xlsx()
    cni = load_cni()
    print(f"codes={len(codes)} csi_rows={len(csi)} cni_rows={len(cni)}")

    existing = {}
    if os.path.exists(OUT_FILE):
        with open(OUT_FILE, encoding="utf-8") as handle:
            existing = json.load(handle).get("codes", {})
        print(f"resume={len(existing)}")

    result = dict(existing)
    if retry:
        retry_forbidden(result, codes)
        return
    processed = 0
    for code in codes:
        if code in result:
            continue
        upper = code.upper()
        entry = {"indexCode": code}
        in_csi = upper in csi
        in_cni = upper in cni
        if in_csi and in_cni:
            entry["indexProvider"] = "CSI+CNI"
        elif in_csi:
            entry["indexProvider"] = "CSI"
        elif in_cni:
            entry["indexProvider"] = "CNI"
        else:
            entry["indexProvider"] = None

        full_name = None
        if in_csi:
            row = csi[upper]
            full_name = row.get("fullName")
            currency = row.get("currency")
            entry["currency"] = currency if currency else None
            entry["currencyEvidence"] = "csindex exportExcel 指数币种 column"
        elif in_cni:
            row = cni[upper]
            full_name = row.get("indexfullcname") or row.get("indexname")
            entry["currency"] = None
            entry["currencyEvidence"] = "CNI list has no currency field"
        entry["indexFullName"] = full_name
        entry["returnType"] = classify_return_type(full_name)
        entry["returnTypeEvidence"] = (
            f"official index full name: {full_name}" if full_name else None
        )
        entry["fxHedged"] = None
        entry["fxHedgedEvidence"] = "no official boolean field; not inferred from CNH/LN/NY names"

        entry["methodologyVersion"] = None
        entry["methodology"] = None
        if not skip_pdf and (in_csi or in_cni):
            try:
                if in_csi:
                    status, pdf_url = find_pdf_url(upper)
                    time.sleep(0.15)
                else:
                    status, pdf_url = 200, cni_pdf_url(upper)
                    time.sleep(0.15)
                if pdf_url:
                    entry["methodology"] = extract_pdf_version(upper, pdf_url)
                    entry["methodologyVersion"] = entry["methodology"]["version"]
                else:
                    entry["methodology"] = {"url": None, "error": f"no methodology PDF (http={status})"}
            except Exception as error:
                entry["methodology"] = {"url": None, "error": f"{type(error).__name__}: {error}"[:160]}
        result[code] = entry
        processed += 1
        if processed % 25 == 0:
            write_output(result, codes)
            print(f"processed {processed} (total {len(result)})")

    write_output(result, codes)
    print("WROTE", OUT_FILE)


def write_output(result, codes):
    checked = len(result)
    summary = {
        "denominator_unique_index_codes": len(codes),
        "checked": checked,
        "provider_resolved": sum(1 for e in result.values() if e.get("indexProvider")),
        "provider_unresolved": sum(1 for e in result.values() if not e.get("indexProvider")),
        "currency": sum(1 for e in result.values() if e.get("currency")),
        "returnType": sum(1 for e in result.values() if e.get("returnType")),
        "methodologyVersion": sum(1 for e in result.values() if e.get("methodologyVersion")),
        "fxHedged": sum(1 for e in result.values() if isinstance(e.get("fxHedged"), bool)),
        "methodologyAttempts": sum(1 for e in result.values() if e.get("methodology")),
        "methodologyFailures": sum(
            1 for e in result.values()
            if e.get("methodology") and e["methodology"].get("error")
        ),
    }
    output = {
        "task": "p5-index-metadata-completion",
        "workflow": "B",
        "probed_at": "2026-12-13",
        "inputs": {
            "union": "docs/evidence/p5-exchange-metadata/raw/index_codes_union.json",
            "csi_xlsx": "docs/evidence/p5-index-provider/raw/csindex_exportExcel_indexAll_CH.xlsx",
            "cni_json": "docs/evidence/p5-index-provider/raw/cnindex_indexList_all_1483.json",
        },
        "rules": {
            "provider": "official catalogue membership only",
            "currency": "CSI 指数币种 column only; CNI has no such field",
            "returnType": "official index full name only (净收益/全收益); no suffix inference",
            "methodologyVersion": "official methodology PDF body only; no fetch date",
            "fxHedged": "null unless an official boolean is defined",
        },
        "summary": summary,
        "codes": result,
    }
    with open(OUT_FILE, "w", encoding="utf-8") as handle:
        json.dump(output, handle, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
