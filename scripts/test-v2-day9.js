/* Day 9 acceptance: local line diff, read-only before side, paste/import, empty/error/invalidation states. */
'use strict';
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error(m); };
function freePort() { return new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
async function waitFor(fn, ms, label) { const end = Date.now() + ms; let last; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(60); } throw new Error('timeout waiting for ' + label + (last ? ': ' + last.message : '')); }
class Cdp {
  constructor(url) { this.ws = new WebSocket(url); this.id = 1; this.pending = new Map(); }
  open() { return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('CDP connect timeout')), 10000); this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }); this.ws.addEventListener('error', reject); this.ws.addEventListener('message', (event) => { let m; try { m = JSON.parse(event.data); } catch { return; } if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message || 'CDP error')) : p.resolve(m.result); } }); }); }
  send(method, params) { const id = this.id++; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params: params || {} })); }); }
  async evaluate(expression) { const res = await Promise.race([this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }), new Promise((_, reject) => setTimeout(() => reject(new Error('CDP evaluate timeout')), 25000))]); if (res.exceptionDetails) throw new Error('page error: ' + res.exceptionDetails.text + ' ' + ((res.exceptionDetails.exception || {}).description || '')); return res.result ? res.result.value : undefined; }
  close() { try { this.ws.close(); } catch {} }
}
async function launch() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d9-'));
  const port = await freePort();
  const env = { ...process.env, CODELENS_DISABLE_AI: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const state = { child: null, cdp: null, userData, errors: [], consoleErrors: [] };
  state.child = spawn(electron, [root, `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`], { cwd: root, env, stdio: ['ignore', 'ignore', 'ignore'] });
  const targets = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page'), 20000, 'page target');
  state.cdp = new Cdp(targets[0].webSocketDebuggerUrl); await state.cdp.open();
  state.cdp.ws.addEventListener('message', (event) => { let m; try { m = JSON.parse(event.data); } catch { return; } if (m.method === 'Runtime.exceptionThrown') state.errors.push((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text); if (m.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(m.params.type)) state.consoleErrors.push(m.params.args.map((a) => a.value !== undefined ? String(a.value) : a.description).join(' ')); });
  await state.cdp.send('Runtime.enable');
  await waitFor(() => state.cdp.evaluate('!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready && window.CodeLensDiff)'), 20000, 'app ready');
  return state;
}
async function cleanup(state) { if (!state) return; state.cdp.close(); try { spawnSync('taskkill', ['/PID', String(state.child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} await sleep(150); for (let i = 0; i < 5; i++) { try { fs.rmSync(state.userData, { recursive: true, force: true }); break; } catch { await sleep(150); } } }
async function setSource(cdp, text) { await cdp.evaluate(`(() => { const i = document.getElementById('codeInput'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(220); }
async function setAfter(cdp, text) { await cdp.evaluate(`(() => { const i = document.getElementById('diffAfterInput'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`); }
const click = (cdp, id) => cdp.evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
const SNAP = `(() => ({
  state: document.getElementById('diffStatus').dataset.state,
  message: document.getElementById('diffStatus').textContent,
  summaryHidden: document.getElementById('diffSummary').hidden,
  add: document.getElementById('diffAddCount').textContent,
  del: document.getElementById('diffDelCount').textContent,
  mod: document.getElementById('diffModCount').textContent,
  summaryNote: document.getElementById('diffSummaryNote').textContent,
  hunks: document.querySelectorAll('#diffOutput .diff-hunk').length,
  rows: Array.from(document.querySelectorAll('#diffOutput .diff-line')).map((r) => ({ kind: r.dataset.kind, mark: r.querySelector('.diff-line-mark').textContent, text: r.querySelector('.diff-line-text').textContent, no: Array.from(r.querySelectorAll('.diff-line-no')).map((n) => n.textContent) })),
  after: document.getElementById('diffAfterInput').value,
  code: document.getElementById('codeInput').value,
}))()`;
const snap = (cdp) => cdp.evaluate(SNAP);
async function importFile(cdp, name, text, type) {
  await cdp.evaluate(`(() => { const dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, { type: ${JSON.stringify(type || '')} })); const input = document.getElementById('diffFileInput'); input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
}
(async () => {
  let state;
  try {
    state = await launch();
    const { cdp } = state;
    let s = await cdp.evaluate(SNAP);
    assert(s.state === 'idle' && s.summaryHidden && s.hunks === 0, 'initial diff view should be empty and idle');
    const pure = await cdp.evaluate(`(() => {
      const d = window.CodeLensDiff.computeDiff;
      return {
        same: d('a\\nb\\nc', 'a\\nb\\nc'),
        mixed: d('a\\nb\\nc\\nd\\ne', 'a\\nB\\nc\\ne\\nf'),
        insertOnly: d('a\\nb', 'a\\nx\\nb'),
        deleteOnly: d('a\\nx\\nb', 'a\\nb'),
        cap: (() => { try { d(Array(2001).fill('a').join('\\n'), 'a'); return 'no error'; } catch (e) { return e.code; } })(),
      };
    })()`);
    assert(pure.same.changed === false && pure.same.hunks.length === 0, 'equal text must have no hunks');
    assert(pure.mixed.changed && pure.mixed.additions === 1 && pure.mixed.deletions === 1 && pure.mixed.modifications === 1, 'mixed diff stats should be add 1 / delete 1 / modify 1: ' + JSON.stringify(pure.mixed));
    assert(pure.mixed.hunks.length === 1 && pure.mixed.hunks[0].some((x) => x.type === 'delete' && x.paired) && pure.mixed.hunks[0].some((x) => x.type === 'insert'), 'modified pair should stay in one structured hunk');
    assert(pure.insertOnly.additions === 1 && pure.insertOnly.deletions === 0 && pure.insertOnly.modifications === 0, 'insert-only stats');
    assert(pure.deleteOnly.additions === 0 && pure.deleteOnly.deletions === 1 && pure.deleteOnly.modifications === 0, 'delete-only stats');
    assert(pure.cap === 'TOO_MANY_LINES', 'line limit should surface explicit error');

    await setSource(cdp, 'a\nb\nc\nd\ne\n');
    await cdp.evaluate(`document.querySelector('#rightTabs [data-tab="diff"]').click()`);
    await waitFor(() => cdp.evaluate(`document.getElementById('tab-diff').classList.contains('active')`), 2000, 'diff tab active');
    await click(cdp, 'btnDiffRun');
    s = await snap(cdp);
    assert(s.state === 'empty' && /请先粘贴/.test(s.message) && s.summaryHidden, 'empty after text should be rejected gently');
    await setAfter(cdp, 'a\nb\nc\nd\ne\n');
    await click(cdp, 'btnDiffRun');
    s = await snap(cdp);
    assert(s.state === 'same' && s.summaryHidden === false && s.hunks === 0 && s.add === '0' && s.del === '0' && s.mod === '0', 'identical text should explicitly report no differences');
    const original = s.code;
    await setAfter(cdp, 'a\nB\nc\ne\nf\n');
    await click(cdp, 'btnDiffRun');
    s = await snap(cdp);
    assert(s.state === 'changed' && s.summaryHidden === false && s.hunks >= 1, 'changed text should render diff');
    assert(s.add === '1' && s.del === '1' && s.mod === '1' && /新增 1 行、删除 1 行、修改 1 处/.test(s.message), 'UI diff stats should match pure result: ' + JSON.stringify(s));
    assert(s.rows.some((r) => r.kind === 'del' && r.mark === '-' && r.text === 'b') && s.rows.some((r) => r.kind === 'add' && r.mark === '+' && r.text === 'B') && s.rows.some((r) => r.kind === 'ctx' && r.mark === ' ' && r.text === 'c'), 'structured rows should include delete, add and context');
    assert(s.code === original, 'comparison must not write to the original editor');

    await importFile(cdp, 'changed.py', 'a\nB\nc\ne\nf\n', 'text/x-python');
    await waitFor(async () => (await snap(cdp)).state === 'changed', 2000, 'valid imported file auto compares');
    s = await snap(cdp);
    assert(s.add === '1' && s.del === '1' && s.mod === '1' && s.after.includes('B'), 'valid text file should populate after text and compare');

    await importFile(cdp, 'not-text.png', 'not an image', 'image/png');
    await waitFor(async () => (await snap(cdp)).state === 'error', 2000, 'binary import rejected');
    s = await snap(cdp);
    assert(/导入失败/.test(s.message) && s.summaryHidden && s.after.includes('B'), 'unsupported file must report error without clobbering valid after text');

    await importFile(cdp, 'empty.py', '', 'text/x-python');
    await waitFor(async () => (await snap(cdp)).state === 'empty', 2000, 'empty file state');
    s = await snap(cdp);
    assert(/为空/.test(s.message) && s.summaryHidden && s.after === '', 'empty imported file should show empty state');

    await setAfter(cdp, 'a\nB\nc\ne\nf\n');
    await click(cdp, 'btnDiffRun');
    await waitFor(async () => (await snap(cdp)).state === 'changed', 2000, 'diff before stale test');
    await setSource(cdp, 'changed original\nline two');
    await waitFor(async () => (await snap(cdp)).state === 'idle', 2000, 'source edit invalidates old diff');
    s = await snap(cdp);
    assert(/重新比较/.test(s.message) && s.summaryHidden && s.hunks === 0 && s.after.includes('B'), 'editing original must invalidate old result but keep after input');

    const oldCode = 'def total(nums):\n    s = 0\n    for n in nums:\n        s += n\n    return s\n';
    const newCode = 'def total(nums):\n    s = 0\n    for n in nums:\n        s = s + n\n    print("done", s)\n    return s\n';
    await setSource(cdp, oldCode);
    await setAfter(cdp, newCode);
    await click(cdp, 'btnDiffRun');
    s = await snap(cdp);
    assert(s.state === 'changed' && s.add === '1' && s.del === '0' && s.mod === '1' && s.hunks === 1, 'screenshot diff should be ready');
    if (process.env.CODELENS_D9_SCREENSHOT) {
      await cdp.evaluate(`document.querySelector('.tab-body').scrollTop = 0`);
      await sleep(250);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const file = path.join(root, process.env.CODELENS_D9_SCREENSHOT); fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64')); console.log('[evidence] screenshot: ' + file);
    }
    assert(state.errors.length === 0, 'page exceptions: ' + state.errors.join('\n'));
    assert(state.consoleErrors.length === 0, 'console errors: ' + state.consoleErrors.join('\n'));
    console.log('[pass] Day 9 local code diff: LCS stats add/delete/modify, structured context hunks, equal/empty states, paste + valid/invalid/empty file import, 2000-line limit, original editor read-only, stale-result invalidation; no AI/network/key required');
  } catch (err) { console.error('[FAIL] ' + err.stack); process.exitCode = 1; }
  finally { await cleanup(state); }
})();
