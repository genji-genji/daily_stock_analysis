"""Read public fund facts for a single code. No client holdings or asset values."""

import re
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from decimal import Decimal

import requests
from lxml import html

from src.services.scenario_prices import CST

ARCHIVE = "https://fundf10.eastmoney.com/"


def _one(items):
    if len(items) != 1:
        raise ValueError("Expected exactly one result")
    return items[0]


def _text(node):
    return " ".join(node.text_content().split())


def _page(url, code):
    response = requests.get(url, timeout=(3, 7))
    response.raise_for_status()
    doc = html.fromstring(response.content.decode("utf-8-sig"), parser=html.HTMLParser(no_network=True))
    if f"({code})" not in _text(_one(doc.xpath("//title"))):
        raise ValueError("Fund identity mismatch")
    return doc


def _pct(raw):
    if not isinstance(raw, str) or not re.fullmatch(r"[0-9]{1,3}(?:\.[0-9]{1,2})?%", raw):
        raise ValueError("Missing percentage")
    value = Decimal(raw[:-1])
    if value > 100:
        raise ValueError("Invalid percentage")
    return value


def holdings(doc, code, today):
    block = _one(doc.xpath("//*[@id='position_shares']"))
    stamp = _text(_one(block.xpath(".//span[@class='end_date']")))
    period = date.fromisoformat(stamp.split()[-1])
    if period >= today or period.strftime("%m-%d") not in {"03-31", "06-30", "09-30", "12-31"}:
        raise ValueError("Invalid reporting period")
    link = _one(block.xpath(".//p[@class='sum']//a/@href"))
    if not link.endswith(f"/ccmx_{code}.html"):
        raise ValueError("Wrong stock table")
    total = _pct(_text(_one(block.xpath(".//span[@class='sum-num']"))))
    stocks = []
    summed = Decimal(0)
    for row in block.xpath(".//table//tr[td]"):
        anchor = _one(row.xpath("./td[1]/a"))
        match = re.fullmatch(r"(?:https?:)?//quote\.eastmoney\.com/unify/r/([01])\.([0-9]{6})",
                             anchor.get("href", ""))
        name = _text(anchor)
        if not match or not name or match[2][0] not in "036" or (match[1] == "1") != match[2].startswith("6"):
            raise ValueError("Unsupported security")
        if _one(row.xpath("./td[3]/@stockcode")) != "stock_" + match[2]:
            raise ValueError("Stock identity mismatch")
        weight = _pct(_text(_one(row.xpath("./td[2]"))))
        summed += weight
        stocks.append(dict(code=match[2], name=name, weight=float(weight)))
    if len(stocks) != 10 or len({s["code"] for s in stocks}) != 10 or abs(summed - total) > Decimal("0.05"):
        raise ValueError("Incomplete or inconsistent top ten")
    return dict(period=period.isoformat(), stocks=stocks, total=float(total))


def profile(doc, code):
    def field(label):
        return _text(_one(doc.xpath("//th[normalize-space(.)=$label]/following-sibling::td[1]", label=label)))

    if not re.match(code + r"(?![0-9])", field("基金代码")):
        raise ValueError("Unexpected profile code")
    benchmark = field("业绩比较基准")
    if not benchmark or benchmark in ("--", "---"):
        raise ValueError("Missing benchmark")
    return dict(benchmark=benchmark, dividends=field("成立来分红"))


def managers(doc, today):
    table = _one(doc.xpath("//table[.//th[normalize-space(.)='起始期'] and .//th[normalize-space(.)='基金经理']]"))
    teams = []
    for i, row in enumerate(table.xpath(".//tr[td]")[:2]):
        start, end, team = [_text(cell) for cell in row.xpath("./td")[:3]]
        since = date.fromisoformat(start)
        if since > today or not team or (i == 0 and end != "至今"):
            raise ValueError("Invalid manager period")
        if i and not since <= date.fromisoformat(end) < date.fromisoformat(teams[0]["start"]):
            raise ValueError("Overlapping manager periods")
        teams.append(dict(team=team, start=start, end=end if i else None))
    if not teams:
        raise ValueError("No current manager")
    return teams


def industries(data, code, period):
    if data["FundCode"] != code:
        raise ValueError("Wrong industry portfolio")
    quarter = _one([q for q in data["QuarterInfos"] if q["JZRQ"] == period])
    result = {}
    for item in quarter["HYPZInfo"]:
        key, name = item["HYDM"], item["HYMC"]
        if (item["BZDM"] != code or item["FSRQ"] != period or key in result or
                not isinstance(key, str) or not key or not isinstance(name, str) or not name):
            raise ValueError("Inconsistent industry data")
        weight = _pct(str(item["ZJZBL"]) + "%")
        result[key] = dict(code=key, name=name, weight=float(weight))
    if not result or not 0 < sum(x["weight"] for x in result.values()) <= 100.1:
        raise ValueError("Invalid industry weights")
    return sorted(result.values(), key=lambda x: -x["weight"])


def _industry_data(code, period):
    response = requests.get("https://api.fund.eastmoney.com/f10/HYPZ/",
                            params={"fundCode": code, "year": period[:4]},
                            headers={"Referer": ARCHIVE}, timeout=(3, 7))
    response.raise_for_status()
    return industries(response.json()["Data"], code, period)


def get_fund_disclosure(code):
    if not re.fullmatch(r"[0-9]{6}", code):
        raise ValueError("Invalid code")
    now = datetime.now(CST)
    page = _page(f"https://fund.eastmoney.com/{code}.html", code)
    name = _text(_one(page.xpath("//title"))).split("(" + code + ")")[0].strip()
    result = holdings(page, code, now.date())
    result.update(code=code, name=name, checked=now.isoformat(timespec="seconds"))
    # Optional feeds are independent. Missing coverage must never become a zero weight.
    with ThreadPoolExecutor(max_workers=3) as pool:
        jobs = {
            "profile": pool.submit(lambda: profile(_page(f"{ARCHIVE}jbgk_{code}.html", code), code)),
            "teams": pool.submit(lambda: managers(_page(f"{ARCHIVE}jjjl_{code}.html", code), now.date())),
            "industries": pool.submit(_industry_data, code, result["period"]),
        }
        for key, job in jobs.items():
            try:
                result[key] = job.result()
            except (requests.RequestException, ValueError, KeyError, TypeError, AttributeError, IndexError,
                    html.etree.LxmlError):
                result[key] = None
    return result
