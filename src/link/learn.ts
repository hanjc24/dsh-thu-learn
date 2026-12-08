/** 网络学堂的数据端口：包一层 vendor 里的 thu-learn-lib，负责会话、CSRF 和模型裁剪。 */
import { Learn2018Helper, homeworkContentHtml } from '@robertying/thu-learn-lib';
import { CookieJar, cookieJarConfig } from '@robertying/thu-learn-lib/cookies';

export interface LearnCredential {
  userId: string;
  password: string;
  fingerprint: string;
}

export interface LearnSession {
  /** tough-cookie 的序列化结果，JSON 安全 */
  cookies: unknown;
  csrf: string;
}

export interface SemesterView {
  id: string;
  startDate?: string;
  endDate?: string;
}

export interface CourseView {
  id: string;
  name: string;
  teacher?: string;
  courseNumber?: string;
  /** 形如「周一 第3-4大节 1-13周 @李兆基大楼B242a」的可读文本 */
  meetings: string[];
}

export interface NoticeView {
  id: string;
  courseId: string;
  courseName: string;
  title: string;
  publisher?: string;
  publishTime?: string;
  hasRead: boolean;
  attachment?: string;
}

export interface ExamView {
  courseName: string;
  /** 同一场考试可能按教室拆成多行，合并后列出 */
  locations: string[];
  start?: string;
  end?: string;
}

export interface FileView {
  id: string;
  courseId: string;
  courseName: string;
  title: string;
  size?: string;
  /** 精确字节数（列表里有） */
  rawSize?: number;
  /** 所属分类（课件/作业/资料等），列表接口会带 */
  category?: { id: string; title: string };
  fileType?: string;
  uploadTime?: string;
}

export interface AttachmentView {
  name: string;
  size?: string;
}

export interface NoticeDetailView extends NoticeView {
  content: string;
  attachmentDetail?: AttachmentView;
}

export interface HomeworkDetailView extends HomeworkView {
  description?: string;
  attachment?: AttachmentView;
  submittedContent?: string;
  submittedAttachment?: AttachmentView;
  answerContent?: string;
  gradeContent?: string;
  gradeAttachment?: AttachmentView;
}

export type DownloadSource = 'course-file' | 'notice-attachment' | 'homework-attachment';
export type HomeworkAttachmentKind = 'assignment' | 'submitted' | 'grade' | 'answer';

export interface DownloadedResource {
  name: string;
  bytes: Uint8Array;
  courseName?: string;
  sizeText?: string;
}

export interface SubmissionInput {
  /** 纯文本答案；由库转成整段 HTML */
  content?: string;
  attachment?: { filename: string; bytes: Uint8Array; type: string };
  removeAttachment?: boolean;
}

export interface SubmissionOutcome {
  homeworkId: string;
  courseId: string;
  courseName: string;
  title: string;
  contentHtml: string;
  attachmentName?: string;
  removeAttachment: boolean;
}

export interface ResourceInfo {
  name: string;
  sizeText?: string;
  rawSize?: number;
  courseName?: string;
}

export interface HomeworkView {
  id: string;
  courseId: string;
  courseName: string;
  title: string;
  deadline?: string;
  lateDeadline?: string;
  submitted: boolean;
  graded: boolean;
  grade?: string;
  gradedBy?: string;
}

export interface LearnPort {
  login(credential: LearnCredential): Promise<LearnSession>;
  restore(credential: LearnCredential, session: LearnSession): Promise<void>;
  snapshot(): LearnSession;
  probe(): Promise<SemesterView>;
  getSemester(): Promise<SemesterView>;
  getCourses(): Promise<CourseView[]>;
  getNotices(courseId?: string): Promise<NoticeView[]>;
  getHomework(courseId?: string): Promise<HomeworkView[]>;
  getExams(): Promise<{ semester: SemesterView; exams: ExamView[]; failedRanges: unknown[] }>;
  getFiles(courseId?: string): Promise<FileView[]>;
  getNoticeDetail(noticeId: string, courseId?: string): Promise<NoticeDetailView>;
  getHomeworkDetail(homeworkId: string, courseId?: string): Promise<HomeworkDetailView>;
  submitHomework(homeworkId: string, courseId: string | undefined, input: SubmissionInput): Promise<SubmissionOutcome>;
  markNoticeRead(noticeId: string, courseId?: string): Promise<{ courseId: string; courseName: string; title: string }>;
  setCacheTtl(ms: number): void;
  resolveResourceInfo(
    source: DownloadSource,
    id: string,
    courseId: string | undefined,
    which: HomeworkAttachmentKind | undefined,
  ): Promise<ResourceInfo>;
  downloadResource(
    source: DownloadSource,
    id: string,
    courseId: string | undefined,
    which: HomeworkAttachmentKind | undefined,
    maxBytes: number,
  ): Promise<DownloadedResource>;
  reset(): void;
}

const WEEKDAY = ['一', '二', '三', '四', '五', '六', '日'];

/** 独立 transport：fetch 字节并校验大小；库负责 CSRF、过期判定与重登重试。 */
const makeTransport = (maxBytes: number) => async (request: { url: string; headers: Record<string, string> }) => {
  const response = await fetch(request.url, { headers: request.headers, redirect: 'follow' });
  const length = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(length) && length > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`文件超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限。`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > maxBytes) throw new Error(`文件超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限。`);
  return {
    status: response.status,
    url: response.url,
    size: bytes.byteLength,
    bytes,
    text: async () => new TextDecoder().decode(bytes.subarray(0, 4096)),
    discard: () => {},
  };
};

/** 网络学堂的正文是 HTML；工具里给可读文本即可。 */
const toPlainText = (input: unknown, limit = 4000): string => {
  if (typeof input !== 'string') return '';
  const text = input
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > limit ? `${text.slice(0, limit)}\n…（正文过长，已截断）` : text;
};

const attachmentOf = (file: { name?: string; size?: string } | undefined): { name: string; size?: string } | undefined =>
  file && file.name ? { name: file.name, size: file.size } : undefined;

const meetingText = (raw: string): string => {
  // 期望形如「周一第3-4节{第1-13周};周一第3-4节{第1-13周|location}」
  try {
    const text = raw
      .replace(/\{第([\d,-]+)周\}/g, ' $1周')
      .replace(/\{([^}]*)\}/g, ' @$1')
      .replace(/\s+/g, ' ')
      .trim();
    return text;
  } catch {
    return raw;
  }
};

export class LearnClient implements LearnPort {
  private jar?: CookieJar;
  private helper?: Learn2018Helper;
  private csrf = '';
  private credential?: LearnCredential;
  private cache = new Map<string, { at: number; value: unknown }>();
  private cacheTtl = 300_000;

  setCacheTtl(ms: number): void {
    this.cacheTtl = Math.max(0, ms);
  }

  private async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < this.cacheTtl) return hit.value as T;
    const value = await load();
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  private invalidate(prefix: string): void {
    for (const key of [...this.cache.keys()]) {
      if (key.startsWith(prefix)) this.cache.delete(key);
    }
  }

  private provider = () => {
    if (!this.credential) throw new Error('网络学堂未关联');
    const { userId, password, fingerprint } = this.credential;
    return { username: userId, password, fingerPrint: fingerprint };
  };

  private build(): Learn2018Helper {
    if (!this.jar) throw new Error('网络学堂未关联');
    const base = cookieJarConfig(this.jar);
    return new Learn2018Helper({
      ...base,
      provider: this.provider,
      // 下载走独立的 transport（要拿字节写盘），库需要它来补 Cookie
      cookieHeader: (url: string) => {
        try {
          return this.jar?.getCookieStringSync(url) ?? '';
        } catch {
          return '';
        }
      },
    });
  }

  async login(credential: LearnCredential): Promise<LearnSession> {
    this.reset();
    this.cache.clear();
    this.credential = credential;
    this.jar = new CookieJar();
    this.helper = this.build();
    await this.helper.login();
    this.csrf = this.helper.getCSRFToken() ?? '';
    return this.snapshot();
  }

  async restore(credential: LearnCredential, session: LearnSession): Promise<void> {
    this.cache.clear();
    this.credential = credential;
    this.jar = CookieJar.deserializeSync(session.cookies as never);
    this.helper = this.build();
    this.csrf = session.csrf;
    this.helper.setCSRFToken(session.csrf);
  }

  snapshot(): LearnSession {
    if (!this.jar) throw new Error('网络学堂未关联');
    return { cookies: this.jar.serializeSync(), csrf: this.csrf };
  }

  reset(): void {
    this.cache.clear();
    this.jar = undefined;
    this.helper = undefined;
    this.csrf = '';
    this.credential = undefined;
  }

  /** 包一层：请求让库自动续期后，CSRF 可能已经换了。 */
  private async call<T>(fn: (helper: Learn2018Helper) => Promise<T>): Promise<T> {
    if (!this.helper) throw new Error('网络学堂未关联');
    try {
      return await fn(this.helper);
    } finally {
      this.csrf = this.helper.getCSRFToken() || this.csrf;
    }
  }

  async probe(): Promise<SemesterView> {
    await this.call((h) => h.ensureSession());
    return this.getSemester();
  }

  async getSemester(): Promise<SemesterView> {
    const semester = await this.call((h) => h.getCurrentSemester());
    return { id: semester.id, startDate: semester.startDate, endDate: semester.endDate };
  }

  async getCourses(): Promise<CourseView[]> {
    const semester = await this.getSemester();
    const courses = await this.cached(`courses:${semester.id}`, () =>
      this.call((h) => h.getCourseList(semester.id, { timeAndLocation: true })));
    return courses.map((course) => ({
      id: course.id,
      name: course.name,
      teacher: course.teacherName,
      courseNumber: course.courseNumber,
      meetings: (course.timeAndLocation ?? []).map(meetingText),
    }));
  }

  private async courseNames(): Promise<Map<string, string>> {
    const courses = await this.getCourses();
    return new Map(courses.map((course) => [course.id, course.name]));
  }

  async getNotices(courseId?: string): Promise<NoticeView[]> {
    const names = await this.courseNames();
    const ids = courseId ? [courseId] : [...names.keys()];
    const result: NoticeView[] = [];
    for (const id of ids) {
      const notices = await this.cached(`notices:${id}`, () => this.call((h) => h.getNotificationList(id)));
      for (const notice of notices) {
        result.push({
          id: notice.id,
          courseId: id,
          courseName: names.get(id) ?? '',
          title: notice.title,
          publisher: notice.publisher,
          publishTime: notice.publishTime,
          hasRead: notice.hasRead,
          attachment: notice.attachmentName,
        });
      }
    }
    return result.sort((a, b) => String(b.publishTime).localeCompare(String(a.publishTime)));
  }

  /** 教务日历里的考试安排（status === '考试'）。getCalendar 接受 yyyymmdd。 */
  async getExams(): Promise<{ semester: SemesterView; exams: ExamView[]; failedRanges: unknown[] }> {
    const semester = await this.getSemester();
    if (!semester.startDate || !semester.endDate) throw new Error('无法确定学期起止日期，暂时取不到考试安排。');
    const ymd = (value: string) => value.replace(/-/g, '');
    const result = await this.call((h) => h.getCalendar(ymd(semester.startDate as string), ymd(semester.endDate as string)));
    const merged = new Map<string, ExamView>();
    for (const event of result.events) {
      if (event.status !== '考试') continue;
      // 教务日历按教室逐行给出同一场考试；同课同时间视为一场，合并教室。
      const key = `${event.courseName}|${event.start ?? ''}|${event.end ?? ''}`;
      const existing = merged.get(key);
      if (existing) {
        if (event.location && !existing.locations.includes(event.location)) existing.locations.push(event.location);
      } else {
        merged.set(key, {
          courseName: event.courseName,
          locations: event.location ? [event.location] : [],
          start: event.start,
          end: event.end,
        });
      }
    }
    const exams = [...merged.values()].sort((a, b) => String(a.start ?? a.end ?? '').localeCompare(String(b.start ?? b.end ?? '')));
    return { semester, exams, failedRanges: result.failedRanges };
  }

  async getFiles(courseId?: string): Promise<FileView[]> {
    const names = await this.courseNames();
    const ids = courseId ? [courseId] : [...names.keys()];
    const result: FileView[] = [];
    for (const id of ids) {
      const files = await this.cached(`files:${id}`, () => this.call((h) => h.getFileList(id)));
      for (const file of files) {
        result.push({
          id: file.id,
          courseId: id,
          courseName: names.get(id) ?? '',
          title: file.title,
          size: file.size,
          rawSize: file.rawSize,
          category: file.category ? { id: file.category.id, title: file.category.title } : undefined,
          fileType: file.fileType,
          uploadTime: file.uploadTime,
        });
      }
    }
    return result.sort((a, b) => String(b.uploadTime ?? '').localeCompare(String(a.uploadTime ?? '')));
  }

  async getNoticeDetail(noticeId: string, courseId?: string): Promise<NoticeDetailView> {
    const names = await this.courseNames();
    const ids = courseId ? [courseId] : [...names.keys()];
    for (const id of ids) {
      const notices = await this.cached(`notices:${id}`, () => this.call((h) => h.getNotificationList(id)));
      const found = notices.find((notice) => notice.id === noticeId);
      if (!found) continue;
      const attachment = found.attachmentName
        ? await this.call((h) => h.getNotificationAttachment(found))
        : undefined;
      return {
        id: found.id,
        courseId: id,
        courseName: names.get(id) ?? '',
        title: found.title,
        publisher: found.publisher,
        publishTime: found.publishTime,
        hasRead: found.hasRead,
        attachment: found.attachmentName,
        content: toPlainText(found.content),
        attachmentDetail: attachmentOf(attachment),
      };
    }
    throw new Error(`没有找到公告 ${noticeId}${courseId ? `（课程 ${courseId}）` : ''}。`);
  }

  async getHomeworkDetail(homeworkId: string, courseId?: string): Promise<HomeworkDetailView> {
    const names = await this.courseNames();
    const ids = courseId ? [courseId] : [...names.keys()];
    for (const id of ids) {
      const list = await this.cached(`homework:${id}`, () => this.call((h) => h.getHomeworkList(id)));
      const item = list.find((homework) => homework.id === homeworkId);
      if (!item) continue;
      const detail = await this.call((h) => h.getHomeworkDetail(item)).catch(() => undefined);
      return {
        id: item.id,
        courseId: id,
        courseName: names.get(id) ?? '',
        title: item.title,
        deadline: item.deadline,
        lateDeadline: item.lateSubmissionDeadline,
        submitted: item.submitted,
        graded: item.graded,
        grade: item.grade !== undefined ? String(item.grade) : item.gradeLevel,
        gradedBy: item.graderName,
        description: detail?.description ? toPlainText(detail.description) : undefined,
        attachment: attachmentOf(detail?.attachment),
        submittedContent: detail?.submittedContent ? toPlainText(detail.submittedContent) : undefined,
        submittedAttachment: attachmentOf(detail?.submittedAttachment),
        answerContent: detail?.answerContent ? toPlainText(detail.answerContent) : undefined,
        gradeContent: detail?.gradeContent ? toPlainText(detail.gradeContent) : undefined,
        gradeAttachment: attachmentOf(detail?.gradeAttachment),
      };
    }
    throw new Error(`没有找到作业 ${homeworkId}${courseId ? `（课程 ${courseId}）` : ''}。`);
  }

  private async resolveDownload(
    source: DownloadSource,
    id: string,
    courseId: string | undefined,
    which: HomeworkAttachmentKind | undefined,
  ): Promise<{ url: string; name: string; courseName?: string; sizeText?: string; rawSize?: number }> {
    const names = await this.courseNames();
    const ids = courseId ? [courseId] : [...names.keys()];
    for (const course of ids) {
      if (source === 'course-file') {
        const files = await this.cached(`files:${course}`, () => this.call((h) => h.getFileList(course)));
        const file = files.find((item) => item.id === id);
        if (!file) continue;
        const ext = file.fileType ? `.${file.fileType}` : '';
        const name = file.title.endsWith(ext) ? file.title : `${file.title}${ext}`;
        return { url: file.downloadUrl, name, courseName: names.get(course), sizeText: file.size, rawSize: file.rawSize };
      }
      if (source === 'notice-attachment') {
        const notices = await this.cached(`notices:${course}`, () => this.call((h) => h.getNotificationList(course)));
        const notice = notices.find((item) => item.id === id);
        if (!notice) continue;
        if (!notice.attachmentName) throw new Error('这条公告没有附件。');
        const attachment = await this.call((h) => h.getNotificationAttachment(notice));
        if (!attachment) throw new Error('公告附件信息读取失败。');
        return { url: attachment.downloadUrl, name: attachment.name, courseName: names.get(course), sizeText: attachment.size };
      }
      const list = await this.cached(`homework:${course}`, () => this.call((h) => h.getHomeworkList(course)));
      const homework = list.find((item) => item.id === id);
      if (!homework) continue;
      const detail = await this.call((h) => h.getHomeworkDetail(homework));
      const kind = which ?? 'assignment';
      const attachment = kind === 'submitted'
        ? detail.submittedAttachment
        : kind === 'grade'
          ? detail.gradeAttachment
          : kind === 'answer'
            ? detail.answerAttachment
            : detail.attachment;
      if (!attachment) throw new Error('这份作业没有该类型的附件。');
      return { url: attachment.downloadUrl, name: attachment.name, courseName: names.get(course), sizeText: attachment.size };
    }
    throw new Error(`没有找到要下载的资源（${source} ${id}）。`);
  }

  /** 下载到内存；落盘由调用方（工具层）按工作区规则处理。 */
  async downloadResource(
    source: DownloadSource,
    id: string,
    courseId: string | undefined,
    which: HomeworkAttachmentKind | undefined,
    maxBytes: number,
  ): Promise<DownloadedResource> {
    const target = await this.resolveDownload(source, id, courseId, which);
    const bytes = await this.call(async (h) => {
      const response = await h.download(target.url, makeTransport(maxBytes));
      return (response as { bytes: Uint8Array }).bytes;
    });
    return { name: target.name, bytes, courseName: target.courseName, sizeText: target.sizeText };
  }

  /**
   * 提交作业：整段答案 HTML（服务器整体替换），可带附件或删除附件。
   * 不传 `content` 时沿用已提交的答案；传了就整体替换。
   */
  async submitHomework(homeworkId: string, courseId: string | undefined, input: SubmissionInput): Promise<SubmissionOutcome> {
    const names = await this.courseNames();
    const ids = courseId ? [courseId] : [...names.keys()];
    for (const id of ids) {
      const list = await this.cached(`homework:${id}`, () => this.call((h) => h.getHomeworkList(id)));
      const item = list.find((homework) => homework.id === homeworkId);
      if (!item) continue;
      const detail = await this.call((h) => h.getHomeworkDetail(item)).catch(() => undefined);
      if (input.content === undefined && !detail?.submittedContent && !input.attachment) {
        throw new Error('没有可提交的内容：请提供 content，或先确认是否已有提交。');
      }
      const contentHtml = input.content === undefined
        ? (detail?.submittedContent ?? '')
        : homeworkContentHtml(input.content);
      await this.call((h) => h.submitHomework(homeworkId, {
        content: contentHtml,
        ...(input.attachment
          ? { attachment: { filename: input.attachment.filename, content: new Blob([input.attachment.bytes], { type: input.attachment.type }) } }
          : {}),
        removeAttachment: input.removeAttachment === true,
      }));
      this.invalidate(`homework:${id}`);
      return {
        homeworkId,
        courseId: id,
        courseName: names.get(id) ?? '',
        title: item.title,
        contentHtml,
        attachmentName: input.attachment?.filename,
        removeAttachment: input.removeAttachment === true,
      };
    }
    throw new Error(`没有找到作业 ${homeworkId}${courseId ? `（课程 ${courseId}）` : ''}。`);
  }

  /** 标记公告已读（打开公告页即可）。低风险写操作，不需要审批。 */
  async markNoticeRead(noticeId: string, courseId?: string): Promise<{ courseId: string; courseName: string; title: string }> {
    const names = await this.courseNames();
    const ids = courseId ? [courseId] : [...names.keys()];
    for (const id of ids) {
      const notices = await this.cached(`notices:${id}`, () => this.call((h) => h.getNotificationList(id)));
      const notice = notices.find((item) => item.id === noticeId);
      if (!notice) continue;
      await this.call((h) => h.markNotificationRead(notice));
      this.invalidate(`notices:${id}`);
      return { courseId: id, courseName: names.get(id) ?? '', title: notice.title };
    }
    throw new Error(`没有找到公告 ${noticeId}${courseId ? `（课程 ${courseId}）` : ''}。`);
  }

  /** 只解析元信息（名称、大小、课程），用于 dry-run 预演。 */
  async resolveResourceInfo(
    source: DownloadSource,
    id: string,
    courseId: string | undefined,
    which: HomeworkAttachmentKind | undefined,
  ): Promise<ResourceInfo> {
    const target = await this.resolveDownload(source, id, courseId, which);
    return { name: target.name, sizeText: target.sizeText, rawSize: target.rawSize, courseName: target.courseName };
  }

  async getHomework(courseId?: string): Promise<HomeworkView[]> {
    const names = await this.courseNames();
    const ids = courseId ? [courseId] : [...names.keys()];
    const result: HomeworkView[] = [];
    for (const id of ids) {
      const homework = await this.cached(`homework:${id}`, () => this.call((h) => h.getHomeworkList(id)));
      for (const item of homework) {
        result.push({
          id: item.id,
          courseId: id,
          courseName: names.get(id) ?? '',
          title: item.title,
          deadline: item.deadline,
          lateDeadline: item.lateSubmissionDeadline,
          submitted: item.submitted,
          graded: item.graded,
          grade: item.grade !== undefined ? String(item.grade) : item.gradeLevel,
          gradedBy: item.graderName,
        });
      }
    }
    return result.sort((a, b) => String(a.deadline ?? '').localeCompare(String(b.deadline ?? '')));
  }
}
