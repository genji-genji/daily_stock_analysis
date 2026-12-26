"""Check recent A-share reviews and the local desk. Use --apply to fill verified gaps."""
import argparse
import json
import subprocess
import sys
from datetime import datetime
from pathlib import Path

import requests

from src.services.review_audit import CST, audit_path, run


def probe(report):
    checks = {}
    with requests.Session() as client:
        client.trust_env = False

        def read(path):
            response = client.get("http://127.0.0.1:18765"+path, timeout=12, allow_redirects=False)
            if response.status_code != 200:
                raise ValueError(response.status_code)
            return response

        for label, path, field in (
            ("desk", "/investment", None),
            ("screening", "/api/v1/screening/history?market=cn&limit=1", "runs"),
            ("holdings", "/api/v1/portfolio/snapshot?include_realtime=false", "accounts"),
            ("risk", "/api/v1/portfolio/risk?include_realtime=false", "drawdown"),
        ):
            try:
                response = read(path)
                checks[label] = field in response.json() if field else 'id="root"' in response.text
            except (requests.RequestException, ValueError):
                checks[label] = False
        for row in report["rows"]:
            try:
                content = read(f"/api/v1/history/{row['id']}/markdown").json()["content"] if row["id"] else ""
                row["readable"] = row["date"] in content and len(content) > 100
            except (requests.RequestException, ValueError, KeyError, TypeError):
                row["readable"] = False
    return checks


def regression():
    root = Path(__file__).resolve().parents[1]
    web = root / "apps/dsa-web"
    checks = {}
    for pattern in (
        "test_review_audit.py", "test_investment_notices.py", "test_stock_history_metadata.py",
        "test_scenario_prices.py",
    ):
        checks[pattern] = subprocess.run(
            [sys.executable, "-m", "unittest", "discover", "-s", "tests", "-p", pattern], cwd=root
        ).returncode == 0
    checks["web"] = subprocess.run([
        "node", "node_modules/vitest/vitest.mjs", "run", "src/utils/decisionReview.test.ts",
        "src/utils/portfolioScenarios.test.ts", "src/utils/riskReview.test.ts",
        "src/pages/__tests__/InvestmentPage.test.tsx", "src/components/layout/__tests__/SidebarNav.test.tsx",
    ], cwd=web).returncode == 0
    return checks


def evaluate(result):
    if not all(row["verified"] and row["readable"] for row in result["rows"]) or not all(
        [*result["services"].values(), *result["tests"].values()]
    ):
        return "failed"
    if not result["tests"] or result["invalid_ids"] or any(row["count"] > 1 for row in result["rows"]):
        return "review"
    return "passed"


def main():
    from src.config import get_config

    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--test", action="store_true")
    args = parser.parse_args()
    result = run(datetime.now(CST), apply=args.apply)
    result["services"] = probe(result)
    result["tests"] = regression() if args.test else {}
    result["status"] = evaluate(result)
    if args.apply:
        path = audit_path(get_config())
        temp = path.with_suffix(".checked")
        temp.write_text(json.dumps(result, indent=2), encoding="utf-8")
        temp.replace(path)
        with path.with_suffix(".jsonl").open("a", encoding="utf-8") as log:
            log.write(json.dumps(result)+"\n")
    print(json.dumps(result, ensure_ascii=False))
    if result["status"] == "failed":
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
