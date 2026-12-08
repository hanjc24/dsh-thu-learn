/**
 * dsh-thu-learn —— 清华网络学堂插件（Host 半身）。
 *
 * 关联页与工具共用同一个 LinkService：未关联时只暴露 `thu_status`，
 * 关联成功后按配置注册课表/公告/作业工具。
 */
import { Config, resolveConfig, type Config as ConfigShape } from './config.ts';
import { LinkService } from './link/service.ts';
import { createCredentialStore } from './link/store.ts';
import { LearnClient } from './link/learn.ts';
import { bootstrapTrust } from './link/trust.ts';
import { installRoutes } from './http/routes.ts';
import { buildTools } from './tools/index.ts';

export const name = 'thu-learn';
export const inject = ['tools', 'credentials'];
export { Config };

export function apply(ctx: any, rawConfig?: Partial<ConfigShape>): void {
  const config = resolveConfig(rawConfig);
  const log = (...args: unknown[]): void => {
    try {
      ctx.logger?.info?.(args.map((arg) => (typeof arg === 'string' ? arg : String(arg))).join(' '));
    } catch {
      // 日志不可用不影响功能
    }
  };

  // 启动自检：缺哪些能力、影响什么，一条条写进日志（不阻塞加载）
  const checkCapabilities = (): Array<{ name: string; ok: boolean; required: boolean; hint: string }> => {
    const connection = ctx.get?.('connection') as { fetch?: { register?: unknown } } | undefined;
    const sandbox = ctx.get?.('sandboxPolicy') as { resolve?: unknown } | undefined;
    const approval = ctx.get?.('approval') as { request?: unknown } | undefined;
    const checks: Array<{ name: string; ok: boolean; required: boolean; hint: string }> = [
      { name: 'tools.register', ok: typeof ctx.tools?.register === 'function', required: true, hint: '所有工具都无法注册' },
      {
        name: 'credentials.readRecord/modifyRecord',
        ok: typeof ctx.credentials?.readRecord === 'function' && typeof ctx.credentials?.modifyRecord === 'function',
        required: true,
        hint: '无法保存或恢复关联',
      },
      { name: 'connection.fetch.register', ok: typeof connection?.fetch?.register === 'function', required: false, hint: '设置页的关联路由不会挂载' },
      { name: 'sandboxPolicy.resolve', ok: typeof sandbox?.resolve === 'function', required: false, hint: '下载无法定位会话工作区，会回退到插件数据目录' },
      { name: 'approval.request', ok: typeof approval?.request === 'function', required: false, hint: '作业提交会被拒绝' },
    ];
    const missing = checks.filter((check) => !check.ok);
    if (missing.length === 0) {
      log('能力自检通过（tools/credentials/connection/sandboxPolicy/approval）');
    } else {
      for (const item of missing) {
        log(`能力自检：缺少${item.required ? '必需' : '可选'}的 ${item.name} —— ${item.hint}`);
      }
    }
    return checks;
  };

  // 会话工作区：和 fs/bash 工具同一来源，避免自己猜 Session 结构
  const resolveCwd = (exec: unknown): string | undefined => {
    try {
      const session = (exec as { agent?: { session?: unknown } } | undefined)?.agent?.session;
      const policy = ctx.get?.('sandboxPolicy') as
        | { resolve?: (request?: { session?: unknown }) => { workspaceRoot?: string } }
        | undefined;
      const root = policy?.resolve?.(session ? { session } : {})?.workspaceRoot;
      return typeof root === 'string' && root !== '' ? root : undefined;
    } catch {
      return undefined;
    }
  };

  // 写操作审批：只认 allowed-once；没有审批服务的部署直接拒绝提交
  const requestApproval = async (exec: unknown, reason: string): Promise<boolean> => {
    const approval = ctx.get?.('approval') as
      | { request?: (request: { agent?: unknown; toolName: string; callId?: string; reason: string; signal?: AbortSignal }) => Promise<string> }
      | undefined;
    if (!approval?.request) throw new Error('当前部署没有审批服务，无法提交作业。');
    const context = exec as { agent?: unknown; callId?: string; signal?: AbortSignal } | undefined;
    const outcome = await approval.request({
      agent: context?.agent,
      toolName: 'thu_submit_homework',
      callId: context?.callId,
      reason,
      signal: context?.signal,
    });
    return outcome === 'allowed-once';
  };

  const store = createCredentialStore(ctx.credentials);
  const learn = new LearnClient();
  learn.setCacheTtl(Math.max(0, config.cacheSeconds) * 1000);
  const service = new LinkService({
    trust: bootstrapTrust,
    learn,
    store,
    deviceName: config.deviceName,
    preferredMethod: config.preferredSecondFactor,
    log,
  });

  const capabilities = checkCapabilities();
  installRoutes(ctx, service, log);

  let disposers: Array<() => void> = [];
  let registeredFor: 'linked' | 'unlinked' | undefined;

  const syncTools = (): void => {
    const target: 'linked' | 'unlinked' = service.linked ? 'linked' : 'unlinked';
    if (target === registeredFor) return;
    for (const dispose of disposers) {
      try {
        dispose();
      } catch {
        // 已释放的注册不应阻止其余工具
      }
    }
    disposers = [];
    for (const tool of buildTools(service, config, { resolveCwd, requestApproval, capabilities: () => capabilities })) {
      if (target === 'unlinked' && tool.name !== 'thu_status') continue;
      disposers.push(ctx.tools.register(tool));
    }
    registeredFor = target;
    log(`tools registered for ${target} state`);
  };

  service.onChange(syncTools);
  syncTools();

  // 恢复上次保存的会话；失败只记日志，状态机会在第一次使用时探活。
  void store
    .read()
    .then((record) => (record ? service.restore(record) : undefined))
    .catch((error) => log('restore failed', error));

  ctx.effect?.(() => () => {
    for (const dispose of disposers) {
      try {
        dispose();
      } catch {
        // ignore
      }
    }
    disposers = [];
  });
}
