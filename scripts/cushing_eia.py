"""Advance the public release index using dated, official EIA report files."""
import argparse
import csv
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
import hashlib
from html.parser import HTMLParser
import io
import json
from pathlib import Path
import re
import sys
from urllib.error import HTTPError
from urllib.parse import urljoin
from urllib.request import HTTPRedirectHandler, Request, build_opener
from zoneinfo import ZoneInfo

if __package__:
    from . import cushing_wpsr
else:
    import cushing_wpsr


FIRST = date(2026, 11, 25)  # First displayed EIA issue; trade eligibility is separate.
INDEX = Path(__file__).resolve().parents[1] / "src/data/cushing-eia-releases.json"
EASTERN = ZoneInfo("America/New_York")
WEEK = timedelta(days=7)
MAX_BYTES = 2_000_000
BASE_FIELDS = {"date", "week", "change", "source_id", "source_url", "table_url",
               "issue_sha256", "table_sha256", "retrieved_at"}
FIELDS = BASE_FIELDS | {"inventory_million_bbl", "prior_inventory_million_bbl"}


class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.urls = []
        self.text = []

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self.urls.append(dict(attrs).get("href") or "")

    def handle_data(self, data):
        self.text.append(data)


class ExactEndpoint(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def download(url):
    req = Request(url, headers={"User-Agent": "CushingReleaseIndex/1.0 (https://jsahota.com/)",
                                "Cache-Control": "no-cache"})
    try:
        with build_opener(ExactEndpoint()).open(req, timeout=12) as response:
            if response.geturl() != url:
                raise ValueError("Unexpected EIA redirect")
            limit = cushing_wpsr.MAX_DOWNLOAD if url.endswith("/" + cushing_wpsr.FILENAME) else MAX_BYTES
            data = response.read(limit + 1)
    except HTTPError as error:
        if error.code == 404:
            return None
        raise
    if not 0 < len(data) <= limit:
        raise ValueError("Empty or oversized EIA source")
    return data


def issue_url(day):
    stamp = day.strftime("%Y_%m_%d")
    return f"https://www.eia.gov/petroleum/supply/weekly/archive/{day.year}/{stamp}/wpsr_{stamp}.php"


def table_urls(day):
    return {urljoin(issue_url(day), name + "/table4.csv") for name in ("csv", "download")}

def week_ending(day):
    return day - timedelta(days=day.weekday() + 3)  # The Friday before the release week.


def archive_due(day):
    # EIA's WPSR schedule uses 10:30 Eastern Wednesdays and noon for Thursday holiday releases.
    return datetime.combine(day, time(12) if day.weekday() == 3 else time(10, 30), EASTERN)


def check_levels(current, previous, difference):
    if not all(isinstance(x, str) and re.fullmatch(r"[+-]?\d{1,10}(?:\.\d{1,8})?", x)
               for x in (current, previous, difference)):
        raise ValueError("Invalid Cushing stocks or change")
    current, previous, difference = map(Decimal, (current, previous, difference))
    if min(current, previous) < 0:
        raise ValueError("Invalid Cushing stock level")
    gap = abs(current - previous - difference)
    # The CSV can round each million-barrel figure separately to the nearest thousand barrels.
    if gap and not (gap == Decimal("0.001") and
                    all(x.as_tuple().exponent == -3 for x in (current, previous, difference))):
        raise ValueError("EIA's reported change does not reconcile to its published stock levels")


def observe(day, fetch=download, clock=lambda: datetime.now(timezone.utc)):
    if day >= cushing_wpsr.CUTOVER:
        workbook_url = cushing_wpsr.archived_workbook(day)
        workbook = fetch(workbook_url)
        if workbook is not None:
            week = week_ending(day)
            current, previous, change = cushing_wpsr.workbook_levels(workbook, day, week)
            digest = hashlib.sha256(workbook).hexdigest()
            return {"date": str(day), "week": str(week), "change": str(change),
                    "inventory_million_bbl": str(current), "prior_inventory_million_bbl": str(previous),
                    "source_id": f"EIA-WPSR-{day:%Y%m%d}-T2", "source_url": workbook_url, "table_url": workbook_url,
                    "issue_sha256": digest, "table_sha256": digest, "retrieved_at": clock().isoformat()}
    issue = issue_url(day)
    html = fetch(issue)
    if html is None:
        return None
    links = Links()
    links.feed(html.decode("utf-8"))
    text = " ".join(" ".join(links.text).split())
    expected = f"Release Date: {day:%B} {day.day}, {day.year}"
    found = {urljoin(issue, link) for link in links.urls} & table_urls(day)
    if expected not in text or len(found) != 1:
        raise ValueError(f"The EIA issue date or Table 4 link is unverified for {day}")
    table_url = found.pop()
    raw = fetch(table_url)
    if raw is None:
        return None
    rows = list(csv.reader(io.StringIO(raw.decode("utf-8-sig").rstrip("\r\n\x1a"))))
    week = week_ending(day)
    if not rows or [col.strip() for col in rows[0][:4]] != [
        "STUB_1", week.strftime("%m/%d/%y"), (week - WEEK).strftime("%m/%d/%y"), "Difference"
    ]:
        raise ValueError(f"The dated EIA table does not cover the expected two weeks for {day}")
    found_rows = [row for row in rows[1:] if row and row[0].strip().casefold() == "cushing"]
    if len(found_rows) != 1 or len(found_rows[0]) < 4:
        raise ValueError(f"The Cushing inventory change is ambiguous for {day}")
    current, previous, change = (s.strip() for s in found_rows[0][1:4])
    check_levels(current, previous, change)
    return {"date": str(day), "week": str(week), "change": change,
            "inventory_million_bbl": current, "prior_inventory_million_bbl": previous,
            "source_id": f"EIA-WPSR-{day:%Y%m%d}-T4", "source_url": issue, "table_url": table_url,
            "issue_sha256": hashlib.sha256(html).hexdigest(), "table_sha256": hashlib.sha256(raw).hexdigest(),
            "retrieved_at": clock().isoformat()}


def validate(row, cutoff):
    if set(row) not in (FIELDS, BASE_FIELDS):
        raise ValueError("Public index fields differ from the EIA-only schema")
    day = date.fromisoformat(row["date"])
    receipt = datetime.fromisoformat(row["retrieved_at"])
    modern = day >= cushing_wpsr.CUTOVER and row["source_id"] == f"EIA-WPSR-{day:%Y%m%d}-T2"
    if modern:
        workbook_url = cushing_wpsr.archived_workbook(day)
        valid_source = (row["source_url"] == row["table_url"] == workbook_url
                        and row["issue_sha256"] == row["table_sha256"] and set(row) == FIELDS)
    else:
        valid_source = (row["source_id"] == f"EIA-WPSR-{day:%Y%m%d}-T4"
                        and row["source_url"] == issue_url(day) and row["table_url"] in table_urls(day))
    if (day < FIRST or day.weekday() not in (2, 3) or row["date"] != day.isoformat()
            or row["week"] != week_ending(day).isoformat()
            or not valid_source
            or not re.fullmatch(r"[+-]?\d+(?:\.\d+)?", row["change"])
            or not all(re.fullmatch(r"[a-f0-9]{64}", row[k]) for k in ("issue_sha256", "table_sha256"))
            or receipt.tzinfo is None or not archive_due(day) <= receipt <= cutoff):
        raise ValueError(f"Unverified public EIA row for {day}")
    if set(row) == FIELDS:
        check_levels(row["inventory_million_bbl"], row["prior_inventory_million_bbl"], row["change"])
    return day


def refresh(path, now, fetch=download, clock=lambda: datetime.now(timezone.utc)):
    rows = json.loads(path.read_text())
    if not isinstance(rows, list):
        raise ValueError("Expected an EIA release array")
    dates = [validate(row, now) for row in rows]
    weeks = {row["week"] for row in rows}
    if dates != sorted(set(dates)) or len(weeks) != len(rows):
        raise ValueError("Invalid public EIA date sequence")
    changed = False
    wednesday = FIRST
    while archive_due(wednesday) <= now:
        week = week_ending(wednesday).isoformat()
        for day in (wednesday, wednesday + timedelta(days=1)):
            if week in weeks or archive_due(day) > now:
                break
            try:
                row = observe(day, fetch, clock)
                if row is not None:
                    validate(row, clock())
                    rows.append(row)
                    weeks.add(week)
                    changed = True
            except (OSError, ValueError, csv.Error) as exc:
                # Retain verified issues and recheck the unresolved date on the next run.
                print(f"::warning::EIA release {day} held for verification ({type(exc).__name__})", file=sys.stderr)
        wednesday += WEEK
    if changed:
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(sorted(rows, key=lambda r: r["date"]), indent=2) + "\n")
        tmp.replace(path)
    return changed


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rehearse", type=date.fromisoformat,
                        help="Check the dated official source without writing the public index")
    opts = parser.parse_args()
    if opts.rehearse:
        if opts.rehearse.weekday() not in (2, 3) or archive_due(opts.rehearse) > datetime.now(EASTERN):
            parser.error("Use a released Wednesday or Thursday issue")
        result = observe(opts.rehearse)
        if result is None:
            raise SystemExit("Dated EIA table unavailable")
        print(json.dumps(result))
    else:
        print("Public EIA index updated" if refresh(INDEX, datetime.now(timezone.utc)) else "Public EIA index current")
