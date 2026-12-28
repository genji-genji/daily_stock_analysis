import apiClient from './index';
import { toCamelCase } from './utils';
import { resolveActiveUiLanguage } from '../utils/format';
import { prepareBenchmark } from '../utils/decisionReview';
import type { Series } from '../utils/portfolioScenarios';

export type ExtractItem = {
  code?: string | null;
  name?: string | null;
  confidence: string;
};

export type ExtractFromImageResponse = {
  codes: string[];
  items?: ExtractItem[];
  rawText?: string;
};

export type StockKLineItem = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number | null;
  amount?: number | null;
  changePercent?: number | null;
};

export type StockHistoryResponse = {
  stockCode: string;
  stockName?: string | null;
  period: string;
  data: StockKLineItem[];
  expectedCloseDate?: string | null;
  nextCloseDate?: string | null;
  dataSource?: string | null;
  priceAdjustment?: 'forward' | 'backward' | 'unadjusted' | 'unknown' | null;
  ohlcSynthesized?: boolean | null;
};

export type InvestmentEvidence = {
  code: string;
  asOf: string;
  source: string;
  missing: string[];
  valuation: {
    date: string; expectedDate?: string | null;
    pe: number | null; percentile: number | null; observations: number;
    pb?: number | null; pbPercentile?: number | null; pbObservations?: number;
  } | null;
  reports: Array<{ reportDate: string; announceDate: string; roe: number | null;
    netProfit: number | null; cashRatio: number | null }>;
};

export type NoticePage = {
  code:string; asOf:string; partial:boolean; more:boolean;
  items:Array<{date:string; title:string; keywords:string[]; url:string}>;
};

export const stocksApi = {
  async getDecisionBenchmark() {
    const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
    const {data} = await apiClient.get<Series>('/api/v1/stocks/000300/scenario-prices', {params:{kind:'index'}});
    return prepareBenchmark(data,today);
  },

  async getNotices(code:string): Promise<NoticePage> {
    const response = await apiClient.get<Record<string,unknown>>(
      '/api/v1/stocks/' + encodeURIComponent(code) + '/investment-notices', {timeout:18000},
    );
    return toCamelCase<NoticePage>(response.data);
  },

  async getEvidence(code: string): Promise<InvestmentEvidence> {
    const response = await apiClient.get<Record<string, unknown>>(
      '/api/v1/stocks/' + encodeURIComponent(code) + '/investment-evidence', { timeout: 45000 },
    );
    return toCamelCase<InvestmentEvidence>(response.data);
  },

  async extractFromImage(file: File): Promise<ExtractFromImageResponse> {
    const formData = new FormData();
    formData.append('file', file);

    const headers: { [key: string]: string | undefined } = { 'Content-Type': undefined };
    const response = await apiClient.post(
      '/api/v1/stocks/extract-from-image',
      formData,
      {
        headers,
        timeout: 60000, // Vision API can be slow; 60s
      },
    );

    const data = response.data as { codes?: string[]; items?: ExtractItem[]; raw_text?: string };
    return {
      codes: data.codes ?? [],
      items: data.items,
      rawText: data.raw_text,
    };
  },

  async parseImport(file?: File, text?: string): Promise<ExtractFromImageResponse> {
    if (file) {
      const formData = new FormData();
      formData.append('file', file);
      const headers: { [key: string]: string | undefined } = { 'Content-Type': undefined };
      const response = await apiClient.post('/api/v1/stocks/parse-import', formData, { headers });
      const data = response.data as { codes?: string[]; items?: ExtractItem[] };
      return { codes: data.codes ?? [], items: data.items };
    }
    if (text) {
      const response = await apiClient.post('/api/v1/stocks/parse-import', { text });
      const data = response.data as { codes?: string[]; items?: ExtractItem[] };
      return { codes: data.codes ?? [], items: data.items };
    }
    throw new Error(
      resolveActiveUiLanguage() === 'en'
        ? 'Please provide a file or paste text'
        : '请提供文件或粘贴文本',
    );
  },

  async getHistory(
    stockCode: string,
    days = 60,
    period: 'daily' | 'weekly' | 'monthly' = 'daily',
  ): Promise<StockHistoryResponse> {
    const response = await apiClient.get<Record<string, unknown>>(
      `/api/v1/stocks/${encodeURIComponent(stockCode)}/history`,
      { params: { period, days } },
    );
    return toCamelCase<StockHistoryResponse>(response.data);
  },
};
