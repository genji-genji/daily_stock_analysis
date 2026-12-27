import { useState } from 'react';
import PracticeTrend from './PracticeTrend';
import { stocksApi, type StockHistoryResponse } from '../api/stocks';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import { trendOf } from '../utils/investment';
import PracticeBook from './PracticeBook';
import PracticeRisk from './PracticeRisk';
import CandleLesson from './CandleLesson';

const button = 'rounded-lg border border-border px-3 py-2 text-sm disabled:opacity-50';
const horizons = [5,20,60];

export default function HistoryPractice({initialCode}:{initialCode:string}) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language === 'en' ? en : zh;
  const [code,setCode] = useState(/^\d{6}$/.test(initialCode) ? initialCode : '');
  const [session,setSession] = useState<StockHistoryResponse>();
  const [end,setEnd] = useState(60);
  const [guess,setGuess] = useState<number>();
  const [busy,setBusy] = useState(false);
  const [failed,setFailed] = useState(false);

  async function start() {
    setSession(undefined);
    setFailed(false);
    setBusy(true);
    setEnd(60);
    setGuess(undefined);
    try {
      const history = await stocksApi.getHistory(code,365);
      const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
      const data = history.data.filter(b => b.date < today).sort((a,b) => a.date.localeCompare(b.date));
      if (history.stockCode !== code || history.period !== 'daily' || data.length < 120 ||
        data.some((b,i) => !Number.isFinite(b.close) || b.close <= 0 ||
          !/^\d{4}-\d{2}-\d{2}$/.test(b.date) || !Number.isFinite(Date.parse(b.date)) ||
          new Date(b.date).toISOString().slice(0,10) !== b.date || data[i-1]?.date === b.date)) {
        throw Error('Incomplete history');
      }
      setSession({...history,data});
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }

  const visible = session?.data.slice(0,end);
  const trend = visible && trendOf(visible);
  const options = [t('更低','Lower'),t('持平','Flat'),t('更高','Higher')];
  return <section className="mx-auto max-w-3xl space-y-3 rounded-2xl border border-border bg-card p-3 [overflow-wrap:anywhere]">
    <h2>{t('历史行情练习','Historical practice')}</h2>
    <p className="text-sm">{t('按时间顺序练习。只在本页隐藏后续日线，复权价格可能含事后调整。答题后可手动保存到本机。',
      'Practice in date order. Later bars are hidden on screen. Adjusted prices may reflect later events. Save locally after answering if desired.')}</p>
    <form className="flex flex-wrap gap-2" onSubmit={e => {
      e.preventDefault();
      if (!busy) void start();
    }}>
      <input className={button + ' min-w-0 max-w-full bg-transparent'} name="code" inputMode="numeric"
        value={code} onChange={e => {
          setCode(e.target.value);
          setSession(undefined);
          setFailed(false);
          setGuess(undefined);
        }} pattern="[0-9]{6}" required disabled={busy}
        aria-label={t('练习代码','Practice code')} placeholder={t('六位代码','Six digits')} />
      <button className={button} disabled={busy}>{busy ? t('读取中…','Loading…') : t('开始练习','Start practice')}</button>
    </form>
    {failed && <p role="alert">{t('请核对代码与行情，需要至少 120 根日期唯一的有效历史日线。','Check the symbol and data. Requires 120 distinct historical daily closes.')}</p>}
    {session && visible && trend && <>
      <p>{session.stockCode} · {t('观察截至','Through')} {trend.date} · {session.priceAdjustment || 'unknown'}</p>
      <svg role="img" aria-label={t('截至练习日的收盘价','Closes through exercise date')} viewBox="0 0 500 114" className="w-full text-teal-500">
        <polyline points={trend.line} fill="none" stroke="currentColor" strokeWidth="2.5"/>
      </svg>
      <p>{t('收盘','Close')} {trend.close} · MA20 {trend.ma20.toFixed(2)} · MA60 {trend.ma60.toFixed(2)}</p>
      <CandleLesson key={trend.date} history={{...session,data:visible}} />
      <h3>{t('第 20 根后续日线的收盘价，相比观察日会怎样？','How will the 20th subsequent close compare with the observation close?')}</h3>
      <div className="flex flex-wrap gap-2">{options.map((label,i) =>
        <button key={i} className={button + ' aria-pressed:bg-teal-500/20'} aria-pressed={guess===i}
          disabled={guess!==undefined} onClick={() => setGuess(i)}>{label}</button>)}</div>
      {guess !== undefined && <div className="space-y-2 rounded-lg bg-teal-500/5 p-3">
        <p>{t('你的判断','Your view')} · {options[guess]}</p>
        {horizons.map(n => {
          const bar = session.data[end+n-1];
          const direction = Math.sign(bar.close-trend.close)+1;
          return <p key={n}>{t('后续第','Bar')} {n} · {bar.date} · {bar.close} · {((bar.close/trend.close-1)*100).toFixed(2)}%
            {n===20 && (direction===guess ? t(' · 判断相符',' · Matched') : t(' · 判断不符',' · Missed'))}</p>;
        })}
        <p className="text-sm">{t('变化率按后续收盘价除以观察日收盘价再减一计算。按可用日线计数，停牌或缺价可能拉长间隔。未计交易成本，单次结果不能证明规律。',
          'Change is later close divided by observation close minus one. Missing bars can extend the interval. Costs excluded. One result cannot establish a pattern.')}</p>
        <PracticeTrend bars={session.data.slice(end-60,end+20)}/>
        <PracticeRisk bars={session.data.slice(end-1,end+20)}/>
        {end+120 <= session.data.length ? <button className={button} onClick={() => {
          setEnd(end+60); setGuess(undefined); window.scrollTo(0,0);
        }}>{t('前进 60 根再练','Advance 60 bars')}</button> : <p>{t('本段练习结束','End of available exercises')}</p>}
      </div>}
    </>}
    <PracticeBook history={session} end={end} guess={guess} busy={busy} onRetry={(snapshot,cutoff) => {
      setCode(snapshot.stockCode);
      setSession(snapshot);
      setEnd(cutoff);
      setFailed(false);
      setGuess(undefined);
      window.scrollTo(0,0);
    }}/>
  </section>;
}
