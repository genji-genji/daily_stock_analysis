// Keep full precision. Ignore only the floating-point noise from summing
// up to 60 positive values, as in the index replay and backfilled reports.
export function compareWithAverage(value: number, average: number) {
  const tolerance = Math.max(value, average) * Number.EPSILON * 64;
  return Math.abs(value - average) <= tolerance ? 0 : Math.sign(value - average);
}

// Callers validate the daily series. Never read past the selected close.
export function movingAveragesAt(prices: number[], index: number) {
  if (index < 59 || index >= prices.length) throw new Error('Need 60 closes through the observation');
  const mean = (n: number) => prices.slice(index + 1 - n, index + 1).reduce((a,b) => a+b, 0) / n;
  const ma20 = mean(20), ma60 = mean(60);
  const fast = compareWithAverage(prices[index], ma20);
  const slow = compareWithAverage(ma20, ma60);
  const state = fast > 0 && slow > 0 ? 'rising' : fast < 0 && slow < 0 ? 'falling' : 'mixed';
  return {ma20, ma60, state} as const;
}
