import { useUiLanguage } from '../contexts/UiLanguageContext';
import { reviewRisk, type RiskReview } from '../utils/riskReview';

type Props = { review: RiskReview; today: string };
const yuan = (v: number) => '¥' + v.toLocaleString('en-US', {maximumFractionDigits: 2});

export function RiskReadout({review, today}: Props) {
  const {language} = useUiLanguage();
  const t = (zh: string, en: string) => language === 'en' ? en : zh;
  const {assessment, expired, end, coverage, reserveBalance, levelsValid} = reviewRisk(review, today);
  return <div className="space-y-1 text-sm tabular-nums">
    <p>{t('本机原始快照 · 现金可覆盖','Local baseline · Cash covers')}
      {' '}{coverage === null ? '—' : coverage.toFixed(1)} {t('个月必要支出','months of essentials')}
      {' · '}{reserveBalance === null ? t('储备待核实','Reserve unverified') :
        (reserveBalance < 0 ? t('储备缺口 ','Reserve gap ') : t('扣除参考储备后 ','After reserve ')) +
          yuan(Math.abs(reserveBalance))}</p>
    <p>{t('原始新增亏损参考线','Original additional loss limit')} {yuan(review.origin.limit)}
      {' · '}{end ? review.start + ' — ' + end : t('起止日期待核实','Period unverified')}</p>
    {end && review.asOf && (review.asOf <= review.start || review.asOf > end || review.asOf > today) &&
      <p>{t('复核日须晚于起点，且不晚于周期末和上海今天。',
        'Review date must follow the start and be no later than period end or today in Shanghai.')}</p>}
    {expired && <p className="font-medium">{t('原周期已结束，仅供回看，未自动续期。',
      'The original period ended. Historical only, with no automatic reset.')}</p>}
    {!levelsValid && <p>{t('提醒档位无效，请填不高于参考线的正数。原参考线仍有效。',
      'Use positive alert levels within the limit. The original limit still applies.')}</p>}
    {!assessment ? <p>{t('剩余风险预算待核实。需要起点、周期、周期内复核日、总资产和两项实际出入金。',
      'Remaining budget unverified. Check start, horizon, review date, total assets and both cash flows.')}</p> :
      <div className={assessment.reached || assessment.alert ? 'font-medium text-amber-600' : ''}>
        <p>{t('按填报值估算','Estimate as reported')} · {review.asOf} · {t('新增投资损益','Investment P/L')}
          {' '}{yuan(assessment.pnl)} · {t('剩余风险预算','Remaining budget')} {yuan(assessment.remaining)}</p>
        {assessment.reached ? <p>{t('已触及参考线 · 超出','Limit reached · Excess')} {yuan(assessment.excess)}</p> :
          assessment.alert !== null && <p>{t('已触及提醒档位','Alert level reached')} {yuan(assessment.alert)}</p>}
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
  function field(key: Exclude<keyof RiskReview, 'origin'>, label: string) {
    const date = key === 'start' || key === 'asOf';
    return <label className="block min-w-0">{label}
      <input className="mt-1 w-full min-w-0 rounded-lg border border-border bg-background p-2 text-foreground"
        autoComplete="off" type={date ? 'date' : 'text'} max={date ? today : undefined}
        inputMode={date || key === 'levels' ? undefined : 'decimal'}
        readOnly={key === 'start' && !!review.origin.date}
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
      <p>{t('只填同一资产范围的实际记录。收入、消费、外部转入和转出计入出入金，无则明确填 0。内部买卖、分红留在账户及交易费均不作出入金。',
        'Use the same asset scope. Include pay, spending and external transfers. Enter 0 for none. Exclude internal trades, retained dividends and fees from flows.')}</p>
      <p>{review.origin.date || t('起始估值日未知，请查原始记录后填写。','Unknown start date. Check the original statement.')}
        {' · '}{review.origin.months ? review.origin.months + t(' 个月',' months') :
          t('缺少快照周期，请核实原文件。','Missing horizon. Check the original file.')}</p>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {field('start', t('原始快照估值日','Starting valuation date'))}
        {field('asOf', t('复核估值日','Review date'))}
        {field('total', t('复核总资产（含现金，元）','Review total including cash (CNY)'))}
        {field('inflow', t('期间实际流入（元）','Actual inflows (CNY)'))}
        {field('outflow', t('期间实际流出（元）','Actual outflows (CNY)'))}
      </div>
      <p>{t('新增投资损益 = 复核总资产 − 原始总资产 − 实际流入 + 实际流出。旧亏损已在起点市值中。只扣除相对起点的净亏损，盈利不提高预算。两次估值无法识别期间是否曾经超限。',
        'Investment P/L = end assets − starting assets − inflows + outflows. Prior losses are already reflected. Only net loss uses the budget. Gains do not raise it. Two readings cannot detect interim breaches.')}</p>
    </details>
    <RiskReadout review={review} today={today}/>
  </section>;
}
