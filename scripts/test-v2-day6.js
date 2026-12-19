/* Day 5 楠屾敹娴嬭瘯锛氳繍琛岃竟鐣屼笌涓€閿仮澶嶃€?
 * 浣跨敤闅旂鐨?Electron 鐢ㄦ埛鐩綍锛岀湡瀹炲惎鍔ㄦ湰鍦?Node.js锛涜鐩栫┖浠ｇ爜銆佽緭鍏?浠ｇ爜瓒呴檺銆?
 * 杈撳嚭鎴柇銆佺湡瀹炶秴鏃剁粓姝紙鍚瓙杩涚▼锛夈€佸仠姝㈡寜閽€佸垏鏂囨。涓㈠純鏃х粨鏋溿€佸苟鍙戜笂闄愪笌缂哄け杩愯鏃躲€?
 * 澶嶆牳澧炶ˉ锛氭伆濂界瓑浜庝笂闄愩€侀潪闆堕€€鍑轰笖鎴柇銆乁TF-8 鍥涘瓧鑺傝竟鐣岋紝浠ュ強鈥滄帰娴嬭繍琛屾椂鏈熼棿鍙栨秷鈥濅笉鐢熸垚绌鸿緭鍑哄崱銆?
 */
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function assert(cond, message) { if (!cond) throw new Error(message); }
function lf(text) { return String(text || '').replace(/\r\n/g, '\n'); }

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

async function waitFor(fn, timeoutMs, label) {
  const end = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < end) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) { lastError = err; }
    await sleep(80);
  }
  throw new Error(`timeout waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.done = false;
  }
  open() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP connect timeout')), 10000);
      this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
      this.ws.addEventListener('error', (err) => { clearTimeout(timer); reject(err); });
      this.ws.addEventListener('message', (event) => {
        let msg;
        try { msg = JSON.parse(event.data); } catch { return; }
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: ok, reject: bad } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) bad(new Error(msg.error.message || JSON.stringify(msg.error)));
          else ok(msg.result);
        }
      });
      this.ws.addEventListener('close', () => {
        for (const { reject: bad } of this.pending.values()) bad(new Error('CDP closed'));
        this.pending.clear();
        this.done = true;
      });
    });
  }
  send(method, params) {
    if (this.done) return Promise.reject(new Error('CDP closed'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async evaluate(expression) {
    let timer;
    try {
      const res = await Promise.race([
        this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('CDP evaluate timeout')), 20000); }),
      ]);
      if (res.exceptionDetails) {
        throw new Error(`page error: ${res.exceptionDetails.text} ${(res.exceptionDetails.exception || {}).description || ''}`);
      }
      return res.result ? res.result.value : undefined;
    } finally {
      clearTimeout(timer);
    }
  }
  close() { try { this.ws.close(); } catch {} }
}

const STATUS = `(() => {
  const q = (id) => document.getElementById(id);
  return {
    state: q('runState').dataset.state,
    stateText: q('runStateText').textContent,
    btnDisabled: q('btnRunCode').disabled,
    btnText: q('runBtnText').textContent,
    stopHidden: q('btnRunStop').hidden,
    stopDisabled: q('btnRunStop').disabled,
    stopText: q('runStopText').textContent,
    activeTab: window.__codelens.state.activeTab,
  };
})()`;

const UI = `(() => {
  const q = (id) => document.getElementById(id);
  return {
    state: q('runState').dataset.state,
    stateText: q('runStateText').textContent,
    btnDisabled: q('btnRunCode').disabled,
    btnText: q('runBtnText').textContent,
    stopHidden: q('btnRunStop').hidden,
    stopDisabled: q('btnRunStop').disabled,
    stopText: q('runStopText').textContent,
    stdout: q('runStdout').textContent,
    stderr: q('runStderr').textContent,
    resultsHidden: q('runResults').hidden,
    messageHidden: q('runMessage').hidden,
    message: q('runMessage').textContent,
    messageKind: q('runMessage').dataset.kind || '',
    metaHidden: q('runMeta').hidden,
    meta: q('runMeta').textContent,
    emptyHidden: q('runEmpty').hidden,
    stdoutBadgeHidden: q('runStdoutTruncated').hidden,
    stderrBadgeHidden: q('runStderrTruncated').hidden,
    stdoutClass: q('runStdout').className,
    stderrClass: q('runStderr').className,
    stdin: q('runStdin').value,
    codeLength: window.__codelens.state.code.length,
    lang: window.__codelens.state.lang,
  };
})()`;

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function parsePid(stdout, key) {
  const match = new RegExp(key + '=(\\d+)').exec(stdout);
  return match ? Number(match[1]) : 0;
}

async function launchInstance(options) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d5-'));
  const port = await getFreePort();
  const env = { ...process.env, CODELENS_DISABLE_AI: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  if (options && options.pathValue) {
    delete env.PATH;
    delete env.Path;
    env.PATH = options.pathValue;
  }
  if (options && options.envExtras) Object.assign(env, options.envExtras);
  const state = {
    child: null, cdp: null, userData, errors: [], consoleErrors: [], log: '', exit: null,
  };
  state.child = spawn(electron, [root, `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`], {
    cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  state.child.stdout.on('data', (d) => { state.log += String(d); });
  state.child.stderr.on('data', (d) => { state.log += String(d); });
  state.child.once('exit', (code, signal) => { state.exit = { code, signal }; });
  const targets = await waitFor(async () => {
    if (state.exit) throw new Error(`Electron exited early: ${state.log.slice(-1200)}`);
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return list.filter((t) => t.type === 'page');
  }, 20000, 'Electron page target');
  const page = targets.find((t) => /src[\\/]+index\.html/.test(t.url || '')) || targets[0];
  state.cdp = new Cdp(page.webSocketDebuggerUrl);
  await state.cdp.open();
  state.cdp.ws.addEventListener('message', (event) => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      state.errors.push(d.exception && d.exception.description ? d.exception.description : d.text);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'assert')) {
      state.consoleErrors.push((msg.params.args || []).map((arg) => (
        arg.value !== undefined ? String(arg.value) : (arg.description || arg.type)
      )).join(' '));
    }
  });
  await state.cdp.send('Runtime.enable');
  await state.cdp.send('Page.enable');
  await waitFor(() => state.cdp.evaluate('!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready)'), 20000, 'app ready');
  return state;
}

async function cleanupInstance(state) {
  if (!state) return;
  if (state.cdp) state.cdp.close();
  if (state.child && state.child.pid) {
    try { spawnSync('taskkill', ['/PID', String(state.child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000 }); } catch {}
  }
  await sleep(250);
  for (let i = 0; i < 8; i++) {
    try { fs.rmSync(state.userData, { recursive: true, force: true }); break; } catch { await sleep(250); }
  }
}

const SNAPSHOT = `(() => {
  const q = (id) => document.getElementById(id);
  const s = window.__codelens.state;
  const t = s.trace;
  const d = t.data;
  return {
    status: t.status,
    data: d ? {
      title: d.title, real: d.real === true, local: d.local === true,
      input: d.input, summary: d.summary, stdout: d.stdout, stderr: d.stderr,
      exitCode: d.exitCode, traceTruncated: d.traceTruncated === true,
      runtime: d.runtime || null,
      steps: d.steps.map((x) => ({
        line: x.line, event: x.event, title: x.title, detail: x.detail,
        vars: x.vars.slice(), output: x.output || '', errorOutput: x.errorOutput || '',
      })),
    } : null,
    error: t.error,
    index: t.index,
    loadingHidden: q('debugLoading').hidden,
    loadingText: q('debugLoadingText').textContent,
    emptyHidden: q('debugEmpty').hidden,
    contentHidden: q('debugContent').hidden,
    errorHidden: q('debugError').hidden,
    errorText: q('debugErrorText').textContent,
    badgeHidden: q('dbgLocalBadge').hidden,
    badge: q('dbgLocalBadge').textContent,
    badgeRealClass: q('dbgLocalBadge').classList.contains('real'),
    source: q('debugContent').dataset.source || '',
    title: q('dbgTitle').textContent,
    inputLabel: q('dbgInput').textContent,
    stepLine: q('dbgStepLine').textContent,
    stepTitle: q('dbgStepTitle').textContent,
    stepDetail: q('dbgStepDetail').textContent,
    stepCode: q('dbgStepCode').textContent,
    vars: Array.from(q('dbgVars').querySelectorAll('.var-row')).map((row) => ({
      name: row.querySelector('.var-key').textContent,
      value: row.querySelector('.var-val').textContent,
    })),
    output: q('dbgOutput').textContent,
    progress: q('dbgProgressText').textContent,
    resultHidden: q('dbgResult').hidden,
    result: q('dbgResult').textContent,
    activeCodeLine: (q('codeLines').querySelector('.code-line.debug-current') || { dataset: {} }).dataset.line || '',
    editorCode: q('codeInput').value,
  };
})()`;

const PY_LOOP = [
  'def add_one(x):',
  '    y = x + 1',
  '    return y',
  '',
  'total = 0',
  'for i in range(3):',
  '    total = total + add_one(i)',
  '    print("round", i, "total", total)',
  'print("final", total)',
  '',
].join('\n');

async function waitReady(INSTANCE) {
  try {
    await waitFor(async () => {
      const snap = await INSTANCE.cdp.evaluate(SNAPSHOT);
      return snap.status !== 'loading';
    }, 15000, 'trace result');
  } catch (err) {
    throw err;
  }
  return INSTANCE.cdp.evaluate(SNAPSHOT);
}

async function setSource(INSTANCE, code, language) {
  return INSTANCE.cdp.evaluate(`(async () => {
    const editor = document.getElementById('codeInput');
    editor.value = ${JSON.stringify(code)};
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    const lang = document.getElementById('langSelect');
    lang.value = ${JSON.stringify(language || 'python')};
    lang.dispatchEvent(new Event('change', { bubbles: true }));
    await window.__codelens.runAnalyze();
    window.__codelens.setTab('debug');
    return { language: window.__codelens.state.analysis.language, stale: window.__codelens.state.analysisStale };
  })()`);
}

async function requestTrace(INSTANCE, input) {
  await INSTANCE.cdp.evaluate(`(() => {
    const input = document.getElementById('debugHint');
    input.value = ${JSON.stringify(input || '')};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btnTrace').click();
  })()`);
  return waitReady(INSTANCE);
}

async function main() {
  assert(fs.existsSync(electron), `Electron not found: ${electron}`);
  let state = null;
  let stage = 'boot';
  const fail = (err) => {
    console.error(`[FAIL:${stage}] ${err.message}`);
    if (state && state.errors.length) console.error('page exceptions:\n' + state.errors.join('\n'));
    if (state && state.consoleErrors.length) console.error('console errors:\n' + state.consoleErrors.join('\n'));
    if (state && state.log.trim()) console.error('electron log tail:\n' + state.log.slice(-2500));
    process.exitCode = 1;
  };
  try {
    state = await launchInstance();
    const cdp = state.cdp;

    stage = 'bridge';
    const bridge = await cdp.evaluate(`(() => ({
      trace: typeof window.api.runPythonTrace,
      run: typeof window.api.runExecute,
      ready: window.__codelens.state.ready,
    }))()`);
    assert(bridge.trace === 'function' && bridge.run === 'function' && bridge.ready, `bridge unavailable: ${JSON.stringify(bridge)}`);

    stage = 'trace-bridge-boundaries';
    const rejected = await cdp.evaluate(`Promise.all([
      window.api.runPythonTrace({ language: 'javascript', code: 'console.log(1)', input: '' }),
      window.api.runPythonTrace({ language: 'python', code: '   \\n\\t', input: '' }),
      window.api.runPythonTrace({ language: 'python', code: 'x'.repeat(200001), input: '' }),
      window.api.runPythonTrace({ language: 'python', code: 'print(1)', input: 'x'.repeat(100001) })
    ]).then(rs => rs.map(r => ({ ok: r.ok, code: r.code, steps: r.steps, stdout: r.stdout })))`);
    assert(JSON.stringify(rejected.map((r) => r.code)) === JSON.stringify(['UNSUPPORTED_LANGUAGE', 'EMPTY_CODE', 'CODE_TOO_LARGE', 'INPUT_TOO_LARGE']),
      `trace bridge validation wrong: ${JSON.stringify(rejected.map((r) => r.code))}`);
    assert(rejected.every((r) => r.ok === false && Array.isArray(r.steps) && r.steps.length === 0 && r.stdout === undefined),
      'rejected trace request leaked steps or output');

    stage = 'real-loop-and-function';
    const analyzed = await setSource(state, PY_LOOP, 'python');
    assert(analyzed.language === 'python' && !analyzed.stale, `Python was not analyzed: ${JSON.stringify(analyzed)}`);
    const raw = await cdp.evaluate(`window.api.runPythonTrace({ language: 'python', code: ${JSON.stringify(PY_LOOP)}, input: '' })`);
    assert(raw.ok === true && raw.exitCode === 0 && raw.runtime && raw.runtime.language === 'python', 'real Python trace API failed');
    assert(Array.isArray(raw.steps) && raw.steps.length > 15 && raw.traceTruncated === false, `real trace step count unexpected: ${raw.steps && raw.steps.length}`);
    const rawStdout = lf(raw.stdout);
    assert(rawStdout === 'round 0 total 1\nround 1 total 3\nround 2 total 6\nfinal 6\n' && raw.stderr === '',
      `real output mismatch: ${JSON.stringify({ stdout: raw.stdout, stderr: raw.stderr })}`);

    let snap = await requestTrace(state, '');
    assert(snap.data && snap.data.real && !snap.data.local, 'Python trace was not marked real');
    assert(!snap.loadingHidden === false && snap.loadingHidden && !snap.contentHidden && snap.emptyHidden && snap.errorHidden,
      `completed trace visibility wrong: ${JSON.stringify({ loading: snap.loadingHidden, content: snap.contentHidden, empty: snap.emptyHidden, error: snap.errorHidden })}`);
    assert(!snap.badgeHidden && snap.badge === '真实运行 · Python' && snap.badgeRealClass && snap.source === 'python-real', 'real badge/source not set');
    assert(!snap.title.includes('演示') || snap.title === 'Python 真实运行轨迹', `wrong real title: ${snap.title}`);
    const steps = snap.data.steps;
    const loopSteps = steps.filter((s) => s.event === 'line' && s.line === 7);
    assert(loopSteps.length >= 3, `loop line 7 should run three times: ${loopSteps.length}`);
    assert(JSON.stringify(loopSteps.slice(0, 3).map((s) => s.vars.find((v) => v.name === 'i').value)) === JSON.stringify(['0', '1', '2']),
      `loop i values not real: ${JSON.stringify(loopSteps.slice(0, 3).map((s) => s.vars))}`);
    assert(JSON.stringify(loopSteps.slice(0, 3).map((s) => s.vars.find((v) => v.name === 'total').value)) === JSON.stringify(['0', '1', '3']),
      `loop total values before line 7 not real: ${JSON.stringify(loopSteps.slice(0, 3).map((s) => s.vars))}`);
    const calls = steps.filter((s) => s.event === 'call' && /add_one/.test(s.title));
    assert(calls.length === 3 && calls.every((s) => s.line === 1), `function call should point to def line 1: ${JSON.stringify(calls)}`);
    assert(JSON.stringify(calls.map((s) => s.vars.find((v) => v.name === 'x').value)) === JSON.stringify(['0', '1', '2']),
      `call argument snapshots wrong: ${JSON.stringify(calls.map((s) => s.vars))}`);
    const returns = steps.filter((s) => s.event === 'return' && /add_one/.test(s.title));
    assert(returns.length === 3 && returns.every((s) => s.line === 3), `function return should point to return line 3: ${JSON.stringify(returns)}`);
    assert(returns.every((s) => /返回值：1。|返回值：2。|返回值：3。/.test(s.detail)),
      `return values not shown from real run: ${JSON.stringify(returns.map((s) => s.detail))}`);
    const printSteps = steps.filter((s) => s.event === 'line' && s.line === 8);
    assert(printSteps.length === 3 && printSteps[0].output === 'round 0 total 1\n' && printSteps[1].output === 'round 1 total 3\n' && printSteps[2].output === 'round 2 total 6\n',
      `real print events wrong: ${JSON.stringify(printSteps.map((s) => s.output))}`);
    assert(snap.index === 0 && snap.progress === `1 / ${steps.length}`, 'initial step does not reflect real events');
    assert(snap.resultHidden && snap.result === '', 'result should remain hidden until last step');

    let callIndex = steps.findIndex((s) => s.event === 'call' && s.line === 1 && s.vars.some((v) => v.name === 'x' && v.value === '1'));
    assert(callIndex > 0, 'missing second function call event');
    await cdp.evaluate(`document.querySelectorAll('#dbgTimeline .tl-chip')[${callIndex}].click()`);
    snap = await cdp.evaluate(SNAPSHOT);
    assert(snap.stepLine === '第 1 行' && /调用函数 add_one\(\)/.test(snap.stepTitle) && snap.activeCodeLine === '1' && snap.stepCode === 'def add_one(x):',
      `call step UI points to wrong line: ${JSON.stringify({ line: snap.stepLine, title: snap.stepTitle, active: snap.activeCodeLine, code: snap.stepCode })}`);
    assert(snap.vars.some((v) => v.name === 'x' && v.value === '1'), 'call step UI lost real parameter x');
    assert(!snap.output.includes('round 1 total 3') && snap.output.includes('round 0 total 1\n'), `output should follow trace position: ${JSON.stringify(snap.output)}`);

    await cdp.evaluate(`(() => {
      const speed = document.getElementById('dbgSpeed');
      speed.value = '3';
      speed.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('dbgPlay').click();
    })()`);
    await sleep(850);
    await cdp.evaluate(`document.getElementById('dbgPlay').click()`);
    snap = await cdp.evaluate(SNAPSHOT);
    assert(snap.index > callIndex, 'play button did not advance real trace');

    await cdp.evaluate(`document.querySelectorAll('#dbgTimeline .tl-chip')[${steps.length - 1}].click()`);
    snap = await cdp.evaluate(SNAPSHOT);
    assert(!snap.resultHidden && /真实运行结束/.test(snap.result) && /Python .*退出码 0/.test(snap.result) && snap.data.traceTruncated === false,
      `end result did not report real completion: ${JSON.stringify(snap.result)}`);
    assert(!/预期结果/.test(snap.result) && snap.output === rawStdout && !snap.output.includes('标准错误'), `final output is not real stdout: ${JSON.stringify(snap.output)}`);
    assert(snap.vars.some((v) => v.name === 'total' && v.value === '6') && snap.vars.some((v) => v.name === 'i' && v.value === '2'),
      `final variables not real: ${JSON.stringify(snap.vars)}`);

    stage = 'stdin-stdout-stderr';
    const ioCode = [
      'import sys',
      'value = input("value> ")',
      'print("read", value)',
      'print("real stderr line", file=sys.stderr)',
      '',
    ].join('\n');
    await setSource(state, ioCode, 'python');
    snap = await requestTrace(state, 'D6-INPUT');
    assert(snap.data && snap.data.real && snap.data.exitCode === 0, 'stdin trace failed');
    assert(snap.data.stdout.includes('read D6-INPUT') && snap.data.stderr.includes('real stderr line'), 'stdin/stdout/stderr not real at API/data layer');
    await cdp.evaluate(`document.querySelectorAll('#dbgTimeline .tl-chip')[${snap.data.steps.length - 1}].click()`);
    snap = await cdp.evaluate(SNAPSHOT);
    assert(/标准输出：\n.*value> read D6-INPUT/.test(snap.output) && /标准错误：\nreal stderr line/.test(snap.output) && snap.inputLabel.includes('D6-INPUT'),
      `stdout/stderr UI not separated or real: ${JSON.stringify({ output: snap.output, input: snap.inputLabel })}`);

    stage = 'native-syntax-error-no-fake-steps';
    const syntaxCode = ['def broken(:', '    pass', ''].join('\n');
    await setSource(state, syntaxCode, 'python');
    const syntaxRaw = await cdp.evaluate(`window.api.runPythonTrace({ language: 'python', code: ${JSON.stringify(syntaxCode)}, input: '' })`);
    assert(syntaxRaw.ok === false && Array.isArray(syntaxRaw.steps) && syntaxRaw.steps.length === 0, 'syntax error returned fake steps');
    snap = await requestTrace(state, '');
    assert(snap.data === null && snap.error && /SyntaxError/.test(snap.error) && /invalid syntax/.test(snap.error), `syntax failure not shown honestly: ${JSON.stringify({ data: snap.data, error: snap.error })}`);
    assert(!snap.errorHidden && snap.errorText === snap.error && snap.contentHidden && snap.emptyHidden && snap.loadingHidden, 'syntax error panel visibility wrong');
    assert(snap.badgeHidden || !snap.badge.includes('真实运行'), 'stale real badge should not accompany syntax failure');

    stage = 'retry-recovers-real-trace';
    await setSource(state, 'print("retry works")\n', 'python');
    await cdp.evaluate(`document.getElementById('btnDebugErrorRetry').click()`);
    snap = await waitReady(state);
    assert(snap.data && snap.data.real && snap.error === '' && snap.errorHidden && !snap.contentHidden, 'retry did not recover from syntax error');
    assert(lf(snap.data.stdout) === 'retry works\n' && snap.badge === '真实运行 · Python', 'retry result is not real');

    stage = 'runtime-failure-is-not-simulated';
    const runtimeCode = [
      'def explode(n):',
      '    value = 100 // n',
      '    return value',
      '',
      'print("before crash")',
      'print(explode(0))',
      '',
    ].join('\n');
    await setSource(state, runtimeCode, 'python');
    snap = await requestTrace(state, '');
    assert(snap.data === null && /ZeroDivisionError/.test(snap.error) && /division by zero/.test(snap.error) && /main\.py/.test(snap.error),
      `runtime error lost real traceback: ${JSON.stringify(snap.error)}`);
    assert(!snap.errorHidden && !snap.errorText.includes('执行第') && snap.contentHidden && snap.data === null, 'runtime error fabricated steps');

    stage = 'caught-exception-does-not-claim-return-none';
    const caughtCode = [
      'def inner(n):',
      '    raise ValueError("caught by learner")',
      '',
      'try:',
      '    inner(0)',
      'except ValueError as exc:',
      '    print("handled", exc)',
      '',
    ].join('\n');
    await setSource(state, caughtCode, 'python');
    snap = await requestTrace(state, '');
    assert(snap.data && snap.data.real && snap.data.exitCode === 0, 'caught exception program should still finish');
    const unwind = snap.data.steps.filter((s) => s.event === 'return' && /函数 inner/.test(s.title));
    assert(unwind.length === 1 && !/返回值：None/.test(unwind[0].detail) && /可能因异常离开/.test(unwind[0].detail),
      `exception unwind was falsely labelled as returning None: ${JSON.stringify(unwind)}`);
    assert(snap.data.steps.some((s) => s.event === 'exception' ? false : /handled caught by learner/.test(s.output)),
      `caught-exception output was not real: ${JSON.stringify(snap.data.steps.map((s) => s.output))}`);

    stage = 'new-parse-drops-old-real-trace';
    await setSource(state, PY_LOOP, 'python');
    snap = await requestTrace(state, '');
    assert(snap.data && snap.data.real && snap.data.stdout.includes('final 6'), 'baseline for reparse failed');
    await setSource(state, 'print("new document only")\n', 'python');
    snap = await cdp.evaluate(SNAPSHOT);
    assert(snap.data === null && snap.emptyHidden === false && snap.contentHidden === true && (snap.badgeHidden || !snap.badge.includes('真实运行')),
      `reparse leaked previous Python trace/badge: ${JSON.stringify({ data: !!snap.data, empty: snap.emptyHidden, content: snap.contentHidden, badgeHidden: snap.badgeHidden, badge: snap.badge })}`);
    snap = await requestTrace(state, '');
    assert(snap.data && snap.data.real && lf(snap.data.stdout) === 'new document only\n' && !snap.output.includes('final 6'), 'new document showed old trace output');

    stage = 'in-flight-trace-ignored-after-reparse';
    const slowCode = 'import time\nprint("OLD TRACE START")\ntime.sleep(1.3)\nprint("OLD TRACE END")\n';
    await setSource(state, slowCode, 'python');
    await cdp.evaluate(`document.getElementById('btnTrace').click()`);
    await waitFor(async () => !(await cdp.evaluate(`document.getElementById('debugLoading').hidden`)), 4000, 'loading view while Python is running');
    await sleep(150);
    await setSource(state, 'print("FRESH TRACE")\n', 'python');
    snap = await cdp.evaluate(SNAPSHOT);
    assert(snap.data === null && snap.status === 'idle' && snap.loadingHidden, 'document change did not reset in-flight trace');
    await sleep(1600);
    snap = await cdp.evaluate(SNAPSHOT);
    assert(snap.data === null && snap.emptyHidden === false && snap.status === 'idle', `stale slow trace overwrote new document: ${JSON.stringify({ data: !!snap.data, output: snap.output, status: snap.status })}`);
    snap = await requestTrace(state, '');
    assert(snap.data && snap.data.real && lf(snap.data.stdout) === 'FRESH TRACE\n', 'fresh trace after stale request wrong');

    stage = 'trace-timeout-is-real-and-has-no-steps';
    const timeoutRaw = await cdp.evaluate(`window.api.runPythonTrace({ language: 'python', code: 'import time\\nprint("TRACE_TIMEOUT_START", flush=True)\\ntime.sleep(12)\\n', input: '' })`);
    assert(timeoutRaw.ok === false && timeoutRaw.code === 'TIMEOUT' && timeoutRaw.steps.length === 0 && /已终止 Python 进程/.test(timeoutRaw.message),
      `trace timeout result wrong: ${JSON.stringify({ code: timeoutRaw.code, message: timeoutRaw.message, steps: timeoutRaw.steps })}`);
    assert(timeoutRaw.durationMs >= 7900 && timeoutRaw.durationMs < 11500 && timeoutRaw.stdout.includes('TRACE_TIMEOUT_START'),
      `trace timeout timing/partial stdout wrong: ${JSON.stringify({ ms: timeoutRaw.durationMs, stdout: timeoutRaw.stdout })}`);

    stage = 'trace-limit-truncation-is-disclosed';
    const cappedCode = 'for i in range(1000):\n    value = i\n';
    await setSource(state, cappedCode, 'python');
    snap = await requestTrace(state, '');
    assert(snap.data && snap.data.real && snap.data.traceTruncated === true && snap.data.steps.length === 500,
      `trace cap not disclosed or wrong: ${JSON.stringify({ truncated: snap.data && snap.data.traceTruncated, length: snap.data && snap.data.steps.length })}`);
    await cdp.evaluate(`document.querySelectorAll('#dbgTimeline .tl-chip')[${snap.data.steps.length - 1}].click()`);
    snap = await cdp.evaluate(SNAPSHOT);
    assert(/轨迹事件超过保留上限/.test(snap.result) && /程序仍真实执行完毕/.test(snap.result), 'UI did not disclose truncated trace');

    if (process.env.CODELENS_D6_SCREENSHOT) {
      stage = 'screenshot';
      await setSource(state, PY_LOOP, 'python');
      snap = await requestTrace(state, '');
      const shotIndex = snap.data.steps.findIndex((s) => s.event === 'line' && s.line === 7 && s.vars.some((v) => v.name === 'i' && v.value === '1'));
      assert(shotIndex > 0, 'screenshot step missing');
      await cdp.evaluate(`document.querySelectorAll('#dbgTimeline .tl-chip')[${shotIndex}].click()`);
      await sleep(3900);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const file = path.join(root, process.env.CODELENS_D6_SCREENSHOT);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + file);
    }

    stage = 'no-page-errors';
    assert(state.errors.length === 0, `page exceptions: ${state.errors.join('\n')}`);
    assert(state.consoleErrors.length === 0, `console errors: ${state.consoleErrors.join('\n')}`);
    console.log(`[pass] Day 6 real Python trace: ${steps.length} traced events, 3 calls + 3 returns, 3 loop rounds and final vars verified, stdin/stdout/stderr, syntax + runtime failures without steps, retry, reparse/stale isolation, 500-step cap disclosed, bridge validation, Python trace timeout, truthful caught-exception unwind; fake AI disabled`);
  } catch (err) {
    fail(err);
  } finally {
    await cleanupInstance(state);
  }
}

main();
