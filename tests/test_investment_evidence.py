"""Offline checks for point-in-time financial evidence."""
import unittest

import pandas as pd

from src.services.investment_evidence import annual_row, valuation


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
