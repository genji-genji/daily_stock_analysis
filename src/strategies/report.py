# -*- coding: utf-8 -*-
"""Render strategy results as Markdown, suitable for embedding in a DSA report.

The strategy block is deliberately self-contained: it states the numbers and
their provenance, and it never claims predictive authority. An LLM-authored
market review can sit above or below it without either one overriding the other.
"""

from __future__ import annotations

from typing import Dict, List

from src.strategies.runner import StrategyRunResult

_DIRECTION_ZH = {1: "偏多", 0: "中性", -1: "偏空"}


def render_markdown(
    result: StrategyRunResult,
    title: str = "确定性策略信号",
    heading_level: int = 3,
) -> str:
    """Render a :class:`StrategyRunResult` as a Markdown section."""
    h = "#" * heading_level
    sections = []
    if result.market:
        sections.append(render_markdown(result.market, "市场资金（独立观察）", heading_level))
    for code, child in result.by_code.items():
        sections.append(render_markdown(child, f"{title} · {code}", heading_level))
    if result.by_code or (result.market and not result.aggregate):
        return "\n\n".join(sections)
    lines: List[str] = sections
    if len(result.codes) == 1 and result.codes[0] != "market" and result.codes[0] not in title:
        title += f" · {result.codes[0]}"
    lines.append(f"{h} {title}")
    lines.append("")
    lines.append(
        f"> 规则和模型信号按执行器标注。"
        f"评估日 {result.as_of}。"
    )
    lines.append("")

    if not result.signals:
        lines.append("_本次运行没有策略产出信号。_")
        lines.append("")
        _render_skipped(lines, result)
        return "\n".join(lines)

    lines.append("| 策略 | 执行器 | 可复现 | 方向 | 强度 | 关键细节 |")
    lines.append("|------|--------|--------|------|------|----------|")
    for sig in result.signals:
        detail = _summarise_detail(sig.detail)
        lines.append(
            f"| {sig.strategy_id} | {sig.executor} "
            f"| {'是' if sig.reproducible else '否'} "
            f"| {_DIRECTION_ZH.get(sig.direction, '中性')} "
            f"| {sig.strength:.2f} | {detail} |"
        )
    lines.append("")

    agg = result.aggregate or {}
    score = float(agg.get("score", 0.0))
    det_score = float(agg.get("reproducible_score", 0.0))

    lines.append("**方向汇总（不含波动率）**")
    lines.append("")
    lines.append("| 口径 | 得分 | 方向 | 说明 |")
    lines.append("|------|------|------|------|")
    lines.append(
        f"| 全部信号 | {score:+.3f} | {_DIRECTION_ZH.get(int(agg.get('direction', 0)), '中性')} "
        f"| 含 {(agg.get('llm_count', 0))} 个 LLM 策略 |"
    )
    lines.append(
        f"| 仅可复现 | {det_score:+.3f} | {_DIRECTION_ZH.get(int(agg.get('reproducible_direction', 0)), '中性')} "
        f"| {agg.get('reproducible_count', 0)} 个确定性策略 |"
    )
    lines.append("")
    lines.append(f"- 置信度：{float(agg.get('confidence', 0.0)):.0%}")
    lines.append(
        f"- 信号分布：{agg.get('bullish_count', 0)} 偏多 / "
        f"{agg.get('neutral_count', 0)} 中性 / {agg.get('bearish_count', 0)} 偏空"
    )
    lines.append("")

    contributors = agg.get("contributors") or []
    if contributors:
        lines.append("<details><summary>各策略贡献</summary>")
        lines.append("")
        lines.append("| 策略 | 类别 | 执行器 | 权重 | 带符号得分 |")
        lines.append("|------|------|--------|------|-----------|")
        for c in contributors:
            lines.append(
                f"| {c['strategy_id']} | {c['category']} | {c.get('executor', '-')} "
                f"| {c['weight']} | {c['signed_score']:+.3f} |"
            )
        lines.append("")
        lines.append("</details>")
        lines.append("")

    _render_skipped(lines, result)
    _render_data_status(lines, result)
    lines.append(
        "> 聚合采用加权带符号得分，不做「全部通过才生效」的一票否决；"
        "得分衡量证据方向与强度。本层只呈现分析，不给仓位或买卖指令。"
    )
    return "\n".join(lines)


def _render_data_status(lines: List[str], result: StrategyRunResult) -> None:
    """Show which sources loaded and which did not, with reasons.

    Without this a dead feed and a quiet market look identical in the report.
    """
    status = getattr(result, "data_status", None) or []
    if not status:
        return
    failed = [s for s in status if not s.ok]
    lines.append("<details><summary>数据源状态</summary>")
    lines.append("")
    lines.append("| 数据源 | 状态 | 说明 |")
    lines.append("|--------|------|------|")
    for s in status:
        mark = "✅" if s.ok else "❌"
        lines.append(f"| {s.name} | {mark} | {s.detail} |")
    lines.append("")
    if failed:
        names = "、".join(s.name for s in failed)
        lines.append(f"> ⚠ 本次有 {len(failed)} 个数据源未取到（{names}），"
                     f"相关策略已跳过，未用替代数据填充。")
        lines.append("")
    lines.append("</details>")
    lines.append("")


def _render_skipped(lines: List[str], result: StrategyRunResult) -> None:
    if not result.skipped:
        return
    lines.append("<details><summary>跳过的策略</summary>")
    lines.append("")
    for sk in result.skipped:
        lines.append(f"- `{sk['strategy_id']}`：{sk['reason']}")
    lines.append("")
    lines.append("</details>")
    lines.append("")


def _summarise_detail(detail: Dict) -> str:
    """Compact one-line detail summary for the table."""
    if not detail:
        return "—"
    keep = []
    for key, value in detail.items():
        if isinstance(value, bool):
            keep.append(f"{key}={'Y' if value else 'N'}")
        elif isinstance(value, (int, float)):
            keep.append(f"{key}={value}")
        elif isinstance(value, str):
            keep.append(f"{key}={value}")
        if len(keep) >= 3:
            break
    return ", ".join(keep) if keep else "—"