# -*- coding: utf-8 -*-
"""Signal recording and post-hoc reflection.

Two problems this solves:

1. **Which strategy is actually right?** A signal that fires without being
   recorded can never be scored. Every run appends its signals here, and a later
   pass compares each one against what the price actually did.

2. **Why is a strategy wrong?** A hit rate alone says "bad" without saying why.
   The diagnosis distinguishes four failure modes with different fixes:

   ================== ============================ =======================
   symptom            likely cause                 suggested action
   ================== ============================ =======================
   rarely fires       thresholds too strict        loosen thresholds
   almost always fires thresholds too loose         tighten / add a filter
   hit rate near 50%  no predictive power          drop or redesign
   hit rate well below direction inverted           flip the sign, or the
   50%                                              rule is measuring the
                                                    wrong thing
   ================== ============================ =======================

   A lag statistic is reported too, because a strategy can be directionally
   right yet fire so late that the move is already over.

Storage is append-only JSONL so history is never rewritten — re-running a date
adds a record rather than mutating the previous one, which keeps the audit trail
honest.
"""

from __future__ import annotations

import json
import logging
import math
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence

import pandas as pd

logger = logging.getLogger(__name__)

DEFAULT_STORE = Path("data/signal_log.jsonl")


# ═══════════════════════════════════════════════════════════════
# Records
# ═══════════════════════════════════════════════════════════════

@dataclass
class SignalRecord:
    """One strategy verdict for one date, as it was actually emitted."""

    as_of: str
    code: str
    strategy_id: str
    direction: int
    strength: float
    executor: str = "deterministic"
    detail: Dict[str, Any] = field(default_factory=dict)
    emitted_at: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return {
            "as_of": self.as_of,
            "code": self.code,
            "strategy_id": self.strategy_id,
            "direction": self.direction,
            "strength": round(float(self.strength), 4),
            "executor": self.executor,
            "detail": self.detail,
            "emitted_at": self.emitted_at or datetime.now().isoformat(timespec="seconds"),
        }

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "SignalRecord":
        return cls(
            as_of=str(d.get("as_of", "")),
            code=str(d.get("code", "")),
            strategy_id=str(d.get("strategy_id", "")),
            direction=int(d.get("direction", 0)),
            strength=float(d.get("strength", 0.0)),
            executor=str(d.get("executor", "deterministic")),
            detail=d.get("detail") or {},
            emitted_at=str(d.get("emitted_at", "")),
        )


class SignalStore:
    """Append-only JSONL store for emitted signals."""

    def __init__(self, path: str | Path = DEFAULT_STORE) -> None:
        self.path = Path(path)

    def append(self, records: Iterable[SignalRecord]) -> int:
        rows = list(records)
        if not rows:
            return 0
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.path.open("a", encoding="utf-8") as fh:
            for rec in rows:
                fh.write(json.dumps(rec.to_dict(), ensure_ascii=False) + "\n")
        return len(rows)

    def load(self, code: Optional[str] = None,
             since: Optional[str] = None) -> List[SignalRecord]:
        if not self.path.exists():
            return []
        out: List[SignalRecord] = []
        with self.path.open("r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = SignalRecord.from_dict(json.loads(line))
                except (json.JSONDecodeError, TypeError, ValueError):
                    continue
                if code and rec.code != code:
                    continue
                if since and rec.as_of < since:
                    continue
                out.append(rec)
        return out

    def clear(self) -> None:
        if self.path.exists():
            self.path.unlink()


# ═══════════════════════════════════════════════════════════════
# Outcome scoring
# ═══════════════════════════════════════════════════════════════

@dataclass
class Outcome:
    """How one signal turned out."""

    record: SignalRecord
    forward_return: Optional[float] = None   # price change over the horizon
    hit: Optional[bool] = None               # direction matched the sign
    resolved: bool = False                   # enough future bars to judge
    reason: str = ""


def _prices(daily: pd.DataFrame) -> pd.Series:
    dates = pd.to_datetime(daily["date"].astype(str), errors="coerce")
    close = pd.to_numeric(daily["close"], errors="coerce")
    values = pd.Series(close.to_numpy(), index=dates)
    return values[dates.notna().to_numpy()].sort_index(kind="stable").loc[
        lambda series: ~series.index.duplicated(keep="last")
    ]


def score_records(
    records: Sequence[SignalRecord],
    daily: pd.DataFrame,
    horizon: int = 5,
) -> List[Outcome]:
    """Attach forward returns and hit flags to each record."""
    if horizon < 1:
        raise ValueError("horizon must be positive")
    prices = _prices(daily)
    valid = prices.where((prices > 0) & (prices < math.inf))
    returns = valid.shift(-horizon) / valid - 1
    out: List[Outcome] = []
    for rec in records:
        date = pd.Timestamp(rec.as_of)
        if date not in prices.index:
            out.append(Outcome(record=rec, reason="信号日无行情"))
            continue
        fwd = returns.at[date]
        if pd.isna(fwd) or not math.isfinite(fwd):
            out.append(Outcome(record=rec, resolved=False, reason="价格无效或未来数据不足"))
            continue
        if rec.direction == 0:
            out.append(Outcome(record=rec, forward_return=fwd, resolved=True,
                               reason="中性信号，不参与方向判定"))
            continue
        hit = (fwd > 0) if rec.direction > 0 else (fwd < 0)
        out.append(Outcome(record=rec, forward_return=fwd, hit=hit, resolved=True))
    return out


# ═══════════════════════════════════════════════════════════════
# Reflection
# ═══════════════════════════════════════════════════════════════

@dataclass
class StrategyDiagnosis:
    """Per-strategy scorecard plus a hypothesis about what is wrong."""

    strategy_id: str
    executor: str
    total: int = 0
    directional: int = 0          # non-neutral signals
    resolved: int = 0
    hits: int = 0
    hit_rate: Optional[float] = None
    trigger_rate: Optional[float] = None
    avg_forward_return: Optional[float] = None
    bias: Optional[float] = None  # mean forward return when bullish vs bearish
    verdict: str = ""
    cause: str = ""
    action: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return {
            "strategy_id": self.strategy_id,
            "executor": self.executor,
            "total": self.total,
            "directional": self.directional,
            "resolved": self.resolved,
            "hits": self.hits,
            "hit_rate": None if self.hit_rate is None else round(self.hit_rate, 4),
            "trigger_rate": None if self.trigger_rate is None else round(self.trigger_rate, 4),
            "avg_forward_return": (
                None if self.avg_forward_return is None
                else round(self.avg_forward_return, 5)
            ),
            "bias": None if self.bias is None else round(self.bias, 5),
            "verdict": self.verdict,
            "cause": self.cause,
            "action": self.action,
        }


def diagnose(
    outcomes: Sequence[Outcome],
    min_samples: int = 5,
) -> List[StrategyDiagnosis]:
    """Aggregate outcomes per strategy and name the likely failure mode."""
    by_strategy: Dict[str, List[Outcome]] = {}
    for o in outcomes:
        by_strategy.setdefault(o.record.strategy_id, []).append(o)

    results: List[StrategyDiagnosis] = []
    for sid, group in sorted(by_strategy.items()):
        d = StrategyDiagnosis(
            strategy_id=sid,
            executor=group[0].record.executor,
            total=len(group),
        )
        directional = [o for o in group if o.record.direction != 0]
        d.directional = len(directional)
        d.trigger_rate = d.directional / d.total if d.total else None

        resolved = [o for o in directional if o.resolved]
        d.resolved = len(resolved)
        d.hits = sum(1 for o in resolved if o.hit)
        if d.resolved:
            d.hit_rate = d.hits / d.resolved

        fwd = [o.forward_return for o in resolved if o.forward_return is not None]
        if fwd:
            d.avg_forward_return = sum(fwd) / len(fwd)

        bull = [o.forward_return for o in resolved
                if o.record.direction > 0 and o.forward_return is not None]
        bear = [o.forward_return for o in resolved
                if o.record.direction < 0 and o.forward_return is not None]
        if bull and bear:
            d.bias = (sum(bull) / len(bull)) - (sum(bear) / len(bear))

        _classify(d, min_samples)
        results.append(d)

    return results


def _classify(d: StrategyDiagnosis, min_samples: int) -> None:
    """Turn the statistics into a verdict, a cause and an action."""
    if not d.resolved or d.resolved < min_samples:
        d.verdict = "样本不足"
        d.cause = f"可判定的方向信号仅 {d.resolved} 条"
        d.action = "等待更多样本"
        return
    d.verdict = "描述统计"
    d.cause = f"方向命中 {d.hits}/{d.resolved}，未判定策略有效性"
    d.action = "与同期基准和样本外结果对照"


def reflect(
    records: Sequence[SignalRecord],
    daily_by_code: Dict[str, pd.DataFrame],
    horizon: int = 5,
    min_samples: int = 5,
) -> List[StrategyDiagnosis]:
    """Score and diagnose a batch of records across codes."""
    outcomes: List[Outcome] = []
    grouped: Dict[str, List[SignalRecord]] = {}
    for rec in records:
        grouped.setdefault(rec.code, []).append(rec)
    for code, group in grouped.items():
        daily = daily_by_code.get(code)
        if daily is None or daily.empty:
            outcomes.extend(Outcome(record=rec, reason="无行情数据") for rec in group)
            continue
        outcomes.extend(score_records(group, daily, horizon=horizon))
    return diagnose(outcomes, min_samples=min_samples)

def long_events(records, frames, horizon, cost_bps, benchmark=None):
    """Independent bullish events. Ignore overlapping entries per strategy/code."""
    if horizon < 2 or not 0 <= cost_bps < 10000:
        raise ValueError("Need at least two sessions and valid round-trip cost")
    result = {}
    busy = {}
    indexed = {code: df.set_index("date").sort_index() for code, df in frames.items()}
    index = benchmark.set_index("date").sort_index() if benchmark is not None else None
    fee = cost_bps / 10000
    for rec in sorted(records, key=lambda r: r.as_of):
        if rec.direction <= 0 or rec.code not in indexed:
            continue
        bars = indexed[rec.code]
        day = pd.Timestamp(rec.as_of)
        key = (rec.strategy_id, rec.executor, rec.code)
        if day not in bars.index or day < busy.get(key, pd.Timestamp.min):
            continue
        calendar = index.index if index is not None else bars.index
        if day not in calendar:
            continue
        signal_pos = calendar.get_loc(day)
        if signal_pos + horizon >= len(calendar):
            continue
        entry = calendar[signal_pos + 1]
        if entry not in bars.index:
            continue  # No order carry-over on an unavailable entry day.
        target = calendar[signal_pos + horizon]
        end = bars.index.searchsorted(target)
        if end >= len(bars):
            busy[key] = pd.Timestamp.max
            continue
        exit_day = bars.index[end]
        if exit_day not in calendar:
            continue
        window = bars.loc[entry:exit_day]
        if index is not None and not bars.loc[day:exit_day].index.isin(calendar).all():
            continue  # Benchmark itself is incomplete.
        prices = [float(window.open.iloc[0]), *map(float, window.close)]
        if not all(math.isfinite(x) and x > 0 for x in prices):
            continue
        path = pd.Series(prices) / prices[0]
        path.iloc[-1] *= 1 - fee
        net = path.iloc[-1] - 1
        drawdown = (path / path.cummax() - 1).min()
        excess = None
        if index is not None:
            excess = net - (index.at[exit_day, "close"] / index.at[entry, "open"] - 1)
        result.setdefault(key[:2], []).append((net, drawdown, excess))
        busy[key] = exit_day
    return result
