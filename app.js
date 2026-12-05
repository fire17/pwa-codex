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
const STEPS = [['engine', 'Engine'], ['linux', 'Linux'], ['net', 'Network'], ['codex', 'Codex'], ['account', 'Account']];
function step(k, state, text) {
  S.steps[k] = { state, text };
  const li = document.getElementById('st-' + k);
  if (li) { li.dataset.state = state; li.querySelector('.t').textContent = text || ''; }
  renderGates();
}
function renderGates() {
  const ok = (k) => S.steps[k] && S.steps[k].state === 'ok';
  $('#signin').disabled = !(ok('codex') && S.vm);
  $('#send').disabled = !(ok('codex') && S.signedIn && !S.busy);
  $('#chatGate').textContent = !ok('codex') ? 'Setting up…' : !S.signedIn ? 'Sign in to start chatting' : '';
}
function diag() {
  const d = S.diag;
  $('#diag').textContent = [`build ${BUILD}`, d.ram && `RAM ${d.ram} MiB`, d.disk && `disk ${d.disk}`, `COI ${self.crossOriginIsolated ? 'on' : 'off'}`,
    d.relay && `net ${d.relay}`, d.boot && `boot ${d.boot} ms`].filter(Boolean).join(' · ');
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
  const p = qs.get('relay');
  if (p && /^(wss?|wisps?):\/\/\S+$/.test(p)) return { url: toWs(p), source: 'param' };
  const tryBaton = async (b) => {
    if (!b || !b.url || (b.expires && Date.parse(b.expires) < Date.now())) throw new Error('no live baton');
    const h = await withTimeout(fetch('https://' + String(b.url).split('/')[2] + '/health', { cache: 'no-store' }), 4000);
    if (!h.ok) throw new Error('baton down');
    return { url: toWs(b.url), source: 'baton', until: b.expires || null };
  };
  const bust = Math.floor(Date.now() / 30000);
  try { return await tryBaton(await withTimeout(fetch(BATON_URL + '?t=' + bust, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)), 4000)); } catch {}
  try {
    const j = await withTimeout(fetch(BATON_API, { cache: 'no-store', headers: { Accept: 'application/vnd.github+json' } }).then((r) => (r.ok ? r.json() : null)), 4000);
    return await tryBaton(j && j.content ? JSON.parse(atob(String(j.content).replace(/\s/g, ''))) : null);
  } catch {}
  return { url: '', source: 'none' };
}

// ---------- boot ----------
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
  step('net', relay.url ? 'ok' : 'fail', relay.url ? (relay.source === 'baton' ? 'relay (baton)' : 'relay (' + relay.source + ')') : 'no relay online');
  const auto = U.autoMemoryMiB();
  const ask = Math.max(384, Number(qs.get('mem')) || Math.max(auto.mib, 1024, 2048));   // largest the device allows; ladder steps down
  const ladder = MEM_LADDER.filter((m) => m < ask && m >= 384);
  const net = relay.url ? { kind: 'net', backend: { kind: 'wisp', servers: relay.url } } : undefined;
  // Persistent data disk (kwdata): OPFS in a worker, else IndexedDB, else memory only. One tab owns it.
  let haveLock = true;
  if (navigator.locks) haveLock = await new Promise((res) => navigator.locks.request('pwa-codex-disk', { ifAvailable: true }, (l) => { res(!!l); return l ? new Promise(() => {}) : null; }));
  const DISK = 1536 * 1024 * 1024;
  const plans = [
    haveLock && qs.get('disk') !== 'idb' && { worker: true, disk: 'opfs', disks: [{ kind: 'data', template: 'bundled', backend: 'opfs', size: DISK }] },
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
  await ensureCodex();
  await refreshLogin();
  S.stage = 'ready';
}
window.pwaCodex = { sh: (cmd, o) => sh(cmd, o), get vm() { return S.vm; } };
function sh(cmd, o = {}) { return S.vm.exec('sh', ['-c', cmd], { timeout: 60000, ...o }); }

// ---------- codex: streamed once from this origin into the persistent disk ----------
async function ensureCodex() {
  step('codex', 'run', 'checking…');
  const want = B.codexRawSha256;
  const have = await sh('cat /usr/local/lib/codex.sha256 2>/dev/null; test -x /usr/local/bin/codex && echo X', { user: 'root' });
  if (want && have.stdout.includes(want) && have.stdout.includes('X')) { S.codexSource = 'disk'; return codexReady(); }
  S.codexSource = 'download';
  const total = B.codexZstBytes || 0;
  const sub = await S.vm.spawn('sh', ['-c', 'mkdir -p /usr/local/lib && cat > /usr/local/bin/codex.part'], { pty: false, user: 'root' });
  sub.stdout.cancel(); sub.stderr.cancel();
  const w = sub.stdin.getWriter();
  const res = await fetch('codex.zst?v=' + BUILD);
  if (!res.ok) throw new Error('codex.zst ' + res.status);
  const reader = res.body.getReader();
  let got = 0, out = [];
  const dec = new Decompress((chunk) => out.push(chunk));
  for (;;) {
    const { done, value } = await reader.read();
    if (done) { dec.push(new Uint8Array(0), true); } else { got += value.length; dec.push(value); }
    for (const c of out.splice(0)) await w.write(c);
    step('codex', 'run', `downloading ${(got / 1048576).toFixed(0)}${total ? ' / ' + (total / 1048576).toFixed(0) : ''} MB`);
    if (done) break;
  }
  await w.close(); await sub.ended;
  step('codex', 'run', 'verifying…');
  const v = await sh(`cd /usr/local/bin && sum=$(sha256sum codex.part | cut -d' ' -f1) && [ "$sum" = "${want}" ] && chmod 755 codex.part && mv codex.part codex && echo $sum > /usr/local/lib/codex.sha256 && sync && echo OK || { echo "BAD $sum"; rm -f codex.part; }`, { user: 'root', timeout: 300000 });
  if (!v.stdout.includes('OK')) { step('codex', 'fail', 'checksum failed'); throw new Error('codex checksum ' + v.stdout); }
  try { await S.vm.sync({ timeout: 60000 }); } catch {}
  return codexReady();
}
async function codexReady() {
  const r = await S.vm.exec('codex', ['--version']);
  S.codexVersion = r.stdout.trim();
  step('codex', r.exitCode === 0 ? 'ok' : 'fail', S.codexVersion + (S.codexSource === 'disk' ? ' (saved)' : ''));
}

// ---------- sign in with ChatGPT ----------
async function refreshLogin() {
  const r = await S.vm.exec('codex', ['login', 'status']).catch((e) => ({ exitCode: 1, stdout: String(e) }));
  const was = S.signedIn;
  S.signedIn = r.exitCode === 0;
  step('account', S.signedIn ? 'ok' : 'idle', S.signedIn ? (r.stdout + r.stderr).trim().split('\n').pop() : 'not signed in');
  $('#signinCard').hidden = S.signedIn; $('#signout').hidden = !S.signedIn; $('#limits').hidden = !S.signedIn;
  if (S.signedIn) refreshLimits();
  if (S.signedIn && was === false) notify('Signed in to Codex', 'You can go back to PWA Codex now.');
}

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
async function signIn(deviceAuth) {
  if (S.login) { try { S.login.kill('KILL'); } catch {} }
  const win = deviceAuth ? null : window.open('about:blank', '_blank');   // opened inside the tap; iOS blocks it later
  $('#loginOut').textContent = 'Starting sign-in…'; $('#pasteBox').hidden = deviceAuth; $('#loginMsg').textContent = '';
  const pty = (S.login = await S.vm.spawn('codex', deviceAuth ? ['login', '--device-auth'] : ['login'], { cols: 400, rows: 40 }));
  const rd = pty.output.getReader(); const dec = new TextDecoder(); let text = '';
  (async () => {
    for (;;) {
      const { done, value } = await rd.read(); if (done) break;
      text += dec.decode(value, { stream: true });
      const clean = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
      const m = /https:\/\/auth\.openai\.com\/[^\s"']+/.exec(clean);
      if (m && !S.authUrl) {
        S.authUrl = m[0]; $('#authLink').href = m[0]; $('#authLink').hidden = false;
        if (win) { try { win.location.href = m[0]; } catch {} }
      }
      if (deviceAuth) $('#loginOut').textContent = clean.slice(-1200);
      else if (S.authUrl) $('#loginOut').textContent = 'Finish signing in on the page that opened. It ends on an address starting with http://127.0.0.1:1455 that will not load: copy that whole address and paste it below.';
    }
  })();
  S.authWin = win;
  pty.ended.then(async (e) => {
    S.login = null; S.authUrl = null; $('#authLink').hidden = true; $('#pasteBox').hidden = true;
    await refreshLogin();
    if (S.signedIn) { $('#loginMsg').textContent = 'Signed in.'; try { S.authWin && S.authWin.close(); } catch {} S.authWin = null; }
    else if (e && e.code) $('#loginMsg').textContent = 'Sign-in ended (code ' + e.code + ').';
  });
}
// The browser lands on http://127.0.0.1:1455/auth/callback?code=…&state=…, which is the guest's codex
// login server; the page forwards it there through the SDK's vm.fetch (guest loopback over vsock).
async function forwardCallback(raw) {
  const s = String(raw || '').trim();
  const q = s.includes('?') ? s.slice(s.indexOf('?')) : s.startsWith('code=') ? '?' + s : '';
  if (!/[?&]code=/.test(q)) { $('#loginMsg').textContent = 'That does not look like the sign-in address (it should contain code=).'; return null; }
  const r = await S.vm.fetch('http://localhost:1455/auth/callback' + q);
  const body = await r.text();
  $('#loginMsg').textContent = r.ok ? 'Finishing…' : `Codex answered ${r.status}: ${body.replace(/<[^>]+>/g, ' ').trim().slice(0, 200)}`;
  return { status: r.status, body: body.slice(0, 300) };
}
window.pwaCodex.forwardCallback = forwardCallback;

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
// Two taps on iOS: window.open must run synchronously inside a tap, and the notification prompt is async.
$('#signin').onclick = () => {
  if ('Notification' in window && Notification.permission === 'default' && !S.askedNotify) {
    S.askedNotify = true;
    askNotify().finally(() => { $('#signin').textContent = 'Continue to ChatGPT'; $('#loginMsg').textContent = 'Now tap "Continue to ChatGPT".'; });
    return;
  }
  signIn(false).catch((e) => ($('#loginMsg').textContent = String(e.message || e)));
};
$('#deviceAuth').onclick = () => signIn(true).catch((e) => ($('#loginMsg').textContent = String(e.message || e)));
$('#pasteGo').onclick = () => forwardCallback($('#paste').value).catch((e) => ($('#loginMsg').textContent = String(e.message || e)));
$('#signout').onclick = async () => { await S.vm.exec('codex', ['logout']).catch(() => {}); await refreshLogin(); $('#signin').textContent = 'Sign in with ChatGPT'; };
$('#limitsRefresh').onclick = () => refreshLimits();
window.pwaCodex.appServer = appServer; window.pwaCodex.refreshLimits = refreshLimits;
$('#send').onclick = send;
$('#input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
$('#newChat').onclick = () => { conv.thread = null; localStorage.removeItem('pwa-codex-thread'); $('#msgs').textContent = ''; };
$('#termToggle').onclick = () => { $('#term').hidden = !$('#term').hidden; };
$('#termRun').onclick = async () => { const c = $('#termIn').value; if (!c) return; log('\n$ ' + c + '\n'); const r = await sh(c).catch((e) => ({ stdout: '', stderr: String(e) })); log(r.stdout + r.stderr); };
diag();
boot().catch((e) => { S.errors.push(String(e && e.stack || e)); S.stage = 'error'; log('\n[error] ' + (e && e.message) + '\n'); });
