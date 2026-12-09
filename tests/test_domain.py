"""domain.py 门牌归属规则的单元测试（stdlib unittest，无第三方依赖）。

运行：
    /opt/python-3.12/bin/python3 -m unittest discover -s tests -v
或：
    python tests/test_domain.py
"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import domain  # noqa: E402


class TestAttribution(unittest.TestCase):
    def test_dated_liuxiang_old_order_before_renumber_is_e1(self):
        r = domain.resolve_kind("old")
        self.assertEqual(r["status"], "guidance")
        self.assertEqual(r["code"], "E1")
        self.assertIn("柳巷 38 号 E1", r["entrance"]["label"])
        self.assertIn("2024-03-12", r["basis"])

    def test_current_liuxiang_38_is_e1(self):
        r = domain.resolve_kind("new")
        self.assertEqual(r["code"], "E1")
        self.assertEqual(r["entrance"]["mapPartition"], "e1")

    def test_dated_huaixiang_12_is_h1(self):
        r = domain.resolve_kind("huai")
        self.assertEqual(r["status"], "guidance")
        self.assertEqual(r["code"], "H1")
        self.assertEqual(r["entrance"]["mapPartition"], "h1")

    def test_undated_ambiguous_must_be_pending(self):
        r = domain.resolve_kind("unknown")
        self.assertEqual(r["status"], "pending_review")
        self.assertIsNone(r["code"])
        self.assertEqual(r["result"], "待核")
        self.assertEqual(set(r["candidates"]), {"E1", "E2", "H1"})

    def test_dated_reused_number_after_reassignment_is_e2(self):
        r = domain.resolve_kind("reused")
        self.assertEqual(r["status"], "guidance")
        self.assertEqual(r["code"], "E2")
        self.assertIn("2025-06", r["basis"])

    def test_legacy_lookup_codes_match_fixture_protocol(self):
        self.assertEqual(
            domain.LEGACY_LOOKUP_CODES,
            {"old": "E1", "new": "E1", "huai": "H1", "unknown": "待核", "reused": "E2"},
        )

    def test_plate_timeline_order(self):
        dates = [e.date for e in domain.PLATE_TIMELINE]
        self.assertEqual(dates, sorted(dates))
        self.assertEqual(domain.PLATE_TIMELINE[0].kind, "renumber")
        self.assertEqual(domain.PLATE_TIMELINE[1].kind, "reassign")

    def test_audit_keeps_signed_real_location(self):
        journal = [
            {
                "id": "PKG-LX-OLD-01",
                "kind": "old",
                "orderTitle": "柳巷旧单（有日期）",
                "printedAddress": "柳巷 12 号（旧门牌）",
                "issueDate": "2024-03-12",
                "code": "E1",
                "entranceName": "柳巷 38 号 E1",
                "location": "柳巷 38 号 E1（原柳巷旧 12 号入口，换牌后位置未变）",
                "status": "signed",
                "signedAt": "2026-12-09T10:00:00+08:00",
            }
        ]
        audit = domain.plate_audit(journal)
        rec = audit["records"][0]
        self.assertEqual(rec["storedCode"], "E1")
        self.assertTrue(rec["locationRetained"])
        self.assertIn("柳巷 38 号", rec["storedLocation"])
        # 当前门牌映射里 柳巷12 已经是 E2 —— 复查不得把签收记录改成 E2
        current_12 = [p for p in audit["currentPlates"] if p["street"] == "柳巷" and p["number"] == "12"][0]
        self.assertEqual(current_12["code"], "E2")
        self.assertNotEqual(rec["storedCode"], current_12["code"])

    def test_catalog_only_public_entrance_guidance(self):
        cat = domain.public_catalog()
        codes = {c["code"] for c in cat}
        self.assertEqual(codes, {"E1", "E2", "H1", "N1"})
        for item in cat:
            self.assertTrue(item["guide"])
            self.assertNotIn("phone", item)
            self.assertNotIn("recipient", item)


if __name__ == "__main__":
    unittest.main(verbosity=2)
