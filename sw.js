// Offline shell + cross-origin isolation (COOP/COEP added to same-origin responses, like coi-serviceworker).
// __BUILD__ is replaced by the commit SHA in CI, so every deploy gets a fresh cache.
// Channel: 'main' at /pwa-codex/, others (e.g. 'dev') at /pwa-codex/<channel>/ with their own SW scope and caches.
const CHANNEL = '__CHANNEL__';
const NS = CHANNEL === 'main' ? '' : '-' + CHANNEL;
const CACHE = 'pwacodex' + NS + '-__BUILD__';
const SHELL = ['./', 'index.html', 'app.js?v=__BUILD__', 'build.json?v=__BUILD__', 'manifest.webmanifest', 'icon.svg', 'icon-180.png',
  'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'logo.svg', 'vendor/xterm.js', 'vendor/xterm.css', 'vendor/addon-fit.js', 'vendor/fzstd.mjs', 'unkernel/web.mjs', 'unkernel/_chunks/core.mjs', 'unkernel/unkernel.wasm', 'alpine.erofs'];
// codex.zst (86 MB) and codex-code-mode-host.zst are cached after the first download, so a lost Linux disk never means a second download.
const KEEP = 'pwacodex-blobs' + NS;   // survives deploys; keyed by the build's codex sha in the URL query
const NO_CACHE = /^$/;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  // caches are per origin, shared by every channel: only this channel's old caches are dropped
  const chan = (k) => { const m = /^pwacodex-blobs-([a-z]+)$/.exec(k) || /^pwacodex-([a-z]+)-[0-9a-z]+$/.exec(k); return m ? m[1] : 'main'; };
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE && k !== KEEP && chan(k) === CHANNEL).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

function isolate(res) {
  if (!res || res.status === 0 || res.type === 'opaque') return res;
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Resource-Policy', 'cross-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

async function rangeFromCache(req, url) {
  const c = await caches.open(CACHE);
  let full = await c.match(url.pathname);
  if (!full) {
    const r = await fetch(url.pathname, { cache: 'no-store' });
    if (!r.ok) return fetch(req);
    await c.put(url.pathname, r.clone());
    full = r;
  }
  const blob = await full.blob();
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.get('range'));
  const s = +m[1], e = m[2] ? Math.min(+m[2], blob.size - 1) : blob.size - 1;
  return new Response(blob.slice(s, e + 1), { status: 206, headers: {
    'Content-Type': 'application/octet-stream', 'Content-Range': `bytes ${s}-${e}/${blob.size}`, 'Content-Length': String(e - s + 1), 'Accept-Ranges': 'bytes' } });
}

async function handle(req) {
  const url = new URL(req.url);
  if (req.mode === 'navigate') {
    try { const r = await fetch(req); const c = await caches.open(CACHE); c.put(req, r.clone()); return isolate(r); }
    catch { return isolate((await caches.match(req)) || (await caches.match('index.html'))); }
  }
  // big blobs (codex, code-mode host): blobs/<sha256>.zst?k=<kind> (older builds: codex.zst?sha=...). Kept across
  // deploys, one copy per kind: a new version replaces the old one.
  const kind = /\/blobs\/[0-9a-f]{64}\.zst$/.test(url.pathname) ? url.searchParams.get('k') : (/\/(codex|codex-code-mode-host)\.zst$/.exec(url.pathname) || [])[1];
  if (kind) {
    const kc = await caches.open(KEEP);
    const hit = await kc.match(req, { ignoreSearch: false });
    if (hit) return isolate(hit);
    const r = await fetch(req);
    const kindOf = (u) => { const x = new URL(u); return /\/blobs\//.test(x.pathname) ? x.searchParams.get('k') : ((/\/(codex|codex-code-mode-host)\.zst$/.exec(x.pathname) || [])[1] === 'codex' ? 'codex' : 'host'); };
    const want = kind === 'codex-code-mode-host' ? 'host' : kind;
    if (r.ok && r.status === 200) { const old = (await kc.keys()).filter((k) => kindOf(k.url) === want); await Promise.all(old.map((k) => kc.delete(k))); kc.put(req, r.clone()).catch(() => {}); }
    return isolate(r);
  }
  if (req.headers.has('range') && /\.erofs$/.test(url.pathname)) return isolate(await rangeFromCache(req, url));
  const hit = await caches.match(req);
  if (hit) return isolate(hit);
  const r = await fetch(req);
  if (r.ok && r.status === 200 && !req.headers.has('range')) { const c = await caches.open(CACHE); c.put(req, r.clone()); }
  return isolate(r);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  const u = new URL(req.url);
  if (u.origin !== location.origin) return;   // cross-origin: CORS as usual
  // the main SW's scope (/pwa-codex/) also covers /pwa-codex/dev/: leave those requests to the dev channel's own SW
  if (!NS && u.pathname.startsWith(new URL('dev/', self.registration.scope).pathname)) return;
  e.respondWith(handle(req));
});
