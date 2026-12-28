import type { StockHistoryResponse, StockKLineItem } from '../api/stocks';
import type { ReplayCounts } from '../api/history';
import { movingAveragesAt } from './movingAverages.ts';

// The always-up baseline counts actual up moves. Reconcile the two ways
// to count them before computing recall for either realized direction.
export function replayByOutcome(r: ReplayCounts) {
  const {scored,hits,baseline,bullish,bearish,bullHits,bearHits} = r;
  if (![scored,hits,baseline,bullish,bearish,bullHits,bearHits].every(n => Number.isSafeInteger(n) && n>=0)
    || bullish+bearish!==scored || bullHits>bullish || bearHits>bearish
    || hits!==bullHits+bearHits || baseline!==bullHits+(bearish-bearHits)) return null;
  const up = baseline, down = scored-up;
  return {up,down,balanced:up && down ? (bullHits/up+bearHits/down)/2 : null};
}

function validDate(date: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))
    && new Date(date).toISOString().slice(0,10) === date;
}

const shanghaiTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium',
});

// ScreeningRun stores UTC without a zone. Count calendar boundaries, not full 24-hour periods.
export function screeningTime(value?: string | null, now = new Date()) {
  if (!value || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)?$/.test(value)
    || !validDate(value.slice(0,10))) return null;
  const instant = Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : value + 'Z');
  if (!Number.isFinite(instant) || instant > now.getTime()) return null;
  const stamp = shanghaiTime.format(instant);
  const day = (s: string) => Date.parse(s.slice(0,10));
  return {stamp, days: (day(shanghaiTime.format(now)) - day(stamp)) / 86400000};
}

export function trendOf(data: StockKLineItem[]) {
  const bars = [...data].sort((a, b) => a.date.localeCompare(b.date)).slice(-120);
  if (bars.length < 60 || bars.some((b, i) => !Number.isFinite(b.close) || b.close <= 0 ||
    !validDate(b.date) || bars[i - 1]?.date === b.date)) return null;
  const closes = bars.map(b => b.close);
  const close = closes[closes.length - 1];
  const top = Math.max(...closes.slice(-60));
  const low = Math.min(...closes);
  const span = Math.max(...closes) - low;
  return {
    date: bars[bars.length - 1].date, close, ...movingAveragesAt(closes, closes.length - 1),
    fromPeak: (close/top - 1)*100,
    line: closes.map((v,i) => [i*500/(bars.length-1), span ? 106-100*(v-low)/span : 56].join(',')).join(' '),
  };
}

export function closeExpired(history: StockHistoryResponse, now: Date) {
  const next = history.nextCloseDate;
  return !!next && now.getTime() >= Date.parse(next + 'T15:00:00+08:00');
}

// Keep the raw API response intact for callers that need intraday observations.
export function dailyReview(history: StockHistoryResponse, today: string, now = new Date()) {
  const expected = history.expectedCloseDate;
  const next = history.nextCloseDate;
  const expired = closeExpired(history, now);
  const invalid = (next != null && (!validDate(next) || !expected || next <= expected))
    || (expected != null && (!validDate(expected) || expected > today))
    || history.data.some(({date}) => !validDate(date) || date > today
      || (expected && date > expected && date !== today));
  const bars = invalid ? [] : history.data.filter(b => b.date !== today || expected === today);
  const signal = trendOf(bars);
  return {
    history: { ...history, data: bars },
    signal,
    invalid,
    expired,
    omitted: !invalid && bars.length < history.data.length,
    current: !expired && !!signal && signal.date === expected,
  };
}

export function dailyNotice(review: ReturnType<typeof dailyReview>, t: (zh:string,en:string) => string) {
  const expected = review.history.expectedCloseDate;
  if (review.invalid) return t('日线日期异常，请核对','Invalid daily dates. Please verify.');
  if (review.expired) return t('查询后已再次收盘，请重新核对日线。','Another session has closed. Check the daily bars again.');
  if (!expected) return t('收盘日未核实，仅供回看','Closing session unverified. Historical view only.');
  if (review.signal && !review.current) return t('日线尚未更新至 ','Daily bars have not reached ') + expected;
  if (review.omitted) return t('已排除当日未确认的日线','Excluded today’s unconfirmed bar');
  return '';
}
