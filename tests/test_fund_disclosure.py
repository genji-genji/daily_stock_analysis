from datetime import date
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from lxml import html
import requests

from api.v1.endpoints.stocks import fund_disclosure
from src.services.fund_disclosure import get_fund_disclosure, holdings, industries, managers, profile


CODE = "111111"
PERIOD = "2024-03-31"
TODAY = date(2024, 6, 5)


def fixture():
    rows = "".join(
        f'<tr><td><a href="//quote.eastmoney.com/unify/r/0.0000{i:02}">示例{i}</a></td>'
        f'<td>2.30%</td><td stockcode="stock_0000{i:02}"></td></tr>' for i in range(10, 20)
    )
    return (
        f'<title>示例({CODE})</title><div id="position_shares"><table>{rows}</table>'
        f'<p class="sum"><a href="/ccmx_{CODE}.html">前十</a><span class="sum-num">23.00%</span></p>'
        f'<span class="end_date">持仓截止日期: {PERIOD}</span></div>'
    )


class FundTests(unittest.TestCase):
    def test_requires_ten_distinct_codes_and_matching_total(self):
        body = fixture()
        result = holdings(html.fromstring(body), CODE, TODAY)
        self.assertEqual(result["period"], PERIOD)
        self.assertEqual(result["stocks"][0], {"code": "000010", "name": "示例10", "weight": 2.3})
        for before, after in [
            ("000010", "000011"), ("stock_000010", "stock_000099"), ("23.00%", "22.00%"),
            ("ccmx_111111", "ccmx_222222"), (PERIOD, "2024-06-30"), (PERIOD, "2024-03-30"),
            ("2.30%", "--"), ("0.000010", "1.000010"),
        ]:
            with self.subTest(before=before), self.assertRaises(ValueError):
                holdings(html.fromstring(body.replace(before, after)), CODE, TODAY)

    def test_industries_require_matching_fund_quarter_and_unique_categories(self):
        row = dict(BZDM=CODE, FSRQ=PERIOD, HYDM="X", HYMC="示例", ZJZBL="23.5")

        def parse(*items):
            data = dict(FundCode=CODE, QuarterInfos=[dict(JZRQ=PERIOD, HYPZInfo=list(items))])
            return industries(data, CODE, PERIOD)

        self.assertEqual(parse(row)[0]["weight"], 23.5)
        for rows in [[], [row, row], [dict(row, BZDM="222222")], [dict(row, FSRQ="2023-12-31")],
                     [dict(row, ZJZBL="NaN")], [row, dict(row, HYDM="Y", ZJZBL="88")]]:
            with self.assertRaises(ValueError):
                parse(*rows)

    def test_profile_and_team_use_verified_rows(self):
        doc = html.fromstring(
            '<table><tr><th>基金代码</th><td>111111（前端）</td><th>业绩比较基准</th><td>示例指数</td>'
            '<th>成立来分红</th><td>示例记录</td></tr></table>'
            '<table><tr><th>起始期</th><th>截止期</th><th>基金经理</th></tr>'
            '<tr><td>2024-02-01</td><td>至今</td><td>甲</td></tr>'
            '<tr><td>2023-01-01</td><td>2024-01-31</td><td>乙</td></tr></table>'
        )
        self.assertEqual(profile(doc, CODE)["benchmark"], "示例指数")
        self.assertEqual(managers(doc, TODAY)[1]["team"], "乙")
        with self.assertRaises(ValueError):
            profile(doc, "222222")
        with self.assertRaises(ValueError):
            managers(doc, date(2024, 1, 1))

    @patch("src.services.fund_disclosure.requests.get")
    def test_secondary_failure_cannot_erase_the_verified_table(self, get):
        def read(url, **kwargs):
            if url == f"https://fund.eastmoney.com/{CODE}.html":
                response = requests.Response()
                response.status_code = 200
                response._content = fixture().encode()
                return response
            raise requests.Timeout()

        get.side_effect = read
        result = get_fund_disclosure(CODE)
        self.assertEqual(result["total"], 23)
        for key in ["industries", "teams", "profile"]:
            self.assertIsNone(result[key])

    @patch("src.services.fund_disclosure.requests.get")
    def test_invalid_code_and_unrelated_fund_are_rejected(self, get):
        with self.assertRaises(HTTPException) as ex:
            fund_disclosure("../demo")
        self.assertEqual(ex.exception.status_code, 422)
        get.assert_not_called()
        get.return_value.content = fixture().encode()
        with self.assertRaises(HTTPException) as ex:
            fund_disclosure("222222")
        self.assertEqual(ex.exception.status_code, 503)
