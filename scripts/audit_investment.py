"""Check recent A-share reviews and the local desk. Use --apply to fill verified gaps."""
import argparse
import json
import subprocess
import sys
from datetime import datetime, timedelta
from pathlib import Path

import requests

from src.services.review_audit import CST, audit_path, run
from src.webui_frontend import _calculate_source_fingerprint

WEB = Path(__file__).resolve().parents[1] / "apps/dsa-web"
ORIGIN = "http://127.0.0.1:18765"


def preview_build(read):
    try:
        metadata = read("/build-info.json").json()
        fingerprint = metadata.get("sourceFingerprint") if isinstance(metadata, dict) else None
        if isinstance(fingerprint, str) and fingerprint.strip():
            expected = _calculate_source_fingerprint(WEB)
            if expected:
                return "current" if fingerprint == expected else "different"
    except (requests.RequestException, ValueError, OSError):
        pass
    return "unknown"


def preview_browser():
    # Expose only a short status. Never copy subprocess output into the audit.
    try:
        result = subprocess.run(
            ["node", "e2e/check-preview.mjs", ORIGIN], cwd=WEB, timeout=45,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        )
    except OSError:
        return "unavailable"
    except subprocess.TimeoutExpired:
        return "failed"
    status = result.stdout.strip().decode("ascii", errors="replace")
    if result.returncode == 0 and status in {"passed", "failed", "snapshotFailed", "unconfigured", "unavailable"}:
        return status
    return "failed"


def probe(report, *, browser=False):
    checks = {}
    with requests.Session() as client:
        client.trust_env = False

        def read(path):
            response = client.get(ORIGIN + path, timeout=12, allow_redirects=False)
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
                if field:
                    data = response.json()
                    expected = dict if field == "drawdown" else list
                    checks[label] = isinstance(data, dict) and isinstance(data.get(field), expected)
                else:
                    checks[label] = 'id="root"' in response.text
            except (requests.RequestException, ValueError):
                checks[label] = False
        report["preview"] = {
            "build": preview_build(read) if checks["desk"] else "unknown",
            "browser": preview_browser() if browser and checks["desk"] else "skipped",
        }
        for row in report["rows"]:
            for version in row["versions"]:
                try:
                    content = read(f"/api/v1/history/{version['id']}/markdown").json()["content"]
                    version["readable"] = isinstance(content, str) and row["date"] in content and len(content) > 100
                except (requests.RequestException, ValueError, KeyError, TypeError):
                    version["readable"] = False
            row["readable"] = bool(row["versions"]) and all(v["readable"] for v in row["versions"])
    return checks


def regression():
    root = Path(__file__).resolve().parents[1]
    checks = {}
    for pattern in (
        "test_review_audit.py", "test_investment_notices.py", "test_stock_history_metadata.py",
        "test_scenario_prices.py", "test_fund_disclosure.py", "test_local_baseline.py", "test_investment_evidence.py",
    ):
        checks[pattern] = subprocess.run(
            [sys.executable, "-m", "unittest", "discover", "-s", "tests", "-p", pattern],
            cwd=root, stdout=sys.stderr,
        ).returncode == 0
    checks["web"] = subprocess.run([
        "node", "node_modules/vitest/vitest.mjs", "run", "src/utils/decisionReview.test.ts",
        "src/utils/portfolioScenarios.test.ts", "src/utils/riskReview.test.ts",
        "src/utils/fundComparison.test.ts", "src/utils/pricePath.test.ts",
        "src/pages/__tests__/InvestmentPage.test.tsx", "src/components/layout/__tests__/SidebarNav.test.tsx",
    ], cwd=WEB, stdout=sys.stderr).returncode == 0
    return checks


def evaluate(result):
    replay = result.get("index_replay", {}).get("status")
    preview = result.get("preview")
    if replay == "mismatch" or (preview and preview["browser"] in {"failed", "snapshotFailed"}):
        return "failed"
    if result.get("interrupted") or not all(row["verified"] and row["readable"] for row in result["rows"]) or not all(
        [*result["services"].values(), *result["tests"].values()]
    ):
        return "failed"
    if replay == "unavailable" or (preview and (preview["build"] != "current" or preview["browser"] != "passed")):
        return "review"
    if not result["tests"] or result["invalid_ids"] or any(row["count"] > 1 for row in result["rows"]):
        return "review"
    return "passed"


def audit_once(now, apply, test):
    # A calendar/feed failure must not leave the previous successful audit on screen.
    # Keep exception details (which may contain credentials) out of the public API.
    try:
        result = run(now, apply=apply)
    except Exception as exc:
        print(f"Review audit interrupted ({type(exc).__name__})", file=sys.stderr)
        result = dict(checked_at=now.isoformat(timespec="seconds"),
                      start=(now.date() - timedelta(days=13)).isoformat(), interrupted=True,
                      invalid_ids=[], exclusions=[], rows=[], trend=None)
    result["services"] = probe(result, browser=test)
    try:
        result["tests"] = regression() if test else {}
    except (OSError, subprocess.SubprocessError) as exc:
        print(f"Regression runner failed ({type(exc).__name__})", file=sys.stderr)
        result["tests"] = {"runner": False}
    result["status"] = evaluate(result)
    return result


def main():
    from src.config import get_config

    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--test", action="store_true")
    args = parser.parse_args()
    result = audit_once(datetime.now(CST), args.apply, args.test)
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
