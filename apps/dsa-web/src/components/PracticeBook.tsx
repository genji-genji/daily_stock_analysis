import { useState } from 'react';
import PracticeTrend from './PracticeTrend';
import type { StockHistoryResponse, StockKLineItem } from '../api/stocks';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import { practicePath } from '../utils/pricePath';
import { trendOf } from '../utils/investment';

type Attempt = { history:StockHistoryResponse; guess:number };
const key = 'dsa.investment.practice.v1';
const button = 'rounded-lg border border-border px-3 py-2 disabled:opacity-50';
const cutoff = (a:Attempt) => a.history.data.length-60;
const identity = (a:Attempt) => a.history.stockCode+' · '+a.history.data[cutoff(a)-1].date;
const outcome = (a:Attempt) => Math.sign(a.history.data[cutoff(a)+19].close-a.history.data[cutoff(a)-1].close)+1;

function valid(a:Attempt) {
  const h = a.history;
  return [0,1,2].includes(a.guess) && typeof h.stockCode==='string' && /^\d{6}$/.test(h.stockCode)
    && h.period==='daily' && Array.isArray(h.data) && [120,180].includes(h.data.length)
    && [h.dataSource,h.priceAdjustment].every(v => v == null || typeof v==='string')
    && h.data.every((b:StockKLineItem,i:number) => typeof b.date==='string' && (!i || b.date>h.data[i-1].date)
      && [b.open,b.low,b.high,b.volume].every(v => v == null || Number.isFinite(v)))
    && trendOf(h.data.slice(0,60)) && trendOf(h.data.slice(-120));
}

function read(): Attempt[] | null {
  try {
    const rows = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(rows) && rows.every(valid) ? rows : null;
  } catch { return null; }
}

export default function PracticeBook({history,end,guess,busy,onRetry}:{
  history?:StockHistoryResponse; end:number; guess?:number; busy:boolean;
  onRetry:(history:StockHistoryResponse,end:number)=>void;
}) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language==='en' ? en : zh;
  const [rows,setRows] = useState(read);
  const [misses,setMisses] = useState(false);
  const [error,setError] = useState(false);
  const labels = [t('更低','Lower'),t('持平','Flat'),t('更高','Higher')];
  const attempt = history && guess !== undefined ? {
    guess,history:{...history,data:history.data.slice(Math.max(0,end-120),end+60)},
  } : undefined;
  const saved = attempt && rows?.some(a => identity(a)===identity(attempt));

  function write(update:(items:Attempt[])=>Attempt[]) {
    const items = read();
    if (!items) { setRows(null); return; }
    try {
      const next = update(items);
      if (!next.every(valid)) throw Error('Invalid practice record');
      localStorage.setItem(key,JSON.stringify(next));
      setRows(next);
      setError(false);
    } catch { setError(true); }
  }

  if (busy || (history && guess===undefined)) return null;
  if (!rows) return <p role="alert">{t('练习本不可读，已停止写入。','Practice book unreadable. Writes disabled.')}</p>;
  const wrong = rows.filter(a => outcome(a)!==a.guess);
  return <section className="space-y-2 border-t border-border pt-3 text-sm">
    <h3>{t('练习本','Practice book')} · {rows.length} · {t('错题','Misses')} {wrong.length}</h3>
    <p>{t('仅本浏览器保存题目行情和首次保存的答案。重练不会改写原答案，也不会计入研究留档。',
      'This browser stores exercise bars and the first saved answer. Retries leave it unchanged. Excluded from the decision journal.')}</p>
    {attempt && <button className={button} disabled={saved} onClick={() =>
      write(items => items.some(a => identity(a)===identity(attempt)) ? items : [attempt,...items])}>
      {saved ? t('本题已收录','Already saved') : t('保存本题','Save exercise')}</button>}
    {error && <p role="alert">{t('练习本保存失败，请检查存储空间。','Save failed. Check browser storage.')}</p>}
    {!!rows.length && <label className="block"><input type="checkbox" checked={misses}
      onChange={e => setMisses(e.target.checked)} /> {t('只看错题','Misses only')}</label>}
    {(misses ? wrong : rows).map(a => {
      const end = cutoff(a);
      const path = practicePath(a.history.data.slice(end-1,end+20).map(b=>b.close),1);
      return <div key={identity(a)} className="space-y-1 border-t border-border py-2">
        <p>{identity(a)}</p>
        <details><summary>{t('对照原答案','Compare answers')}</summary>
          <p>{t('原判断','Original')} {labels[a.guess]} · {t('实际','Actual')} {labels[outcome(a)]}</p>
          <PracticeTrend bars={a.history.data.slice(end-60,end+20)}/>
          <p>{t('前 20 根 · 个股相对起点最大亏损','First 20 bars · Stock loss from start')}
            {' '}{(100*path.loss).toFixed(2)}% · {t('最大回撤','Max drawdown')} {(100*(path.worst?.drop ?? 0)).toFixed(2)}%</p>
        </details>
        <button className={button} onClick={() => onRetry(a.history,cutoff(a))}>{t('重练本题','Retry')}</button>
        <button className={button} onClick={() => {
          if (window.confirm(t('删除这道练习及答案？','Delete this exercise and answer?')))
            write(items => items.filter(item => identity(item)!==identity(a)));
        }}>{t('删除练习','Delete exercise')}</button>
      </div>;
    })}
  </section>;
}
