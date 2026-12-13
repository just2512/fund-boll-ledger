#!/usr/bin/env python3
"""Validate and merge the official SSE methodology-PDF fallback evidence."""
import argparse
import json
import re
from copy import deepcopy
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[4]
BASE_PATH = ROOT / "docs/evidence/p5-index-provider/field-completion/coverage_completion.json"
PROBE_PATH = ROOT / "docs/evidence/p5-index-provider/sse-methodology-fallback/sse_methodology_fallback.json"
SOURCE = "SSE DB_SZZSLB_ZSLB methodologyName -> official SSE PDF body"


def fail(message):
    raise SystemExit("REJECT: " + message)


def build_expected():
    base = json.loads(BASE_PATH.read_text(encoding="utf-8"))
    probe = json.loads(PROBE_PATH.read_text(encoding="utf-8"))
    result = deepcopy(base)
    codes = result.get("codes", {})
    probe_codes = probe.get("codes", {})

    if len(codes) != 498 or result.get("summary", {}).get("denominator_unique_index_codes") != 498:
        fail("canonical denominator is not 498")
    if probe.get("input", {}).get("denominator_unique_index_codes") != 498:
        fail("probe denominator does not match 498")
    if len(probe_codes) != 23 or probe.get("scope", {}).get("processed_count") != 23:
        fail("expected exactly 23 processed SSE candidates")
    if probe.get("scope", {}).get("stop_reason") is not None:
        fail("probe did not complete normally")
    if probe.get("source", {}).get("catalogue_http_status") != 200:
        fail("official SSE catalogue did not return HTTP 200")
    if probe.get("source", {}).get("pdf_host") != "www.sse.com.cn":
        fail("unexpected PDF host")

    found = 0
    no_marker = 0
    for code, item in probe_codes.items():
        target = codes.get(code)
        if target is None:
            fail("code absent from canonical coverage: " + code)
        if target.get("indexProvider") != "CSI":
            fail("candidate is not CSI-attributed: " + code)
        if target.get("indexFullName") != item.get("indexFullName"):
            fail("official index name mismatch: " + code)
        if item.get("evidenceSource") != SOURCE:
            fail("unexpected evidence source: " + code)
        if target.get("methodologyVersion") not in (None, "版本号" + str(item.get("methodologyVersion"))):
            fail("refusing to overwrite a different methodologyVersion: " + code)

        method = item.get("methodology", {})
        url = method.get("url") or ""
        name = item.get("methodologyName") or ""
        parsed = urlsplit(url)
        if parsed.scheme != "https" or parsed.hostname != "www.sse.com.cn":
            fail("non-official SSE URL: " + code)
        if not name.startswith("/market/sseindex/") or parsed.path != name:
            fail("SSE catalogue path and PDF URL mismatch: " + code)
        if not re.fullmatch(r"[0-9a-fA-F]{64}", method.get("sha256") or ""):
            fail("invalid SHA-256: " + code)
        if not isinstance(method.get("bytes"), int) or method["bytes"] <= 0:
            fail("invalid PDF byte length: " + code)

        status = method.get("status")
        if status == "version_found":
            version = method.get("version")
            if not re.fullmatch(r"V[0-9]+\.[0-9]+", version or ""):
                fail("invalid explicit PDF version marker: " + code)
            if not isinstance(method.get("page"), int) or method["page"] < 1:
                fail("missing PDF page: " + code)
            excerpt = method.get("excerpt") or ""
            if "版本号" + version not in excerpt:
                fail("excerpt does not contain the explicit version marker: " + code)
            canonical_version = "版本号" + version
            if target.get("methodologyVersion") not in (None, canonical_version):
                fail("canonical version conflict: " + code)
            target["methodologyVersion"] = canonical_version
            found += 1
        elif status == "no_version_marker":
            if method.get("version") is not None or method.get("page") is not None or method.get("excerpt") is not None:
                fail("no-version row contains a version/page/excerpt: " + code)
            if not method.get("error"):
                fail("no-version row has no failure reason: " + code)
            if target.get("methodologyVersion") is not None:
                fail("no-version row unexpectedly has a canonical version: " + code)
            no_marker += 1
        else:
            fail("unexpected probe status for " + code + ": " + str(status))

        evidence = {
            "source": SOURCE,
            "catalogueUrl": probe["source"]["catalogue_url"],
            "methodologyName": name,
            "status": status,
            "url": url,
            "sha256": method["sha256"],
            "bytes": method["bytes"],
            "page": method.get("page"),
            "excerpt": method.get("excerpt"),
            "version": method.get("version"),
            "error": method.get("error"),
            "probedAt": probe["probed_at"],
        }
        previous = target.get("methodologyFallback")
        if previous is not None and previous != evidence:
            fail("existing fallback evidence differs; manual reconciliation required: " + code)
        target["methodologyFallback"] = evidence

    if found != 19 or no_marker != 4:
        fail("expected 19 explicit versions and 4 no-version markers")
    success_count = sum(1 for item in codes.values() if item.get("methodologyVersion") is not None)
    attempts = result["summary"].get("methodologyAttempts")
    if attempts != 412 or success_count != 70:
        fail("expected 412 unique attempts and 70 explicit versions")

    summary = result["summary"]
    summary["methodologyVersion"] = success_count
    summary["methodologyFailures"] = attempts - success_count
    summary["methodologyFallbackAttempts"] = 23
    summary["methodologyFallbackVersionFound"] = found
    summary["methodologyFallbackNoVersionMarker"] = no_marker
    result["methodologyFallbackBatch"] = {
        "source": SOURCE,
        "catalogueUrl": probe["source"]["catalogue_url"],
        "catalogueHttpStatus": probe["source"]["catalogue_http_status"],
        "probedAt": probe["probed_at"],
        "candidateCount": 23,
        "processedCount": 23,
        "versionFound": found,
        "noVersionMarker": no_marker,
        "http403429": 0,
    }
    return result


def main():
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--write", action="store_true", help="write the validated canonical evidence file")
    group.add_argument("--check", action="store_true", help="check that the canonical file equals the expected merge")
    args = parser.parse_args()
    expected = build_expected()
    if args.write:
        BASE_PATH.write_text(json.dumps(expected, ensure_ascii=False, indent=1) + chr(10), encoding="utf-8")
        print("PASS: wrote methodologyVersion 70/498; 19 fallback versions; 4 no-version records")
        return
    current = json.loads(BASE_PATH.read_text(encoding="utf-8"))
    if current != expected:
        fail("canonical coverage_completion.json does not contain the exact validated SSE merge; run --write")
    print("PASS: canonical methodologyVersion 70/498; 19 fallback versions; 4 no-version records")


if __name__ == "__main__":
    main()
