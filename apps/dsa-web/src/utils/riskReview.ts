import type { PortfolioSnapshotResponse } from '../types/portfolio';
import type { Snapshot } from './portfolioScenarios';

// Keep cash-only accounts, conflicting totals and incomplete responses visible.
export function isEmptyLedger(p?: PortfolioSnapshotResponse | null) {
  return p?.dataQuality === 'ok' && !p.limitations?.length && p.accountCount === 0 &&
    p.accounts.length === 0 && p.totalCash === 0 && p.totalMarketValue === 0 &&
    p.totalEquity === 0 && p.unrealizedPnl === 0 && p.realizedPnl === 0 &&
    p.taxTotal === 0 && p.feeTotal === 0;
}

export function startReview(origin: Snapshot) {
  return {
    origin,
    start: origin.date, asOf: '', total: '', inflow: '', outflow: '',
    expenses: origin.expenses?.toString() ?? '', reserve: origin.reserve?.toString() ?? '',
    levels: origin.alerts.join(', '),
  };
}
export type RiskReview = ReturnType<typeof startReview>;

function amount(text: string) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(text.trim())) return null;
  const cents = Math.round(Number(text) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

function validDate(day: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day;
}

// Calendar anniversary, clamping month-end to the last available day.
function endDate(start: string, months: number) {
  const end = new Date(start);
  const day = end.getUTCDate();
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + months + 1);
  end.setUTCDate(0);
  end.setUTCDate(Math.min(day, end.getUTCDate()));
  return end.toISOString().slice(0, 10);
}

export function reviewRisk(r: RiskReview, today: string) {
  const {origin} = r;
  const cents = (v: number) => Math.round(v * 100);
  const funds = cents(origin.values[0]) + cents(origin.values[1]);
  const stock = cents(origin.values[2]);
  const cash = cents(origin.cash);
  const baseline = funds + stock + cash;
  const limit = cents(origin.limit);
  const essentials = amount(r.expenses);
  const months = amount(r.reserve);
  const coverage = essentials ? cash / essentials : null;
  const target = essentials && months !== null ? Math.round(essentials * months / 100) : null;
  const reserveBalance = target !== null && Number.isSafeInteger(target) ? (cash - target) / 100 : null;
  const start = origin.date || r.start;
  const end = origin.months && validDate(start) && start <= today ? endDate(start, origin.months) : null;
  const thresholds = r.levels.trim() ? r.levels.split(/[,，]/).map(amount) : [];
  const levels = thresholds.every((x): x is number => x !== null && x > 0 && x <= limit)
    ? Array.from(new Set(thresholds)).sort((a,b) => a-b) : null;
  const total = amount(r.total), inflow = amount(r.inflow), outflow = amount(r.outflow);
  // Equal percentage shocks from the original snapshot. They do not use
  // today's unconfirmed weights, simulated sales or a remaining loss budget.
  const decline = (exposed: number) => limit <= exposed ? limit / exposed : null;
  const snapshot = {
    fundsDecline: decline(funds), investedDecline: decline(funds + stock),
    baseline: baseline / 100, funds: funds / 100, stock: stock / 100, cash: cash / 100,
    coverage, reserveBalance, end, expired: !!end && end < today, levelsValid: levels !== null,
  };
  if (!end || !validDate(r.asOf) || r.asOf <= start || r.asOf > today || r.asOf > end ||
      total === null || inflow === null || outflow === null)
    return {...snapshot, assessment: null};

  // All assets, including cash. Transfers between pockets of this portfolio
  // cancel out. Original acquisition losses and forecast wages never enter.
  const pnl = total - baseline - inflow + outflow;
  if (!Number.isSafeInteger(pnl)) return {...snapshot, assessment: null};
  const loss = Math.max(0, -pnl);
  const crossed = levels?.filter(v => v <= loss).at(-1);
  return {...snapshot, assessment: {
    pnl: pnl / 100, remaining: Math.max(0, limit - loss) / 100,
    excess: Math.max(0, loss - limit) / 100, reached: loss >= limit,
    alert: crossed ? crossed / 100 : null,
  }};
}
