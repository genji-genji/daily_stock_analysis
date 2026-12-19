"""Compare a technical rule and its annual ROE filter over one date range."""
import argparse
from pathlib import Path
import sys

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from src.strategies.evaluation import SignalStore
from src.strategies.local_daily import LocalDaily
from src.strategies.portfolio import simulate


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("csv", "store", "codes", "start", "end", "out"):
        parser.add_argument("--" + key, required=True)
    parser.add_argument("--strategy", default="ma_golden_cross")
    parser.add_argument("--benchmark", default="sh000300")
    parser.add_argument("--horizon", type=int, default=20)
    parser.add_argument("--cost-bps", type=float, default=15)
    parser.add_argument("--min-roe", type=float, required=True)
    parser.add_argument("--compare-exits", action="store_true")
    parser.add_argument("--quality", nargs=2, metavar=("ANNUAL", "CASH"),
                        help="Compare cash conversion and PE ranks on non-financial stocks")
    args = parser.parse_args()
    frames = LocalDaily(args.csv).frames
    records = SignalStore(args.store).load()
    codes = [c.strip() for c in args.codes.split(",")]
    for code in codes:
        if not any(r.code == code and r.strategy_id == args.strategy
                   and r.executor == "deterministic" and args.start <= r.as_of <= args.end
                   and "roeAvg" in (r.detail.get("annual") or {}) for r in records):
            parser.error(f"{code}: no annual ROE in signal log for this period")
    combined = None
    variants = [("technical", None, "fixed"), ("filtered", args.min_roe, "fixed")]
    if args.compare_exits:
        variants.extend([("ma20", None, "ma20"), ("atr3", None, "atr3")])
    screens = {}
    if args.quality:
        from src.strategies.quality import quality_panel
        annual, cash = [pd.read_csv(path, dtype={"code": str}) for path in args.quality]
        panel = quality_panel(frames, annual, cash, codes)
        for label in ("cash", "value", "both"):
            screens[label] = {code: df[label] for code, df in panel.items()}
            variants.append((label, None, "fixed"))
        for code, df in panel.items():
            sample = df.loc[args.start:args.end]
            print(f"{code}: bars={len(sample)} PE={sample.pe_percentile.count()} "
                  f"CFO={sample.CFOToNP.count()} both={sample.both.sum()}")
    for label, threshold, rule in variants:
        curve = simulate(frames, records, codes, args.benchmark, args.strategy,
                         args.start, args.end, args.horizon, args.cost_bps, threshold, exit_rule=rule,
                         eligible=screens.get(label))
        if combined is None:
            combined = curve[["benchmark"]].copy()
        combined = combined.join(curve.drop(columns="benchmark").add_prefix(label + "_"))
        print(f"{label}: return={curve.nav.iloc[-1]-1:.2%} MDD={curve.drawdown.min():.2%} "
              f"mean exposure={curve.exposure.mean():.2%} entries={curve.entries.sum()} "
              f"exits={curve.exits.sum()} early={curve.early_exits.sum()} benchmark={curve.benchmark.iloc[-1]-1:.2%}")
    if args.compare_exits or args.quality:
        hold = pd.Series(0.0, index=combined.index)
        for code in dict.fromkeys(codes):
            stock = frames[code].set_index("date").reindex(combined.index)
            if pd.isna(stock.open.iloc[0]):
                parser.error(f"{code}: unavailable on first benchmark day")
            hold += stock.close.ffill() / (stock.open.iloc[0] * (1 + args.cost_bps / 20000))
        hold /= len(set(codes))
        combined["buy_hold"] = hold
        drawdown = hold / hold.cummax().clip(lower=1) - 1
        print(f"buy_hold: return={hold.iloc[-1]-1:.2%} MDD={drawdown.min():.2%}")
    if args.quality and len(set(codes)) > 1:
        # Each sleeve compounds independently, so omit one by averaging the others.
        returns = {}
        for code in dict.fromkeys(codes):
            returns[code] = {}
            for label in ("technical", "cash"):
                one = simulate(frames, records, [code], args.benchmark, args.strategy,
                               args.start, args.end, args.horizon, args.cost_bps,
                               eligible=screens.get(label))
                returns[code][label] = one.nav.iloc[-1] - 1
        sleeves = pd.DataFrame.from_dict(returns, orient="index")
        for label in ("technical", "cash"):
            if abs(sleeves[label].mean() + 1 - combined[label + "_nav"].iloc[-1]) > 1e-8:
                raise ValueError("Sleeve and portfolio returns disagree")
        delta = sleeves.cash - sleeves.technical
        sleeves["cash_minus_technical"] = delta
        sleeves["difference_without_stock"] = (delta.sum() - delta) / (len(delta) - 1)
        print(sleeves.to_string(float_format=lambda value: f"{value:.2%}"))
    combined.to_csv(args.out, mode="x")


if __name__ == "__main__":
    main()
