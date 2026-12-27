import type { PortfolioSnapshotResponse } from '../types/portfolio';
import type { Snapshot } from './portfolioScenarios';

// Keep cash-only accounts, conflicting totals and incomplete responses visible.
export function isEmptyLedger(p?: PortfolioSnapshotResponse | null) {
  return p?.dataQuality === 'ok' && !p.limitations?.length && p.accountCount === 0 &&
    p.accounts.length === 0 && p.totalCash === 0 && p.totalMarketValue === 0 &&
    p.totalEquity === 0 && p.unrealizedPnl === 0 && p.realizedPnl === 0 &&
    p.taxTotal === 0 && p.feeTotal === 0;
}

const blankReading = () => ({asOf: '', total: '', inflow: '', outflow: ''});
type Reading = ReturnType<typeof blankReading>;

export function startReview(origin: Snapshot) {
  return {
    origin,
    start: origin.date, ...blankReading(), history: [] as Reading[],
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
  // Equal percentage shocks from the original snapshot. They do not use
  // today's unconfirmed weights, simulated sales or a remaining loss budget.
  const decline = (exposed: number) => limit <= exposed ? limit / exposed : null;
  const snapshot = {
    fundsDecline: decline(funds), investedDecline: decline(funds + stock),
    baseline: baseline / 100, funds: funds / 100, stock: stock / 100, cash: cash / 100,
    coverage, reserveBalance, end, expired: !!end && end < today, levelsValid: levels !== null,
  };
  // All readings refer to the same opening balance. Gross flows are cumulative
  // since that date, so never add them across observations.
  function assess(pnl: number) {
    const loss = Math.max(0, -pnl);
    const crossed = levels?.filter(v => v <= loss).at(-1);
    return {
      pnl: pnl / 100, remaining: Math.max(0, limit - loss) / 100,
      excess: Math.max(0, loss - limit) / 100, reached: loss >= limit,
      alert: crossed ? crossed / 100 : null,
    };
  }
  const points: {asOf:string; assessment:ReturnType<typeof assess>}[] = [];
  const draft = !!(r.asOf || r.total || r.inflow || r.outflow);
  let previousIn = 0, previousOut = 0;
  let issue: 'date' | 'flows' | 'incomplete' | null = null;
  for (const row of draft ? [...r.history,r] : r.history) {
    const total = amount(row.total), inflow = amount(row.inflow), outflow = amount(row.outflow);
    if (!end || !row.asOf) { issue = 'incomplete'; break; }
    if (!validDate(row.asOf) || row.asOf <= (points.at(-1)?.asOf ?? start) || row.asOf > today || row.asOf > end) {
      issue = 'date';
      break;
    }
    if (total === null || inflow === null || outflow === null) { issue = 'incomplete'; break; }
    if (inflow < previousIn || outflow < previousOut) { issue = 'flows'; break; }
    const pnl = (total - baseline) - (inflow - outflow);
    if (!Number.isSafeInteger(pnl)) { issue = 'incomplete'; break; }
    points.push({asOf:row.asOf, assessment:assess(pnl)});
    previousIn = inflow;
    previousOut = outflow;
  }
  const current = issue ? null : points.at(-1);
  const firstHit = points.find(point => point.assessment.reached);
  const worst = points.reduce<typeof firstHit>((lowest, point) =>
    point.assessment.pnl < (lowest?.assessment.pnl ?? 0) ? point : lowest, undefined);
  return {...snapshot, start, points, firstHit, worst, draft, issue,
    assessment: current?.assessment ?? null, asOf:current?.asOf};
}

// Store only user-entered fields in page memory. Recompute alerts if the
// editable levels change. Never infer a new date, zero flows or a new budget.
export function keepReading(r: RiskReview, today: string): RiskReview {
  const result = reviewRisk(r,today);
  if (!result.draft || !result.assessment) return r;
  const {asOf,total,inflow,outflow} = r;
  return {...r, ...blankReading(), history:[...r.history, {asOf,total,inflow,outflow}]};
}

export function reopenReading(r: RiskReview): RiskReview {
  const last = r.history.at(-1);
  if (!last || r.asOf || r.total || r.inflow || r.outflow) return r;
  return {...r, ...last, history:r.history.slice(0,-1)};
}
