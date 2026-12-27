"""Annual disclosures and trailing valuation evidence for A-share research."""
import logging
import math
from datetime import datetime, timedelta, timezone

import pandas as pd

from data_provider.baostock_fetcher import BaostockFetcher
from src.core.trading_calendar import get_trading_dates
from src.strategies.quality import positive_multiple_rank

logger = logging.getLogger(__name__)


def _number(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _read(query):
    if query.error_code != "0":
        raise ValueError("BaoStock query rejected")
    data = query.get_data()
    if query.error_code != "0":
        raise ValueError("Incomplete BaoStock response")
    return data


def annual_row(profit, cash, symbol, year, cutoff):
    period = f"{year}-12-31"
    if profit.empty:
        return None
    rows = profit.loc[(profit.code == symbol) & (profit.statDate == period)
                      & (profit.pubDate > period) & (profit.pubDate < cutoff)]
    if rows.empty:
        return None
    latest = rows.sort_values("pubDate").iloc[-1]
    announced = latest.pubDate
    if datetime.strptime(announced, "%Y-%m-%d").date().isoformat() != announced:
        raise ValueError("Invalid report date")
    ratio = None
    if not cash.empty:
        match = cash.loc[(cash.code == symbol) & (cash.statDate == period)
                         & (cash.pubDate == announced)]
        if len(match) == 1:
            ratio = _number(match.iloc[0].CFOToNP)
    return dict(report_date=period, announce_date=announced, roe=_number(latest.roeAvg),
                net_profit=_number(latest.netProfit), cash_ratio=ratio)


def valuation(bars, cutoff, symbol=None):
    if symbol and ("code" not in bars or not bars.code.eq(symbol).fillna(False).all()):
        raise ValueError("Unexpected security")
    data = bars.loc[(bars.tradestatus == "1") & (bars.date <= cutoff)].copy()
    if data.empty or data.date.duplicated().any():
        raise ValueError("No unique daily data")
    data = data.sort_values("date").tail(253)
    if any(datetime.strptime(d, "%Y-%m-%d").date().isoformat() != d for d in data.date):
        raise ValueError("Unexpected valuation date")
    pe, pe_rank = positive_multiple_rank(data.peTTM)
    pb, pb_rank = positive_multiple_rank(data.get("pbMRQ", pd.Series(index=data.index, dtype=float)))
    return dict(date=data.date.iloc[-1], pe=_number(pe.iloc[-1]),
                percentile=_number(pe_rank.iloc[-1]), observations=int(pe.iloc[:-1].count()),
                pb=_number(pb.iloc[-1]), pb_percentile=_number(pb_rank.iloc[-1]),
                pb_observations=int(pb.iloc[:-1].count()))


def valuation_cutoff(now):
    """Avoid treating a partial session as the latest daily close."""
    last = now.date() - timedelta(days=int(now.hour < 15))
    calendar = get_trading_dates("cn", last - timedelta(days=45), last)
    if calendar is None or calendar.empty:
        return last.isoformat(), None
    day = calendar[-1].date().isoformat()
    return day, day


def get_evidence(code):
    now = datetime.now(timezone(timedelta(hours=8)))
    today = now.date()
    cutoff = today.isoformat()
    symbol = ("sh." if code.startswith("6") else "sz.") + code
    reports, prices, missing = [], None, []
    with BaostockFetcher()._baostock_session() as bs:
        try:
            end, expected = valuation_cutoff(now)
            bars = _read(bs.query_history_k_data_plus(
                symbol, "date,code,tradestatus,peTTM,pbMRQ", start_date=(today - timedelta(days=540)).isoformat(),
                end_date=end, frequency="d", adjustflag="3"))
            prices = valuation(bars, end, symbol)
            prices["expected_date"] = expected
        except Exception:
            logger.warning("Investment valuation unavailable for %s", code)
            missing.append("valuation")
        for year in range(today.year - 1, today.year - 4, -1):
            try:
                profit = _read(bs.query_profit_data(code=symbol, year=year, quarter=4))
                row = annual_row(profit, pd.DataFrame(), symbol, year, cutoff)
                if row is None:
                    continue
                reports.append(row)
                cash = _read(bs.query_cash_flow_data(code=symbol, year=year, quarter=4))
                reports[-1] = annual_row(profit, cash, symbol, year, cutoff)
            except Exception:
                logger.warning("Investment disclosure incomplete for %s in %s", code, year)
                missing.append(str(year))
    if not reports and prices is None:
        raise ValueError("No usable data")
    return dict(code=code, as_of=cutoff, source="BaoStock", valuation=prices,
                reports=reports, missing=missing)
