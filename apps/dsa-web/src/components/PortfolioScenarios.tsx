import { useState } from 'react';
import apiClient from '../api';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import RiskReviewPanel from './RiskReviewPanel';
import FundDeclines from './FundDeclines';
import { ScenarioComparison } from './ScenarioComparison';
import { startReview, type RiskReview } from '../utils/riskReview';
import {
  checkPortfolio, comparePortfolio, readSnapshot, scenarioAmount as money, scenarioLoss,
  type Portfolio, type Series, type Snapshot,
} from '../utils/portfolioScenarios';

type Translate = (zh: string, en: string) => string;
type Report = ReturnType<typeof comparePortfolio>;
export interface ScenarioStudy {r: Report; p: Portfolio}
const button = 'rounded-lg border border-border px-3 py-2 font-medium hover:bg-teal-500/10 disabled:opacity-60';
const input = 'mt-1 w-full min-w-0 rounded-lg border border-border bg-background px-2 py-2 text-foreground';
const pct = (v: number) => (v * 100).toFixed(2) + '%';

function Results({r, p, t, fill}: {r: Report; p: Portfolio; t: Translate; fill: (a: string[]) => void}) {
  const loss = (v:number) => scenarioLoss(v,p.limit);
  const total = p.values.reduce((v, x) => v + x, p.cash);
  const target = r.minFraction;
  const [hold, next, , rebound] = r.rows;
  const stress = r.holdStress;
  const weaker = r.metrics.slice(0, 2).filter(m => m.weak && m.move60 < r.metrics[3].move60);
  const cuts = r.trialCuts?.map(value => value.toFixed(2));
  const modes = {
    hold: t('继续持有', 'Hold'), next: t('次日减仓', 'Next close'),
    staged: t('分两次减', 'Two stages'), rebound: t('等待反弹', 'Wait for rebound'),
  };
  return <div className="space-y-3 tabular-nums" aria-live="polite">
    <div className="border-t border-border pt-3">
      <h3 className="font-semibold">{t('市场与组合', 'Market and portfolio')} · {r.first} — {r.last}</h3>
      <p>{t('输入总额', 'Input total')} ¥{money(total)} · {t('两只基金合计', 'Funds')}
        {' '}{pct((p.values[0] + p.values[1]) / total)} · {t('现金', 'Cash')} {pct(p.cash / total)}</p>
      <p>{t('两只基金近 60 日收益相关系数', '60-session daily return correlation between funds')}
        {' '}{r.correlation?.toFixed(3) ?? '—'} · {t('越接近 1，同涨同跌越明显。', 'Near 1 means closely aligned moves.')}</p>
    </div>
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
      {r.metrics.map((m, i) => <div key={i} className="rounded-xl border border-border p-3">
        <p className="font-semibold">{m.name} · {m.code}</p>
        <p className="text-xs text-muted-foreground">{m.source} · {m.price.toFixed(i < 2 ? 4 : 2)}</p>
        {i < 3 && <p>{t('占总资产','Weight')} {pct(p.values[i] / total)}</p>}
        <p className="my-1">20{t('日','d')} {pct(m.move20)} · 60{t('日','d')} {pct(m.move60)}</p>
        <p>MA20 {m.ma20.toFixed(3)} · MA60 {m.ma60.toFixed(3)}</p>
        {m.weak && <p className="font-medium text-amber-600">{t('最新值低于短均线，短均线低于长均线','Latest < MA20 < MA60')}</p>}
        {m.impact !== null && <p>{t('重演近 60 日损益', '60-session replay P/L')} ¥{money(m.impact)}</p>}
      </div>)}
    </div>
    <FundDeclines study={{p,r}}/>
    <ScenarioComparison study={{p,r}}/>
    <div className="space-y-1 rounded-xl bg-teal-500/10 p-3">
      <h4 className="font-semibold">{t('哪些风险值得先看','What to check first')}</h4>
      {weaker.length > 0 && <p>{weaker.map(m => m.name).join(' / ')}
        {t(' 处于弱势排列，近 60 日跑输沪深 300。同样的跌幅，仓位越大，对总资产的影响越大。',
          ' below MA20, with MA20 below MA60, and lagging CSI 300 over 60 sessions. Larger positions magnify a given loss.')}</p>}
      {hold.breaches === 0 ? <p>{t('原仓在这些样本内没有超限。未来仍可能超限。','Hold stayed within the limit here. Future losses can exceed it.')}</p> :
        <p>{t('原仓曾超限。按输入金额次日减仓后，样本最大亏损','Holding breached the limit. With the next-close cut, the worst loss')}
          {t('从',' went from ')} {loss(hold.worst)} {t('变为','to')} {loss(next.worst)}。
          {next.breaches > 0 ? t('仍有超限窗口。',' Some windows still breached.') : t('样本内未超限。',' No breaches in this sample.')}</p>}
      {rebound.worst >= hold.worst && hold.breaches > 0 &&
        <p>{t('等反弹未改善样本最差结果。如果参考线很重要，需考虑未触发时怎么办。',
          'Waiting did not improve the worst loss. Consider what to do if the rebound never arrives.')}</p>}
      {r.asSevere === 0 && <p>{t('没有两只基金此前 60 日表现都一样差或更差的完整后续样本，无法据此判断是否见底。',
        'No complete follow-up after both funds did as poorly or worse. These data cannot identify a bottom.')}</p>}
    </div>
    <p>{t('计入近期重叠窗口后，两只基金和沪深 300 均为空头排列的起点中，持有 60 日后盈利',
      'Including the recent lookback, profitable holds with both funds and CSI 300 below MA20 and MA20 below MA60')}
      {' '}{r.weakWindows ? r.weakWins+'/'+r.weakWindows : t('无样本','No samples')} · {t('两只基金前 60 日收益均不高于当前、且可观察完整后续的起点数',
        'Complete windows with both prior 60-session returns at or below today’s')} {r.asSevere}</p>
    <h3 className="font-semibold">{t('60 个交易日内相对起点的最大亏损', 'Largest loss from each start over 60 sessions')}</h3>
    <p>{t('每个起点都用输入市值重新建仓。下表单位为元，超限指期间任一收盘亏损超过',
      'Every window starts at the entered values. Breach means a closing loss exceeding')} ¥{money(p.limit)}。
      {t('先判断是否超限，再四舍五入到分。显示金额与参考线相同但实际超限时，金额前标注「>」。',
        'Breaches are checked before rounding to cents. A “>” marks losses above the limit that round to the same amount.')}</p>
    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
      {r.rows.map(row => <div key={row.mode} className="space-y-1 rounded-xl border border-border p-3">
        <h4 className="font-semibold">{modes[row.mode]}</h4>
        <p className="text-xl font-semibold">{loss(row.worst)}</p>
        <p className="text-xs text-muted-foreground">{t('最差窗口起点','Worst start')} {row.worstStart || '—'}</p>
        <p>{t('超限窗口','Breaches')} {row.breaches}/{r.windows}</p>
        <p>{t('最近窗口最大亏损','Latest max loss')} {loss(row.recentLoss)}</p>
        <p>{t('最近窗口期末损益','Latest final P/L')} {money(row.recentEnd)}</p>
        <p>{t('上涨时平均少赚','Mean upside missed')} {money(row.missedUpside)}</p>
        <p>{t('下跌时平均少亏','Mean downside saved')} {money(row.savedDownside)}</p>
        {row.mode === 'rebound' && <p>{t('两只均未触发','Neither triggered')} {row.neverTriggered}/{r.windows}</p>}
      </div>)}
    </div>
    {stress && <details className="space-y-3 rounded-xl border border-border p-3">
      <summary className="cursor-pointer font-semibold">{t('持有亏损最重时，换个方案会怎样？','How did the alternatives fare at the worst holding loss?')}</summary>
      <p>{t('同一起点','Same start')} {stress.start} → {t('持有低点','Hold low')} {stress.trough}
        {' · '}{t('第','Session ')}{stress.day}{t(' 个交易日','')} · {t('窗口期末','Window end')} {stress.end}</p>
      <p>{t('从起点到持有低点，沪深 300 涨跌','CSI 300 change to that close')} {pct(stress.moves[3])}
        {' · '}{t('指数仅作对照，现金不计息。','Benchmark only. No interest on cash.')}</p>
      <div className="space-y-1 rounded-lg bg-teal-500/10 p-2">
        <h5 className="font-semibold">{t('继续持有时，各项贡献了多少损益？','Holding P/L by position at that close')}</h5>
        {p.values.map((v,k) => <p key={k}>{r.metrics[k].name} · {p.codes[k]}<br/>
          ¥{money(v)} × {pct(stress.moves[k])} ≈ ¥{money(v * stress.moves[k])}</p>)}
        <p className="text-xs">{t('合计使用未舍入的涨跌幅和金额，逐项取整后可能有差异。',
          'Totals use unrounded returns and amounts. Displayed figures can differ slightly.')}</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {stress.outcomes.map(item => <div key={item.mode} className="rounded-lg border border-border p-2">
          <h5 className="font-semibold">{modes[item.mode]}</h5>
          <p>{t('同日损益','P/L at hold low')} <strong>¥{money(item.atTrough)}</strong></p>
          <p>{t('本段最大亏损','Window loss')} {loss(item.loss)} · {item.breached ? t('超限','Breached') : t('未超限','Within limit')}</p>
          <p>{t('期末损益','Final P/L')} ¥{money(item.pnl)}</p>
        </div>)}
      </div>
      <p className="text-xs text-muted-foreground">{t(
        '上方各方案的最差日可能不同。这里事后选出持有亏损最大的一段，比较同一天相对起点的损益。只计当时已发生的模拟赎回和费用。当天少亏，仍可能在其他日期超限或期末少赚。这个例子不能预测下一次低点。',
        'Each strategy may have a different worst day. This example selects the worst hold loss in hindsight. Same-day P/L includes only sales and fees through that close. A smaller loss then can still mean a breach later or a lower final return. This cannot predict a future low.')}</p>
    </details>}
    <h4 className="font-semibold">{t('按年份复核 · 超限窗口和最大亏损','By year · Breaches and worst loss')}</h4>
    <p>{t('这里只列首尾在同一年的窗口。跨年窗口仍计入上方总数，首末年可能不完整。',
      'Same-year windows only. Totals above include cross-year windows. Boundary years may be partial.')}</p>
    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
      {r.years.map(y => <div key={y.year} className="rounded-xl border border-border p-3">
        <h4 className="font-semibold">{y.year}</h4>
        {r.rows.map((row, k) => <p key={row.mode}>{modes[row.mode]} · {y.breaches[k]}/{y.windows}
          {' · '}{loss(y.worst[k])}</p>)}
      </div>)}
    </div>
    <div className="space-y-2 rounded-xl bg-teal-500/10 p-3">
      <h4 className="font-semibold">{t('按相同比例减仓的压力测试','Equal-percentage stress test')}</h4>
      {target === null ? <p>{t('即使允许全部赎回，也没有能覆盖所有历史路径的统一比例。',
        'No single fraction of both funds met the limit across all paths.')}</p> :
        target === 0 ? <p>{t('原仓在全部历史窗口内均未超限，样本所需最低比例为 0%。',
          'Hold stayed within the limit throughout this sample. Minimum fraction 0%.')}</p> :
        <>
          <p>{t('若要求样本中所有窗口均不超限，次日按同一比例减两只基金，最低比例约',
            'Approximate minimum cut at next close to meet this limit throughout this sample')}
            {' '}{target < 0.00005 ? '< 0.01%' : pct(target)}</p>
          {cuts ? <>
            <p>{t('按分取整后逐日复核通过的试算金额','Trial amounts rounded to cents and checked against every close')}
              {' · '}{cuts.join(' / ')} {t('元','CNY')}</p>
            <button className={button} onClick={() => fill(cuts)}>
              {t('填入测试金额，再比较','Use amounts for a new comparison')}</button>
          </> : <p role="status">{t('两只基金分别向上或向下取整到分，所有组合都曾超限，暂不提供填入金额。',
            'Nearby cent amounts breached the limit in at least one window. No preset available.')}</p>}
          <p className="text-xs">{t('两只基金可能一涨一跌，多减上涨的一只也可能加大组合亏损。按分取整会改变两只基金的实际试减比例。',
            'The funds can move in opposite directions. Cutting more of a rising fund can increase losses. Rounding changes each simulated fraction.')}</p>
        </>}
      <p>{t('这个比例利用了全部历史，实际可能亏得更多。它只用于比较压力，不是预测或交易指令。',
        'Fitted to the entire sample. Future losses may be larger. For comparison only.')}</p>
      <h4 className="font-semibold">{t('换一段行情还管用吗？','Did the rule hold up later?')}</h4>
      {r.validation.fraction === null ? <p>{t('前半段无可行比例。','No feasible fraction in the first half.')}</p> :
        <p>{t('只用前 300 日算到','First 300 sessions through')} {r.validation.through}
          {t('，当时所需比例为 ',' gave ')}{pct(r.validation.fraction)}。
          {t('冻结这个比例，后 300 日最大亏损','Applied unchanged to the last 300 sessions, worst loss')}
          {' '}{loss(r.validation.worst)} · {t('超限窗口','Breaches')} {r.validation.breaches}/{r.validation.windows}</p>}
    </div>
    <p className="text-xs text-muted-foreground">{t('持有到期的损益按分比较。盈利时计算平均少赚，亏损时计算平均少亏，持平不计入两组。盈利 / 亏损 / 持平窗口',
      'Mean differences vs hold, grouped by final hold P/L rounded to cents. Ties excluded from both means. Positive / negative / flat windows')}
      {' '}{r.up} / {r.down} / {r.flat}。{t('窗口重叠，频次不能当成未来概率。未计现金利息、到账延迟或交易限制。',
        'Overlapping counts are not probabilities. No cash yield, settlement delays or trading restrictions.')}</p>
  </div>;
}

const blank = ['', '', '', '', '', '', '', '', '', '', '5', '0'];
const fromSnapshot = (p:Snapshot) =>
  [...p.codes, ...p.values.map(String), String(p.cash), String(p.limit), '', '', '5', '0'];

export default function PortfolioScenarios({review, onReview, today, report, setReport}: {
  review?: RiskReview; onReview: (review?: RiskReview) => void; today: string;
  report?: ScenarioStudy; setReport: (value?: ScenarioStudy) => void;
}) {
  const { language } = useUiLanguage();
  const t: Translate = (zh, en) => language === 'en' ? en : zh;
  const [fields, setFields] = useState(() => review ? fromSnapshot(review.origin) : blank);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  function edit(next: string[]) {
    setFields(next);
    setReport(undefined);
    setError('');
  }
  async function load(file: File) {
    setBusy(true);
    onReview(undefined);
    edit(blank);
    try {
      const p = readSnapshot(await file.text());
      onReview(startReview(p));
      edit(fromSnapshot(p));
    } catch {
      setError(t('文件不匹配，请检查持仓、现金、总额、日期和风险参数。',
        'Check positions, cash, total, date and risk parameters in your snapshot.'));
    } finally { setBusy(false); }
  }
  async function run() {
    setReport(undefined);
    setError('');
    const p = { codes: fields.slice(0, 3), values: fields.slice(3, 6).map(Number),
      cash: Number(fields[6]), limit: Number(fields[7]) };
    const amounts = [0, 1].map(k => Number(fields[8 + k] || (p.values[k] / 4).toFixed(2)));
    try {
      checkPortfolio(p);
      if (amounts.some((v, k) => v > p.values[k]) || !amounts.some(v => v > 0)) throw new Error();
    } catch {
      setError(t('请检查代码、金额和参考线。至少试减一只基金，金额不能超过持仓。',
        'Check codes, values and limit. Model a positive cut within the holding.'));
      return;
    }
    setBusy(true);
    try {
      const data = await Promise.all([...p.codes, '000300'].map(async (code, i) => {
        const kind = ['fund', 'fund', 'stock', 'index'][i];
        const {data} = await apiClient.get<Series>('/api/v1/stocks/' + code + '/scenario-prices', {params: {kind}});
        if (data.dates.length !== 600 || data.dates[599] >= today || !data.source || !data.name) throw new Error();
        return data;
      }));
      setReport({p, r: comparePortfolio(p, data, amounts, Number(fields[10]) / 100, Number(fields[11]) / 100)});
    } catch {
      setError(t('无法核实 600 个共同交易日。请检查代码、网络、基金分红和停牌情况。',
        'Cannot verify 600 shared sessions. Check codes, feeds, distributions and suspensions.'));
    } finally { setBusy(false); }
  }
  function field(i: number, label: string) {
    const code = i < 3;
    const optional = i === 8 || i === 9;
    return <label className="block min-w-0">{label}
      <input className={input} value={fields[i]} required={!optional} autoComplete="off"
        type={code ? 'text' : 'number'} inputMode={code ? 'numeric' : 'decimal'}
        pattern={code ? '[0-9]{6}' : undefined} maxLength={code ? 6 : undefined}
        min={i === 10 ? 0.01 : 0} max={i === 11 ? 99.99 : undefined} step="0.01"
        placeholder={optional ? (Number(fields[i - 5]) / 4).toFixed(2) : undefined}
        onChange={e => edit(fields.map((v, j) => j === i ? e.target.value : v))} />
    </label>;
  }
  return <details id="scenarios" className="min-w-0 space-y-3 rounded-2xl border border-border bg-card p-3 text-sm [overflow-wrap:anywhere]">
    <summary className="cursor-pointer font-semibold">{t('持仓压力测试 · 持有、减仓或等反弹','Portfolio stress test · Hold, trim or wait')}
      {' · '}{t('本机风险复核','Local risk check')}</summary>
    <p>{t('请核对市值，模拟损益不代表真实盈亏。行情截至上海今天之前的最后一个交易日。只按公开代码与品种查价。刷新会清空临时输入并重读已配置的本机快照。',
      'Check values. Simulated P/L uses the last session before today in Shanghai. Quotes use codes and types only. Refresh clears edits and reloads the configured local snapshot.')}</p>
    <label className="block">{t('读入本机快照（可选 JSON）','Local snapshot (optional JSON)')}
      <input type="file" disabled={busy} accept=".json" className="mt-1 block max-w-full" onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void load(file);
      }}/>
    </label>
    {review && <>
      <RiskReviewPanel review={review} onChange={onReview} today={today}/>
      <button type="button" disabled={busy} className={button} onClick={() => {onReview(undefined); edit(blank);}}>
        {t('清空本页快照和模拟输入','Clear local snapshot and scenario inputs')}</button>
      <h3 className="font-semibold">{t('独立历史模拟 · 使用下方试算金额与参考线','Separate historical simulation · Inputs and limit below')}</h3>
    </>}
    <form onSubmit={e => { e.preventDefault(); void run(); }}>
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        {[t('基金一','Fund A'),t('基金二','Fund B'),t('沪深股票','A-share')].map((name, i) =>
          <div key={i} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {field(i, name + t('代码',' code'))}{field(i + 3, name + t('市值',' value'))}
            {i < 2 && field(i + 8, name + t('试减金额',' cut'))}
          </div>)}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {field(6, t('现金（元）','Cash (CNY)'))}{field(7, t('亏损参考线（元）','Loss limit (CNY)'))}
          {field(10, t('反弹幅度 %','Rebound %'))}{field(11, t('赎回费率 %','Redemption fee %'))}
        </div>
        <p>{t('试减金额留空按该基金市值的 25% 演示，填 0 保留。按起点金额折算份额。次日按收盘净值减仓，分批为第 1、21 日各减一半。等反弹按每只基金前 20 日内首次较起点涨到指定幅度后次日减，未触发则持有。股票不变。',
          'Blank cuts model 25% each, zero keeps a fund. Sell starting units at next close, in halves on days 1 and 21, or the day after each fund first reaches its gain from start within 20 sessions. Otherwise hold. Stock unchanged.')}</p>
        <button className={button + ' bg-teal-500/10'}>{busy ? t('核对中…','Checking…') : t('比较四种方案','Compare four scenarios')}</button>
      </fieldset>
    </form>
    {error && <p role="alert">{error}</p>}
    {report && <Results {...report} t={t} fill={a => edit([...fields.slice(0, 8), ...a, ...fields.slice(10)])}/>}
  </details>;
}
