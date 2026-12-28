import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { stocksApi } from '../../api/stocks';
import NoticeReview from '../../components/NoticeReview';
import PracticeBook from '../../components/PracticeBook';
import PracticeTrend from '../../components/PracticeTrend';
import CandleLesson from '../../components/CandleLesson';
import InvestmentPage from '../InvestmentPage';
import { dailyReview, replayByOutcome, screeningTime, trendOf } from '../../utils/investment';

it('dates archived runs by Shanghai midnight and respects explicit offsets', () => {
  const now = new Date('2025-03-01T16:00:00Z');
  for (const value of ['2025-03-01T15:59:59.123456','2025-03-01T23:59:59+08:00','2025-03-01T15:59:59Z'])
    expect(screeningTime(value,now)).toEqual({stamp:'2025-03-01 23:59:59',days:1});
  expect(screeningTime('2025-03-01T16:00:00',now)).toEqual({stamp:'2025-03-02 00:00:00',days:0});
});

it('does not assign a screen date to missing, invalid or future timestamps', () => {
  for (const value of [null,undefined,'2025-02-29T00:00:00','2025-03-01','2025-03-01T24:00:00','2025-03-02T00:00:01+08:00'])
    expect(screeningTime(value,new Date('2025-03-01T16:00:00Z'))).toBeNull();
});

it('balances actual rises and falls within each sample instead of averaging yearly scores', () => {
  const upYear = {scored:10,hits:9,baseline:9,bullish:10,bullHits:9,bearish:0,bearHits:0,mixed:3,flat:2};
  const downYear = {...upYear,baseline:1,bullish:0,bullHits:0,bearish:10,bearHits:9};
  expect(replayByOutcome(upYear)).toEqual({up:9,down:1,balanced:0.5});
  expect(replayByOutcome(downYear)).toEqual({up:1,down:9,balanced:0.5});
  expect(replayByOutcome({...upYear,scored:20,baseline:10,hits:18,bearish:10,bearHits:9,mixed:6,flat:4}))
    .toEqual({up:10,down:10,balanced:0.9});
});

it('withholds balanced accuracy for one-sided outcomes or inconsistent counts', () => {
  const row = {scored:6,hits:4,baseline:5,bullish:3,bullHits:3,bearish:3,bearHits:1,mixed:1,flat:1};
  expect(replayByOutcome(row)).toEqual({up:5,down:1,balanced:0.8});
  expect(replayByOutcome({...row,hits:3,baseline:6,bearHits:0})?.balanced).toBeNull();
  expect(replayByOutcome({...row,hits:3,baseline:0,bullHits:0,bearHits:3})?.balanced).toBeNull();
  for (const bad of [{hits:3},{baseline:4},{bullish:2},{bullHits:4},{bearHits:-1},{scored:6.5}])
    expect(replayByOutcome({...row,...bad})).toBeNull();
});

const bars = Array.from({length:60}, (_,i) => ({
  date: new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10),
  close: i+1, high:i+1, low:i+1, open:i+1,
}));

vi.mock('../../api/portfolio', () => ({portfolioApi: {
  getSnapshot: async () => ({accounts: [], totalEquity:0, currency:'CNY'}),
  getRisk: async () => { throw new Error('offline'); },
}}));
vi.mock('../../api/screening', () => ({screeningApi:{
  getHistory: async () => ({runs:[]}),
  screenRules: async () => ({candidateCount:1, candidates:[{code:'000001',name:'样本',reason:'测试'}]}),
}}));
vi.mock('../../api/stocks', () => ({stocksApi:{
  getNotices: vi.fn(),
  getEvidence: async () => ({code:'000001',source:'BaoStock',asOf:'2026-05-01',missing:[],
    valuation:{date:'2026-04-30',pe:9,percentile:0,observations:250,pb:1.13,pbPercentile:0.73,pbObservations:231},
    reports:[{reportDate:'2025-12-31',announceDate:'2026-03-01',roe:.13,netProfit:2e8,cashRatio:null}]}),
  getHistory: async (stockCode:string) => ({stockCode, period:'daily', expectedCloseDate:bars[59].date, data:bars})}}));

it('rejects short, duplicate and invalid series and sorts daily data', () => {
  expect(trendOf([...bars.slice(1),{...bars[0],date:'2025-02-30'}])).toBeNull();
  expect(trendOf(bars.slice(1))).toBeNull();
  expect(trendOf([...bars.slice(1),bars[1]])).toBeNull();
  expect(trendOf([...bars.slice(1),{...bars[0],close:NaN}])).toBeNull();
  expect(trendOf([...bars].reverse())).toMatchObject({ma20:50.5,ma60:30.5,state:'rising'});
});

it('requires strict moving-average order even when decimal closes accumulate rounding noise', () => {
  const state = (closes:number[]) => trendOf(bars.map((b,i) => ({...b,close:closes[i]})))?.state;
  for (const price of [9.11,9.12,9.13,9.14]) {
    expect(state(Array(60).fill(price))).toBe('mixed');
    expect(state([...Array(40).fill(8),...Array(20).fill(price)])).toBe('mixed');
    expect(state([...Array(40).fill(11),...Array(20).fill(price)])).toBe('mixed');
    expect(state([...Array(59).fill(price),price+0.01])).toBe('rising');
    expect(state([...Array(59).fill(price),price-0.01])).toBe('falling');
  }
  // Equal averages with a genuinely higher last close, and vice versa.
  for (const shift of [-0.01,0.01])
    expect(state([...Array(58).fill(9.13),9.13-shift,9.13+shift])).toBe('mixed');
});

it('keeps candidate research usable if risk data fails', async () => {
  localStorage.clear();
  render(<MemoryRouter><InvestmentPage /></MemoryRouter>);
  expect(await screen.findByText(/读取失败/)).toBeInTheDocument();
  await screen.findByText(/暂无历史/);
  fireEvent.click(screen.getByText('运行筛选'));
  fireEvent.click(await screen.findByText(/样本 · 000001/));
  await screen.findByText('均线多头排列');
  expect(screen.queryByText('0.0%')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('查询财报与估值'));
  expect(await screen.findByText('0.0%')).toBeInTheDocument();
  expect(screen.getByText(/估值与日线日期不同/)).toBeInTheDocument();
  expect(screen.getByText(/PB MRQ · 1.13/)).toBeInTheDocument();
  expect(screen.getByText('73.0%')).toBeInTheDocument();
  expect(screen.getByText(/有效样本 231\/252/)).toBeInTheDocument();
  expect(screen.getByText(/经营现金流.*—/)).toBeInTheDocument();
  fireEvent.click(screen.getByText('加入自选'));
  expect(localStorage.getItem('dsa.investment.watch.v1')).toContain('000001');
  fireEvent.click(screen.getByText('移出自选'));
  expect(localStorage.getItem('dsa.investment.watch.v1')).toBe('[]');
});

it('keeps due notes across reloads and isolates symbols', async () => {
  localStorage.clear();
  const page = <MemoryRouter><InvestmentPage /></MemoryRouter>;
  const first = render(page);
  const lookup = (code: string) => {
    fireEvent.change(screen.getByPlaceholderText('六位 A 股代码'), {target:{value:code}});
    fireEvent.click(screen.getByText('查看趋势'));
  };
  lookup('600519');
  fireEvent.change(screen.getByLabelText('关注理由'), {target:{value:'现金流稳定'}});
  fireEvent.change(screen.getByLabelText('失效条件'), {target:{value:'连续下滑'}});
  fireEvent.change(screen.getByLabelText('复核日期'), {target:{value:'2020-01-01'}});
  fireEvent.click(screen.getByText('保存记录'));
  expect(screen.getByText('已保存')).toBeInTheDocument();
  lookup('000001');
  expect(screen.getByLabelText('关注理由')).toHaveValue('');
  first.unmount();
  render(page);
  fireEvent.click(screen.getByText('现金流稳定'));
  expect(screen.getByLabelText('失效条件')).toHaveValue('连续下滑');
  expect(screen.getByText(/到期复核/)).toBeInTheDocument();
  await screen.findByText('均线多头排列');
  vi.spyOn(window, 'confirm').mockReturnValueOnce(true);
  fireEvent.click(screen.getByText('删除记录'));
  expect(screen.queryByText('现金流稳定')).not.toBeInTheDocument();
  vi.restoreAllMocks();
});

it('checks only the requested watchlist batch and isolates unavailable or old quotes', async () => {
  const codes = ['000001','000002','000003','000004','000005','000006'];
  localStorage.setItem('dsa.investment.watch.v1', JSON.stringify([...codes, codes[0]]));
  const history = vi.spyOn(stocksApi, 'getHistory').mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({stockCode:'000002', period:'daily', data:[]})
    .mockImplementation(async stockCode => ({stockCode, period:'daily', expectedCloseDate:'2025-03-03', data:bars}));
  try {
    render(<MemoryRouter><InvestmentPage /></MemoryRouter>);
    await screen.findByText(/暂无历史/);
    expect(history).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('检查自选日线'));
    await screen.findByText('已检查 5/5');
    expect(history).toHaveBeenCalledTimes(5);
    expect(screen.getByText(/查询失败/)).toBeInTheDocument();
    expect(screen.getByText(/日线不足或异常/)).toBeInTheDocument();
    expect(screen.getAllByText(/日线尚未更新至 2025-03-03/)).toHaveLength(3);
    expect(screen.queryByText('均线多头排列')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('下一组'));
    expect(screen.queryByText(/查询失败/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('检查自选日线'));
    await screen.findByText('已检查 1/1');
    expect(history).toHaveBeenLastCalledWith('000006', 120);
  } finally {
    history.mockRestore();
    localStorage.clear();
  }
});

it('separates pre-market reviews from closing coverage when risk is offline', async () => {
  localStorage.setItem('dsa.investment.theses.v1', JSON.stringify([
    {code:'600519',reason:'样本',invalidation:'利润下降',due:'2020-01-01'},
  ]));
  render(<MemoryRouter><InvestmentPage /></MemoryRouter>);
  await screen.findByText(/暂无历史/);
  fireEvent.click(screen.getByText('盘前简报'));
  expect(screen.getByText(/风险报告 · 不可用/)).toBeInTheDocument();
  fireEvent.click(screen.getByText(/600519 · 利润下降/));
  expect(screen.getByLabelText('失效条件')).toHaveValue('利润下降');
  fireEvent.click(screen.getByText('盘后简报'));
  expect(screen.queryByText(/600519 · 利润下降/)).not.toBeInTheDocument();
  expect(screen.getByText(/当日有效报价记录 0\/0/)).toBeInTheDocument();
  await screen.findByText('均线多头排列');
  localStorage.clear();
});

it('uses completed sessions across holidays and rejects a late Friday close on Monday afternoon', () => {
  const series = (last:string) => ({
    stockCode:'000002', period:'daily', expectedCloseDate:last, data:bars.map((bar,i) => ({
      ...bar, date:new Date(Date.parse(last)-(59-i)*86400000).toISOString().slice(0,10),
    })),
  });
  const holiday = series('2025-09-30');
  expect(dailyReview(holiday,'2025-10-08').current).toBe(true);
  const friday = series('2025-01-03');
  const monday = '2025-01-06';
  const intraday = {...friday,data:[...friday.data,{...bars[0],date:monday}]};
  expect(dailyReview(intraday,monday)).toMatchObject({
    current:true, omitted:true, signal:{date:'2025-01-03',state:'rising',close:60},
  });
  expect(intraday.data).toHaveLength(61);
  expect(dailyReview({...friday,expectedCloseDate:monday},monday).current).toBe(false);
  expect(dailyReview({...intraday,expectedCloseDate:monday},monday).signal?.close).toBe(1);
  expect(dailyReview({...friday,expectedCloseDate:null},monday).current).toBe(false);
  expect(dailyReview(intraday,'2025-01-05').invalid).toBe(true);
  expect(dailyReview({...friday,expectedCloseDate:'2024-02-30'},monday).invalid).toBe(true);
});

it('expires a pre-close query precisely at the next exchange close and never promotes its partial bar', () => {
  const history = {
    stockCode:'000002',period:'daily',expectedCloseDate:'2025-03-07',nextCloseDate:'2025-03-10',
    data:[...bars,{...bars[0],date:'2025-03-07'},{...bars[1],date:'2025-03-10'}],
  };
  const at = (stamp:string) => dailyReview(history,'2025-03-10',new Date(stamp));
  expect(at('2025-03-10T06:59:59.999Z')).toMatchObject({current:true,omitted:true});
  expect(at('2025-03-10T07:00:00Z')).toMatchObject({
    current:false,expired:true,signal:{date:'2025-03-07',close:1},
  });
  expect(dailyReview({...history,nextCloseDate:'2025-03-07'},'2025-03-10').invalid).toBe(true);
});

it('keeps stale daily prices available to study without claiming a trend or archiving a decision', async () => {
  const note = {code:'000002',reason:'旧行情样本',invalidation:'示例',due:'2025-01-01'};
  localStorage.setItem('dsa.investment.theses.v1', JSON.stringify([note]));
  const history = vi.spyOn(stocksApi,'getHistory').mockResolvedValueOnce({
    stockCode:note.code, period:'daily', data:bars, expectedCloseDate:'2025-03-03',
  });
  try {
    render(<MemoryRouter><InvestmentPage /></MemoryRouter>);
    fireEvent.click(screen.getByText('旧行情样本'));
    await screen.findByText('日线尚未更新至 2025-03-03');
    expect(screen.queryByText('用已保存的记录留档')).not.toBeInTheDocument();
    expect(screen.getByText('重新查询个股日线')).toBeVisible();
    expect(screen.getByRole('img',{name:'收盘价走势'})).toBeVisible();
    expect(screen.queryByText('均线多头排列')).not.toBeInTheDocument();
    expect(screen.queryByText('留档 · 跑赢沪深300')).not.toBeInTheDocument();
  } finally {
    history.mockRestore();
    localStorage.clear();
  }
});

it('requires verified, same-day benchmark data and excludes stale or ambiguous quotes', async () => {
  const today = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Shanghai'}).format(new Date());
  const sample = (stockCode:string, stockName:string, offset = 0) => ({
    stockCode, stockName, period:'daily', expectedCloseDate:today, data:bars.map((bar,i) => ({
      ...bar, date:new Date(Date.parse(today) - (59-i+offset)*86400000).toISOString().slice(0,10),
    })),
  });
  const csi = sample('sh000300','沪深300');
  const history = vi.spyOn(stocksApi,'getHistory')
    .mockResolvedValueOnce(csi).mockResolvedValueOnce(sample('sz399006','创业板指'))
    .mockResolvedValueOnce(csi).mockResolvedValueOnce({...sample('sz399006','创业板指',1),
      expectedCloseDate:new Date(Date.parse(today)-86400000).toISOString().slice(0,10)})
    .mockResolvedValueOnce(sample('sh000300','错误名称')).mockResolvedValueOnce(sample('sz399006','创业板指',5));
  try {
    render(<MemoryRouter><InvestmentPage /></MemoryRouter>);
    const check = () => fireEvent.click(screen.getByText('检查市场环境'));
    expect(history).not.toHaveBeenCalled();
    check();
    await screen.findByText(/双指数均线均呈多头排列/);
    check();
    await screen.findByText(/指数日期不同/);
    check();
    await screen.findByText(/覆盖不足.*0\/2/);
    expect(screen.getByText(/日线尚未更新至/)).toBeInTheDocument();
  } finally {
    history.mockRestore();
  }
});

it('keeps timestamped benchmark decisions separate from editable notes', async () => {
  localStorage.clear();
  const note = {code:'600519',reason:'原始逻辑',invalidation:'盈利变化',due:'2026-01-01'};
  localStorage.setItem('dsa.investment.theses.v1', JSON.stringify([note]));
  const history = vi.spyOn(stocksApi,'getHistory').mockResolvedValueOnce({stockCode:note.code,period:'daily',expectedCloseDate:bars[59].date,data:bars});
  try {
    const first = render(<MemoryRouter><InvestmentPage /></MemoryRouter>);
    fireEvent.click(screen.getByText('原始逻辑'));
    fireEvent.click(await screen.findByText('留档 · 跑赢沪深300'));
    const [saved] = JSON.parse(localStorage.getItem('dsa.investment.decisions.v1')!);
    expect(saved).toMatchObject({...note, view:'above', benchmark:'sh000300',close:60,date:bars[59].date});
    expect(saved.recordedAt).toBeTruthy();
    first.unmount();
    localStorage.removeItem('dsa.investment.theses.v1');
    render(<MemoryRouter><InvestmentPage /></MemoryRouter>);
    fireEvent.click(screen.getByText(/600519 · 跑赢沪深300/));
    expect(screen.getByText('原理由 · 原始逻辑')).toBeVisible();
    vi.spyOn(window,'confirm').mockReturnValueOnce(true);
    fireEvent.click(screen.getByText('删除留档'));
    expect(localStorage.getItem('dsa.investment.decisions.v1')).toBe('[]');
    await screen.findByText(/暂无历史/);
  } finally {
    history.mockRestore();
    vi.restoreAllMocks();
    localStorage.clear();
  }
});

it('preserves unreadable journal data', async () => {
  localStorage.setItem('dsa.investment.decisions.v1','[{}]');
  render(<MemoryRouter><InvestmentPage /></MemoryRouter>);
  await screen.findByText(/暂无历史/);
  expect(screen.getByText(/留档读取异常/)).toBeVisible();
  expect(localStorage.getItem('dsa.investment.decisions.v1')).toBe('[{}]');
  localStorage.clear();
});

it('explains an up candle below the previous close and resets the exercise', () => {
  const history = {stockCode:'000001',period:'daily',data:[
    {date:'2025-01-02',open:10,high:10,low:10,close:10},
    {date:'2025-01-03',open:8,high:10,low:7,close:9},
  ]};
  const page = render(<CandleLesson history={history} />);
  expect(screen.getByText(/阳线 · 实体 1 · 上影 1 · 下影 1/)).toBeVisible();
  fireEvent.click(screen.getByText('看答案与算法'));
  expect(screen.getByText(/更低.*-10.00%/)).toBeVisible();
  fireEvent.click(screen.getByText('前一根'));
  expect(screen.queryByText(/区间的位置/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('后一根'));
  expect(screen.queryByText(/更低.*-10.00%/)).not.toBeInTheDocument();
  page.rerender(<CandleLesson history={{...history,ohlcSynthesized:true}} />);
  expect(screen.getByText(/暂停形态讲解/)).toBeVisible();
  page.rerender(<CandleLesson history={{...history,data:[{...history.data[1],high:7}]}} />);
  expect(screen.getByText(/暂停形态讲解/)).toBeVisible();
});

it('uses only bars through the selected date for volume and MA20 direction', () => {
  const data = bars.slice(0,22).map((b,i) => ({
    ...b,open:8,low:7,high:21,close:i===0 ? 20 : i===20 ? 10 : 8,
    volume:i===21 ? 100000 : i===20 ? 200 : 100,
  }));
  render(<CandleLesson history={{stockCode:'000001',period:'daily',data}} />);
  fireEvent.click(screen.getByText('前一根'));
  expect(screen.getByText(/200 ÷ 100 ≈ 2.00×/)).toBeVisible();
  fireEvent.click(screen.getByRole('button',{name:'上升'}));
  expect(screen.getByText(/再看移出的价格.*MA20 下降/)).toBeVisible();
  expect(screen.getByText(/MA20 ≈ 8.1.*收盘高于均线/)).toBeVisible();
  fireEvent.click(screen.getByRole('button',{name:'下降'}));
  expect(screen.getByText(/答对了.*-0.5/)).toBeVisible();
  fireEvent.click(screen.getByText('后一根'));
  expect(screen.queryByText(/答对了/)).not.toBeInTheDocument();
});

it('does not skip missing volume or present short histories as moving averages', () => {
  const data = bars.slice(0,20).map((b,i) => ({...b,volume:i===16 ? null : 10}));
  render(<CandleLesson history={{stockCode:'000001',period:'daily',data}} />);
  expect(screen.getByText(/缺少连续 6 根有效成交量/)).toBeVisible();
  expect(screen.getByText(/需要连续 21 根/)).toBeVisible();
});

it('withholds later closes and the live desk until the historical answer', async () => {
  const data = Array.from({length:120},(_,i) => ({
    date:new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10),
    open:10,high:10,low:10,close:10,
  }));
  data[79].close = 25;
  const history = vi.spyOn(stocksApi,'getHistory').mockResolvedValueOnce({
    stockCode:'000001',period:'daily',data:[...data].reverse(),
  });
  try {
    render(<MemoryRouter><InvestmentPage /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button',{name:'历史行情练习'}));
    expect(screen.queryByRole('heading',{name:'持仓概览'})).toBeNull();
    fireEvent.change(screen.getByLabelText('练习代码'),{target:{value:'000001'}});
    fireEvent.click(screen.getByText('开始练习'));
    await screen.findByText(/观察截至 2025-03-01/);
    expect(screen.queryByText(/2025-03-21/)).toBeNull();
    expect(screen.getByText(/收盘 10 · MA20 10.00 · MA60 10.00/)).toBeVisible();
    fireEvent.click(screen.getByRole('button',{name:'更高'}));
    expect(screen.getByText(/2025-03-21.*150.00%.*判断相符/)).toBeVisible();
    expect(screen.getByRole('button',{name:'更低'})).toBeDisabled();
    fireEvent.click(screen.getByText('返回研究页'));
    expect(screen.getByRole('heading',{name:'持仓概览'})).toBeVisible();
  } finally { history.mockRestore(); }
});

it('checks the initial ordering at distinct horizons without using later bars to date a change', () => {
  const exercise = (prices:number[]) => <PracticeTrend bars={prices.map((close,i) => ({
    date: new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10),open:close,high:close,low:close,close,
  }))}/>;
  const falling = Array.from({length:60},(_,i) => 100-i);
  const view = render(exercise([...falling,...Array(5).fill(40),...Array(15).fill(61)]));
  expect(screen.getByText(/2025-03-01 · 空头 · 收盘 < MA20 < MA60/)).toBeVisible();
  expect(screen.getByText(/第 5 根 · 符合假设 .*第 20 根 · 反例/)).toBeVisible();
  expect(screen.getByText(/首次变化 · 2025-03-07 · 空头 → 分化/)).toBeVisible();
  view.rerender(exercise([...falling,...Array(5).fill(41),...Array(15).fill(40)]));
  expect(screen.getByText(/第 5 根 · 持平，未验证方向 .*第 20 根 · 符合假设/)).toBeVisible();
  expect(screen.getByText(/后续 20 根均保持原排列/)).toBeVisible();
  view.rerender(exercise([...Array(60).fill(9.11),...Array(20).fill(9.12)]));
  expect(screen.getByText(/分化不代表预测持平/)).toBeVisible();
  expect(screen.queryByText(/符合假设|反例/)).toBeNull();
  expect(screen.getByText(/首次变化 · 2025-03-02 · 分化 → 多头/)).toBeVisible();
});

it('rejects a duplicate date in the hidden practice window', async () => {
  const history = vi.spyOn(stocksApi,'getHistory').mockResolvedValueOnce({
    stockCode:'000001',period:'daily',data:[...bars,...bars],
  });
  try {
    render(<MemoryRouter><InvestmentPage /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button',{name:'历史行情练习'}));
    fireEvent.change(screen.getByLabelText('练习代码'),{target:{value:'000001'}});
    fireEvent.click(screen.getByText('开始练习'));
    await screen.findByText(/需要至少 120 根/);
    expect(screen.queryByRole('button',{name:'更高'})).toBeNull();
  } finally { history.mockRestore(); }
});

it('saves practice separately and replays the original observation without new prices', async () => {
  localStorage.clear();
  const data = Array.from({length:180},(_,i) => ({
    date:new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10),
    open:10,high:12,low:10,close:i===79?12:10,
  }));
  const history = vi.spyOn(stocksApi,'getHistory').mockResolvedValueOnce({stockCode:'000001',period:'daily',data});
  try {
    const page = <MemoryRouter><InvestmentPage /></MemoryRouter>;
    const view = render(page);
    fireEvent.click(screen.getByRole('button',{name:'历史行情练习'}));
    fireEvent.change(screen.getByLabelText('练习代码'),{target:{value:'000001'}});
    fireEvent.click(screen.getByText('开始练习'));
    await screen.findByText(/观察截至 2025-03-01/);
    fireEvent.click(screen.getByRole('button',{name:'更低'}));
    expect(localStorage.getItem('dsa.investment.practice.v1')).toBeNull();
    fireEvent.click(screen.getByText('保存本题'));
    expect(localStorage.getItem('dsa.investment.decisions.v1')).toBeNull();
    view.unmount();
    render(page);
    fireEvent.click(screen.getByRole('button',{name:'历史行情练习'}));
    fireEvent.click(screen.getByText('只看错题'));
    fireEvent.click(screen.getByText('重练本题'));
    expect(screen.queryByText(/2025-03-21/)).toBeNull();
    expect(screen.queryByText('只看错题')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'更高'}));
    expect(screen.getByText('本题已收录')).toBeDisabled();
    expect(screen.getByText('练习本 · 1 · 错题 1')).toBeVisible();
    expect(history).toHaveBeenCalledTimes(1);
    vi.spyOn(window,'confirm').mockReturnValueOnce(true);
    fireEvent.click(screen.getByText('删除练习'));
    expect(localStorage.getItem('dsa.investment.practice.v1')).toBe('[]');
    await screen.findByText(/暂无历史/);
  } finally { vi.restoreAllMocks(); localStorage.clear(); }
});

it('counts saved answers by initial stock alignment on the same samples even while filtering misses', () => {
  const key = 'dsa.investment.practice.v1';
  const saved = (stockCode:string, end:number, slope:number, move:number, guess:number) => ({
    guess, history:{stockCode,period:'daily',data:Array.from({length:end+60},(_,i) => {
      // The earlier prefix and the later bars deliberately point the other way.
      let close = 100-i;
      if (i>=end-60) close = 100+slope*(i-end+1);
      if (i>=end) close = i===end+19 ? 100+move : 100-slope*(i-end+1);
      return {date:new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10),open:close,high:close,low:close,close};
    })},
  });
  const original = JSON.stringify([
    saved('000001',60,1,-1,0), saved('000001',120,1,1,1),
    saved('000002',120,-1,1,0), saved('000003',60,0,0,1),
  ]);
  localStorage.setItem(key,original);
  try {
    render(<PracticeBook end={60} busy={false} onRetry={vi.fn()}/>);
    const scores = (label:string) => within(screen.getByRole('row',{name:new RegExp(label)}))
      .getAllByRole('cell').map(cell => cell.textContent);
    expect(scores('全部')).toEqual(['2/4','2/4']);
    expect(scores('多头')).toEqual(['1/2','1/2']);
    expect(scores('空头')).toEqual(['0/1','1/1']);
    expect(scores('分化')).toEqual(['1/1','0/1']);
    fireEvent.click(screen.getByText('只看错题'));
    fireEvent.click(screen.getByRole('button',{name:'多头'}));
    expect(screen.getAllByText('重练本题')).toHaveLength(1);
    expect(screen.getByText('000001 · 2025-04-30 · 多头')).toBeVisible();
    expect(scores('全部')).toEqual(['2/4','2/4']);
    expect(scores('多头')).toEqual(['1/2','1/2']);
    fireEvent.click(screen.getByRole('button',{name:'分化'}));
    expect(screen.getByText('该组暂无错题。')).toBeVisible();
    fireEvent.click(screen.getByRole('button',{name:'全部'}));
    expect(screen.getAllByText('重练本题')).toHaveLength(2);
    expect(localStorage.getItem(key)).toBe(original);
  } finally { localStorage.removeItem(key); }
});

it.each(['malformed','duplicate'])('protects %s practice records without scoring or overwriting them', kind => {
  const record = {guess:0,history:{stockCode:'000001',period:'daily',data:Array.from({length:120},(_,i) => ({
    date:new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10),close:10,
  }))}};
  const original = kind==='malformed' ? '[{}]' : JSON.stringify([record,{...record,guess:1}]);
  localStorage.setItem('dsa.investment.practice.v1',original);
  render(<MemoryRouter><InvestmentPage /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button',{name:'历史行情练习'}));
  expect(screen.getByText(/练习本不可读/)).toBeVisible();
  expect(screen.queryByRole('table',{name:/第 20 根收盘方向/})).toBeNull();
  expect(localStorage.getItem('dsa.investment.practice.v1')).toBe(original);
  localStorage.clear();
});

it('loads notices on demand and distinguishes failure from an empty result', async () => {
  const api = vi.mocked(stocksApi.getNotices);
  const page = {code:'000001',asOf:'2026-01-01',more:false,partial:false,items:[]};
  api.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(page)
    .mockResolvedValueOnce({...page,items:[
      {date:page.asOf,title:'年度报告',keywords:[],url:'https://data.eastmoney.com/a'},
      {date:page.asOf,title:'解除质押公告',keywords:['质押'],url:'https://data.eastmoney.com/b'},
    ]});
  render(<NoticeReview code="000001" />);
  expect(api).not.toHaveBeenCalled();
  const query = () => fireEvent.click(screen.getByText('复核近期公告'));
  query();
  await screen.findByText(/公告查询失败/);
  query();
  await screen.findByText('来源未返回公告。');
  query();
  await screen.findByText(/年度报告/);
  fireEvent.click(screen.getByLabelText(/只看标题关键词/));
  expect(screen.queryByText(/年度报告/)).toBeNull();
  expect(screen.getByText(/解除质押公告/)).toBeVisible();
});
