import { expect, it } from 'vitest';
import { comparePortfolio, readSnapshot, type Series } from './portfolioScenarios';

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
