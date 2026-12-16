import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultConfig, resolveConfig } from '../src/config.ts';
import { buildTools } from '../src/tools/index.ts';

const byName = (tools) => new Map(tools.map((tool) => [tool.name, tool]));

test('thu_search：跳过已关闭的功能，显式指定已关闭范围时报错', async () => {
  const called = [];
  const service = {
    async getNotices() { called.push('notices'); return []; },
    async getHomework() {
      called.push('homework');
      return [{ id: 'hw1', courseId: 'c1', courseName: '操作系统', title: 'Lab1', deadline: '2026-12-20T15:59:00Z', submitted: false, graded: false }];
    },
    async getFiles() { called.push('files'); return []; },
  };
  const config = resolveConfig({ features: { timetable: false, notices: false, homework: true, files: false } });
  const tools = byName(buildTools(service, config));
  const search = tools.get('thu_search');

  const res = await search.execute({ query: 'lab' });
  assert.deepEqual(called, ['homework']);
  assert.equal(res.total, 1);
  await assert.rejects(() => search.execute({ query: 'lab', scope: 'notices' }), /已关闭.*公告/);
});

test('thu_download：拒绝已关闭来源，时间范围 dry-run 不重复拼接大写扩展名', async () => {
  const service = {
    async getFiles() {
      return [{ id: 'f1', courseId: 'c1', courseName: '计网', title: 'Lab1.PDF', fileType: 'pdf', size: '1.0M', rawSize: 1024 * 1024, uploadTime: '2026-12-10T08:00:00Z' }];
    },
  };
  const config = resolveConfig({ features: { timetable: false, notices: false, homework: false, files: true } });
  const download = byName(buildTools(service, config)).get('thu_download');

  await assert.rejects(() => download.execute({ source: 'notice-attachment', id: 'n1', dryRun: true }), /已关闭.*公告/);

  const plan = await download.execute({
    source: 'course-file',
    since: '2026-12-01',
    until: '2026-12-31',
    directory: 'slides',
    dryRun: true,
  });
  assert.equal(plan.count, 1);
  assert.equal(plan.items[0].name, 'Lab1.PDF');
});

test('thu_homework_detail：渲染批改评语、评分附件大小与参考答案附件', async () => {
  const service = {
    async getHomeworkDetail() {
      return {
        id: 'hw1',
        courseId: 'c1',
        courseName: '数据结构',
        title: 'PA1',
        deadline: '2026-12-20T15:59:00Z',
        submitted: true,
        graded: true,
        grade: '98',
        gradedBy: '助教甲',
        gradeContent: '实现清晰',
        gradeAttachment: { name: 'feedback.pdf', size: '120K' },
        answerContent: '见附件',
        answerAttachment: { name: 'solution.pdf', size: '512K' },
      };
    },
  };
  const detailTool = byName(buildTools(service, defaultConfig)).get('thu_homework_detail');
  const data = await detailTool.execute({ homeworkId: 'hw1', courseId: 'c1' });
  const rendered = detailTool.output.render({}, data)[0].text;
  assert.match(rendered, /评语：\n实现清晰/);
  assert.match(rendered, /评分附件：feedback\.pdf（120K）/);
  assert.match(rendered, /参考答案：\n见附件/);
  assert.match(rendered, /参考答案附件：solution\.pdf（512K）/);
});

test('thu_submit_homework：正文为空时允许单独删除已提交附件，全空时仍拦截', async () => {
  const submittedCalls = [];
  const service = {
    async getHomeworkDetail() {
      return {
        id: 'hw1',
        courseId: 'c1',
        courseName: '数据结构',
        title: 'PA1',
        deadline: '2099-12-31T15:59:00Z',
        submitted: true,
        graded: false,
        submittedAttachment: { name: 'old.zip', size: '2M' },
      };
    },
    async submitHomework(homeworkId, courseId, input) {
      submittedCalls.push({ homeworkId, courseId, input });
      return { homeworkId, courseId: courseId ?? 'c1', courseName: '数据结构', title: 'PA1', contentHtml: '', removeAttachment: true };
    },
  };
  const submitTool = byName(buildTools(service, defaultConfig, {
    requestApproval: async () => true,
  })).get('thu_submit_homework');

  await assert.rejects(() => submitTool.execute({ homeworkId: 'hw1', dryRun: true }), /没有可提交的内容/);

  const preview = await submitTool.execute({ homeworkId: 'hw1', removeAttachment: true, dryRun: true });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.removeAttachment, true);

  const real = await submitTool.execute({ homeworkId: 'hw1', removeAttachment: true, dryRun: false });
  assert.equal(real.submitted, true);
  assert.equal(submittedCalls.length, 1);
  assert.equal(submittedCalls[0].input.removeAttachment, true);
});
