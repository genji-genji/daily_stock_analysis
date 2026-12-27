import { useEffect, useRef, useState } from 'react';
import { stocksApi, type StockHistoryResponse } from '../api/stocks';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import { summarizeDecisions, type DecisionBenchmark } from '../utils/decisionReview';
import type { Decision } from './DecisionJournal';

export default function DecisionSummary({entries}:{entries:Decision[]}) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language === 'en' ? en : zh;
  const [cost,setCost] = useState('0');
  const [busy,setBusy] = useState(false);
  const [failed,setFailed] = useState(false);
  const [sample,setSample] = useState<{stocks:Map<string,StockHistoryResponse>; index:DecisionBenchmark}>();
  const active = useRef(false);
  useEffect(() => () => { active.current = false; },[]);
  const codes = [...new Set(entries.map(d => d.code))].slice(0,5);
  const selected = entries.filter(d => codes.includes(d.code));
  const valid = cost.trim() !== '' && Number(cost) >= 0 && Number(cost) <= 10000;
  const report = sample && valid && summarizeDecisions(selected,sample.stocks,sample.index,Number(cost));

  async function load() {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setFailed(false);
    setSample(undefined);
    try {
      const index = await stocksApi.getDecisionBenchmark();
      const stocks = new Map<string,StockHistoryResponse>();
      for (const code of codes) {
        if (!active.current) return;
        const data = await stocksApi.getHistory(code,365).catch(() => undefined);
        if (data) stocks.set(code,data);
      }
      setSample({stocks,index});
    } catch { setFailed(true); }
    finally { active.current = false; setBusy(false); }
  }
  return <section className="my-3 space-y-2 rounded-xl border border-border p-3 text-sm">
    <button disabled={busy} className="rounded-lg border border-border px-3 py-2" onClick={load}>
      {busy ? t('正在汇总…','Checking…') : t('汇总留档表现','Review journal')}</button>
    <p>{t('最近留档的最多五只股票','Up to five recently recorded stocks')} · {codes.join(' · ')} ({selected.length}/{entries.length})</p>
    {failed && <p role="alert">{t('无法核实交易日历或沪深300连续 600 个收盘，已暂停汇总。','Exchange calendar or 600 CSI 300 closes unavailable. Summary paused.')}</p>}
    {sample && <>
      <label>{t('汇总往返成本（基点）','Summary round-trip cost (bps)')}
        <input type="number" min="0" max="10000" step="any" value={cost} onChange={e => setCost(e.target.value)}
          className="mx-2 w-24 rounded border border-border bg-transparent p-1" /></label>
      {!valid && <p>{t('请输入 0 到 10000','Enter 0 to 10000')}</p>}
    </>}
    {sample && report && <>
      <p>{t('沪深300 · 交易所日历核对 600 个收盘','CSI 300 · 600 closes aligned to the exchange calendar')} · {sample.index.source}</p>
      {report.skippedStarts > 0 && <p>{t('因个股缺价而延后或尚未确定起点的记录（已去重）','Unique decisions with a delayed or unconfirmed start due to missing stock prices')} {report.skippedStarts}</p>}
      <p>{t('基准截至','Index through')} {report.through || '—'} · {t('重复剔除','Duplicates')} {report.duplicate} ·
        {t('行情不可用或窗口不足','Unavailable or truncated')} {report.unavailable}</p>
      <p>{t('同股同起点只计最早判断。相符率排除持平。平均超额按个股扣费收益减沪深300计算，包含预期跑输的判断。周期可能重叠。',
        'Earliest view per stock and start. Match rate excludes ties. Mean excess is net stock return minus CSI 300 even for bearish views. Periods can overlap.')}</p>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {report.totals.map(row => {
          const scored = row.ready-row.ties;
          return <div className="rounded-lg bg-teal-500/5 p-3 tabular-nums" key={row.days}>
            <strong>{row.days} {t('交易日','sessions')} · {t('有效','Valid')} {row.ready}</strong>
            <p>{t('方向相符','Matched')} {scored ? row.matched+'/'+scored+' ('+(100*row.matched/scored).toFixed(1)+'%)' : '—'}</p>
            <p>{t('平均超额','Mean excess')} {row.ready ? (row.sum/row.ready).toFixed(2)+t(' 个百分点',' pp') : '—'}</p>
            <p>{t('持平','Ties')} {row.ties} · {t('待观察','Pending')} {row.pending} · {t('缺价','Gaps')} {row.gap}</p>
          </div>;
        })}
      </div>
      <p>{t('练习：预期跑输且实际落后 2 个百分点，方向判断正确，但超额仍为负。待观察表示基准期数不足或尚无共同起点。',
        'Example: correctly predicting a 2 pp lag still gives negative excess. Pending means no shared start or too few benchmark sessions.')}</p>
    </>}
  </section>;
}
