# -*- coding: utf-8 -*-
"""Record signals, then reflect on which strategies were actually right.

Usage::

    # 回填过去 N 天的信号（每个交易日的收盘后状态）
    python scripts/reflect.py --backfill --days 60

    # 对已记录的信号做命中率诊断
    python scripts/reflect.py --report --horizon 5

    # 只记录最新一日的信号
    python scripts/reflect.py --record

The point is not to celebrate good hit rates but to catch strategies that are
structurally broken — inverted, never firing, or indistinguishable from noise.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import pandas as pd

from src.strategies import StrategyContext, get_registry
from src.strategies.evaluation import SignalRecord, SignalStore, long_events, reflect



def fetch(code: str, bars: int, source=None):
    if source is None:
        from data_provider.base import DataFetcherManager
        source = DataFetcherManager()
    result = source.get_daily_data(code, days=bars)
    df, source = (result[0], result[1]) if isinstance(result, tuple) else (result, "?")
    df = df.copy()
    df["date"] = pd.to_datetime(df["date"], errors="coerce")
    df = df.dropna(subset=["date"]).sort_values("date").reset_index(drop=True)
    return df, source


def collect(codes, days: int, include_llm: bool, llm_limit: int = 2, source=None):
    """Evaluate every chosen date and return the emitted records.

    When ``include_llm`` is set, only the LLM twins of the deterministic
    strategies are run (``ma_golden_cross`` -> ``llm_ma_golden_cross``), capped
    at ``llm_limit``. Running all 20 YAML strategies would cost ~20 calls per
    date, which is not worth it for a like-for-like comparison.
    """
    reg = get_registry()
    det_ids = [sid for sid in reg.filter(executor="deterministic")
               if reg.create(sid).category not in ("capital", "risk")]
    ids = list(det_ids)

    if include_llm:
        twins = [f"llm_{sid}" for sid in det_ids]
        available = [t for t in twins if reg.has(t)]
        ids.extend(available[:llm_limit])
        if available:
            print(f"  对比模式：额外运行 {min(len(available), llm_limit)} 个 LLM 策略")

    records = []
    frames = {}

    for code in codes:
        df, _source = fetch(code, bars=max(200, days + 160), source=source)
        frames[code] = df
        if source is not None and "report_date" in df:
            snapshots = df.set_index("date")
        else:
            snapshots = None
        for ts in df["date"].tail(days):
            as_of = ts.strftime("%Y-%m-%d")
            annual = {}
            if snapshots is not None:
                row = snapshots.loc[ts]
                if pd.notna(row.report_date):
                    annual = {key: row[key].strftime("%Y-%m-%d") for key in ["report_date", "announce_date"]}
                    for key in ["roeAvg", "netProfit", "peTTM", "pbMRQ"]:
                        if key in row and pd.notna(row[key]):
                            annual[key] = float(row[key])
            ctx = StrategyContext(
                as_of=as_of,
                daily={code: df},
                params={"codes": [code]},
            )
            for sid in ids:
                try:
                    sig = reg.create(sid, {"code": code}).evaluate(ctx)
                except Exception:  # noqa: BLE001
                    continue
                if sig is None:
                    continue
                records.append(
                    SignalRecord(
                        as_of=as_of,
                        code=code,
                        strategy_id=sid,
                        direction=sig.direction,
                        strength=sig.strength,
                        executor=sig.executor,
                        detail={**sig.detail, "annual": annual} if annual else sig.detail,
                    )
                )
    return records, frames


def cmd_backfill(args) -> int:
    codes = [c.strip() for c in args.codes.split(",") if c.strip()]
    records, frames = collect(codes, args.days, args.include_llm, source=args.source)
    store = SignalStore(args.store)
    n = store.append(records)
    print(f"已记录 {n} 条信号 → {store.path}")
    print(f"  日期范围: {records[0].as_of} ~ {records[-1].as_of}" if records else "  无记录")
    print(f"  策略数: {len({r.strategy_id for r in records})}")
    return 0


def cmd_record(args) -> int:
    codes = [c.strip() for c in args.codes.split(",") if c.strip()]
    records, _ = collect(codes, 1, args.include_llm, source=args.source)
    store = SignalStore(args.store)
    n = store.append(records)
    print(f"已记录最新一日 {n} 条信号 → {store.path}")
    return 0


def cmd_report(args) -> int:
    store = SignalStore(args.store)
    records = store.load(since=args.since)
    market_ids = set(get_registry().filter(category="capital"))
    excluded = market_ids | set(get_registry().filter(category="risk"))
    # Keep the first observation when repeated backfills overlap.
    unique = {}
    for r in records:
        if r.strategy_id not in excluded:
            unique.setdefault((r.code, r.as_of, r.strategy_id, r.executor), r)
    records = list(unique.values())
    if args.csv:
        wanted = {c.strip() for c in args.codes.split(",")} if args.codes else None
        if wanted:
            records = [r for r in records if r.code in wanted]
    if args.min_roe is not None:
        before = len(records)
        records = [r for r in records if r.detail.get("annual", {}).get("roeAvg", float("-inf")) >= args.min_roe]
        print(f"年报 ROE 门槛 {args.min_roe:.2%}，保留 {len(records)}/{before} 条信号（缺报排除）")
    if not records:
        print(f"没有历史信号（{store.path}）。先运行 --backfill。")
        return 1

    codes = sorted({r.code for r in records})
    frames = {}
    for code in codes:
        try:
            earliest = min(pd.Timestamp(r.as_of) for r in records if r.code == code)
            if args.source is not None:
                df = args.source.frames[code]
            else:
                df, _ = fetch(code, bars=max(400, (pd.Timestamp.today() - earliest).days + 5))
            frames[code] = df
        except Exception as exc:  # noqa: BLE001
            print(f"  跳过 {code}: {exc}")

    if not frames:
        print("没有可用日线，无法评估")
        return 1
    print("方向诊断按信号日收盘价计算，窗口可重叠，未模拟成交或扣费。")
    benchmark = None
    if args.benchmark:
        benchmark = args.source.frames[args.benchmark]
    for horizon in args.horizon or [5, 10, 20, 60, 120, 250]:
        print_window(records, frames, horizon, args.min_samples)
        if args.cost_bps is not None and horizon >= 2:
            events = long_events(records, frames, horizon, args.cost_bps, benchmark)
            print(f"看涨事件 · 次日开盘至第 {horizon} 日收盘 · 卖出时扣双边合计 {args.cost_bps:g} bp")
            if not events:
                print("无完整样本")
            for (sid, executor), rows in events.items():
                returns, drawdowns, excess = zip(*rows)
                gains = [x for x in returns if x > 0]
                losses = [-x for x in returns if x < 0]
                ratio = f"{sum(gains)/len(gains)/(sum(losses)/len(losses)):.2f}" if gains and losses else "—"
                print(f"{sid} ({executor}) 样本 {len(rows)} 平均净收益 {sum(returns)/len(rows):.2%} "
                      f"最差单笔收盘回撤 {min(drawdowns):.2%} 盈亏比 {ratio}")
                if benchmark is not None:
                    print(f"相对 {args.benchmark} 平均超额 {sum(excess)/len(rows):.2%}")
    return 0


def print_window(records, frames, horizon, min_samples):
    codes = set(r.code for r in records)
    diags = reflect(records, frames, horizon=horizon, min_samples=min_samples)

    print(f"信号 {len(records)} 条，代码 {len(codes)} 个，预测窗口 {horizon} 个交易日")
    print(f"判据：信号发出后 {horizon} 个交易日的收盘方向是否与信号一致")
    print()
    print(f"{'策略':<22} {'执行器':<14} {'触发率':>7} {'样本':>5} {'命中率':>7}  {'结论':<12} 原因")
    print("-" * 118)

    for d in diags:
        trig = "—" if d.trigger_rate is None else f"{d.trigger_rate:.0%}"
        hit = "—" if d.hit_rate is None else f"{d.hit_rate:.0%}"
        print(
            f"{d.strategy_id:<22} {d.executor:<14} {trig:>7} {d.resolved:>5} "
            f"{hit:>7}  {d.verdict:<12} {d.cause}"
        )

    print()


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Signal recording and reflection")
    ap.add_argument("--backfill", action="store_true", help="回填过去 N 天信号")
    ap.add_argument("--record", action="store_true", help="只记录最新一日")
    ap.add_argument("--report", action="store_true", help="生成命中率诊断")
    ap.add_argument("--cost-bps", type=float, help="CSV 看涨事件模拟的双边总成本（基点）")
    ap.add_argument("--benchmark", help="同一 CSV 内的对照指数代码，配合 --cost-bps")
    ap.add_argument("--annual", help="年报 CSV，回填时按公告日关联")
    ap.add_argument("--min-roe", type=float, help="报告按已记录年报 ROE 过滤，0.1 表示 10%%")
    ap.add_argument("--csv", help="本地日线面板")
    ap.add_argument("--codes", default=None, help="逗号分隔的代码")
    ap.add_argument("--days", type=int, default=60, help="回填天数")
    ap.add_argument("--horizon", type=int, action="append", help="预测窗口（交易日，可重复）")
    ap.add_argument("--min-samples", type=int, default=5, help="最小样本数")
    ap.add_argument("--since", default=None, help="只评估该日期之后的记录")
    ap.add_argument("--store", default="data/signal_log.jsonl", help="信号存储路径")
    ap.add_argument("--include-llm", action="store_true", help="同时运行 LLM 策略（慢且耗额度）")
    args = ap.parse_args(argv)
    if args.cost_bps is not None and (not args.csv or not args.report or not 0 <= args.cost_bps < 10000):
        ap.error("--cost-bps 需配合 --csv --report，范围 [0,10000)")
    if args.benchmark and args.cost_bps is None:
        ap.error("--benchmark 需要 --cost-bps")
    if args.annual and not args.csv:
        ap.error("--annual 需配合 --csv")
    if args.min_roe is not None and not args.report:
        ap.error("--min-roe 仅用于 --report")
    args.source = None
    if args.csv:
        if args.include_llm:
            ap.error("CSV 模式不调用模型")
        from src.strategies.local_daily import LocalDaily
        args.source = LocalDaily(args.csv, args.annual)
        if args.benchmark and args.benchmark not in args.source.frames:
            ap.error("CSV 中缺少对照指数")
        if args.store == "data/signal_log.jsonl":
            suffix = ".annual.signals.jsonl" if args.annual else ".signals.jsonl"
            args.store = str(Path(args.csv).with_suffix(suffix))
    if any(h <= 0 for h in args.horizon or []):
        ap.error("--horizon 必须为正整数")

    # --include-llm implies the YAML strategies must be registered first.
    if args.include_llm:
        os.environ.setdefault("STRATEGY_LLM_STRATEGIES", "true")

    if args.annual and not args.report:
        if not args.codes:
            ap.error("年报回填需显式指定 --codes")
        for code in args.codes.split(","):
            if "report_date" not in args.source.frames.get(code.strip(), {}):
                ap.error(f"{code} 缺少年报或日线")
    if not args.report and not args.codes:
        args.codes = "sh000300"
    if args.backfill:
        return cmd_backfill(args)
    if args.record:
        return cmd_record(args)
    if args.report:
        return cmd_report(args)
    ap.error("需要 --backfill / --record / --report 之一")


if __name__ == "__main__":
    raise SystemExit(main())