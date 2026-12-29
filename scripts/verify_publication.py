"""Validate the completed collector snapshot and actual GitHub Pages publication."""
import hashlib
import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen

DATA = Path("data")
BASE = "https://andreworrison-cloud.github.io/western-us-burn-scar-ffw-tracker/data/"
NAMES = ("metadata.json", "wfo_summary.json", "ffe_context.json", "fire_context.json")

def require(condition, message):
    if not condition:
        raise RuntimeError(message)

def utc(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))

def validate_local():
    raw = {name: (DATA / name).read_bytes() for name in NAMES}
    meta, summary, ffe, fire = (json.loads(raw[name]) for name in NAMES)
    digest = hashlib.sha256((DATA / "burn_scar_polygons.geojson").read_bytes()).hexdigest()
    total = meta["total_verified_events"]
    require(digest == meta["geojson_sha256"] == summary["geojson_sha256"] ==
            ffe["archive_sha256"] == fire["archive_sha256"], "Local archive/context geometry hashes differ.")
    require(meta["checked_through_utc"] == ffe["checked_through_utc"], "FFE archive cutoff differs from FFW archive.")
    require(summary["total_verified_events"] == total and len(summary["wfos"]) == 33, "WFO summary is inconsistent.")
    require(len(ffe["records"]) == total and sum(ffe["counts"].values()) == total, "FFE lifecycle inventory is incomplete.")
    require(len(fire["status"]) == total, "Fire context inventory is incomplete.")
    now = datetime.now(timezone.utc)
    require(-300 <= (now - utc(meta["checked_through_utc"])).total_seconds() <= 75 * 60, "FFW archive heartbeat is delayed or invalid.")
    require(-300 <= (now - utc(fire["checked_utc"])).total_seconds() <= 30 * 3600, "Fire context is delayed or invalid.")
    print(f"LOCAL_CHECK=PASS FFW={total}, FFE={ffe['counts'].get('confirmed', 0)}, fire perimeters={len(fire['fires'])}, cutoff={meta['checked_through_utc']}", flush=True)
    return raw, meta, ffe, fire

def public_bytes(name, prefix=None):
    headers = {"User-Agent": "Western-US-Burn-Scar-FFW-Tracker publication QA", "Cache-Control": "no-cache", "Accept-Encoding": "identity"}
    if prefix is not None:
        headers["Range"] = f"bytes=0-{prefix-1}"
    url = BASE + name + "?qa=" + str(time.time_ns())
    with urlopen(Request(url, headers=headers), timeout=15) as response:
        return response.read() if prefix is None else response.read(prefix)

def verify_public(raw, meta, ffe, fire):
    deadline = time.monotonic() + 155
    # The archive metadata is tiny and can be checked first while Pages is rebuilding.
    while True:
        try:
            require(public_bytes("metadata.json") == raw["metadata.json"], "Public FFW metadata is not the committed snapshot yet.")
            require(public_bytes("wfo_summary.json") == raw["wfo_summary.json"], "Public WFO summary differs.")
            require(public_bytes("ffe_context.json") == raw["ffe_context.json"], "Public FFE snapshot differs.")
            # A full source scan changes the large fire context once daily or on new warning geometry.
            # On unchanged runs check its timestamp/hash-bearing prefix to avoid repeated multi-MB downloads.
            prefix = None if os.getenv("FIRE_PUSHED") == "true" else 512
            expected = raw["fire_context.json"] if prefix is None else raw["fire_context.json"][:prefix]
            require(public_bytes("fire_context.json", prefix) == expected, "Public fire context differs.")
            print(f"PUBLICATION_CHECK=PASS FFW={meta['total_verified_events']}, FFE={ffe['counts'].get('confirmed', 0)}, fire perimeters={len(fire['fires'])}, cutoff={meta['checked_through_utc']}, fire_checked={fire['checked_utc']}", flush=True)
            return
        except Exception as exc:
            if time.monotonic() >= deadline:
                raise RuntimeError(f"Public archive verification failed: {exc}") from exc
            print(f"Waiting for Pages publication: {exc}", flush=True)
            time.sleep(10)

if __name__ == "__main__":
    try:
        verify_public(*validate_local())
    except Exception as exc:
        print(f"::error::{exc}", file=sys.stderr)
        sys.exit(1)
