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
const ctx = await browser.newContext();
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

    // ---- login: auth URL + guest port 1455 reachable from the page ----
    const lg = await page.evaluate(async () => {
      await window.pwaCodex.sh('mkdir -p /tmp/chl');
      const pty = await window.pwaCodex.vm.spawn('codex', ['login'], { cols: 400, rows: 40, env: { CODEX_HOME: '/tmp/chl' } });
      const rd = pty.output.getReader(); const dec = new TextDecoder(); let text = ''; const t0 = Date.now();
      while (Date.now() - t0 < 60000 && !/redirect_uri=/.test(text)) { const r = await rd.read(); if (r.done) break; text += dec.decode(r.value); }
      const m = /redirect_uri=([^&\s]+)/.exec(text);
      const fwd = await window.pwaCodex.forwardCallback('http://127.0.0.1:1455/auth/callback?code=fake&state=wrong');
      pty.kill('KILL');
      return { redirect: m && decodeURIComponent(m[1]), fwd };
    });
    out.login = lg;
    check('login redirect is 127.0.0.1:1455', lg.redirect === 'http://127.0.0.1:1455/auth/callback', lg.redirect);
    check('page reaches guest :1455 (State mismatch expected)', lg.fwd && lg.fwd.status === 400 && /State mismatch/.test(lg.fwd.body), JSON.stringify(lg.fwd));

    // ---- app-server JSON-RPC (limits path; logged out, so an error answer is expected) ----
    const as = await page.evaluate(() => window.pwaCodex.appServer([['acct', 'account/read', {}], ['rl', 'account/rateLimits/read', { excludeResetCreditDetails: true }]], 120000).then((r) => JSON.stringify(r).slice(0, 600)).catch((e) => 'ERR ' + e));
    console.log('app-server:', as);
    check('codex app-server answers JSON-RPC', /"(result|error)"/.test(as), as.slice(0, 160));

    // ---- repeat load: shell from the SW cache, codex from the persistent disk ----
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
    check('repeat load does not download codex', !(b2.files || {})['codex.zst'], `codex source=${r2.src} disk=${r2.diag && r2.diag.disk}`);
    await page.screenshot({ path: `repeat-${bname}.png` });
  }
} catch (e) {
  fails.push('exception'); console.log('FAIL exception', String(e && e.stack || e).slice(0, 800));
}
fs.writeFileSync(`smoke-${bname}${variant ? '-' + variant : ''}.json`, JSON.stringify(out, null, 1));
console.log(`RESULT ${bname} ${fails.length ? 'FAIL ' + fails.join(', ') : 'PASS'}`);
await browser.close();
process.exit(fails.length ? 1 : 0);
