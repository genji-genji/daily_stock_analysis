"""Download annual BaoStock cash-flow observations for an existing panel."""
import argparse
from pathlib import Path

import baostock as bs
import pandas as pd

from history_panel import read


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("annual", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    if args.out.exists():
        parser.error("Choose a fresh output file")
    dates = pd.read_csv(args.annual, dtype=str)[["code", "report_date"]].drop_duplicates()
    rows = []
    login = bs.login()
    if login.error_code != "0":
        raise RuntimeError(login.error_msg)
    try:
        for code, date in dates.itertuples(index=False):
            symbol = code[:2] + "." + code[2:]
            frame = read(bs.query_cash_flow_data(code=symbol, year=int(date[:4]), quarter=4))
            if not (frame.code.eq(symbol) & frame.statDate.eq(date)).all():
                raise ValueError(f"Unexpected report for {symbol} {date}")
            rows.append(frame.assign(code=code))
    finally:
        bs.logout()
    data = pd.concat(rows, ignore_index=True)
    data = data.rename(columns={"statDate": "report_date", "pubDate": "announce_date"})
    print(data.head(2).to_string(index=False), len(data))
    data.to_csv(args.out, index=False, mode="x")


if __name__ == "__main__":
    main()
