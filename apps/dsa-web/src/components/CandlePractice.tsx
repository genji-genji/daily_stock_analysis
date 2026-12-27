import { useState } from 'react';
import type { StockKLineItem } from '../api/stocks';
import { compareWithAverage } from '../utils/movingAverages';
import { useUiLanguage } from '../contexts/UiLanguageContext';

function mean(values:(number | null | undefined)[], count:number) {
  if (values.length !== count) return null;
  let sum = 0;
  for (const value of values) {
    if (value == null || !Number.isFinite(value) || value <= 0) return null;
    sum += value;
  }
  return sum/count;
}

export default function CandlePractice({bars}:{bars:StockKLineItem[]}) {
  const {language} = useUiLanguage();
  const t = (zh:string,en:string) => language === 'en' ? en : zh;
  const [guess,setGuess] = useState<number>();
  const bar = bars[bars.length-1];
  const previous = bars[bars.length-2];
  const removed = bars[bars.length-21];
  const recent = bars.slice(-21).map(b => b.close);
  const ma = mean(recent.slice(-20),20);
  const old = mean(recent.slice(0,-1),20);
  const volume = mean([bar.volume],1);
  const average = mean(bars.slice(-6,-1).map(b => b.volume),5);
  const activity = volume && average ? compareWithAverage(volume,average) : 0;
  const options = [t('下降','Falling'),t('不变','Flat'),t('上升','Rising')];
  const change = removed ? bar.close-removed.close : 0;
  const delta = change/20;
  const fmt = (value:number) => Number(value.toFixed(6)).toString();

  return <div className="space-y-2 border-t border-border pt-3">
    <h4 className="font-semibold">{t('量价与均线练习','Volume and moving averages')} · {bar.date}</h4>
    {volume && average ? <>
      <p>{t('当日成交量 ÷ 此前 5 根均量','Volume ÷ prior five-bar average')} = {fmt(volume)} ÷ {fmt(average)} ≈ {(volume/average).toFixed(2)}×</p>
      <p>{activity > 0 ? t('成交量高于前五根均量','Above average volume') :
        activity < 0 ? t('成交量低于前五根均量','Below average volume') : t('成交量与均量相同','Average volume')}
        {' · '}{!Number.isFinite(previous.close) || previous.close <= 0 ? t('缺少前收','Previous close unavailable') :
          bar.close > previous.close ? t('收盘较前一根上涨','Close rose') :
          bar.close < previous.close ? t('收盘较前一根下跌','Close fell') : t('收盘持平','Close unchanged')}</p>
      <p>{t('成交量反映交易活跃程度，无法单凭放量判断谁在买入。盘中累计量与全天量不可直接比较。',
        'Volume measures activity and cannot identify buyers. Partial sessions are not comparable with full days.')}</p>
    </> : <p>{t('缺少连续 6 根有效成交量，暂不比较。','Need six consecutive positive volume readings.')}</p>}
    {ma && old && removed ? <>
      <p>{t('20 日均线是最近 20 根收盘价的平均值。上一根均线为','MA20 averages the last 20 closes. Previous MA20')} {fmt(old)}。</p>
      <p>{t('移出','Remove')} {removed.date} ({removed.close}) · {t('加入','Add')} {bar.date} ({bar.close})</p>
      <p>{t('和上一根相比，20 日均线如何变化？','How does MA20 change from the previous bar?')}</p>
      <div className="flex flex-wrap gap-2">{options.map((option,i) =>
        <button type="button" key={i} aria-pressed={guess===i} onClick={() => setGuess(i)}
          className="rounded-lg border border-border px-3 py-2 aria-pressed:bg-teal-500/20">{option}</button>)}</div>
      {guess !== undefined && <div role="status" className="space-y-1">
        <p>{guess === Math.sign(change)+1 ? t('答对了','Correct') : t('再看移出的价格','Check the removed close')}
          {' · '}MA20 {options[Math.sign(change)+1]} · ({bar.close} − {removed.close}) ÷ 20 = {fmt(delta)}</p>
        <p>MA20 ≈ {fmt(ma)} · {compareWithAverage(bar.close,ma)===0 ? t('收盘等于均线','Close at MA20') :
          bar.close > ma ? t('收盘高于均线','Close above MA20') : t('收盘低于均线','Close below MA20')}</p>
        <p>{t('均线方向看新加入与移出的收盘价。股价在均线上方，均线也可能下降。',
          'MA direction depends on the incoming and outgoing closes. Price can sit above a falling average.')}</p>
      </div>}
    </> : <p>{t('需要连续 21 根有效收盘价才能比较两次 MA20。','Need 21 valid closes to compare two MA20 readings.')}</p>}
  </div>;
}
