import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import ts from 'typescript';
import dayjs from 'dayjs';

const require = createRequire(import.meta.url);

// 隔离 Electron/DOM，只替换网络和应用状态，执行实际的服务与计算代码。
function loadTs(path, mocks) {
  const { outputText } = ts.transpileModule(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  const module = { exports: {} };
  runInNewContext(outputText, {
    module,
    exports: module.exports,
    require: (id) => Object.hasOwn(mocks, id) ? mocks[id] : require(id),
    console,
  }, { filename: path });
  return module.exports;
}

function service(request) {
  return loadTs('src/lib/enh/services/fund.ts', { '@/utils/request': request, '@/utils': {} });
}

function helpers(api = {}, traces = []) {
  return loadTs('src/renderer/helpers/fund.ts', {
    '@/store/features/wallet': { defaultWallet: {} },
    '@lib/enh/services': { Fund: { NO_ESTIMATE_FLAG: '暂无估值', ...api } },
    '@/utils/enums': { FundApiType: { Eastmoney: 0, Tencent: 1, Ant: 2, Fund10jqka: 3 } },
    '@/utils': { NotEmpty: (value) => value != null },
    '@/utils/adpters': { ChokeGroupAdapter: async (collectors) => Promise.all(collectors.map((fn) => fn())) },
    '@/utils/dataSourceLog': { logDataSource: (trace) => traces.push(json(trace)) },
  });
}

function raw(code, extra = {}) {
  return { FCODE: code, SHORTNAME: code, NAV: 1, PDATE: '2026-12-11', GSZ: 1.01,
    GSZZL: 1, GZTIME: '2026-12-14 09:50:30', ...extra };
}

const json = (value) => JSON.parse(JSON.stringify(value));

test('批量按 50 只拆分、去重并保持原始顺序', async () => {
  const calls = [];
  const api = service(async (url, { searchParams }) => {
    assert.match(url, /FundValuationLast$/);
    const codes = searchParams.FCODES.split(',');
    calls.push(codes);
    return { body: { data: codes.slice().reverse().map((code) => raw(code)) } };
  });
  const codes = Array.from({ length: 101 }, (_, i) => String(i).padStart(6, '0'));
  const result = await api.GetFundResponsesFromEastMoney([...codes, ` ${codes[0]} `, '']);
  assert.deepEqual(calls.map((codes) => codes.length), [50, 50, 1]);
  assert.deepEqual(json(result.map((fund) => fund.fundcode)), codes);
  assert.equal(result[0].gztime, '2026-12-14 09:50');
  assert.equal(result[0].hasEstimate, true);
});

test('仅补齐主接口缺失或无效的基金，使用 iOS 参数', async () => {
  const api = service(async (url, { searchParams, headers }) => {
    if (url.endsWith('FundValuationLast')) {
      return { body: { data: [raw('000001'), raw('000002', { NAV: '--' })] } };
    }
    assert.equal(searchParams.Fcodes, '000002,000003');
    assert.equal(searchParams.plat, 'Iphone');
    assert.match(searchParams.deviceid, /^[\da-f-]{36}$/);
    assert.match(headers['User-Agent'], /eastmoney\/6.2.8/);
    return { body: { Datas: [raw('000002'), raw('000003')] } };
  });
  const result = await api.GetFundResponsesFromEastMoney(['000001', '000002', '000003']);
  assert.equal(result.filter(Boolean).length, 3);
});

test('单批失败不丢弃其他批次，备用接口也按 100 只拆分', async () => {
  const fallbackSizes = [];
  const api = service(async (url, { searchParams }) => {
    if (url.endsWith('FundValuationLast')) throw new Error('offline');
    const codes = searchParams.Fcodes.split(',');
    fallbackSizes.push(codes.length);
    if (codes.length === 1) throw new Error('partial outage');
    return { body: { Datas: codes.map((code) => raw(code)) } };
  });
  const codes = Array.from({ length: 101 }, (_, i) => String(i).padStart(6, '0'));
  const result = await api.GetFundResponsesFromEastMoney(codes);
  assert.deepEqual(fallbackSizes, [100, 1]);
  assert.equal(result.filter(Boolean).length, 100);
  assert.equal(result[100], undefined);
});

test('无估值保留最新净值，真实零涨幅仍是有效估值', async () => {
  const api = service(async () => ({ body: { data: [
    raw('000001', { GSZ: null, GSZZL: null, GZTIME: null }),
    raw('000002', { GSZ: 1, GSZZL: 0 }),
    raw('000003', { GSZ: 1, GSZZL: '' }),
    raw('000004', { GZTIME: '--' }),
  ] } }));
  const result = await api.GetFundResponsesFromEastMoney(['000001', '000002', '000003', '000004']);
  assert.equal(result[0].dwjz, '1.0000');
  assert.equal(result[0].hasEstimate, false);
  assert.equal(result[0].gszzl, '');
  assert.match(result[0].gztime, /暂无估值/);
  assert.equal(result[1].hasEstimate, true);
  assert.equal(result[1].gszzl, '0.00');
  assert.equal(result[2].hasEstimate, false);
  assert.equal(result[3].hasEstimate, false);
});

test('空列表不请求网络，全部失败不产生伪数据', async () => {
  let calls = 0;
  const api = service(async () => { calls++; throw new Error('offline'); });
  assert.equal((await api.GetFundResponsesFromEastMoney([])).length, 0);
  assert.equal(calls, 0);
  assert.equal(await api.FromEastmoney('000001'), undefined);
});

test('持仓行情返回顺序变化时，占比仍按证券代码匹配', async () => {
  const api = service(async (url) => {
    if (url.includes('FundMNInverstPosition')) return { body: { Datas: {
      fundStocks: [{ GPDM: '600000', NEWTEXCH: '1', JZBL: '8.5' }, { GPDM: '000001', NEWTEXCH: '0', JZBL: '2.5' }],
      fundboods: [{ ZQDM: '019827', ZJZBL: '7.36' }],
    } } };
    return { body: { data: { diff: [
      { f12: '000001', f13: '0', f3: 1 }, { f12: '600000', f13: '1', f3: 2 }, { f12: '019827', f13: '1', f3: 0.5 },
    ] } } };
  });
  const stocks = await api.GetStockWareHouseFromEastmoney('000001', []);
  assert.equal(stocks[0].ccb, '2.5');
  assert.equal(stocks[1].ccb, '8.5');
  const bonds = await api.GetSecuritiesWareHouseFromEastmoney('000001', '1.019827');
  assert.equal(bonds[2].ccb, '7.36');
  assert.equal(bonds[2].zdf, 0.5);
});

test('无估值与旧日期官方净值不能伪装成今日零收益', () => {
  const api = helpers();
  const yesterday = dayjs().subtract(1, 'day');
  const result = api.CalcFund({ fundcode: '000001', dwjz: '1', gsz: '1', hasEstimate: false,
    gztime: '2026-暂无估值', jzrq: yesterday.format('YYYY-MM-DD'),
    fixDate: yesterday.format('MM-DD'), fixDwjz: '1', fixZzl: '1' }, { '000001': { cyfe: 100 } });
  assert.equal(result.hasEstimate, false);
  assert.equal(result.isFix, false);
  assert.equal(result.gszz, 100);
  assert.equal(result.gscysyl, '');
});

test('无估值基金公布今日净值后，按官方涨幅恢复收益', () => {
  const api = helpers();
  const fund = { fundcode: '000001', dwjz: '1.1', gsz: '1.1', hasEstimate: false,
    gztime: '2026-暂无估值', jzrq: dayjs().format('YYYY-MM-DD'),
    fixDate: dayjs().format('MM-DD'), fixDwjz: '1.1', fixZzl: '10' };
  const result = api.CalcFund(fund, { '000001': { cyfe: 100 } });
  assert.equal(result.hasEstimate, true);
  assert.equal(result.isFix, true);
  assert.ok(Math.abs(result.jrsygz - 10) < 1e-9);
  assert.equal(result.gszzl, '10');
});

test('汇总标注缺失估值且保留持有金额，零涨幅不计入缺失', () => {
  const api = helpers();
  const result = api.CalcFunds([
    { fundcode: '000001', dwjz: '1', gsz: '1', gztime: '2026-暂无估值', hasEstimate: false },
    { fundcode: '000002', dwjz: '1', gsz: '1', gszzl: '0.00', gztime: '2026-12-14 09:50', hasEstimate: true },
  ], { '000001': { cyfe: 100 }, '000002': { cyfe: 100 } });
  assert.equal(result.noEstimateCount, 1);
  assert.equal(result.zje, 200);
  assert.equal(result.gszje, 200);
  assert.equal(result.sygz, 0);
});


function response(code, extra = {}) {
  return { fundcode: code, name: code, dwjz: '1', gsz: '1.01', gszzl: '1.00',
    gztime: '2026-12-14 09:50', jzrq: '2026-12-11', ...extra };
}

test('四种数据源的单只请求均按保存的选项路由', async () => {
  const names = ['FromEastmoney', 'FromTencent', 'FromFund123', 'FromFund10jqka'];
  for (const [type, name] of names.entries()) {
    const calls = [];
    const api = helpers(Object.fromEntries(names.map((key) => [key, async (code) => {
      calls.push(key); return response(code);
    }])));
    const fund = await api.GetFund('000001', type);
    assert.deepEqual(calls, [name]);
    assert.equal(fund.hasEstimate, true);
  }
});

test('天天基金批量请求保留去重后的顺序，不退回逐只请求', async () => {
  const calls = [];
  const api = helpers({ GetFundResponsesFromEastMoney: async (codes) => {
    calls.push(json(codes)); return codes.map((code) => response(code));
  } });
  const result = await api.GetFunds([{code:'000002'}, {code:'000001'}, {code:'000002'}], 0);
  assert.deepEqual(calls, [['000002','000001']]);
  assert.deepEqual(json(result.map((fund) => fund.fundcode)), ['000002','000001']);
});

test('其他数据源部分失败时，只为失败代码批量回退，保留成功结果', async () => {
  const fallback = [];
  const api = helpers({
    FromTencent: async (code) => code === '000001' ? response(code, {name:'腾讯数据'}) : undefined,
    GetFundResponsesFromEastMoney: async (codes) => { fallback.push(json(codes)); return codes.map((code) => response(code)); },
  });
  const funds = await api.GetFunds([{code:'000001'}, {code:'000002'}], 1);
  assert.deepEqual(fallback, [['000002']]);
  assert.equal(funds[0].name, '腾讯数据');
  assert.equal(funds[1].fundcode, '000002');
});

test('数据源异常或返回错误代码、无效净值时，单只查询回退天天基金', async () => {
  for (const result of [undefined, response('999999'), response('000001', {dwjz:'--'}), new Error('offline')]) {
    const calls = [];
    const api = helpers({
      FromFund123: async () => { if (result instanceof Error) throw result; return result; },
      FromEastmoney: async (code) => { calls.push(code); return response(code); },
    });
    assert.equal((await api.GetFund('000001', 2)).fundcode, '000001');
    assert.deepEqual(calls, ['000001']);
  }
});

test('兼容数据源仅返回净值时，覆盖旧缓存中的估值状态', async () => {
  const api = helpers({ FromFund10jqka: async (code) => response(code, {gztime:'2026-暂无估值',gszzl:''}) });
  const fund = await api.GetFund('000001', 3);
  assert.equal(fund.hasEstimate, false);
  assert.equal(fund.gsz, '1');
  assert.equal(fund.gszzl, '');
});

test('数据源日志区分所选来源和东方财富补齐数量，同一刷新使用同一编号', async () => {
  const traces = [];
  const api = helpers({
    FromTencent: async (code) => code === '000001' ? response(code) : undefined,
    GetFundResponsesFromEastMoney: async (codes) => codes.map((code) => response(code)),
  }, traces);
  await api.GetFunds([{ code: '000001' }, { code: '000002' }], 1);
  assert.deepEqual(traces.map(({ stage }) => stage), ['start', 'primary', 'fallback', 'complete']);
  assert.equal(new Set(traces.map(({ id }) => id)).size, 1);
  assert.equal(traces[0].selected, '腾讯证券');
  assert.equal(traces[1].loaded, 1);
  assert.equal(traces[2].requested, 1);
  assert.equal(traces[2].source, '东方财富（天天基金）');
  assert.equal(traces[3].primary, 1);
  assert.equal(traces[3].fallback, 1);
  assert.equal(traces[3].failed, 0);
});

test('默认选择东方财富时，日志不会误报为兜底', async () => {
  const traces = [];
  const api = helpers({ GetFundResponsesFromEastMoney: async (codes) => codes.map((code) => response(code)) }, traces);
  await api.GetFunds([{ code: '000001' }], 0);
  assert.deepEqual(traces.map(({ stage }) => stage), ['start', 'complete']);
  assert.equal(traces.at(-1).primary, 1);
  assert.equal(traces.at(-1).fallback, 0);
});

test('空基金列表也记录所选数据源及跳过原因，不静默返回或发出请求', async () => {
  const traces = [];
  const unexpected = () => { throw new Error('空列表不应发出请求'); };
  const api = helpers({ FromFund10jqka: unexpected, GetFundResponsesFromEastMoney: unexpected }, traces);
  assert.deepEqual(json(await api.GetFunds([], 3)), []);
  assert.equal(traces.length, 1);
  assert.equal(traces[0].selected, '同花顺（爱基金）');
  assert.equal(traces[0].stage, 'skip');
  assert.equal(traces[0].total, 0);
  assert.match(traces[0].reason, /列表为空/);
});

test('接口仅提供净值算获取成功，无估值和全部失败在日志中分别标明', async () => {
  const traces = [];
  const api = helpers({ FromFund10jqka: async (code) => response(code, { hasEstimate: false }) }, traces);
  await api.GetFund('000001', 3);
  assert.equal(traces.at(-1).primary, 1);
  assert.equal(traces.at(-1).noEstimate, 1);
  assert.equal(traces.at(-1).fallback, 0);

  const failed = [];
  const offline = helpers({ FromTencent: async () => undefined, FromEastmoney: async () => undefined }, failed);
  await offline.GetFund('000001', 1);
  assert.equal(failed.at(-1).loaded, 0);
  assert.equal(failed.at(-1).fallback, 0);
  assert.equal(failed.at(-1).failed, 1);
  assert.equal(failed.find(({ stage }) => stage === 'fallback').requested, 1);
});
