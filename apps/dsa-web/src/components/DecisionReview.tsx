import { useState } from 'react';
import { stocksApi, type StockHistoryResponse } from '../api/stocks';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import { reviewReturns, type DecisionBenchmark } from '../utils/decisionReview';
import type { Decision } from './DecisionJournal';

const shanghaiDay = (date:Date) => new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(date);
const pct = (value:number) => value.toFixed(2) + '%';

export default function DecisionReview({decision}: {decision:Decision}) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language === 'en' ? en : zh;
  const [cost,setCost] = useState('0');
  const [busy,setBusy] = useState(false);
  const [failed,setFailed] = useState(false);
  const [data,setData] = useState<{stock:StockHistoryResponse; index:DecisionBenchmark}>();
  const recorded = shanghaiDay(new Date(decision.recordedAt));
  const valid = cost.trim() !== '' && Number.isFinite(Number(cost)) && Number(cost) >= 0 && Number(cost) <= 10000;
  async function load() {
    setBusy(true);
    setFailed(false);
    setData(undefined);
    try {
      const [stock,index] = await Promise.all([stocksApi.getHistory(decision.code,365),stocksApi.getDecisionBenchmark()]);
      reviewReturns(stock,index,decision.code,recorded,0);
      setData({stock,index});
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  const result = data && valid && reviewReturns(data.stock,data.index,decision.code,recorded,Number(cost));
  return <div className="my-3 space-y-2 text-sm">
    <button className="rounded-lg border border-border px-3 py-2" disabled={busy} onClick={load}>
      {busy ? t('读取中…','Loading…') : t('复盘相对表现','Review relative performance')}</button>
    {failed && <p role="alert">{t('无法核实交易日历、沪深300收盘或个股历史覆盖。已暂停计分。','Cannot verify exchange sessions, CSI 300 closes or stock history. Scoring paused.')}</p>}
    {data && <>
      <label className="block">{t('个股往返成本（基点）','Stock round-trip cost (bps)')}
        <input type="number" min="0" max="10000" step="any" value={cost} onChange={e => setCost(e.target.value)}
          className="mx-2 w-24 rounded border border-border bg-transparent p-1" /></label>
      {!valid && <p>{t('请输入 0 到 10000','Enter 0 to 10000')}</p>}
      <p>{t('留档次日起首个共同收盘为起点，按交易所日历计数，沪深300须有连续 600 个收盘，排除上海当日。净收益扣除一次往返成本，基准和个股最大回撤均未扣成本。默认零成本。',
        'First common close after recording. Requires all 600 CSI 300 closes on the exchange calendar before today in Shanghai. Net return deducts one round trip, default zero. Benchmark and stock drawdown exclude costs.')}</p>
      <p>{t('个股','Stock')} {data.stock.dataSource || '—'} · {data.stock.priceAdjustment || 'unknown'} ·
        {t('基准','Index')} {data.index.source}</p>
      {result && <>
        <p>{t('起点','Start')} {result.start || '—'} · {t('基准截至','Index through')} {result.through}</p>
        {result.skipped > 0 && <p className="border-l-2 border-amber-500 pl-2">
          {t('留档后的前','No stock close for the first')} {result.skipped} {t(
            '个交易日缺少个股收盘价，可能停牌或数据不全。起点取首次共同收盘，此后缺价不顺延。',
            'sessions after recording. This may reflect a suspension or incomplete data. Start at the first common close. Later gaps never shift the end date.')}
        </p>}
        {result.rows.map(row => <div className="border-t border-border py-2 tabular-nums" key={row.days}>
          <strong>{row.days} {t('个交易日','sessions')}</strong> · {row.status === 'gap' ? <>
            {t('原定终点','Scheduled end')} {row.end}
            <p>{t('个股首次缺价','First missing stock close')} {row.missing} · {t('不计分','Unscored')}</p>
          </>
            : row.status === 'pending' ? t('尚未到期或数据不足','Pending or insufficient data') :
            <>{row.end} · {Math.abs(row.excess) < 1e-9 ? t('持平','Tie') :
              (row.excess > 0) === (decision.view === 'above') ? t('方向相符','Matched') : t('方向不符','Missed')}
              <p>{t('净收益','Net')} {pct(row.net)} · {t('沪深300','CSI 300')} {pct(row.base)} ·
                {t('超额','Excess')} {row.excess.toFixed(2)} {t('个百分点','pp')} · {t('最大回撤','Max drawdown')} {pct(row.drawdown)}</p></>}
        </div>)}
      </>}
    </>}
  </div>;
}
