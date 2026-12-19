# -*- coding: utf-8 -*-
"""Volatility regime strategy.

Classifies the current volatility state and returns a *risk-budget* verdict
rather than a directional one. It is deliberately non-directional: its job is
to say how much room the market has for a position, which is orthogonal to the
ma_cross / volume_breakout direction calls.

Rules:
- ``vol`` = annualised stdev of daily returns over ``window`` bars
- regime = low / normal / high by comparing ``vol`` to ``low_threshold`` and
  ``high_threshold``
- direction = always neutral
- strength scales with how far ``vol`` sits from the normal band

This mirrors the widely-used volatility-targeting construction
(position ∝ target_vol / realised_vol) in a discrete, auditable form.
"""

from __future__ import annotations

from typing import Optional

import numpy as np
import pandas as pd

from src.strategies.base import NEUTRAL, DataNeed, Signal, Strategy, StrategyContext


class VolatilityRegimeStrategy(Strategy):
    strategy_id = "volatility_regime"
    display_name = "波动率状态"
    category = "risk"
    description = "按已实现波动率划分风险预算档位（低波/常态/高波）"
    default_params = {
        "window": 20,
        "low_threshold": 0.15,   # annualised
        "high_threshold": 0.35,
        "trading_days": 244,
    }
    data_needs = [DataNeed(kind="daily", days=160, label="OHLCV")]
    market_regimes = ["any"]

    def evaluate(self, ctx: StrategyContext) -> Optional[Signal]:
        code = self.params.get("code")
        df = ctx.daily(code) if code else self._default_daily(ctx)
        window = int(self.params["window"])
        if df is None or len(df) < window + 2:
            return None

        close = pd.to_numeric(df["close"], errors="coerce").dropna()
        if len(close) < window + 2:
            return None

        returns = close.pct_change().dropna().iloc[-window:]
        if len(returns) < window:
            return None

        vol = float(returns.std() * np.sqrt(float(self.params["trading_days"])))
        low = float(self.params["low_threshold"])
        high = float(self.params["high_threshold"])

        if vol <= low:
            regime = "low"
            # Closer to zero vol -> closer to full strength.
            strength = 0.5 + 0.5 * min(1.0, (low - vol) / max(low, 1e-9))
        elif vol >= high:
            regime = "high"
            strength = 0.5 + 0.5 * min(1.0, (vol - high) / max(high, 1e-9))
        else:
            regime = "normal"
            # In the middle band strength reflects the distance to the midpoint.
            mid = (low + high) / 2.0
            distance = abs(vol - mid) / max((high - low) / 2.0, 1e-9)
            strength = max(0.0, min(1.0, 1.0 - distance)) * 0.5

        # Express the regime as a risk scale in [0, 1]: 1.0 = volatility at or below
        # target, lower values = volatility above target. This describes the
        # environment; it is not a position recommendation.
        if regime == "low":
            risk_scale = 1.0
        elif regime == "high":
            risk_scale = min(1.0, high / max(vol, 1e-9))
        else:
            risk_scale = min(1.0, (low + high) / 2.0 / max(vol, 1e-9))

        return self._signal(
            NEUTRAL,
            round(strength, 4),
            detail={
                "regime": regime,
                "annualised_vol": round(vol, 4),
                "risk_scale": round(risk_scale, 3),
            },
            inputs={
                "window": window,
                "low_threshold": low,
                "high_threshold": high,
                "observations": len(returns),
            },
            as_of=ctx.as_of,
        )

    def _default_daily(self, ctx: StrategyContext) -> Optional[pd.DataFrame]:
        for code in ctx.params.get("codes", []):
            df = ctx.daily(code)
            if df is not None:
                return df
        return None