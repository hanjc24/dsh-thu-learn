/**
 * 关联页：设置 → 清华账号。
 *
 * 手写 `window.__ModuleLoader__.load` 格式（与官方模板一致），React 由宿主的模块表提供；
 * 样式只用 DSH 的主题变量，跟随明暗主题。
 */
window.__ModuleLoader__.load({
  id: 'dsh-thu-learn',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useState } = React;

    const api = async (path, init) => {
      const response = await fetch(path, {
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        ...init,
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || body.ok === false) {
        throw new Error(body.error || `请求失败（HTTP ${response.status}）`);
      }
      return body;
    };

    const color = {
      text: 'var(--dsw-alias-label-primary)',
      secondary: 'var(--dsw-alias-label-secondary)',
      border: 'var(--dsw-alias-border-l1)',
      strongBorder: 'var(--dsw-alias-border-l2)',
      layer: 'var(--dsw-alias-bg-layer-1)',
      layer2: 'var(--dsw-alias-bg-layer-2)',
      brand: 'var(--dsw-alias-brand-primary)',
      ok: 'var(--dsw-alias-state-success-primary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
      error: 'var(--dsw-alias-state-error-primary)',
      idle: 'var(--dsw-alias-state-idle-primary)',
    };

    const styles = {
      page: { display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 720, color: color.text },
      title: { fontSize: 18, fontWeight: 600, margin: 0 },
      hint: { fontSize: 13, lineHeight: 1.7, color: color.secondary, margin: 0 },
      card: {
        background: color.layer,
        border: `1px solid ${color.border}`,
        borderRadius: 12,
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      },
      cardTitle: { fontSize: 14, fontWeight: 600, margin: 0, display: 'flex', alignItems: 'center', gap: 8 },
      row: { display: 'flex', flexDirection: 'column', gap: 6 },
      label: { fontSize: 12, color: color.secondary },
      input: {
        background: color.layer2,
        border: `1px solid ${color.border}`,
        borderRadius: 8,
        padding: '8px 10px',
        color: color.text,
        fontSize: 14,
        outline: 'none',
        width: '100%',
        boxSizing: 'border-box',
      },
      select: {
        background: color.layer2,
        border: `1px solid ${color.border}`,
        borderRadius: 8,
        padding: '8px 10px',
        color: color.text,
        fontSize: 14,
        width: '100%',
        boxSizing: 'border-box',
      },
      actions: { display: 'flex', gap: 8, flexWrap: 'wrap' },
      primary: {
        // 主题里的 brand-primary 在深色下接近白色，白字会看不见；用“文字色作底、底色作字”保证对比。
        background: color.text,
        color: 'var(--dsw-alias-bg-base)',
        border: '1px solid transparent',
        borderRadius: 8,
        padding: '8px 14px',
        fontSize: 13,
        fontWeight: 600,
        cursor: 'pointer',
      },
      secondary: {
        background: color.layer2,
        color: color.text,
        border: `1px solid ${color.border}`,
        borderRadius: 8,
        padding: '8px 14px',
        fontSize: 13,
        cursor: 'pointer',
      },
      danger: {
        background: 'transparent',
        color: color.error,
        border: `1px solid ${color.error}`,
        borderRadius: 8,
        padding: '8px 14px',
        fontSize: 13,
        cursor: 'pointer',
      },
      banner: {
        background: color.layer2,
        border: `1px solid ${color.error}`,
        borderRadius: 8,
        padding: '10px 12px',
        fontSize: 13,
        color: color.error,
        lineHeight: 1.6,
      },
      dot: (tone) => ({
        width: 8,
        height: 8,
        borderRadius: 4,
        background: tone,
        display: 'inline-block',
        flex: '0 0 auto',
      }),
      statusRow: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '8px 12px',
        background: color.layer2,
        border: `1px solid ${color.border}`,
        borderRadius: 8,
      },
      statusText: { fontSize: 13, fontWeight: 600 },
      statusDetail: { fontSize: 12, color: color.secondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      kv: { display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 13 },
      kvKey: { color: color.secondary },
      kvValue: { color: color.text, textAlign: 'right', wordBreak: 'break-all' },
    };

    // 与工具输出一致：北京时间在前，UTC 用 Z 结尾（北京时间按固定 +08:00）
    const formatTime = (ms) => {
      if (!ms) return '—';
      const date = new Date(ms);
      if (Number.isNaN(date.getTime())) return String(ms);
      const beijing = new Date(date.getTime() + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
      const utc = `${date.toISOString().slice(0, 16)}Z`;
      return `${beijing} 北京 / ${utc}`;
    };

    const METHOD_TEXT = { wechat: '微信', mobile: '短信', totp: 'TOTP' };

    const STATUS_TEXT = {
      unlinked: '未关联',
      linking: '关联中',
      awaiting_code: '等待验证码',
      linked: '已关联',
      needs_attention: '需要处理',
    };

    const StatusRow = ({ snapshot }) => {
      const tone = snapshot.phase === 'linked'
        ? color.ok
        : snapshot.phase === 'needs_attention'
          ? color.error
          : snapshot.phase === 'unlinked'
            ? color.idle
            : color.warn;
      return h('div', { style: styles.statusRow },
        h('span', { style: styles.dot(tone) }),
        h('span', { style: styles.statusText }, STATUS_TEXT[snapshot.phase] ?? snapshot.phase),
        snapshot.error ? h('span', { style: styles.statusDetail }, snapshot.error.message) : null);
    };

    const Button = ({ kind = 'secondary', disabled, onClick, children }) =>
      h('button', { type: 'button', style: styles[kind], disabled, onClick }, children);

    const Field = ({ label, children }) =>
      h('div', { style: styles.row }, h('span', { style: styles.label }, label), children);

    const Kv = ({ k, v }) =>
      h('div', { style: styles.kv },
        h('span', { style: styles.kvKey }, k),
        h('span', { style: styles.kvValue }, v));

    const SessionCard = ({ snapshot, busy, onTest }) => {
      const tone = snapshot.learnSession === 'ok' ? color.ok : snapshot.learnSession === 'expired' ? color.error : color.idle;
      const text = snapshot.learnSession === 'ok' ? '正常' : snapshot.learnSession === 'expired' ? '已过期' : '未检查';
      return h('div', { style: styles.card },
        h('h3', { style: styles.cardTitle }, h('span', { style: styles.dot(tone) }), '网络学堂会话'),
        h(Kv, { k: '状态', v: text }),
        h(Kv, { k: '上次检查', v: formatTime(snapshot.lastCheckedAt) }),
        h('div', { style: styles.actions },
          h(Button, { kind: 'secondary', disabled: busy, onClick: onTest }, busy ? '检查中…' : '测试连接')));
    };

    const AccountCard = ({ snapshot, busy, onUnlink }) =>
      h('div', { style: styles.card },
        h('h3', { style: styles.cardTitle }, h('span', { style: styles.dot(color.ok) }), '已关联'),
        h(Kv, { k: '学号', v: snapshot.userId }),
        h(Kv, { k: '设备指纹', v: `${snapshot.fingerprintHint}…` }),
        h(Kv, { k: '关联时间', v: formatTime(snapshot.linkedAt) }),
        h('p', { style: styles.hint },
          '密码保存在本机凭据文件里（仅当前系统用户可读），会话过期时会自动续期。'),
        h('div', { style: styles.actions },
          h(Button, { kind: 'danger', disabled: busy, onClick: onUnlink }, '解除关联')));

    const LinkForm = ({ busy, onStart }) => {
      const [userId, setUserId] = useState('');
      const [password, setPassword] = useState('');
      const [method, setMethod] = useState('auto');
      const submit = () => {
        if (!userId.trim() || !password) return;
        onStart({ userId: userId.trim(), password, method: method === 'auto' ? undefined : method });
      };
      return h('div', { style: styles.card },
        h('h3', { style: styles.cardTitle }, '关联清华账号'),
        h('p', { style: styles.hint },
          '使用学号与统一身份认证密码完成一次登录。需要二次认证时，会在这里输入验证码；成功后插件会登记一个受信设备，之后自动续期。'),
        h(Field, { label: '学号' },
          h('input', {
            style: styles.input,
            value: userId,
            autoComplete: 'username',
            placeholder: '10 位学号',
            onChange: (event) => setUserId(event.target.value),
          })),
        h(Field, { label: '统一身份认证密码' },
          h('input', {
            style: styles.input,
            type: 'password',
            value: password,
            autoComplete: 'current-password',
            onChange: (event) => setPassword(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') submit(); },
          })),
        h(Field, { label: '二次认证方式' },
          h('select', { style: styles.select, value: method, onChange: (event) => setMethod(event.target.value) },
            h('option', { value: 'auto' }, '自动（微信优先）'),
            h('option', { value: 'wechat' }, '微信'),
            h('option', { value: 'mobile' }, '短信'))),
        h('p', { style: styles.hint }, '密码只用于本机登录，不会出现在对话或模型上下文里。'),
        h('div', { style: styles.actions },
          h(Button, { kind: 'primary', disabled: busy || !userId.trim() || !password, onClick: submit }, busy ? '关联中…' : '开始关联')));
    };

    const CodeCard = ({ snapshot, busy, onSubmit, onCancel }) => {
      const [code, setCode] = useState('');
      const challenge = snapshot.challenge ?? {};
      const methodText = METHOD_TEXT[challenge.method] ?? '二次认证';
      return h('div', { style: styles.card },
        h('h3', { style: styles.cardTitle }, h('span', { style: styles.dot(color.warn) }), '等待验证码'),
        h('p', { style: styles.hint },
          `${methodText}验证码已发送${challenge.phone ? `到 ${challenge.phone}` : ''}，5 分钟内有效。`),
        h(Field, { label: '6 位验证码' },
          h('input', {
            style: styles.input,
            value: code,
            inputMode: 'numeric',
            maxLength: 6,
            placeholder: '••••••',
            onChange: (event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6)),
            onKeyDown: (event) => { if (event.key === 'Enter' && code.length === 6) onSubmit(code); },
          })),
        h('div', { style: styles.actions },
          h(Button, { kind: 'primary', disabled: busy || code.length !== 6, onClick: () => onSubmit(code) }, busy ? '验证中…' : '验证并完成关联'),
          h(Button, { kind: 'secondary', disabled: busy, onClick: onCancel }, '取消')));
    };

    const Section = () => {
      const [snapshot, setSnapshot] = useState({ phase: 'unlinked', learnSession: 'unknown' });
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');

      const refresh = useCallback(async () => {
        try {
          const body = await api('/api/dsh-thu-learn/status');
          setSnapshot(body.snapshot);
        } catch (err) {
          setError(err.message);
        }
      }, []);

      useEffect(() => { refresh(); }, [refresh]);

      const run = async (action) => {
        setBusy(true);
        setError('');
        try {
          await action();
        } catch (err) {
          setError(err.message);
        } finally {
          setBusy(false);
        }
      };

      const start = (input) => run(async () => {
        const body = await api('/api/dsh-thu-learn/link/start', { method: 'POST', body: JSON.stringify(input) });
        setSnapshot(body.snapshot);
      });

      const submitCode = (code) => run(async () => {
        const body = await api('/api/dsh-thu-learn/link/code', { method: 'POST', body: JSON.stringify({ code }) });
        setSnapshot(body.snapshot);
      });

      const cancel = () => run(async () => {
        const body = await api('/api/dsh-thu-learn/link/cancel', { method: 'POST' });
        setSnapshot(body.snapshot);
      });

      const test = () => run(async () => {
        const body = await api('/api/dsh-thu-learn/test', { method: 'POST' });
        setSnapshot(body.snapshot);
      });

      const unlink = () => {
        if (!window.confirm('解除关联会删除本机保存的密码与会话，确定继续？')) return;
        run(async () => {
          const body = await api('/api/dsh-thu-learn/unlink', { method: 'POST' });
          setSnapshot(body.snapshot);
        });
      };

      const linked = snapshot.phase === 'linked' || snapshot.phase === 'needs_attention';
      const awaiting = snapshot.phase === 'awaiting_code' || snapshot.challenge !== undefined;

      return h('div', { style: styles.page },
        h('h2', { style: styles.title }, '清华账号'),
        h(StatusRow, { snapshot }),
        h('p', { style: styles.hint },
          '关联后可使用课表、课程公告与作业工具；关联与二次认证都在本页完成，不经过对话。'),
        error ? h('div', { style: styles.banner }, error) : null,
        linked
          ? h(React.Fragment, null,
              h(AccountCard, { snapshot, busy, onUnlink: unlink }),
              h(SessionCard, { snapshot, busy, onTest: test }),
              snapshot.error
                ? h('div', { style: styles.banner }, `最近错误：${snapshot.error.message}`)
                : null)
          : awaiting
            ? h(CodeCard, { snapshot, busy, onSubmit: submitCode, onCancel: cancel })
            : h(LinkForm, { busy, onStart: start }));
    };

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            { name: 'settings.section', id: 'dsh-thu-learn', order: 60, label: '清华账号' },
            Section,
          ));
      },
    };
  },
});
