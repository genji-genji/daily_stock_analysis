"""Point-in-time A-share review coverage. No LLM, notification or order execution."""

import json
import math
import sys
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

CST = timezone(timedelta(hours=8))
INDICES = {"sh000001": "上证指数", "sz399001": "深证成指", "sh000300": "沪深300", "sz399006": "创业板指"}
PREFIX = "cn_close_replay_"


def is_backfill(payload, query_id=None):
    """Recognize replay rows even when only the reserved query ID survived."""
    return bool(payload.get("backfilled")) or (isinstance(query_id, str) and query_id.startswith(PREFIX))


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


def _above_average(value, average):
    # Allow only rounding noise from summing up to 60 positive closes.
    return value > average and not math.isclose(value, average, rel_tol=64 * sys.float_info.epsilon)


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
    above = sum(_above_average(i["current"], i["ma20"]) for i in indices)
    title = f"{day} A股收盘复盘（事后补录）"
    body = "\n".join([
        f"## {title}", "", f"> {now.isoformat(timespec='seconds')} 生成，仅使用截至该日的历史日线。",
        "", f"四个指数中 {up} 个上涨，{above} 个收于各自 20 日均线上方。指数样本不能代表全市场上涨家数。",
        "", *lines, "",
        ("四个指数当日涨跌幅相同。" if strongest["change_pct"] == weakest["change_pct"] else
         f"当日相对较强为{strongest['name']}，相对较弱为{weakest['name']}，"
         f"涨跌幅相差 {strongest['change_pct']-weakest['change_pct']:.2f} 个百分点。"),
        "", "### 复盘练习", "",
        "日涨跌幅比较前收盘，均线位置比较过去一段时间的平均收盘。找一找，当天上涨的指数是否都站上了 20 日线？",
        "", "### 资料边界", "",
        "未还原当时的行业、新闻、资金流及持仓。历史行情可能修订。本篇不计入当时预测或胜率统计。",
    ])
    return dict(kind="market_review", region="cn", language="zh", date=day, title=title,
                generated_at=now.isoformat(), backfilled=True, indices=indices, markdown_report=body)


def review_created_at(record, payload):
    stamp = payload.get("generated_at")
    moment = datetime.fromisoformat(stamp) if stamp else record.created_at
    if not isinstance(moment, datetime):
        raise ValueError("No generation timestamp")
    # Legacy local reports use naive Shanghai wall time. New backfills carry an offset.
    return moment.astimezone(CST) if moment.tzinfo else moment.replace(tzinfo=CST)


def _close(day):
    return datetime.fromisoformat(day + "T15:00:00").replace(tzinfo=CST)


def inventory(records, days, first, today, references=None):
    groups = defaultdict(list)
    anomalies = []
    references = references or {}
    for record in records:
        day = None
        try:
            context = json.loads(record.context_snapshot or "{}")
            payload = context.get("market_review_payload") or {}
            region = str(context.get("market_review_region") or "")
            if "cn" not in region.split(","):
                continue
            replay = is_backfill(payload, getattr(record, "query_id", None))
            if region != "cn":
                payload = payload["markets"]["cn"]
            if replay:
                payload = {**payload, "backfilled": True}
            if payload.get("region", "cn") != "cn":
                raise ValueError("Unexpected market")
            day = date.fromisoformat(payload["date"]).isoformat()
            if day < first:
                continue
            created = review_created_at(record, payload)
            if day > today:
                reason = "future"
            elif day not in days:
                reason = "outside"
            elif created < _close(day):
                reason = "early"
            elif not (record.news_content or "").strip():
                reason = "empty"
            else:
                groups[day].append((record.id, payload, created.isoformat()))
                continue
            # Closes only explain the anomaly. Never transfer the narrative,
            # forecasts or news to a different session on the strength of a match.
            matches = [d for d, ref in references.items()
                       if d < day and _close(d) <= created and compare(payload, ref)]
            anomalies.append(dict(id=record.id, date=day, reason=reason,
                                  match=matches[0] if len(matches) == 1 else None))
        except (KeyError, ValueError, TypeError, AttributeError):
            if day or (record.created_at and record.created_at.date().isoformat() >= first):
                anomalies.append(dict(id=record.id, date=day, reason="invalid", match=None))
    # Keep every version. A later import or a post-midnight rewrite should
    # not replace a same-session original in the default reader.
    for day, versions in groups.items():
        versions.sort(key=lambda v: (
            not is_backfill(v[1]), v[2][:10] == day, v[2], v[0],
        ), reverse=True)
    return groups, anomalies


def compare(payload, reference):
    try:
        actual = {}
        for item in payload["indices"]:
            code = item["code"]
            if code not in INDICES:
                continue
            if code in actual:
                return False
            actual[code] = float(item["current"])
        if set(actual) != set(INDICES) or {i["code"] for i in reference["indices"]} != set(INDICES):
            return False
        return all(abs(actual[i["code"]]-i["current"]) <= 0.011 for i in reference["indices"])
    except (KeyError, TypeError, ValueError, OverflowError):
        return False


def _direction(sample):
    """Use only the sixty closes known on the signal day, including that close."""
    close = sample[-1]
    fast, slow = sum(sample[-20:])/20, sum(sample)/60
    if _above_average(close, fast) and _above_average(fast, slow):
        return 1
    if _above_average(fast, close) and _above_average(slow, fast):
        return -1
    return 0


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
            direction = _direction(sample)
            if not direction:
                mixed += 1
            elif end == close:
                flat += 1
            else:
                scored += 1
                hits += int((direction > 0) == (end > close))
                baseline += int(end > close)
    return dict(scored=scored, hits=hits, baseline=baseline, mixed=mixed, flat=flat, missing=missing)


def _counts():
    return dict(scored=0, hits=0, baseline=0, bullish=0, bull_hits=0, bearish=0, bear_hits=0, mixed=0, flat=0)


def _score(row, direction, move):
    if not direction:
        row["mixed"] += 1
    elif not move:
        row["flat"] += 1
    else:
        matched = int((direction > 0) == (move > 0))
        row["scored"] += 1
        row["hits"] += matched
        row["baseline"] += int(move > 0)
        row["bullish" if direction > 0 else "bearish"] += 1
        row["bull_hits" if direction > 0 else "bear_hits"] += matched


def replay_index(series, sessions, recent, prices, today):
    """Descriptive five-session replay, separate from user calls and report creation."""
    dates, bars = series["dates"], series["prices"]
    # load_series checks every session against the exchange calendar. Require
    # agreement with the audit calendar too, especially across Shanghai midnight.
    expected = [d for d in sessions if d < today]
    if (series["kind"] != "index" or series["code"] != "000300" or not series["source"]
            or len(dates) != 600 or len(bars) != len(dates) or not expected
            or dates[-len(expected):] != expected or dates != sorted(set(dates))
            or any(not math.isfinite(v) or v <= 0 for v in bars)):
        raise ValueError("Unverified index history")
    closes = dict(zip(dates, bars))
    check = [d for d in recent if d < today]
    mismatch = [d for d in check if abs(prices["sh000300"][1][d] - closes[d]) > 0.011]
    if mismatch:
        return dict(status="mismatch", dates=mismatch)

    total, years = _counts(), defaultdict(_counts)
    # Every observation belongs to exactly one staggered cohort. Within
    # a cohort the five-session returns share no daily increments.
    phases = [_counts() for _ in range(5)]
    for i in range(59, len(bars) - 5):
        direction = _direction(bars[i-59:i+1])
        move = bars[i+5] - bars[i]
        for row in (total, years[dates[i][:4]], phases[(i-59) % 5]):
            _score(row, direction, move)
    return dict(status="available", source=series["source"], checked=len(check),
                first=dates[59], last=dates[-6], through=dates[-1], total=total,
                years=[dict(year=year, **counts) for year, counts in sorted(years.items())],
                phases=[dict(start=dates[i+59], **row) for i, row in enumerate(phases)])


def _historical_check(sessions, days, prices, now):
    try:
        from src.services.scenario_prices import load_series

        return replay_index(load_series("000300", "index"), sessions, days, prices, now.date().isoformat())
    except Exception:
        # The supplementary source must not prevent verification of existing
        # reports or expose provider exceptions through the public audit API.
        return dict(status="unavailable")


def audit_path(config):
    return Path(config.database_path).resolve().parent / "investment-review-audit.json"


def run(now, apply=False):
    from src.config import get_config
    from src.core.market_review import _persist_market_review_history
    from src.core.market_review_lock import try_acquire_market_review_lock, release_market_review_lock
    from src.storage import AnalysisHistory, DatabaseManager

    now = now.astimezone(CST)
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
            return inventory(records, days, first, now.date().isoformat(), references)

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
            record, payload, _ = found[0] if found else (None, {}, None)
            versions = [dict(id=rid, generated_at=created, backfilled=bool(p.get("backfilled")),
                             verified=day in references and compare(p, references[day]))
                        for rid, p, created in found]
            verified = bool(versions) and all(v["verified"] for v in versions)
            rows.append(dict(date=day, id=record, count=len(found), verified=verified,
                             backfilled=bool(payload.get("backfilled")), versions=versions))
        report = dict(checked_at=now.isoformat(timespec="seconds"), start=first, added=added,
                      invalid_ids=[a["id"] for a in anomalies], exclusions=anomalies,
                      rows=rows, trend=trend_check(days, sessions, prices))
    finally:
        release_market_review_lock(lock)
    report["index_replay"] = _historical_check(sessions, days, prices, now)
    return report
