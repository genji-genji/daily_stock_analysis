# -*- coding: utf-8 -*-
"""Daily aggregate for the most recent N sessions (deterministic strategies only)."""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import pandas as pd

from src.strategies import StrategyContext, StrategyRunner, get_registry
from src.strategies import market_capital as mc


def fetch(code: str, bars: int):
    from data_provider.base import DataFetcherManager

    result = DataFetcherManager().get_daily_data(code, days=bars)
    df, source = (result[0], result[1]) if isinstance(result, tuple) else (result, "?")
    df = df.copy()
    df["date"] = pd.to_datetime(df["date"], errors="coerce")
    return df.dropna(subset=["date"]).sort_values("date").reset_index(drop=True), source


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--code", default="sh000300")
    ap.add_argument("--days", type=int, default=7)
    args = ap.parse_args()

    df, source = fetch(args.code, bars=max(160, args.days + 90))
    reg = get_registry()
    ids = reg.filter(executor="deterministic", category="technical")
    print(f"code={args.code} source={source} （仅技术方向）")
    print()
    print(f"{'日期':<12} {'收盘':>7} {'涨跌':>8} {'得分':>8} {'可复现':>8} {'多/中/空':>10}  变化")
    print("-" * 74)

    prev_close = None
    prev_agg = None
    for d in df["date"].tail(args.days):
        as_of = d.strftime("%Y-%m-%d")
        close = float(df.loc[df["date"] == d, "close"].iloc[0])
        pct = (close / prev_close - 1) * 100 if prev_close else 0.0
        prev_close = close


        ctx = StrategyContext(
            as_of=as_of,
            daily={args.code: df},
            params={"codes": [args.code]},
        )
        sigs = []
        for sid in ids:
            try:
                s = reg.create(sid, {"code": args.code}).evaluate(ctx)
                if s is not None:
                    sigs.append(s)
            except Exception:  # noqa: BLE001
                pass

        agg = StrategyRunner()._aggregate(sigs)
        dist = (
            f"{agg.get('bullish_count', 0)}/"
            f"{agg.get('neutral_count', 0)}/"
            f"{agg.get('bearish_count', 0)}"
        )
        delta = ""
        if prev_agg is not None:
            delta = f"Δ{agg['score'] - prev_agg:+.3f}"
        prev_agg = agg["score"]
        print(
            f"{as_of:<12} {close:>7.0f} {pct:>+7.2f}% "
            f"{agg['score']:>+8.3f} {agg['reproducible_score']:>+8.3f} "
            f"{dist:>10}  {delta}"
        )

    # Which sources actually loaded for the newest date, and why not otherwise.
    print()
    print("数据源状态（最新一日）")
    print("-" * 62)
    for st in runner._data_status.values():
        mark = "OK  " if st.ok else "FAIL"
        print(f"  {mark} {st.name:<16} {st.detail}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())