"""Calendar returns and benchmark stress intervals from a continuous NAV panel."""
import argparse

import numpy as np
import pandas as pd


def review(panel, first_year):
    if not panel.index.is_monotonic_increasing or not panel.index.is_unique:
        raise ValueError("Dates must be unique and ordered")
    nav = panel.filter(regex="_nav$").rename(columns=lambda c: c[:-4]).copy()
    nav["benchmark"] = panel.benchmark
    nav["buy_hold"] = panel.buy_hold
    nav["core60"] = .60 * nav.buy_hold + .40 * nav.technical
    if not np.isfinite(nav.values).all() or (nav <= 0).any().any():
        raise ValueError("Missing or invalid NAV")
    exposure = pd.DataFrame(index=nav.index)
    for name in nav:
        if name in ("benchmark", "buy_hold"):
            exposure[name] = 1.
        elif name == "core60":
            exposure[name] = (.60 * nav.buy_hold + .40 * panel.technical_invested) / nav.core60
        else:
            exposure[name] = panel[name + "_exposure"]
    rows = []
    for year in range(first_year, nav.index[-1].year + 1):
        dates = nav.index[nav.index.year == year]
        if dates.empty or len(nav.loc[:dates[0]]) < 2:
            raise ValueError("Include a prior December close and each calendar year")
        base = nav.index[nav.index.get_loc(dates[0]) - 1]
        if base.year != year - 1 or base.month != 12 or dates[0].month != 1:
            raise ValueError("Incomplete calendar boundary")
        bench = nav.benchmark.loc[base:dates[-1]]
        bottom = (bench / bench.cummax()).idxmin()
        peak = bench.loc[:bottom].idxmax()
        intervals = [("year", base, dates[-1])]
        if peak < bottom:
            intervals.append(("stress", peak, bottom))
        for period, start, end in intervals:
            block = nav.loc[start:end]
            ret = block.iloc[-1] / block.iloc[0] - 1
            mdd = (block / block.cummax() - 1).min()
            mean = exposure.loc[start:end].iloc[1:].mean()
            for name in nav:
                rows.append(dict(year=year, period=period, start=start, end=end, strategy=name,
                                 total_return=ret[name], drawdown=mdd[name],
                                 excess=ret[name] - ret["benchmark"], exposure=mean[name]))
    if not rows:
        raise ValueError("No data in requested years")
    return pd.DataFrame(rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("nav")
    parser.add_argument("--first-year", type=int, required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    panel = pd.read_csv(args.nav, parse_dates=["date"], index_col="date")
    result = review(panel, args.first_year)
    result.to_csv(args.out, index=False, mode="x")
    print(result.to_string(index=False, float_format=lambda x: f"{x:.2%}"))
