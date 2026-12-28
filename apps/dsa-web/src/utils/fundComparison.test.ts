import {expect, it, vi} from 'vitest';
import {compareFunds, fundDrawdown, returnToBase, verifyDisclosure, type FundDisclosure} from './fundComparison';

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
  expect(r?.exposure).toBeNull();
});

it('counts the direct holding once and adds both reported amounts before computing asset shares',()=>{
  const right = example(1);
  right.stocks[0] = {code:'600011', name:'更名', weight:0.75};
  right.stocks[1].weight=1.25;
  right.industries=null;
  const e = compareFunds(example(0),right,portfolio)!.exposure!;
  expect(e.rows).toHaveLength(19);
  expect(e.rows[0]).toMatchObject({code:'600011',name:'例1 / 更名',left:1.2,right:1.35,direct:40});
  expect(e.rows[0].amount).toBeCloseTo(42.55);
  expect(e.rows[0].share).toBeCloseTo(10.6375);
  expect(e.rows[1]).toMatchObject({code:'600021',left:null,right:2.25,direct:0});
  expect(e.total).toBe(400);
  expect(e.coverage).toBeCloseTo(17.5);
});

it('keeps a direct-only stock and unknown fund positions distinct and sorts by amount',()=>{
  const p={...portfolio,codes:['111111','222222','600999'],values:[120,180,1]};
  const a=example(0), b=example(1);
  const e=compareFunds(a,b,p)!.exposure!;
  expect(e.rows).toHaveLength(21);
  expect(e.rows[0]).toMatchObject({code:'600020',left:null,right:1.8,direct:0});
  expect(e.rows.at(-1)).toMatchObject({code:'600999',left:null,right:null,direct:1,amount:1});
  expect(e.coverage).toBeCloseTo(100*31/361);
  expect(compareFunds(b,a,p)?.exposure).toBeNull();
  a.stocks.forEach(s=>{s.weight=10;});
  a.stocks[0].weight=10.01;
  a.total=100;
  expect(compareFunds(a,b,p)?.exposure).toBeNull();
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

function daily() {
  return {
    kind:'fund' as const, source:'fixture', name:'Example', code:'111111',
    dates:Array.from({length:600},(_,i) => new Date(Date.UTC(2023,0,i+1)).toISOString().slice(0,10)),
    prices:Array<number>(600).fill(100),
  };
}

it('uses the first subsequent recovery of the worst episode, even with a higher later peak', () => {
  const d = daily();
  d.prices[538] = 900; // Excluded from the last 60 intervals.
  d.prices[539] = 125;
  d.prices[542] = 75;
  d.prices[544] = 125;
  d.prices.fill(150,590);
  d.prices[599] = 120;
  const r = fundDrawdown(d,d.code,today);
  expect(r.worst).toEqual({peak:d.dates[539], trough:d.dates[542], drop:40, recovered:d.dates[544]});
  expect(r.peakDate).toBe(d.dates[598]);
  expect(r.below).toBeCloseTo(20);
  expect(r.needed).toBeCloseTo(25);
  expect(r.move20).toBeCloseTo(20);
});

it('does not match a trough to a later high or call a partial bounce a full recovery', () => {
  const d = daily();
  d.prices[539] = 30;
  d.prices[598] = 60;
  d.prices[599] = 80;
  const r = fundDrawdown(d,d.code,today);
  expect(r.worst).toEqual({peak:d.dates[597], trough:d.dates[598], drop:40, recovered:null});
  expect(r.needed).toBeCloseTo(25);
  d.prices.fill(100);
  expect(fundDrawdown(d,d.code,today)).toMatchObject({worst:null, below:0, needed:0});
});

it('isolates dated after-close NAV from the previous window, including a new low', () => {
  const prices = daily();
  const date = '2025-01-06';
  prices.dates[599] = '2025-01-03';
  const nav_check = {date, checked:date+'T17:00:00+08:00', status:'observed' as const, value:70};
  const result = fundDrawdown({...prices,nav_check},prices.code,date);
  expect(result.afterClose).toMatchObject({status:'observed',value:70,checked:'17:00'});
  if (result.afterClose?.status !== 'observed') throw Error('Missing NAV');
  expect(result.afterClose.move).toBeCloseTo(-30);
  expect(result).toMatchObject({last:'2025-01-03',value:100,worst:null,move20:0,below:0});
  expect(prices.prices).toHaveLength(600);
  expect(prices.prices.at(-1)).toBe(100);
});

it('withholds early, future, missing, flagged or invalid NAV updates and retains the historical window', () => {
  const d = daily();
  const date = '2025-01-06';
  const check = {date, checked:date+'T18:30:00+08:00', status:'observed' as const, value:95};
  const clock = vi.spyOn(Date,'now').mockReturnValue(Date.parse(check.checked));
  try {
    for (const change of [
      {date:'2025-01-03'}, {checked:'2025-01-06T14:59:59+08:00'},
      {checked:'2025-01-06T18:30:01+08:00'}, {checked:'2025-01-06T17:00:00Z'},
    ]) expect(fundDrawdown({...d,nav_check:{...check,...change}},d.code,date).afterClose).toBeNull();
    for (const status of ['distribution','missing','invalid'] as const) {
      const r = fundDrawdown({...d,nav_check:{...check,status}},d.code,date);
      expect(r.afterClose).toEqual({checked:'18:30',status});
      expect(r.value).toBe(100);
    }
    for (const value of [0,-2,NaN,Infinity,undefined]) {
      const r = fundDrawdown({...d,nav_check:{...check,value}},d.code,date);
      expect(r.afterClose?.status).toBe('invalid');
    }
  } finally { clock.mockRestore(); }
});

it('keeps simple reported loss arithmetic independent of market NAV history', () => {
  expect(returnToBase(-20)).toBeCloseTo(25);
  for (const value of [null,NaN,-101,-100,0,3]) expect(returnToBase(value)).toBeNull();
});

it('rejects misidentified, unfinished or corrupted series', () => {
  const d = daily();
  for (const invalid of [
    {code:'222222'}, {kind:'stock' as const}, {dates:d.dates.slice(1)}, {source:''},
    {dates:[...d.dates.slice(0,-1),today]}, {dates:[...d.dates.slice(0,-1),d.dates[598]]},
    {dates:[...d.dates.slice(0,-1),'2024-11-31']}, {prices:[...d.prices.slice(0,-1),0]},
  ]) expect(() => fundDrawdown({...d,...invalid},d.code,today)).toThrow();
});
