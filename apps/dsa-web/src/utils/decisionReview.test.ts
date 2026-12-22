import { expect, it } from 'vitest';
import { reviewReturns, summarizeDecisions } from './decisionReview';

const data = Array.from({length:252}, (_,i) => ({
  date:new Date(Date.UTC(2024,0,i+1)).toISOString().slice(0,10),
  close:i === 2 ? 80 : i === 6 ? 110 : 100, open:100, high:110, low:80,
}));
const stock = {stockCode:'000001',period:'daily',data};
const index = {...stock,stockCode:'sh000300',stockName:'沪深300',data:data.map(b => ({...b,close:100}))};
const args = ['000001',data[0].date,'2025-01-01',20] as const;

it('uses the next close and matched horizons with costs and peak drawdown', () => {
  const result = reviewReturns({...stock,data:[...data].reverse()},index,...args);
  expect(result.start).toBe(data[1].date);
  expect(result.rows.map(row => row.days)).toEqual([5,10,20,60,120,250]);
  expect(result.rows[5].end).toBe(data[251].date);
  expect(result.rows[0].excess).toBeCloseTo(9.8);
  expect(result.rows[0].drawdown).toBeCloseTo(-20);
});

it('excludes today and never shifts a horizon over a missing close', () => {
  expect(reviewReturns(stock,index,'000001',data[0].date,data[6].date,0).rows[0].status).toBe('pending');
  expect(reviewReturns({...stock,data:data.filter((_,i) => i !== 2)},index,...args).rows[0].status).toBe('gap');
  expect(reviewReturns({...stock,data:data.filter((_,i) => i !== 1)},index,...args).start).toBe(data[2].date);
});

it('rejects truncated, ambiguous and duplicate series', () => {
  expect(() => reviewReturns({...stock,data:data.slice(1)},index,...args)).toThrow();
  expect(() => reviewReturns(stock,{...index,stockName:'错误'},...args)).toThrow();
  expect(() => reviewReturns({...stock,data:[...data,data[2]]},index,...args)).toThrow();
});

it('counts the earliest view per shared start, separating ties, gaps and unavailable stocks', () => {
  const decision = {code:'000001',recordedAt:'2024-01-01T08:00:00Z',view:'above' as const};
  const report = summarizeDecisions([
    {...decision,view:'below',recordedAt:'2024-01-01T09:00:00Z'},decision,
    {...decision,code:'000002'}, {...decision,code:'000003'},
  ],new Map([[stock.stockCode,stock],['000002',{...stock,stockCode:'000002',data:data.filter((_,i)=>i!==3)}]]),
  index,'2025-01-01',0);
  expect(report).toMatchObject({duplicate:1,unavailable:1});
  expect(report.totals[0]).toMatchObject({ready:1,matched:1,gap:1});
  expect(report.totals[1]).toMatchObject({ready:1,matched:0,ties:1});
});

it('deduplicates different dates that share the next tradable close', () => {
  const entries = ['2024-01-01','2024-01-02'].map(day => ({
    code:stock.stockCode,recordedAt:day+'T00:00:00Z',view:'below' as const,
  }));
  const report = summarizeDecisions(entries,new Map([[stock.stockCode,{...stock,data:data.filter((_,i)=>i!==1)}]]),
    index,'2024-01-05',20);
  expect(report.duplicate).toBe(1);
  expect(report.totals.every(row => row.pending===1 && !row.ready)).toBe(true);
});
