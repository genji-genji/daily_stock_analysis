"""Generate a local, self-contained research report and auditable daily series."""
import argparse
from html import escape
from pathlib import Path
import sys

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from src.strategies.local_daily import LocalDaily
from src.strategies.regime import compare, summarize

LABELS = {"benchmark": "沪深300", "hold": "买入持有", "fixed": "固定60%", "dynamic": "动态仓位"}
COLORS = ["#64748b", "#2563eb", "#b45309", "#007461"]


def report(daily, summary, codes, fee):
    last = daily.iloc[-1]
    dates = daily.index
    series = [daily.benchmark, daily.hold_nav, daily.fixed_nav, daily.dynamic_nav]
    low, high = min(s.min() for s in series), max(s.max() for s in series)
    def y(v):
        return 264 - (v-low) / max(high-low, .001) * 240

    def x(i):
        return 60 + 900*i/max(1, len(dates)-1)

    svg = ['<svg viewBox="0 0 980 310" role="img" aria-label="四组连续净值走势">']
    for i in range(5):
        v = low + (high-low) * i/4
        svg.append(f'<path d="M60 {y(v)}H960" stroke="#dce3ea"/><text x="8" y="{y(v)+5}">{v:.2f}</text>')
    for year in dates.year.unique():
        left = x(dates.year.searchsorted(year))
        svg.append(f'<text x="{left}" y="296">{year}</text>')
    for s, color in zip(series, COLORS):
        points = " ".join(f"{x(i):.1f},{y(v):.1f}" for i, v in enumerate(s))
        svg.append(f'<polyline fill="none" stroke="{color}" stroke-width="1.8" points="{points}"/>')
    svg.append("</svg>")
    legend = "　".join(f'<span style="color:{c}">● {name}</span>'
                      for name, c in zip(LABELS.values(), COLORS))
    rows = []
    for period, group in summary.groupby("period", sort=False):
        row = group.set_index("strategy")
        name = "全期" if period == "all" else period
        cells = "".join(f"<td>{row.at[k, 'total_return']:+.2%} / {row.at[k, 'drawdown']:.2%}</td>"
                        for k in LABELS)
        rows.append(f"<tr><th>{name}</th>{cells}<td>{row.at['dynamic', 'exposure']:.1%}</td></tr>")
    target = f"{last.close_target:.0%}" if pd.notna(last.close_target) else "数据不足，维持原仓"
    full = summary[summary.period == "all"].set_index("strategy")
    gap = (full.at["dynamic", "total_return"] - full.at["fixed", "total_return"]) * 100
    dd = (full.at["dynamic", "drawdown"] - full.at["fixed", "drawdown"]) * 100
    return f"""<!doctype html><html lang="zh"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>A股仓位研究</title>
<style>body{{background:#f4f6f9;color:#17334a;font:16px/1.65 system-ui;margin:auto;max-width:1100px;padding:3vw}}
section{{background:white;border:1px solid #dde5ec;border-radius:14px;padding:22px;margin:16px 0;overflow:auto}}
h1,h2{{line-height:1.25;margin:8px 0 16px}}h2{{font-size:20px}}strong{{color:#007461}}
table{{width:100%;font-size:14px;white-space:nowrap;border-collapse:collapse;font-variant-numeric:tabular-nums}}
td,th{{text-align:right;border-bottom:1px solid #dde5ec;padding:9px}}tr:nth-child(2){{background:#e5f5f0}}
svg{{width:100%;min-width:580px;fill:#546575}}small{{color:#546575}}@media print{{section{{break-inside:avoid}}}}</style>
<small>组合研究　/　{dates[0].date()} — {dates[-1].date()}　/　{len(codes)} 只股票</small>
<h1>市场环境与仓位控制</h1>
<section><h2>动态仓位与固定 60% 仓位对照</h2>
全期累计收益差 <strong>{gap:+.2f} 个百分点</strong>，最大回撤差 <strong>{dd:+.2f} 个百分点</strong>（正值代表回撤较浅）。
<p>{legend}</p>{"".join(svg)}</section>
<section><h2>区间收益 / 最大回撤</h2><table><tr><th>区间</th>
{"".join(f"<th>{n}</th>" for n in LABELS.values())}<th>动态平均仓位</th></tr>{"".join(rows)}</table>
<small>最后一年截至 {dates[-1].date()}。年初延续上年持仓，年度回撤从上年末净值起算。</small></section>
<section><h2>末日收盘观察</h2>沪深300 {last.index_close:,.2f} 点，120 日均线 {last.ma120:,.2f} 点。
样本股站上 60 日线的比例为 {last.breadth:.1%}，有效覆盖率为 {last.coverage:.1%}。
模型收盘目标为 {target}，组合实际收盘仓位为 {last.dynamic_exposure:.1%}。目标只在下一周首个交易日按前一交易日信号执行。
<p>指数高于均线与样本宽度达到一半分别计一项。满足零、一、两项分别对应 30%、60%、90%。
首次建仓后每周调整，每股资金独立复投，单边成本 {fee:g} 基点。缺行情时沿用末次收盘价，跳过当日交易。</p>
<small>固定历史样本，存在事后选股偏差。股票后复权，指数为价格指数。未模拟涨跌停、整手限制、现金利息或退市。
样本宽度仅代表所列股票。结果用于研究。<br>{escape(", ".join(codes))}</small></section></html>"""


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("csv")
    parser.add_argument("--start", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--codes", help="Comma-separated stock codes, excluding the benchmark")
    parser.add_argument("--fee-bps", type=float, default=7.5)
    args = parser.parse_args()
    frames = LocalDaily(args.csv).frames
    codes = args.codes.split(",") if args.codes else sorted(set(frames) - {"sh000300"})
    daily = compare(frames, codes, args.start, fee_bps=args.fee_bps)
    stats = summarize(daily)
    html = report(daily, stats, codes, args.fee_bps)
    args.out.mkdir(parents=True, exist_ok=False)
    daily.to_csv(args.out / "daily.csv")
    stats.to_csv(args.out / "annual.csv", index=False)
    (args.out / "report.html").write_text(html, encoding="utf-8")
    print(stats.to_string(index=False))


if __name__ == "__main__":
    main()
