# -*- coding: utf-8 -*-
"""Capital-flow adapter for the strategy layer.

DSA's ``get_capital_flow_context`` returns only a same-day snapshot, so the
``super_large_density`` strategy has no series to read and is always skipped.
This module fills that gap by pulling the free East Money history through
akshare and exposing it in the shape the strategy expects.

Everything here is a **provider detail**: the strategy itself stays pure and
only ever sees ``{"super_large_series": [...]}``.
"""

from __future__ import annotations

import logging
from typing import Dict, List, Optional

import pandas as pd

logger = logging.getLogger(__name__)


def load_super_large_history(days: int = 160) -> Optional[pd.DataFrame]:
    """Return ``date / super_large_net / main_net_flow`` for recent sessions.

    Values are in 亿元 (100 million CNY) to match the strategy thresholds.
    """
    try:
        import akshare as ak
    except ImportError:
        logger.warning("[capital] akshare not installed; skipping capital history")
        return None

    try:
        raw = ak.stock_fund_flow_market_em()
    except Exception as exc:  # noqa: BLE001 - provider failure must not break a run
        logger.warning("[capital] market fund flow fetch failed: %s", exc)
        return None

    if raw is None or raw.empty:
        return None

    col_date = next((c for c in ("日期", "date") if c in raw.columns), None)
    col_sl = next((c for c in raw.columns if "超大单" in c and "净额" in c), None)
    col_main = next((c for c in raw.columns if "主力" in c and "净额" in c), None)
    if col_date is None or col_sl is None:
        logger.warning("[capital] unexpected columns: %s", list(raw.columns)[:8])
        return None

    out = pd.DataFrame({
        "date": pd.to_datetime(raw[col_date], errors="coerce"),
        # East Money reports yuan; the strategy works in 亿.
        "super_large_net": pd.to_numeric(raw[col_sl], errors="coerce") / 1e8,
        "main_net_flow": (
            pd.to_numeric(raw[col_main], errors="coerce") / 1e8
            if col_main else float("nan")
        ),
    })
    out = out.dropna(subset=["date", "super_large_net"]).sort_values("date")
    return out.tail(days).reset_index(drop=True)


def build_capital_context(
    history: Optional[pd.DataFrame],
    as_of: str,
    lookback: int = 60,
    max_staleness_days: int = 10,
) -> Dict[str, List[float]]:
    """Slice history up to ``as_of`` and shape it for the strategy.

    The truncation is what keeps the replay honest: a verdict printed for
    ``as_of`` may only see flows dated ``<= as_of``.

    The freshness guard matters just as much. East Money rate-limits by IP, and
    a cached or truncated response would otherwise be passed off as today's
    flow — the strategy would then act on stale data while reporting success.
    """
    if history is None or history.empty:
        return {}
    cutoff = pd.Timestamp(as_of)
    visible = history[history["date"] <= cutoff]
    if visible.empty:
        return {}

    last_date = visible["date"].max()
    if (cutoff - last_date).days > max_staleness_days:
        logger.info(
            "[capital] series is stale for %s: last data %s (%d days old), skipping",
            as_of, last_date.date(), (cutoff - last_date).days,
        )
        return {}

    series = visible["super_large_net"].tail(lookback).tolist()
    return {"super_large_series": [float(v) for v in series]}


def attach_capital(
    per_date_capital: Dict[str, Dict[str, List[float]]],
    code: str,
) -> Dict[str, Dict[str, List[float]]]:
    """Re-key a per-date capital map onto the code the strategies read.

    ``StrategyContext.capital(code)`` looks up by code, but the capital flow is
    market-wide. The replay passes one date at a time, so the mapping is simply
    ``{code: payload}`` for the date being evaluated.
    """
    return {code: per_date_capital} if per_date_capital else {}