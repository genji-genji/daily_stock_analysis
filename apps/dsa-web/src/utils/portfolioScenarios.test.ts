import { expect, it } from 'vitest';
import { comparePortfolio, readSnapshot, scenarioAmount, scenarioLoss, summarizeMatches, type Series } from './portfolioScenarios';

const portfolio = {codes: ['111111', '222222', '600001'], values: [100, 200, 300], cash: 100, limit: 20};

function series(n = 61): Series[] {
  return [...portfolio.codes, '000300'].map((code, k) => ({
    code, kind: k < 2 ? 'fund' : k === 2 ? 'stock' : 'index', name: code, source: 'fixture',
    prices: Array(n).fill(100),
    dates: Array.from({length:n}, (_, i) => new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10)),
  }));
}

it('rejects mismatched calendars, securities, invalid prices and overselling', () => {
  const run = (data: Series[]) => comparePortfolio(portfolio, data, [40, 0], 0.05, 0);
  const data = series();
  data[1].dates[10] = data[1].dates[11];
  expect(() => run(data)).toThrow();
  expect(() => run(series().reverse())).toThrow();
  const invalid = series();
  invalid.forEach(s => { s.dates[60] = '2024-02-31'; });
  expect(() => run(invalid)).toThrow();
  const broken = series();
  broken[0].prices[1] = NaN;
  expect(() => run(broken)).toThrow();
  expect(() => comparePortfolio(portfolio, series(), [110, 0], 0.05, 0)).toThrow();
});

it('does not hide a day-one breach even with full redemption and a later recovery', () => {
  const data = series();
  data[0].prices[1] = 70;
  const r = comparePortfolio(portfolio, data, [100, 200], 0.05, 0);
  expect(r.rows.map(v => v.breaches)).toEqual([1, 1, 1, 1]);
  expect(r.minFraction).toBeNull();
  expect(r.rows[1].recentEnd).toBeCloseTo(-30);
  expect(r.rows[0].recentEnd).toBe(0);
  expect(r.rows[3].neverTriggered).toBe(1);
});

it('compares all paths at the holding low without counting sales executed later', () => {
  const data = series();
  data[0].prices[1] = 105;
  data[0].prices[2] = 80;
  data[1].prices[2] = 90;
  data[2].prices[2] = 98;
  data[3].prices[2] = 101;
  data[1].prices[3] = 110;
  data[2].prices[10] = 90;
  data[0].prices[60] = 115;
  data[1].prices[60] = 105;
  const s = comparePortfolio(portfolio,data,[100,200],.05,.01).holdStress!;
  expect(s).toMatchObject({day:2,start:data[0].dates[0],trough:data[0].dates[2],end:data[0].dates[60]});
  s.moves.forEach((move,i) => expect(move).toBeCloseTo([-.2,-.1,-.02,.01][i]));
  expect(s.outcomes.map(o => o.mode)).toEqual(['hold','next','staged','rebound']);
  s.outcomes.forEach((o,i) => expect(o.atTrough).toBeCloseTo([-46,-4.05,-25.025,-46.8][i],6));
  expect(s.outcomes[0].pnl).toBeCloseTo(25);
  expect(s.outcomes[1].loss).toBeCloseTo(28.05);
  expect(s.outcomes[1].breached).toBe(true);
  expect(s.outcomes[3].pnl).toBeCloseTo(-22.8);
});

it('replaces all four paths together on a deeper loss, keeps the first tie and skips flat holds', () => {
  const data = series(65);
  const run = () => comparePortfolio(portfolio,data,[100,0],.05,.01);
  expect(run().holdStress).toBeNull();
  data[0].prices[1] = 90;
  data[0].prices.fill(125,2,5);
  data[0].prices[7] = data[0].prices[8] = 75;
  const r = run();
  const s = r.holdStress!;
  expect(s).toMatchObject({day:5,start:data[0].dates[2],trough:data[0].dates[7],end:data[0].dates[62]});
  expect(s.start).toBe(r.rows[0].worstStart);
  expect(s.outcomes).toHaveLength(4);
  expect(s.outcomes[0].atTrough).toBeCloseTo(-40);
  expect(s.outcomes[1].atTrough).toBeCloseTo(-1);
});

it('uses actual units, charges at execution and waits until after a fund-specific rebound', () => {
  const data = series();
  data[0].prices[1] = 105;
  data[0].prices[2] = 90;
  data[0].prices.fill(80, 3);
  data[1].prices.fill(90, 1);
  const r = comparePortfolio(portfolio, data, [100, 200], 0.05, 0.01);
  expect(r.rows[3].recentEnd).toBeCloseTo(-30.9);
  expect(r.rows[3].neverTriggered).toBe(0);
  expect(r.rows[1].recentEnd).toBeCloseTo(105 * 0.99 + 180 * 0.99 - 300);
  expect(r.rows[2].recentEnd).toBeCloseTo((105 + 80) * 0.495 + 180 * 0.99 - 300);
});

it('tracks losses from starting value and distinguishes the gain missed on up windows', () => {
  const data = series();
  data[0].prices[20] = 150;
  data[0].prices[60] = 120;
  const r = comparePortfolio(portfolio, data, [50, 0], 0.05, 0);
  expect(r.rows[0].worst).toBe(0);
  expect(r.rows[1].missedUpside).toBeCloseTo(10);
  expect(r.rows[1].savedDownside).toBeNull();
  expect(r.correlation).toBeNull();
  expect(r.rows[3].recentEnd).toBeCloseTo(10);
});

it('bounds the fraction on the entire path and freezes the earlier fit before validation', () => {
  const data = series(180);
  data[0].prices[179] = 50;
  const r = comparePortfolio(portfolio, data, [60, 0], 0.05, 0);
  expect(r.minFraction).toBeCloseTo(0.6);
  expect(r.validation).toMatchObject({fraction: 0, windows: 30, breaches: 1, worst: 50});
  expect(r.windows).toBe(120);
  expect(r.rows[1].breaches).toBe(0);
  expect(r.rows[1].savedDownside).toBeCloseTo(30);
  expect(r.asSevere).toBe(0);
});

it('keeps a hold exactly at the limit feasible when redemption fees make any cut worse', () => {
  const data = series(180);
  data[0].prices.fill(70,1);
  const r = comparePortfolio({...portfolio,limit:30}, data, [100,0], .05, .01);
  expect(r.rows[0].breaches).toBe(0);
  expect(r.rows[1].breaches).toBe(1);
  expect(r.minFraction).toBe(0);
  expect(r.validation.fraction).toBe(0);
  expect(r.validation.windows).toBe(30);
});

it('rechecks nearby cent pairs when rounding both cuts up would breach the loss limit', () => {
  const p = {...portfolio,values:[100,200,500.01]};
  const data = series();
  data[0].prices.fill(130,2);
  data[1].prices.fill(80,2);
  data[2].prices.fill(97,2);
  const r = comparePortfolio(p, data, [0,0], .05, 0);
  expect(r.minFraction).toBeCloseTo(.50003,10);
  expect(comparePortfolio(p,data,[50.01,100.01],.05,0).rows[1].breaches).toBe(1);
  expect(r.trialCuts).toEqual([50,100.01]);
  expect(comparePortfolio(p,data,r.trialCuts!,.05,0).rows[1].breaches).toBe(0);
});

it('withholds a preset when opposite constraints require a fraction of one cent', () => {
  const data = series();
  data[0].prices[2] = 80;
  data[0].prices[3] = 120;
  data[2].prices.fill(1000);
  data[2].prices[2] = 899.99;
  data[2].prices[3] = 700.01;
  const p = {...portfolio,values:[100,200,100]};
  const r = comparePortfolio(p,data,[0,0],.05,0);
  expect(r.minFraction).toBeCloseTo(.50005,10);
  expect(r.trialCuts).toBeNull();
  for (const amount of [50,50.01]) {
    expect(comparePortfolio(p,data,[amount,100],.05,0).rows[1].breaches).toBe(1);
  }
});

it('rounds half-cent NAV moves symmetrically across the display, all windows and matched samples', () => {
  for (const sign of [-1,1]) {
    const data = series(180);
    data[0].prices.fill(2);
    data[0].prices[119] = 2 + sign * 0.0001;
    const r = comparePortfolio(portfolio,data,[100,0],.05,0);
    // Only the first eligible matched window ends on the changed NAV.
    const sample = r.comparison.matches;
    expect(sample).toHaveLength(1);
    expect(scenarioAmount(sample[0].outcomes[0].pnl)).toBe(sign<0 ? '-0.01' : '0.01');
    expect(summarizeMatches(sample)[0].positive).toBe(sign>0 ? 1 : 0);
    expect(summarizeMatches(sample)[1]).toMatchObject({ahead:sign<0 ? 1 : 0, behind:sign>0 ? 1 : 0});
    expect(sign<0 ? r.down : r.up).toBe(1);
  }
  expect(scenarioAmount(-0.0049999)).toBe('0.00');
  expect(scenarioAmount(0.0049999)).toBe('0.00');
  expect(scenarioAmount(null)).toBe('—');
});

it('identifies breaches before rounding losses for display', () => {
  const data = series();
  const p = {...portfolio,limit:20.01};
  for (const [price,breaches,label] of [
    [79.99,0,'¥20.01'], [79.989,1,'> ¥20.01'], [79.98,1,'¥20.02'],
  ] as const) {
    data[0].prices[60]=price;
    const hold = comparePortfolio(p,data,[0,0],.05,0).rows[0];
    expect(hold.breaches).toBe(breaches);
    expect(scenarioLoss(hold.worst,p.limit)).toBe(label);
  }
});

it('treats balanced and sub-cent final results as ties for upside and downside groups', () => {
  const p = {...portfolio,values:[100,100,100]};
  for (const price of [90,90.001,89.999]) {
    const data = series();
    data[0].prices[60] = 110;
    data[1].prices[60] = price;
    const r = comparePortfolio(p,data,[50,0],.05,0);
    expect(r).toMatchObject({up:0,down:0,flat:1});
    expect(r.rows[1]).toMatchObject({missedUpside:null,savedDownside:null});
  }
});

it('reads only supported snapshot fields and preserves leading zeros', () => {
  const data = {currency:'CNY', cash: 2, additional_investment_loss_tolerance: 4, positions: [
    {type:'fund', code:'000011', value:4}, {type:'fund', code:'123456', value:2},
    {type:'stock', code:'600001', value:7},
  ]};
  expect(readSnapshot(JSON.stringify(data)).codes[0]).toBe('000011');
  expect(() => readSnapshot(JSON.stringify({...data,currency:'USD'}))).toThrow();
  expect(() => readSnapshot(JSON.stringify({...data,cash:null}))).toThrow();
});

it('reports within-year windows separately without dropping cross-year paths from the total', () => {
  const data = series(450);
  data[0].prices[449] = 50;
  const r = comparePortfolio(portfolio, data, [60, 0], 0.05, 0);
  expect(r.windows).toBe(390);
  expect(r.years).toMatchObject([
    {year:'2024', windows:306, breaches:[0, 0, 0, 0]},
    {year:'2025', windows:24, breaches:[1, 0, 0, 1]},
  ]);
  expect(r.years[1].worst[1]).toBeCloseTo(20);
});

it('keeps all outcomes before the reference block and spaces returns chronologically', () => {
  const data = series(600);
  for (const s of data) s.prices.fill(1.23);
  const r = comparePortfolio(portfolio, data, [50,100], .05, 0);
  const {matches, eligible, reference, overlapping} = r.comparison;
  expect(r.metrics.map(m => m.state)).toEqual(Array(4).fill('mixed'));
  expect(eligible).toBe(421);
  expect(matches).toHaveLength(421);
  expect(overlapping).toBe(60);
  expect(reference).toBe(data[0].dates[540]);
  expect(matches[0].start).toBe(data[0].dates[59]);
  expect(matches.at(-1)?.end).toBe(data[0].dates[539]);
  expect(matches.filter(w => w.spaced).map(w => w.start)).toEqual(
    Array.from({length:8}, (_,i) => data[0].dates[59+60*i]));
  expect(summarizeMatches(matches).every(v => v.ahead===0 && v.behind===0 && !v.breaches)).toBe(true);
});

it('matches each fund and index separately, never by subsequent P/L or by the stock', () => {
  const data = series(180);
  const run = () => comparePortfolio(portfolio, data, [50,100], .05, 0).comparison;
  data[0].prices = data[0].prices.map((_,i) => 300-i);
  data[1].prices = data[1].prices.map((_,i) => 100+i);
  data[3].prices = [...data[0].prices];
  expect(run().matches).toHaveLength(1);
  data[2].prices[60] = 50;
  data[2].prices[119] = 150;
  const {matches} = run();
  expect(matches).toHaveLength(1);
  expect(matches[0].outcomes[0]).toMatchObject({breached:true});
  expect(matches[0].outcomes[0].pnl).toBeGreaterThan(0);
  data[3].prices.fill(1,120);
  expect(run().matches).toHaveLength(0);
  data[3].prices = [...data[0].prices];
  data[1].prices.fill(1,120);
  expect(run().matches).toHaveLength(0);
  expect(comparePortfolio(portfolio, series(179), [50,100], .05, 0).comparison.eligible).toBe(0);
});

it('uses identical starts for fees, rebound timing, interim breaches and end comparisons', () => {
  const data = series(180);
  data[0].prices[60] = 105;
  data[0].prices[61] = 70;
  data[0].prices[119] = 120;
  const r = comparePortfolio(portfolio, data, [100,0], .05, .01);
  const {matches} = r.comparison;
  const [hold, next, staged, rebound] = matches[0].outcomes;
  expect(hold.loss).toBeCloseTo(30);
  expect(next.pnl).toBeCloseTo(3.95);
  expect(staged.pnl).toBeCloseTo(1.475);
  expect(rebound.pnl).toBeCloseTo(-30.7);
  expect(summarizeMatches(matches).map(v => [v.breaches,v.positive,v.behind,v.ahead]))
    .toEqual([[1,1,0,0],[0,1,1,0],[0,1,1,0],[1,0,1,0]]);
  data[0].prices[119] = 60;
  const changed = comparePortfolio(portfolio, data, [100,0], .05, .01).comparison;
  expect(summarizeMatches(changed.matches)[1].ahead).toBe(1);
});

it('reports losses touching the latest reference block separately from earlier matches', () => {
  const data = series(180);
  data[2].prices[120] = 75;
  const r = comparePortfolio(portfolio, data, [0,50], .05, 0);
  expect(r.comparison).toMatchObject({eligible:1,overlapping:60,overlappingBreaches:60});
  expect(r.comparison.matches[0].outcomes[0].breached).toBe(false);
  expect(r.rows[0].breaches).toBe(60);
});

it('counts both NAVs strictly down by index direction over the last 60 aligned changes', () => {
  const data = series(62);
  data.forEach(s => { s.prices[0] = 200; }); // Drop into the base date is outside the sample.
  data[0].prices.splice(57,5, 90,90,81,72.9,80);
  data[1].prices.splice(57,5, 95,90,81,72.9,40);
  data[2].prices[57] = 1;
  data[3].prices.splice(57,5, 90,89,90,90,91);
  const d = comparePortfolio(portfolio,data,[0,100],0.05,0.1).declines;
  expect(d.rows).toHaveLength(60);
  expect(d.rows[0]).toMatchObject({prior:data[0].dates[1],date:data[0].dates[2],pnl:0});
  expect(d.groups).toEqual([
    {sign:-1,count:2,both:1},{sign:1,count:2,both:1},{sign:0,count:56,both:1},
  ]);
  expect(d.both).toBe(3);
  expect(d.worst?.date).toBe(data[0].dates[59]);
  expect(d.worst?.pnl).toBeCloseTo(-30);
  expect(d.rows.at(-1)?.pnl).toBeLessThan(-30); // Just one fund fell.
  expect(d.rows.at(-1)?.both).toBe(false);
});

it('isolates the simulated starting values from the daily observations and the trading paths', () => {
  const data = series();
  data[0].prices.splice(59,2, 95,76);
  data[1].prices.splice(59,2, 80,76);
  const first = comparePortfolio(portfolio,data,[50,100],0.05,0).declines;
  const second = comparePortfolio({...portfolio,values:[300,100,600]},data,[0,50],0.2,0.1).declines;
  expect(first.worst?.date).toBe(data[0].dates[59]);
  expect(first.worst?.pnl).toBeCloseTo(-45);
  expect(second.worst?.date).toBe(data[0].dates[60]);
  expect(second.worst?.pnl).toBeCloseTo(-65);
  expect(first.groups).toEqual(second.groups);
  expect(first.groups.map(g=>g.count)).toEqual([0,0,60]);
});

it('preserves an empty co-decline sample without treating flat NAV days as negative', () => {
  const data = series();
  data[0].prices[60] = 90;
  data[3].prices[60] = 99;
  const study = comparePortfolio(portfolio,data,[50,0],0.1,0);
  expect(study.correlation).toBeNull();
  expect(study.declines).toMatchObject({worst:null,both:0});
  expect(study.declines.groups[0]).toEqual({sign:-1,count:1,both:0});
  expect(study.declines.groups[1]).toEqual({sign:1,count:0,both:0});
});
