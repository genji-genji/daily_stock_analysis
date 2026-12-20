import { expect, it } from 'vitest';
import { reviewReturns } from './decisionReview';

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
