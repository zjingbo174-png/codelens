/* Day 7 acceptance: real JavaScript traces from Node's inspector, honest source switching. */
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
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d7-'));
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

const SNAP = `(() => {
  const q = (id) => document.getElementById(id); const t = window.__codelens.state.trace; const d = t.data;
  return { status: t.status, sourceMode: t.sourceMode, error: t.error, index: t.index,
    data: d ? { title: d.title, real: d.real === true, local: d.local === true, source: d.source || '',
      stdout: d.stdout || '', stderr: d.stderr || '', exitCode: d.exitCode, traceTruncated: d.traceTruncated === true,
      steps: (d.steps || []).map((s) => ({ line: s.line, event: s.event, title: s.title, vars: s.vars || [], output: s.output || '', errorOutput: s.errorOutput || '' })) } : null,
    loadingHidden: q('debugLoading').hidden, contentHidden: q('debugContent').hidden, errorHidden: q('debugError').hidden, errorText: q('debugErrorText').textContent,
    badgeHidden: q('dbgLocalBadge').hidden, badge: q('dbgLocalBadge').textContent, badgeReal: q('dbgLocalBadge').classList.contains('real'),
    source: q('debugContent').dataset.source || '', title: q('dbgTitle').textContent, outputTitle: q('dbgOutputTitle').textContent,
    stepLine: q('dbgStepLine').textContent, stepTitle: q('dbgStepTitle').textContent, stepCode: q('dbgStepCode').textContent,
    vars: Array.from(q('dbgVars').querySelectorAll('.var-row')).map((r) => ({ name: r.querySelector('.var-key').textContent, value: r.querySelector('.var-val').textContent })),
    output: q('dbgOutput').textContent, result: q('dbgResult').textContent, resultHidden: q('dbgResult').hidden,
    activeCodeLine: (q('codeLines').querySelector('.code-line.debug-current') || { dataset: {} }).dataset.line || '',
    sourceSelect: q('debugSource').value, editorCode: q('codeInput').value };
})()`;

async function waitReady(state) {
  await waitFor(async () => (await state.cdp.evaluate(SNAP)).status !== 'loading', 18000, 'trace result');
  return state.cdp.evaluate(SNAP);
}
async function setSource(state, code, language) {
  return state.cdp.evaluate(`(async () => {
    const e = document.getElementById('codeInput'); e.value = ${JSON.stringify(code)}; e.dispatchEvent(new Event('input', { bubbles: true }));
    const l = document.getElementById('langSelect'); l.value = ${JSON.stringify(language)}; l.dispatchEvent(new Event('change', { bubbles: true }));
    await window.__codelens.runAnalyze(); window.__codelens.setTab('debug');
    return { language: window.__codelens.state.analysis.language, mode: window.__codelens.state.trace.sourceMode };
  })()`);
}
async function setMode(state, mode) {
  await state.cdp.evaluate(`(() => { const s = document.getElementById('debugSource'); s.value = ${JSON.stringify(mode)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(80);
  return waitReady(state);
}
async function request(state, input) {
  await state.cdp.evaluate(`(() => { const i = document.getElementById('debugHint'); i.value = ${JSON.stringify(input || '')}; i.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('btnTrace').click(); })()`);
  return waitReady(state);
}

const JS_LOOP = [
  'function addOne(x) {', '  const y = x + 1;', '  return y;', '}',
  'let total = 0;', 'for (let i = 0; i < 3; i++) {', '  total = total + addOne(i);', '  console.log("round", i, "total", total);', '}',
  'console.log("done", total);', '',
].join('\n');

async function main() {
  let state = null; let stage = 'boot';
  try {
    state = await launch(); const cdp = state.cdp;
    stage = 'bridge';
    const bridge = await cdp.evaluate(`({ js: typeof window.api.runJavaScriptTrace, py: typeof window.api.runPythonTrace })`);
    assert(bridge.js === 'function' && bridge.py === 'function', 'trace bridge missing: ' + JSON.stringify(bridge));

    stage = 'bridge-validation';
    const bad = await cdp.evaluate(`Promise.all([
      window.api.runJavaScriptTrace({ language: 'python', code: 'console.log(1)', input: '' }),
      window.api.runJavaScriptTrace({ language: 'javascript', code: '   ', input: '' }),
      window.api.runJavaScriptTrace({ language: 'javascript', code: 'x'.repeat(200001), input: '' }),
      window.api.runJavaScriptTrace({ language: 'javascript', code: 'console.log(1)', input: 5 }),
      window.api.runJavaScriptTrace({ language: 'javascript', code: 'console.log(1)', input: 'x'.repeat(100001) })
    ]).then(rs => rs.map(r => ({ ok: r.ok, code: r.code, steps: r.steps, stdout: r.stdout })))`);
    assert(JSON.stringify(bad.map((r) => r.code)) === JSON.stringify(['UNSUPPORTED_LANGUAGE', 'EMPTY_CODE', 'CODE_TOO_LARGE', 'INVALID_REQUEST', 'INPUT_TOO_LARGE']), 'JS bridge validation wrong: ' + JSON.stringify(bad.map((r) => r.code)));
    assert(bad.every((r) => r.ok === false && Array.isArray(r.steps) && r.steps.length === 0 && r.stdout === undefined), 'rejected JS trace leaked data');

    stage = 'real-js-loop-calls-and-output';
    const analyzed = await setSource(state, JS_LOOP, 'javascript');
    assert(analyzed.language === 'javascript' && analyzed.mode === 'auto', 'JS analysis/mode wrong: ' + JSON.stringify(analyzed));
    const raw = await cdp.evaluate(`window.api.runJavaScriptTrace({ language: 'javascript', code: ${JSON.stringify(JS_LOOP)}, input: '' })`);
    assert(raw.ok === true && raw.exitCode === 0 && raw.runtime && raw.runtime.language === 'javascript', 'real JS trace API failed: ' + JSON.stringify({ code: raw.code, message: raw.message, stderr: raw.stderr }));
    assert(raw.steps.length > 15 && raw.steps.length < 40 && raw.traceTruncated === false, 'JS trace count unexpected: ' + raw.steps.length);
    assert(raw.stdout === 'round 0 total 1\nround 1 total 3\nround 2 total 6\ndone 6\n' && raw.stderr === '', 'JS real output mismatch: ' + JSON.stringify({ stdout: raw.stdout, stderr: raw.stderr }));
    const steps = raw.steps;
    const loops = steps.filter((s) => s.event === 'line' && s.line === 7);
    assert(loops.length === 3, 'JS loop line should run three times: ' + loops.length);
    assert(JSON.stringify(loops.map((s) => { const v = s.vars.find((x) => x.name === 'i'); return v && v.value; })) === JSON.stringify(['0', '1', '2']), 'JS loop i snapshots not real: ' + JSON.stringify(loops.map((s) => s.vars)));
    assert(JSON.stringify(loops.map((s) => { const v = s.vars.find((x) => x.name === 'total'); return v && v.value; })) === JSON.stringify(['0', '1', '3']), 'JS loop total snapshots not real: ' + JSON.stringify(loops.map((s) => s.vars)));
    const calls = steps.filter((s) => s.event === 'call' && /addOne/.test(s.title));
    assert(calls.length === 3 && calls.every((s) => s.line === 1), 'JS call line wrong: ' + JSON.stringify(calls));
    assert(JSON.stringify(calls.map((s) => { const v = s.vars.find((x) => x.name === 'x'); return v && v.value; })) === JSON.stringify(['0', '1', '2']), 'JS real parameters wrong: ' + JSON.stringify(calls.map((s) => s.vars)));
    const prints = steps.filter((s) => s.event === 'line' && s.line === 8);
    assert(prints.length === 3 && prints[0].output === 'round 0 total 1\n' && prints[1].output === 'round 1 total 3\n' && prints[2].output === 'round 2 total 6\n', 'JS per-step outputs wrong: ' + JSON.stringify(prints.map((s) => s.output)));

    stage = 'real-ui-badge-and-timeline';
    let snap = await request(state, '');
    assert(snap.data && snap.data.real && !snap.data.local && snap.data.source === 'js-real', 'JS UI not marked real: ' + JSON.stringify(snap.data && { source: snap.data.source, real: snap.data.real }));
    assert(snap.badge === '真实运行 · JavaScript' && snap.badgeReal && snap.source === 'js-real' && snap.title === 'JavaScript 真实运行轨迹', 'JS real label/title wrong: ' + JSON.stringify({ badge: snap.badge, source: snap.source, title: snap.title }));
    assert(snap.outputTitle === '真实输出' && snap.sourceSelect === 'auto' && snap.contentHidden === false && snap.loadingHidden === true, 'JS real source presentation wrong');
    const callIndex = steps.findIndex((s) => s.event === 'call' && s.vars.some((v) => v.name === 'x' && v.value === '1'));
    await cdp.evaluate(`document.querySelectorAll('#dbgTimeline .tl-chip')[${callIndex}].click()`);
    snap = await cdp.evaluate(SNAP);
    assert(snap.stepLine === '第 1 行' && /调用函数 addOne\(\)/.test(snap.stepTitle) && snap.activeCodeLine === '1' && snap.stepCode === 'function addOne(x) {', 'JS call UI points to wrong line');
    assert(snap.vars.some((v) => v.name === 'x' && v.value === '1') && !snap.output.includes('round 1 total 3'), 'JS call vars/output out of order');
    await cdp.evaluate(`document.querySelectorAll('#dbgTimeline .tl-chip')[${steps.length - 1}].click()`);
    snap = await cdp.evaluate(SNAP);
    assert(!snap.resultHidden && /真实运行结束/.test(snap.result) && /JavaScript .*退出码 0/.test(snap.result), 'JS real end summary wrong: ' + snap.result);
    assert(snap.output === raw.stdout && snap.vars.some((v) => v.name === 'total' && v.value === '6'), 'JS final real output/vars wrong: ' + JSON.stringify({ output: snap.output, vars: snap.vars }));

    stage = 'switch-to-local-does-not-execute';
    snap = await setMode(state, 'local');
    assert(snap.sourceMode === 'local' && snap.data && snap.data.local && !snap.data.real && snap.data.source === 'local-demo', 'local switch source wrong: ' + JSON.stringify(snap.data && { source: snap.data.source, local: snap.data.local, real: snap.data.real }));
    assert(snap.badge === '本地结构演示 · 未执行' && !snap.badgeReal && snap.outputTitle === '演示输出（非真实运行）' && snap.source === 'local-demo', 'local labels wrong: ' + JSON.stringify({ badge: snap.badge, outputTitle: snap.outputTitle }));
    assert(/^本地逐行演示/.test(snap.title) && snap.output !== raw.stdout && !snap.output.includes('round 2 total 6'), 'local switch leaked real title/output');
    assert(snap.editorCode === JS_LOOP, 'source switch modified editor');
    snap = await setMode(state, 'real');
    assert(snap.data && snap.data.real && snap.data.source === 'js-real' && snap.badge === '真实运行 · JavaScript' && snap.outputTitle === '真实输出', 'switching back to real failed');
    snap = await setMode(state, 'auto');
    assert(snap.data && snap.data.real && snap.source === 'js-real', 'auto did not use real JS trace');

    stage = 'javascript-stdin-stdout-stderr';
    const ioCode = ["const fs = require('fs');", "const value = fs.readFileSync(0, 'utf8').trim();", "console.log('read', value);", "console.error('js stderr line');", ''].join('\n');
    await setSource(state, ioCode, 'javascript');
    snap = await request(state, 'D7-INPUT');
    assert(snap.data && snap.data.real && snap.data.stdout.includes('read D7-INPUT') && snap.data.stderr.includes('js stderr line'), 'JS stdin/out/err raw wrong: ' + JSON.stringify({ stdout: snap.data && snap.data.stdout, stderr: snap.data && snap.data.stderr, error: snap.error }));
    await cdp.evaluate(`document.querySelectorAll('#dbgTimeline .tl-chip')[${snap.data.steps.length - 1}].click()`);
    snap = await cdp.evaluate(SNAP);
    assert(/标准输出：\n/.test(snap.output) && /read D7-INPUT/.test(snap.output) && /标准错误：\njs stderr line/.test(snap.output), 'JS stdout/stderr UI wrong: ' + JSON.stringify(snap.output));

    stage = 'syntax-error-no-fake-steps';
    await setSource(state, 'function broken( {\n', 'javascript');
    snap = await request(state, '');
    assert(snap.data === null && snap.error && /SyntaxError/.test(snap.error), 'JS syntax failure not honest: ' + JSON.stringify({ data: !!snap.data, error: snap.error }));
    assert(!snap.errorHidden && snap.errorText === snap.error && snap.contentHidden === true, 'JS syntax error panel visibility wrong');

    stage = 'runtime-error-keeps-no-steps';
    const crash = ["console.log('before crash');", 'missingFunction();', ''].join('\n');
    await setSource(state, crash, 'javascript');
    const crashRaw = await cdp.evaluate(`window.api.runJavaScriptTrace({ language: 'javascript', code: ${JSON.stringify(crash)}, input: '' })`);
    assert(crashRaw.ok === false && crashRaw.steps.length === 0 && /ReferenceError/.test(crashRaw.message || '') && crashRaw.steps.length === 0, 'JS runtime failure fabricated steps: ' + JSON.stringify({ message: crashRaw.message, code: crashRaw.code, steps: crashRaw.steps }));
    snap = await request(state, '');
    assert(snap.data === null && /ReferenceError/.test(snap.error) && snap.contentHidden === true, 'JS runtime error not shown honestly');

    stage = 'retry-and-stale-switch-isolation';
    await setSource(state, 'console.log("retry works");\n', 'javascript');
    await cdp.evaluate(`document.getElementById('btnDebugErrorRetry').click()`);
    snap = await waitReady(state);
    assert(snap.data && snap.data.real && snap.data.stdout === 'retry works\n' && snap.error === '', 'JS retry did not recover');
    const slow = ['setTimeout(() => {', '  console.log("OLD SLOW JS TRACE");', '}, 1400);', ''].join('\n');
    await setSource(state, slow, 'javascript');
    await cdp.evaluate(`document.getElementById('btnTrace').click()`);
    await waitFor(async () => !(await cdp.evaluate(`document.getElementById('debugLoading').hidden`)), 4000, 'real JS loading');
    snap = await setMode(state, 'local');
    assert(snap.data && snap.data.source === 'local-demo' && snap.status === 'idle', 'forced switch to local failed');
    await sleep(1800);
    snap = await cdp.evaluate(SNAP);
    assert(snap.data && snap.data.source === 'local-demo' && snap.editorCode === slow, 'late real JS trace overwrote local source');

    stage = 'cap-and-complete-run';
    const capped = ['let total = 0;', 'for (let i = 0; i < 1000; i++) {', '  total += 1;', '}', 'console.log("DONE", total);', ''].join('\n');
    const capRaw = await cdp.evaluate(`window.api.runJavaScriptTrace({ language: 'javascript', code: ${JSON.stringify(capped)}, input: '' })`);
    assert(capRaw.ok === true && capRaw.traceTruncated === true && capRaw.steps.length === 500 && capRaw.stdout.includes('DONE 1000'), 'JS trace cap not truthful: ' + JSON.stringify({ ok: capRaw.ok, truncated: capRaw.traceTruncated, count: capRaw.steps && capRaw.steps.length, stdout: capRaw.stdout, message: capRaw.message }));
    await setSource(state, capped, 'javascript'); snap = await setMode(state, 'real');
    assert(snap.data && snap.data.traceTruncated === true && snap.data.steps.length === 500, 'JS cap not exposed in UI');
    await cdp.evaluate(`document.querySelectorAll('#dbgTimeline .tl-chip')[499].click()`);
    snap = await cdp.evaluate(SNAP);
    assert(/轨迹事件超过保留上限/.test(snap.result) && /程序仍真实执行完毕/.test(snap.result), 'JS cap disclosure UI missing');

    if (process.env.CODELENS_D7_SCREENSHOT) {
      stage = 'screenshot';
      await setSource(state, JS_LOOP, 'javascript'); snap = await setMode(state, 'real'); snap = await request(state, '');
      const idx = snap.data.steps.findIndex((s) => s.event === 'line' && s.line === 8 && s.vars.some((v) => v.name === 'i' && v.value === '1'));
      assert(idx > 0, 'JS screenshot step missing');
      await cdp.evaluate(`document.querySelectorAll('#dbgTimeline .tl-chip')[${idx}].click()`);
      await sleep(6500);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const file = path.join(root, process.env.CODELENS_D7_SCREENSHOT); fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64')); console.log('[evidence] screenshot: ' + file);
    }

    stage = 'no-page-errors';
    assert(state.errors.length === 0, 'page exceptions: ' + state.errors.join('\n'));
    assert(state.consoleErrors.length === 0, 'console errors: ' + state.consoleErrors.join('\n'));
    console.log(`[pass] Day 7 real JavaScript trace: ${steps.length} inspector events, 3 loop rounds + 3 calls with real vars, per-step stdout, stdin/stderr, syntax/runtime failures without steps, retry, late result isolation, 500-event cap disclosed; local/real/auto source switch labels separated; Python regression remains separate`);
  } catch (err) {
    console.error(`[FAIL:${stage}] ${err.message}`);
    if (state) {
      if (state.errors.length) console.error('page exceptions:\n' + state.errors.join('\n'));
      if (state.consoleErrors.length) console.error('console errors:\n' + state.consoleErrors.join('\n'));
      if (state.log.trim()) console.error('electron log tail:\n' + state.log.slice(-1800));
    }
    process.exitCode = 1;
  } finally { await cleanup(state); }
}
main();
