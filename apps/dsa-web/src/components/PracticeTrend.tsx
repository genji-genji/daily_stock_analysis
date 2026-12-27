import type { StockKLineItem } from '../api/stocks';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import { movingAveragesAt } from '../utils/movingAverages';

// The exercise and the saved answer both supply exactly 60 bars ending at
// the observation, followed by 20 bars. Never classify using the later close.
export default function PracticeTrend({bars}: {bars: StockKLineItem[]}) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language === 'en' ? en : zh;
  if (bars.length !== 80) return null;
  const prices = bars.map(b => b.close);
  const {state} = movingAveragesAt(prices,59);
  const direction = state === 'rising' ? 1 : state === 'falling' ? -1 : 0;
  const names = {rising:t('多头','Bullish'),falling:t('空头','Bearish'),mixed:t('分化','Mixed')};
  const changed = prices.findIndex((_,i) => i >= 60 && movingAveragesAt(prices,i).state !== state);
  const check = (n:number) => {
    const move = Math.sign(prices[59+n] - prices[59]);
    if (!move) return t('持平，未验证方向','Flat, inconclusive');
    return move === direction ? t('符合假设','Consistent') : t('反例','Counterexample');
  };
  const heading = t('均线排列能延续吗？','Did the alignment persist?');
  return <section aria-label={heading} className="space-y-1 border-t border-border pt-2 text-sm tabular-nums">
    <h4 className="font-semibold">{heading}</h4>
    <p>{bars[59].date} · {names[state]} · {direction > 0 ? t('收盘 > MA20 > MA60','Close > MA20 > MA60') :
      direction < 0 ? t('收盘 < MA20 < MA60','Close < MA20 < MA60') :
        t('收盘价、MA20 和 MA60 未严格排列，分化不代表预测持平。','Close, MA20 and MA60 lack a strict order. Mixed does not predict a flat close.')}</p>
    {direction !== 0 && <>
      <p>{direction > 0 ? t('假设后续收盘高于观察日','Assume a later close above the observation') :
        t('假设后续收盘低于观察日','Assume a later close below the observation')}</p>
      <p>{t('第 5 根','Bar 5')} · {check(5)} / {t('第 20 根','Bar 20')} · {check(20)}</p>
    </>}
    <p>{changed < 0 ? t('后续 20 根均保持原排列。','The alignment held for all 20 bars.') :
      <>{t('首次变化','First change')} · {bars[changed].date} · {names[state]} → {names[movingAveragesAt(prices,changed).state]}</>}</p>
    <p className="text-xs text-muted-foreground">{t(
      '每根只用截至当天的收盘价重算均线。排列变化时，股价可能仍在观察日收盘价的同一侧。练习只按第 20 根核对你的答案。',
      'Each bar uses closes through that day. A change in alignment need not cross the starting close. Only bar 20 checks your answer.')}</p>
  </section>;
}
