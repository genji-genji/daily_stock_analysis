import { useState } from 'react';
import type { StockKLineItem } from '../api/stocks';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import { practicePath } from '../utils/pricePath';

const pct = (value:number) => (100*value).toFixed(2)+'%';

export default function PracticeRisk({bars}:{bars:StockKLineItem[]}) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language === 'en' ? en : zh;
  const [percent, setPercent] = useState(100);
  const path = practicePath(bars.map(b => b.close),percent/100);
  const {prices,values,worst,loss,low,change} = path;
  // Keep a common scale while changing the initial weight.
  const span = Math.max(...prices.map(v => Math.abs(v-1)));
  const y = (v:number) => span ? 62-54*(v-1)/span : 62;
  const points = (series:number[]) => series.map((v,i) => (6+20*i)+','+y(v)).join(' ');
  const heading = t('这 20 根日线中，持仓经历了什么？','What happened on the way to bar 20?');
  return <section aria-label={heading} className="space-y-2 rounded-xl border border-border bg-card p-3 text-sm tabular-nums">
    <h4 className="font-semibold">{heading}</h4>
    <p>{t('从观察日收盘起，拖动滑块比较不同的股票和现金比例。',
      'Start at the observation close with this stock and cash. Move the slider to compare initial weights.')}</p>
    <label className="block">
      {t('模拟起始仓位','Initial stock weight')} {percent}% · {t('现金','Cash')} {100-percent}%
      <input type="range" min={0} max={100} step={1} value={percent}
        className="mt-2 block w-full accent-teal-600" aria-label={t('模拟起始仓位','Initial stock weight')}
        aria-valuetext={percent+'%'} onChange={e => setPercent(Number(e.target.value))}/>
    </label>
    <div className="flex items-center gap-1">
      <div className="flex h-32 flex-col justify-between text-xs text-secondary-text">
        <span>{span>0 && pct(span)}</span><span>0%</span><span>{span>0 && '−'+pct(span)}</span>
      </div>
      <svg viewBox="0 0 412 124" className="h-32 w-full min-w-0 flex-1" preserveAspectRatio="none"
        role="img" aria-label={t('相对观察日的股票与模拟组合涨跌','Stock and simulated portfolio changes from start')}>
        <path d="M6 62H406" stroke="currentColor" opacity=".3"/>
        <polyline points={points(prices)} fill="none" stroke="currentColor" strokeWidth="2" opacity=".7" strokeDasharray="7 5"/>
        <polyline points={points(values)} fill="none" className="stroke-teal-600 dark:stroke-teal-400" strokeWidth="3"/>
      </svg>
    </div>
    <div className="flex justify-between text-xs">
      <span>{bars[0].date}</span><span>{bars[20].date}</span>
    </div>
    <p className="text-xs">{percent === 100 ? t('当前仓位下，组合与股票走势重合。','At full weight both paths coincide.') :
      t('虚线为股票，实线为模拟组合。','Dashed stock · Solid portfolio')}</p>
    <div aria-live="polite" className="space-y-2 border-y border-border py-2">
      <p className="flex flex-wrap justify-between gap-x-1">{t('模拟组合期末变化','Portfolio change')} <strong>{pct(change)}</strong></p>
      <div>
        <p className="flex flex-wrap justify-between gap-x-1">{t('相对起点最大亏损','Worst loss from start')} <strong>{pct(loss)}</strong></p>
        {loss>0 && <p className="text-xs text-muted-foreground">{t('最低收盘日','Lowest close')} · {bars[low].date}</p>}
      </div>
      <div>
        <p className="flex flex-wrap justify-between gap-x-1">{t('组合最大回撤','Portfolio maximum drawdown')} <strong>{pct(worst?.drop ?? 0)}</strong></p>
        {worst && <p className="text-xs text-muted-foreground">
          <span className="whitespace-nowrap">{bars[worst.peak].date}</span> → <span className="whitespace-nowrap">{bars[worst.trough].date}</span>
        </p>}
      </div>
    </div>
    {loss>0 && change>0 && <p>{t('期末虽上涨，期间曾跌破起点。用期末涨幅评估持有压力会漏掉这段损失。',
      'A positive ending return hid an earlier loss below the start.')}</p>}
    {worst && loss===0 && <p>{t('组合没有跌破起点，但曾从高位回落。','The portfolio stayed at or above its start but fell from a peak.')}</p>}
    <p className="text-xs text-muted-foreground">{t(
      '起点亏损以初始资产为分母，回撤以此前最高资产为分母。仓位减半，起点亏损减半，回撤需按新高点重算。股数与现金不变，只看收盘，不计费用或利息。练习不影响实际持仓。',
      'Loss uses starting assets. Drawdown uses a preceding peak. Halving the weight halves loss from start, but changes the peak used for drawdown. Fixed shares and cash, closes only. No fees or interest. Practice leaves holdings and risk budgets unchanged.')}</p>
  </section>;
}
