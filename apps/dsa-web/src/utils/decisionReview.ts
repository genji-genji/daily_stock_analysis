import type { StockHistoryResponse } from '../api/stocks';

const horizons = [5,10,20,60,120,250];

function prices(history: StockHistoryResponse, today: string) {
  const byDate = new Map<string, number>();
  for (const {date,close} of history.data) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))
      || !new Date(date).toISOString().startsWith(date)) throw Error('Invalid date');
    if (date >= today) continue;
    if (byDate.has(date) || !Number.isFinite(close) || close <= 0) throw Error('Invalid close');
    byDate.set(date,close);
  }
  return byDate;
}

export function reviewReturns(stock: StockHistoryResponse, index: StockHistoryResponse,
  code: string, recorded: string, today: string, costBps: number) {
  if (stock.stockCode !== code || index.stockCode !== 'sh000300' || index.stockName !== '沪深300'
    || stock.period !== 'daily' || index.period !== 'daily' || !Number.isFinite(costBps)
    || costBps < 0 || costBps > 10000) throw Error('Invalid inputs');
  const shares = prices(stock,today);
  const benchmark = prices(index,today);
  const calendar = [...benchmark.keys()].sort();
  const stockDates = [...shares.keys()].sort();
  if (!calendar.length || !stockDates.length || calendar[0] > recorded || stockDates[0] > recorded
    || stockDates.some(date => date > recorded && !benchmark.has(date))) throw Error('Incomplete window');
  const start = calendar.findIndex(date => date > recorded && shares.has(date));
  const dates = start < 0 ? [] : calendar.slice(start);
  const rows = horizons.map(days => {
    const end = dates[days];
    if (!end) return {days, status:'pending' as const};
    let peak = shares.get(dates[0])!;
    let drawdown = 0;
    for (const date of dates.slice(0,days+1)) {
      const value = shares.get(date);
      if (value === undefined) return {days, status:'gap' as const};
      peak = Math.max(peak,value);
      drawdown = Math.min(drawdown, value/peak - 1);
    }
    const net = (shares.get(end)! / shares.get(dates[0])! - 1)*100 - costBps/100;
    const base = (benchmark.get(end)! / benchmark.get(dates[0])! - 1)*100;
    return {days, end, status:'ready' as const, net, base, excess:net-base, drawdown:drawdown*100};
  });
  return {start:dates[0], through:calendar[calendar.length-1], rows};
}

type Entry = {code:string; recordedAt:string; view:'above'|'below'};
const shanghai = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'});

export function summarizeDecisions(entries:Entry[], stocks:Map<string,StockHistoryResponse>,
  index:StockHistoryResponse, today:string, cost:number) {
  const totals = horizons.map(days => ({days,ready:0,matched:0,ties:0,sum:0,pending:0,gap:0}));
  const seen = new Set<string>();
  let duplicate = 0;
  let unavailable = 0;
  let through = '';
  for (const entry of [...entries].sort((a,b) => Date.parse(a.recordedAt)-Date.parse(b.recordedAt))) {
    const stock = stocks.get(entry.code);
    if (!stock) { unavailable++; continue; }
    try {
      const day = shanghai.format(new Date(entry.recordedAt));
      const result = reviewReturns(stock,index,entry.code,day,today,cost);
      through = result.through;
      const key = entry.code + ':' + (result.start || day);
      if (seen.has(key)) { duplicate++; continue; }
      seen.add(key);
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
  return {totals, duplicate, unavailable, through};
}
