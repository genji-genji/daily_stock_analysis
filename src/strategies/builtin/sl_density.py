# -*- coding: utf-8 -*-
"""Large-order accumulation density strategy.

Tests whether large orders (``>= 1,000,000 CNY`` per trade, "超大单") are being
accumulated systematically rather than in a single burst. Three independent
conditions must hold:

1. **Scale today** — today's super-large net inflow exceeds ``min_today``.
2. **Short momentum** — at least ``min_pos_short`` of the last ``short_window``
   sessions were net-buy days.
3. **Density** — at least ``min_pos_long`` of the last ``long_window`` sessions
   were net-buy days.

This is the Kyle (1985) informed-trader intuition expressed as a countable rule:
the informed trader splits orders across days, so density (not magnitude) is the
signal.

Data note
---------
The free data sources expose only a short capital-flow history, so the strategy
declares a ``capital`` need and reads a ``series`` of daily super-large net flow
values from the context. When that series is unavailable the strategy returns
``None`` and the runner records it as skipped — it never fabricates values.
"""

from __future__ import annotations

from typing import Optional

from src.strategies.base import BEARISH, BULLISH, NEUTRAL, DataNeed, Signal, Strategy, StrategyContext


class SuperLargeDensityStrategy(Strategy):
    strategy_id = "super_large_density"
    display_name = "大单密度"
    category = "capital"
    description = "超大单是否在系统性地持续买入（密度而非单日金额）"
    default_params = {
        "short_window": 5,
        "min_pos_short": 3,
        "long_window": 20,
        "min_pos_long": 10,
        "min_today": 50.0,        # 亿元
        "exit_neg_days": 3,
    }
    data_needs = [DataNeed(kind="capital", label="super-large net flow series")]
    market_regimes = ["any"]

    def evaluate(self, ctx: StrategyContext) -> Optional[Signal]:
        code = self.params.get("code")
        capital = ctx.capital(code) if code else self._default_capital(ctx)
        if not capital:
            return None

        series = capital.get("super_large_series") or []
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

        # ── exit guard: consecutive net-sell days ──
        exit_days = int(self.params["exit_neg_days"])
        if len(values) >= exit_days and all(v < 0 for v in values[-exit_days:]):
            return self._signal(
                BEARISH, 0.8,
                detail={"state": "distribution", "reason": f"{exit_days} consecutive net-sell days"},
                inputs=inputs, as_of=ctx.as_of,
            )

        cond_scale = today > float(self.params["min_today"])
        cond_short = pos_short >= int(self.params["min_pos_short"])
        cond_long = pos_long >= int(self.params["min_pos_long"])

        score = 0.0
        score += 0.3 if cond_scale else 0.0
        score += 0.3 if cond_short else 0.0
        score += 0.4 if cond_long else 0.0

        if cond_scale and cond_short and cond_long:
            direction = BULLISH
        elif cond_long and not cond_short:
            direction = NEUTRAL      # accumulation paused
        else:
            direction = NEUTRAL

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