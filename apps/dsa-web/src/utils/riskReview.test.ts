import { describe, expect, it } from 'vitest';
import { readSnapshot } from './portfolioScenarios';
import { isEmptyLedger, keepReading, reopenReading, reviewRisk, startReview } from './riskReview';

const file = {
  positions: [
    {type: 'fund', code: '000011', value: 240.75, holding_return_pct: -99},
    {type: 'fund', code: '111111', value: 100.25},
    {type: 'stock', code: '600001', value: 159, holding_profit: 81},
  ],
  cash: 150, total_savings: 650, monthly_essential_expenses: 40, monthly_take_home: 800,
  illustrative_reserve_months: 5, additional_investment_loss_tolerance: 30,
  illustrative_warning_levels: [15, 25], stress_horizon_months: 1,
  valuation_date: '2024-01-31',
};
const snapshot = readSnapshot(JSON.stringify(file));
const complete = {...startReview(snapshot), asOf:'2024-02-28', total:'700', inflow:'100', outflow:'35'};
const today = '2024-02-29';

describe('local risk review', () => {
  it('only suppresses a verified empty ledger, never an unavailable or cash-only account', () => {
    const empty = {accounts:[], accountCount:0, dataQuality:'ok', totalEquity:0, totalCash:0, totalMarketValue:0,
      realizedPnl:0, unrealizedPnl:0, feeTotal:0, taxTotal:0, fxStale:false,
      asOf:today, currency:'CNY', costMethod:'fifo' as const};
    expect(isEmptyLedger(empty)).toBe(true);
    expect(isEmptyLedger(undefined)).toBe(false);
    for (const partial of [{accountCount:1}, {totalEquity:1}, {totalCash:1}, {totalMarketValue:1},
      {dataQuality:'partial'}, {limitations:['stale']}, {dataQuality:undefined}, {unrealizedPnl:-1}])
      expect(isEmptyLedger({...empty,...partial})).toBe(false);
  });

  it('keeps original loss sensitivity independent of actual flows, cash and prior losses', () => {
    const r = reviewRisk(startReview(snapshot),today);
    expect(r.assessment).toBeNull();
    expect(r.fundsDecline).toBeCloseTo(30/341);
    expect(r.investedDecline).toBeCloseTo(30/500);
    expect(reviewRisk(complete,today).investedDecline).toBe(r.investedDecline);
    const atLimit = reviewRisk({...complete,origin:{...snapshot,limit:500}},today);
    expect(atLimit).toMatchObject({fundsDecline:null,investedDecline:1});
    expect(reviewRisk({...complete,origin:{...snapshot,limit:501}},today).investedDecline).toBeNull();
  });

  it('reconciles the original assets and separates cash runway from invested assets', () => {
    const r = reviewRisk(startReview(snapshot), today);
    expect(r).toMatchObject({baseline:650, funds:341, stock:159, cash:150,
      coverage:3.75, reserveBalance:-50, assessment:null});
    expect(reviewRisk({...complete, reserve:'2.5'}, today).reserveBalance).toBe(50);
    expect(reviewRisk({...complete, expenses:'0'}, today).coverage).toBeNull();
    expect(reviewRisk({...complete, reserve:''}, today).reserveBalance).toBeNull();
  });

  it('never infers a valuation date or actual flows from salary or the system date', () => {
    for (const key of ['inflow','outflow','asOf','total']) {
      expect(reviewRisk({...complete, [key]:''}, today).assessment).toBeNull();
    }
    const unknown = {...complete, origin:{...snapshot, date:''}, start:''};
    expect(reviewRisk(unknown,today).assessment).toBeNull();
    expect(reviewRisk({...unknown, start: '2024-01-31'},today).assessment?.remaining).toBe(15);
    expect(reviewRisk({...complete, origin:{...snapshot,months:null}},today).end).toBeNull();
  });

  it('nets actual flows once and ignores losses or gains before the baseline', () => {
    expect(reviewRisk(complete, today).assessment).toEqual({
      pnl:-15, remaining:15, reached:false, alert:15, excess:0,
    });
    expect(reviewRisk({...complete,total:'650', inflow:'0', outflow:'0'}, today).assessment?.pnl).toBe(0);
    expect(reviewRisk({...complete,total:'800'}, today).assessment?.remaining).toBe(30);
  });

  it('keeps exact cents and distinguishes touching the limit from exceeding it', () => {
    expect(reviewRisk({...complete,total:'685'}, today).assessment).toMatchObject({reached:true, excess:0, remaining:0});
    expect(reviewRisk({...complete,total:'684.97'}, today).assessment).toMatchObject({reached:true, excess:0.03});
    expect(reviewRisk({...complete,total:'685.01'}, today).assessment).toMatchObject({alert:25, remaining:0.01});
  });

  it('keeps an earlier hit after recovery without adding cumulative flows twice', () => {
    const hit = {...complete,asOf:'2024-02-02',total:'685'};
    const first = keepReading(hit,today);
    expect(first).toMatchObject({start:file.valuation_date,asOf:'',total:'',inflow:'',outflow:''});
    expect(first.history).toHaveLength(1);
    expect(keepReading(first,today)).toBe(first);
    expect(reviewRisk(first,today)).toMatchObject({
      asOf:hit.asOf,assessment:{pnl:-30,reached:true,remaining:0},firstHit:{asOf:hit.asOf},
    });
    const low = keepReading({...first,asOf:'2024-02-12',total:'689.98',inflow:'110',outflow:'40'},today);
    const recovered = {...low,asOf:today,total:'747',inflow:'150',outflow:'45'};
    const report = reviewRisk(recovered,today);
    expect(report.points.map(p => p.assessment.pnl)).toEqual([-30,-30.02,-8]);
    expect(report).toMatchObject({
      assessment:{reached:false,remaining:22,alert:null},firstHit:{asOf:hit.asOf},
      worst:{asOf:'2024-02-12',assessment:{excess:0.02}},end:'2024-02-29',
    });
    const archived = reviewRisk(keepReading(recovered,today),'2024-03-10');
    expect(archived.expired).toBe(true);
    expect(archived.points).toEqual(report.points);
    expect(archived.firstHit).toEqual(report.firstHit);
  });

  it('never substitutes the previous remaining budget for a partial or inconsistent new reading', () => {
    const saved = keepReading({...complete,total:'685'},today);
    const next = {...saved,asOf:today,total:'720',inflow:'100',outflow:'35'};
    for (const [change,issue] of [
      [{asOf:complete.asOf},'date'], [{asOf:'2024-02-01'},'date'], [{asOf:'2024-03-01'},'date'],
      [{inflow:'99.99'},'flows'], [{outflow:'34.99'},'flows'], [{outflow:''},'incomplete'],
      [{total:'1.234'},'incomplete'], [{inflow:''},'incomplete'],
    ] as const) {
      const invalid = {...next,...change};
      expect(keepReading(invalid,today)).toBe(invalid);
      expect(reopenReading(invalid)).toBe(invalid);
      expect(reviewRisk(invalid,today)).toMatchObject({
        issue,assessment:null,firstHit:{asOf:complete.asOf},worst:{assessment:{pnl:-30}},
      });
    }
    expect(reviewRisk(next,today)).toMatchObject({assessment:{pnl:5,remaining:30},firstHit:{asOf:complete.asOf}});
  });

  it('edits only the last checkpoint and re-evaluates thresholds without changing the original limit', () => {
    const saved = keepReading(complete,today);
    expect(reopenReading(saved)).toEqual(complete);
    expect(saved.history).toHaveLength(1);
    expect(reopenReading(complete)).toBe(complete);
    const corrected = {...reopenReading(saved),total:'730'};
    expect(reviewRisk(corrected,today)).toMatchObject({worst:undefined,firstHit:undefined});
    expect(reviewRisk({...saved,levels:'5,10'},today).assessment?.alert).toBe(10);
    expect(reviewRisk({...saved,levels:'35'},today)).toMatchObject({
      levelsValid:false,assessment:{alert:null,remaining:15},
    });
    expect(startReview(snapshot).history).toEqual([]);
  });

  it('clamps month ends, rejects dates outside the period and never restarts an expired window', () => {
    expect(reviewRisk({...complete,start:'2024-02-15'},'2024-03-02')).toMatchObject({end:'2024-02-29',expired:true});
    for (const asOf of ['2024-01-31','2024-02-30','2024-03-01']) {
      expect(reviewRisk({...complete, asOf}, '2024-04-01').assessment).toBeNull();
    }
    expect(reviewRisk(complete, '2024-02-01').assessment).toBeNull();
    expect(reviewRisk({...complete, asOf:'2024-02-29'}, today).assessment?.remaining).toBe(15);
  });

  it('allows personal alert levels without silently changing the original loss limit', () => {
    expect(reviewRisk({...complete, levels:'12，10,12'}, today).assessment?.alert).toBe(12);
    expect(reviewRisk({...complete, levels:'31'}, today)).toMatchObject({
      levelsValid:false, assessment:{alert:null,remaining:15},
    });
    for (const inflow of ['-1', '0.002',' ', 'Infinity','2e3']) {
      expect(reviewRisk({...complete, inflow}, today).assessment).toBeNull();
    }
  });

  it('rejects malformed metadata or a total inconsistent with the positions and cash', () => {
    for (const fields of [{total_savings:649}, {valuation_date:'2025-02-29'}, {stress_horizon_months:-1},
      {illustrative_warning_levels:['1']}, {monthly_essential_expenses:'0'}, {cash:150.001},
      {additional_investment_loss_tolerance:0.001}]) {
      expect(() => readSnapshot(JSON.stringify({...file, ...fields}))).toThrow();
    }
  });
});
