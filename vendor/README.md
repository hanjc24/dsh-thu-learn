# Vendored dependencies

## `thu-learn-lib/`

- Upstream: <https://github.com/robertying/thu-learn-lib>
- Version: 9.2.1 (commit `d5d9c9b`, see `thu-learn-lib/package.json`)
- License: MIT — see `thu-learn-lib/LICENSE`; the copyright notice stays with the source.
- Why vendored: it is built into the plugin bundle, and the SSO roaming path needed a fix.

### Our diff (only `src/auth.ts`)

`getRoamingTicket()` used to return just the ticket and `login()` rebuilt the URL as
`/b/j_spring_security_thauth_roaming_entry`. The ID platform now answers with a link to
`/f/j_spring_security_thauth_roaming_entry`; the rebuilt `/b/` URL is rejected with 403
("请确认您通过正确途径操作").

The vendored copy adds `getRoamingUrl()`, which returns the URL from the page as-is, and
`login()` uses it. `getRoamingTicket()` remains for API compatibility.

### Second diff (`src/calendar.ts`)

`beijingTime()` required the registrar's time to be exactly `HH:mm`. The registrar writes
some entries as `9:00`, which made that event's `start` `undefined` (seen on the 编译原理
final exam). The vendored copy accepts `H:mm` and zero-pads it, keeping the `23:59` bound
check.

Re-sync: copy upstream `src/`, re-apply both diffs, rebuild.

### Re-sync

1. `git clone --depth 1 https://github.com/robertying/thu-learn-lib` into a scratch dir.
2. Copy `src/`, `LICENSE`, `package.json`, `README.md` over `vendor/thu-learn-lib/`.
3. Re-apply the `getRoamingUrl` change in `src/auth.ts` (see the diff above).
4. `npm run build` and run the login smoke test.
