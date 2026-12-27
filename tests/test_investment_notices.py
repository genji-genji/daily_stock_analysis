import unittest
from datetime import date

from src.services.investment_notices import parse_notices


class NoticeTest(unittest.TestCase):
    def parse(self, rows, total=None):
        payload = {"success": 1, "data": {"list": rows, "total_hits": len(rows) if total is None else total}}
        return parse_notices(payload, "000001", date(2026, 1, 1))

    def test_validates_identity_date_and_link(self):
        row = {"codes": [{"stock_code": "000001"}], "notice_date": "2026-01-01 00:00:00",
               "title": "解除质押", "art_code": "AN2026010100001"}
        result = self.parse([row, row, dict(row, notice_date="2026-01-02"),
                             dict(row, codes=[]), dict(row, art_code="../unsafe")], 50)
        self.assertTrue(result["partial"] and result["more"])
        self.assertEqual(len(result["items"]), 1)
        self.assertEqual(result["items"][0]["keywords"], ["质押"])
        self.assertTrue(result["items"][0]["url"].endswith("/000001/AN2026010100001.html"))

    def test_empty_is_distinct_from_invalid(self):
        self.assertEqual(self.parse([])["items"], [])
        with self.assertRaises(ValueError):
            self.parse([], 3)
        with self.assertRaises(ValueError):
            self.parse([{}])

    def test_capital_changes_and_dividends_are_reviewable_even_when_they_are_not_warnings(self):
        for title in ("向特定对象发行股票", "定向增发", "年度权益分派", "中期分红派息"):
            result = self.parse([dict(codes=[dict(stock_code="000001")], notice_date="2025-12-30",
                                      title=title, art_code="AN2025123000001")])
            self.assertEqual(len(result["items"][0]["keywords"]), 1)
