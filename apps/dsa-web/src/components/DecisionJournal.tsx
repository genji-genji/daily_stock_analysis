import DecisionSummary from './DecisionSummary';
import DecisionReview from './DecisionReview';
import { useState } from 'react';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import { closeExpired, type dailyReview } from '../utils/investment';

type Note = { code: string; reason: string; invalidation: string; due: string };
export type Decision = Note & {
  recordedAt: string;
  benchmark: 'sh000300';
  view: 'above' | 'below';
  date: string;
  close: number;
  adjustment: string;
  source: string;
};

const key = 'dsa.investment.decisions.v1';
const zone = 'Asia/Shanghai';
const day = (date: Date) => new Intl.DateTimeFormat('sv-SE', {timeZone:zone}).format(date);
const button = 'rounded-lg border border-border px-3 py-2 text-sm disabled:opacity-50';

function read(): Decision[] | null {
  try {
    const rows = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (!Array.isArray(rows) || !rows.every(d => d && typeof d.code === 'string' && /^\d{6}$/.test(d.code)
      && [d.reason,d.invalidation,d.due,d.recordedAt,d.date,d.adjustment,d.source].every(x => typeof x === 'string')
      && Number.isFinite(Date.parse(d.recordedAt)) && d.benchmark === 'sh000300'
      && ['above','below'].includes(d.view) && Number.isFinite(d.close) && d.close > 0
      && /^\d{4}-\d{2}-\d{2}$/.test(d.date) && new Date(d.date).toISOString().startsWith(d.date)
      && d.date <= day(new Date(d.recordedAt)))) return null;
    return rows;
  } catch { return null; }
}

export default function DecisionJournal({note,review,onPick,onExpired}: {
  note?: Note; review?: ReturnType<typeof dailyReview>; onPick: (code:string) => void; onExpired: () => void;
}) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language === 'en' ? en : zh;
  const [rows,setRows] = useState(read);
  const [error,setError] = useState(false);
  const history = review?.history;
  const signal = review?.signal;
  const eligible = note && history?.stockCode === note.code && history.period === 'daily' && review?.current && signal;
  const label = (view:Decision['view']) => view === 'above' ? t('跑赢沪深300','Beat CSI 300') : t('跑输沪深300','Lag CSI 300');

  function write(update:(latest:Decision[]) => Decision[]) {
    const latest = read();
    if (!latest) { setRows(null); return; }
    try {
      const next = update(latest);
      localStorage.setItem(key,JSON.stringify(next));
      setRows(next);
      setError(false);
    } catch { setError(true); }
  }

  return <>
    <h2>{t('研究判断留档','Decision journal')} · {rows?.length ?? '—'}</h2>
    <p className="text-sm text-secondary-text">{t('仅保存在本浏览器，删除复核记录会保留留档。按上海时间记录，留档限查询时最近已收盘交易日。价格仅供核对。',
      'Browser only. Archives survive note deletion. Shanghai time. Only the latest completed session at query time is eligible. Prices are for reference only.')}</p>
    {!rows ? <p role="alert">{t('留档读取异常，已停止写入','Journal unavailable. Writes disabled.')}</p> :
      !note ? <p>{t('选择已保存记录的股票，待日线校验通过后可留档。','Choose a saved note with valid daily bars.')}</p> :
      !eligible ? <a href="#thesis-editor" className="underline">{t('暂不能留档，返回笔记核对日线','Recording paused. Review daily bars in your note.')}</a> :
      <div className="my-3 space-y-2 rounded-lg border border-border p-3">
        <p>{t('已保存版本','Saved version')} · {note.code} · {signal.date} · {signal.close}</p>
        <p>{note.reason} · {note.invalidation}</p>
        <div className="flex flex-wrap gap-2">
          {(['above','below'] as const).map(view => <button key={view} className={button} onClick={() => {
            const now = new Date();
            if (signal.date > day(now) || closeExpired(history, now)) {
              onExpired();
              return;
            }
            const recordedAt = now.toISOString();
            write(latest => [{...note,recordedAt,benchmark:'sh000300',view,date:signal.date,close:signal.close,
              adjustment:history?.priceAdjustment ?? 'unknown',source:history?.dataSource ?? '—'},...latest]);
          }}>{t('留档','Record')} · {label(view)}</button>)}
        </div>
      </div>}
    {error && <p role="alert">{t('留档写入失败，请检查浏览器存储','Journal write failed. Check browser storage.')}</p>}
    {!!rows?.length && <DecisionSummary key={rows.map(d => d.recordedAt).join()} entries={rows} />}
    <div className="max-h-96 overflow-auto">{rows?.map(d =>
      <details key={d.recordedAt} className="border-t border-border py-3">
        <summary className="cursor-pointer">{new Date(d.recordedAt).toLocaleString('sv-SE',{timeZone:zone})} · {d.code} · {label(d.view)}</summary>
        <p>{t('日线','Daily bar')} · {d.date} · {d.close} · {d.adjustment} · {d.source}</p>
        <p>{t('原理由','Original rationale')} · {d.reason}</p>
        <p>{t('原失效条件','Original invalidation')} · {d.invalidation}</p>
        <p>{t('原复核日期','Original review date')} · {d.due}</p>
        <DecisionReview decision={d} />
        <button className={button} onClick={() => onPick(d.code)}>{t('查看当前走势','Current chart')}</button>
        <button className={button} onClick={() => {
          if (window.confirm(t('永久删除此条留档？','Delete this archived decision?')))
            write(latest => latest.filter(item => item.recordedAt !== d.recordedAt));
        }}>{t('删除留档','Delete archive')}</button>
      </details>)}</div>
  </>;
}
