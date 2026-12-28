"""Regression tests for lifecycle matching and formal emergency evidence."""
import unittest
from datetime import datetime, timezone
from update_ffe_context import declaration, scan
from fetch_iem_burn_scar_ffw import utc

def feature(uid, issued, expired, etn=1):
    return {"type":"Feature","geometry":None,"properties":{"event_uid":uid,"wfo":"ABQ","etn":etn,"issued_utc":issued,"expired_utc":expired}}
def product(when, action, start, end, headline="", etn=1, second=""):
    text=f"/O.{action}.KABQ.FF.W.{etn:04d}.{start}-{end}/\n{second}\n{headline}\nLAT...LON 3500 10600 3501 10600 3501 10601 3500 10601\n$$"
    return utc(when),"test.txt","FFWABQ" if action=="NEW" else "FFSABQ",text
class TestFFE(unittest.TestCase):
    def test_formal_evidence(self):
        self.assertIsNotNone(declaration("...FLASH FLOOD EMERGENCY FOR RUIDOSO..."))
        self.assertIsNotNone(declaration("FLASH FLOOD DAMAGE THREAT...CATASTROPHIC"))
        self.assertIsNone(declaration("A flash flood emergency may be required later."))
        self.assertIsNone(declaration("...FLASH FLOOD EMERGENCY FOR RUIDOSO HAS BEEN CANCELLED..."))
        self.assertIsNone(declaration("FLASH FLOOD DAMAGE THREAT...CONSIDERABLE"))
    def test_lifecycle_and_year_boundary(self):
        a=feature("ABQ-2025-0001","2025-12-31T23:00:00Z","2026-01-01T01:00:00Z")
        b=feature("ABQ-2026-0001","2026-01-01T03:00:00Z","2026-01-01T05:00:00Z")
        products=[
          product("2025-12-31T23:11:00Z","NEW","251231T2300Z","260101T0100Z"),
          product("2026-01-01T00:10:00Z","CON","000000T0000Z","260101T0100Z","...FLASH FLOOD EMERGENCY FOR TEST BURN SCAR..."),
          product("2026-01-01T00:20:00Z","CON","000000T0000Z","260101T0100Z","...FLASH FLOOD EMERGENCY FOR TEST BURN SCAR..."),
          product("2026-01-01T03:00:00Z","NEW","260101T0300Z","260101T0500Z"),
        ]
        records,diag=scan([a,b],products,utc("2026-01-01T06:00:00Z"))
        self.assertTrue(records[a["properties"]["event_uid"]]["initial_seen"])
        d=records[a["properties"]["event_uid"]]["declaration"]
        self.assertEqual(d["declared_utc"],"2026-01-01T00:10:00Z")
        self.assertEqual(d["delay_minutes"],70)
        self.assertEqual(records[b["properties"]["event_uid"]]["status"],"no_declaration_found")
    def test_terminal_and_multievent_segments(self):
        f=feature("ABQ-2026-0001","2026-01-01T03:00:00Z","2026-01-01T05:00:00Z")
        prod=[product("2026-01-01T03:00:00Z","NEW","260101T0300Z","260101T0500Z"),
              product("2026-01-01T03:20:00Z","CON","000000T0000Z","260101T0500Z","...FLASH FLOOD EMERGENCY FOR TEST...",second="/O.CON.KABQ.FF.W.0002.000000T0000Z-260101T0500Z/"),
              product("2026-01-01T04:00:00Z","CAN","000000T0000Z","260101T0500Z","...FLASH FLOOD EMERGENCY FOR TEST...")]
        r,d=scan([f],prod,utc("2026-01-01T06:00:00Z"))
        self.assertEqual(r["ABQ-2026-0001"]["status"],"ambiguous_pending")
        self.assertEqual(d["ambiguous_segment"],1)
if __name__=="__main__":unittest.main()
