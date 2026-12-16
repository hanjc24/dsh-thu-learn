/** 文本与文件名辅助：无宿主依赖，供网络学堂适配层与工具层共用。 */
import * as cheerio from 'cheerio/slim';

const SAFE_LINK = /^(?:https?:\/\/|mailto:)/i;

/** 为课程文件补齐扩展名，忽略扩展名大小写避免出现 `Lab1.PDF.pdf`。 */
export const formatCourseFileName = (title: string, fileType?: string): string => {
  const cleanExt = fileType?.trim().replace(/^\.+/, '');
  if (!cleanExt) return title;
  const ext = `.${cleanExt}`;
  return title.toLowerCase().endsWith(ext.toLowerCase()) ? title : `${title}${ext}`;
};

/**
 * 网络学堂的正文是 HTML；转成可读纯文本：
 * - 去掉 script/style，保留换行与表格单元间隔；
 * - 保留 http/https/mailto 超链接地址，避免云盘/实验平台/会议链接丢失；
 * - 通过 htmlparser2/entities 完整解码命名与数字实体（不做二次解码）。
 */
export const toPlainText = (input: unknown, limit = 4000): string => {
  if (typeof input !== 'string' || input === '') return '';
  const $ = cheerio.load(input, null, false);
  $('script, style').remove();
  $('br').replaceWith('\n');
  $('a[href]').each((_index, element) => {
    const node = $(element);
    const href = (node.attr('href') ?? '').trim();
    if (!SAFE_LINK.test(href)) return;
    const label = node.text().replace(/[\s\u00a0]+/g, ' ').trim();
    if (!label) {
      node.text(href);
      return;
    }
    const norm = (value: string) => value.replace(/\/+$/, '').toLowerCase();
    const bareHref = href.replace(/^mailto:/i, '');
    if (norm(label) === norm(href) || norm(label) === norm(bareHref) || label.includes(href)) {
      node.text(label);
      return;
    }
    node.text(`${label} (${href})`);
  });
  $('td, th').after(' ');
  $('p, div, li, tr, h1, h2, h3, h4, h5, h6, blockquote').after('\n');
  const text = $.root()
    .text()
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > limit ? `${text.slice(0, limit)}\n…（正文过长，已截断）` : text;
};
