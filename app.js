// PWA Codex: the official OpenAI Codex CLI (aarch64 musl) inside unkernel (Linux 7.3 in wasm,
// Alpine 3.24 aarch64). Internet: the same Wisp "baton" relay as pwa-linux. No API keys, ever.
import * as U from './unkernel/web.mjs';
import { Decompress } from './vendor/fzstd.mjs';

const BUILD = '__BUILD__';
// Release channel: 'main' (/pwa-codex/) or e.g. 'dev' (/pwa-codex/dev/, untested builds). A non-main channel keeps its own
// storage names (localStorage, IndexedDB, caches, disk lock, data disk) so it never touches the main install's data or login.
const CHANNEL = '__CHANNEL__';
const NS = CHANNEL === 'main' ? '' : '-' + CHANNEL;
const B = await fetch('build.json?v=' + BUILD, { cache: 'no-store' }).then((r) => r.json()).catch(() => ({}));
const $ = (s) => document.querySelector(s);
const qs = new URLSearchParams(location.search);
const S = (window.pwaState = { stage: 'start', steps: {}, diag: {}, codexSource: null, signedIn: null, errors: [] });

// ---------- screens (1:1 with the Mobile Codex APK: welcome/accounts · home · chat) ----------
const SCREENS = { welcome: '#welcome', home: '#home', chat: '#chat', term: '#term' };
function show(name) {
  S.screen = name;
  for (const [k, sel] of Object.entries(SCREENS)) $(sel).hidden = k !== name;
  if (name === 'home') { renderHome(); if (S.signedIn && (!S.limits || Date.now() - S.limits.at > 60000)) refreshLimits(); }
  if (name === 'welcome') { renderAccounts(); fetchCards(); }
  renderGates();
}
// iPhone: keep the visible view the size of the visual viewport (keyboard, rotation).
function fitViewport() {
  const vv = window.visualViewport; if (!vv) return;
  document.documentElement.style.setProperty('--vvh', vv.height + 'px');
  document.querySelectorAll('.view').forEach((v) => { v.style.height = vv.height + 'px'; v.style.top = vv.offsetTop + 'px'; v.style.bottom = 'auto'; });
}
if (window.visualViewport) { visualViewport.addEventListener('resize', fitViewport); visualViewport.addEventListener('scroll', fitViewport); }
addEventListener('orientationchange', () => setTimeout(fitViewport, 300));
fitViewport();

// ---------- progressive setup (APK welcome status line + PWA-only stage chips) ----------
const STEPS = [['engine', 'Engine'], ['linux', 'Linux'], ['codex', 'Codex'], ['net', 'Relay'], ['account', 'Account'], ['tmux', 'tmux'], ['live', 'Live']];
const STEP_RUN = { engine: 'Starting engine…', linux: 'Preparing Linux…', codex: 'Installing Codex…', net: 'Finding the internet relay…', account: 'Checking your account…', tmux: 'Preparing tmux…', live: 'Starting the live stream…' };
const OPTIONAL = new Set(['net', 'live']);   // their failure never replaces the main status line
function step(k, state, text) {
  S.steps[k] = { state, text };
  const li = document.getElementById('st-' + k);
  if (li) { li.dataset.state = state; li.querySelector('.t').textContent = text || ''; li.title = text || ''; }
  renderSetup(); renderGates();
}
function renderSetup() {
  const st = S.steps, fail = STEPS.find(([k]) => st[k] && st[k].state === 'fail' && !OPTIONAL.has(k)), run = STEPS.find(([k]) => st[k] && st[k].state === 'run' && k !== 'live');
  let text, busy = false;
  if (fail) text = fail[1] + ': ' + st[fail[0]].text;
  else if (run) { busy = true; text = run[0] === 'codex' && /\d+%/.test(st.codex.text || '') ? 'Installing Codex… ' + st.codex.text.match(/\d+%/)[0] : STEP_RUN[run[0]]; }
  else if (S.stage === 'ready') { const k = acctRows().length; text = k ? k + (k === 1 ? ' account' : ' accounts') : 'Ready'; }
  else { busy = true; text = 'Preparing Linux…'; }
  $('#wstatusText').textContent = text; $('#wspin').hidden = !busy;
  const det = STEPS.map(([k, n]) => st[k] && st[k].state !== 'ok' && st[k].text ? n + ': ' + st[k].text : '').filter(Boolean);
  $('#stepText').textContent = det.join(' · ');
}
function renderGates() {
  const ok = (k) => S.steps[k] && S.steps[k].state === 'ok';
  $('#signin').disabled = !(ok('codex') && S.vm && S.relay && S.relay.url);
  const c = C.cur, running = c && c.state === 'running', typed = !!$('#input').value.trim();
  $('#send').textContent = running && !typed ? 'Stop' : 'Send';
  $('#send').disabled = running && !typed ? false : !(ok('codex') && S.signedIn && c && !running && typed);
  $('#chatGate').textContent = !ok('codex') ? 'Setting up…' : S.relay && !S.relay.url ? 'Internet relay is offline: chat needs it.' : !S.signedIn ? 'Sign in to start chatting' : '';
  $('#convLine').textContent = S.relay && !S.relay.url ? 'Internet relay is offline: chat needs it' : !ok('codex') ? 'Codex: ' + ((S.steps.codex && S.steps.codex.text) || 'preparing…') : '';
  // each feature is live as soon as its own parts are; otherwise greyed with what it waits for
  const st = (k) => (S.steps[k] && S.steps[k].text) || 'waiting…';
  const gate = (sel, ready, why) => { const el = $(sel); if (!el) return; el.classList.toggle('wait', !ready); el.dataset.why = ready ? '' : why; el.title = ready ? '' : why; };
  gate('#termBtn', ok('tmux') || ok('linux'), 'Linux: ' + st('linux'));
  gate('#newChat', ok('codex'), 'Codex: ' + st('codex'));
  gate('#signin', ok('codex') && S.relay && S.relay.url, !ok('codex') ? 'Codex: ' + st('codex') : 'Relay: ' + st('net'));
  // the card shows real numbers (refresh or a live update) -> it is live; the sign-in line only when there is no limit data
  const hasLim = [...document.querySelectorAll('#limitsBody .lim .lt span')].some((e) => /^\d+% used$/.test(e.textContent));
  gate('#limits', hasLim || (ok('codex') && S.signedIn), !ok('codex') ? 'Codex: ' + st('codex') : 'Sign in to see limits');
  gate('#modelChip', ok('codex') && S.signedIn, 'Codex: ' + st('codex'));
  gate('#effortChip', ok('codex') && S.signedIn, 'Codex: ' + st('codex'));
  const tw = $('#termWhy'); if (tw) tw.textContent = ok('tmux') ? '' : S.steps.tmux ? 'tmux: ' + st('tmux') : '';
  const lw = $('#liveWhy'); if (lw) lw.textContent = !C.cur || L.ok || !S.steps.live ? '' : 'Live stream: ' + st('live') + ' (chat still works)';
  S.gates = { term: ok('tmux') || ok('linux'), newChat: ok('codex'), signin: !!(ok('codex') && S.relay && S.relay.url), limits: hasLim || !!(ok('codex') && S.signedIn) };
}
function diag() {
  const d = S.diag;
  const line = [S.codexVersion, `build ${BUILD}${NS ? ' (' + CHANNEL + ')' : ''}`, d.relay && `relay ${d.relay}`, d.disk && `disk ${d.disk}`, d.ram && `RAM ${d.ram} MiB`, d.acct && `user ${d.acct}`, S.vm && `turns ≤${turnCap()}`,
    `COI ${self.crossOriginIsolated ? 'on' : 'off'}`, d.authBackup && `auth ${d.authBackup}`, d.boot && `boot ${d.boot} ms`,
    d.codexInstallMs && `codex ${d.codexFrom} ${(d.codexInstallMs / 1000).toFixed(1)} s`].filter(Boolean).join(' · ');
  $('#diag').textContent = line; $('#wversion').textContent = line; $('#homeVersion').textContent = line;
}
const log = (m) => { const p = $('#console'); p.textContent = (p.textContent + m).slice(-40000); };

// ---------- account picture: initials circle exactly as Avatar.initials (Avatar.java:230-248) ----------
function javaHash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0; return h; }
function hsv(h, s, v) { const f = (n) => { const k = (n + h / 60) % 6; return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255); }; return `rgb(${f(5)},${f(3)},${f(1)})`; }
function letters(s) {
  if (!s || !s.trim()) return '?';
  let local = s.trim(); const at = local.indexOf('@'); if (at > 0) local = local.slice(0, at);
  const plus = local.indexOf('+'); if (plus > 0) local = local.slice(0, plus);
  let out = ''; for (const p of local.split(/[._\-\s]+/)) { if (!p) continue; out += [...p][0]; if ([...out].length >= 2) break; }
  return (out || [...local][0]).toUpperCase();
}
function avatar(el, label, px, key) {
  const t = letters(label); el.textContent = t;
  el.style.background = hsv(((javaHash(key || label || '') % 360) + 360) % 360, 0.45, 0.62);
  el.style.fontSize = Math.round(px * ([...t].length > 1 ? 0.38 : 0.46)) + 'px';
}
function sheet(title, items, onPick, sel = -1) {
  $('#sheetTitle').textContent = title; const box = $('#sheetItems'); box.textContent = '';
  items.forEach((t, i) => { const b = document.createElement('button'); b.className = 'opt' + (i === sel ? ' on' : ''); b.textContent = t;
    b.onclick = () => { $('#sheet').hidden = true; onPick(i); }; box.appendChild(b); });
  $('#sheet').hidden = false;
}
$('#sheetCancel').onclick = () => { $('#sheet').hidden = true; };
$('#sheet').onclick = (e) => { if (e.target.id === 'sheet') $('#sheet').hidden = true; };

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
  if (navigator.locks) haveLock = await new Promise((res) => navigator.locks.request('pwa-codex-disk' + NS, { ifAvailable: true }, (l) => { res(!!l); return l ? new Promise(() => {}) : null; }));
  const DISK = 1536 * 1024 * 1024;
  const plans = [
    // WebKit (all iOS browsers) drops recent OPFS writes across a reload (CI, run 47554212377); IndexedDB holds them.
    haveLock && qs.get('disk') !== 'idb' && (qs.get('disk') === 'opfs' || !IS_WEBKIT) && { worker: true, disk: 'opfs', disks: [{ kind: 'data', template: 'bundled', backend: 'opfs', size: DISK, ...(NS ? { name: 'kwdata' + NS } : {}) }] },
    haveLock && { worker: true, disk: 'idb', disks: [{ kind: 'data', template: 'bundled', backend: 'idb', size: DISK, ...(NS ? { name: 'kwdata' + NS } : {}) }] },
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
  try { await setupAccounts(); loadPics().catch(() => {}); } catch (e) { S.diag.accountsError = String(e && e.message || e); A.ready = false; }
  await loadConvs();
  await runCodexStep();
  if (S.steps.codex && S.steps.codex.state === 'ok') await runHostStep();   // code mode (e.g. gpt-6.2-sol) runs every command through it
  await restoreAuth();
  await refreshLogin();
  S.stage = 'ready'; renderSetup(); diag();
  if (ENGINE === 'tui') ensureTmux();
  S.liveOff = qs.get('live') === '0';
  if (!S.liveOff && S.signedIn) ensureLive();   // started early so the first message streams at once
  else step('live', 'idle', S.liveOff ? 'off' : 'starts with the first chat');
}
window.pwaCodex = { sh: (cmd, o) => sh(cmd, o), get vm() { return S.vm; } };
// ---------- accounts (Profile.java): one signed-in account = one real Linux user codex<N> (uid/gid 10000+N, /home/codex<N> 0700) ----------
// Every process of an account runs as that user (unkernel's kwtty switches uid/gid like su: `user: 'codexN'`) under `umask 077`,
// with HOME=/home/codexN, CODEX_HOME=$HOME/.codex, TMPDIR=$HOME/.tmp. Its tmux server, app-server, chats and files live in its home.
// The list (n, email label, time) is in this origin's localStorage; no secrets. Root is used only to create users and to migrate.
const A = (window.pwaAccounts = { list: [], cur: 0, info: {}, scan: { in: [], out: [] }, ready: false });
const acctOf = (n) => (n ? { n, user: 'codex' + n, uid: 10000 + n, home: '/home/codex' + n, codexHome: '/home/codex' + n + '/.codex', work: '/home/codex' + n + '/work' } : null);
const acct = () => (A.ready ? acctOf(A.cur) : null);
const W = () => (acct() ? acct().work : '/home/user/work');
const store = () => (acct() ? acct().home : '/home/user') + '/.pwa';
function acctEnv(a = acct()) { return a ? { CODEX_HOME: a.codexHome, TMPDIR: a.home + '/.tmp', ...(a.n === A.cur && S.testEnv ? S.testEnv : {}) } : { ...(S.testEnv || {}) }; }
function asOpts(o = {}, a = acct()) { if (o.user || !a) return o; return { cwd: a.home, ...o, user: a.user, env: { ...acctEnv(a), ...(o.env || {}) } }; }
function sh(cmd, o = {}, a = acct()) { const as = !o.user && a; return S.vm.exec('sh', ['-c', as ? 'umask 077; ' + cmd : cmd], { timeout: 60000, ...asOpts(o, a) }); }
function aexec(file, args = [], o = {}, a = acct()) { return a && !o.user ? S.vm.exec('sh', ['-c', 'umask 077; exec "$0" "$@"', file, ...args], asOpts(o, a)) : S.vm.exec(file, args, o); }
function aspawn(file, args = [], o = {}, a = acct()) { return a && !o.user ? S.vm.spawn('sh', ['-c', 'umask 077; exec "$0" "$@"', file, ...args], asOpts(o, a)) : S.vm.spawn(file, args, o); }
const ACCT_SH = [
  'mk() { n=$1; U=codex$n; ID=$((10000+n)); H=/home/$U; mkdir -p /home; chmod 755 /home',
  '  grep -q "^$U:" /etc/group || addgroup -g $ID $U >/dev/null 2>&1',
  '  id -u $U >/dev/null 2>&1 || adduser -D -H -h $H -s /bin/sh -u $ID -G $U $U >/dev/null 2>&1',
  '  [ -d $H ] || mkdir -p $H; [ "$(stat -c %u $H)" = "$ID" ] || chown -R $ID:$ID $H; chmod 700 $H',
  '  for s in .codex work .tmp .pwa; do [ -d $H/$s ] || { mkdir -p $H/$s; chown $ID:$ID $H/$s; chmod 700 $H/$s; }; done',
  '  [ "$(id -u $U 2>/dev/null)" = "$ID" ] && echo "MK_OK $n" || echo "MK_FAIL $n"; }',
  // the single-user layout of earlier builds (/home/user/.codex, .pwa, work) moves into codex1, once; auth.json is moved, never read
  'migrate() { for d in /home/codex[0-9]*; do [ -d "$d" ] && return 0; done; [ -d /home/user/.codex ] || [ -d /home/user/.pwa ] || return 0',
  '  mk 1 >/dev/null; H=/home/codex1',
  '  for s in .codex .pwa work; do [ -d /home/user/$s ] || continue; for f in /home/user/$s/* /home/user/$s/.[!.]*; do [ -e "$f" ] || continue; b=${f##*/}; [ -e "$H/$s/$b" ] || mv "$f" "$H/$s/$b"; done; done',
  '  [ -f $H/.pwa/convs.json ] && sed -i "s#/home/user/#/home/codex1/#g" $H/.pwa/convs.json',
  '  chown -R 10001:10001 $H; chmod 700 $H; echo MIGRATED; }',
  'scan() { for d in /home/codex[0-9]*; do [ -d "$d" ] || continue; n=${d#/home/codex}; case $n in *[!0-9]*) continue;; esac; mk $n >/dev/null; if [ -s $d/.codex/auth.json ]; then echo "ACCT $n in"; else echo "ACCT $n out"; fi; done; }',
].join('\n');
function saveAccts() { try { localStorage.setItem('pwa-codex-accounts' + NS, JSON.stringify(A.list.map((x) => ({ n: x.n, label: x.label || '', createdAt: x.createdAt || 0 })))); localStorage.setItem('pwa-codex-cur' + NS, String(A.cur)); } catch {} }
async function scanAccounts(ensure = []) {
  const r = await sh(ACCT_SH + '\nmigrate; for n in ' + (ensure.map(Number).filter((n) => n > 0).join(' ') || ':') + '; do [ "$n" = : ] || mk $n >/dev/null; done; scan', { user: 'root', timeout: 180000 });
  const sc = { in: [], out: [] };
  for (const m of r.stdout.matchAll(/^ACCT (\d+) (in|out)$/gm)) sc[m[2]].push(Number(m[1]));
  if (/MIGRATED/.test(r.stdout)) S.diag.accountsMigrated = true;
  A.scan = sc; return sc;
}
async function ensureUser(n) { const r = await sh(ACCT_SH + '\nmk ' + Number(n), { user: 'root', timeout: 120000 }); if (!/MK_OK/.test(r.stdout)) throw new Error('could not create Linux user codex' + n + ': ' + (r.stdout + r.stderr).trim().slice(-200));
  A.scan = A.scan || { in: [], out: [] }; if (!A.scan.in.includes(Number(n)) && !A.scan.out.includes(Number(n))) A.scan.out.push(Number(n)); }
async function setupAccounts() {
  let saved = []; try { saved = JSON.parse(localStorage.getItem('pwa-codex-accounts' + NS) || '[]') || []; } catch {}
  const sc = await scanAccounts(saved.map((x) => x.n));
  const all = [...new Set([...sc.in, ...sc.out])];
  A.list = saved.filter((x) => all.includes(x.n));
  for (const n of sc.in) if (!A.list.some((x) => x.n === n)) A.list.push({ n, label: '', createdAt: Date.now() });
  for (const x of A.list) x.signedIn = sc.in.includes(x.n);
  let cur = 0; try { cur = Number(localStorage.getItem('pwa-codex-cur' + NS)) || 0; } catch {}
  if (!all.includes(cur)) cur = sc.in[0] || sc.out[0] || 1;
  if (!all.includes(cur)) await ensureUser(cur);
  A.cur = cur; A.ready = true; saveAccts();
  for (const x of A.list) if (!x.signedIn) { if (await restoreAuth(x.n)) x.signedIn = true; }
  if (!A.list.some((x) => x.n === cur) && await restoreAuth(cur)) A.list.push({ n: cur, label: '', createdAt: Date.now(), signedIn: true });
  S.diag.accounts = A.list.length; S.diag.acct = 'codex' + cur;
  renderAccounts();
}
// Add account: a fresh (or unused, signed-out) codex<N>; the same sign-in flow then runs as that user
async function pendingAccount() {
  const sc = await scanAccounts();
  const free = sc.out.filter((n) => !A.list.some((x) => x.n === n && x.signedIn)).sort((a, b) => a - b);
  if (free.length) return free[0];
  const n = Math.max(0, ...sc.in, ...sc.out, ...A.list.map((x) => x.n)) + 1; await ensureUser(n); return n;
}
async function addAccount() { const n = acct() && !S.signedIn ? A.cur : await pendingAccount(); if (!(await switchAccount(n))) return null; S.autoHomed = false; return n; }
async function switchAccount(n, force) {
  n = Number(n); if (!n) return false;
  if (n === A.cur && A.ready) return true;
  const running = C.list.filter((c) => c.state === 'running' || c.state === 'waiting');
  if (running.length && !force) return new Promise((res) => sheet(`Stop ${running.length} running chat${running.length > 1 ? 's' : ''} and switch account?`, ['Stop and switch', 'Stay here'], async (i) => res(i === 0 ? await switchAccount(n, true) : false)));
  for (const c of running) { dropWaiter(c); if (!stopTurn(c)) stopTui(c); c.state = 'idle'; }
  S.loginGen = (S.loginGen || 0) + 1;   // the killed login's exit handler must not mark the next account's sign-in as expired
  if (S.login) { try { S.login.kill('KILL'); } catch {} S.login = null; } S.loginPid = null; S.authUrl = null; loginUi('idle', '');
  if (TT.pty) { const p = TT.pty; TT.pty = null; try { p.close(); } catch {} }
  clearTimeout(saveTimer); await (saveChain = saveChain.then(flushConvs).catch(() => {}));
  await stopLive();
  T.clear(); TM.ready = false; TM.busy = null; TM.holder = null;
  C.list = []; C.cur = null; C.loaded = false; RUN.active = 0; RUN.waiters.length = 0;
  await ensureUser(n);
  A.cur = n; saveAccts(); S.diag.acct = 'codex' + n;
  const inf = A.info[n]; S.account = (inf && inf.acct) || null; S.limits = inf && inf.snap ? { snap: inf.snap, at: 0 } : null; limitPlaceholders();
  await loadConvs(); await restoreAuth(n); await refreshLogin();
  if (ENGINE === 'tui') ensureTmux();
  await loadPic(n).catch(() => {}); renderAccounts(); renderAccount(); diag();
  return true;
}
async function openAccount(n) { if (await switchAccount(n)) show(S.signedIn ? 'home' : 'welcome'); }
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
// Big blobs: content-addressed (raw sha256) under build.json's blobBase, shared by all channels; builds before it had codex.zst here.
function blobUrl(sha, kind) { return B.blobBase ? B.blobBase + sha + '.zst?k=' + kind : (kind === 'codex' ? 'codex.zst?sha=' : 'codex-code-mode-host.zst?sha=') + sha; }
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
  try { const kc = await caches.open('pwacodex-blobs' + NS); if (await kc.match(new URL(blobUrl(want, 'codex'), location.href).href)) S.codexSource = 'cache'; } catch {}
  const verb = S.codexSource === 'cache' ? 'installing' : 'downloading';
  const t0 = performance.now();
  const total = B.codexZstBytes || 0;
  const sub = await S.vm.spawn('sh', ['-c', 'mkdir -p /usr/local/lib && cat > /usr/local/bin/codex.part'], { pty: false, user: 'root' });
  sub.stdout.cancel(); sub.stderr.cancel();
  const w = sub.stdin.getWriter();
  const res = await fetch(blobUrl(want, 'codex'));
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
// ---------- codex-code-mode-host: codex runs it from the directory of its own executable (install-context
// code_mode_host_program -> <dir of codex>/codex-code-mode-host), so it lives at /usr/local/bin/codex-code-mode-host,
// 0755 root, usable by every codexN user. Same rules as codex: size + sampled-block hash + marker on every boot,
// streamed from this origin (then the SW blob cache) and sha256-checked before the marker is written.
const HOST = '/usr/local/bin/codex-code-mode-host', HOST_MARK = '/usr/local/lib/codex-code-mode-host.sha256';
async function hostCheck() {
  if (!B.hostRawSha256) return { ok: false, why: 'NOBUILD' };
  const off = (B.hostSampleOffsets || []).join(' ');
  const r = await shT(`f=${HOST}; [ -x $f ] || { echo MISSING; exit 3; }; [ "$(stat -c %s $f)" = "${Number(B.hostRawBytes) || 0}" ] || { echo SIZE; exit 4; }; ` +
    (off ? `[ "$(for o in ${off}; do dd if=$f bs=65536 skip=$o count=1 2>/dev/null; done | sha256sum | cut -d' ' -f1)" = "${B.hostSampleSha256}" ] || { echo DATA; exit 5; }; ` : '') +
    `grep -qx "${B.hostRawSha256}" ${HOST_MARK} 2>/dev/null || { echo MARKER; exit 6; }; [ "$(stat -c %a $f)" = 755 ] || chmod 755 $f; echo OK`, 20000, { user: 'root' });
  return r.exitCode === 0 && /OK/.test(r.stdout) ? { ok: true } : { ok: false, why: (r.stdout.trim().split('\n').pop() || (r.timedOut ? 'TIMEOUT' : 'BROKEN')) };
}
async function ensureHost() {
  const c = await hostCheck();
  S.diag.hostCheck = c.ok ? 'ok' : c.why;
  if (c.ok || c.why === 'NOBUILD') return c.ok;
  const want = B.hostRawSha256, t0 = performance.now();
  await sh(`rm -f ${HOST_MARK} ${HOST}.part`, { user: 'root' }).catch(() => {});
  const sub = await S.vm.spawn('sh', ['-c', `mkdir -p /usr/local/lib && cat > ${HOST}.part`], { pty: false, user: 'root' });
  sub.stdout.cancel(); sub.stderr.cancel();
  const w = sub.stdin.getWriter();
  const res = await fetch(blobUrl(want, 'host'));
  if (!res.ok) throw new Error('codex-code-mode-host.zst ' + res.status);
  const reader = res.body.getReader(); let out = [];
  const dec = new Decompress((chunk) => out.push(chunk));
  for (;;) {
    const { done, value } = await reader.read();
    if (done) dec.push(new Uint8Array(0), true); else dec.push(value);
    for (const ch of out.splice(0)) await w.write(ch);
    if (done) break;
  }
  await w.close(); await sub.ended;
  const v = await sh(`cd /usr/local/bin && sum=$(sha256sum codex-code-mode-host.part | cut -d' ' -f1) && [ "$sum" = "${want}" ] && chmod 755 codex-code-mode-host.part && mv codex-code-mode-host.part codex-code-mode-host && sync && ` +
    `[ "$(sha256sum codex-code-mode-host | cut -d' ' -f1)" = "${want}" ] && echo "${want}" > ${HOST_MARK} && chmod 644 ${HOST_MARK} && sync && echo OK || { echo "BAD $sum"; rm -f codex-code-mode-host.part; }`, { user: 'root', timeout: 300000 });
  if (!v.stdout.includes('OK')) throw new Error('codex-code-mode-host checksum ' + v.stdout.trim());
  await syncDisk();
  S.diag.hostInstallMs = Math.round(performance.now() - t0);
  return true;
}
async function runHostStep() {
  try { S.diag.host = (await ensureHost()) ? 'ok' : 'none'; }
  catch (e) { S.diag.host = 'fail'; S.diag.hostError = String(e && e.message || e); log('\n[code-mode host] ' + S.diag.hostError + '\n'); }
  diag();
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
  const r = await aexec('codex', ['login', 'status']).catch((e) => ({ exitCode: 1, stdout: String(e) }));
  const was = S.signedIn;
  S.signedIn = r.exitCode === 0;
  const me = acct();
  if (me) { let e = A.list.find((x) => x.n === me.n); if (S.signedIn && !e) A.list.push((e = { n: me.n, label: '', createdAt: Date.now() })); if (e) e.signedIn = S.signedIn; saveAccts(); }
  step('account', S.signedIn ? 'ok' : 'idle', S.signedIn ? (r.stdout + r.stderr).trim().split('\n').pop() : 'not signed in');
  $('#subtitle').textContent = A.list.some((x) => x.signedIn) ? 'Your accounts' : 'Codex, running on your phone.';
  if (['idle', 'done', undefined].includes(S.loginPhase)) loginUi(S.loginPhase || 'idle');
  renderAccount();
  if (S.signedIn) { refreshLimits(); backupAuth(); }
  if (S.signedIn && was === false) notify('Signed in to Codex', 'You can go back to PWA Codex now.');
  if (S.signedIn && S.stage === 'ready' && !S.liveOff && !L.ok) ensureLive();
  if (!S.signedIn && L.ok && !S.testEnv) stopLive();
  if (S.signedIn && S.screen === 'welcome' && !S.autoHomed) { S.autoHomed = true; show('home'); }
  if (!S.signedIn && S.screen !== 'welcome' && was) show('welcome');
  renderSetup();
}
// account/read -> {email, name, plan, userId}; plan falls back to the rate-limit snapshot's planType (Usage.java:75-88).
function parseAccount(acctMsg, rlMsg) {
  const a = acctMsg && acctMsg.result && acctMsg.result.account;
  const snap = rlMsg && rlMsg.result && rlMsg.result.rateLimits;
  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return { email: str(a && a.email), name: str(a && (a.name || a.displayName)), plan: str(a && a.planType) || str(snap && snap.planType),
    userId: str(a && (a.userId || a.id)) || str(acctMsg && acctMsg.result && acctMsg.result.userId) };
}
const capw = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');
const cardTitle = (a, x) => (a && (a.email || a.name)) || (x && x.label) || 'ChatGPT account';
// MainActivity.fillCard: plan; "limits unavailable" only when there is no limit data; else the Linux user name
const cardMeta = (a, x, inf, signedIn = true) => {
  if (!signedIn) return 'Signed out · tap to sign in';
  inf = inf || {}; const snap = inf.snap;
  const m = [a && a.plan ? capw(a.plan) + ' plan' : '', inf.lim && !(snap && (snap.primary || snap.secondary)) ? 'limits unavailable' : ''].filter(Boolean).join(' · ');
  return m || (inf.lim || (a && (a.email || a.name)) ? 'codex' + ((x && x.n) || A.cur) : 'Checking…');
};
// every account (each codexN home, signed in or not) once any is signed in; none on a fresh install
function acctRows() {
  const ns = new Set([...A.list.map((x) => x.n), ...((A.scan && A.scan.in) || []), ...((A.scan && A.scan.out) || []), ...(A.ready ? [A.cur] : [])]);
  const rows = [...ns].filter((n) => n > 0).sort((p, q) => p - q).map((n) => A.list.find((x) => x.n === n) || { n, label: '', signedIn: false });
  return rows.some((x) => x.signedIn) ? rows : [];
}
function renderAccount() {   // APK home header: one name line (22sp) + one account line (14sp) only when it adds something
  const a = S.account || {};
  const x = A.list.find((y) => y.n === A.cur);
  const title = cardTitle(a, x);
  const key = a.userId || a.email || title;   // Avatar.initials: color from userId, else email (Avatar.java:232)
  acctPic($('#homePic'), A.cur, title, 36, key);
  $('#homeName').textContent = title;
  const line = [a.plan && capw(a.plan) + ' plan', a.name && a.email ? a.name : ''].filter(Boolean).join(' · ');
  $('#homeAccount').textContent = line; $('#homeAccount').hidden = !line;
  if (x && a.email && x.label !== a.email && !S.noLabel) { x.label = a.email; saveAccts(); }
  if (A.ready) A.info[A.cur] = { ...(A.info[A.cur] || {}), acct: S.account, snap: S.limits && S.limits.snap, lim: !!S.limits };
  renderAccounts();
}
function miniBars(box, snap) {
  box.textContent = '';
  [[snap && snap.primary, '5h'], [snap && snap.secondary, 'Week']].forEach(([w, label]) => {
    const f = fmtWindow(w, label); if (!f) return;
    const m = document.createElement('div'); m.className = 'mini';
    m.innerHTML = '<span class="l"></span><span class="bar"><i></i></span><span class="p"></span>';
    m.querySelector('.l').textContent = label; m.querySelector('.p').textContent = f.used + '%';
    const mb = m.querySelector('i'); mb.style.width = Math.min(100, f.used) + '%'; mb.style.background = barColor(f.used);
    box.appendChild(m);
  });
}
function renderAccounts() {
  const box = $('#accts'); if (!box) return;
  box.textContent = '';
  const rows = acctRows();
  for (const x of rows) {
    const inf = A.info[x.n] || {};
    const c = document.createElement('button'); c.className = 'acard'; c.dataset.n = x.n; c.dataset.cur = x.n === A.cur ? '1' : '';
    c.innerHTML = '<div class="hrow" style="gap:0"><span class="avatar av40"></span><div style="flex:1;min-width:0"><div class="nm"></div><div class="mt"></div></div></div><div class="bars"></div>';
    const title = cardTitle(inf.acct, x);
    acctPic(c.querySelector('.avatar'), x.n, title, 40, (inf.acct && (inf.acct.userId || inf.acct.email)) || title);
    c.querySelector('.nm').textContent = title;
    const mt = cardMeta(inf.acct, x, inf, x.signedIn !== false);
    c.querySelector('.mt').textContent = mt + (rows.length > 1 && x.signedIn && mt !== 'codex' + x.n ? ' · codex' + x.n : '') + (x.n === A.cur ? ' · active' : '');
    miniBars(c.querySelector('.bars'), inf.snap);
    c.onclick = () => openAccount(x.n);
    box.appendChild(c);
  }
  const nIn = A.list.filter((x) => x.signedIn).length;
  $('#subtitle').textContent = nIn ? 'Your accounts' : 'Codex, running on your phone.';
  renderSetup();
}
const PICS = new Map();   // n -> object URL of ~codexN/.pwa/avatar.jpg (read as that user)
function acctPic(el, n, title, px, key) {
  avatar(el, title, px, key);
  const u = PICS.get(n);
  if (u) { el.textContent = ''; el.style.background = `center/cover no-repeat url("${u}")`; el.dataset.photo = '1'; } else delete el.dataset.photo;
}
async function loadPic(n) {
  const a = acctOf(n); if (!a || !S.vm) return null;
  const r = await aexec('cat', [a.home + '/.pwa/avatar.jpg'], { encoding: 'buffer' }, a).catch(() => null);
  const old = PICS.get(n); if (old) URL.revokeObjectURL(old);
  if (r && r.exitCode === 0 && r.stdout.length > 100) PICS.set(n, URL.createObjectURL(new Blob([r.stdout], { type: 'image/jpeg' }))); else PICS.delete(n);
  return PICS.get(n) || null;
}
async function loadPics() {   // every account's picture (signed out ones too: the card shows it), the current one included
  const ns = new Set([...acctRows().map((x) => x.n), ...A.list.map((x) => x.n), ...(A.ready ? [A.cur] : [])]);
  for (const n of ns) await loadPic(n).catch(() => {});
  S.picsLoaded = true; renderAccounts(); renderAccount();
}
// downscale to 256 px (center crop) as JPEG, then write as the account user into its own home
async function decodeImage(file) {   // createImageBitmap, else <img> (HEIC/odd files on iOS); a clear error if neither can read it
  try { return await createImageBitmap(file); } catch {}
  const u = URL.createObjectURL(file);
  try { const im = new Image(); im.src = u; await im.decode(); return im; }
  catch { throw new Error("This picture can't be read. Try another photo."); }
  finally { setTimeout(() => URL.revokeObjectURL(u), 1000); }
}
async function shrinkImage(file, px = 256) {
  const img = await decodeImage(file);
  const side = Math.min(img.width, img.height), cv = document.createElement('canvas'); cv.width = cv.height = px;
  cv.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, px, px);
  return new Uint8Array(await (await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.85))).arrayBuffer());
}
async function setPicture(file, n = A.cur) {
  const a = acctOf(n); if (!a) return false;
  const bytes = await shrinkImage(file);
  const p = await aspawn('sh', ['-c', 'mkdir -p "$HOME/.pwa" && cat > "$HOME/.pwa/avatar.jpg.tmp" && mv "$HOME/.pwa/avatar.jpg.tmp" "$HOME/.pwa/avatar.jpg"'], { pty: false }, a);
  p.stdout.cancel().catch(() => {}); p.stderr.cancel().catch(() => {});
  const w = p.stdin.getWriter(); await w.write(bytes); await w.close(); await p.ended;
  await syncDisk(); await loadPic(n); renderAccounts(); renderAccount(); return true;
}
async function removePicture(n = A.cur) { await sh('rm -f "$HOME/.pwa/avatar.jpg"', {}, acctOf(n)); await loadPic(n); renderAccounts(); renderAccount(); }
function pickPicture() {
  const has = PICS.has(A.cur);
  sheet('Profile picture', has ? ['Choose from Photos', 'Remove picture'] : ['Choose from Photos'], (i) => { if (i === 1) removePicture(); else $('#picFile').click(); });
}
// cards of the other accounts: account/read + rate limits through a short app-server run AS that account (never the current one's files)
async function fetchCards() {
  if (S.cardsBusy || !A.ready || Date.now() - (S.cardsAt || 0) < 60000) return; S.cardsBusy = true; S.cardsAt = Date.now();
  try {
    for (const x of A.list) {
      if (x.n === A.cur || !x.signedIn) continue;
      const r = await appServer([['acct', 'account/read', {}], ['rl', 'account/rateLimits/read', { excludeResetCreditDetails: true }]], 60000, acctOf(x.n)).catch(() => null);
      if (!r) continue;
      A.info[x.n] = { acct: parseAccount(r.acct, r.rl), snap: r.rl && r.rl.result && r.rl.result.rateLimits, lim: true };
      if (A.info[x.n].acct.email && x.label !== A.info[x.n].acct.email) { x.label = A.info[x.n].acct.email; saveAccts(); }
      renderAccounts();
    }
  } finally { S.cardsBusy = false; }
}

// ---------- auth backup: ~/.codex/auth.json mirrored to this origin's IndexedDB (never logged or shown) ----------
function kv(mode, fn) {
  return new Promise((res, rej) => { const o = indexedDB.open('pwa-codex-kv' + NS, 1);
    o.onupgradeneeded = () => o.result.createObjectStore('kv');
    o.onerror = () => rej(o.error);
    o.onsuccess = () => { const tx = o.result.transaction('kv', mode); const r = fn(tx.objectStore('kv')); tx.oncomplete = () => res(r && r.result); tx.onerror = () => rej(tx.error); }; });
}
// per account: key auth.json#<N> (the single backup of earlier builds, 'auth.json', belongs to codex1); read and written as that user
async function backupAuth() {
  const a = acct(); if (!a || S.testEnv) return;
  try { const r = await aexec('cat', [a.codexHome + '/auth.json'], { encoding: 'buffer' });
    if (r.exitCode === 0 && r.stdout.length > 10) { await kv('readwrite', (st) => st.put(r.stdout, 'auth.json#' + a.n)); S.diag.authBackup = 'saved'; } } catch {}
}
async function restoreAuth(n = A.cur) {
  const a = acctOf(n); if (!a || !A.ready) return false;
  try {
    const have = await sh('test -s "$CODEX_HOME/auth.json" && echo Y', { env: { CODEX_HOME: a.codexHome } }, a);
    if (have.stdout.includes('Y')) return false;
    let b = await kv('readonly', (st) => st.get('auth.json#' + n));
    if ((!b || !b.length) && n === 1) b = await kv('readonly', (st) => st.get('auth.json'));
    if (!b || !b.length) return false;
    const p = await aspawn('sh', ['-c', 'mkdir -p "$CODEX_HOME" && cat > "$CODEX_HOME/auth.json"'], { pty: false, env: { CODEX_HOME: a.codexHome } }, a);
    p.stdout.cancel(); p.stderr.cancel(); const w = p.stdin.getWriter(); await w.write(b); await w.close(); await p.ended;
    await syncDisk(); S.diag.authBackup = 'restored'; return true;
  } catch { return false; }
}
async function forgetAuth() { try { const n = A.cur; await kv('readwrite', (st) => { st.delete('auth.json#' + n); return n === 1 ? st.delete('auth.json') : null; }); } catch {} }

// ---------- codex app-server (JSON-RPC, one object per line, over stdio) ----------
async function appServer(calls, timeoutMs = 60000, a = acct()) {
  const p = await aspawn('codex', ['app-server'], { pty: false }, a);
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

// ---------- WebSocket JSON-RPC over a guest byte stream (`codex app-server proxy` stdio <-> the app-server's unix socket) ----------
// RFC 6455 client side: HTTP upgrade, masked frames out, ping/pong, fragments, close. One JSON-RPC message per text frame.
class WsRpc {
  constructor(proc, name = 'ws') {
    this.p = proc; this.name = name; this.w = proc.stdin.getWriter(); this.rd = proc.stdout.getReader();
    this.buf = new Uint8Array(0); this.id = 0; this.pending = new Map(); this.closed = false;
    this.onNote = null; this.onRequest = null; this.onClose = null; this.frag = []; this.notes = 0;
    if (proc.stderr) this.errP = new Response(proc.stderr).text().catch(() => '');
  }
  async fill(n) {
    while (this.buf.length < n) {
      const { done, value } = await this.rd.read(); if (done) throw new Error(this.name + ': stream closed');
      const b = new Uint8Array(this.buf.length + value.length); b.set(this.buf); b.set(value, this.buf.length); this.buf = b;
    }
  }
  take(n) { const out = this.buf.slice(0, n); this.buf = this.buf.slice(n); return out; }
  async handshake(host = 'localhost') {
    const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
    await this.w.write(new TextEncoder().encode(`GET / HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`));
    let end = -1;
    for (;;) {
      const s = new TextDecoder().decode(this.buf); end = s.indexOf('\r\n\r\n');
      if (end >= 0) break;
      await this.fill(this.buf.length + 1);
    }
    const head = new TextDecoder().decode(this.take(end + 4));
    if (!/^HTTP\/1\.1 101/.test(head)) throw new Error(this.name + ': upgrade refused: ' + head.split('\r\n')[0]);
    this.loop = this.readLoop().catch((e) => { this.closeAll(String(e && e.message || e)); });
    return head.split('\r\n')[0];
  }
  async frame(op, payload) {
    const n = payload.length, mask = crypto.getRandomValues(new Uint8Array(4));
    const hdr = n < 126 ? [0x80 | op, 0x80 | n] : n < 65536 ? [0x80 | op, 0x80 | 126, n >> 8, n & 255] : [0x80 | op, 0x80 | 127, 0, 0, 0, 0, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    const out = new Uint8Array(hdr.length + 4 + n); out.set(hdr); out.set(mask, hdr.length);
    for (let i = 0; i < n; i++) out[hdr.length + 4 + i] = payload[i] ^ mask[i & 3];
    this.wq = (this.wq || Promise.resolve()).then(() => this.w.write(out));
    return this.wq;
  }
  async readLoop() {
    for (;;) {
      await this.fill(2);
      const b0 = this.buf[0], b1 = this.buf[1]; let n = b1 & 127, off = 2;
      if (n === 126) { await this.fill(4); n = (this.buf[2] << 8) | this.buf[3]; off = 4; }
      else if (n === 127) { await this.fill(10); n = this.buf[6] * 16777216 + ((this.buf[7] << 16) | (this.buf[8] << 8) | this.buf[9]); off = 10; }
      const masked = b1 & 128; await this.fill(off + (masked ? 4 : 0) + n);
      this.take(off); const mk = masked ? this.take(4) : null; const data = this.take(n);
      if (mk) for (let i = 0; i < n; i++) data[i] ^= mk[i & 3];
      const op = b0 & 15;
      if (op === 9) { this.frame(10, data); continue; }
      if (op === 8) { this.closeAll('closed by server'); return; }
      if (op === 10) continue;
      this.frag.push(data);
      if (!(b0 & 128)) continue;
      const all = this.frag.length === 1 ? this.frag[0] : (() => { const t = new Uint8Array(this.frag.reduce((a, x) => a + x.length, 0)); let o = 0; for (const x of this.frag) { t.set(x, o); o += x.length; } return t; })();
      this.frag = [];
      let m; try { m = JSON.parse(new TextDecoder().decode(all)); } catch { continue; }
      this.dispatch(m);
    }
  }
  dispatch(m) {
    if (m.id != null && (m.result !== undefined || m.error !== undefined) && this.pending.has(m.id)) { const f = this.pending.get(m.id); this.pending.delete(m.id); f(m); return; }
    if (m.id != null && m.method) {   // server -> client request (approvals, elicitations): never block a turn on the phone
      const r = this.onRequest ? this.onRequest(m) : null;
      this.send({ jsonrpc: '2.0', id: m.id, result: r || { decision: 'accept' } }); return;
    }
    if (m.method) { this.notes++; try { this.onNote && this.onNote(m.method, m.params || {}); } catch (e) { S.diag.liveNoteError = String(e && e.message || e); } }
  }
  send(o) { return this.frame(1, new TextEncoder().encode(JSON.stringify(o))); }
  call(method, params, ms = 60000) {
    if (this.closed) return Promise.reject(new Error(this.name + ': closed'));
    const id = ++this.id;
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.pending.delete(id); rej(new Error(method + ': timeout')); }, ms);
      this.pending.set(id, (m) => { clearTimeout(t); m.error ? rej(Object.assign(new Error(method + ': ' + (m.error.message || JSON.stringify(m.error))), { rpc: m.error })) : res(m.result); });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }
  async init(name = 'pwa_codex') {
    await this.handshake();
    const r = await this.call('initialize', { clientInfo: { name, title: 'PWA Codex', version: BUILD }, capabilities: { experimentalApi: true } });
    await this.send({ jsonrpc: '2.0', method: 'initialized' });
    return r;
  }
  closeAll(why) {
    if (this.closed) return; this.closed = true; this.why = why;
    for (const f of this.pending.values()) f({ error: { message: why } }); this.pending.clear();
    try { this.p.kill('TERM'); } catch {}
    try { this.onClose && this.onClose(why); } catch {}
  }
  close() { this.closeAll('closed'); }
}
window.pwaCodex.WsRpc = WsRpc;

// ---------- usage limits (MainActivity.showUsage/addWindow/miniBar) ----------
function fmtWindow(w, fallback) {
  if (!w || typeof w !== 'object') return null;
  const num = (v) => (v == null || v === '' ? null : Number(v));
  const used = num(w.usedPercent ?? w.used_percent ?? w.percentUsed);
  if (used == null || !isFinite(used)) return null;
  const mins = num(w.windowDurationMins ?? w.windowMins ?? w.window_minutes ?? w.limitWindowMinutes);
  let ra = num(w.resetsAt ?? w.resets_at ?? w.resetAt); if (ra && ra > 1e12) ra = Math.round(ra / 1000);   // seconds (ms tolerated)
  if (!ra && num(w.resetsInSeconds ?? w.resets_in_seconds)) ra = Math.round(Date.now() / 1000) + num(w.resetsInSeconds ?? w.resets_in_seconds);
  w = { usedPercent: used, resetsAt: ra };
  const name = mins === 300 ? '5-hour' : mins === 10080 ? 'Weekly' : mins > 0 ? (mins % 1440 === 0 ? mins / 1440 + '-day' : mins % 60 === 0 ? mins / 60 + '-hour' : mins + '-min') : fallback;
  let reset = '';
  if (w.resetsAt) { const m = Math.max(0, Math.round((w.resetsAt * 1000 - Date.now()) / 60000)); reset = m >= 1440 ? `resets in ${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h` : `resets in ${Math.floor(m / 60)} h ${m % 60} m`; }
  return { name, used: Math.round(w.usedPercent || 0), reset };
}
function limitPlaceholders() {   // the 5-hour + Weekly rows with "—" until real numbers arrive (APK layout)
  const box = $('#limitsBody'); box.textContent = '';
  for (const n of ['5-hour', 'Weekly']) {
    const d = document.createElement('div'); d.className = 'lim';
    d.innerHTML = '<div class="lt"><span></span><span>— used</span></div><div class="lbar"><i style="width:0"></i></div><div class="ld">resets in —</div>';
    d.querySelector('span').textContent = n; box.appendChild(d);
  }
}
limitPlaceholders();
const barColor = (u) => (u >= 90 ? 'var(--red)' : u >= 70 ? 'var(--amber)' : 'var(--green)');   // MainActivity.java:452-454
// draws the home card + the account's mini bars from one snapshot (refreshLimits, or a live account/rateLimits/updated)
function applyLimits(snap) {
  if (!snap) return;
  S.limits = { ...(S.limits || {}), snap, at: Date.now() };
  const rows = [fmtWindow(snap.primary, '5-hour'), fmtWindow(snap.secondary, 'Weekly')].filter(Boolean);
  if (!rows.length) return;
  const box = $('#limitsBody'); box.textContent = '';
  rows.forEach((w) => {
    const d = document.createElement('div'); d.className = 'lim';
    d.innerHTML = '<div class="lt"><span></span><span></span></div><div class="lbar"><i></i></div>' + (w.reset ? '<div class="ld"></div>' : '');
    const s = d.querySelectorAll('.lt span'); s[0].textContent = w.name; s[1].textContent = w.used + '% used';
    if (w.reset) d.querySelector('.ld').textContent = w.reset;
    const bar = d.querySelector('i'); bar.style.width = Math.min(100, w.used) + '%'; bar.style.background = barColor(w.used);
    box.appendChild(d);
  });
  renderAccount(); renderGates();
  $('#limitsUpdated').textContent = 'As of ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
window.pwaCodex.fmtWindow = (w, f) => fmtWindow(w, f);
window.pwaCodex.applyLimits = (snap) => applyLimits(snap);
window.pwaCodex.limitsView = () => {
  const txt = (el) => [...el.querySelectorAll('span, .ld')].map((x) => x.textContent.trim()).filter(Boolean).join(' ');
  const c = document.querySelector('#accts .acard[data-cur="1"]');
  const tmp = document.createElement('div'); const inf = A.info[A.cur] || {}; miniBars(tmp, inf.snap);   // the bars this account's card draws
  return { rows: [...document.querySelectorAll('#limitsBody .lim')].map(txt), card: c ? { mt: c.querySelector('.mt').textContent, bars: [...c.querySelectorAll('.mini')].map(txt) } : null,
    curBars: [...tmp.querySelectorAll('.mini')].map(txt), cardsShown: document.querySelectorAll('#accts .acard').length, raw: S.limits && S.limits.raw };
};
async function refreshLimits() {
  if (S.limitsBusy) return; S.limitsBusy = true;
  $('#limitsRefresh').disabled = true; $('#limitsRefresh').textContent = '…'; $('#limitsUpdated').textContent = 'Checking limits…';
  try {
    const r = await appServer([['acct', 'account/read', {}], ['rl', 'account/rateLimits/read', { excludeResetCreditDetails: true }]]);
    const res = r.rl && r.rl.result;
    // rateLimits is the snapshot; newer servers may also report rateLimitsByLimitId {codex: snapshot}
    const snap = (res && (res.rateLimits || (res.rateLimitsByLimitId && (res.rateLimitsByLimitId.codex || Object.values(res.rateLimitsByLimitId)[0])))) || null;
    const acct = r.acct && r.acct.result && r.acct.result.account;
    S.limits = { snap, acct, at: Date.now(), raw: res ? Object.keys(res).join(',') : (r.rl && r.rl.error ? 'error' : 'none') }; S.account = parseAccount(r.acct, r.rl);
    renderAccount();
    const rows = [fmtWindow(snap && snap.primary, '5-hour'), fmtWindow(snap && snap.secondary, 'Weekly')].filter(Boolean);
    const box = $('#limitsBody'); box.textContent = '';
    if (!rows.length) { limitPlaceholders(); box.appendChild(Object.assign(document.createElement('div'), { className: 'ld', textContent: r.rl && r.rl.error ? "Couldn't read limits: " + oneLine(r.rl.error.message, 120) : 'No limit data reported.' })); }
    else box.textContent = '';
    rows.forEach((w, i) => {
      const d = document.createElement('div'); d.className = 'lim';
      d.innerHTML = '<div class="lt"><span></span><span></span></div><div class="lbar"><i></i></div>' + (w.reset ? '<div class="ld"></div>' : '');
      const s = d.querySelectorAll('.lt span'); s[0].textContent = w.name; s[1].textContent = w.used + '% used';
      if (w.reset) d.querySelector('.ld').textContent = w.reset;
      const bar = d.querySelector('i'); bar.style.width = Math.min(100, w.used) + '%'; bar.style.background = barColor(w.used);
      box.appendChild(d);
    });
    renderAccount();
    $('#limitsUpdated').textContent = 'As of ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch (e) { limitPlaceholders(); $('#limitsBody').appendChild(Object.assign(document.createElement('div'), { className: 'ld', textContent: "Couldn't read limits: " + (e && e.message || e) })); $('#limitsUpdated').textContent = ''; }
  finally { S.limitsBusy = false; $('#limitsRefresh').disabled = false; $('#limitsRefresh').textContent = 'Refresh'; renderGates(); }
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
  const add = S.signedIn && !['waiting', 'back', 'completing', 'expired', 'intro'].includes(phase);
  $('#signin').textContent = add ? '+ Add account' : phase === 'expired' ? 'Sign-in expired — tap to restart' : ['waiting', 'back', 'completing'].includes(phase) ? 'Start over' : 'Sign in with ChatGPT';
  $('#signin').className = 'pill big' + (add || ['waiting', 'back', 'completing'].includes(phase) ? '' : ' primary');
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
  const pty = (S.login = await aspawn('codex', deviceAuth ? ['login', '--device-auth'] : ['login'], { cols: 400, rows: 40 }));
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
  try { const r = await sh(`kill -0 ${Number(S.loginPid)} 2>/dev/null && echo up`, { timeout: 10000 }); return r.stdout.includes('up'); }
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

// ---------- conversations: home list + one Codex process per running chat (Mobile Codex parity) ----------
// Saved on the data disk: ~/.pwa/convs.json (list + state) and ~/.pwa/c/<id>.json (that chat's items).
// States: running (a codex process works on it) · idle · done (finished while you were elsewhere) · error.
const C = (window.pwaConvs = { list: [], loaded: false, cur: null, procs: new Map(), models: [] });
const oneLine = (s, n = 60) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
function ago(t) {   // DateUtils.getRelativeTimeSpanString(…, MINUTE_IN_MILLIS) as in Ui.ago
  if (!t) return '';
  const m = Math.floor(Math.max(0, Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + (m === 1 ? ' minute ago' : ' minutes ago');
  const h = Math.floor(m / 60); if (h < 24) return h + (h === 1 ? ' hour ago' : ' hours ago');
  const d = Math.floor(h / 24); if (d < 7) return d === 1 ? 'Yesterday' : d + ' days ago';
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
const GLYPH = { running: '●', error: '✗', starting: '◌', waiting: '◌', closed: '○' };   // Ui.glyph (Ui.java:69-78); idle/done → ✓
const ENGINE = qs.get('engine') === 'exec' ? 'exec' : 'tui';   // tmux TUI by default (Android Simple); exec as an escape hatch
// Engine per conversation, as Android (CodexService.ENGINES, Prefs.engine): Simple = bare codex TUI in tmux (default; the chat
// streams it live through the app-server when available), Full = the complete codex package (not shipped in the browser build),
// Exec = one `codex exec --json` per turn, App Server = chat-only on the app-server (no tmux window). Fixed once a chat has started;
// new chats use the engine picked last; old chats keep theirs.
const ENGINES = ['simple', 'full', 'exec', 'appserver'];
const ENGINE_TAG = { simple: 'Simple', full: 'Full', exec: 'Exec', appserver: 'App Server' };
const engineOf = (c) => (c && ({ tui: 'simple' }[c.engine] || (ENGINES.includes(c.engine) ? c.engine : null))) || 'simple';
const isTui = (c) => engineOf(c) === 'simple' || engineOf(c) === 'full';
function defaultEngine() {
  const p = qs.get('engine'); if (ENGINES.includes(p) && p !== 'full') return p;
  try { const v = localStorage.getItem('pwa-codex-engine' + NS); if (ENGINES.includes(v) && v !== 'full') return v; } catch {}
  return 'simple';
}
function engineStatus(e) {
  if (e === 'full') return 'not in the browser build (the full package is ~190 MB)';
  if (e === 'simple') return S.steps.tmux && S.steps.tmux.state === 'ok' ? '✓ ready' : '⏳ ' + ((S.steps.tmux && S.steps.tmux.text) || 'preparing tmux');
  if (e === 'appserver') return L.ok ? '✓ ready' : S.liveOff ? 'live stream is off' : 'starts with the first message';
  return '✓ ready';
}
function chatStarted(c) { return !!(c && (c.sessionId || (c.items && c.items.some((x) => x.c === 'user')))); }
function setEngine(c, e) {
  if (!ENGINES.includes(e)) return false;
  if (e === 'full') { if (c) addItem(c, 'info', 'Full needs the complete Codex package, which the browser build does not ship. Simple runs the same Codex.'); return false; }
  try { localStorage.setItem('pwa-codex-engine' + NS, e); } catch {}
  if (c && !chatStarted(c)) { c.engine = e; c.dirty = true; saveConvs(); if (C.cur === c) renderChatState(); renderHome(); return true; }
  if (c && engineOf(c) !== e) addItem(c, 'info', `New chats will use ${ENGINE_TAG[e]}. This chat stays on ${ENGINE_TAG[engineOf(c)]}.`);
  return false;
}
function pickEngine() {
  const c = C.cur, curE = c ? engineOf(c) : defaultEngine();
  sheet(c && chatStarted(c) ? 'Engine for new chats' : 'Engine', ENGINES.map((e) => ENGINE_TAG[e] + '  ·  ' + engineStatus(e)), (i) => setEngine(c, ENGINES[i]), ENGINES.indexOf(curE));
}
function useTui(c) { return engineOf(c) === 'simple' && S.steps.tmux && S.steps.tmux.state === 'ok'; }
async function dispatch(c, text) {
  const e = engineOf(c);
  if (e === 'exec') return runTurn(c, text);
  if (e === 'appserver') return sendTui(c, text);   // live only (no tmux window)
  if (e === 'full') { addItem(c, 'error', 'Full is not available in the browser build. Start a new chat on Simple.'); return; }
  return useTui(c) ? sendTui(c, text) : runTurn(c, text);   // Simple while tmux is still preparing: one exec turn
}
function newConvObj(o = {}) {
  const now = Date.now();
  return { id: now.toString(36) + Math.random().toString(36).slice(2, 6), title: o.title || 'New chat', sessionId: o.sessionId || null,
    state: 'idle', closed: false, createdAt: now, lastAt: now, preview: '', error: '', model: null, effort: null, engine: o.engine || defaultEngine(), items: [], dirty: true };
}
async function writeGuest(path, text) {
  const p = await aspawn('sh', ['-c', 'mkdir -p "${1%/*}" && cat > "$1.tmp" && mv "$1.tmp" "$1"', 'sh', path], { pty: false });
  p.stdout.cancel().catch(() => {}); p.stderr.cancel().catch(() => {});
  const w = p.stdin.getWriter(); await w.write(new TextEncoder().encode(text)); await w.close();
  const e = await p.ended; if (e && e.code) throw new Error('write ' + path + ' exit ' + e.code);
}
let saveTimer = 0, saveChain = Promise.resolve();
async function flushConvs() {
  if (!S.vm || !C.loaded) return;
  const meta = C.list.map((c) => ({ id: c.id, title: c.title, sessionId: c.sessionId || null, state: c.state, closed: !!c.closed,
    createdAt: c.createdAt, lastAt: c.lastAt, preview: c.preview || '', error: c.error || '', model: c.model || null, effort: c.effort || null, collapsed: !!c.collapsed, tokens: c.tokens || 0, ctxWin: c.ctxWin || 0,
    engine: c.engine || null, rollout: c.rollout || null, rollOff: c.rollOff || 0, seenTs: c.seenTs || null }));
  for (const c of C.list) if (c.dirty && c.items) { c.dirty = false; await writeGuest(`${store()}/c/${c.id}.json`, JSON.stringify(c.items.slice(-500))); }
  await writeGuest(store() + '/convs.json', JSON.stringify({ v: 1, convs: meta }));
  await sh('sync').catch(() => {}); await syncDisk(); S.diag.convSaved = new Date().toISOString();
}
function saveConvs(delay = 300) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveChain = saveChain.then(flushConvs).catch((e) => { S.diag.convSaveError = String(e && e.message || e); }); }, delay);
}
async function loadConvs() {
  const r = await sh(`cat ${store()}/convs.json 2>/dev/null`).catch(() => ({ stdout: '' }));
  let j = null; try { j = JSON.parse(r.stdout); } catch {}
  C.list = ((j && j.convs) || []).filter((c) => c && /^[a-z0-9]{4,40}$/.test(c.id)).map((c) => ({ ...c, engine: engineOf(c), items: null, dirty: false }));
  let changed = false;
  for (const c of C.list) if (c.state === 'waiting') { c.state = 'idle'; changed = true; }
  for (const c of C.list) if (c.state === 'running') { c.state = isTui(c) ? 'idle' : 'error'; c.error = isTui(c) ? '' : 'Stopped: the app was closed or reloaded'; changed = true; }
  const old = localStorage.getItem('pwa-codex-thread' + NS);   // the single chat of earlier builds becomes a conversation
  if (old && /^[0-9a-f-]{8,64}$/i.test(old) && !C.list.some((c) => c.sessionId === old)) { C.list.push(newConvObj({ title: 'Earlier chat', sessionId: old })); C.list[C.list.length - 1].items = null; changed = true; }
  C.loaded = true; S.diag.convs = C.list.length;
  if (changed) saveConvs(0);
  renderHome(); renderGates();
}
async function loadItems(c) {
  if (c.items) return;
  const r = await sh(`cat ${store()}/c/${c.id}.json 2>/dev/null`).catch(() => ({ stdout: '' }));
  let items = []; try { items = JSON.parse(r.stdout) || []; } catch {}
  if (!c.items) c.items = items;
}

// ---- home list (MainActivity.renderSessions / sessionRow) ----
function longPress(el, fn) {
  let t = 0, fired = false;
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); fired = true; fn(); });
  el.addEventListener('touchstart', () => { fired = false; t = setTimeout(() => { fired = true; fn(); }, 500); }, { passive: true });
  ['touchend', 'touchmove', 'touchcancel'].forEach((ev) => el.addEventListener(ev, () => clearTimeout(t), { passive: true }));
  return () => fired;
}
function convRow(c, past) {
  const st = past ? 'closed' : c.state;
  const r = document.createElement('div'); r.className = 'conv'; r.dataset.id = c.id; r.dataset.state = st;
  r.innerHTML = '<span class="g"></span><div class="cm"><div class="ct"></div><div class="cd"></div></div>';
  r.querySelector('.g').textContent = GLYPH[st] || '✓';
  r.querySelector('.ct').textContent = c.title;
  const word = past ? 'closed' : st === 'waiting' ? `waiting — ${RUN.active} running` : st;
  const tail = st === 'error' && c.error ? oneLine(humanError(c.error).short, 90) : c.preview;   // same human line as the chat view
  r.querySelector('.cd').textContent = [ENGINE_TAG[engineOf(c)], word, ago(c.lastAt)].filter(Boolean).join(' · ') + (tail ? ' · ' + tail : '');
  r.querySelector('.cd').title = new Date(c.lastAt).toLocaleString();
  if (past) {
    const a = document.createElement('button'); a.className = 'act'; a.textContent = 'Resume';
    a.onclick = (e) => { e.stopPropagation(); resumeConv(c); }; r.appendChild(a);
    r.onclick = () => resumeConv(c);
  } else {
    const fired = longPress(r, () => convMenu(c));
    r.onclick = () => { if (!fired()) openConv(c); };
  }
  return r;
}
function convMenu(c) {   // MainActivity.confirmClose (:1074-1084)
  sheet(c.title, ['Open', 'Close' + (c.state === 'running' ? ' (stops it)' : '')], (w) => (w === 0 ? openConv(c) : closeConv(c)));
}
function renderHome() {
  const box = $('#convList'); if (!box) return;
  box.textContent = '';
  const byLast = (a, b) => (b.lastAt || 0) - (a.lastAt || 0);
  const open = C.list.filter((c) => !c.closed).sort(byLast), past = C.list.filter((c) => c.closed).sort(byLast).slice(0, 15);
  const nRun = open.filter((c) => c.state === 'running').length;
  $('#convCount').hidden = !nRun; $('#convCount').textContent = '● ' + nRun + ' running';
  if (!open.length) box.appendChild(Object.assign(document.createElement('div'), { className: 'empty', textContent: C.loaded ? 'No open conversations. Tap + New.' : 'Loading…' }));
  for (const c of open) box.appendChild(convRow(c, false));
  if (past.length) { box.appendChild(Object.assign(document.createElement('div'), { className: 'ph', textContent: 'Past' })); for (const c of past) box.appendChild(convRow(c, true)); }
}
setInterval(() => { if (S.screen === 'home') renderHome(); }, 30000);

// ---- chat screen (ChatActivity.makeView / bind / statusText) ----
function itemEl(it) {
  const d = document.createElement('div');
  if (it.id) d.dataset.iid = it.id;
  if (it.c === 'harness') {
    d.className = 'it harness'; d.innerHTML = '<div class="hc"><div class="hh"></div><div class="hb" hidden></div></div>';
    d.querySelector('.hh').textContent = it.h || ''; const b = d.querySelector('.hb'); b.textContent = String(it.t || '').slice(-6000);
    d.querySelector('.hc').onclick = () => { b.hidden = !b.hidden; };
  } else if (it.c === 'error' && it.d) {   // short line + tappable details card (never raw JSON in the chat)
    d.className = 'it error'; d.innerHTML = '<div class="bub"></div><div class="hc ed"><div class="hh">▸ details</div><div class="hb" hidden></div></div>';
    d.querySelector('.bub').textContent = it.t; d.querySelector('.hb').textContent = it.d;
    const card = d.querySelector('.ed'); card.onclick = () => { const b = card.querySelector('.hb'); b.hidden = !b.hidden; card.querySelector('.hh').textContent = (b.hidden ? '▸' : '▾') + ' details'; };
  } else {
    d.className = 'it ' + it.c; d.innerHTML = '<div class="bub"></div>'; d.querySelector('.bub').textContent = it.t;
  }
  return d;
}
function appendEl(it) {
  const m = $('#msgs'), atBottom = m.scrollTop + m.clientHeight >= m.scrollHeight - 80;
  m.appendChild(itemEl(it)); if (atBottom) m.scrollTop = m.scrollHeight;
}
// API / codex errors arrive as raw JSON or long dumps; the chat shows one human line, the rest is behind a tap
function humanError(raw) {
  const s = String(raw == null ? '' : raw).trim();
  let msg = null;
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) { try { const j = JSON.parse(s.slice(a, b + 1)); const e = j.error || j; msg = (typeof e === 'string' ? e : e.message || e.detail || j.detail || null); } catch {} }
  const status = (/\b(4\d\d|5\d\d)\b[ :]*(Unauthorized|Forbidden|Bad Request|Too Many Requests|Internal Server Error|Service Unavailable|Not Found)?/i.exec(s) || [])[0];
  let short;
  if (msg) short = 'Request failed: ' + String(msg).replace(/^mock:\s*/i, '').trim();
  else if (/401|Unauthorized|Missing bearer|invalid_api_key|Incorrect API key/i.test(s)) short = 'Not signed in or the sign-in expired (401 Unauthorized).';
  else if (/429|Too Many Requests|rate limit|usage limit/i.test(s)) short = 'Usage limit reached — try again later.';
  else short = (s.split('\n').map((x) => x.trim()).find((x) => x && !/^(WARNING|warning:)/.test(x)) || 'Something went wrong').replace(/\s+/g, ' ');
  if (status && msg && !short.includes(status.trim())) short += ' (' + status.trim() + ')';
  short = short.length > 160 ? short.slice(0, 159) + '…' : short;
  return { short, details: s && s !== short ? s.slice(-6000) : '' };
}
function addItem(c, cls, text, head, iid) {
  let d = '';
  if (cls === 'error') { const h = humanError(text); text = h.short; d = h.details; }
  const it = { c: cls, t: String(text), at: Date.now() }; if (head) it.h = head; if (iid) it.id = iid; if (d) it.d = d;
  (c.items || (c.items = [])).push(it); c.dirty = true;
  if (cls === 'user' || cls === 'codex') c.lastAt = it.at;
  if (cls === 'codex' && text) c.preview = oneLine(text, 90);
  if (C.cur === c) appendEl(it);
  saveConvs(); renderHome();
}
function renderChatState() {
  const c = C.cur; if (!c) return;
  $('#chatTitle').textContent = c.title;
  $('#engineChip').textContent = ENGINE_TAG[engineOf(c)] + ' ▾'; $('#modelChip').textContent = (c.model || 'model') + ' ▾'; $('#effortChip').textContent = (c.effort || 'effort') + ' ▾';
  // Expanded mode (ChatActivity.toggleExpanded): ⊖ = activity cards shown (default here), ⊕ = chat bubbles only; per chat, saved with it
  $('#expand').textContent = c.collapsed ? '⊕' : '⊖'; $('#expand').setAttribute('aria-label', c.collapsed ? 'Show details' : 'Hide details');
  $('#expand').setAttribute('aria-pressed', String(!c.collapsed)); $('#msgs').classList.toggle('expanded', !c.collapsed);
  let s = c.state === 'waiting' ? `◌ waiting — ${RUN.active} running (limit ${turnCap()} for ${(S.vm && S.vm.memoryMiB) || '?'} MiB)` : c.state === 'running' ? '● ' + (c.activity || 'thinking…') : c.state === 'error' ? '✗ ' + (c.error || 'error') : c.state === 'starting' ? '◌ Starting Codex…' : '';
  if (c.tokens > 0) {   // ChatActivity.statusText: "N tokens · P% ctx"
    let t = Number(c.tokens).toLocaleString('en-US') + ' tokens';
    if (c.ctxWin > 0) t += ' · ' + Math.round((100 * c.tokens) / c.ctxWin) + '% ctx';
    s = s ? s + '  ·  ' + t : t;
  }
  $('#statusLine').textContent = s; $('#statusLine').dataset.state = c.state;
  renderGates();
}
// Each codex turn peaks near 300 MB; the guest has S.vm.memoryMiB. Cap running turns so iOS never kills the tab.
const RUN = { active: 0, waiters: [] };
function turnCap() { const m = (S.vm && S.vm.memoryMiB) || 1024; return Math.max(1, Math.floor((m - 600) / 350)); }
function acquireTurn(c) {
  if (c.slot) return Promise.resolve(true);
  if (RUN.active < turnCap()) { RUN.active++; c.slot = true; return Promise.resolve(true); }
  setState(c, 'waiting');
  return new Promise((res) => RUN.waiters.push({ c, res }));
}
function releaseTurn(c) {
  if (c.slot) { c.slot = false; RUN.active = Math.max(0, RUN.active - 1); }
  while (RUN.waiters.length && RUN.active < turnCap()) {
    const w = RUN.waiters.shift();
    if (w.c.closed) { w.res(false); continue; }
    RUN.active++; w.c.slot = true; w.res(true);
  }
}
function dropWaiter(c) { const i = RUN.waiters.findIndex((w) => w.c === c); if (i >= 0) RUN.waiters.splice(i, 1)[0].res(false); }
function setState(c, s) { c.state = s; if (s !== 'running' && s !== 'waiting' && c.slot) releaseTurn(c); renderHome(); if (C.cur === c) renderChatState(); renderGates(); saveConvs(); }
async function openConv(c) {
  C.cur = c; c.closed = false;
  if (c.state === 'done') setState(c, 'idle');
  show('chat'); $('#msgs').textContent = ''; renderChatState();
  await loadItems(c);
  if (C.cur !== c) return;
  $('#msgs').textContent = '';   // items added while loading were already appended: render the list once
  for (const it of c.items) $('#msgs').appendChild(itemEl(it));
  $('#msgs').scrollTop = $('#msgs').scrollHeight;
}
function newChat() {
  if (!C.loaded) return null;
  const c = newConvObj(); C.list.push(c); saveConvs(0); openConv(c);
  return c.id;
}
function stopTurn(c) {
  const p = C.procs.get(c.id); if (!p) return false;
  c.stopped = true; try { p.kill('TERM'); } catch {}
  setTimeout(() => { if (C.procs.get(c.id) === p) { try { p.kill('KILL'); } catch {} } }, 3000);
  return true;
}
function closeConv(c) {   // Close stops its Codex process; the chat moves to Past, ready to resume
  c.closed = true;
  dropWaiter(c); if (c.state === 'waiting') c.state = 'idle';
  if (isTui(c)) closeTui(c);
  if (!stopTurn(c) && c.state === 'running') c.state = 'idle';
  if (c.slot && c.state !== 'running') releaseTurn(c);
  if (c.live && L.rpc && c.sessionId) { L.rpc.call('thread/unsubscribe', { threadId: c.sessionId }).catch(() => {}); L.threads.delete(c.sessionId); c.live = false; }
  if (C.cur === c) { C.cur = null; show('home'); }
  saveConvs(0); renderHome();
}
function resumeConv(c) { c.closed = false; saveConvs(0); openConv(c); }
async function send() {
  const c = C.cur; if (!c) return;
  const text = $('#input').value.trim();
  if (!text) { if (c.state === 'running') { if (C.procs.has(c.id)) stopTurn(c); else stopTui(c); } return; }   // empty + running: Send is Stop (ChatActivity.onSend)
  if (text.startsWith('/') && !text.includes('\n')) { $('#input').value = ''; autoGrow(); renderSlash(); return runSlash(c, text); }   // ChatActivity.onSend -> runSlash
  if (c.state === 'running' || !S.signedIn) return;
  $('#input').value = ''; autoGrow();
  await dispatch(c, text);
}
// ---------- slash commands (ChatActivity.SLASH / updateSuggestions / runSlash) ----------
// "y" = handled by the app on every engine; "t" = handed to the Codex TUI (Simple) or the app-server; "n" = needs the desktop TUI
const SLASH = [
  ['new', 'Start a new conversation', 'y'], ['resume', 'Resume a past conversation', 'y'], ['model', 'Choose the model (next turn)', 'y'],
  ['effort', 'Choose reasoning effort (next turn)', 'y'], ['engine', 'Engine for new chats', 'y'], ['status', 'Limits, model and thread info', 'y'],
  ['usage', 'Show usage limits', 'y'], ['compact', 'Summarize the conversation to free context', 't'], ['review', 'Review uncommitted changes (or: /review <instructions>)', 't'],
  ['diff', 'Show git diff in the work dir', 'y'], ['init', 'Create an AGENTS.md for this project', 'y'], ['mention', 'Insert a file path (@file)', 'y'],
  ['rename', 'Rename this conversation', 'y'], ['stop', 'Interrupt the running turn', 'y'], ['expand', 'Toggle expanded (harness) view', 'y'],
  ['terminal', 'Open this chat in the Terminal', 'y'], ['pwd', 'Show the working directory', 'y'], ['quit', 'Close this conversation', 'y'], ['exit', 'Close this conversation', 'y'],
  ['approvals', 'Not on mobile: turns run with full access, never ask', 'n'], ['permissions', 'Opens a picker: use the Terminal', 'n'], ['mcp', 'Opens a picker: use the Terminal', 'n'],
  ['skills', 'Opens a picker: use the Terminal', 'n'], ['config', 'Opens a picker: use the Terminal', 'n'], ['theme', 'Opens a picker: use the Terminal', 'n'],
];
function renderSlash() {
  const box = $('#slash'); if (!box) return;
  const s = $('#input').value; box.textContent = '';
  if (!s.startsWith('/') || /\s/.test(s)) { box.hidden = true; return; }
  const qy = s.slice(1).toLowerCase();
  for (const [name, desc, kind] of SLASH) {
    if (!name.startsWith(qy)) continue;
    const b = document.createElement('button'); b.className = 'sl' + (kind === 'n' ? ' off' : ''); b.dataset.cmd = name;
    b.textContent = '/' + name + '   ' + desc;
    if (kind !== 'n') b.onclick = () => { const arg = name === 'review' || name === 'rename' || name === 'mention'; $('#input').value = '/' + name + (arg ? ' ' : ''); autoGrow(); renderSlash(); $('#input').focus(); if (!arg) send(); };
    box.appendChild(b);
  }
  box.hidden = !box.children.length;
}
function info(c, msg) { addItem(c, 'info', msg); }
async function runSlash(c, line) {
  const cmd = line.slice(1).split(/\s+/, 1)[0].toLowerCase(), arg = line.includes(' ') ? line.slice(line.indexOf(' ') + 1).trim() : '';
  const e = engineOf(c);
  const toCodex = async (text) => {   // Codex's own command: into the TUI (Simple), or a turn on the app-server / exec
    if (e === 'simple' && useTui(c) && (await tuiAlive(c).catch(() => false))) { await pasteTui(c, text); info(c, 'Sent ' + text + ' to Codex.'); return true; }
    return false;
  };
  switch (cmd) {
    case 'new': { const id = newChat(); if (id) { const n = C.list.find((x) => x.id === id); if (n) { n.engine = e === 'full' ? 'simple' : e; saveConvs(); renderChatState(); } } return; }
    case 'resume': C.cur = null; show('home'); return;
    case 'model': return pickModel();
    case 'effort': return pickEffort();
    case 'engine': return pickEngine();
    case 'status': case 'usage': {
      const t = tstate(c), u = S.limits && S.limits.snap;
      const lim = [fmtWindow(u && u.primary, '5-hour'), fmtWindow(u && u.secondary, 'Weekly')].filter(Boolean).map((w) => `${w.name} ${w.used}% used${w.reset ? ' (' + w.reset + ')' : ''}`).join(' · ');
      const lines = cmd === 'usage' ? ['Limits: ' + (lim || (S.signedIn ? 'not reported yet (tap Refresh on home)' : 'sign in to see limits'))]
        : ['Model: ' + (c.model || 'default'), 'Effort: ' + (c.effort || 'default'), 'Engine: ' + ENGINE_TAG[e] + (c.live ? ' (live)' : ''), 'Approvals: never (full access)',
          'Account: ' + ((S.account && (S.account.email || S.account.name)) || 'codex' + A.cur) + ' · Linux user codex' + A.cur, 'Working dir: ' + W(),
          'Thread: ' + (c.sessionId || '(not started)'), c.tokens ? 'Tokens: ' + Number(c.tokens).toLocaleString('en-US') : '', 'Limits: ' + (lim || 'not reported yet')].filter(Boolean);
      if (cmd === 'usage' && S.signedIn) refreshLimits();
      void t; info(c, lines.join('\n')); return;
    }
    case 'compact':
      if (liveOn(c)) { await L.rpc.call('thread/compact/start', { threadId: c.sessionId }).then(() => info(c, 'Compacting conversation…'), (er) => addItem(c, 'error', String(er.message || er))); return; }
      if (await toCodex('/compact')) return;
      info(c, '/compact needs Simple or App Server (this chat: ' + ENGINE_TAG[e] + ').'); return;
    case 'review':
      if (await toCodex(arg ? '/review ' + arg : '/review')) return;
      if (!S.signedIn) return info(c, 'Sign in first.');
      return dispatch(c, arg || 'Review the uncommitted changes in this repository (git status / git diff) and list concrete problems, most important first.');
    case 'diff': {
      const r = await sh('cd "' + W() + '" 2>/dev/null; git status --short 2>&1 | head -60; echo; git diff 2>&1 | head -c 20000', { timeout: 60000 }).catch((er) => ({ stdout: String(er) }));
      addItem(c, 'harness', r.stdout.trim() || '(no changes)', '$ git diff'); return;
    }
    case 'init':
      if (await toCodex('/init')) return;
      if (!S.signedIn) return info(c, 'Sign in first.');
      return dispatch(c, 'Generate a file named AGENTS.md that serves as a contributor guide for this repository. Inspect the project first (structure, build/test commands, coding style, conventions) and keep it concise.');
    case 'mention': {
      const r = await sh('cd "' + W() + '" 2>/dev/null && find . -type f -not -path "*/.git/*" | head -200 | sed "s#^\\./##"', { timeout: 30000 }).catch(() => ({ stdout: '' }));
      const files = r.stdout.split('\n').filter(Boolean).filter((f) => !arg || f.includes(arg)).slice(0, 40);
      if (!files.length) return info(c, 'No files in ' + W() + (arg ? ' matching ' + arg : '') + '.');
      return sheet('Insert a file', files, (i) => { $('#input').value = ($('#input').value + ' @' + files[i] + ' ').trimStart(); autoGrow(); renderGates(); $('#input').focus(); });
    }
    case 'rename':
      if (!arg) { $('#input').value = '/rename '; autoGrow(); $('#input').focus(); return; }
      c.title = oneLine(arg, 50); saveConvs(0); renderChatState(); renderHome();
      if (liveOn(c)) L.rpc.call('thread/name/set', { threadId: c.sessionId, name: arg }).catch(() => {});
      return info(c, 'Renamed to “' + c.title + '”.');
    case 'stop': if (c.state === 'running') { if (C.procs.has(c.id)) stopTurn(c); else stopTui(c); } else info(c, 'Nothing is running.'); return;
    case 'expand': c.collapsed = !c.collapsed; saveConvs(); renderChatState(); return;
    case 'terminal': return openTerminal(isTui(c) ? 'c' + c.id : 'main');
    case 'pwd': return info(c, 'Working directory: ' + W());
    case 'quit': case 'exit': return closeConv(c);
    default: {
      const k = SLASH.find((x) => x[0] === cmd);
      if (k && k[2] === 'n') return info(c, '/' + cmd + ': ' + k[1] + '.');
      if (await toCodex(line)) return;   // any other Codex command reaches the real TUI on Simple
      return info(c, 'Unknown command /' + cmd + '. Type / to see the list.');
    }
  }
}
window.pwaCodex.chatView = () => ({ expanded: $('#msgs').classList.contains('expanded'), btn: $('#expand').textContent, cards: [...document.querySelectorAll('#msgs .it.harness')].filter((e) => e.offsetParent).length, bubbles: [...document.querySelectorAll('#msgs .it.user, #msgs .it.codex')].filter((e) => e.offsetParent).length, status: $('#statusLine').textContent });
window.pwaCodex.slash = (id, line) => { const c = C.list.find((x) => x.id === id); return c ? runSlash(c, line) : null; };
window.pwaCodex.slashList = () => [...document.querySelectorAll('#slash .sl')].map((b) => b.dataset.cmd);
// One turn = one `codex exec --json` process; a chat with a session id continues it with `codex exec resume <id>`.
async function runTurn(c, text) {
  await loadItems(c);
  addItem(c, 'user', text);
  if (!c.title || c.title === 'New chat' || c.title === 'Earlier chat') c.title = oneLine(text, 50);
  c.error = ''; c.stopped = false; c.failed = false; c.activity = 'thinking…';
  if (!(await acquireTurn(c))) { setState(c, 'idle'); return; }
  setState(c, 'running');
  const args = ['exec', '--json', '--skip-git-repo-check', '-s', 'danger-full-access', '-c', 'approval_policy="never"'];
  if (c.model) args.push('-m', c.model);
  if (c.effort) args.push('-c', `model_reasoning_effort="${c.effort}"`);
  if (c.sessionId) args.push('resume', c.sessionId);
  if (text.startsWith('-')) args.push('--');
  args.push(text);
  let end = null, err = '';
  try {
    const p = await aspawn('codex', args, { pty: false, cwd: W() });
    C.procs.set(c.id, p); c.pid = p.pid;
    p.stdin.getWriter().close().catch(() => {});
    const errP = new Response(p.stderr).text().catch(() => '');
    const rd = p.stdout.pipeThrough(new TextDecoderStream()).getReader(); let buf = '';
    for (;;) {
      const { done, value } = await rd.read(); if (done) break;
      buf += value; let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); onEvent(c, line); }
    }
    end = await p.ended; err = await errP;
  } catch (e) { c.failed = true; c.error = oneLine(String(e && e.message || e), 120); addItem(c, 'error', String(e && e.message || e)); }
  C.procs.delete(c.id); c.pid = null; c.activity = '';
  if (c.stopped) { c.stopped = false; addItem(c, 'info', 'Stopped.'); setState(c, 'idle'); return; }
  const bad = end && (end.code || end.type === 'signal');
  if (bad && !c.failed) { c.failed = true; const t = err.trim().split('\n').slice(-3).join('\n') || 'codex exited ' + (end.code ?? end.signal); c.error = oneLine(t, 120); addItem(c, 'error', t); }
  const seen = C.cur === c && S.screen === 'chat' && document.visibilityState === 'visible';
  setState(c, c.failed ? 'error' : seen ? 'idle' : 'done');
  if (!seen) notify(c.failed ? 'Codex stopped with an error' : 'Codex finished', c.title);
}
function onEvent(c, line) {
  let ev; try { ev = JSON.parse(line); } catch { return; }
  const act = (a) => { c.activity = a; if (C.cur === c) renderChatState(); };
  if (ev.type === 'thread.started' && ev.thread_id) { if (c.sessionId !== ev.thread_id) { c.sessionId = ev.thread_id; saveConvs(); } }
  else if (ev.type === 'turn.failed') { c.failed = true; c.error = oneLine((ev.error && ev.error.message) || 'Turn failed', 120); addItem(c, 'error', (ev.error && ev.error.message) || 'Turn failed'); }
  else if (ev.type === 'error' && ev.message && !/Reconnecting/.test(ev.message)) { c.failed = true; c.error = oneLine(ev.message, 120); addItem(c, 'error', ev.message); }
  else if (ev.type === 'item.completed' && ev.item) {
    const it = ev.item;
    if (it.type === 'agent_message') addItem(c, 'codex', it.text || '');
    else if (it.type === 'reasoning') addItem(c, 'harness', it.text || '', '💭 reasoning');
    else if (it.type === 'command_execution') addItem(c, 'harness', String(it.aggregated_output || '').slice(-6000), '$ ' + it.command + (it.exit_code != null ? '   [exit ' + it.exit_code + ']' : ''));
    else if (it.type === 'file_change') addItem(c, 'harness', (it.changes || []).map((x) => x.kind + ' ' + x.path).join('\n'), '✎ file changes' + (it.status ? '  (' + it.status + ')' : ''));
    else if (it.type === 'web_search') addItem(c, 'harness', '', '🔎 ' + (it.query || ''));
    else if (it.type === 'todo_list') addItem(c, 'harness', (it.items || []).map((x) => (x.completed ? '✓ ' : '· ') + x.text).join('\n'), '☰ plan');
    act('thinking…');
  } else if (ev.type === 'item.started' && ev.item) {
    if (ev.item.type === 'command_execution') act('running `' + oneLine(ev.item.command, 40) + '`…');
    else if (ev.item.type === 'file_change') act('editing files…');
    else if (ev.item.type === 'web_search') act('searching the web…');
  } else if (ev.type === 'turn.completed' && ev.usage) { c.tokens = (c.tokens || 0) + (ev.usage.input_tokens || 0) + (ev.usage.output_tokens || 0); }
}
// model / effort chips (ChatActivity.pickModel / pickEffort; the list comes from app-server model/list)
async function loadModels() {
  if (C.models.length) return C.models;
  const r = await appServer([['m', 'model/list', {}]]).catch(() => null);
  const a = r && r.m && r.m.result && r.m.result.data;
  C.models = (a || []).filter((m) => !m.hidden);
  return C.models;
}
async function pickModel() {
  const c = C.cur; if (!c) return;
  $('#modelChip').textContent = 'Loading models…';
  const ms = await loadModels(); renderChatState();
  if (!ms.length) { addItem(c, 'info', "Couldn't load the model list."); return; }
  sheet('Model for next turn', ms.map((m) => (m.displayName || m.model) + (m.isDefault ? '  (default)' : '')), (i) => {
    const m = ms[i]; c.model = m.model || m.id;
    const ok = (m.supportedReasoningEfforts || []).map((o) => o.reasoningEffort);
    if (c.effort && ok.length && !ok.includes(c.effort)) c.effort = null;
    saveConvs(); renderChatState();
  }, ms.findIndex((m) => (m.model || m.id) === c.model));
}
async function pickEffort() {
  const c = C.cur; if (!c) return;
  const ms = await loadModels();
  const m = ms.find((x) => (x.model || x.id) === c.model) || ms.find((x) => x.isDefault);
  let ef = ((m && m.supportedReasoningEfforts) || []).map((o) => o.reasoningEffort).filter(Boolean);
  if (!ef.length) ef = ['low', 'medium', 'high'];
  sheet('Reasoning effort (next turn)', ef, (i) => { c.effort = ef[i]; saveConvs(); renderChatState(); }, ef.indexOf(c.effort));
}
function autoGrow() { const t = $('#input'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 140) + 'px'; }
window.pwaCodex.convs = () => C.list.map((c) => ({ id: c.id, engine: engineOf(c), title: c.title, state: c.state, closed: !!c.closed, sessionId: c.sessionId,
  lastAt: c.lastAt, error: c.error, running: C.procs.has(c.id), pid: c.pid || null, items: c.items ? c.items.length : null }));
window.pwaCodex.newChat = () => newChat();
window.pwaCodex.open = (id) => { const c = C.list.find((x) => x.id === id); return c ? openConv(c) : null; };
window.pwaCodex.close = (id) => { const c = C.list.find((x) => x.id === id); if (c) closeConv(c); return !!c; };
window.pwaCodex.home = () => show('home');
window.pwaCodex.show = (n) => show(n);
// CI only: a dummy key + scratch CODEX_HOME for turns (never a real login), and a direct turn without the UI gate.
window.pwaCodex.setTestEnv = (env) => { S.testEnv = env; };
window.pwaCodex.parseAccount = (a, r) => parseAccount(a, r);
window.pwaCodex.accountForTest = (ac) => { const keep = S.account, ki = A.info[A.cur]; S.noLabel = true; S.account = ac; renderAccount(); S.noLabel = false;
  const out = { name: $('#homeName').textContent, line: $('#homeAccount').hidden ? '' : $('#homeAccount').textContent, card: cardTitle(ac), meta: cardMeta(ac, null, S.limits ? { lim: true, snap: S.limits.snap } : {}), initials: $('#homePic').textContent };
  S.account = keep; if (ki) A.info[A.cur] = ki; else delete A.info[A.cur]; renderAccount(); return out; };
window.pwaCodex.accounts = () => ({ cur: A.cur, ready: A.ready, list: A.list.map((x) => ({ ...x, user: 'codex' + x.n, uid: 10000 + x.n })), scan: A.scan, home: acct() && acct().home });
window.pwaCodex.acctHome = () => (acct() ? acct().home : '/home/user');
window.pwaCodex.addAccount = () => addAccount();
window.pwaCodex.ensureUser = (n) => ensureUser(n);
window.pwaCodex.switchAccount = (n, force) => switchAccount(n, force);
window.pwaCodex.ash = (n, cmd, o = {}) => sh(cmd, { timeout: 120000, ...o }, acctOf(n));
window.pwaCodex.setAccountInfo = (n, inf) => { A.info[n] = { ...(A.info[n] || {}), ...inf }; renderAccounts(); };   // CI screenshot only (demo bars)
window.pwaCodex.gates = () => ({ ...S.gates, waiting: [...document.querySelectorAll('.wait')].map((e) => e.id + ': ' + e.dataset.why) });
window.pwaCodex.turnCap = () => ({ cap: turnCap(), ram: S.vm && S.vm.memoryMiB, active: RUN.active, waiting: RUN.waiters.length });
window.pwaCodex.items = async (id) => { const c = C.list.find((x) => x.id === id); if (!c) return []; await loadItems(c); return c.items.map((x) => ({ c: x.c, t: String(x.t).slice(0, 400), ...(x.h ? { h: x.h } : {}), ...(x.d ? { d: String(x.d).slice(-400) } : {}) })); };
window.pwaCodex.humanError = (s) => humanError(s);
window.pwaCodex.convRowLine = (err) => convRow({ id: 'probe', title: 'probe', state: 'error', error: err, lastAt: Date.now() }, false).querySelector('.cd').textContent;
window.pwaCodex.runTurn = (id, text) => { const c = C.list.find((x) => x.id === id); return c ? runTurn(c, text) : null; };
window.pwaCodex.flushConvs = () => { clearTimeout(saveTimer); return (saveChain = saveChain.then(flushConvs)); };

// ---------- tmux (Android TmuxEngine): one tmux session per account ("mc"), one window per conversation ----------
// tmux 3.7c + libevent + ncurses come from apk files mirrored in this site (sha256-pinned in build.json), installed
// once into the persistent disk with apk (Alpine's signatures checked). No relay needed.
const TMUX_CONF = '/etc/mc-tmux.conf', TSESS = 'mc';
const tsock = () => (acct() ? acct().home : '/tmp') + '/.mc-tmux.sock';   // each account: its own tmux server + session, socket in its 0700 home
const TM = (window.pwaTmux = { ready: false, error: '', busy: null, holder: null, noDaemon: null });
const tmux = (args) => 'tmux -S ' + tsock() + ' ' + args;
const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
async function tmuxInstalled() { const r = await shT('command -v tmux >/dev/null && tmux -V', 10000); return r.exitCode === 0 && /tmux/.test(r.stdout) ? r.stdout.trim() : ''; }
async function writeGuestBytes(path, bytes, user) {
  const p = await S.vm.spawn('sh', ['-c', 'mkdir -p "${1%/*}" && cat > "$1"', 'sh', path], { pty: false, ...(user ? { user } : {}) });
  p.stdout.cancel().catch(() => {}); p.stderr.cancel().catch(() => {});
  const w = p.stdin.getWriter(); await w.write(bytes); await w.close(); await p.ended;
}
async function installTmux() {
  let v = await tmuxInstalled();
  if (!v) {
    const pk = B.tmuxApks || [];
    if (!pk.length) throw new Error('no tmux packages in this build');
    const dir = '/tmp/mc-apk';
    for (const [i, a] of pk.entries()) {
      step('tmux', 'run', `downloading ${i + 1}/${pk.length}`);
      const r = await fetch('apk/' + a.file + '?sha=' + a.sha256); if (!r.ok) throw new Error(a.file + ' ' + r.status);
      await writeGuestBytes(dir + '/' + a.file, new Uint8Array(await r.arrayBuffer()), 'root');
    }
    step('tmux', 'run', 'installing…');
    const sums = pk.map((a) => `${a.sha256}  ${dir}/${a.file}`).join('\n');
    const r = await sh(`printf '%s\\n' ${q(sums)} | sha256sum -c - >/dev/null || { echo SHA; exit 7; }; ` +
      `apk add --no-network ${pk.map((a) => dir + '/' + a.file).join(' ')} 2>&1 || apk add --no-network --allow-untrusted ${pk.map((a) => dir + '/' + a.file).join(' ')} 2>&1; ` +
      `rm -f ${pk.map((a) => dir + '/' + a.file).join(' ')}; sync; tmux -V`, { user: 'root', timeout: 300000 });
    S.diag.tmuxInstall = r.stdout.trim().split('\n').slice(-3).join(' | ');
    v = await tmuxInstalled();
    if (!v) throw new Error(/SHA/.test(r.stdout) ? 'tmux download damaged' : 'tmux install failed: ' + r.stdout.trim().split('\n').pop());
    await syncDisk();
  }
  // Android's /etc/mc-tmux.conf (Stages.java:265-267); window-size follows the attached phone screen instead of manual.
  await sh(`printf '%s\\n' 'set -g exit-empty off' 'set -g status off' 'set -g history-limit 20000' 'set -g default-terminal xterm-256color' ` +
    `'set -g escape-time 10' 'set -g remain-on-exit on' 'set -g window-size latest' 'set -g mouse on' > ${TMUX_CONF}; chmod 644 ${TMUX_CONF}`, { user: 'root' });
  return v;
}
async function tmuxAlive() { const r = await shT(tmux('has-session -t ' + TSESS + ' 2>/dev/null && echo ok'), 8000); return /ok/.test(r.stdout); }
async function ensureTmux() {
  if (TM.ready && await tmuxAlive()) return true;
  if (TM.busy) return TM.busy;
  TM.busy = (async () => {
    try {
      step('tmux', 'run', 'checking…');
      const v = await installTmux();
      if (TM.noDaemon == null) { const h = await shT('codex --help 2>&1', 15000); TM.noDaemon = /--no-daemon/.test(h.stdout); }
      if (!(await tmuxAlive())) {
        // The server stays in the foreground of a held process (-D), as Android's holder does.
        await sh('rm -f ' + tsock());
        TM.holder = await aspawn('sh', ['-c', 'unset NO_COLOR; exec tmux -S ' + tsock() + ' -f ' + TMUX_CONF + ' -D'], { pty: false, env: { TERM: 'xterm-256color' } });
        TM.holder.stdout.cancel().catch(() => {}); TM.holder.stderr.cancel().catch(() => {});
        const hn = A.cur; TM.holder.ended.then(() => { if (A.cur === hn) TM.ready = false; }).catch(() => { if (A.cur === hn) TM.ready = false; });
        for (let i = 0; i < 40; i++) { if ((await shT('test -S ' + tsock() + ' && echo up', 5000)).stdout.includes('up')) break; await new Promise((r) => setTimeout(r, 150)); }
        const r = await sh(tmux(`new-session -d -s ${TSESS} -n main -x 100 -y 40 -c ${W()}`) + '; echo rc=$?');
        if (!(await tmuxAlive())) throw new Error('tmux server did not start: ' + r.stdout.trim());
      }
      TM.ready = true; TM.error = '';
      step('tmux', 'ok', v);
      startTuiPoll();
      return true;
    } catch (e) { TM.ready = false; TM.error = String(e && e.message || e); step('tmux', 'fail', TM.error + ' — tap to retry'); return false; }
    finally { TM.busy = null; renderGates(); }
  })();
  return TM.busy;
}
window.pwaCodex.ensureTmux = () => ensureTmux();
window.pwaCodex.launchTui = (id) => { const c = C.list.find((x) => x.id === id); return c ? launchTui(c).then(() => { startTuiPoll(); return true; }) : null; };
window.pwaCodex.sendTui = (id, text) => { const c = C.list.find((x) => x.id === id); return c ? sendTui(c, text) : null; };
window.pwaCodex.tmux = (args) => sh(tmux(args));

// ---------- TUI engine (Android "Simple"): Codex TUI in window c<id>; the chat reads its rollout jsonl ----------
const T = new Map();   // conv id -> { ready, since, pending: [], rollout, off, buf, pane, starting, restarts, turn: Set, calls: Map }
const win = (c) => TSESS + ':c' + c.id;
function tstate(c) { let t = T.get(c.id); if (!t) T.set(c.id, (t = { ready: false, since: Date.now(), pending: [], rollout: c.rollout || null, off: c.rollOff || 0, buf: '', pane: '', restarts: 0, turn: new Set(), calls: new Map(), echo: [] })); return t; }
function codexTuiCmd(c) {
  if (liveOn(c) && L.caps && L.caps.remote) {   // a client of the account's app-server: same thread, same live events as the chat
    const rs = 'resume ' + q(c.sessionId);
    return 'unset NO_COLOR; cd "$HOME/work" 2>/dev/null; exec codex ' + (L.caps.resumeRemote ? rs + ' --remote ' + L.remoteUrl : '--remote ' + L.remoteUrl + ' ' + rs);
  }
  let s = 'unset NO_COLOR; cd "$HOME/work" 2>/dev/null; exec codex';
  if (c.sessionId) s += ' resume ' + q(c.sessionId);
  if (TM.noDaemon) s += ' --no-daemon';
  if (c.model) s += ' -m ' + q(c.model);
  if (c.effort) s += ' -c ' + q(`model_reasoning_effort="${c.effort}"`);
  return s + ' -s danger-full-access -a never';
}
async function launchTui(c) {
  const t = tstate(c);
  if (t.starting) return t.starting;
  t.starting = (async () => {
    if (!(await ensureTmux())) throw new Error(TM.error || 'tmux not ready');
    const live = (await shT(tmux(`list-windows -t ${TSESS} -F '#{window_name}'`), 8000)).stdout.split('\n').map((x) => x.trim()).filter((x) => /^c[a-z0-9]+$/.test(x) && x !== 'c' + c.id);
    const idle = live.map((w) => C.list.find((x) => 'c' + x.id === w)).filter((x) => x && x.state !== 'running' && x.state !== 'waiting').sort((a, b) => (a.lastAt || 0) - (b.lastAt || 0));
    for (let n = live.length; n >= turnCap() && idle.length; n--) { const o = idle.shift(); closeTui(o); S.diag.tuiEvicted = (S.diag.tuiEvicted || 0) + 1; }
    t.ready = false; t.since = Date.now(); t.launchedAt = Date.now(); t.remote = liveOn(c) && !!(L.caps && L.caps.remote); t.deadNoted = false;
    const env = Object.entries(S.testEnv || {}).map(([k, v]) => '-e ' + q(k + '=' + v)).join(' ');
    const cmd = q(codexTuiCmd(c));
    const r = await sh(tmux(`list-windows -t ${TSESS} -F '#{window_name}'`) + ` | grep -qx c${c.id} && ` +
      tmux(`respawn-window -k ${env} -t ${win(c)} ${cmd}`) + ' || ' + tmux(`new-window -d ${env} -t ${TSESS}: -n c${c.id} -c ${W()} ${cmd}`) + '; echo rc=$?');
    if (!/rc=0/.test(r.stdout)) throw new Error("Couldn't start Codex: " + (r.stdout + r.stderr).trim());
    if (!c.engine) c.engine = 'simple'; saveConvs();
  })().finally(() => { t.starting = null; });
  return t.starting;
}
async function sendTui(c, text) {
  await loadItems(c);
  const t = tstate(c);
  addItem(c, 'user', text); t.echo.push(text.trim());
  if (!c.title || c.title === 'New chat' || c.title === 'Earlier chat') c.title = oneLine(text, 50);
  c.error = ''; c.activity = 'thinking…';
  if (!(await acquireTurn(c))) { setState(c, 'idle'); return; }
  t.firstSendAt = t.firstSendAt || Date.now();
  setState(c, 'running');
  // live path: the chat subscribes to the thread on the app-server and starts the turn there; the tmux TUI
  // (a --remote client of the same server) shows it too. Falls back to paste-into-TUI + rollout if it fails.
  if (!S.liveOff) {
    try {
      // a TUI that owns the thread in its own process (pre-live window) must go first: one writer per thread
      if (!t.remote && (await tuiAlive(c))) { await sh(tmux(`kill-window -t ${win(c)} 2>/dev/null`)).catch(() => {}); t.ready = false; }
      if (await liveBind(c)) {
        c.activity = 'thinking…'; renderChatState();
        await liveSend(c, text);
        // the Terminal's TUI joins the same thread as a --remote client (after the turn started, so the thread exists on disk)
        if (c.engine !== 'appserver' && L.caps.remote && (!t.remote || !(await tuiAlive(c)))) launchTui(c).then(startTuiPoll).catch((e) => { S.diag.liveTuiError = String(e && e.message || e); });
        return;
      }
    } catch (e) {
      S.diag.liveSendError = String(e && e.message || e);
      if (liveOn(c) || c.engine === 'appserver') { c.error = oneLine(String(e.message || e), 120); addItem(c, 'error', String(e.message || e)); setState(c, 'error'); return; }
    }
  }
  if (c.engine === 'appserver') { const m = 'App Server engine: the live app-server is not available' + (L.error ? ' (' + oneLine(L.error, 100) + ')' : S.liveOff ? ' (live stream is off)' : ''); c.error = oneLine(m, 120); addItem(c, 'error', m); setState(c, 'error'); return; }
  try {
    const alive = await tuiAlive(c);
    if (!alive) { t.pending.push(text); await launchTui(c); }
    else if (!t.ready) t.pending.push(text);
    else await pasteTui(c, text);
  } catch (e) { c.error = oneLine(String(e && e.message || e), 120); addItem(c, 'error', String(e && e.message || e)); setState(c, 'error'); }
  pollTuiSoon();
}
async function tuiAlive(c) {
  if (!TM.ready) return false;
  const r = await shT(tmux(`list-panes -t ${win(c)} -F '#{pane_dead}' 2>/dev/null`), 8000);
  return r.stdout.trim() === '0';
}
async function pasteTui(c, text) {
  const w = win(c);
  if (text.startsWith('/') && !text.includes('\n')) { await sh(tmux(`send-keys -t ${w} -l ${q(text)}`) + ' && sleep 0.3 && ' + tmux(`send-keys -t ${w} Enter`)); return; }
  const p = await aspawn('sh', ['-c', tmux(`load-buffer -b in${c.id} -`) + ' && ' + tmux(`paste-buffer -p -d -b in${c.id} -t ${w}`) + ' && sleep 0.4 && ' + tmux(`send-keys -t ${w} Enter`)], { pty: false });
  p.stdout.cancel().catch(() => {}); p.stderr.cancel().catch(() => {});
  const wr = p.stdin.getWriter(); await wr.write(new TextEncoder().encode(text)); await wr.close(); await p.ended;
}
function stopTui(c) {   // Esc is Codex's interrupt (TmuxEngine.interrupt)
  const t = tstate(c); t.pending = []; t.stopAt = Date.now();
  if (liveOn(c)) {   // live: turn/interrupt on the shared thread (the TUI sees it stop too)
    if (c.turnId) L.rpc.call('turn/interrupt', { threadId: c.sessionId, turnId: c.turnId }).catch((e) => { S.diag.liveStopError = String(e.message || e); });
    setTimeout(() => { if (t.stopAt && c.state === 'running') { t.stopAt = 0; addItem(c, 'info', "Codex didn't confirm the stop."); setState(c, 'idle'); } }, 8000);
    return;
  }
  sh(tmux(`send-keys -t ${win(c)} Escape`)).catch(() => {});
  setTimeout(() => { if (t.stopAt && c.state === 'running') { t.stopAt = 0; addItem(c, 'info', "Codex didn't stop; restarting it."); launchTui(c).catch(() => {}); setState(c, 'idle'); } }, 5000);
}
function closeTui(c) { sh(tmux(`kill-window -t ${win(c)} 2>/dev/null`)).catch(() => {}); T.delete(c.id); }

// polling: pane health + readiness + first-run prompts + rollout tail (TmuxEngine.poll/apply)
let tuiTimer = 0, tuiBusy = false;
function startTuiPoll() { if (!tuiTimer) tuiTimer = setTimeout(pollTui, 800); }
function pollTuiSoon() { clearTimeout(tuiTimer); tuiTimer = setTimeout(pollTui, 300); }
async function pollTui() {
  tuiTimer = 0;
  if (tuiBusy || !TM.ready) { if (TM.ready) startTuiPoll(); return; }
  tuiBusy = true;
  try {
    const ls = await shT(tmux(`list-panes -s -t ${TSESS} -F '#{window_name}|#{pane_dead}|#{pane_dead_status}'`), 10000);
    const found = new Map();
    for (const line of ls.stdout.split('\n')) { const f = line.trim().split('|'); if (f.length >= 3 && /^c[a-z0-9]+$/.test(f[0])) found.set(f[0].slice(1), f); }
    for (const [id, f] of found) {
      const c = C.list.find((x) => x.id === id); if (!c) continue;
      const t = tstate(c);
      const needPane = !t.ready || f[1] === '1' || c.state === 'running' || (C.cur === c && S.screen === 'chat');
      if (needPane) t.pane = (await shT(tmux(`capture-pane -p -t ${win(c)} -S -25`), 8000)).stdout.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
      if (f[1] === '1' && c.live) {   // live: the TUI is only a viewer; the chat keeps streaming. Note it once; the Terminal relaunches it.
        if (!t.deadNoted) { t.deadNoted = true; S.diag.liveTuiExit = { status: f[2], pane: t.pane.split('\n').filter((s) => s.trim()).slice(-8).join('\n') }; }
        continue;
      }
      if (f[1] === '1') {   // Codex exited: say why once, restart (resume keeps the conversation), stop after repeats
        const why = t.pane.split('\n').map((s) => s.trim()).filter((s) => s && !/^Pane is dead/.test(s)).slice(-6).join('\n');
        if (t.restarts >= 2) { if (c.state !== 'error') { c.error = 'Codex exits the same way every time'; addItem(c, 'error', 'Codex exited (status ' + f[2] + ')' + (why ? ':\n' + why : '')); setState(c, 'error'); } continue; }
        t.restarts++; addItem(c, 'info', 'Codex exited (status ' + f[2] + '); restarting it…');
        launchTui(c).catch((e) => addItem(c, 'error', String(e.message || e)));
        continue;
      }
      if (autoAnswerTui(c, t)) continue;
      if (!t.ready && (/Ask Codex|for shortcuts|› /.test(t.pane) || Date.now() - t.since > 45000)) {
        t.ready = true;
        const qd = t.pending.splice(0); for (const s of qd) await pasteTui(c, s);
        if (!qd.length && c.state === 'starting') setState(c, 'idle');
      }
      if (c.live) continue;   // the live stream carries everything; the rollout would only duplicate it
      await discoverRollout(c, t);
      await readRollout(c, t);
      if (t.firstSendAt && !t.rollout && Date.now() - t.firstSendAt > 20000 && !t.diagShown) {
        t.diagShown = true; addItem(c, 'error', 'Diagnostics — no session file appeared yet. Screen:\n' + t.pane.split('\n').filter((s) => s.trim()).slice(-12).join('\n'));
      }
    }
  } catch (e) { S.diag.tuiPollError = String(e && e.message || e); }
  finally {
    tuiBusy = false;
    const active = C.list.some((c) => isTui(c) && !c.closed && (c.state === 'running' || !tstate(c).ready)) || S.screen === 'chat' || S.screen === 'term';
    tuiTimer = setTimeout(pollTui, active ? 800 : 4000);
  }
}
function autoAnswerTui(c, t) {   // TmuxEngine.autoAnswer: first-run screens swallow pasted text
  const low = t.pane.toLowerCase(); let key = null, what = null;
  if (/trust this folder|do you trust/.test(low)) { key = 'Enter'; what = 'Trusted the work folder'; }
  else if (/update available/.test(low) && /skip/.test(low)) { key = 'Escape'; what = 'Skipped the update notice'; }
  else if (/press enter to continue/.test(low)) { key = 'Enter'; what = 'Continued past a notice'; }
  if (!key || t.answered === low.slice(-200)) return false;
  t.answered = low.slice(-200);
  sh(tmux(`send-keys -t ${win(c)} ${key}`)).catch(() => {});
  addItem(c, 'info', what + ' for you.'); return true;
}
// Rollout: by session id, else the newest unclaimed rollout created after this conversation started (TmuxEngine.discover).
async function discoverRollout(c, t) {
  if (t.rollout || Date.now() - (t.lastDisc || 0) < 2000) return;
  t.lastDisc = Date.now();
  const home = (S.testEnv && S.testEnv.CODEX_HOME) || (acct() ? acct().codexHome : '/home/user/.codex');
  const list = async (f) => (await shT(`find ${q(home + '/sessions')} -name ${q('rollout-*' + f + '*.jsonl')} -exec stat -c '%Y %n' {} + 2>/dev/null | sort -rn | head -40`, 10000)).stdout
    .split('\n').map((x) => x.trim()).filter((x) => x.endsWith('.jsonl')).map((x) => [Number(x.slice(0, x.indexOf(' '))), x.slice(x.indexOf(' ') + 1)]);
  const sid = c.sessionId || ((/session(?: id)?:?\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(t.pane) || [])[1]);
  if (sid) { const b = await list(sid); if (b.length) { setRollout(c, t, b[0][1]); return; } if (c.sessionId) return; }
  const claimed = new Set([...T.entries()].filter(([id]) => id !== c.id).map(([, o]) => o.rollout).filter(Boolean));
  const since = Math.floor(((t.launchedAt || t.since) - 5000) / 1000);
  const liveIds = [...L.threads.keys()];
  for (const [mt, p] of await list('')) { if (mt < since) break; if (!claimed.has(p) && !liveIds.some((id) => p.includes(id))) { setRollout(c, t, p); return; } }
}
function setRollout(c, t, p) {
  if (c.rollout !== p) { c.rollOff = 0; t.off = 0; }
  t.rollout = c.rollout = p; t.buf = '';
  const m = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/.exec(p);
  if (m && !c.sessionId) c.sessionId = m[1];
  saveConvs();
}
async function readRollout(c, t) {
  if (!t.rollout) return;
  const r = await aexec('tail', ['-c', '+' + (t.off + 1), t.rollout], { encoding: 'buffer', timeout: 15000 }).catch(() => null);
  if (!r || r.exitCode !== 0 || !r.stdout.length) return;
  t.off += r.stdout.length; c.rollOff = t.off;
  t.buf += new TextDecoder().decode(r.stdout);
  let i, changed = false;
  while ((i = t.buf.indexOf('\n')) >= 0) {
    const line = t.buf.slice(0, i).trim(); t.buf = t.buf.slice(i + 1);
    if (!line.startsWith('{')) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (c.seenTs && o.timestamp && o.timestamp <= c.seenTs) continue;   // never re-show lines (resume may rewrite)
    if (o.timestamp) c.seenTs = o.timestamp;
    applyRollout(c, t, o); changed = true;
  }
  if (changed) saveConvs();
}
// RolloutParser.apply: legacy event_msg + paginated item_completed + response_item; one bubble per text and turn.
function applyRollout(c, t, o) {
  const p = o.payload || {}; const ty = o.type;
  const assistant = (s) => { s = String(s || '').trim(); if (!s || t.turn.has('a:' + s)) return; t.turn.add('a:' + s); addItem(c, 'codex', s); };
  const reasoning = (s) => { s = String(s || '').trim(); if (!s || t.turn.has('r:' + s)) return; t.turn.add('r:' + s); addItem(c, 'harness', s, '💭 reasoning'); };
  const user = (s) => { s = String(s || '').trim(); if (!s) return; if (t.echo.length && t.echo[0] === s) { t.echo.shift(); return; } addItem(c, 'user', s); if (c.title === 'New chat') c.title = oneLine(s, 50); };
  const join = (a) => (a || []).map((x) => x && (x.text || '')).filter(Boolean).join('');
  if (ty === 'session_meta') { const m = p.meta || p; const id = m.id || m.session_id; if (id && !c.sessionId) c.sessionId = id; }
  else if (ty === 'turn_context') { if (p.model) c.model = p.model; if (p.effort) c.effort = p.effort; if (C.cur === c) renderChatState(); }
  else if (ty === 'compacted') addItem(c, 'info', 'Conversation compacted.');
  else if (ty === 'event_msg') {
    const e = p.type;
    if (e === 'task_started' || e === 'turn_started') { t.turn.clear(); c.activity = 'thinking…'; if (c.state !== 'running') setState(c, 'running'); }
    else if (e === 'task_complete' || e === 'turn_complete') { assistant(p.last_agent_message); t.stopAt = 0; turnDone(c); }
    else if (e === 'turn_aborted') { t.stopAt = 0; addItem(c, 'info', 'Stopped.'); setState(c, 'idle'); }
    else if (e === 'user_message') user(p.message);
    else if (e === 'agent_message') assistant(p.message);
    else if (e === 'agent_reasoning') reasoning(p.text);
    else if (e === 'item_completed' && p.item) {
      const it = p.item;
      if (it.type === 'AgentMessage') assistant(join(it.content));
      else if (it.type === 'UserMessage') user(join(it.content));
      else if (it.type === 'Reasoning') reasoning((it.summary_text || []).join('\n\n'));
      else if (it.type === 'Plan') addItem(c, 'harness', it.text || '', '☰ plan');
    } else if (e === 'exec_command_begin') { c.activity = 'running `' + oneLine([].concat(p.command || []).join(' '), 40) + '`…'; if (C.cur === c) renderChatState(); }
    else if (e === 'error' && p.message) { c.error = oneLine(p.message, 120); addItem(c, 'error', p.message); }
  } else if (ty === 'response_item') {
    if (p.type === 'message' && p.role === 'assistant') assistant(join(p.content));
    else if (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call') {
      let head = '⚙ ' + (p.name || p.type);
      try { const a = JSON.parse(p.arguments || p.input || '{}'); const cmd = a.cmd || a.command; if (cmd) head = '$ ' + [].concat(cmd).join(' ').replace(/^bash -lc /, ''); } catch { if (p.input) head = '✎ ' + oneLine(p.input, 60); }
      t.calls.set(p.call_id, head);
    } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      const out = typeof p.output === 'string' ? p.output : (p.output && (p.output.content || p.output.output)) || JSON.stringify(p.output || '');
      addItem(c, 'harness', String(out).slice(-6000), t.calls.get(p.call_id) || '⚙ tool');
    }
  }
}
function turnDone(c) {
  c.activity = '';
  const seen = C.cur === c && S.screen === 'chat' && document.visibilityState === 'visible';
  setState(c, seen ? 'idle' : 'done');
  if (!seen) notify('Codex finished', c.title);
}

// ---------- live stream (notes/live-stream-design.md): ONE `codex app-server --listen unix://` per account ----------
// The tmux TUI is a client of it (`codex --remote unix:// resume <thread>`), and so is the chat (via `codex app-server
// proxy` + a WebSocket upgrade). Both subscribe to the same thread, so every event (deltas, reasoning, exec output,
// file changes, errors) reaches the chat as it is produced, and the Terminal shows the same conversation.
// The rollout file stays the fallback (and cold history) when the live server is unavailable.
const L = (window.pwaLive = { srv: null, rpc: null, home: null, ok: false, busy: null, error: '', caps: null, threads: new Map(), counts: {}, srvErr: '' });
const liveHome = () => (S.testEnv && S.testEnv.CODEX_HOME) || (acct() ? acct().codexHome : '/home/user/.codex');
const liveEnv = () => (S.testEnv ? { ...S.testEnv } : undefined);
async function liveCaps() {
  if (L.caps) return L.caps;
  const r = await shT('codex app-server --help 2>&1; echo =====; codex --help 2>&1 | grep -iE "remote|daemon"; echo =====; codex resume --help 2>&1 | grep -iE "remote"; echo =====; codex app-server proxy --help 2>&1 | head -20', 40000);
  const [a = '', b = '', c = '', d = ''] = r.stdout.split('=====');
  L.caps = { listen: /--listen/.test(a), hidden: !/--listen/.test(a), unix: /unix/i.test(a), remote: /--remote/.test(b), resumeRemote: /--remote/.test(c), proxy: (/--sock/.test(d) || /Usage:.*app-server proxy/i.test(d)) && !/^error:/im.test(d), help: r.stdout.slice(0, 4000) };
  S.diag.liveCaps = { listen: L.caps.listen, proxyHelp: oneLine(d, 300), unix: L.caps.unix, remote: L.caps.remote, resumeRemote: L.caps.resumeRemote, proxy: L.caps.proxy };
  return L.caps;
}
async function stopLive() {
  const rpc = L.rpc, srv = L.srv; L.rpc = null; L.srv = null; L.ok = false; L.threads.clear();
  for (const c of C.list) c.live = false;
  if (rpc) rpc.close();
  if (srv) { try { srv.kill('TERM'); } catch {} await Promise.race([srv.ended.catch(() => {}), new Promise((r) => setTimeout(r, 3000))]); try { srv.kill('KILL'); } catch {} }
}
// a raw connected client (the chat's own, or a probe); `codex app-server proxy` bridges stdio to the account's socket
const LIVE_PORT = 4590;   // only when this codex has no `app-server proxy`: ws:// on guest loopback, reached with vm.connect
async function liveClient(name) {
  let p;
  if (L.transport === 'tcp') { const s = await S.vm.connect(LIVE_PORT); p = { stdin: s.writable, stdout: s.readable, kill: () => { try { s.close(); } catch {} } }; }
  else p = await aspawn('codex', ['app-server', 'proxy'], { pty: false, ...(liveEnv() ? { env: liveEnv() } : {}) });
  const rpc = new WsRpc(p, name);
  try { await withTimeout(rpc.init(), 30000); } catch (e) { const err = await Promise.race([rpc.errP, new Promise((r) => setTimeout(() => r(''), 1000))]); rpc.close(); throw new Error(String(e.message || e) + (err ? ' | ' + oneLine(err, 200) : '')); }
  return rpc;
}
async function startLiveServer(home, tr) {
  L.transport = tr; L.srvErr = '';
  L.remoteUrl = tr === 'unix' ? 'unix://' : 'ws://127.0.0.1:' + LIVE_PORT;
  const sock = home + '/app-server-control/app-server-control.sock';
  const srv = (L.srv = await aspawn('sh', ['-c', 'umask 077; mkdir -p "$CODEX_HOME"; exec codex app-server --listen "$1"', 'sh', L.remoteUrl], { pty: false, cwd: W(), env: { ...(liveEnv() || {}), CODEX_HOME: home } }));
  srv.stdout.cancel().catch(() => {});
  (async () => { const rd = srv.stderr.pipeThrough(new TextDecoderStream()).getReader(); for (;;) { const { done, value } = await rd.read(); if (done) break; L.srvErr = (L.srvErr + value).slice(-3000); } })().catch(() => {});
  let exited = null;
  srv.ended.then((e) => { exited = e || {}; if (L.srv === srv && L.ok) { L.ok = false; L.error = 'app-server exited ' + JSON.stringify(e); step('live', 'fail', 'app-server stopped — tap to restart'); } }).catch(() => { exited = {}; });
  let up = false;
  for (let i = 0; i < 60 && !up && !exited; i++) {
    if (tr === 'unix') up = (await shT(`test -S "$(readlink -f ${q(sock)})" && echo up`, 5000)).stdout.includes('up');
    else up = await S.vm.connect(LIVE_PORT).then((s) => { try { s.close(); } catch {} return true; }, () => false);
    if (!up) await new Promise((r) => setTimeout(r, 500));
  }
  if (!up) throw new Error((exited ? 'app-server exited ' + JSON.stringify(exited) : 'app-server did not listen on ' + (tr === 'unix' ? sock : L.remoteUrl)) + (L.srvErr ? ': ' + oneLine(L.srvErr, 300) : ''));
  if (tr === 'unix') L.sock = (await shT(`readlink -f ${q(sock)}; stat -c '%a %U' ${q(sock)} "$(readlink -f ${q(sock)})" "$(dirname "$(readlink -f ${q(sock)})")" 2>&1 | tr '\\n' ' '`, 5000)).stdout.trim();
}
async function ensureLive() {
  if (S.liveOff || !S.vm) return false;
  const home = liveHome();
  if (L.ok && L.home === home && L.rpc && !L.rpc.closed) return true;
  if (L.busy) return L.busy;
  L.busy = (async () => {
    try {
      step('live', 'run', 'starting app-server…');
      const caps = await liveCaps();
      // --listen is not always in --help; the foreground server is tried either way and its own error is shown
      await stopLive();
      L.home = home; L.tries = [];
      // unix:// (+ `app-server proxy`) is the design; ws://127.0.0.1 (+ vm.connect) is the fallback if the socket route fails
      for (const tr of (caps.proxy ? ['unix', 'tcp'] : ['tcp'])) {
        try { await startLiveServer(home, tr); L.rpc = await liveClient('chat'); break; }
        catch (e) { L.tries.push(tr + ': ' + oneLine(String(e && e.message || e), 300)); await stopLive(); L.home = home; }
      }
      if (!L.rpc) throw new Error(L.tries.join(' || '));
      const rpc = L.rpc; L.rpc = null;
      rpc.onNote = onLiveNote;
      rpc.onClose = (why) => { if (L.rpc === rpc) { L.ok = false; L.rpc = null; L.threads.clear();
        for (const c of C.list) { if (c.live && (c.state === 'running' || c.state === 'waiting')) { c.error = 'Live stream lost: ' + oneLine(why, 80); setState(c, 'error'); } c.live = false; } step('live', 'fail', 'disconnected — tap to retry'); S.diag.liveClosed = why; } };
      L.rpc = rpc; L.ok = true; L.error = '';
      step('live', 'ok', 'app-server (' + L.transport + ') · shared with tmux');
    } catch (e) { L.ok = false; L.error = String(e && e.message || e); S.diag.liveError = L.error; step('live', 'fail', oneLine(L.error, 90) + ' — tap to retry'); }
    finally { L.busy = null; renderGates(); }
    return L.ok;
  })();
  return L.busy;
}
document.getElementById('st-live').addEventListener('click', () => { if (!L.ok && !L.busy && S.vm) { S.liveOff = false; ensureLive(); } });
function liveOn(c) { return !!(L.ok && c && c.sessionId && L.threads.get(c.sessionId) === c); }
const threadParams = (c) => ({ cwd: W(), approvalPolicy: 'never', sandbox: 'danger-full-access', ...(c.model ? { model: c.model } : {}) });
// subscribe the chat to c's thread: thread/start for a new chat, thread/resume (second subscriber, or a load from history) otherwise
async function liveBind(c) {
  if (!(await ensureLive())) return false;
  if (liveOn(c)) return true;
  if (!c.sessionId) {
    const r = await L.rpc.call('thread/start', threadParams(c));
    c.sessionId = r.thread.id;
    if (r.model && !c.model) c.model = r.model;
  } else {
    const r = await L.rpc.call('thread/resume', { threadId: c.sessionId, ...threadParams(c) });
    await loadItems(c);
    if (!c.items.length && r.thread && r.thread.turns) for (const turn of r.thread.turns) for (const it of turn.items || []) liveItem(c, it, true);
  }
  L.threads.set(c.sessionId, c); c.live = true; if (!c.engine) c.engine = 'simple'; saveConvs();
  return true;
}
async function liveSend(c, text) {
  const p = { threadId: c.sessionId, input: [{ type: 'text', text }] };
  if (c.model) p.model = c.model;
  if (c.effort) p.effort = c.effort;
  const r = await L.rpc.call('turn/start', p, 120000);
  if (r && r.turn) c.turnId = r.turn.id;
}
// ---- live events -> chat items (CodexService.handle / applyItem) ----
function findIt(c, iid) { const a = c.items || []; for (let i = a.length - 1; i >= 0 && i >= a.length - 400; i--) if (a[i].id === iid) return a[i]; return null; }
function updateEl(it) {
  if (!it.id) return;
  const el = document.querySelector(`#msgs [data-iid="${CSS.escape(it.id)}"]`); if (!el) return;
  const m = $('#msgs'), atBottom = m.scrollTop + m.clientHeight >= m.scrollHeight - 80;
  if (it.c === 'harness') { el.querySelector('.hh').textContent = it.h || ''; el.querySelector('.hb').textContent = String(it.t || '').slice(-6000); }
  else el.querySelector('.bub').textContent = it.t;
  if (atBottom) m.scrollTop = m.scrollHeight;
}
function liveDelta(c, iid, cls, head, delta) {
  let it = findIt(c, iid);
  if (!it) { addItem(c, cls, '', head, iid); it = findIt(c, iid); }
  it.t += delta; if (it.t.length > 20000) it.t = it.t.slice(-16000);
  if (head && !it.h) it.h = head;
  c.dirty = true; c.liveDeltas = (c.liveDeltas || 0) + 1;
  if (cls === 'codex') { c.preview = oneLine(it.t, 90); (c.liveTrace || (c.liveTrace = [])).push(it.t.length); if (c.liveTrace.length > 200) c.liveTrace.shift(); }
  if (C.cur === c) updateEl(it);
  saveConvs(800);
}
function liveSet(c, iid, cls, text, head) {
  let it = findIt(c, iid);
  if (!it) { if (!text && !head) return; addItem(c, cls, text || '', head, iid); return; }
  if (text != null && text !== '') it.t = text;
  if (head) it.h = head;
  if (cls === 'codex' && it.t) { c.preview = oneLine(it.t, 90); c.lastAt = Date.now(); }
  c.dirty = true; if (C.cur === c) updateEl(it); saveConvs();
}
function liveItem(c, j, done) {
  if (!j) return;
  const t = tstate(c), iid = j.id || 'x' + Date.now();
  const join = (a) => (a || []).map((x) => (x && (x.text || (x.type === 'text' && x.text))) || '').join('');
  switch (j.type) {
    case 'userMessage': {
      if (findIt(c, iid)) return;
      const s = join(j.content).trim(); if (!s) return;
      if ((t.skip || (t.skip = new Set())).has(iid)) return;
      if (t.echo.length && t.echo[0] === s) { t.echo.shift(); t.skip.add(iid); return; }   // our own message, already shown
      addItem(c, 'user', s, null, iid); if (!c.title || c.title === 'New chat') c.title = oneLine(s, 50);
      return;
    }
    case 'agentMessage': if (done || j.text) liveSet(c, iid, 'codex', j.text || '', null); return;
    case 'reasoning': {
      const s = (j.summary || []).map((x) => (typeof x === 'string' ? x : x && x.text) || '').filter(Boolean).join('\n\n') || (done ? (j.content || []).map((x) => (typeof x === 'string' ? x : x && x.text) || '').join('') : '');
      if (done) { if (s) liveSet(c, iid, 'harness', s, '💭 reasoning'); else { const it = findIt(c, iid); if (it) { it.h = '💭 reasoning'; updateEl(it); } } }
      return;
    }
    case 'commandExecution': {
      const cmd = [].concat(j.command || '').join(' ').replace(/^(\/bin\/)?(ba)?sh -l?c /, '');
      const head = '$ ' + cmd + (j.exitCode != null ? '   [exit ' + j.exitCode + ']' : j.status && j.status !== 'inProgress' ? '   [' + j.status + ']' : '   …');
      if (!done) { c.activity = 'running `' + oneLine(cmd, 40) + '`…'; if (C.cur === c) renderChatState(); }
      liveSet(c, iid, 'harness', done && j.aggregatedOutput != null ? String(j.aggregatedOutput).slice(-16000) : null, head);
      if (!findIt(c, iid)) addItem(c, 'harness', '', head, iid);
      return;
    }
    case 'fileChange': {
      const ch = j.changes || [];
      const head = '✎ ' + (ch.map((f) => ((f.kind && (f.kind.type || f.kind)) || 'edit') + ' ' + f.path).join(', ') || 'file changes') + (j.status && j.status !== 'inProgress' ? '  (' + j.status + ')' : '');
      if (!done) { c.activity = 'editing files…'; if (C.cur === c) renderChatState(); }
      liveSet(c, iid, 'harness', done ? ch.map((f) => f.diff || '').join('\n').slice(0, 16000) : null, head);
      if (!findIt(c, iid)) addItem(c, 'harness', '', head, iid);
      return;
    }
    case 'mcpToolCall': case 'dynamicToolCall': {
      const head = '⚙ ' + [j.server, j.tool].filter(Boolean).join(' · ') + (j.status && j.status !== 'inProgress' ? '  (' + j.status + ')' : '');
      const out = done ? (j.error ? 'error: ' + JSON.stringify(j.error) : j.result != null ? JSON.stringify(j.result) : '') : null;
      liveSet(c, iid, 'harness', out && out.slice(0, 6000), head); if (!findIt(c, iid)) addItem(c, 'harness', '', head, iid);
      return;
    }
    case 'webSearch': liveSet(c, iid, 'harness', '', '🔎 ' + (j.query || 'web search')); if (!done) { c.activity = 'searching the web…'; if (C.cur === c) renderChatState(); } return;
    case 'plan': if (done) liveSet(c, iid, 'harness', j.text || '', '☰ plan'); return;
    case 'contextCompaction': if (done && !findIt(c, iid)) addItem(c, 'info', 'Conversation compacted.', null, iid); return;
    case 'enteredReviewMode': case 'exitedReviewMode': if (done) liveSet(c, iid, 'harness', j.review || '', j.type === 'enteredReviewMode' ? '🔍 review' : '🔍 review done'); return;
    default: if (done && !findIt(c, iid)) addItem(c, 'harness', JSON.stringify(j).slice(0, 2000), '• ' + j.type, iid);
  }
}
function onLiveNote(method, p) {
  L.counts[method] = (L.counts[method] || 0) + 1;
  if (method === 'account/rateLimits/updated' && p && p.rateLimits) { applyLimits(p.rateLimits); return; }
  const tid = p.threadId || (p.thread && p.thread.id);
  const c = tid && L.threads.get(tid); if (!c) return;
  if (!c.items) { loadItems(c).then(() => onLiveNote(method, p)); return; }
  (c.liveMethods || (c.liveMethods = new Set())).add(method);
  const t = tstate(c);
  switch (method) {
    case 'turn/started': c.turnId = (p.turn && p.turn.id) || c.turnId; t.turn.clear(); c.error = ''; c.activity = 'thinking…'; if (c.state !== 'running') setState(c, 'running'); else if (C.cur === c) renderChatState(); return;
    case 'turn/completed': {
      const st = p.turn && p.turn.status; c.turnId = null; c.activity = ''; t.stopAt = 0;
      if (st === 'failed') { const m = (p.turn.error && p.turn.error.message) || 'Turn failed'; c.error = oneLine(m, 120); if (!c.liveErrShown) addItem(c, 'error', m); c.liveErrShown = false; setState(c, 'error'); return; }
      c.liveErrShown = false;
      if (st === 'interrupted') { addItem(c, 'info', 'Stopped.'); setState(c, 'idle'); return; }
      turnDone(c); return;
    }
    case 'item/started': case 'item/completed': liveItem(c, p.item, method === 'item/completed'); return;
    case 'item/agentMessage/delta': liveDelta(c, p.itemId, 'codex', null, p.delta || ''); return;
    case 'item/reasoning/summaryTextDelta': case 'item/reasoning/textDelta': liveDelta(c, p.itemId, 'harness', '💭 reasoning…', p.delta || ''); return;
    case 'item/reasoning/summaryPartAdded': { const it = findIt(c, p.itemId); if (it && it.t) liveDelta(c, p.itemId, 'harness', '💭 reasoning', '\n\n'); return; }
    case 'item/commandExecution/outputDelta': case 'item/fileChange/outputDelta': liveDelta(c, p.itemId, 'harness', method.includes('command') ? '$ …' : '✎ …', p.delta || ''); return;
    case 'item/plan/delta': liveDelta(c, p.itemId, 'harness', '☰ plan', p.delta || ''); return;
    case 'thread/tokenUsage/updated': { const u = p.tokenUsage; if (u && u.total) c.tokens = u.total.totalTokens; if (u && u.modelContextWindow) c.ctxWin = u.modelContextWindow; if (C.cur === c) renderChatState(); saveConvs(); return; }
    case 'thread/compacted': addItem(c, 'info', 'Conversation compacted.'); return;
    case 'model/rerouted': addItem(c, 'info', 'Model rerouted to ' + (p.toModel || p.model || '?')); return;
    case 'error': {
      const m = (p.error && p.error.message) || p.message || 'Error';
      if (p.willRetry) { c.activity = 'retrying: ' + oneLine(m, 40); if (C.cur === c) renderChatState(); return; }
      c.error = oneLine(m, 120); c.liveErrShown = true; addItem(c, 'error', m); return;
    }
    case 'thread/name/updated': if (p.name) { c.title = oneLine(p.name, 50); saveConvs(); renderHome(); if (C.cur === c) renderChatState(); } return;
    default:
  }
}
window.pwaCodex.liveCaps = () => liveCaps();
window.pwaCodex.ensureLive = () => ensureLive();
window.pwaCodex.stopLive = () => stopLive();
window.pwaCodex.setLive = async (on) => { S.liveOff = !on; if (!on) { await stopLive(); step('live', 'idle', 'off'); return false; } return ensureLive(); };
window.pwaCodex.liveClient = (name) => liveClient(name);
window.pwaCodex.pasteTui = (id, text) => { const c = C.list.find((x) => x.id === id); return c ? pasteTui(c, text) : null; };
window.pwaCodex.live = (id) => { const c = id && C.list.find((x) => x.id === id);
  return { ok: L.ok, home: L.home, error: L.error, tries: L.tries, sock: L.sock, transport: L.transport, remoteUrl: L.remoteUrl, srvPid: L.srv && L.srv.pid, srvErr: L.srvErr.slice(-800), counts: L.counts, threads: [...L.threads.keys()],
    conv: c ? { on: liveOn(c), sessionId: c.sessionId, deltas: c.liveDeltas || 0, trace: (c.liveTrace || []).slice(-20), methods: [...(c.liveMethods || [])], state: c.state, turnId: c.turnId || null } : null }; };

// ---------- Terminal: xterm.js attached to the tmux window (current chat / main shell / other open chats) ----------
const TT = { term: null, fit: null, pty: null, target: null, ctrl: false };
function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('load ' + src)); document.head.appendChild(s); }); }
async function xtermReady() {
  if (window.Terminal && window.FitAddon) return;
  if (!document.querySelector('link[data-xterm]')) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'vendor/xterm.css'; l.dataset.xterm = '1'; document.head.appendChild(l); }
  await loadScript('vendor/xterm.js'); await loadScript('vendor/addon-fit.js');
}
function termTargets() {
  const t = [];
  if (C.cur && isTui(C.cur)) t.push({ id: 'c' + C.cur.id, label: 'This chat: ' + oneLine(C.cur.title, 30), conv: C.cur });
  t.push({ id: 'main', label: 'Main terminal (shell)' });
  for (const c of C.list) if (!c.closed && c !== C.cur && isTui(c)) t.push({ id: 'c' + c.id, label: oneLine(c.title, 34), conv: c });
  return t;
}
async function openTerminal(target) {
  S.prevScreen = S.screen === 'term' ? S.prevScreen : S.screen;
  show('term');
  $('#termTitle').textContent = 'Starting terminal…';
  try {
    await xtermReady();
    if (!(await ensureTmux())) { $('#termTitle').textContent = 'tmux: ' + TM.error; return; }
    target = target || (C.cur && isTui(C.cur) && S.prevScreen === 'chat' ? 'c' + C.cur.id : 'main');
    const conv = /^c/.test(target) ? C.list.find((x) => 'c' + x.id === target) : null;
    if (conv && (!(await tuiAlive(conv)) || (conv.live && !tstate(conv).remote))) { await launchTui(conv); startTuiPoll(); }
    if (!TT.term) {
      TT.term = new window.Terminal({ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 13, cursorBlink: true, scrollback: 5000,
        theme: { background: '#0d0d0d', foreground: '#ececec', cursor: '#ececec', selectionBackground: '#303030' } });
      TT.fit = new window.FitAddon.FitAddon(); TT.term.loadAddon(TT.fit);
      TT.term.open($('#xterm'));
      TT.term.onData((d) => { if (TT.ctrl && d.length === 1) { const ch = d.toUpperCase().charCodeAt(0); if (ch >= 64 && ch < 96) d = String.fromCharCode(ch - 64); TT.ctrl = false; $('#kCtrl').classList.remove('on'); } termWrite(d); });
      new ResizeObserver(() => termFit()).observe($('#xterm'));
    }
    termFit();
    if (!TT.pty) {
      const { cols, rows } = TT.term;
      TT.pty = await aspawn('tmux', ['-S', tsock(), 'attach', '-t', TSESS + ':' + target], { cols, rows, env: { TERM: 'xterm-256color' } });
      const p = TT.pty;
      p.output.pipeTo(new WritableStream({ write: (b) => TT.term.write(b) })).catch(() => {});
      p.ended.then(() => { if (TT.pty === p) { TT.pty = null; TT.term.write('\r\n[detached]\r\n'); } }).catch(() => {});
    } else await sh(tmux(`select-window -t ${TSESS}:${target}`));
    TT.target = target;
    $('#termTitle').textContent = (termTargets().find((x) => x.id === target) || { label: target }).label;
    setTimeout(() => { termFit(); TT.term.focus(); }, 50);
  } catch (e) { $('#termTitle').textContent = 'Terminal failed: ' + (e && e.message || e); }
}
function termWrite(d) { if (TT.pty) { try { Promise.resolve(TT.pty.write(d)).catch(() => {}); } catch {} } }
function termFit() {
  if (!TT.term || S.screen !== 'term') return;
  try { TT.fit.fit(); } catch {}
  if (TT.pty && (TT.cols !== TT.term.cols || TT.rows !== TT.term.rows)) { TT.cols = TT.term.cols; TT.rows = TT.term.rows; try { TT.pty.resize(TT.cols, TT.rows); } catch {} }
}
function closeTerminal() {   // detach (the window keeps running in tmux)
  const p = TT.pty; TT.pty = null; if (p) { try { p.close(); } catch { try { p.kill('HUP'); } catch {} } }
  show(S.prevScreen === 'chat' && C.cur ? 'chat' : 'home');
}
function pickTerminal() { const ts = termTargets(); sheet('Terminal', ts.map((x) => x.label), (i) => openTerminal(ts[i].id), ts.findIndex((x) => x.id === TT.target)); }
const KEYS = { kEsc: '\x1b', kTab: '\t', kSlash: '/', kLeft: '\x1b[D', kUp: '\x1b[A', kDown: '\x1b[B', kRight: '\x1b[C', kEnter: '\r' };
for (const [id, seq] of Object.entries(KEYS)) $('#' + id).addEventListener('pointerdown', (e) => { e.preventDefault(); termWrite(seq); });
$('#kCtrl').addEventListener('pointerdown', (e) => { e.preventDefault(); TT.ctrl = !TT.ctrl; $('#kCtrl').classList.toggle('on', TT.ctrl); TT.term && TT.term.focus(); });
$('#kPaste').addEventListener('pointerdown', async (e) => { e.preventDefault(); try { termWrite(await navigator.clipboard.readText()); } catch {} });
$('#termBack').onclick = closeTerminal;
$('#termPick').onclick = pickTerminal;
$('#termBtn').onclick = () => openTerminal(C.cur && isTui(C.cur) ? 'c' + C.cur.id : 'main');
window.pwaCodex.openTerminal = (t) => openTerminal(t);
window.pwaCodex.termText = () => { if (!TT.term) return ''; const b = TT.term.buffer.active; const out = []; for (let i = 0; i < b.length; i++) out.push(b.getLine(i).translateToString(true)); return out.join('\n'); };
window.pwaCodex.termTarget = () => TT.target;
window.pwaCodex.tui = (id) => { const c = C.list.find((x) => x.id === id); const t = c && T.get(c.id); return t ? { ready: t.ready, rollout: t.rollout, pane: t.pane.slice(-1500), engine: c.engine, state: c.state } : null; };

// ---------- wiring ----------
// "Sign in with ChatGPT" shows the explainer; "Continue to ChatGPT" (a tap, so window.open is allowed)
// asks for notifications without waiting and starts `codex login`.
function explainer() {
  $('#howSafari').hidden = STANDALONE; $('#howApp').hidden = !STANDALONE;
}
$('#signin').onclick = async () => {
  if (S.signedIn && !['waiting', 'back', 'completing'].includes(S.loginPhase)) { if (!(await addAccount())) return; }   // + Add account: a new Linux user, then the same sign-in
  S.showManual = false; explainer(); if (S.login) { try { S.login.kill('KILL'); } catch {} S.login = null; } loginUi('intro', ''); };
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
async function signOut() { await aexec('codex', ['logout']).catch(() => {}); await forgetAuth(); await syncDisk(); await refreshLogin(); loginUi('idle', ''); show('welcome'); }
$('#limitsRefresh').onclick = () => refreshLimits();
window.pwaCodex.appServer = appServer; window.pwaCodex.diag = () => JSON.parse(JSON.stringify(S.diag)); window.pwaCodex.refreshLimits = refreshLimits;
window.pwaCodex.refreshLogin = () => refreshLogin();
window.pwaCodex.addItem = (id, cls, text, head) => { const c = C.list.find((x) => x.id === id); if (c) addItem(c, cls, text, head); };
$('#send').onclick = send;
$('#input').addEventListener('input', () => { autoGrow(); renderGates(); renderSlash(); });
$('#input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); send(); } });
$('#newChat').onclick = () => newChat();
$('#homeBack').onclick = () => show('welcome');
$('#chatBack').onclick = () => { C.cur = null; show('home'); };
$('#modelChip').onclick = () => pickModel();
$('#engineChip').onclick = () => pickEngine();
window.pwaCodex.setEngine = (id, e) => setEngine(id ? C.list.find((x) => x.id === id) : null, e);
window.pwaCodex.engines = () => ENGINES.map((e) => ({ e, tag: ENGINE_TAG[e], status: engineStatus(e) }));
window.pwaCodex.sendMsg = (id, text) => { const c = C.list.find((x) => x.id === id); return c ? dispatch(c, text) : null; };
$('#effortChip').onclick = () => pickEffort();
$('#expand').onclick = () => { const c = C.cur; if (!c) return; c.collapsed = !c.collapsed; saveConvs(); renderChatState(); };
$('#gear').onclick = () => sheet('Settings', ['Profile picture', 'Run diagnostics', 'Share diagnostics', 'Sign out'], (i) => [pickPicture, toggleDiag, shareDiag, signOut][i]());
$('#homePic').onclick = () => pickPicture();
$('#picFile').addEventListener('change', async (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) { try { await setPicture(f); } catch (err) { S.diag.picError = String(err && err.message || err); sheet(S.diag.picError, ['OK'], () => {}); } } });
$('#diagShare').onclick = () => shareDiag();
window.pwaCodex.diagText = () => diagText(); window.pwaCodex.redact = (t) => redact(t);
window.pwaCodex.setPictureBytes = async (b64, n) => setPicture(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' }), n || A.cur);
window.pwaCodex.setPictureBlob = (blob, n) => setPicture(blob, n || A.cur);
window.pwaCodex.shareDiag = () => shareDiag(); window.pwaCodex.lastShare = () => S.lastShare;
// Diagnostics.redact (Diagnostics.java:26-29) plus JSON token fields, JWTs, Authorization headers, emails, account ids, code/state params
const SECRET_RE = /(?:"(?:access_token|refresh_token|id_token|api_key|OPENAI_API_KEY|token|secret|password|account_id|accountId|userId|user_id|email)"\s*:\s*"[^"]*")|(?:(?:token|secret|key|bearer|authorization|password|cookie|session)[ \t]*[=:][ \t]*\S+)|(?:bearer\s+[A-Za-z0-9._~+\/=-]{8,})|(?:ey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.?[A-Za-z0-9_-]*)|(?:s[k]-[A-Za-z0-9_-]{6,})|(?:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})|(?:\b(?:code|state|code_challenge|code_verifier)=[^&\s"']+)/gi;
function redact(t) { return String(t || '').replace(SECRET_RE, (m) => { const k = /^"([^"]+)"/.exec(m) || /^(code|state|code_challenge|code_verifier)=/i.exec(m); return k ? (k[0].startsWith('"') ? `"${k[1]}":"[redacted]"` : k[1] + '=[redacted]') : '[redacted]'; }); }
function diagText() {
  const d = { ...S.diag }; delete d.loginExit;   // login transcripts carry codes; the redacted tail is enough
  const st = STEPS.map(([k, n]) => `${n}: ${(S.steps[k] && S.steps[k].state) || '-'} ${(S.steps[k] && S.steps[k].text) || ''}`.trim()).join('\n');
  const conv = C.list.map((c) => `${c.state}${c.closed ? ' (closed)' : ''}${c.live ? ' live' : ''}${c.engine ? ' ' + c.engine : ''}`).join(', ');
  const t = ['PWA Codex diagnostics', new Date().toISOString(), 'build ' + BUILD + ' · ' + (S.codexVersion || '?'), navigator.userAgent,
    'standalone ' + STANDALONE + ' · COI ' + self.crossOriginIsolated + ' · screen ' + innerWidth + 'x' + innerHeight,
    'accounts ' + A.list.length + ' · current codex' + A.cur + ' · signed in ' + !!S.signedIn, '', '--- setup ---', st, '', '--- chats ---', conv || '(none)',
    '', '--- live ---', JSON.stringify({ ok: L.ok, transport: L.transport, error: L.error, tries: L.tries, counts: L.counts }), '', '--- diag ---', JSON.stringify(d, null, 1),
    '', '--- console (tail) ---', $('#console').textContent.slice(-6000)].join('\n');
  return redact(t);
}
async function shareDiag() {
  const text = diagText(); S.lastShare = text;
  try {
    if (navigator.share) { await navigator.share({ title: 'PWA Codex diagnostics', text }); return 'shared'; }
  } catch (e) { if (e && e.name === 'AbortError') return 'cancelled'; }
  try { await navigator.clipboard.writeText(text); $('#diagShare').textContent = 'Copied ✓'; setTimeout(() => { $('#diagShare').textContent = 'Share'; }, 2000); return 'copied'; }
  catch { const b = new Blob([text], { type: 'text/plain' }); const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(b), download: 'pwa-codex-diagnostics.txt' }); a.click(); return 'downloaded'; }
}
function toggleDiag() { $('#diagBox').hidden = !$('#diagBox').hidden; if (!$('#diagBox').hidden) $('#diagBox').scrollIntoView({ block: 'start' }); }
$('#diagLink').onclick = toggleDiag;
$('#termRun').onclick = async () => { const c = $('#termIn').value; if (!c) return; log('\n$ ' + c + '\n'); const r = await sh(c).catch((e) => ({ stdout: '', stderr: String(e) })); log(r.stdout + r.stderr); };
diag(); renderSetup(); show('welcome');
boot().catch((e) => { S.errors.push(String(e && e.stack || e)); S.stage = 'error'; renderSetup(); log('\n[error] ' + (e && e.message) + '\n'); });
