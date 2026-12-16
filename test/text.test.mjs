import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatCourseFileName, toPlainText } from '../src/link/text.ts';

test('formatCourseFileName：大小写无关补齐扩展名', () => {
  assert.equal(formatCourseFileName('第1讲', 'pdf'), '第1讲.pdf');
  assert.equal(formatCourseFileName('第1讲.pdf', 'pdf'), '第1讲.pdf');
  assert.equal(formatCourseFileName('Lab1.PDF', 'pdf'), 'Lab1.PDF');
  assert.equal(formatCourseFileName('Slides.Pptx', '.PPTX'), 'Slides.Pptx');
  assert.equal(formatCourseFileName('README', ''), 'README');
  assert.equal(formatCourseFileName('README', undefined), 'README');
});

test('toPlainText：保留 http/https/mailto 链接并避免重复拼接', () => {
  const html = [
    '<p>请访问 <a target="_blank" href="https://lab.cs.tsinghua.edu.cn/sypt?id=1&amp;tab=2"><strong>实验平台</strong></a> 提交代码。</p>',
    '<p>云盘：<a href="https://cloud.tsinghua.edu.cn/d/abc/">https://cloud.tsinghua.edu.cn/d/abc</a></p>',
    '<p>空文字链接：<a href="https://example.com/guide"></a></p>',
    '<p>联系：<a href="mailto:ta@tsinghua.edu.cn">助教邮箱</a> 或 <a href="mailto:ta@tsinghua.edu.cn">ta@tsinghua.edu.cn</a></p>',
    '<p>忽略：<a href="javascript:void(0)">按钮</a> <a href="#top">回顶部</a></p>',
  ].join('');
  const result = toPlainText(html);
  assert.match(result, /实验平台 \(https:\/\/lab\.cs\.tsinghua\.edu\.cn\/sypt\?id=1&tab=2\)/);
  assert.match(result, /云盘：https:\/\/cloud\.tsinghua\.edu\.cn\/d\/abc(?! \()/);
  assert.match(result, /空文字链接：https:\/\/example\.com\/guide/);
  assert.match(result, /助教邮箱 \(mailto:ta@tsinghua\.edu\.cn\)/);
  assert.match(result, /或 ta@tsinghua\.edu\.cn(?! \()/);
  assert.doesNotMatch(result, /javascript:/);
  assert.doesNotMatch(result, /\(#top\)/);
});

test('toPlainText：完整解码 HTML 实体且不做二次解码，不吞掉比较符号', () => {
  const html = '<script>alert(1)</script><style>.x{}</style><p>a &lt; 5 &amp; b &gt; 3，&ldquo;引号&rdquo;&nbsp;&mdash;&nbsp;&#x4e2d;&#25991; &amp;lt;raw&amp;gt;</p><p><a href="https://example.com">点击 &lt;文档&gt;</a></p>';
  const result = toPlainText(html);
  assert.equal(result, 'a < 5 & b > 3，“引号” — 中文 &lt;raw&gt;\n点击 <文档> (https://example.com)');
  assert.equal(toPlainText('x < 5 且 y > 3'), 'x < 5 且 y > 3');
});

test('toPlainText：处理表格、换行、截断与非字符串输入', () => {
  assert.equal(toPlainText('<table><tr><th>周次</th><th>内容</th></tr><tr><td>第1周</td><td>环境配置</td></tr></table>'), '周次 内容\n第1周 环境配置');
  assert.equal(toPlainText('第一行<br/>第二行'), '第一行\n第二行');
  assert.equal(toPlainText('a'.repeat(20), 10), `${'a'.repeat(10)}\n…（正文过长，已截断）`);
  assert.equal(toPlainText(null), '');
  assert.equal(toPlainText(undefined), '');
});
