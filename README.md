# dsh-thu-learn

[![CI](https://github.com/hanjc24/dsh-thu-learn/actions/workflows/ci.yml/badge.svg)](https://github.com/hanjc24/dsh-thu-learn/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

DeepSeek Harness 插件：把清华网络学堂接进 DSH —— **课表、考试、公告、作业、文件、搜索、下载、提交**，外加一个在本机完成的清华 ID 关联页。

## 特性

- **关联页**（设置 → 清华账号）：学号 + 统一身份认证密码 → 二次认证（微信/短信/TOTP）→ 自动登记受信设备与网络学堂会话。全程不经过对话，密码与验证码不进模型上下文。
- **会话自愈**：保存的密码 + 受信指纹，会话过期自动续期一次；失败才提示重新关联。
- **只读数据**：课程与上课时间、考试安排（教务日历）、公告列表与正文、作业列表与详情、课程文件（含分类）、跨公告/作业/文件的搜索。
- **下载**：单文件、`ids` 批量、或按时间范围批量；`dryRun` 先出计划（名称、大小、目标路径），总量超限直接拒绝；落盘限定在会话工作区内，原子写、同名去重。
- **提交作业**：纯文本转 HTML、可带工作区内附件、可删附件；真提交前请求审批（只认 `allowed-once`），过期或超出补交窗口直接拒绝。
- **低风险写操作**：公告标记已读（可手动，也可在下载公告附件后自动完成），不走审批。
- **零第三方运行时依赖**：网络学堂库以快照形式 vendored 并打进 `lib/`；`@thu-info/lib` 不参与主登录，也不随包分发。

## 工具

| 工具 | 作用 |
|---|---|
| `thu_status` | 关联状态与会话健康度 |
| `thu_courses` | 当前学期课程、教师、周次/节次/教室 |
| `thu_exams` | 期末考试时间与考场（双时区） |
| `thu_notices` / `thu_notice` | 公告列表（可按时间/未读过滤）/ 正文与附件 |
| `thu_homework` / `thu_homework_detail` | 作业列表 / 要求、附件、我的提交、评分 |
| `thu_files` | 课程文件列表（可按时间、分类过滤） |
| `thu_search` | 跨公告/作业/文件的本地搜索 |
| `thu_download` | 单文件 / 批量 / 时间范围下载，支持 dry-run |
| `thu_submit_homework` | 提交或替换作业答案，需审批 |

所有时间都显示为「北京时间 / UTC」两栏；纯日期过滤按北京时间整天、两端含端点。

## 安装

要求 DSH `>=0.2.2-rc.5`（不设上界；`0.2.2-rc.5` 与 `0.3.0-rc.1` 已实测，其他版本请按 `AGENTS.md` 的回归清单自测）。版本不符时安装会被拒绝，并按提示用 `allow-version` 放行。**不要手改 profile 的 `package.json`，也不要在 profile 目录跑 pnpm。**

### 从 npm 安装

```
plugin_manager install_bundle target=dsh-thu-learn
```

或在终端里：

```bash
dsh plugin --profile web install dsh-thu-learn
```

### 从源码安装（用未发布的改动或调试时）

```bash
git clone https://github.com/hanjc24/dsh-thu-learn.git
cd dsh-thu-learn
npm install
npm run build                # 必须先构建出 lib/，插件加载的是它
```

然后在 DSH 里安装本地目录：

```
plugin_manager install_bundle target=/绝对路径/dsh-thu-learn
```

安装后在 **设置 → 插件** 确认 `dsh-thu-learn` 已启用，再到 **设置 → 清华账号** 完成关联；关联成功前只暴露 `thu_status`，关联后其余工具才会出现。

> 不要用 `install_bundle target=<git URL>` 直装：`lib/` 不在仓库里，而插件管理器默认不放行依赖的构建脚本，装出来的副本往往没有产物。也不要把本目录拷进 profile 手改依赖。

本地改完代码要重新加载：`npm run build`，然后 `remove_bundle` + `install_bundle`（同名包替换需要新的模块代际）。`npm test` 跑单测。

## 配置

在 profile 的 `cordis.patch.yml` 里用 `id: thu-learn` 覆盖整行 `config`（id 与 `cordis.patch.yml` 里插入的条目一致）：

```yaml
- id: thu-learn
  name: 'dsh-thu-learn'
  config:
    deviceName: DSH
    cacheSeconds: 300
    preferredSecondFactor: wechat   # wechat | mobile | totp
    features:
      timetable: true
      notices: true
      homework: true
      files: true
    download:
      maxMB: 200
      defaultDir: downloads
      autoMarkReadOnDownload: true
    submit:
      maxAttachmentMB: 50
```

下载与附件的上限：

- `download.maxMB`：**单个文件**的上限，默认 200（MB，最小 1）。下载前先看响应的 `Content-Length`，没有这个头就等读完再校验，超限直接失败、不落盘。
- 文件是整份读进内存再写盘的，调大 `maxMB` 前确认机器内存够用。
- 一次调用的已知总量另有上限：`thu_download` 的 `maxTotalMB` 参数，默认 500MB。
- 作业附件是独立配置：`submit.maxAttachmentMB`，默认 50MB。

## 安全

- 密码与 Cookie 存在 DSH 的凭据记录（`~/.dsh/.credentials.yaml`，0600），通过 `ctx.credentials` 读写，不进 `cordis.patch.yml`、不进环境变量、不进日志。
- 已知边界：DSH 的凭据存储是「不主动暴露」而非「强制隔离」——同一系统用户下的进程（包括 agent 的 shell）理论上可以读到该文件。插件保证的是：不出现在模型上下文、工具返回、配置与工作区里。密码是明文记录（静默续期需要它），风险与该文件的读权限等价。
- 下载只写会话工作区（无工作区时回退插件数据目录并标注）；附件只读工作区内文件。
- 提交作业不可撤销，必须经过审批；标记已读是低风险状态变更，不走审批。
- 关联时密码由浏览器发到 DSH 的 Web 接口。**远程访问 DSH 时必须用 HTTPS 反代**，否则密码在链路上是明文。
- 中间人、受信设备与残余风险的完整说明见 `SECURITY.md`。

## 开发

```bash
npm run build                      # esbuild → lib/
npm test                           # node --test test/*.test.mjs
```

- `src/link/trust.ts`：不依赖 `@thu-info/lib` 的「信任引导」（取登录表单 → SM2 → `/check` → 二次认证 → `saveFinger`）。
- `src/link/learn.ts`：网络学堂适配层（会话、缓存、下载、提交）。
- `src/link/service.ts`：关联状态机与会话探活。
- `vendor/thu-learn-lib/`：网络学堂库快照，修了 SSO 回跳路径与单数字小时（见 `vendor/README.md`）。

交接与硬约定见 `AGENTS.md`；结构、数据流与扩展方式见 `docs/DEVELOPMENT.md`。

## 定位与范围

**课程与考试全覆盖**：课表（教师/周次/节次/教室）、课程公告（列表+正文+附件）、课程文件（分类/下载）、作业（列表+详情+提交）、考试（时间+考场）。

**明确不做**：

- **选课**（CR 系统）——自己操作更稳；
- **体育场馆预约**——注意体育课本身在课表里，不做的只是场馆预约；
- **成绩**——需要门户会话，且敏感，默认不碰；
- **门户通知**——实际有用的通知都在微信群，门户公告噪音大；
- **图书馆 / 校园卡 / 校园网**——都是门户侧事务，不在“课程”范畴；
- **主动提醒**——已有企业微信、学校邮箱、learnX 三处通知；
- **讨论/答疑/问卷/收藏**——网络学堂里使用率低。

## 许可

本插件以 [MIT License](LICENSE) 发布，Copyright (c) 2026 hanjc24。

- 打包进 `lib/` 的第三方代码（`@robertying/thu-learn-lib`、`sm-crypto`、`cheerio` 等）仍适用各自的许可证，原文与版权声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。`vendor/thu-learn-lib` 的 MIT 声明保留在 `vendor/thu-learn-lib/LICENSE`。
- 不随包分发 `@thu-info/lib`（BSL），也不复制其源码。
- 本项目是非官方项目，与清华大学、网络学堂运营方均无隶属关系；「清华」「Tsinghua」仅用于说明数据来源。
