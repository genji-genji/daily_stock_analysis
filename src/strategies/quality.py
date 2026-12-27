"""Historical valuation and cash conversion for non-financial companies."""
import pandas as pd

from src.strategies.local_daily import attach_annual


def positive_multiple_rank(values, window=252, minimum=200):
    """Compare positive multiples against prior bars, counting ties at half weight."""
    multiple = pd.to_numeric(values, errors="coerce")
    multiple = multiple.where((multiple > 0) & (multiple < float("inf")))
    rolling = multiple.rolling(window + 1, min_periods=minimum + 1)
    rank = (rolling.rank(method="average") - 1) / (rolling.count() - 1)
    return multiple, rank


def factors(frame, window=252, minimum=200):
    data = frame.set_index("date").sort_index()
    pe, rank = positive_multiple_rank(data.peTTM, window, minimum)
    result = data[["report_date", "announce_date", "netProfit", "CFOToNP"]].copy()
    result["pe"] = pe
    result["pe_percentile"] = rank
    result["value"] = rank.le(.50)
    result["cash"] = (data.netProfit.gt(0) & data.CFOToNP.ge(1)
                      & data.CFOToNP.lt(float("inf")))
    result["both"] = result.cash & result.value
    return result


def quality_panel(frames, annual, cash, codes):
    keys = ["code", "report_date", "announce_date"]
    reports = annual.merge(cash[keys + ["CFOToNP"]], how="left", on=keys, validate="1:1")
    joined = attach_annual(frames, reports)
    panel = {}
    for code in codes:
        if "CFOToNP" not in joined[code] or joined[code].CFOToNP.isna().all():
            raise ValueError(f"{code}: no matched cash reports")
        panel[code] = factors(joined[code])
    return panel
