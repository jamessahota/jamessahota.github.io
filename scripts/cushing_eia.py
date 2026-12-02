"""Advance the public release index using only dated, official EIA Table 4 archives."""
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

FIRST = date(2026, 12, 9)
INDEX = Path(__file__).resolve().parents[1] / "src/data/cushing-eia-releases.json"
EASTERN = ZoneInfo("America/New_York")
WEEK = timedelta(days=7)
MAX_BYTES = 2_000_000
FIELDS = {"date", "week", "change", "source_id", "source_url", "table_url",
          "issue_sha256", "table_sha256", "retrieved_at"}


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
            data = response.read(MAX_BYTES + 1)
    except HTTPError as error:
        if error.code == 404:
            return None
        raise
    if not 0 < len(data) <= MAX_BYTES:
        raise ValueError("Empty or oversized EIA source")
    return data


def issue_url(day):
    stamp = day.strftime("%Y_%m_%d")
    return f"https://www.eia.gov/petroleum/supply/weekly/archive/{day.year}/{stamp}/wpsr_{stamp}.php"


def table_urls(day):
    return {urljoin(issue_url(day), name + "/table4.csv") for name in ("csv", "download")}


def observe(day, fetch=download, clock=lambda: datetime.now(timezone.utc)):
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
    week = day - timedelta(days=5)
    if not rows or [col.strip() for col in rows[0][:4]] != [
        "STUB_1", week.strftime("%m/%d/%y"), (week - WEEK).strftime("%m/%d/%y"), "Difference"
    ]:
        raise ValueError(f"The dated EIA table does not cover the expected two weeks for {day}")
    found_rows = [row for row in rows[1:] if row and row[0].strip().casefold() == "cushing"]
    if len(found_rows) != 1 or len(found_rows[0]) < 4 or not re.fullmatch(r"[+-]?\d{1,10}(?:\.\d{1,8})?", found_rows[0][3].strip()):
        raise ValueError(f"The Cushing inventory change is ambiguous for {day}")
    return {"date": str(day), "week": str(week), "change": str(Decimal(found_rows[0][3].strip())),
            "source_id": f"EIA-WPSR-{day:%Y%m%d}-T4", "source_url": issue, "table_url": table_url,
            "issue_sha256": hashlib.sha256(html).hexdigest(), "table_sha256": hashlib.sha256(raw).hexdigest(),
            "retrieved_at": clock().isoformat()}


def validate(row, cutoff):
    if set(row) != FIELDS:
        raise ValueError("Public index fields differ from the EIA-only schema")
    day = date.fromisoformat(row["date"])
    receipt = datetime.fromisoformat(row["retrieved_at"])
    if (day < FIRST or day.weekday() != 2 or row["date"] != day.isoformat()
            or row["week"] != (day - timedelta(days=5)).isoformat()
            or row["source_id"] != f"EIA-WPSR-{day:%Y%m%d}-T4" or row["source_url"] != issue_url(day)
            or row["table_url"] not in table_urls(day)
            or not re.fullmatch(r"[+-]?\d+(?:\.\d+)?", row["change"])
            or not all(re.fullmatch(r"[a-f0-9]{64}", row[k]) for k in ("issue_sha256", "table_sha256"))
            or receipt.tzinfo is None or not datetime.combine(day, time(10, 30), EASTERN) <= receipt <= cutoff):
        raise ValueError(f"Unverified public EIA row for {day}")
    return day


def refresh(path, now, fetch=download, clock=lambda: datetime.now(timezone.utc)):
    rows = json.loads(path.read_text())
    if not isinstance(rows, list):
        raise ValueError("Expected an EIA release array")
    dates = [validate(row, now) for row in rows]
    if dates != sorted(set(dates)):
        raise ValueError("Invalid public EIA date sequence")
    changed = False
    day = FIRST
    while datetime.combine(day, time(10, 30), EASTERN) <= now:
        if day not in dates:
            try:
                row = observe(day, fetch, clock)
                if row is not None:
                    validate(row, clock())
                    rows.append(row)
                    changed = True
            except (OSError, ValueError, csv.Error) as exc:
                # Retain verified issues and recheck the unresolved date on the next run.
                print(f"::warning::EIA release {day} held for verification ({type(exc).__name__})", file=sys.stderr)
        day += WEEK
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
        if opts.rehearse.weekday() != 2 or opts.rehearse > datetime.now(EASTERN).date():
            parser.error("Use a past or current Wednesday")
        result = observe(opts.rehearse)
        if result is None:
            raise SystemExit("Dated EIA table unavailable")
        print(json.dumps(result))
    else:
        print("Public EIA index updated" if refresh(INDEX, datetime.now(timezone.utc)) else "Public EIA index current")
