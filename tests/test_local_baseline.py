import json
import unittest
from types import SimpleNamespace
from unittest.mock import Mock

from starlette.requests import Request

from api.v1.endpoints.portfolio import local_baseline


class LocalBaselineTest(unittest.TestCase):
    def setUp(self):
        self.path = Mock()
        self.path.read_text.return_value = json.dumps({
            "cash": 400, "unrelated": "private", "monthly_take_home": 500,
            "positions": [{"type": "fund", "name": "sample", "holding_return_pct": -2.35, "extra": "private"}],
        })
        self.scope = {
            "type": "http", "method": "GET", "scheme": "http", "query_string": b"",
            "server": ("127.0.0.1", 8001), "client": ("127.0.0.1", 1234),
            "app": SimpleNamespace(state=SimpleNamespace(local_baseline_path=self.path)),
            "headers": [(b"host", b"127.0.0.1:8001"), (b"sec-fetch-site", b"same-origin"),
                        (b"x-desk-view", b"baseline")],
        }

    def test_disabled_by_default(self):
        del self.scope["app"].state.local_baseline_path
        self.assertEqual(local_baseline(Request(self.scope)).status_code, 204)
        self.path.read_text.assert_not_called()

    def test_private_no_store_projection(self):
        response = local_baseline(Request(self.scope))
        self.assertEqual(response.status_code, 200)
        self.assertIn("no-store", response.headers["cache-control"])
        self.assertEqual(json.loads(response.body), {
            "cash": 400, "positions": [{"type": "fund", "name": "sample", "holding_return_pct": -2.35}],
        })

    def test_rejects_foreign_or_untrusted_requests_before_read(self):
        headers = self.scope["headers"]
        for change in [
            dict(client=("192.0.2.1", 7000)), dict(server=("0.0.0.0", 8001)),
            dict(headers=headers[:-1]), dict(headers=headers[1:]),
            dict(headers=headers + [(b"origin", b"http://127.0.0.1:9000")]),
            dict(headers=[headers[0], (b"sec-fetch-site", b"cross-site"), headers[2]]),
            dict(query_string=b"path=anything"),
        ]:
            self.assertEqual(local_baseline(Request({**self.scope, **change})).status_code, 403)
        self.path.read_text.assert_not_called()

    def test_missing_snapshot_does_not_expose_file_details(self):
        self.path.read_text.side_effect = FileNotFoundError("private path")
        response = local_baseline(Request(self.scope))
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.body, b"")
