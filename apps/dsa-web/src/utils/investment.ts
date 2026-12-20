import type { StockKLineItem } from '../api/stocks';

export function trendOf(data: StockKLineItem[]) {
  const bars = [...data].sort((a, b) => a.date.localeCompare(b.date)).slice(-120);
  if (bars.length < 60 || bars.some((b, i) => !Number.isFinite(b.close) || b.close <= 0 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(b.date) || !Number.isFinite(Date.parse(b.date)) ||
    new Date(b.date).toISOString().slice(0,10) !== b.date ||
    bars[i - 1]?.date === b.date)) return null;
  const closes = bars.map(b => b.close);
  const avg = (n: number) => closes.slice(-n).reduce((a,b) => a+b, 0)/n;
  const close = closes[closes.length - 1];
  const ma20 = avg(20);
  const ma60 = avg(60);
  const top = Math.max(...closes.slice(-60));
  const low = Math.min(...closes);
  const span = Math.max(...closes) - low;
  return {
    date: bars[bars.length - 1].date, ma20, ma60, close,
    state: close > ma20 && ma20 > ma60 ? 'rising' : close < ma20 && ma20 < ma60 ? 'falling' : 'mixed',
    fromPeak: (close/top - 1)*100,
    line: closes.map((v,i) => [i*500/(bars.length-1), span ? 106-100*(v-low)/span : 56].join(',')).join(' '),
  };
}
