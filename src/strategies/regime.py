"""Close-observed breadth and trend with next-week execution."""
import numpy as np
import pandas as pd


def environment(index, closes):
    """Index and stock prices must be aligned to the same trading calendar."""
    if (not index.index.equals(closes.index) or not index.index.is_monotonic_increasing
            or not index.index.is_unique or closes.empty or not closes.columns.is_unique):
        raise ValueError("Expected unique aligned observations")
    ma = closes.ffill().rolling(60).mean()
    valid = closes.notna() & ma.notna()
    coverage = valid.mean(axis=1)
    breadth = (closes.gt(ma) & valid).sum(axis=1) / valid.sum(axis=1).replace(0, np.nan)
    trend = index.rolling(120).mean()
    level = index.gt(trend).astype(int) + breadth.ge(.5).astype(int)
    target = (.3 + .3 * level).where(trend.notna() & coverage.ge(.8))
    return pd.DataFrame(dict(index_close=index, ma120=trend, breadth=breadth,
                             coverage=coverage, close_target=target))


def simulate_weekly(opens, closes, targets, fee_bps=7.5, hold=False):
    """Independent stock sleeves with no cash transfers. Missing opens skip the order."""
    if (not opens.index.equals(closes.index) or not opens.columns.equals(closes.columns)
            or not targets.index.equals(opens.index) or opens.empty
            or not opens.index.is_monotonic_increasing or not opens.index.is_unique
            or not 0 <= fee_bps < 10000 or not targets.dropna().between(0, 1).all()):
        raise ValueError("Invalid simulation inputs")
    if (not opens.isna().equals(closes.isna()) or opens.iloc[0].isna().any()
            or any(((p <= 0) | np.isinf(p)).any().any() for p in (opens, closes))):
        raise ValueError("Missing initial quote or invalid prices")
    weeks = opens.index.to_period("W-FRI")
    fee = fee_bps / 10000
    cash = np.ones(opens.shape[1]) / opens.shape[1]
    units = np.zeros_like(cash)
    rows = []
    marks = closes.ffill().to_numpy()
    for i, prices in enumerate(opens.to_numpy()):
        turnover = 0.
        if i == 0 or (not hold and weeks[i] != weeks[i-1]):
            target = targets.iloc[i]
            if pd.notna(target):
                tradable = np.isfinite(prices)
                current = units[tradable] * prices[tradable]
                gap = target * (cash[tradable] + current) - current
                # Solve for post-fee exposure on each sleeve.
                trade = gap / (1 + np.sign(gap) * target * fee)
                units[tradable] += trade / prices[tradable]
                cash[tradable] -= trade + np.abs(trade) * fee
                turnover = np.abs(trade).sum()
        invested = units @ marks[i]
        nav = cash.sum() + invested
        rows.append((nav, invested / nav, turnover, turnover * fee))
    return pd.DataFrame(rows, index=opens.index, columns=["nav", "exposure", "traded", "fees"])


def compare(frames, codes, start, benchmark="sh000300", fee_bps=7.5):
    codes = list(codes)
    if benchmark in codes or len(set(codes)) != len(codes) or not codes:
        raise ValueError("Expected distinct stocks without the benchmark")
    index = frames[benchmark].set_index("date").sort_index()
    stocks = {code: frames[code].set_index("date").sort_index() for code in codes}
    for code, stock in stocks.items():
        if not stock.index.isin(index.index).all() or stock.index[-1] != index.index[-1]:
            raise ValueError(f"{code}: unmatched calendar or stale endpoint")
    prices = {k: pd.DataFrame({c: s[k] for c, s in stocks.items()}, index=index.index)
              for k in ("open", "close")}
    daily = environment(index.close, prices["close"])
    daily["open_target"] = daily.close_target.shift()
    daily = daily.loc[start:].copy()
    if daily.empty or pd.isna(daily.open_target.iloc[0]):
        raise ValueError("Need 120 prior sessions and at least 80% breadth coverage")
    daily["benchmark"] = daily.index_close / index.loc[daily.index[0], "open"]
    for label, target in [("hold", 1.), ("fixed", .6), ("dynamic", None)]:
        curve = simulate_weekly(prices["open"].loc[start:], prices["close"].loc[start:],
                                daily.open_target if target is None else pd.Series(target, index=daily.index),
                                fee_bps, hold=label == "hold")
        daily = daily.join(curve.add_prefix(label + "_"))
    return daily


def summarize(daily):
    rows = []
    for label in ("benchmark", "hold", "fixed", "dynamic"):
        nav = daily.benchmark if label == "benchmark" else daily[label + "_nav"]
        returns = nav.pct_change()
        returns.iloc[0] = nav.iloc[0] - 1
        for period in ["all", *daily.index.year.unique()]:
            r = returns if period == "all" else returns[returns.index.year == period]
            path = (1 + r).cumprod()
            exposure = 1. if label == "benchmark" else daily.loc[r.index, label + "_exposure"].mean()
            rows.append(dict(period=str(period), strategy=label, total_return=path.iloc[-1]-1,
                             drawdown=(path / path.cummax().clip(lower=1)-1).min(),
                             exposure=exposure, end=r.index[-1].date()))
    return pd.DataFrame(rows)
