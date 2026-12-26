import { useState } from 'react';
import { stocksApi, type NoticePage } from '../api/stocks';
import { useUiLanguage } from '../contexts/UiLanguageContext';

export default function NoticeReview({code}:{code:string}) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language === 'en' ? en : zh;
  const [page,setPage] = useState<NoticePage>();
  const [busy,setBusy] = useState(false);
  const [failed,setFailed] = useState(false);
  const [flagged,setFlagged] = useState(false);
  async function load() {
    setBusy(true);
    setFailed(false);
    setFlagged(false);
    setPage(undefined);
    try {
      const data = await stocksApi.getNotices(code);
      if (data.code !== code || !Array.isArray(data.items)) throw Error();
      setPage(data);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  const matches = page?.items.filter(item => item.keywords.length);
  return <section className="space-y-2 text-sm">
    <button className="rounded-lg border border-border px-3 py-2" disabled={busy} onClick={load}>
      {busy ? t('查询公告中…','Checking…') : t('复核近期公告','Review notices')}</button>
    {failed && <p role="alert">{t('公告查询失败，无法判断是否有新公告。','Query failed. Notice coverage unknown.')}</p>}
    {page && <>
      <p>{code} · {t('东方财富公告 · 查询日期','Eastmoney notices · Checked')} {page.asOf}</p>
      {page.partial && <p>{t('部分记录无法核实，已跳过。','Unverified entries omitted.')}</p>}
      {page.more && <p>{t('仅查看最新一页，最多 20 条。','Latest page only, up to 20 notices.')}</p>}
      {!page.items.length ? <p>{t('来源未返回公告。','No notices returned.')}</p> : <>
        <label><input type="checkbox" checked={flagged} onChange={e=>setFlagged(e.target.checked)} />
          {t('只看标题关键词','Keyword matches only')} ({matches?.length}/{page.items.length})</label>
        <p>{t('标题可能提到风险解除。请打开公告，核对涉及金额、事项进展和原判断的失效条件。未命中也可能存在风险。',
          'A title may describe a resolved issue. Check amounts, status and thesis assumptions. Unflagged notices may also matter.')}</p>
        <div className="max-h-64 overflow-auto">{(flagged ? matches : page.items)?.map(item =>
          <a key={item.url} className="block border-t border-border py-2 underline" href={item.url} target="_blank" rel="noopener noreferrer">
            {item.date} · {item.title} <span className="text-amber-600">{item.keywords.join(' · ')}</span>
          </a>)}</div>
      </>}
    </>}
  </section>;
}
