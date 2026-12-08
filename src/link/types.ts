/** 关联状态与凭据记录的共享类型。 */

/** 持久化的账号记录（`ctx.credentials` 里 `thuinfo/account` 的 grant payload）。 */
export interface AccountRecord {
  version: 1;
  userId: string;
  /** 用户选择保存密码，用于会话过期时静默续期 */
  password: string;
  /** 32 位 hex，受信设备标识；创建后必须一直复用 */
  fingerprint: string;
  deviceName: string;
  linkedAt: number;
  learn: {
    /** tough-cookie 的 serializeSync() 结果（JSON 安全） */
    cookies: unknown;
    csrf: string;
    savedAt: number;
  };
}

export type LinkPhase =
  | 'unlinked'
  | 'linking'
  | 'awaiting_code'
  | 'linked'
  | 'needs_attention';

export type SessionStatus = 'ok' | 'expired' | 'unknown';

export interface ChallengeView {
  id: string;
  method: 'wechat' | 'mobile' | 'totp';
  /** 脱敏手机号 */
  phone: string | null;
  available: Array<'wechat' | 'mobile' | 'totp'>;
  expiresAt: number;
}

export interface LinkSnapshot {
  phase: LinkPhase;
  userId?: string;
  displayName?: string;
  /** 指纹前 8 位，只用于展示 */
  fingerprintHint?: string;
  linkedAt?: number;
  lastCheckedAt?: number;
  learnSession: SessionStatus;
  challenge?: ChallengeView;
  error?: { code: string; message: string };
}

export interface LinkStartInput {
  userId: string;
  password: string;
  method?: 'wechat' | 'mobile' | 'totp';
  totpSecret?: string;
}

export interface LinkStartResult {
  state: 'awaiting_code' | 'linked' | 'failed';
  challenge?: ChallengeView;
  snapshot: LinkSnapshot;
}
