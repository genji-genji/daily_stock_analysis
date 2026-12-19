# -*- coding: utf-8 -*-
"""Capital-flow adapters for the sources that are actually reachable.

Status as of this writing, verified against the installed akshare:

=================================== ======== ==================================
source                              status   why
=================================== ======== ==================================
margin balance (中证金融)           usable   official, ~14y of daily history
dragon-tiger list (交易所)          usable   official, per-session
block trades (交易所)               usable   official, per-session
northbound net flow                 dead     HKEX stopped disclosing 2024-08-18
super-large buckets (East Money)    blocked  host-level rate limit
=================================== ======== ==================================

Each adapter returns plain series/dicts so the strategies stay pure. Every
loader tolerates failure and returns ``None`` — a dead feed must look dead, not
like a neutral signal.
"""

from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional

import pandas as pd

logger = logging.getLogger(__name__)


# ═══════════════════════════════════════════════════════════════
# 融资余额（中证金融 · 官方 · 长期历史）
# ═══════════════════════════════════════════════════════════════

def load_margin_history() -> Optional[pd.DataFrame]:
    """Daily margin balance history, in 亿元.

    Returns columns ``date`` / ``margin_balance`` / ``margin_buy``.
    """
    try:
        import akshare as ak
    except ImportError:
        logger.warning("[margin] akshare not installed")
        return None

    try:
        raw = ak.stock_margin_account_info()
    except Exception as exc:  # noqa: BLE001
        logger.warning("[margin] fetch failed: %s", exc)
        return None

    if raw is None or raw.empty:
        return None

    col_date = next((c for c in ("日期", "date") if c in raw.columns), None)
    col_bal = next((c for c in raw.columns if c == "融资余额"), None)
    col_buy = next((c for c in raw.columns if "融资买入额" in c), None)
    if col_date is None or col_bal is None:
        logger.warning("[margin] unexpected columns: %s", list(raw.columns)[:8])
        return None

    # akshare already reports these in 亿元 (e.g. 21720.64 == 2.17万亿).
    # Dividing by 1e8 again turns the series into ~2e-4 and silently disables
    # every threshold in the strategy, so no conversion is applied here.
    out = pd.DataFrame({
        "date": pd.to_datetime(raw[col_date], errors="coerce"),
        "margin_balance": pd.to_numeric(raw[col_bal], errors="coerce"),
        "margin_buy": (
            pd.to_numeric(raw[col_buy], errors="coerce") if col_buy else float("nan")
        ),
    })
    out = out.dropna(subset=["date", "margin_balance"]).sort_values("date")
    return out.reset_index(drop=True)


def build_margin_context(
    history: Optional[pd.DataFrame],
    as_of: str,
    lookback: int = 90,
    max_staleness_days: int = 10,
) -> Dict[str, List[float]]:
    """Slice margin balance up to ``as_of`` with a freshness guard."""
    if history is None or history.empty:
        return {}
    cutoff = pd.Timestamp(as_of)
    visible = history[history["date"] <= cutoff]
    if visible.empty:
        return {}

    last_date = visible["date"].max()
    if (cutoff - last_date).days > max_staleness_days:
        logger.info("[margin] stale for %s: last %s", as_of, last_date.date())
        return {}

    series = visible["margin_balance"].tail(lookback).tolist()
    return {"margin_series": [float(v) for v in series]}


# ═══════════════════════════════════════════════════════════════
# 龙虎榜（交易所 · 官方）
# ═══════════════════════════════════════════════════════════════

def load_dragon_tiger(as_of: str, window_days: int = 5) -> Optional[Dict[str, Any]]:
    """Aggregate the dragon-tiger list over the ``window_days`` before ``as_of``."""
    try:
        import akshare as ak
    except ImportError:
        return None

    end = pd.Timestamp(as_of)
    start = end - pd.Timedelta(days=window_days * 2)
    try:
        raw = ak.stock_lhb_detail_em(
            start_date=start.strftime("%Y%m%d"),
            end_date=end.strftime("%Y%m%d"),
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("[dragon_tiger] fetch failed: %s", exc)
        return None

    if raw is None or raw.empty:
        return None

    col_net = next((c for c in raw.columns if "龙虎榜净买额" in c), None)
    col_date = next((c for c in raw.columns if "上榜日" in c or c == "日期"), None)
    if col_net is None:
        return None

    net = pd.to_numeric(raw[col_net], errors="coerce").dropna()
    if net.empty:
        return None

    return {
        "dragon_tiger_net": float(net.sum() / 1e8),
        "dragon_tiger_count": int(len(net)),
        "dragon_tiger_pos_ratio": float((net > 0).sum() / len(net)),
        "window_days": window_days,
    }


def build_dragon_tiger_context(
    as_of: str,
    loader=load_dragon_tiger,
) -> Dict[str, Any]:
    data = loader(as_of)
    return data or {}


# ═══════════════════════════════════════════════════════════════
# 大宗交易（交易所 · 官方）
# ═══════════════════════════════════════════════════════════════

def load_block_trades(as_of: str, window_days: int = 5) -> Optional[Dict[str, Any]]:
    """Aggregate block-trade premium/discount over the recent window."""
    try:
        import akshare as ak
    except ImportError:
        return None

    end = pd.Timestamp(as_of)
    start = end - pd.Timedelta(days=window_days * 2)
    try:
        raw = ak.stock_dzjy_mrtj(
            start_date=start.strftime("%Y%m%d"),
            end_date=end.strftime("%Y%m%d"),
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("[block_trade] fetch failed: %s", exc)
        return None

    if raw is None or raw.empty:
        return None

    # akshare names this column 折溢率 (three characters), while other
    # endpoints use 折溢价 / 折溢价率. Match the common prefix.
    col_prem = next((c for c in raw.columns if "折溢" in c), None)
    col_amt = next((c for c in raw.columns if "成交总额" in c), None)
    if col_prem is None:
        logger.warning("[block_trade] no premium column in %s", list(raw.columns))
        return None

    prem = pd.to_numeric(raw[col_prem], errors="coerce").dropna()
    if prem.empty:
        return None

    # akshare reports 成交总额 in 万元 (e.g. 694709 == 69.47亿), so divide by 1e4
    # to reach 亿元. An extra 1e4 would make the figure three orders too small.
    total_amount = (
        float(pd.to_numeric(raw[col_amt], errors="coerce").dropna().sum() / 1e4)
        if col_amt else float("nan")
    )
    return {
        "block_trade_avg_premium": float(prem.mean()),
        "block_trade_premium_ratio": float((prem > 0).sum() / len(prem)),
        "block_trade_count": int(len(prem)),
        "block_trade_amount": total_amount,
        "window_days": window_days,
    }


def build_block_trade_context(
    as_of: str,
    loader=load_block_trades,
) -> Dict[str, Any]:
    data = loader(as_of)
    return data or {}