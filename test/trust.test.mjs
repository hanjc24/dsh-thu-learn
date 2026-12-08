import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sm2 } from 'sm-crypto';
import { bootstrapTrust } from '../lib/trust.js';

const { publicKey } = sm2.generateKeyPairHex();
const FORM_URL = 'https://id.tsinghua.edu.cn/do/off/ui/auth/login/form/bb5df85216504820be7bba2b0ae1535b/0';

const html = (body) => new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });
const json = (value) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });

const makeFetch = (calls) => async (input, init) => {
  const url = input.toString();
  calls.push({ url, method: init?.method ?? 'GET', body: init?.body?.toString?.() ?? '' });
  if (url === 'https://learn.tsinghua.edu.cn/f/login') return html(`<a href="${FORM_URL}">登录</a>`);
  if (url === FORM_URL) return html(`<div id="sm2publicKey">${publicKey}</div>`);
  if (url.endsWith('/do/off/ui/auth/login/check')) return html('<div>二次认证</div>');
  if (url.endsWith('/b/doubleAuth/login')) {
    const action = new URLSearchParams(init.body.toString()).get('action');
    if (action === 'FIND_APPROACHES') return json({ result: 'success', object: { hasWeChatBool: false, phone: '13800001234', hasTotp: false } });
    if (action === 'SEND_CODE') return json({ result: 'success' });
    if (action === 'VERITY_CODE') return json({ result: 'success' });
    return json({ result: 'failed', msg: `unexpected ${action}` });
  }
  if (url.endsWith('/b/doubleAuth/personal/saveFinger')) return json({ result: 'success' });
  throw new Error(`unexpected url ${url}`);
};

test('二次认证：短信 + 人工验证码 → 保存受信设备', async () => {
  const calls = [];
  let challengeSeen;
  const outcome = await bootstrapTrust({
    userId: '2024000001',
    password: 'p@ss',
    fingerprint: '0123456789abcdef0123456789abcdef',
    deviceName: 'test-device',
    fetchImpl: makeFetch(calls),
    onChallenge: async (challenge) => {
      challengeSeen = challenge;
      return '654321';
    },
  });

  assert.equal(outcome.status, 'trusted');
  assert.equal(outcome.method, 'mobile');
  assert.equal(challengeSeen.method, 'mobile');
  assert.equal(challengeSeen.phone, '138****1234');
  assert.deepEqual(challengeSeen.available, ['mobile']);

  const check = calls.find((c) => c.url.endsWith('/do/off/ui/auth/login/check'));
  assert.match(check.body, /i_pass=04/);
  assert.match(check.body, /fingerPrint=0123456789abcdef0123456789abcdef/);
  assert.match(check.body, /singleLogin=on/);

  const verify = calls.find((c) => c.url.endsWith('/b/doubleAuth/login') && c.body.includes('VERITY_CODE'));
  assert.match(verify.body, /vericode=654321/);

  const finger = calls.find((c) => c.url.endsWith('/saveFinger'));
  assert.match(finger.body, /fingerprint=0123456789abcdef0123456789abcdef/);
  assert.match(finger.body, /radioVal=%E6%98%AF/);
});

test('账号未启用二次认证：直接返回 no-second-factor', async () => {
  const fetchImpl = async (input, init) => {
    const url = input.toString();
    if (url === 'https://learn.tsinghua.edu.cn/f/login') return html(`<a href="${FORM_URL}">登录</a>`);
    if (url === FORM_URL) return html(`<div id="sm2publicKey">${publicKey}</div>`);
    if (url.endsWith('/check')) return new Response(null, { status: 302, headers: { location: 'https://webvpn.tsinghua.edu.cn/' } });
    throw new Error(`unexpected ${url}`);
  };
  const outcome = await bootstrapTrust({
    userId: '2024000001', password: 'p', fingerprint: 'f'.repeat(32), fetchImpl,
  });
  assert.equal(outcome.status, 'no-second-factor');
});

test('密码错误：返回 bad-credential 并带上服务端原文', async () => {
  const fetchImpl = async (input) => {
    const url = input.toString();
    if (url === 'https://learn.tsinghua.edu.cn/f/login') return html(`<a href="${FORM_URL}">登录</a>`);
    if (url === FORM_URL) return html(`<div id="sm2publicKey">${publicKey}</div>`);
    if (url.endsWith('/check')) return html('<div id="msg_note">您的用户名或密码不正确，请重试！</div>');
    throw new Error(`unexpected ${url}`);
  };
  const outcome = await bootstrapTrust({
    userId: '2024000001', password: 'wrong', fingerprint: 'f'.repeat(32), fetchImpl,
  });
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.code, 'bad-credential');
  assert.match(outcome.message, /不正确/);
});

test('受信设备达上限：返回 device-limit', async () => {
  const fetchImpl = await makeFetchWithFingerLimit();
  const outcome = await bootstrapTrust({
    userId: '2024000001', password: 'p', fingerprint: 'f'.repeat(32),
    fetchImpl, onChallenge: async () => '111111',
  });
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.code, 'device-limit');
});

async function makeFetchWithFingerLimit() {
  const base = makeFetch([]);
  return async (input, init) => {
    const url = input.toString();
    if (url.endsWith('/saveFinger')) return json({ result: 'failed', msg: '受信设备数量已达上限' });
    return base(input, init);
  };
}
