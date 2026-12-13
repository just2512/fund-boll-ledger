#!/usr/bin/env python3
"""Validate and merge official third-party publisher evidence into canonical P5 coverage."""
import argparse, json
from copy import deepcopy
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[4]
BASE = ROOT / "docs/evidence/p5-index-provider/field-completion/coverage_completion.json"
CANDIDATES = ROOT / "docs/evidence/p5-index-provider/third-party-publisher-coverage/publisher_candidates.json"
REVIEW = ROOT / "docs/evidence/p5-index-provider/third-party-publisher-coverage/publisher_official_source_verification.json"
HOSTS = {"msci.com","www.msci.com","hsi.com.hk","www.hsi.com.hk","indexes.nasdaq.com","www.spglobal.com","spglobal.com","stoxx.com","www.stoxx.com","live.euronext.com","b3.com.br","www.b3.com.br","indexes.nikkei.co.jp","www.jpx.co.jp","cloud-qa-researchportal.ftserussell.com"}

def reject(message):
    raise SystemExit("REJECT: " + message)

def validate_url(url, code):
    p = urlsplit(url or "")
    if p.scheme != "https" or p.hostname not in HOSTS:
        reject("unapproved official URL for " + code)

def build():
    base = json.loads(BASE.read_text(encoding="utf-8"))
    cands = json.loads(CANDIDATES.read_text(encoding="utf-8"))
    review = json.loads(REVIEW.read_text(encoding="utf-8"))
    result = deepcopy(base)
    codes = result.get("codes", {})
    # Revoke legacy price_return values inferred only from index-name wording.
    # The execution handbook requires explicit price/total/net return evidence.
    revoked_legacy_return_type = int(result.get("summary", {}).get("returnTypePriorHeuristicRevoked", 0))
    revoked_this_run = 0
    for entry in codes.values():
        evidence = entry.get("returnTypeEvidence")
        if entry.get("returnType") == "price_return" and isinstance(evidence, str) and evidence.startswith("official index full name: "):
            entry["returnType"] = None
            entry["returnTypeEvidence"] = None
            revoked_this_run += 1
    # Accept either the untouched main baseline (412 rows to revoke) or the
    # already-merged canonical target (0 rows left, summary records 412 revoked).
    if revoked_this_run == 412:
        revoked_legacy_return_type = 412
    elif revoked_this_run != 0 or revoked_legacy_return_type != 412:
        reject("expected 412 legacy inferences either present or already revoked; found=" + str(revoked_this_run) + ", recorded=" + str(revoked_legacy_return_type))
    cmap = {x["indexCode"]: x for x in cands.get("candidates", [])}
    entries = review.get("verified", [])
    deferred = review.get("deferred", [])
    if len(codes) != 498 or len(cmap) != 23 or len(entries) != 20:
        reject("denominator/candidate/verified count mismatch")
    if {x["code"] for x in deferred} != {"CBA08201","CBA21801","CBC00702"}:
        reject("unexpected unresolved code set")
    for item in entries:
        code = item["code"]
        target, candidate = codes.get(code), cmap.get(code)
        if target is None or candidate is None:
            reject("canonical/candidate code missing: " + code)
        if candidate.get("provider") != item["candidateProvider"]:
            reject("candidate provider mismatch: " + code)
        if target.get("indexProvider") not in (None, item["provider"]):
            reject("provider overwrite refused: " + code)
        validate_url(item.get("providerUrl"), code)
        validate_url(item.get("identityUrl"), code)
        ev = {
            "provider": item["provider"], "role": item["role"],
            "providerEvidenceUrl": item["providerUrl"], "identityEvidenceUrl": item["identityUrl"],
            "publisherCode": item.get("publisherCode"), "codeMapping": item["codeMapping"],
            "providerExcerpt": item["providerExcerpt"], "identityExcerpt": item["identityExcerpt"],
            "officialPublisherProbeStatus": item["probeStatus"], "reviewedAt": review["reviewedAt"],
            "sourceReviewPath": "docs/evidence/p5-index-provider/third-party-publisher-coverage/publisher_official_source_verification.json",
        }
        if target.get("providerEvidence") not in (None, ev):
            reject("provider evidence conflict: " + code)
        target["indexProvider"] = item["provider"]
        target["providerEvidence"] = ev
        rt = item.get("returnType")
        if rt:
            re = item.get("returnEvidence", {})
            validate_url(re.get("url"), code)
            marker, excerpt = (re.get("marker") or "").lower(), (re.get("excerpt") or "").lower()
            token = "total return" if rt == "total_return" else "price return" if rt == "price_return" else None
            if not token or token not in marker or token not in excerpt:
                reject("no explicit return-type evidence: " + code)
            if target.get("returnType") not in (None, rt):
                reject("returnType overwrite refused: " + code)
            ev_rt = {"sourceUrl":re["url"],"explicitType":rt,"marker":re["marker"],"excerpt":re["excerpt"],"reviewedAt":review["reviewedAt"],"sourceReviewPath":"docs/evidence/p5-index-provider/third-party-publisher-coverage/publisher_official_source_verification.json"}
            if target.get("returnTypeEvidence") not in (None, ev_rt):
                reject("returnType evidence conflict: " + code)
            target["returnType"], target["returnTypeEvidence"] = rt, ev_rt
    pc = sum(x.get("indexProvider") is not None for x in codes.values())
    rc = sum(x.get("returnType") is not None for x in codes.values())
    mc = sum(x.get("methodologyVersion") is not None for x in codes.values())
    if (pc, rc, mc) != (432, 6, 70):
        reject(f"coverage totals mismatch: provider={pc}, returnType={rc}, methodology={mc}")
    s = result["summary"]
    s.update({"provider_resolved":pc,"provider_unresolved":len(codes)-pc,"returnType":rc,"thirdPartyProviderCandidates":23,"thirdPartyProviderVerified":20,"thirdPartyProviderDeferred":3,"thirdPartyReturnTypeVerified":6,"returnTypePriorHeuristicRevoked":revoked_legacy_return_type})
    result["thirdPartyProviderBatch"] = {"reviewedAt":review["reviewedAt"],"sourceReviewPath":"docs/evidence/p5-index-provider/third-party-publisher-coverage/publisher_official_source_verification.json","candidateCount":23,"providerConfirmed":20,"providerDeferred":3,"returnTypeConfirmed":6,"returnTypePriorHeuristicRevoked":revoked_legacy_return_type,"noWafBypass":True,"canonicalProviderResolved":pc,"canonicalProviderUnresolved":len(codes)-pc,"canonicalReturnType":rc}
    return result

def main():
    p=argparse.ArgumentParser()
    g=p.add_mutually_exclusive_group()
    g.add_argument("--write",action="store_true")
    g.add_argument("--check",action="store_true")
    a=p.parse_args()
    expected=build()
    if a.write:
        BASE.write_text(json.dumps(expected,ensure_ascii=False,indent=1)+chr(10),encoding="utf-8")
        print("PASS: provider 432/498; explicit returnType 6/498; methodologyVersion 70/498")
        return
    if json.loads(BASE.read_text(encoding="utf-8")) != expected:
        reject("canonical coverage differs from validated evidence merge; run --write")
    print("PASS: provider 432/498; explicit returnType 6/498; methodologyVersion 70/498")

if __name__ == "__main__":
    main()
