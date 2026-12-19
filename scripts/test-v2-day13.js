/* Day 13 acceptance: completed explanations auto-save locally; partial, failed and cancelled generations do not; records survive a real restart and restore code, language, level and full explanation. */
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
async function waitFor(fn, ms, label) { const end = Date.now() + ms; let last; while (Date.now() < end) { try { const value = await fn(); if (value) return value; } catch (err) { last = err; } await sleep(50); } throw new Error('timeout waiting for ' + label + (last ? ': ' + last.message : '')); }
class Cdp {
  constructor(url) { this.ws = new WebSocket(url); this.id = 1; this.pending = new Map(); }
  open() { return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('CDP connect timeout')), 10000); this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }); this.ws.addEventListener('error', reject); this.ws.addEventListener('message', (event) => { let m; try { m = JSON.parse(event.data); } catch (_) { return; } if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message || 'CDP error')) : p.resolve(m.result); } }); }); }
  send(method, params) { const id = this.id++; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params: params || {} })); }); }
  async evaluate(expression) { const res = await Promise.race([this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }), new Promise((_, reject) => setTimeout(() => reject(new Error('CDP evaluate timeout')), 25000))]); if (res.exceptionDetails) throw new Error('page error: ' + res.exceptionDetails.text + ' ' + ((res.exceptionDetails.exception || {}).description || '')); return res.result ? res.result.value : undefined; }
  close() { try { this.ws.close(); } catch (_) { /* closed */ } }
}
function stopProcess(state) {
  if (!state || !state.child) return;
  state.cdp && state.cdp.close();
  try { spawnSync('taskkill', ['/PID', String(state.child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) { /* best effort */ }
}
async function launch(userData) {
  const port = await freePort();
  const env = { ...process.env, CODELENS_DISABLE_AI: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const state = { child: null, cdp: null, userData, errors: [], consoleErrors: [], ownUserData: false };
  state.child = spawn(electron, [root, `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`], { cwd: root, env, stdio: ['ignore', 'ignore', 'ignore'] });
  const targets = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page'), 20000, 'page target');
  state.cdp = new Cdp(targets[0].webSocketDebuggerUrl);
  await state.cdp.open();
  state.cdp.ws.addEventListener('message', (event) => {
    let m; try { m = JSON.parse(event.data); } catch (_) { return; }
    if (m.method === 'Runtime.exceptionThrown') state.errors.push((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(m.params.type)) state.consoleErrors.push(m.params.args.map((a) => a.value !== undefined ? String(a.value) : a.description).join(' '));
  });
  await state.cdp.send('Runtime.enable');
  await state.cdp.send('Page.enable');
  await waitFor(async () => state.cdp.evaluate(`!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready && window.CodeLensLibrary)`), 20000, 'application ready');
  return state;
}
async function closeState(state) { if (!state) return; stopProcess(state); await sleep(350); }
function startFakeAi() {
  return new Promise((resolve, reject) => {
    const requests = [];
    const control = { mode: 'normal', first: 'AI完整讲解第一段：先看输入。', second: 'AI完整讲解第二段：再看返回值。' };
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        let body = {}; try { body = JSON.parse(raw); } catch (_) { /* empty */ }
        requests.push({ url: req.url, body, mode: control.mode, stream: body.stream === true, receivedAt: Date.now() });
        res.on('error', () => {});
        const mode = control.mode;
        if (mode === 'error') {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'D13_FAKE_UPSTREAM_FAILURE' } }));
          return;
        }
        if (body.stream !== true) {
          // AI structure enrichment is an ordinary JSON completion, not a trace or explain stream. Keep it valid so the real explain request is isolated.
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ summary: 'D13 fake structure enrichment', concepts: [], modules: [] }) } }] }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
        const chunk = (text) => { if (!res.destroyed && !res.writableEnded) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`); };
        chunk(control.first);
        if (mode === 'cancel') { setTimeout(() => { if (!res.destroyed) { res.write('data: [DONE]\n\n'); res.end(); } }, 1800); return; }
        setTimeout(() => { chunk(control.second); if (!res.destroyed) { res.write('data: [DONE]\n\n'); res.end(); } }, 900);
      });
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, requests, control, port: server.address().port }));
  });
}
const click = (cdp, id) => cdp.evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
async function setSource(cdp, text) {
  await cdp.evaluate(`(() => { const i = document.getElementById('codeInput'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(180);
}
const snapshot = (cdp) => cdp.evaluate(`(() => {
  const s = window.__codelens.state;
  const lib = window.CodeLensLibrary ? window.CodeLensLibrary.getHistories() : [];
  const activePage = document.querySelector('.tab-page.active');
  return { code: s.code, lang: s.lang, level: s.level, activeTab: s.activeTab, status: s.explain.status, content: s.explain.content, ai: s.explain.ai, target: s.explain.target,
    histories: lib.map((h) => ({ id: h.id, code: h.code, lang: h.lang, level: h.level, target: h.target, ai: h.explanation.ai, content: h.explanation.content, title: h.title })),
    countText: document.getElementById('historyCount').textContent, cards: document.querySelectorAll('#historyList .history-card').length,
    activePage: activePage ? activePage.id : '', statusText: document.getElementById('libraryStatus').textContent, inputValue: document.getElementById('codeInput').value,
    langValue: document.getElementById('langSelect').value, levelActive: (document.querySelector('#levelPicker button.active') || {}).dataset ? document.querySelector('#levelPicker button.active').dataset.level : '',
    emptyHidden: document.getElementById('historyEmpty').hidden, listHidden: document.getElementById('historyList').hidden };
})()`);
async function stableHistory(cdp, minMs) {
  let previous = -1, stableSince = Date.now();
  while (Date.now() - stableSince < minMs) {
    const s = await snapshot(cdp);
    if (s.status !== 'streaming' && s.histories.length === previous) await sleep(80);
    else { previous = s.histories.length; stableSince = Date.now(); }
  }
  return snapshot(cdp);
}
(async () => {
  const fake = await startFakeAi();
  let first = null, second = null;
  let userData = '';
  try {
    userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d13-'));
    first = await launch(userData);
    first.userData = userData;
    let cdp = first.cdp;
    let s = await stableHistory(cdp, 500);
    // Pick a non-default audience first; the app may schedule a local regeneration of its startup sample.
    await cdp.evaluate(`document.querySelector('#levelPicker button[data-level="newbie"]').click()`);
    await sleep(900);
    s = await stableHistory(cdp, 500);

    const LOCAL_CODE = 'def add(a, b):\n    total = a + b\n    return total\n';
    await setSource(cdp, LOCAL_CODE);
    await cdp.evaluate(`(() => { const select = document.getElementById('langSelect'); select.value = 'python'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await sleep(350);
    s = await stableHistory(cdp, 400);
    const beforeLocal = s.histories.length;
    await click(cdp, 'btnAnalyze');
    s = await waitFor(async () => { const x = await snapshot(cdp); return x.status !== 'streaming' && x.content.includes('add') && x.histories.length >= beforeLocal + 1 ? x : null; }, 7000, 'local explanation auto-save');
    const localRecords = s.histories.filter((h) => h.code === LOCAL_CODE);
    assert(localRecords.length === 1, 'one completed local explanation should produce exactly one history record, got ' + localRecords.length);
    const local = localRecords[0];
    assert(local.lang === 'python' && local.level === 'newbie' && local.ai === false && local.content === s.content, 'local history must preserve code, language, level and complete explanation: ' + JSON.stringify({ lang: local.lang, level: local.level, ai: local.ai, len: local.content.length, stateLen: s.content.length }));
    assert(s.cards === s.histories.length && s.countText === s.histories.length + ' 条', 'history count and cards do not match persisted list');
    console.log('[ok] local completion auto-saved once with full text, python and newbie');

    // Switch to AI; changing the audience may queue one local regeneration of the previous fixture, so let it settle.
    await cdp.evaluate(`document.querySelector('#levelPicker button[data-level="expert"]').click()`);
    await sleep(950);
    s = await stableHistory(cdp, 500);
    const configured = await cdp.evaluate(`(async () => { const res = await window.api.saveConfig({ apiBase: 'http://127.0.0.1:${fake.port}/v1', model: 'local-fake', d3: true, apiKey: 'sk-d13-test-only' }); window.__codelens.state.config = res.config; return res.config; })()`);
    assert(configured && configured.hasKey, 'fake AI config did not become active');
    const AI_CODE = 'function plus(a, b) {\n  const result = a + b;\n  return result;\n}\n';
    await setSource(cdp, AI_CODE);
    await cdp.evaluate(`(() => { const select = document.getElementById('langSelect'); select.value = 'javascript'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await sleep(350);
    s = await stableHistory(cdp, 400);
    const beforeAi = s.histories.length;
    fake.control.mode = 'normal';
    const reqBefore = fake.requests.length;
    await click(cdp, 'btnAnalyze');
    s = await waitFor(async () => { const x = await snapshot(cdp); return x.code === AI_CODE && x.status === 'streaming' && x.content.includes(fake.control.first) ? x : null; }, 5000, 'AI explain streaming partial');
    const streamingRequests = fake.requests.slice(reqBefore).filter((r) => r.stream);
    assert(streamingRequests.length === 1, 'expected one real streaming explanation request after the separate structure-enrichment JSON call, got ' + streamingRequests.length);
    assert(s.histories.length === beforeAi, 'partial streaming text must not create or update history before completion');
    assert(!s.histories.some((h) => h.code === AI_CODE), 'no AI record should exist while the answer is still partial');
    s = await waitFor(async () => { const x = await snapshot(cdp); return x.status === 'idle' && x.ai === true && x.content.includes(fake.control.second) && x.histories.length === beforeAi + 1 ? x : null; }, 7000, 'AI completion auto-save');
    const aiRecords = s.histories.filter((h) => h.code === AI_CODE);
    assert(aiRecords.length === 1, 'completed AI explanation should produce exactly one record');
    const aiRecord = aiRecords[0];
    assert(aiRecord.ai === true && aiRecord.lang === 'javascript' && aiRecord.level === 'expert' && aiRecord.content === s.content && aiRecord.content.includes(fake.control.first) && aiRecord.content.includes(fake.control.second), 'AI history must store the complete final answer and source settings, not the partial prefix');
    console.log('[ok] AI completion auto-saved full answer; partial stream did not write history');

    const beforeFailures = s.histories.length;
    // Upstream error: no completion and no new history.
    await setSource(cdp, 'def broken_for_d13():\n    return 1 / 0\n');
    fake.control.mode = 'error';
    await click(cdp, 'btnAnalyze');
    await sleep(1100);
    s = await snapshot(cdp);
    assert(s.histories.length === beforeFailures, 'failed AI explanation must not create a history record');
    assert(!s.histories.some((h) => h.code.includes('broken_for_d13')), 'failed generation leaked a record');
    // Cancellation: wait for a real partial stream, then abort exactly as leaving/replacing the document would.
    await sleep(650);
    await setSource(cdp, 'def cancelled_for_d13():\n    return 42\n');
    fake.control.mode = 'cancel';
    await click(cdp, 'btnAnalyze');
    s = await waitFor(async () => { const x = await snapshot(cdp); return x.code.includes('cancelled_for_d13') && x.status === 'streaming' && x.content.includes(fake.control.first) ? x : null; }, 5000, 'cancellable streaming partial');
    await cdp.evaluate(`(() => { const cur = window.__codelens.state.explain; if (cur.requestId) window.CodeLensHost.AI.abort(cur.requestId); })()`);
    await sleep(1200);
    s = await snapshot(cdp);
    assert(s.histories.length === beforeFailures, 'cancelled AI explanation must not create a history record');
    assert(!s.histories.some((h) => h.code.includes('cancelled_for_d13')), 'cancelled partial answer leaked a record');
    console.log('[ok] failed and cancelled generations created no records');

    // Acceptance helpers for the real library UI before restart.
    await click(cdp, 'libraryTab');
    await sleep(250);
    s = await snapshot(cdp);
    assert(s.activePage === 'tab-library' && s.cards === s.histories.length && s.countText === s.histories.length + ' 条', 'library tab should render one card per stored record');
    assert(s.emptyHidden === (s.histories.length > 0) && s.listHidden === (s.histories.length === 0), 'empty state/list visibility does not follow record count');

    // Close the app normally (terminate the whole Electron tree), then start a fresh process on the SAME profile.
    await closeState(first);
    fake.server.close();
    second = await launch(userData);
    second.userData = userData;
    cdp = second.cdp;
    const apiList = await waitFor(async () => { const r = await cdp.evaluate('window.api.libraryHistoryList()'); return r && r.ok && r.histories.some((h) => h.id === local.id) && r.histories.some((h) => h.id === aiRecord.id) ? r : null; }, 7000, 'histories persisted after restart');
    assert(apiList.histories.find((h) => h.id === local.id).explanation.content.length > 0, 'local explanation missing after restart');
    const savedAi = apiList.histories.find((h) => h.id === aiRecord.id);
    assert(savedAi.code === AI_CODE && savedAi.lang === 'javascript' && savedAi.level === 'expert' && savedAi.explanation.ai === true && savedAi.explanation.content === aiRecord.content, 'AI record changed across restart');
    s = await waitFor(async () => { const x = await snapshot(cdp); return x.histories.some((h) => h.id === local.id) && x.histories.some((h) => h.id === aiRecord.id) && x.cards >= 2 ? x : null; }, 7000, 'library cards after restart');
    assert(s.countText === s.histories.length + ' 条' && s.cards === s.histories.length, 'rendered list after restart differs from stored records');

    // Loading is entirely local: put a different text in the editor, select the AI record, and restore it.
    await setSource(cdp, '# unsaved scratch text that must be replaced');
    await click(cdp, 'libraryTab');
    await sleep(200);
    const requestsBeforeLoad = fake.requests.length;
    await cdp.evaluate(`document.querySelector('#historyList button[data-id=${JSON.stringify(aiRecord.id)}]').click()`);
    s = await waitFor(async () => { const x = await snapshot(cdp); return x.code === AI_CODE && x.content === aiRecord.content && x.activeTab === 'explain' ? x : null; }, 5000, 'load AI record back into editor and explanation');
    assert(s.lang === 'javascript' && s.langValue === 'javascript' && s.level === 'expert' && s.levelActive === 'expert', 'loading did not restore saved language and audience');
    assert(s.ai === true && s.inputValue === AI_CODE && s.activeTab === 'explain' && s.activePage === 'tab-explain', 'loaded AI explanation should be visible with its saved source');
    assert(fake.requests.length === requestsBeforeLoad, 'loading a saved record must not call AI or need the network');
    // Then load the older local record; its source/audience must differ from the currently loaded AI record.
    await click(cdp, 'libraryTab');
    await sleep(180);
    await cdp.evaluate(`document.querySelector('#historyList button[data-id=${JSON.stringify(local.id)}]').click()`);
    s = await waitFor(async () => { const x = await snapshot(cdp); return x.code === LOCAL_CODE && x.content === local.content && x.activeTab === 'explain' ? x : null; }, 5000, 'load local record back into editor and explanation');
    assert(s.lang === 'python' && s.level === 'newbie' && s.ai === false && s.inputValue === LOCAL_CODE, 'loading older local record did not restore python/newbie/local source');
    assert(fake.requests.length === requestsBeforeLoad, 'local record load must not call AI');
    console.log('[ok] real restart persisted both records; loading restored code, language, level and full explanation offline');

    if (process.env.CODELENS_D13_SCREENSHOT) {
      await click(cdp, 'libraryTab');
      await sleep(450);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const file = path.join(root, process.env.CODELENS_D13_SCREENSHOT);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + file);
    }
    assert(first.errors.length === 0 && second.errors.length === 0, 'page exceptions: ' + [...first.errors, ...second.errors].join('\n'));
    assert(first.consoleErrors.length === 0 && second.consoleErrors.length === 0, 'console errors: ' + [...first.consoleErrors, ...second.consoleErrors].join('\n'));
    console.log('[pass] Day 13 local explain history: completed local + AI explanations auto-save full text with source metadata; partial stream, upstream failure and cancellation never write a record; real restart keeps records; loading restores exact code, language, level, target and full explanation without calling AI');
  } catch (error) {
    console.error('[FAIL] ' + error.stack);
    if (first && first.errors.length) console.error('first page errors: ' + first.errors.join('\n'));
    if (second && second.errors.length) console.error('second page errors: ' + second.errors.join('\n'));
    process.exitCode = 1;
  } finally {
    await closeState(first);
    await closeState(second);
    try { fake.server.close(); } catch (_) { /* closed */ }
    if (userData) { for (let i = 0; i < 5; i++) { try { fs.rmSync(userData, { recursive: true, force: true }); break; } catch (_) { await sleep(150); } } }
  }
})();
