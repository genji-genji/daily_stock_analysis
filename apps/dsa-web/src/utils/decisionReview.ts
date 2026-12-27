import type { StockHistoryResponse } from '../api/stocks';
import type { Series } from './portfolioScenarios';

const horizons = [5,10,20,60,120,250];

function validDay(day:string) {
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day))
    && new Date(day).toISOString().slice(0,10) === day;
}

// The scenario-prices endpoint aligns every close to the exchange calendar.
// Never infer the session sequence from two potentially incomplete quote feeds.
export function prepareBenchmark(series:Series, today:string) {
  const {dates,prices,source} = series;
  if (series.kind !== 'index' || series.code !== '000300' || series.name !== '沪深300' ||
      typeof source !== 'string' || !source.trim() || !validDay(today) ||
      !Array.isArray(dates) || dates.length !== 600 || !Array.isArray(prices) || prices.length !== dates.length ||
      dates.some((d,i) => !validDay(d) || d >= today || (i > 0 && d <= dates[i-1])) ||
      prices.some(value => !Number.isFinite(value) || value <= 0)) throw Error('Unverified CSI 300 calendar');
  return {today,source,through:dates[dates.length-1],calendar:dates,
    closes:new Map(dates.map((date,i) => [date,prices[i]]))};
}

export type DecisionBenchmark = ReturnType<typeof prepareBenchmark>;

function prices(history: StockHistoryResponse, today: string) {
  const byDate = new Map<string, number>();
  for (const {date,close} of history.data) {
    if (!validDay(date)) throw Error('Invalid date');
    if (date >= today) continue;
    if (byDate.has(date) || !Number.isFinite(close) || close <= 0) throw Error('Invalid close');
    byDate.set(date,close);
  }
  return byDate;
}

export function reviewReturns(stock: StockHistoryResponse, index: DecisionBenchmark,
  code: string, recorded: string, costBps: number) {
  const {today,calendar,closes:benchmark} = index;
  if (stock.stockCode !== code || !validDay(recorded) || recorded > today
    || stock.period !== 'daily' || !Number.isFinite(costBps)
    || costBps < 0 || costBps > 10000) throw Error('Invalid inputs');
  const shares = prices(stock,today);
  const stockDates = [...shares.keys()].sort();
  if (!calendar.length || !stockDates.length || calendar[0] > recorded || stockDates[0] > recorded
    || stockDates.some(date => date > recorded && !benchmark.has(date))) throw Error('Incomplete window');
  const following = calendar.filter(date => date > recorded);
  const start = following.findIndex(date => shares.has(date));
  const skipped = start < 0 ? following.length : start;
  const dates = following.slice(skipped);
  const rows = horizons.map(days => {
    const end = dates[days];
    if (!end) return {days, status:'pending' as const};
    let peak = shares.get(dates[0])!;
    let drawdown = 0;
    for (const date of dates.slice(0,days+1)) {
      const value = shares.get(date);
      if (value === undefined) return {days, end, missing:date, status:'gap' as const};
      peak = Math.max(peak,value);
      drawdown = Math.min(drawdown, value/peak - 1);
    }
    const net = (shares.get(end)! / shares.get(dates[0])! - 1)*100 - costBps/100;
    const base = (benchmark.get(end)! / benchmark.get(dates[0])! - 1)*100;
    return {days, end, status:'ready' as const, net, base, excess:net-base, drawdown:drawdown*100};
  });
  return {start:dates[0], through:index.through, skipped, rows};
}

type Entry = {code:string; recordedAt:string; view:'above'|'below'};
const shanghai = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'});

export function summarizeDecisions(entries:Entry[], stocks:Map<string,StockHistoryResponse>,
  index:DecisionBenchmark, cost:number) {
  const totals = horizons.map(days => ({days,ready:0,matched:0,ties:0,sum:0,pending:0,gap:0}));
  const seen = new Set<string>();
  let duplicate = 0;
  let unavailable = 0;
  let skippedStarts = 0;
  for (const entry of [...entries].sort((a,b) => Date.parse(a.recordedAt)-Date.parse(b.recordedAt))) {
    const stock = stocks.get(entry.code);
    if (!stock) { unavailable++; continue; }
    try {
      const day = shanghai.format(new Date(entry.recordedAt));
      const result = reviewReturns(stock,index,entry.code,day,cost);
      // A new view recorded on another view's entry date has no start yet.
      const key = entry.code + (result.start ? ':start:' + result.start : ':pending:' + day);
      if (seen.has(key)) { duplicate++; continue; }
      seen.add(key);
      if (result.skipped) skippedStarts++;
      result.rows.forEach((row,i) => {
        const total = totals[i];
        if (row.status !== 'ready') { total[row.status]++; return; }
        total.ready++;
        total.sum += row.excess;
        if (Math.abs(row.excess) < 1e-9) total.ties++;
        else if ((row.excess > 0) === (entry.view === 'above')) total.matched++;
      });
    } catch { unavailable++; }
  }
  return {totals, duplicate, unavailable, skippedStarts, through:index.through};
}
