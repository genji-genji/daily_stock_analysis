# -*- coding: utf-8 -*-
"""Deterministic + LLM strategy layer.

Sits alongside the YAML/LLM strategies: the YAML files instruct the agent, this
package gives every strategy — prompt-based or arithmetic — one interface, one
runner, one report.

Two executor families share the ``Strategy`` contract:

=========================== ==========================================
``executor="deterministic"`` fixed rules; reproducible, back-testable
``executor="llm"``           prompt + model; richer, not reproducible
=========================== ==========================================

Entry points::

    from src.strategies import get_registry, StrategyRunner, render_markdown

    reg = get_registry()
    reg.ids()                                   # every registered strategy
    reg.filter(executor="deterministic")        # reproducible subset only

    runner = StrategyRunner()
    result = runner.run(["600519"], as_of="2026-11-28")
    print(render_markdown(result))

YAML strategies are opt-in (each run costs model calls): set
``STRATEGY_LLM_STRATEGIES=true`` to register them.
"""

from src.strategies.base import (
    BEARISH,
    BULLISH,
    NEUTRAL,
    DataNeed,
    Signal,
    Strategy,
    StrategyContext,
)
from src.strategies.prompt import PromptStrategy, YamlStrategySet
from src.strategies.registry import StrategyRegistry, get_registry, reset_registry
from src.strategies.report import render_markdown
from src.strategies.runner import StrategyRunner, StrategyRunResult

__all__ = [
    "BULLISH",
    "NEUTRAL",
    "BEARISH",
    "DataNeed",
    "Signal",
    "Strategy",
    "StrategyContext",
    "PromptStrategy",
    "YamlStrategySet",
    "StrategyRegistry",
    "get_registry",
    "reset_registry",
    "StrategyRunner",
    "StrategyRunResult",
    "render_markdown",
]