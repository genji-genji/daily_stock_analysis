# -*- coding: utf-8 -*-
"""Bridge the strategy layer to the host's LLM configuration.

The strategy layer never imports a specific model client. It asks this module
for a callable ``(system, user) -> str``; the bridge resolves one from the host
config and speaks the OpenAI-compatible chat-completions protocol over
``httpx`` — the same transport DSA itself uses, so no extra dependency is
introduced.

Failure policy: if no usable model is configured, :func:`default_llm_caller`
returns ``None`` and the calling strategy is reported as *skipped*. It never
returns a stub that fabricates a verdict — a missing model must look like a
missing model.
"""

from __future__ import annotations

import logging
import os
from typing import Any, Callable, Dict, Optional

logger = logging.getLogger(__name__)

_cached_caller: Optional[Callable[[str, str], str]] = None
_cache_resolved = False

# litellm-style prefixes that are routing hints, not part of the API model id.
_PROVIDER_PREFIXES = ("openai/", "azure/", "deepseek/", "anthropic/", "gemini/", "openrouter/")


def _strip_provider_prefix(model: str) -> str:
    """``openai/deepseek-v4-pro`` -> ``deepseek-v4-pro`` (the wire-level id)."""
    for prefix in _PROVIDER_PREFIXES:
        if model.startswith(prefix):
            return model[len(prefix):]
    return model


def _resolve_model_entry(config: Any) -> Optional[Dict[str, Any]]:
    """Pick the first usable model entry from the host config.

    DSA stores a route as ``{"model_name": ..., "litellm_params": {...}}``, so
    the connection details live one level down. Older shapes put them at the top
    level; both are accepted here.
    """
    entries = getattr(config, "llm_model_list", None) or []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        params = entry.get("litellm_params")
        if not isinstance(params, dict):
            params = {}
        model = (
            params.get("model")
            or entry.get("model_name")
            or entry.get("model")
            or entry.get("id")
        )
        if model:
            return {
                "model": str(model),
                "api_base": params.get("api_base") or entry.get("api_base"),
                "api_key": params.get("api_key") or entry.get("api_key"),
            }

    # Fall back to the legacy single-model setting.
    legacy = (getattr(config, "litellm_model", "") or "").strip()
    if legacy:
        return {"model": legacy, "api_base": None, "api_key": None}
    return None


def _build_caller(entry: Dict[str, Any], config: Any) -> Callable[[str, str], str]:
    model = _strip_provider_prefix(entry["model"])
    api_base = (entry.get("api_base") or "").rstrip("/")
    api_key = entry.get("api_key") or ""
    temperature = float(getattr(config, "llm_temperature", 0.7) or 0.0)
    # Prompts carrying bar data need more headroom than a one-liner; 60s was
    # observed to time out on a 20-bar payload with a reasoning model.
    timeout = float(getattr(config, "llm_timeout_sec", None) or 120)

    if not api_base:
        # Without a base URL there is nothing to call for a custom channel.
        raise ValueError(f"no api_base configured for model {model!r}")

    def call(system_prompt: str, user_prompt: str) -> str:
        import httpx

        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": temperature,
        }
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"

        with httpx.Client(timeout=timeout) as client:
            response = client.post(
                f"{api_base}/chat/completions", json=payload, headers=headers
            )
            response.raise_for_status()
            data = response.json()

        try:
            return data["choices"][0]["message"]["content"] or ""
        except (KeyError, IndexError, TypeError) as exc:
            raise ValueError(f"unexpected completion payload: {str(data)[:200]}") from exc

    return call


def default_llm_caller() -> Optional[Callable[[str, str], str]]:
    """Return a cached LLM callable, or ``None`` when no model is configured."""
    global _cached_caller, _cache_resolved
    if _cache_resolved:
        return _cached_caller
    _cache_resolved = True

    # Explicit opt-out keeps the strategy layer fully offline when desired.
    if (os.getenv("STRATEGY_LLM_ENABLED", "true") or "").strip().lower() in {"0", "false", "no"}:
        _cached_caller = None
        return None

    try:
        from src.config import get_config

        config = get_config()
    except Exception as exc:  # noqa: BLE001
        logger.debug("[strategies] config unavailable for llm bridge: %s", exc)
        _cached_caller = None
        return None

    entry = _resolve_model_entry(config)
    if not entry:
        logger.debug("[strategies] no llm model configured; llm strategies will be skipped")
        _cached_caller = None
        return None

    try:
        _cached_caller = _build_caller(entry, config)
    except Exception as exc:  # noqa: BLE001
        logger.warning("[strategies] cannot build llm caller: %s", exc)
        _cached_caller = None
    return _cached_caller


def reset_cache() -> None:
    """Test helper: forget the memoised caller."""
    global _cached_caller, _cache_resolved
    _cached_caller = None
    _cache_resolved = False