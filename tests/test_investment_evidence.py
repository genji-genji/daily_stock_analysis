"""Offline checks for point-in-time financial evidence."""
import unittest
from datetime import datetime
from unittest.mock import patch

import pandas as pd

from src.services.investment_evidence import annual_row, valuation, valuation_cutoff


class EvidenceTests(unittest.TestCase):
    def test_announcement_and_revision(self):
        data = pd.DataFrame(dict(code=["sh.600519"] * 2, statDate=["2025-12-31"] * 2,
                                 pubDate=["2026-03-01", "2026-04-01"], roeAvg=[.1, .2],
                                 netProfit=[10, 20], CFOToNP=[1, 2]))
        def at(cutoff):
            return annual_row(data, data.iloc[:1], "sh.600519", 2025, cutoff)

        self.assertIsNone(at("2026-03-01"))
        self.assertEqual(at("2026-04-01")["cash_ratio"], 1)
        self.assertIsNone(at("2026-04-02")["cash_ratio"])
        self.assertEqual(at("2026-04-02")["net_profit"], 20)

    def test_valid_prior_prices_only(self):
        data = pd.DataFrame(dict(date=pd.date_range("2025-01-01", periods=203).strftime("%Y-%m-%d"),
                                 tradestatus="1", peTTM=[10.] * 200 + [0., 5., 20.]))
        self.assertIsNone(valuation(data, data.date.iloc[199])["percentile"])
        self.assertIsNone(valuation(data, data.date.iloc[200])["pe"])
        self.assertEqual(valuation(data, data.date.iloc[201])["percentile"], 0.)
        self.assertEqual(valuation(data, data.date.iloc[202])["observations"], 201)

    def test_pb_and_pe_use_separate_samples_and_half_ties(self):
        dates = pd.date_range("2024-01-01", periods=255).strftime("%Y-%m-%d")
        data = pd.DataFrame(dict(date=dates, code="sh.600010", tradestatus="1", peTTM=0,
                                 pbMRQ=[90] + [1]*100 + [2]*100 + [3]*50 + [0, float("inf"), 2, 12]))
        result = valuation(data.iloc[::-1], dates[-2], "sh.600010")
        self.assertEqual(result["date"], dates[-2])
        self.assertEqual(result["pb"], 2)
        self.assertEqual(result["pb_observations"], 250)
        self.assertAlmostEqual(result["pb_percentile"], .6)
        self.assertIsNone(result["percentile"])
        self.assertIsNone(valuation(data, dates[199])["pb_percentile"])
        self.assertIsNone(valuation(data, dates[251])["pb"])
        with self.assertRaises(ValueError):
            valuation(data, dates[-1], "sz.000011")
        with self.assertRaises(ValueError):
            valuation(pd.concat([data, data.tail(1)]), dates[-1])

    def test_no_pb_or_suspended_last_day_does_not_reuse_a_stale_multiple(self):
        data = pd.DataFrame(dict(date=["2024-01-02", "2024-01-03", "2024-01-04"],
                                 tradestatus=["1", "1", "0"], peTTM=[8, 9, 10], pbMRQ=[1, None, 2]))
        for frame in [data, data.drop(columns="pbMRQ")]:
            result = valuation(frame, "2024-01-04")
            self.assertEqual(result["date"], "2024-01-03")
            self.assertEqual(result["pe"], 9)
            self.assertIsNone(result["pb"])
            self.assertIsNone(result["pb_percentile"])

    @patch("src.services.investment_evidence.get_trading_dates")
    def test_cutoff_excludes_the_open_day_and_flags_unknown_calendar(self, sessions):
        sessions.return_value = pd.DatetimeIndex(["2025-01-03"])
        self.assertEqual(valuation_cutoff(datetime(2025, 1, 6, 14)), ("2025-01-03", "2025-01-03"))
        self.assertEqual(sessions.call_args.args[-1].isoformat(), "2025-01-05")
        sessions.return_value = pd.DatetimeIndex(["2025-01-06"])
        self.assertEqual(valuation_cutoff(datetime(2025, 1, 6, 15)), ("2025-01-06", "2025-01-06"))
        sessions.return_value = None
        self.assertEqual(valuation_cutoff(datetime(2025, 1, 6, 14)), ("2025-01-05", None))
