"""Calendar slicing must not reset holdings or omit the first day's loss."""
import unittest

import pandas as pd

from annual_review import review


class ReviewTests(unittest.TestCase):
    def setUp(self):
        self.panel = pd.DataFrame({
            "benchmark": [1., .9, 1.2, .9, 1.1],
            "technical_nav": [2., 1.6, 2., 2.2, 2.4],
            "technical_exposure": [.5] * 5,
            "technical_invested": [1., .8, 1., 1.1, 1.2],
            "buy_hold": [1., 1., 1., 1., 1.],
        }, index=pd.to_datetime(["2025-12-31", "2026-01-02", "2026-01-05",
                                 "2026-01-06", "2026-01-07"]))

    def test_calendar_and_common_peak_trough(self):
        rows = review(self.panel, 2026).set_index(["period", "strategy"])
        self.assertAlmostEqual(rows.at[("year", "technical"), "drawdown"], -.2)
        self.assertAlmostEqual(rows.at[("year", "technical"), "total_return"], .2)
        self.assertAlmostEqual(rows.at[("year", "core60"), "total_return"], 1.56 / 1.4 - 1)
        self.assertAlmostEqual(rows.at[("stress", "benchmark"), "total_return"], -.25)
        self.assertAlmostEqual(rows.at[("stress", "technical"), "total_return"], .1)

    def test_missing_base_and_duplicates(self):
        with self.assertRaises(ValueError):
            review(self.panel.iloc[1:], 2026)
        with self.assertRaises(ValueError):
            review(pd.concat([self.panel, self.panel.tail(1)]), 2026)


if __name__ == "__main__":
    unittest.main()
