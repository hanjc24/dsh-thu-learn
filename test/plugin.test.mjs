import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, name, inject } from '../lib/index.js';

const fakeCtx = (storedRecord) => {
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
      async readRecord() { return storedRecord ? { kind: 'grant', payload: storedRecord } : undefined; },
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

const linkedRecord = () => ({
  version: 1,
  userId: '2024000001',
  password: 'secret',
  fingerprint: '0123456789abcdef0123456789abcdef',
  deviceName: 'test',
  linkedAt: 1,
  learn: {
    cookies: {
      version: 'tough-cookie@6.1.0',
      storeType: 'MemoryCookieStore',
      rejectPublicSuffixes: true,
      enableLooseMode: false,
      allowSpecialUseDomain: true,
      cookies: [],
    },
    csrf: 'csrf-token',
    savedAt: 1,
  },
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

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

test('已关联且默认配置时注册全部 11 个工具', async () => {
  const { ctx, tools } = fakeCtx(linkedRecord());
  apply(ctx, {});
  await flush();
  assert.deepEqual([...tools.keys()].sort(), [
    'thu_courses',
    'thu_download',
    'thu_exams',
    'thu_files',
    'thu_homework',
    'thu_homework_detail',
    'thu_notice',
    'thu_notices',
    'thu_search',
    'thu_status',
    'thu_submit_homework',
  ]);
});

test('仅启用 files 时正确注册文件、搜索与下载工具，且收窄参数枚举', async () => {
  const { ctx, tools } = fakeCtx(linkedRecord());
  apply(ctx, { features: { timetable: false, notices: false, homework: false, files: true } });
  await flush();
  assert.deepEqual([...tools.keys()].sort(), ['thu_download', 'thu_files', 'thu_search', 'thu_status']);
  assert.deepEqual(tools.get('thu_search').parameters.properties.scope.enum, ['all', 'files']);
  assert.deepEqual(tools.get('thu_download').parameters.properties.source.enum, ['course-file']);
});

test('仅启用 timetable 时不注册搜索、下载与提交工具', async () => {
  const { ctx, tools } = fakeCtx(linkedRecord());
  apply(ctx, { features: { timetable: true, notices: false, homework: false, files: false } });
  await flush();
  assert.deepEqual([...tools.keys()].sort(), ['thu_courses', 'thu_exams', 'thu_status']);
});

test('关闭 homework 时不注册作业提交工具，且收窄搜索与下载范围', async () => {
  const { ctx, tools } = fakeCtx(linkedRecord());
  apply(ctx, { features: { timetable: true, notices: true, homework: false, files: true } });
  await flush();
  assert.equal(tools.has('thu_homework'), false);
  assert.equal(tools.has('thu_homework_detail'), false);
  assert.equal(tools.has('thu_submit_homework'), false);
  assert.deepEqual(tools.get('thu_search').parameters.properties.scope.enum, ['all', 'notices', 'files']);
  assert.deepEqual(tools.get('thu_download').parameters.properties.source.enum, ['course-file', 'notice-attachment']);
});

test('关闭全部功能时仅保留状态工具', async () => {
  const { ctx, tools } = fakeCtx(linkedRecord());
  apply(ctx, { features: { timetable: false, notices: false, homework: false, files: false } });
  await flush();
  assert.deepEqual([...tools.keys()], ['thu_status']);
});
