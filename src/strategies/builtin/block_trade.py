# -*- coding: utf-8 -*-
"""Block-trade (大宗交易) premium strategy.

Block trades print away from the screen price. Whether they print at a premium
or a discount carries information: a buyer willing to pay above market is
usually a strategic holder, while a deep discount usually means a holder
dumping size they could not move on-screen.

The exchange publishes每笔 block trades daily, so this survives the churn that
killed the northbound series.
"""

from __future__ import annotations

from typing import Optional

from src.strategies.base import BEARISH, BULLISH, NEUTRAL, DataNeed, Signal, Strategy, StrategyContext


class BlockTradeStrategy(Strategy):
    strategy_id = "block_trade"
    display_name = "大宗交易"
    category = "capital"
    description = "大宗交易折溢价率（溢价=战略买入迹象，折价=减持迹象）"
    default_params = {
        "premium_threshold": 1.0,    # 平均溢价率 %
        "discount_threshold": -3.0,  # 平均折价率 %
        "min_count": 10,
        "min_premium_ratio": 0.6,
    }
    data_needs = [DataNeed(kind="capital", label="block-trade aggregate")]
    market_regimes = ["any"]

    def evaluate(self, ctx: StrategyContext) -> Optional[Signal]:
        code = self.params.get("code")
        capital = ctx.capital(code) if code else self._default_capital(ctx)
        if not capital:
            return None

        avg_premium = capital.get("block_trade_avg_premium")
        prem_ratio = capital.get("block_trade_premium_ratio")
        count = capital.get("block_trade_count")
        if avg_premium is None or count is None:
            return None
        if int(count) < int(self.params["min_count"]):
            return None

        inputs = {
            "avg_premium": round(float(avg_premium), 3),
            "premium_ratio": round(float(prem_ratio or 0), 3),
            "count": int(count),
            "amount": capital.get("block_trade_amount"),
            "window_days": capital.get("window_days"),
        }

        premium_ok = float(avg_premium) >= float(self.params["premium_threshold"])
        ratio_ok = float(prem_ratio or 0) >= float(self.params["min_premium_ratio"])
        discount = float(avg_premium) <= float(self.params["discount_threshold"])

        if premium_ok and ratio_ok:
            return self._signal(
                BULLISH, 0.7,
                detail={"state": "premium_accumulation",
                        "premium_ok": True, "ratio_ok": True},
                inputs=inputs, as_of=ctx.as_of,
            )
        if discount:
            return self._signal(
                BEARISH, 0.7,
                detail={"state": "discount_distribution", "discount": True},
                inputs=inputs, as_of=ctx.as_of,
            )

        return self._signal(
            NEUTRAL, 0.2,
            detail={"state": "neutral", "premium_ok": bool(premium_ok),
                    "ratio_ok": bool(ratio_ok)},
            inputs=inputs, as_of=ctx.as_of,
        )

    def _default_capital(self, ctx: StrategyContext) -> dict:
        for code in ctx.params.get("codes", []):
            cap = ctx.capital(code)
            if cap:
                return cap
        return {}