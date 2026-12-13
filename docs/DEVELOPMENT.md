# dsh-thu-learn 开发文档

面向改代码的人。操作步骤和约定见仓库根目录的 `AGENTS.md`；这里是结构与原理。

## 1. 架构

```
┌──────────────────────────── DSH Host（Node 进程） ────────────────────────────┐
│                                                                              │
│  src/index.ts  apply(ctx, config)                                            │
│    ├─ 启动自检（能力探测，结果进 thu_status）                                  │
│    ├─ LinkService ──┬─ trust.bootstrapTrust()   信任引导（无 thu-info）        │
│    │                ├─ LearnClient              网络学堂适配（vendor 库）      │
│    │                └─ AccountStore             ctx.credentials 记录          │
│    ├─ installRoutes  /api/dsh-thu-learn/*       关联页的 6 条路由              │
│    └─ buildTools     11 个 thu_* 工具（未关联时只有 thu_status）               │
│                                                                              │
└──────────────────────────────────────────────────────────────────────────────┘
         ▲                                    ▲
         │ connection.fetch（受认证）          │ tools.register
         │                                    │
┌────────┴─────────┐              ┌───────────┴────────────┐
│ 设置页「清华账号」 │              │ 模型（对话里的工具调用） │
└──────────────────┘              └────────────────────────┘
```

### 关联流程

```
页面 POST /link/start {userId, password, method}
  → trust: 发现 ID 表单地址（从 learn 登录页）→ 取公钥 → SM2 → POST /check
      ├─ 无 2FA        → no-second-factor
      └─ 有 2FA        → doubleAuth: FIND_APPROACHES → SEND_CODE → 页面输码 → VERITY_*
                          → saveFinger（受信设备）
  → LearnClient.login（同一指纹，免 2FA）→ 拿到 cookie jar + _csrf
  → AccountStore.write（thu-learn/account）
  → phase = linked
```

页面在等验证码时，`LinkService` 保持一个后台 promise（3 分钟 TTL），`POST /link/code` 只负责把码交回去。

### 运行期

- 每次数据调用前 `ensureReady()`：未关联直接抛引导错误；会话标记为过期就 `probe()`；
- `probe()` 失败用保存的密码**静默重登一次**，仍失败才进 `needs_attention`；
- 列表有 TTL 缓存（`cacheSeconds`，默认 300 秒），标记已读/提交会失效对应课程的缓存。

## 2. 模块职责

| 文件 | 关键点 |
|---|---|
| `link/trust.ts` | 不依赖 `@thu-info/lib`；只做“让指纹成为受信设备”，不建门户会话。错误收敛成 `bad-credential / device-limit / second-factor-rejected / form-parse / network` |
| `link/learn.ts` | `Learn2018Helper` 的薄封装：登录/恢复、课程/公告/作业/文件/考试、下载（独立 transport）、提交、标记已读；内部负责 CSRF 与缓存 |
| `link/service.ts` | 状态机（unlinked / linking / awaiting_code / linked / needs_attention）、单飞、探活、数据转发 |
| `link/store.ts` | `ctx.credentials` 的 `thu-learn/account`；启动时把旧的 `thuinfo/account` 一次性迁移过来 |
| `link/save.ts` | 目录/文件名清理、工作区包含校验、`.part` + `rename` 原子写、同名去重、dry-run 预览 |
| `tools/index.ts` | 工具定义 + 中文渲染；统一 `clean()` 成 lossless JSON；统一错误归一化 |
| `tools/filters.ts` | `since/until`（含端点，纯日期=北京整天）、`855K` 之类大小文本解析 |
| `http/routes.ts` | `connection.fetch.register` + `admit`；6 条路由，响应 `no-store` |
| `client/index.js` | `window.__ModuleLoader__.load`，注册 `settings.section`，只用 `--dsw-alias-*` 主题变量 |

## 3. 用到的 DSH 接口与降级

| 接口 | 缺失时 |
|---|---|
| `ctx.tools.register` | 必需 |
| `ctx.credentials.readRecord/modifyRecord/deleteRecord` | 必需 |
| `ctx.connection.fetch.register` + `admit` | 关联页路由不挂载，工具仍可用 |
| `ctx.get('sandboxPolicy').resolve({session}).workspaceRoot` | 下载回退 `$DSH_HOME/data/dsh-thu-learn` |
| `ctx.get('approval').request` | 提交报“没有审批服务” |

启动自检会把结果同时写日志和 `thu_status` 输出（“能力自检：全部可用 / 能力缺失：…”）。

## 4. 凭据记录

```ts
type AccountRecord = {
  version: 1
  userId: string
  password: string                      // 用户选择保存，用于静默续期
  fingerprint: string                   // 32 位 hex，受信设备标识
  deviceName: string
  linkedAt: number
  learn: { cookies: unknown; csrf: string; savedAt: number }  // tough-cookie serializeSync()
}
```

明文存于 `~/.dsh/.credentials.yaml`（0600）。这是“不主动暴露”，不是“强制隔离”——同一系统用户的进程可以读到，文档和 UI 都要如实说明。

## 5. 下载与提交

**下载**：`thu_download` 三种选择方式（`id` / `ids` / `since|until`），`dryRun` 出计划；`maxTotalMB` 默认 500，单文件 `download.maxMB` 默认 200。库的 `download(url, transport)` 负责补 `_csrf`、识别过期、重登重试；transport 自己 fetch 字节并校验大小；落盘交给 `save.ts`。

**提交**：`thu_submit_homework` 先查详情（截止/补交窗口、已有提交），`content` 缺省时沿用已提交答案（只加附件不会清空正文）；`homeworkContentHtml` 转 HTML；`ctx.approval.request` 只接 `allowed-once`；附件必须是工作区内文件，按扩展名推 MIME，`submit.maxAttachmentMB` 默认 50。

## 6. vendor 策略

`vendor/thu-learn-lib` 是 9.2.1 的源码快照（MIT，保留 LICENSE），构建时由 esbuild 直接打包（`scripts/build.mjs` 里的 alias）。相对上游有两处补丁：

1. `auth.ts`：SSO 回跳用页面返回的完整链接（现在是 `/f/`），不再硬编码 `/b/`；
2. `calendar.ts`：接受 `H:mm` 单小时，避免教务的 `9:00` 让考试开始时间变成 `undefined`。

补丁详情与重新同步步骤在 `vendor/README.md`。**不要改 npm 依赖的方式**：发布版 9.2.1 的回跳路径已经失效。

## 7. 构建与测试

```bash
npm run build   # esbuild：lib/index.js（Host）+ lib/client.js（原样拷贝）
node --test test/*.test.mjs
```

- Host 入口 `src/index.ts`，`@deepseek-ai/*` 标为 external（宿主提供）；
- 客户端**不打包**，保持模板形态；
- 单测覆盖：trust 的四个分支（mock fetch）、service 状态机、save 路径规则、filters 时间/大小语义、plugin 装配（工具/路由/inject）。

## 8. 扩展指南

**加一个只读工具**：在 `buildTools` 里加定义 → 用 `clean()` 包装返回值 → 渲染用 `formatDual` 显示时间 → 更新 README 工具表 + `test/plugin.test.mjs` 的工具名断言 → `npm run build` → `remove_bundle` + `install_bundle`。

**加配置项**：改 `src/config.ts`（schema + default + resolve）→ 在 `buildTools` 或 `apply` 读取。配置走 `cordis.patch.yml` 的 `id: thu-learn` 行。

**加客户端 UI**：改 `src/client/index.js`；文本硬编码中文（暂未接 locale 服务），样式只用 `--dsw-alias-*` 变量；`settings.section` 之外的 slot 需要先 `cordis_inspect_query` 确认 props。

## 9. 兼容性

- 测过 DSH `0.2.2-rc.5`（Node 24.19）与 `0.3.0-rc.1`；`engines.dsh` 只设下限 `>=0.2.2-rc.5`，不设上界；
- 依赖的接口在 0.1.7-rc.2 → 0.2.2-rc.5 的升级记录里没有破坏性变更（`tools.register` 只加了可选 `when`）；
- 最可能变的是 `connection.fetch` 传输层与 `sandboxPolicy.resolve`，升级时优先回归这两处；
- Desktop 未实测；其内嵌 DSH 版本必须 ≥ 0.2.2-rc.5。

## 10. 故障排查

| 现象 | 先看 |
|---|---|
| 设置页没有「清华账号」 | `thu_status` 的能力自检；插件是否 loaded；`connection.fetch` 是否存在 |
| 关联一直失败 | 状态里的 error code；`bad-credential` 多为密码/锁定；`device-limit` 去 ID 账号删旧设备 |
| 工具报“会话已失效” | `thu_status` 探活；必要时 `thu_notice` 之类触发重登；仍失败就重新关联 |
| 下载落到插件数据目录 | 能力自检里 `sandboxPolicy.resolve` 缺失；或会话没有 cwd |
| 提交被拒 | 审批未通过、已过截止/补交窗口、附件越界或超过大小上限 |
| 工具返回 `[object Object]` | 老版本 bug，已由 `describeError` 归一化；若复现，看 `ApiError.reason` |
