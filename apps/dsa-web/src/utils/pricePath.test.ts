import { expect, it } from 'vitest';
import { peakToTrough, practicePath } from './pricePath';

it('measures loss from the observation and drawdown from an earlier high', () => {
  const closes = [100, 120, 90, ...Array(18).fill(105)];
  const full = practicePath(closes,1);
  expect(full.change).toBeCloseTo(.05);
  expect(full.loss).toBeCloseTo(.10);
  expect(full.low).toBe(2);
  expect(full.worst).toMatchObject({peak:1, trough:2, drop:.25});
  const half = practicePath(closes,.5);
  expect(half.loss).toBeCloseTo(.05);
  expect(half.change).toBeCloseTo(.025);
  expect(half.worst?.drop).toBeCloseTo(15/110);
  expect(half.values[20]).toBeCloseTo(1.025);
});

it('can stay above cost while falling from a later high and handles pure cash', () => {
  const closes = [100, 150, ...Array(19).fill(120)];
  const full = practicePath(closes,1);
  expect(full.loss).toBe(0);
  expect(full.worst?.drop).toBeCloseTo(.2);
  expect(practicePath(closes,0)).toMatchObject({loss:0,change:0,worst:null});
  expect(practicePath(Array(21).fill(1),1).worst).toBeNull();
});

it('requires a prior high and uses the last equal high before the first worst drop', () => {
  expect(peakToTrough([40,100,100,75,120,90])).toEqual({
    high:4, worst:{peak:2,trough:3,drop:.25},
  });
  expect(peakToTrough([50,70,90]).worst).toBeNull();
});

it('keeps the assessment to exactly 20 later closes and rejects unsupported weights', () => {
  const values = Array(21).fill(1);
  for (const weight of [-.01, 1.01, NaN]) expect(() => practicePath(values,weight)).toThrow();
  for (const row of [values.slice(1), [...values,1], [0,...values.slice(1)], [NaN,...values.slice(1)]])
    expect(() => practicePath(row,.5)).toThrow();
});
