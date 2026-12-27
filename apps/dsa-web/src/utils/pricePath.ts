// The peak must precede the trough. Keep the first worst decline and the
// most recent occurrence of its high, just as in the fund NAV review.
export function peakToTrough(values: number[]) {
  if (!values.length || values.some(v => !Number.isFinite(v) || v <= 0))
    throw new Error('Invalid price path');
  let high = 0;
  let worst: {peak:number; trough:number; drop:number} | null = null;
  for (let i = 1; i < values.length; i++) {
    if (values[i] >= values[high]) high = i;
    const drop = 1 - values[i] / values[high];
    if (drop > (worst?.drop ?? 0)) worst = {peak:high, trough:i, drop};
  }
  return {high, worst};
}

// Fixed initial units, no rebalancing, cash earns zero. The starting close is
// observation zero and only the 20 subsequent closes belong to this exercise.
export function practicePath(closes:number[], weight:number) {
  if (closes.length !== 21 || !Number.isFinite(weight) || weight < 0 || weight > 1)
    throw new Error('Invalid practice inputs');
  if (closes.some(v => !Number.isFinite(v) || v <= 0)) throw new Error('Invalid closes');
  const prices = closes.map(close => close / closes[0]);
  const values = prices.map(price => (1 - weight) + weight * price);
  const {worst} = peakToTrough(values);
  const low = values.indexOf(Math.min(...values));
  return {
    prices, values, worst, low, loss:1-values[low], change:values[20]-1,
  };
}
