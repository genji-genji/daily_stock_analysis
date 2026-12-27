// Explicit extension keeps the same rules usable directly in offline Node checks.
import { movingAveragesAt } from './movingAverages.ts';

export interface Series {
  code: string;
  kind: 'fund' | 'stock' | 'index';
  name: string;
  source: string;
  dates: string[];
  prices: number[];
}

export interface Portfolio {
  codes: string[];
  values: number[];
  cash: number;
  limit: number;
}

export function checkPortfolio(p: Portfolio) {
  if (p.codes.length !== 3 || p.codes[0] === p.codes[1] ||
      !p.codes.every(c => typeof c === 'string' && /^[0-9]{6}$/.test(c)) ||
      !/^(?:60[0135]|688|00[0123]|30[01])/.test(p.codes[2]) ||
      p.values.length !== 3 || !p.values.every(v => Number.isFinite(v) && v > 0) ||
      !Number.isFinite(p.cash) || p.cash < 0 || !Number.isFinite(p.limit) || p.limit <= 0)
    throw new Error('Invalid portfolio');
}

export interface Snapshot extends Portfolio {
  labels: {name:string; returnPct:number|null; profit:number|null}[];
  date: string;
  months: number | null;
  expenses: number | null;
  reserve: number | null;
  alerts: number[];
}

export function readSnapshot(raw: string): Snapshot {
  const data = JSON.parse(raw.replace(/^\uFEFF/, ''));
  const positions = data.positions;
  if (!Array.isArray(positions) || positions.length !== 3 ||
      (data.currency != null && data.currency !== 'CNY') ||
      positions.some((row, i) => row.type !== (i === 2 ? 'stock' : 'fund')))
    throw new Error('Unexpected positions or currency');
  const result: Snapshot = { codes: positions.map(r => r.code), values: positions.map(r => r.value),
    labels: positions.map(row => ({
      name: typeof row.name === 'string' ? row.name.trim() : '',
      returnPct: Number.isFinite(row.holding_return_pct) ? row.holding_return_pct : null,
      profit: Number.isFinite(row.holding_profit) ? row.holding_profit : null,
    })),
    cash: data.cash, limit: data.additional_investment_loss_tolerance,
    date: data.valuation_date ?? '', months: data.stress_horizon_months ?? null,
    expenses: data.monthly_essential_expenses ?? null, reserve: data.illustrative_reserve_months ?? null,
    alerts: data.illustrative_warning_levels ?? [],
  };
  checkPortfolio(result);
  const currencyValues = [...result.values, result.cash, result.limit];
  if (data.total_savings != null) currencyValues.push(data.total_savings);
  if (currencyValues.some(v => !Number.isSafeInteger(Math.round(v * 100)) || Math.round(v * 100) / 100 !== v))
    throw new Error('Expected amounts in whole cents');
  const total = result.values.reduce((sum, value) => sum + Math.round(value * 100), Math.round(result.cash * 100));
  if (!Number.isSafeInteger(total) ||
      (data.total_savings != null && Math.round(data.total_savings * 100) !== total) ||
      (result.date !== '' && (typeof result.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(result.date) ||
        !Number.isFinite(Date.parse(result.date)) || new Date(result.date).toISOString().slice(0,10) !== result.date)) ||
      (result.months !== null && (!Number.isInteger(result.months) || result.months < 1 || result.months > 1200)) ||
      [result.expenses, result.reserve].some(x => x !== null && (!Number.isFinite(x) || x < 0)) ||
      !Array.isArray(result.alerts) || result.alerts.some(x => !Number.isFinite(x) || x <= 0))
    throw new Error('Inconsistent snapshot');
  return result;
}

const horizon = 60;
const mean = (a: number[]) => a.reduce((v, x) => v + x, 0) / a.length;
const change = (p: number[], i: number, n: number) => p[i] / p[i - n] - 1;

function centered(moves: number[]) {
  const avg = mean(moves);
  return moves.map(v => v - avg);
}

const dot = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i], 0);

// Use the same 61 aligned observations for correlation and all 60 day pairs.
// Each hypothetical day starts from the input values, independent of prior days.
function fundDays(dates: string[], prices: number[][], values: number[]) {
  const rows = dates.slice(-horizon).map((date, j) => {
    const i = dates.length - horizon + j;
    const left = change(prices[0], i, 1), right = change(prices[1], i, 1);
    const market = change(prices[3], i, 1);
    return {date, prior: dates[i-1], left, right, market, both: left < 0 && right < 0,
      pnl: left * values[0] + right * values[1]};
  });
  const a = centered(rows.map(x => x.left)), b = centered(rows.map(x => x.right));
  const denom = Math.sqrt(dot(a, a) * dot(b, b));
  const worst = rows.reduce<typeof rows[number] | null>((low, row) =>
    row.both && (!low || row.pnl < low.pnl) ? row : low, null);
  const groups = ([-1,1,0] as const).map(sign => {
    const days = rows.filter(row => Math.sign(row.market) === sign);
    return {sign, count:days.length, both:days.filter(row => row.both).length};
  });
  return {
    correlation: denom ? dot(a, b) / denom : null,
    declines: {rows, groups, worst, both:rows.filter(row => row.both).length},
  };
}

const modes = ['hold', 'next', 'staged', 'rebound'] as const;
type Mode = typeof modes[number];

type MatchedWindow = {
  start: string;
  end: string;
  spaced: boolean;
  outcomes: {mode: Mode; loss: number; pnl: number; breached: boolean}[];
};

export function summarizeMatches(windows: MatchedWindow[]) {
  return modes.map((mode, k) => {
    let breaches = 0, worst = 0, ahead = 0, behind = 0, positive = 0;
    for (const window of windows) {
      const outcome = window.outcomes[k];
      if (outcome.breached) breaches++;
      worst = Math.max(worst, outcome.loss);
      const cents = Math.round(outcome.pnl * 100);
      const hold = Math.round(window.outcomes[0].pnl * 100);
      if (cents > hold) ahead++;
      if (cents < hold) behind++;
      if (cents > 0) positive++;
    }
    return {mode, breaches, worst, ahead, behind, positive};
  });
}

// Signal at close t is actionable only at t+1. The amount specifies a fraction
// of starting units, so proceeds change with the actual execution price.
function sales(mode: Mode, prices: number[], start: number, trigger: number) {
  if (mode === 'hold') return [];
  if (mode === 'next') return [[1, 1]];
  if (mode === 'staged') return [[1, 0.5], [21, 0.5]];
  for (let d = 1; d <= 20; d++) {
    if (prices[start + d] >= prices[start] * (1 + trigger) - 1e-10) return [[d + 1, 1]];
  }
  return [];
}

export function comparePortfolio(p: Portfolio, data: Series[], amounts: number[], trigger: number, fee: number) {
  checkPortfolio(p);
  if (amounts.length !== 2 || amounts.some((v, k) => !Number.isFinite(v) || v < 0 || v > p.values[k]) ||
      !(trigger > 0 && Number.isFinite(trigger) && fee >= 0 && fee < 1))
    throw new Error('Invalid scenario');
  const dates = data[0].dates;
  const last = dates.length - 1;
  const codes = [...p.codes, '000300'];
  if (last < horizon || data.length !== 4 ||
    dates.some(day => typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10) !== day) ||
    data.some((s, i) =>
    s.kind !== ['fund', 'fund', 'stock', 'index'][i] || s.code !== codes[i] ||
    s.prices.length !== dates.length || s.dates.length !== dates.length ||
    s.dates.some((d, k) => d !== dates[k] || (k > 0 && d <= dates[k - 1])) ||
    s.prices.some(v => !Number.isFinite(v) || v <= 0))) throw new Error('Series mismatch');

  const prices = data.map(s => s.prices);
  const averages = prices.map(a => movingAveragesAt(a, last));
  const states = averages.map(a => a.state);
  const metrics = data.map(({prices: a, code, name, source}, k) => ({
    code, name, source, price: a[last], ...averages[k],
    move20: change(a, last, 20), move60: change(a, last, 60), weak: states[k] === 'falling',
    impact: k < 3 ? change(a, last, 60) * p.values[k] : null,
  }));
  const summaries = modes.map(mode => ({
    mode, worst: 0, worstStart: '', breaches: 0, recentLoss: 0, recentEnd: 0,
    missedUpside: 0, savedDownside: 0, neverTriggered: 0,
  }));
  const years = new Map<string, {windows: number; breaches: number[]; worst: number[]}>();
  let up = 0, down = 0, weakWindows = 0, weakWins = 0, asSevere = 0;
  // Intersect the feasible fractions for every path and every intermediate
  // close. A later sale cannot repair a breach at the first close.
  let lower = 0, upper = 1;
  const split = Math.floor(dates.length / 2);
  const validation = {
    through: dates[split - 1], fraction: null as number | null,
    windows: 0, breaches: 0, worst: 0,
  };
  const windows = dates.length - horizon;
  // Use only the two funds and CSI 300 to match starting conditions. Keep
  // the last 60 observations entirely outside the historical outcomes.
  const matches: MatchedWindow[] = [];
  const referenceStart = dates.length - horizon;
  let eligible = 0, nextSpaced = 0, overlapping = 0, overlappingBreaches = 0;
  for (let start = 0; start < windows; start++) {
    const year = dates[start].slice(0, 4);
    const withinYear = dates[start + horizon].startsWith(year);
    const group = years.get(year) ?? {windows: 0, breaches: modes.map(() => 0), worst: modes.map(() => 0)};
    if (withinYear) {
      group.windows++;
      years.set(year, group);
    }
    const order = start >= 59 ? [0, 1, 3].map(k => movingAveragesAt(prices[k], start).state) : [];
    const allWeak = order.length > 0 && order.every(v => v === 'falling');
    const similar = order[0] === states[0] && order[1] === states[1] && order[2] === states[3];
    let match: MatchedWindow | undefined;
    if (order.length && start + horizon < referenceStart) {
      eligible++;
      if (similar) {
        match = {start: dates[start], end: dates[start + horizon], spaced: start >= nextSpaced, outcomes: []};
        if (match.spaced) nextSpaced = start + horizon;
        matches.push(match);
      }
    }
    if (start >= horizon && [0, 1].every(k => change(prices[k], start, horizon) <= metrics[k].move60))
      asSevere++;
    let holdEnd = 0;
    for (const [modeIndex, row] of summaries.entries()) {
      const trades = amounts.map((v, k) => v ? sales(row.mode, prices[k], start, trigger) : []);
      if (row.mode === 'rebound' && !trades.some(t => t.length)) row.neverTriggered++;
      let loss = 0, pnl = 0, validationLoss = 0;
      for (let d = 1; d <= horizon; d++) {
        const ratio = (k: number, day: number) => prices[k][start + day] / prices[k][start];
        pnl = p.values.reduce((sum, v, k) => sum + v * (ratio(k, d) - 1), 0);
        if (row.mode === 'hold') {
          const delta = [0, 1].reduce((sum, k) =>
            sum + p.values[k] * (ratio(k, 1) * (1 - fee) - ratio(k, d)), 0);
          if (start >= split && validation.fraction !== null)
            validationLoss = Math.max(validationLoss, -pnl - validation.fraction * delta);
          const gap = -p.limit - pnl;
          if (delta > 0) lower = Math.max(lower, gap / delta);
          else if (delta < 0) upper = Math.min(upper, gap / delta);
          else if (gap > 1e-7) lower = Infinity;
        }
        trades.forEach((orders, k) => {
          for (const [day, fraction] of orders) {
            if (d >= day) pnl += amounts[k] * fraction * (ratio(k, day) * (1 - fee) - ratio(k, d));
          }
        });
        loss = Math.max(loss, -pnl);
      }
      if (row.mode === 'hold') {
        // Freeze the fraction before seeing any of the test period.
        // Windows straddling the split are excluded from both halves.
        if (start + horizon === split - 1 && lower <= upper) validation.fraction = lower;
        if (start >= split && validation.fraction !== null) {
          validation.windows++;
          validation.worst = Math.max(validation.worst, validationLoss);
          if (validationLoss > p.limit + 1e-7) validation.breaches++;
        }
        holdEnd = pnl;
        if (pnl > 0) up++;
        if (pnl < 0) down++;
        if (allWeak) {
          weakWindows++;
          if (pnl > 0) weakWins++;
        }
      }
      if (holdEnd > 0) row.missedUpside += holdEnd - pnl;
      if (holdEnd < 0) row.savedDownside += pnl - holdEnd;
      const breached = loss > p.limit + 1e-7;
      match?.outcomes.push({mode: row.mode, loss, pnl, breached});
      if (similar && !match && row.mode === 'hold') {
        overlapping++;
        if (breached) overlappingBreaches++;
      }
      if (loss > row.worst) { row.worst = loss; row.worstStart = dates[start]; }
      if (breached) row.breaches++;
      if (withinYear) {
        group.worst[modeIndex] = Math.max(group.worst[modeIndex], loss);
        if (breached) group.breaches[modeIndex]++;
      }
      if (start === windows - 1) { row.recentLoss = loss; row.recentEnd = pnl; }
    }
  }
  return {
    first: dates[0], last: dates[last], windows, metrics, weakWindows, weakWins, asSevere, up, down,
    comparison: {eligible, matches, reference: dates[referenceStart], cuts: [...amounts], trigger, fee,
      overlapping, overlappingBreaches},
    ...fundDays(dates, prices, p.values),
    minFraction: lower <= upper ? lower : null, validation,
    years: Array.from(years, ([year, values]) => ({year, ...values})),
    rows: summaries.map(row => ({ ...row, missedUpside: up ? row.missedUpside / up : null,
      savedDownside: down ? row.savedDownside / down : null })),
  };
}
