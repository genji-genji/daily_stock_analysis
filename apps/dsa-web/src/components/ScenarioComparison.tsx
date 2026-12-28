import { useState } from 'react';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import { summarizeMatches } from '../utils/portfolioScenarios';
import type { ScenarioStudy } from './PortfolioScenarios';

const money = (v:number) => v.toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:2});

export function ScenarioComparison({study, brief}: {study:ScenarioStudy; brief?:'pre'|'post'}) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language === 'en' ? en : zh;
  const [includeAll,setIncludeAll] = useState(false);
  const [start,setStart] = useState('');
  const {p,r} = study;
  const {matches,eligible,reference,cuts,fee,trigger,overlapping,overlappingBreaches} = r.comparison;
  const spaced = matches.filter(w => w.spaced);
  const sample = includeAll ? matches : spaced;
  const rows = summarizeMatches(sample);
  const [hold] = includeAll ? summarizeMatches(spaced) : rows;
  const selected = sample.find(w => w.start === start) ?? sample.at(-1);
  const states = {falling:t('空头','Bearish'), rising:t('多头','Bullish'), mixed:t('分化','Mixed')};
  const modes = {hold:t('继续持有','Hold'), next:t('次日减仓','Next close'),
    staged:t('分两次减','Two stages'), rebound:t('等待反弹','Wait for rebound')};
  const title = t('相同均线排列下的持仓模拟','Portfolio scenarios with matching MA patterns');
  return <section aria-label={title} className="min-w-0 space-y-2 rounded-xl border border-border p-3 tabular-nums [overflow-wrap:anywhere]">
    <h4 className="font-semibold">{title} · {r.last}</h4>
    <div className="flex flex-wrap gap-2">
      {[0,1,3].map(k => <span key={k} className="rounded-lg bg-muted/50 px-2 py-1">
        {r.metrics[k].name} · {states[r.metrics[k].state]}
      </span>)}
    </div>
    <p className="flex flex-wrap gap-x-3">
      <span>{t('早期可比起点','Earlier matches')} {eligible ? matches.length+'/'+eligible : '—'}</span>
      <span>{t('后续收益期不重叠','Non-overlapping outcomes')} {spaced.length}</span>
    </p>
    {spaced.length ? <div className="space-y-1 rounded-lg bg-teal-500/10 p-2">
      <p className="font-medium">{t('模拟持有 60 日 · 仅看不重叠的样本','Hold for 60 sessions · Non-overlapping sample')}</p>
      <p className="flex flex-wrap gap-x-5">
        <span>{t('期末盈利','Profitable at the end')} <strong>{hold.positive}/{spaced.length}</strong></span>
        <span>{t('期间曾超限','Breached during the period')} <strong>{hold.breaches}/{spaced.length}</strong></span>
      </p>
      <p className="text-xs">{t('超限指任一收盘相对起点亏损超过','A breach is a closing loss from the start above')} ¥{money(p.limit)}</p>
    </div>
      : <p>{t('没有可比的早期窗口，不能用其他行情替代。','No comparable earlier windows. Other conditions are not substituted.')}</p>}
    {!!overlapping && <p className="border-l-2 border-amber-500 pl-2">
      {t('另有','Another')} {overlapping} {t('个起点的后续行情与近期观察区间重叠，其中持有超限',
        'outcomes overlap the current lookback. Holding exceeded the limit in')} {overlappingBreaches}/{overlapping}。
      {t('单独列出，避免把同一段波动反复当作证据。','Shown separately to avoid counting the current move as independent evidence.')}
    </p>}
    {brief ? <p className="text-xs text-muted-foreground">
      {t('模拟个股','Simulated stock')} {r.metrics[2].name} · {t('取自压力测试，未核实当前份额。均线排列相同，跌幅和持仓结构仍可能不同。','From the simulation. Units unverified. Drawdowns and holdings can differ even with matching averages.')}
      {brief === 'pre' ? t('盘前核对模拟市值与参考线，调仓或换基后需重算。',' Before trading, check the simulated values and limit. Recompute after position changes.')
        : t('盘后单列净值不参与本次模拟。共同截止日更新后，再看三项均线排列是否改变。',
          ' Separate after-close NAVs are excluded. Recheck the three moving average patterns when the shared cutoff advances.')}
    </p> : <>
      <p className="text-xs text-muted-foreground">{t(
        '多头为最新值高于 MA20 且 MA20 高于 MA60，空头相反，其他为分化。两只基金与沪深 300 逐一匹配，个股只参与损益。后续 60 日须在近期观察区间开始前结束。',
        'Bullish means latest > MA20 > MA60, bearish is the reverse, otherwise mixed. Match each fund and CSI 300 separately. The stock affects P/L only. All 60 following closes must precede the current lookback.')}
        {' '}{t('近期观察区间','Current lookback')} <span className="inline-block">{reference} — {r.last}</span>。
        {t('排列相同不代表跌幅或持仓相同。样本频次不能当成未来概率。','Similar patterns can mask different losses and holdings. Counts are not future probabilities.')}</p>
      {selected && <details className="space-y-2">
        <summary className="cursor-pointer font-medium">{t('逐段对比四种方案','Compare all four paths')}</summary>
        <p>{t('模拟试减金额','Simulated cuts')} ¥{money(cuts[0])} / ¥{money(cuts[1])} · {t('反弹幅度','Rebound')} {money(trigger*100)}% · {t('费率','Fee')} {money(fee*100)}%</p>
        <label className="block"><input type="checkbox" checked={includeAll} onChange={e=>{
          setIncludeAll(e.target.checked); setStart('');
        }}/> {t('包含早期相互重叠的窗口','Include mutually overlapping earlier windows')}</label>
        <p className="text-xs">{t('默认从最早匹配日起，间隔至少 60 个交易日再取下一个匹配起点。不同起点仍可能属于同一轮行情。',
          'By default start at the first match and take the next match at least 60 sessions later. Distinct windows can still share a market cycle.')}</p>
        <label className="block">{t('查看其中一段','Inspect one window')}
          <select className="mt-1 block w-full min-w-0 rounded-lg border border-border bg-background p-2"
            value={selected.start} onChange={e=>setStart(e.target.value)}>
            {sample.map(w => <option key={w.start} value={w.start}>{w.start} — {w.end}</option>)}
          </select>
        </label>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {rows.map((row,k) => <div key={row.mode} className="rounded-lg border border-border p-2">
            <h5 className="font-semibold">{modes[row.mode]}</h5>
            <p>{t('样本超限','Breaches')} {row.breaches}/{sample.length}</p>
            <p>{t('样本最大亏损','Worst loss')} ¥{money(row.worst)}</p>
            {k !== 0 && <p>{t('期末高于 / 低于持有','Ended above / below hold')} {row.ahead} / {row.behind}</p>}
            <div className="mt-2 border-t border-border pt-1">
              <p>{t('所选段最大亏损','Selected loss')} ¥{money(selected.outcomes[k].loss)}</p>
              <p>{t('所选段期末损益','Selected final P/L')} ¥{money(selected.outcomes[k].pnl)}</p>
            </div>
          </div>)}
        </div>
        <p>{t('比较同一起点、同一笔资金。期末更高仍可能中途超限，少亏也不等于盈利。高于和低于按分比较，持平不计。',
          'Compare identical starts and amounts. A better ending can still hide a breach or a loss. End values are compared to the cent, excluding ties.')}</p>
      </details>}
    </>}
  </section>;
}
