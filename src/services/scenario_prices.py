"""Public daily series for local position scenarios. Never accepts portfolio amounts."""

import json
import math
import re
from datetime import datetime, timedelta, timezone

import requests

from src.core.trading_calendar import get_trading_dates

CST = timezone(timedelta(hours=8))


def _field(text, key):
    # Decode JSON literals only. Never execute a third-party script.
    match = re.search(r"\bvar\s+" + key + r"\s*=\s*", text)
    if not match:
        raise ValueError("Missing field")
    return json.JSONDecoder().raw_decode(text[match.end():])[0]


def fund_rows(text, code):
    if _field(text, "fS_code") != code:
        raise ValueError("Wrong fund")
    points = []
    for item in _field(text, "Data_netWorthTrend")[-650:]:
        day = datetime.fromtimestamp(item["x"] / 1000, CST).date().isoformat()
        points.append((day, item.get("y"), bool(item.get("unitMoney"))))
    return _field(text, "fS_name"), points


def market_rows(payload, symbol, kind):
    item = payload["data"][symbol]
    _, name, code = item["qt"][symbol][:3]
    if code != symbol[2:] or (kind == "index" and name != "沪深300"):
        raise ValueError("Wrong security")
    field = "day" if kind == "index" else "qfqday"
    return name, [(r[0], r[2], False) for r in item[field]]


def align(rows, sessions):
    values = {}
    for day, raw, distribution in rows:
        if day < sessions[0] or day > sessions[-1]:
            continue
        value = float(raw)
        if distribution or not math.isfinite(value) or value <= 0 or day in values:
            raise ValueError("Distribution, invalid or duplicate price")
        values[day] = value
    if set(values) != set(sessions):
        raise ValueError("Incomplete series")
    return [values[d] for d in sessions]


def after_close_nav(rows, now):
    """Report only what the historical NAV feed shows for today's closed session."""
    day = now.date()
    if now.hour < 15:
        return None
    sessions = get_trading_dates("cn", day, day)
    if sessions is None or len(sessions) != 1 or sessions[0].date() != day:
        return None
    target = day.isoformat()
    check = dict(date=target, checked=now.isoformat(timespec="seconds"))
    matches = [(value, distribution) for stamp, value, distribution in rows if stamp == target]
    if not matches:
        return dict(check, status="missing")
    if len(matches) != 1:
        return dict(check, status="invalid")
    value, distribution = matches[0]
    if distribution:
        return dict(check, status="distribution")
    if type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
        return dict(check, status="invalid")
    return dict(check, status="observed", value=value)


def load_series(code, kind):
    now = datetime.now(CST)
    # Exclude today's still-unsettled NAV even after the equity close.
    end = now.date() - timedelta(days=1)
    calendar = get_trading_dates("cn", end - timedelta(days=990), end)
    if calendar is None or len(calendar) < 600:
        raise ValueError("Calendar unavailable")
    sessions = [d.date().isoformat() for d in calendar[-600:]]
    if kind == "fund":
        url = f"https://fund.eastmoney.com/pingzhongdata/{code}.js"
        response = requests.get(url, timeout=(4, 12))
        response.raise_for_status()
        name, rows = fund_rows(response.content.decode("utf-8-sig"), code)
        source = "Eastmoney"
    else:
        symbol = ("sh" if kind == "index" or code.startswith("6") else "sz") + code
        response = requests.get(
            "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get",
            params={"param": f"{symbol},day,,,640,qfq"}, timeout=(4, 12),
        )
        response.raise_for_status()
        name, rows = market_rows(response.json(), symbol, kind)
        source = "Tencent"
    series = dict(code=code, kind=kind, source=source, name=name, dates=sessions, prices=align(rows, sessions))
    if kind == "fund":
        # Never append this observation to the common window used by portfolio scenarios.
        series["nav_check"] = after_close_nav(rows, now)
    return series
