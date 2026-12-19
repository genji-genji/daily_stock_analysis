"""Read a single, caller-supplied panel of daily bars without network access."""
import pandas as pd


class LocalDaily:
    def __init__(self, path, annual=None):
        data = pd.read_csv(path, dtype={"code": str, "date": str})
        missing = {"code", "date", "open", "close", "volume"} - set(data)
        if missing:
            raise ValueError(f"Missing CSV columns: {sorted(missing)}")
        data["date"] = pd.to_datetime(data["date"], format="%Y-%m-%d")
        if data[["date", "code"]].isna().any().any() or data.duplicated(["code", "date"]).any():
            raise ValueError("Each row needs a unique code and date")
        for col in ["open", "close", "volume"]:
            data[col] = pd.to_numeric(data[col])
            if not (data[col].gt(0) & data[col].lt(float("inf"))).all():
                raise ValueError(f"Expected positive finite {col} on trading days")
        if "basis" in data:
            if data.basis.isna().any() or data.groupby("code").basis.nunique().gt(1).any():
                raise ValueError("Inconsistent adjustment basis")
        self.frames = {k: v for k, v in data.sort_values("date").groupby("code")}
        if annual:
            reports = pd.read_csv(annual, dtype={"code": str})
            self.frames = attach_annual(self.frames, reports)

    def get_daily_data(self, code, days, end_date=None):
        frame = self.frames[code]
        if end_date:
            frame = frame[frame.date <= pd.Timestamp(end_date)]
        return frame.tail(days).reset_index(drop=True), "CSV"



def attach_annual(frames, reports):
    """Only use reports published before the bar, retaining later revisions prospectively."""
    reports = reports.copy()
    keys = ["code", "report_date", "announce_date"]
    if not set(keys + ["roeAvg", "netProfit"]).issubset(reports):
        raise ValueError("Missing annual fields")
    for name in keys[1:]:
        reports[name] = pd.to_datetime(reports[name], format="%Y-%m-%d")
    if (reports[keys].isna().any().any() or reports.duplicated(keys).any()
            or (reports.report_date >= reports.announce_date).any()
            or not reports.report_date.dt.is_year_end.all()):
        raise ValueError("Invalid or ambiguous annual reporting dates")
    metrics = ["roeAvg", "netProfit"]
    if "CFOToNP" in reports:
        metrics.append("CFOToNP")
    for name in metrics:
        reports[name] = pd.to_numeric(reports[name])
    result = dict(frames)
    for code, group in reports.groupby("code"):
        if code not in frames:
            continue
        group = group.sort_values(["announce_date", "report_date"])
        # A late correction to an older year must not replace a newer annual report.
        group = group.loc[group.report_date == group.report_date.cummax()]
        columns = ["announce_date", "report_date", *metrics]
        result[code] = pd.merge_asof(
            frames[code].sort_values("date"), group[columns],
            left_on="date", right_on="announce_date", direction="backward",
            allow_exact_matches=False,
        )
    return result
