# -*- coding: utf-8 -*-
"""MA golden-cross strategy (executable twin of ``strategies/ma_golden_cross.yaml``).

The YAML version is a natural-language brief for the agent. This module
implements the same idea as fixed arithmetic so the result is reproducible:

1. **Cross detection** — MA5 crossed above MA10 within the last
   ``cross_window`` bars (or, in ``slow`` mode, MA10 above MA20).
2. **Volume confirmation** — volume on the cross bar vs. the 5-day average.
3. **Trend backdrop** — position of price relative to MA20 and the slope of
   MA20 decide whether a cross is a continuation or a knife-catch.
4. **Deviation guard** — refuse to chase when price is already stretched above
   the fast average (the "严进" rule, expressed as ``max_deviation_pct``).

Strength is a weighted sum of the satisfied sub-conditions, so partial setups
degrade smoothly instead of flipping between 0 and 1.
"""

from __future__ import annotations

from typing import Optional

import pandas as pd

from src.strategies.base import BEARISH, BULLISH, NEUTRAL, DataNeed, Signal, Strategy, StrategyContext


class MaGoldenCrossStrategy(Strategy):
    strategy_id = "ma_golden_cross"
    display_name = "均线金叉"
    category = "technical"
    description = "MA5 上穿 MA10（或 MA10 上穿 MA20）配合量能确认的趋势信号"
    default_params = {
        "fast": 5,
        "mid": 10,
        "slow": 20,
        "cross_window": 3,
        "min_volume_ratio": 1.2,
        "max_deviation_pct": 5.0,
        "mode": "fast",  # "fast" (MA5xMA10) or "slow" (MA10xMA20)
    }
    data_needs = [DataNeed(kind="daily", days=120, label="OHLCV")]
    market_regimes = ["trending_up"]

    def evaluate(self, ctx: StrategyContext) -> Optional[Signal]:
        code = self.params.get("code")
        df = ctx.daily(code) if code else self._default_daily(ctx)
        if df is None or len(df) < self.params["slow"] + 5:
            return None

        ma_fast, ma_mid, ma_slow = self._moving_averages(df)
        if ma_fast is None:
            return None

        bar = len(df) - 1
        window = self.params["cross_window"]

        # ── 1. cross detection ──
        cross_pos = self._find_cross(ma_fast, ma_mid, bar, window)
        if cross_pos is None:
            # No cross in window: report the standing relationship at low strength.
            if ma_fast[-1] > ma_mid[-1]:
                return self._signal(
                    BULLISH, 0.25,
                    detail={"cross": "none", "state": "fast_above_mid"},
                    inputs=self._inputs(df, ma_fast, ma_mid, ma_slow),
                    as_of=ctx.as_of,
                )
            return self._signal(
                BEARISH if ma_fast[-1] < ma_mid[-1] else NEUTRAL, 0.2,
                detail={"cross": "none", "state": "fast_below_mid"},
                inputs=self._inputs(df, ma_fast, ma_mid, ma_slow),
                as_of=ctx.as_of,
            )

        # ── 2. volume confirmation on the cross bar ──
        vol_ratio = self._volume_ratio_at(df, cross_pos)
        vol_ok = vol_ratio >= self.params["min_volume_ratio"]

        # ── 3. trend backdrop ──
        price = float(df["close"].iloc[-1])
        above_slow = price > ma_slow[-1]
        slow_slope_up = ma_slow[-1] > ma_slow[-min(len(ma_slow), 5)]

        # ── 4. deviation guard ──
        deviation_pct = (price / ma_fast[-1] - 1.0) * 100 if ma_fast[-1] else 0.0
        not_stretched = abs(deviation_pct) <= self.params["max_deviation_pct"]

        score = 0.4                       # a cross happened at all
        score += 0.25 if vol_ok else 0.0
        score += 0.2 if above_slow else 0.0
        score += 0.15 if slow_slope_up else 0.0
        if not_stretched:
            score = min(1.0, score * 1.1)
        else:
            score *= 0.6

        direction = BULLISH if (above_slow or slow_slope_up) else NEUTRAL
        if not vol_ok and not above_slow:
            direction = NEUTRAL  # weak cross without confirmation

        return self._signal(
            direction,
            round(min(1.0, score), 4),
            detail={
                "cross": "golden",
                "bars_since_cross": bar - cross_pos,
                "volume_ratio": round(vol_ratio, 3),
                "volume_confirmed": bool(vol_ok),
                "above_ma_slow": bool(above_slow),
                "ma_slow_slope_up": bool(slow_slope_up),
                "deviation_pct": round(deviation_pct, 2),
                "deviation_ok": bool(not_stretched),
            },
            inputs=self._inputs(df, ma_fast, ma_mid, ma_slow),
            as_of=ctx.as_of,
        )

    # ── internals ──

    def _default_daily(self, ctx: StrategyContext) -> Optional[pd.DataFrame]:
        """Fall back to the context's single available frame (convenience)."""
        for code in ctx.params.get("codes", []):
            df = ctx.daily(code)
            if df is not None:
                return df
        return None

    def _moving_averages(self, df: pd.DataFrame):
        close = pd.to_numeric(df["close"], errors="coerce")
        if close.isna().all():
            return None, None, None
        fast = close.rolling(self.params["fast"], min_periods=self.params["fast"]).mean().tolist()
        mid = close.rolling(self.params["mid"], min_periods=self.params["mid"]).mean().tolist()
        slow = close.rolling(self.params["slow"], min_periods=self.params["slow"]).mean().tolist()
        return fast, mid, slow

    def _find_cross(self, fast, mid, bar: int, window: int) -> Optional[int]:
        for offset in range(window + 1):
            i = bar - offset
            if i < 1 or i >= len(fast):
                continue
            if any(pd.isna(v) for v in (fast[i], mid[i], fast[i - 1], mid[i - 1])):
                continue
            if fast[i - 1] <= mid[i - 1] and fast[i] > mid[i]:
                return i
        return None

    def _volume_ratio_at(self, df: pd.DataFrame, pos: int) -> float:
        vol = pd.to_numeric(df["volume"], errors="coerce")
        if pos >= len(vol) or pd.isna(vol.iloc[pos]):
            return 1.0
        base = vol.iloc[max(0, pos - 5):pos]
        avg = base.mean()
        if not avg or pd.isna(avg):
            return 1.0
        return float(vol.iloc[pos] / avg)

    def _inputs(self, df: pd.DataFrame, fast, mid, slow) -> dict:
        def _last(seq):
            for v in reversed(seq):
                if not pd.isna(v):
                    return round(float(v), 4)
            return None

        return {
            "close": round(float(df["close"].iloc[-1]), 4),
            "ma_fast": _last(fast),
            "ma_mid": _last(mid),
            "ma_slow": _last(slow),
            "bars": len(df),
        }