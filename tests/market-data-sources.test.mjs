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

const types = { FundApiType: { Eastmoney: 0, Tencent: 1, Ant: 2, Fund10jqka: 3, ThsOpenApi: 4 } };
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
  return load('src/lib/enh/services/marketProviders.ts', { '@/utils/request': request, '@/utils/enums': types });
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

const minuteBody = (symbol) => ({ body: { code: 0, data: { [symbol]: { data: {
  date: '20261215', data: ['0930 10.00 100 100000', '0931 10.01 150 150100'],
} } } } });

test('选择开放平台时股票分时由腾讯提供，日志如实记录来源且不请求东方财富', async () => {
  const { wrap, traces } = router(4);
  const requests = [];
  const { stockCapabilities } = providers(async (url, options) => {
    requests.push(url);
    assert.equal(options.searchParams.code, 'sh600000');
    return minuteBody('sh600000');
  });
  const api = wrap({ GetTrendFromEastmoney: () => assert.fail('不应请求东方财富') }, 'stock', stockCapabilities);
  const result = await api.GetTrendFromEastmoney('1.600000');
  assert.equal(result.trends.length, 2);
  assert.equal(requests.length, 1);
  assert.match(requests[0], /web\.ifzq\.gtimg\.cn/);
  assert.equal(traces.at(-1).selected, '同花顺开放平台');
  assert.equal(traces.at(-1).source, '腾讯证券');
  assert.equal(traces.at(-1).fallback, 1);
  assert.equal(traces.at(-1).failed, 0);
  assert.match(traces.at(-1).reason, /未接入/);
});

test('腾讯分时异常或为空时使用同花顺网页源，不把它冒充开放平台', async () => {
  for (const thrown of [false, true]) {
    const { wrap, traces } = router(4);
    const requests = [];
    const { stockCapabilities } = providers(async (url) => {
      requests.push(url);
      if (url.includes('gtimg.cn')) {
        if (thrown) throw new Error('socket closed');
        return { body: { code: 0, data: {} } };
      }
      return { body: 'quotebridge_v6_time_hs_600000_last({"hs_600000":{"date":"20261215","data":"0930,10.00,100000,10.00,10000"}})' };
    });
    const api = wrap({ GetTrendFromEastmoney: () => assert.fail() }, 'stock', stockCapabilities);
    assert.equal((await api.GetTrendFromEastmoney('1.600000')).trends[0].last, 10);
    assert.equal(requests.length, 2);
    assert.equal(traces.at(-1).source, '同花顺（爱基金）');
    assert.equal(traces.at(-1).failed, 0);
    assert.match(traces.at(-1).reason, /腾讯证券请求失败/);
  }
});

test('两个分时备用源均失败后只请求一次东方财富，失败原因保留在完成日志', async () => {
  const { wrap, traces } = router(4);
  const requests = [];
  const { stockCapabilities } = providers(async (url) => { requests.push(url); return {}; });
  let eastmoney = 0;
  const api = wrap({ GetTrendFromEastmoney: async () => { eastmoney++; return { trends: [] }; } }, 'stock', stockCapabilities);
  const [first, second] = await Promise.all([api.GetTrendFromEastmoney('1.600000'), api.GetTrendFromEastmoney('1.600000')]);
  assert.deepEqual(first, { trends: [] });
  assert.strictEqual(first, second);
  await api.GetTrendFromEastmoney('1.600000'); // 失败后立即重复读取也不会重复网络请求。
  assert.equal(requests.length, 2);
  assert.equal(eastmoney, 1);
  assert.equal(traces.filter((t) => t.stage === 'complete').length, 1);
  assert.equal(traces.at(-1).source, '东方财富（天天基金）');
  assert.equal(traces.at(-1).failed, 1);
  assert.match(traces.at(-1).reason, /东方财富.*失败/);
});

test('指数多日分时保留天数，腾讯失败时跳过仅支持单日的同花顺网页源', async () => {
  const { wrap, traces } = router(4);
  const requests = [];
  const { indexCapabilities } = providers(async (url) => { requests.push(url); return {}; });
  const expected = [{ time: '2026-12-15 09:30', price: 3300, cjl: 1 }];
  const api = wrap({ GetTrendFromEastmoney: async (code, days) => {
    assert.equal(code, '1.000001');
    assert.equal(days, 5);
    return expected;
  } }, 'index', indexCapabilities);
  assert.deepEqual(await api.GetTrendFromEastmoney('1.000001', 5), expected);
  assert.equal(requests.length, 1);
  assert.match(requests[0], /day\/query$/);
  assert.equal(traces.at(-1).source, '东方财富（天天基金）');
  assert.equal(traces.at(-1).failed, 0);
});

test('分时共享窗口到期后恢复请求，按设置、证券和天数隔离缓存', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const { wrap, selection } = router(4);
  let calls = 0;
  const { indexCapabilities } = providers(async (_url, options) => { calls++; return minuteBody(options.searchParams.code); });
  const api = wrap({ GetTrendFromEastmoney: async () => { calls++; return []; } }, 'index', indexCapabilities);
  await api.GetTrendFromEastmoney('1.000001', 1);
  await api.GetTrendFromEastmoney('1.000001', 1);
  assert.equal(calls, 1);
  t.mock.timers.tick(5001);
  await api.GetTrendFromEastmoney('1.000001', 1);
  assert.equal(calls, 2);
  await api.GetTrendFromEastmoney('1.000001', 2);
  await api.GetTrendFromEastmoney('0.399001', 1);
  assert.equal(calls, 4);
  selection.value = 0;
  await api.GetTrendFromEastmoney('1.000001', 1);
  assert.equal(calls, 5);
});
