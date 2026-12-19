# -*- coding: utf-8 -*-
"""Strategy runner — fetch, evaluate, aggregate.

The runner is the only place that touches I/O. Strategies stay pure, so the
same code path serves live runs and back-tests.

Aggregation note
----------------
Signals are combined by a **weighted signed score**, not by requiring unanimity.
Unanimity makes a system perpetually late (every component must agree before it
acts); a weighted score lets partial confirmation produce a proportionally
smaller position instead of an all-or-nothing switch.
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, List, Optional

import pandas as pd

from src.strategies.base import (
    BEARISH,
    BULLISH,
    NEUTRAL,
    DataSourceStatus,
    Signal,
    Strategy,
    StrategyContext,
)
from src.strategies.registry import get_registry

logger = logging.getLogger(__name__)


DEFAULT_WEIGHTS = {
    "technical": 1.0,
    "capital": 1.0,
    "risk": 0.0,
}


@dataclass
class StrategyRunResult:
    """Outcome of one evaluation pass."""

    as_of: str
    codes: List[str] = field(default_factory=list)
    signals: List[Signal] = field(default_factory=list)
    skipped: List[Dict[str, str]] = field(default_factory=list)
    aggregate: Dict[str, Any] = field(default_factory=dict)
    data_status: List[DataSourceStatus] = field(default_factory=list)

    by_code: Dict[str, "StrategyRunResult"] = field(default_factory=dict)
    market: Optional["StrategyRunResult"] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "by_code": {code: r.to_dict() for code, r in self.by_code.items()},
            "market": self.market.to_dict() if self.market else None,
            "as_of": self.as_of,
            "codes": self.codes,
            "signals": [s.to_dict() for s in self.signals],
            "skipped": self.skipped,
            "aggregate": self.aggregate,
            "data_status": [s.to_dict() for s in self.data_status],
        }


class StrategyRunner:
    """Fetches data once per code, evaluates every selected strategy."""

    def __init__(
        self,
        fetcher: Any | None = None,
        weights: Optional[Dict[str, float]] = None,
        max_bars: int = 250,
        retry_attempts: int = 3,
        retry_base_delay: float = 1.0,
        retry_max_delay: float = 8.0,
    ) -> None:
        self._fetcher = fetcher
        self.weights = {**DEFAULT_WEIGHTS, **(weights or {})}
        self.max_bars = max_bars
        # Retry policy. Only transient faults are retried; see _classify_failure.
        self.retry_attempts = max(1, int(retry_attempts))
        self.retry_base_delay = max(0.0, float(retry_base_delay))
        self.retry_max_delay = max(0.0, float(retry_max_delay))
        # Capital sources are resolved lazily and memoised for the runner's life.
        self._capital_loaded = False
        self._series_sources: Dict[str, Any] = {}
        self._point_sources: List[Any] = []
        # Load outcomes, surfaced through StrategyRunResult.data_status.
        self._data_status: Dict[str, DataSourceStatus] = {}
        self._daily_status: Dict[str, DataSourceStatus] = {}

    def _record_status(self, name: str, ok: bool, detail: str = "") -> None:
        self._data_status[name] = DataSourceStatus(name=name, ok=ok, detail=detail)

    # ── retry ──

    @staticmethod
    def _classify_failure(exc: BaseException) -> tuple[bool, str]:
        """Decide whether an exception is worth retrying.

        Rate limits are deliberately *not* retried. East Money's limiter warns
        that repeat calls during a cooldown extend it (5 minutes -> 40+), so a
        retry there makes the outage worse. Transient transport faults are the
        only category that benefits from another attempt.
        """
        name = type(exc).__name__
        text = f"{name} {exc}".lower()

        if "ratelimit" in text or "限流" in str(exc) or "too many requests" in text:
            return False, "rate-limited"

        transient_markers = (
            "connection",
            "timeout",
            "timed out",
            "disconnect",
            "temporarily",
            "unavailable",
            "reset by peer",
            "eof occurred",
        )
        if any(marker in text for marker in transient_markers):
            return True, "transient"

        return False, "permanent"

    def _call_with_retry(self, fn, *, label: str):
        """Invoke ``fn`` with bounded exponential backoff.

        Returns ``(result, attempts, error, reason)``. ``result`` is ``None``
        when every attempt failed or the failure was not retryable.
        """
        last_exc: BaseException | None = None
        reason = ""
        for attempt in range(1, self.retry_attempts + 1):
            try:
                return fn(), attempt, None, ""
            except Exception as exc:  # noqa: BLE001 - classified below
                last_exc = exc
                retryable, reason = self._classify_failure(exc)
                if not retryable:
                    logger.info(
                        "[strategies] %s failed (%s), not retrying: %s", label, reason, exc
                    )
                    return None, attempt, exc, reason
                if attempt >= self.retry_attempts:
                    break
                delay = min(self.retry_max_delay, self.retry_base_delay * (2 ** (attempt - 1)))
                logger.info(
                    "[strategies] %s failed (%s), retry %d/%d in %.1fs: %s",
                    label, reason, attempt, self.retry_attempts, delay, exc,
                )
                if delay > 0:
                    time.sleep(delay)
        return None, self.retry_attempts, last_exc, reason

    # ── data ──

    def _get_fetcher(self):
        if self._fetcher is not None:
            return self._fetcher
        from data_provider.base import DataFetcherManager

        self._fetcher = DataFetcherManager()
        return self._fetcher

    def _fetch_daily(self, code: str, days: int, as_of: str) -> Optional[pd.DataFrame]:
        result, attempts, exc, reason = self._call_with_retry(
            lambda: self._get_fetcher().get_daily_data(
                code, end_date=as_of, days=min(days, self.max_bars)
            ),
            label=f"daily:{code}",
        )

        if exc is not None:
            detail = f"{type(exc).__name__}: {exc}"
            if reason == "rate-limited":
                detail = f"限流，未重试 — {detail}"
            elif attempts > 1:
                detail = f"重试 {attempts} 次后失败 — {detail}"
            self._daily_status[code] = DataSourceStatus(
                name=f"daily:{code}", ok=False, detail=detail
            )
            return None

        # DataFetcherManager returns (DataFrame, source_name); tolerate a bare frame.
        if isinstance(result, tuple):
            df = result[0] if result else None
            source = result[1] if len(result) > 1 else "?"
        else:
            df = result
            source = "?"

        if isinstance(df, pd.DataFrame) and not df.empty:
            df = StrategyContext(as_of=as_of, daily={code: df}).daily(code)
        if df is None or getattr(df, "empty", True):
            self._daily_status[code] = DataSourceStatus(
                name=f"daily:{code}", ok=False, detail="所有日线数据源返回空"
            )
            return None

        suffix = f"，重试 {attempts} 次后成功" if attempts > 1 else ""
        self._daily_status[code] = DataSourceStatus(
            name=f"daily:{code}", ok=True,
            detail=f"{len(df)} 根，来源 {source}{suffix}",
        )
        return df

    # ── capital data ──
    #
    # This is the single place capital series enter the strategy layer. Every
    # caller (CLI, replay scripts, report embedding) goes through the runner, so
    # one evaluation date always yields the same set of inputs.
    #
    # Sources are loaded once per run and sliced per date, because fetching them
    # per date would multiply requests against rate-limited endpoints.

    def _load_capital_sources(self) -> None:
        """Populate the series/point source caches (idempotent)."""
        if self._capital_loaded:
            return
        self._capital_loaded = True

        from src.strategies import market_capital as mc

        # Long-history series, sliced by as_of.
        hist, attempts, exc, reason = self._call_with_retry(
            mc.load_margin_history, label="margin"
        )
        if exc is not None:
            detail = f"{type(exc).__name__}: {exc}"
            if reason == "rate-limited":
                detail = f"限流，未重试 — {detail}"
            elif attempts > 1:
                detail = f"重试 {attempts} 次后失败 — {detail}"
            self._record_status("margin", False, detail)
        elif hist is not None and not hist.empty:
            self._series_sources["margin"] = (hist, mc.build_margin_context)
            suffix = f"，重试 {attempts} 次后成功" if attempts > 1 else ""
            self._record_status(
                "margin", True, f"{len(hist)} 行，最新 {hist['date'].iloc[-1]:%Y-%m-%d}{suffix}"
            )
        else:
            self._record_status("margin", False, "接口返回空")

        try:
            from src.strategies.northbound_source import (
                build_north_context,
                load_northbound_history,
            )

            nhist, n_attempts, n_exc, n_reason = self._call_with_retry(
                load_northbound_history, label="north"
            )
            if n_exc is not None:
                detail = f"{type(n_exc).__name__}: {n_exc}"
                if n_reason == "rate-limited":
                    detail = f"限流，未重试 — {detail}"
                elif n_attempts > 1:
                    detail = f"重试 {n_attempts} 次后失败 — {detail}"
                self._record_status("north", False, detail)
            elif nhist is not None and not nhist.empty:
                self._series_sources["north"] = (nhist, build_north_context)
                last = nhist["date"].iloc[-1]
                self._record_status(
                    "north", True,
                    f"{len(nhist)} 行，最新 {last:%Y-%m-%d}（净买额自 2024-08 停披露）",
                )
            else:
                self._record_status("north", False, "接口返回空")
        except ImportError as exc:
            self._record_status("north", False, f"模块缺失: {exc}")

        try:
            # NOTE: these live in capital_source, not market_capital. Importing
            # them from the wrong module fails silently under the old
            # swallow-everything handler, which is why the status report exists.
            from src.strategies.capital_source import (
                build_capital_context,
                load_super_large_history,
            )

            shist, s_attempts, s_exc, s_reason = self._call_with_retry(
                lambda: load_super_large_history(days=200), label="super_large"
            )
            if s_exc is not None:
                detail = f"{type(s_exc).__name__}: {s_exc}"
                if s_reason == "rate-limited":
                    detail = f"限流，未重试（重试会延长冷却）— {detail}"
                elif s_attempts > 1:
                    detail = f"重试 {s_attempts} 次后失败 — {detail}"
                self._record_status("super_large", False, detail)
            elif shist is not None and not shist.empty:
                self._series_sources["super_large"] = (shist, build_capital_context)
                suffix = f"，重试 {s_attempts} 次后成功" if s_attempts > 1 else ""
                self._record_status(
                    "super_large", True,
                    f"{len(shist)} 行，最新 {shist['date'].iloc[-1]:%Y-%m-%d}{suffix}",
                )
            else:
                self._record_status("super_large", False, "东财接口不可用（限流或断连）")
        except ImportError as exc:
            self._record_status("super_large", False, f"模块缺失: {exc}")

        # Per-date point queries.
        self._point_sources = [
            mc.build_dragon_tiger_context,
            mc.build_block_trade_context,
        ]

    def _load_capital(self, as_of: str) -> Dict[str, Any]:
        """Merged capital payload for ``as_of``; ``{}`` when nothing is available."""
        self._load_capital_sources()

        payload: Dict[str, Any] = {}
        for name, (hist, builder) in self._series_sources.items():
            try:
                part = builder(hist, as_of)
            except Exception as exc:  # noqa: BLE001
                logger.debug("[strategies] series builder failed for %s: %s", as_of, exc)
                self._record_status(name, False, f"切片失败 {type(exc).__name__}")
                continue
            if part:
                payload.update(part)
                self._record_status(name, True, f"切片成功（{as_of}）")
            else:
                # Empty means stale or insufficient history — say which.
                self._record_status(name, False, f"数据过期或无可用历史（{as_of}）")

        for builder in self._point_sources:
            name = getattr(builder, "__name__", "unknown")
            short = name.replace("build_", "").replace("_context", "")
            part, attempts, exc, reason = self._call_with_retry(
                lambda b=builder: b(as_of), label=short
            )
            if exc is not None:
                detail = f"{type(exc).__name__}: {exc}"
                if reason == "rate-limited":
                    detail = f"限流，未重试 — {detail}"
                elif attempts > 1:
                    detail = f"重试 {attempts} 次后失败 — {detail}"
                self._record_status(short, False, detail)
                continue
            if part:
                payload.update(part)
                suffix = f"，重试 {attempts} 次后成功" if attempts > 1 else ""
                self._record_status(short, True, f"ok{suffix}")
            else:
                self._record_status(short, False, "接口返回空")

        return payload

    # ── evaluation ──

    def run(
        self,
        codes: Iterable[str],
        strategy_ids: Optional[Iterable[str]] = None,
        as_of: Optional[str] = None,
        params_by_strategy: Optional[Dict[str, Dict[str, Any]]] = None,
        executor: Optional[str] = None,
    ) -> StrategyRunResult:
        registry = get_registry()
        selected_ids = registry.filter(
            ids=list(strategy_ids) if strategy_ids else None,
            executor=executor,
        )
        if not selected_ids:
            raise ValueError("no strategies selected")

        code_list = list(dict.fromkeys(c for c in codes if c))
        if not code_list:
            raise ValueError("no codes given")

        as_of = as_of or pd.Timestamp.today().strftime("%Y-%m-%d")
        params_by_strategy = params_by_strategy or {}

        # Instantiate once so we can read declared data needs without side effects.
        instances: List[Strategy] = []
        for sid in selected_ids:
            try:
                instances.append(registry.create(sid))
            except Exception as exc:  # noqa: BLE001
                logger.warning("[strategies] cannot instantiate %s: %s", sid, exc)

        if not instances:
            raise ValueError("no strategy could be instantiated")

        market = [inst for inst in instances if any(n.kind == "capital" for n in inst.data_needs)
                  and all(n.kind == "capital" for n in inst.data_needs)]
        stocks = [inst for inst in instances if inst not in market]
        result = StrategyRunResult(as_of=as_of, codes=code_list)
        self._daily_status.clear()
        if market:
            payload = self._load_capital(as_of)
            # Capital strategies use the first context key to read a market series.
            key = "market"
            result.market = self._evaluate(
                market, key, as_of, {}, {key: payload}, params_by_strategy
            )
            result.market.data_status = list(self._data_status.values())

        days = max((n.days for inst in stocks for n in inst.data_needs
                    if n.kind == "daily"), default=0)
        if not stocks:
            return result
        for code in code_list:
            df = self._fetch_daily(code, days, as_of) if days else None
            child = self._evaluate(
                stocks, code, as_of, {code: df} if df is not None else {},
                {}, params_by_strategy,
            )
            if code in self._daily_status:
                child.data_status = [self._daily_status[code]]
            if len(code_list) == 1:
                child.market = result.market
                return child
            result.by_code[code] = child
        return result

    def _evaluate(self, instances, code, as_of, daily, capital, params_by_strategy):
        registry = get_registry()
        result = StrategyRunResult(as_of=as_of, codes=[code])
        for base_instance in instances:
            cls = type(base_instance)
            strategy_params = {
                **params_by_strategy.get(base_instance.strategy_id, {}),
                "codes": [code],
                "code": code,
            }
            try:
                strategy: Strategy = registry.create(base_instance.strategy_id, strategy_params)
            except Exception as exc:  # noqa: BLE001
                result.skipped.append({"strategy_id": cls.strategy_id, "reason": f"init: {exc}"})
                continue

            ctx = StrategyContext(
                as_of=as_of,
                daily=daily,
                capital=capital,
                params=strategy_params,
            )

            try:
                signal = strategy.evaluate(ctx)
            except Exception as exc:  # noqa: BLE001 - isolate strategy failures
                logger.warning("[strategies] %s failed: %s", cls.strategy_id, exc)
                result.skipped.append({"strategy_id": cls.strategy_id, "reason": str(exc)})
                continue

            if signal is None:
                result.skipped.append(
                    {"strategy_id": cls.strategy_id, "reason": "insufficient data"}
                )
                continue

            result.signals.append(signal)

        result.aggregate = self._aggregate(result.signals)
        return result

    # ── aggregation ──

    def _aggregate(self, signals: List[Signal]) -> Dict[str, Any]:
        """Weighted signed score, reported separately per executor family.

        Deterministic and LLM signals are never silently blended. ``score``
        covers every signal that fired, while ``reproducible_score`` covers only
        the deterministic ones. A consumer that distrusts non-reproducible
        output reads the latter and ignores the former.
        """
        registry = get_registry()
        signals = [s for s in signals if s.strategy_id != "volatility_regime"]
        if not signals:
            empty = {
                "score": 0.0,
                "direction": NEUTRAL,
                "label": "neutral",
                "confidence": 0.0,
                "bullish_count": 0,
                "bearish_count": 0,
                "neutral_count": 0,
                "contributors": [],
            }
            return {**empty, "reproducible_score": 0.0, "reproducible_direction": NEUTRAL}

        contributors = []
        all_weighted = all_weight = 0.0
        det_weighted = det_weight = 0.0

        for sig in signals:
            try:
                category = registry.describe(sig.strategy_id).get("category", "technical")
            except Exception:  # noqa: BLE001
                category = "technical"
            w = float(self.weights.get(category, 1.0))

            all_weighted += sig.signed_score * w
            all_weight += w
            if sig.reproducible:
                det_weighted += sig.signed_score * w
                det_weight += w

            contributors.append(
                {
                    "strategy_id": sig.strategy_id,
                    "category": category,
                    "executor": sig.executor,
                    "reproducible": sig.reproducible,
                    "weight": w,
                    "signed_score": round(sig.signed_score, 4),
                }
            )

        score = all_weighted / all_weight if all_weight else 0.0
        score = max(-1.0, min(1.0, score))
        det_score = (det_weighted / det_weight) if det_weight else 0.0
        det_score = max(-1.0, min(1.0, det_score))

        direction, confidence = self._classify(score)
        det_direction, _ = self._classify(det_score)

        # Direction mix, not sizing. This is an analysis layer: it reports what the
        # evidence says and how divided it is, never how much to trade.
        bullish_count = sum(1 for s in signals if s.direction == BULLISH)
        bearish_count = sum(1 for s in signals if s.direction == BEARISH)
        neutral_count = sum(1 for s in signals if s.direction == NEUTRAL)

        return {
            "score": round(score, 4),
            "direction": direction,
            "label": {BULLISH: "bullish", NEUTRAL: "neutral", BEARISH: "bearish"}[direction],
            "confidence": round(confidence, 4),
            "reproducible_score": round(det_score, 4),
            "reproducible_direction": det_direction,
            "reproducible_count": sum(1 for s in signals if s.reproducible),
            "llm_count": sum(1 for s in signals if not s.reproducible),
            "bullish_count": bullish_count,
            "bearish_count": bearish_count,
            "neutral_count": neutral_count,
            "contributors": contributors,
        }

    @staticmethod
    def _classify(score: float):
        if score >= 0.3:
            return BULLISH, min(1.0, score)
        if score <= -0.3:
            return BEARISH, min(1.0, abs(score))
        return NEUTRAL, 1.0 - min(1.0, abs(score) / 0.3)