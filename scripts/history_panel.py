"""Download a versioned BaoStock research panel, never overwrite prior runs."""
import argparse
from pathlib import Path

import baostock as bs
import pandas as pd


def read(query):
    if query.error_code != "0":
        raise RuntimeError(query.error_msg)
    frame = query.get_data()
    if query.error_code != "0" or frame.empty:
        raise ValueError(f"Missing data: {query.error_msg}")
    return frame


def download(codes, start, end):
    panels, reports = [], []
    for code in [*codes, "sh.000300"]:
        index = code == "sh.000300"
        fields = "date,code,open,high,low,close,volume"
        if not index:
            fields += ",tradestatus,adjustflag,isST,peTTM,pbMRQ"
        frame = read(bs.query_history_k_data_plus(
            code, fields, start_date=start, end_date=end,
            frequency="d", adjustflag="3" if index else "1"))
        if not index:
            frame = frame.loc[frame.tradestatus == "1"].copy()
            if frame.empty or not frame.adjustflag.eq("1").all():
                raise ValueError(f"{code}: invalid adjustment")
            for year in range(int(start[:4]) - 2, int(end[:4])):
                report = read(bs.query_profit_data(code=code, year=year, quarter=4))
                reports.append(report)
        frame["basis"] = "index" if index else "hfq"
        panels.append(frame)
        print(code, len(frame), frame.date.min(), frame.date.max(), flush=True)
    bars = pd.concat(panels, ignore_index=True)
    annual = pd.concat(reports, ignore_index=True)
    for df in (bars, annual):
        df["code"] = df.code.str.replace(".", "", regex=False)
    annual = annual.rename(columns={"pubDate": "announce_date", "statDate": "report_date"})
    return bars, annual.loc[annual.announce_date <= end]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--codes", required=True, help="BaoStock A-share codes, e.g. sh.600519,sz.000333")
    parser.add_argument("--start", required=True)
    parser.add_argument("--end", required=True)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    if args.out.exists():
        parser.error("Choose a new output directory")
    codes = list(dict.fromkeys(args.codes.split(",")))
    if "sh.000300" in codes:
        parser.error("Benchmark is included automatically")
    login = bs.login()
    if login.error_code != "0":
        raise RuntimeError(login.error_msg)
    try:
        bars, reports = download(codes, args.start, args.end)
    finally:
        bs.logout()
    args.out.mkdir(parents=True)
    bars.to_csv(args.out / "bars.csv", index=False)
    reports.to_csv(args.out / "annual.csv", index=False)
    print("Annual records", len(reports))


if __name__ == "__main__":
    main()
