/** 时间与大小过滤：边界语义必须明确（since/until 都含端点；纯日期按北京时间整天）。 */
const BEIJING = 8 * 3600_000;

export type BoundEdge = 'start' | 'end';

/**
 * 解析过滤边界：
 * - `YYYY-MM-DD`：按北京时间这一天（start = 00:00:00.000，end = 23:59:59.999）；
 * - 带偏移的 ISO 时间：直接用；
 * - 不带偏移的 ISO 时间：按北京时间。
 */
export const parseBound = (value: string | undefined, edge: BoundEdge): number | undefined => {
  if (value === undefined || value === null || String(value).trim() === '') return undefined;
  const text = String(value).trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (dateOnly) {
    const start = Date.UTC(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])) - BEIJING;
    if (Number.isNaN(start)) throw new Error(`无法解析时间：${text}`);
    return edge === 'start' ? start : start + 86_400_000 - 1;
  }
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(text);
  const normalized = hasZone ? text : `${text}+08:00`;
  const time = Date.parse(normalized);
  if (Number.isNaN(time)) throw new Error(`无法解析时间：${text}（用 YYYY-MM-DD 或带时区的 ISO 时间）`);
  return time;
};

/** 判断某个服务端时间是否落在 [since, until]（含端点）内；无法解析时视为不匹配。 */
export const withinBounds = (value: string | undefined, since?: number, until?: number): boolean => {
  if (since === undefined && until === undefined) return true;
  if (!value) return false;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return false;
  if (since !== undefined && time < since) return false;
  if (until !== undefined && time > until) return false;
  return true;
};

/** 网络学堂给的是「855K」「6.0M」「102.83KB」这类粗略描述，用于预演时估算总量。 */
export const parseSizeText = (text: string | undefined): number | undefined => {
  if (!text) return undefined;
  const match = /^([\d.]+)\s*(B|K|KB|M|MB|G|GB)?$/i.exec(text.trim());
  if (!match) return undefined;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return undefined;
  const unit = (match[2] ?? 'B').toUpperCase();
  const factor = unit.startsWith('G') ? 1024 ** 3 : unit.startsWith('M') ? 1024 ** 2 : unit.startsWith('K') ? 1024 : 1;
  return Math.round(value * factor);
};
