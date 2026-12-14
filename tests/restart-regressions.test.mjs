import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import ts from 'typescript';

const module = { exports: {} };
const { outputText } = ts.transpileModule(readFileSync(new URL('../src/main/lifecycle.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
runInNewContext(outputText, { exports: module.exports, setImmediate });
const { restartApplication } = module.exports;

function fixture(destroyed = false) {
  const calls = [];
  return {
    calls,
    app: { relaunch: () => calls.push('relaunch'), exit: () => calls.push('exit') },
    contents: { reload: () => calls.push('reload'), isDestroyed: () => destroyed },
  };
}

test('导入后开发模式重载配置，保留 Electron 子进程及 Vite 服务', async () => {
  const state = fixture();
  restartApplication({ ...state, development: true });
  assert.deepEqual(state.calls, [], 'IPC should finish before the page reloads');
  await new Promise(setImmediate);
  assert.deepEqual(state.calls, ['reload']);
});

test('导入后窗口已关闭时，不重载已销毁的页面', async () => {
  const state = fixture(true);
  restartApplication({ ...state, development: true });
  await new Promise(setImmediate);
  assert.deepEqual(state.calls, []);
});

test('安装版仍先安排重新启动，再退出当前进程', () => {
  const state = fixture();
  restartApplication({ ...state, development: false });
  assert.deepEqual(state.calls, ['relaunch', 'exit']);
});
