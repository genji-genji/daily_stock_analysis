# -*- coding: utf-8 -*-
"""Deterministic strategy layer — pure logic, reproducible, no LLM.

This module sits *next to* the existing YAML/LLM strategies, not instead of
them. The YAML files under ``strategies/`` are natural-language instructions
consumed by the agent; this package holds executable strategies whose output
is a pure function of the input data.

Design contract
---------------
1. **No look-ahead.** A strategy evaluating ``as_of`` must only read bars whose
   date is ``<= as_of``. ``StrategyContext`` enforces the slice.
2. **Deterministic.** Same inputs -> same ``Signal``. No randomness, no clock,
   no network calls inside ``evaluate``.
3. **Declarative data needs.** A strategy declares ``data_needs`` so the runner
   can fetch exactly what is required and skip the strategy cleanly when the
   data is unavailable.
4. **Composable.** Strategies are registered by id and can be filtered, reused
   and back-tested independently.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any, Dict, List, Optional

import pandas as pd

# ── Canonical direction constants ──
BULLISH = 1
NEUTRAL = 0
BEARISH = -1

DIRECTION_LABELS = {BULLISH: "bullish", NEUTRAL: "neutral", BEARISH: "bearish"}


@dataclass
class Signal:
    """A single strategy verdict for one evaluation date.

    ``strength`` is normalised to ``[0.0, 1.0]`` and always non-negative; the
    sign lives in ``direction``. Consumers that need a signed score should use
    ``signed_score``.

    ``executor`` records *how* the signal was produced, because that decides
    what the signal can be used for:

    - ``"deterministic"`` — fixed rules, same input always yields the same
      output. Safe to back-test and to compare across days.
    - ``"llm"`` — a prompt executed by a model. Richer judgement, but the same
      input may yield a different verdict on a re-run, so it must not be
      back-tested or treated as reproducible.
    """

    strategy_id: str
    direction: int
    strength: float
    detail: Dict[str, Any] = field(default_factory=dict)
    inputs: Dict[str, Any] = field(default_factory=dict)
    as_of: Optional[str] = None
    executor: str = "deterministic"
    reproducible: bool = True

    def __post_init__(self) -> None:
        if self.direction not in (BULLISH, NEUTRAL, BEARISH):
            raise ValueError(f"direction must be -1/0/1, got {self.direction!r}")
        self.strength = float(min(1.0, max(0.0, self.strength)))
        # An LLM executor is never reproducible by construction.
        if self.executor == "llm":
            self.reproducible = False

    @property
    def signed_score(self) -> float:
        """Strength carrying the direction sign, in ``[-1.0, 1.0]``."""
        return float(self.direction) * self.strength

    @property
    def label(self) -> str:
        return DIRECTION_LABELS[self.direction]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "strategy_id": self.strategy_id,
            "executor": self.executor,
            "reproducible": self.reproducible,
            "direction": self.direction,
            "label": self.label,
            "strength": round(self.strength, 4),
            "signed_score": round(self.signed_score, 4),
            "detail": self.detail,
            "inputs": self.inputs,
            "as_of": self.as_of,
        }


@dataclass
class DataNeed:
    """Declarative data requirement for a strategy.

    ``kind`` selects the loader:
      - ``"daily"``  -> OHLCV bars for ``code`` (or the context default)
      - ``"capital"``-> capital-flow context for ``code``
    """

    kind: str
    code: Optional[str] = None
    days: int = 120
    label: str = ""


@dataclass
class DataSourceStatus:
    """Outcome of loading one data source.

    Carrying this through to the report is what makes failures *visible*: a
    source that silently returns nothing is indistinguishable from a market with
    no activity, unless the status says which it was.
    """

    name: str
    ok: bool
    detail: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return {"name": self.name, "ok": self.ok, "detail": self.detail}

    @property
    def label(self) -> str:
        return "OK" if self.ok else "FAIL"


class StrategyContext:
    """Read-only data view for strategy evaluation.

    Wraps already-fetched frames so ``evaluate`` stays pure. The ``as_of``
    guard makes look-ahead a hard error rather than a silent bug.
    """

    def __init__(
        self,
        as_of: str,
        daily: Dict[str, pd.DataFrame] | None = None,
        capital: Dict[str, Dict[str, Any]] | None = None,
        params: Dict[str, Any] | None = None,
    ) -> None:
        self.as_of = as_of
        self._daily_raw = daily or {}
        self._capital = capital or {}
        self.params = params or {}

    # ── data access ──

    def daily(self, code: str) -> Optional[pd.DataFrame]:
        """Return OHLCV bars truncated to ``as_of`` (inclusive)."""
        df = self._daily_raw.get(code)
        if df is None or df.empty:
            return None
        date_col = _find_date_column(df)
        if date_col is None:
            return None
        dates = df[date_col]
        if (pd.api.types.is_datetime64_ns_dtype(dates) and dates.dt.tz is None
                and dates.is_monotonic_increasing and dates.is_unique):
            stop = dates.searchsorted(pd.Timestamp(self.as_of), side="right")
            return df.iloc[:stop].reset_index(drop=True) if stop else None
        out = df.copy()
        out[date_col] = pd.to_datetime(out[date_col].astype(str), errors="coerce")
        out = out[out[date_col] <= pd.Timestamp(self.as_of)]
        out = out.dropna(subset=[date_col]).sort_values(date_col, kind="stable").drop_duplicates(date_col, keep="last")
        return out.reset_index(drop=True) if not out.empty else None

    def capital(self, code: str) -> Dict[str, Any]:
        return dict(self._capital.get(code) or {})

    def has_daily(self, code: str) -> bool:
        return self.daily(code) is not None


def _find_date_column(df: pd.DataFrame) -> Optional[str]:
    for candidate in ("date", "Date", "日期", "trade_date", "datetime"):
        if candidate in df.columns:
            return candidate
    return None


class Strategy(ABC):
    """Base class for executable strategies.

    Two executor families share this contract:

    * ``executor = "deterministic"`` — implement :meth:`evaluate` with fixed
      arithmetic (see ``builtin/``). Reproducible and back-testable.
    * ``executor = "llm"`` — implement :meth:`evaluate` by running a prompt
      through a model (see :class:`~src.strategies.prompt.PromptStrategy`).
      Judgement-rich but not reproducible.

    The runner, the registry, the report and the aggregation treat both the
    same way; only the metadata differs, so a consumer can choose which family
    it is willing to trust for a given decision.
    """

    strategy_id: str = ""
    display_name: str = ""
    category: str = "technical"
    description: str = ""
    executor: str = "deterministic"
    data_needs: List[DataNeed] = []
    default_params: Dict[str, Any] = {}
    market_regimes: List[str] = []

    def __init__(self, params: Dict[str, Any] | None = None) -> None:
        if not self.strategy_id:
            raise ValueError(f"{type(self).__name__} must define strategy_id")
        if self.executor not in ("deterministic", "llm"):
            raise ValueError(f"executor must be 'deterministic' or 'llm', got {self.executor!r}")
        self.params = {**self.default_params, **(params or {})}

    @property
    def reproducible(self) -> bool:
        return self.executor == "deterministic"

    @abstractmethod
    def evaluate(self, ctx: StrategyContext) -> Optional[Signal]:
        """Compute the signal for ``ctx.as_of``.

        Return ``None`` when required data is missing; the runner records the
        strategy as *skipped* rather than failing the run.
        """
        ...

    # ── helpers available to subclasses ──

    def _signal(
        self,
        direction: int,
        strength: float,
        detail: Dict[str, Any] | None = None,
        inputs: Dict[str, Any] | None = None,
        as_of: str | None = None,
    ) -> Signal:
        return Signal(
            strategy_id=self.strategy_id,
            direction=direction,
            strength=strength,
            detail=detail or {},
            inputs=inputs or {},
            as_of=as_of,
            executor=self.executor,
            reproducible=self.reproducible,
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "strategy_id": self.strategy_id,
            "display_name": self.display_name,
            "category": self.category,
            "executor": self.executor,
            "reproducible": self.reproducible,
            "description": self.description,
            "params": self.params,
            "data_needs": [
                {"kind": n.kind, "code": n.code, "days": n.days} for n in self.data_needs
            ],
        }

    def __repr__(self) -> str:  # pragma: no cover - debug helper
        return f"{type(self).__name__}(id={self.strategy_id!r})"