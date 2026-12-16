/** 面向模型的工具：未关联时只暴露状态工具，关联后按功能开关注册数据工具。 */
import { basename } from 'node:path';
import { readFile } from 'node:fs/promises';
import type { LinkService } from '../link/service.ts';
import type { Config } from '../config.ts';
import { pluginDataRoot, previewDownloadPath, resolveInside, saveDownload } from '../link/save.ts';
import { formatCourseFileName } from '../link/text.ts';
import { parseBound, parseSizeText, withinBounds } from './filters.ts';

type ToolDefinition = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  output: { schema: Record<string, unknown>; render: (args: unknown, value: unknown) => Array<{ type: 'text'; text: string }> };
  execute: (args: unknown, exec?: unknown) => Promise<unknown>;
  timeoutMs?: number;
};

const text = (body: string) => [{ type: 'text' as const, text: body }];

/** 把网络学堂的 ApiError（普通对象）和普通异常都变成可读中文。 */
const describeError = (error: unknown): string => {
  if (error && typeof error === 'object' && 'reason' in error) {
    const reason = String((error as { reason: unknown }).reason);
    const map: Record<string, string> = {
      'network error': '网络请求失败（可能是网络或代理问题），请稍后重试。',
      'not logged in or login timeout': '网络学堂会话已失效，请重新关联或稍后重试。',
      'bad credential': '网络学堂拒绝了登录，请检查密码或设备信任。',
      'device not trusted': '设备不再受信，请重新完成关联。',
      'request timed out': '请求超时，请稍后重试。',
      'invalid response': '服务端返回了无法解析的内容，接口可能变了。',
      'unexpected status': '服务端返回了非预期状态。',
    };
    return map[reason] ?? `网络学堂请求失败：${reason}`;
  }
  if (error instanceof Error) return error.message;
  return String(error);
};

/** DSH 的规范值必须是 lossless JSON：去掉 undefined 等无法表示的值。 */
const clean = <T>(value: T): T => JSON.parse(JSON.stringify(value ?? null)) as T;

/**
 * 双时区显示：北京时间在前，UTC 用 Z 结尾的紧凑 ISO。
 * 北京时间按固定 +08:00 换算（无夏令时），例如 `2026-12-14 23:59 北京 / 2026-12-14T15:59Z`。
 */
const formatDual = (value: string | number | undefined | null): string => {
  if (value === undefined || value === null || value === '') return '未知';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const beijing = new Date(date.getTime() + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
  const utc = `${date.toISOString().slice(0, 16)}Z`;
  return `${beijing} 北京 / ${utc}`;
};

const formatBytes = (size: number): string => {
  if (!Number.isFinite(size) || size < 0) return '未知大小';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
};

const isOverdue = (deadline: string | undefined): boolean => {
  if (!deadline) return false;
  const time = new Date(deadline).getTime();
  return !Number.isNaN(time) && time < Date.now();
};
const emptyParams = { type: 'object', properties: {}, additionalProperties: false };

const describeCapabilities = (snapshot: ReturnType<LinkService['snapshot']>): string => {
  const list = (snapshot as { capabilities?: Array<{ name: string; ok: boolean; required: boolean; hint: string }> }).capabilities;
  if (!list || list.length === 0) return '';
  const missing = list.filter((item) => !item.ok);
  if (missing.length === 0) return '能力自检：全部可用';
  return `能力缺失：${missing.map((item) => `${item.name}（${item.hint}）`).join('；')}`;
};

const formatStatus = (snapshot: ReturnType<LinkService['snapshot']>): string => {
  if (snapshot.phase === 'linked') {
    const session = snapshot.learnSession === 'ok' ? '正常' : snapshot.learnSession === 'expired' ? '已过期（可自动续期失败）' : '未检查';
    const checked = snapshot.lastCheckedAt ? formatDual(snapshot.lastCheckedAt) : '—';
    const lines = [
      `清华账号：已关联（学号 ${snapshot.userId ?? '?'}）`,
      `网络学堂会话：${session}`,
      `上次检查：${checked}`,
      snapshot.error ? `最近错误：${snapshot.error.message}` : '',
    ];
    const capability = describeCapabilities(snapshot);
    if (capability) lines.push(capability);
    return lines.filter(Boolean).join('\n');
  }
  if (snapshot.phase === 'awaiting_code') {
    return `清华账号：关联中，等待${snapshot.challenge?.method === 'wechat' ? '微信' : snapshot.challenge?.method === 'totp' ? ' TOTP' : '短信'}验证码（${snapshot.challenge?.phone ?? ''}）。`;
  }
  const reason = snapshot.error ? `（${snapshot.error.message}）` : '';
  const capability = describeCapabilities(snapshot);
  return `清华账号：未关联${reason}。请在 DSH 的「设置 → 清华账号」完成关联；关联前不提供课表、公告、作业等工具。${capability ? `\n${capability}` : ''}`;
};

export interface ToolEnv {
  /** 由宿主注入：取当前工具调用所属会话的工作区根目录 */
  resolveCwd?: (exec: unknown) => string | undefined;
  /** 由宿主注入：请求用户审批；只有批准才返回 true */
  requestApproval?: (exec: unknown, reason: string) => Promise<boolean>;
  /** 由宿主注入：启动时的能力自检结果 */
  capabilities?: () => Array<{ name: string; ok: boolean; required: boolean; hint: string }>;
}

const MIME: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  zip: 'application/zip',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  mp4: 'video/mp4',
};

const mimeOf = (path: string): string => MIME[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';

export const buildTools = (service: LinkService, config: Config, env: ToolEnv = {}): ToolDefinition[] => {
  const status: ToolDefinition = {
    name: 'thu_status',
    description:
      'Read the Tsinghua account link state: whether the account is linked, the Web Learning session status, and any pending second-factor challenge. It refreshes the session state when it was never checked or checked over a minute ago, which may silently renew an expired session. Use it when a Tsinghua tool is missing or reports a session problem.',
    parameters: emptyParams,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => text(formatStatus(value as ReturnType<LinkService['snapshot']>)),
    },
    timeoutMs: 10_000,
    async execute() {
      const current = { ...service.snapshot(), capabilities: env.capabilities?.() ?? [] };
      const stale = current.lastCheckedAt === undefined || Date.now() - current.lastCheckedAt > 60_000;
      if (current.phase === 'linked' && (current.learnSession === 'unknown' || stale)) {
        return clean({ ...(await service.probe()), capabilities: env.capabilities?.() ?? [] });
      }
      return clean(current);
    },
  };

  const tools: ToolDefinition[] = [status];
  const { timetable, notices, homework, files } = config.features;
  if (!timetable && !notices && !homework && !files) return tools;

  if (timetable) {
    tools.push({
      name: 'thu_courses',
      description:
        'List the courses of the current semester with teacher and weekly meeting times (weekday, period, weeks, room). Use it for questions about the timetable; it reads only the linked Web Learning account.',
      parameters: emptyParams,
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          const data = value as { semester: { id: string }; courses: Array<{ id: string; name: string; teacher?: string; meetings: string[] }> };
          const lines = [`${data.semester.id} 共 ${data.courses.length} 门课：`];
          for (const course of data.courses) {
            lines.push(`- ${course.name}${course.teacher ? `（${course.teacher}）` : ''}${course.meetings.length ? `：${course.meetings.join('；')}` : ''} id=${course.id}`);
          }
          return text(lines.join('\n'));
        },
      },
      timeoutMs: 90_000,
      async execute() {
        const [semester, courses] = await Promise.all([service.getSemester(), service.getCourses()]);
        return clean({ semester, courses });
      },
    });
  }

  if (config.features.notices) {
    tools.push({
      name: 'thu_notices',
      description:
        'List Web Learning course notices, newest first. Optional courseId limits it to one course; unreadOnly keeps only notices not read yet; limit defaults to 20. since/until filter by publish time, both bounds inclusive; a bare YYYY-MM-DD means that whole Beijing day.',
      parameters: {
        type: 'object',
        properties: {
          courseId: { type: 'string', description: 'Course id from thu_courses.' },
          unreadOnly: { type: 'boolean', description: 'Only notices not marked read.' },
          since: { type: 'string', description: 'Inclusive lower bound (publish time): YYYY-MM-DD or ISO time with an offset.' },
          until: { type: 'string', description: 'Inclusive upper bound (publish time): YYYY-MM-DD or ISO time with an offset.' },
          limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum rows (default 20).' },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          const data = value as { total: number; since?: string | null; until?: string | null; notices: Array<{ id: string; courseName: string; title: string; publishTime?: string; hasRead: boolean; attachment?: string }> };
          const filter = data.since || data.until ? `（发布时间 ${data.since ?? '不限'} ~ ${data.until ?? '不限'}，含端点）` : '';
          if (!data.notices.length) return text(`没有符合条件的公告${filter}。`);
          const lines = [`共 ${data.total} 条${filter}（显示 ${data.notices.length} 条）：`];
          for (const notice of data.notices) {
            const flags = [notice.hasRead ? '已读' : '未读', notice.attachment ? `附件：${notice.attachment}` : ''].filter(Boolean).join('，');
            lines.push(`- [${notice.courseName}] ${notice.title}（${formatDual(notice.publishTime)}，${flags}） id=${notice.id}`);
          }
          return text(lines.join('\n'));
        },
      },
      timeoutMs: 120_000,
      async execute(args) {
        const input = (args ?? {}) as { courseId?: string; unreadOnly?: boolean; limit?: number; since?: string; until?: string };
        const since = parseBound(input.since, 'start');
        const until = parseBound(input.until, 'end');
        const all = await service.getNotices(input.courseId);
        const filtered = all
          .filter((notice) => withinBounds(notice.publishTime, since, until))
          .filter((notice) => (input.unreadOnly ? !notice.hasRead : true));
        return clean({ total: filtered.length, since: input.since ?? null, until: input.until ?? null, notices: filtered.slice(0, input.limit ?? 20) });
      },
    });
  }

  if (config.features.homework) {
    tools.push({
      name: 'thu_homework',
      description:
        'List Web Learning homework with deadline and submission/grading state, earliest deadline first. Optional courseId limits it to one course; pendingOnly keeps unsubmitted items; dueWithinDays keeps deadlines within that many days; limit defaults to 20.',
      parameters: {
        type: 'object',
        properties: {
          courseId: { type: 'string', description: 'Course id from thu_courses.' },
          pendingOnly: { type: 'boolean', description: 'Only homework not submitted yet.' },
          dueWithinDays: { type: 'number', minimum: 0, description: 'Only deadlines within this many days from now.' },
          limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum rows (default 20).' },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          const data = value as { total: number; homework: Array<{ id: string; courseName: string; title: string; deadline?: string; submitted: boolean; graded: boolean; grade?: string }> };
          if (!data.homework.length) return text('没有符合条件的作业。');
          const lines = [`共 ${data.total} 条（显示 ${data.homework.length} 条）：`];
          for (const item of data.homework) {
            const state = item.graded
              ? `已评分${item.grade ? `（${item.grade}）` : ''}`
              : item.submitted
                ? '已提交'
                : isOverdue(item.deadline) ? '已过期未交' : '未提交';
            const late = item.lateDeadline ? `，补交至 ${formatDual(item.lateDeadline)}` : '';
            lines.push(`- [${item.courseName}] ${item.title}（截止 ${formatDual(item.deadline)}${late}，${state}） id=${item.id}`);
          }
          return text(lines.join('\n'));
        },
      },
      timeoutMs: 120_000,
      async execute(args) {
        const input = (args ?? {}) as { courseId?: string; pendingOnly?: boolean; dueWithinDays?: number; limit?: number };
        let items = await service.getHomework(input.courseId);
        if (input.pendingOnly) items = items.filter((item) => !item.submitted);
        if (input.dueWithinDays !== undefined) {
          const now = Date.now();
          const until = now + input.dueWithinDays * 86_400_000;
          items = items.filter((item) => {
            const time = item.deadline ? new Date(item.deadline).getTime() : Number.NaN;
            return Number.isFinite(time) && time >= now && time <= until;
          });
        }
        return clean({ total: items.length, homework: items.slice(0, input.limit ?? 20) });
      },
    });
  }

  // 考试安排：来自教务日历，和课表同源，始终随“课表”开关提供
  if (config.features.timetable) {
    tools.push({
      name: 'thu_exams',
      description:
        'List the final-exam arrangements of the current semester: course, start and end (Beijing time and UTC), and room. Read from the registrar calendar, so it may take a few seconds; failed ranges mean part of the semester could not be read.',
      parameters: emptyParams,
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          const data = value as { semester: { id: string }; exams: Array<{ courseName: string; locations: string[]; start?: string; end?: string }>; failedRanges: unknown[] };
          if (!data.exams.length) return text(`${data.semester.id}：没有查到考试安排。`);
          const lines = [`${data.semester.id} 共 ${data.exams.length} 场考试：`];
          for (const exam of data.exams) {
            const range = exam.start && exam.end
              ? `${formatDual(exam.start)} ~ ${formatDual(exam.end)}`
              : exam.end
                ? `开始时间未提供 ~ ${formatDual(exam.end)}`
                : formatDual(exam.start);
            const rooms = exam.locations.length ? `，${exam.locations.join('、')}` : '';
            lines.push(`- ${exam.courseName}（${range}${rooms}）`);
          }
          if (data.failedRanges.length) lines.push(`注意：有 ${data.failedRanges.length} 个时间段没读到，结果可能不完整。`);
          return text(lines.join('\n'));
        },
      },
      timeoutMs: 180_000,
      async execute() {
        return clean(await service.getExams());
      },
    });
  }

  // 跨公告/作业/文件的本地搜索（列表有缓存，首次会扫一遍所有课程）
  const searchableScopes: Array<'notices' | 'homework' | 'files'> = [];
  if (notices) searchableScopes.push('notices');
  if (homework) searchableScopes.push('homework');
  if (files) searchableScopes.push('files');

  if (searchableScopes.length > 0) {
    tools.push({
      name: 'thu_search',
      description:
        'Search Web Learning notices, homework, and files by keyword across the current semester. scope defaults to all; courseId narrows it; since/until filter by each item\'s own time (publish time, deadline, upload time; both bounds inclusive, a bare YYYY-MM-DD means that whole Beijing day). Matches notice title/publisher/attachment, homework title, and file title/category. Results carry type, id, course and time so a detail or download tool can follow up.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Keyword, case-insensitive.' },
          scope: { type: 'string', enum: ['all', ...searchableScopes], description: 'What to search; default all.' },
          courseId: { type: 'string', description: 'Narrow the search to one course.' },
          since: { type: 'string', description: 'Inclusive lower bound on the item time.' },
          until: { type: 'string', description: 'Inclusive upper bound on the item time.' },
          limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum matches (default 20).' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          const data = value as { query: string; scope: string; total: number; matches: Array<{ type: string; courseName: string; title: string; time?: string; extra?: string; id: string }> };
          const label: Record<string, string> = { notice: '公告', homework: '作业', file: '文件' };
          if (!data.matches.length) return text(`没有找到匹配「${data.query}」的内容（范围：${data.scope}）。`);
          const lines = [`匹配「${data.query}」共 ${data.total} 条（显示 ${data.matches.length} 条）：`];
          for (const match of data.matches) {
            const meta = [match.time ? formatDual(match.time) : '', match.extra].filter(Boolean).join('，');
            lines.push(`- [${label[match.type] ?? match.type}] ${match.courseName} · ${match.title}${meta ? `（${meta}）` : ''} id=${match.id}`);
          }
          return text(lines.join('\n'));
        },
      },
      timeoutMs: 180_000,
      async execute(args) {
        const input = (args ?? {}) as {
          query: string;
          scope?: 'all' | 'notices' | 'homework' | 'files';
          courseId?: string;
          since?: string;
          until?: string;
          limit?: number;
        };
        const query = String(input.query ?? '').trim();
        if (!query) throw new Error('搜索词不能为空。');
        const needle = query.toLowerCase();
        const scope = input.scope ?? 'all';
        if (scope !== 'all' && !searchableScopes.includes(scope)) {
          const scopeLabel: Record<'notices' | 'homework' | 'files', string> = {
            notices: '公告',
            homework: '作业',
            files: '课程文件',
          };
          throw new Error(`当前配置已关闭「${scopeLabel[scope] ?? scope}」功能，无法搜索该范围。`);
        }
        const since = parseBound(input.since, 'start');
        const until = parseBound(input.until, 'end');
        type Match = { type: 'notice' | 'homework' | 'file'; id: string; courseId: string; courseName: string; title: string; time?: string; extra?: string };
        const matches: Match[] = [];
        if (notices && (scope === 'all' || scope === 'notices')) {
          for (const notice of await service.getNotices(input.courseId)) {
            if (!withinBounds(notice.publishTime, since, until)) continue;
            const haystack = [notice.title, notice.publisher, notice.attachment, notice.courseName].join(' ').toLowerCase();
            if (!haystack.includes(needle)) continue;
            matches.push({ type: 'notice', id: notice.id, courseId: notice.courseId, courseName: notice.courseName, title: notice.title, time: notice.publishTime, extra: notice.hasRead ? '已读' : '未读' });
          }
        }
        if (homework && (scope === 'all' || scope === 'homework')) {
          for (const item of await service.getHomework(input.courseId)) {
            if (!withinBounds(item.deadline, since, until)) continue;
            const haystack = [item.title, item.courseName].join(' ').toLowerCase();
            if (!haystack.includes(needle)) continue;
            matches.push({ type: 'homework', id: item.id, courseId: item.courseId, courseName: item.courseName, title: item.title, time: item.deadline, extra: item.submitted ? '已提交' : '未提交' });
          }
        }
        if (files && (scope === 'all' || scope === 'files')) {
          for (const file of await service.getFiles(input.courseId)) {
            if (!withinBounds(file.uploadTime, since, until)) continue;
            const haystack = [file.title, file.courseName, file.category?.title].join(' ').toLowerCase();
            if (!haystack.includes(needle)) continue;
            matches.push({ type: 'file', id: file.id, courseId: file.courseId, courseName: file.courseName, title: file.title, time: file.uploadTime, extra: file.category?.title });
          }
        }
        matches.sort((a, b) => String(b.time ?? '').localeCompare(String(a.time ?? '')));
        return clean({ query, scope, total: matches.length, matches: matches.slice(0, input.limit ?? 20) });
      },
    });
  }

  // 下载：id / ids / 时间范围三选一；dryRun 先出计划，确认后再执行
  const downloadSources: Array<'course-file' | 'notice-attachment' | 'homework-attachment'> = [];
  if (files) downloadSources.push('course-file');
  if (notices) downloadSources.push('notice-attachment');
  if (homework) downloadSources.push('homework-attachment');

  if (downloadSources.length > 0) {
    tools.push({
      name: 'thu_download',
      description:
        'Download Web Learning assets into a directory of the session workspace. Select exactly one of: id (one file), ids (a list), or since/until (a time range, both bounds inclusive; a bare YYYY-MM-DD means that whole Beijing day). Set dryRun true to get the plan — names, sizes, target paths — without downloading, then call again with dryRun false to execute. Batch calls must name directory; a known total above maxTotalMB is refused with the plan. The time range filters course files by upload time and notice attachments by publish time; homework attachments need ids.',
      parameters: {
        type: 'object',
        properties: {
          source: { type: 'string', enum: downloadSources },
          id: { type: 'string', description: 'One fileId / noticeId / homeworkId.' },
          ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 50, description: 'Several ids of the same source.' },
          since: { type: 'string', description: 'Inclusive lower bound: YYYY-MM-DD (the whole Beijing day) or ISO time with an offset.' },
          until: { type: 'string', description: 'Inclusive upper bound: YYYY-MM-DD (the whole Beijing day) or ISO time with an offset.' },
          courseId: { type: 'string', description: 'Narrow the scan to one course.' },
          which: { type: 'string', enum: ['assignment', 'submitted', 'grade', 'answer'], description: 'Homework attachment kind; default assignment.' },
          directory: { type: 'string', description: 'Target directory relative to the session workspace; required for ids or a time range.' },
          filename: { type: 'string', description: 'Saved name; only with id.' },
          overwrite: { type: 'boolean', description: 'Replace existing files instead of adding a numbered suffix.' },
          markRead: { type: 'boolean', description: 'For notice attachments, mark the notice read after a successful download (default true).' },
          dryRun: { type: 'boolean', description: 'Return the plan without downloading.' },
          maxTotalMB: { type: 'number', minimum: 1, description: 'Refuse the call when the known total exceeds this (default 500).' },
        },
        required: ['source'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          const data = value as {
            dryRun: boolean; directory: string; count: number; totalBytes: number; unknownSizes: number;
            saved?: number; failed?: number;
            items: Array<{ id: string; name?: string; course?: string; status: string; sizeBytes?: number; sizeText?: string; relativePath?: string; error?: string }>;
          };
          const size = (item: { sizeBytes?: number; sizeText?: string }): string =>
            item.sizeBytes !== undefined ? formatBytes(item.sizeBytes) : item.sizeText ?? '大小未知';
          if (data.dryRun) {
            const lines = [`将下载 ${data.count} 个文件到 ${data.directory}/，已知总量 ${formatBytes(data.totalBytes)}${data.unknownSizes ? `（${data.unknownSizes} 个大小未知）` : ''}：`];
            for (const item of data.items) {
              lines.push(`- ${item.course ? `[${item.course}] ` : ''}${item.name ?? item.id}（${size(item)}）→ ${item.relativePath}`);
            }
            lines.push('确认后把 dryRun 设为 false 再调用一次。');
            return text(lines.join('\n'));
          }
          const marked = (data as { markedRead?: number }).markedRead ? `，已标记 ${(data as { markedRead?: number }).markedRead} 条公告为已读` : '';
          const lines = [`完成：已保存 ${data.saved ?? 0} 个，失败 ${data.failed ?? 0} 个（${formatBytes(data.totalBytes)}）${marked}：`];
          for (const item of data.items) {
            if (item.status === 'saved') lines.push(`- ${item.relativePath}（${size(item)}）`);
            else lines.push(`- ${item.course ? `[${item.course}] ` : ''}${item.name ?? item.id}：失败 ${item.error ?? '未知错误'}`);
          }
          return text(lines.join('\n'));
        },
      },
      timeoutMs: 600_000,
      async execute(args, exec) {
        const input = (args ?? {}) as {
          source: 'course-file' | 'notice-attachment' | 'homework-attachment';
          id?: string;
          ids?: string[];
          since?: string;
          until?: string;
          courseId?: string;
          which?: 'assignment' | 'submitted' | 'grade' | 'answer';
          directory?: string;
          filename?: string;
          overwrite?: boolean;
          markRead?: boolean;
          dryRun?: boolean;
          maxTotalMB?: number;
        };
        if (!downloadSources.includes(input.source)) {
          const sourceLabel: Record<'course-file' | 'notice-attachment' | 'homework-attachment', string> = {
            'course-file': '课程文件',
            'notice-attachment': '公告',
            'homework-attachment': '作业',
          };
          throw new Error(`当前配置已关闭「${sourceLabel[input.source] ?? input.source}」功能，无法下载该类资源。`);
        }
        const hasId = typeof input.id === 'string' && input.id !== '';
        const hasIds = Array.isArray(input.ids) && input.ids.length > 0;
        const hasRange = Boolean(input.since ?? input.until);
        if ([hasId, hasIds, hasRange].filter(Boolean).length !== 1) {
          throw new Error('id、ids、since/until 三者必须且只能给一个。');
        }
        if (input.filename && !hasId) throw new Error('filename 只能与 id 一起使用。');
        if (hasRange && input.source === 'homework-attachment') {
          throw new Error('作业附件不支持按时间筛选，请用 ids 指定。');
        }
        if ((hasIds || hasRange) && !input.directory) {
          throw new Error('批量下载必须指定 directory（避免一次倒进默认目录）。');
        }
        const since = parseBound(input.since, 'start');
        const until = parseBound(input.until, 'end');
        const cwd = env.resolveCwd?.(exec);
        const directory = input.directory ?? config.download.defaultDir;
        const maxTotalBytes = (input.maxTotalMB ?? 500) * 1024 * 1024;

        type Candidate = { id: string; name?: string; sizeText?: string; rawSize?: number; courseName?: string };
        let candidates: Candidate[] = [];
        if (hasId) {
          candidates = [{ id: input.id as string }];
        } else if (hasIds) {
          candidates = (input.ids as string[]).map((id) => ({ id }));
        } else if (input.source === 'course-file') {
          const filesList = await service.getFiles(input.courseId);
          candidates = filesList
            .filter((file) => withinBounds(file.uploadTime, since, until))
            .map((file) => ({
              id: file.id,
              name: formatCourseFileName(file.title, file.fileType),
              sizeText: file.size,
              rawSize: file.rawSize,
              courseName: file.courseName,
            }));
        } else {
          const noticesList = await service.getNotices(input.courseId);
          candidates = noticesList
            .filter((notice) => Boolean(notice.attachment) && withinBounds(notice.publishTime, since, until))
            .map((notice) => ({ id: notice.id, name: notice.attachment, courseName: notice.courseName }));
        }
        if (candidates.length === 0) throw new Error('没有符合条件的资源。');
        if (candidates.length > 50) throw new Error(`一次最多 50 个，当前 ${candidates.length} 个；请收窄范围或分批。`);

        const resolved: Candidate[] = [];
        for (const candidate of candidates) {
          if (candidate.name && (candidate.rawSize !== undefined || candidate.sizeText !== undefined)) {
            resolved.push(candidate);
            continue;
          }
          const info = await service.resolveResourceInfo(input.source, candidate.id, input.courseId, input.which);
          resolved.push({ ...candidate, ...info });
        }

        const knownTotal = resolved.reduce((sum, item) => sum + (item.rawSize ?? parseSizeText(item.sizeText) ?? 0), 0);
        const unknownSizes = resolved.filter((item) => item.rawSize === undefined && parseSizeText(item.sizeText) === undefined).length;
        if (knownTotal > maxTotalBytes) {
          throw new Error(`预计已知总量 ${formatBytes(knownTotal)} 超过 maxTotalMB=${input.maxTotalMB ?? 500}；请收窄范围，或调高上限后重试。`);
        }

        if (input.dryRun) {
          const items = resolved.map((item) => {
            const preview = previewDownloadPath({
              cwd,
              directory,
              filename: hasId ? (input.filename ?? item.name) : item.name,
              fallbackRoot: pluginDataRoot(),
            });
            return {
              id: item.id,
              name: item.name,
              course: item.courseName,
              sizeBytes: item.rawSize,
              sizeText: item.sizeText,
              relativePath: preview.relativePath,
              status: 'planned',
            };
          });
          return clean({ dryRun: true, source: input.source, directory, count: resolved.length, totalBytes: knownTotal, unknownSizes, items });
        }

        const items: Array<Record<string, unknown>> = [];
        let saved = 0;
        let failed = 0;
        let totalBytes = 0;
        let markedRead = 0;
        for (const item of resolved) {
          try {
            const resource = await service.downloadResource(input.source, item.id, input.courseId, input.which, config.download.maxMB * 1024 * 1024);
            const written = await saveDownload({
              cwd,
              directory,
              filename: hasId ? (input.filename ?? resource.name) : resource.name,
              bytes: resource.bytes,
              overwrite: input.overwrite,
              fallbackRoot: pluginDataRoot(),
            });
            saved += 1;
            totalBytes += written.size;
            let didMark = false;
            if (input.source === 'notice-attachment' && config.download.autoMarkReadOnDownload && input.markRead !== false) {
              try {
                await service.markNoticeRead(item.id, input.courseId);
                didMark = true;
                markedRead += 1;
              } catch {
                // 标记已读失败不影响下载结果
              }
            }
            items.push({ id: item.id, name: written.name, course: resource.courseName, sizeBytes: written.size, relativePath: written.relativePath, status: 'saved', markedRead: didMark });
          } catch (error) {
            failed += 1;
            items.push({ id: item.id, name: item.name, course: item.courseName, status: 'failed', error: error instanceof Error ? error.message : String(error) });
          }
        }
        return clean({ dryRun: false, source: input.source, directory, count: resolved.length, saved, failed, totalBytes, unknownSizes, markedRead, items });
      },
    });
  }

  // 作业提交：写操作。dryRun 预演；真提交前请求审批（只认 allowed-once）。
  if (homework) {
    tools.push({
      name: 'thu_submit_homework',
      description:
        'Submit or replace the answer of one Web Learning homework. content is plain text, converted to the answer HTML, and replaces the whole answer; omit it to keep the existing answer. attachmentPath is a file inside the session workspace and is uploaded as the homework attachment (one file, as the site allows); it can be sent with or without content. removeAttachment deletes the submitted attachment. This is an irreversible write: set dryRun true to preview, and the real call asks the user for approval before sending. It refuses once the deadline (and any late-submission window) has passed.',
      parameters: {
        type: 'object',
        properties: {
          homeworkId: { type: 'string', description: 'Homework id from thu_homework.' },
          courseId: { type: 'string', description: 'Course id, to avoid scanning every course.' },
          content: { type: 'string', description: 'Plain-text answer; replaces the whole answer when given.' },
          attachmentPath: { type: 'string', description: 'Attachment path relative to the session workspace.' },
          removeAttachment: { type: 'boolean', description: 'Delete the currently submitted attachment.' },
          dryRun: { type: 'boolean', description: 'Preview only; no approval request and no submission.' },
        },
        required: ['homeworkId'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          const data = value as {
            dryRun: boolean; courseName: string; title: string; deadline?: string; lateDeadline?: string;
            contentDescription: string; attachment?: { name: string; size: number }; removeAttachment: boolean; submitted?: boolean;
          };
          const lines = [`${data.dryRun ? '将提交' : '已提交'}：[${data.courseName}] ${data.title}`];
          lines.push(`截止：${formatDual(data.deadline)}${data.lateDeadline ? `（补交至 ${formatDual(data.lateDeadline)}）` : ''}`);
          lines.push(`内容：${data.contentDescription}`);
          if (data.attachment) lines.push(`附件：${data.attachment.name}（${formatBytes(data.attachment.size)}）`);
          if (data.removeAttachment) lines.push('将删除已提交的附件');
          if (data.dryRun) lines.push('确认后把 dryRun 设为 false 再调用一次，届时会请求审批。');
          return text(lines.join('\n'));
        },
      },
      timeoutMs: 300_000,
      async execute(args, exec) {
        const input = (args ?? {}) as {
          homeworkId: string;
          courseId?: string;
          content?: string;
          attachmentPath?: string;
          removeAttachment?: boolean;
          dryRun?: boolean;
        };
        const cwd = env.resolveCwd?.(exec);
        if (input.attachmentPath && !cwd) throw new Error('无法确定会话工作区，不能读取附件。');
        const detail = await service.getHomeworkDetail(input.homeworkId, input.courseId);
        const hardDeadline = detail.lateDeadline ?? detail.deadline;
        if (hardDeadline && new Date(hardDeadline).getTime() < Date.now()) {
          throw new Error(`已过截止时间（${formatDual(hardDeadline)}），服务器会拒绝提交。`);
        }
        if (input.content === undefined && !detail.submittedContent && !input.attachmentPath && !input.removeAttachment) {
          throw new Error('没有可提交的内容：请提供 content、attachmentPath 或 removeAttachment。');
        }

        let attachment: { filename: string; bytes: Uint8Array; type: string } | undefined;
        if (input.attachmentPath) {
          const absolute = resolveInside(cwd as string, input.attachmentPath);
          const bytes = await readFile(absolute);
          if (bytes.byteLength > config.submit.maxAttachmentMB * 1024 * 1024) {
            throw new Error(`附件超过 ${config.submit.maxAttachmentMB}MB 上限。`);
          }
          attachment = { filename: basename(absolute), bytes: new Uint8Array(bytes), type: mimeOf(absolute) };
        }

        const contentDescription = input.content === undefined
          ? detail.submittedContent ? '沿用已提交的答案' : '空'
          : `${input.content.length} 个字（整体替换）`;
        const base = {
          dryRun: input.dryRun === true,
          courseName: detail.courseName,
          title: detail.title,
          deadline: detail.deadline,
          lateDeadline: detail.lateDeadline,
          contentDescription,
          attachment: attachment ? { name: attachment.filename, size: attachment.bytes.byteLength } : undefined,
          removeAttachment: input.removeAttachment === true,
        };
        if (input.dryRun) return clean(base);

        const reason = [
          `提交作业：[${detail.courseName}] ${detail.title}`,
          `截止：${formatDual(detail.deadline)}${detail.lateDeadline ? `（补交至 ${formatDual(detail.lateDeadline)}）` : ''}`,
          `内容：${contentDescription}`,
          attachment ? `附件：${attachment.filename}（${formatBytes(attachment.bytes.byteLength)}）` : '',
          input.removeAttachment ? '将删除已提交的附件' : '',
          '这会替换服务器上已提交的答案，且不可撤销。',
        ].filter(Boolean).join('\n');
        const approved = await env.requestApproval?.(exec, reason);
        if (!approved) throw new Error('提交未获批准。');

        await service.submitHomework(input.homeworkId, input.courseId, {
          content: input.content,
          attachment,
          removeAttachment: input.removeAttachment,
        });
        return clean({ ...base, dryRun: false, submitted: true });
      },
    });
  }

  if (config.features.files) {
    tools.push({
      name: 'thu_files',
      description:
        'List course files published on Web Learning (title, size, type, upload time), newest first. Optional courseId limits it to one course; limit defaults to 30. since/until filter by upload time, both bounds inclusive; a bare YYYY-MM-DD means that whole Beijing day. File contents are not downloaded.',
      parameters: {
        type: 'object',
        properties: {
          courseId: { type: 'string', description: 'Course id from thu_courses.' },
          since: { type: 'string', description: 'Inclusive lower bound (upload time): YYYY-MM-DD or ISO time with an offset.' },
          until: { type: 'string', description: 'Inclusive upper bound (upload time): YYYY-MM-DD or ISO time with an offset.' },
          category: { type: 'string', description: 'Keep only files in this category, matched by category title or id (case-insensitive).' },
          limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Maximum rows (default 30).' },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          const data = value as { total: number; since?: string | null; until?: string | null; category?: string | null; files: Array<{ id: string; courseName: string; title: string; size?: string; fileType?: string; uploadTime?: string; category?: { title: string } }> };
          const filter = [
            data.since || data.until ? `上传时间 ${data.since ?? '不限'} ~ ${data.until ?? '不限'}（含端点）` : '',
            data.category ? `分类 ${data.category}` : '',
          ].filter(Boolean).join('；');
          const suffix = filter ? `（${filter}）` : '';
          if (!data.files.length) return text(`没有符合条件的文件${suffix}。`);
          const lines = [`共 ${data.total} 个文件${suffix}（显示 ${data.files.length} 个）：`];
          for (const file of data.files) {
            const meta = [file.category?.title, file.size, file.fileType, file.uploadTime ? formatDual(file.uploadTime) : undefined].filter(Boolean).join('，');
            lines.push(`- [${file.courseName}] ${file.title}${meta ? `（${meta}）` : ''} id=${file.id}`);
          }
          return text(lines.join('\n'));
        },
      },
      timeoutMs: 120_000,
      async execute(args) {
        const input = (args ?? {}) as { courseId?: string; limit?: number; since?: string; until?: string; category?: string };
        const since = parseBound(input.since, 'start');
        const until = parseBound(input.until, 'end');
        const needle = input.category?.trim().toLowerCase();
        const all = await service.getFiles(input.courseId);
        const filtered = all
          .filter((file) => withinBounds(file.uploadTime, since, until))
          .filter((file) => !needle || (file.category?.title ?? '').toLowerCase().includes(needle) || file.category?.id === needle);
        return clean({
          total: filtered.length,
          since: input.since ?? null,
          until: input.until ?? null,
          category: input.category ?? null,
          files: filtered.slice(0, input.limit ?? 30),
        });
      },
    });
  }

  if (config.features.notices) {
    tools.push({
      name: 'thu_notice',
      description:
        'Read one notice in full: body text (trimmed when very long), publisher, publish time, and attachment name/size. Pass noticeId from thu_notices; courseId narrows the lookup and avoids scanning every course.',
      parameters: {
        type: 'object',
        properties: {
          noticeId: { type: 'string', description: 'Notice id from thu_notices.' },
          courseId: { type: 'string', description: 'Course id, when known.' },
          markRead: { type: 'boolean', description: 'Mark the notice read after reading it (default false).' },
        },
        required: ['noticeId'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          const data = value as { courseName: string; title: string; publisher?: string; publishTime?: string; attachmentDetail?: { name: string; size?: string }; content: string };
          const meta = [data.publisher, data.publishTime ? formatDual(data.publishTime) : undefined].filter(Boolean).join('，');
          const attachment = data.attachmentDetail ? `\n附件：${data.attachmentDetail.name}${data.attachmentDetail.size ? `（${data.attachmentDetail.size}）` : ''}` : '';
          const marked = (data as { markedRead?: boolean }).markedRead ? '（已标记为已读）' : '';
          return text(`[${data.courseName}] ${data.title}${meta ? `（${meta}）` : ''}${marked}\n\n${data.content || '（正文为空）'}${attachment}`);
        },
      },
      timeoutMs: 120_000,
      async execute(args) {
        const input = (args ?? {}) as { noticeId: string; courseId?: string; markRead?: boolean };
        const detail = await service.getNoticeDetail(input.noticeId, input.courseId);
        if (input.markRead) {
          await service.markNoticeRead(input.noticeId, input.courseId ?? detail.courseId);
          return clean({ ...detail, hasRead: true, markedRead: true });
        }
        return clean(detail);
      },
    });
  }

  if (config.features.homework) {
    tools.push({
      name: 'thu_homework_detail',
      description:
        'Read one homework in full: requirements, attachment, my submitted content and attachment, and grading/feedback. Pass homeworkId from thu_homework; courseId narrows the lookup and avoids scanning every course.',
      parameters: {
        type: 'object',
        properties: {
          homeworkId: { type: 'string', description: 'Homework id from thu_homework.' },
          courseId: { type: 'string', description: 'Course id, when known.' },
        },
        required: ['homeworkId'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => {
          const data = value as {
            courseName: string; title: string; deadline?: string; lateDeadline?: string; submitted: boolean; graded: boolean; grade?: string; gradedBy?: string;
            description?: string; attachment?: { name: string; size?: string }; submittedContent?: string; submittedAttachment?: { name: string; size?: string };
            answerContent?: string; answerAttachment?: { name: string; size?: string }; gradeContent?: string; gradeAttachment?: { name: string; size?: string };
          };
          const lines = [`[${data.courseName}] ${data.title}`];
          lines.push(`截止：${formatDual(data.deadline)}${data.lateDeadline ? `（补交至 ${formatDual(data.lateDeadline)}）` : ''}`);
          lines.push(`状态：${data.graded ? `已评分${data.grade ? `（${data.grade}）` : ''}` : data.submitted ? '已提交' : '未提交'}${data.gradedBy ? `，评阅 ${data.gradedBy}` : ''}`);
          if (data.attachment) lines.push(`作业附件：${data.attachment.name}${data.attachment.size ? `（${data.attachment.size}）` : ''}`);
          if (data.description) lines.push('', '要求：', data.description);
          if (data.submittedContent) lines.push('', '我的提交：', data.submittedContent);
          if (data.submittedAttachment) lines.push(`提交附件：${data.submittedAttachment.name}${data.submittedAttachment.size ? `（${data.submittedAttachment.size}）` : ''}`);
          if (data.gradeContent) lines.push('', '评语：', data.gradeContent);
          if (data.gradeAttachment) lines.push(`评分附件：${data.gradeAttachment.name}${data.gradeAttachment.size ? `（${data.gradeAttachment.size}）` : ''}`);
          if (data.answerContent) lines.push('', '参考答案：', data.answerContent);
          if (data.answerAttachment) lines.push(`参考答案附件：${data.answerAttachment.name}${data.answerAttachment.size ? `（${data.answerAttachment.size}）` : ''}`);
          return text(lines.join('\n'));
        },
      },
      timeoutMs: 120_000,
      async execute(args) {
        const input = (args ?? {}) as { homeworkId: string; courseId?: string };
        return clean(await service.getHomeworkDetail(input.homeworkId, input.courseId));
      },
    });
  }

  // 统一把底层错误转成可读文本（网络学堂的错误是普通对象，直接抛会显示成 [object Object]）
  return tools.map((tool) => ({
    ...tool,
    async execute(args: unknown, exec?: unknown): Promise<unknown> {
      try {
        return await tool.execute(args, exec);
      } catch (error) {
        throw new Error(describeError(error));
      }
    },
  }));
};
