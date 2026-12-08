import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBound, parseSizeText, withinBounds } from '../lib/filters.js';

test('纯日期按北京时间整天，且两端都含', () => {
  const since = parseBound('2026-11-08', 'start');
  const until = parseBound('2026-11-08', 'end');
  assert.equal(new Date(since).toISOString(), '2026-11-07T16:00:00.000Z'); // 北京 11-08 00:00
  assert.equal(new Date(until).toISOString(), '2026-11-08T15:59:59.999Z'); // 北京 11-08 23:59:59.999
  assert.equal(withinBounds('2026-11-08T00:00:00+08:00', since, until), true);
  assert.equal(withinBounds('2026-11-08T23:59:00+08:00', since, until), true);
  assert.equal(withinBounds('2026-11-07T23:59:59+08:00', since, until), false);
  assert.equal(withinBounds('2026-11-09T00:00:00+08:00', since, until), false);
});

test('带偏移的 ISO 时间按原偏移解析', () => {
  const since = parseBound('2026-11-08T00:00:00Z', 'start');
  assert.equal(new Date(since).toISOString(), '2026-11-08T00:00:00.000Z');
});

test('非法时间报错', () => {
  assert.throws(() => parseBound('昨天', 'start'), /无法解析/);
});

test('大小描述解析', () => {
  assert.equal(parseSizeText('855K'), 855 * 1024);
  assert.equal(parseSizeText('6.0M'), 6 * 1024 * 1024);
  assert.equal(parseSizeText('102.83KB'), Math.round(102.83 * 1024));
  assert.equal(parseSizeText('633.57K'), Math.round(633.57 * 1024));
  assert.equal(parseSizeText('1.2GB'), Math.round(1.2 * 1024 ** 3));
  assert.equal(parseSizeText('unknown'), undefined);
});
