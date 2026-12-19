# -*- coding: utf-8 -*-
"""Northbound accumulation-density strategy.

Behavioural twin of ``super_large_density``, applied to the northbound
(沪深港通) net flow instead of the super-large order bucket.

Why this exists: the two series answer the same question — *is large,
patient money being accumulated systematically?* — but only the northbound
series has long, reliably reachable history. Using it lets the density rule be
back-tested over multiple years instead of six months.

Three conditions, same shape as the super-large version:

1. **Scale today** — today's net inflow exceeds ``min_today``.
2. **Short momentum** — at least ``min_pos_short`` of the last ``short_window``
   sessions were net-buy days.
3. **Density** — at least ``min_pos_long`` of the last ``long_window`` sessions
   were net-buy days.

An exit guard fires on ``exit_neg_days`` consecutive net-sell sessions.
"""

from __future__ import annotations

from typing import Optional

from src.strategies.base import BEARISH, BULLISH, NEUTRAL, DataNeed, Signal, Strategy, StrategyContext


class NorthboundDensityStrategy(Strategy):
    strategy_id = "northbound_density"
    display_name = "北向密度"
    category = "capital"
    description = "北向资金是否在系统性地持续净买入（密度而非单日金额）"
    default_params = {
        "short_window": 5,
        "min_pos_short": 3,
        "long_window": 20,
        "min_pos_long": 10,
        "min_today": 30.0,        # 亿元
        "exit_neg_days": 3,
    }
    data_needs = [DataNeed(kind="capital", label="northbound net flow series")]
    market_regimes = ["any"]

    def evaluate(self, ctx: StrategyContext) -> Optional[Signal]:
        code = self.params.get("code")
        capital = ctx.capital(code) if code else self._default_capital(ctx)
        if not capital:
            return None

        series = capital.get("north_series") or []
        values = [float(v) for v in series if v is not None]
        if len(values) < int(self.params["long_window"]):
            return None

        short_w = int(self.params["short_window"])
        long_w = int(self.params["long_window"])
        today = values[-1]
        pos_short = sum(1 for v in values[-short_w:] if v > 0)
        pos_long = sum(1 for v in values[-long_w:] if v > 0)
        cum_short = sum(values[-short_w:])
        cum_long = sum(values[-long_w:])

        inputs = {
            "today": round(today, 2),
            "pos_short": pos_short,
            "short_window": short_w,
            "pos_long": pos_long,
            "long_window": long_w,
            "cum_short": round(cum_short, 2),
            "cum_long": round(cum_long, 2),
        }

        exit_days = int(self.params["exit_neg_days"])
        if len(values) >= exit_days and all(v < 0 for v in values[-exit_days:]):
            return self._signal(
                BEARISH, 0.8,
                detail={"state": "outflow", "reason": f"{exit_days} consecutive net-sell days"},
                inputs=inputs, as_of=ctx.as_of,
            )

        cond_scale = today > float(self.params["min_today"])
        cond_short = pos_short >= int(self.params["min_pos_short"])
        cond_long = pos_long >= int(self.params["min_pos_long"])

        score = 0.0
        score += 0.3 if cond_scale else 0.0
        score += 0.3 if cond_short else 0.0
        score += 0.4 if cond_long else 0.0

        direction = BULLISH if (cond_scale and cond_short and cond_long) else NEUTRAL

        return self._signal(
            direction,
            round(min(1.0, score), 4),
            detail={
                "state": "accumulating" if direction == BULLISH else "mixed",
                "scale_ok": bool(cond_scale),
                "momentum_ok": bool(cond_short),
                "density_ok": bool(cond_long),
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