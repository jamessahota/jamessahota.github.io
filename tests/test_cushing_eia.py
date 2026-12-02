from contextlib import redirect_stderr
from io import StringIO
from datetime import date, datetime, timedelta, timezone
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from scripts import cushing_eia as eia


DAY = date(2026, 12, 9)
NOW = datetime(2026, 12, 9, 23, tzinfo=timezone.utc)
ISSUE = b'<strong>Release Date:</strong> December 9, 2026 <a href="download/table4.csv">CSV</a>'
TABLE = b'STUB_1,12/04/26,11/27/26,Difference\nCushing,1.0,1.1,-0.100\n'


def source(issue=ISSUE, table=TABLE):
    files = {eia.issue_url(DAY): issue, eia.issue_url(DAY).rsplit("/", 1)[0] + "/download/table4.csv": table}
    return files.get


class PublicEiaTests(unittest.TestCase):
    def test_only_verified_public_facts_round_trip(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "index.json"
            path.write_text("[]\n")
            self.assertFalse(eia.refresh(path, NOW - timedelta(days=1), source(), lambda: NOW))
            self.assertTrue(eia.refresh(path, NOW, source(), lambda: NOW))
            result, = json.loads(path.read_text())
            self.assertEqual(set(result), eia.FIELDS)
            self.assertEqual(result["change"], "-0.100")
            self.assertEqual((result["prior_inventory_million_bbl"], result["inventory_million_bbl"]), ("1.1", "1.0"))
            self.assertEqual(eia.validate(result, NOW), DAY)
            original = path.read_bytes()
            def missing(url):
                self.assertNotIn("2026_12_09", url, "known issue downloaded again")
                return None
            self.assertFalse(eia.refresh(path, NOW, missing, lambda: NOW))
            self.assertEqual(path.read_bytes(), original)
            with self.assertRaises(ValueError):
                eia.validate(dict(result, gross_pnl=5), NOW)
            with self.assertRaises(ValueError):
                eia.validate(dict(result, source_url="https://example.org"), NOW)

    def test_release_identity_period_and_cushing_row_required(self):
        for mock in (source(ISSUE.replace(b"December 9",b"December 8")),
                     source(ISSUE.replace(b"download/table4.csv",b"https://example.org/table4.csv")),
                     source(table=TABLE.replace(b"12/04/26",b"12/03/26")),
                     source(table=TABLE.replace(b"1.0,1.1",b"2.0,1.1")),
                     source(table=TABLE.replace(b"1.0,1.1",b"NA,1.1")),
                     source(table=TABLE + b"Cushing,wrong\n")):
            with self.assertRaises(ValueError):
                eia.observe(DAY, mock, lambda: NOW)
        self.assertIsNone(eia.observe(DAY, lambda _: None, lambda: NOW))

    def test_checked_in_archive_keeps_first_two_releases_when_adding_a_new_issue(self):
        index = json.loads(eia.INDEX.read_text())
        initial = [row for row in index if row["date"] <= "2026-12-02"]
        self.assertEqual([(r["date"],r["week"],r["prior_inventory_million_bbl"],r["inventory_million_bbl"],
                           r["change"],r["table_sha256"]) for r in initial], [
            ("2026-11-25","2026-11-20","26.147","25.613","-0.534","2c69b6d5eb8b21bfb7a509815eb4b31deebdd380919ae3351d133a411212b3d0"),
            ("2026-12-02","2026-11-27","25.613","25.023","-0.590","98ef2240c914022e7b1f61af3cb846ec070490ae2d62648fe49f0acba0c2213c"),
        ])
        with TemporaryDirectory() as directory:
            path = Path(directory) / "index.json"
            path.write_text(json.dumps(initial))
            self.assertTrue(eia.refresh(path, NOW, source(), lambda: NOW))
            self.assertEqual(json.loads(path.read_text())[:2], initial)
            original = path.read_bytes()
            self.assertFalse(eia.refresh(path, NOW, lambda _: self.fail("all weeks already verified"), lambda: NOW))
            self.assertEqual(path.read_bytes(), original)

    def test_shifted_official_issue_persists_once_for_its_inventory_week(self):
        day = date(2027, 1, 21)
        now = datetime(2027, 1, 21, 23, tzinfo=timezone.utc)
        issue = eia.issue_url(day)
        files = {issue: ISSUE.replace(b"December 9, 2026",b"January 21, 2027"),
                 issue.rsplit("/",1)[0]+"/download/table4.csv": TABLE.replace(b"12/04/26,11/27/26",b"01/15/27,01/08/27")}
        with TemporaryDirectory() as directory:
            path = Path(directory) / "index.json"
            path.write_text("[]")
            self.assertFalse(eia.refresh(path, now-timedelta(days=1), files.get, lambda: now))
            self.assertTrue(eia.refresh(path, now, files.get, lambda: now))
            row, = json.loads(path.read_text())
            self.assertEqual((row["week"],row["date"]),("2027-01-15","2027-01-21"))
            self.assertFalse(eia.refresh(path, now, files.get, lambda: now))

    def test_no_result_or_hold_never_publishes_a_trade(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "index.json"
            path.write_text("[]\n")
            self.assertFalse(eia.refresh(path, NOW, source(table=None), lambda: NOW))
            warnings = StringIO()
            with redirect_stderr(warnings):
                self.assertFalse(eia.refresh(path, NOW, source(table=b"error"), lambda: NOW))
            self.assertIn("held for verification", warnings.getvalue())
            self.assertEqual(json.loads(path.read_text()), [])
