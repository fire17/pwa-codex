// PWA Codex: the official OpenAI Codex CLI (aarch64 musl) inside unkernel (Linux 7.3 in wasm,
// Alpine 3.24 aarch64). Internet: the same Wisp "baton" relay as pwa-linux. No API keys, ever.
import * as U from './unkernel/web.mjs';
import { Decompress } from './vendor/fzstd.mjs';

const BUILD = '__BUILD__';
const B = await fetch('build.json?v=' + BUILD, { cache: 'no-store' }).then((r) => r.json()).catch(() => ({}));
const $ = (s) => document.querySelector(s);
const qs = new URLSearchParams(location.search);
const S = (window.pwaState = { stage: 'start', steps: {}, diag: {}, codexSource: null, signedIn: null, errors: [] });

// ---------- progressive setup UI ----------
const STEPS = [['engine', 'Engine'], ['linux', 'Linux'], ['codex', 'Codex'], ['net', 'Network'], ['account', 'Account']];
function step(k, state, text) {
  S.steps[k] = { state, text };
  const li = document.getElementById('st-' + k);
  if (li) { li.dataset.state = state; li.querySelector('.t').textContent = text || ''; }
  renderGates();
}
function renderGates() {
  const ok = (k) => S.steps[k] && S.steps[k].state === 'ok';
  $('#signin').disabled = !(ok('codex') && S.vm && S.relay && S.relay.url);
  $('#send').disabled = !(ok('codex') && S.signedIn && !S.busy);
  $('#chatGate').textContent = !ok('codex') ? 'Setting up…' : S.relay && !S.relay.url ? 'Internet relay is offline: sign-in and chat need it.' : !S.signedIn ? 'Sign in to start chatting' : '';
}
function diag() {
  const d = S.diag;
  $('#diag').textContent = [`build ${BUILD}`, d.ram && `RAM ${d.ram} MiB`, d.disk && `disk ${d.disk}`, `COI ${self.crossOriginIsolated ? 'on' : 'off'}`,
    d.relay && `net ${d.relay}`, d.authBackup && `auth ${d.authBackup}`, d.boot && `boot ${d.boot} ms`, d.codexInstallMs && `codex ${d.codexFrom} ${(d.codexInstallMs / 1000).toFixed(1)} s`].filter(Boolean).join(' · ');
}
const log = (m) => { const p = $('#console'); p.textContent = (p.textContent + m).slice(-40000); };

// ---------- keep-alive (mc-bgtest: looping near-silent <audio>, started inside a tap) ----------
function silentWav() {
  const rate = 8000, n = rate, buf = new ArrayBuffer(44 + n * 2), d = new DataView(buf);
  const s = (o, t) => { for (let i = 0; i < t.length; i++) d.setUint8(o + i, t.charCodeAt(i)); };
  s(0, 'RIFF'); d.setUint32(4, 36 + n * 2, true); s(8, 'WAVE'); s(12, 'fmt '); d.setUint32(16, 16, true);
  d.setUint16(20, 1, true); d.setUint16(22, 1, true); d.setUint32(24, rate, true); d.setUint32(28, rate * 2, true);
  d.setUint16(32, 2, true); d.setUint16(34, 16, true); s(36, 'data'); d.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) d.setInt16(44 + i * 2, i % 2 ? 1 : -1, true);
  return new Blob([buf], { type: 'audio/wav' });
}
const audio = Object.assign(document.createElement('audio'), { loop: true, preload: 'auto', src: URL.createObjectURL(silentWav()) });
audio.setAttribute('playsinline', ''); document.body.appendChild(audio);
function keepAlive() {
  if (!audio.paused) return;
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  audio.play().then(() => { $('#ka').textContent = 'keep-alive on'; }, () => {});   // must be called inside the tap
  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: 'PWA Codex', artist: 'keeping Codex running' });
      navigator.mediaSession.setActionHandler('play', () => audio.play().catch(() => {}));
      navigator.mediaSession.setActionHandler('pause', () => audio.pause());
    } catch {}
  }
}
document.addEventListener('pointerdown', keepAlive, { capture: true });

// ---------- relay: ?relay= > baton (as pwa-linux) > none ----------
const BATON_URL = 'https://raw.githubusercontent.com/fire17/torrent-relay/baton/baton.json';
const BATON_API = 'https://api.github.com/repos/fire17/torrent-relay/contents/baton.json?ref=baton';
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
const toWs = (u) => String(u).replace(/^wisps:/, 'wss:').replace(/^wisp:/, 'ws:');
async function resolveRelay() {
  const tried = (S.diag.relayTried = []);
  const p = qs.get('relay');
  if (p && /^(wss?|wisps?):\/\/\S+$/.test(p)) return { url: toWs(p), source: 'param' };
  const tryBaton = async (b) => {
    if (!b) throw new Error('baton unreadable');
    if (!b.url) throw new Error(b.stopped ? 'baton stopped ' + b.stopped : 'baton has no url');
    if (b.expires && Date.parse(b.expires) < Date.now()) throw new Error('baton expired ' + b.expires);
    const h = await withTimeout(fetch('https://' + String(b.url).split('/')[2] + '/health', { cache: 'no-store' }), 4000);
    if (!h.ok) throw new Error('baton down');
    return { url: toWs(b.url), source: 'baton', until: b.expires || null };
  };
  const bust = Math.floor(Date.now() / 30000);
  try { return await tryBaton(await withTimeout(fetch(BATON_URL + '?t=' + bust, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)), 4000)); }
  catch (e) { tried.push('baton(raw): ' + (e && e.message || e)); }
  try {
    const j = await withTimeout(fetch(BATON_API, { cache: 'no-store', headers: { Accept: 'application/vnd.github+json' } }).then((r) => (r.ok ? r.json() : null)), 4000);
    return await tryBaton(j && j.content ? JSON.parse(atob(String(j.content).replace(/\s/g, ''))) : null);
  } catch (e) { tried.push('baton(api): ' + (e && e.message || e)); }
  return { url: '', source: 'none' };
}

// ---------- boot ----------
const IS_WEBKIT = /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Edg\//.test(navigator.userAgent) || /iPhone|iPad|iPod/.test(navigator.userAgent);
const STANDALONE = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const MEM_LADDER = [2048, 1536, 1024, 768, 512, 384];   // never below 384: 256 MiB OOMs codex exec
async function boot() {
  if (typeof WebAssembly.Suspending !== 'function') {
    step('engine', 'fail', 'This browser lacks JSPI');
    $('#nojspi').hidden = false; S.stage = 'nojspi'; return;
  }
  step('engine', 'ok', 'JSPI ✓');
  step('linux', 'run', 'starting…'); step('net', 'run', 'finding relay…');
  const relay = await resolveRelay();
  S.diag.relay = relay.source; diag();
  S.relay = relay;
  step('net', relay.url ? 'ok' : 'fail', relay.url ? (relay.source === 'baton' ? 'relay (baton)' : 'relay (' + relay.source + ')') : 'Internet relay is offline');
  $('#offline').hidden = !!relay.url;
  const auto = U.autoMemoryMiB();
  const ask = Math.max(384, Number(qs.get('mem')) || Math.max(auto.mib, 1024, 2048));   // largest the device allows; ladder steps down
  const ladder = MEM_LADDER.filter((m) => m < ask && m >= 384);
  const net = relay.url ? { kind: 'net', backend: { kind: 'wisp', servers: relay.url } } : undefined;
  // Persistent data disk (kwdata): OPFS in a worker, else IndexedDB, else memory only. One tab owns it.
  let haveLock = true;
  if (navigator.locks) haveLock = await new Promise((res) => navigator.locks.request('pwa-codex-disk', { ifAvailable: true }, (l) => { res(!!l); return l ? new Promise(() => {}) : null; }));
  const DISK = 1536 * 1024 * 1024;
  const plans = [
    // WebKit (all iOS browsers) drops recent OPFS writes across a reload (CI, run 47554212377); IndexedDB holds them.
    haveLock && qs.get('disk') !== 'idb' && (qs.get('disk') === 'opfs' || !IS_WEBKIT) && { worker: true, disk: 'opfs', disks: [{ kind: 'data', template: 'bundled', backend: 'opfs', size: DISK }] },
    haveLock && { worker: true, disk: 'idb', disks: [{ kind: 'data', template: 'bundled', backend: 'idb', size: DISK }] },
    { worker: true, disk: 'memory', disks: [] },
    { worker: false, disk: 'memory', disks: [] },
  ].filter(Boolean);
  const t0 = performance.now();
  let lastErr;
  for (const p of plans) {
    try {
      S.vm = await U.createKernel({
        worker: p.worker, distro: new URL('alpine.erofs', location.href).href, disks: p.disks, net,
        memoryMiB: ask, memoryFallbackMiB: ladder, cpus: 1,
        onOutput: (b) => log(new TextDecoder().decode(b)), log: (m) => log('\n[host] ' + m + '\n'),
      });
      S.diag.disk = p.disk + (p.worker ? '' : ' (inline)');
      break;
    } catch (e) { lastErr = e; log(`\n[boot ${p.disk}${p.worker ? '/worker' : ''} failed] ${e && e.message}\n`); }
  }
  if (!S.vm) { step('linux', 'fail', String(lastErr && lastErr.message || lastErr)); S.stage = 'bootfail'; return; }
  S.diag.ram = S.vm.memoryMiB; S.diag.askedRam = ask;
  const ready = await sh('mkdir -p /home/user/work && cat /etc/alpine-release');
  S.diag.boot = Math.round(performance.now() - t0); diag();
  step('linux', 'ok', 'Alpine ' + ready.stdout.trim());
  S.stage = 'linux';
  await runCodexStep();
  await restoreAuth();
  await refreshLogin();
  S.stage = 'ready';
}
window.pwaCodex = { sh: (cmd, o) => sh(cmd, o), get vm() { return S.vm; } };
function sh(cmd, o = {}) { return S.vm.exec('sh', ['-c', cmd], { timeout: 60000, ...o }); }
// exec's `timeout` only covers reaching the guest; this also kills the command itself after `ms`.
async function shT(cmd, ms, o = {}) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms);
  try { return await sh(cmd, { ...o, signal: ac.signal }); }
  catch (e) { return { exitCode: -1, stdout: '', stderr: '', timedOut: ac.signal.aborted, error: String(e && e.message || e) }; }
  finally { clearTimeout(t); }
}

// ---------- codex: streamed from this origin (then from the SW cache) into the persistent disk ----------
// The marker file is never trusted alone: a boot checks the binary's size AND that it runs --version.
// The marker is written last, after sync and a re-read of the binary's hash.
// Installed = right size + sampled-block hash (catches a file whose size survived but whose data did not)
// + marker + runs --version. Each check is time-boxed; a timeout is retried once.
async function codexCheck() {
  const off = (B.codexSampleOffsets || []).join(' ');
  const cmd = `f=/usr/local/bin/codex; [ -x $f ] || { echo MISSING; exit 3; }; ` +
    `[ "$(stat -c %s $f)" = "${Number(B.codexRawBytes) || 0}" ] || { echo SIZE; exit 4; }; ` +
    (off ? `[ "$(for o in ${off}; do dd if=$f bs=65536 skip=$o count=1 2>/dev/null; done | sha256sum | cut -d' ' -f1)" = "${B.codexSampleSha256}" ] || { echo DATA; exit 5; }; ` : '') +
    `grep -qx "${B.codexRawSha256}" /usr/local/lib/codex.sha256 2>/dev/null || { echo MARKER; exit 6; }; $f --version`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = await shT(cmd, 10000 * attempt, { user: 'root' });
    if (r.exitCode === 0 && /codex-cli/.test(r.stdout)) return { ok: true, version: r.stdout.trim() };
    if (!r.timedOut) return { ok: false, why: (r.stdout.trim().split('\n').pop() || 'BROKEN') };
    step('codex', 'run', 'check is slow — retrying…');
  }
  return { ok: false, why: 'TIMEOUT' };
}
const WHY = { MISSING: 'codex not installed yet — installing…', SIZE: 'codex incomplete — reinstalling…', DATA: 'codex damaged — reinstalling…',
  MARKER: 'codex unverified — reinstalling…', BROKEN: 'codex did not start — reinstalling…', TIMEOUT: 'check timed out — reinstalling…' };
async function ensureCodex() {
  step('codex', 'run', 'checking…');
  const want = B.codexRawSha256;
  const c = await codexCheck();
  S.diag.codexCheck = c.ok ? 'ok' : c.why;
  if (c.ok) { S.codexSource = 'disk'; S.codexVersion = c.version; step('codex', 'ok', c.version + ' (saved)'); diag(); return; }
  step('codex', 'run', WHY[c.why] || WHY.BROKEN);
  await sh('rm -f /usr/local/lib/codex.sha256 /usr/local/bin/codex.part', { user: 'root' }).catch(() => {});
  S.codexSource = 'download';
  try { const kc = await caches.open('pwacodex-blobs'); if (await kc.match(new URL('codex.zst?sha=' + want, location.href).href)) S.codexSource = 'cache'; } catch {}
  const verb = S.codexSource === 'cache' ? 'installing' : 'downloading';
  const t0 = performance.now();
  const total = B.codexZstBytes || 0;
  const sub = await S.vm.spawn('sh', ['-c', 'mkdir -p /usr/local/lib && cat > /usr/local/bin/codex.part'], { pty: false, user: 'root' });
  sub.stdout.cancel(); sub.stderr.cancel();
  const w = sub.stdin.getWriter();
  const res = await fetch('codex.zst?sha=' + want);
  if (!res.ok) throw new Error('codex.zst ' + res.status);
  const reader = res.body.getReader();
  let got = 0, out = [];
  const dec = new Decompress((chunk) => out.push(chunk));
  for (;;) {
    const { done, value } = await reader.read();
    if (done) { dec.push(new Uint8Array(0), true); } else { got += value.length; dec.push(value); }
    for (const c of out.splice(0)) await w.write(c);
    step('codex', 'run', `${verb} ${total ? Math.min(99, Math.round(got * 100 / total)) + '%' : (got / 1048576).toFixed(0) + ' MB'}`);
    if (done) break;
  }
  await w.close(); await sub.ended;
  step('codex', 'run', 'verifying…');
  const v = await sh(`cd /usr/local/bin && sum=$(sha256sum codex.part | cut -d' ' -f1) && [ "$sum" = "${want}" ] && chmod 755 codex.part && mv codex.part codex && sync && ` +
    `[ "$(sha256sum codex | cut -d' ' -f1)" = "${want}" ] && echo "${want}" > /usr/local/lib/codex.sha256 && sync && echo OK || { echo "BAD $sum"; rm -f codex.part; }`, { user: 'root', timeout: 300000 });
  if (!v.stdout.includes('OK')) { step('codex', 'fail', 'checksum failed'); throw new Error('codex checksum ' + v.stdout); }
  await syncDisk();
  S.diag.codexInstallMs = Math.round(performance.now() - t0); S.diag.codexFrom = S.codexSource;
  return codexReady();
}
async function runCodexStep() {
  if (S.codexBusy) return; S.codexBusy = true;
  try { await ensureCodex(); }
  catch (e) { S.diag.codexError = String(e && e.message || e); step('codex', 'fail', (/checksum/.test(S.diag.codexError) ? 'download damaged' : /codex\.zst/.test(S.diag.codexError) ? 'download failed' : 'install failed') + ' — tap to retry'); }
  finally { S.codexBusy = false; renderGates(); }
}
document.getElementById('st-codex').addEventListener('click', async () => {
  if (!S.vm || S.codexBusy || (S.steps.codex && S.steps.codex.state === 'ok')) return;
  await runCodexStep(); if (S.steps.codex.state === 'ok' && S.signedIn == null) refreshLogin();
});
async function syncDisk() { try { await S.vm.sync({ timeout: 60000 }); } catch {} }
// Flush the data disk whenever iOS may suspend or kill the tab.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && S.vm) syncDisk(); });
addEventListener('pagehide', () => { if (S.vm) syncDisk(); });
async function codexReady() {
  const r = await shT('codex --version', 20000);
  S.codexVersion = r.stdout.trim();
  if (r.exitCode !== 0) { step('codex', 'fail', (r.timedOut ? 'check timed out' : 'codex did not start') + ' — tap to retry'); return; }
  step('codex', 'ok', S.codexVersion + (S.codexSource === 'disk' ? ' (saved)' : S.codexSource === 'cache' ? ' (from cache)' : ''));
  diag();
}

// ---------- sign in with ChatGPT ----------
async function refreshLogin() {
  const r = await S.vm.exec('codex', ['login', 'status']).catch((e) => ({ exitCode: 1, stdout: String(e) }));
  const was = S.signedIn;
  S.signedIn = r.exitCode === 0;
  step('account', S.signedIn ? 'ok' : 'idle', S.signedIn ? (r.stdout + r.stderr).trim().split('\n').pop() : 'not signed in');
  $('#signinCard').hidden = S.signedIn; $('#signout').hidden = !S.signedIn; $('#limits').hidden = !S.signedIn;
  if (S.signedIn) { refreshLimits(); backupAuth(); }
  if (S.signedIn && was === false) notify('Signed in to Codex', 'You can go back to PWA Codex now.');
}

// ---------- auth backup: ~/.codex/auth.json mirrored to this origin's IndexedDB (never logged or shown) ----------
function kv(mode, fn) {
  return new Promise((res, rej) => { const o = indexedDB.open('pwa-codex-kv', 1);
    o.onupgradeneeded = () => o.result.createObjectStore('kv');
    o.onerror = () => rej(o.error);
    o.onsuccess = () => { const tx = o.result.transaction('kv', mode); const r = fn(tx.objectStore('kv')); tx.oncomplete = () => res(r && r.result); tx.onerror = () => rej(tx.error); }; });
}
async function backupAuth() {
  try { const r = await S.vm.exec('cat', ['/home/user/.codex/auth.json'], { encoding: 'buffer' });
    if (r.exitCode === 0 && r.stdout.length > 10) { await kv('readwrite', (st) => st.put(r.stdout, 'auth.json')); S.diag.authBackup = 'saved'; } } catch {}
}
async function restoreAuth() {
  try {
    const have = await S.vm.exec('sh', ['-c', 'test -s /home/user/.codex/auth.json && echo Y']);
    if (have.stdout.includes('Y')) return false;
    const b = await kv('readonly', (st) => st.get('auth.json'));
    if (!b || !b.length) return false;
    const p = await S.vm.spawn('sh', ['-c', 'umask 077; mkdir -p /home/user/.codex && cat > /home/user/.codex/auth.json'], { pty: false });
    p.stdout.cancel(); p.stderr.cancel(); const w = p.stdin.getWriter(); await w.write(b); await w.close(); await p.ended;
    await syncDisk(); S.diag.authBackup = 'restored'; return true;
  } catch { return false; }
}
async function forgetAuth() { try { await kv('readwrite', (st) => st.delete('auth.json')); } catch {} }

// ---------- codex app-server (JSON-RPC, one object per line, over stdio) ----------
async function appServer(calls, timeoutMs = 60000) {
  const p = await S.vm.spawn('codex', ['app-server'], { pty: false });
  const w = p.stdin.getWriter(); p.stderr.cancel().catch(() => {});
  const rd = p.stdout.pipeThrough(new TextDecoderStream()).getReader();
  const pending = new Map(); let buf = '', id = 0;
  const pump = (async () => { for (;;) { const { done, value } = await rd.read(); if (done) break; buf += value; let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.id != null && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } } } })();
  const req = (method, params) => new Promise((res) => { const i = ++id; pending.set(i, res); w.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); });
  const timer = setTimeout(() => { try { p.kill('KILL'); } catch {} }, timeoutMs);
  try {
    await req('initialize', { clientInfo: { name: 'pwa-codex', title: 'PWA Codex', version: BUILD } });
    await w.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n');
    const out = {};
    for (const [k, method, params] of calls) out[k] = await req(method, params);
    return out;
  } finally { clearTimeout(timer); try { await w.close(); } catch {} try { p.kill('TERM'); } catch {} pump.catch(() => {}); }
}

// ---------- home: usage limits (5-hour + weekly) ----------
function fmtWindow(w) {
  if (!w) return null;
  const mins = w.windowDurationMins ?? w.windowMins;
  const name = mins === 300 ? '5-hour' : mins === 10080 ? 'Weekly' : mins ? mins + ' min' : 'Limit';
  let reset = '';
  if (w.resetsAt) { const m = Math.max(0, Math.round((w.resetsAt * 1000 - Date.now()) / 60000)); reset = m >= 1440 ? `resets in ${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h` : `resets in ${Math.floor(m / 60)} h ${m % 60} m`; }
  return { name, used: Math.round(w.usedPercent || 0), reset };
}
async function refreshLimits() {
  $('#limitsBody').textContent = 'Loading limits…';
  try {
    const r = await appServer([['acct', 'account/read', {}], ['rl', 'account/rateLimits/read', { excludeResetCreditDetails: true }]]);
    const snap = r.rl && r.rl.result && r.rl.result.rateLimits;
    const acct = r.acct && r.acct.result && r.acct.result.account;
    S.limits = { snap, acct, at: Date.now() };
    const rows = [fmtWindow(snap && snap.primary), fmtWindow(snap && snap.secondary)].filter(Boolean);
    const box = $('#limitsBody'); box.textContent = '';
    if (acct && (acct.email || acct.planType)) { const a = document.createElement('div'); a.className = 'acct'; a.textContent = [acct.email, acct.planType].filter(Boolean).join(' · '); box.appendChild(a); }
    if (!rows.length) { box.appendChild(Object.assign(document.createElement('div'), { textContent: (r.rl && r.rl.error && r.rl.error.message) || 'No limits reported yet.' })); return; }
    for (const w of rows) {
      const d = document.createElement('div'); d.className = 'lim';
      d.innerHTML = '<div class="lt"><span></span><span class="ld"></span></div><div class="bar"><i></i></div>';
      d.querySelector('span').textContent = `${w.name}: ${w.used}% used`; d.querySelector('.ld').textContent = w.reset;
      d.querySelector('i').style.width = Math.min(100, w.used) + '%'; box.appendChild(d);
    }
  } catch (e) { $('#limitsBody').textContent = 'Limits unavailable: ' + (e && e.message || e); }
}

// ---------- notifications (asked before sign-in, used when it completes) ----------
async function askNotify() {
  try { if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission(); } catch {}
}
function notify(title, body) {
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted' || document.visibilityState === 'visible') return;
    navigator.serviceWorker && navigator.serviceWorker.ready.then((r) => r.showNotification(title, { body, icon: 'icon-192.png', tag: 'pwa-codex' }))
      .catch(() => new Notification(title, { body }));
  } catch {}
}
// The sign-in tab ends on http://localhost:1455/auth/callback?code=…&state=… (a black "can't connect" page on
// the phone: nothing listens on the phone's own 127.0.0.1). The user copies that address; the page forwards
// the exact path + query to the SAME `codex login` process inside Linux (its PKCE verifier and state live
// there) through vm.fetch (guest loopback over vsock). The process is never restarted between tab and paste.
// Phases: idle → intro (explainer) → starting → waiting (on ChatGPT) → back (Finish sign-in) → completing → done | expired
const LOGIN_STATUS = { starting: 'Starting sign-in…', waiting: 'Waiting for you to sign in on ChatGPT…', back: 'Back from ChatGPT? Tap Finish sign-in.',
  completing: 'Completing sign-in…', done: 'Signed in ✓', expired: 'Sign-in expired — tap to restart' };
function loginUi(phase, msg) {
  S.loginPhase = phase;
  $('#loginIntro').hidden = phase !== 'intro';
  $('#signin').hidden = phase === 'intro';
  $('#finishBox').hidden = !['waiting', 'back', 'completing'].includes(phase);
  $('#finish').disabled = phase === 'completing';
  $('#pasteBox').hidden = !S.showManual || !['waiting', 'back'].includes(phase);
  $('#authLink').hidden = !(['waiting', 'back'].includes(phase) && S.authUrl);
  $('#signin').textContent = phase === 'expired' ? 'Sign-in expired — tap to restart' : ['waiting', 'back', 'completing'].includes(phase) ? 'Start over' : 'Sign in with ChatGPT';
  $('#signin').className = ['waiting', 'back', 'completing'].includes(phase) ? '' : 'primary';
  $('#loginStatus').textContent = LOGIN_STATUS[phase] || '';
  $('#loginStatus').dataset.phase = phase;
  if (msg !== undefined) $('#loginMsg').textContent = msg;
}
async function signIn(deviceAuth) {
  if (S.login) { try { S.login.kill('KILL'); } catch {} S.login = null; }
  const win = deviceAuth ? null : window.open('about:blank', '_blank');
  S.showManual = false;   // opened inside the tap; iOS blocks it later
  S.authUrl = null; S.loginGen = (S.loginGen || 0) + 1; const gen = S.loginGen;
  $('#loginOut').textContent = 'Starting sign-in…'; loginUi('starting', '');
  keepAlive();
  const pty = (S.login = await S.vm.spawn('codex', deviceAuth ? ['login', '--device-auth'] : ['login'], { cols: 400, rows: 40 }));
  S.loginPid = pty.pid;
  const rd = pty.output.getReader(); const dec = new TextDecoder(); let text = '';
  (async () => {
    for (;;) {
      const { done, value } = await rd.read(); if (done) break;
      text += dec.decode(value, { stream: true });
      const clean = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
      const m = /https:\/\/auth\.openai\.com\/[^\s"']+/.exec(clean);
      if (m && !S.authUrl) {
        S.authUrl = m[0]; $('#authLink').href = m[0];
        try { S.loginState = new URL(m[0]).searchParams.get('state'); } catch {}
        if (win) { try { win.location.href = m[0]; } catch {} }
        loginUi('waiting');
        $('#loginOut').textContent = '';
      }
      if (deviceAuth) $('#loginOut').textContent = clean.slice(-1200);
    }
  })().catch(() => {});
  S.authWin = win;
  S.loginTail = () => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/(code|state|code_challenge)=[^&\s]+/g, '$1=<redacted>').slice(-600);
  pty.ended.then(async (e) => {
    S.diag.loginExit = { at: new Date().toISOString(), end: e, tail: S.loginTail() };
    if (gen !== S.loginGen || S.forwarding) { S.login = null; S.loginPid = null; return; }   // replaced, or forwardCallback reports
    S.login = null; S.loginPid = null;
    await refreshLogin();
    if (S.signedIn) { syncDisk(); loginUi('done', ''); try { S.authWin && S.authWin.close(); } catch {} S.authWin = null; }
    else loginUi('expired', 'The sign-in helper stopped before it finished.');
  }).catch((err) => { S.diag.loginExit = { at: new Date().toISOString(), error: String(err && err.message || err), tail: S.loginTail && S.loginTail() }; if (gen === S.loginGen) { S.login = null; loginUi('expired', 'The sign-in helper stopped before it finished.'); } });
}
// Is the login process still alive in the guest? (iOS may have killed the tab or the worker.)
async function loginAlive() {
  if (!S.login || !S.loginPid) return false;
  try { const r = await S.vm.exec('sh', ['-c', `kill -0 ${Number(S.loginPid)} 2>/dev/null && echo up`], { timeout: 10000 }); return r.stdout.includes('up'); }
  catch { return false; }
}
// Accepts the full callback URL, a partial URL, a "code=…&state=…" fragment, or the bare code.
// state comes from our own `codex login` when missing; extra params (scope etc.) are passed through.
function parseCallback(raw) {
  let s = String(raw || '').trim().replace(/\s+/g, '');
  if (!s) return null;
  let q = '';
  const i = s.indexOf('?');
  if (i >= 0) q = s.slice(i + 1);
  else if (/(^|[&#])code=/.test(s)) q = s.slice(s.search(/code=/));
  else if (/^[A-Za-z0-9._~\-]{8,}$/.test(s) && !/^https?:/i.test(s)) q = 'code=' + s;   // a bare code
  q = q.replace(/^[#&]+/, '').split('#')[0];
  const p = new URLSearchParams(q);
  const code = p.get('code');
  if (!code) return null;
  if (!p.get('state') && S.loginState) p.set('state', S.loginState);
  const state = p.get('state');
  return { code, state, rebuilt: !new URLSearchParams(q).get('state'), path: '/auth/callback?' + p.toString() };
}
async function forwardCallback(raw) {
  if (S.relay && !S.relay.url) { loginUi(S.loginPhase, 'Internet relay is offline, so sign-in cannot finish right now.'); return null; }
  const cb = parseCallback(raw);
  if (!cb) { $('#loginMsg').textContent = 'That text has no sign-in code in it. Copy the address of the page that would not load (it contains code=).'; return null; }
  if (!cb.state) { $('#loginMsg').textContent = 'Start sign-in first, then paste the address.'; return null; }
  if (!(await loginAlive())) { loginUi('expired', 'The app was closed while you were signing in.'); return { expired: true }; }
  loginUi('completing', S.loginState && cb.state && cb.state !== S.loginState ? 'This address is from an older sign-in attempt; trying anyway…' : '');
  let r, body;
  S.forwarding = true;
  try { r = await S.vm.fetch('http://127.0.0.1:1455' + cb.path); body = await r.text(); }
  catch (e) {
    S.forwarding = false; S.diag.forwardError = String(e && e.message || e);
    const alive = await loginAlive();
    if (S.login) { try { S.login.kill('KILL'); } catch {} }
    loginUi('expired', alive ? 'Something went wrong finishing sign-in. Tap Sign in again.' : 'Sign-in timed out. Tap Sign in again.');
    return { error: String(e), refused: /ECONNREFUSED/.test(String(e)) };
  }
  S.lastForward = { status: r.status, body: body.slice(0, 400) };
  const plain = body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 20 && S.login; i++) await new Promise((res) => setTimeout(res, 500));   // codex exits after a callback
  S.forwarding = false;
  await refreshLogin();
  if (S.signedIn) loginUi('done', '');
  else if (!S.login) loginUi('expired', `Sign-in failed (${r.status}): ${plain.slice(0, 200)}`);
  else loginUi('back', r.ok ? 'Codex accepted the address but is not signed in yet: ' + plain.slice(0, 200) : `Sign-in failed (${r.status}): ${plain.slice(0, 200)}`);
  return { status: r.status, body: body.slice(0, 300), signedIn: S.signedIn };
}
async function pasteFromClipboard() {
  let t = '';
  try { t = await navigator.clipboard.readText(); }
  catch { S.showManual = true; loginUi(S.loginPhase, 'This browser did not let the app read the clipboard. Paste the address into the box below.'); return null; }
  if (parseCallback(t) && /code=|(localhost|127\.0\.0\.1)(:1455)?\/auth\/callback/.test(t)) { $('#paste').value = t; return forwardCallback(t); }
  S.showManual = true;
  loginUi(S.loginPhase, t ? 'The copied text is not the sign-in address. On the page that would not load, long-press the address bar, tap Copy, and try again — or paste it below.'
    : 'The clipboard is empty. On the page that would not load, long-press the address bar, tap Copy, and try again — or paste it below.');
  return null;
}
// Back from the sign-in tab: confirm the login process is alive, then show the big Finish button.
async function onReturn() {
  if (document.visibilityState !== 'visible' || !['waiting', 'back'].includes(S.loginPhase) || S.signedIn) return;
  if (!(await loginAlive())) { await refreshLogin(); if (!S.signedIn) loginUi('expired', 'The app was closed while you were signing in.'); return; }
  loginUi('back', '');
}
document.addEventListener('visibilitychange', onReturn);
addEventListener('focus', onReturn);

window.pwaCodex.forwardCallback = forwardCallback; window.pwaCodex.loginState = () => ({ phase: S.loginPhase, state: S.loginState, pid: S.loginPid, url: S.authUrl, lastForward: S.lastForward });

// ---------- chat (codex exec --json, resumed by thread id) ----------
const conv = { thread: localStorage.getItem('pwa-codex-thread') || null };
function bubble(cls, text) {
  const d = document.createElement('div'); d.className = 'msg ' + cls; d.textContent = text;
  $('#msgs').appendChild(d); d.scrollIntoView({ block: 'end' }); return d;
}
async function send() {
  const text = $('#input').value.trim(); if (!text || S.busy) return;
  $('#input').value = ''; bubble('user', text); S.busy = true; renderGates();
  const thinking = bubble('info', 'Thinking…');
  const args = ['exec', '--json', '--skip-git-repo-check', '-s', 'danger-full-access', '-c', 'approval_policy="never"'];
  if (conv.thread) args.push('resume', conv.thread);
  if (text.startsWith('-')) args.push('--');
  args.push(text);
  try {
    const p = await S.vm.spawn('codex', args, { pty: false, cwd: '/home/user/work' });
    p.stdin.getWriter().close().catch(() => {});
    const errP = new Response(p.stderr).text();
    const rd = p.stdout.pipeThrough(new TextDecoderStream()).getReader(); let buf = '';
    for (;;) {
      const { done, value } = await rd.read(); if (done) break;
      buf += value; let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); onEvent(line, thinking); }
    }
    const end = await p.ended; const err = await errP;
    if (end && end.code) bubble('error', (err.trim().split('\n').slice(-3).join('\n')) || 'codex exited ' + end.code);
  } catch (e) { bubble('error', String(e && e.message || e)); }
  thinking.remove(); S.busy = false; renderGates();
}
function onEvent(line, thinking) {
  let ev; try { ev = JSON.parse(line); } catch { return; }
  if (ev.type === 'thread.started' && ev.thread_id) { conv.thread = ev.thread_id; localStorage.setItem('pwa-codex-thread', conv.thread); }
  else if (ev.type === 'turn.failed') bubble('error', (ev.error && ev.error.message) || 'Turn failed');
  else if (ev.type === 'error' && ev.message && !/Reconnecting/.test(ev.message)) bubble('error', ev.message);
  else if (ev.type === 'item.completed' && ev.item) {
    const it = ev.item;
    if (it.type === 'agent_message') bubble('codex', it.text || '');
    else if (it.type === 'reasoning') bubble('reason', it.text || '');
    else if (it.type === 'command_execution') bubble('cmd', '$ ' + it.command + '\n' + String(it.aggregated_output || '').slice(-1500));
    else if (it.type === 'file_change') bubble('cmd', (it.changes || []).map((c) => c.kind + ' ' + c.path).join('\n'));
  } else if (ev.type === 'item.started' && ev.item && ev.item.type === 'command_execution') thinking.textContent = 'Running ' + ev.item.command;
}

// ---------- wiring ----------
// "Sign in with ChatGPT" shows the explainer; "Continue to ChatGPT" (a tap, so window.open is allowed)
// asks for notifications without waiting and starts `codex login`.
function explainer() {
  $('#howSafari').hidden = STANDALONE; $('#howApp').hidden = !STANDALONE;
}
$('#signin').onclick = () => { S.showManual = false; explainer(); if (S.login) { try { S.login.kill('KILL'); } catch {} S.login = null; } loginUi('intro', ''); };
$('#introGo').onclick = () => {
  try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {}); } catch {}
  if (S.relay && !S.relay.url) { loginUi('idle', 'Internet relay is offline, so sign-in cannot work right now.'); return; }
  signIn(false).catch((e) => { S.diag.signinError = String(e && e.message || e); loginUi('expired', 'Could not start sign-in. Tap Sign in again.'); });
};
$('#introCancel').onclick = () => loginUi('idle', '');
$('#finish').onclick = () => pasteFromClipboard().catch((e) => loginUi('back', String(e.message || e)));
$('#manualToggle').onclick = () => { S.showManual = true; loginUi(S.loginPhase); };
$('#pasteGo').onclick = () => forwardCallback($('#paste').value).catch((e) => ($('#loginMsg').textContent = String(e.message || e)));
$('#paste').addEventListener('input', () => { if (parseCallback($('#paste').value)) forwardCallback($('#paste').value); });
$('#signout').onclick = async () => { await S.vm.exec('codex', ['logout']).catch(() => {}); await forgetAuth(); await syncDisk(); await refreshLogin(); loginUi('idle', ''); };
$('#limitsRefresh').onclick = () => refreshLimits();
window.pwaCodex.appServer = appServer; window.pwaCodex.diag = () => JSON.parse(JSON.stringify(S.diag)); window.pwaCodex.refreshLimits = refreshLimits;
$('#send').onclick = send;
$('#input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
$('#newChat').onclick = () => { conv.thread = null; localStorage.removeItem('pwa-codex-thread'); $('#msgs').textContent = ''; };
$('#termToggle').onclick = () => { $('#term').hidden = !$('#term').hidden; };
$('#termRun').onclick = async () => { const c = $('#termIn').value; if (!c) return; log('\n$ ' + c + '\n'); const r = await sh(c).catch((e) => ({ stdout: '', stderr: String(e) })); log(r.stdout + r.stderr); };
diag();
boot().catch((e) => { S.errors.push(String(e && e.stack || e)); S.stage = 'error'; log('\n[error] ' + (e && e.message) + '\n'); });
