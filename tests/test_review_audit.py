import json
import unittest
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import patch

from src.services.review_audit import CST, INDICES, build, compare, inventory, window, trend_check


class AuditTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 27, 1, tzinfo=CST)
        self.sessions = [(self.now.date()-timedelta(days=i)).isoformat() for i in range(68, 0, -1)]
        self.day = self.sessions[-2]
        self.prices = {code: ("sample", {day: 100+i for i, day in enumerate(self.sessions)}) for code in INDICES}

    def test_no_future_closes(self):
        payload = build(self.day, self.sessions, self.prices, self.now)
        self.assertEqual(payload["indices"][0]["ma20"], 156.5)
        self.assertEqual(payload["indices"][0]["ma60"], 136.5)
        for _, bars in self.prices.values():
            bars[self.sessions[-1]] = 1
        self.assertEqual(payload, build(self.day, self.sessions, self.prices, self.now))
        self.assertTrue(compare(payload, payload))
        self.assertFalse(compare({"indices": []}, payload))

    def test_missing_session_not_substituted(self):
        del self.prices["sh000001"][1][self.sessions[-4]]
        with self.assertRaises(KeyError):
            build(self.day, self.sessions, self.prices, self.now)

    def test_trade_date_not_creation_date(self):
        def record(i, day):
            return SimpleNamespace(id=i, created_at=self.now, news_content="review", context_snapshot=json.dumps({
                "market_review_region": "cn", "market_review_payload": {"date": day}}))
        rows = [record(1, self.day), record(2, self.day), record(3, "2026-12-27")]
        groups, bad = inventory(rows, [self.day], self.day, "2026-12-27")
        self.assertEqual(len(groups[self.day]), 2)
        self.assertEqual(bad, [3])

    def test_closed_session_window(self):
        for hour, expected in [(14, "2026-12-24"), (16, "2026-12-25")]:
            _, days = window(self.now.replace(day=25, hour=hour))
            self.assertEqual(days[-1], expected)
        self.assertEqual(len(window(self.now)[1]), 10)
        with patch("src.core.trading_calendar.get_trading_dates", return_value=None):
            with self.assertRaises(RuntimeError):
                window(self.now)

    def test_trend_uses_five_sessions_before_outcome(self):
        for _, bars in self.prices.values():
            bars[self.day] = 10
        stats = trend_check([self.day], self.sessions, self.prices)
        self.assertEqual(stats["scored"], 4)
        self.assertEqual(stats["hits"], 0)
        self.assertEqual(stats["baseline"], 0)

    def test_gate_keeps_warnings_separate_from_failures(self):
        from scripts.audit_investment import evaluate

        row = dict(verified=True, readable=True, count=1)
        result = dict(rows=[row], services={"desk": True}, tests={"web": True}, invalid_ids=[])
        self.assertEqual(evaluate(result), "passed")
        row["count"] = 2
        self.assertEqual(evaluate(result), "review")
        row["verified"] = False
        self.assertEqual(evaluate(result), "failed")
