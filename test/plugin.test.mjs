import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, name, inject } from '../lib/index.js';

const fakeCtx = () => {
  const tools = new Map();
  const routes = [];
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    tools: {
      register(tool) {
        tools.set(tool.name, tool);
        return () => tools.delete(tool.name);
      },
    },
    credentials: {
      async readRecord() { return undefined; },
      async modifyRecord() { return undefined; },
      async deleteRecord() {},
    },
    connection: {
      fetch: { register(route) { routes.push(route); return async () => {}; } },
      admit() { return { peer: {} }; },
    },
    inject(_deps, fn) { fn(ctx); },
    effect(fn) { fn(); },
  };
  return { ctx, tools, routes };
};

test('未关联时只注册状态工具，并挂载全部关联路由', () => {
  const { ctx, tools, routes } = fakeCtx();
  apply(ctx, {});
  assert.equal(name, 'thu-learn');
  assert.deepEqual(inject, ['tools', 'credentials']);
  assert.deepEqual([...tools.keys()], ['thu_status']);
  assert.deepEqual(
    routes.map((route) => `${route.methods.join('/')} ${route.path}`).sort(),
    [
      'GET /api/dsh-thu-learn/status',
      'POST /api/dsh-thu-learn/link/cancel',
      'POST /api/dsh-thu-learn/link/code',
      'POST /api/dsh-thu-learn/link/start',
      'POST /api/dsh-thu-learn/test',
      'POST /api/dsh-thu-learn/unlink',
    ],
  );
});

test('状态工具可执行且渲染成中文', async () => {
  const { ctx, tools } = fakeCtx();
  apply(ctx, {});
  const status = tools.get('thu_status');
  const value = await status.execute({});
  assert.equal(value.phase, 'unlinked');
  const blocks = status.output.render({}, value);
  assert.match(blocks[0].text, /未关联/);
  assert.match(blocks[0].text, /设置 → 清华账号/);
});

test('status 路由返回快照且不泄露密码', async () => {
  const { ctx, routes } = fakeCtx();
  apply(ctx, {});
  const route = routes.find((r) => r.path === '/api/dsh-thu-learn/status');
  const response = await route.fetch(new Request('http://localhost/api/dsh-thu-learn/status'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.snapshot.phase, 'unlinked');
  assert.equal(JSON.stringify(body).includes('password'), false);
});
