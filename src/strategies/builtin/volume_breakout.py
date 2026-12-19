# -*- coding: utf-8 -*-
"""Volume breakout strategy.

Detects a close above the recent range high on expanded volume, then grades the
signal by how much room the breakout had and whether the trend behind it was
already constructive.

Rules are expressed as fixed thresholds so the output is reproducible:

- breakout = latest close > max(close) of the prior ``lookback`` bars
- volume confirmation = latest volume / prior-``lookback`` average >= ``min_volume_ratio``
- trend filter = close above its ``ma_period`` average
"""

from __future__ import annotations

from typing import Optional

import pandas as pd

from src.strategies.base import BEARISH, BULLISH, NEUTRAL, DataNeed, Signal, Strategy, StrategyContext


class VolumeBreakoutStrategy(Strategy):
    strategy_id = "volume_breakout"
    display_name = "放量突破"
    category = "technical"
    description = "收盘价突破前期区间高点且成交量放大"
    default_params = {
        "lookback": 20,
        "min_volume_ratio": 1.5,
        "ma_period": 20,
        "max_chase_pct": 8.0,
    }
    data_needs = [DataNeed(kind="daily", days=120, label="OHLCV")]
    market_regimes = ["trending_up", "breakout"]

    def evaluate(self, ctx: StrategyContext) -> Optional[Signal]:
        code = self.params.get("code")
        df = ctx.daily(code) if code else self._default_daily(ctx)
        if df is None:
            return None

        lookback = int(self.params["lookback"])
        if len(df) < lookback + 2:
            return None

        close = pd.to_numeric(df["close"], errors="coerce")
        volume = pd.to_numeric(df["volume"], errors="coerce")
        if close.isna().iloc[-1] or volume.isna().iloc[-1]:
            return None

        price = float(close.iloc[-1])
        prior_high = float(close.iloc[-(lookback + 1):-1].max())
        prior_vol = volume.iloc[-(lookback + 1):-1]
        vol_ratio = float(volume.iloc[-1] / prior_vol.mean()) if prior_vol.mean() else 1.0

        ma = close.rolling(int(self.params["ma_period"]),
                           min_periods=int(self.params["ma_period"])).mean().iloc[-1]
        above_ma = bool(not pd.isna(ma) and price > float(ma))

        breakout_pct = (price / prior_high - 1.0) * 100 if prior_high else 0.0
        is_breakout = prior_high > 0 and price > prior_high
        vol_ok = vol_ratio >= float(self.params["min_volume_ratio"])
        not_chasing = breakout_pct <= float(self.params["max_chase_pct"])

        inputs = {
            "close": round(price, 4),
            "prior_high": round(prior_high, 4),
            "breakout_pct": round(breakout_pct, 2),
            "volume_ratio": round(vol_ratio, 3),
            "ma": None if pd.isna(ma) else round(float(ma), 4),
        }

        if not is_breakout:
            # Below the prior range high: bearish only if also under the MA.
            return self._signal(
                BEARISH if not above_ma else NEUTRAL,
                0.3 if not above_ma else 0.15,
                detail={"breakout": False, "above_ma": above_ma},
                inputs=inputs,
                as_of=ctx.as_of,
            )

        score = 0.45                       # breakout happened
        score += 0.3 if vol_ok else 0.0    # volume confirmed
        score += 0.15 if above_ma else 0.0
        if not_chasing:
            score += 0.1
        else:
            score *= 0.55                  # chasing an extended bar

        direction = BULLISH if (vol_ok and above_ma) else NEUTRAL

        return self._signal(
            direction,
            round(min(1.0, score), 4),
            detail={
                "breakout": True,
                "volume_confirmed": bool(vol_ok),
                "above_ma": above_ma,
                "within_chase_limit": bool(not_chasing),
            },
            inputs=inputs,
            as_of=ctx.as_of,
        )

    def _default_daily(self, ctx: StrategyContext) -> Optional[pd.DataFrame]:
        for code in ctx.params.get("codes", []):
            df = ctx.daily(code)
            if df is not None:
                return df
        return None