import unittest
from unittest.mock import patch

from fastapi import HTTPException

from api.v1.endpoints.stocks import scenario_prices
from src.services.scenario_prices import align, fund_rows, market_rows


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
