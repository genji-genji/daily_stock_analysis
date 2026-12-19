# -*- coding: utf-8 -*-
"""Northbound flow adapter — the capital series that is actually reachable.

East Money's fund-flow endpoints currently refuse connections from this host,
but the northbound (沪深港通) series comes from HKEX via a different path and
still works, with history back to 2014.

The strategies care about *behaviour* — is large money being accumulated
systematically — not about which channel it used. So the same density logic
that ran on 超大单 runs here on northbound net flow.
"""

from __future__ import annotations

import logging
from typing import Dict, List, Optional

import pandas as pd

logger = logging.getLogger(__name__)


def load_northbound_history() -> Optional[pd.DataFrame]:
    """Return ``date / north_net`` in 亿元 for the full available history."""
    try:
        import akshare as ak
    except ImportError:
        logger.warning("[northbound] akshare not installed")
        return None

    frames = []
    for symbol, tag in (("沪股通", "sh"), ("深股通", "sz")):
        try:
            raw = ak.stock_hsgt_hist_em(symbol=symbol)
        except Exception as exc:  # noqa: BLE001 - provider failure must not break a run
            logger.warning("[northbound] %s fetch failed: %s", symbol, exc)
            continue
        if raw is None or raw.empty:
            continue

        col_date = next((c for c in ("日期", "date") if c in raw.columns), None)
        col_net = next(
            (c for c in raw.columns if "当日成交净买额" in c or "净买额" in c), None
        )
        if col_date is None or col_net is None:
            logger.warning("[northbound] unexpected columns for %s: %s",
                           symbol, list(raw.columns)[:6])
            continue

        part = pd.DataFrame({
            "date": pd.to_datetime(raw[col_date], errors="coerce"),
            tag: pd.to_numeric(raw[col_net], errors="coerce"),
        }).dropna(subset=["date"])
        frames.append(part)

    if not frames:
        return None

    merged = frames[0]
    for part in frames[1:]:
        merged = merged.merge(part, on="date", how="outer")
    value_cols = [c for c in merged.columns if c != "date"]
    merged["north_net"] = merged[value_cols].sum(axis=1, min_count=1)
    merged = merged.dropna(subset=["north_net"]).sort_values("date").reset_index(drop=True)
    return merged[["date", "north_net"]]


def build_north_context(
    history: Optional[pd.DataFrame],
    as_of: str,
    lookback: int = 60,
    max_staleness_days: int = 10,
) -> Dict[str, List[float]]:
    """Slice history up to ``as_of``; truncation keeps the replay honest.

    Also enforces freshness. HKEX stopped publishing daily northbound net-buy
    figures around 2024-08-18, so any series ending long before ``as_of`` is a
    dead feed, not a live signal. Returning ``{}`` makes the strategy report
    *skipped* instead of computing a confident verdict from years-old data.
    """
    if history is None or history.empty:
        return {}
    cutoff = pd.Timestamp(as_of)
    visible = history[history["date"] <= cutoff]
    if visible.empty:
        return {}

    last_date = visible["date"].max()
    staleness = (cutoff - last_date).days
    if staleness > max_staleness_days:
        logger.info(
            "[northbound] series is stale for %s: last data %s (%d days old), skipping",
            as_of, last_date.date(), staleness,
        )
        return {}

    series = visible["north_net"].tail(lookback).tolist()
    return {"north_series": [float(v) for v in series]}