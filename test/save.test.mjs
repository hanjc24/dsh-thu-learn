import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { saveDownload, sanitizeDirectory, sanitizeFilename } from '../lib/save.js';

const root = join(process.cwd(), '.tmp', 'save-test');

test('文件名：去掉路径分隔符与控制字符，保留中文', () => {
  assert.equal(sanitizeFilename('第13周课件-CHAP04.1+4.2.pdf'), '第13周课件-CHAP04.1+4.2.pdf');
  assert.equal(sanitizeFilename('../../etc/passwd'), '_.._etc_passwd');
  assert.equal(sanitizeFilename('a:b*c?.pdf'), 'a_b_c_.pdf');
  assert.equal(sanitizeFilename('   '), 'download');
});

test('目录：拒绝绝对路径与 ..', () => {
  assert.equal(sanitizeDirectory('downloads/操作系统'), join('downloads', '操作系统'));
  assert.throws(() => sanitizeDirectory('/etc'), /相对/);
  assert.throws(() => sanitizeDirectory('a/../../b'), /\.\./);
});

test('写入工作区：原子落盘 + 相对路径', async () => {
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  const bytes = new TextEncoder().encode('hello');
  const saved = await saveDownload({ cwd: root, directory: 'downloads/课', filename: 'a.pdf', bytes, fallbackRoot: join(root, 'fallback') });
  assert.equal(saved.relativePath, join('downloads', '课', 'a.pdf'));
  assert.equal(saved.size, 5);
  assert.equal((await stat(saved.path)).size, 5);
});

test('同名不覆盖：追加序号', async () => {
  const bytes = new TextEncoder().encode('x');
  const first = await saveDownload({ cwd: root, directory: 'dup', filename: 'a.pdf', bytes, fallbackRoot: root });
  const second = await saveDownload({ cwd: root, directory: 'dup', filename: 'a.pdf', bytes, fallbackRoot: root });
  assert.notEqual(first.path, second.path);
  assert.match(second.name, /a \(1\)\.pdf/);
});

test('无工作区时落到兜底目录', async () => {
  const fallback = join(root, 'plugin-data');
  const saved = await saveDownload({ bytes: new Uint8Array([1, 2]), filename: 'b.bin', fallbackRoot: fallback });
  assert.equal(saved.fallback, true);
  assert.ok(saved.path.startsWith(fallback));
});

test('越界目录被拒绝', async () => {
  await assert.rejects(
    () => saveDownload({ cwd: root, directory: '../escape', filename: 'x', bytes: new Uint8Array([1]), fallbackRoot: root }),
    /\.\./,
  );
});
