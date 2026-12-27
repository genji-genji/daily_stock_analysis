import {expect, it} from 'vitest';
import {compareFunds, verifyDisclosure, type FundDisclosure} from './fundComparison';

const portfolio = {codes:['111111','222222','600011'], values:[120,180,40], cash:60, limit:50};
const today = '2025-02-01';
function example(k:number):FundDisclosure {
  return {
    code:portfolio.codes[k], period:'2024-12-31', checked:'2025-01-25T13:17:30+08:00',
    name:'虚构样例', total:10, profile:null, teams:null,
    stocks:Array.from({length:10},(_,i)=>({code:String(600010 + k * 10 + i), name:'例'+i, weight:1})),
    industries:[{code:'X',name:'甲类',weight:k ? 40 : 65}, {code:'Z',name:'乙类',weight:k ? 55 : 5}],
  };
}

it('separates industry concentration from overlap and includes cash in the denominator',()=>{
  const result = compareFunds(example(0), example(1), portfolio);
  expect(result?.stocks).toHaveLength(0);
  expect(result?.overlap).toBe(0);
  expect(result?.sectors?.[0].name).toBe('甲类');
  expect(result?.viaFunds).toBeCloseTo(37.5);
  expect(result?.direct).toEqual(['虚构样例']);
});

it('matches stock codes despite name changes and sums the smaller published weights',()=>{
  const right = example(1);
  right.stocks[3] = {code:'600011', name:'更名', weight:0.75};
  right.stocks[4] = {code:'600012', name:'更名二', weight:1.25};
  const r = compareFunds(example(0),right);
  expect(r?.overlap).toBe(1.75);
  expect(r?.stocks).toHaveLength(2);
  expect(r?.viaFunds).toBeNull();
});

it('refuses mismatched periods and avoids carrying unrelated snapshot weights into the result',()=>{
  const a=example(0), b=example(1);
  expect(compareFunds(a,{...b,period:'2024-09-30'})).toBeNull();
  expect(compareFunds(a,a)).toBeNull();
  expect(compareFunds(b,a,portfolio)?.viaFunds).toBeNull();
  expect(compareFunds(a,{...b,industries:null},portfolio)?.sectors).toBeNull();
  expect(compareFunds(a,{...b,industries:[{code:'X', name:'不同口径', weight:9}]},portfolio)?.sectors).toBeNull();
  expect(compareFunds(a,{...b,industries:[]},portfolio)?.viaFunds).toBeNull();
});

it('rejects wrong funds, future dates, missing stocks, duplicate rows and incorrect totals',()=>{
  const d=example(0);
  expect(verifyDisclosure(d,d.code,today)).toBe(d);
  for (const changed of [
    {code:'333333'}, {period:'2025-03-31'}, {checked:'2025-02-21'}, {stocks:d.stocks.slice(1)},
    {stocks:Array(10).fill(d.stocks[0])}, {total:12}, {industries:[{code:'C',name:'X',weight:Infinity}]},
  ]) expect(()=>verifyDisclosure({...d,...changed},d.code,today)).toThrow();
});
