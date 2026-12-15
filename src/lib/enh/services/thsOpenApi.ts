import request from '@/utils/request';
import { getThsOpenApiKey } from '@/utils/dataSourcePreference';

/**
 * 同花顺开放平台（https://fuyao.aicubes.cn）行情服务，需用户自备 API Key。
 * 公开接口只覆盖沪深 A 股、交易所指数的行情快照与日 K；分时、基金盘中估值不在公开范围内，仍由东方财富提供。
 */
const BASE_URL = 'https://fuyao.aicubes.cn';
const DAY = 86_400_000;
const SHANGHAI_OFFSET = 8 * 3_600_000;
const SNAPSHOT_BATCH = 50;
const BATCH_WAIT = 30;
const MAX_WINDOW_DAYS = 3650; // 单只历史 K 线窗口不得超过 10 年

type Kind = 'stock' | 'index';
type Envelope<T> = { code?: number; message?: string; data?: T | null };
type SnapshotItem = Record<
  'last_price' | 'price_change' | 'price_change_ratio_pct' | 'open_price' | 'high_price' | 'low_price' | 'prev_price' | 'volume' | 'turnover',
  number | null
> & { thscode: string };
type Snapshot = { item?: SnapshotItem; timestamp?: number | null };
type Bar = { date_ms: number; open_price: number; high_price: number; low_price: number; close_price: number; volume: number; turnover: number | null };
type KItem = { date: string; kp: number; sp: number; zg: number; zd: number; cjl: string; cje: string; zf: string; zdf: string; zde: string; hsl: string };
type Provider = { supports: (...args: any[]) => boolean; load: (...args: any[]) => any };
export type OpenQuote = {
  secid: string; code: string; market: number; name: string; time: string; tradingDate: string;
  zx: number; zs: number; jk: number; zg: number; zd: number; zdd: number; zdf: number;
  hs: number; zf: number; cjl: number; cje: number; zss: number; jj?: number; trends: any[];
};

function numeric(value: unknown): number | undefined {
  if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '') return;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

/** 东方财富 secid 转开放平台 thscode；ETF、北交所等无法确定后缀的代码不猜测，交给其他数据源。 */
export function openSymbol(secid: string, kind: Kind = 'stock') {
  const [market, code] = secid.split('.');
  if (kind === 'index') {
    if (market === '1' && /^000\d{3}$/.test(code)) return `${code}.SH`;
    if (market === '0' && /^399\d{3}$/.test(code)) return `${code}.SZ`;
    return;
  }
  if (market === '1' && /^(60|68)\d{4}$/.test(code)) return `${code}.SH`;
  if (market === '0' && /^(00|30)\d{4}$/.test(code)) return `${code}.SZ`;
}

export function shanghaiDate(ms: number) {
  const iso = new Date(ms + SHANGHAI_OFFSET).toISOString();
  return { date: iso.slice(0, 10), time: `${iso.slice(5, 10)} ${iso.slice(11, 16)}` };
}

// 限流、鉴权失败或服务异常后暂停一段时间，避免定时刷新持续请求；更换 Key 后立即恢复。
let pause = { key: '', until: 0 };

function currentKey() {
  return (getThsOpenApiKey() || '').trim();
}

export function openApiAvailable() {
  const key = currentKey();
  return !!key && !(pause.key === key && Date.now() < pause.until);
}

async function call<T>(path: string, searchParams: Record<string, string | number>): Promise<T | undefined> {
  const key = currentKey();
  if (!openApiAvailable()) return;
  let body: Envelope<T> | undefined;
  try {
    ({ body } = await request<any>(`${BASE_URL}${path}`, { headers: { 'X-api-key': key }, searchParams, responseType: 'json' }));
  } catch {}
  if (body?.code === 0) return body.data ?? undefined;
  const code = body?.code;
  // HTTP 失败（含 429）时请求层返回空响应；4001 限流、5xxx 服务异常短暂停用，2xxx Key 无效或无权限停用更久。
  if (code == null || code === 4001 || code >= 5000) pause = { key, until: Date.now() + 30_000 };
  else if (code >= 2000 && code < 3000) pause = { key, until: Date.now() + 10 * 60_000 };
  return;
}

const names = new Map<string, Promise<string | undefined>>();

function lookupName(thscode: string, kind: Kind) {
  let pending = names.get(thscode);
  if (!pending) {
    // 快照不返回中文名，名称单独检索并缓存；查询失败不缓存，下次重试。
    pending = call<{ item?: { thscode?: string; name?: string }[] }>('/api/meta/tickers/search', {
      q: thscode, asset_type: kind === 'index' ? 'a-share-index' : 'a-share', limit: 5,
    }).then((data) => {
      const items = data?.item;
      const name = (Array.isArray(items) ? items : []).find((item) => item?.thscode?.toUpperCase() === thscode)?.name;
      if (!name) names.delete(thscode);
      return name;
    });
    names.set(thscode, pending);
  }
  return pending;
}

function snapshotBatcher(path: string) {
  let queue = new Map<string, ((snapshot: Snapshot) => void)[]>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function flush() {
    const current = queue;
    queue = new Map();
    timer = undefined;
    const codes = [...current.keys()];
    for (let i = 0; i < codes.length; i += SNAPSHOT_BATCH) {
      const chunk = codes.slice(i, i + SNAPSHOT_BATCH);
      const data = await call<{ timestamp?: number | null; item?: SnapshotItem[] }>(path, { thscodes: chunk.join(',') });
      const items = data?.item;
      const found = new Map((Array.isArray(items) ? items : []).map((item) => [String(item?.thscode).toUpperCase(), item] as const));
      chunk.forEach((code) => current.get(code)?.forEach((resolve) => resolve({ item: found.get(code), timestamp: data?.timestamp })));
    }
  }
  // 同一轮刷新内的单只请求合并为一次批量快照，减少调用次数。
  return (thscode: string) => new Promise<Snapshot>((resolve) => {
    queue.set(thscode, [...(queue.get(thscode) || []), resolve]);
    if (!timer) timer = setTimeout(flush, BATCH_WAIT);
  });
}

const snapshots: Record<Kind, (thscode: string) => Promise<Snapshot>> = {
  stock: snapshotBatcher('/api/a-share/prices/snapshot'),
  index: snapshotBatcher('/api/a-share-index/prices/snapshot'),
};

export function parseOpenQuote(secid: string, kind: Kind, name: string | undefined, snapshot: Snapshot): OpenQuote | undefined {
  const thscode = openSymbol(secid, kind);
  const f = snapshot.item;
  if (!thscode || !name || !f || String(f.thscode).toUpperCase() !== thscode || !snapshot.timestamp) return;
  const values = [f.last_price, f.prev_price, f.open_price, f.high_price, f.low_price, f.price_change, f.price_change_ratio_pct].map(numeric);
  if (values.some((n) => n == null)) return;
  const [zx, zs, jk, zg, zd, zdd, zdf] = values as number[];
  if (zx <= 0 || zs <= 0) return;
  const volume = numeric(f.volume) ?? 0;
  const cje = numeric(f.turnover) ?? 0;
  const cjl = volume / 100; // 开放平台成交量单位为股，统一换算成手
  const [market, code] = secid.split('.');
  const { date, time } = shanghaiDate(snapshot.timestamp);
  return {
    secid, code, market: Number(market), name, time, tradingDate: date,
    zx, zs, jk, zg, zd, zdd, zdf, hs: 0, zf: ((zg - zd) / zs) * 100, cjl, cje, zss: cjl / 10000,
    jj: kind === 'stock' && volume > 0 ? cje / volume : undefined, trends: [],
  };
}

export async function openQuote(secid: string, kind: Kind) {
  const thscode = openSymbol(secid, kind);
  if (!thscode || !openApiAvailable()) return;
  const [name, snapshot] = await Promise.all([lookupName(thscode, kind), snapshots[kind](thscode)]);
  return parseOpenQuote(secid, kind, name, snapshot);
}

export function parseOpenBars(items: unknown): KItem[] {
  if (!Array.isArray(items)) return [];
  return items
    .flatMap((bar: Bar) => {
      const prices = [bar?.open_price, bar?.close_price, bar?.high_price, bar?.low_price].map(numeric);
      const dateMs = numeric(bar?.date_ms);
      const volume = numeric(bar?.volume);
      if (dateMs == null || volume == null || prices.some((n) => n == null || n <= 0)) return [];
      const [kp, sp, zg, zd] = prices as number[];
      const turnover = numeric(bar.turnover);
      return [{ date: shanghaiDate(dateMs).date, kp, sp, zg, zd, cjl: String(volume / 100),
        cje: turnover == null ? '' : String(turnover), hsl: '', zf: '', zdf: '', zde: '' }];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** 历史接口可能尚未包含当天，用同为未复权口径的快照补齐或更新最后一根。 */
export function mergeOpenDailyQuote(rows: KItem[], quote: OpenQuote | undefined): KItem[] {
  const last = rows.at(-1);
  if (!last || !quote || quote.tradingDate < last.date || ![quote.jk, quote.zg, quote.zd].every((n) => n > 0)) return rows;
  return [...rows.filter((row) => row.date !== quote.tradingDate), { date: quote.tradingDate, kp: quote.jk, sp: quote.zx,
    zg: quote.zg, zd: quote.zd, cjl: String(quote.cjl), cje: String(quote.cje), hsl: '', zf: '', zdf: '', zde: '' }];
}

function withChanges(rows: KItem[]) {
  return rows.map((row, i) => {
    const previous = i ? rows[i - 1].sp : undefined;
    return { ...row, zf: previous ? (((row.zg - row.zd) / previous) * 100).toFixed(2) : '',
      zdf: previous ? ((row.sp / previous - 1) * 100).toFixed(2) : '',
      zde: previous ? (row.sp - previous).toFixed(2) : '' };
  });
}

// 交易日换算为自然日，并为节假日留出余量。
const stockWindowDays = (count: number) => Math.ceil(count * 1.5) + 30;

export function supportsStockK(secid: string, klt: number, count = 10000) {
  // 单只历史接口目前只有日线，周线、月线交给其他数据源。
  return openApiAvailable() && !!openSymbol(secid) && klt === 101 && count > 0 && stockWindowDays(count) <= MAX_WINDOW_DAYS;
}

export async function openStockDailyK(secid: string, count = 10000) {
  const thscode = openSymbol(secid);
  if (!thscode) return [];
  const end = Date.now();
  const [data, quote] = await Promise.all([
    // 与东方财富 fqt=0 保持一致，使用未复权数据。
    call<{ item?: Bar[] }>('/api/a-share/prices/historical', {
      thscode, interval: '1d', start: end - stockWindowDays(count) * DAY, end, adjust: 'none',
    }),
    openQuote(secid, 'stock'),
  ]);
  return withChanges(mergeOpenDailyQuote(parseOpenBars(data?.item), quote)).slice(-count);
}

function indexRange(years: number) {
  const today = shanghaiDate(Date.now()).date;
  const year = Number(today.slice(0, 4));
  // 与原指数接口一致，从（当前年份 - years）的 1 月 1 日开始。
  const begin = `${year - years}-01-01`;
  return {
    begin,
    start: Date.parse(`${begin}T00:00:00+08:00`),
    // 开放平台只提供查询日（上海时区）向前滚动 5 年内的指数日 K。
    lowerBound: Date.parse(`${year - 5}${today.slice(4)}T00:00:00+08:00`),
  };
}

export function supportsIndexK(secid: string, years: number, klt: number) {
  if (!openApiAvailable() || !openSymbol(secid, 'index') || klt !== 101 || !(years > 0)) return false;
  const range = indexRange(years);
  return range.start >= range.lowerBound;
}

export async function openIndexDailyK(secid: string, years: number) {
  const thscode = openSymbol(secid, 'index');
  if (!thscode) return [];
  const range = indexRange(years);
  const [data, quote] = await Promise.all([
    call<{ item?: Bar[] }>('/api/a-share-index/prices/historical', { thscode, interval: '1d', start: range.start, end: Date.now() }),
    openQuote(secid, 'index'),
  ]);
  return withChanges(mergeOpenDailyQuote(parseOpenBars(data?.item), quote)).filter((row) => row.date >= range.begin);
}

type EastmoneyTrends = {
  stockTrend: (secid: string) => Promise<{ trends?: any[] } | undefined>;
  indexTrend: (secid: string, days: number) => Promise<any[] | undefined>;
};

/** 开放平台没有分时数据，行情中的走势图继续使用东方财富。 */
export function createThsOpenCapabilities(eastmoney: EastmoneyTrends) {
  const stockSupported = (secid: string) => openApiAvailable() && !!openSymbol(secid);
  const indexSupported = (secid: string) => openApiAvailable() && !!openSymbol(secid, 'index');
  return {
    stock: {
      FromEastmoney: {
        supports: stockSupported,
        load: async (secid: string) => {
          const [quote, trend] = await Promise.all([openQuote(secid, 'stock'), eastmoney.stockTrend(secid).catch(() => undefined)]);
          return quote ? { ...quote, trends: trend?.trends || [] } : undefined;
        },
      },
      GetDetailFromEastmoney: { supports: stockSupported, load: (secid: string) => openQuote(secid, 'stock') },
      GetKFromEastmoney: { supports: supportsStockK, load: (secid: string, _klt: number, count = 10000) => openStockDailyK(secid, count) },
    } as Record<string, Provider>,
    index: {
      FromEastmoney: {
        supports: indexSupported,
        load: async (secid: string) => {
          const [q, trends] = await Promise.all([openQuote(secid, 'index'), eastmoney.indexTrend(secid, 1).catch(() => [])]);
          return q ? { name: q.name, zindexCode: q.code, type: q.market, code: q.secid, zsz: q.zx, zs: q.zs, jk: q.jk,
            zg: q.zg, zd: q.zd, zdd: q.zdd, zdf: q.zdf, hs: q.hs, zf: q.zf, time: q.time, trends: trends || [] } : undefined;
        },
      },
      GetKFromEastmoney: { supports: supportsIndexK, load: (secid: string, years: number) => openIndexDailyK(secid, years) },
    } as Record<string, Provider>,
  };
}

/** 把某个数据源的能力并入已有能力表，保留其他服务和校验函数。 */
export function withProvider<C extends object>(capabilities: C, source: number, providers: Record<string, Provider>): C {
  const merged: Record<string, any> = { ...capabilities };
  Object.entries(providers).forEach(([operation, provider]) => {
    const current = merged[operation] || {};
    merged[operation] = { ...current, providers: { ...current.providers, [source]: provider } };
  });
  return merged as C;
}
