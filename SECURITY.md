# Security policy

## Supported versions

The latest published version of `dsh-thu-learn` receives fixes. `engines.dsh`
sets the minimum DeepSeek Harness version the plugin was tested against;
running it on an untested DSH release is unsupported.

## Reporting a vulnerability

Please open a private security advisory at
<https://github.com/hanjc24/dsh-thu-learn/security/advisories/new> instead of a
public issue. Include the plugin version, the DSH version, and a reproducer or
the exact tool/route call involved. Expect an initial reply within a week.

## Threat model

### What the plugin handles

A Tsinghua unified-identity password, a device fingerprint registered as a
trusted device, Web Learning session cookies plus the CSRF token, and course
data (notices, files, homework, grades of the signed-in student).

### What it protects against

- **The model does not see the secret.** The password, the fingerprint, cookies
  and the CSRF token are never returned by a tool, never rendered into a tool
  result, and never written into configuration. The linking page talks to the
  Host over its own routes; the agent only ever sees the resulting status.
- **The secret stays out of configuration.** Everything sensitive lives in the
  `thu-learn/account` record of `ctx.credentials`, which DSH stores in
  `$DSH_HOME/.credentials.yaml` with owner-only permissions (the local provider
  refuses to start if the file is readable beyond its owner).
- **Untrusted remote content is treated as data.** Notice bodies and homework
  descriptions are converted to plain text with tags stripped before they reach
  the model.
- **Downloads cannot escape the session workspace.** Directory and file names
  are sanitized, absolute paths and `..` are refused, the resolved path is
  checked against the workspace root, and writes go through a `.part` file plus
  `rename`.
- **Writes need a decision.** Homework submission fails closed: it asks
  `ctx.approval.request` and proceeds only on `allowed-once`; with no approval
  service it refuses. Submission is also refused once the deadline and any late
  window have passed.
- **Network endpoints are fixed.** Requests go only to `id.tsinghua.edu.cn`,
  `learn.tsinghua.edu.cn` and `zhjw.cic.tsinghua.edu.cn`. The vendored library
  refuses any download URL outside `https://learn.tsinghua.edu.cn/`.
- **No third-party runtime service.** The bundle has no telemetry, no update
  check, no remote configuration, and no runtime dependency outside the Host.

### What it does not protect against

- **Another process running as you.** The credential store is "not exposed", not
  "isolated": any process of the same system user, including an agent shell, can
  read `~/.dsh/.credentials.yaml`. The password is stored in plaintext because
  silent session renewal needs it.
- **A compromised DSH Host or Web UI.** The linking route accepts the password
  from the browser. Serving DSH over plain HTTP on a network exposes that
  password to anyone who can observe the link — use an HTTPS reverse proxy for
  any non-loopback deployment.
- **A compromised Tsinghua endpoint, or a TLS-intercepting proxy you trust.**
  The plugin deliberately does not pin certificates; it relies on the platform
  trust store.
- **Prompt injection in course content.** A notice or homework description can
  try to steer the model into calling tools. The plugin limits the damage with
  the approval gate and the workspace-bounded file rules, but it cannot judge
  intent.

## Known limitations

- **The approval prompt describes the submission by size, not by content.** The
  approver sees the course, the homework, the deadline, the attachment name and
  the answer length. Review the answer in the conversation before approving, or
  ask for a content preview in `reason` when changing the tool.
- **Unlinking does not remove the trusted device from the university account.**
  `unlink` deletes the local record and session; the fingerprint stays in the
  identity platform's trusted-device list. Remove it there if you are retiring
  a machine.
- **The trusted-device fingerprint is a bearer credential.** Anyone who obtains
  the fingerprint from the credential file can act as that trusted device
  together with the password.
- **Downloads trust the initial URL, not each redirect hop.** A redirect from
  Web Learning to a third-party host is followed with the session cookie. This
  requires the LMS itself to redirect off-site.
- **No rate limiting on the linking routes.** They are reachable only by an
  authenticated owner of the DSH Web UI, but repeated `link/start` calls are not
  throttled by the plugin.

## Design notes for reviewers

| Concern | Where |
|---|---|
| Password never enters a tool result | `src/tools/index.ts` (no tool reads the record), `test/plugin.test.mjs` asserts the status route omits it |
| Route authentication | `src/http/routes.ts` — DSH admits only owner peers, and the handler additionally checks `connection.admit` |
| Path containment | `src/link/save.ts` — `sanitizeDirectory`, `resolveInside`, `saveDownload` |
| Approval gate | `src/tools/index.ts` (`thu_submit_homework`), `src/index.ts` (`requestApproval`) |
| Endpoint allowlist | `vendor/thu-learn-lib/src/urls.ts` (`assertLearnUrl`, `learnUrl`) |
