import { useState } from 'react';
import { historyApi, type ReviewAudit } from '../api/history';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import { ReportMarkdownBody } from './report/ReportMarkdownBody';

export default function ReviewQuality() {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language==='en' ? en : zh;
  const [report,setReport] = useState<ReviewAudit>();
  const [content,setContent] = useState('');
  const [checked,setChecked] = useState(0);
  const [busy,setBusy] = useState(false);
  const [failed,setFailed] = useState(false);
  const [open,setOpen] = useState(false);
  async function load(id?:number) {
    setBusy(true);
    setFailed(false);
    setContent('');
    try {
      if (id) setContent(await historyApi.getMarkdown(id));
      else {
        setReport(undefined);
        setReport(await historyApi.reviewAudit());
        setChecked(Date.now());
      }
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  const trend = report?.trend;
  const stale = report && checked-Date.parse(report.checkedAt)>3*3600000;
  return <section className="min-w-0 space-y-3 rounded-2xl border border-border bg-card p-3 text-sm [overflow-wrap:anywhere]">
    <button aria-expanded={open} className="font-semibold" onClick={() => {
      if (!open && !busy) void load();
      setOpen(!open);
    }}>{t('近两周复盘与可靠性评测','Two-week reviews and quality checks')} {open?'−':'+'}</button>
    {open && <>
      {busy && <p>{t('正在读取…','Loading…')}</p>}
      {failed && <p role="alert">{t('无法读取，请检查本机评测任务或历史服务。','Check the local audit or history service.')}</p>}
      {report && trend && <>
        <p>{report.start} — {report.checkedAt.replace('T',' ')} · {stale ? t('评测已超过三小时','Over three hours old') :
          report.status==='failed' ? t('检查失败','Failed') : report.status==='review' ? t('有待复核项','Review needed') :
            t('功能检查通过','Functional checks passed')}</p>
        <p>{t('交易日覆盖','Sessions covered')} {report.rows.filter(r=>r.id).length}/{report.rows.length} ·
          {t('补录','Backfilled')} {report.rows.filter(r=>r.backfilled).length} ·
          {t('日期或正文异常','Date or content issues')} {report.invalidIds.length}</p>
        <p>{t('四指数收盘价一致','Four closes verified')} {report.rows.filter(r=>r.verified).length}/{report.rows.length} ·
          {t('正文可读','Readable')} {report.rows.filter(r=>r.readable).length}/{report.rows.length}</p>
        {[report.services,report.tests].map((checks,i)=><p key={i}>{i?t('回归测试组','Test suites'):t('本机服务','Services')} ·
          {Object.keys(checks).length ? Object.entries(checks).map(([k,v])=>k+(v?' ✓':' ✗')).join(' · ') : t('未测','Untested')}</p>)}
        <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
          {report.rows.map(r=><button key={r.date} className="rounded-lg border border-border p-2 text-left"
            disabled={!r.id || busy} onClick={()=>r.id && load(r.id)}>
            {r.date}<br/>{!r.id ? t('缺失','Missing') : r.backfilled?t('事后补录','Backfill'):t('原报告','Original')}
            {r.count>1 && ' ×'+r.count}{(!r.verified || !r.readable) && t(' · 待查',' · Check')}
          </button>)}
        </div>
        {content && <div className="max-h-96 overflow-auto"><ReportMarkdownBody content={content}/></div>}
        <h3>{t('均线规则回放 · 预测能力待验证','MA rule replay · Educational only')}</h3>
        <p>{t('五日方向相符','Five-session matches')} {trend.hits}/{trend.scored} ·
          {t('同样本始终看涨','Always-up baseline')} {trend.baseline}/{trend.scored} ·
          {t('均线分化','Mixed')} {trend.mixed} · {t('持平','Flat')} {trend.flat} · {t('缺失','Missing')} {trend.missing}</p>
        <p>{t('以这两周各交易日为终点，回看四个指数五个交易日前的收盘与 20、60 日均线排列。多头假设上涨，空头假设下跌。样本重叠且较少，不能据此认定有预测能力。补录不计入真实判断。',
          'Four indices, comparing MA ordering five sessions earlier with the eventual direction. Small overlapping samples cannot establish predictive skill. Backfills are excluded from live decisions.')}</p>
      </>}
    </>}
  </section>;
}
