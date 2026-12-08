/** 插件配置：只放非敏感项；密码/会话一律走 ctx.credentials。 */
import Schema from '@deepseek-ai/schemastery';

export interface Config {
  /** 受信设备列表里显示的名字 */
  deviceName: string;
  /** 列表类数据的缓存秒数 */
  cacheSeconds: number;
  /** 二次认证的默认方式；不可用时按微信 → 短信 → TOTP 回退 */
  preferredSecondFactor: 'wechat' | 'mobile' | 'totp';
  download: {
    /** 单文件大小上限（MB） */
    maxMB: number;
    /** 未指定目录时的默认目录（相对会话工作区） */
    defaultDir: string;
    /** 下载公告附件后自动把该公告标记为已读 */
    autoMarkReadOnDownload: boolean;
  };
  submit: {
    /** 提交作业的附件大小上限（MB） */
    maxAttachmentMB: number;
  };
  features: {
    /** 课表（来自网络学堂的课程时间地点） */
    timetable: boolean;
    /** 公告 */
    notices: boolean;
    /** 作业 */
    homework: boolean;
    /** 课程文件 */
    files: boolean;
  };
}

export const Config: Schema<Config> = Schema.object({
  deviceName: Schema.string().default('DSH'),
  cacheSeconds: Schema.number().min(30).default(300),
  preferredSecondFactor: Schema.union(['wechat', 'mobile', 'totp']).default('wechat'),
  download: Schema.object({
    maxMB: Schema.number().min(1).default(200),
    defaultDir: Schema.string().default('downloads'),
    autoMarkReadOnDownload: Schema.boolean().default(true),
  }).default({ maxMB: 200, defaultDir: 'downloads', autoMarkReadOnDownload: true }),
  submit: Schema.object({
    maxAttachmentMB: Schema.number().min(1).default(50),
  }).default({ maxAttachmentMB: 50 }),
  features: Schema.object({
    timetable: Schema.boolean().default(true),
    notices: Schema.boolean().default(true),
    homework: Schema.boolean().default(true),
    files: Schema.boolean().default(true),
  }).default({ timetable: true, notices: true, homework: true, files: true }),
});

export const defaultConfig: Config = {
  deviceName: 'DSH',
  cacheSeconds: 300,
  preferredSecondFactor: 'wechat',
  download: { maxMB: 200, defaultDir: 'downloads', autoMarkReadOnDownload: true },
  submit: { maxAttachmentMB: 50 },
  features: { timetable: true, notices: true, homework: true, files: true },
};

export const resolveConfig = (raw: Partial<Config> | undefined): Config => ({
  ...defaultConfig,
  ...raw,
  download: { ...defaultConfig.download, ...(raw?.download ?? {}) },
  submit: { ...defaultConfig.submit, ...(raw?.submit ?? {}) },
  features: { ...defaultConfig.features, ...(raw?.features ?? {}) },
});
