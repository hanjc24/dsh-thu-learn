# AGENTS.md — dsh-thu-learn

给接手这个仓库的 agent（或未来的自己）看的操作手册。先读这一页，再动代码。

## 这是什么

DeepSeek Harness 插件，把**清华网络学堂（learn.tsinghua.edu.cn）**接进 DSH：

- 关联页（设置 → 清华账号）：学号 + 统一身份认证 → 二次认证 → 登记受信设备；
- 11 个工具：课表、考试、公告（列表/正文）、作业（列表/详情/提交）、文件、搜索、下载；
- 数据源：网络学堂 + 教务日历（考试）；**不碰门户**，不依赖 `@thu-info/lib`。

**范围是定死的**：课程与考试全覆盖；不做选课、体育场馆预约、成绩、门户通知、主动提醒、讨论/答疑/问卷/收藏。不要“顺手”加这些，除非用户明确要求。

## 常用命令

```bash
npm run build                    # esbuild → lib/
npm test                         # 单测（23 个）
```

安装/重载（**不要手改 profile 的 package.json，也不要在 profile 目录跑 pnpm**）：

```
plugin_manager install_bundle  target=<本目录绝对路径>
plugin_manager remove_bundle   target=dsh-thu-learn
```

改完代码必须 `remove_bundle` + `install_bundle` 才会加载新的 JS 代际。包名是 `dsh-thu-learn`，目录名可以不同（仓库与目录现在都叫 `dsh-thu-learn`）。

## 目录

| 路径 | 作用 |
|---|---|
| `src/index.ts` | 插件入口：`name/inject/Config/apply`、启动自检、动态注册工具、审批接线 |
| `src/config.ts` | Config schema（非敏感项） |
| `src/link/trust.ts` | 不依赖 thu-info 的信任引导（SM2、二次认证、saveFinger） |
| `src/link/learn.ts` | 网络学堂适配层（会话、缓存、列表、详情、下载、提交、标记已读） |
| `src/link/service.ts` | 关联状态机 + 会话探活 + 数据转发 |
| `src/link/store.ts` | `ctx.credentials` 记录（`thu-learn/account`，含旧键迁移） |
| `src/link/save.ts` | 下载落盘：路径校验、文件名清理、原子写、去重 |
| `src/tools/index.ts` | 11 个工具的定义与渲染 |
| `src/tools/filters.ts` | 时间/大小解析（since/until 含端点；纯日期按北京整天） |
| `src/http/routes.ts` | 关联页的 6 条路由（connection.fetch 通道） |
| `src/client/index.js` | 关联页（手写 `__ModuleLoader__.load`，不打包） |
| `vendor/thu-learn-lib/` | 网络学堂库快照 + 两处补丁（见 `vendor/README.md`） |

## 不可破坏的约定

1. **工具名统一 `thu_*`**。新增工具时，同步更新 `buildTools`、`README`、`docs/DEVELOPMENT.md` 和 `test/plugin.test.mjs`。
2. **工具返回值必须是 lossless JSON**：现有代码统一走 `clean()`（`JSON.parse(JSON.stringify(...))`）。任何 `undefined` 都会让 DSH 报 `value is not lossless JSON`。
3. **凭据键是 `thu-learn/account`**，`thuinfo/account` 只作为一次性迁移来源。改键必须同时迁移，否则用户要重新关联 + 2FA。
4. **只有作业提交需要审批**（`ctx.approval.request`，只接 `allowed-once`）。标记已读是低风险写操作，不走审批——这是用户明确要求的。
5. **下载只能写会话工作区**：cwd 来自 `sandboxPolicy.resolve({session}).workspaceRoot`；没有就回退 `$DSH_HOME/data/dsh-thu-learn` 并在结果里标注。不要用 `process.cwd()` 或猜 `Session` 结构。
6. **时间显示两栏**：`北京时间 / UTC(Z)`。计算用固定 `+08:00`，不要依赖宿主时区。
7. **客户端文件原样拷贝**，不要用 esbuild 打包 `src/client/index.js`，它必须是模板里的 `window.__ModuleLoader__.load` 形态。
8. **`engines.dsh` 只设下限 `>=0.2.2-rc.5`，不设上界**。让新的 DSH 预发布能直接装上、直接暴露问题；但每次升级 DSH 后必须跑下面的「升级 DSH 后的 3 分钟回归」，不通过就把上界加回去。

## 升级 DSH 后的 3 分钟回归

1. 安装是否通过版本门禁；
2. `thu_status` 是否显示“能力自检：全部可用”；
3. `thu_courses` 能出课表；
4. 设置页「清华账号」能打开；
5. `thu_download` 用 `dryRun: true` 能出计划。

## vendor 同步

`vendor/thu-learn-lib` 有两处本地补丁：

- `auth.ts`：SSO 回跳用页面返回的链接（`/f/`），而不是硬编码 `/b/`；
- `calendar.ts`：接受 `H:mm` 单数字小时（否则考试开始时间会丢）。

重新同步步骤写在 `vendor/README.md`。改动 vendor 后必须 `npm run build` 并重跑登录/考试冒烟。

## 改目录名（交接时）

**包名与目录名解耦**：装到 profile 的是 `package.json` 的 `name`，不是目录名。改名步骤：

1. 先 `plugin_manager remove_bundle target=dsh-thu-learn`（释放 profile 里的 link）；
2. 关闭/新建会话（当前会话的 cwd 就是旧目录，改名会让它失效）；
3. `mv <旧目录> dsh-thu-learn`（新目录名自定）；
4. 在新目录 `npm run build`，再 `install_bundle` 指向新绝对路径；
5. 凭据键 `thu-learn/account` 与目录无关，**关联不会丢**；
6. 顺手更新本文件、`README.md`、`docs/DEVELOPMENT.md` 里出现的路径。

## 验证状态

已实测：

- 关联流程（学号 + 密码 + 二次认证 → 受信设备 → 网络学堂会话）；
- 真实作业提交（审批 → 发送），纯文本和带附件两条路都走过；
- Desktop 0.2.2-rc.5：Linux 与 Windows 上都通过 npm 安装，关联和工具正常；
- DSH `0.3.0-rc.1`（2026-12-13）：能力自检五项全可用、11 个工具全部实测通过（课表 9 门 / 考试 3 场 / 公告 21 条 / 作业 42 条 / 文件 136 个 / 搜索命中 7 条）、真实下载 371 KB pptx 落到会话工作区而非回退目录、`thu_submit_homework` dry-run 与新版 `approval.request` 契约对齐、GUI 里 `settings.section` 注册为 `dsh-thu-learn`（order 60）；全程无版本豁免。

仍未覆盖：

- 会话过期后的静默重登（只验证过探活成功，没验证 cookie 失效后的自动重登）；
- 批量 / 时间范围下载（未专门回归）；
- Desktop 新版本内嵌的 DSH（npm 安装的 `0.2.2-rc.5`、`0.3.0-rc.1` 之外）；
- 国内镜像源（npmmirror）的安装路径；
- 多账号 / 多设备切换。
