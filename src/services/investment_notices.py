"""Read one page of public A-share notices without model calls."""

import re
from datetime import date, datetime, timedelta, timezone

import requests


KEYWORDS = (
    "风险提示", "立案", "处罚", "诉讼", "仲裁", "减持", "质押", "冻结", "违约", "退市", "亏损", "减值", "问询",
    "向特定对象发行", "增发", "权益分派", "分红派息",
)


def parse_notices(payload: dict, code: str, today: date) -> dict:
    data = payload["data"]
    rows = data["list"]
    total = int(data["total_hits"])
    if payload.get("success") != 1 or not isinstance(rows, list) or total < len(rows) or (total and not rows):
        raise ValueError("Invalid disclosure response")
    items = []
    seen = set()
    for row in rows:
        try:
            if not any(c.get("stock_code") == code for c in row["codes"]):
                continue
            article = row["art_code"]
            title = row["title"].strip()
            published = date.fromisoformat(row["notice_date"][:10])
            if not re.fullmatch(r"AN[0-9]{10,30}", article) or not title or published > today or article in seen:
                continue
            seen.add(article)
            items.append({
                "date": published.isoformat(),
                "title": title,
                "keywords": [word for word in KEYWORDS if word in title],
                "url": f"https://data.eastmoney.com/notices/detail/{code}/{article}.html",
            })
        except (ValueError, KeyError, TypeError, AttributeError):
            continue
    if rows and not items:
        raise ValueError("No verifiable notices")
    return {
        "code": code, "as_of": today.isoformat(), "partial": len(items) < len(rows),
        "more": total > len(rows), "items": sorted(items, key=lambda item: item["date"], reverse=True),
    }


def get_notices(code: str) -> dict:
    response = requests.get(
        "https://np-anotice-stock.eastmoney.com/api/security/ann",
        params={"sr": -1, "page_size": 20, "page_index": 1, "ann_type": "A", "client_source": "web",
                "stock_list": code, "f_node": 0, "s_node": 0},
        timeout=(3, 10),
    )
    response.raise_for_status()
    return parse_notices(response.json(), code, datetime.now(timezone(timedelta(hours=8))).date())
