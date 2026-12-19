/* Day 28 acceptance: real service token usage, honest unknown values, user prices, session reset and price persistence. */
'use strict';
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
function freePort() { return new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
async function waitFor(fn, ms, label) { const end = Date.now() + ms; let last; while (Date.now() < end) { try { const value = await fn(); if (value) return value; } catch (err) { last = err; } await sleep(60); } throw new Error('timeout waiting for ' + label + (last ? ': ' + last.message : '')); }
class Cdp {
  constructor(url) { this.ws = new WebSocket(url); this.id = 1; this.pending = new Map(); }
  open() { return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('CDP connect timeout')), 10000); this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }); this.ws.addEventListener('error', reject); this.ws.addEventListener('message', (event) => { let m; try { m = JSON.parse(event.data); } catch (_) { return; } if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message || 'CDP error')) : p.resolve(m.result); } }); }); }
  send(method, params) { const id = this.id++; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params: params || {} })); }); }
  async evaluate(expression) { const res = await Promise.race([this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }), new Promise((_, reject) => setTimeout(() => reject(new Error('CDP evaluate timeout')), 25000))]); if (res.exceptionDetails) throw new Error('page error: ' + res.exceptionDetails.text + ' ' + ((res.exceptionDetails.exception || {}).description || '')); return res.result ? res.result.value : undefined; }
  close() { try { this.ws.close(); } catch (_) { /* closed */ } }
}
async function launch(userData) {
  const port = await freePort();
  const env = { ...process.env }; delete env.CODELENS_DISABLE_AI; delete env.ELECTRON_RUN_AS_NODE;
  const state = { child: null, cdp: null, errors: [], consoleErrors: [] };
  state.child = spawn(electron, [root, `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`], { cwd: root, env, stdio: ['ignore', 'ignore', 'ignore'] });
  const targets = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page'), 20000, 'page target');
  state.cdp = new Cdp(targets[0].webSocketDebuggerUrl); await state.cdp.open();
  state.cdp.ws.addEventListener('message', (event) => { let m; try { m = JSON.parse(event.data); } catch (_) { return; } if (m.method === 'Runtime.exceptionThrown') state.errors.push((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text); if (m.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(m.params.type)) state.consoleErrors.push(m.params.args.map((a) => a.value !== undefined ? String(a.value) : a.description).join(' ')); });
  await state.cdp.send('Runtime.enable'); await state.cdp.send('Page.enable');
  await waitFor(async () => state.cdp.evaluate(`!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready && window.CodeLensHost)`), 20000, 'application ready');
  return state;
}
async function closeState(state) {
  if (!state) return;
  try { if (state.cdp) await Promise.race([state.cdp.send('Browser.close'), sleep(800)]); } catch (_) { /* closing */ }
  state.cdp && state.cdp.close();
  for (let i = 0; i < 30 && state.child && state.child.exitCode === null; i++) await sleep(100);
  if (state.child && state.child.exitCode === null) spawnSync('taskkill', ['/PID', String(state.child.pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(300);
}
function startFakeAi() {
  return new Promise((resolve, reject) => {
    const requests = [];
    const server = http.createServer((req, res) => {
      let raw = ''; req.on('data', (chunk) => { raw += chunk; }); req.on('end', () => {
        let body = {}; try { body = JSON.parse(raw); } catch (_) { /* empty */ }
        requests.push({ url: req.url, body, stream: body.stream === true });
        res.on('error', () => {});
        if (body.stream !== true) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ summary: '假结构摘要', concepts: [], modules: [] }) } }], usage: { prompt_tokens: 77, completion_tokens: 11, total_tokens: 88 } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
        const send = (text) => { if (!res.destroyed && !res.writableEnded) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`); };
        send('## 代码整体功能\n'); send('假服务已完成本次讲解。');
        setTimeout(() => {
          send('\n\n## 执行流程\n1. 第 1 行：返回两个数的和。');
          // First real stream reports usage in a final chunk; the second omits it on purpose.
          if (requests.filter((r) => r.stream).length === 1 && !res.destroyed) res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 } })}\n\n`);
          if (!res.destroyed) { res.write('data: [DONE]\n\n'); res.end(); }
        }, 120);
      });
    });
    server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve({ server, requests, port: server.address().port }));
  });
}
const click = (cdp, id) => cdp.evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
const snap = (cdp) => cdp.evaluate(`(()=>{const s=window.__codelens.state;return {usage:JSON.parse(JSON.stringify(s.sessionUsage)),pricing:s.config.pricing,hasKey:s.config.hasKey,status:s.explain.status,content:s.explain.content,ai:s.explain.ai,modalHidden:settingsModal.hidden,summary:usageSummary.textContent,detail:usageDetail.textContent,priceIn:priceInput.value,priceOut:priceOutput.value};})()`);
async function open(cdp) { await click(cdp, 'btnSettings'); return waitFor(async () => { const x = await snap(cdp); return !x.modalHidden ? x : null; }, 2500, 'settings open'); }
async function setPrices(cdp, input, output) {
  await open(cdp);
  await cdp.evaluate(`(()=>{priceInput.value=${JSON.stringify(input)};priceOutput.value=${JSON.stringify(output)};})()`);
  await click(cdp, 'btnSettingsSave');
  await waitFor(async () => (await snap(cdp)).modalHidden, 3000, 'prices saved'); await sleep(120);
}
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-d28-'));
const userData = path.join(temp, 'profile'); fs.mkdirSync(userData, { recursive: true });
let fake, first, second, cdp;
(async () => {
  try {
    fake = await startFakeAi(); first = await launch(userData); cdp = first.cdp;
    const local = await cdp.evaluate(`window.api.saveConfig({clearKey:true})`);
    assert(local.ok && !local.config.hasKey, 'fixture must start with local mode');
    await cdp.evaluate(`window.CodeLensHost.state.config=${JSON.stringify(local.config)};window.CodeLensHost.renderExplainMeta()`);
    const CODE = 'def add(a, b):\n    return a + b\n';
    await cdp.evaluate(`(()=>{codeInput.value=${JSON.stringify(CODE)};codeInput.dispatchEvent(new Event('input',{bubbles:true}));const sel=document.getElementById('langSelect');sel.value='python';sel.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await sleep(220); await click(cdp, 'btnAnalyze');
    let s = await waitFor(async () => { const x = await snap(cdp); return x.status === 'idle' && x.content && !x.hasKey ? x : null; }, 6000, 'local explanation');
    assert(s.usage.requests.length === 0 && s.usage.unknown === 0 && fake.requests.length === 0, 'local analysis must not count AI usage or call a service');
    s = await open(cdp); assert(s.summary.includes('尚无已完成') && s.priceIn === '' && s.priceOut === '', 'fresh local session must show empty usage and unset prices');
    await click(cdp, 'btnSettingsCancel');

    const configured = await cdp.evaluate(`window.api.saveConfig({apiBase:'http://127.0.0.1:${fake.port}/v1',model:'local-fake',apiKey:'sk-d28-test-only'})`);
    assert(configured.ok && configured.config.hasKey, 'fake AI configuration failed');
    await cdp.evaluate(`window.CodeLensHost.state.config=${JSON.stringify(configured.config)};window.CodeLensHost.renderExplainMeta()`);
    await click(cdp, 'btnRegenExplain');
    s = await waitFor(async () => { const x = await snap(cdp); return x.status === 'idle' && x.ai && x.content.includes('假服务已完成本次讲解') && x.usage.requests.length === 1 ? x : null; }, 7000, 'reported usage recorded');
    const streamReq = fake.requests.find((r) => r.stream);
    assert(streamReq && streamReq.body.stream_options && streamReq.body.stream_options.include_usage === true, 'stream request must ask the compatible service for usage via include_usage');
    assert(s.usage.requests[0].inputTokens === 1000 && s.usage.requests[0].outputTokens === 200 && s.usage.unknown === 0, 'must record exact prompt/completion tokens reported by the service');
    s = await open(cdp);
    assert(s.summary.includes('输入 1000 tokens') && s.summary.includes('输出 200 tokens') && s.summary.includes('已核对 1 次'), 'session summary must match service-reported tokens: ' + s.summary);
    assert(s.detail.includes('尚未设置') && !s.detail.includes('¥0.'), 'missing prices must remain unknown, never zero cost');
    console.log('[ok] local mode not counted; real stream usage exact; unset prices honestly unknown');

    await cdp.evaluate(`(()=>{priceInput.value='2';priceOutput.value='8';})()`); await click(cdp, 'btnSettingsSave');
    await waitFor(async () => (await snap(cdp)).modalHidden, 3000, 'first prices saved');
    s = await open(cdp);
    assert(s.pricing.inputPerMillion === 2 && s.pricing.outputPerMillion === 8, 'prices must be stored as numbers');
    assert(s.usage.requests.length === 1 && s.usage.requests[0].inputTokens === 1000, 'saving prices must not reset or fabricate usage');
    assert(s.detail.includes('¥0.003600'), 'cost at 2/8 CNY per million must be 0.003600 CNY: ' + s.detail);
    if (process.env.CODELENS_D28_SCREENSHOT) {
      await cdp.evaluate(`(()=>{document.getElementById('usageBox').scrollIntoView({block:'center'});})()`); await sleep(350);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(root, process.env.CODELENS_D28_SCREENSHOT), Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + process.env.CODELENS_D28_SCREENSHOT);
    }
    await click(cdp, 'btnSettingsCancel');
    await setPrices(cdp, '4', '16'); s = await open(cdp);
    assert(s.usage.requests.length === 1 && s.detail.includes('¥0.007200'), 'changing prices must recompute existing usage at new rates: ' + s.detail);
    console.log('[ok] user prices recalculate session cost correctly at two rate sets');
    // Invalid price keeps persisted settings unchanged and leaves modal open.
    await cdp.evaluate(`(()=>{priceInput.value='-1';})()`); await click(cdp, 'btnSettingsSave'); await sleep(180);
    s = await snap(cdp);
    assert(!s.modalHidden && s.pricing.inputPerMillion === 4 && s.pricing.outputPerMillion === 16, 'negative price must be rejected without changing saved pricing');
    await cdp.evaluate(`(()=>{priceInput.value='4';})()`); await click(cdp, 'btnSettingsCancel');

    await click(cdp, 'btnRegenExplain');
    s = await waitFor(async () => { const x = await snap(cdp); return x.status === 'idle' && x.ai && x.content.includes('假服务已完成本次讲解') && x.usage.unknown === 1 ? x : null; }, 7000, 'missing usage recorded honestly');
    assert(s.usage.requests.length === 1 && s.usage.unknown === 1, 'a successful response with no usage must add an unknown request, not zero tokens');
    s = await open(cdp);
    assert(s.summary.includes('输入 1000 tokens') && s.summary.includes('输出 200 tokens') && s.summary.includes('用量未知 1 次'), 'summary must separate known tokens from unknown requests: ' + s.summary);
    assert(s.detail.includes('无法给出完整参考费用') && !s.detail.includes('¥0.00'), 'incomplete usage must not show a complete cost figure: ' + s.detail);
    console.log('[ok] a service response without usage is unknown, not zero; no misleading complete cost');
    await click(cdp, 'btnUsageReset'); s = await snap(cdp);
    assert(s.usage.requests.length === 0 && s.usage.unknown === 0 && s.summary.includes('尚无已完成'), 'session reset button must clear known and unknown counters alike');
    await click(cdp, 'btnSettingsCancel');

    await closeState(first); first = null;
    second = await launch(userData); cdp = second.cdp;
    s = await waitFor(async () => { const x = await snap(cdp); return !x.modalHidden || true; }, 3000, 'after restart');
    s = await open(cdp);
    assert(s.priceIn === '4' && s.priceOut === '16' && s.pricing.inputPerMillion === 4 && s.pricing.outputPerMillion === 16, 'saved prices must survive real restart');
    assert(s.usage.requests.length === 0 && s.usage.unknown === 0 && s.summary.includes('尚无已完成'), 'usage must be session-only and reset for a new application session');
    console.log('[ok] prices persist across restart; usage resets for the new session');
    if ((first && first.errors.length) || second.errors.length) throw new Error('renderer errors: ' + JSON.stringify([...(first ? first.errors : []), ...second.errors]));
    console.log('[pass] Day 28 usage and cost: exact service token accounting; missing usage unknown not zero; user-set prices recalc; invalid price rejected; manual reset and new session agree; prices persist offline');
  } catch (err) {
    console.error('[FAIL]', err && err.stack || err); if (first && first.consoleErrors.length) console.error('first console errors', first.consoleErrors); if (second && second.consoleErrors.length) console.error('second console errors', second.consoleErrors); process.exitCode = 1;
  } finally { await closeState(first); await closeState(second); try { fake && fake.server.close(); } catch (_) { /* noop */ } try { fs.rmSync(temp, { recursive: true, force: true }); } catch (_) { /* noop */ } }
})();
