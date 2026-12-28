"""Build warning-linked wildfire perimeter context; do not infer a burn's recovery.
The existing warning archive is read-only. Publish only a complete successful snapshot.
"""
import argparse
import concurrent.futures
import datetime as dt
import hashlib
import json
import pathlib
import re
import time
import unicodedata
import urllib.parse
import urllib.request
from collections import defaultdict

from shapely.geometry import shape, mapping
from shapely import force_2d, make_valid
from shapely.errors import GEOSException
from shapely.ops import unary_union

ROOT = pathlib.Path(__file__).resolve().parents[1]
ARCHIVE = ROOT / "data/burn_scar_polygons.geojson"
OUTPUT = ROOT / "data/fire_context.json"
SOURCES = {
    "MTBS": dict(url="https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MTBS_01/MapServer/63",
                 fields="objectid,fire_id,fire_name,year,startmonth,startday,fire_type,irwinid",
                 oid="objectid", name="fire_name", where="fire_type = 'Wildfire'",
                 label="USFS/USGS MTBS burned-area boundaries", basis="Reported ignition date"),
    "WFIGS": dict(url="https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters/FeatureServer/0",
                  fields="OBJECTID,poly_IncidentName,attr_IncidentName,attr_FireDiscoveryDateTime,attr_IncidentTypeCategory,poly_IRWINID,attr_IrwinID,poly_DateCurrent",
                  oid="OBJECTID", name="poly_IncidentName", where="attr_IncidentTypeCategory = 'WF'",
                  label="NIFC WFIGS interagency wildfire perimeters", basis="Reported discovery date"),
}

def normalize(name):
    value = unicodedata.normalize("NFKD", str(name or "")).encode("ascii", "ignore").decode().upper()
    value = re.sub(r"[^A-Z0-9]+", " ", value).strip()
    return re.sub(r"\s+(?:BURN SCAR|FIRE SCAR|WILDFIRE|FIRE)$", "", value).strip()

def query(source, **params):
    params.setdefault("f", "json")
    url = SOURCES[source]["url"] + "/query"
    payload = urllib.parse.urlencode(params).encode()
    # Keep GET batches short to respect ArcGIS and proxy URL limits.
    request = urllib.request.Request(url + "?" + payload.decode(), headers={"User-Agent":"WPC-burn-scar-tracker/1.0"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=100) as response:
                result = json.load(response)
            if result.get("error"):
                raise RuntimeError(str(result["error"]))
            return result
        except Exception:
            if attempt == 2:
                print(f"{source} query failed ({len(payload)} bytes): {str(params)[:200]}", flush=True)
                raise
            time.sleep(2 ** attempt)

def batches(xs, n):
    for i in range(0, len(xs), n):
        yield xs[i:i+n]

def polygonal(geometry):
    """Extract usable polygonal area and discard collapsed line/point artifacts."""
    g = force_2d(shape(geometry))
    if g.geom_type not in ("Polygon", "MultiPolygon", "GeometryCollection"):
        return None
    try:
        if not g.is_valid:
            g = make_valid(g, method="structure", keep_collapsed=False)
    except GEOSException:
        g = g.buffer(0)
    if g.geom_type == "GeometryCollection":
        parts = [p for p in g.geoms if p.geom_type in ("Polygon","MultiPolygon") and p.area > 0]
        if not parts:
            return None
        g = unary_union(parts)
    if g.geom_type not in ("Polygon","MultiPolygon") or g.is_empty or not g.is_valid or g.area <= 0:
        return None
    return g

def get_candidates(source, names):
    s = SOURCES[source]
    # Scan lightweight metadata in the western domain before requesting polygons.
    spatial = dict(geometry="-127,27,-96,51", geometryType="esriGeometryEnvelope",
                   inSR=4326, spatialRel="esriSpatialRelIntersects")
    ids = query(source, where=s["where"], returnIdsOnly="true", **spatial).get("objectIds")
    if not ids:
        raise RuntimeError(f"{source}: no perimeter IDs returned")
    ids = sorted(set(ids))
    def metadata_batch(batch):
        j = query(source, objectIds=",".join(map(str,batch)), outFields=s["fields"], returnGeometry="false")
        attrs = [f["attributes"] for f in j.get("features", [])]
        if {a[s["oid"]] for a in attrs} != set(batch):
            raise RuntimeError(f"{source}: incomplete metadata batch")
        return [a for a in attrs if names.intersection(candidate_names(source,a))]
    # Paged metadata avoids oversize query strings, with complete ID validation.
    def metadata_page(offset):
        j = query(source, where=s["where"], outFields=s["fields"], returnGeometry="false",
                  orderByFields=s["oid"]+" ASC", resultOffset=offset, resultRecordCount=1000, **spatial)
        return [f["attributes"] for f in j.get("features",[])]
    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
            metadata = [a for part in pool.map(metadata_page, range(0,len(ids),1000)) for a in part]
        if len(metadata)!=len(ids) or {a[s["oid"]] for a in metadata} != set(ids):
            raise RuntimeError("Source changed during metadata scan")
        candidates = [a for a in metadata if names.intersection(candidate_names(source,a))]
    except Exception as exc:
        print(f"{source}: paged metadata scan incomplete; using ID batches: {exc}",flush=True)
        with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
            candidates = [a for part in pool.map(metadata_batch, list(batches(ids, 400 if source == "MTBS" else 120))) for a in part]
    print(f"{source}: {len(ids)} domain records; {len(candidates)} name candidates", flush=True)
    candidate_ids = [a[s["oid"]] for a in candidates]
    def geo_batch(batch):
        j = query(source, objectIds=",".join(map(str,batch)), outFields=s["fields"], f="geojson",
                  returnGeometry="true", outSR=4326, maxAllowableOffset=0.0002, geometryPrecision=5)
        features = j.get("features", [])
        if {f["properties"][s["oid"]] for f in features} != set(batch):
            if len(batch) > 1:
                mid = len(batch)//2
                return geo_batch(batch[:mid]) + geo_batch(batch[mid:])
            raise RuntimeError(f"{source}: missing perimeter {batch}")
        return features
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        raw = [f for part in pool.map(geo_batch, list(batches(candidate_ids, 35))) for f in part]
    items = []
    skipped_geometry = skipped_date = 0
    for f in raw:
        a = f["properties"]
        try:
            g = polygonal(f["geometry"]) if f.get("geometry") else None
        except (GEOSException, ValueError, TypeError, KeyError):
            g = None
        if g is None:
            skipped_geometry += 1
            continue
        try:
            if source == "MTBS":
                start = dt.date(int(a["year"]), int(a["startmonth"]), int(a["startday"]))
                start_time = None
                irwin = a.get("irwinid")
                ident = a.get("fire_id") or a[s["oid"]]
                version = 0
            else:
                start_time = dt.datetime.fromtimestamp(a["attr_FireDiscoveryDateTime"]/1000, dt.timezone.utc)
                start = start_time.date()
                irwin = a.get("attr_IrwinID") or a.get("poly_IRWINID")
                ident = a[s["oid"]]
                version = a.get("poly_DateCurrent") or 0
        except (TypeError, ValueError, KeyError, OverflowError):
            skipped_date += 1
            continue
        items.append(dict(id=f"{source}:{ident}", name=a.get(s["name"]) or a.get("attr_IncidentName"),
                          aliases=candidate_names(source,a), start=start, start_time=start_time,
                          irwin=str(irwin or "").strip("{}").lower(), version=version, source=source,
                          geometry=g, object_id=a[s["oid"]]))
    if candidates and not items:
        raise RuntimeError(f"{source}: candidate geometries/dates were unusable")
    print(f"{source}: {len(items)} usable; {skipped_geometry} unusable geometry; {skipped_date} missing/invalid start date",flush=True)
    return items, dict(label=s["label"], url=s["url"], date_basis=s["basis"],
                       domain_records=len(ids), name_candidates=len(candidates), usable_candidates=len(items),
                       unusable_geometry=skipped_geometry, unusable_date=skipped_date)

def candidate_names(source,a):
    s = SOURCES[source]
    return {normalize(a.get(s["name"])), normalize(a.get("attr_IncidentName"))} - {""}

def dedupe(candidates):
    # IRWIN or same-year, overlapping footprint and date agreement; otherwise retain ambiguity.
    groups = []
    for c in sorted(candidates, key=lambda x: (x["source"] != "MTBS", -x["version"], x["id"])):
        for group in groups:
            if any(same_fire(c, other) for other in group):
                group.append(c)
                break
        else:
            groups.append([c])
    return groups

def same_fire(a,b):
    if a["irwin"] and a["irwin"] == b["irwin"]:
        return True
    if not a["aliases"].intersection(b["aliases"]) or abs((a["start"]-b["start"]).days)>7:
        return False
    g,h = a["geometry"],b["geometry"]
    return g.intersects(h) and g.intersection(h).area / min(g.area,h.area) >= 0.3

def match_archive(archive, candidates):
    by_name = defaultdict(list)
    for c in candidates:
        for n in c["aliases"]:
            by_name[n].append(c)
    fires, links, status = {}, {}, {}
    for f in archive["features"]:
        p = f["properties"]; uid = p["event_uid"]
        names = p.get("burn_scars") or []
        if not names or not f.get("geometry"):
            status[uid] = "no_name" if not names else "no_geometry"
            continue
        try:
            when = dt.datetime.fromisoformat(p["issued_utc"].replace("Z","+00:00"))
            warning = polygonal(f["geometry"])
            if warning is None:
                raise ValueError("No polygonal warning area")
        except Exception:
            status[uid] = "no_geometry"; continue
        matched, ambiguous, unmatched = set(), False, False
        for name in names:
            pool = []
            for c in by_name.get(normalize(name), []):
                if c["start"] > when.date() or (c["start_time"] and c["start_time"] > when):
                    continue
                g = c["geometry"]
                if warning.intersects(g) and warning.intersection(g).area > 0:
                    pool.append(c)
            groups = dedupe(pool)
            if len(groups) != 1:
                ambiguous |= len(groups)>1
                unmatched |= not groups
                continue
            c = groups[0][0]
            fid = c["id"]
            matched.add(fid)
            if fid not in fires:
                # Source boundaries are mapped as available now, not necessarily historical as-of issuance.
                g = c["geometry"].simplify(0.00025, preserve_topology=True)
                if g.geom_type == "GeometryCollection":
                    from shapely.ops import unary_union
                    g = unary_union([q for q in g.geoms if q.area>0])
                # Reduce precision of displayed footprint while preserving source match calculations.
                geom = json.loads(json.dumps(mapping(g)), parse_float=lambda n: round(float(n),5))
                fires[fid] = dict(type="Feature", geometry=geom, properties=dict(
                    id=fid, name=c["name"], start_date=c["start"].isoformat(),
                    source=c["source"], date_basis=SOURCES[c["source"]]["basis"], object_id=c["object_id"]))
        if matched:
            links[uid] = sorted(matched)
        status[uid] = ("partial_ambiguous" if ambiguous else "partial_unmatched" if unmatched else "matched") if matched else ("ambiguous" if ambiguous else "unmatched")
    return list(fires.values()), links, status

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--if-needed",action="store_true")
    args=parser.parse_args()
    raw=ARCHIVE.read_bytes(); digest=hashlib.sha256(raw).hexdigest()
    now=dt.datetime.now(dt.timezone.utc)
    if args.if_needed and OUTPUT.exists():
        prev=json.loads(OUTPUT.read_text())
        checked=dt.datetime.fromisoformat(prev["checked_utc"])
        if prev.get("archive_sha256")==digest and now-checked<dt.timedelta(hours=24):
            print("Fire context current; skipping source scan."); return
    archive=json.loads(raw)
    names={normalize(n) for f in archive["features"] for n in f["properties"].get("burn_scars", [])} - {""}
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        results=list(pool.map(lambda src:get_candidates(src,names), SOURCES))
    candidates=[c for cs,_ in results for c in cs]
    fires, links, status=match_archive(archive,candidates)
    if not fires or not links:
        raise RuntimeError("Zero matched events; refuse empty replacement")
    stats={key:list(status.values()).count(key) for key in sorted(set(status.values()))}
    snapshot=dict(schema_version=1, checked_utc=now.isoformat(), archive_sha256=digest,
                  sources={k:meta for k,(_,meta) in zip(SOURCES,results)},
                  fires=fires,links=links,status=status,counts=stats)
    tmp=OUTPUT.with_suffix(".tmp")
    tmp.write_text(json.dumps(snapshot,separators=(",",":"),ensure_ascii=False,allow_nan=False)+"\n")
    tmp.replace(OUTPUT)
    print(f"Published {len(fires)} perimeters, {len(links)} linked warnings; {stats}",flush=True)

if __name__=="__main__":
    main()
