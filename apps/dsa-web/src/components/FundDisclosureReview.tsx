import { useState } from 'react';
import apiClient from '../api';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import { compareFunds, verifyDisclosure, type FundDisclosure } from '../utils/fundComparison';
import type { Snapshot } from '../utils/portfolioScenarios';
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
  const [data,setData] = useState<(FundDisclosure|null)[]>();
  const valid = codes.every(c => /^\d{6}$/.test(c)) && codes[0] !== codes[1];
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
      </> :
        <div className="grid grid-cols-2 gap-2">
          {manual.map((code,i) => <label key={i} className="min-w-0">
            {i ? t('第二只公开基金','Second fund') : t('第一只公开基金','First fund')}
            <input className="mt-1 w-full min-w-0 rounded-lg border border-border bg-background p-2"
              inputMode="numeric" autoComplete="off" maxLength={6} value={code} disabled={busy} placeholder={t('六位代码','Six digits')}
              onChange={e => {setData(undefined); setManual(manual.map((s,k) => i===k ? e.target.value : s));}}/>
          </label>)}
        </div>}
      <button className={button} disabled={!valid || busy} onClick={load}>
        {busy ? t('核对披露中…','Checking…') : t('核对两只基金','Compare funds')}</button>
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
    {match && data?.[0] && <div className="space-y-1 rounded-xl bg-teal-500/10 p-3 tabular-nums">
      <h4 className="font-semibold">{t('同季披露','Same-period disclosures')} · {data[0].period} · {t('前十共同股票','Shared top-ten stocks')} {match.stocks.length}</h4>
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
