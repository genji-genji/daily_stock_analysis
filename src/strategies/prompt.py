# -*- coding: utf-8 -*-
"""LLM-executed strategies.

A prompt *is* a strategy; only the executor differs. The YAML files under
``strategies/`` are already prompt-shaped — this module wraps them into the same
:class:`~src.strategies.base.Strategy` contract that the deterministic strategies
implement, so both families share one registry, one runner, one report and one
aggregation.

Contract differences, made explicit rather than hidden:

============ =========================== ======================
executor      reproduce / back-test        trade-off
============ ===========================  ======================
deterministic yes                          fixed, may miss nuance
llm           no                           richer, may differ per run
============ =========================== ======================

``Signal.executor`` carries the distinction downstream, so a consumer that only
trusts reproducible output can filter on it.

The LLM call is injected (``llm_caller``) rather than imported directly, which
keeps this module testable without a network and avoids coupling the strategy
layer to any particular backend.
"""

from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import yaml

from src.strategies.base import BEARISH, BULLISH, NEUTRAL, Signal, Strategy, StrategyContext

logger = logging.getLogger(__name__)

# A caller receives (system_prompt, user_prompt) and returns the raw model text.
LLMCaller = Callable[[str, str], str]

DEFAULT_YAML_DIR = Path(__file__).resolve().parents[2] / "strategies"

_SYSTEM_PROMPT = """你是股票策略执行器。你的任务是把一条既定策略应用到给定数据上，输出结构化判定。

只输出一个 JSON 对象，不要输出其他文字。字段：
- direction: 1（偏多）/ 0（中性）/ -1（偏空）
- strength: 0.0 到 1.0 的数字，表示该策略条件被满足的程度
- detail: 对象，说明命中了哪些条件、哪些没命中

严格规则：
1. 不能编造输入数据里没有的事实。
2. 数据不足以判断时，direction 填 0，strength 填 0，并在 detail.reason 说明缺什么。
3. strength 必须反映条件满足的比例，不是你的信心。"""

_JSON_BLOCK = re.compile(r"\{.*\}", re.DOTALL)


def _load_yaml_strategy(path: Path) -> Dict[str, Any]:
    with path.open("r", encoding="utf-8") as fh:
        return yaml.safe_load(fh) or {}


def _parse_json_reply(text: str) -> Optional[Dict[str, Any]]:
    if not text:
        return None
    cleaned = text.strip()
    # Tolerate a fenced block even though the prompt asks for bare JSON.
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```[a-zA-Z]*\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    match = _JSON_BLOCK.search(cleaned)
    if not match:
        return None
    try:
        payload = json.loads(match.group(0))
    except json.JSONDecodeError:
        return None
    return payload if isinstance(payload, dict) else None


class PromptStrategy(Strategy):
    """A strategy whose executor is a language model.

    Two ways to construct one:

    * :meth:`from_yaml` — wrap one of DSA's existing ``strategies/*.yaml`` files.
    * construct directly — pass ``instructions`` and a ``strategy_id``.
    """

    executor = "llm"
    category = "llm"
    strategy_id = "prompt_strategy"
    display_name = "Prompt 策略"
    instructions: str = ""
    # Injected or resolved lazily; a None caller means "skip", never "fake it".
    llm_caller: Optional[LLMCaller] = None

    def __init__(
        self,
        params: Dict[str, Any] | None = None,
        *,
        llm_caller: Optional[LLMCaller] = None,
        instructions: Optional[str] = None,
        strategy_id: Optional[str] = None,
    ) -> None:
        if strategy_id:
            self.strategy_id = strategy_id
        super().__init__(params)
        if llm_caller is not None:
            self.llm_caller = llm_caller
        if instructions is not None:
            self.instructions = instructions

    # ── construction from YAML ──

    @classmethod
    def from_yaml(
        cls,
        path: str | Path,
        llm_caller: Optional[LLMCaller] = None,
    ) -> "PromptStrategy":
        yaml_path = Path(path)
        data = _load_yaml_strategy(yaml_path)
        if not data.get("name"):
            raise ValueError(f"{yaml_path} has no 'name'")

        instance = cls(
            params={"code": None},
            llm_caller=llm_caller,
            instructions=str(data.get("instructions") or ""),
            strategy_id=f"llm_{data['name']}",
        )
        instance.display_name = str(data.get("display_name") or data["name"])
        instance.description = str(data.get("description") or "")
        instance.category = str(data.get("category") or "llm")
        instance.market_regimes = list(data.get("market_regimes") or [])
        instance.yaml_source = str(yaml_path)
        return instance

    # ── evaluation ──

    def evaluate(self, ctx: StrategyContext) -> Optional[Signal]:
        caller = self.llm_caller or self._resolve_default_caller()
        if caller is None:
            return None  # no LLM configured -> skipped, not silently neutral

        snapshot = self._snapshot(ctx)
        if snapshot is None:
            return None

        user_prompt = self._build_user_prompt(ctx, snapshot)
        try:
            raw = caller(_SYSTEM_PROMPT, user_prompt)
        except Exception as exc:  # noqa: BLE001 - a model failure must not crash the run
            logger.warning("[strategies] llm call failed for %s: %s", self.strategy_id, exc)
            return None

        payload = _parse_json_reply(raw)
        if payload is None:
            logger.warning("[strategies] %s returned unparsable output", self.strategy_id)
            return None

        direction = payload.get("direction", NEUTRAL)
        try:
            direction = int(direction)
        except (TypeError, ValueError):
            direction = NEUTRAL
        if direction not in (BULLISH, NEUTRAL, BEARISH):
            direction = NEUTRAL

        try:
            strength = float(payload.get("strength", 0.0))
        except (TypeError, ValueError):
            strength = 0.0

        detail = payload.get("detail")
        if not isinstance(detail, dict):
            detail = {}

        return self._signal(
            direction,
            strength,
            detail=detail,
            inputs={"snapshot_bars": len(snapshot), "yaml_source": getattr(self, "yaml_source", "")},
            as_of=ctx.as_of,
        )

    # ── internals ──

    def _snapshot(self, ctx: StrategyContext):
        """Compact numeric snapshot handed to the model."""
        code = self.params.get("code")
        df = ctx.daily(code) if code else self._first_daily(ctx)
        if df is None or df.empty:
            return None
        tail = df.tail(60)
        return {
            "code": code,
            "bars": len(df),
            "last_rows": tail.to_dict(orient="records"),
        }

    def _first_daily(self, ctx: StrategyContext):
        for code in ctx.params.get("codes", []):
            df = ctx.daily(code)
            if df is not None:
                return df
        return None

    def _build_user_prompt(self, ctx: StrategyContext, snapshot: Dict[str, Any]) -> str:
        # Keep the payload lean: the model needs recent structure, not history.
        # 20 bars with every column was slow enough to hit request timeouts.
        rows = snapshot["last_rows"][-10:]
        trimmed = [
            {
                "date": str(row.get("date"))[:10],
                "close": round(float(row["close"]), 2) if row.get("close") is not None else None,
                "pct": (
                    round(float(row["pct_chg"]), 2)
                    if row.get("pct_chg") is not None else None
                ),
                "vol": (
                    round(float(row["volume"]) / 1e8, 2)
                    if row.get("volume") is not None else None
                ),
            }
            for row in rows
        ]
        return (
            f"## 策略\n{self.instructions}\n\n"
            f"## 评估日\n{ctx.as_of}\n\n"
            f"## 数据（最近 10 根日线，量单位亿）\n"
            f"{json.dumps(trimmed, ensure_ascii=False, default=str)}\n\n"
            f"按策略规则判定并只输出 JSON。"
        )

    def _resolve_default_caller(self) -> Optional[LLMCaller]:
        """Lazily bind to the host's LLM backend, if one is configured."""
        try:
            from src.strategies.llm_bridge import default_llm_caller

            return default_llm_caller()
        except Exception as exc:  # noqa: BLE001 - absence of an LLM is expected
            logger.debug("[strategies] no default llm caller: %s", exc)
            return None


class YamlStrategySet:
    """Loads every ``strategies/*.yaml`` as a :class:`PromptStrategy` instance.

    Instance-based rather than class-based because each YAML carries its own
    instructions; the registry stores the *class* for deterministic strategies,
    so YAML strategies are registered through :meth:`register_all`.
    """

    def __init__(self, directory: str | Path = DEFAULT_YAML_DIR,
                 llm_caller: Optional[LLMCaller] = None) -> None:
        self.directory = Path(directory)
        self.llm_caller = llm_caller

    def load(self) -> List[PromptStrategy]:
        if not self.directory.is_dir():
            logger.warning("[strategies] yaml dir not found: %s", self.directory)
            return []
        out: List[PromptStrategy] = []
        for path in sorted(self.directory.glob("*.yaml")):
            try:
                out.append(PromptStrategy.from_yaml(path, llm_caller=self.llm_caller))
            except Exception as exc:  # noqa: BLE001 - one bad yaml must not block the rest
                logger.warning("[strategies] cannot load %s: %s", path.name, exc)
        return out