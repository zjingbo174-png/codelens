/* Day 8 acceptance: preview local Python tests first, run them explicitly, truthfully show case outcomes and real line coverage. */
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

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
async function waitFor(fn, ms, label) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(80);
  }
  throw new Error('timeout waiting for ' + label + (last ? ': ' + last.message : ''));
}
class Cdp {
  constructor(url) { this.ws = new WebSocket(url); this.id = 1; this.pending = new Map(); this.done = false; }
  open() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP connect timeout')), 10000);
      this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
      this.ws.addEventListener('error', reject);
      this.ws.addEventListener('message', (event) => {
        let m; try { m = JSON.parse(event.data); } catch { return; }
        if (m.id && this.pending.has(m.id)) {
          const p = this.pending.get(m.id); this.pending.delete(m.id);
          m.error ? p.reject(new Error(m.error.message || 'CDP error')) : p.resolve(m.result);
        }
      });
      this.ws.addEventListener('close', () => { this.done = true; for (const p of this.pending.values()) p.reject(new Error('CDP closed')); this.pending.clear(); });
    });
  }
  send(method, params) {
    const id = this.id++;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params: params || {} })); });
  }
  async evaluate(expression) {
    const res = await Promise.race([
      this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('CDP evaluate timeout')), 25000)),
    ]);
    if (res.exceptionDetails) throw new Error('page error: ' + res.exceptionDetails.text + ' ' + ((res.exceptionDetails.exception || {}).description || ''));
    return res.result ? res.result.value : undefined;
  }
  close() { try { this.ws.close(); } catch {} }
}
async function launch() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d8-'));
  const port = await freePort();
  const env = { ...process.env, CODELENS_DISABLE_AI: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const state = { child: null, cdp: null, userData, errors: [], consoleErrors: [], log: '' };
  state.child = spawn(electron, [root, `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  state.child.stdout.on('data', (d) => { state.log += String(d); });
  state.child.stderr.on('data', (d) => { state.log += String(d); });
  const targets = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page'), 20000, 'page target');
  state.cdp = new Cdp(targets[0].webSocketDebuggerUrl); await state.cdp.open();
  state.cdp.ws.addEventListener('message', (event) => {
    let m; try { m = JSON.parse(event.data); } catch { return; }
    if (m.method === 'Runtime.exceptionThrown') state.errors.push((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(m.params.type)) state.consoleErrors.push(m.params.args.map((a) => a.value !== undefined ? String(a.value) : a.description).join(' '));
  });
  await state.cdp.send('Runtime.enable');
  await waitFor(() => state.cdp.evaluate('!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready)'), 20000, 'app ready');
  return state;
}
async function cleanup(state) {
  if (!state) return;
  state.cdp.close();
  try { spawnSync('taskkill', ['/PID', String(state.child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  await sleep(200);
  for (let i = 0; i < 5; i++) { try { fs.rmSync(state.userData, { recursive: true, force: true }); break; } catch { await sleep(200); } }
}

const BUBBLE = [
  '# 冒泡排序：每一轮把当前最大的元素“冒”到末尾',
  'def bubble_sort(nums):',
  '    n = len(nums)',
  '    for i in range(n - 1):',
  '        swapped = False',
  '        for j in range(0, n - 1 - i):',
  '            if nums[j] > nums[j + 1]:',
  '                nums[j], nums[j + 1] = nums[j + 1], nums[j]',
  '                swapped = True',
  '        if not swapped:',
  '            break',
  '    return nums',
  '',
  '',
  'if __name__ == "__main__":',
  '    data = [5, 2, 9, 1, 3]',
  '    print(bubble_sort(data))',
  '',
].join('\n');

const SNAP = `(() => {
  const q = (id) => document.getElementById(id);
  const rows = Array.from(q('testPreview').querySelectorAll('.test-case-row')).map((row) => ({
    status: row.dataset.status || '', title: row.querySelector('.test-case-title strong').textContent,
    badge: row.querySelector('.test-case-status').textContent, expression: row.querySelector('.test-case-expr').textContent,
    detail: row.querySelector('.test-case-detail').textContent,
  }));
  const s = window.__codelens.state;
  return {
    state: q('testRunState').dataset.state, statusText: q('testStateText').textContent,
    previewMeta: q('testPreviewMeta').textContent, previewRows: rows,
    previewEmpty: (q('testPreview').querySelector('.test-preview-empty') || {}).textContent || '',
    buttonDisabled: q('btnRunTests').disabled, buttonText: q('testBtnText').textContent,
    langPill: q('testLanguagePill').textContent, runtimePill: q('testRuntimePill').textContent,
    metaHidden: q('testMeta').hidden, metaText: q('testMeta').textContent,
    messageHidden: q('testMessage').hidden, messageText: q('testMessage').textContent, messageKind: q('testMessage').dataset.kind || '',
    summaryHidden: q('testSummary').hidden, summaryText: q('testSummary').textContent,
    coverageHidden: q('testCoverageCard').hidden, coverageMeta: q('testCoverageMeta').textContent,
    uncovered: Array.from(q('testUncovered').querySelectorAll('.test-uncovered-line')).map((b) => ({ line: Number(b.dataset.line), text: b.textContent })),
    coverageNote: q('testUncovered').textContent, casesRaw: q('testCases').value, code: q('codeInput').value,
    lang: s.lang, activeTab: s.activeTab, explain: s.explain ? (s.explain.content || '') : '',
    hitLine: (q('codeLines').querySelector('.test-coverage-hit') || { dataset: {} }).dataset.line || '',
    runStatus: q('runState').dataset.state, runText: q('runStateText').textContent, runStdout: q('runStdout').textContent,
    runStderr: q('runStderr').textContent, runResultsHidden: q('runResults').hidden,
    runMessageHidden: q('runMessage').hidden, runMessageText: q('runMessage').textContent, runMeta: q('runMeta').textContent,
    debugTitle: q('dbgTitle').textContent, debugOutput: q('dbgOutput').textContent,
  };
})()`;

async function setSource(cdp, code, language) {
  await cdp.evaluate(`(() => {
    const e = document.getElementById('codeInput'); e.value = ${JSON.stringify(code)}; e.dispatchEvent(new Event('input', { bubbles: true }));
    const l = document.getElementById('langSelect'); l.value = ${JSON.stringify(language || 'auto')}; l.dispatchEvent(new Event('change', { bubbles: true }));
    window.__codelens.setTab('tests');
  })()`);
  await sleep(60);
}
async function setCases(cdp, casesOrRaw) {
  const raw = typeof casesOrRaw === 'string' ? casesOrRaw : JSON.stringify(casesOrRaw);
  await cdp.evaluate(`(() => { const e = document.getElementById('testCases'); e.value = ${JSON.stringify(raw)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(50);
}
async function snap(cdp) { return cdp.evaluate(SNAP); }
async function runByUi(cdp) {
  await cdp.evaluate(`document.getElementById('btnRunTests').click()`);
  await waitFor(async () => { const s = await snap(cdp); return s.state !== 'running' && s.state !== 'idle'; }, 18000, 'test run terminal state');
  return snap(cdp);
}
const SIMPLE_CASES = [
  { name: '中间抛错', expression: '1 / 0', expected: 1 },
  { name: '抛错后仍继续', expression: 'value', expected: 7 },
  { name: '下一条也执行', expression: 'value + 1', expected: 8 },
];

async function main() {
  let state = null; let stage = 'boot';
  try {
    state = await launch(); const cdp = state.cdp;
    stage = 'bridge-and-validation';
    const bridge = await cdp.evaluate(`({ fn: typeof window.api.runLocalTests, desc: Object.getOwnPropertyDescriptor(window.api, 'runLocalTests') ? 'own' : 'none' })`);
    assert(bridge.fn === 'function', 'local test bridge missing: ' + JSON.stringify(bridge));
    const bad = await cdp.evaluate(`Promise.all([
      window.api.runLocalTests({ language: 'javascript', code: 'console.log(1)', tests: [{ name: 'x', expression: '1', expected: 1 }] }),
      window.api.runLocalTests({ language: 'python', code: '   ', tests: [{ name: 'x', expression: '1', expected: 1 }] }),
      window.api.runLocalTests({ language: 'python', code: 'x = 1', tests: [] }),
      window.api.runLocalTests({ language: 'python', code: 'x = 1', tests: [{ name: 'missing expected', expression: 'x' }] }),
      window.api.runLocalTests({ language: 'python', code: 'x = 1', tests: [{ name: 'bad type', expression: 5, expected: 1 }] }),
      window.api.runLocalTests({ language: 'python', code: 'x = 1', tests: Array.from({ length: 51 }, (_, i) => ({ name: 't' + i, expression: 'x', expected: 1 })) })
    ]).then(rs => rs.map(r => ({ ok: r.ok, code: r.code, results: r.results, message: r.message })))`);
    assert(JSON.stringify(bad.map((r) => r.code)) === JSON.stringify(['UNSUPPORTED_LANGUAGE', 'EMPTY_CODE', 'INVALID_TESTS', 'INVALID_TESTS', 'INVALID_TESTS', 'INVALID_TESTS']), 'bridge validation codes wrong: ' + JSON.stringify(bad));
    assert(bad.every((r) => r.ok === false && r.results === undefined), 'rejected local test request leaked results');

    stage = 'real-run-baseline-for-isolation';
    await setSource(cdp, BUBBLE, 'auto');
    await cdp.evaluate(`window.__codelens.setTab('run'); document.getElementById('btnRunCode').click()`);
    const runEnd = await waitFor(async () => { const s = await snap(cdp); return (s.runStatus === 'success' || s.runStatus === 'error' || s.runStatus === 'timeout') ? s : null; }, 15000, 'baseline real run');
    assert(runEnd.runStdout.trim() === '[1, 2, 3, 5, 9]' && runEnd.runResultsHidden === false, 'baseline real run wrong: ' + JSON.stringify({ status: runEnd.runStatus, stdout: runEnd.runStdout, msg: runEnd.runMessageText }));
    await cdp.evaluate(`window.__codelens.setTab('tests')`); await sleep(100);
    const baseline = await snap(cdp);
    assert(baseline.previewRows.length === 5 && baseline.previewRows.every((r) => r.status === 'pending'), 'test preview should start with 5 pending rows: ' + JSON.stringify(baseline.previewRows));
    assert(baseline.summaryHidden && baseline.coverageHidden && baseline.state === 'idle' && !baseline.buttonDisabled, 'preview unexpectedly ran or button state wrong: ' + JSON.stringify({ state: baseline.state, summaryHidden: baseline.summaryHidden, disabled: baseline.buttonDisabled }));
    assert(/Python/.test(baseline.runtimePill), 'Python runtime identity missing: ' + baseline.runtimePill);
    const explainBefore = baseline.explain;

    stage = 'explicit-run-pass-fail-error-and-coverage';
    let s = await runByUi(cdp);
    assert(s.previewRows.length === 5, 'run lost preview rows');
    assert(JSON.stringify(s.previewRows.map((r) => r.status)) === JSON.stringify(['pass', 'pass', 'pass', 'fail', 'error']), 'case statuses wrong: ' + JSON.stringify(s.previewRows));
    assert(s.previewRows[0].badge === '通过' && s.previewRows[3].badge === '未通过' && s.previewRows[4].badge === '执行错误', 'case badges wrong: ' + JSON.stringify(s.previewRows.map((r) => r.badge)));
    assert(/实际 \[1, 2, 3\]/.test(s.previewRows[3].detail) && /TypeError/.test(s.previewRows[4].detail), 'actual values/error not shown: ' + JSON.stringify(s.previewRows.map((r) => r.detail)));
    assert(s.state === 'error' && s.summaryHidden === false && /通过 3/.test(s.summaryText) && /未通过 1/.test(s.summaryText) && /执行错误 1/.test(s.summaryText), 'summary wrong: ' + JSON.stringify({ state: s.state, summary: s.summaryText }));
    assert(!s.metaHidden && /Python .* · \d+ ms/.test(s.metaText), 'runtime/duration meta wrong: ' + s.metaText);
    assert(s.coverageHidden === false && /个可执行行已执行/.test(s.coverageMeta), 'coverage meta missing: ' + s.coverageMeta);
    assert(JSON.stringify(s.uncovered.map((u) => u.line)) === JSON.stringify([16, 17]), 'uncovered lines should be real [16,17] (the early-exit case exercises break line 11), got: ' + JSON.stringify(s.uncovered) + ' ' + s.coverageMeta);
    assert(/12 \/ 14/.test(s.coverageMeta) && s.uncovered.some((u) => /data = \[5, 2, 9, 1, 3\]/.test(u.text)) && s.uncovered.some((u) => /print\(bubble_sort/.test(u.text)), 'uncovered snippets/count wrong: ' + JSON.stringify(s.uncovered) + ' ' + s.coverageMeta);
    assert(s.code === BUBBLE, 'running tests modified editor');

    stage = 'uncovered-line-jumps-to-left-code';
    await cdp.evaluate(`document.querySelector('#testUncovered .test-uncovered-line[data-line="16"]').click()`);
    // Leave headroom for busy CI/regression machines; the app action itself is immediate.
    await waitFor(async () => (await cdp.evaluate(`!!document.querySelector('#codeLines .code-line.test-coverage-hit[data-line="16"]')`)), 5000, 'coverage line highlight');
    s = await snap(cdp);
    assert(s.hitLine === '16' && s.code === BUBBLE, 'coverage reveal did not hit line 16 or changed code');
    assert(/data = \[5, 2, 9, 1, 3\]/.test(await cdp.evaluate(`document.querySelector('#codeLines .code-line[data-line="16"]').textContent`)), 'left line 16 content wrong');

    stage = 'other-panels-untouched';
    assert(s.runStatus === baseline.runStatus && s.runText === baseline.runText && s.runStdout === baseline.runStdout && s.runStderr === baseline.runStderr && s.runResultsHidden === baseline.runResultsHidden && s.runMessageText === baseline.runMessageText && s.runMeta === baseline.runMeta, 'running tests polluted existing run output/state');
    assert(s.explain === explainBefore && s.debugTitle === baseline.debugTitle && s.debugOutput === baseline.debugOutput, 'running tests polluted explanation/debug state');

    stage = 'invalid-preview-never-runs';
    const sampleText = s.casesRaw;
    await setCases(cdp, '[{ "name": "坏 JSON", "expression": ');
    s = await snap(cdp);
    assert(s.statusText === '测试用例需要修正' && s.buttonDisabled && s.previewEmpty.includes('不是合法的 JSON') && s.previewRows.length === 0 && s.summaryHidden && s.coverageHidden, 'invalid JSON preview state wrong: ' + JSON.stringify({ state: s.state, text: s.previewEmpty, disabled: s.buttonDisabled }));
    await setCases(cdp, '[]'); s = await snap(cdp);
    assert(s.buttonDisabled && /至少需要 1 条/.test(s.previewEmpty), 'empty case preview not rejected');
    await setCases(cdp, sampleText); s = await snap(cdp);
    assert(!s.buttonDisabled && s.previewRows.length === 5 && s.summaryHidden && s.coverageHidden && s.state === 'idle', 'restoring valid preview after old result did not clear/re-arm correctly: ' + JSON.stringify({ state: s.state, disabled: s.buttonDisabled, summary: s.summaryHidden }));
    assert(s.previewRows.every((r) => r.status === 'pending'), 'old results leaked into restored preview');

    stage = 'unsupported-language-honest';
    await setCases(cdp, '[{"name":"JS expression","expression":"1 + 1","expected":2}]');
    await setSource(cdp, 'console.log("not tested");\n', 'auto');
    s = await snap(cdp);
    assert(s.langPill === 'JavaScript' && /仅支持 Python/.test(s.runtimePill) && s.state === 'unavailable' && s.buttonDisabled && s.messageText.includes('只支持 Python') && s.messageText.includes('没有执行') && s.summaryHidden, 'unsupported JS test state not honest: ' + JSON.stringify({ pill: s.langPill, runtime: s.runtimePill, state: s.state, disabled: s.buttonDisabled, msg: s.messageText }));

    stage = 'syntax-error-has-no-fake-results';
    await setSource(cdp, 'def broken(:\n', 'python');
    await setCases(cdp, '[{ "name": "语法失败时不会执行", "expression": "1", "expected": 1 }]');
    s = await runByUi(cdp);
    assert(s.state === 'error' && /语法错误/.test(s.messageText) && /没有执行/.test(s.messageText) && s.summaryHidden && s.coverageHidden && s.previewRows[0].status === 'pending', 'syntax error displayed fake result: ' + JSON.stringify({ state: s.state, msg: s.messageText, summary: s.summaryHidden, rows: s.previewRows }));

    stage = 'case-error-does-not-stop-suite';
    await setSource(cdp, 'value = 7\n', 'python');
    await setCases(cdp, SIMPLE_CASES);
    s = await runByUi(cdp);
    assert(JSON.stringify(s.previewRows.map((r) => r.status)) === JSON.stringify(['error', 'pass', 'pass']), 'case error stopped/tainted following cases: ' + JSON.stringify(s.previewRows));
    assert(/ZeroDivisionError/.test(s.previewRows[0].detail) && /实际 7/.test(s.previewRows[1].detail) && /实际 8/.test(s.previewRows[2].detail), 'case error actual details wrong');
    assert(/通过 2/.test(s.summaryText) && /执行错误 1/.test(s.summaryText), 'error summary wrong: ' + s.summaryText);
    const direct = await cdp.evaluate(`window.api.runLocalTests({ language: 'python', code: 'def f():\\n    return 4\\n', tests: [{ name: 'one', expression: 'f()', expected: 4 }, { name: 'two', expression: 'f() + 1', expected: 5 }] })`);
    assert(direct.ok === true && direct.exitCode === 0 && direct.results.length === 2 && direct.coveredLines.includes(2) && direct.uncoveredLines.includes(1) === false, 'direct all-pass API wrong: ' + JSON.stringify({ ok: direct.ok, exit: direct.exitCode, results: direct.results, covered: direct.coveredLines, exec: direct.executableLines }));

    stage = 'late-result-after-code-change-is-ignored';
    await setSource(cdp, 'import time\ntime.sleep(0.8)\nvalue = 7\n', 'python');
    await setCases(cdp, [{ name: '旧代码1', expression: 'value', expected: 7 }, { name: '旧代码2', expression: 'value', expected: 7 }]);
    await cdp.evaluate(`document.getElementById('btnRunTests').click()`);
    await waitFor(async () => (await snap(cdp)).state === 'running', 1500, 'slow test running');
    await setSource(cdp, 'value = 9\n', 'python');
    s = await snap(cdp);
    assert(s.state === 'stale' && s.summaryHidden && s.coverageHidden && /旧测试结果不会显示/.test(s.messageText) && s.previewRows.every((r) => r.status === 'pending'), 'code change did not invalidate running test: ' + JSON.stringify({ state: s.state, msg: s.messageText, rows: s.previewRows }));
    await sleep(2200);
    s = await snap(cdp);
    assert(s.state === 'stale' && s.summaryHidden && s.coverageHidden && s.previewRows.every((r) => r.status === 'pending') && !s.previewRows.some((r) => /实际/.test(r.detail)), 'late old test result polluted new code: ' + JSON.stringify({ state: s.state, rows: s.previewRows }));
    await setCases(cdp, [{ name: '新代码1', expression: 'value', expected: 9 }, { name: '新代码2', expression: 'value + 1', expected: 10 }]);
    s = await runByUi(cdp);
    assert(s.state === 'success' && s.previewRows.length === 2 && s.previewRows.every((r) => r.status === 'pass') && s.summaryText.includes('全部通过'), 'new test run after invalidation failed: ' + JSON.stringify({ state: s.state, rows: s.previewRows }));

    stage = 'late-result-after-case-change-is-ignored';
    await setSource(cdp, 'import time\ntime.sleep(0.8)\nvalue = 7\n', 'python');
    await setCases(cdp, [{ name: '旧用例', expression: 'value', expected: 7 }, { name: '旧用例2', expression: 'value', expected: 7 }]);
    await cdp.evaluate(`document.getElementById('btnRunTests').click()`);
    await waitFor(async () => (await snap(cdp)).state === 'running', 1500, 'slow test running before cases edit');
    await setCases(cdp, [{ name: '改过的期望', expression: 'value', expected: 99 }, { name: '改过的期望2', expression: 'value', expected: 99 }]);
    await sleep(2200);
    s = await snap(cdp);
    assert(s.state === 'stale' && s.summaryHidden && s.previewRows.every((r) => r.status === 'pending') && s.previewRows[0].title === '改过的期望', 'late old test result polluted changed cases: ' + JSON.stringify({ state: s.state, rows: s.previewRows }));

    if (process.env.CODELENS_D8_SCREENSHOT) {
      stage = 'screenshot';
      await setSource(cdp, BUBBLE, 'auto');
      await cdp.evaluate(`document.getElementById('btnTestFillSample').click()`);
      await sleep(100);
      s = await runByUi(cdp);
      assert(s.state === 'error' && s.summaryHidden === false && s.coverageHidden === false, 'screenshot run not ready');
      await cdp.evaluate(`document.querySelector('#testUncovered .test-uncovered-line[data-line="16"]').click()`);
      await waitFor(async () => (await cdp.evaluate(`!!document.querySelector('#codeLines .code-line.test-coverage-hit[data-line="16"]')`)), 2000, 'screenshot coverage highlight');
      await cdp.evaluate(`document.getElementById('testSummary').scrollIntoView({ block: 'center' })`);
      await sleep(450);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const file = path.join(root, process.env.CODELENS_D8_SCREENSHOT); fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64')); console.log('[evidence] screenshot: ' + file);
    }

    stage = 'no-page-errors';
    assert(state.errors.length === 0, 'page exceptions: ' + state.errors.join('\n'));
    assert(state.consoleErrors.length === 0, 'console errors: ' + state.consoleErrors.join('\n'));
    console.log('[pass] Day 8 local Python tests: explicit preview-before-run, real 3 pass + 1 fail + 1 error, TypeError does not stop later cases, real uncovered lines 16/17 and click-to-locate, syntax/invalid-unsupported honest states, code/case edits invalidate late IPC results, run/explanation/debug remain untouched');
  } catch (err) {
    console.error(`[FAIL:${stage}] ${err.message}`);
    if (state) {
      if (state.errors.length) console.error('page exceptions:\n' + state.errors.join('\n'));
      if (state.consoleErrors.length) console.error('console errors:\n' + state.consoleErrors.join('\n'));
      if (state.log.trim()) console.error('electron log tail:\n' + state.log.slice(-2200));
    }
    process.exitCode = 1;
  } finally { await cleanup(state); }
}
main();
