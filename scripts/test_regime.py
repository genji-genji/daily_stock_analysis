"""Deterministic calendar, fee and causality tests."""
import unittest

import numpy as np
import pandas as pd

from regime_review import report
from src.strategies.regime import compare, environment, simulate_weekly, summarize


class RegimeTests(unittest.TestCase):
    def test_fees_and_suspension(self):
        dates = pd.bdate_range("2025-01-03", periods=7)
        prices = pd.DataFrame({"x": [1., np.nan, 1., 1., 1., 1., 1.]}, index=dates)
        targets = pd.Series([1.] + [0.] * 6, index=dates)
        curve = simulate_weekly(prices, prices, targets, 10)
        self.assertAlmostEqual(curve.exposure.iloc[2], 1.)
        self.assertAlmostEqual(curve.nav.iloc[-1], .999 / 1.001)
        self.assertAlmostEqual(curve.fees.sum(), 1 - curve.nav.iloc[-1])
        self.assertEqual(curve.exposure.iloc[-1], 0.)

    def test_coverage_and_warmup(self):
        index = pd.Series(np.arange(1., 131.), index=pd.bdate_range("2024-01-01", periods=130))
        stocks = pd.DataFrame({"a": index, "b": index})
        stocks.iloc[-1, 1] = np.nan
        state = environment(index, stocks)
        self.assertTrue(state.close_target.iloc[:119].isna().all())
        self.assertAlmostEqual(state.close_target.iloc[-2], .9)
        self.assertTrue(pd.isna(state.close_target.iloc[-1]))

    def test_close_cannot_change_same_open(self):
        dates = pd.bdate_range("2024-01-01", periods=180)
        frame = pd.DataFrame(dict(date=dates, open=100., close=np.arange(100., 280.)))
        frames = {"sh000300": frame.copy(), "a": frame.copy()}
        start = dates[125]
        before = compare(frames, ["a"], start)
        frames["sh000300"].loc[125:, "close"] = 1.
        after = compare(frames, ["a"], start)
        self.assertAlmostEqual(before.dynamic_nav.iloc[0], after.dynamic_nav.iloc[0])
        self.assertAlmostEqual(after.open_target.iloc[0], .9)
        self.assertAlmostEqual(after.open_target.iloc[1], .6)
        self.assertEqual(after.dynamic_traded.iloc[1], 0.)
        self.assertGreater(after.dynamic_traded.iloc[5], 0.)
        self.assertIn("60%", report(after, summarize(after), ["a"], 7.5))

    def test_annual_chain(self):
        idx = pd.to_datetime(["2024-12-31", "2025-01-02", "2025-01-03"])
        panel = pd.DataFrame({"benchmark": [1., .8, 1.2]}, index=idx)
        for s in ("dynamic", "fixed", "hold"):
            panel[s + "_nav"] = [.9, .81, 1.08]
            panel[s + "_exposure"] = .5
        stats = summarize(panel).set_index(["strategy", "period"])
        self.assertAlmostEqual(stats.at[("hold", "2025"), "drawdown"], -.1)
        self.assertAlmostEqual(stats.at[("hold", "all"), "drawdown"], -.19)
        self.assertAlmostEqual(stats.at[("hold", "2025"), "total_return"], .2)


if __name__ == "__main__":
    unittest.main()
