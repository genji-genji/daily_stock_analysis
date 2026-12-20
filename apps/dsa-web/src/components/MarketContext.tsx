import { useState } from 'react';
import { stocksApi } from '../api/stocks';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import { trendOf } from '../utils/investment';

const indices = [
  { code: 'sh000300', name: '沪深300', en: 'CSI 300' },
  { code: 'sz399006', name: '创业板指', en: 'ChiNext' },
];

async function readIndex({ code, name }: typeof indices[number]) {
  try {
    const history = await stocksApi.getHistory(code, 120);
    if (history.stockCode !== code || history.stockName !== name || history.period !== 'daily') return null;
    const trend = trendOf(history.data);
    return trend && { ...trend, source: history.dataSource };
  } catch {
    return null;
  }
}

export default function MarketContext({ today }: { today: string }) {
  const { language } = useUiLanguage();
  const t = (zh: string, en: string) => language === 'en' ? en : zh;
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<Awaited<ReturnType<typeof readIndex>>[]>();
  async function refresh() {
    setBusy(true);
    setRows(undefined);
    setRows(await Promise.all(indices.map(readIndex)));
    setBusy(false);
  }
  const valid = rows?.filter(row => {
    if (!row) return false;
    const age = Date.parse(today) - Date.parse(row.date);
    return age >= 0 && age <= 3 * 86400000;
  });
  const [a,b] = valid ?? [];
  const summary = !a || !b ? t('覆盖不足，暂不合并','Insufficient coverage')
    : a.date !== b.date ? t('指数日期不同，暂不合并','Index dates differ')
    : a.state === 'rising' && b.state === 'rising' ? t('双指数均线均呈多头排列','Both indices trending up')
    : a.state === 'falling' && b.state === 'falling' ? t('双指数均线均呈空头排列','Both indices trending down')
    : t('均线方向未形成一致趋势','No common trend');

  return <section className="mt-3 space-y-2 border-t border-border pt-3 text-sm" aria-label={t('市场环境','Market context')}>
    <button disabled={busy} onClick={refresh} className="rounded-lg border border-border px-3 py-2">
      {busy ? t('查询指数中…','Checking indices…') : t('检查市场环境','Check market context')}
    </button>
    {rows && <>
      <p role="status">{summary} · {t('有效指数','Eligible indices')} {valid?.length}/{indices.length}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {indices.map(({code,name,en}, i) => {
          const row = rows[i];
          return <div key={code} className="rounded-lg bg-teal-500/5 p-3 tabular-nums">
            <strong>{t(name,en)} · {code}</strong>
            {row ? <>
              <p>{row.date} · {row.source || t('来源未披露','Provider unknown')}</p>
              <p>{t('收盘','Close')} {row.close.toFixed(2)} · MA20 {row.ma20.toFixed(2)} · MA60 {row.ma60.toFixed(2)}</p>
              {!valid?.includes(row) && <p>{t('日期异常或过期','Invalid or stale date')}</p>}
            </> : <p>{t('行情缺失或指数身份、日线未通过校验','Missing data or failed identity or bar checks')}</p>}
          </div>;
        })}
      </div>
      <p className="text-secondary-text">{t('仅比较两只指数，未统计全市场涨跌家数。收盘价、20 日线、60 日线依次降低为多头，反之为空头。只合并同日且距今不超过 3 个自然日的有效数据，盘中日线可能变化。',
        'Two benchmarks only. Close above MA20 above MA60 indicates an uptrend, the reverse a downtrend. Requires matching dates within three calendar days. Intraday bars may change.')}</p>
    </>}
  </section>;
}
