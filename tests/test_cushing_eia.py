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
            self.assertEqual(eia.validate(result, NOW), DAY)
            original = path.read_bytes()
            self.assertFalse(eia.refresh(path, NOW, lambda _: self.fail("known issue downloaded again"), lambda: NOW))
            self.assertEqual(path.read_bytes(), original)
            with self.assertRaises(ValueError):
                eia.validate(dict(result, gross_pnl=5), NOW)
            with self.assertRaises(ValueError):
                eia.validate(dict(result, source_url="https://example.org"), NOW)

    def test_release_identity_period_and_cushing_row_required(self):
        for mock in (source(ISSUE.replace(b"December 9",b"December 8")),
                     source(ISSUE.replace(b"download/table4.csv",b"https://example.org/table4.csv")),
                     source(table=TABLE.replace(b"12/04/26",b"12/03/26")),
                     source(table=TABLE + b"Cushing,wrong\n")):
            with self.assertRaises(ValueError):
                eia.observe(DAY, mock, lambda: NOW)
        self.assertIsNone(eia.observe(DAY, lambda _: None, lambda: NOW))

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
