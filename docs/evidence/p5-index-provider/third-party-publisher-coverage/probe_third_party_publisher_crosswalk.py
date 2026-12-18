#!/usr/bin/env python3
"""Validate curated third-party publisher candidates against frozen exchange evidence.
No network requests. Output only review candidates; never modify canonical coverage.
"""
import json
import os
import sys
sys.dont_write_bytecode = True
HERE=os.path.dirname(os.path.abspath(__file__))
ROOT=os.path.abspath(os.path.join(HERE,"..","..","..",".."))
BASE=os.path.join(ROOT,"docs/evidence/p5-index-provider/coverage_by_code.json")
SSE=os.path.join(ROOT,"docs/evidence/p5-index-provider/raw/sse_fund_list_page1_20261212.json")
SZSE=os.path.join(ROOT,"docs/evidence/p5-index-provider/raw/szse_etf_nhzs_pairs_20261212.json")
REG=os.path.join(HERE,"publisher_candidates.json")
OUT=os.path.join(HERE,"publisher_crosswalk_candidates.json")

def main():
    with open(BASE,encoding="utf-8") as f: base=json.load(f)
    with open(SSE,encoding="utf-8") as f: sse=json.load(f)
    with open(SZSE,encoding="utf-8") as f: szse=json.load(f)
    with open(REG,encoding="utf-8") as f: registry=json.load(f)
    unresolved=set(base["coverage"]["unresolved_codes"])
    if len(base.get("codes",{}))!=498 or len(unresolved)!=86:
        raise ValueError("canonical input denominator changed")
    smap={}
    for row in sse.get("pageHelp",{}).get("data",[]):
        code=str(row.get("INDEX_CODE") or "").strip().upper()
        if code:
            smap.setdefault(code,[]).append({"exchange":"SSE","fundCode":str(row.get("fundCode") or ""),
                "indexName":str(row.get("INDEX_NAME") or "").strip(),
                "sourceFile":"docs/evidence/p5-index-provider/raw/sse_fund_list_page1_20261212.json",
                "sourceFields":["INDEX_CODE","INDEX_NAME"]})
    zmap={}
    for row in szse:
        if not isinstance(row,list) or len(row)<2: continue
        v=str(row[1] or "").strip()
        if not v: continue
        parts=v.split(None,1); code=parts[0].upper()
        zmap.setdefault(code,[]).append({"exchange":"SZSE","fundCode":str(row[0]),
            "indexName":parts[1].strip() if len(parts)>1 else "",
            "sourceFile":"docs/evidence/p5-index-provider/raw/szse_etf_nhzs_pairs_20261212.json",
            "sourceFields":["ETF code","nhzs"]})
    out=[]; seen=set()
    for item in registry["candidates"]:
        code=item["indexCode"]
        if code in seen: raise ValueError("duplicate "+code)
        seen.add(code)
        if code not in unresolved: raise ValueError(code+" not canonical unresolved")
        rows=smap.get(code,[])+zmap.get(code,[])
        if not rows: raise ValueError(code+" missing exchange evidence")
        names={r["indexName"] for r in rows if r["indexName"]}
        expected=set(item.get("expectedExchangeNames",[]))
        if expected and not names.intersection(expected): raise ValueError(code+" name mismatch")
        if not expected and not item.get("allowBareExchangeCode"): raise ValueError(code+" missing explicit bare-code rule")
        out.append({"indexCode":code,"indexProviderCandidate":item["provider"],
            "publisherUrl":item["publisherUrl"],"publisherEvidenceSummary":item["publisherEvidenceSummary"],
            "exchangeEvidence":rows,"candidateStatus":"REQUIRES_REVIEW_NOT_CANONICAL"})
    result={"task":"p5-third-party-index-provider-crosswalk-candidates",
        "canonicalDenominator":498,"canonicalProviderUnresolved":len(unresolved),
        "candidateCount":len(out),"remainingUnresolved":len(unresolved)-len(out),
        "method":"exact exchange code match plus official publisher source; no prefix inference",
        "productionChanged":False,"canonicalCoverageFileModified":False,"candidates":out}
    with open(OUT,"w",encoding="utf-8") as f: json.dump(result,f,ensure_ascii=False,indent=1)
    print(json.dumps({k:result[k] for k in ("canonicalDenominator","canonicalProviderUnresolved","candidateCount","remainingUnresolved")},ensure_ascii=False,indent=1))

if __name__=="__main__": main()
