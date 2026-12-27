import { useState } from 'react';
import { stocksApi, type InvestmentEvidence } from '../api/stocks';
import { useUiLanguage } from '../contexts/UiLanguageContext';

const muted = 'text-sm text-secondary-text';
const percent = (n?: number | null) => n == null ? '—' : (n * 100).toFixed(1) + '%';

type Props = { data: InvestmentEvidence; code: string; chartDate?: string };

export function FinancialReadout({data, code, chartDate}: Props) {
  const {language} = useUiLanguage();
  const t = (zh:string, en:string) => language === 'en' ? en : zh;
  const val = data.valuation;
  if (data.code !== code || (val && val.date > data.asOf))
    return <p role="alert">{t('财报代码或估值日期不符，已暂停展示。','Symbol or valuation date mismatch. Data withheld.')}</p>;
  return <div className="space-y-2 tabular-nums">
    <p className={muted}>{data.source} · {code} · {t('查询日','Retrieved')} {data.asOf}</p>
    {val ? <>
      {chartDate && chartDate !== val.date && <p role="alert" className="rounded-lg bg-amber-500/10 p-2">
        {t('估值与日线日期不同，请分别核对。','Valuation and price dates differ. Check both dates.')}</p>}
      {val.expectedDate == null ? <p>{t('最近收盘日待核实，请查看估值日期。','Latest closed session unverified. Check valuation date.')}</p> :
        val.date !== val.expectedDate && <p role="alert" className="rounded-lg bg-amber-500/10 p-2">
          {t('估值数据滞后，最近收盘日为','Valuation lag. Latest closed session')} {val.expectedDate}
          {t('。请核查停牌或数据更新。',' Check suspensions and data updates.')}</p>}
      <p>{t('估值日期','Valuation date')} {val.date}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="rounded-xl border border-border p-3">
          <p>{t('市盈率','Price / earnings')} · PE TTM · {val.pe?.toFixed(2) ?? '—'}</p>
          <p>{t('历史分位','Trailing percentile')} <strong>{percent(val.percentile)}</strong>
            {' · '}{t('有效样本','Valid observations')} {val.observations}/252</p>
        </div>
        <div className="rounded-xl border border-border p-3">
          <p>{t('市净率','Price / book')} · PB MRQ · {val.pb?.toFixed(2) ?? '—'}</p>
          <p>{t('市净率分位','P/B percentile')} <strong>{percent(val.pbPercentile)}</strong>
            {' · '}{t('有效样本','Valid observations')} {val.pbObservations ?? '—'}/252</p>
        </div>
      </div>
      <p className={muted}>{t('各指标分别与本股此前 252 根交易日线中的正数比较。相等算半次，样本少于 200 个或当期数值非正、缺失时不计算分位。',
        'Each metric uses its own positive values from up to 252 prior bars. Ties count half. Requires 200 observations and a positive current multiple.')}</p>
      <details className="space-y-1 rounded-xl bg-teal-500/10 p-3">
        <summary className="cursor-pointer">{t('如何读懂市净率与分位？','How to read P/B and percentiles')}</summary>
        <p>{t('市盈率用股价除以每股收益，市净率用股价除以每股净资产。这里分别采用滚动十二个月收益与最近一期报告的净资产口径。',
          'P/E divides price by earnings per share over the trailing year. P/B uses book value per share from the latest reported quarter.')}</p>
        <p>{t('例子里，若股价不变，每股净资产从 10 元降到 8 元，市净率会升高 25%。分位低只说明相对自身历史的位置较低，不能推断上涨概率。',
          'At a fixed price, if book value per share falls from 10 to 8, P/B rises 25%. A low historical rank does not predict a price increase.')}</p>
        <p>{t('分析银行时，结合下方历年 ROE，另查年报中的不良贷款和拨备变化。若盈利能力或资产质量恶化，需要重新审视低估假设。',
          'For banks, check annual ROE, nonperforming loans and provisions. Revisit an undervaluation thesis if profitability or asset quality deteriorates.')}</p>
      </details>
    </> : <p>{t('缺少估值数据','Valuation unavailable')}</p>}
    {data.reports.map(a => <div key={a.reportDate} className="rounded-xl border border-border p-3">
      <p>{a.reportDate.slice(0,4)} · {t('年报公告','Annual disclosure')} {a.announceDate}</p>
      <p>ROE {a.roe == null ? '—' : (a.roe * 100).toFixed(2) + '%'} · {t('净利润（亿元）','Profit (CNY 100m)')} {a.netProfit == null ? '—' : (a.netProfit/1e8).toFixed(2)}</p>
      <p>{t('经营现金流 / 净利润','Operating cash flow / net profit')} {a.cashRatio?.toFixed(2) ?? '—'}</p>
    </div>)}
    {!data.reports.length && <p>{t('未找到此前三个年度的已公告年报','No prior annual reports available')}</p>}
    {!!data.missing.length && <p>{t('部分查询失败','Partial response')} · {data.missing.join(', ')}</p>}
    <p className={muted}>{t('仅展示查询日前公告的数据。缺失项显示为 —。金融企业与实业的现金流口径不同。','Reports announced before the query date only. Dashes mean unavailable. Cash ratios differ across sectors.')}</p>
  </div>;
}

export function SnapshotValuation({code, weight}: {code: string; weight: number}) {
  const {language} = useUiLanguage();
  const t = (zh:string, en:string) => language === 'en' ? en : zh;
  const [result, setResult] = useState<InvestmentEvidence | 'loading' | 'failed'>();
  async function load() {
    setResult('loading');
    try {
      setResult(await stocksApi.getEvidence(code));
    } catch {
      setResult('failed');
    }
  }
  return <section aria-label={t('快照个股估值','Snapshot stock valuation')} className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="rounded-lg border border-border px-3 py-2 hover:bg-surface disabled:opacity-50"
        disabled={result === 'loading'} onClick={load}>
        {result === 'loading' ? t('核对中…','Checking…') : t('查看快照个股财报与估值','Check snapshot stock financials')}</button>
      <span>{code} · {t('占快照总资产','Share of snapshot assets')} {percent(weight)}</span>
      {result && result !== 'loading' && <button type="button" className="underline" onClick={() => setResult(undefined)}>
        {t('收起个股估值','Hide financials')}</button>}
    </div>
    {result === 'failed' && <p role="alert">{t('财务数据暂不可用，点击上方按钮重试。','Financial data unavailable. Retry above.')}</p>}
    {result && typeof result === 'object' && <FinancialReadout data={result} code={code}/>}
  </section>;
}
