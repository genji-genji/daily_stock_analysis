import type { Portfolio } from './portfolioScenarios';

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
