import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import InvestmentPage from '../InvestmentPage';
import { trendOf } from '../../utils/investment';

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
  screen: async () => ({candidateCount:1, candidates:[{code:'000001',name:'样本',reason:'测试'}]}),
}}));
vi.mock('../../api/stocks', () => ({stocksApi:{getHistory: async () => ({data: bars})}}));

it('rejects short, duplicate and invalid series and sorts daily data', () => {
  expect(trendOf(bars.slice(1))).toBeNull();
  expect(trendOf([...bars.slice(1),bars[1]])).toBeNull();
  expect(trendOf([...bars.slice(1),{...bars[0],close:NaN}])).toBeNull();
  expect(trendOf([...bars].reverse())).toMatchObject({ma20:50.5,ma60:30.5,state:'rising'});
});

it('keeps candidate research usable if risk data fails', async () => {
  localStorage.clear();
  render(<MemoryRouter><InvestmentPage /></MemoryRouter>);
  expect(await screen.findByText(/读取失败/)).toBeInTheDocument();
  await screen.findByText(/暂无历史/);
  fireEvent.click(screen.getByText('运行筛选'));
  fireEvent.click(await screen.findByText(/样本 · 000001/));
  await screen.findByText('均线多头排列');
  fireEvent.click(screen.getByText('加入自选'));
  expect(localStorage.getItem('dsa.investment.watch.v1')).toContain('000001');
  fireEvent.click(screen.getByText('移出自选'));
  expect(localStorage.getItem('dsa.investment.watch.v1')).toBe('[]');
});
