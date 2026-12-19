"""Daily close NAV for independent, initially equal cash allocations."""
import math

import pandas as pd


def simulate(frames, records, codes, benchmark, strategy, start, end, horizon, cost_bps,
             min_roe=None, exit_rule='fixed', eligible=None):
    if exit_rule not in ('fixed', 'ma20', 'atr3'):
        raise ValueError('Unknown exit rule')
    codes = tuple(dict.fromkeys(codes))
    if not codes or benchmark in codes or horizon < 2 or not 0 <= cost_bps < 10000:
        raise ValueError("Invalid universe, holding period or costs")
    index = frames[benchmark].set_index("date").sort_index().loc[start:end]
    if len(index) < 2 or not index.index.is_unique:
        raise ValueError("Insufficient or duplicate benchmark dates")
    signals = {}
    for r in records:
        if r.strategy_id == strategy and r.executor == "deterministic" and r.code in codes:
            signals.setdefault((r.code, pd.Timestamp(r.as_of)), r)
    fee = cost_bps / 20000
    result = pd.DataFrame(index=index.index)
    result["benchmark"] = index.close / index.open.iloc[0]
    result["nav"] = 0.0
    result["invested"] = 0.0
    result["entries"] = 0
    result["exits"] = 0
    result["early_exits"] = 0
    for code in codes:
        history = frames[code].set_index("date").sort_index().loc[:end]
        if exit_rule == "ma20":
            ma = history.close.rolling(20).mean()
        elif exit_rule == "atr3":
            high, low = history.high, history.low
            if not ((high < math.inf) & (low > 0)
                    & (high >= history[["open", "close"]].max(axis=1))
                    & (low <= history[["open", "close"]].min(axis=1))).all():
                raise ValueError(f"{code}: invalid high/low")
            prev = history.close.shift()
            tr = pd.concat([high - low, (high - prev).abs(), (low - prev).abs()], axis=1)
            atr = tr.max(axis=1).rolling(14).mean()
        stock = history.loc[start:end]
        if stock.empty or not stock.index.isin(index.index).all():
            raise ValueError(f"{code}: missing bars or incomplete benchmark")
        if not any((code, d) in signals for d in index.index):
            raise ValueError(f"{code}: missing strategy history")
        cash, units, mark = 1 / len(codes), 0.0, 0.0
        pending = False
        due = None
        sell_next = False
        stop = -math.inf
        for i, day in enumerate(index.index):
            if day in stock.index:
                mark = stock.at[day, "close"]
                if sell_next:
                    cash = units * stock.at[day, "open"] * (1 - fee)
                    units = 0.0
                    sell_next = False
                    result.at[day, "exits"] += 1
                    result.at[day, "early_exits"] += 1
                if pending:
                    stop = -math.inf
                    units = cash / ((1 + fee) * stock.at[day, "open"])
                    cash = 0.0
                    due = i + horizon - 1
                    result.at[day, "entries"] += 1
                if units and i >= due:
                    cash = units * mark * (1 - fee)
                    units = 0.0
                    result.at[day, "exits"] += 1
                if units and exit_rule == "ma20":
                    sell_next = mark < ma.at[day]
                if units and exit_rule == "atr3" and pd.notna(atr.at[day]):
                    stop = max(stop, mark - 3 * atr.at[day])
                    sell_next = mark <= stop
            result.at[day, "nav"] += cash + units * mark
            result.at[day, "invested"] += units * mark
            pending = False
            rec = signals.get((code, day))
            if units or day not in stock.index or not rec or rec.direction <= 0:
                continue
            if eligible is not None and not eligible[code].get(day, False):
                continue
            if min_roe is not None:
                annual = rec.detail.get("annual") or {}
                roe = annual.get("roeAvg")
                if (roe is None or not math.isfinite(roe) or roe < min_roe
                        or not annual.get("announce_date")
                        or pd.Timestamp(annual["announce_date"]) >= day):
                    continue
            pending = True
    result["exposure"] = result.invested / result.nav
    result["drawdown"] = result.nav / result.nav.cummax().clip(lower=1) - 1
    return result
