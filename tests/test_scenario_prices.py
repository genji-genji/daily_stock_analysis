import unittest
from math import inf, nan
from datetime import date, datetime
from unittest.mock import patch

from fastapi import HTTPException

from api.v1.endpoints.stocks import scenario_prices
from src.core.trading_calendar import get_trading_dates
from src.services.scenario_prices import CST, after_close_nav, align, fund_rows, load_series, market_rows


class ScenarioPricesTest(unittest.TestCase):
    def test_fund_cst_and_distributions(self):
        raw = (
            'var fS_code = "000011";var fS_name="demo";'
            'var Data_netWorthTrend=[{"x":1704038400000,"y":1.2,"unitMoney":"dividend"}];'
        )
        name, rows = fund_rows(raw, "000011")
        self.assertEqual(name, "demo")
        self.assertEqual(rows, [("2024-01-01", 1.2, True)])
        with self.assertRaises(ValueError):
            align(rows, ["2024-01-01"])
        with self.assertRaises(ValueError):
            fund_rows(raw, "000012")

    def test_nav_window_stays_on_previous_session_across_new_year(self):
        dates = get_trading_dates("cn", date(2024, 1, 1), date(2026, 12, 31))
        rows = [(d.date().isoformat(), 1.0, False) for d in dates[-600:]]
        rows.extend([("2027-01-04", 1.1, False), ("2027-01-05", 1.2, False)])
        with patch("src.services.scenario_prices.requests.get"), \
                patch("src.services.scenario_prices.fund_rows", return_value=("sample", rows)), \
                patch("src.services.scenario_prices.datetime") as clock:
            for day, last, value in [(2, "2026-12-31", 1.0), (4, "2026-12-31", 1.0), (5, "2027-01-04", 1.1)]:
                clock.now.return_value = datetime(2027, 1, day, 17, tzinfo=CST)
                result = load_series("000011", "fund")
                self.assertEqual(len(result["dates"]), 600)
                self.assertEqual(result["dates"][-1], last)
                self.assertEqual(result["prices"][-1], value)
                if day == 2:
                    self.assertIsNone(result["nav_check"])
                else:
                    self.assertEqual(result["nav_check"]["value"], 1.1 if day == 4 else 1.2)

    def test_same_day_observation_needs_a_closed_session_and_never_uses_tomorrow(self):
        today = "2025-01-06"
        now = datetime(2025, 1, 6, 15, tzinfo=CST)
        rows = [("2025-01-03", 2.3, False), ("2025-01-07", 2.9, False)]
        self.assertEqual(after_close_nav(rows, now), {
            "date": today, "checked": "2025-01-06T15:00:00+08:00", "status": "missing",
        })
        rows.append((today, 2.4, False))
        self.assertIsNone(after_close_nav(rows, now.replace(hour=14, minute=59)))
        self.assertIsNone(after_close_nav(rows, now.replace(day=5)))
        with patch("src.services.scenario_prices.get_trading_dates", return_value=None):
            self.assertIsNone(after_close_nav(rows, now))
        self.assertEqual(after_close_nav(rows, now)["value"], 2.4)

    def test_bad_or_distributed_nav_is_not_an_ordinary_daily_change(self):
        now = datetime(2025, 1, 6, 18, tzinfo=CST)
        day = now.date().isoformat()
        for value in [0, -1, inf, nan, None, "1.2", True]:
            check = after_close_nav([(day, value, False)], now)
            self.assertEqual(check["status"], "invalid")
            self.assertNotIn("value", check)
        self.assertEqual(after_close_nav([(day, 1.0, False)] * 2, now)["status"], "invalid")
        distribution = after_close_nav([(day, 1.0, True)], now)
        self.assertEqual(distribution["status"], "distribution")
        self.assertNotIn("value", distribution)

    def test_requires_exact_sessions_finite_positive_and_unique(self):
        days = ["2025-01-06", "2025-01-07"]
        rows = [(days[1], "12", False), (days[0], 13, False)]
        self.assertEqual(align(rows, days), [13, 12])
        for bad in [rows[:1], rows * 2, *[
            [rows[0], (days[0], x, False)] for x in ("inf", "nan", -1, 0)
        ]]:
            with self.assertRaises(ValueError):
                align(bad, days)

    def test_stock_requires_adjusted_data_and_matching_identity(self):
        symbol = "sh600001"
        item = {"qt": {symbol: ["1", "demo", "600001"]}, "day": [["2025-01-06", 4, 5]]}
        data = {"data": {symbol: item}}
        with self.assertRaises(KeyError):
            market_rows(data, symbol, "stock")
        item["qfqday"] = [["2025-01-06", 2, 3]]
        self.assertEqual(market_rows(data, symbol, "stock")[1][0][1], 3)
        with self.assertRaises(ValueError):
            market_rows(data, symbol, "index")
        item["qt"][symbol][2] = "600002"
        with self.assertRaises(ValueError):
            market_rows(data, symbol, "stock")

    @patch("src.services.scenario_prices.load_series", side_effect=ValueError("unverified"))
    def test_rejects_unsupported_requests_and_fails_closed(self, read):
        for code, kind in [("../a", "fund"), ("600001", "index"), ("000011", "other")]:
            with self.assertRaises(HTTPException) as error:
                scenario_prices(code, kind)
            self.assertEqual(error.exception.status_code, 422)
        read.assert_not_called()
        with self.assertRaises(HTTPException) as error:
            scenario_prices("000011", "fund")
        self.assertEqual(error.exception.status_code, 503)
        read.assert_called_once_with("000011", "fund")
