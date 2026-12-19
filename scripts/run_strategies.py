# -*- coding: utf-8 -*-
"""CLI for the deterministic strategy layer.

Examples::

    python scripts/run_strategies.py --list
    python scripts/run_strategies.py --codes 600519
    python scripts/run_strategies.py --codes 600519,000001 --strategies ma_golden_cross,volume_breakout
    python scripts/run_strategies.py --codes 600519 --as-of 2026-11-28 --json

The strategy layer is independent of the LLM market review: this command never
calls an LLM and never writes to the DSA database.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from src.strategies import get_registry, render_markdown
from src.strategies.runner import StrategyRunner


def cmd_list(args: argparse.Namespace) -> int:
    reg = get_registry()
    rows = [reg.describe(sid) for sid in reg.ids()]
    if args.executor_filter:
        rows = [r for r in rows if r.get("executor") == args.executor_filter]
    if args.json:
        print(json.dumps(rows, ensure_ascii=False, indent=2))
        return 0

    det = [r for r in rows if r.get("executor") == "deterministic"]
    llm = [r for r in rows if r.get("executor") == "llm"]
    print(f"{len(rows)} strategies  "
          f"({len(det)} deterministic / {len(llm)} llm)\n")

    for label, group in (("deterministic — 可复现、可回测", det),
                         ("llm — 灵活、不可复现", llm)):
        if not group:
            continue
        print(f"  {label}")
        for r in group:
            print(f"    {r['strategy_id']:<26} [{r['category']:<9}] {r['display_name']}")
        print()

    if not llm:
        print("  (LLM 策略未加载；设置 STRATEGY_LLM_STRATEGIES=true 以启用)")
    return 0


def cmd_run(args: argparse.Namespace) -> int:
    codes = [c.strip() for c in args.codes.split(",") if c.strip()]
    strategy_ids = (
        [s.strip() for s in args.strategies.split(",") if s.strip()]
        if args.strategies
        else None
    )

    fetcher = None
    if args.csv:
        from src.strategies.local_daily import LocalDaily
        fetcher = LocalDaily(args.csv)
        reg = get_registry()
        allowed = [sid for sid in reg.filter(executor="deterministic")
                   if reg.create(sid).category in ("technical", "risk")]
        if args.executor_filter in ("llm", "all") or set(strategy_ids or []) - set(allowed):
            raise ValueError("CSV 模式仅支持本地技术和风险策略")
        strategy_ids = strategy_ids or allowed
    runner = StrategyRunner(fetcher=fetcher)
    result = runner.run(
        codes,
        strategy_ids=strategy_ids,
        as_of=args.as_of,
        executor=None if args.executor_filter == "all" else (args.executor_filter or None),
    )

    if args.markdown:
        print(render_markdown(result))
        return 0
    if args.json:
        print(json.dumps(result.to_dict(), ensure_ascii=False, indent=2))
        return 0

    if result.market:
        print("Market (independent)")
        print_result(result.market)
    for child in result.by_code.values():
        print_result(child)
    if result.aggregate or result.skipped:
        print_result(result)
    return 0


def print_result(result):
    print(f"as_of: {result.as_of}")
    print(f"codes: {', '.join(result.codes)}\n")

    if result.signals:
        print("signals")
        print(f"  {'strategy':<26} {'executor':<14} {'repro':<6} "
              f"{'direction':<10} {'strength':>8}  detail")
        for s in result.signals:
            summary = ", ".join(
                f"{k}={v}" for k, v in list(s.detail.items())[:3]
            )
            print(f"  {s.strategy_id:<26} {s.executor:<14} "
                  f"{'yes' if s.reproducible else 'no':<6} "
                  f"{s.label:<10} {s.strength:>8.2f}  {summary}")
    if result.skipped:
        print("\nskipped")
        for sk in result.skipped:
            print(f"  {sk['strategy_id']:<26} {sk['reason']}")

    agg = result.aggregate
    print("\naggregate")
    print(f"  all signals:      {agg.get('score', 0):+.3f}  "
          f"{agg.get('label', 'neutral')}  "
          f"({agg.get('reproducible_count', 0)} det + {agg.get('llm_count', 0)} llm)")
    print(f"  reproducible only:{agg.get('reproducible_score', 0):+.3f}")
    print(f"  confidence:       {agg.get('confidence', 0):.2f}")
    print(f"  signal mix:       {agg.get('bullish_count', 0)} bullish / "
          f"{agg.get('neutral_count', 0)} neutral / {agg.get('bearish_count', 0)} bearish")

    status = getattr(result, "data_status", None) or []
    if status:
        print("\n  data sources")
        for st in status:
            mark = "OK  " if st.ok else "FAIL"
            print(f"    {mark} {st.name:<16} {st.detail}")

    if agg.get("contributors"):
        print("\n  contributions")
        for c in agg["contributors"]:
            print(f"    {c['strategy_id']:<26} {c.get('executor', '-'):<14} "
                  f"w={c['weight']:<5} signed={c['signed_score']:+.3f}")
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Strategy runner (deterministic + llm)")
    parser.add_argument("--list", action="store_true", help="list registered strategies")
    parser.add_argument("--csv", help="本地日线面板，禁用市场资金与模型")
    parser.add_argument("--codes", default="", help="comma separated stock codes")
    parser.add_argument("--strategies", default="", help="comma separated strategy ids")
    parser.add_argument("--as-of", dest="as_of", default=None, help="evaluation date YYYY-MM-DD")
    parser.add_argument(
        "--executor",
        dest="executor_filter",
        choices=("deterministic", "llm", "all"),
        default=None,
        help="restrict to one executor family, or 'all' to run both",
    )
    parser.add_argument("--json", action="store_true", help="machine readable output")
    parser.add_argument("--markdown", action="store_true", help="render as Markdown")
    args = parser.parse_args(argv)

    # 'all' implies the YAML strategies must be registered, so opt in before the
    # registry performs its single discovery pass.
    if args.executor_filter == "all":
        os.environ.setdefault("STRATEGY_LLM_STRATEGIES", "true")

    if args.list:
        return cmd_list(args)
    if not args.codes:
        parser.error("--codes is required unless --list is given")
    return cmd_run(args)


if __name__ == "__main__":
    raise SystemExit(main())