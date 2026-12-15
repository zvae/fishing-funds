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

const types = { FundApiType: { Eastmoney: 0, Tencent: 1, Ant: 2, Fund10jqka: 3 } };
function router(source = 1) {
  const traces = [];
  const selection = { value: source };
  const { routeEastmoneyServices } = load('src/lib/enh/services/dataSourceRouter.ts', {
    '@/utils/enums': types,
    '@/utils/dataSourcePreference': { getDataSource: () => selection.value },
    '@/utils/dataSourceLog': { logDataSource: (trace) => traces.push(trace) },
  });
  return { wrap: routeEastmoneyServices, traces, selection };
}

test('所选服务返回有效数据时不请求东方财富，保留参数及返回类型', async () => {
  const { wrap, traces } = router();
  let eastmoney = 0;
  const api = wrap({ quote: async () => { eastmoney++; } }, 'stock', {
    quote: { providers: { 1: { supports: () => true, load: async (code) => ({ code, price: 10 }) } } },
  });
  assert.deepEqual(await api.quote('1.600000'), { code: '1.600000', price: 10 });
  assert.equal(eastmoney, 0);
  assert.equal(traces.at(-1).primary, 1);
  assert.equal(traces.at(-1).fallback, 0);
  assert.equal(traces.at(-1).source, '腾讯证券');
});

test('不支持的数据、市场或周期直接兜底，不发送无效服务请求', async () => {
  for (const capability of [undefined, { providers: { 1: { supports: () => false, load: () => assert.fail() } } }]) {
    const { wrap, traces } = router();
    let eastmoney = 0;
    const api = wrap({ detail: async () => { eastmoney++; return { price: 9 }; } }, 'quotation', capability ? { detail: capability } : {});
    assert.equal((await api.detail()).price, 9);
    assert.equal(eastmoney, 1);
    assert.equal(traces.find((t) => t.stage === 'fallback').source, '东方财富（天天基金）');
    assert.match(traces.find((t) => t.stage === 'fallback').reason, /未接入|未覆盖/);
    assert.equal(traces.at(-1).fallback, 1);
  }
});

test('异常、空数据和业务校验失败均只回退一次，兜底失败不报成功', async () => {
  for (const value of [undefined, [], { wrong: true }, new Error('offline')]) {
    const { wrap, traces } = router();
    let eastmoney = 0;
    const api = wrap({ quote: async () => { eastmoney++; return undefined; } }, 'index', {
      quote: { providers: { 1: { supports: () => true, load: async () => { if (value instanceof Error) throw value; return value; } } },
        valid: (result) => result?.price > 0 },
    });
    assert.equal(await api.quote(), undefined);
    assert.equal(eastmoney, 1);
    assert.equal(traces.at(-1).failed, 1);
    assert.equal(traces.at(-1).fallback, 0);
  }
});

test('切换设置后使用最新来源，直接选东方财富不会误报兜底', async () => {
  const { wrap, traces, selection } = router(0);
  const api = wrap({ quote: async () => ({ source: 'eastmoney' }) }, 'stock', {
    quote: { providers: { 3: { supports: () => true, load: async () => ({ source: 'ths' }) } } },
  });
  assert.equal((await api.quote()).source, 'eastmoney');
  assert.equal(traces.at(-1).fallback, 0);
  assert.equal(traces.filter((t) => t.stage === 'fallback').length, 0);
  selection.value = 3;
  assert.equal((await api.quote()).source, 'ths');
  assert.equal(traces.at(-1).selected, '同花顺（爱基金）');
});

function providers(request = async () => ({})) {
  return load('src/lib/enh/services/marketProviders.ts', { '@/utils/request': request });
}

function tencentRow(symbol = 'sh600000', code = '600000') {
  const fields = Array(60).fill('');
  Object.assign(fields, { 1: '浦发银行', 2: code, 3: '10.18', 4: '10.38', 5: '10.31', 6: '669309', 7: '283662', 8: '385647',
    30: '20261214161457', 31: '-0.20', 32: '-1.93', 33: '10.36', 34: '10.11', 35: '10.18/669309/684416764', 38: '0.20' });
  return `v_${symbol}="${fields.join('~')}";`;
}

function thsRow(extra = {}) {
  const items = { 5: '600000', 6: '10.38', 7: '10.31', 8: '10.36', 9: '10.11', 10: '10.18', 13: '66930915',
    19: '684416760', 264648: '-0.20', 199112: '-1.93', name: '浦发银行', updateTime: '2026-12-14 15:00', ...extra };
  return `quotebridge_v6_realhead_hs_600000_last(${JSON.stringify({ items })})`;
}

test('市场代码映射区分沪深股票、港美股和上海指数，不猜测不支持的代码', () => {
  const api = providers();
  assert.equal(api.tencentSymbol('1.600000'), 'sh600000');
  assert.equal(api.tencentSymbol('0.000001'), 'sz000001');
  assert.equal(api.tencentSymbol('116.00700'), 'hk00700');
  assert.equal(api.tencentSymbol('105.AAPL'), 'usAAPL');
  assert.equal(api.tencentSymbol('90.BK0428'), undefined);
  assert.equal(api.thsSymbol('1.000001', 'index'), 'hs_1A0001');
  assert.equal(api.thsSymbol('1.000300', 'index'), 'hs_1B0300');
  assert.equal(api.thsSymbol('0.000001'), 'hs_000001');
  assert.equal(api.thsSymbol('1.000016', 'index'), undefined);
  assert.equal(api.thsSymbol('116.00700'), undefined);
});

test('腾讯行情核验代码和数值，保留原始价格和人民币成交额单位', () => {
  const api = providers();
  const quote = api.parseTencentQuote(tencentRow(), '1.600000');
  assert.equal(quote.zx, 10.18);
  assert.equal(quote.zdf, -1.93);
  assert.equal(quote.cjl, 669309);
  assert.equal(quote.cje, 684416764);
  assert.equal(quote.time, '12-14 16:14');
  assert.equal(api.parseTencentQuote(tencentRow('sh600000', '600001'), '1.600000'), undefined);
  assert.equal(api.parseTencentQuote('v_sh600000="1~none";', '1.600000'), undefined);
});

test('同花顺按字段编码转换，不执行 JSONP 脚本，上海指数不能串成深市股票', () => {
  const api = providers();
  const quote = api.parseThsQuote(thsRow(), '1.600000');
  assert.equal(quote.zx, 10.18);
  assert.equal(quote.cjl, 669309.15);
  assert.equal(quote.cje, 684416760);
  assert.equal(api.parseThsQuote(thsRow({ 5: '000001' }), '1.000001', 'index'), undefined);
  assert.equal(api.parseThsQuote(thsRow({ 10: '--' }), '1.600000'), undefined);
  assert.equal(api.parseThsJsonp('alert("unsafe")'), undefined);
});

test('分时统一日期与成交量：腾讯累计量转每分钟，同花顺股数转手数', () => {
  const api = providers();
  const tencent = api.parseTencentMinutes({ code: 0, data: { sh600000: { data: { date: '20261214', data: [
    '0930 10.00 100 100000', '0931 10.01 150 150100',
  ] } } } }, 'sh600000');
  assert.deepEqual(tencent.map((p) => p.volume), [100, 50]);
  assert.equal(tencent[0].datetime, '2026-12-14 09:30');
  assert.equal(tencent[0].average, 10);
  const ths = api.parseThsMinutes('quotebridge_v6_time_hs_600000_last({"hs_600000":{"date":"20261214","data":"0930,10.00,100000,10.00,10000"}})', 'hs_600000');
  assert.equal(ths[0].volume, 100);
  assert.equal(ths[0].average, 10);
});

test('K线优先保持未复权口径，超出周期或历史长度时不请求不完整数据', async () => {
  const calls = [];
  const api = providers(async (url, options) => {
    calls.push([url, options]);
    return { body: { code: 0, data: { sh600000: { day: [['2026-12-14', '10.31', '10.18', '10.36', '10.11', '669309']] } } } };
  });
  const capability = api.stockCapabilities.GetKFromEastmoney.providers[1];
  assert.equal(capability.supports('1.600000', 101, 360), true);
  assert.equal(capability.supports('1.600000', 101, 1080), false);
  assert.equal(capability.supports('1.600000', 5, 360), false);
  const result = await capability.load('1.600000', 101, 360);
  assert.equal(calls[0][1].searchParams.param, 'sh600000,day,,,360,');
  assert.equal(result[0].sp, 10.18);
  assert.equal(result[0].cje, ''); // 不伪造接口未提供的成交额。
});

test('同花顺日线转换股/手单位，使用实时报价更新最后一根且不重复日期', () => {
  const api = providers();
  const rows = api.parseThsKlines('quotebridge_v6_line_hs_600000_00_last1200({"data":"20261211,10.42,10.43,10.24,10.38,66600903,689746250,0.2;20261214,10.31,10.36,10.11,10.19,39722762,406288580,0.119"})');
  const result = api.mergeThsDailyQuote(rows, api.parseThsQuote(thsRow(), '1.600000'));
  assert.equal(result.length, 2);
  assert.equal(result[1].sp, 10.18);
  assert.equal(result[1].cjl, '669309.15');
  assert.equal(result[1].zdf, '-1.93');
  assert.deepEqual(api.mergeThsDailyQuote(rows, undefined), []);
});

test('所选服务不支持的单只证券兜底，不丢弃同批次其他服务的成功行情', async () => {
  const { wrap, traces } = router(3);
  const fallbacks = [];
  const api = wrap({ quote: async (code) => { fallbacks.push(code); return { code, source: 'eastmoney' }; } }, 'stock', {
    quote: { providers: { 3: { supports: (code) => code === '1.600000', load: async (code) => ({ code, source: 'ths' }) } } },
  });
  const result = await Promise.all(['1.600000', '116.00700'].map((code) => api.quote(code)));
  assert.deepEqual(result.map((r) => r.source), ['ths', 'eastmoney']);
  assert.deepEqual(fallbacks, ['116.00700']);
  assert.equal(new Set(traces.map((trace) => trace.id)).size, 2);
});
