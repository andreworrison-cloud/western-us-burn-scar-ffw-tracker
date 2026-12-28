#!/usr/bin/env python3
"""Audit FFW/FFS lifecycles for formal FFE declarations; never edit the FFW archive."""
import argparse
import concurrent.futures
import hashlib
import io
import json
import re
from urllib.request import Request, urlopen
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zipfile import ZipFile
from fetch_iem_burn_scar_ffw import AFOS, OFFICES, ROOT, START, bulletin_geometry, merged_geometry, download, iso, minute, utc, vtime
from burn_language import analyze_segment

VERSION = 1
VTEC = re.compile(r"/O\.([A-Z]{3})\.K([A-Z]{3})\.FF\.W\.(\d{4})\.(\d{6}T\d{4}Z)-(\d{6}T\d{4}Z)/")
PIL = re.compile(r"(FF[WS][A-Z]{3})_(\d{12})(?:[^/]*)\.txt$")
ACTIVE = {"NEW", "CON", "EXT", "EXA", "EXB", "COR"}
HEADLINE = re.compile(r"^[ \t]*(?:[*.]+[ \t]*)?(?:THIS\s+IS\s+)?(?:AN?\s+)?FLASH\s+FLOOD\s+EMERGENCY\s+(?:FOR|CONTINUES\s+FOR|REMAINS\s+IN\s+EFFECT\s+FOR)\b[^\n]*", re.I | re.M)
CATASTROPHIC = re.compile(r"^[ \t]*FLASH\s+FLOOD\s+DAMAGE\s+THREAT[. :\t\n]+CATASTROPHIC\b", re.I | re.M)
NONDECLARATION = re.compile(r"\b(?:CANCEL(?:LED|ED|S|LATION)|EXPIRED|HAS\s+ENDED|NO\s+LONGER\s+IN\s+EFFECT)\b", re.I)
CONTINUATION = re.compile(r"FLASH\s+FLOOD\s+EMERGENCY\s+(?:CONTINUES|REMAINS)", re.I)

def declaration(segment):
    """Only a formal declaration or catastrophic damage tag qualifies."""
    heads = [m.group(0).strip() for m in HEADLINE.finditer(segment)
             if not NONDECLARATION.search(m.group(0))]
    tag = CATASTROPHIC.search(segment)
    if not heads and not tag:
        return None
    evidence = (heads[0] if heads else tag.group(0)).strip(" .")
    return {"evidence": re.sub(r"\s+", " ", evidence)[:300],
            "evidence_type": "headline+catastrophic" if heads and tag else "headline" if heads else "catastrophic",
            "continuation_wording": bool(heads and CONTINUATION.search(heads[0])),
            "postfire_text": bool(analyze_segment(segment))}

def retrieve(start, end):
    payload = download(AFOS, {"pil": ",".join(prefix + w for prefix in ("FFW","FFS") for w in OFFICES),
                              "sdate": minute(start), "edate": minute(end), "fmt":"zip", "limit":9999})
    with ZipFile(io.BytesIO(payload)) as z:
        capped = len(z.infolist()) >= 9999
    if capped:
        mid = (start+(end-start)/2).replace(second=0,microsecond=0)
        if not start < mid < end: raise RuntimeError("IEM AFOS cap in minute interval")
        return retrieve(start,mid)+retrieve(mid,end)
    return [payload]

def window_list(start,end):
    while start < end:
        stop = min(end, datetime(start.year+1,1,1,tzinfo=timezone.utc))
        yield start,stop
        start=stop

def parse_products(payloads, start, end):
    # Sort on archive timestamps, not ZIP order. Keep duplicate same-minute corrections.
    products=[]
    seen=set()
    for payload in payloads:
        with ZipFile(io.BytesIO(payload)) as z:
            if z.testzip() is not None: raise RuntimeError("Corrupt AFOS ZIP")
            for item in z.infolist():
                fid=PIL.fullmatch(item.filename)
                if not fid or fid[1][3:] not in OFFICES: raise ValueError(f"Unexpected AFOS filename {item.filename}")
                when=datetime.strptime(fid[2],"%Y%m%d%H%M").replace(tzinfo=timezone.utc)
                if not start<=when<=end: continue
                raw=z.read(item)
                key=(fid[1], when, hashlib.sha256(raw).digest())
                if key in seen: continue
                seen.add(key)
                text=raw.decode("latin-1").replace("\r","")
                if fid[1] not in text: raise ValueError(f"AFOS header missing: {item.filename}")
                products.append((when,item.filename,fid[1],text))
    return sorted(products, key=lambda q:(q[0],q[1]))

def scan(features, products, end):
    by_key=defaultdict(list); records={}; diagnostic=Counter()
    for f in features:
        p=f["properties"]; uid=p["event_uid"]; issued=utc(p["issued_utc"])
        expiry=utc(p["expired_utc"]) if p.get("expired_utc") else issued+timedelta(hours=24)
        r={"initial_seen":False, "products_seen":0, "issued_utc":p["issued_utc"],
           "initial_expiry_utc":p.get("expired_utc"), "last_product_utc":None, "lifecycle_end_utc":iso(expiry),
           "declaration":None, "ambiguous_evidence":False}
        records[uid]=r
        by_key[(p["wfo"],int(p["etn"]))].append((uid,issued,r))
    for when,filename,pil,text in products:
        for segment in re.split(r"^\s*\$\$\s*$",text,flags=re.M):
            tags=list(VTEC.finditer(segment))
            if not tags: continue
            # If a statement contains multiple distinct active event IDs, don't attach an
            # emergency headline to multiple events without a clear segment-level association.
            active_keys={(m[2],m[3]) for m in tags if m[1] in ACTIVE}
            evidence=declaration(segment) if active_keys else None
            for m in tags:
                action,office,etn,start,s_end=m.groups()
                if office!=pil[3:]: continue
                matches=[]
                for uid,issued,r in by_key.get((office,int(etn)),[]):
                    if action=="NEW":
                        if vtime(start,when)!=issued: continue
                    else:
                        # Prior/new-year ETNs can overlap; follow the actual chronological
                        # interval and the evolving expiry, not the filename's calendar year.
                        if when < issued-timedelta(minutes=5) or when > utc(r["lifecycle_end_utc"])+timedelta(minutes=30): continue
                    matches.append((uid,issued,r))
                if len(matches)>1 and not start.startswith("000000"):
                    exact=[x for x in matches if x[1]==vtime(start,when)]
                    if len(exact)==1: matches=exact
                if len(matches)!=1:
                    if len(matches)>1 and evidence:
                        diagnostic["ambiguous_vtec"]+=1
                        for _,_,candidate in matches:candidate["ambiguous_evidence"]=True
                    continue
                uid,issued,r=matches[0]
                r["products_seen"]+=1
                r["last_product_utc"]=iso(when)
                if action=="NEW": r["initial_seen"]=True
                if action in ACTIVE and not s_end.startswith("000000"):
                    expiry=vtime(s_end,when)
                    if expiry>=when and expiry>utc(r["lifecycle_end_utc"]):r["lifecycle_end_utc"]=iso(expiry)
                # CAN/EXP can be partial-county cancellations in a multisegment product;
                # do not shorten an active event's latest known expiration based on them.
                if not evidence or action not in ACTIVE: continue
                if len(active_keys)!=1:
                    diagnostic["ambiguous_segment"]+=1
                    r["ambiguous_evidence"]=True
                    continue
                current=r["declaration"]
                geom=bulletin_geometry(segment)
                stage="initial" if action=="NEW" else "follow_up"
                if current is None or when<utc(current["declared_utc"]):
                    r["declaration"]={**evidence, "declared_utc":iso(when), "action":action,
                            "stage":stage, "delay_minutes":0 if stage=="initial" else max(0,round((when-issued).total_seconds()/60)),
                            "product_pil":pil, "product_filename":filename, "vtec":m[0],
                            "geometry":geom, "geometry_source":"Declaration LAT...LON" if geom else "Unavailable"}
                elif when==utc(current["declared_utc"]):
                    if geom:
                        current["geometry"]=merged_geometry([current["geometry"],geom])
                        current["geometry_source"]="Declaration LAT...LON"
                    current["postfire_text"] |= evidence["postfire_text"]
    for uid,r in records.items():
        if r["declaration"]: r["status"]="confirmed"
        elif r.get("ambiguous_evidence"): r["status"]="ambiguous_pending"
        elif not r["initial_seen"]: r["status"]="initial_unverified"
        elif utc(r["lifecycle_end_utc"])>end: r["status"]="open"
        else: r["status"]="no_declaration_found"
    return records,dict(diagnostic)

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--backfill",action="store_true")
    ap.add_argument("--cached-annual-dir",type=Path,help="Local audit only: use already retrieved annual AFOS ZIPs")
    args=ap.parse_args()
    data=ROOT/"data"; archive=(data/"burn_scar_polygons.geojson").read_bytes()
    metadata=json.loads((data/"metadata.json").read_text()); digest=hashlib.sha256(archive).hexdigest()
    if digest!=metadata["geojson_sha256"]:raise RuntimeError("Warning snapshot hash mismatch")
    features=json.loads(archive)["features"]; end=utc(metadata["checked_through_utc"])
    output=data/"ffe_context.json"
    previous=json.loads(output.read_text()) if output.exists() else {}
    full=args.backfill or args.cached_annual_dir or previous.get("schema_version")!=VERSION
    if not full:
        last=utc(previous["checked_through_utc"])
        if end<last:raise RuntimeError("Archive check moved backward")
        if end==last and previous.get("archive_sha256")==digest:
            print("FFE context already current"); return
    old=previous.get("records",{}) if not full else {}
    start=START if full else max(START,min(end-timedelta(days=7),last-timedelta(days=1)))
    # If a historical warning was newly introduced or corrected, include its initial
    # issuance window. Otherwise follow the rolling overlap, including active long-lived events.
    if not full:
        for f in features:
            p=f["properties"]; r=old.get(p["event_uid"])
            if not r or r.get("issued_utc")!=p["issued_utc"] or r.get("initial_expiry_utc")!=p.get("expired_utc") or r.get("status")=="open":
                start=min(start,max(START,utc(p["issued_utc"])-timedelta(days=1)))
    selected=[f for f in features if utc(f["properties"]["issued_utc"])>=start]
    # Expand to entire days/years with annual chunks; do not reinterpret unscanned events.
    windows=list(window_list(start,end))
    def ingest(window):
        a,b=window
        if args.cached_annual_dir:
            payload=[(args.cached_annual_dir/f"{a.year}.zip").read_bytes()]
        else: payload=retrieve(a,b)
        products=parse_products(payload,a,b)
        print(f"{minute(a)} — {minute(b)}: {len(products)} FFW/FFS products",flush=True)
        return products
    with concurrent.futures.ThreadPoolExecutor(max_workers=4 if full else 2) as pool:
        products=[p for chunk in pool.map(ingest,windows) for p in chunk]
    products=list(dict.fromkeys(products))
    records,diagnostics=scan(selected,sorted(products,key=lambda q:(q[0],q[1])),end)
    current_ids={f["properties"]["event_uid"] for f in features}
    new={uid:r for uid,r in old.items() if uid in current_ids and uid not in records}
    new.update(records)
    if set(new)!=current_ids:raise RuntimeError("FFE context event coverage mismatch")
    # Never silently discard prior positive evidence (or a verified initial warning)
    # due to a partial source response during a routine refresh.
    for uid,prev in previous.get("records",{}).items():
        if uid not in new: continue
        if prev.get("declaration") and not new[uid].get("declaration"):
            raise RuntimeError(f"Previously confirmed FFE not recovered: {uid}")
        if prev.get("initial_seen") and not new[uid].get("initial_seen"):
            raise RuntimeError(f"Previously verified initial warning missing: {uid}")
    # Independent IEM emergency-index QA. Unofficial automated flags are
    # comparison evidence, not a substitute for an official declaration.
    index_check={"status":"unavailable","source":"https://mesonet.agron.iastate.edu/api/1/nws/emergencies.geojson"}
    try:
        req=Request(index_check["source"],headers={"User-Agent":"Western-Burn-Scar-FFW-Tracker/1.0","Accept":"application/json"})
        with urlopen(req,timeout=40) as response:index=json.load(response)
        if index.get("type")!="FeatureCollection" or not index.get("features"):
            raise ValueError("Invalid IEM emergency index")
        flagged={f'{p["wfo"]}-{p["year"]}-{int(p["eventid"]):04d}' for f in index["features"]
                 if (p:=f["properties"])["phenomena"]=="FF" and p["significance"]=="W"}
        flagged &= current_ids
        confirmed={uid for uid,r in new.items() if r["declaration"]}
        only_index=sorted(flagged-confirmed)
        # Index-only cases are pending, not false negatives.
        for uid in only_index:
            new[uid]["status"]="index_only_pending"
        for uid,r in new.items():
            if r["status"]=="index_only_pending" and uid not in flagged:
                r["status"]="ambiguous_pending" if r.get("ambiguous_evidence") else "no_declaration_found" if r["initial_seen"] and utc(r["lifecycle_end_utc"])<=end else "initial_unverified" if not r["initial_seen"] else "open"
        index_check.update(status="checked",matched=len(flagged&confirmed),index_only=only_index,
                           declaration_only=sorted(confirmed-flagged),checked_utc=iso(datetime.now(timezone.utc)))
    except Exception as e: print(f"IEM emergency-index comparison unavailable: {e}",flush=True)
    counts=dict(Counter(r["status"] for r in new.values()))
    if features and sum(r["initial_seen"] for r in new.values())<0.8*len(features):
        raise RuntimeError(f"Initial warning cross-check below 80%: {counts}")
    snapshot={"schema_version":VERSION,"checked_utc":iso(datetime.now(timezone.utc)),
              "checked_through_utc":iso(end),"archive_sha256":digest,"archive_start":metadata["archive_start"],
              "backfill_utc":iso(datetime.now(timezone.utc)) if full else previous["backfill_utc"],
              "source":"IEM AFOS FFW + FFS, operational FF.W VTEC; formal declaration / catastrophic damage tag",
              "source_url":"https://mesonet.agron.iastate.edu/wx/afos/","records":new,"counts":counts,
              "index_check":index_check,
              "last_scan":{"from":iso(start),"through":iso(end),"products":len(products),"events":len(records),"diagnostics":diagnostics}}
    tmp=output.with_suffix(".tmp");tmp.write_text(json.dumps(snapshot,separators=(",",":"),ensure_ascii=False,allow_nan=False)+"\n");tmp.replace(output)
    print(f"FFE context: {counts}; diagnostic {diagnostics}",flush=True)

if __name__=="__main__":
    main()
