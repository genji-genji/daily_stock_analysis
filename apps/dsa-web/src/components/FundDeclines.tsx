import { useState } from 'react';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import { scenarioAmount } from '../utils/portfolioScenarios';
import type { ScenarioStudy } from './PortfolioScenarios';

const money = (v:number) => '¥' + scenarioAmount(v);
const pct = (v:number) => (100*v).toFixed(v && Math.abs(v)<0.00005 ? 5 : 2)+'%';

export default function FundDeclines({study,brief}:{study:ScenarioStudy; brief?:'pre'|'post'}) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language === 'en' ? en : zh;
  const [date,setDate] = useState('');
  const {p,r} = study;
  const {rows,groups,both,worst} = r.declines;
  const selected = rows.find(day => day.date === date) ?? worst ?? rows[rows.length-1];
  const latest = [...rows].reverse();
  const exceptions = [
    {row:latest.find(d => d.market > 0 && d.both), label:t('指数涨，两只同跌','Index up, both funds down')},
    {row:latest.find(d => d.market < 0 && !d.both), label:t('指数跌，至少一只未跌','Index down, at least one fund flat or up')},
  ];
  const title = t('两只基金同跌的日子','Days both funds fell');
  return <section aria-label={title} className="min-w-0 space-y-2 rounded-xl bg-teal-500/5 p-3 tabular-nums [overflow-wrap:anywhere]">
    <h4 className="font-semibold">{title} · {both}/{rows.length}</h4>
    <p className="flex flex-wrap gap-x-3 text-xs">
      <span>{t('压力测试所选基金','Simulated funds')} · {p.codes[0]} / {p.codes[1]}</span>
      <span>{rows[0].date} — {r.last}</span>
    </p>
    <p>{t('按沪深300涨跌分组。每组显示同跌天数 / 该组交易日数。','Grouped by CSI 300 move. Each count shows joint declines / sessions in that group.')}</p>
    <div className="flex flex-wrap gap-x-4 gap-y-1">
      {groups.map(g => <span key={g.sign}>
        {g.sign < 0 ? t('指数下跌','Index down') : g.sign > 0 ? t('指数上涨','Index up') : t('指数持平','Flat index')}
        {' · '}<strong>{g.count ? g.both+'/'+g.count : t('无样本','No sample')}</strong>
      </span>)}
    </div>
    {brief ? <>
      {exceptions.map(({row,label}) => row && <p key={row.date}>{row.date} · {label}</p>)}
      <p className="text-xs text-muted-foreground">{brief === 'pre'
        ? t('盘前对照最新披露。即使前十没有重合，两只基金仍可能同跌。样本频率不能当作今天的概率。',
          'Check fresh disclosures. Funds with distinct top holdings can still fall together. Frequencies do not predict today.')
        : t('盘后核对两只基金与指数的共同截止日。当日单列的净值未计入同跌统计。若持仓或经理变动，过去的同跌频率可能失去参考价值。',
          'Check the shared cutoff for both funds and the index. Separate same-day NAVs do not enter the counts. Changes to holdings or managers can alter co-movement.')}</p>
    </> : <>
      <p>{worst ? <>{t('同跌日中，两只基金模拟合计亏损最大','Largest simulated two-fund loss on a joint decline')}
        {' '}<strong>{money(-worst.pnl)}</strong> · {worst.date}</> :
        t('区间内未见同跌，仍可能发生共同亏损。','No joint declines in this sample. Both funds could still lose value.')}</p>
      <details className="space-y-2">
        <summary className="cursor-pointer underline">{t('逐日核对净值与模拟损益','Inspect daily NAV moves and simulated P/L')}</summary>
        <p>{t('两只单位净值都低于各自上一交易日才算同跌。相关系数衡量涨跌幅的线性关系，同跌天数只看方向。',
          'Both NAVs must fall from the prior close. Correlation measures the linear relationship of returns. This count uses only direction.')}</p>
        <div className="flex flex-wrap gap-2">
          {exceptions.map(({row,label}) => row && <button type="button" key={row.date} onClick={()=>setDate(row.date)}
            className="rounded-lg border border-border px-2 py-1">{label} · {row.date}</button>)}
        </div>
        <label className="block">{t('选择交易日','Select a session')}
          <select value={selected.date} onChange={e=>setDate(e.target.value)}
            className="mt-1 block w-full min-w-0 rounded-lg border border-border bg-background p-2">
            {latest.map(d => <option key={d.date} value={d.date}>{d.date}{d.both && t(' · 同跌',' · Both down')}</option>)}
          </select>
        </label>
        <p>{selected.prior} → {selected.date} · {t('沪深300','CSI 300')} {pct(selected.market)}</p>
        {[selected.left,selected.right].map((ret,k) => <p key={p.codes[k]}>
          {r.metrics[k].name} · {p.codes[k]}<br/>{money(p.values[k])} × {pct(ret)} ≈ {money(p.values[k]*ret)}
        </p>)}
        <p className="font-medium">{t('两只基金单日模拟损益','Simulated one-day fund P/L')} {money(selected.pnl)}</p>
        <p className="text-xs text-muted-foreground">{t(
          '每一天都从上方试算市值重新计算，只合计两只基金，未计个股、交易和费用。使用未舍入涨跌幅，逐日结果不可相加，也不扣减实际风险预算。',
          'Each day starts from the simulated fund values. Uses unrounded returns. Excludes direct shares, trades and fees. Do not sum days. The actual risk budget is unchanged.')}</p>
      </details>
    </>}
  </section>;
}
