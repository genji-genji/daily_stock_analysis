import CandlePractice from './CandlePractice';
import { useState } from 'react';
import type { StockHistoryResponse } from '../api/stocks';
import { useUiLanguage } from '../contexts/UiLanguageContext';

const price = (x:number) => Number(x.toFixed(4)).toString();

export default function CandleLesson({history}:{history:StockHistoryResponse}) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language === 'en' ? en : zh;
  const [selected,setSelected] = useState<number>();
  const [reveal,setReveal] = useState(false);
  const series = [...history.data].sort((a,b) => a.date.localeCompare(b.date));
  const bars = series.slice(-15);
  const heading = t('读懂日 K 线','Reading daily candles');
  if (history.ohlcSynthesized || !bars.length || series.some(({date},i) =>
    !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
    !new Date(date).toISOString().startsWith(date) || series[i-1]?.date === date) ||
    bars.some(({open,high,low,close}) => ![open,high,low,close].every(x => Number.isFinite(x) && x > 0)
      || high < Math.max(open,close) || low > Math.min(open,close))) {
    return <p className="mt-4 text-sm">{heading} · {t('缺少可靠的开高低收或日期，暂停形态讲解。','Candle lesson unavailable without reliable dates and OHLC.')}</p>;
  }
  const index = selected ?? bars.length-1;
  const bar = bars[index];
  const {open,high,low,close} = bar;
  const prior = series[series.length-bars.length+index-1]?.close;
  const top = Math.max(...bars.map(b => b.high));
  const bottom = Math.min(...bars.map(b => b.low));
  const y = (v:number) => top === bottom ? 50 : 5+90*(top-v)/(top-bottom);
  const upper = high-Math.max(open,close);
  const lower = Math.min(open,close)-low;
  const body = Math.abs(close-open);
  const direction = close > open ? t('阳线','Up candle') : close < open ? t('阴线','Down candle') : t('开收相同','Flat body');
  return <section className="mt-4 space-y-2 rounded-xl border border-border p-3 text-sm" aria-label={heading}>
    <h3 className="font-semibold">{heading} · {history.stockCode}</h3>
    <p>{t('点选一根看当天。红色收高于开，绿色收低于开，灰色开收相同。',
      'Select a day. Red closes above open, green below, gray unchanged.')}</p>
    <div className="flex h-36 items-stretch">
      <div className="flex flex-col justify-between py-1 pr-1 text-xs tabular-nums"><span>{price(top)}</span><span>{price(bottom)}</span></div>
      {bars.map((b,i) => {
        const a = y(b.open);
        const z = y(b.close);
        return <button key={b.date} aria-label={b.date} aria-pressed={i===index} title={b.date}
          className="relative min-w-0 flex-1 rounded-sm aria-pressed:bg-sky-500/15 aria-pressed:ring-1 aria-pressed:ring-sky-500"
          onClick={() => {setSelected(i); setReveal(false);}}>
          <svg aria-hidden="true" className="absolute inset-0 h-full w-full" viewBox="0 0 20 100" preserveAspectRatio="none">
            <g fill={b.close > b.open ? '#dc404e' : b.close < b.open ? '#059669' : '#888888'}>
              <rect x="9" width="2" y={y(b.high)} height={y(b.low)-y(b.high)} />
              <rect x="3" width="14" y={Math.min(a,z)} height={Math.max(1,Math.abs(a-z))} />
            </g>
          </svg>
        </button>;
      })}
    </div>
    <div className="flex justify-between text-xs"><span>{bars[0].date}</span><span>{bars[bars.length-1].date}</span></div>
    <div className="flex items-center justify-between gap-1">
      <button className="p-1 underline disabled:opacity-40" disabled={!index} onClick={() => {setSelected(index-1);setReveal(false);}}>{t('前一根','Prev')}</button>
      <strong>{bar.date}</strong>
      <button className="p-1 underline disabled:opacity-40" disabled={index===bars.length-1} onClick={() => {setSelected(index+1);setReveal(false);}}>{t('后一根','Next')}</button>
    </div>
    <p className="tabular-nums">{t('开','O')} {price(open)} · {t('高','H')} {price(high)} · {t('低','L')} {price(low)} · {t('收','C')} {price(close)}</p>
    <p>{direction} · {t('实体','Body')} {price(body)} · {t('上影','Upper wick')} {price(upper)} · {t('下影','Lower wick')} {price(lower)}</p>
    <p>{t('实体是开盘与收盘的价差。上影从实体顶端量到最高价，下影从实体底端量到最低价。','The body spans open to close. Wicks extend from the body to the high and low.')}</p>
    {high > low && <p>{t('收盘在当日区间的位置','Close in range')} {((close-low)/(high-low)*100).toFixed(1)}%
      {t('（最低为 0%，最高为 100%）。仅凭日线无法知道高低点出现的先后。',' (low 0%, high 100%). Daily bars do not show which extreme came first.')}</p>}
    {Number.isFinite(prior) && prior > 0 && <>
      <p>{t('练习：上一根收在','Exercise · Previous close')} {price(prior)}{t('，这根收盘比它高还是低？',' — did this close finish higher or lower?')}</p>
      <button className="underline" aria-expanded={reveal} onClick={() => setReveal(!reveal)}>{reveal ? t('收起答案','Hide answer') : t('看答案与算法','Show answer')}</button>
      {reveal && <p>{close > prior ? t('更高','Higher') : close < prior ? t('更低','Lower') : t('持平','Equal')}
        {' · '}({price(close)} ÷ {price(prior)} − 1) × 100% = {((close/prior-1)*100).toFixed(2)}%。
        {t('阴阳看开盘价，跨日变化看前一根收盘价，方向可以不同。这里按返回序列算，除权日可能与行情软件涨跌幅不同。',
          'Candle color compares with open. The change compares with the previous close. Corporate actions can affect this comparison.')}</p>}
    </>}
    <CandlePractice key={bar.date} bars={series.slice(0,series.length-bars.length+index+1)} />
    <p className="text-xs text-secondary-text">{history.dataSource || t('来源未披露','Unknown provider')} · {t('盘中日线可能变化，单根形态不能预测次日方向。','Intraday bars can change. One candle cannot predict tomorrow.')}</p>
  </section>;
}
