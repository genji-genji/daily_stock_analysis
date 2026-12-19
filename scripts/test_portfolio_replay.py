"""Offline portfolio accounting checks."""
import sys
import unittest
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from src.strategies.evaluation import SignalRecord
from src.strategies.portfolio import simulate
from src.strategies.quality import factors, quality_panel


class PortfolioTests(unittest.TestCase):
    def setUp(self):
        bars = pd.DataFrame({"date": pd.date_range("2024-01-01", periods=5),
                             "open": [5, 10, 11, 12, 13], "close": [6, 9, 11, 12, 13]})
        self.frames = {"a": bars.copy(), "b": bars.copy(), "index": bars}
        self.records = [SignalRecord("2024-01-01", code, "test", direction, 1)
                        for code, direction in [("a", 1), ("b", 0)]]

    def replay(self, fee=0, roe=None, horizon=2):
        return simulate(self.frames, self.records, ["a", "b"], "index", "test",
                        "2024-01-01", "2024-01-05", horizon, fee, roe)

    def test_exit_next_open_after_suspension(self):
        bars = pd.DataFrame({"date": pd.date_range("2023-12-10", "2024-01-05"),
                             "open": 100., "close": 100., "high": 101., "low": 99.})
        bars.loc[24, ["low", "close"]] = [89., 90.]
        bars.loc[26, ["open", "low"]] = [80., 79.]
        frames = {"a": bars.drop(index=25), "index": bars}
        for rule in ("ma20", "atr3"):
            curve = simulate(frames, self.records, ["a"], "index", "test",
                             "2024-01-01", "2024-01-05", 10, 0, exit_rule=rule)
            self.assertEqual(curve.early_exits.tolist(), [0, 0, 0, 0, 1])
            self.assertAlmostEqual(curve.nav.iloc[-1], .8)
            self.assertAlmostEqual(curve.nav.iloc[-2], .9)

    def test_point_in_time_quality(self):
        bars = self.frames["a"].assign(peTTM=[10, 20, 15, 15, -1])
        annual = pd.DataFrame([dict(code="a", report_date="2023-12-31",
                                    announce_date="2024-01-02", netProfit=5, roeAvg=.2)])
        cash = annual.assign(CFOToNP=1.)
        panel = quality_panel({"a": bars}, annual, cash, ["a"])["a"]
        self.assertEqual(panel.cash.tolist(), [False, False, True, True, True])
        self.assertFalse(panel.value.any())
        short = factors(panel.reset_index().assign(peTTM=bars.peTTM), 3, 2)
        self.assertAlmostEqual(short.pe_percentile.iloc[2], .5)
        self.assertAlmostEqual(short.pe_percentile.iloc[3], .5)
        self.assertFalse(short.value.iloc[-1])
        with self.assertRaises(ValueError):
            quality_panel({"a": bars}, annual, cash.assign(announce_date="2024-01-03"), ["a"])

    def test_eligibility_on_signal_day(self):
        screen = {"a": {pd.Timestamp("2024-01-02"): True}, "b": {}}
        curve = simulate(self.frames, self.records, ["a", "b"], "index", "test",
                         "2024-01-01", "2024-01-05", 2, 0, eligible=screen)
        self.assertEqual(curve.entries.sum(), 0)

    def test_cash_and_costs(self):
        curve = self.replay(20)
        self.assertAlmostEqual(curve.nav.iloc[-1], .5 + .5 * 11 / 10 * .999 / 1.001)
        self.assertAlmostEqual(curve.drawdown.min(), .5 + .45 / 1.001 - 1)
        self.assertEqual(curve.entries.sum(), 1)
        self.assertEqual(curve.exits.sum(), 1)

    def test_unfilled_entry_and_delayed_exit(self):
        self.frames["a"] = self.frames["index"].drop(index=1)
        self.assertEqual(self.replay().entries.sum(), 0)
        self.frames["a"] = self.frames["index"].drop(index=2)
        curve = self.replay()
        self.assertAlmostEqual(curve.nav.iloc[2], .95)
        self.assertAlmostEqual(curve.nav.iloc[-1], 1.1)

    def test_publication_and_open_position(self):
        self.assertEqual(self.replay(roe=.25).entries.sum(), 0)
        self.records[0].detail["annual"] = {"roeAvg": .3, "announce_date": "2024-01-01"}
        self.assertEqual(self.replay(roe=.25).entries.sum(), 0)
        self.records[0].detail["annual"]["announce_date"] = "2023-12-31"
        curve = self.replay(roe=.25, horizon=10)
        self.assertEqual(curve.exits.sum(), 0)
        self.assertAlmostEqual(curve.nav.iloc[-1], 1.15)


if __name__ == "__main__":
    unittest.main()
