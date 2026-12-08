/**
 * 清华统一身份认证的「设备信任引导」。
 *
 * 目的只有一个：让当前的 `fingerprint` 成为 ID 账号的受信设备。之后网络学堂
 * （`@robertying/thu-learn-lib`）用同一指纹走 SSO 时就不会再要二次认证。
 *
 * 这里不依赖 `@thu-info/lib`，也不复刻它的代码：只按观察到的请求实现「取登录表单 →
 * SM2 加密密码 → 提交 → 二次认证 → 保存受信指纹」这几步，全部是公开的 HTTP 协议。
 *
 * 不碰 WebVPN、不碰门户：除非将来要用门户数据，否则引导到这里就结束了。
 */

import { createHmac, randomUUID } from 'node:crypto';
import { sm2 } from 'sm-crypto';

const ID_ORIGIN = 'https://id.tsinghua.edu.cn';
const LEARN_LOGIN_PAGE = 'https://learn.tsinghua.edu.cn/f/login';
const DOUBLE_AUTH_URL = `${ID_ORIGIN}/b/doubleAuth/login`;
const SAVE_FINGER_URL = `${ID_ORIGIN}/b/doubleAuth/personal/saveFinger`;

export type SecondFactorMethod = 'wechat' | 'mobile' | 'totp';

export interface SecondFactorChallenge {
  /** 账号是否开通了微信二次认证 */
  hasWeChat: boolean;
  /** 脱敏后的手机号（短信二次认证），没有则为 null */
  phone: string | null;
  hasTotp: boolean;
  /** 实际可用的方式，按「推荐顺序」排列 */
  available: SecondFactorMethod[];
  /** 本次将要使用的方式（已按配置/可用性选定） */
  method: SecondFactorMethod;
}

export type TrustFailure =
  | 'bad-credential'
  | 'device-limit'
  | 'second-factor-rejected'
  | 'form-parse'
  | 'network'
  | 'unexpected';

export class TrustError extends Error {
  constructor(
    public readonly code: TrustFailure,
    message: string,
  ) {
    super(message);
    this.name = 'TrustError';
  }
}

export interface BootstrapOptions {
  userId: string;
  password: string;
  /** 32 位 hex，账号级设备标识；生成后必须持久化并始终复用 */
  fingerprint: string;
  /** 受信设备列表里显示的名字 */
  deviceName?: string;
  /** 期望的二次认证方式；不可用时按 微信 → 短信 → TOTP 回退 */
  method?: SecondFactorMethod;
  /** 有它就自动算 TOTP，不需要人工 */
  totpSecret?: string;
  /**
   * 需要人工验证码时调用；返回 6 位数字。抛错或返回 undefined 视为放弃。
   * 调用前短信/微信已经发出。
   */
  onChallenge?: (challenge: SecondFactorChallenge) => Promise<string | undefined>;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export type BootstrapOutcome =
  | { status: 'trusted'; method: SecondFactorMethod; message: string }
  | { status: 'no-second-factor'; message: string }
  | { status: 'failed'; code: TrustFailure; message: string };

interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
}

/** 够用的 cookie 罐：按 host 存取，支持 Domain/Path 匹配。 */
class CookieJar {
  private cookies: StoredCookie[] = [];

  absorb(headers: Headers, url: URL): void {
    const list = typeof (headers as { getSetCookie?: () => string[] }).getSetCookie === 'function'
      ? (headers as { getSetCookie: () => string[] }).getSetCookie()
      : (headers.get('set-cookie') ? [headers.get('set-cookie') as string] : []);
    for (const raw of list) {
      const [pair, ...attrs] = raw.split(';');
      const index = pair.indexOf('=');
      if (index <= 0) continue;
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      let domain = url.hostname;
      let path = '/';
      for (const attr of attrs) {
        const eq = attr.indexOf('=');
        const key = (eq === -1 ? attr : attr.slice(0, eq)).trim().toLowerCase();
        const val = eq === -1 ? '' : attr.slice(eq + 1).trim();
        if (key === 'domain' && val) domain = val.replace(/^\./, '');
        else if (key === 'path' && val.startsWith('/')) path = val;
      }
      this.cookies = this.cookies.filter((c) => !(c.name === name && c.domain === domain && c.path === path));
      this.cookies.push({ name, value, domain, path });
    }
  }

  header(url: URL): string {
    return this.cookies
      .filter((c) => (url.hostname === c.domain || url.hostname.endsWith(`.${c.domain}`)) && url.pathname.startsWith(c.path))
      .map((c) => `${c.name}=${c.value}`)
      .join('; ');
  }
}

const isRedirect = (status: number) => [301, 302, 303, 307, 308].includes(status);

/** 单跳请求：带 cookie、不自动跟随重定向。 */
async function fetchOnce(
  jar: CookieJar,
  impl: typeof fetch,
  url: string | URL,
  init: RequestInit = {},
  signal?: AbortSignal,
): Promise<{ response: Response; url: URL }> {
  const target = new URL(url.toString());
  const headers = new Headers(init.headers);
  const cookie = jar.header(target);
  if (cookie) headers.set('cookie', cookie);
  const response = await impl(target, {
    ...init,
    headers,
    redirect: 'manual',
    signal: signal ?? init.signal ?? null,
  });
  jar.absorb(response.headers, target);
  return { response, url: target };
}

/** 跟随重定向（最多 10 跳），POST 收到 301/302/303 时按规范降级为 GET。 */
async function fetchFollow(
  jar: CookieJar,
  impl: typeof fetch,
  url: string,
  init: RequestInit = {},
  signal?: AbortSignal,
): Promise<{ response: Response; url: URL }> {
  let current = new URL(url);
  let method = init.method ?? 'GET';
  let body = init.body ?? undefined;
  for (let hop = 0; hop < 10; hop += 1) {
    const { response } = await fetchOnce(jar, impl, current, { ...init, method, body }, signal);
    if (!isRedirect(response.status)) return { response, url: current };
    const location = response.headers.get('location');
    if (!location) return { response, url: current };
    await response.body?.cancel();
    current = new URL(location, current);
    if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
      method = 'GET';
      body = undefined;
    }
  }
  throw new TrustError('network', '登录跳转次数过多，可能是会话或网络异常。');
}

async function postForm(
  jar: CookieJar,
  impl: typeof fetch,
  url: string,
  fields: Record<string, string>,
  signal?: AbortSignal,
): Promise<{ response: Response; body: string }> {
  const { response } = await fetchOnce(jar, impl, url, { method: 'POST', body: new URLSearchParams(fields) }, signal);
  return { response, body: await response.text() };
}

async function postJson<T>(
  jar: CookieJar,
  impl: typeof fetch,
  url: string,
  fields: Record<string, string>,
  signal?: AbortSignal,
): Promise<T> {
  const { body } = await postForm(jar, impl, url, fields, signal);
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new TrustError('unexpected', `认证服务返回了非 JSON 响应：${body.slice(0, 120)}`);
  }
}

/** 从网络学堂登录页里取出当前的统一身份认证表单地址（app id 会变，不能写死）。 */
async function discoverLoginFormUrl(
  jar: CookieJar,
  impl: typeof fetch,
  signal?: AbortSignal,
): Promise<string> {
  const fallback = `${ID_ORIGIN}/do/off/ui/auth/login/form/`;
  try {
    const { response } = await fetchFollow(jar, impl, LEARN_LOGIN_PAGE, {}, signal);
    const body = await response.text();
    const match = /https:\/\/id\.tsinghua\.edu\.cn\/do\/off\/ui\/auth\/login\/form\/[0-9a-f]+\/\d+/.exec(body);
    return match ? match[0] : fallback;
  } catch {
    return fallback;
  }
}

const base32Decode = (input: string): Buffer => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of input.replace(/=+$/, '').replace(/\s/g, '').toUpperCase()) {
    const index = alphabet.indexOf(ch);
    if (index === -1) continue;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
};

/** RFC 6238 TOTP（SHA-1 / 6 位 / 30 秒），用于无人值守时自动过二次认证。 */
export const totpCode = (secret: string, digits = 6, period = 30, now = Date.now()): string => {
  const counter = Math.floor(now / 1000 / period);
  const buffer = Buffer.alloc(8);
  buffer.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buffer.writeUInt32BE(counter >>> 0, 4);
  const digest = createHmac('sha1', base32Decode(secret)).update(buffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const number = (((digest[offset] & 0x7f) << 24) | (digest[offset + 1] << 16) | (digest[offset + 2] << 8) | digest[offset + 3]) % 10 ** digits;
  return String(number).padStart(digits, '0');
};

const maskPhone = (phone: string | null): string | null => {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 7 ? `${digits.slice(0, 3)}****${digits.slice(-4)}` : phone;
};

const chooseMethod = (
  preferred: SecondFactorMethod | undefined,
  hasWeChat: boolean,
  hasPhone: boolean,
  hasTotp: boolean,
  totpSecret: string | undefined,
): SecondFactorMethod => {
  const available: SecondFactorMethod[] = [];
  if (hasWeChat) available.push('wechat');
  if (hasPhone) available.push('mobile');
  if (hasTotp) available.push('totp');
  if (totpSecret && hasTotp) return 'totp';
  if (preferred && available.includes(preferred)) return preferred;
  return available[0] ?? 'mobile';
};

/**
 * 让 `fingerprint` 成为受信设备。
 *
 * - 账号没开二次认证：返回 `no-second-factor`，不需要引导。
 * - 需要二次认证：自动算 TOTP，或通过 `onChallenge` 要一次人工验证码，然后保存受信指纹。
 * - 失败：抛 `TrustError`（`bootstrapTrust` 会把它们收敛成 `failed` 结果）。
 */
export async function bootstrapTrust(options: BootstrapOptions): Promise<BootstrapOutcome> {
  const impl = options.fetchImpl ?? globalThis.fetch;
  const jar = new CookieJar();
  try {
    const formUrl = await discoverLoginFormUrl(jar, impl, options.signal);
    const { response: formResponse } = await fetchFollow(jar, impl, formUrl, {}, options.signal);
    const formHtml = await formResponse.text();
    const publicKey = /id="sm2publicKey"[^>]*>\s*([^<]+)</.exec(formHtml)?.[1]?.trim();
    if (!publicKey) {
      throw new TrustError('form-parse', '没能从统一身份认证页面取到加密公钥，页面结构可能变了。');
    }

    const { response, body } = await postForm(jar, impl, `${ID_ORIGIN}/do/off/ui/auth/login/check`, {
      i_user: options.userId,
      i_pass: `04${sm2.doEncrypt(options.password, publicKey)}`,
      singleLogin: 'on',
      fingerPrint: options.fingerprint,
      fingerGenPrint: '',
      fingerGenPrint3: '',
      i_captcha: '',
      deviceName: options.deviceName ?? 'DSH',
    }, options.signal);

    if (isRedirect(response.status)) {
      return { status: 'no-second-factor', message: '账号未启用二次认证，无需信任设备。' };
    }
    if (!body.includes('二次认证')) {
      if (body.includes('登录成功')) return { status: 'no-second-factor', message: '账号未启用二次认证，无需信任设备。' };
      const note = /id="msg_note"[^>]*>([^<]*)</.exec(body)?.[1]?.trim();
      if (note) throw new TrustError('bad-credential', note);
      throw new TrustError('unexpected', '统一身份认证返回了无法识别的页面。');
    }

    const approaches = await postJson<{ result: string; msg?: string; object?: { hasWeChatBool?: boolean; phone?: string | null; hasTotp?: boolean } }>(
      jar, impl, DOUBLE_AUTH_URL, { action: 'FIND_APPROACHES' }, options.signal,
    );
    if (approaches.result !== 'success') throw new TrustError('unexpected', approaches.msg ?? '无法获取二次认证方式。');
    const hasWeChat = approaches.object?.hasWeChatBool === true;
    const phone = approaches.object?.phone ?? null;
    const hasTotp = approaches.object?.hasTotp === true;
    const method = chooseMethod(options.method, hasWeChat, phone !== null, hasTotp, options.totpSecret);
    const available: SecondFactorMethod[] = [];
    if (hasWeChat) available.push('wechat');
    if (phone) available.push('mobile');
    if (hasTotp) available.push('totp');
    const challenge: SecondFactorChallenge = { hasWeChat, phone: maskPhone(phone), hasTotp, available, method };

    const sent = await postJson<{ result: string; msg?: string }>(jar, impl, DOUBLE_AUTH_URL, { action: 'SEND_CODE', type: method }, options.signal);
    if (sent.result !== 'success') throw new TrustError('unexpected', sent.msg ?? '验证码发送失败。');

    const code = options.totpSecret && method === 'totp'
      ? totpCode(options.totpSecret)
      : await options.onChallenge?.(challenge);
    if (!code) throw new TrustError('second-factor-rejected', '未提供二次认证验证码。');

    const verified = await postJson<{ result: string; msg?: string }>(
      jar, impl, DOUBLE_AUTH_URL,
      { action: method === 'totp' ? 'VERITY_TOTP_CODE' : 'VERITY_CODE', vericode: code },
      options.signal,
    );
    if (verified.result !== 'success') throw new TrustError('second-factor-rejected', verified.msg ?? '验证码不正确。');

    const saved = await postJson<{ result: string; msg?: string }>(jar, impl, SAVE_FINGER_URL, {
      fingerprint: options.fingerprint,
      deviceName: options.deviceName ?? 'DSH',
      radioVal: '是',
    }, options.signal);
    if (saved.result !== 'success') {
      const message = saved.msg ?? '保存受信设备失败。';
      if (/上限|limit/i.test(message)) throw new TrustError('device-limit', message);
      throw new TrustError('unexpected', message);
    }
    return { status: 'trusted', method, message: '已将该设备加入统一身份认证的受信设备列表。' };
  } catch (error) {
    if (error instanceof TrustError) return { status: 'failed', code: error.code, message: error.message };
    const message = error instanceof Error ? error.message : String(error);
    return { status: 'failed', code: 'network', message: `网络请求失败：${message}` };
  }
}

export const generateFingerprint = (): string => randomUUID().replace(/-/g, '');
