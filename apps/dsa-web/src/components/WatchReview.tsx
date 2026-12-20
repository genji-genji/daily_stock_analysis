import { useEffect, useRef, useState } from 'react';
import { stocksApi, type StockHistoryResponse } from '../api/stocks';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import { trendOf } from '../utils/investment';
import { formatSignedPct } from '../utils/portfolioFormat';

const batchSize = 5;
type Review = { code: string; history?: StockHistoryResponse };

export default function WatchReview({ codes, onPick }: {
  codes: string[];
  onPick: (code: string) => void;
}) {
  const { language } = useUiLanguage();
  const t = (zh: string, en: string) => language === 'en' ? en : zh;
  const [page, setPage] = useState(0);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [running, setRunning] = useState(false);
  const active = useRef(false);
  useEffect(() => () => { active.current = false; }, []);
  const pages = Math.ceil(codes.length / batchSize);
  const batch = codes.slice(page * batchSize, (page + 1) * batchSize);
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());

  async function scan() {
    if (active.current) return;
    active.current = true;
    setRunning(true);
    setReviews([]);
    for (const code of batch) {
      const history = await stocksApi.getHistory(code, 120).catch(() => undefined);
      if (!active.current) return;
      setReviews(previous => [...previous, { code, history }]);
    }
    active.current = false;
    setRunning(false);
  }

  return <section className="my-3 rounded-lg border border-border p-3 text-sm">
    <p>{t('自选日线检查 · 依次调用已配置的行情源，每次最多 5 只。盘中日线可能未收盘。',
      'Daily review · Up to five sequential requests to configured providers. Today’s bar may be provisional.')}</p>
    <p className="my-2 text-secondary-text">{batch.join(' · ')}</p>
    <div className="flex flex-wrap items-center gap-3">
      <button className="rounded-lg border border-border p-2 disabled:opacity-50" disabled={running} onClick={scan}>
        {t('检查自选日线','Review daily bars')}</button>
      {pages > 1 && <>
        <button disabled={running || !page} onClick={() => {setPage(page-1); setReviews([]);}}>{t('上一组','Previous')}</button>
        {page+1}/{pages}
        <button disabled={running || page+1 === pages} onClick={() => {setPage(page+1); setReviews([]);}}>{t('下一组','Next')}</button>
      </>}
    </div>
    <div role="status">{(running || reviews.length > 0) &&
      <p>{running ? t('检查中','Checking') : t('已检查','Checked')} {reviews.length}/{batch.length}</p>}</div>
    {reviews.map(({ code, history }) => {
      const signal = history && trendOf(history.data);
      const age = signal && (Date.parse(today) - Date.parse(signal.date)) / 86400000;
      const state = !history ? t('查询失败','Unavailable') : !signal || age == null ? t('日线不足或异常','Insufficient or invalid bars')
        : age < 0 ? t('日期异常','Future date') : age > 3 ? t('超过 3 个自然日，请核查','Over 3 days old, verify')
        : signal.state === 'falling' ? t('均线空头排列','Downtrend')
        : signal.state === 'rising' ? t('均线多头排列','Uptrend') : t('均线分化','Mixed trend');
      return <button key={code} className="mt-2 block w-full border-t border-border py-2 text-left"
        onClick={() => onPick(code)}>
        <span className="underline">{code} {history?.stockName}</span> · {state}
        {signal && <span className="block tabular-nums">{signal.date} · {t('收盘','Close')} {signal.close.toFixed(2)}
          {' · '}{t('距60日高点','From 60-day close high')} {formatSignedPct(signal.fromPeak)}</span>}
      </button>;
    })}
  </section>;
}
