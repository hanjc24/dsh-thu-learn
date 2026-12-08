/** 下载落盘：只允许写进会话工作区（或插件数据目录兜底），原子写、去重、路径校验。 */
import { mkdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export interface SaveRequest {
  /** 会话工作区；缺失时落到插件数据目录 */
  cwd?: string;
  /** 相对工作区的目录，默认 downloads */
  directory?: string;
  /** 覆盖默认文件名（单段） */
  filename?: string;
  bytes: Uint8Array;
  overwrite?: boolean;
  /** 无 cwd 时的兜底根目录（插件数据目录） */
  fallbackRoot: string;
}

export interface PreviewResult {
  path: string;
  relativePath: string;
  name: string;
  fallback: boolean;
}

export interface SaveResult {
  path: string;
  /** 相对工作区的路径；兜底落盘时为绝对路径 */
  relativePath: string;
  name: string;
  size: number;
  /** 是否因为缺少会话工作区而落到了插件数据目录 */
  fallback: boolean;
}

const ILLEGAL = /[\\/:*?"<>|\u0000-\u001f]/g;

/** 单段文件名：去掉路径分隔符与控制字符，保留中文和扩展名。 */
export const sanitizeFilename = (input: string, fallback = 'download'): string => {
  const cleaned = input.replace(ILLEGAL, '_').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  const trimmed = cleaned.length > 120 ? cleaned.slice(-120) : cleaned;
  return trimmed.length > 0 ? trimmed : fallback;
};

/** 相对目录：拒绝绝对路径与 `..`；每一段单独清理。 */
export const sanitizeDirectory = (input: string | undefined, fallback = 'downloads'): string => {
  if (!input || input.trim() === '') return fallback;
  if (isAbsolute(input)) throw new Error('目录必须是相对会话工作区的路径。');
  const segments = input
    .split(/[\\/]+/)
    .filter((segment) => segment !== '' && segment !== '.')
    .map((segment) => {
      if (segment === '..') throw new Error('目录不能包含 ..。');
      return sanitizeFilename(segment, '_');
    });
  return segments.length > 0 ? segments.join(sep) : fallback;
};

/** 把一个工作区相对路径解析成绝对路径；拒绝绝对路径、.. 与越界。 */
export const resolveInside = (cwd: string, relativePath: string): string => {
  if (isAbsolute(relativePath)) throw new Error('附件路径必须是相对会话工作区的路径。');
  const base = resolve(cwd);
  const target = resolve(base, relativePath);
  if (target !== base && !target.startsWith(base + sep)) {
    throw new Error('附件路径超出了会话工作区。');
  }
  return target;
};

export const pluginDataRoot = (env: NodeJS.ProcessEnv = process.env): string => {
  const home = env.DSH_HOME && env.DSH_HOME !== '' ? env.DSH_HOME : join(homedir(), '.dsh');
  return join(home, 'data', 'dsh-thu-learn');
};

const exists = async (path: string): Promise<boolean> => {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
};

/** 同名时追加 ` (1)`、` (2)`…（扩展名之前）。 */
const uniqueName = async (directory: string, name: string): Promise<string> => {
  if (!(await exists(join(directory, name)))) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let index = 1; index < 1000; index += 1) {
    const candidate = `${stem} (${index})${ext}`;
    if (!(await exists(join(directory, candidate)))) return candidate;
  }
  throw new Error(`同名文件过多：${name}`);
};

/** 只计算落点，不写盘（dry-run 用；不处理同名去重）。 */
export const previewDownloadPath = (request: Pick<SaveRequest, 'cwd' | 'directory' | 'filename' | 'fallbackRoot'>): PreviewResult => {
  const fallback = !request.cwd;
  const base = resolve(request.cwd ?? request.fallbackRoot);
  const directory = sanitizeDirectory(request.directory);
  const dir = resolve(base, directory);
  if (dir !== base && !dir.startsWith(base + sep)) throw new Error('目标目录超出了允许的根目录。');
  const name = sanitizeFilename(request.filename ?? 'download');
  const path = resolve(dir, name);
  if (path !== base && !path.startsWith(base + sep)) throw new Error('目标路径超出了允许的根目录。');
  return { path, relativePath: fallback ? path : relative(base, path), name, fallback };
};

export async function saveDownload(request: SaveRequest): Promise<SaveResult> {
  const fallback = !request.cwd;
  const base = request.cwd ?? request.fallbackRoot;
  const directory = sanitizeDirectory(request.directory);
  const dir = resolve(base, directory);
  const baseResolved = resolve(base);
  if (dir !== baseResolved && !dir.startsWith(baseResolved + sep)) {
    throw new Error('目标目录超出了允许的根目录。');
  }
  await mkdir(dir, { recursive: true });

  const requested = sanitizeFilename(request.filename ?? 'download');
  const name = request.overwrite ? requested : await uniqueName(dir, requested);
  const target = resolve(dir, name);
  if (target !== baseResolved && !target.startsWith(baseResolved + sep)) {
    throw new Error('目标路径超出了允许的根目录。');
  }

  const temp = `${target}.part`;
  try {
    await writeFile(temp, request.bytes, { mode: 0o644 });
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }

  return {
    path: target,
    relativePath: fallback ? target : relative(baseResolved, target),
    name,
    size: request.bytes.byteLength,
    fallback,
  };
}
