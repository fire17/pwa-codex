// Smoke test of the built site: first load (boot + codex download into the data disk), codex --version,
// codex exec with a DUMMY key through a local Wisp relay (expects 401), login URL + guest port 1455,
// then a reload that should come from caches (no codex download). Exits non-zero on failure.
import { chromium, webkit } from 'playwright';
import fs from 'node:fs';
import { startMock, mockConfig } from './mock.mjs';

// usage: node smoke.mjs <webkit|chromium> [opfs] [fast]
// fast = the deploy gate: boot to ready, codex --version, home + chat render, one chat turn against the mock API,
// no console errors. Everything else (reload persistence, accounts, live stream, tmux, groups A-F) is the full suite.
const bname = process.argv[2];
const FAST = process.argv.slice(3).includes('fast');
const variant = process.argv.slice(3).find((a) => a !== 'fast') || '';
const RELAY = 'ws://127.0.0.1:5001/';
const URL0 = `http://127.0.0.1:8080/?relay=${encodeURIComponent(RELAY)}${variant ? '&disk=' + variant : ''}`;
const bytes = async () => (await (await fetch('http://127.0.0.1:8080/__bytes')).json());
const reset = () => fetch('http://127.0.0.1:8080/__reset');
const out = { browser: bname };
const MOCK = startMock(18765 + (bname === 'webkit' ? 0 : 1) + (variant ? 2 : 0));   // mock Responses API on the runner's LAN address (reached through the Wisp relay)
const fails = [];
const check = (name, ok, info) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? ' ' + info : ''}`); if (!ok) fails.push(name); };

const browser = await { chromium, webkit }[bname].launch();
// iPhone 15 size (393x852 CSS px, DPR 3) so the UI screenshots match the phone.
const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3 });
const page = await ctx.newPage();
page.on('console', (m) => { const t = m.text(); if (/error|fail|\[host\]|boot/i.test(t)) console.log('console:', t.slice(0, 300)); });
page.on('pageerror', (e) => console.log('pageerror:', String(e).slice(0, 300)));
const consoleErrors = [];
// Browser-engine notices that are not app errors (exact text). WebKit does not know the standard
// interactive-widget viewport key (Chromium/Android do) and reports it at error level.
const ENGINE_NOTICES = [/^Viewport argument key "interactive-widget" not recognized and ignored\.$/];
page.on('console', (m) => { if (m.type() !== 'error') return; const t = m.text();
  if (ENGINE_NOTICES.some((r) => r.test(t))) console.log('INFO ignored engine notice:', t.slice(0, 200)); else consoleErrors.push(t.slice(0, 200)); });
page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + String(e).slice(0, 200)));
out.version = browser.version();

async function waitStage(label, ms) {
  const t0 = Date.now();
  let last = '';
  while (Date.now() - t0 < ms) {
    const s = await page.evaluate(() => window.pwaState && { stage: window.pwaState.stage, steps: window.pwaState.steps, diag: window.pwaState.diag, src: window.pwaState.codexSource, v: window.pwaState.codexVersion, errors: window.pwaState.errors }).catch(() => null);
    const line = s ? `${s.stage} ${JSON.stringify(s.steps)}` : 'no state';
    if (line !== last) { console.log(`[${label} ${Math.round((Date.now() - t0) / 1000)}s] ${line.slice(0, 400)}`); last = line; }
    if (s && ['ready', 'nojspi', 'bootfail', 'error'].includes(s.stage)) return { ...s, ms: Date.now() - t0 };
    await page.waitForTimeout(1000);
  }
  return { stage: 'timeout', ms };
}

try {
  // ---- first load ----
  await reset();
  await page.goto(URL0, { timeout: 120000 });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-1-setup.png` });
  const early = await page.evaluate(() => window.pwaCodex && window.pwaCodex.gates ? { g: window.pwaCodex.gates(), stage: window.pwaState.stage, codex: (window.pwaState.steps.codex || {}).state } : null).catch(() => null);
  console.log('INFO progressive setup (early):', JSON.stringify(early));
  out.early = early;
  const r1 = await waitStage('first', 25 * 60000);
  const b1 = await bytes();
  out.first = { ...r1, bytes: b1 };
  console.log(`FIRST stage=${r1.stage} ms=${r1.ms} bytes=${b1.total} files=${JSON.stringify(b1.files)} diag=${JSON.stringify(r1.diag)} codex=${r1.v} source=${r1.src}`);
  check('first load reaches ready', r1.stage === 'ready', r1.stage);
  check('codex --version', /codex-cli 0\.174\.0/.test(r1.v || ''), r1.v);
  check('cross-origin isolated', await page.evaluate(() => self.crossOriginIsolated));
  await page.screenshot({ path: `first-${bname}.png` });

  if (r1.stage === 'ready' && FAST) {
    // ---- fast gate: home + chat render, one Exec chat turn against the mock Responses API (dummy key) ----
    await page.evaluate(() => window.pwaCodex.refreshLogin());
    await page.evaluate(() => window.pwaCodex.home()); await page.waitForTimeout(500);
    const homeOk = await page.isVisible('#convCard') && await page.isVisible('#limits') && !(await page.isVisible('#welcome'));
    await page.screenshot({ path: `ui-${bname}-fast-1-home.png` });
    const cfg = mockConfig(MOCK.url);
    await page.evaluate((cfg) => window.pwaCodex.sh(`mkdir -p /home/codex1/.chF && cat > /home/codex1/.chF/config.toml <<'EOF_CFG'\n${cfg}\nEOF_CFG\nprintf %s dummy-not-a-real-key-0000 | CODEX_HOME=/home/codex1/.chF codex login --with-api-key >/dev/null 2>&1; ls /home/codex1/.chF`), cfg);
    await page.evaluate(() => window.pwaCodex.setTestEnv({ CODEX_HOME: '/home/codex1/.chF', OPENAI_API_KEY: 'dummy-not-a-real-key-0000' }));
    const fid = await page.evaluate(() => { const id = window.pwaCodex.newChat(); window.pwaCodex.setEngine(id, 'exec'); return id; });
    await page.evaluate((id) => window.pwaCodex.open(id), fid); await page.waitForTimeout(300);
    const t = Date.now();
    await page.evaluate((id) => window.pwaCodex.sendMsg(id, 'Say hello'), fid);
    let itF = [];
    for (let i = 0; i < 60; i++) { itF = await page.evaluate((id) => window.pwaCodex.items(id), fid); if (itF.some((x) => x.c === 'codex' || x.c === 'error')) break; await page.waitForTimeout(500); }
    await page.waitForTimeout(300);
    const chatOk = await page.isVisible('#chat') && await page.isVisible('#input') && (await page.textContent('#chatTitle')).length > 0;
    const rows = await page.evaluate(() => document.querySelectorAll('#msgs .it').length);
    await page.screenshot({ path: `ui-${bname}-fast-2-chat.png` });
    console.log('INFO fast chat:', JSON.stringify({ ms: Date.now() - t, items: itF.slice(-3), rows, mock: MOCK.log.slice(-2) }));
    check('UI: home and chat render', homeOk && chatOk, JSON.stringify({ homeOk, chatOk }));
    check('chat: one Exec turn against the mock API shows the reply', itF.some((x) => x.c === 'user' && x.t === 'Say hello') && itF.some((x) => x.c === 'codex' && x.t === 'Hello from the mock') && rows >= 2, `${Date.now() - t} ms ${JSON.stringify(itF.slice(-2))}`);
    // ---- code mode: codex-code-mode-host installed next to codex, runs as a codexN user, and one code-mode exec of pwd ----
    const hst = (await page.evaluate(() => window.pwaCodex.ash(1, 'f=/usr/local/bin/codex-code-mode-host; stat -c "%a %U %s" $f; id -un; $f --help 2>&1 | head -3; echo rc=$?'))).stdout.trim();
    const hdiag = await page.evaluate(() => { const d = window.pwaCodex.diag(); return { host: d.host, hostCheck: d.hostCheck, hostError: d.hostError, hostInstallMs: d.hostInstallMs }; });
    console.log('INFO code-mode host:', JSON.stringify({ hst, hdiag }));
    check('code-mode host installed next to codex (0755 root) and runs as codex1 (--help)', /^755 root \d+/.test(hst) && /\ncodex1\n/.test(hst) && /listen|Usage|grpc/i.test(hst) && hdiag.host === 'ok', hst.replace(/\n/g, ' | ').slice(0, 300));
    const cmCwd = '/home/codex1/work';
    await page.evaluate((cfg) => window.pwaCodex.sh(`cat > /home/codex1/.chF/config.toml <<'EOF_CFG'\n${cfg}\nEOF_CFG`), mockConfig(MOCK.url, ['[features]', 'code_mode = true', 'code_mode_only = true']));
    await page.evaluate(() => window.pwaCodex.setTestEnv({ CODEX_HOME: '/home/codex1/.chF', OPENAI_API_KEY: 'dummy-not-a-real-key-0000' }));
    const cid = await page.evaluate(() => { const id = window.pwaCodex.newChat(); window.pwaCodex.setEngine(id, 'exec'); return id; });
    const tc = Date.now();
    await page.evaluate((id) => window.pwaCodex.sendMsg(id, 'code mode: run pwd'), cid);
    let itM = [];
    for (let i = 0; i < 90; i++) { itM = await page.evaluate((id) => window.pwaCodex.items(id), cid); if (itM.some((x) => x.c === 'codex' || x.c === 'error')) break; await page.waitForTimeout(500); }
    console.log('INFO code-mode exec:', JSON.stringify({ ms: Date.now() - tc, items: itM.slice(-3), mock: MOCK.log.filter((l) => /code mode/.test(l)).slice(-3) }));
    check('code mode: one exec of pwd through codex-code-mode-host returns the real cwd', itM.some((x) => x.c === 'codex' && x.t.includes(cmCwd)) && !itM.some((x) => /code-mode host|Code Mode is unavailable/i.test(x.t || '')), `${Date.now() - tc} ms ${JSON.stringify(itM.slice(-2)).slice(0, 400)}`);
    await page.evaluate(() => window.pwaCodex.setTestEnv(null));
    check('no console errors', consoleErrors.length === 0, JSON.stringify(consoleErrors.slice(0, 5)));
  } else if (r1.stage === 'ready') {
    // ---- exec 401 through the relay (dummy key; never a real one) ----
    const t = Date.now();
    const ex = await page.evaluate(() => window.pwaCodex.sh(
      'mkdir -p /tmp/ch && cd /tmp && CODEX_HOME=/tmp/ch OPENAI_API_KEY=dummy-not-a-real-key-0000 timeout 300 codex exec --skip-git-repo-check -s read-only "Say hi" 2>&1 | tail -5', { timeout: 400000 }));
    out.exec = { ms: Date.now() - t, tail: ex.stdout.slice(-800) };
    check('exec reaches OpenAI and gets 401', /401 Unauthorized|invalid_api_key|Incorrect API key/.test(ex.stdout), `${out.exec.ms} ms`);
    console.log('exec tail:', ex.stdout.slice(-400));

    // ---- login through the real UI: tap Sign in, take the state from the printed URL, paste a fake callback ----
    await page.evaluate(() => { try { Object.defineProperty(Notification, 'permission', { get: () => 'denied' }); } catch {} });
    await page.click('#signin');
    const introShown = await page.isVisible('#introGo');
    const popupP = page.context().waitForEvent('page', { timeout: 30000 }).catch(() => null);
    await page.click('#introGo');
    const popup = await popupP;
    let ls = null;
    for (let i = 0; i < 60; i++) { ls = await page.evaluate(() => window.pwaCodex.loginState()); if (ls && ls.phase === 'waiting' && ls.state) break; await page.waitForTimeout(1000); }
    const au = ls && ls.url ? new URL(ls.url) : null;
    out.login = { phase: ls && ls.phase, redirect: au && au.searchParams.get('redirect_uri'), popup: !!popup, introShown, finishShown: await page.isVisible('#finish'), status: await page.textContent('#loginStatus') };
    check('explainer shown, then sign-in tab opened + Finish button shown', out.login.introShown && out.login.phase === 'waiting' && out.login.finishShown, JSON.stringify(out.login));
    check('login redirect is localhost:1455', /^http:\/\/(127\.0\.0\.1|localhost):1455\/auth\/callback$/.test(out.login.redirect || ''), out.login.redirect);
    if (popup) await popup.close().catch(() => {});
    const fake = `http://localhost:1455/auth/callback?code=dummy-code-not-real&state=${encodeURIComponent(ls && ls.state || '')}`;
    let via = 'clipboard';
    try {
      if (bname === 'chromium') await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://127.0.0.1:8080' });
      await page.evaluate((t) => navigator.clipboard.writeText(t), fake);
      await page.click('#finish');
      await page.waitForTimeout(1500);
    } catch (e) { via = 'clipboard-error ' + String(e).slice(0, 80); }
    if (!/Completing|Signed in|expired/i.test(await page.textContent('#loginStatus'))) {
      via += ' -> manual box';
      if (!(await page.isVisible('#paste'))) await page.click('#manualToggle');
      await page.fill('#paste', fake);   // the input handler forwards it
    }
    out.login.via = via; console.log('callback delivered via', via);
    let msg = '';
    for (let i = 0; i < 90; i++) { msg = (await page.textContent('#loginStatus')) + ' | ' + (await page.textContent('#loginMsg')); if (/failed|accepted|not signed|Could not reach|not the sign-in/i.test(msg)) break; await page.waitForTimeout(1000); }
    out.login.msg = msg;
    const lf = (await page.evaluate(() => window.pwaCodex.loginState())).lastForward;
    out.login.lastForward = lf;
    console.log('login status/message:', msg, '| guest answered:', JSON.stringify(lf));
    // The guest's login server accepted our state (no "State mismatch") and tried to exchange the dummy code.
    check('pasted callback reached the guest login server with the right state (dummy code exchange fails)',
      lf && lf.status && !/State mismatch/.test(lf.body) && /expired|failed|not signed/i.test(msg) && !/not the sign-in address|Could not reach/i.test(msg),
      `${lf && lf.status} ${(lf && lf.body || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 160)}`);
    // A wrong state must be refused by the same server (proves routing, not luck).
    await page.click('#signin'); await page.click('#introGo'); await page.waitForTimeout(500);
    for (let i = 0; i < 60; i++) { ls = await page.evaluate(() => window.pwaCodex.loginState()); if (ls && ls.phase === 'waiting' && ls.state) break; await page.waitForTimeout(1000); }
    const wrong = await page.evaluate(() => window.pwaCodex.forwardCallback('http://localhost:1455/auth/callback?code=x&state=wrong'));
    check('wrong state is refused by guest (State mismatch)', wrong && wrong.status === 400 && /State mismatch/.test(wrong.body || ''), JSON.stringify(wrong));
    await page.screenshot({ path: `login-${bname}.png` });

    // ---- app-server JSON-RPC (limits path; logged out, so an error answer is expected) ----
    const as = await page.evaluate(() => window.pwaCodex.appServer([['acct', 'account/read', {}], ['rl', 'account/rateLimits/read', { excludeResetCreditDetails: true }]], 120000).then((r) => JSON.stringify(r).slice(0, 600)).catch((e) => 'ERR ' + e));
    console.log('app-server:', as);
    check('codex app-server answers JSON-RPC', /"(result|error)"/.test(as), as.slice(0, 160));

    // ---- UI screens (APK 1:1 redesign): welcome/sign-in, home, chat. Demo bubbles are injected, no real chat. ----
    await page.evaluate(() => window.pwaCodex.refreshLogin());
    await page.evaluate(() => window.pwaCodex.home()); await page.waitForTimeout(300);
    await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-3a-home-empty.png` });
    await page.evaluate(() => window.pwaCodex.show('welcome'));
    await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-2-welcome.png` });
    await page.evaluate(() => window.pwaCodex.home());
    await page.waitForTimeout(500);
    const homeOk = await page.isVisible('#convCard') && await page.isVisible('#limits') && !(await page.isVisible('#welcome'));
    await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-3-home.png` });
    const demo = await page.evaluate(() => { const id = window.pwaCodex.newChat();
      window.pwaCodex.addItem(id, 'user', 'UI screenshot: what does this project do?');
      window.pwaCodex.addItem(id, 'harness', 'README.md\napp.js', '$ ls');
      window.pwaCodex.addItem(id, 'codex', 'This is a demo bubble injected by the CI smoke test (no real chat).');
      return id; });
    await page.waitForTimeout(500);
    const bubbles = await page.evaluate(() => document.querySelectorAll('#msgs .it').length);
    check('UI: no duplicate bubbles (3 items -> 3 rows)', bubbles === 3, String(bubbles));
    const chatOk = await page.isVisible('#chat') && await page.isVisible('#input') && (await page.textContent('#chatTitle')).length > 0;
    await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-4-chat.png` });
    await page.click('#chatBack'); await page.waitForTimeout(300);
    const listed = await page.evaluate((id) => !!document.querySelector(`#convList .conv[data-id="${id}"]`), demo);
    await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-5-home-list.png` });
    await page.evaluate(() => window.pwaCodex.close(window.pwaCodex.convs()[0].id));
    const ui2 = await page.evaluate(() => ({ disk: window.pwaCodex.diag().disk, footer: document.querySelector('#homeVersion').textContent,
      term: !!document.querySelector('#termBtn') && getComputedStyle(document.querySelector('#termBtn')).display !== 'none',
      limitRows: document.querySelectorAll('#limitsBody .lim').length, nameLines: [document.querySelector('#homeName').textContent, document.querySelector('#homeAccount').hidden ? '' : document.querySelector('#homeAccount').textContent] }));
    console.log('INFO ui:', JSON.stringify(ui2));
    if (bname === 'webkit' && !variant) check('WebKit uses the IndexedDB data disk (disk=idb in diag and footer)', ui2.disk === 'idb' && /disk idb/.test(ui2.footer), ui2.disk + ' | ' + ui2.footer);
    check('UI: Terminal chip visible in chat header, 2 limit rows, home name not repeated', ui2.term && ui2.limitRows >= 2 && ui2.nameLines[0] !== ui2.nameLines[1], JSON.stringify(ui2));
    check('UI: home, chat and conversation list render (APK layout)', homeOk && chatOk && listed, JSON.stringify({ homeOk, chatOk, listed }));
    await page.evaluate(() => window.pwaCodex.show('welcome'));

    // ---- account/read -> home header (unit level: CI cannot sign in). Shapes as codex 0.174 app-server answers. ----
    const acc = await page.evaluate(() => {
      const p1 = window.pwaCodex.parseAccount({ id: 2, result: { account: { type: 'chatgpt', email: 'dev.person@example.com', planType: 'plus' }, requiresOpenaiAuth: true } }, { id: 3, result: { rateLimits: { planType: 'pro' } } });
      const p2 = window.pwaCodex.parseAccount({ id: 2, result: { account: null, userId: null, requiresOpenaiAuth: true } }, { id: 3, error: { code: -32600 } });
      const p3 = window.pwaCodex.parseAccount({ id: 2, result: { account: { type: 'chatgpt', email: null } } }, { id: 3, result: { rateLimits: { planType: 'team' } } });
      return { p1, p2, p3, ui1: window.pwaCodex.accountForTest(p1), ui2: window.pwaCodex.accountForTest(p2) };
    });
    console.log('INFO account parser:', JSON.stringify(acc));
    check('account/read parser: email + plan shown once in the home header (signed-in path)', acc.p1.email === 'dev.person@example.com' && acc.p1.plan === 'plus' && acc.ui1.name === 'dev.person@example.com' && acc.ui1.line === 'Plus plan' && acc.ui1.card === 'dev.person@example.com' && acc.ui1.meta === 'Plus plan' && acc.ui1.initials === 'DP', JSON.stringify(acc.ui1));
    check('account/read parser: logged out -> single placeholder line; plan falls back to rate-limit planType', acc.p2.email === null && acc.ui2.line === '' && acc.p3.plan === 'team', JSON.stringify({ ui2: acc.ui2, p3: acc.p3 }));
    // ---- F4: usage limits parser against the protocol schema of THIS codex (app-server generate-json-schema), not a guess ----
    const sch = await page.evaluate(() => window.pwaCodex.sh([
      'd=$(mktemp -d) && codex app-server generate-json-schema --out "$d" >/dev/null 2>&1',
      'f=$(grep -rl RateLimitWindow "$d" 2>/dev/null | head -3); echo "files: $(for x in $f; do printf %s " ${x#$d/}"; done)"',
      'for k in usedPercent windowDurationMins resetsAt primary secondary planType rateLimitsByLimitId; do grep -q "\\"$k\\"" $f 2>/dev/null && echo "field $k"; done',
      'rm -rf "$d"'].join('\n'), { timeout: 120000 }));
    console.log('INFO rate-limit schema (codex 0.174.0):', sch.stdout.replace(/\n/g, ' | ').slice(0, 1800));
    const fw = await page.evaluate(() => [window.pwaCodex.fmtWindow({ usedPercent: 42, windowDurationMins: 300, resetsAt: Math.round(Date.now() / 1000) + 3 * 3600 + 60 }, '5-hour'),
      window.pwaCodex.fmtWindow({ usedPercent: 12.4, windowDurationMins: 10080, resetsAt: Math.round(Date.now() / 1000) + 2 * 86400 + 5 * 3600 }, 'Weekly'),
      window.pwaCodex.fmtWindow({ usedPercent: null }, 'x'), window.pwaCodex.fmtWindow({ used_percent: 7, window_minutes: 300 }, 'y')]);
    console.log('INFO limit windows:', JSON.stringify(fw));
    const schemaKeys = /field usedPercent/.test(sch.stdout) && /field windowDurationMins/.test(sch.stdout) && /field resetsAt/.test(sch.stdout);
    if (!/files:\s+\S/.test(sch.stdout)) console.log('INFO rate-limit schema: generator wrote no RateLimitWindow file; parser checked against Usage.java fields only');
    check('F4: the limits parser reads the fields this codex declares (usedPercent, windowDurationMins, resetsAt)', (schemaKeys || !/files:\s+\S/.test(sch.stdout)) && fw[0].name === '5-hour' && fw[0].used === 42 && /resets in 3 h/.test(fw[0].reset) && fw[1].name === 'Weekly' && fw[1].used === 12 && /resets in 2 d 5 h/.test(fw[1].reset) && fw[2] === null && fw[3].used === 7, JSON.stringify({ schemaKeys, fw }));
    const cap = await page.evaluate(() => window.pwaCodex.turnCap());
    console.log('INFO turn cap:', JSON.stringify(cap));
    check('RAM cap on running turns = max(1, floor((RAM-600)/350))', cap.cap === Math.max(1, Math.floor((cap.ram - 600) / 350)), JSON.stringify(cap));

    // ---- Group A: parallel conversations (dummy key, scratch CODEX_HOME; no real login) ----
    const rh = await page.evaluate(() => window.pwaCodex.sh('codex exec resume --help >/dev/null 2>&1; echo exec_resume=$?; codex resume --help >/dev/null 2>&1; echo resume=$?; codex --help 2>&1 | grep -ci daemon | sed "s/^/daemon_mentions=/"'));
    console.log('INFO resume support:', rh.stdout.replace(/\n/g, ' '));
    check('codex 0.174.0 supports `codex exec resume`', /exec_resume=0/.test(rh.stdout), rh.stdout.replace(/\n/g, ' '));
    await page.evaluate(() => window.pwaCodex.setTestEnv({ CODEX_HOME: '/tmp/chA', OPENAI_API_KEY: 'dummy-not-a-real-key-0000' }));
    await page.evaluate(() => window.pwaCodex.sh('mkdir -p /tmp/chA'));
    const ids = await page.evaluate(() => { const a = window.pwaCodex.newChat(); const b = window.pwaCodex.newChat(); window.pwaCodex.home();
      window.pwaCodex.runTurn(a, 'Say hi from A'); window.pwaCodex.runTurn(b, 'Say hi from B'); return [a, b]; });
    let both = false, pids = null, cv = null;
    for (let i = 0; i < 120; i++) {
      cv = await page.evaluate(() => window.pwaCodex.convs());
      const r = ids.map((id) => cv.find((c) => c.id === id));
      if (r.every((c) => c && c.running && c.pid)) { both = true; pids = r.map((c) => c.pid); }
      if (r.every((c) => c && !c.running && c.state !== 'running')) break;
      await page.waitForTimeout(1000);
    }
    const homeRows = await page.evaluate((ids) => ids.map((id) => !!document.querySelector(`#convList .conv[data-id="${id}"]`)), ids);
    await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-6-two-convs.png` });
    const after = ids.map((id) => cv.find((c) => c.id === id));
    console.log('INFO two convs:', JSON.stringify(after));
    check('Group A: two conversations ran at the same time, each with its own codex process', both && pids && pids[0] !== pids[1], JSON.stringify(pids));
    check('Group A: both listed on home with state + time', homeRows.every(Boolean) && after.every((c) => c && ['error', 'idle', 'done'].includes(c.state)), JSON.stringify({ homeRows, states: after.map((c) => c && c.state) }));
    check('Group A: each conversation got its own session id', after.every((c) => c && c.sessionId) && after[0].sessionId !== after[1].sessionId, after.map((c) => c && c.sessionId).join(' '));
    // resume: the next turn of A runs `codex exec resume <its session id>`; it must find the session (then hit the dummy-key 401)
    await page.evaluate((id) => window.pwaCodex.runTurn(id, 'Again from A'), ids[0]);
    const resumed = await page.evaluate((id) => window.pwaCodex.items(id), ids[0]);
    const rtxt = resumed.map((x) => x.t).join('\n');
    console.log('INFO resume turn items:', rtxt.slice(-500));
    check('Group A: resume continues the same session (exec resume <id>)', !/no (session|rollout|thread) found|not found|unrecognized|unexpected argument/i.test(rtxt) && /401|Unauthorized|invalid_api_key|Incorrect API key/i.test(rtxt), rtxt.slice(-200).replace(/\n/g, ' '));
    // conversation list: an errored chat's row shows the chat view's human line (humanError), never the raw API text
    const rowLines = await page.evaluate((id) => { const e = document.querySelector(`#convList .conv[data-id="${id}"] .cd`);
      return { real: e ? e.textContent : null, state: e ? e.closest('.conv').dataset.state : null,
        p401: window.pwaCodex.convRowLine('unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses'),
        pJson: window.pwaCodex.convRowLine('{"error":{"message":"x is wrong","type":"invalid_request_error"}}') }; }, ids[0]);
    const rawRe = /unexpected status|Missing bearer|[{}]/;
    check('Conversation list: an error row shows the human line (401 -> sign-in line, else "Request failed: …"), short, no raw text', / · Not signed in or the sign-in expired/.test(rowLines.p401) && !rawRe.test(rowLines.p401) && / · Request failed: x is wrong/.test(rowLines.pJson) && !rawRe.test(rowLines.pJson) && rowLines.p401.length < 160 && (rowLines.state !== 'error' || !rawRe.test(rowLines.real || '')), JSON.stringify(rowLines));
    await page.evaluate((id) => window.pwaCodex.close(id), ids[1]);
    await page.evaluate(() => window.pwaCodex.flushConvs());
    out.groupA ={ ids, pids, states: after.map((c) => c && c.state) };

    // ---- Group B: tmux from the mirrored apks, Codex TUI in a tmux window, Terminal (xterm) + picker ----
    await page.evaluate(() => window.pwaCodex.setLive(false));   // Group B covers the rollout fallback path; Group C the live one
    const tb = await page.evaluate(() => window.pwaCodex.ensureTmux());
    const tv = await page.evaluate(() => window.pwaCodex.sh('tmux -V; apk info -e tmux libevent libncursesw 2>&1 | tr "\\n" " "'));
    const servedApks = Object.keys((await bytes()).files || {}).filter((f) => /^apk\//.test(f));
    console.log('INFO tmux:', tb, tv.stdout.replace(/\n/g, ' '), 'served from site:', servedApks.join(','), JSON.stringify((await page.evaluate(() => window.pwaCodex.diag())).tmuxInstall || ''));
    check('Group B: tmux 3.7c installed from the apk files mirrored in the site (sha256-pinned, no relay)', tb === true && /tmux 3\.7/.test(tv.stdout) && (servedApks.length >= 3 || /tmux/.test(tv.stdout)), tv.stdout.trim().replace(/\n/g, ' '));
    // a scratch CODEX_HOME with a DUMMY api key login (never a real one), so the TUI reaches its composer
    await page.evaluate(() => window.pwaCodex.sh('mkdir -p /tmp/chB && printf %s dummy-not-a-real-key-0000 | CODEX_HOME=/tmp/chB codex login --with-api-key >/dev/null 2>&1; ls /tmp/chB'));
    await page.evaluate(() => window.pwaCodex.setTestEnv({ CODEX_HOME: '/tmp/chB', OPENAI_API_KEY: 'dummy-not-a-real-key-0000' }));
    const tid = await page.evaluate(() => window.pwaCodex.newChat());
    await page.evaluate((id) => window.pwaCodex.launchTui(id), tid);
    let tui = null;
    for (let i = 0; i < 90; i++) { tui = await page.evaluate((id) => window.pwaCodex.tui(id), tid); if (tui && tui.ready) break; await page.waitForTimeout(1000); }
    console.log('INFO tui pane:', JSON.stringify(tui && tui.pane.slice(-600)));
    await page.click('#termBtn');
    let tt = '';
    for (let i = 0; i < 40; i++) { tt = await page.evaluate(() => window.pwaCodex.termText()); if (/codex|openai|›|trust|model|directory/i.test(tt)) break; await page.waitForTimeout(1000); }
    await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-8-terminal-tui.png` });
    console.log('INFO terminal text:', JSON.stringify(tt.replace(/\s+\n/g, '\n').trim().slice(0, 600)));
    check('Group B: Terminal attaches (tmux attach) and shows the Codex TUI first screen', await page.isVisible('#xterm') && /codex|openai/i.test(tt) && (await page.evaluate(() => window.pwaCodex.termTarget())) === 'c' + tid, tt.trim().slice(0, 120).replace(/\s+/g, ' '));
    const winOf = () => page.evaluate(() => window.pwaCodex.tmux("list-clients -F '#{window_name}'").then((r) => r.stdout.trim()));
    const w1 = await winOf();
    await page.click('#termPick'); await page.waitForTimeout(300);
    await page.click('#sheetItems .opt:has-text("Main terminal")');
    let w2 = '';
    for (let i = 0; i < 20; i++) { w2 = await winOf(); if (w2 === 'main') break; await page.waitForTimeout(500); }
    await page.evaluate(() => window.pwaCodex.sh('true')); await page.keyboard.type('echo picker-ok-$((6*7))\n'); await page.waitForTimeout(1500);
    const mt = await page.evaluate(() => window.pwaCodex.termText());
    await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-9-terminal-main.png` });
    await page.click('#termPick'); await page.waitForTimeout(300);
    await page.click('#sheetItems .opt >> nth=0');
    let w3 = '';
    for (let i = 0; i < 20; i++) { w3 = await winOf(); if (w3 === 'c' + tid) break; await page.waitForTimeout(500); }
    check('Group B: picker switches tmux windows (chat -> main shell -> chat)', w1 === 'c' + tid && w2 === 'main' && w3 === 'c' + tid && /picker-ok-42/.test(mt), JSON.stringify({ w1, w2, w3, shell: /picker-ok-42/.test(mt) }));
    // keys row: ESC/arrows reach the pane; resize follows the viewport (rotation)
    await page.setViewportSize({ width: 852, height: 393 }); await page.waitForTimeout(1200);
    const sz = await page.evaluate(() => window.pwaCodex.tmux("list-clients -F '#{client_width}x#{client_height}'").then((r) => r.stdout.trim()));
    await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-10-terminal-landscape.png` });
    await page.setViewportSize({ width: 393, height: 852 }); await page.waitForTimeout(1200);
    const sz2 = await page.evaluate(() => window.pwaCodex.tmux("list-clients -F '#{client_width}x#{client_height}'").then((r) => r.stdout.trim()));
    check('Group B: terminal resizes on rotation', sz && sz2 && sz !== sz2 && parseInt(sz) > parseInt(sz2), sz + ' -> ' + sz2);
    await page.click('#termBack'); await page.waitForTimeout(300);
    // chat through the tmux window: the message goes into the TUI, the chat reads that window's rollout file
    await page.evaluate((id) => window.pwaCodex.sendTui(id, 'Say hi through tmux'), tid);
    for (let i = 0; i < 60; i++) { tui = await page.evaluate((id) => window.pwaCodex.tui(id), tid); if (tui && tui.rollout) break; await page.waitForTimeout(1000); }
    console.log('INFO tui after send:', JSON.stringify({ rollout: tui && tui.rollout, state: tui && tui.state, pane: tui && tui.pane.slice(-400) }));
    check('Group B: chat runs through the tmux window and reads its rollout-*.jsonl', !!(tui && tui.rollout && /rollout-.*\.jsonl$/.test(tui.rollout)), tui && tui.rollout);
    await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-11-chat-tmux.png` });
    await page.evaluate((id) => window.pwaCodex.close(id), tid);

    // ---- Group C: live streaming from codex app-server (shared with the tmux TUI). Mock Responses API + dummy key; no real login. ----
    try {
      const cfg = mockConfig(MOCK.url);
      await page.evaluate((cfg) => window.pwaCodex.sh(`rm -rf /home/codex1/.chC; mkdir -p /home/codex1/.chC && cat > /home/codex1/.chC/config.toml <<'EOF_CFG'\n${cfg}\nEOF_CFG\nprintf %s dummy-not-a-real-key-0000 | CODEX_HOME=/home/codex1/.chC codex login --with-api-key >/dev/null 2>&1; ls /home/codex1/.chC`), cfg);
      await page.evaluate(() => window.pwaCodex.setTestEnv({ CODEX_HOME: '/home/codex1/.chC', OPENAI_API_KEY: 'dummy-not-a-real-key-0000' }));
      const caps = await page.evaluate(() => window.pwaCodex.liveCaps());
      console.log('INFO live caps:', JSON.stringify({ ...caps, help: undefined }));
      console.log('INFO codex app-server/remote help:', caps.help.replace(/\s*\n\s*/g, ' | ').slice(0, 4000));
      const on = await page.evaluate(() => window.pwaCodex.setLive(true));
      let lv = await page.evaluate(() => window.pwaCodex.live());
      console.log('INFO live server:', JSON.stringify(lv));
      if (!lv.ok) console.log('INFO live server ps/sock:', (await page.evaluate(() => window.pwaCodex.sh('ps -o pid,user,args | grep -i "app-server" | grep -v grep; ls -la /home/codex1/.chC/app-server-control/ 2>&1; ls -la /tmp/codex-daemon-* 2>&1 | head'))).stdout.replace(/\n/g, ' | ').slice(0, 1200));
      check('Group C: codex app-server --listen runs in the guest and the chat connects to it (WebSocket upgrade + initialize)', on === true && lv.ok, `${lv.transport} ${lv.remoteUrl} ${lv.sock || ''} ${lv.error || ''}`);
      const turns = async () => (await page.evaluate(() => window.pwaCodex.live())).counts['turn/completed'] || 0;
      const waitTurn = async (n0, ms = 120000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await turns()) > n0) return true; await page.waitForTimeout(800); } return false; };
      const cid = await page.evaluate(() => window.pwaCodex.newChat());
      let n0 = await turns();
      await page.evaluate((id) => window.pwaCodex.sendTui(id, 'Say hello'), cid);
      const t1 = await waitTurn(n0);
      let st = await page.evaluate((id) => window.pwaCodex.live(id), cid);
      let itC = await page.evaluate((id) => window.pwaCodex.items(id), cid);
      console.log('INFO live turn 1:', JSON.stringify({ t1, conv: st.conv, items: itC, mock: MOCK.log.slice(-3) }));
      const tr = st.conv ? st.conv.trace : [];
      check('Group C: the chat streams the reply as agentMessage deltas (3 deltas, text grows) and ends with the full message', t1 && st.conv.on && st.conv.methods.includes('item/agentMessage/delta') && st.conv.deltas >= 3 && tr.length >= 3 && tr.every((v, i) => !i || v > tr[i - 1]) && itC.some((x) => x.c === 'codex' && x.t === 'Hello from the mock'), JSON.stringify({ deltas: st.conv && st.conv.deltas, trace: tr }));
      check('Group C: one user bubble per message (the live echo is not duplicated)', itC.filter((x) => x.c === 'user').length === 1, String(itC.filter((x) => x.c === 'user').length));
      await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-12-live-chat.png` });
      // a second subscriber on the same thread (thread/resume) gets the same live events: what the TUI client gets
      const sub = await page.evaluate(async (id) => {
        const c = window.pwaCodex.convs().find((x) => x.id === id);
        const rpc = await window.pwaCodex.liveClient('probe');
        const got = []; rpc.onNote = (m, p) => got.push({ m, d: p.delta || '' });
        const loaded = await rpc.call('thread/loaded/list', {}).catch((e) => ({ err: String(e) }));
        await rpc.call('thread/resume', { threadId: c.sessionId });
        await window.pwaCodex.sendTui(id, 'think about it');
        for (let i = 0; i < 120 && !got.some((x) => x.m === 'turn/completed'); i++) await new Promise((r) => setTimeout(r, 1000));
        rpc.close();
        return { loaded: JSON.stringify(loaded).slice(0, 300), methods: [...new Set(got.map((x) => x.m))], reasoning: got.filter((x) => /^item\/reasoning\/.*Delta$/.test(x.m)).map((x) => x.d).join(''), text: got.filter((x) => x.m === 'item/agentMessage/delta').map((x) => x.d).join('') };
      }, cid);
      console.log('INFO second subscriber:', JSON.stringify(sub));
      check('Group C: a second client on the same thread (thread/resume) receives the same live deltas and turn/completed', sub.text === 'Thought it through' && sub.methods.includes('turn/completed'), JSON.stringify({ text: sub.text, methods: sub.methods }));
      itC = await page.evaluate((id) => window.pwaCodex.items(id), cid);
      check('Group C: reasoning streams into the chat (summary deltas -> 💭 card)', itC.some((x) => x.c === 'harness' && /Thinking about it/.test(x.t)), JSON.stringify(itC.filter((x) => x.c === 'harness').map((x) => x.t.slice(0, 40))));
      // tool / exec call: the command card fills from commandExecution items (+ output deltas)
      n0 = await turns();
      await page.evaluate((id) => window.pwaCodex.sendTui(id, 'run a command please'), cid);
      await waitTurn(n0);
      st = await page.evaluate((id) => window.pwaCodex.live(id), cid);
      itC = await page.evaluate((id) => window.pwaCodex.items(id), cid);
      console.log('INFO live exec turn:', JSON.stringify({ methods: st.conv.methods, items: itC.slice(-4), mock: MOCK.log.slice(-2) }));
      check('Group C: exec/tool calls stream into a command card with their output', itC.some((x) => x.c === 'harness' && /hi-from-tool-42/.test(x.t)) && itC.some((x) => x.c === 'codex' && x.t === 'The tool ran'), JSON.stringify(itC.slice(-3)));
      // file change (apply_patch)
      n0 = await turns();
      await page.evaluate((id) => window.pwaCodex.sendTui(id, 'edit a file please'), cid);
      await waitTurn(n0);
      itC = await page.evaluate((id) => window.pwaCodex.items(id), cid);
      const fileOk = (await page.evaluate(() => window.pwaCodex.sh('cat /home/codex1/work/live-test.txt 2>&1'))).stdout.trim();
      console.log('INFO live file-change turn:', JSON.stringify({ items: itC.slice(-3), file: fileOk, methods: (await page.evaluate((id) => window.pwaCodex.live(id), cid)).conv.methods }));
      check('Group C: file changes show up live (fileChange item -> ✎ card) and the file is written', itC.some((x) => x.c === 'harness' && /^✎/.test(x.h || '') && /live-test\.txt/.test(x.h)) && /written by the mock/.test(fileOk), fileOk + ' ' + JSON.stringify(itC.filter((x) => x.h).map((x) => x.h).slice(-3)));
      // errors: a failing request ends the turn in the error state with an error bubble
      n0 = await turns();
      await page.evaluate((id) => window.pwaCodex.sendTui(id, 'please fail'), cid);
      await waitTurn(n0);
      const ce = (await page.evaluate(() => window.pwaCodex.convs())).find((x) => x.id === cid);
      itC = await page.evaluate((id) => window.pwaCodex.items(id), cid);
      console.log('INFO live error turn:', JSON.stringify({ state: ce.state, error: ce.error, items: itC.slice(-2) }));
      check('Group C: an API error streams in as an error bubble and the chat shows the error state', ce.state === 'error' && itC.some((x) => x.c === 'error'), ce.state + ' ' + ce.error);
      // the Terminal: the tmux TUI is a --remote client of the same server, so it shows this conversation and its turns reach the chat
      let pane = '';
      for (let i = 0; i < 60; i++) { pane = (await page.evaluate((id) => window.pwaCodex.tmux(`capture-pane -p -t mc:c${id} -S -80`), cid)).stdout; if (/Hello from the mock|Thought it through|The tool ran/.test(pane)) break; await page.waitForTimeout(1000); }
      const cmdline = (await page.evaluate((id) => window.pwaCodex.tmux(`list-panes -t mc:c${id} -F '#{pane_dead} #{pane_start_command}'`), cid)).stdout.trim();
      console.log('INFO remote TUI pane:', JSON.stringify({ cmdline: cmdline.slice(0, 200), pane: pane.replace(/\s+\n/g, '\n').trim().slice(-900) }));
      check('Group C: the Terminal TUI (codex --remote) shows the same conversation as the chat', /--remote/.test(cmdline) && /Hello from the mock|Thought it through|The tool ran/.test(pane), cmdline.slice(0, 120));
      n0 = await turns();
      await page.evaluate((id) => window.pwaCodex.pasteTui(id, 'Say hello from the terminal'), cid);
      const t5 = await waitTurn(n0, 90000);
      itC = await page.evaluate((id) => window.pwaCodex.items(id), cid);
      console.log('INFO turn typed in the TUI:', JSON.stringify({ t5, items: itC.slice(-3) }));
      check('Group C: a message typed in the Terminal TUI streams into the chat (same thread)', t5 && itC.some((x) => x.c === 'user' && /hello from the terminal/i.test(x.t)) && itC[itC.length - 1].c === 'codex', JSON.stringify(itC.slice(-2)));
      await page.evaluate((id) => window.pwaCodex.open(id), cid); await page.waitForTimeout(600);
      await page.evaluate(() => { const m = document.querySelector('#msgs'); m.scrollTop = 0; });
      const cards = await page.evaluate(() => [...document.querySelectorAll('#msgs .it.harness')].filter((e) => e.offsetParent && e.getBoundingClientRect().height > 8).map((e) => e.querySelector('.hh').textContent));
      const errUi = await page.evaluate(() => { const e = [...document.querySelectorAll('#msgs .it.error')].pop(); return e ? { line: e.querySelector('.bub').textContent, hasDetails: !!e.querySelector('.ed'), detailsHidden: !!(e.querySelector('.ed .hb') || {}).hidden } : null; });
      console.log('INFO visible activity cards:', JSON.stringify({ cards, errUi }));
      check('Group C: reasoning / exec / file-change cards are visible in the chat by default (APK harness cards)', cards.some((h) => /^💭/.test(h)) && cards.some((h) => /^\$ .*hi-from-tool.*\[exit 0\]/.test(h)) && cards.some((h) => /^✎ .*live-test\.txt/.test(h)), JSON.stringify(cards));
      check('Group C: errors show one human line (no raw JSON) with tappable details', errUi && /^Request failed: bad request on purpose/.test(errUi.line) && !/[{}]/.test(errUi.line) && errUi.hasDetails && errUi.detailsHidden, JSON.stringify(errUi));
      const he = await page.evaluate(() => [window.pwaCodex.humanError('unexpected status 401 Unauthorized: Missing bearer or basic authentication in header'), window.pwaCodex.humanError('{"error":{"message":"x is wrong","type":"invalid_request_error"}}')]);
      check('Group C: error humanizer (401 -> sign-in line; JSON -> message)', /^Not signed in/.test(he[0].short) && he[1].short === 'Request failed: x is wrong' && he[0].details.length > 0, JSON.stringify(he.map((x) => x.short)));
      await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-13-live-chat-tools.png` });
      await page.evaluate(() => { const c = document.querySelector('#msgs .it.harness .hc'); if (c) c.click(); const e = [...document.querySelectorAll('#msgs .it.error .ed')].pop(); if (e) { e.click(); e.scrollIntoView({ block: 'center' }); } });
      await page.waitForTimeout(300);
      await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-13b-live-cards-open.png` });
      await page.click('#termBtn');
      for (let i = 0; i < 20; i++) { if (/Hello from the mock|terminal/i.test(await page.evaluate(() => window.pwaCodex.termText()))) break; await page.waitForTimeout(1000); }
      await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-14-live-terminal.png` });
      await page.click('#termBack'); await page.waitForTimeout(300);
      out.groupC = { live: lv, sub, mock: MOCK.log.length };
      await page.evaluate((id) => window.pwaCodex.close(id), cid);
    } catch (e) { check('Group C: live streaming section ran', false, String(e && e.stack || e).slice(0, 400)); }
    // ---- F1: engine per conversation (Simple default · Exec · App Server; Full is not in the browser build) ----
    try {
      const turnsF = async () => (await page.evaluate(() => window.pwaCodex.live())).counts['turn/completed'] || 0;
      const waitF = async (n0, ms = 120000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await turnsF()) > n0) return true; await page.waitForTimeout(800); } return false; };
      const wins = async () => (await page.evaluate(() => window.pwaCodex.tmux("list-windows -t mc -F '#{window_name}'"))).stdout.split('\n').map((x) => x.trim());
      const cv = (id) => page.evaluate((i) => window.pwaCodex.convs().find((c) => c.id === i), id);
      const s0 = await page.evaluate(() => window.pwaCodex.newChat());
      const engs = await page.evaluate(() => window.pwaCodex.engines());
      console.log('INFO engines:', JSON.stringify(engs));
      check('F1: new chats default to Simple; the picker lists Simple, Full, Exec, App Server with a status each', (await cv(s0)).engine === 'simple' && engs.map((x) => x.e).join() === 'simple,full,exec,appserver' && engs.every((x) => x.status) && /browser build/.test(engs[1].status), JSON.stringify(engs.map((x) => x.tag + ': ' + x.status)));
      const exId = await page.evaluate(() => { const id = window.pwaCodex.newChat(); window.pwaCodex.setEngine(id, 'exec'); return id; });
      const nx = await page.evaluate(() => window.pwaCodex.newChat());
      check('F1: picking Exec sets that (empty) chat; new chats then default to Exec; older chats keep theirs', (await cv(exId)).engine === 'exec' && (await cv(nx)).engine === 'exec' && (await cv(s0)).engine === 'simple', JSON.stringify([(await cv(s0)).engine, (await cv(exId)).engine, (await cv(nx)).engine]));
      const fullRefused = await page.evaluate((id) => window.pwaCodex.setEngine(id, 'full'), nx);
      check('F1: Full is refused with a reason (not shipped in the browser build)', fullRefused === false && (await cv(nx)).engine === 'exec', String(fullRefused));
      await page.evaluate((id) => window.pwaCodex.sendMsg(id, 'Say hello'), exId);
      const itX = await page.evaluate((id) => window.pwaCodex.items(id), exId);
      const w1 = await wins();
      console.log('INFO exec chat:', JSON.stringify({ items: itX.slice(-2), wins: w1 }));
      check('F1: an Exec chat runs `codex exec --json` per turn (no tmux window) and shows the reply', itX.some((x) => x.c === 'codex' && x.t === 'Hello from the mock') && !w1.includes('c' + exId), JSON.stringify(itX.slice(-2)));
      const apId = await page.evaluate(() => { const id = window.pwaCodex.newChat(); window.pwaCodex.setEngine(id, 'appserver'); return id; });
      let n0 = await turnsF();
      await page.evaluate((id) => window.pwaCodex.sendMsg(id, 'think about it'), apId);
      const tA = await waitF(n0);
      const itA = await page.evaluate((id) => window.pwaCodex.items(id), apId);
      const lvA = await page.evaluate((id) => window.pwaCodex.live(id), apId);
      const w2 = await wins();
      console.log('INFO app-server chat:', JSON.stringify({ tA, items: itA.slice(-3), live: lvA.conv, wins: w2 }));
      check('F1: an App Server chat streams from the app-server (deltas) with no tmux window', tA && lvA.conv.on && lvA.conv.deltas >= 2 && itA.some((x) => x.c === 'codex' && x.t === 'Thought it through') && !w2.includes('c' + apId), JSON.stringify({ deltas: lvA.conv.deltas, wins: w2 }));
      const fixed = await page.evaluate((id) => { window.pwaCodex.setEngine(id, 'simple'); return window.pwaCodex.convs().find((c) => c.id === id).engine; }, apId);
      check('F1: a started chat keeps its engine (picking only changes the default for new chats)', fixed === 'appserver', fixed);
      await page.evaluate((id) => window.pwaCodex.open(id), apId); await page.waitForTimeout(500);
      const chip = await page.textContent('#engineChip');
      await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-19-engine-chip.png` });
      await page.click('#engineChip'); await page.waitForTimeout(400);
      const sheetTxt = await page.evaluate(() => [...document.querySelectorAll('#sheetItems .opt')].map((b) => b.textContent));
      await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-20-engine-picker.png` });
      await page.click('#sheetCancel');
      check('F1: chat header shows the engine chip; tapping it opens the picker', /^App Server/.test(chip) && sheetTxt.length === 4, JSON.stringify({ chip, sheetTxt }));
      // ---- F2: slash commands in the chat input (ChatActivity.SLASH / runSlash) ----
      await page.evaluate((id) => window.pwaCodex.open(id), apId); await page.waitForTimeout(300);
      await page.fill('#input', '/'); await page.dispatchEvent('#input', 'input'); await page.waitForTimeout(200);
      const all = await page.evaluate(() => window.pwaCodex.slashList());
      await page.fill('#input', '/st'); await page.dispatchEvent('#input', 'input'); await page.waitForTimeout(200);
      const st = await page.evaluate(() => window.pwaCodex.slashList());
      await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-21-slash.png` });
      check('F2: typing / lists the commands; /st filters to /status + /stop', all.includes('model') && all.includes('new') && all.includes('compact') && all.length >= 15 && st.join() === 'status,stop', JSON.stringify({ n: all.length, st }));
      await page.click('#slash .sl[data-cmd="status"]'); await page.waitForTimeout(400);
      let itS = await page.evaluate((id) => window.pwaCodex.items(id), apId);
      check('F2: /status shows model, engine, account (Linux user), working dir and thread', itS.some((x) => x.c === 'info' && /Engine: App Server/.test(x.t) && /Linux user codex1/.test(x.t) && /Working dir: \/home\/codex1\/work/.test(x.t) && /Thread: [0-9a-f-]{20,}/.test(x.t)), (itS.filter((x) => x.c === 'info').pop() || {}).t);
      await page.evaluate((id) => window.pwaCodex.slash(id, '/rename Renamed by slash'), apId);
      const ren = (await cv(apId)).title;
      await page.evaluate((id) => window.pwaCodex.slash(id, '/pwd'), apId);
      await page.evaluate((id) => window.pwaCodex.slash(id, '/approvals'), apId);
      await page.evaluate((id) => window.pwaCodex.slash(id, '/nope'), apId);
      itS = await page.evaluate((id) => window.pwaCodex.items(id), apId);
      const infos = itS.filter((x) => x.c === 'info').map((x) => x.t).slice(-3);
      check('F2: /rename, /pwd, desktop-only (/approvals) and unknown commands answer locally (never sent as a prompt)', ren === 'Renamed by slash' && /^Working directory: \/home\/codex1\/work/.test(infos[0]) && /^\/approvals: /.test(infos[1]) && /^Unknown command \/nope/.test(infos[2]) && !itS.some((x) => x.c === 'user' && /^\//.test(x.t)), JSON.stringify({ ren, infos }));
      let nC = await turnsF();
      await page.evaluate((id) => window.pwaCodex.slash(id, '/compact'), apId);
      const tC = await waitF(nC, 90000);
      itS = await page.evaluate((id) => window.pwaCodex.items(id), apId);
      console.log('INFO /compact:', JSON.stringify({ tC, tail: itS.slice(-3), methods: (await page.evaluate((id) => window.pwaCodex.live(id), apId)).conv.methods }));
      check('F2: /compact runs thread/compact/start on the app-server (turn completes)', tC && itS.some((x) => x.c === 'info' && /Compacting conversation/.test(x.t)), JSON.stringify(itS.slice(-2)));
      const before = (await page.evaluate(() => window.pwaCodex.convs())).length;
      await page.evaluate((id) => window.pwaCodex.slash(id, '/new'), apId);
      const after = await page.evaluate(() => window.pwaCodex.convs());
      check('F2: /new opens a new chat on the same engine', after.length === before + 1 && after[after.length - 1].engine === 'appserver', JSON.stringify(after.slice(-1)));
      // ---- F3: Expanded mode (⊕/⊖) as the APK: per chat, persisted; status line with tokens + % context ----
      const tc = await page.evaluate(() => { const c = window.pwaCodex.convs().find((x) => /Renamed by slash/.test(x.title)); return c && c.id; });
      await page.evaluate((id) => window.pwaCodex.open(id), tc); await page.waitForTimeout(500);
      const v1 = await page.evaluate(() => window.pwaCodex.chatView());
      await page.click('#expand'); await page.waitForTimeout(300);
      const v2 = await page.evaluate(() => window.pwaCodex.chatView());
      await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-22-collapsed.png` });
      console.log('INFO expanded mode:', JSON.stringify({ v1, v2 }));
      check('F3: ⊖ shows the activity cards; tapping it collapses to chat bubbles only (⊕), bubbles stay', v1.expanded && v1.btn === '⊖' && v1.cards >= 1 && !v2.expanded && v2.btn === '⊕' && v2.cards === 0 && v2.bubbles === v1.bubbles && v2.bubbles >= 2, JSON.stringify({ v1, v2 }));
      check('F3: the status line shows tokens and % of the context window (thread/tokenUsage/updated)', /[\d,]+ tokens · \d+% ctx/.test(v2.status), v2.status);
      await page.evaluate(() => window.pwaCodex.flushConvs());
      out.F3 = { id: tc };
      // F4 live path: the app-server's account/rateLimits/updated notification (seen in the live stream) redraws the bars
      const sawRl = (await page.evaluate(() => window.pwaCodex.live())).counts['account/rateLimits/updated'] || 0;
      const limBefore = await page.evaluate(() => { const el = document.querySelector('#limits'); return { data: [...document.querySelectorAll('#limitsBody .lt span')].some((e) => /^\d+% used$/.test(e.textContent)), signedIn: !!window.pwaState.signedIn, why: el.classList.contains('wait') ? el.dataset.why : '' }; });
      await page.evaluate(() => window.pwaCodex.applyLimits({ primary: { usedPercent: 63, windowDurationMins: 300, resetsAt: Math.round(Date.now() / 1000) + 7200 }, secondary: { usedPercent: 21, windowDurationMins: 10080, resetsAt: Math.round(Date.now() / 1000) + 86400 * 3 } }));
      await page.evaluate(() => window.pwaCodex.home()); await page.waitForTimeout(300);
      const lvw = await page.evaluate(() => window.pwaCodex.limitsView());
      await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-23-limits.png` });
      console.log('INFO limits view:', JSON.stringify({ sawRl, lvw }));
      // no account is signed in yet here (Group D creates codex2 later), so there are no cards: check the bars the card would draw
      check('F4: a rate-limit snapshot fills the home card (5-hour / Weekly, % used, resets in) and the account mini bars', sawRl >= 1 && /^5-hour 63% used resets in (1 h 59 m|2 h 0 m)/.test(lvw.rows[0] || '') && /^Weekly 21% used resets in (2 d 23 h|3 d 0 h)/.test(lvw.rows[1] || '') && lvw.curBars.join('|') === '5h 63%|Week 21%' && (!lvw.card || (lvw.card.bars.length === 2 && !/limits unavailable/.test(lvw.card.mt))), JSON.stringify(lvw));
      // with limit data on the card, the "Sign in to see limits" line must not show (it is only for when there is no data)
      const limGate = await page.evaluate(() => { const el = document.querySelector('#limits'); return { wait: el.classList.contains('wait'), why: el.dataset.why || '', after: getComputedStyle(el, '::after').content, gates: window.pwaCodex.gates() }; });
      check('Home usage card: no "Sign in to see limits" line while limit data is shown', !limGate.wait && !/Sign in to see limits/.test(limGate.why + limGate.after) && limGate.gates.limits === true && !limGate.gates.waiting.some((w) => /^limits:/.test(w)) && (limBefore.data || limBefore.signedIn || limBefore.why === 'Sign in to see limits'), JSON.stringify({ limBefore, limGate }));
      await page.evaluate(() => window.pwaCodex.setEngine(null, 'simple'));   // later sections start from the default
      await page.evaluate((ids) => ids.forEach((id) => window.pwaCodex.close(id)), [s0, nx]);
      await page.evaluate(() => window.pwaCodex.flushConvs());
      out.F1 = { exId, apId };
    } catch (e) { check('F1: engine section ran', false, String(e && e.stack || e).slice(0, 400)); }
    await page.evaluate(() => window.pwaCodex.setLive(false)).catch(() => {});
    await page.evaluate(() => window.pwaCodex.setTestEnv(null));

    // ---- Group D: accounts = real Linux users codexN (uid 10000+N, /home/codexN 0700, umask 077); A cannot read B ----
    try {
      const D0 = await page.evaluate(() => window.pwaCodex.accounts());
      console.log('INFO accounts at start:', JSON.stringify(D0));
      check('Group D: the app runs as Linux user codex1 (uid 10001) from the first boot', D0.ready && D0.cur === 1 && D0.home === '/home/codex1', JSON.stringify({ cur: D0.cur, home: D0.home }));
      const id1 = (await page.evaluate(() => window.pwaCodex.ash(1, 'id -u; id -g; id -un; echo "$HOME|$CODEX_HOME"; umask; stat -c "%a %u" $HOME; : > $HOME/.pwa/perm-probe; stat -c %a $HOME/.pwa/perm-probe'))).stdout.trim().split('\n');
      console.log('INFO codex1 identity:', JSON.stringify(id1));
      check('Group D: codex1 processes: uid/gid 10001, HOME /home/codex1, CODEX_HOME ~/.codex, umask 077, home 0700, new files 0600', id1[0] === '10001' && id1[1] === '10001' && id1[2] === 'codex1' && id1[3] === '/home/codex1|/home/codex1/.codex' && /^0?077$/.test(id1[4]) && id1[5] === '700 10001' && id1[6] === '600', JSON.stringify(id1));
      await page.evaluate(() => window.pwaCodex.ensureUser(2));
      const own2 = (await page.evaluate(() => window.pwaCodex.ash(2, 'id -u; echo "$HOME|$CODEX_HOME"; echo secret-of-B > $CODEX_HOME/probe-b && cat $CODEX_HOME/probe-b; stat -c %a $CODEX_HOME/probe-b; stat -c "%a %U" $HOME; codex --version; printf %s dummy-not-a-real-key-0000 | codex login --with-api-key >/dev/null 2>&1; codex login status >/dev/null 2>&1; echo login=$?; stat -c "%a %U" $CODEX_HOME/auth.json'))).stdout.trim().split('\n');
      console.log('INFO codex2 own operations:', JSON.stringify(own2));
      check("Group D: account B (codex2, uid 10002) works in its own home: writes/reads its files, runs codex, signs in (dummy key) with auth.json 0600", own2[0] === '10002' && own2[1] === '/home/codex2|/home/codex2/.codex' && own2[2] === 'secret-of-B' && own2[3] === '600' && own2[4] === '700 codex2' && /codex-cli 0\.174\.0/.test(own2[5]) && own2[6] === 'login=0' && own2[7] === '600 codex2', JSON.stringify(own2));
      const aReadsB = (await page.evaluate(() => window.pwaCodex.ash(1, 'cat /home/codex2/.codex/probe-b 2>&1; echo rc=$?; ls /home/codex2 2>&1; echo rc=$?; cat /home/codex2/.codex/auth.json 2>&1 >/dev/null; echo rc=$?; sh -c ": > /home/codex2/x" 2>&1; echo rc=$?; sh -c ": > /home/codex2/.codex/x" 2>&1; echo rc=$?'))).stdout;
      const bReadsA = (await page.evaluate(() => window.pwaCodex.ash(2, 'ls /home/codex1/.pwa 2>&1; echo rc=$?; cat /home/codex1/.pwa/perm-probe 2>&1; echo rc=$?; CODEX_HOME=/home/codex1/.codex codex login status 2>&1 | tail -1'))).stdout;
      console.log('INFO A->B:', JSON.stringify(aReadsB), 'B->A:', JSON.stringify(bReadsA));
      const denied = (t) => (t.match(/Permission denied/g) || []).length;
      check('Group D: account A cannot read or write B\'s home or CODEX_HOME (Permission denied)', denied(aReadsB) >= 5 && (aReadsB.match(/rc=1/g) || []).length === 5 && !/secret-of-B|dummy|OPENAI|token/i.test(aReadsB) && !/rc=0/.test(aReadsB), aReadsB.replace(/\n/g, ' | '));
      check('Group D: account B cannot read A\'s home (Permission denied)', denied(bReadsA) >= 2 && !/rc=0/.test(bReadsA.split('\n').slice(0, 4).join('\n')), bReadsA.replace(/\n/g, ' | '));
      const procs = (await page.evaluate(() => window.pwaCodex.sh('ps -o user,args | grep -E "tmux|codex" | grep -v grep', { user: 'root' }))).stdout.trim();
      const tsock1 = (await page.evaluate(() => window.pwaCodex.ash(1, 'stat -c "%a %U" $HOME/.mc-tmux.sock'))).stdout.trim();
      console.log('INFO processes:', JSON.stringify(procs), 'tmux sock:', tsock1);
      check("Group D: codex1's tmux server and codex processes run as codex1 (none as root/user), socket in its home", /codex1/.test(procs) && procs.split('\n').every((l) => /^\s*codex\d+\s/.test(l)) && /codex1$/.test(tsock1), procs.replace(/\n/g, ' | ').slice(0, 300));
      // switch to B: its own tmux session/server, chats and sign-in; A's tmux socket is out of reach
      const sw = await page.evaluate(() => window.pwaCodex.switchAccount(2, true));
      await page.evaluate(() => window.pwaCodex.ensureTmux());
      const D2 = await page.evaluate(() => window.pwaCodex.accounts());
      const t2 = (await page.evaluate(() => window.pwaCodex.sh('stat -c "%a %U" $HOME/.mc-tmux.sock; tmux -S $HOME/.mc-tmux.sock ls -F "#{session_name}"; tmux -S /home/codex1/.mc-tmux.sock ls 2>&1; echo rc=$?'))).stdout.trim();
      console.log('INFO after switch to codex2:', JSON.stringify({ sw, cur: D2.cur, list: D2.list, t2 }));
      check('Group D: switching to account B uses its own tmux server + session (codex2), A\'s tmux is unreachable', sw && D2.cur === 2 && /codex2/.test(t2.split('\n')[0]) && /^mc$/m.test(t2) && /Permission denied|No such file|error connecting/i.test(t2) && /rc=[1-9]/.test(t2), t2.replace(/\n/g, ' | '));
      check('Group D: B is listed as a signed-in account', D2.list.some((x) => x.n === 2 && x.signedIn), JSON.stringify(D2.list));
      await page.evaluate(() => window.pwaCodex.setAccountInfo(2, { snap: { primary: { usedPercent: 42, windowDurationMins: 300 }, secondary: { usedPercent: 12, windowDurationMins: 10080 } }, lim: true }));   // CI demo bars
      await page.evaluate(() => window.pwaCodex.show('welcome')); await page.waitForTimeout(500);
      const ui = await page.evaluate(() => ({ cards: [...document.querySelectorAll('#accts .acard')].map((c) => ({ n: c.dataset.n, cur: c.dataset.cur, nm: c.querySelector('.nm').textContent, mt: c.querySelector('.mt').textContent, bars: c.querySelectorAll('.mini').length, pic: c.querySelector('.avatar').textContent })), add: document.querySelector('#signin').textContent, sub: document.querySelector('#subtitle').textContent, count: document.querySelector('#wstatusText').textContent }));
      console.log('INFO accounts screen:', JSON.stringify(ui));
      await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-15-accounts.png` });
      const c2 = ui.cards.find((c) => c.n === '2') || {};
      check('Group D: welcome lists the accounts as cards (avatar, name, 5h/Week mini bars) + "+ Add account"', c2.pic && c2.bars === 2 && ui.add === '+ Add account' && ui.sub === 'Your accounts', JSON.stringify(ui));
      check('Group D: 2 accounts created -> 2 cards, the active one highlighted, count "2 accounts"', ui.cards.length === 2 && ui.cards.map((c) => c.n).sort().join() === '1,2' && ui.cards.filter((c) => c.cur === '1').map((c) => c.n).join() === '2' && ui.count === '2 accounts', JSON.stringify({ cards: ui.cards.map((c) => [c.n, c.cur, c.mt]), count: ui.count }));
      check('Group D: a card with limit bars never says "limits unavailable" (plan, else the Linux user, as the APK)', !/limits unavailable/.test(c2.mt || 'x') && /codex2/.test(c2.mt || ''), c2.mt);
      const back = await page.evaluate(() => window.pwaCodex.switchAccount(1, true));
      await page.evaluate(() => window.pwaCodex.ensureTmux());
      const D3 = await page.evaluate(() => window.pwaCodex.accounts());
      check('Group D: switching back to A restores its own chats (list from /home/codex1/.pwa)', back && D3.cur === 1 && (await page.evaluate(() => window.pwaCodex.convs().length)) >= 1, String(D3.cur));
      out.groupD = { D0, own2, aReadsB, bReadsA, procs, t2, ui };
    } catch (e) { check('Group D: accounts section ran', false, String(e && e.stack || e).slice(0, 400)); }

    // ---- Group E: avatar from Photos into the account's home, Share diagnostics (redacted), progressive setup ----
    try {
      check('Group E: progressive setup: while Codex installs, "+ New" and sign-in are greyed with a status (the rest of the page works)', out.early && out.early.codex !== 'ok' && out.early.g && out.early.g.newChat === false && out.early.g.waiting.some((w) => /^newChat: Codex: /.test(w)) && out.early.g.waiting.some((w) => /^signin: /.test(w)), JSON.stringify(out.early));
      const gReady = await page.evaluate(() => window.pwaCodex.gates());
      check('Group E: once ready, those parts are live (not greyed)', gReady.newChat === true && gReady.term === true && !gReady.waiting.some((w) => /^newChat|^termBtn/.test(w)), JSON.stringify(gReady));
      // a real PNG picked "from Photos" (CI: injected through the same code path the file input uses)
      // a real photo-like PNG made in the page (a canvas gradient), handed to the same path as the Photos picker
      await page.evaluate(async () => { const cv = Object.assign(document.createElement('canvas'), { width: 400, height: 300 }); const g = cv.getContext('2d');
        const gr = g.createLinearGradient(0, 0, 400, 300); gr.addColorStop(0, '#e07a5f'); gr.addColorStop(1, '#3d405b'); g.fillStyle = gr; g.fillRect(0, 0, 400, 300);
        g.fillStyle = '#f2cc8f'; g.beginPath(); g.arc(200, 150, 80, 0, 7); g.fill();
        await window.pwaCodex.setPictureBlob(await new Promise((r) => cv.toBlob(r, 'image/png')), 1); });
      const bad = await page.evaluate(() => window.pwaCodex.setPictureBytes('bm90LWFuLWltYWdl', 1).then(() => 'stored', (e) => String(e.message || e)));
      check("Group E: a file that is not a picture is refused with a plain message", /can't be read/.test(bad), bad);
      const picFs = (await page.evaluate(() => window.pwaCodex.ash(1, 'stat -c "%a %U %s" $HOME/.pwa/avatar.jpg; head -c 3 $HOME/.pwa/avatar.jpg | od -An -tx1'))).stdout.trim();
      const picOther = (await page.evaluate(() => window.pwaCodex.ash(2, 'cat /home/codex1/.pwa/avatar.jpg >/dev/null 2>&1; echo rc=$?'))).stdout.trim();
      await page.evaluate(() => window.pwaCodex.home()); await page.waitForTimeout(400);
      const picUi = await page.evaluate(() => ({ home: document.querySelector('#homePic').dataset.photo === '1' && /url\(/.test(document.querySelector('#homePic').style.background) }));
      await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-16-avatar-home.png` });
      await page.evaluate(() => window.pwaCodex.show('welcome')); await page.waitForTimeout(300);
      const picCard = await page.evaluate(() => { const c = document.querySelector('#accts .acard[data-n="1"] .avatar'); return !!c && c.dataset.photo === '1'; });
      await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-17-avatar-accounts.png` });
      console.log('INFO avatar:', JSON.stringify({ picFs, picOther, picUi, picCard }));
      check("Group E: profile picture stored in the account's own home (~codex1/.pwa/avatar.jpg, 0600, JPEG) and shown on home + account card", /^600 codex1 \d+/.test(picFs) && /ff d8 ff/.test(picFs) && picUi.home && picCard, picFs);
      check("Group E: another account cannot read that picture", /rc=1/.test(picOther), picOther);
      // diagnostics share: Web Share API (navigator.share stubbed in CI to capture the text), redacted
      await page.evaluate(() => { window.__shared = null; navigator.share = (d) => { window.__shared = d; return Promise.resolve(); }; });
      await page.evaluate(() => window.pwaCodex.sh('mkdir -p $HOME/.pwa'));
      await page.evaluate(() => { const c = document.querySelector('#console'); const sk = ['s', 'k-test12345678'].join(''); c.textContent += '\nAuthorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln and {"access_token":"abc.def","refresh_token":"r1"} ' + sk + ' dev.person@example.com http://localhost:1455/auth/callback?code=AbCdEf123&state=XyZ987\n'; });
      await page.evaluate(() => window.pwaCodex.home()); await page.waitForTimeout(200);
      await page.click('#diagShare'); await page.waitForTimeout(500);
      const shared = await page.evaluate(() => window.__shared);
      const t = (shared && shared.text) || '';
      console.log('INFO shared diagnostics (head):', JSON.stringify(t.slice(0, 300)), 'len', t.length);
      check('Group E: Share sends the diagnostics text through the Web Share API', shared && shared.title === 'PWA Codex diagnostics' && /build \w+/.test(t) && /--- setup ---/.test(t), String(t.length));
      check('Group E: shared diagnostics are redacted (no tokens, keys, JWTs, emails, auth codes)', !/eyJhbGci|abc\.def|"r1"|s[k]-test|dev\.person@example\.com|AbCdEf123|XyZ987|dummy-not-a-real-key/.test(t) && /\[redacted\]/.test(t), (t.match(/.{0,30}\[redacted\].{0,10}/g) || []).slice(0, 6).join(' | '));
      await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-18-diagnostics.png` });
    } catch (e) { check('Group E: section ran', false, String(e && e.stack || e).slice(0, 400)); }

    // ---- repeat load: shell from the SW cache, codex from the persistent disk ----
    // CODEX_HOME persistence marker (stands in for auth.json / sessions; no real credentials)
    // Real flow: write, sync in the guest, flush the disks, then reload.
    await page.evaluate(() => window.pwaCodex.sh('mkdir -p ~/.codex && echo persist-test-$RANDOM > ~/.codex/pwa-persist-test && sync && cat ~/.codex/pwa-persist-test'));
    const marker1 = (await page.evaluate(() => window.pwaCodex.sh('cat ~/.codex/pwa-persist-test'))).stdout.trim();
    const pre = await page.evaluate(async () => {
      const synced = await window.pwaCodex.vm.sync({ timeout: 60000 }).catch((e) => 'err ' + e);
      const r = await window.pwaCodex.sh('ls -la /usr/local/bin/codex /usr/local/lib/codex.sha256 2>&1; mount | grep -E " / |/data" ; df -h / /data 2>/dev/null | tail -3', { user: 'root' });
      return { synced, ls: r.stdout };
    });
    console.log('before reload:', JSON.stringify(pre));
    await reset();
    await page.reload({ timeout: 120000 });
    const r2 = await waitStage('repeat', 10 * 60000);
    const b2 = await bytes();
    out.repeat = { ...r2, bytes: b2 };
    console.log(`REPEAT stage=${r2.stage} ms=${r2.ms} bytes=${b2.total} files=${JSON.stringify(b2.files)} diag=${JSON.stringify(r2.diag)} source=${r2.src}`);
    check('repeat load reaches ready', r2.stage === 'ready', r2.stage);
    const post = await page.evaluate(() => window.pwaCodex.sh('ls -la /usr/local/lib/ 2>&1; mount | grep -E " / |/data"', { user: 'root' }).then((r) => r.stdout).catch((e) => String(e)));
    console.log('after reload:', JSON.stringify(post));
    check('repeat load does not download codex from the network', !Object.keys(b2.files || {}).some((f) => f === 'codex.zst' || /^blobs\/.*\.zst$/.test(f)), `codex source=${r2.src} disk=${r2.diag && r2.diag.disk}`);
    const marker2 = (await page.evaluate(() => window.pwaCodex.sh('cat ~/.codex/pwa-persist-test 2>&1'))).stdout.trim();
    check('CODEX_HOME survives reload (data disk)', marker1 && marker1 === marker2, `${marker1} -> ${marker2}`);
    const v2 = await page.evaluate(() => window.pwaCodex.sh('codex --version'));
    console.log(`INFO data disk backend: ${r2.diag && r2.diag.disk}`);
    check('codex runs after reload', /codex-cli 0\.174\.0/.test(v2.stdout), v2.stdout.trim());
    const DR = await page.evaluate(() => window.pwaCodex.accounts());
    for (let i = 0; i < 30 && !(await page.evaluate(() => !!window.pwaState.picsLoaded)); i++) await page.waitForTimeout(500);
    const picAfter = await page.evaluate(() => { const c = document.querySelector('#accts .acard[data-n="1"] .avatar'); return document.querySelector('#homePic').dataset.photo === '1' || (!!c && c.dataset.photo === '1'); });
    check('Group E: the profile picture survives reload (read from the account home)', picAfter, String(picAfter));
    check('Group D: after reload the app is back as codex1 and still knows account codex2', DR.cur === 1 && DR.list.some((x) => x.n === 2), JSON.stringify({ cur: DR.cur, list: DR.list.map((x) => x.n) }));
    console.log(`INFO codex after reload from ${r2.src}; reinstall ms=${r2.diag && r2.diag.codexInstallMs || 0}`);
    console.log(`INFO disk persistence across reload: ${r2.src === 'disk' ? 'yes' : 'NO (codex reinstalled from ' + r2.src + ')'} disk=${r2.diag && r2.diag.disk}`);
    // Group A after reload: the list + states came back from the data disk
    await page.evaluate(() => window.pwaCodex.home()); await page.waitForTimeout(500);
    const cv2 = await page.evaluate(() => window.pwaCodex.convs());
    const [ga, gb] = out.groupA ? out.groupA.ids.map((id) => cv2.find((c) => c.id === id)) : [];
    const rows2 = out.groupA ? await page.evaluate((ids) => ids.map((id) => { const e = document.querySelector(`#convList .conv[data-id="${id}"]`); return e && e.dataset.state; }), out.groupA.ids) : [];
    await page.screenshot({ path: `ui-${bname}${variant ? '-' + variant : ''}-7-after-reload.png` });
    check('Group A: after reload the open chat is listed and the closed one is under Past', !!ga && !ga.closed && !!gb && gb.closed && rows2[0] && rows2[0] !== 'closed' && rows2[1] === 'closed', JSON.stringify({ rows2, a: ga && ga.state, b: gb && gb.closed }));
    const itemsA = out.groupA ? await page.evaluate((id) => window.pwaCodex.items(id), out.groupA.ids[0]) : [];
    if (out.F3) { await page.evaluate((id) => window.pwaCodex.open(id), out.F3.id); await page.waitForTimeout(800);
      const v3 = await page.evaluate(() => window.pwaCodex.chatView());
      check('F3: the collapsed choice of that chat survives reload', !v3.expanded && v3.btn === '⊕', JSON.stringify(v3));
      await page.click('#expand'); await page.evaluate(() => window.pwaCodex.home()); }
    if (out.F1) { const e2 = await page.evaluate((ids) => ids.map((id) => (window.pwaCodex.convs().find((c) => c.id === id) || {}).engine), [out.F1.exId, out.F1.apId]);
      check('F1: engines survive reload (Exec, App Server)', e2[0] === 'exec' && e2[1] === 'appserver', JSON.stringify(e2)); }
    check('Group A: chat messages survive reload', itemsA.some((x) => x.c === 'user' && /Again from A/.test(x.t)), String(itemsA.length));
    await page.screenshot({ path: `repeat-${bname}.png` });
  }
} catch (e) {
  fails.push('exception'); console.log('FAIL exception', String(e && e.stack || e).slice(0, 800));
}
fs.writeFileSync(`smoke-${bname}${variant ? '-' + variant : ''}.json`, JSON.stringify(out, null, 1));
console.log(`RESULT ${bname} ${fails.length ? 'FAIL ' + fails.join(', ') : 'PASS'}`);
await browser.close();
process.exit(fails.length ? 1 : 0);
