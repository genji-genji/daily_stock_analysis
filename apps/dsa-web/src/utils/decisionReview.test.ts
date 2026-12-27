import { expect, it } from 'vitest';
import { prepareBenchmark, reviewReturns, summarizeDecisions } from './decisionReview';

const data = Array.from({length:252}, (_,i) => ({
  date:new Date(Date.UTC(2024,0,i+1)).toISOString().slice(0,10),
  close:i === 2 ? 80 : i === 6 ? 110 : 100, open:100, high:110, low:80,
}));
const stock = {stockCode:'000001',period:'daily',data};
const today = '2025-01-01';
const series = (end:string) => ({
  code:'000300', kind:'index' as const, name:'沪深300', source:'fixture',
  dates:Array.from({length:600}, (_,i) => new Date(Date.parse(end) - (600-i)*86400000).toISOString().slice(0,10)),
  prices:Array(600).fill(100) as number[],
});
const benchmark = (end=today) => prepareBenchmark(series(end),end);
const index = benchmark();
const args = ['000001',data[0].date,20] as const;

it('uses the next close and matched horizons with costs and peak drawdown', () => {
  const result = reviewReturns({...stock,data:[...data].reverse()},index,...args);
  expect(result.start).toBe(data[1].date);
  expect(result.rows.map(row => row.days)).toEqual([5,10,20,60,120,250]);
  expect(result.rows[5].end).toBe(data[251].date);
  expect(result.rows[0].excess).toBeCloseTo(9.8);
  expect(result.rows[0].drawdown).toBeCloseTo(-20);
});

it('excludes today and never shifts a horizon over a missing close', () => {
  expect(reviewReturns(stock,benchmark(data[6].date),'000001',data[0].date,0).rows[0].status).toBe('pending');
  expect(reviewReturns({...stock,data:data.filter((_,i) => i !== 2)},index,...args).rows[0].status).toBe('gap');
  expect(reviewReturns({...stock,data:data.filter((_,i) => i !== 1)},index,...args).start).toBe(data[2].date);
});

it('rejects truncated, ambiguous and duplicate series', () => {
  expect(() => reviewReturns({...stock,data:data.slice(1)},index,...args)).toThrow();
  expect(() => prepareBenchmark({...series(today),name:'错误'},today)).toThrow();
  expect(() => reviewReturns({...stock,data:[...data,data[2]]},index,...args)).toThrow();
});

it('counts the earliest view per shared start, separating ties, gaps and unavailable stocks', () => {
  const decision = {code:'000001',recordedAt:'2024-01-01T08:00:00Z',view:'above' as const};
  const report = summarizeDecisions([
    {...decision,view:'below',recordedAt:'2024-01-01T09:00:00Z'},decision,
    {...decision,code:'000002'}, {...decision,code:'000003'},
  ],new Map([[stock.stockCode,stock],['000002',{...stock,stockCode:'000002',data:data.filter((_,i)=>i!==3)}]]),
  index,0);
  expect(report).toMatchObject({duplicate:1,unavailable:1});
  expect(report.totals[0]).toMatchObject({ready:1,matched:1,gap:1});
  expect(report.totals[1]).toMatchObject({ready:1,matched:0,ties:1});
});

it('deduplicates different dates that share the next tradable close', () => {
  const entries = ['2024-01-01','2024-01-02'].map(day => ({
    code:stock.stockCode,recordedAt:day+'T00:00:00Z',view:'below' as const,
  }));
  const report = summarizeDecisions(entries,new Map([[stock.stockCode,{...stock,data:data.filter((_,i)=>i!==1)}]]),
    benchmark('2024-01-05'),20);
  expect(report).toMatchObject({duplicate:1,skippedStarts:1});
  expect(report.totals.every(row => row.pending===1 && !row.ready)).toBe(true);
});

it('refuses a missing, duplicated, future or mismatched benchmark observation', () => {
  const full = series(today);
  const missing = full.dates.indexOf(data[3].date);
  const dates = full.dates.filter((_,i) => i !== missing);
  const prices = full.prices.slice(1);
  for (const changes of [{dates,prices}, {prices}, {dates:[...dates, today]},
    {dates:[...dates,dates[dates.length-1]]}, {dates:full.dates.slice().reverse()},
    {prices:[...prices,0]}, {prices:[...prices,Infinity]}, {code:'000001'},
    {source:' '}, {kind:'stock' as const}]) {
    expect(() => prepareBenchmark({...full,...changes},today)).toThrow();
  }
});

it('a common missing day cannot silently move the score to the next close', () => {
  const short = {...stock,data:data.filter((_,i) => i !== 3)};
  expect(reviewReturns(short,index,...args).rows[0]).toMatchObject({
    status:'gap',missing:data[3].date,end:data[6].date,
  });
  const raw = series(today);
  const i = raw.dates.indexOf(data[3].date);
  raw.dates.splice(i,1);
  raw.prices.splice(i,1);
  expect(() => reviewReturns(short,prepareBenchmark(raw,today),...args)).toThrow();
});

it('does not invent a non-trading session or shift completed periods past a gap', () => {
  const raw = series(today);
  const i = raw.dates.indexOf(data[2].date);
  raw.dates.splice(i,1);
  raw.dates.unshift('2023-01-01');
  const sessions = prepareBenchmark(raw,today);
  const shares = {...stock,data:data.filter((_,i) => i !== 2 && i !== 8)};
  const r = reviewReturns(shares,sessions,...args);
  expect(r.skipped).toBe(0);
  expect(r.rows[0]).toMatchObject({status:'ready',end:data[7].date});
  expect(r.rows[1]).toMatchObject({status:'gap',missing:data[8].date,end:data[12].date});
  expect(() => reviewReturns(stock,sessions,...args)).toThrow();
});

it('requires an observable decision date and distinguishes pending from a delayed start', () => {
  const pending = reviewReturns({...stock,data:data.slice(0,1)},benchmark('2024-01-05'),...args);
  expect(pending).toMatchObject({start:undefined,skipped:3});
  expect(pending.rows.every(r => r.status==='pending')).toBe(true);
  for (const day of ['2025-01-02','2024-13-01','2023-01-01']) {
    expect(() => reviewReturns(stock,index,'000001',day,0)).toThrow();
  }
});

it('keeps a pending record made on the last available start date separate', () => {
  const entries = ['2024-01-01','2024-01-02','2024-01-02'].map(day => ({
    code:stock.stockCode,recordedAt:day+'T00:00:00Z',view:'above' as const,
  }));
  const report = summarizeDecisions(entries,new Map([[stock.stockCode,stock]]),benchmark('2024-01-03'),0);
  expect(report.duplicate).toBe(1);
  expect(report.totals.every(row => row.pending === 2 && !row.ready)).toBe(true);
});
