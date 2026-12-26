"""Point-in-time A-share review coverage. No LLM, notification or order execution."""

import json
import math
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

CST = timezone(timedelta(hours=8))
INDICES = {"sh000001": "上证指数", "sz399001": "深证成指", "sh000300": "沪深300", "sz399006": "创业板指"}
PREFIX = "cn_close_replay_"


def window(now):
    from src.core.trading_calendar import get_trading_dates

    now = now.astimezone(CST)
    first = now.date() - timedelta(days=13)
    last = now.date() - timedelta(days=int(now.hour < 15))
    sessions = get_trading_dates("cn", first - timedelta(days=140), last)
    if sessions is None:
        raise RuntimeError("Exchange calendar unavailable")
    dates = [d.date().isoformat() for d in sessions]
    return dates, [d for d in dates if d >= first.isoformat()]


def fetch_prices():
    from data_provider.base import DataFetcherManager

    manager = DataFetcherManager()
    prices = {}
    for code in INDICES:
        frame, source = manager.get_daily_data(code, days=120)
        series = {}
        for stamp, close in zip(frame["date"], frame["close"]):
            day = date.fromisoformat(str(stamp)[:10]).isoformat()
            if day in series or not math.isfinite(float(close)) or float(close) <= 0:
                raise ValueError(f"Invalid {code} series")
            series[day] = float(close)
        prices[code] = (source, series)
    return prices


def build(day, sessions, prices, now):
    dates = sessions[:sessions.index(day)+1][-60:]
    if len(dates) != 60:
        raise ValueError("Insufficient calendar")
    indices = []
    lines = []
    for code, name in INDICES.items():
        source, bars = prices[code]
        closes = [bars[d] for d in dates]
        close, prior = closes[-1], closes[-2]
        pct = (close/prior-1)*100
        ma20, ma60 = sum(closes[-20:])/20, sum(closes)/60
        indices.append(dict(code=code, name=name, current=close, change=close-prior, change_pct=pct,
                            ma20=ma20, ma60=ma60, source=source))
        lines.append(f"- {name} {close:.2f}（{pct:+.2f}%），MA20 {ma20:.2f}，MA60 {ma60:.2f}，{source}")
    strongest = max(indices, key=lambda i: i["change_pct"])
    weakest = min(indices, key=lambda i: i["change_pct"])
    up = sum(i["change"] > 0 for i in indices)
    above = sum(i["current"] > i["ma20"] for i in indices)
    title = f"{day} A股收盘复盘（事后补录）"
    body = "\n".join([
        f"## {title}", "", f"> {now.isoformat(timespec='seconds')} 生成，仅使用截至该日的历史日线。",
        "", f"四个指数中 {up} 个上涨，{above} 个收于各自 20 日均线上方。指数样本不能代表全市场上涨家数。",
        "", *lines, "",
        f"当日相对较强为{strongest['name']}，相对较弱为{weakest['name']}，"
        f"涨跌幅相差 {strongest['change_pct']-weakest['change_pct']:.2f} 个百分点。",
        "", "### 复盘练习", "",
        "日涨跌幅比较前收盘，均线位置比较过去一段时间的平均收盘。找一找，当天上涨的指数是否都站上了 20 日线？",
        "", "### 资料边界", "",
        "未还原当时的行业、新闻、资金流及持仓。历史行情可能修订。本篇不计入当时预测或胜率统计。",
    ])
    return dict(kind="market_review", region="cn", language="zh", date=day, title=title,
                generated_at=now.isoformat(), backfilled=True, indices=indices, markdown_report=body)


def inventory(records, days, first, today):
    groups = defaultdict(list)
    anomalies = []
    for record in records:
        try:
            context = json.loads(record.context_snapshot or "{}")
            payload = context.get("market_review_payload") or {}
            if context.get("market_review_region") != "cn":
                continue
            day = date.fromisoformat(payload["date"]).isoformat()
            if day < first:
                continue
            if day > today or day not in days or not (record.news_content or "").strip():
                anomalies.append(record.id)
                continue
            groups[day].append((record.id, payload))
        except (KeyError, ValueError, TypeError, AttributeError):
            if record.created_at and record.created_at.date().isoformat() >= first:
                anomalies.append(record.id)
    return groups, anomalies


def compare(payload, reference):
    try:
        actual = {item["code"]: float(item["current"]) for item in payload["indices"]}
        return all(abs(actual[i["code"]]-i["current"]) <= 0.011 for i in reference["indices"])
    except (KeyError, TypeError, ValueError, OverflowError):
        return False


def trend_check(days, sessions, prices):
    """Replay the desk's MA ordering rule on prior closes. Count only matured outcomes."""
    hits = baseline = scored = flat = mixed = missing = 0
    for day in days:
        i = sessions.index(day)
        if i < 64:
            missing += len(INDICES)
            continue
        for code in INDICES:
            try:
                bars = prices[code][1]
                sample = [bars[d] for d in sessions[i-64:i-4]]
                end = bars[day]
            except KeyError:
                missing += 1
                continue
            close = sample[-1]
            fast, slow = sum(sample[-20:])/20, sum(sample)/60
            if not (close > fast > slow or close < fast < slow):
                mixed += 1
            elif end == close:
                flat += 1
            else:
                scored += 1
                hits += int((close > fast) == (end > close))
                baseline += int(end > close)
    return dict(scored=scored, hits=hits, baseline=baseline, mixed=mixed, flat=flat, missing=missing)


def audit_path(config):
    return Path(config.database_path).resolve().parent / "investment-review-audit.json"


def run(now, apply=False):
    from src.config import get_config
    from src.core.market_review import _persist_market_review_history
    from src.core.market_review_lock import try_acquire_market_review_lock, release_market_review_lock
    from src.storage import AnalysisHistory, DatabaseManager

    config = get_config()
    db = DatabaseManager.get_instance()
    sessions, days = window(now)
    first = (now.date()-timedelta(days=13)).isoformat()
    prices = fetch_prices() if days else {}
    references = {}
    for day in days:
        try:
            references[day] = build(day, sessions, prices, now)
        except (KeyError, ValueError):
            continue

    def scan():
        with db.get_session() as session:
            records = session.query(AnalysisHistory).filter_by(report_type="market_review").order_by(
                AnalysisHistory.id.desc()).all()
            return inventory(records, days, first, now.date().isoformat())

    lock = try_acquire_market_review_lock(config)
    if not lock:
        raise RuntimeError("Another market review is running")
    try:
        groups, anomalies = scan()
        added = []
        for day in days:
            if not apply or groups[day] or day not in references:
                continue
            payload = references[day]
            body = payload["markdown_report"]
            saved = _persist_market_review_history(
                review_report=body, markdown_report=body, region="cn", config=config,
                query_id=PREFIX+day, market_review_payload=payload,
            )
            if saved:
                added.append(day)
        groups, anomalies = scan()
        rows = []
        for day in reversed(days):
            found = groups[day]
            record, payload = found[0] if found else (None, {})
            verified = bool(found and day in references and all(compare(p, references[day]) for _, p in found))
            rows.append(dict(date=day, id=record, count=len(found), verified=verified,
                             backfilled=bool(payload.get("backfilled"))))
        report = dict(checked_at=now.isoformat(timespec="seconds"), start=first, added=added,
                      invalid_ids=anomalies, rows=rows, trend=trend_check(days, sessions, prices))
        return report
    finally:
        release_market_review_lock(lock)
