import request from '@/utils/request';
import { FundApiType } from '@/utils/enums';

type Kind = 'stock' | 'index';
type Quote = Stock.ResponseItem & { hs: number; zf: number; cjl: number; cje: number; zss: number;
  zt?: number; dt?: number; wp?: number; np?: number; jj?: number; lb?: number; tradingDate?: string };
type Point = { datetime: string; last: number; current: number; average: number; volume: number };
type KItem = { date: string; kp: number; sp: number; zg: number; zd: number; cjl: string;
  cje: string; zf: string; zdf: string; zde: string; hsl: string };

function numeric(value: unknown): number | undefined {
  if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '') return;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export function tencentSymbol(secid: string) {
  const [market, code] = secid.split('.');
  if ((market === '0' || market === '1') && /^\d{6}$/.test(code)) return `${market === '1' ? 'sh' : 'sz'}${code}`;
  if (market === '116' && /^\d{5}$/.test(code)) return `hk${code}`;
  if (market === '100' && ['HSI', 'HSCEI', 'HSCCI'].includes(code)) return `hk${code}`;
  if (['105', '106', '107'].includes(market) && /^[A-Z][A-Z0-9-]{0,14}$/.test(code)) return `us${code}`;
}

export function thsSymbol(secid: string, kind: Kind = 'stock') {
  const [market, code] = secid.split('.');
  if (kind === 'index') {
    if (market === '0' && /^399\d{3}$/.test(code)) return `hs_${code}`;
    const indexes: Record<string, string> = { '1.000001': 'hs_1A0001', '1.000300': 'hs_1B0300' };
    return indexes[secid];
  }
  if ((market === '1' && /^[569]\d{5}$/.test(code)) || (market === '0' && /^[023]\d{5}$/.test(code))) return `hs_${code}`;
}

export function marketTime(value: unknown) {
  const text = String(value || '');
  const compact = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})\d{2}$/.exec(text);
  if (compact) return `${compact[2]}-${compact[3]} ${compact[4]}:${compact[5]}`;
  return /^\d{4}[-/]\d{2}[-/]\d{2} \d{2}:\d{2}/.test(text) ? text.slice(5, 16).replace('/', '-') : '';
}

function buildQuote(secid: string, data: Omit<Quote, 'secid' | 'code' | 'market' | 'trends'>): Quote | undefined {
  if (!data.name || !data.time || ![data.zx, data.zs].every((n) => Number.isFinite(n) && n > 0) ||
    ![data.jk, data.zg, data.zd, data.zdf, data.zdd].every(Number.isFinite)) return;
  return { ...data, secid, code: secid.split('.').slice(1).join('.'), market: Number(secid.split('.')[0]), trends: [] };
}

export function parseTencentQuote(text: string, secid: string): Quote | undefined {
  const symbol = tencentSymbol(secid);
  const row = [...text.matchAll(/v_([A-Za-z0-9_.-]+)="([^"]*)"/g)].find((match) => match[1] === symbol);
  if (!row) return;
  const f = row[2].split('~');
  if (![3, 4, 5, 6, 31, 32, 33, 34].every((i) => numeric(f[i]) != null)) return;
  const code = secid.split('.').slice(1).join('.');
  if (f[2]?.replace(/\.(OQ|N|A)$/, '') !== code) return;
  const aShare = symbol?.startsWith('sh') || symbol?.startsWith('sz');
  const cjl = numeric(f[6]) ?? 0;
  const cje = aShare ? numeric(f[35]?.split('/')[2]) ?? Number(f[37]) * 10000 : numeric(f[37]) ?? 0;
  if (!Number.isFinite(cje)) return;
  const zx = Number(f[3]);
  const zg = Number(f[33]);
  const zd = Number(f[34]);
  const zs = Number(f[4]);
  return buildQuote(secid, {
    name: f[1], zx, zs, jk: Number(f[5]), zg, zd, zdd: Number(f[31]), zdf: Number(f[32]),
    time: marketTime(f[30]), hs: numeric(f[38]) ?? 0, zf: (zg - zd) / zs * 100,
    cjl, cje, zss: cjl / 10000,
    ...(aShare ? { zt: numeric(f[47]), dt: numeric(f[48]), wp: Number(f[7]) / 10000,
      np: Number(f[8]) / 10000, jj: cjl > 0 ? cje / cjl / 100 : zx, lb: numeric(f[49]) } : {}),
  });
}

/** 只解析 JSONP 中的 JSON，不执行远端脚本。 */
export function parseThsJsonp(text: string): any {
  const match = /^\s*quotebridge_[\w]+\s*\((\{[\s\S]*\})\)\s*;?\s*$/.exec(text);
  return match ? JSON.parse(match[1]) : undefined;
}

export function parseThsQuote(text: string, secid: string, kind: Kind = 'stock'): Quote | undefined {
  const symbol = thsSymbol(secid, kind);
  const f = parseThsJsonp(text)?.items;
  if (!symbol || !f || f['5'] !== symbol.slice(3)) return;
  if (!['10', '6', '7', '8', '9', '264648', '199112', '13', '19'].every((key) => numeric(f[key]) != null)) return;
  const cjl = Number(f['13']) / 100;
  const cje = Number(f['19']);
  return buildQuote(secid, {
    name: f.name, zx: Number(f['10']), zs: Number(f['6']), jk: Number(f['7']), zg: Number(f['8']), zd: Number(f['9']),
    zdd: Number(f['264648']), zdf: Number(f['199112']), time: marketTime(f.updateTime || f.time),
    tradingDate: String(f.updateTime || f.time).slice(0, 10),
    hs: numeric(f['1968584']) ?? 0, zf: numeric(f['526792']) ?? 0, cjl, cje, zss: cjl / 10000,
    zt: numeric(f['69']), dt: numeric(f['70']), wp: Number(f['14']) / 1000000, np: Number(f['15']) / 1000000,
    jj: numeric(f['1378761']), lb: numeric(f['1771976']),
  });
}

async function tencentQuote(secid: string) {
  const symbol = tencentSymbol(secid);
  if (!symbol) return;
  const { body } = await request(`https://qt.gtimg.cn/q=${symbol}`, { responseType: 'arraybuffer' });
  return body ? parseTencentQuote(new TextDecoder('gb18030').decode(body), secid) : undefined;
}

async function thsQuote(secid: string, kind: Kind) {
  const symbol = thsSymbol(secid, kind);
  if (!symbol) return;
  const { body } = await request(`https://d.10jqka.com.cn/v6/realhead/${symbol}/last.js`, {
    headers: { Referer: 'https://stockpage.10jqka.com.cn/' }, responseType: 'text',
  });
  return body ? parseThsQuote(body, secid, kind) : undefined;
}

function dateWithTime(date: string, time: string) {
  if (!/^\d{8}$/.test(date) || !/^\d{4}$/.test(time)) return;
  return `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)} ${time.slice(0, 2)}:${time.slice(2)}`;
}

export function parseTencentMinutes(body: any, symbol: string, days = 1): Point[] {
  if (body?.code !== 0) return [];
  const raw = body.data?.[symbol]?.data;
  const records: { date: string; data: string[] }[] = Array.isArray(raw) ? raw.slice(0, days) : raw ? [raw] : [];
  const points: Point[] = [];
  for (const day of records) {
    let previousVolume = 0;
    for (const line of day.data || []) {
      const [time, price, volume, amount] = line.split(' ');
      const datetime = dateWithTime(day.date, time);
      const value = numeric(price);
      const cumulative = numeric(volume);
      if (!datetime || value == null || value <= 0 || cumulative == null || cumulative < previousVolume) continue;
      points.push({ datetime, last: value, current: value,
        average: cumulative > 0 && numeric(amount) != null ? Number(amount) / cumulative / 100 : value,
        volume: cumulative - previousVolume });
      previousVolume = cumulative;
    }
  }
  return points.sort((a, b) => a.datetime.localeCompare(b.datetime));
}

export function parseThsMinutes(text: string, symbol: string): Point[] {
  const day = parseThsJsonp(text)?.[symbol];
  if (typeof day?.data !== 'string') return [];
  return day.data.split(';').flatMap((line: string) => {
    const [time, price, , average, volume] = line.split(',');
    const datetime = dateWithTime(day.date, time);
    const value = numeric(price);
    if (!datetime || value == null || value <= 0 || numeric(average) == null || numeric(volume) == null) return [];
    return [{ datetime, last: value, current: value, average: Number(average), volume: Number(volume) / 100 }];
  });
}

async function tencentMinutes(secid: string, days = 1) {
  const symbol = tencentSymbol(secid);
  if (!symbol) return [];
  const { body } = await request<any>(`https://web.ifzq.gtimg.cn/appstock/app/${days > 1 ? 'day' : 'minute'}/query`, {
    searchParams: { code: symbol }, responseType: 'json',
  });
  return parseTencentMinutes(body, symbol, days);
}

async function thsMinutes(secid: string, kind: Kind) {
  const symbol = thsSymbol(secid, kind);
  if (!symbol) return [];
  const { body } = await request(`https://d.10jqka.com.cn/v6/time/${symbol}/last.js`, {
    headers: { Referer: 'https://stockpage.10jqka.com.cn/' }, responseType: 'text',
  });
  return body ? parseThsMinutes(body, symbol) : [];
}

async function stock(quote: Promise<Quote | undefined>, minutes: Promise<Point[]>) {
  const [q, points] = await Promise.all([quote, minutes]);
  return q ? { ...q, trends: points } : undefined;
}

async function index(quote: Promise<Quote | undefined>, minutes: Promise<Point[]>) {
  const q = await stock(quote, minutes);
  return q ? { name: q.name, zindexCode: q.code, type: q.market, code: q.secid, zsz: q.zx, zs: q.zs,
    jk: q.jk, zg: q.zg, zd: q.zd, zdd: q.zdd, zdf: q.zdf, hs: q.hs, zf: q.zf, time: q.time,
    trends: q.trends.map((point) => ({ time: point.datetime, price: point.last, cjl: (point as Point).volume })) } : undefined;
}

export function parseTencentKlines(body: any, symbol: string, period: string): KItem[] {
  const rows = body?.code === 0 ? body.data?.[symbol]?.[period] : undefined;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row, i) => {
    if (!Array.isArray(row) || !/^\d{4}-\d{2}-\d{2}/.test(row[0]) ||
      !row.slice(1, 5).every((n: unknown) => (numeric(n) ?? 0) > 0)) return [];
    const [date, open, close, high, low, volume] = row;
    const previous = numeric(rows[i - 1]?.[2]);
    return [{ date, kp: Number(open), sp: Number(close), zg: Number(high), zd: Number(low), cjl: String(volume),
      cje: '', zf: previous ? ((Number(high) - Number(low)) / previous * 100).toFixed(2) : '',
      zdf: previous ? ((Number(close) / previous - 1) * 100).toFixed(2) : '',
      zde: previous ? (Number(close) - previous).toFixed(2) : '', hsl: '' }];
  });
}

async function tencentK(secid: string, klt: number, count: number) {
  const symbol = tencentSymbol(secid);
  const period = ({ 101: 'day', 102: 'week', 103: 'month' } as Record<number, string>)[klt];
  if (!symbol || !period) return [];
  const { body } = await request<any>('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get', {
    // 与东方财富 fqt=0 保持一致，不能用前复权 qfq 数据替代。
    searchParams: { param: `${symbol},${period},,,${count},` }, responseType: 'json',
  });
  return parseTencentKlines(body, symbol, period).slice(-count);
}

export function parseThsKlines(text: string): KItem[] {
  const data = parseThsJsonp(text)?.data;
  if (typeof data !== 'string') return [];
  return data.split(';').flatMap((line: string) => {
    const [date, open, high, low, close, volume, amount, turnover] = line.split(',');
    if (!/^\d{8}$/.test(date) || ![open, close, high, low].every((v) => (numeric(v) ?? 0) > 0) || numeric(volume) == null) return [];
    return [{ date: `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`, kp: Number(open), sp: Number(close),
      zg: Number(high), zd: Number(low), cjl: String(Number(volume) / 100), cje: amount || '',
      hsl: turnover || '', zf: '', zdf: '', zde: '' }];
  });
}

export function mergeThsDailyQuote(rows: KItem[], quote: Quote | undefined): KItem[] {
  if (!rows.length || !quote?.tradingDate || !/^\d{4}-\d{2}-\d{2}$/.test(quote.tradingDate)) return [];
  if (![quote.jk, quote.zx, quote.zg, quote.zd].every((n) => n > 0 && Number.isFinite(n))) return [];
  if (quote.tradingDate < rows.at(-1)!.date) return [];
  // last1200 的最后一根可能为盘中快照，用相同未复权口径的实时报价补齐当天。
  const result = rows.filter((row) => row.date !== quote.tradingDate);
  result.push({ date: quote.tradingDate, kp: quote.jk, sp: quote.zx, zg: quote.zg, zd: quote.zd,
    cjl: String(quote.cjl), cje: String(quote.cje), hsl: String(quote.hs), zf: '', zdf: '', zde: '' });
  return result.map((row, i) => {
    const previous = i ? result[i - 1].sp : undefined;
    return { ...row, zf: previous ? ((row.zg - row.zd) / previous * 100).toFixed(2) : '',
      zdf: previous ? ((row.sp / previous - 1) * 100).toFixed(2) : '',
      zde: previous ? (row.sp - previous).toFixed(2) : '' };
  });
}

async function thsK(secid: string, count: number, kind: Kind) {
  const symbol = thsSymbol(secid, kind);
  if (!symbol) return [];
  const [{ body }, quote] = await Promise.all([
    request(`https://d.10jqka.com.cn/v6/line/${symbol}/00/last1200.js`, {
      headers: { Referer: 'https://stockpage.10jqka.com.cn/' }, responseType: 'text',
    }), thsQuote(secid, kind),
  ]);
  return body ? mergeThsDailyQuote(parseThsKlines(body), quote).slice(-count) : [];
}

const aShare = (secid: string) => /^(0|1)\.\d{6}$/.test(secid);
function indexHistory(years: number, klt: number) {
  // 原指数接口从“当前年份 - years”的 1 月 1 日开始，保留同样的时间范围。
  const begin = new Date(new Date().getFullYear() - years, 0, 1);
  const days = Math.max(0, (Date.now() - begin.getTime()) / 86400000);
  const count = Math.ceil(klt === 101 ? days * 5 / 7 + 20 : klt === 102 ? days / 7 + 2 : days / 28 + 2);
  return { count, begin: `${begin.getFullYear()}-01-01` };
}
const quoteValid = (q: any, secid: string) => q?.code === secid.split('.').slice(1).join('.') &&
  Number.isFinite(q.zx) && q.zx > 0 && Number.isFinite(q.zs) && q.zs > 0;
const indexValid = (q: any, secid: string) => q?.code === secid && Number.isFinite(q.zsz) && q.zsz > 0;
const trendValid = (r: any) => Array.isArray(r?.trends) && r.trends.length > 0;

export const stockCapabilities = {
  FromEastmoney: { providers: {
    1: { supports: (s: string) => !!tencentSymbol(s), load: (s: string) => stock(tencentQuote(s), aShare(s) ? tencentMinutes(s) : Promise.resolve([])) },
    3: { supports: (s: string) => !!thsSymbol(s), load: (s: string) => stock(thsQuote(s, 'stock'), thsMinutes(s, 'stock')) },
  }, valid: quoteValid },
  GetDetailFromEastmoney: { providers: {
    1: { supports: aShare, load: tencentQuote },
    3: { supports: (s: string) => !!thsSymbol(s), load: (s: string) => thsQuote(s, 'stock') },
  }, valid: quoteValid },
  GetTrendFromEastmoney: { providers: {
    1: { supports: aShare, load: async (s: string) => ({ trends: await tencentMinutes(s) }) },
    3: { supports: (s: string) => !!thsSymbol(s), load: async (s: string) => ({ trends: await thsMinutes(s, 'stock') }) },
  }, valid: trendValid,
    fallbacks: { [FundApiType.ThsOpenApi]: [FundApiType.Tencent, FundApiType.Fund10jqka] }, reuseMs: 5000 },
  GetKFromEastmoney: { providers: {
    1: { supports: (s: string, k: number, n = 10000) => aShare(s) && [101, 102, 103].includes(k) && n > 0 && n <= 640,
      load: (s: string, k: number, n = 10000) => tencentK(s, k, n) },
    3: { supports: (s: string, k: number, n = 10000) => !!thsSymbol(s) && k === 101 && n > 0 && n <= 1200,
      load: (s: string, _k: number, n = 10000) => thsK(s, n, 'stock') },
  } },
};

export const indexCapabilities = {
  FromEastmoney: { providers: {
    1: { supports: aShare, load: (s: string) => index(tencentQuote(s), tencentMinutes(s)) },
    3: { supports: (s: string) => !!thsSymbol(s, 'index'), load: (s: string) => index(thsQuote(s, 'index'), thsMinutes(s, 'index')) },
  }, valid: indexValid },
  GetTrendFromEastmoney: { providers: {
    1: { supports: (s: string, days: number) => aShare(s) && days >= 1 && days <= 5,
      load: async (s: string, days: number) => (await tencentMinutes(s, days)).map((p) => ({ time: p.datetime, price: p.last, cjl: p.volume })) },
    3: { supports: (s: string, days: number) => !!thsSymbol(s, 'index') && days === 1,
      load: async (s: string) => (await thsMinutes(s, 'index')).map((p) => ({ time: p.datetime, price: p.last, cjl: p.volume })) },
  }, fallbacks: { [FundApiType.ThsOpenApi]: [FundApiType.Tencent, FundApiType.Fund10jqka] }, reuseMs: 5000 },
  GetKFromEastmoney: { providers: {
    1: { supports: (s: string, years: number, k: number) => aShare(s) && [101, 102, 103].includes(k) &&
        years > 0 && indexHistory(years, k).count <= 640,
      load: async (s: string, years: number, k: number) => {
        const range = indexHistory(years, k);
        return (await tencentK(s, k, range.count)).filter((row) => row.date >= range.begin);
      } },
    3: { supports: (s: string, years: number, k: number) => !!thsSymbol(s, 'index') && k === 101 && years > 0 && indexHistory(years, k).count <= 1200,
      load: async (s: string, years: number) => {
        const range = indexHistory(years, 101);
        return (await thsK(s, range.count, 'index')).filter((row) => row.date >= range.begin);
      } },
  } },
};
