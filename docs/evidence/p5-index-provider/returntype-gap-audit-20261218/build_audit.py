#!/usr/bin/env python3
"""Rebuild audit.json for the P5 returnType gap audit (agent C).

Reads only:
  - ../field-completion/coverage_completion.json   (shared canonical snapshot, read-only)
  - raw/sse_zslb_full_20261218.json                (archived official SSE ZSLB response)

Writes:
  - audit.json

Run: python -I -u docs/evidence/p5-index-provider/returntype-gap-audit-20261218/build_audit.py
"""
import hashlib
import json
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
CANONICAL = HERE.parent / "field-completion" / "coverage_completion.json"
RAW = HERE / "raw" / "sse_zslb_full_20261218.json"
OUT = HERE / "audit.json"

EXPECTED_SHA256 = "6d9ff9d99770aa551ae886308e96c29b9f58d8bb203f8ca2c3cf97a670ec56b6"
EXPECTED_ROWS = 560
EXPECTED_DENOMINATOR = 498
EXPECTED_EXPLICIT_RESOLVED = 6
EXPECTED_OVERLAP = 54

SOURCE = {
    "file": "raw/sse_zslb_full_20261218.json",
    "url": "https://query.sse.com.cn/commonSoaQuery.do?sqlId=DB_SZZSLB_ZSLB&isPagination=false&jsonCallBack=jsonpCB",
    "http": 200,
    "fetchedAt": "2026-12-18T12:20:20+08:00",
    "fetchedAtBasis": "local file mtime of the job-tmp download; HTTP response headers were not captured in the tmp copy. HTTP 200 and 560 rows reported by the job that fetched it; corroborated by docs/evidence/p5-exchange-metadata/probes/run_sse_output.txt.",
    "bytes": 1884764,
    "sha256": EXPECTED_SHA256,
    "resultRows": EXPECTED_ROWS,
    "pageHelpTotal": 560,
    "updateTime": "20261211",
}

FIELD_SEMANTICS = {
    "isPriceIndex": "Per-row official boolean. 1 = this row's indexCode is the price index of its family.",
    "isTotalReturnIndex": "Per-row official boolean. 1 = the family has a total-return variant; the variant's code is tIndexCode (never the row's own indexCode).",
    "isNetLncomeIndex": "Per-row official boolean (SSE's spelling of 'Income'). 1 = the family has a net-income/total-return-after-tax variant; its code is nIndexCode.",
    "tIndexCode": "Code of the total-return variant of this family. Its tIndexFullName carries the 全收益 marker for every non-empty base row (268/268).",
    "nIndexCode": "Code of the net-income variant of this family (names use 净收益 or 利息及再投资).",
    "mappingRule": "indexCode -> price_return only when isPriceIndex == 1. tIndexCode -> total_return. nIndexCode -> net_total_return. A row's own indexCode must never be mapped to total_return/net_total_return from isTotalReturnIndex/isNetLncomeIndex.",
}


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def prefix(code):
    for p in ("931", "930", "932", "399", "980", "950", "000", "H30", "H11", "H50", "H40", "H00"):
        if code.startswith(p):
            return p
    return code[:3]


def main():
    actual_sha = sha256_file(RAW)
    assert actual_sha == EXPECTED_SHA256, f"SHA mismatch: {actual_sha}"

    canonical = json.loads(CANONICAL.read_text(encoding="utf-8"))
    codes = canonical["codes"]
    assert len(codes) == EXPECTED_DENOMINATOR, len(codes)

    raw = json.loads(RAW.read_text(encoding="utf-8"))
    rows = raw["result"]
    assert len(rows) == EXPECTED_ROWS, len(rows)
    assert raw["pageHelp"]["total"] == EXPECTED_ROWS

    # ---- raw verification -------------------------------------------------
    nonempty = [r for r in rows if r["indexCode"]]
    empty = [r for r in rows if not r["indexCode"]]
    assert len(nonempty) == 559 and len(empty) == 1
    assert all(r["isPriceIndex"] == 1 for r in nonempty)
    assert empty[0]["isPriceIndex"] == 0

    t_rows = [r for r in nonempty if r["tIndexCode"]]
    n_rows = [r for r in nonempty if r["nIndexCode"]]
    # flags agree with linked variant codes on every non-empty base row
    assert all((r["isTotalReturnIndex"] == 1) == bool(r["tIndexCode"]) for r in nonempty)
    assert all((r["isNetLncomeIndex"] == 1) == bool(r["nIndexCode"]) for r in nonempty)
    assert len(t_rows) == 268 and len(n_rows) == 113
    assert len({r["tIndexCode"] for r in t_rows}) == 268
    assert len({r["nIndexCode"] for r in n_rows}) == 113
    assert all("全收益" in r["tIndexFullName"] for r in t_rows)

    zmap = {r["indexCode"]: r for r in nonempty}
    # ---- canonical overlap ------------------------------------------------
    missing = [c for c, v in codes.items() if v["returnType"] is None]
    explicit = {c: v["returnType"] for c, v in codes.items() if v["returnType"] is not None}
    assert len(missing) == 492 and len(explicit) == EXPECTED_EXPLICIT_RESOLVED

    overlap = sorted(set(codes) & set(zmap))
    assert len(overlap) == EXPECTED_OVERLAP, len(overlap)
    assert all(codes[c]["indexFullName"] == zmap[c]["indexFullName"] for c in overlap)

    t_index = {r["tIndexCode"]: r for r in t_rows}
    n_index = {r["nIndexCode"]: r for r in n_rows}
    # no canonical code is itself an official total-return or net-income variant code
    assert not (set(codes) & set(t_index))
    assert not (set(codes) & set(n_index))
    # case-insensitive check as well
    assert not (set(c.upper() for c in codes) & set(c.upper() for c in t_index))
    assert not (set(c.upper() for c in codes) & set(c.upper() for c in n_index))

    # ---- per-code price_return candidates --------------------------------
    per_code = []
    for c in overlap:
        r = zmap[c]
        per_code.append({
            "code": c,
            "indexProvider": codes[c]["indexProvider"],
            "canonicalIndexFullName": codes[c]["indexFullName"],
            "candidateReturnType": "price_return",
            "evidenceKind": "official_boolean_flag",
            "evidenceRef": "source.sse_zslb_full_20261218#indexCode=" + c,
            "rawFields": {
                "indexCode": r["indexCode"],
                "indexFullName": r["indexFullName"],
                "isPriceIndex": r["isPriceIndex"],
                "isTotalReturnIndex": r["isTotalReturnIndex"],
                "isNetLncomeIndex": r["isNetLncomeIndex"],
                "tIndexCode": r["tIndexCode"],
                "tIndexFullName": r["tIndexFullName"],
                "nIndexCode": r["nIndexCode"],
                "nIndexFullName": r["nIndexFullName"],
                "updateTime": r["updateTime"],
            },
            "excerpt": (
                f'indexCode={r["indexCode"]}; indexFullName={r["indexFullName"]}; '
                f'isPriceIndex={r["isPriceIndex"]}; isTotalReturnIndex={r["isTotalReturnIndex"]}; '
                f'isNetLncomeIndex={r["isNetLncomeIndex"]}; tIndexCode={r["tIndexCode"]!r}; '
                f'nIndexCode={r["nIndexCode"]!r}'
            ),
            "note": "Official SSE ZSLB row flags this code as the price index of its family; total/net variants live under distinct tIndexCode/nIndexCode.",
        })

    # ---- 492 missing classification --------------------------------------
    remaining = [c for c in missing if c not in zmap]
    assert len(remaining) == 492 - EXPECTED_OVERLAP

    by_provider = Counter(codes[c]["indexProvider"] for c in remaining)
    reasons = {
        "csi_not_in_sse_zslb": sum(1 for c in remaining if codes[c]["indexProvider"] == "CSI"),
        "cni_no_return_type_field": sum(1 for c in remaining if codes[c]["indexProvider"] == "CNI"),
        "provider_unresolved": sum(1 for c in remaining if codes[c]["indexProvider"] is None),
        "foreign_provider_no_explicit_flag": sum(
            1 for c in remaining if codes[c]["indexProvider"] not in ("CSI", "CNI", None)
        ),
    }
    assert sum(reasons.values()) == len(remaining)

    name_markers = {
        marker: [c for c in missing if marker in (codes[c]["indexFullName"] or "")]
        for marker in ("全收益", "净收益", "全价", "利息及再投资")
    }
    assert name_markers["全收益"] == [] and name_markers["净收益"] == []

    audit = {
        "task": "p5-returntype-gap-audit-c",
        "auditedAt": "2026-12-18",
        "branch": "audit/p5-returntype-gaps-20261218",
        "baseMain": "9dc19492",
        "denominator": EXPECTED_DENOMINATOR,
        "canonicalSnapshot": {
            "path": "docs/evidence/p5-index-provider/field-completion/coverage_completion.json",
            "explicitResolved": EXPECTED_EXPLICIT_RESOLVED,
            "missing": 492,
            "explicitCodes": sorted(explicit),
            "priorAudit": "docs/evidence/p5-index-provider/methodology-return-type-audit/audit.json",
            "priorAuditNote": "412 legacy name-inferred price_return values were revoked by #226; this audit does not restore any name/suffix inference.",
        },
        "source": SOURCE,
        "fieldSemantics": FIELD_SEMANTICS,
        "rawVerification": {
            "sha256Verified": True,
            "resultRows": len(rows),
            "pageHelpTotal": raw["pageHelp"]["total"],
            "uniqueNonEmptyIndexCodes": len(zmap),
            "emptyIndexCodeRows": len(empty),
            "flagDistributions": {
                "isPriceIndex": dict(Counter(r["isPriceIndex"] for r in rows)),
                "isTotalReturnIndex": dict(Counter(r["isTotalReturnIndex"] for r in rows)),
                "isNetLncomeIndex": dict(Counter(r["isNetLncomeIndex"] for r in rows)),
            },
            "variantCounts": {
                "tIndexCodeNonEmptyAllRows": sum(1 for r in rows if r["tIndexCode"]),
                "tIndexCodeNonEmptyBaseRows": len(t_rows),
                "nIndexCodeNonEmpty": len(n_rows),
            },
            "anomaly": (
                "One row has indexCode='' with ifIndexCode=tIndexCode=000011, isPriceIndex=0, "
                "tIndexFullName=上证基金指数 (no 全收益 marker). Excluded from per-code mapping: "
                "it is not a price-index row and 000011 is not in the 498 canonical codes. "
                "The raw 269 tIndexCode count in docs/evidence/p5-exchange-metadata/coverage.json "
                "includes this row; the valid per-code count is 268."
            ),
        },
        "canonicalOverlap": {
            "zslbBaseCodesInCanonical": len(overlap),
            "exactFullNameMatches": sum(1 for c in overlap if codes[c]["indexFullName"] == zmap[c]["indexFullName"]),
            "isPriceIndex1": sum(1 for c in overlap if zmap[c]["isPriceIndex"] == 1),
            "appearsAsTIndexCode": len(set(codes) & set(t_index)),
            "appearsAsNIndexCode": len(set(codes) & set(n_index)),
        },
        "candidates": {
            "price_return": len(per_code),
            "total_return": 0,
            "net_total_return": 0,
            "priceReturnCodes": [p["code"] for p in per_code],
            "perCode": per_code,
            "totalNetCandidateReason": (
                "No canonical code appears as any ZSLB tIndexCode or nIndexCode (exact and case-insensitive). "
                "Variant codes are distinct indices (e.g. 000888 for 000001) and are not in the 498 denominator."
            ),
        },
        "missingClassification": {
            "total": 492,
            "resolvedByThisAudit": len(per_code),
            "stillMissing": len(remaining),
            "stillMissingByReason": reasons,
            "stillMissingByProvider": dict(by_provider),
            "stillMissingByCodePrefix": dict(Counter(prefix(c) for c in remaining)),
            "canonicalNameMarkers": {k: v for k, v in name_markers.items()},
            "note": (
                "CSI xlsx export (csindex_exportExcel_indexAll_CH.xlsx) contains only the 指数代码 column; "
                "CNI indexList fields carry no returnType/price-vs-total field. "
                "This batch found no additional explicit return-type source beyond SSE ZSLB."
            ),
        },
        "rules": {
            "price_return": "SSE ZSLB isPriceIndex==1 on the row whose indexCode equals the canonical code; exact indexFullName match required.",
            "total_return": "canonical code must equal an official tIndexCode; never derived from the base row's isTotalReturnIndex flag.",
            "net_total_return": "canonical code must equal an official nIndexCode.",
            "forbidden": "name/suffix/prefix inference; assuming a base index is total-return because a total-return variant exists.",
        },
        "notExecuted": [
            "No live re-fetch; provenance is the archived raw bytes with the job-supplied HTTP 200.",
            "No modification of shared canonical, README, merge scripts, or production code.",
            "No name/suffix inference for the 438 codes without an explicit flag.",
        ],
        "sourcesReviewed": [
            "docs/evidence/p5-exchange-metadata/raw/sse_indexlist.json",
            "docs/evidence/p5-exchange-metadata/raw/sse_indexlist_condensed.json",
            "docs/evidence/p5-exchange-metadata/README.md",
            "docs/evidence/p5-exchange-metadata/coverage.json",
            "docs/evidence/p5-exchange-metadata/probes/probe_sse.py",
            "docs/evidence/p5-exchange-metadata/probes/build_coverage.py",
            "docs/evidence/p5-exchange-metadata/probes/run_sse_output.txt",
            "docs/evidence/p5-index-provider/field-completion/coverage_completion.json",
            "docs/evidence/p5-index-provider/methodology-return-type-audit/audit.json",
            "docs/evidence/p5-index-provider/raw/cnindex_indexList_all_1483.json",
            "docs/evidence/p5-index-provider/raw/csindex_exportExcel_indexAll_CH.xlsx",
        ],
    }

    OUT.write_text(json.dumps(audit, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"audit.json written: {OUT}")
    print(f"price_return candidates: {len(per_code)}")
    print(f"still missing: {len(remaining)} -> {reasons}")


if __name__ == "__main__":
    main()
