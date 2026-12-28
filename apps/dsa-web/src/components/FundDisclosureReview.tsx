import { useState } from 'react';
import apiClient from '../api';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import {
  compareFunds, fundDrawdown, returnToBase, verifyDisclosure,
  type FundDisclosure, type FundSeries, type StockExposureEstimate,
} from '../utils/fundComparison';
import { scenarioAmount, type Snapshot } from '../utils/portfolioScenarios';
import { SnapshotPositions } from './LocalHoldings';
import type { ScenarioStudy } from './PortfolioScenarios';

const percent = (v:number) => v.toFixed(2) + '%';
const button = 'rounded-lg border border-border px-3 py-2 font-medium hover:bg-teal-500/10 disabled:opacity-60';
type Translate = (zh:string,en:string) => string;

function FundCard({fund:d,t}:{fund:FundDisclosure; t:Translate}) {
  const archive = 'https://fundf10.eastmoney.com/';
  const sources = [
    [t('股票','Stocks'), 'https://fund.eastmoney.com/' + d.code + '.html'],
    [t('行业','Industries'), archive + 'hytz_' + d.code + '.html'],
    [t('概况','Profile'), archive + 'jbgk_' + d.code + '.html'],
    [t('经理','Managers'), archive + 'jjjl_' + d.code + '.html'],
  ];
  return <div className="min-w-0 space-y-2 rounded-xl border border-border p-3">
    <h4 className="font-semibold">{d.name} · {d.code}</h4>
    <p>{t('持仓截至','Holdings as of')} {d.period} · {t('前十占净值','Top ten / NAV')} {percent(d.total)}</p>
    <p>{t('行业大类','Broad sectors')} · {d.industries
      ? d.industries.filter(x => x.weight > 0).map(x => x.name + ' ' + percent(x.weight)).join(' / ')
      : t('同季数据未核实','Same-period figures unavailable')}</p>
    <details className="space-y-1">
      <summary className="cursor-pointer underline">{t('查看前十大股票','Show ten largest stocks')}</summary>
      {d.stocks.map(s => <div className="flex justify-between gap-2" key={s.code}>
        <span>{s.code} · {s.name}</span><span>{percent(s.weight)}</span></div>)}
    </details>
    <p className="border-t border-border pt-2 text-xs text-muted-foreground">
      {t('当前档案 · 上海查询日期','Current profile · Retrieved in Shanghai')} {d.checked.slice(0,10)}</p>
    {d.profile ? <>
      <p>{t('业绩比较基准','Stated benchmark')} · {d.profile.benchmark}</p>
      <p>{t('成立来分红','Distributions since launch')} · {d.profile.dividends}</p>
    </> : <p>{t('基准与分红未核实','Benchmark and distributions unavailable')}</p>}
    {d.teams?.length ? d.teams.map(team => <p key={team.start}>
      {team.end ? t('上期管理团队','Previous team') : t('现任管理团队','Current team')} · {team.team}
      {' · '}{team.start} — {team.end || t('至今','present')}</p>) :
      <p>{t('经理任期未核实','Manager history unavailable')}</p>}
    <div className="flex flex-wrap gap-2 text-xs">
      <span>{t('天天基金','Eastmoney')}</span>
      {sources.map(([text,url]) => <a className="underline" key={url} href={url} target="_blank"
        rel="noopener noreferrer">{text}</a>)}
    </div>
  </div>;
}

type NavReview = ReturnType<typeof fundDrawdown>;

function NavCard({item:d,t}:{item:NavReview; t:Translate}) {
  const w = d.worst;
  return <article className="min-w-0 space-y-1 rounded-xl border border-border p-3 tabular-nums">
    <h4 className="font-semibold">{d.name} · {d.code}</h4>
    <p className="text-xs text-muted-foreground">{d.source} · {d.first} — {d.last}</p>
    <p>{t('期末单位净值','End NAV')} {d.value.toFixed(4)} · {t('近 20 日','20 sessions')} {percent(d.move20)}</p>
    <p>{t('区间最高净值','Highest NAV')} {d.peak.toFixed(4)} · {d.peakDate}</p>
    {d.below > 0 ? <p>{t('期末距高点下跌','Below high')} {percent(d.below)}
      {' · '}{t('重返区间高点需涨','Gain needed to regain high')} {percent(d.needed)}</p> :
      <p>{t('期末位于区间高点','At window high')}</p>}
    {w ? <>
      <p>{t('区间最大回撤','Maximum drawdown')} <strong>{percent(w.drop)}</strong> · {w.peak} → {w.trough}</p>
      <p>{w.recovered ? t('谷底后首次回到该次前高','First recovery after trough') + ' ' + w.recovered :
        t('截至期末尚未回到该次前高','That peak was not regained by window end')}</p>
    </> : <p>{t('区间内没有回撤','No drawdown in this window')}</p>}
  </article>;
}

function AfterCloseNav({rows,today,t}:{rows:NavReview[];today:string;t:Translate}) {
  const observed = rows.filter(d => d.afterClose?.status === 'observed');
  return <div className="space-y-2 rounded-xl border border-border p-3 tabular-nums" role="status">
    <h4 className="font-semibold">{t('盘后单位净值','After-close unit NAV')} · {today}</h4>
    {rows.map(d => {
      const item = d.afterClose;
      if (!item) return null;
      return <div key={d.code}>
        <p><a className="underline" href={'https://fund.eastmoney.com/'+d.code+'.html'} target="_blank" rel="noopener noreferrer">
          {d.name}</a> · {d.source} · {t('上海时间','Shanghai')} {item.checked}</p>
        {item.status === 'observed' ?
          <p>{t('单位净值','NAV')} <strong>{item.value.toFixed(4)}</strong> · {t('较','vs')} {d.last} {percent(item.move)}</p>
          : <p>{item.status === 'missing' ? t('查询时该来源还没有当日记录。','No entry for this date at query time.')
            : item.status === 'distribution' ? t('有分红等标记，暂停计算单日变化。','Distribution flag. Daily change withheld.')
            : t('当日记录未通过核验。','Could not verify the dated entry.')}</p>}
      </div>;
    })}
    {observed.length === 1 && <p>{t('只有一只基金查到可用净值，暂不比较当日涨跌。',
      'Only one fund has a usable NAV. No same-day comparison.')}</p>}
    <p className="text-xs text-muted-foreground">{t(
      '只查历史净值记录，来源可能修订。用当日净值除以上一交易日净值再减 1。单日变化不代表个人盈亏，单列数据不进入回撤和压力测试。',
      'Historical NAV entries can be revised. Divide by the prior session’s NAV and subtract 1. This change is separate from personal P/L, drawdowns and stress tests.')}</p>
  </div>;
}

function StockExposure({exposure,origin,t}:{exposure:StockExposureEstimate;origin:Snapshot;t:Translate}) {
  const [selected,setSelected] = useState<string[]>([]);
  const {rows,total,coverage} = exposure;
  const amount = rows.reduce((sum,r) => selected.includes(r.code) ? sum+r.amount : sum,0);
  const label = (row:StockExposureEstimate['rows'][number]) => row.code+' '+(row.name || origin.labels[2].name);
  const cash = (v:number|null) => v===null ? '—' : '¥'+scenarioAmount(v);
  const heading = t('单只股票集中度估算','Estimated single-stock exposure');
  return <section aria-label={heading} className="space-y-2 rounded-xl border border-border bg-card p-3">
    <h5 className="font-semibold">{heading}</h5>
    <p>{t('直接持股与两份前十披露合计占含现金总资产','Direct shares and both top tens as a share of assets including cash')}
      {' '}{percent(coverage)} · {t('其中占比最高','Largest identified position')} {label(rows[0])} · {percent(rows[0].share)}</p>
    <p className="text-xs text-muted-foreground">{t(
      '假设披露权重不变，按填报快照静态估算。前十之外也可能持有同一股票，调仓会改变排序。不要与基金市值或行业金额重复相加。',
      'Static estimate using snapshot values and unchanged disclosed weights. Other positions and later trades can alter the ranking. Do not add these amounts to fund values or sector estimates.')}</p>
    <details className="space-y-2">
      <summary className="cursor-pointer underline">{t('按股票查看并组合试算','Inspect stocks and group exposures')}</summary>
      <p>{t('同一股票按代码合并。每只基金市值乘以该股占基金净值的比例，再加直接持股。横线表示未列前十，持有情况未知。合计后才取整。',
        'Group by stock code. Multiply each fund value by the stock’s NAV weight, then add direct holdings. A dash means outside the top ten and therefore unknown. Totals use unrounded values.')}</p>
      <p>{t('可勾选你想一起研究的股票，例如经年报核实处于同一产业链的公司。分组仅供试算，本页不推断行业归属。',
        'Select stocks to study together, for instance after confirming supply-chain links in annual reports. Groups are hypothetical. No sector is inferred.')}</p>
      <div className="space-y-1 rounded-lg bg-teal-500/10 p-2" aria-live="polite">
        <p>{t('已选股票','Selected stocks')} {selected.length}/{rows.length}
          {selected.length>0 && <> · {cash(amount)} · {t('占总资产','Share of assets')} {percent(100*amount/total)}</>}</p>
        {!!selected.length && <p>{t('若仅已选部分同跌 1%，静态损失约','Approximate loss if only these exposures fall 1%')}
          {' '}{cash(amount/100)} · {t('不计入实际风险预算','Excluded from the actual risk budget')}</p>}
      </div>
      <button type="button" className={button} disabled={!selected.length} onClick={()=>setSelected([])}>
        {t('清空勾选','Clear selection')}</button>
      <ul className="max-h-96 divide-y divide-border overflow-y-auto">
        {rows.map(row => <li key={row.code}>
          <label className="block cursor-pointer space-y-1 py-2">
            <span className="flex flex-wrap items-center gap-2">
              <input type="checkbox" aria-label={label(row)} checked={selected.includes(row.code)}
                onChange={e=>setSelected(e.target.checked ? [...selected,row.code] : selected.filter(c=>c!==row.code))}/>
              {label(row)} <strong>{cash(row.amount)} · {percent(row.share)}</strong>
            </span>
            <span className="block text-xs text-muted-foreground">
              {origin.codes[0]} {cash(row.left)} · {origin.codes[1]} {cash(row.right)}
              {row.direct>0 && <> · {t('直接持股','Direct')} {cash(row.direct)}</>}
            </span>
          </label>
        </li>)}
      </ul>
    </details>
  </section>;
}

interface Props {
  today:string;
  origin?:Snapshot;
  brief:'pre'|'post'|null;
  study?:ScenarioStudy;
}

export default function FundDisclosureReview({today,origin,brief,study}:Props) {
  const {language} = useUiLanguage();
  const t: Translate = (zh,en) => language === 'en' ? en : zh;
  const [manual,setManual] = useState(['','']);
  const codes = origin ? origin.codes.slice(0,2) : manual;
  const [busy,setBusy] = useState(false);
  const [checkingNav,setCheckingNav] = useState(false);
  const [navResult,setNav] = useState<(NavReview|null)[]>();
  const previous = navResult?.find(d => d && d.checkedDay !== today);
  const nav = previous ? undefined : navResult;
  const available = nav?.filter((v): v is NavReview => v !== null);
  const updates = available?.filter(d => d.afterClose);
  const sameEnd = available?.length === 2 && available[0].last === available[1].last;
  const [data,setData] = useState<(FundDisclosure|null)[]>();
  const valid = codes.every(c => /^\d{6}$/.test(c)) && codes[0] !== codes[1];
  async function loadNav() {
    if (!valid || checkingNav) return;
    setNav(undefined);
    setCheckingNav(true);
    try {
      setNav(await Promise.all(codes.map(async code => {
        try {
          const r = await apiClient.get<FundSeries>('/api/v1/stocks/' + code + '/scenario-prices', {params:{kind:'fund'}});
          return fundDrawdown(r.data, code, today);
        } catch { return null; }
      })));
    } finally { setCheckingNav(false); }
  }
  async function load() {
    if (!valid || busy) return;
    setData(undefined);
    setBusy(true);
    try {
      setData(await Promise.all(codes.map(async code => {
        try {
          const response = await apiClient.get<FundDisclosure>('/api/v1/stocks/' + code + '/fund-disclosure');
          return verifyDisclosure(response.data,code,today);
        } catch { return null; }
      })));
    } finally { setBusy(false); }
  }
  const match = data?.[0] && data[1] ? compareFunds(data[0],data[1],origin) : null;
  const sector = match?.sectors?.[0];
  const recent = study && codes.every(code => study.p.codes.slice(0,2).includes(code)) ? study.r : null;
  return <section aria-label={t('基金披露对照','Fund disclosures')}
    className="mt-3 min-w-0 space-y-2 border-t border-border pt-3 text-sm [overflow-wrap:anywhere]">
    <details id="funds" className="scroll-mt-4 space-y-3">
      <summary className="cursor-pointer font-semibold">{t('基金披露对照 · 重仓股、行业与基准','Fund disclosures · Holdings, industries and benchmarks')}</summary>
      <p>{t('按需分别查询两个公开代码。支持披露完整前十只沪深股票的基金。持仓日和档案查询日不同，最近一期持仓可能已变动。',
        'Queries public codes separately. Requires ten disclosed Shanghai or Shenzhen stocks. Holdings may have changed since the reporting period.')}</p>
      {origin ? <>
        <p>{t('我的基金 · 填报快照','My funds · Reported snapshot')} · {origin.date || t('估值日期待核实','Valuation date unverified')}</p>
        <SnapshotPositions snapshot={origin} fundsOnly/>
        {origin.labels.slice(0,2).some(row => returnToBase(row.returnPct) !== null) &&
          <p className="text-xs text-muted-foreground">{t(
            '静态示例假设收益率按固定成本计算，无申赎、分红或费用。回到原值所需涨幅等于亏损幅度除以剩余比例。旧亏损已计入快照，不再扣减新增亏损预算。',
            'With fixed cost, no trades, dividends or fees, divide the loss rate by the remaining fraction. Prior losses are already in the snapshot and do not consume the new loss budget.')}</p>}
      </> :
        <div className="grid grid-cols-2 gap-2">
          {manual.map((code,i) => <label key={i} className="min-w-0">
            {i ? t('第二只公开基金','Second fund') : t('第一只公开基金','First fund')}
            <input className="mt-1 w-full min-w-0 rounded-lg border border-border bg-background p-2"
              inputMode="numeric" autoComplete="off" maxLength={6} value={code} disabled={busy || checkingNav} placeholder={t('六位代码','Six digits')}
              onChange={e => {setData(undefined); setNav(undefined); setManual(manual.map((s,k) => i===k ? e.target.value : s));}}/>
          </label>)}
        </div>}
      <button className={button} disabled={!valid || busy} onClick={load}>
        {busy ? t('核对披露中…','Checking…') : t('核对两只基金','Compare funds')}</button>
      {' '}<button className={button} disabled={!valid || checkingNav} onClick={loadNav}>
        {checkingNav ? t('核对净值中…','Checking NAV…') : t('查看净值回撤','Check NAV drawdowns')}</button>
      {nav && <div className="space-y-2" aria-live="polite">
        <h3 className="font-semibold">{t('近 60 个交易日 · 净值回撤与修复','NAV drawdowns and recovery over 60 sessions')}</h3>
        <div className="grid gap-2 md:grid-cols-2">
          {nav.map((d,i) => d ? <NavCard item={d} key={d.code} t={t}/> : <p role="alert" key={codes[i]}>
            {codes[i]} · {t('净值未核实，请检查代码、缺失交易日或分红记录。',
              'Unverified NAV. Check code, missing sessions or distributions.')}</p>)}
        </div>
        {available?.length === 2 && !sameEnd && <p>{t('净值截止日不同，分开查看。','Different end dates. Read separately.')}</p>}
        {!!available?.length && <p className="text-xs text-muted-foreground">{t(
          '用 61 个单位净值观察 60 个交易日的变化。逐日用此前最高净值减当日净值，再除以前高，取最大跌幅。重返高点所需涨幅以期末净值为分母。基金净值回到前高，个人持仓仍可能亏损。',
          'Use 61 NAVs for 60 changes. The largest drop from a preceding peak is divided by that peak. The gain back to the high uses ending NAV as its base. Regaining a peak does not guarantee a personal gain.')}</p>}
      </div>}
      {data && <>
        <div className="grid gap-2 md:grid-cols-2">
          {data.map((d,i) => d ? <FundCard key={d.code} fund={d} t={t}/> : <p key={codes[i]} role="alert">
            {codes[i]} · {t('无法核实完整前十，请检查品种或稍后重试。','Cannot verify ten stocks. Check the fund or retry.')}</p>)}
        </div>
        {data.every(Boolean) && !match && <p>{t('持仓日期不同，暂停计算重合度。','Different periods. No overlap calculation.')}</p>}
        {match && <div className="space-y-1">
          <p>{t('共同股票','Shared stocks')} · {match.stocks.map(x => x.name + ' ' + x.code).join(' / ') || t('前十未见重合','None in the top tens')}</p>
          <p>{t('共同股票各取两边较小的净值权重后相加','Sum of smaller NAV weights for shared stocks')} {percent(match.overlap)}</p>
          {match.direct && <p>{t('快照个股与前十持仓重合','Direct stock among top ten')} · {match.direct.join(' / ') || t('未发现','None found')}</p>}
          <p>{t('行业对照只用同季正权重，按两边较小的比例排序。行业大类不能直接等同于同一产业链。',
            'Compares positive weights in the same quarter, ranked by the smaller weight. A broad sector can span different supply chains.')}</p>
        </div>}
        <p className="text-xs text-muted-foreground">{t('沪深300仅作为市场参照。当前基准与经理任期可能不同于过去，不能将今天的资料套用于历史回测。',
          'CSI 300 is a market reference. Current benchmarks and management can differ from those applicable in past periods.')}</p>
      </>}
    </details>
    {previous && <p role="status" className="rounded-xl border border-border p-3">
      {t('净值查询于','NAVs requested on')} {previous.checkedDay}。
      {t('上海日期已变。请在基金披露对照中重新点击「查看净值回撤」，复核截止日和净值记录。',
        'The Shanghai date changed. Select “Check NAV drawdowns” in Fund disclosures again to verify dates and NAVs.')}
    </p>}
    {!!updates?.length && <AfterCloseNav rows={updates} today={today} t={t}/>}
    {brief && !!available?.length && <div className="space-y-1 rounded-xl bg-teal-500/10 p-3">
      <h4 className="font-semibold">{t('净值复核 · 各自近 60 个交易日','NAV review · Last 60 sessions per fund')}</h4>
      {available.map(d => <p key={d.code}>{d.name} · {d.last} · {t('近 20 日','20 sessions')} {percent(d.move20)}
        {' · '}{t('距区间高点下跌','Below window high')} {percent(d.below)}
        {d.move20 > 0 && d.below > 0 && t('。近期反弹仍未收复前高。',' Recent gains have not erased the drawdown.')}</p>)}
      {!sameEnd && <p>{t('同日数据不全，不作横向比较。','Missing aligned results. Read separately.')}</p>}
      <p>{brief === 'pre' ? t('盘前核对净值日期与分红。旧高点移出窗口也会缩小差距，不能单凭差距缩小判断反转。',
        'Check dates and distributions. The gap can narrow when a high rolls out, even without a reversal.') :
        updates?.some(d => d.afterClose?.status === 'observed') ?
        t('请将盘后记录与基金公司披露核对。若净值跌破此前谷底，重新计算回撤并复核持有理由。',
          'Check the after-close entry against the fund manager’s disclosure. Revisit drawdown and your thesis after a new low.') :
        t('盘后等正式净值发布后再核对。若又跌破本次谷底，需重新计算回撤并复核持有理由。',
          'Recheck after NAV publication. A new low calls for a fresh drawdown calculation and thesis review.')}</p>
    </div>}
    {match && data?.[0] && <div className="space-y-1 rounded-xl bg-teal-500/10 p-3 tabular-nums">
      <h4 className="font-semibold">{t('同季披露','Same-period disclosures')} · {data[0].period} · {t('前十共同股票','Shared top-ten stocks')} {match.stocks.length}</h4>
      {origin && (match.exposure ? <StockExposure exposure={match.exposure} origin={origin} t={t}/> :
        <p>{t('快照代码或披露权重未通过核对，暂停估算单只股票集中度。',
          'Snapshot codes or disclosed weights could not be reconciled. Single-stock estimates withheld.')}</p>)}
      {sector ? <p>{t('共同权重最突出的行业大类','Largest shared sector')} · {sector.name}
        {' '}{percent(sector.left)} / {percent(sector.right)}</p> :
        <p>{match.sectors ? t('未见共同正权重行业','No matching positive sector weights') :
          t('行业数据未核实，不能判断行业重合。','Industry overlap cannot be verified.')}</p>}
      {match.viaFunds !== null && <p>{t('若披露比例不变，按快照市值估算，仅经两只基金投向该行业的金额占全部资产（含现金）',
        'Assuming unchanged allocations, the two funds’ contribution to this sector as a share of snapshot assets including cash is')}
        {' '}{percent(match.viaFunds)}。{t('未计直接持股，非实时仓位。','Excludes direct shares. Static estimate.')}</p>}
      {match.viaFunds !== null && <p className="text-xs">{t('计算方法为各基金市值乘以各自行业占比，合计后除以快照总资产。',
        'Multiply each fund value by its industry weight, sum the products and divide by total snapshot assets.')}</p>}
      {recent && recent.correlation !== null ? <p>{t('截至','Through')} {recent.last} ·
        {t('同一对基金近 60 个交易日的日收益相关系数','Daily return correlation for the same funds over 60 sessions')}
        {' '}{recent.correlation.toFixed(3)}。{t('越接近 1，同向波动越明显。不能据此倒推持仓或证明波动原因。',
          'Values near 1 indicate close co-movement. Correlation alone cannot identify positions or causes.')}</p> :
        <p>{t('可在上方用相同的两只基金运行压力测试，对照近期日收益相关性。',
          'Run the stress test above for this pair to see the recent return correlation.')}</p>}
      <p>{t('前十大股票之外仍可能重合。股票不同也可能受相同需求、利率或估值变化影响。',
        'Other holdings can overlap. Different names may still respond to the same changes in demand, rates or valuations.')}</p>
      {brief === 'pre' && <p>{t('开盘前检查基金经理、业绩基准或组合是否变动，再复核原持有理由。',
        'Before the open, check for changes in manager, benchmark or holdings and revisit the original thesis.')}</p>}
      {brief === 'post' && <p>{t('收盘后把近期净值相关性与披露对照。不同股票可能同步波动，新一期持仓公布后重新核对。',
        'After the close, compare NAV correlation with disclosures. Recheck when new holdings are published.')}</p>}
    </div>}
  </section>;
}
