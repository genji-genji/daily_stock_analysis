import { useUiLanguage } from '../contexts/UiLanguageContext';
import { useLocalHoldings, type LocalSource } from '../hooks/useLocalHoldings';
import { SnapshotValuation } from './StockValuation';
import { returnToBase } from '../utils/fundComparison';
import type { Snapshot } from '../utils/portfolioScenarios';

const money = (v:number) => '¥' + v.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});

export function SnapshotPositions({snapshot:p, fundsOnly=false}:{snapshot:Snapshot; fundsOnly?:boolean}) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language === 'en' ? en : zh;
  const total = p.values.reduce((sum,value) => sum + value,p.cash);
  return <div className={'grid gap-2 tabular-nums [overflow-wrap:anywhere] ' +
    (fundsOnly ? 'sm:grid-cols-2' : 'sm:grid-cols-2 xl:grid-cols-4')}>
    {p.values.slice(0,fundsOnly ? 2 : 3).map((value,i) => {
      const row = p.labels[i];
      const recovery = returnToBase(row.returnPct);
      return <div key={i} className="min-w-0 rounded-xl border border-border p-3">
        <p className="font-medium">{row.name || (i < 2 ? t('基金','Fund') : t('股票','Stock'))}</p>
        <p className="text-xs text-muted-foreground">{p.codes[i]}</p>
        <p className="my-1 text-lg font-semibold">{money(value)}</p>
        {row.returnPct !== null && <p>{t('持有收益率','Holding return')} {row.returnPct.toFixed(2)}%</p>}
        {fundsOnly && <p className="text-xs">{t('占含现金总资产','Weight incl. cash')} {(100 * value / total).toFixed(2)}%
          {' · '}{t('若再跌 1%，静态损失约','Loss on another 1% decline')} {money(value / 100)}</p>}
        {fundsOnly && recovery !== null && <p className="mt-1 text-xs">{t('按填报收益率，回到原值需涨约',
          'Gain to offset reported loss')} {recovery.toFixed(2)}%</p>}
        {row.profit !== null && <p>{t('持有收益','Holding P/L')} {money(row.profit)}</p>}
      </div>;
    })}
    {!fundsOnly && <div className="rounded-xl border border-border p-3">
      <p>{t('现金','Cash')}</p><p className="my-1 text-lg font-semibold">{money(p.cash)}</p>
      {!!p.expenses && <p>{t('覆盖必要支出','Essential expenses covered')} {(p.cash/p.expenses).toFixed(1)} {t('个月','months')}</p>}
    </div>}
  </div>;
}

export function LocalHoldings({source}:{source:LocalSource}) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language === 'en' ? en : zh;
  if (source.loading) return <p>{t('读取本机快照中…','Loading local snapshot…')}</p>;
  if (source.failed) return <p role="alert">{t('本机快照未能读入。可在持仓压力测试中手动选择文件。',
    'Local snapshot unavailable. You can select the file in the stress test.')}</p>;
  const p=source.snapshot;
  if (!p) return null;
  const total=p.values.reduce((sum,value) => sum+value,p.cash);
  return <section className="space-y-2 rounded-2xl border border-border bg-card p-3 text-sm text-foreground"
    aria-label={t('我的持仓快照','My holdings snapshot')}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">{t('我的持仓快照','My holdings snapshot')}</h2>
      <p>{t('总资产','Total assets')} <strong>{money(total)}</strong></p>
    </div>
    <SnapshotPositions snapshot={p}/>
    <SnapshotValuation key={p.codes[2]} code={p.codes[2]} weight={p.values[2]/total}/>
    <p className="text-xs text-muted-foreground">{p.date || t('估值日期待核实','Valuation date unverified')}
      {' · '}{t('按填报市值和收益展示，不随行情更新。与账户交易账本分开统计。',
        'Reported values and returns. Static and separate from the account ledger.')}</p>
  </section>;
}

export default function PortfolioHoldings() {
  const source = useLocalHoldings();
  return <LocalHoldings source={source}/>;
}
