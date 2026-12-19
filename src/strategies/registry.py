# -*- coding: utf-8 -*-
"""Strategy registry — discovery, lookup and instantiation.

Two registration paths, because the two executor families differ in shape:

* **classes** — deterministic strategies live in
  :mod:`src.strategies.builtin` and are discovered by scanning that package.
  Adding a file there is enough to make the strategy available everywhere.
* **factories** — LLM strategies are instantiated from YAML (each file carries
  its own instructions), so they are registered as zero-argument factories.

Both end up as ``Strategy`` instances with the same interface.
"""

from __future__ import annotations

import importlib
import inspect
import logging
import os
import pkgutil
from typing import Callable, Dict, Iterable, List, Optional, Type

from src.strategies.base import Strategy

logger = logging.getLogger(__name__)

_BUILTIN_PACKAGE = "src.strategies.builtin"

StrategyFactory = Callable[[], Strategy]


class StrategyRegistry:
    """Registry of strategies keyed by ``strategy_id``."""

    def __init__(self) -> None:
        self._classes: Dict[str, Type[Strategy]] = {}
        self._factories: Dict[str, StrategyFactory] = {}
        self._loaded = False

    # ── registration ──

    def register(self, strategy_cls: Type[Strategy], *, override: bool = False) -> None:
        if not (inspect.isclass(strategy_cls) and issubclass(strategy_cls, Strategy)):
            raise TypeError(f"{strategy_cls!r} is not a Strategy subclass")
        sid = strategy_cls.strategy_id
        if not sid:
            raise ValueError(f"{strategy_cls.__name__} has an empty strategy_id")
        if sid in self._classes and not override:
            raise ValueError(f"duplicate strategy_id: {sid}")
        self._classes[sid] = strategy_cls

    def register_factory(
        self,
        strategy_id: str,
        factory: StrategyFactory,
        *,
        override: bool = False,
    ) -> None:
        """Register a zero-argument factory producing a Strategy instance."""
        if not strategy_id:
            raise ValueError("strategy_id must be non-empty")
        if strategy_id in self._factories and not override:
            raise ValueError(f"duplicate strategy_id: {strategy_id}")
        self._factories[strategy_id] = factory

    def autodiscover(self, package: str = _BUILTIN_PACKAGE) -> int:
        """Import every module in ``package`` and register its Strategy subclasses."""
        try:
            pkg = importlib.import_module(package)
        except ImportError:
            logger.warning("[strategies] builtin package %s not importable", package)
            return 0

        count = 0
        for mod_info in pkgutil.iter_modules(pkg.__path__):
            module = importlib.import_module(f"{package}.{mod_info.name}")
            for _, obj in inspect.getmembers(module, inspect.isclass):
                if (
                    issubclass(obj, Strategy)
                    and obj is not Strategy
                    and obj.__module__ == module.__name__
                    and getattr(obj, "executor", "deterministic") == "deterministic"
                ):
                    self.register(obj, override=True)
                    count += 1
        self._loaded = True
        return count

    def load_yaml_strategies(self, directory: Optional[str] = None) -> int:
        """Register every ``strategies/*.yaml`` as an LLM-executed strategy.

        Opt-in via ``STRATEGY_LLM_STRATEGIES=true`` because each run costs model
        calls; deterministic strategies stay available either way.
        """
        if os.getenv("STRATEGY_LLM_STRATEGIES", "false").strip().lower() not in {"1", "true", "yes"}:
            return 0

        try:
            from src.strategies.prompt import PromptStrategy, YamlStrategySet

            strategies = YamlStrategySet(directory).load() if directory else YamlStrategySet().load()
        except Exception as exc:  # noqa: BLE001
            logger.warning("[strategies] cannot load yaml strategies: %s", exc)
            return 0

        count = 0
        for instance in strategies:
            sid = instance.strategy_id

            def factory(_instance=instance) -> Strategy:
                return _instance

            self.register_factory(sid, factory, override=True)
            count += 1
        return count

    def ensure_loaded(self) -> None:
        if not self._loaded:
            self.autodiscover()
            self.load_yaml_strategies()

    # ── lookup ──

    def _known_ids(self) -> List[str]:
        return sorted(set(self._classes) | set(self._factories))

    def get(self, strategy_id: str) -> Type[Strategy]:
        """Return the strategy class (deterministic strategies only)."""
        self.ensure_loaded()
        if strategy_id not in self._classes:
            if strategy_id in self._factories:
                raise KeyError(
                    f"{strategy_id!r} is factory-registered; use create() instead of get()"
                )
            known = ", ".join(self._known_ids()) or "<none>"
            raise KeyError(f"unknown strategy {strategy_id!r}; available: {known}")
        return self._classes[strategy_id]

    def has(self, strategy_id: str) -> bool:
        self.ensure_loaded()
        return strategy_id in self._classes or strategy_id in self._factories

    def create(self, strategy_id: str, params: Dict | None = None) -> Strategy:
        self.ensure_loaded()
        if strategy_id in self._factories:
            strategy = self._factories[strategy_id]()
            if params:
                strategy.params = {**strategy.params, **params}
            return strategy
        if strategy_id in self._classes:
            return self._classes[strategy_id](params=params)
        known = ", ".join(self._known_ids()) or "<none>"
        raise KeyError(f"unknown strategy {strategy_id!r}; available: {known}")

    def ids(self) -> List[str]:
        self.ensure_loaded()
        return self._known_ids()

    def all_classes(self) -> List[Type[Strategy]]:
        self.ensure_loaded()
        return [self._classes[sid] for sid in sorted(self._classes)]

    def filter(self, ids: Optional[Iterable[str]] = None,
               category: Optional[str] = None,
               executor: Optional[str] = None) -> List[str]:
        """Return matching strategy ids."""
        wanted_ids = set(ids) if ids is not None else None
        out: List[str] = []
        for sid in self._known_ids():
            if wanted_ids is not None and sid not in wanted_ids:
                continue
            try:
                meta = self.describe(sid)
            except Exception:  # noqa: BLE001 - describe must never break filtering
                continue
            if category and meta.get("category") != category:
                continue
            if executor and meta.get("executor") != executor:
                continue
            out.append(sid)
        return out

    def describe(self, strategy_id: str) -> Dict:
        return self.create(strategy_id).to_dict()


# Module-level singleton so callers share one discovery pass.
_registry: Optional[StrategyRegistry] = None


def get_registry() -> StrategyRegistry:
    global _registry
    if _registry is None:
        _registry = StrategyRegistry()
        _registry.autodiscover()
        _registry.load_yaml_strategies()
    return _registry


def reset_registry() -> None:
    """Test helper: drop the singleton so the next call rediscovers."""
    global _registry
    _registry = None