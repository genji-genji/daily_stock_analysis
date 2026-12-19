# -*- coding: utf-8 -*-
"""Margin-balance accumulation strategy.

Uses the margin financing balance published by 中证金融 — an official source
with ~14 years of daily history, unlike the northbound series which stopped
being disclosed in 2024.

Unlike the density rules that read a *flow* series, this reads a *stock*
series (the outstanding balance). Daily net buying is therefore the first
difference of the balance, and the level itself matters as a risk gauge:

- **Direction** comes from cumulative net buying over ``lookback`` sessions.
- **Risk** comes from where the balance sits in its own history. A high
  percentile means leverage is crowded, which historically amplifies drawdowns
  rather than predicting them — so it caps the strength instead of flipping the
  sign.
"""

from __future__ import annotations

from typing import Optional

from src.strategies.base import BEARISH, BULLISH, NEUTRAL, DataNeed, Signal, Strategy, StrategyContext


class MarginBalanceStrategy(Strategy):
    strategy_id = "margin_balance"
    display_name = "融资余额"
    category = "capital"
    description = "融资余额的净买入趋势，叠加杠杆拥挤度风险约束"
    default_params = {
        "lookback": 20,
        "min_net_buy": 50.0,       # 亿元，累计净买入门槛
        "min_positive_days": 10,   # lookback 内净买入天数下限
        "crowded_percentile": 0.90,
        "cold_percentile": 0.20,
    }
    data_needs = [DataNeed(kind="capital", label="margin balance series")]
    market_regimes = ["any"]

    def evaluate(self, ctx: StrategyContext) -> Optional[Signal]:
        code = self.params.get("code")
        capital = ctx.capital(code) if code else self._default_capital(ctx)
        if not capital:
            return None

        series = capital.get("margin_series") or []
        values = [float(v) for v in series if v is not None]
        lookback = int(self.params["lookback"])
        if len(values) < lookback + 1:
            return None

        window = values[-(lookback + 1):]
        diffs = [window[i] - window[i - 1] for i in range(1, len(window))]
        net_buy = sum(diffs)
        positive_days = sum(1 for d in diffs if d > 0)

        # Where does the current level sit in its own rolling history?
        history = values[-min(len(values), 250):]
        current = values[-1]
        percentile = (
            sum(1 for v in history if v < current) / len(history) if history else 0.5
        )

        inputs = {
            "balance": round(current, 2),
            "net_buy": round(net_buy, 2),
            "positive_days": positive_days,
            "lookback": lookback,
            "percentile": round(percentile, 3),
        }

        cond_net = net_buy >= float(self.params["min_net_buy"])
        cond_days = positive_days >= int(self.params["min_positive_days"])
        crowded = percentile >= float(self.params["crowded_percentile"])

        score = 0.0
        score += 0.45 if cond_net else 0.0
        score += 0.35 if cond_days else 0.0

        if cond_net and cond_days:
            direction = BULLISH
        elif net_buy < 0 and not cond_days:
            direction = BEARISH
            score = min(1.0, score + 0.3)
        else:
            direction = NEUTRAL

        # Crowded leverage does not invert the signal; it discounts conviction.
        if crowded:
            score *= 0.6

        return self._signal(
            direction,
            round(min(1.0, score), 4),
            detail={
                "net_buy_ok": bool(cond_net),
                "days_ok": bool(cond_days),
                "leverage_crowded": bool(crowded),
                "state": (
                    "crowded_long" if crowded and direction == BULLISH
                    else "accumulating" if direction == BULLISH
                    else "deleveraging" if direction == BEARISH
                    else "mixed"
                ),
            },
            inputs=inputs,
            as_of=ctx.as_of,
        )

    def _default_capital(self, ctx: StrategyContext) -> dict:
        for code in ctx.params.get("codes", []):
            cap = ctx.capital(code)
            if cap:
                return cap
        return {}