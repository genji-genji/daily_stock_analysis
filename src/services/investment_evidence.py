"""Annual disclosures and trailing valuation evidence for A-share research."""
import logging
import math
from datetime import datetime, timedelta, timezone

import pandas as pd

from data_provider.baostock_fetcher import BaostockFetcher
from src.strategies.quality import factors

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


def valuation(bars, cutoff):
    data = bars.loc[(bars.tradestatus == "1") & (bars.date <= cutoff)].copy()
    if data.empty or data.date.duplicated().any():
        raise ValueError("No unique daily data")
    data = data.sort_values("date").tail(253)
    data = data.assign(report_date=None, announce_date=None, netProfit=0, CFOToNP=0)
    panel = factors(data)
    return dict(date=panel.index[-1], pe=_number(panel.pe.iloc[-1]),
                percentile=_number(panel.pe_percentile.iloc[-1]),
                observations=int(panel.pe.iloc[:-1].count()))


def get_evidence(code):
    today = datetime.now(timezone(timedelta(hours=8))).date()
    cutoff = today.isoformat()
    symbol = ("sh." if code.startswith("6") else "sz.") + code
    reports, prices, missing = [], None, []
    with BaostockFetcher()._baostock_session() as bs:
        try:
            bars = _read(bs.query_history_k_data_plus(
                symbol, "date,tradestatus,peTTM", start_date=(today - timedelta(days=540)).isoformat(),
                end_date=cutoff, frequency="d", adjustflag="3"))
            prices = valuation(bars, cutoff)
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
