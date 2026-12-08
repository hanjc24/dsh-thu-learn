/** 凭据记录：密码、指纹、会话都放在 `ctx.credentials` 的 `thu-learn/account` 里。 */
import type { AccountRecord } from './types.ts';

/** 只依赖用到的方法，便于测试时替换；key 由 DSH 的 credentialKey() 生成。 */
export interface CredentialLike {
  readRecord(key: never): Promise<{ kind: string; payload?: unknown } | undefined>;
  modifyRecord(key: never, fn: () => Promise<{ kind: 'grant'; payload: unknown } | undefined>): Promise<unknown>;
  deleteRecord(key: never): Promise<void>;
}

export interface AccountStore {
  read(): Promise<AccountRecord | undefined>;
  write(record: AccountRecord): Promise<void>;
  clear(): Promise<void>;
}

// 记录键的运行时形态就是 `<scope>/<id>`；这里不需要（也不应该）依赖凭据包本身。
// 插件原名 dsh-thuinfo，旧键 thuinfo/account 会在第一次读取时迁移过来，避免重新关联。
const RECORD_KEY = 'thu-learn/account' as never;
const LEGACY_KEY = 'thuinfo/account' as never;

const asAccount = (record: { payload?: unknown } | undefined): AccountRecord | undefined => {
  const payload = record?.payload as AccountRecord | undefined;
  if (!payload || payload.version !== 1 || typeof payload.userId !== 'string') return undefined;
  return payload;
};

export const createCredentialStore = (credentials: CredentialLike): AccountStore => {
  return {
    async read() {
      const current = asAccount(await credentials.readRecord(RECORD_KEY));
      if (current) return current;
      const legacy = asAccount(await credentials.readRecord(LEGACY_KEY));
      if (!legacy) return undefined;
      // 一次性迁移到新键，成功后删除旧键
      await credentials.modifyRecord(RECORD_KEY, async () => ({ kind: 'grant', payload: legacy }));
      await credentials.deleteRecord(LEGACY_KEY).catch(() => {});
      return legacy;
    },
    async write(payload) {
      await credentials.modifyRecord(RECORD_KEY, async () => ({ kind: 'grant', payload }));
    },
    async clear() {
      await credentials.deleteRecord(RECORD_KEY);
      await credentials.deleteRecord(LEGACY_KEY).catch(() => {});
    },
  };
};

/** 测试与 CLI 用的内存实现。 */
export const createMemoryStore = (initial?: AccountRecord): AccountStore & { peek(): AccountRecord | undefined } => {
  let current = initial;
  return {
    async read() {
      return current;
    },
    async write(record) {
      current = record;
    },
    async clear() {
      current = undefined;
    },
    peek() {
      return current;
    },
  };
};
