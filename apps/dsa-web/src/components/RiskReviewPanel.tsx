import { useUiLanguage } from '../contexts/UiLanguageContext';
import { keepReading, reopenReading, reviewRisk, type RiskReview } from '../utils/riskReview';

type Props = { review: RiskReview; today: string };
const yuan = (v: number) => '¥' + v.toLocaleString('en-US', {maximumFractionDigits: 2});

const pct = (v: number) => (100 * v).toFixed(2) + '%';

export function SnapshotAllocation({review, today}: Props) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language === 'en' ? en : zh;
  const s = reviewRisk(review,today);
  const parts = [
    {label:t('两只基金','Funds'), value:s.funds, color:'bg-teal-500'},
    {label:t('直接持股','Direct stock'), value:s.stock, color:'bg-sky-500'},
    {label:t('现金','Cash'), value:s.cash, color:'bg-amber-500'},
  ];
  return <div className="my-3 space-y-2 text-sm tabular-nums">
    <p>{t('填报快照 · 含现金','Reported snapshot · Includes cash')} <strong>{yuan(s.baseline)}</strong></p>
    <div aria-hidden="true" className="flex h-2 overflow-hidden rounded-full">
      {parts.map(item => <span key={item.label} className={item.color} style={{width:pct(item.value/s.baseline)}}/>)}
    </div>
    {parts.map(item => <div key={item.label} className="flex flex-wrap items-center justify-between gap-1">
      <span><span className={'mr-2 inline-block size-2 rounded-full ' + item.color}/>{item.label}</span>
      <span>{yuan(item.value)} · {pct(item.value/s.baseline)}</span>
    </div>)}
  </div>;
}

export function SnapshotStress({review,today}: Props) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language === 'en' ? en : zh;
  const s = reviewRisk(review,today);
  const format = (v:number|null) => v === null ? t('全损仍未触线','Even a total loss falls short') : '≈ ' + pct(v);
  return <div className="my-3 space-y-2 text-sm tabular-nums">
    <p>{t('静态压力测试 · 从填报起点新增亏损','Static stress · Additional loss from snapshot')} {yuan(review.origin.limit)}</p>
    <p>{t('仅两只基金同跌，个股不变','Equal fund decline, stock flat')} · <strong>{format(s.fundsDecline)}</strong></p>
    <p>{t('基金和个股同跌','Equal decline across funds and stock')} · <strong>{format(s.investedDecline)}</strong></p>
    <p className="text-xs text-muted-foreground">{t(
      '用原始亏损参考线除以假设下跌的持仓市值。现金不变，未计交易或出入金。只用于理解仓位影响，不能推算实际剩余预算或止损点。',
      'Divide the original limit by the value exposed to each decline. Cash stays flat, with no trades or flows. This illustrates position size and cannot establish the current budget or a stop price.')}</p>
  </div>;
}

export function RiskReadout({review, today}: Props) {
  const {language} = useUiLanguage();
  const t = (zh: string, en: string) => language === 'en' ? en : zh;
  const {assessment, asOf, expired, start, end, coverage, reserveBalance, levelsValid,
    points, firstHit, worst, issue} = reviewRisk(review, today);
  return <div className="space-y-1 text-sm tabular-nums">
    <p>{t('本机原始快照 · 现金可覆盖','Local baseline · Cash covers')}
      {' '}{coverage === null ? '—' : coverage.toFixed(1)} {t('个月必要支出','months of essentials')}
      {' · '}{reserveBalance === null ? t('储备待核实','Reserve unverified') :
        (reserveBalance < 0 ? t('储备缺口 ','Reserve gap ') : t('扣除参考储备后 ','After reserve ')) +
          yuan(Math.abs(reserveBalance))}</p>
    <p>{t('原始新增亏损参考线','Original additional loss limit')} {yuan(review.origin.limit)}
      {' · '}{end ? start + ' — ' + end : t('起止日期待核实','Period unverified')}</p>
    {issue === 'date' && <p role="alert">{t('复核日须晚于起点和上次复核日，且不晚于周期末和上海今天。',
      'Choose a date after the start and last reading, no later than the period end or today in Shanghai.')}</p>}
    {issue === 'flows' && <p role="alert">{t('累计流入、累计流出都不能比上次少。请核对从原始起点算起的两项总额。',
      'Neither cumulative flow can decrease. Check both totals from the original start.')}</p>}
    {expired && <p className="font-medium">{t('原周期已结束，仅供回看，未自动续期。',
      'The original period ended. Historical only, with no automatic reset.')}</p>}
    {!levelsValid && <p>{t('提醒档位无效，请填不高于参考线的正数。原参考线仍有效。',
      'Use positive alert levels within the limit. The original limit still applies.')}</p>}
    {!assessment ? <p>{t('剩余风险预算待核实。需要起点、周期、周期内复核日、总资产和两项实际出入金。',
      'Remaining budget unverified. Check start, horizon, review date, total assets and both cash flows.')}</p> :
      <div className={assessment.reached || assessment.alert ? 'font-medium text-amber-600' : ''}>
        <p>{t('按填报值估算','Estimate as reported')} · {asOf} · {t('新增投资损益','Investment P/L')}
          {' '}{yuan(assessment.pnl)} · {t('剩余风险预算','Remaining budget')} {yuan(assessment.remaining)}</p>
        {assessment.reached ? <p>{t('已触及参考线 · 超出','Limit reached · Excess')} {yuan(assessment.excess)}</p> :
          assessment.alert !== null && <p>{t('已触及提醒档位','Alert level reached')} {yuan(assessment.alert)}</p>}
      </div>}
    {review.history.length > 0 && points.length > 0 && <div className="mt-2 space-y-1 border-t border-border pt-2">
      <p>{t('有效复核次数','Valid readings')} {points.length} · {t('相对起点最大新增亏损','Worst loss from start')}
        {' '}<strong>{yuan(worst ? -worst.assessment.pnl : 0)}</strong>{worst && ' · ' + worst.asOf}</p>
      {firstHit && <p className="border-l-2 border-amber-500 pl-2 font-medium">
        {t('首次记录到触线','First observed limit hit')} {firstHit.asOf} · {t('当时新增亏损','Loss then')} {yuan(-firstHit.assessment.pnl)}
        {assessment && !assessment.reached && t('。本次已回到线内，仍需复核此前触线原因。',
          '. The latest reading is within the limit. Review what caused the earlier hit.')}
      </p>}
      <p className="text-xs text-muted-foreground">{t('只比较已填完整的日期。两次复核之间可能有更大亏损。',
        'Only complete readings are compared. Losses between readings may have been larger.')}</p>
    </div>}
  </div>;
}

export default function RiskReviewPanel({review, today, onChange}: Props & {onChange: (r: RiskReview) => void}) {
  const {language} = useUiLanguage();
  const t = (zh: string, en: string) => language === 'en' ? en : zh;
  const s = reviewRisk(review, today);
  const items: [string, number][] = [
    [t('基金合计','Funds'), s.funds], [t('个股','Stock'), s.stock], [t('现金','Cash'), s.cash],
  ];
  function field(key: Exclude<keyof RiskReview, 'origin' | 'history'>, label: string) {
    const date = key === 'start' || key === 'asOf';
    return <label className="block min-w-0">{label}
      <input className="mt-1 w-full min-w-0 rounded-lg border border-border bg-background p-2 text-foreground"
        autoComplete="off" type={date ? 'date' : 'text'} max={date ? today : undefined}
        inputMode={date || key === 'levels' ? undefined : 'decimal'}
        readOnly={key === 'start' && (!!review.origin.date || review.history.length > 0)}
        value={review[key]} onChange={e => onChange({...review, [key]: e.target.value})}/>
    </label>;
  }
  return <section id="risk-review" className="space-y-3 rounded-xl border border-border p-3">
    <h3 className="font-semibold">{t('本机风险复核 · 原始总资产','Local risk check · Starting assets')} {yuan(s.baseline)}</h3>
    <p>{t('静态快照，未核实份额与最新净值。下方模拟调仓不会改变起点。重新读入文件会清除本次手填内容。',
      'Static snapshot. Units and latest values unverified. Simulations leave the baseline intact. Importing again clears entries.')}</p>
    <div className="grid gap-2 sm:grid-cols-3">
      {items.map(([label, value]) => <div key={label} className="rounded-lg bg-teal-500/10 p-2">
        <p>{label} · {(100 * value / s.baseline).toFixed(1)}%</p><strong>{yuan(value)}</strong>
      </div>)}
    </div>
    <div className="grid gap-2 sm:grid-cols-3">
      {field('expenses', t('每月必要支出（元）','Monthly essentials (CNY)'))}
      {field('reserve', t('参考储备月数','Reserve months'))}
      {field('levels', t('提醒档位（元，逗号分隔）','Alerts (CNY, comma-separated)'))}
    </div>
    <details className="space-y-2">
      <summary className="cursor-pointer font-medium">{t('复核新增亏损与剩余预算','Review additional loss and remaining budget')}</summary>
      <p>{t('每次都从原始快照日算起，分别填累计实际流入和累计实际流出。收入、消费和外部转账按实际发生额填写，无则填 0。内部买卖、留在账户的分红和交易费不作出入金。',
        'Enter cumulative inflows and outflows from the original date each time. Include actual pay, spending and external transfers. Enter 0 for none. Exclude internal trades, retained dividends and fees from flows.')}</p>
      <p>{s.start || t('起始估值日未知，请查原始记录后填写。','Unknown start date. Check the original statement.')}
        {' · '}{review.origin.months ? review.origin.months + t(' 个月',' months') :
          t('缺少快照周期，请核实原文件。','Missing horizon. Check the original file.')}</p>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {field('start', t('原始快照估值日','Starting valuation date'))}
        {field('asOf', t('复核估值日','Review date'))}
        {field('total', t('复核总资产（含现金，元）','Review total including cash (CNY)'))}
        {field('inflow', t('累计实际流入（元）','Cumulative inflows (CNY)'))}
        {field('outflow', t('累计实际流出（元）','Cumulative outflows (CNY)'))}
      </div>
      <p>{t('新增投资损益 = 复核总资产 − 原始总资产 − 累计流入 + 累计流出。旧亏损已在起点市值中。只扣除相对起点的净亏损，盈利不提高预算。',
        'Investment P/L = end assets − starting assets − cumulative inflows + cumulative outflows. Prior losses are already reflected. Only net loss uses the budget. Gains do not raise it.')}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded-lg border border-border px-3 py-2 disabled:opacity-50"
          disabled={!s.draft || !s.assessment} onClick={() => onChange(keepReading(review,today))}>
          {t('暂存本次，继续复核','Keep reading and continue')}</button>
        {review.history.length > 0 && <button type="button" disabled={s.draft}
          className="rounded-lg border border-border px-3 py-2 disabled:opacity-50"
          onClick={() => onChange(reopenReading(review))}>{t('重新编辑上次复核','Edit last reading')}</button>}
      </div>
      <p className="text-xs text-muted-foreground">{t('暂存后锁定起点，下一次请填更晚的日期。清空本次输入后可重新编辑上次复核。只在本页保留，刷新、离开或重新导入会清空。',
        'Keeping a reading locks the start. Use a later date next. Clear the current inputs to edit the previous reading. Leaving, reloading or importing again clears these entries.')}</p>
      {!!review.history.length && <ol className="max-h-52 space-y-1 overflow-auto text-sm tabular-nums">
        {review.history.map((row,i) => <li key={row.asOf} className="rounded-lg bg-teal-500/10 p-2">
          <p><strong>{row.asOf}</strong> · {t('总资产','Assets')} {yuan(Number(row.total))}
            {s.points[i] && <> · {t('新增损益','P/L')} {yuan(s.points[i].assessment.pnl)}</>}</p>
          <p>{t('累计流入','Inflows')} {yuan(Number(row.inflow))} · {t('累计流出','Outflows')} {yuan(Number(row.outflow))}</p>
        </li>)}
      </ol>}
    </details>
    <RiskReadout review={review} today={today}/>
  </section>;
}
