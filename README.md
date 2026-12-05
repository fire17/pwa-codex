# PWA Codex

The official [OpenAI Codex CLI](https://github.com/openai/codex) (0.174.0, `codex-aarch64-unknown-linux-musl`,
unmodified) running inside real Linux in the browser, as an installable PWA for iPhone, Android and desktop.

- **Linux:** [unkernel](https://github.com/pithings/unkernel) (Linux 7.3 compiled to WebAssembly, Alpine 3.24 aarch64).
  Needs WebAssembly JSPI: Safari / iOS 27+, Chrome or Edge 137+, Firefox 153+. Older browsers get a clear message.
- **Internet:** a Wisp relay (the same "baton" relay as pwa-linux; `?relay=wss://…` overrides it for testing).
- **Codex:** streamed once from this site, decompressed in the page, checked by SHA-256 and installed into a persistent
  Linux disk (OPFS, else IndexedDB). Later launches start from that disk with no download.
- **Sign in:** "Sign in with ChatGPT" runs `codex login` in Linux. When ChatGPT sends you to `http://127.0.0.1:1455/…`,
  paste that address into the page and it is forwarded to codex's own login server inside Linux. "Use a code instead"
  runs `codex login --device-auth`. No API keys are ever asked for or stored by the page.
- **Background:** a near-silent looping `<audio>` (started on your first tap) helps keep the tab alive.

CI builds the site, smoke-tests it in headless WebKit and Chromium (boot, `codex --version`, a dummy-key
`codex exec` that must reach OpenAI and get `401`, and the login callback path), and deploys to GitHub Pages only
when both are green.

Licences: this repo MIT; unkernel MIT AND GPL-2.0-only (see `unkernel/LICENSE.txt`, `unkernel/THIRD-PARTY.md` on the
site); Codex CLI Apache-2.0; fzstd MIT. Not affiliated with OpenAI.
