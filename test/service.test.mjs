import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LinkService } from '../lib/service.js';
import { createMemoryStore } from '../lib/store.js';

const semester = { id: '2026-2027-1', startDate: '2026-09-12', endDate: '2027-02-14' };

const fakeLearn = () => {
  const calls = { login: 0, restore: 0, reset: 0 };
  return {
    calls,
    async login() { calls.login += 1; return { cookies: { v: 1 }, csrf: 'csrf-1' }; },
    async restore() { calls.restore += 1; },
    snapshot() { return { cookies: {}, csrf: '' }; },
    async probe() { return semester; },
    async getSemester() { return semester; },
    async getCourses() { return [{ id: 'c1', name: '操作系统', meetings: [] }]; },
    async getNotices() { return []; },
    async getHomework() { return []; },
    reset() { calls.reset += 1; },
  };
};

const base = (overrides = {}) => ({
  trust: async () => ({ status: 'trusted', method: 'mobile', message: '' }),
  learn: fakeLearn(),
  store: createMemoryStore(),
  deviceName: 'test',
  preferredMethod: 'wechat',
  ...overrides,
});

test('需要验证码：start → awaiting_code → submitCode → linked，并落盘', async () => {
  let challengeSeen;
  const learn = fakeLearn();
  const store = createMemoryStore();
  const service = new LinkService(base({
    learn,
    store,
    trust: async (options) => {
      const code = await options.onChallenge({
        hasWeChat: false, phone: '138****1234', hasTotp: false, available: ['mobile'], method: 'mobile',
      });
      challengeSeen = code;
      return code
        ? { status: 'trusted', method: 'mobile', message: '' }
        : { status: 'failed', code: 'second-factor-rejected', message: '' };
    },
  }));

  const started = await service.start({ userId: '2024000001', password: 'p@ss' });
  assert.equal(started.state, 'awaiting_code');
  assert.equal(started.challenge.method, 'mobile');
  assert.equal(service.snapshot().phase, 'awaiting_code');

  const snapshot = await service.submitCode('654321');
  assert.equal(snapshot.phase, 'linked');
  assert.equal(challengeSeen, '654321');

  const record = store.peek();
  assert.equal(record.userId, '2024000001');
  assert.equal(record.password, 'p@ss');
  assert.match(record.fingerprint, /^[0-9a-f]{32}$/);
  assert.equal(record.learn.csrf, 'csrf-1');
  assert.equal(learn.calls.login, 1);
});

test('账号没有二次认证：start 直接 linked', async () => {
  const store = createMemoryStore();
  const service = new LinkService(base({ store }));
  const started = await service.start({ userId: '2024000002', password: 'p' });
  assert.equal(started.state, 'linked');
  assert.equal(service.snapshot().phase, 'linked');
  assert.equal(store.peek().userId, '2024000002');
});

test('密码错误：start 返回 failed 并记录错误', async () => {
  const service = new LinkService(base({
    trust: async () => ({ status: 'failed', code: 'bad-credential', message: '您的用户名或密码不正确' }),
  }));
  const started = await service.start({ userId: '2024000003', password: 'wrong' });
  assert.equal(started.state, 'failed');
  assert.equal(service.snapshot().phase, 'unlinked');
  assert.equal(service.snapshot().error.code, 'bad-credential');
});

test('恢复已保存的会话：linked，且探活后 learnSession=ok', async () => {
  const learn = fakeLearn();
  const service = new LinkService(base({ learn }));
  await service.restore({
    version: 1, userId: '2024000001', password: 'p', fingerprint: 'f'.repeat(32),
    deviceName: 'test', linkedAt: 1,
    learn: { cookies: {}, csrf: 'c', savedAt: 1 },
  });
  assert.equal(service.snapshot().phase, 'linked');
  await service.probe();
  assert.equal(service.snapshot().learnSession, 'ok');
  assert.equal(learn.calls.restore, 1);
});

test('解除关联：清空记录并重置会话', async () => {
  const learn = fakeLearn();
  const store = createMemoryStore();
  const service = new LinkService(base({ learn, store }));
  await service.start({ userId: '2024000001', password: 'p' });
  await service.unlink();
  assert.equal(store.peek(), undefined);
  assert.equal(service.snapshot().phase, 'unlinked');
  assert.equal(learn.calls.reset, 1);
});

test('未关联时调用数据接口会给出引导错误', async () => {
  const service = new LinkService(base());
  await assert.rejects(() => service.getCourses(), /尚未关联/);
});
