import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { portfolioApi } from '../api/portfolio';
import { screeningApi } from '../api/screening';
import { stocksApi } from '../api/stocks';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import DecisionJournal from '../components/DecisionJournal';
import ReviewQuality from '../components/ReviewQuality';
import PortfolioScenarios, { type ScenarioStudy } from '../components/PortfolioScenarios';
import { ScenarioComparison } from '../components/ScenarioComparison';
import { RiskReadout, SnapshotAllocation, SnapshotStress } from '../components/RiskReviewPanel';
import FundDeclines from '../components/FundDeclines';
import FundDisclosureReview from '../components/FundDisclosureReview';
import { isEmptyLedger, startReview, type RiskReview } from '../utils/riskReview';
import { LocalHoldings } from '../components/LocalHoldings';
import { useLocalHoldings } from '../hooks/useLocalHoldings';
import HistoryPractice from '../components/HistoryPractice';
import CandleLesson from '../components/CandleLesson';
import NoticeReview from '../components/NoticeReview';
import { FinancialReadout } from '../components/StockValuation';
import MarketContext from '../components/MarketContext';
import WatchReview from '../components/WatchReview';
import { dailyNotice, dailyReview, screeningTime } from '../utils/investment';
import { formatSignedPct } from '../utils/portfolioFormat';

function useRead<T>(loader: (key: string) => Promise<T>, key: string) {
  const [state, setState] = useState<{key: string; value?: T; failed?: boolean}>();
  useEffect(() => {
    if (!key) return;
    let live = true;
    loader(key).then(value => { if (live) setState({key, value}); })
      .catch(() => { if (live) setState({key, failed: true}); });
    return () => { live = false; };
  }, [key, loader]);
  return state?.key === key ? state : undefined;
}

const snapshot = (key: string) => portfolioApi.getSnapshot({ includeRealtime: key.startsWith("live:") });
const risk = (key: string) => portfolioApi.getRisk({ includeRealtime: key.startsWith("live:") });
const evidence = (key: string) => stocksApi.getEvidence(key.split(':')[0]);
async function history(key: string) {
  const code = key.split(':')[0];
  const result = await stocksApi.getHistory(code, 120);
  if (result.stockCode !== code || result.period !== 'daily') throw new Error('Unexpected daily series');
  return result;
}
async function candidates(key: string) {
  const [strategy, mode] = key.split(':');
  if (mode === 'run') {
    const result = await screeningApi.screenRules(strategy);
    return {result, date: new Date().toISOString(), archived: false, source: result.snapshotSource};
  }
  const list = await screeningApi.getHistory({market: 'cn', strategy, limit: 1});
  if (!list.runs.length) return null;
  const first = list.runs[0];
  const run = await screeningApi.getRun(first.runId);
  if (run.runId !== first.runId || run.strategy !== strategy || run.market !== 'cn')
    throw new Error('Unexpected screening history');
  return {result: run.result, date: run.createdAt, archived: true,
    source: run.snapshotSource || run.result.snapshotSource || first.snapshotSource};
}

const screenFeeds = new Map([
  ['sina','Sina'], ['efinance','efinance'], ['akshare_em','AKShare'], ['em_datacenter','Eastmoney'], ['tushare','Tushare'],
]);

const card = 'min-w-0 [overflow-wrap:anywhere] rounded-2xl border border-border bg-card p-3 sm:p-5 shadow-sm';
const row = 'flex flex-wrap items-center justify-between gap-2 border-b border-border/60 py-3 last:border-0';
const btn = 'rounded-lg border border-border px-3 py-2 text-sm hover:bg-surface disabled:opacity-50';
const muted = 'text-sm text-secondary-text';
type Thesis = { code: string; reason: string; invalidation: string; due: string };
const thesisKey = 'dsa.investment.theses.v1';

function readTheses(): Thesis[] | null {
  try {
    const data = JSON.parse(localStorage.getItem(thesisKey) ?? '[]');
    if (!Array.isArray(data) || !data.every(item => item && typeof item.code === 'string'
      && /^[0-9]{6}$/.test(item.code) && typeof item.reason === 'string'
      && typeof item.invalidation === 'string' && typeof item.due === 'string'
      && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(item.due))) return null;
    return data;
  } catch { return null; }
}

const watchKey = 'dsa.investment.watch.v1';

export default function InvestmentPage() {
  const { language } = useUiLanguage();
  const t = (zh: string, en: string) => language === 'en' ? en : zh;
  const [version, refresh] = useState(1);
  const local = useLocalHoldings();
  const [manual, setManual] = useState<RiskReview | null>();
  const review = manual === undefined && local.snapshot ? startReview(local.snapshot) : manual ?? undefined;
  const [simulation, setSimulation] = useState<{checkedDay:string; study:ScenarioStudy}>();
  const { hash } = useLocation();
  useEffect(() => {
    if (hash !== '#funds' && hash !== '#scenarios') return;
    const panel = document.getElementById(hash.slice(1));
    if (panel instanceof HTMLDetailsElement) {
      panel.open = true;
      panel.scrollIntoView?.({block: 'start'});
    }
  }, [hash, local.loading]);
  const [query, setQuery] = useState('quality_value:history:1');
  const [symbol, select] = useState('');
  const [lookup, retry] = useState(0);
  const [watch, setWatch] = useState<string[]>(() => {
    try {
      const data = JSON.parse(localStorage.getItem(watchKey) || '[]');
      return Array.isArray(data) ? Array.from(new Set<string>(data.filter(c => typeof c === 'string' && /^\d{6}$/.test(c)))) : [];
    } catch { return []; }
  });
  const [notes, setNotes] = useState(readTheses);
  const [notice, setNotice] = useState<'saved' | 'error' | 'removed' | null>(null);
  // Re-evaluate open charts at Shanghai midnight and the closing bell, without fetching quotes.
  const [, setClock] = useState(0);
  useEffect(() => {
    let timer: number;
    const schedule = () => {
      const now = new Date();
      const day = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Shanghai'}).format(now);
      const close = Date.parse(day + 'T15:00:00+08:00');
      const next = now.getTime() < close ? close : close + 9 * 3600000;
      timer = window.setTimeout(update, next - now.getTime());
    };
    function update() {
      window.clearTimeout(timer);
      setClock(n => n+1);
      schedule();
    }
    schedule();
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  // Scenario prices exclude the request day. A response begun before midnight
  // must not supply the new day's brief, even if it arrives after midnight.
  const study = simulation?.checkedDay === today ? simulation.study : undefined;
  const current = notes?.find(n => n.code === symbol);
  const ordered = [...(notes ?? [])].sort((a,b) => a.due.localeCompare(b.due));
  const due = ordered.filter(n => n.due <= today);
  const saveNote = (note?: Thesis) => {
    const latest = readTheses();
    if (!latest) { setNotice('error'); return; }
    const next = latest.filter(n => n.code !== symbol);
    if (note) next.push(note);
    try {
      localStorage.setItem(thesisKey, JSON.stringify(next));
      setNotes(next);
      setNotice(note ? 'saved' : 'removed');
    } catch { setNotice('error'); }
  };
  const [storageError, setStorageError] = useState(false);
  const [live, setLive] = useState(false);
  const portfolioKey = (live ? 'live:' : 'close:') + version;
  const account = useRead(snapshot, portfolioKey);
  const risks = useRead(risk, portfolioKey);
  const pool = useRead(candidates, query);
  const screen = pool?.value;
  const time = screen && screeningTime(screen.date);
  const feed = screenFeeds.get(screen?.source ?? '');
  const stale = screen?.result.degradation?.some(item => item.startsWith('Snapshot source fallback: last_good_cache stale'));
  const cached = stale || screen?.source === 'last_good_cache' || screen?.result.snapshotSource === 'last_good_cache';
  const showPicks = time?.days === 0 && feed && !cached;
  const ranking = screen?.result.rankingMode ?? (screen?.result.llmRanked == null ? '' : screen.result.llmRanked ? 'llm' : 'factor');
  const screenSummary = screen && <div className="my-2 space-y-1 text-sm">
    <p>{screen.archived ? t('历史筛选保存于','Screen saved') : t('本次筛选返回于','Screen received')}{' '}
      {time ? <>{time.stamp} {t('上海时间','Shanghai')}
        {time.days > 0 && <> · {time.days} {t('个自然日前',time.days === 1 ? 'calendar day ago' : 'calendar days ago')}</>}</>
        : t('时间待核实','Time unverified')}</p>
    <p>{screen.result.candidateCount} {t('只候选','candidates')} · {ranking === 'llm' ? t('模型排序','Model ranked')
      : ranking === 'factor' ? t('因子排序','Factor ranked') : t('排序方式未知','Ranking unknown')} · {t('快照样本','Snapshot size')} {screen.result.snapshotCount ?? '—'}</p>
    <p className={showPicks ? muted : 'font-medium'}>{stale ? t('过期缓存','Stale cache') : cached ? t('缓存快照','Cached snapshot')
      : feed ?? t('快照来源未知','Unknown source')} · {t('筛选时间不能确认行情日期，请点选候选核对最近收盘日。',
        'Screen time does not establish the quote date. Open a candidate to check the latest close.')}</p>
  </div>;
  const chart = useRead(history, symbol ? symbol + ':' + version + ':' + lookup : '');
  const [request, setRequest] = useState('');
  const facts = useRead(evidence, request);
  const data = facts?.value;
  const daily = chart?.value && dailyReview(chart.value, today);
  const signals = daily?.signal;
  const barNotice = daily && dailyNotice(daily,t);
  const recheck = () => {
    setDestination('trend-result');
    retry(v => v+1);
  };
  const strategy = query.split(':')[0];
  const portfolio = account?.value;
  const snapshotOnly = !!review && isEmptyLedger(portfolio);
  const ledgerLabel = t('账户交易账本 · 与填报快照分开统计','Transaction ledger · Separate from the snapshot');
  const positions = portfolio?.accounts.flatMap(a => a.positions.map(p => ({...p, account: a.accountName, id: a.accountId})));
  const r = risks?.value;
  const checks = positions?.map(p => {
    const missing = p.priceAvailable === false || p.priceSource === 'missing' || !(p.lastPrice > 0);
    const loss = r?.stopLoss?.items.find(item => item.accountId === p.id && item.symbol === p.symbol);
    const warning = missing ? t('缺少报价','Missing price')
      : p.priceStale ? t('报价滞后','Stale price')
      : loss && (r?.asOf !== portfolio?.asOf || loss.lastPrice !== p.lastPrice)
        ? t('风险与持仓快照不一致，请刷新','Snapshots differ, refresh')
        : loss ? (loss.isTriggered ? t('触及止损线','Loss limit reached') : t('接近止损线','Near loss limit'))
          + ' · ' + t('亏损','Loss') + ' ' + loss.lossPct + '%' : '';
    return {...p, missing, warning};
  });
  const flags = [
    r?.concentration?.alert && t('单股集中度超限', 'Stock weight limit'),
    r?.sectorConcentration?.alert && t('行业集中度超限', 'Sector weight limit'),
    r?.drawdown?.alert && t('组合回撤超限', 'Drawdown limit'),
    r?.stopLoss && r.stopLoss.nearCount > r.stopLoss.triggeredCount && t('接近止损线', 'Near loss limit'),
    !!r?.stopLoss?.triggeredCount && t('触及止损线', 'Loss limit reached'),
    (r?.drawdown?.fxStale || portfolio?.fxStale) && t('汇率已过期', 'Stale FX'),
    (portfolio?.dataQuality === 'partial' || positions?.some(p => p.priceStale || p.priceAvailable === false)) && t('部分持仓估价不完整', 'Incomplete valuation'),
  ].filter(Boolean);
  const [practice,setPractice] = useState(false);
  const [brief, setBrief] = useState<'pre' | 'post' | null>(null);
  const issues = checks?.filter(p => p.warning);
  const dated = checks?.filter(p => !p.missing && !p.priceStale && p.priceDate === today);
  const unavailable = t('不可用','Unavailable');
  const loading = t('读取中…','Loading…');
  const failure = t('读取失败，请检查服务后刷新。','Unavailable. Check the service and refresh.');
  const [destination, setDestination] = useState('trend-result');
  useEffect(() => {
    if (!lookup) return;
    const target = document.getElementById(destination) ?? document.getElementById('trend-result');
    target?.scrollIntoView?.({block: 'start'});
  }, [destination, lookup]);
  const pick = (code: string, section = 'trend-result') => {
    setDestination(section);
    setNotice(null);
    setRequest('');
    retry(v => v+1);
    select(code.replace(/^(sh|sz|bj)/i, '').replace(/\.(sh|sz|bj)$/i, ''));
  };
  const openRisk = () => {
    const panel = document.querySelector<HTMLDetailsElement>('#scenarios');
    if (panel) panel.open = true;
    const inputs = panel?.querySelector<HTMLDetailsElement>('#risk-review details');
    if (inputs) inputs.open = true;
    document.getElementById('risk-review')?.scrollIntoView();
  };
  const toggle = () => {
    const next = watch.includes(symbol) ? watch.filter(c => c !== symbol) : [...watch, symbol];
    setWatch(next);
    try { localStorage.setItem(watchKey, JSON.stringify(next)); setStorageError(false); }
    catch { setStorageError(true); }
  };
  return <div className="mx-auto max-w-7xl space-y-5 px-3 pb-12 pt-4 text-foreground">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-2xl font-semibold">{t('投资研究中心','Investment desk')}</h1>
        <p className={muted}>{t('A 股 · 波段与中长线','A shares · Swing and long-term research')}</p></div>
      <button className={btn} onClick={() => setPractice(!practice)}>
        {practice ? t('返回研究页','Back to desk') : t('历史行情练习','Historical practice')}</button>
      {!practice && <button className={btn} onClick={() => {if (request) setRequest(symbol + ':' + Date.now()); refresh(v => v+1); setQuery(strategy + ':history:' + Date.now());}}>
        {t('刷新数据','Refresh')}</button>}
    </header>
    {practice && <HistoryPractice initialCode={symbol} />}
    <div hidden={practice} className="space-y-5">
    <LocalHoldings source={{loading:local.loading, failed:local.failed && manual === undefined, snapshot:review?.origin}}/>
    <ReviewQuality />
    {!local.loading && <PortfolioScenarios today={today} review={review} onReview={r => setManual(r ?? null)}
      report={study} setReport={result => setSimulation(result && {checkedDay:today, study:result})}/>}
    {simulation && !study && <p role="status" className={card + ' text-sm'}>
      {t('压力测试查询于','Stress test requested on')} {simulation.checkedDay} · {t('行情截至','Prices through')} {simulation.study.r.last}。
      {t('上海日期已变，试算输入已保留。请在持仓压力测试中重新比较四种方案，再查看模拟与简报。',
        'The Shanghai date changed. Your inputs are intact. Run the four scenarios again to update the simulation and brief.')}
    </p>}
    <section className={card} aria-label={t('站内简报','Daily brief')}>
      <div className="flex flex-wrap items-center gap-2">
        {(['pre','post'] as const).map(mode =>
          <button key={mode} className={btn + ' aria-pressed:bg-teal-500/15'} aria-pressed={brief === mode}
            onClick={() => setBrief(brief === mode ? null : mode)}>
            {mode === 'pre' ? t('盘前简报','Pre-market') : t('盘后简报','Post-market')}
          </button>)}
        <span className={muted}>{today} · {t('上海时间','Shanghai')}</span>
      </div>
      <MarketContext today={today} />
      {!local.loading && <FundDisclosureReview key={review?.origin.codes.join('-') ?? 'manual'}
        origin={review?.origin} today={today} brief={brief} study={study}/>}
      {brief && <div className="mt-3 space-y-2 text-sm">
        {study && <FundDeclines study={study} brief={brief}/>}
        {study && <ScenarioComparison study={study} brief={brief}/>}
        {review && <div className="rounded-xl border border-border p-3">
          <RiskReadout review={review} today={today}/>
          <button className="underline" onClick={openRisk}>{t('检查本机快照与出入金','Review local snapshot and cash flows')}</button>
          <p className="mt-2 border-t border-border pt-2">{t('快照个股','Snapshot stock')} · {review.origin.codes[2]}</p>
          <p className={muted}>{t('增发可能改变每股指标，分红需核对登记日和到账记录。标题匹配不代表利好或利空。',
            'Issuance may change per-share metrics. Check dividend record dates and receipts. Title matches do not imply direction.')}</p>
          <NoticeReview key={review.origin.codes[2]} code={review.origin.codes[2]}/>
        </div>}
        <p className={muted}>{t('按当前页面快照汇总，未核实交易日和收盘状态。市场新闻未接入，公告需单独查询。',
          'Page snapshots only. Session and close unverified. Market news excluded. Check notices on demand.')}</p>
        {brief === 'pre' ? <>
          <h3>{t('开盘前核对失效条件','Review invalidation conditions')}</h3>
          {!notes ? unavailable : !due.length ? t('本地没有到期记录','No local reviews due') :
            due.map(n => <button key={n.code} className="block text-left underline"
              onClick={() => pick(n.code,'thesis-editor')}>{n.due} · {n.code} · {n.invalidation}</button>)}
          <p>{t('筛选记录','Screen')} · {strategy}</p>
          {!pool ? loading : pool.failed ? unavailable : screenSummary || t('无记录','No run')}
          {screen && !showPicks && <p>{t('盘前仅列出今天筛选且来源明确的非缓存候选。可查看原名单或重新筛选。',
            'Only same-day screens from known, non-cache sources are listed here. View the list or run another screen.')}</p>}
          {showPicks && screen?.result.candidates.slice(0,3).map(c =>
            <button key={c.code} className="mr-3 underline" onClick={() => pick(c.code)}>{c.code} {c.name}</button>)}
          <a href="#desk-screen" className="underline">{t('核对筛选样本与排序','Check sample and ranking')}</a>
        </> : <>
          <h3>{t('收盘后核对估值与回撤','Review valuation and drawdown')}</h3>
          {snapshotOnly ? <p>{t(
            '交易账本尚无账户。仅凭填报快照无法核实盘后盈亏与组合回撤。',
            'No ledger accounts. The snapshot alone cannot establish closing P/L or drawdown.')}</p> : <>
            {review && <p className={muted}>{ledgerLabel}</p>}
            {review && checks?.length === 0 ? <p>{t('交易账本暂无证券报价记录。','No ledger securities to price.')}</p> : checks && portfolio && <>
              <p>{t('当日有效报价记录','Non-stale prices dated today')} {dated?.length}/{checks.length}
                {' · '}{t('浮动盈亏（持仓累计）','Unrealized P&L since entry')} {portfolio.currency} {portfolio.unrealizedPnl?.toLocaleString() ?? '—'}</p>
              {checks.length !== dated?.length && <p>{t('部分报价缺失、滞后或日期不符，请先核对估值。',
                'Check missing, stale or differently dated prices before reviewing valuation.')}</p>}
            </>}
            <p>{t('组合当前回撤','Portfolio drawdown')} · {r?.drawdown?.seriesPoints ? r.drawdown.currentDrawdownPct + '%' : '—'}</p>
          </>}
          <a href="#timing" className="underline">{t('核对自选日线','Check watchlist closes')} ({watch.length})</a>
        </>}
        {!snapshotOnly && <p>{t('账户快照','Portfolio snapshot')} · {portfolio ? portfolio.asOf || '—' : account?.failed ? unavailable : loading}
          {' · '}{t('风险报告','Risk report')} · {r ? r.asOf || '—' : risks?.failed ? unavailable : loading}</p>}
        {snapshotOnly && risks?.failed && <p role="alert">{t('交易账本风险报告不可用','Ledger risk report unavailable')}</p>}
        {portfolio && r && portfolio.asOf !== r.asOf && <p>{t('报告日期不一致，请刷新','Report dates differ. Refresh data.')}</p>}
        {flags.length > 0 && <p>{flags.join(' · ')}</p>}
        {issues?.slice(0,3).map(p => <button key={p.id + ':' + p.symbol} className="block text-left underline"
          onClick={() => pick(p.symbol)}>{p.symbol} · {p.account} · {p.warning} · {p.priceDate || '—'}</button>)}
        <a className="block underline" href="#desk-risk">{t('查看完整风险与数据缺口','Review risks and data gaps')}</a>
      </div>}
    </section>
    <div className="grid gap-4 md:grid-cols-2">
      <section className={card}>
        <div className="flex justify-between"><h2>{t('持仓概览','Holdings')}</h2>
          <Link className="underline" to="/portfolio">{t('管理账户','Accounts')}</Link></div>
        {review && <SnapshotAllocation review={review} today={today}/>}
        {snapshotOnly ? <p className={muted}>{t(
          '仅展示填报快照。交易账本尚无账户，盘中报价不会更新这些金额。',
          'Reported values only. No ledger accounts. Live quotes do not update this snapshot.')}</p> : <>
          {review && <h3 className="border-t border-border pt-3 text-sm font-medium">{ledgerLabel}</h3>}
          <label className="mt-2 flex items-center gap-2">
            <input type="checkbox" checked={live} onChange={e => setLive(e.target.checked)} />
            {t('尝试盘中报价（持仓与风险）','Try live prices for holdings and risk')}
          </label>
          <p className={muted}>{t('按需查询，可能回退至历史收盘价。独立自选请在下方检查日线。','On demand with close fallback. Check independent watchlist closes below.')}</p>
          {portfolio ? <>
            <div className="my-3 text-2xl tabular-nums">{portfolio.currency} {portfolio.totalEquity?.toLocaleString()}</div>
            <p className={muted}>{portfolio.asOf} · {t('浮动盈亏','Unrealized')} {portfolio.unrealizedPnl?.toLocaleString()}</p>
            {!positions?.length && <p>{t('交易账本暂无证券持仓。','No securities in the transaction ledger.')}</p>}
            <div className="max-h-56 overflow-auto">{checks?.map(p => <div key={p.id + ':' + p.symbol} className={row}>
              <button className="underline" onClick={() => pick(p.symbol)}>{p.symbol}</button>
              <span className={muted}>{p.account} · {p.priceDate || '—'}</span>
              <span>{p.missing ? t('缺少报价','Missing price') :
                [p.priceSource === 'realtime_quote' ? t('盘中','Live') : p.priceSource === 'history_close' ?
                  t('收盘','Close') : t('来源未知','Unknown source'), p.currency, p.lastPrice].join(' ')}</span>
              <span>{p.missing ? '—' : formatSignedPct(p.unrealizedPnlPct)} {p.priceStale && t('滞后','Stale')}</span>
            </div>)}</div>
          </> : <p className={muted}>{account?.failed ? failure : loading}</p>}
        </>}
      </section>
      <section id="desk-risk" className={card + ' scroll-mt-20'}>
        <div className="flex justify-between"><h2>{t('风险复核','Risk checks')}</h2>
          <Link className="underline" to="/alerts">{t('预警管理','Alerts')}</Link></div>
        {review && <>
          <SnapshotStress review={review} today={today}/>
          <button type="button" className="mb-3 text-sm underline" onClick={openRisk}>
            {t('复核实际出入金与风险预算','Review actual flows and loss budget')}</button>
          {!snapshotOnly && <h3 className="border-t border-border pt-3 text-sm font-medium">{ledgerLabel}</h3>}
        </>}
        {!r && <p>{risks?.failed ? failure : loading}</p>}
        {r && !snapshotOnly && <div className="my-4 grid grid-cols-2 gap-3">
          <div>{t('当前回撤','Drawdown')}<p className="text-xl">{r.drawdown?.seriesPoints ? r.drawdown.currentDrawdownPct + '%' : '—'}</p></div>
          <div>{t('最大个股权重','Top weight')}<p className="text-xl">{r.concentration?.topWeightPct != null ? r.concentration.topWeightPct + '%' : '—'}</p></div>
        </div>}
        <div className="max-h-64 space-y-2 overflow-auto">
          {checks?.filter(p => p.warning).map(p =>
            <button key={p.id + ':' + p.symbol} onClick={() => pick(p.symbol)}
              className="block w-full break-words rounded-lg bg-amber-500/10 p-2 text-left">
              {p.account} · {p.symbol} {watch.includes(p.symbol) && t('自选','Watched')} · {p.warning}
            </button>)}
          {r?.concentration?.topPositions.filter(p => p.isAlert).map(p =>
            <button className="block underline" key={p.symbol} onClick={() => pick(p.symbol)}>
              {t('个股权重','Stock weight')} · {p.symbol} · {p.weightPct}%
            </button>)}
          {r?.sectorConcentration?.topSectors.filter(item => item.isAlert).map(item =>
            <p key={item.sector}>{t('行业权重','Sector weight')} · {item.sector} · {item.weightPct}%</p>)}
          {!!r?.sectorConcentration?.errors.length && <p>{t('行业数据不完整','Incomplete sector data')}</p>}
        </div>
        {due.length > 0 && <p className="my-2 rounded-lg bg-amber-500/10 p-2">
          {t('到期复核','Reviews due')} · {due.map(n => <button key={n.code} className="mx-1 underline"
            onClick={() => pick(n.code, 'thesis-editor')}>{n.code}</button>)}</p>}
        {flags.map(flag => <p key={String(flag)} className="mt-2 rounded-lg bg-amber-500/10 p-2">{flag}</p>)}
        {!snapshotOnly && <p className={muted}>{r?.asOf} · {t('仅显示接口已返回的风险项。数据缺失时无法排除风险。','Only reported risks are shown. Missing data can hide risks.')}</p>}
      </section>
      <section id="desk-screen" className={card + ' scroll-mt-20'}>
        <div className="flex items-center justify-between"><h2>{t('候选股票','Candidates')}</h2>
          <Link className="underline" to="/screening">{t('完整筛选','Screening')}</Link></div>
        <div className="my-3 flex flex-wrap gap-2">
          <select aria-label={t('策略','Strategy')} className={btn + ' bg-card'} value={strategy}
            onChange={e => setQuery(e.target.value + ':history:' + Date.now())}>
            <option value="quality_value">{t('稳健价值','Quality value')}</option>
            <option value="momentum_quality">{t('趋势质量','Momentum quality')}</option>
            <option value="blue_chip_income">{t('蓝筹红利','Blue chip income')}</option>
          </select>
          <button className={btn} disabled={!pool} onClick={() => setQuery(strategy + ':run:' + Date.now())}>
            {t('运行筛选','Run screen')}</button>
        </div>
        <p className={muted}>{t('此处仅用规则和行情快照，不调用模型。历史结果可能包含模型排序。','New runs use snapshot rules only. Past results may include model ranking.')}</p>
        {!pool ? loading : pool.failed ? t('无法筛选，请在完整筛选中检查配置。','Check screening settings.') :
          !pool.value ? t('暂无历史，运行筛选后查看。','Run a screen to see candidates.') :
          <>{screenSummary}
          {pool.value.result.warnings?.map((w,i) => <p key={i}>{w}</p>)}
          {pool.value.result.candidates.slice(0,10).map(c => <button key={c.code} className={row + ' w-full text-left'}
            onClick={() => pick(c.code)}><strong>{c.name} · {c.code}</strong>
            <span className={muted}>{c.riskSummary}</span><span className="w-full text-sm">{c.reason}</span></button>)}</>}
      </section>
      <section className={card} id="timing">
        <h2>{t('趋势与自选','Trend and watchlist')}</h2>
        <form className="my-3 flex gap-2" onSubmit={e => {
          e.preventDefault(); pick(String(new FormData(e.currentTarget).get('code')));
        }}>
          <input className="min-w-0 flex-1 rounded-lg border border-border bg-transparent px-3" name="code"
            required pattern="[0-9]{6}" inputMode="numeric" placeholder={t('六位 A 股代码','Six-digit A-share code')}/>
          <button className={btn}>{t('查看趋势','View trend')}</button>
        </form>
        <div className="flex flex-wrap gap-2">{watch.map(c => <button key={c} className={btn} onClick={() => pick(c)}>{c}</button>)}</div>
        <p className={muted}>{t('自选代码仅保存在此浏览器。','Watchlist codes stay in this browser.')}</p>
        {watch.length > 0 && <WatchReview key={watch.join(',')} codes={watch} onPick={pick} />}
        {storageError && <p role="alert">{t('保存失败，刷新后可能丢失。','Could not save changes.')}</p>}
        {!symbol ? <p className="mt-5">{t('点击候选股或持仓，查看最近日线。','Choose a candidate or position to see daily prices.')}</p> :
          <><div id="trend-result" className={row + ' scroll-mt-20'}><strong>{symbol} {chart?.value?.stockName}</strong>
          {/^\d{6}$/.test(symbol) && <button className={btn} onClick={toggle}>{watch.includes(symbol) ?
            t('移出自选','Remove') : t('加入自选','Watch')}</button>}</div>
          {barNotice && <p role={daily?.current ? 'status' : 'alert'} className="my-2 rounded-lg bg-amber-500/10 p-2">{barNotice}</p>}
          {!chart ? loading : chart.failed ? failure : !signals ? t('需要至少60根有效且日期唯一的日线。','Need at least 60 distinct daily closes.') :
            <><p className={muted}>{signals.date} · {chart.value?.dataSource || t('来源未披露','Provider unknown')} · {chart.value?.priceAdjustment === 'forward' ? t('前复权','Forward adjusted') :
              chart.value?.priceAdjustment === 'backward' ? t('后复权','Backward adjusted') :
              chart.value?.priceAdjustment === 'unadjusted' ? t('不复权','Unadjusted') : t('复权口径未知','Adjustment unknown')}</p>
            {daily.current && <div className="mt-2 text-xl">{signals.state === 'rising' ? t('均线多头排列','Uptrend') :
              signals.state === 'falling' ? t('均线空头排列','Downtrend') : t('均线分化','Mixed trend')}</div>}
            <svg role="img" aria-label={t('收盘价走势','Closing prices')} viewBox="0 0 500 114" className="my-3 w-full text-teal-500">
              <polyline points={signals.line} fill="none" stroke="currentColor" strokeWidth="2.5"/></svg>
            <p className="tabular-nums">{t('收盘','Close')} {signals.close.toFixed(2)} · MA20 {signals.ma20.toFixed(2)} · MA60 {signals.ma60.toFixed(2)}</p>
            <p>{t('距60日收盘高点','From 60-day high')} {formatSignedPct(signals.fromPeak)}</p>
            <p className={muted}>{t('按收盘价、20日线、60日线的相对顺序分类。请核对行情日期，趋势不代表未来收益。','Based on close, MA20 and MA60 ordering. Check the date. Trends do not predict returns.')}</p></>}
          {chart && daily && !daily.invalid && <CandleLesson key={chart.key} history={daily.history} />}
          </>}
        {/^(?:60[0135]|688|00[0123]|30[01])[0-9]{3}$/.test(symbol) &&
          <div className="mt-4 space-y-3 border-t border-border pt-4">
            <NoticeReview key={symbol} code={symbol} />
            <button className={btn} disabled={!!request && !facts}
              onClick={() => setRequest(symbol + ':' + Date.now())}>
              {request && !facts ? loading : t('查询财报与估值','Load annual data and valuation')}</button>
            {facts?.failed && <p role="alert">{t('财务数据暂不可用，点击上方按钮重试。','Financial data unavailable. Retry above.')}</p>}
            {data && <FinancialReadout data={data} code={symbol} chartDate={signals?.date}/>}
          </div>}
        {notes && /^[0-9]{6}$/.test(symbol) && <form id="thesis-editor" key={symbol + (current ? '-edit' : '-new')}
          className="mt-5 grid scroll-mt-20 grid-cols-1 gap-3 border-t border-border pt-4" onChange={() => setNotice(null)}
          onSubmit={e => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const reason = String(data.get('reason')).trim();
            const invalidation = String(data.get('invalidation')).trim();
            if (!reason || !invalidation) { setNotice('error'); return; }
            saveNote({code:symbol, reason, invalidation, due:String(data.get('due'))});
          }}>
          <h3>{t('投资逻辑','Investment thesis')} · {symbol}</h3>
          <p className={muted}>{t('仅保存在此浏览器，同一浏览器的使用者可见。请勿填写账户隐私。','Visible to users of this browser only. Avoid private account details.')}</p>
          <label>{t('关注理由','Rationale')}<textarea name="reason" required maxLength={1000}
            defaultValue={current?.reason} className="block w-full rounded-lg border border-border bg-transparent p-2"/></label>
          <label>{t('失效条件','Invalidation criteria')}<textarea name="invalidation" required maxLength={1000}
            defaultValue={current?.invalidation} className="block w-full rounded-lg border border-border bg-transparent p-2"/></label>
          <label>{t('复核日期','Review date')} <input type="date" required name="due" defaultValue={current?.due}
            className={btn + ' max-w-full min-w-0 bg-transparent'}/></label>
          <div className="flex flex-wrap gap-2"><button className={btn}>{t('保存记录','Save note')}</button>
            {current && <button type="button" className={btn} onClick={() => {
              if (window.confirm(t('删除这只股票的复核记录？','Delete this review note?'))) saveNote();
            }}>{t('删除记录','Delete note')}</button>}</div>
          {notice && <p role="status">{notice === 'saved' ? t('已保存','Saved') : notice === 'removed' ?
            t('已删除','Removed') : t('保存失败，请检查内容或浏览器存储。','Check your fields or browser storage.')}</p>}
          {current && (daily?.current
            ? <a href="#journal" className="underline">{t('用已保存的记录留档','Archive saved note')}</a>
            : <div className="space-y-2 text-sm" role="status">
              {!chart ? loading : <>
                <p>{t('已保存笔记，暂不能留档。','Note saved. Recording is paused.')}
                  {signals && <> {t('日线截至','Bars through')} {signals.date} · </>}
                  {barNotice || (chart.failed ? failure : t('缺少有效日线。','Valid daily bars required.'))}</p>
                <button type="button" className={btn} onClick={recheck}>{t('重新查询个股日线','Refresh stock history')}</button>
              </>}
            </div>)}
        </form>}
      </section>
      <section className={card + ' md:col-span-2'}>
        <h2>{t('复核日历','Review calendar')} · {today}</h2>
        {!notes ? <p role="alert">{t('无法读取本地记录，已停止写入。','Cannot read notes. Writes disabled.')}</p> :
          !ordered.length && <p className={muted}>{t('选择股票后记录关注理由和失效条件，到期在风险复核中提示。','Select a stock to add a note. Due reviews appear in Risk checks.')}</p>}
        {ordered.map(n => <button key={n.code} onClick={() => pick(n.code, 'thesis-editor')} className={row + ' w-full text-left'}>
          <strong>{n.code}</strong><span className="min-w-0 flex-1 truncate">{n.reason}</span>
          <span>{n.due <= today && t('待复核 · ','Due · ')}{n.due}</span></button>)}
      </section>
      <section id="journal" className={card + ' scroll-mt-20 md:col-span-2'}>
        <DecisionJournal note={current} review={daily} onPick={pick} onExpired={() => setClock(n => n+1)}/>
      </section>
    </div>
    </div>
  </div>;
}
