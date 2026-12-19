# -*- coding: utf-8 -*-
"""Dragon-tiger (龙虎榜) institutional flow strategy.

The exchange publishes, for every session, which stocks hit abnormal-move
thresholds and how much the listed seats net-bought or net-sold. Aggregated over
a short window it answers: *are the active, informed seats accumulating?*

This is an official exchange disclosure, so it survives the data-source churn
that killed the northbound series.

Caveat kept explicit in the output: the list only covers stocks that triggered a
threshold, so it is a sample of abnormal activity, not the whole market. The
strategy therefore never claims market-wide breadth.
"""

from __future__ import annotations

from typing import Optional

from src.strategies.base import BEARISH, BULLISH, NEUTRAL, DataNeed, Signal, Strategy, StrategyContext


class DragonTigerStrategy(Strategy):
    strategy_id = "dragon_tiger"
    display_name = "龙虎榜"
    category = "capital"
    description = "龙虎榜净买额与净买入占比（仅覆盖异动股，非全市场）"
    default_params = {
        "min_net_buy": 5.0,        # 亿元
        "min_pos_ratio": 0.55,     # 净买入个股占比
        "min_count": 20,           # 样本量下限
    }
    data_needs = [DataNeed(kind="capital", label="dragon-tiger aggregate")]
    market_regimes = ["any"]

    def evaluate(self, ctx: StrategyContext) -> Optional[Signal]:
        code = self.params.get("code")
        capital = ctx.capital(code) if code else self._default_capital(ctx)
        if not capital:
            return None

        net = capital.get("dragon_tiger_net")
        count = capital.get("dragon_tiger_count")
        ratio = capital.get("dragon_tiger_pos_ratio")
        if net is None or count is None or ratio is None:
            return None
        if int(count) < int(self.params["min_count"]):
            return None

        inputs = {
            "net_buy": round(float(net), 2),
            "count": int(count),
            "pos_ratio": round(float(ratio), 3),
            "window_days": capital.get("window_days"),
        }

        cond_net = float(net) >= float(self.params["min_net_buy"])
        cond_ratio = float(ratio) >= float(self.params["min_pos_ratio"])

        score = 0.0
        score += 0.5 if cond_net else 0.0
        score += 0.3 if cond_ratio else 0.0
        # Breadth of participation adds a little on top of the raw amount.
        if cond_net and float(ratio) >= 0.65:
            score += 0.2

        if cond_net and cond_ratio:
            direction = BULLISH
        elif float(net) < 0 and float(ratio) < 0.45:
            direction = BEARISH
            score = min(1.0, score + 0.35)
        else:
            direction = NEUTRAL

        return self._signal(
            direction,
            round(min(1.0, score), 4),
            detail={
                "net_buy_ok": bool(cond_net),
                "breadth_ok": bool(cond_ratio),
                "coverage": "abnormal-move sample only",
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