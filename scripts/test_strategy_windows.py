"""Offline regression tests for stock isolation and observation windows."""
import unittest

import pandas as pd
from unittest.mock import Mock

from test_strategies import build_golden_cross, build_flat
from src.strategies import render_markdown
from src.strategies.evaluation import SignalRecord, long_events, score_records
from src.strategies.runner import StrategyRunner
from src.strategies.local_daily import attach_annual


class WindowTests(unittest.TestCase):
    def test_isolation(self):
        frames = {"a": build_golden_cross(), "b": build_flat()}
        fetcher = Mock()
        fetcher.get_daily_data.side_effect = lambda code, **kw: frames.get(code)
        runner = StrategyRunner(fetcher)
        runner._load_capital = Mock(return_value={})
        day = "2025-03-13"
        result = runner.run(["a", "b", "a", "missing"],
                            ["ma_golden_cross", "margin_balance", "volatility_regime"], day)
        runner._load_capital.assert_called_once_with(day)
        self.assertEqual(len(result.market.skipped), 1)
        self.assertEqual(fetcher.get_daily_data.call_count, 3)
        for call in fetcher.get_daily_data.call_args_list:
            self.assertEqual(call.kwargs["end_date"], day)
        self.assertEqual(result.aggregate, {})
        self.assertEqual(result.by_code["missing"].signals, [])
        self.assertFalse(result.by_code["missing"].data_status[0].ok)
        self.assertGreater(result.by_code["a"].aggregate["score"], result.by_code["b"].aggregate["score"])
        self.assertEqual(len(result.by_code["b"].aggregate["contributors"]), 1)
        self.assertEqual(len(result.to_dict()["by_code"]), 3)
        self.assertEqual(render_markdown(result).count("市场资金"), 1)
        earlier = runner.run(["a"], ["ma_golden_cross"], "2025-03-11")
        self.assertEqual(earlier.signals[0].inputs["close"], 100)
        self.assertEqual(len(earlier.data_status), 1)

    def test_cost_and_overlap(self):
        bars = build_flat()
        bars.loc[1, "open"] = 80
        bars.loc[2, "close"] = 90
        records = [SignalRecord(str(d.date()), "a", "trend", 1, 1) for d in bars.date[:2]]
        rows = long_events(records, {"a": bars}, 2, 10, build_flat())[("trend", "deterministic")]
        self.assertEqual(len(rows), 1)
        net, drawdown, excess = rows[0]
        self.assertAlmostEqual(net, 90 / 80 * .999 - 1)
        self.assertAlmostEqual(excess, net)
        self.assertAlmostEqual(drawdown, 90 / 100 * .999 - 1)
        self.assertFalse(long_events(records, {"a": bars}, 2, 10, build_flat().drop(index=1)))

    def test_suspension(self):
        bars = build_flat()
        bars.loc[3, "close"] = 120
        rec = SignalRecord("2025-01-01", "a", "trend", 1, 1)
        self.assertFalse(long_events([rec], {"a": bars.drop(index=1)}, 2, 0, bars))
        result = long_events([rec], {"a": bars.drop(index=2)}, 2, 0, bars)
        self.assertAlmostEqual(result[("trend", "deterministic")][0][0], .2)

    def test_publication_and_revisions(self):
        bars = {"a": pd.DataFrame({"date": pd.date_range("2025-04-01", periods=5)})}
        annual = pd.DataFrame({
            "code": ["a"] * 4,
            "report_date": ["2023-12-31", "2024-12-31", "2023-12-31", "2024-12-31"],
            "announce_date": ["2025-04-01", "2025-04-02", "2025-04-03", "2025-04-04"],
            "roeAvg": [.1, .2, .3, .4], "netProfit": [1, 2, 3, 4],
        })
        result = attach_annual(bars, annual)["a"]
        self.assertTrue(pd.isna(result.roeAvg.iloc[0]))
        self.assertEqual(result.roeAvg.iloc[1:].tolist(), [.1, .2, .2, .4])
        with self.assertRaises(ValueError):
            attach_annual(bars, pd.concat([annual, annual]))

    def test_windows(self):
        data = build_flat()
        data.loc[1, "close"] = 110
        data.loc[2, "close"] = float("nan")
        data.loc[3, "date"] = data.loc[1, "date"]
        data.loc[3, "close"] = 115
        rec = SignalRecord("2025-01-01", "a", "trend", 1, 1)
        self.assertAlmostEqual(score_records([rec], data, 1)[0].forward_return, .15)
        for h in [2, 60, 250]:
            self.assertFalse(score_records([rec], data, h)[0].resolved)
        with self.assertRaises(ValueError):
            score_records([rec], data, 0)
        rec.as_of = "2025-01-04"
        self.assertFalse(score_records([rec], data, 1)[0].resolved)


if __name__ == "__main__":
    unittest.main()
