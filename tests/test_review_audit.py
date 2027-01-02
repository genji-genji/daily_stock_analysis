import json
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from src.services.review_audit import (
    CST, INDICES, _historical_check, build, compare, inventory, replay_index, trend_check, window,
)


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

    def test_equal_decimal_averages_neither_score_nor_count_as_above(self):
        for (_, bars), flat in zip(self.prices.values(), [7.46, 9.13, 9.14, 9.12]):
            bars.update(dict.fromkeys(self.sessions, flat))
            bars[self.sessions[-1]] += 1
        payload = build(self.day, self.sessions, self.prices, self.now)
        self.assertIn("四个指数当日涨跌幅相同", payload["markdown_report"])
        self.assertIn("0 个收于各自 20 日均线上方", payload["markdown_report"])
        result = trend_check(self.sessions[-1:], self.sessions, self.prices)
        self.assertEqual((result["mixed"], result["scored"]), (4, 0))

    def test_one_tick_counts_even_if_the_displayed_averages_round_to_the_same_value(self):
        for _, bars in self.prices.values():
            bars.update(dict.fromkeys(self.sessions, 9.13))
            bars[self.sessions[-6]] = 9.14
        result = trend_check(self.sessions[-1:], self.sessions, self.prices)
        self.assertEqual((result["scored"], result["mixed"], result["hits"]), (4, 0, 0))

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
        self.assertEqual(bad, [dict(id=3, date="2026-12-27", reason="outside", match=None)])

    def test_prefer_latest_same_session_original_over_later_publications(self):
        rows = []
        for rid, stamp in [(10, "2026-12-27T00:02"), (8, self.day + "T17:00"),
                           (6, self.day + "T10:00+00:00"), (4, self.day + "T20:30")]:
            record = self.record(self.day, stamp, [])
            record.id = rid
            if rid == 4:
                record.query_id = "cn_close_replay_" + self.day
            rows.append(record)
        grouped, issues = inventory(rows, [self.day], self.day, "2026-12-27")
        self.assertFalse(issues)
        self.assertEqual([item[0] for item in grouped[self.day]], [6, 8, 10, 4])
        self.assertTrue(grouped[self.day][-1][1]["backfilled"])

    def record(self, day, moment, indices):
        payload = dict(date=day, generated_at=moment, indices=indices)
        return SimpleNamespace(id=9, created_at=self.now, news_content="review", context_snapshot=json.dumps({
            "market_review_region": "cn", "market_review_payload": payload}))

    def test_non_session_match_only_explains_prices_and_never_moves_a_report(self):
        ref = build(self.day, self.sessions, self.prices, self.now)
        outside = self.record("2026-12-27", self.now.isoformat(), ref["indices"])
        rows, issues = inventory([outside], [self.day], self.day, "2026-12-27", {self.day: ref})
        self.assertFalse(rows)
        self.assertEqual(issues, [dict(id=9, date="2026-12-27", reason="outside", match=self.day)])
        prior = self.sessions[-3]
        _, issues = inventory([outside], [prior, self.day], prior, "2026-12-27", {prior: ref, self.day: ref})
        self.assertIsNone(issues[0]["match"])

    def test_early_report_does_not_block_close_backfill_or_match_future_prices(self):
        ref = build(self.day, self.sessions, self.prices, self.now)
        prior = self.sessions[-3]
        early = self.record(self.day, self.day + "T06:59:59+00:00", ref["indices"])
        rows, issues = inventory([early], [self.day], self.day, self.day, {self.day: ref})
        self.assertFalse(rows)
        self.assertEqual(issues[0]["reason"], "early")
        self.assertIsNone(issues[0]["match"])
        before = self.record(self.day, prior + "T14:59:00", ref["indices"])
        _, issues = inventory([before], [prior, self.day], prior, self.day, {prior: ref})
        self.assertIsNone(issues[0]["match"])
        closed = self.record(self.day, self.day + "T07:00:00+00:00", ref["indices"])
        rows, issues = inventory([closed], [self.day], self.day, self.day, {self.day: ref})
        self.assertFalse(issues)
        self.assertEqual(rows[self.day][0][2], self.day + "T15:00:00+08:00")

    def test_same_code_twice_cannot_verify_a_close(self):
        ref = build(self.day, self.sessions, self.prices, self.now)
        self.assertFalse(compare({"indices": ref["indices"] + ref["indices"][:1]}, ref))
        self.assertFalse(compare(ref, {"indices": []}))

    def test_multi_market_history_uses_the_cn_section_date_only(self):
        row = self.record(self.day, self.now.isoformat(), [])
        row.context_snapshot = json.dumps({
            "market_review_region": "cn,us",
            "market_review_payload": {"date": "2026-12-27", "markets": {
                "us": {"date": "2026-12-26"}, "cn": {"date": self.day, "region": "cn"},
            }},
        })
        groups, issues = inventory([row], [self.day], self.day, "2026-12-27")
        self.assertFalse(issues)
        self.assertEqual(list(groups), [self.day])

    def test_all_versions_must_be_readable(self):
        from scripts.audit_investment import probe

        def get(url, **kwargs):
            response = MagicMock(status_code=200, text='id="root"')
            body = "missing" if "/history/1/" in url else self.day + " detail" * 20
            response.json.return_value = dict(content=body, runs=[], accounts=[], drawdown={})
            return response

        row = dict(date=self.day, id=2, versions=[dict(id=2), dict(id=1)])
        with patch("scripts.audit_investment.requests.Session") as client:
            client.return_value.__enter__.return_value.get.side_effect = get
            self.assertTrue(all(probe(dict(rows=[row])).values()))
        self.assertFalse(row["readable"])
        self.assertTrue(row["versions"][0]["readable"])
        self.assertFalse(row["versions"][1]["readable"])

    def test_preview_distinguishes_build_drift_from_rendering_failure(self):
        from scripts.audit_investment import evaluate, preview_build

        read = MagicMock()
        with patch("scripts.audit_investment._calculate_source_fingerprint", return_value="expected"):
            for data, outcome in [
                ({"sourceFingerprint": "expected"}, "current"),
                ({"sourceFingerprint": "older"}, "different"),
                ({"sourceFingerprint": None}, "unknown"), ([], "unknown"),
            ]:
                read.return_value.json.return_value = data
                self.assertEqual(preview_build(read), outcome)
        read.side_effect = ValueError("unavailable")
        self.assertEqual(preview_build(read), "unknown")
        result = dict(rows=[], services={"desk": True}, tests={"web": True}, invalid_ids=[])
        for build, browser, expected in [
            ("current", "passed", "passed"), ("different", "passed", "review"),
            ("unknown", "passed", "review"), ("current", "unavailable", "review"),
            ("current", "unconfigured", "review"), ("current", "skipped", "review"),
            ("different", "snapshotFailed", "failed"), ("current", "failed", "failed"),
        ]:
            result["preview"] = dict(build=build, browser=browser)
            self.assertEqual(evaluate(result), expected)

    def test_browser_check_only_accepts_allowed_statuses(self):
        from subprocess import TimeoutExpired
        from scripts.audit_investment import preview_browser

        with patch("scripts.audit_investment.subprocess.run") as runner:
            runner.return_value = SimpleNamespace(returncode=0, stdout=b"passed\n")
            self.assertEqual(preview_browser(), "passed")
            runner.return_value.stdout = b"passed\nprivate detail"
            self.assertEqual(preview_browser(), "failed")
            runner.return_value = SimpleNamespace(returncode=1, stdout=b"passed")
            self.assertEqual(preview_browser(), "failed")
            runner.side_effect = TimeoutExpired("node", 45)
            self.assertEqual(preview_browser(), "failed")
            runner.side_effect = FileNotFoundError()
            self.assertEqual(preview_browser(), "unavailable")

    def test_invalid_service_payload_does_not_abort_review_or_expose_data(self):
        from scripts.audit_investment import probe

        def get(url, **kwargs):
            response = MagicMock(status_code=200, text='id="root"')
            if "/screening/" in url:
                response.json.return_value = None
            elif "/history/" in url:
                response.json.return_value = {"content": self.day + " detail" * 20}
            else:
                response.json.return_value = {"drawdown": None, "accounts": "private detail"}
            return response

        report = {"rows": [dict(date=self.day, versions=[dict(id=2)])]}
        with patch("scripts.audit_investment.requests.Session") as session, \
                patch("scripts.audit_investment.preview_browser", return_value="snapshotFailed") as check:
            session.return_value.__enter__.return_value.get.side_effect = get
            services = probe(report, browser=True)
            check.assert_called_once_with()
        self.assertEqual(services, dict(desk=True, screening=False, holdings=False, risk=False))
        self.assertTrue(report["rows"][0]["readable"])
        self.assertEqual(report["preview"], dict(build="unknown", browser="snapshotFailed"))
        self.assertNotIn("private detail", json.dumps(report))

    def test_check_intervals_use_distinct_shanghai_times_including_failed_runs(self):
        from scripts.audit_investment import audit_intervals

        rows = [
            {"checked_at": "2025-12-19T15:59:59Z"},  # Before Shanghai midnight, outside the 14 days.
            {"checked_at": "2025-12-20T03:00:00+08:00", "status": "failed"},
            {"checked_at": "2025-12-19T16:00:00Z"},
            {"checked_at": "2025-12-19T19:00:00Z"},  # Same instant as the failed run.
            {"checked_at": "2026-01-01T21:00:00+08:00", "log": "private detail"},
        ]
        with TemporaryDirectory() as folder:
            path = Path(folder) / "checks.jsonl"
            path.write_text("\n".join(json.dumps(r) for r in rows), encoding="utf-8")
            summary = audit_intervals(path, "2026-01-02T00:00:01+08:00")
        # Exactly three hours does not count. Three hours and one second does.
        self.assertEqual(summary, dict(records=4, gaps=2, incomplete=False, longest=dict(
            start="2025-12-20T03:00:00+08:00", end="2026-01-01T21:00:00+08:00", seconds=306 * 3600)))

    def test_interval_summary_excludes_invalid_and_future_entries_without_leaking_them(self):
        from scripts.audit_investment import audit_intervals

        with TemporaryDirectory() as folder:
            path = Path(folder) / "checks.jsonl"
            now = "2026-01-02T12:00:00+08:00"
            self.assertEqual(audit_intervals(path, now), dict(records=1, gaps=0, incomplete=False))
            path.write_bytes(b'{"checked_at":"2026-01-02T08:00:00Z"}\n{"checked_at":"2026-01-02"}\n'
                             b'null\n{}\nprivate detail\xff\n{"checked_at":"2026-01-02T01:00:00Z"}\n')
            self.assertEqual(audit_intervals(path, now), dict(records=2, gaps=0, incomplete=True))
            self.assertEqual(audit_intervals(path.parent, now), dict(records=1, gaps=0, incomplete=True))

    def test_interrupted_log_does_not_swallow_the_next_check(self):
        from scripts.audit_investment import save_audit

        with TemporaryDirectory() as folder:
            latest = Path(folder) / "checks.json"
            log = latest.with_suffix(".jsonl")
            initial = b'{"checked_at":"2025-06-01T03:00:00Z"}\n{"partial":'
            log.write_bytes(initial)
            result = dict(checked_at="2025-06-01T16:00:00+08:00")
            save_audit(latest, result)
            self.assertTrue(log.read_bytes().startswith(initial + b"\n"))
            saved = json.loads(log.read_bytes().splitlines()[-1])
            self.assertEqual(saved, json.loads(latest.read_text(encoding="utf-8")))
            self.assertTrue(saved["intervals"]["incomplete"])
            self.assertEqual(saved["intervals"]["records"], 2)
            self.assertEqual(saved["intervals"]["longest"]["seconds"], 5 * 3600)

    def test_interrupted_audit_is_not_an_empty_pass_and_still_runs_other_checks(self):
        from scripts.audit_investment import audit_once

        with patch("scripts.audit_investment.run", side_effect=RuntimeError("private detail")), \
                patch("scripts.audit_investment.probe", return_value={"desk": True}), \
                patch("sys.stderr"), \
                patch("scripts.audit_investment.regression", return_value={"web": True}):
            result = audit_once(self.now, True, True)
        self.assertEqual(result["status"], "failed")
        self.assertTrue(result["interrupted"])
        self.assertTrue(result["tests"]["web"])
        self.assertNotIn("private detail", json.dumps(result))

    def test_year_boundary_uses_only_completed_sessions_without_fetching_prices(self):
        opening = datetime(2027, 1, 4, 14, 59, tzinfo=CST)
        expected = [f"2026-12-{day}" for day in (22, 23, 24, 25, 28, 29, 30, 31)]
        self.assertEqual(window(opening)[1], expected)
        self.assertEqual(window(opening.replace(hour=15, minute=0))[1], expected + ["2027-01-04"])
        self.assertEqual(window(datetime(2027, 2, 14, 16, tzinfo=CST))[1],
                         ["2027-02-01", "2027-02-02", "2027-02-03", "2027-02-04"])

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


class ReviewContextTests(unittest.TestCase):
    def setUp(self):
        from src.services.daily_market_context import DailyMarketContextService

        self.day = datetime(2025, 6, 6).date()
        self.db = MagicMock()
        self.service = DailyMarketContextService(
            db_manager=self.db, today_fn=lambda: self.day + timedelta(days=2),
        )
        self.options = dict(region="cn", config=SimpleNamespace(report_language="zh"),
                            notifier=None, target_date=self.day)

    def record(self, rid, **metadata):
        payload = dict(date=self.day.isoformat(), markdown_report="Fixture " + str(rid), **metadata)
        return SimpleNamespace(
            id=rid, query_id="fixture", report_type="market_review",
            created_at=datetime(2025, 6, 6, 19), news_content="Fixture",
            context_snapshot=json.dumps(dict(market_review_region="cn", market_review_payload=payload)),
        )

    def test_backfill_never_becomes_live_context_even_for_matching_query(self):
        replay = self.record(5, backfilled=True)
        fallback = self.record(4)
        fallback.query_id = "cn_close_replay_" + self.day.isoformat()
        fallback.context_snapshot = json.dumps(dict(market_review_region="cn"))
        nested = self.record(3, markets={"cn": {"backfilled": True, "markdown_report": "Replay"}})
        for record in (replay, fallback, nested):
            self.db.get_analysis_history.return_value = [record]
            result = self.service.get_context(**self.options, current_query_id=record.query_id,
                                              require_query_id_match=True, allow_generate=False)
            self.assertIsNone(result)

    def test_history_skips_later_version_and_uses_shanghai_date(self):
        self.db.get_analysis_history.return_value = [
            self.record(5, backfilled=True), self.record(4, generated_at="bad"),
            self.record(3, generated_at="2025-06-06T16:00:00+00:00"),
            self.record(2, generated_at="2025-06-06T15:59:59+00:00"),
        ]
        context = self.service.get_context(**self.options, allow_generate=False)
        self.assertEqual(context.history_id, 2)
        self.assertEqual(context.full_report, "Fixture 2")

    def test_no_live_generation_to_replace_a_missing_historical_report(self):
        self.db.get_analysis_history.return_value = [self.record(1, backfilled=True)]
        with patch.object(self.service, "_run_market_review_context") as generate:
            for refresh in (False, True):
                self.assertIsNone(self.service.get_context(**self.options, force_refresh=refresh))
            self.options["target_date"] = self.day + timedelta(days=3)
            self.assertIsNone(self.service.get_context(**self.options))
            generate.assert_not_called()

    def test_explicit_session_needs_a_confirmed_exchange_day_even_on_cache_hit(self):
        self.db.get_analysis_history.return_value = [self.record(1)]
        self.assertIsNotNone(self.service.get_context(**self.options))
        with patch("src.core.trading_calendar.get_trading_dates", return_value=None):
            self.assertIsNone(self.service.get_context(**self.options))
        self.options["target_date"] = self.day + timedelta(days=2)
        with patch.object(self.service, "_run_market_review_context") as generate:
            self.assertIsNone(self.service.get_context(**self.options))
            generate.assert_not_called()


class IndexReplayTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 6, 30, 17, tzinfo=CST)
        self.today = self.now.date().isoformat()
        dates = [(self.now.date() - timedelta(days=i)).isoformat() for i in range(600, 0, -1)]
        self.series = dict(code="000300", source="fixture", kind="index", dates=dates,
                           prices=list(range(1000, 1600)))
        self.sessions = dates[-90:] + [self.today]
        self.recent = self.sessions[-10:]
        self.prices = {"sh000300": ("fixture", dict(zip(dates, self.series["prices"])))}

    def replay(self):
        return replay_index(self.series, self.sessions, self.recent, self.prices, self.today)

    def test_rolling_windows_years_and_staggered_offsets_account_for_each_start_once(self):
        r = self.replay()
        self.assertEqual(r["checked"], 9)
        self.assertEqual(r["first"], self.series["dates"][59])
        self.assertEqual(r["last"], self.series["dates"][-6])
        self.assertEqual(r["through"], self.series["dates"][-1])
        self.assertEqual([p["scored"] for p in r["phases"]], [108, 107, 107, 107, 107])
        for field in ("bullish", "bull_hits", "hits", "scored", "baseline"):
            self.assertEqual(r["total"][field], 536)
            self.assertEqual(sum(y[field] for y in r["years"]), 536)
        self.assertEqual(r["years"][0]["scored"], sum(
            d.startswith(r["years"][0]["year"]) for d in self.series["dates"][59:-5]
        ))

    def test_decimal_ties_do_not_create_directions_in_the_long_replay(self):
        # The final completed signal has equal MA20 and MA60 of 8.61.
        self.series["prices"] = [8.61] * 593 + [8.60, 8.62] + [8.61] * 5
        self.prices["sh000300"][1].update(zip(self.series["dates"], self.series["prices"]))
        total = self.replay()["total"]
        # Only the dip at index 593 has strict ordering.
        self.assertEqual((total["mixed"], total["flat"], total["scored"]), (535, 0, 1))

    def test_downtrend_flat_and_mixed_samples_use_the_same_denominator(self):
        bars = self.series["prices"]
        bars.reverse()
        self.prices["sh000300"][1].update(zip(self.series["dates"], bars))
        r = self.replay()["total"]
        self.assertEqual((r["bearish"], r["bear_hits"], r["baseline"]), (536, 536, 0))
        bars[:65] = [100] * 65
        r = self.replay()["total"]
        self.assertGreaterEqual(r["mixed"], 6)
        self.assertEqual(r["scored"] + r["mixed"] + r["flat"], 536)
        self.assertEqual(r["scored"], r["bullish"] + r["bearish"])
        self.assertEqual(r["hits"], r["bull_hits"] + r["bear_hits"])

    def test_last_outcome_cannot_change_its_signal_or_earlier_windows(self):
        before = self.replay()
        day = self.series["dates"][-1]
        for value, flat, hits in [(1594, 1, 535), (1, 0, 535)]:
            self.series["prices"][-1] = self.prices["sh000300"][1][day] = value
            after = self.replay()
            self.assertEqual(after["phases"][1:], before["phases"][1:])
            self.assertEqual(after["total"]["flat"], flat)
            self.assertEqual(after["total"]["hits"], hits)
            self.assertEqual(after["total"]["bearish"], 0)

    def test_rejects_wrong_symbol_calendar_or_nonpositive_price(self):
        for change in [
            dict(code="000001"), dict(kind="fund"), dict(dates=self.series["dates"][1:]),
            dict(dates=self.series["dates"][:-1] + [self.today]),
            dict(prices=[0] + self.series["prices"][1:]),
        ]:
            with self.assertRaises(ValueError):
                replay_index({**self.series, **change}, self.sessions, self.recent, self.prices, self.today)

    def test_price_disagreement_fails_audit_and_feed_outage_leaves_review_available(self):
        from scripts.audit_investment import evaluate

        self.series["prices"][-1] += 1
        result = self.replay()
        self.assertEqual(result, dict(status="mismatch", dates=self.recent[-2:-1]))
        audit = dict(rows=[], services={"desk": True}, tests={"web": True}, invalid_ids=[])
        self.assertEqual(evaluate(dict(audit, index_replay=result)), "failed")
        with patch("src.services.scenario_prices.load_series", side_effect=ValueError("private detail")):
            result = _historical_check(self.sessions, self.recent, self.prices, self.now)
        self.assertEqual(result, dict(status="unavailable"))
        self.assertEqual(evaluate(dict(audit, index_replay=result)), "review")
