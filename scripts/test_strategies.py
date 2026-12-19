# -*- coding: utf-8 -*-
"""Self-test for the deterministic strategy layer (no network required).

Builds synthetic OHLCV frames with known properties and asserts that:

1. the registry discovers every builtin strategy;
2. a crafted golden cross produces a bullish signal with the expected fields;
3. a flat series produces neutral/weak output;
4. evaluation is deterministic (same input -> identical signal);
5. the context rejects future bars (no look-ahead).

Run::

    python scripts/test_strategies.py
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import numpy as np
import pandas as pd

from src.strategies import NEUTRAL, StrategyContext, get_registry


def _frame(closes, volumes=None) -> pd.DataFrame:
    dates = pd.bdate_range("2025-01-01", periods=len(closes))
    vols = volumes if volumes is not None else [1_000_000] * len(closes)
    return pd.DataFrame(
        {
            "date": dates,
            "open": closes,
            "high": [c * 1.01 for c in closes],
            "low": [c * 0.99 for c in closes],
            "close": closes,
            "volume": vols,
            "amount": [c * v for c, v in zip(closes, vols)],
            "pct_chg": pd.Series(closes).pct_change().fillna(0) * 100,
        }
    )


def build_golden_cross() -> pd.DataFrame:
    """Downtrend into a flat base, then a volume-backed pop above MA5/MA10."""
    closes = list(np.linspace(120, 100, 40))          # decline
    closes += [100.0] * 10                             # base
    closes += [102.0, 105.0]                           # break up, cross on last bar
    vols = [1_000_000] * 50 + [2_800_000, 3_200_000]   # volume expands on the break
    return _frame(closes, vols)


def build_flat() -> pd.DataFrame:
    return _frame([100.0] * 60)


def main() -> int:
    failures = []

    # 1. discovery
    reg = get_registry()
    ids = reg.ids()
    print(f"[1] discovered {len(ids)} strategies: {ids}")
    for expected in ("ma_golden_cross", "volume_breakout", "volatility_regime"):
        if expected not in ids:
            failures.append(f"missing builtin strategy {expected}")

    # 2. golden cross -> bullish
    df = build_golden_cross()
    as_of = df["date"].iloc[-1].strftime("%Y-%m-%d")
    ctx = StrategyContext(as_of=as_of, daily={"600519": df}, params={"codes": ["600519"]})
    strat = reg.create("ma_golden_cross", {"code": "600519"})
    sig = strat.evaluate(ctx)
    print(f"[2] golden cross -> direction={sig.direction} strength={sig.strength:.2f} "
          f"detail={sig.detail}")
    if sig is None:
        failures.append("golden cross returned no signal")
    else:
        if sig.direction != 1:
            failures.append(f"golden cross expected bullish, got {sig.direction}")
        if sig.detail.get("cross") != "golden":
            failures.append("golden cross not detected")
        if not sig.detail.get("volume_confirmed"):
            failures.append("volume confirmation not recognised")

    # 3. flat series -> not bullish
    flat = build_flat()
    flat_as_of = flat["date"].iloc[-1].strftime("%Y-%m-%d")
    flat_ctx = StrategyContext(as_of=flat_as_of, daily={"600519": flat},
                               params={"codes": ["600519"]})
    flat_sig = reg.create("ma_golden_cross", {"code": "600519"}).evaluate(flat_ctx)
    print(f"[3] flat series -> direction={flat_sig.direction} strength={flat_sig.strength:.2f}")
    if flat_sig is not None and flat_sig.direction == 1 and flat_sig.strength > 0.5:
        failures.append("flat series produced a strong bullish signal")

    # 4. determinism
    again = reg.create("ma_golden_cross", {"code": "600519"}).evaluate(ctx)
    if sig is not None and again is not None:
        if (sig.direction, sig.strength) != (again.direction, again.strength):
            failures.append("evaluation is not deterministic")
        print(f"[4] determinism -> {sig.direction}/{sig.strength:.4f} == "
              f"{again.direction}/{again.strength:.4f}")

    # 5. look-ahead guard
    early_as_of = df["date"].iloc[-3].strftime("%Y-%m-%d")
    early_ctx = StrategyContext(as_of=early_as_of, daily={"600519": df},
                                params={"codes": ["600519"]})
    seen = early_ctx.daily("600519")
    print(f"[5] as_of={early_as_of} -> visible bars={len(seen)} of {len(df)}")
    if seen is not None and len(seen) >= len(df):
        failures.append("context leaked future bars")

    # 6. missing data -> skipped, not crash
    empty_ctx = StrategyContext(as_of="2025-12-31", daily={}, params={"codes": []})
    missing = reg.create("ma_golden_cross", {}).evaluate(empty_ctx)
    print(f"[6] missing data -> {missing!r}")
    if missing is not None:
        failures.append("missing data should return None, not a signal")

    # 7. LLM executor: mocked caller, marker makes the family explicit
    from src.strategies import PromptStrategy

    def fake_caller(system: str, user: str) -> str:
        return '{"direction": 1, "strength": 0.8, "detail": {"mock": true}}'

    prompt_strategy = PromptStrategy(
        {"code": "600519"},
        llm_caller=fake_caller,
        instructions="测试策略：收盘价高于 20 日均线则偏多。",
        strategy_id="llm_test",
    )
    prompt_sig = prompt_strategy.evaluate(ctx)
    print(f"[7] llm executor -> direction={prompt_sig.direction} "
          f"strength={prompt_sig.strength:.2f} executor={prompt_sig.executor} "
          f"reproducible={prompt_sig.reproducible}")
    if prompt_sig is None:
        failures.append("llm strategy returned no signal with a caller present")
    else:
        if prompt_sig.executor != "llm":
            failures.append("llm strategy must report executor='llm'")
        if prompt_sig.reproducible:
            failures.append("llm strategy must not be marked reproducible")

    # 8. LLM executor without a caller -> skipped, never fabricated
    offline = PromptStrategy({"code": "600519"}, instructions="x", strategy_id="llm_offline")
    offline.llm_caller = None
    offline._resolve_default_caller = lambda: None  # force offline
    offline_sig = offline.evaluate(ctx)
    print(f"[8] llm without caller -> {offline_sig!r}")
    if offline_sig is not None:
        failures.append("llm strategy without a caller must return None, not a verdict")

    # 9. aggregation keeps the two families separate
    from src.strategies import StrategyRunResult
    from src.strategies.runner import StrategyRunner

    det_sig = reg.create("ma_golden_cross", {"code": "600519"}).evaluate(ctx)
    run_result = StrategyRunResult(
        as_of=ctx.as_of,
        codes=["600519"],
        signals=[det_sig, prompt_sig] if det_sig and prompt_sig else [det_sig],
    )
    run_result.aggregate = StrategyRunner()._aggregate(run_result.signals)
    agg = run_result.aggregate
    print(f"[9] aggregate all={agg['score']:+.3f} reproducible={agg['reproducible_score']:+.3f} "
          f"det={agg['reproducible_count']} llm={agg['llm_count']}")
    if prompt_sig is not None and agg.get("llm_count") != 1:
        failures.append("aggregate must count llm signals separately")

    print()
    if failures:
        print("FAILED:")
        for f in failures:
            print(f"  - {f}")
        return 1
    print("all checks passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())