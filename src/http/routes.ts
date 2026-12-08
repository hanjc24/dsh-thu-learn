/** 关联页用的受认证 HTTP 路由：挂在 DSH 的 connection Fetch 通道上，不另起服务。 */
import type { LinkService } from '../link/service.ts';

type Handler = (request: Request) => Promise<Response>;

interface FetchRoute {
  path: string;
  methods: string[];
  requestBody: 'buffered' | 'streaming';
  fetch: (request: Request) => Promise<Response>;
}

interface ConnectionLike {
  fetch?: { register: (route: FetchRoute) => () => Promise<void> };
  admit?: (request: unknown) => { rejection?: 401 | 403 };
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

const readJson = async <T>(request: Request): Promise<T> => {
  try {
    return (await request.json()) as T;
  } catch {
    return {} as T;
  }
};

export function installRoutes(
  ctx: any,
  service: LinkService,
  log: (...args: unknown[]) => void,
): void {
  ctx.inject?.(['connection'], (scope: any) => {
    const connection = scope.connection as ConnectionLike | undefined;
    const carrier = connection?.fetch;
    if (!carrier?.register) {
      log('connection.fetch 不可用：关联页路由未挂载（DSH 版本过旧？）');
      return;
    }

    const guard = (request: Request): Response | undefined => {
      const admission = connection?.admit?.(request);
      if (!admission || admission.rejection !== undefined) {
        return json(admission?.rejection ?? 403, { ok: false, error: 'unauthorized' });
      }
      return undefined;
    };

    const routes: Array<{ path: string; methods: string[]; handler: Handler }> = [
      {
        path: '/api/dsh-thu-learn/status',
        methods: ['GET'],
        handler: async () => json(200, { ok: true, snapshot: service.snapshot() }),
      },
      {
        path: '/api/dsh-thu-learn/link/start',
        methods: ['POST'],
        handler: async (request) => {
          const input = await readJson<{ userId?: string; password?: string; method?: 'wechat' | 'mobile' | 'totp'; totpSecret?: string }>(request);
          if (!input.userId || !input.password) return json(400, { ok: false, error: '学号与密码不能为空' });
          try {
            const result = await service.start({
              userId: input.userId.trim(),
              password: input.password,
              method: input.method,
              totpSecret: input.totpSecret,
            });
            if (result.state === 'failed') {
              return json(400, { ok: false, error: service.snapshot().error?.message ?? '关联失败', snapshot: result.snapshot });
            }
            return json(200, { ok: true, state: result.state, challenge: result.challenge, snapshot: result.snapshot });
          } catch (error) {
            return json(409, { ok: false, error: error instanceof Error ? error.message : String(error) });
          }
        },
      },
      {
        path: '/api/dsh-thu-learn/link/code',
        methods: ['POST'],
        handler: async (request) => {
          const input = await readJson<{ code?: string }>(request);
          if (!input.code) return json(400, { ok: false, error: '缺少验证码' });
          try {
            const snapshot = await service.submitCode(input.code);
            return json(200, { ok: true, state: snapshot.phase, snapshot });
          } catch (error) {
            return json(400, { ok: false, error: error instanceof Error ? error.message : String(error) });
          }
        },
      },
      {
        path: '/api/dsh-thu-learn/link/cancel',
        methods: ['POST'],
        handler: async () => {
          service.cancel();
          return json(200, { ok: true, snapshot: service.snapshot() });
        },
      },
      {
        path: '/api/dsh-thu-learn/test',
        methods: ['POST'],
        handler: async () => json(200, { ok: true, snapshot: await service.probe() }),
      },
      {
        path: '/api/dsh-thu-learn/unlink',
        methods: ['POST'],
        handler: async () => {
          await service.unlink();
          return json(200, { ok: true, snapshot: service.snapshot() });
        },
      },
    ];

    for (const route of routes) {
      ctx.effect(() => {
        const dispose = carrier.register({
          path: route.path,
          methods: route.methods,
          requestBody: 'buffered',
          fetch: async (request: Request) => {
            const denied = guard(request);
            if (denied) return denied;
            try {
              return await route.handler(request);
            } catch (error) {
              log(`route ${route.path} failed`, error);
              return json(500, { ok: false, error: error instanceof Error ? error.message : String(error) });
            }
          },
        });
        return () => {
          void dispose();
        };
      });
    }
  });
}
