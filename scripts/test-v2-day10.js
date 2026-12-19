/* Day 10 acceptance: AI diff interpretation is supplemental, source-labelled, fail-safe and stale-request isolated. */
'use strict';
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error(m); };
function freePort() { return new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
async function waitFor(fn, ms, label) { const end = Date.now() + ms; let last; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(50); } throw new Error('timeout waiting for ' + label + (last ? ': ' + last.message : '')); }
function startFakeAi() {
  return new Promise((resolve, reject) => {
    const requests = [];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        let body = {}; try { body = JSON.parse(raw); } catch {}
        requests.push({ url: req.url, body });
        const users = (body.messages || []).filter((m) => m.role === 'user');
        const userText = (users[users.length - 1] || {}).content || '';
        const send = (content, delay) => setTimeout(() => {
          if (res.destroyed || res.writableEnded) return;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content } }] }));
        }, delay || 0);
        if (userText.includes('D10_FAIL')) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'D10_FAKE_UPSTREAM_BOOM' } }));
          return;
        }
        if (userText.includes('D10_BAD_JSON')) { send('这不是合法的 JSON'); return; }
        if (userText.includes('D10_SLOW')) {
          send(JSON.stringify({ summary: 'D10_STALE_SENTINEL 迟到的旧解读', intent: '不应显示在新比较上', changes: ['D10_STALE_SENTINEL'] }), 800);
          return;
        }
        send(JSON.stringify({
          summary: '把累加写法改为显式赋值，并新增累加结果打印。',
          intent: '可能是为了让改动更直观，或观察中间结果；仅凭差异不能确认真实动机。',
          changes: ['将 s += n 改为 s = s + n。', '新增 print("done", s) 输出当前累加值。'],
        }));
      });
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, requests, port: server.address().port }));
  });
}
class Cdp {
  constructor(url) { this.ws = new WebSocket(url); this.id = 1; this.pending = new Map(); }
  open() { return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('CDP connect timeout')), 10000); this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }); this.ws.addEventListener('error', reject); this.ws.addEventListener('message', (event) => { let m; try { m = JSON.parse(event.data); } catch { return; } if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message || 'CDP error')) : p.resolve(m.result); } }); }); }
  send(method, params) { const id = this.id++; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params: params || {} })); }); }
  async evaluate(expression) { const res = await Promise.race([this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }), new Promise((_, reject) => setTimeout(() => reject(new Error('CDP evaluate timeout')), 25000))]); if (res.exceptionDetails) throw new Error('page error: ' + res.exceptionDetails.text + ' ' + ((res.exceptionDetails.exception || {}).description || '')); return res.result ? res.result.value : undefined; }
  close() { try { this.ws.close(); } catch {} }
}
async function launch() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d10-'));
  const port = await freePort();
  const env = { ...process.env, CODELENS_DISABLE_AI: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const state = { child: null, cdp: null, userData, errors: [], consoleErrors: [] };
  state.child = spawn(electron, [root, `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`], { cwd: root, env, stdio: ['ignore', 'ignore', 'ignore'] });
  const targets = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page'), 20000, 'page target');
  state.cdp = new Cdp(targets[0].webSocketDebuggerUrl); await state.cdp.open();
  state.cdp.ws.addEventListener('message', (event) => { let m; try { m = JSON.parse(event.data); } catch { return; } if (m.method === 'Runtime.exceptionThrown') state.errors.push((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text); if (m.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(m.params.type)) state.consoleErrors.push(m.params.args.map((a) => a.value !== undefined ? String(a.value) : a.description).join(' ')); });
  await state.cdp.send('Runtime.enable');
  await waitFor(() => state.cdp.evaluate('!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready && window.CodeLensDiff && window.CodeLensHost)'), 20000, 'app ready');
  return state;
}
async function cleanup(state) { if (!state) return; state.cdp.close(); try { spawnSync('taskkill', ['/PID', String(state.child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} await sleep(150); for (let i = 0; i < 5; i++) { try { fs.rmSync(state.userData, { recursive: true, force: true }); break; } catch { await sleep(150); } } }
async function setSource(cdp, text) { await cdp.evaluate(`(() => { const i = document.getElementById('codeInput'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(160); }
async function setAfter(cdp, text) { await cdp.evaluate(`(() => { const i = document.getElementById('diffAfterInput'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`); }
const click = (cdp, id) => cdp.evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
const LOCAL = `(() => ({ status: document.getElementById('diffStatus').dataset.state, add: document.getElementById('diffAddCount').textContent, del: document.getElementById('diffDelCount').textContent, mod: document.getElementById('diffModCount').textContent, hunks: document.querySelectorAll('#diffOutput .diff-hunk').length, rows: Array.from(document.querySelectorAll('#diffOutput .diff-line')).map((r) => r.dataset.kind + ':' + r.querySelector('.diff-line-text').textContent) }))()`;
const AI = `(() => ({ state: document.getElementById('diffAiStatus').dataset.state, message: document.getElementById('diffAiStatus').textContent, resultHidden: document.getElementById('diffAiResult').hidden, buttonDisabled: document.getElementById('btnDiffAiExplain').disabled, buttonText: document.getElementById('btnDiffAiExplain').textContent, stopHidden: document.getElementById('btnDiffAiStop').hidden, source: document.getElementById('diffAiSource').textContent, summary: document.getElementById('diffAiSummary').textContent, intent: document.getElementById('diffAiIntent').textContent, changes: Array.from(document.querySelectorAll('#diffAiChanges li')).map((li) => li.textContent) }))()`;
const local = (cdp) => cdp.evaluate(LOCAL);
const ai = (cdp) => cdp.evaluate(AI);
async function waitAi(cdp, want, label) { return waitFor(async () => { const s = await ai(cdp); return s.state === want ? s : false; }, 4000, label || ('AI state ' + want)); }
(async () => {
  let state;
  let fake;
  try {
    fake = await startFakeAi();
    state = await launch();
    const { cdp } = state;
    const oldCode = 'def total(nums):\n    s = 0\n    for n in nums:\n        s += n\n    return s\n';
    const newCode = 'def total(nums):\n    s = 0\n    for n in nums:\n        s = s + n\n    print("done", s)\n    return s\n';
    await setSource(cdp, oldCode);
    await cdp.evaluate(`document.querySelector('#rightTabs [data-tab="diff"]').click()`);
    await waitFor(() => cdp.evaluate(`document.getElementById('tab-diff').classList.contains('active')`), 2000, 'diff active');
    await setAfter(cdp, newCode);
    await click(cdp, 'btnDiffRun');
    let localBefore = await local(cdp);
    assert(localBefore.status === 'changed' && localBefore.add === '1' && localBefore.mod === '1' && localBefore.hunks === 1, 'local diff prerequisite not ready');
    let a = await ai(cdp);
    assert(!a.resultHidden === false && a.buttonDisabled === false && a.state === 'idle', 'AI button should become available after changed local diff');

    await click(cdp, 'btnDiffAiExplain');
    a = await waitAi(cdp, 'unavailable', 'no-key state');
    assert(/尚未配置 AI/.test(a.message) && /本地差异保持完整可用/.test(a.message) && a.resultHidden && a.stopHidden === true, 'no-key AI must explain without sending');
    assert(fake.requests.length === 0, 'no-key must not call fake service');
    assert(JSON.stringify(await local(cdp)) === JSON.stringify(localBefore), 'no-key must not alter local diff');

    const configured = await cdp.evaluate(`(async () => { const res = await window.api.saveConfig({ apiBase: 'http://127.0.0.1:${fake.port}/v1', model: 'local-fake', apiKey: 'sk-d10-test-only', d10: true }); window.__codelens.state.config = res.config; return { hasKey: res.config.hasKey, model: res.config.model }; })()`);
    assert(configured.hasKey && configured.model === 'local-fake', 'fake AI config not active');
    await click(cdp, 'btnDiffAiExplain');
    a = await waitAi(cdp, 'done', 'normal AI answer');
    assert(a.source.includes('AI 生成') && a.source.includes('可能不准确'), 'AI answer must carry generated/non-authoritative source label');
    assert(a.summary === '把累加写法改为显式赋值，并新增累加结果打印。' && a.intent.includes('仅凭差异不能确认真实动机') && a.changes.length === 2, 'AI fields not rendered from structured response: ' + JSON.stringify(a));
    assert(a.message.includes('本地统计与逐块差异仍是确定事实') && !a.resultHidden && !a.buttonDisabled && a.stopHidden, 'AI done state controls wrong');
    assert(fake.requests.length === 1, 'normal AI should make exactly one request');
    const req = fake.requests[0];
    assert(/\/v1\/chat\/completions$/.test(req.url) && req.body.model === 'local-fake' && req.body.stream === false && req.body.response_format && req.body.response_format.type === 'json_object', 'AI request transport/JSON mode wrong');
    assert(req.body.messages.length === 2 && req.body.messages[0].role === 'system' && req.body.messages[1].role === 'user', 'AI prompt roles wrong');
    const userPrompt = req.body.messages[1].content;
    assert(userPrompt.includes('"addedLines":1') && userPrompt.includes('"modifiedPairs":1') && userPrompt.includes('+         s = s + n') && userPrompt.includes('print(\\"done\\", s)'), 'AI prompt should include real local stats and changed excerpt: ' + userPrompt.slice(0, 800));
    assert(req.body.messages[0].content.includes('只读数据') && req.body.messages[0].content.includes('不确定'), 'AI system prompt should separate facts from guesses/treat code as data');
    assert(JSON.stringify(await local(cdp)) === JSON.stringify(localBefore), 'AI success must not alter local stats/hunks');
    if (process.env.CODELENS_D10_SCREENSHOT) {
      await cdp.evaluate(`document.querySelector('.tab-body').scrollTop = 290`);
      await sleep(250);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const file = path.join(root, process.env.CODELENS_D10_SCREENSHOT); fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64')); console.log('[evidence] screenshot: ' + file);
    }

    const failCode = newCode.replace('print("done", s)', 'print("FAIL", s)  # D10_FAIL');
    await setAfter(cdp, failCode); await click(cdp, 'btnDiffRun');
    localBefore = await local(cdp);
    assert(localBefore.status === 'changed', 'failure scenario local diff not ready');
    await click(cdp, 'btnDiffAiExplain');
    a = await waitAi(cdp, 'error', 'upstream failure');
    assert(a.message.includes('AI 解读失败') && a.message.includes('本地差异完整保留') && /D10_FAKE_UPSTREAM_BOOM|500|请求失败/.test(a.message), 'failure message missing: ' + a.message);
    assert(a.resultHidden && a.changes.length === 0 && !a.buttonDisabled && a.stopHidden, 'failure should hide AI result, allow retry, keep local');
    assert(JSON.stringify(await local(cdp)) === JSON.stringify(localBefore), 'AI upstream failure must preserve local diff');
    assert(fake.requests.length === 2 && fake.requests[1].body.messages[1].content.includes('D10_FAIL'), 'failure request marker not sent');

    const badCode = newCode.replace('print("done", s)', 'print("BAD", s)  # D10_BAD_JSON');
    await setAfter(cdp, badCode); await click(cdp, 'btnDiffRun');
    localBefore = await local(cdp);
    await click(cdp, 'btnDiffAiExplain');
    a = await waitAi(cdp, 'error', 'malformed response');
    assert(a.message.includes('返回格式无法解析') && a.message.includes('本地差异完整保留') && a.resultHidden, 'malformed JSON should fail gently: ' + a.message);
    assert(JSON.stringify(await local(cdp)) === JSON.stringify(localBefore), 'malformed AI response must preserve local diff');

    const slowCode = newCode.replace('print("done", s)', 'print("slow", s)  # D10_SLOW');
    await setAfter(cdp, slowCode); await click(cdp, 'btnDiffRun');
    const slowLocal = await local(cdp);
    await click(cdp, 'btnDiffAiExplain');
    a = await waitAi(cdp, 'loading', 'slow AI loading');
    assert(!a.stopHidden && a.buttonDisabled && a.resultHidden, 'slow AI loading controls wrong');
    const newerCode = newCode + '# newer comparison\n';
    await setAfter(cdp, newerCode); await click(cdp, 'btnDiffRun');
    const newerLocal = await local(cdp);
    assert(JSON.stringify(newerLocal) !== JSON.stringify(slowLocal) && newerLocal.status === 'changed', 'new comparison did not replace local diff');
    a = await ai(cdp);
    assert(a.state === 'idle' && a.resultHidden && a.buttonDisabled === false && /本地差异已就绪/.test(a.message), 'new comparison should clear old AI state but allow new request: ' + JSON.stringify(a));
    await sleep(950);
    a = await ai(cdp);
    assert(a.state === 'idle' && a.resultHidden && !a.message.includes('STALE') && !a.summary.includes('STALE'), 'late old AI result leaked into new comparison: ' + JSON.stringify(a));
    await click(cdp, 'btnDiffAiExplain');
    a = await waitAi(cdp, 'done', 'fresh AI after stale');
    assert(!a.summary.includes('STALE') && a.summary.includes('显式赋值') && JSON.stringify(await local(cdp)) === JSON.stringify(newerLocal), 'new AI result or local diff wrong after stale request');

    await setAfter(cdp, slowCode); await click(cdp, 'btnDiffRun');
    const stopLocal = await local(cdp);
    await click(cdp, 'btnDiffAiExplain');
    await waitAi(cdp, 'loading', 'AI loading before stop');
    await click(cdp, 'btnDiffAiStop');
    a = await waitAi(cdp, 'stopped', 'AI stopped state');
    assert(a.message.includes('已停止') && a.message.includes('本地差异完整保留') && a.resultHidden && !a.buttonDisabled, 'stop state wrong');
    await sleep(900);
    a = await ai(cdp);
    assert(a.state === 'stopped' && a.resultHidden && !a.summary.includes('STALE') && JSON.stringify(await local(cdp)) === JSON.stringify(stopLocal), 'stopped AI must stay hidden and local preserved');

    assert(state.errors.length === 0, 'page exceptions: ' + state.errors.join('\n'));
    assert(state.consoleErrors.length === 0, 'console errors: ' + state.consoleErrors.join('\n'));
    console.log('[pass] Day 10 AI diff interpretation: supplemental source-labelled summary/intent/changes from fake structured service, request contains real local facts, no-key makes no call, upstream/malformed failure preserves local diff, new comparison and stop discard late AI results');
  } catch (err) { console.error('[FAIL] ' + err.stack); process.exitCode = 1; }
  finally { await cleanup(state); if (fake) { try { fake.server.close(); } catch {} } }
})();
