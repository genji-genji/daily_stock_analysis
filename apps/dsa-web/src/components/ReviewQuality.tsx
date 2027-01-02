import { useEffect, useState } from 'react';
import { historyApi, type ReplayCounts, type ReviewAudit } from '../api/history';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import { replayByOutcome } from '../utils/investment';
import { ReportMarkdownBody } from './report/ReportMarkdownBody';

const ratio = (hits:number,n:number) => n ? hits + '/' + n : '—';

function AuditIntervals({data}:{data:NonNullable<ReviewAudit['intervals']>}) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language === 'en' ? en : zh;
  const {records,gaps,longest,incomplete} = data;
  const stamp = (s:string) => s.slice(0,19).replace('T',' ');
  return <div className={gaps || incomplete ? 'space-y-1 border-l-2 border-amber-500 pl-2' : 'space-y-1'}>
    <p>{t('近两周评测记录','Checks logged in two weeks')} {records} · {records < 2
      ? t('记录不足，无法计算间隔','Too few records to measure gaps')
      : <>{t('间隔超过 3 小时','Gaps over 3 hours')} {gaps}</>}</p>
    {longest && <p>{t('最长间隔','Longest gap')} {Math.floor(longest.seconds/3600)} {t('小时','h')} {Math.floor(longest.seconds/60)%60} {t('分钟','min')}
      {' · '}{t('上海时间','Shanghai')} {stamp(longest.start)} → {stamp(longest.end)}</p>}
    {incomplete && <p>{t('部分记录无法核实，请检查本机评测日志。','Some entries could not be verified. Check the local log.')}</p>}
    <p className="text-xs text-secondary-text">{t(
      '只比较已保存的相邻评测时间，含手动和失败记录。补录可以补齐复盘，无法证明任务按时运行。',
      'Compares consecutive logged times, including manual and failed checks. Backfills cannot prove that checks ran on schedule.')}</p>
  </div>;
}

function IndexReplay({data}:{data:ReviewAudit['indexReplay']}) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language === 'en' ? en : zh;
  if (!data) return null;
  if (data.status === 'mismatch') return <p role="alert">
    {t('沪深300收盘价与近期评测不一致，已暂停长区间回放。','CSI 300 closes conflict with the recent audit. Replay withheld.')}
    {' '}{data.dates.join(' / ')}</p>;
  if (data.status === 'unavailable') return <p>{t(
    '沪深300长区间行情未核实，暂不展示该项回放。','Longer CSI 300 history unverified. Replay unavailable.')}</p>;
  const score = (r:ReplayCounts, group:'period'|'year'|'phase') => {
    const result = replayByOutcome(r);
    if (!result) return <p role="alert">{t('方向计数不一致，暂停展示该组得分。','Direction counts disagree. Scores withheld for this group.')}</p>;
    const {up,down,balanced} = result;
    return <>
      <p>{t('方向相符','Matches')} {ratio(r.hits,r.scored)}
        {' · '}{t('始终看涨','Always up')} {ratio(up,r.scored)}
        {' · '}{t('始终看跌','Always down')} {ratio(down,r.scored)}</p>
      {group==='year' && <p>{t('看涨后上涨','Up after bullish')} {ratio(r.bullHits,r.bullish)}
        {' · '}{t('看跌后下跌','Down after bearish')} {ratio(r.bearHits,r.bearish)}</p>}
      {group!=='phase' && <p>{t('实际上涨中看涨','Up moves identified')} {ratio(r.bullHits,up)}
        {' · '}{t('实际下跌中看跌','Down moves identified')} {ratio(r.bearHits,down)}</p>}
      <p>{t('平衡准确率','Balanced accuracy')} <strong>{balanced===null ? '—' : (100*balanced).toFixed(1)+'%'}</strong></p>
    </>;
  };
  return <details className="space-y-2 rounded-xl border border-border p-3 tabular-nums">
    <summary className="cursor-pointer font-medium">
      {t('沪深300 · 分年检验均线规则','CSI 300 · Yearly MA replay')}</summary>
    <p>{data.source} · {t('信号日期','Signal dates')} {data.first} — {data.last}
      {' · '}{t('结果截至','Outcomes through')} {data.through}</p>
    <p>{t('600 个收盘价，排除上海当天。与近期评测核对的收盘日数','600 closes excluding today in Shanghai. Recent closes compared')}
      {' '}{data.checked}。{t('来源可能相同，无法独立证明行情准确。','Feeds can share a source.')}</p>
    <p>{t('每天收盘后，收盘价高于 20 日均线且 20 日线高于 60 日线时看涨，反向排列时看跌。比较第 5 个交易日的收盘方向，均线分化和期末持平不评分。',
      'After the close, assume up for close > MA20 > MA60 and down for the reverse. Compare with the fifth subsequent close. Mixed signals and flat outcomes are unscored.')}</p>
    <div className="rounded-lg bg-teal-500/10 p-2">
      <h4 className="font-semibold">{t('全段 · 相同样本','Full period · Same observations')}</h4>
      {score(data.total,'period')}
      <p>{t('均线分化','Mixed')} {data.total.mixed} · {t('持平','Flat')} {data.total.flat}</p>
      <p className="text-xs">{t(
        '平衡准确率把实际上涨和实际下跌各算一半，取两组识别率的平均值。两种结果都出现时，始终猜同一个方向得 50%。缺少任一方向时不计算。',
        'Balanced accuracy averages the share of actual rises identified and the share of actual falls identified. A constant guess scores 50% when both occur. No score if either is absent.')}</p>
    </div>
    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
      {data.years.map(row => <div key={row.year} className="rounded-lg border border-border p-2">
        <h4 className="font-semibold">{row.year}</h4>
        {score(row,'year')}
        <p>{t('均线分化','Mixed')} {row.mixed} · {t('持平','Flat')} {row.flat}</p>
      </div>)}
    </div>
    <p>{t('按信号年份归组，首尾年份可能不完整。「看涨后上涨」只看发出看涨信号的样本，「实际上涨中看涨」只看后来上涨的样本。各年涨跌分布不同，合并后的平衡准确率可能高于或低于每一年。事后挑选更准的方向无法代表事前判断。',
      'Grouped by signal year. Boundary years may be partial. “Up after bullish” uses bullish calls, while “Up moves identified” uses actual rises. If outcome mixes differ, pooled balanced accuracy can fall outside the yearly range. Choosing a direction in hindsight is not a forecast.')}</p>
    <h4 className="font-medium">{t('换个起点，结果还一致吗？','Does the starting day matter?')}</h4>
    {data.phases.map(row => <div key={row.start} className="flex flex-wrap gap-x-3">
      <span>{row.start}</span>{score(row,'phase')}</div>)}
    <p className="text-xs text-muted-foreground">{t(
      '从前五个信号日分别起步，每隔五个交易日观察一次。每组内收益区间不重叠，各组之间仍有重叠。五组是上方样本的拆分。历史回放未计费用与成交限制，不能当作个人判断记录、交易收益或未来胜率。',
      'Start on each of the first five dates and advance five sessions at a time. Returns do not overlap within a group, but can overlap across groups. These split the same data. No costs or execution constraints. This measures historical directions, not personal decisions, profits or future odds.')}</p>
  </details>;
}

function PreviewStatus({preview}: {preview:NonNullable<ReviewAudit['preview']>}) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language==='en' ? en : zh;
  const build = {
    current:t('部署版本与本机前端源码一致','Preview matches local web sources'),
    different:t('部署版本与本机前端源码不一致，请核对构建','Preview differs from local web sources. Check the build.'),
    unknown:t('部署版本待核实','Preview build unverified'),
  };
  const browser = {
    passed:t('持仓页、投研页和压力测试均已显示填报快照','Snapshot visible in holdings, research and stress test'),
    snapshotFailed:t('快照读取或展示校验失败，请核对本机文件与页面','Snapshot check failed. Check the local file and display.'),
    failed:t('浏览器未能验证两个页面，请检查本机预览','Browser could not verify both pages. Check the preview.'),
    unconfigured:t('未配置本机快照，无法验证持仓展示','No local snapshot configured. Holdings display unverified.'),
    unavailable:t('浏览器不可用，页面展示待核实','Browser unavailable. Rendering unverified.'),
    skipped:t('本轮未运行浏览器检查','Browser check skipped'),
  };
  return <p className="text-sm">{build[preview.build]} · {browser[preview.browser]}</p>;
}

export default function ReviewQuality() {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language==='en' ? en : zh;
  const [report,setReport] = useState<ReviewAudit>();
  const [content,setContent] = useState('');
  const [selected,setSelected] = useState<number>();
  const [checked,setChecked] = useState(0);
  const [busy,setBusy] = useState(false);
  const [failed,setFailed] = useState(false);
  const [open,setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const tick = window.setInterval(() => setChecked(Date.now()), 60000);
    return () => window.clearInterval(tick);
  }, [open]);
  async function load(id?:number) {
    setBusy(true);
    setFailed(false);
    setContent('');
    setSelected(id);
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
  const reasons = {
    outside:t('不属于已收盘交易日','Outside completed sessions'),
    early:t('生成时间早于收盘','Generated before the close'),
    future:t('报告日期在未来','Future date'),
    empty:t('正文为空','Empty report'),
    invalid:t('日期或记录格式异常','Invalid date or record'),
  };
  const duplicates = report?.rows.filter(r => r.count > 1 && r.versions?.length) ?? [];
  const excluded = report?.exclusions?.find(x => x.id === selected);
  const selectedRow = report?.rows.find(r => r.versions?.some(v => v.id === selected));
  const version = selectedRow?.versions?.find(v => v.id === selected);
  // The audit normalizes timestamps to Shanghai time. Count sessions, not files.
  const covered = report?.rows.filter(r => r.id) ?? [];
  const timed = covered.every(r => r.versions?.length === r.count);
  const sameDay = covered.filter(r => r.versions?.some(v => !v.backfilled && v.generatedAt.slice(0,10) === r.date));
  const onlyBackfills = covered.filter(r => r.versions?.every(v => v.backfilled));
  const timing = (day:string, stamp:string, replay:boolean) => replay ? t('事后补录','Backfill')
    : stamp.slice(0,10) === day ? t('当日原报告','Same-day original') : t('跨日原报告','Later original');
  return <section className="min-w-0 space-y-3 rounded-2xl border border-border bg-card p-3 text-sm [overflow-wrap:anywhere]">
    <button aria-expanded={open} className="font-semibold" onClick={() => {
      if (!open && !busy) void load();
      setOpen(!open);
    }}>{t('近两周复盘与可靠性评测','Two-week reviews and quality checks')} {open?'−':'+'}</button>
    {open && <>
      {busy && <p>{t('正在读取…','Loading…')}</p>}
      {failed && <p role="alert">{t('无法读取，请检查本机评测任务或历史服务。','Check the local audit or history service.')}</p>}
      {report && <>
        <p>{report.start} — {report.checkedAt.replace('T',' ')} · {
          report.status==='failed' ? t('检查失败','Failed') : report.status==='review' ? t('有待复核项','Review needed') :
            t('功能检查通过','Functional checks passed')}{stale && t(' · 评测已超过三小时',' · Over three hours old')}</p>
        {[report.services,report.tests].map((checks,i)=><p key={i}>{i?t('回归测试组','Test suites'):t('本机服务','Services')} ·
          {Object.keys(checks).length ? Object.entries(checks).map(([k,v])=>k+(v?' ✓':' ✗')).join(' · ') : t('未测','Untested')}</p>)}
        {report.preview && <PreviewStatus preview={report.preview}/>}
        {report.intervals && <AuditIntervals data={report.intervals}/>}
        {report.interrupted && <p role="alert">{t('本次交易日或复盘核对中断，覆盖率与历史表现暂不可用。请检查本机评测日志。',
          'Review audit interrupted. Coverage and historical results unavailable. Check local logs.')}</p>}
      </>}
      {report && trend && <>
        <p>{t('交易日覆盖','Sessions covered')} {covered.length}/{report.rows.length} ·
          {t('日期或正文异常','Date or content issues')} {report.invalidIds.length}</p>
        {!!covered.length && timed && <div className="space-y-1 rounded-lg bg-teal-500/10 p-2">
          <p>{t('有当日原报告','Same-day original')} {sameDay.length} · {t('原报告均跨日','Only later originals')} {covered.length-sameDay.length-onlyBackfills.length} · {t('仅有补录','Backfills only')} {onlyBackfills.length}</p>
          <p className="text-xs">{t('按交易日计数。跨日原报告和补录可供复查，不能当成当天已经给出的判断。收盘价核对通过也无法证明判断准确。',
            'Counts are by session. Later reports and backfills cannot establish what was known that day. Matching closes do not validate forecasts.')}</p>
        </div>}
        <p>{t('四指数收盘价一致','Four closes verified')} {report.rows.filter(r=>r.verified).length}/{report.rows.length} ·
          {t('正文可读','Readable')} {report.rows.filter(r=>r.readable).length}/{report.rows.length}</p>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
          {report.rows.map(r=><button key={r.date} className="rounded-lg border border-border p-2 text-left"
            disabled={!r.id || busy} onClick={()=>r.id && load(r.id)}>
            {r.date}<br/>{!r.id ? t('缺失','Missing') : r.backfilled?t('事后补录','Backfill'):t('原报告','Original')}
            {r.count>1 && ' ×'+r.count}{(!r.verified || !r.readable) && t(' · 待查',' · Check')}
          </button>)}
        </div>
        {(!!report.exclusions?.length || !!duplicates.length) &&
          <div className="space-y-2 rounded-xl border border-border p-3">
            <h3 className="font-medium">{t('复核记录 · 每日只计一次','Review records · Count each session once')}</h3>
            {report.exclusions?.map(item => <div key={item.id}>
              <button className="text-left underline" disabled={busy || item.reason === 'empty'} onClick={() => load(item.id)}>
                #{item.id} · {item.date ?? '—'} · {reasons[item.reason]} · {t('已排除','Excluded')}</button>
              {item.match && <p>{t('四个指数点位与以下收盘日一致','Four index closes match')} {item.match}。
                {t('仅供排查，不能将正文或判断追溯到该日。','Price matches cannot backdate commentary or forecasts.')}</p>}
            </div>)}
            {duplicates.map(r => <div key={r.date}>
              <p>{r.date} · {t('同日多份，优先展示当日原报告','Multiple reports · Same-day originals first')}</p>
              {r.versions?.map(v => <button key={v.id} disabled={busy} className="block py-1 text-left underline"
                onClick={() => load(v.id)}>
                #{v.id} · {v.generatedAt.slice(0,19).replace('T',' ')} · {timing(r.date,v.generatedAt,v.backfilled)}
                {' · '}{v.verified?t('点位一致','Prices match'):t('点位待查','Check prices')}
                {' · '}{v.readable?t('可读','Readable'):t('正文待查','Check text')}
              </button>)}
            </div>)}
          </div>}
        {content && <div>
          <p className="font-semibold">#{selected} {excluded && t(' · 已排除，未计入交易日覆盖',' · Excluded from session coverage')}</p>
          {selectedRow && version && <p className="mb-2 text-sm">
            {timing(selectedRow.date,version.generatedAt,version.backfilled)} · {t('交易日','Session')} {selectedRow.date}
            {' · '}{t('生成时间（上海）','Generated (Shanghai)')} {version.generatedAt.slice(0,19).replace('T',' ')}
          </p>}
          <div className="max-h-96 overflow-auto"><ReportMarkdownBody content={content}/></div>
        </div>}
        <h3>{t('均线规则回放 · 预测能力待验证','MA rule replay · Educational only')}</h3>
        <p>{t('五日方向相符','Five-session matches')} {ratio(trend.hits,trend.scored)} ·
          {t('同样本始终看涨','Always-up baseline')} {ratio(trend.baseline,trend.scored)} ·
          {t('同样本始终看跌','Always-down baseline')} {ratio(trend.scored-trend.baseline,trend.scored)} ·
          {t('均线分化','Mixed')} {trend.mixed} · {t('持平','Flat')} {trend.flat} · {t('缺失','Missing')} {trend.missing}</p>
        <p>{t('以这两周各交易日为终点，回看四个指数五个交易日前的收盘与 20、60 日均线排列。多头假设上涨，空头假设下跌。样本重叠且较少，不能据此认定有预测能力。补录不计入真实判断。',
          'Four indices, comparing MA ordering five sessions earlier with the eventual direction. Small overlapping samples cannot establish predictive skill. Backfills are excluded from live decisions.')}</p>
        <IndexReplay data={report.indexReplay}/>
      </>}
    </>}
  </section>;
}
