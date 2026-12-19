"""Compare a technical rule and its annual ROE filter over one date range."""
import argparse
from pathlib import Path
import sys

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
    for label, threshold in [("technical", None), ("filtered", args.min_roe)]:
        curve = simulate(frames, records, codes, args.benchmark, args.strategy,
                         args.start, args.end, args.horizon, args.cost_bps, threshold)
        if combined is None:
            combined = curve[["benchmark"]].copy()
        combined = combined.join(curve.drop(columns="benchmark").add_prefix(label + "_"))
        print(f"{label}: return={curve.nav.iloc[-1]-1:.2%} MDD={curve.drawdown.min():.2%} "
              f"mean exposure={curve.exposure.mean():.2%} entries={curve.entries.sum()} "
              f"exits={curve.exits.sum()} benchmark={curve.benchmark.iloc[-1]-1:.2%}")
    combined.to_csv(args.out, mode="x")


if __name__ == "__main__":
    main()
