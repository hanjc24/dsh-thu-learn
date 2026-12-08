/**
 * 关联状态机。
 *
 * 职责：驱动「信任引导 → 网络学堂登录 → 持久化」，以及运行期的会话探活与静默续期。
 * 不直接碰 HTTP：页面（路由）和工具都通过这个服务读写状态。
 */
import { randomUUID } from 'node:crypto';
import type { BootstrapOptions, BootstrapOutcome } from './trust.ts';
import type { AccountRecord, ChallengeView, LinkPhase, LinkSnapshot, LinkStartInput, LinkStartResult, SessionStatus } from './types.ts';
import type { AccountStore } from './store.ts';
import type { LearnCredential, LearnPort } from './learn.ts';
import type {
  SemesterView, CourseView, NoticeView, HomeworkView, ExamView, FileView, NoticeDetailView, HomeworkDetailView,
  DownloadSource, HomeworkAttachmentKind, DownloadedResource, ResourceInfo, SubmissionInput, SubmissionOutcome,
} from './learn.ts';

export interface LinkDeps {
  trust: (options: BootstrapOptions) => Promise<BootstrapOutcome>;
  learn: LearnPort;
  store: AccountStore;
  deviceName: string;
  preferredMethod: 'wechat' | 'mobile' | 'totp';
  now?: () => number;
  /** 等待验证码的有效期 */
  codeTtlMs?: number;
  log?: (...args: unknown[]) => void;
}

interface PendingChallenge {
  view: ChallengeView;
  settle: (code: string | undefined) => void;
  timer: ReturnType<typeof setTimeout>;
}

const PHASE_ERROR_MESSAGE: Record<string, string> = {
  'bad-credential': '学号或密码不正确。',
  'device-limit': '受信设备数量已达上限，请先在统一身份认证的账号设置里删除旧设备。',
  'second-factor-rejected': '验证码不正确或已过期。',
  'form-parse': '统一身份认证页面结构变了，插件需要更新。',
  network: '网络请求失败，请检查出网与代理设置。',
  unexpected: '统一身份认证返回了无法识别的结果。',
};

const newFingerprint = (): string => randomUUID().replace(/-/g, '');

export class LinkService {
  private phase: LinkPhase = 'unlinked';
  private userId?: string;
  private displayName?: string;
  private fingerprint?: string;
  private linkedAt?: number;
  private lastCheckedAt?: number;
  private learnSession: SessionStatus = 'unknown';
  private error?: { code: string; message: string };
  private record?: AccountRecord;
  private pending?: PendingChallenge;
  private run?: Promise<BootstrapOutcome>;
  /** 关联进行中的输入（仅内存，完成后落盘） */
  private pendingInput?: LinkStartInput;
  private busy = false;
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;
  private readonly codeTtlMs: number;

  constructor(private readonly deps: LinkDeps) {
    this.now = deps.now ?? Date.now;
    this.codeTtlMs = deps.codeTtlMs ?? 3 * 60_000;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        this.deps.log?.('listener failed', error);
      }
    }
  }

  get linked(): boolean {
    return this.phase === 'linked';
  }

  snapshot(): LinkSnapshot {
    return {
      phase: this.phase,
      userId: this.userId,
      displayName: this.displayName,
      fingerprintHint: this.fingerprint?.slice(0, 8),
      linkedAt: this.linkedAt,
      lastCheckedAt: this.lastCheckedAt,
      learnSession: this.learnSession,
      challenge: this.pending?.view,
      error: this.error,
    };
  }

  private credential(): LearnCredential {
    if (!this.record) throw new Error('尚未关联清华账号');
    return { userId: this.record.userId, password: this.record.password, fingerprint: this.record.fingerprint };
  }

  /** 启动时恢复已保存的会话。失败不抛：保留记录，等第一次使用时再探活。 */
  async restore(record: AccountRecord): Promise<void> {
    this.record = record;
    this.userId = record.userId;
    this.fingerprint = record.fingerprint;
    this.linkedAt = record.linkedAt;
    try {
      await this.deps.learn.restore(this.credential(), { cookies: record.learn.cookies, csrf: record.learn.csrf });
      this.phase = 'linked';
      this.learnSession = 'unknown';
    } catch (error) {
      this.phase = 'needs_attention';
      this.error = { code: 'restore-failed', message: `会话恢复失败：${error instanceof Error ? error.message : String(error)}` };
    }
    this.emit();
  }

  /** 第一步：学号 + 密码。可能需要验证码，此时返回 awaiting_code 并保持后台等待。 */
  async start(input: LinkStartInput): Promise<LinkStartResult> {
    if (this.busy || this.phase === 'awaiting_code') throw new Error('已经有一个进行中的关联，请先完成或取消。');
    if (!input.userId || !input.password) throw new Error('学号与密码不能为空。');
    this.busy = true;
    this.phase = 'linking';
    this.error = undefined;
    this.emit();

    const fingerprint = this.fingerprint ?? newFingerprint();
    this.userId = input.userId;
    this.fingerprint = fingerprint;

    let settle: (code: string | undefined) => void = () => {};
    const codePromise = new Promise<string | undefined>((resolve) => {
      settle = resolve;
    });
    let challengeReached: (view: ChallengeView) => void = () => {};
    const challengePromise = new Promise<ChallengeView>((resolve) => {
      challengeReached = resolve;
    });

    this.pendingInput = input;
    this.run = this.deps.trust({
      userId: input.userId,
      password: input.password,
      fingerprint,
      deviceName: this.deps.deviceName,
      method: input.method ?? this.deps.preferredMethod,
      totpSecret: input.totpSecret,
      onChallenge: async (challenge) => {
        const view: ChallengeView = {
          id: `${this.now()}-${fingerprint.slice(0, 6)}`,
          method: challenge.method,
          phone: challenge.phone,
          available: challenge.available,
          expiresAt: this.now() + this.codeTtlMs,
        };
        const timer = setTimeout(() => {
          if (this.pending?.view.id === view.id) {
            this.pending = undefined;
            settle(undefined);
          }
        }, this.codeTtlMs);
        this.pending = { view, settle, timer };
        this.phase = 'awaiting_code';
        this.emit();
        challengeReached(view);
        return codePromise;
      },
    }).catch((error): BootstrapOutcome => ({
      status: 'failed',
      code: 'unexpected',
      message: error instanceof Error ? error.message : String(error),
    }));

    const first = await Promise.race([
      this.run.then((outcome) => ({ kind: 'done' as const, outcome })),
      challengePromise.then((view) => ({ kind: 'code' as const, view })),
    ]);

    if (first.kind === 'code') {
      this.busy = false;
      return { state: 'awaiting_code', challenge: first.view, snapshot: this.snapshot() };
    }

    try {
      await this.finish(first.outcome, input);
    } finally {
      this.busy = false;
    }
    const state = this.phase === 'linked' ? 'linked' : this.phase === 'linking' ? 'awaiting_code' : 'failed';
    return { state, snapshot: this.snapshot() };
  }

  /** 第二步：提交验证码。 */
  async submitCode(code: string): Promise<LinkSnapshot> {
    if (!this.pending) throw new Error('没有等待中的验证码。');
    if (!/^\d{6}$/.test(code.trim())) throw new Error('验证码应为 6 位数字。');
    const pending = this.pending;
    this.pending = undefined;
    clearTimeout(pending.timer);
    this.phase = 'linking';
    pending.settle(code.trim());
    const outcome = await this.run;
    if (!outcome) throw new Error('关联流程已丢失，请重新开始。');
    try {
      await this.finish(outcome, this.pendingInput ?? { userId: this.userId ?? '', password: '' });
    } finally {
      this.pendingInput = undefined;
      this.busy = false;
    }
    return this.snapshot();
  }

  cancel(): void {
    if (this.pending) {
      const pending = this.pending;
      this.pending = undefined;
      clearTimeout(pending.timer);
      pending.settle(undefined);
    }
    this.phase = this.record ? 'linked' : 'unlinked';
    this.emit();
  }

  async unlink(): Promise<void> {
    await this.deps.store.clear();
    this.deps.learn.reset();
    this.record = undefined;
    this.userId = undefined;
    this.fingerprint = undefined;
    this.linkedAt = undefined;
    this.phase = 'unlinked';
    this.learnSession = 'unknown';
    this.error = undefined;
    this.emit();
  }

  /** 探活：失败时用保存的密码自动续期一次。 */
  async probe(): Promise<LinkSnapshot> {
    if (this.phase !== 'linked') return this.snapshot();
    try {
      await this.deps.learn.probe();
      this.learnSession = 'ok';
      this.lastCheckedAt = this.now();
      this.error = undefined;
    } catch (error) {
      this.deps.log?.('probe failed, retrying login', error);
      try {
        await this.relogin();
        this.learnSession = 'ok';
        this.lastCheckedAt = this.now();
        this.error = undefined;
      } catch (retryError) {
        this.learnSession = 'expired';
        this.phase = 'needs_attention';
        this.error = { code: 'session-expired', message: this.friendly(retryError) };
      }
    }
    this.emit();
    return this.snapshot();
  }

  private async relogin(): Promise<void> {
    const credential = this.credential();
    const session = await this.deps.learn.login(credential);
    await this.persist(credential, session);
  }

  private async finish(outcome: BootstrapOutcome, input: LinkStartInput): Promise<void> {
    if (outcome.status === 'failed') {
      this.phase = 'unlinked';
      this.error = { code: outcome.code, message: PHASE_ERROR_MESSAGE[outcome.code] ?? outcome.message };
      this.emit();
      return;
    }
    if (!this.fingerprint) throw new Error('缺少设备指纹');
    const credential: LearnCredential = {
      userId: input.userId,
      password: input.password,
      fingerprint: this.fingerprint,
    };
    try {
      const session = await this.deps.learn.login(credential);
      await this.persist(credential, session);
      this.phase = 'linked';
      this.learnSession = 'ok';
      this.lastCheckedAt = this.now();
      this.linkedAt = this.now();
      this.error = undefined;
    } catch (error) {
      this.phase = 'unlinked';
      this.error = { code: 'learn-login-failed', message: this.friendly(error) };
    }
    this.emit();
  }

  private async persist(credential: LearnCredential, session: { cookies: unknown; csrf: string }): Promise<void> {
    const record: AccountRecord = {
      version: 1,
      userId: credential.userId,
      password: credential.password,
      fingerprint: credential.fingerprint,
      deviceName: this.deps.deviceName,
      linkedAt: this.linkedAt ?? this.now(),
      learn: { cookies: session.cookies, csrf: session.csrf, savedAt: this.now() },
    };
    await this.deps.store.write(record);
    this.record = record;
    this.userId = credential.userId;
    this.fingerprint = credential.fingerprint;
  }

  private friendly(error: unknown): string {
    if (error && typeof error === 'object' && 'reason' in error) {
      const reason = String((error as { reason: unknown }).reason);
      const map: Record<string, string> = {
        'bad credential': '网络学堂拒绝了登录（密码或设备信任可能已失效）。',
        'device not trusted': '设备不再受信，请重新完成关联。',
        'could not roam to learn.tsinghua.edu.cn': '网络学堂漫游失败，登录回跳被拒绝。',
        'network error': '网络请求失败，请检查出网与代理设置。',
      };
      return map[reason] ?? `网络学堂登录失败：${reason}`;
    }
    return error instanceof Error ? error.message : String(error);
  }

  // —— 数据访问（工具用）——
  private async ensureReady(): Promise<void> {
    if (this.phase !== 'linked') throw new Error('尚未关联清华账号，请先在「设置 → 清华账号」完成关联。');
    if (this.learnSession === 'expired') await this.probe();
    if (this.phase !== 'linked') throw new Error(this.error?.message ?? '会话已失效，请重新关联。');
  }

  async getSemester(): Promise<SemesterView> {
    await this.ensureReady();
    return this.deps.learn.getSemester();
  }

  async getCourses(): Promise<CourseView[]> {
    await this.ensureReady();
    return this.deps.learn.getCourses();
  }

  async getNotices(courseId?: string): Promise<NoticeView[]> {
    await this.ensureReady();
    return this.deps.learn.getNotices(courseId);
  }

  async getHomework(courseId?: string): Promise<HomeworkView[]> {
    await this.ensureReady();
    return this.deps.learn.getHomework(courseId);
  }

  async getExams(): Promise<{ semester: SemesterView; exams: ExamView[]; failedRanges: unknown[] }> {
    await this.ensureReady();
    return this.deps.learn.getExams();
  }

  async getFiles(courseId?: string): Promise<FileView[]> {
    await this.ensureReady();
    return this.deps.learn.getFiles(courseId);
  }

  async getNoticeDetail(noticeId: string, courseId?: string): Promise<NoticeDetailView> {
    await this.ensureReady();
    return this.deps.learn.getNoticeDetail(noticeId, courseId);
  }

  async getHomeworkDetail(homeworkId: string, courseId?: string): Promise<HomeworkDetailView> {
    await this.ensureReady();
    return this.deps.learn.getHomeworkDetail(homeworkId, courseId);
  }

  async submitHomework(homeworkId: string, courseId: string | undefined, input: SubmissionInput): Promise<SubmissionOutcome> {
    await this.ensureReady();
    return this.deps.learn.submitHomework(homeworkId, courseId, input);
  }

  async markNoticeRead(noticeId: string, courseId?: string): Promise<{ courseId: string; courseName: string; title: string }> {
    await this.ensureReady();
    return this.deps.learn.markNoticeRead(noticeId, courseId);
  }

  async resolveResourceInfo(
    source: DownloadSource,
    id: string,
    courseId: string | undefined,
    which: HomeworkAttachmentKind | undefined,
  ): Promise<ResourceInfo> {
    await this.ensureReady();
    return this.deps.learn.resolveResourceInfo(source, id, courseId, which);
  }

  async downloadResource(
    source: DownloadSource,
    id: string,
    courseId: string | undefined,
    which: HomeworkAttachmentKind | undefined,
    maxBytes: number,
  ): Promise<DownloadedResource> {
    await this.ensureReady();
    return this.deps.learn.downloadResource(source, id, courseId, which, maxBytes);
  }

}
