import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';
import { MockAgent } from 'undici';

const require = createRequire(import.meta.url);

function client(t) {
  const warnings = [];
  const info = [];
  const module = { exports: {} };
  const { outputText } = ts.transpileModule(readFileSync(new URL('../src/main/httpClient.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  new Function('require', 'module', 'exports', outputText)(
    (id) => id === 'electron-log/main.js' ? { warn: (...args) => warnings.push(args), info: (...args) => info.push(args) } : require(id),
    module,
    module.exports
  );
  const agent = new MockAgent();
  agent.disableNetConnect();
  t.after(() => agent.close());
  const http = new module.exports.default();
  http.dispatcher = agent;
  http.userAgent = 'Fishing Funds test';
  return { http, pool: agent.get('https://push2.eastmoney.com'), warnings, info };
}

test('东方财富请求保留查询参数，不自动注入随机 Cookie', async (t) => {
  const { http, pool, warnings } = client(t);
  pool.intercept({ path: '/api/qt/stock/get?secid=1.600000', method: 'GET' }).reply((options) => {
    assert.doesNotMatch(JSON.stringify(options.headers), /cookie/i);
    return { statusCode: 200, data: JSON.stringify({ data: { f43: 10.18 } }) };
  });
  const result = await http.request('https://push2.eastmoney.com/api/qt/stock/get', {
    searchParams: { secid: '1.600000' }, responseType: 'json',
  });
  assert.equal(result.body.data.f43, 10.18);
  assert.equal(warnings.length, 0);
});

test('HTTP 错误不会作为有效行情返回，日志不包含查询参数或凭证', async (t) => {
  const { http, pool, warnings } = client(t);
  pool.intercept({ path: '/quotes?token=private-token', method: 'GET' }).reply(403, 'private response');
  const result = await http.request('https://push2.eastmoney.com/quotes?token=private-token', {
    responseType: 'json', headers: { Authorization: 'Bearer private-key' },
  });
  assert.deepEqual(result, {});
  assert.equal(warnings[0][1].code, 'HTTP_403');
  assert.equal(warnings[0][1].statusCode, 403);
  assert.equal(warnings[0][1].endpoint, 'https://push2.eastmoney.com/quotes');
  assert.doesNotMatch(JSON.stringify(warnings), /private-token|private-key|private response/);
});

test('成功状态但 JSON 无效时记录解析错误', async (t) => {
  const { http, pool, warnings } = client(t);
  pool.intercept({ path: '/quotes', method: 'GET' }).reply(200, '<html>blocked</html>');
  assert.deepEqual(await http.request('https://push2.eastmoney.com/quotes', { responseType: 'json' }), {});
  assert.equal(warnings[0][1].code, 'INVALID_JSON');
  assert.equal(warnings[0][1].statusCode, 200);
});

test('连接被断开时保留错误码以区分网络故障', async (t) => {
  const { http, pool, warnings } = client(t);
  pool.intercept({ path: '/quotes', method: 'GET' }).replyWithError(Object.assign(new Error('closed'), { code: 'UND_ERR_SOCKET' }));
  assert.deepEqual(await http.request('https://push2.eastmoney.com/quotes', { responseType: 'json' }), {});
  assert.equal(warnings[0][1].code, 'UND_ERR_SOCKET');
});

test('文本和二进制请求仍可正常返回', async (t) => {
  const { http, pool } = client(t);
  pool.intercept({ path: '/text', method: 'GET' }).reply(200, 'quote text');
  pool.intercept({ path: '/image', method: 'GET' }).reply(200, Buffer.from([1, 2, 3]));
  assert.equal((await http.request('https://push2.eastmoney.com/text')).body, 'quote text');
  const result = await http.request('https://push2.eastmoney.com/image', { responseType: 'arraybuffer' });
  assert.deepEqual([...new Uint8Array(result.body)], [1, 2, 3]);
});

test('开发日志关联请求开始和完成，隐藏查询参数及响应内容', async (t) => {
  const { http, pool, info } = client(t);
  http.debug = true;
  pool.intercept({ path: '/quotes?token=private-token', method: 'GET' }).reply(200, { value: 'private response' });
  await http.request('https://push2.eastmoney.com/quotes?token=private-token', { responseType: 'json' });
  assert.deepEqual(info.map((entry) => entry[1].event), ['start', 'success']);
  assert.equal(info[0][1].id, info[1][1].id);
  assert.equal(info[1][1].statusCode, 200);
  assert.ok(info[1][1].durationMs >= 0);
  assert.doesNotMatch(JSON.stringify(info), /private-token|private response/);
});

test('非开发模式不输出成功请求日志', async (t) => {
  const { http, pool, info } = client(t);
  pool.intercept({ path: '/quotes', method: 'GET' }).reply(200, 'ok');
  await http.request('https://push2.eastmoney.com/quotes');
  assert.equal(info.length, 0);
});
