import { peakToTrough } from './pricePath';
import type { Portfolio, Series } from './portfolioScenarios';

export interface FundItem {
  code: string;
  name: string;
  weight: number; // percentage of the fund's NAV
}

export interface FundDisclosure {
  code: string;
  name: string;
  period: string;
  checked: string;
  stocks: FundItem[];
  total: number;
  industries: FundItem[] | null;
  profile: {benchmark:string; dividends:string} | null;
  teams: {team:string; start:string; end:string|null}[] | null;
}

export function verifyDisclosure(d: FundDisclosure, code: string, today: string) {
  const distinct = (rows: FundItem[]) => new Set(rows.map(x => x.code)).size === rows.length &&
    rows.every(x => x.code && x.name && Number.isFinite(x.weight) && x.weight >= 0 && x.weight <= 100);
  if (d.code !== code || !d.name || !/^\d{4}-(03-31|06-30|09-30|12-31)$/.test(d.period) ||
      !Number.isFinite(Date.parse(d.checked)) || d.period >= d.checked.slice(0, 10) ||
      d.checked.slice(0, 10) > today || !Number.isFinite(d.total) || d.total <= 0 || d.total > 100 ||
      d.stocks.length !== 10 || !distinct(d.stocks) || d.stocks.some(s => !/^\d{6}$/.test(s.code)) ||
      Math.abs(d.stocks.reduce((sum, s) => sum + s.weight, 0) - d.total) > 0.050001 ||
      (d.industries && (!d.industries.length || !distinct(d.industries))))
    throw new Error('Unverified fund data');
  return d;
}

function intersection(a: FundItem[], b: FundItem[]) {
  return a.flatMap(left => {
    const right = b.find(item => item.code === left.code);
    if (!right) return [];
    return [{code: left.code, name: left.name, left: left.weight, right: right.weight,
      smaller: Math.min(left.weight, right.weight)}];
  });
}

export function compareFunds(a: FundDisclosure, b: FundDisclosure, origin?: Portfolio) {
  if (a.code === b.code || a.period !== b.period) return null;
  const stocks = intersection(a.stocks, b.stocks);
  const conflicting = a.industries?.some(x => b.industries?.some(y => x.code === y.code && x.name !== y.name));
  const sectors = a.industries && b.industries && !conflicting
    ? intersection(a.industries, b.industries).filter(x => x.smaller > 0).sort((x,y) => y.smaller - x.smaller)
    : null;
  const main = sectors?.[0];
  const matched = origin && origin.codes[0] === a.code && origin.codes[1] === b.code ? origin : null;
  const total = matched ? matched.values.reduce((s,x) => s+x, matched.cash) : 0;
  // The numerator deliberately excludes direct shares. Their industry is unknown.
  const viaFunds = main && matched && total > 0
    ? (matched.values[0] * main.left + matched.values[1] * main.right) / total : null;
  return {
    stocks, overlap: stocks.reduce((s,x) => s+x.smaller, 0), sectors, viaFunds,
    direct: matched ? [a,b].filter(d => d.stocks.some(s => s.code === matched.codes[2])).map(d => d.name) : null,
  };
}


// Percentage points, not a forecast or a reconstruction of purchase prices.
export function returnToBase(holdingPct: number | null) {
  if (holdingPct === null || !(holdingPct < 0 && holdingPct > -100)) return null;
  return -100 * holdingPct / (100 + holdingPct);
}

// A separate dated observation. Never add it to the aligned scenario or drawdown history.
export type FundSeries = Series & {nav_check?: {
  date:string; checked:string; status:'observed'|'missing'|'distribution'|'invalid'; value?:number;
} | null};

function afterClose(check: FundSeries['nav_check'], today: string, previous: number) {
  if (!check || check.date !== today || typeof check.checked !== 'string'
      || check.checked.slice(0,10) !== today || !/^\d{4}-\d{2}-\d{2}T(?:1[5-9]|2[0-3]):[0-5]\d:[0-5]\d\+08:00$/.test(check.checked)
      || !Number.isFinite(Date.parse(check.checked)) || Date.parse(check.checked) > Date.now()) return null;
  const checked = check.checked.slice(11,16);
  const {status,value} = check;
  if (status === 'missing' || status === 'distribution') return {checked,status} as const;
  if (status === 'observed' && typeof value === 'number' && value > 0) {
    const move = 100 * (value / previous - 1);
    if (Number.isFinite(move)) return {checked,status,value,move} as const;
  }
  return {checked,status:'invalid'} as const;
}

export function fundDrawdown(data: FundSeries, code: string, today: string) {
  const {prices, dates, source, name} = data;
  if (data.kind !== 'fund' || data.code !== code || !name || !source ||
      !Array.isArray(prices) || !Array.isArray(dates) || prices.length !== 600 || dates.length !== prices.length ||
      prices.some(x => !Number.isFinite(x) || x <= 0) ||
      dates.some((day,i) => typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10) !== day ||
        day >= today || (i > 0 && day <= dates[i-1]))) {
    throw new Error('Unverified NAV series');
  }
  // 60 one-session returns need 61 observations. The high must precede the low.
  const nav = prices.slice(-61);
  const days = dates.slice(-61);
  const {high, worst:episode} = peakToTrough(nav);
  const back = episode ? nav.findIndex((v,i) => i > episode.trough && v >= nav[episode.peak]) : -1;
  const last = nav.length - 1;
  return {
    code, name, source, first:days[0], last:days[last], value:nav[last],
    afterClose:afterClose(data.nav_check, today, nav[last]), checkedDay:today,
    peakDate:days[high], peak:nav[high], below:100 * (1 - nav[last] / nav[high]),
    needed:100 * (nav[high] / nav[last] - 1), move20:100 * (nav[last] / nav[last-20] - 1),
    worst:episode && {
      peak:days[episode.peak], trough:days[episode.trough], drop:100 * episode.drop,
      recovered:back >= 0 ? days[back] : null,
    },
  };
}
