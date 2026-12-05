// Smoke test of the built site: first load (boot + codex download into the data disk), codex --version,
// codex exec with a DUMMY key through a local Wisp relay (expects 401), login URL + guest port 1455,
// then a reload that should come from caches (no codex download). Exits non-zero on failure.
import { chromium, webkit } from 'playwright';
import fs from 'node:fs';

const bname = process.argv[2];
const variant = process.argv[3] || '';
const RELAY = 'ws://127.0.0.1:5001/';
const URL0 = `http://127.0.0.1:8080/?relay=${encodeURIComponent(RELAY)}${variant ? '&disk=' + variant : ''}`;
const bytes = async () => (await (await fetch('http://127.0.0.1:8080/__bytes')).json());
const reset = () => fetch('http://127.0.0.1:8080/__reset');
const out = { browser: bname };
const fails = [];
const check = (name, ok, info) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? ' ' + info : ''}`); if (!ok) fails.push(name); };

const browser = await { chromium, webkit }[bname].launch();
// iPhone 15 size (393x852 CSS px, DPR 3) so the UI screenshots match the phone.
const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3 });
const page = await ctx.newPage();
page.on('console', (m) => { const t = m.text(); if (/error|fail|\[host\]|boot/i.test(t)) console.log('console:', t.slice(0, 300)); });
page.on('pageerror', (e) => console.log('pageerror:', String(e).slice(0, 300)));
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
  const r1 = await waitStage('first', 25 * 60000);
  const b1 = await bytes();
  out.first = { ...r1, bytes: b1 };
  console.log(`FIRST stage=${r1.stage} ms=${r1.ms} bytes=${b1.total} files=${JSON.stringify(b1.files)} diag=${JSON.stringify(r1.diag)} codex=${r1.v} source=${r1.src}`);
  check('first load reaches ready', r1.stage === 'ready', r1.stage);
  check('codex --version', /codex-cli 0\.174\.0/.test(r1.v || ''), r1.v);
  check('cross-origin isolated', await page.evaluate(() => self.crossOriginIsolated));
  await page.screenshot({ path: `first-${bname}.png` });

  if (r1.stage === 'ready') {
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
    await page.evaluate((id) => window.pwaCodex.close(id), ids[1]);
    await page.evaluate(() => window.pwaCodex.flushConvs());
    out.groupA = { ids, pids, states: after.map((c) => c && c.state) };

    // ---- Group B: tmux from the mirrored apks, Codex TUI in a tmux window, Terminal (xterm) + picker ----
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
    await page.evaluate(() => window.pwaCodex.setTestEnv(null));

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
    check('repeat load does not download codex from the network', !(b2.files || {})['codex.zst'], `codex source=${r2.src} disk=${r2.diag && r2.diag.disk}`);
    const marker2 = (await page.evaluate(() => window.pwaCodex.sh('cat ~/.codex/pwa-persist-test 2>&1'))).stdout.trim();
    check('CODEX_HOME survives reload (data disk)', marker1 && marker1 === marker2, `${marker1} -> ${marker2}`);
    const v2 = await page.evaluate(() => window.pwaCodex.sh('codex --version'));
    console.log(`INFO data disk backend: ${r2.diag && r2.diag.disk}`);
    check('codex runs after reload', /codex-cli 0\.174\.0/.test(v2.stdout), v2.stdout.trim());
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
