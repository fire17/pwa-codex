// Mock OpenAI Responses API (SSE) for CI: real Codex turns produce real streamed events, no credentials.
// The guest reaches it through the local Wisp relay at this runner's LAN address (wisp allow_private_ips).
// Behaviour by the last user text: "command" -> a shell tool call (then a message), "think" -> reasoning
// summary deltas + message, "fail" -> HTTP 400, anything else -> a message in 3 deltas.
import http from 'node:http';
import os from 'node:os';

export const DELTAS = ['Hel', 'lo from ', 'the mock'];
const sse = (evs) => evs.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
const msg = (rid, text, deltas) => [
  { type: 'response.output_item.added', item: { type: 'message', role: 'assistant', id: 'msg_' + rid, content: [{ type: 'output_text', text: '' }] } },
  ...deltas.map((d) => ({ type: 'response.output_text.delta', item_id: 'msg_' + rid, output_index: 0, content_index: 0, delta: d })),
  { type: 'response.output_item.done', item: { type: 'message', role: 'assistant', id: 'msg_' + rid, content: [{ type: 'output_text', text }] } }];
const done = (rid) => ({ type: 'response.completed', response: { id: rid, usage: { input_tokens: 10, input_tokens_details: null, output_tokens: 5, output_tokens_details: null, total_tokens: 15 } } });

function lastUserText(body) {
  const inp = Array.isArray(body.input) ? body.input : [];
  for (let i = inp.length - 1; i >= 0; i--) {
    const it = inp[i];
    if (it && it.role === 'user') return (it.content || []).map((c) => c.text || '').join(' ');
  }
  return '';
}
function toolCall(body, cmd) {
  const names = (body.tools || []).map((t) => t.name || (t.type === 'local_shell' ? 'local_shell' : t.type));
  if (names.includes('exec_command')) return { name: 'exec_command', arguments: JSON.stringify({ cmd }) };
  if (names.includes('shell_command')) return { name: 'shell_command', arguments: JSON.stringify({ command: cmd }) };
  return { name: 'shell', arguments: JSON.stringify({ command: ['sh', '-c', cmd] }) };
}

export function startMock(port = 18765) {
  const log = [];
  let n = 0;
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      n++; const rid = 'resp_' + n;
      if (req.method !== 'POST') { log.push(req.method + ' ' + req.url); res.writeHead(404); return res.end(); }
      let body = {}; try { body = JSON.parse(raw); } catch {}
      const inp = Array.isArray(body.input) ? body.input : [];
      let lu = -1; inp.forEach((it, i) => { if (it && it.role === 'user') lu = i; });
      const text = lastUserText(body), hasOut = inp.slice(lu + 1).some((it) => it && /function_call_output|custom_tool_call_output/.test(it.type || ''));
      const tools = (body.tools || []).map((t) => t.name || t.type);
      log.push(`POST ${req.url} user=${JSON.stringify(text.slice(0, 40))} toolOutput=${hasOut} tools=${tools.slice(0, 12).join(',')}`);
      // code mode: the model calls the JS `exec` tool (custom tool), whose code runs a shell command through
      // tools.exec_command inside codex-code-mode-host; the next request carries the output, echoed back as the reply.
      if (/code mode/.test(text)) {
        const outItem = inp.slice(lu + 1).find((it) => it && /custom_tool_call_output|function_call_output/.test(it.type || ''));
        let evs2 = [{ type: 'response.created', response: { id: rid } }];
        if (!outItem) {
          const offered = (body.tools || []).some((t) => t.name === 'exec');
          log.push('code mode: exec tool offered=' + offered);
          evs2.push({ type: 'response.output_item.done', item: { type: 'custom_tool_call', id: 'ct_' + rid, call_id: 'cm_' + rid, name: 'exec',
            input: 'text((await tools.exec_command({ cmd: "pwd" })).output);' } });
        } else {
          const o = outItem.output; const txt = typeof o === 'string' ? o : JSON.stringify(o);
          log.push('code mode output: ' + txt.slice(0, 300));
          evs2.push(...msg(rid, 'code mode said: ' + txt.slice(0, 400), ['code mode said: ' + txt.slice(0, 400)]));
        }
        evs2.push(done(rid));
        const out2 = sse(evs2);
        res.writeHead(200, { 'content-type': 'text/event-stream', 'content-length': Buffer.byteLength(out2) });
        return res.end(out2);
      }
      if (/fail/.test(text) && !hasOut) { res.writeHead(400, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'mock: bad request on purpose', type: 'invalid_request_error' } })); }
      let evs = [{ type: 'response.created', response: { id: rid } }];
      if (/edit/.test(text) && !hasOut) {   // apply_patch: a file change (custom tool when offered as one)
        const patch = '*** Begin Patch\n*** Add File: live-test.txt\n+written by the mock\n*** End Patch\n';
        const ap = (body.tools || []).find((t) => t.name === 'apply_patch');
        if (ap && ap.type === 'custom') evs.push({ type: 'response.output_item.done', item: { type: 'custom_tool_call', id: 'ct_' + rid, call_id: 'call_' + rid, name: 'apply_patch', input: patch } });
        else if (ap) evs.push({ type: 'response.output_item.done', item: { type: 'function_call', id: 'fc_' + rid, call_id: 'call_' + rid, name: 'apply_patch', arguments: JSON.stringify({ input: patch }) } });
        else {   // no apply_patch tool: codex intercepts `apply_patch` run through the shell tool and applies it as a patch
          const names = (body.tools || []).map((t) => t.name || t.type);
          const here = "apply_patch <<'EOF'\n" + patch + 'EOF\n';
          const args = names.includes('exec_command') ? { cmd: here } : names.includes('shell_command') ? { command: here } : { command: ['apply_patch', patch] };
          const name = names.includes('exec_command') ? 'exec_command' : names.includes('shell_command') ? 'shell_command' : 'shell';
          evs.push({ type: 'response.output_item.done', item: { type: 'function_call', id: 'fc_' + rid, call_id: 'call_' + rid, name, arguments: JSON.stringify(args) } });
        }
      } else if (/command/.test(text) && !hasOut) {
        const t = toolCall(body, 'echo hi-from-tool-$((6*7))');
        evs.push({ type: 'response.output_item.done', item: { type: 'function_call', id: 'fc_' + rid, call_id: 'call_' + rid, name: t.name, arguments: t.arguments } });
      } else if (/think/.test(text) && !hasOut) {
        evs.push({ type: 'response.output_item.added', item: { type: 'reasoning', id: 'rs_' + rid, summary: [] } });
        for (const d of ['Thinking ', 'about it']) evs.push({ type: 'response.reasoning_summary_text.delta', item_id: 'rs_' + rid, summary_index: 0, delta: d });
        evs.push({ type: 'response.output_item.done', item: { type: 'reasoning', id: 'rs_' + rid, summary: [{ type: 'summary_text', text: 'Thinking about it' }] } });
        evs.push(...msg(rid, 'Thought it through', ['Thought ', 'it through']));
      } else if (hasOut) evs.push(...msg(rid, 'The tool ran', ['The tool ', 'ran']));
      else evs.push(...msg(rid, DELTAS.join(''), DELTAS));
      evs.push(done(rid));
      const out = sse(evs);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'content-length': Buffer.byteLength(out) });
      res.end(out);
    });
  });
  srv.listen(port, '0.0.0.0');
  const ip = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal);
  return { srv, log, host: ip ? ip.address : '127.0.0.1', port, url: `http://${ip ? ip.address : '127.0.0.1'}:${port}/v1` };
}

// config.toml for a scratch CODEX_HOME that talks to this mock (dummy key; never a real login)
export function mockConfig(url, extra = []) {
  return [
    'model = "mock-model"', 'model_provider = "mock"', 'approval_policy = "never"', 'sandbox_mode = "danger-full-access"', '',
    '[model_providers.mock]', 'name = "mock"', `base_url = "${url}"`, 'env_key = "OPENAI_API_KEY"', 'wire_api = "responses"',
    'request_max_retries = 0', 'stream_max_retries = 0', '', ...extra].join('\n');
}
