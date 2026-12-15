import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
function load(path, mocks) {
  const module = { exports: {} };
  const { outputText } = ts.transpileModule(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  new Function('require', 'module', 'exports', outputText)(
    (id) => Object.hasOwn(mocks, id) ? mocks[id] : require(id), module, module.exports
  );
  return module.exports;
}

const KEY = 'test-key';
const at = (text) => Date.parse(`${text}+08:00`);
const ok = (data) => ({ body: { code: 0, message: 'success', request_id: 'test', data } });
const names = { '600519.SH': '贵州茅台', '000001.SZ': '平安银行', '000001.SH': '上证指数' };
const trends = { stockTrend: async () => ({ trends: [] }), indexTrend: async () => [{ time: '2026-12-14 09:30', price: 3388, cjl: 1 }] };

function snapshotItem(thscode) {
  return { thscode, ticker: thscode.slice(0, 6), last_price: 1277.8, price_change: 21.8, price_change_ratio_pct: 1.735669,
    open_price: 1252.08, high_price: 1282, low_price: 1250.21, prev_price: 1256, volume: 3098875, turnover: 3937375200 };
}

function market(path, params) {
  if (path === '/api/meta/tickers/search') return ok({ item: [{ thscode: params.q, name: names[params.q] }] });
  if (path.endsWith('/prices/snapshot')) {
    return ok({ timestamp: at('2026-12-14T15:00:00'), item: params.thscodes.split(',').map((code) => snapshotItem(code)) });
  }
  return {};
}

function openApi(handler = market, key = KEY) {
  const calls = [];
  const state = { key };
  const api = load('src/lib/enh/services/thsOpenApi.ts', {
    '@/utils/request': async (url, options = {}) => {
      const { pathname } = new URL(url);
      calls.push({ path: pathname, ...options });
      return handler(pathname, options.searchParams || {});
    },
    '@/utils/dataSourcePreference': { getThsOpenApiKey: () => state.key },
  });
  return { api, calls, state };
}

test('开放平台代码映射只接受可确定交易所的沪深个股和交易所指数', () => {
  const { api } = openApi();
  assert.equal(api.openSymbol('1.600519'), '600519.SH');
  assert.equal(api.openSymbol('1.688981'), '688981.SH');
  assert.equal(api.openSymbol('0.000001'), '000001.SZ');
  assert.equal(api.openSymbol('0.300750'), '300750.SZ');
  assert.equal(api.openSymbol('1.510300'), undefined); // ETF 不走 A 股快照
  assert.equal(api.openSymbol('0.830799'), undefined); // 北交所不猜后缀
  assert.equal(api.openSymbol('116.00700'), undefined);
  assert.equal(api.openSymbol('1.000001'), undefined); // 上证指数不能当成个股
  assert.equal(api.openSymbol('1.000001', 'index'), '000001.SH');
  assert.equal(api.openSymbol('0.399001', 'index'), '399001.SZ');
  assert.equal(api.openSymbol('2.932000', 'index'), undefined);
});

test('未填写 API Key 时不声明支持，也不发送请求', async () => {
  const { api, calls } = openApi(market, '  ');
  const caps = api.createThsOpenCapabilities(trends);
  assert.equal(caps.stock.GetDetailFromEastmoney.supports('1.600519'), false);
  assert.equal(caps.stock.GetKFromEastmoney.supports('1.600519', 101, 360), false);
  assert.equal(await api.openQuote('1.600519', 'stock'), undefined);
  assert.equal(calls.length, 0);
});

test('同一轮的多只股票合并为一次快照请求，携带 Key 并换算成交量单位', async () => {
  const { api, calls } = openApi();
  const [a, b] = await Promise.all([api.openQuote('1.600519', 'stock'), api.openQuote('0.000001', 'stock')]);
  const snapshots = calls.filter((c) => c.path === '/api/a-share/prices/snapshot');
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].searchParams.thscodes, '600519.SH,000001.SZ');
  assert.equal(snapshots[0].headers['X-api-key'], KEY);
  assert.equal(a.name, '贵州茅台');
  assert.equal(b.name, '平安银行');
  assert.equal(a.code, '600519');
  assert.equal(a.market, 1);
  assert.equal(a.zx, 1277.8);
  assert.equal(a.zdf, 1.735669);
  assert.equal(a.cjl, 30988.75);
  assert.equal(a.cje, 3937375200);
  assert.equal(a.time, '12-14 15:00');
  assert.equal(a.tradingDate, '2026-12-14');
  await api.openQuote('1.600519', 'stock');
  assert.equal(calls.filter((c) => c.path === '/api/meta/tickers/search' && c.searchParams.q === '600519.SH').length, 1);
});

test('代码不一致或限流时不返回行情，暂停请求直到更换 Key', async () => {
  let errorCode = 0;
  const { api, calls, state } = openApi((path, params) => {
    if (path.endsWith('/prices/snapshot')) {
      return errorCode ? { body: { code: errorCode, message: 'limited', data: null } }
        : ok({ timestamp: at('2026-12-14T15:00:00'), item: [snapshotItem('600000.SH')] });
    }
    return market(path, params);
  });
  assert.equal(await api.openQuote('1.600519', 'stock'), undefined);
  assert.equal(api.openApiAvailable(), true);
  errorCode = 4001;
  assert.equal(await api.openQuote('1.600519', 'stock'), undefined);
  assert.equal(api.openApiAvailable(), false);
  const before = calls.length;
  assert.equal(await api.openQuote('1.600519', 'stock'), undefined);
  assert.equal(calls.length, before);
  state.key = 'another-key';
  assert.equal(api.openApiAvailable(), true);
});

test('日K使用未复权日线、股转手，并用当日快照更新最后一根', async () => {
  const { api, calls } = openApi((path, params) => {
    if (path === '/api/a-share/prices/historical') {
      return ok({ timestamp: at('2026-12-14T00:00:00'), item: [
        { date_ms: at('2026-12-11T00:00:00'), open_price: 1250, high_price: 1260, low_price: 1240, close_price: 1256, volume: 2000000, turnover: 2.5e9 },
        { date_ms: at('2026-12-14T00:00:00'), open_price: 1252, high_price: 1270, low_price: 1250, close_price: 1260, volume: 1000000, turnover: 1.2e9 },
      ] });
    }
    return market(path, params);
  });
  const k = api.createThsOpenCapabilities(trends).stock.GetKFromEastmoney;
  assert.equal(k.supports('1.600519', 101, 360), true);
  assert.equal(k.supports('1.600519', 102, 360), false); // 单只接口只有日线
  assert.equal(k.supports('1.600519', 101, 10000), false); // 超出 10 年窗口
  const rows = await k.load('1.600519', 101, 360);
  const history = calls.find((c) => c.path === '/api/a-share/prices/historical');
  assert.equal(history.searchParams.thscode, '600519.SH');
  assert.equal(history.searchParams.interval, '1d');
  assert.equal(history.searchParams.adjust, 'none');
  assert.deepEqual(rows.map((r) => r.date), ['2026-12-11', '2026-12-14']);
  assert.equal(rows[0].cjl, '20000');
  assert.equal(rows[1].sp, 1277.8);
  assert.equal(rows[1].cjl, '30988.75');
  assert.equal(rows[1].zdf, ((1277.8 / 1256 - 1) * 100).toFixed(2));
});

test('指数只在近 5 年范围内提供日K，行情走势使用独立的分时服务', async () => {
  const { api } = openApi();
  const caps = api.createThsOpenCapabilities(trends);
  assert.equal(caps.index.GetKFromEastmoney.supports('1.000001', 1, 101), true);
  assert.equal(caps.index.GetKFromEastmoney.supports('1.000001', 6, 101), false);
  assert.equal(caps.index.GetKFromEastmoney.supports('1.000001', 1, 102), false);
  const index = await caps.index.FromEastmoney.load('1.000001');
  assert.equal(index.code, '1.000001');
  assert.equal(index.name, '上证指数');
  assert.equal(index.zsz, 1277.8);
  assert.equal(index.trends.length, 1);
});

test('合并开放平台能力时保留已有服务和校验函数', () => {
  const { api } = openApi();
  const valid = () => true;
  const merged = api.withProvider({ quote: { providers: { 1: 'tencent' }, valid } }, 4, { quote: 'open', extra: 'x' });
  assert.deepEqual(merged.quote.providers, { 1: 'tencent', 4: 'open' });
  assert.equal(merged.quote.valid, valid);
  assert.deepEqual(merged.extra.providers, { 4: 'x' });
});

test('服务入口中的开放平台行情使用独立分时路由，价格成功不受分时失败影响', async () => {
  for (const hasMinutes of [true, false]) {
    const types = { FundApiType: { Eastmoney: 0, Tencent: 1, Ant: 2, Fund10jqka: 3, ThsOpenApi: 4 } };
    const traces = [];
    const { api: ths } = openApi();
    const { routeEastmoneyServices } = load('src/lib/enh/services/dataSourceRouter.ts', {
      '@/utils/enums': types,
      '@/utils/dataSourcePreference': { getDataSource: () => 4 },
      '@/utils/dataSourceLog': { logDataSource: (trace) => traces.push(trace) },
    });
    const caps = load('src/lib/enh/services/marketProviders.ts', {
      '@/utils/enums': types,
      '@/utils/request': async (_url, { searchParams }) => ({ body: hasMinutes ? { code: 0, data: {
        [searchParams.code]: { data: { date: '20261215', data: ['0930 10.00 100 100000'] } },
      } } : {} }),
    });
    let eastmoney = 0;
    const mocks = {
      './fund': {}, './quotation': {}, './time': {}, './coin': {}, './news': {}, './exchange': {}, './log': {},
      './stock': { FromEastmoney: () => assert.fail('价格应来自开放平台'), GetTrendFromEastmoney: async () => { eastmoney++; return { trends: [] }; } },
      './zindex': { FromEastmoney: () => assert.fail('价格应来自开放平台'), GetTrendFromEastmoney: async () => { eastmoney++; return []; } },
      './dataSourceRouter': { routeEastmoneyServices }, './marketProviders': caps, './thsOpenApi': ths, '@/utils/enums': types,
    };
    const services = load('src/lib/enh/services/index.ts', mocks);
    const [stock, index] = await Promise.all([services.Stock.FromEastmoney('1.600519'), services.Zindex.FromEastmoney('1.000001')]);
    assert.equal(stock.zx, 1277.8);
    assert.equal(index.zsz, 1277.8);
    assert.equal(stock.trends.length, Number(hasMinutes));
    assert.equal(index.trends.length, Number(hasMinutes));
    assert.equal(eastmoney, hasMinutes ? 0 : 2);
    const completed = traces.filter((trace) => trace.stage === 'complete');
    assert.equal(completed.length, 4);
    assert.equal(completed.filter((trace) => trace.operation === 'FromEastmoney' && trace.source === '同花顺开放平台' && trace.failed === 0).length, 2);
    const minuteTraces = completed.filter((trace) => trace.operation === 'GetTrendFromEastmoney');
    assert.equal(minuteTraces.every((trace) => trace.source === (hasMinutes ? '腾讯证券' : '东方财富（天天基金）')), true);
    assert.equal(minuteTraces.every((trace) => trace.failed === Number(!hasMinutes)), true);
  }
});
