"""Read the two published Cushing levels from one dated EIA Table 2 workbook."""

from datetime import date, datetime, timedelta
from decimal import Decimal
from io import BytesIO
import re
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile

CUTOVER = date(2026, 12, 9)
FILENAME = "psw02.2.xlsx"
SERIES = "W_EPC0_SAX_YCUOK_MBBL"
MAX_DOWNLOAD = 8_000_000
NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


def archived_workbook(day):
    stamp = day.strftime("%Y_%m_%d")
    return f"https://www.eia.gov/petroleum/supply/weekly/archive/{day.year}/{stamp}/download/{FILENAME}"


def xml_member(book, name, maximum):
    members = [member for member in book.infolist() if member.filename == name]
    if len(members) != 1 or not 0 < members[0].file_size <= maximum:
        raise ValueError(f"Unexpected EIA workbook member {name}")
    raw = book.read(members[0])
    if b"<!DOCTYPE" in raw.upper() or b"<!ENTITY" in raw.upper():
        raise ValueError("Unexpected EIA workbook XML declaration")
    return raw


def values(row, strings):
    cells = {}
    for cell in row.findall(NS + "c"):
        value = cell.findtext(NS + "v")
        if value is None:
            continue
        column = re.fullmatch(r"([A-Z]+)[1-9][0-9]*", cell.get("r", ""))
        if not column or column[1] in cells or cell.find(NS + "f") is not None:
            raise ValueError("Unexpected EIA workbook cell")
        if cell.get("t") == "s":
            if not value.isdecimal() or int(value) >= len(strings):
                raise ValueError("Unexpected EIA workbook string reference")
            value = strings[int(value)]
        cells[column[1]] = value
    return cells


def workbook_levels(raw, day, week):
    """Return current, prior and change in million barrels, all from one edition."""
    try:
        with ZipFile(BytesIO(raw)) as book:
            manifest = ET.fromstring(xml_member(book, "xl/workbook.xml", 200_000))
            names = [(sheet.get("name"), sheet.get("sheetId")) for sheet in manifest.iter(NS + "sheet")]
            if (("Contents", "1") not in names or ("Data 6", "7") not in names
                    or any(node.get("date1904") in {"1", "true"} for node in manifest.iter(NS + "workbookPr"))):
                raise ValueError("Unexpected EIA workbook layout")
            shared = ET.fromstring(xml_member(book, "xl/sharedStrings.xml", 2_000_000))
            strings = ["".join(cell.itertext()) for cell in shared.findall(NS + "si")]
            contents = ET.fromstring(xml_member(book, "xl/worksheets/sheet1.xml", 200_000))
            rows = [values(row, strings) for row in contents.iter(NS + "row")]
            release_dates = [datetime.strptime(row["C"], "%m/%d/%Y").date()
                             for row in rows if row.get("B") == "Release Date:"]
            stocks = [row for row in rows if row.get("B") == "Data 6" and row.get("C") == "Stocks"
                      and row.get("E") == "Weekly"]
            if release_dates != [day] or len(stocks) != 1 or datetime.strptime(stocks[0]["F"], "%m/%d/%Y").date() != week:
                raise ValueError("EIA workbook does not confirm the release and reporting week")
            data = xml_member(book, "xl/worksheets/sheet7.xml", 14_000_000)
    except (BadZipFile, ET.ParseError, KeyError, IndexError) as error:
        raise ValueError("Invalid EIA Table 2 workbook") from error

    serial = (week - date(1899, 12, 30)).days
    levels = {}
    column = None
    latest = None
    try:
        for _, row in ET.iterparse(BytesIO(data), events=("end",)):
            if row.tag != NS + "row":
                continue
            row_id = row.get("r")
            if row_id == "2":
                headings = values(row, strings)
                matching = [key for key, value in headings.items() if value == SERIES]
                if headings.get("A") != "Sourcekey" or len(matching) != 1:
                    raise ValueError("Cushing source key missing or ambiguous")
                column = matching[0]
            elif row_id == "3":
                headings = values(row, strings)
                if headings.get("A") != "Date" or not headings.get(column, "").strip().endswith("(thousand barrels)"):
                    raise ValueError("Unexpected Cushing series units")
            elif column:
                daily = {re.sub(r"\d+$", "", cell.get("r", "")): cell for cell in row.findall(NS + "c")}
                day_cell = daily.get("A")
                period = day_cell.findtext(NS + "v") if day_cell is not None else None
                if period is not None and period.isdecimal():
                    latest = int(period)
                    if latest in {serial, serial - 7}:
                        amount = values(row, strings).get(column, "")
                        if latest in levels or not re.fullmatch(r"\d{1,9}(?:\.0+)?", amount):
                            raise ValueError("Missing or ambiguous Cushing stock level")
                        levels[latest] = Decimal(amount).scaleb(-3).quantize(Decimal("0.001"))
            row.clear()
    except ET.ParseError as error:
        raise ValueError("Invalid EIA Table 2 stocks sheet") from error
    if latest != serial or set(levels) != {serial, serial - 7}:
        raise ValueError("EIA Table 2 does not cover both requested weeks")
    current, prior = levels[serial], levels[serial - 7]
    return current, prior, current - prior
