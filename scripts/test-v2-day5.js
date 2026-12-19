/* Day 5 验收测试：运行边界与一键恢复。
 * 使用隔离的 Electron 用户目录，真实启动本地 Node.js；覆盖空代码、输入/代码超限、
 * 输出截断、真实超时终止（含子进程）、停止按钮、切文档丢弃旧结果、并发上限与缺失运行时。
 * 复核增补：恰好等于上限、非零退出且截断、UTF-8 四字节边界，以及“探测运行时期间取消”不生成空输出卡。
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

async function main() {
  if (!fs.existsSync(electron)) throw new Error(`Electron not found: ${electron}`);
  let state = null;
  let stage = 'boot';
  let missingState = null;
  let slowProbeDir = null;
  const recordFailure = (err) => {
    console.error(`[FAIL:${stage}] ${err.message}`);
    const failedState = state || missingState;
    if (failedState && failedState.errors.length) console.error('page exceptions:\n' + failedState.errors.join('\n'));
    if (failedState && failedState.consoleErrors.length) console.error('console errors:\n' + failedState.consoleErrors.join('\n'));
    if (failedState && failedState.log.trim()) console.error('electron log tail:\n' + failedState.log.slice(-3000));
    process.exitCode = 1;
  };

  try {
    state = await launchInstance();
    const cdp = state.cdp;

    stage = 'limits-contract';
    const info = await cdp.evaluate('window.api.runInfo()');
    assert(info.limits && info.limits.timeoutMs === 8000 && info.limits.maxOutputBytes === 65536 &&
      info.limits.maxCodeChars === 200000 && info.limits.maxInputChars === 100000 && info.limits.maxActive === 3,
      `main limits contract wrong: ${JSON.stringify(info.limits)}`);

    stage = 'limits-are-inclusive-at-exact-limit';
    const maxCode = 'console.log("D5_CODE_MAX_OK");//'.padEnd(200000, 'x');
    assert(maxCode.length === 200000, 'test setup: max code length');
    const maxInput = 'i'.repeat(100000);
    const exactLimits = await cdp.evaluate(`Promise.all([
      window.api.runExecute({ language: 'javascript', code: ${JSON.stringify(maxCode)}, input: '' }),
      window.api.runExecute({ language: 'javascript', code: 'process.stdin.resume();process.stdin.on("end",()=>console.log("D5_INPUT_MAX_OK"))', input: ${JSON.stringify(maxInput)} })
    ]).then(rs => rs.map(r => ({ ok: r.ok, exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr })))`);
    assert(exactLimits[0].ok && exactLimits[0].exitCode === 0 && exactLimits[0].stdout === 'D5_CODE_MAX_OK\n' && exactLimits[0].stderr === '',
      `exactly 200000 code chars should be accepted: ${JSON.stringify(exactLimits[0])}`);
    assert(exactLimits[1].ok && exactLimits[1].exitCode === 0 && exactLimits[1].stdout === 'D5_INPUT_MAX_OK\n' && exactLimits[1].stderr === '',
      `exactly 100000 input chars should be accepted: ${JSON.stringify(exactLimits[1])}`);

    const waitDone = (label, timeout = 18000) => waitFor(async () => {
      const now = await cdp.evaluate(STATUS);
      return now.btnDisabled === false && now.btnText === '运行代码' ? now : null;
    }, timeout, label);
    const clickRun = async () => {
      await cdp.evaluate(`document.getElementById('btnRunCode').click()`);
    };
    const setCode = async (code, language) => {
      await cdp.evaluate(`(() => {
        const c = window.__codelens;
        if (c.state.srcMode !== 'edit') document.getElementById('btnEdit').click();
        const select = document.getElementById('langSelect');
        if (select.value !== ${JSON.stringify(language)}) {
          select.value = ${JSON.stringify(language)};
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const ta = document.getElementById('codeInput');
        ta.value = ${JSON.stringify(code)};
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await sleep(50);
      const actual = await cdp.evaluate(`({ lang: window.__codelens.state.lang, length: window.__codelens.state.code.length })`);
      assert(actual.lang === language && actual.length === code.length, `editor code/lang did not update: ${JSON.stringify(actual)}`);
    };
    const setStdin = async (value) => {
      await cdp.evaluate(`(() => {
        const ta = document.getElementById('runStdin');
        ta.value = ${JSON.stringify(value)};
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
    };
    const runAndWait = async (label, timeout = 18000) => {
      await clickRun();
      const status = await waitDone(label, timeout);
      return { status, ui: await cdp.evaluate(UI) };
    };

    stage = 'open-run';
    await cdp.evaluate(`document.querySelector('#rightTabs .tab[data-tab="run"]').click()`);
    await waitFor(() => cdp.evaluate(`window.__codelens.state.activeTab === 'run'`), 3000, 'run tab active');

    stage = 'empty-code';
    await setCode('  \n\t\n', 'javascript');
    await waitFor(() => cdp.evaluate(`document.getElementById('runRuntimePill').textContent.includes(${JSON.stringify(info.runtimes.javascript.version)})`), 6000, 'runtime pill ready');
    let s = await cdp.evaluate(UI);
    assert(s.state === 'empty' && s.stateText === '没有可运行的代码', `empty code was not an explicit state: ${JSON.stringify(s)}`);
    assert(!s.messageHidden && s.message.includes('还没有可运行的代码') && s.resultsHidden && s.metaHidden && s.stopHidden, 'empty code explanation/cleanup wrong');
    let out = await runAndWait('empty code click handled');
    s = out.ui;
    assert(s.state === 'empty' && s.resultsHidden && s.metaHidden && s.message.includes('还没有可运行的代码'), 'clicking run on empty code faked a result');
    const emptyDirect = await cdp.evaluate(`window.api.runExecute({ language: 'javascript', code: '  ', input: '' })`);
    assert(emptyDirect.ok === false && emptyDirect.code === 'EMPTY_CODE' && !('stdout' in emptyDirect), `main empty rejection wrong: ${JSON.stringify(emptyDirect)}`);

    stage = 'result-bound-to-document';
    await setCode('console.log("D5_FIRST_OUTPUT")', 'javascript');
    out = await runAndWait('first normal run');
    s = out.ui;
    assert(s.state === 'success' && s.stdout === 'D5_FIRST_OUTPUT\n' && !s.resultsHidden && s.messageHidden, `first normal run wrong: ${JSON.stringify(s)}`);
    await setStdin('changed input');
    s = await cdp.evaluate(UI);
    assert(s.state === 'idle' && s.resultsHidden && s.metaHidden && !s.emptyHidden && !s.messageHidden && s.message.includes('上次运行结果已清除'), `stdin change left old output visible: ${JSON.stringify(s)}`);
    assert(s.messageKind === 'info', `cleared-result notice should be informational: ${JSON.stringify(s)}`);
    await setStdin('');
    await setCode('console.log("D5_SECOND_OUTPUT")', 'javascript');
    out = await runAndWait('second normal run');
    s = out.ui;
    assert(s.state === 'success' && s.stdout === 'D5_SECOND_OUTPUT\n' && !s.resultsHidden, `second run did not produce fresh output: ${JSON.stringify(s)}`);
    assert(!s.stdout.includes('D5_FIRST_OUTPUT') && s.messageHidden, 'old output leaked into new document result');
    await cdp.evaluate(`(() => { const s = document.getElementById('langSelect'); s.value = 'python'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    s = await cdp.evaluate(UI);
    assert(s.lang === 'python' && s.state === 'idle' && s.resultsHidden && !s.messageHidden && s.message.includes('上次运行结果已清除'), `language change left old output visible: ${JSON.stringify(s)}`);
    await sleep(150);

    stage = 'oversized-code-and-input-rejected';
    const rejectFlag = path.join(os.tmpdir(), `codelens-d5-rejected-${process.pid}-${Date.now()}.flag`);
    const rejectPrefix = `require('fs').writeFileSync(${JSON.stringify(rejectFlag)}, 'EXECUTED');//`;
    const rejectCode = rejectPrefix + 'x'.repeat(200001 - rejectPrefix.length);
    assert(rejectCode.length === 200001, 'test setup: rejected code length');
    await setCode(rejectCode, 'javascript');
    await clickRun();
    s = await waitFor(async () => {
      const now = await cdp.evaluate(UI);
      return now.state === 'limit' ? now : null;
    }, 4000, 'oversized code UI state');
    assert(s.stateText === '代码超过上限' && s.message.includes('代码共有 200001 个字符') && s.message.includes('超过 200000 字符上限') && s.message.includes('本次没有执行'), `oversized code explanation wrong: ${JSON.stringify({ state: s.state, text: s.stateText, message: s.message })}`);
    assert(s.resultsHidden && s.metaHidden && !s.emptyHidden && s.stopHidden, 'oversized code exposed a fake result');
    assert(!fs.existsSync(rejectFlag), 'oversized code created a process side-effect before rejection');
    await waitDone('oversized code done');

    await setCode('console.log("D5_INPUT_LIMIT")', 'javascript');
    await setStdin('x'.repeat(100001));
    out = await runAndWait('oversized input click handled');
    s = out.ui;
    assert(s.state === 'limit' && s.stateText === '标准输入超过上限' && s.message.includes('标准输入共有 100001 个字符') && s.message.includes('超过 100000 字符上限') && s.message.includes('本次没有执行'), `oversized input explanation wrong: ${JSON.stringify(s)}`);
    assert(s.resultsHidden && s.metaHidden && !s.emptyHidden, 'oversized input exposed a fake result');
    const inputDirect = await cdp.evaluate(`window.api.runExecute({ language: 'javascript', code: 'console.log(1)', input: 'x'.repeat(100001) })`);
    assert(inputDirect.ok === false && inputDirect.code === 'INPUT_TOO_LARGE', `main input limit wrong: ${JSON.stringify(inputDirect)}`);
    await cdp.evaluate(`document.getElementById('btnRunClearInput').click()`);
    s = await cdp.evaluate(UI);
    assert(s.stdin === '' && s.state === 'idle' && s.resultsHidden, 'clear stdin did not reset input and stale notice: ' + JSON.stringify(s));

    stage = 'output-truncated-not-faked-complete';
    await setCode('process.stdout.write("o".repeat(120000)); process.stderr.write("e".repeat(90000));', 'javascript');
    out = await runAndWait('truncated output run');
    s = out.ui;
    assert(s.state === 'warning' && s.stateText.includes('输出已截断') && s.stateText.includes('退出码 0'), `truncation state not explicit: ${JSON.stringify(s)}`);
    assert(s.stdout.length === 65536 && s.stderr.length === 65536, `kept bytes not capped: stdout=${s.stdout.length}, stderr=${s.stderr.length}`);
    assert(!s.stdoutBadgeHidden && !s.stderrBadgeHidden && !s.resultsHidden && !s.messageHidden && s.messageKind === 'warn', 'truncation badges/message not visible');
    assert(s.message.includes('标准输出、标准错误') && s.message.includes('超过 64 KiB 上限') && s.message.includes('只保留前面的内容') && s.message.includes('退出码 0'), `truncation explanation wrong: ${JSON.stringify(s.message)}`);
    assert(!s.stderrClass.includes('is-placeholder') && !s.stdoutClass.includes('is-placeholder'), 'truncated channels treated as placeholders');
    const boundary = await cdp.evaluate(`Promise.all([
      window.api.runExecute({ language: 'javascript', code: 'process.stdout.write("a".repeat(65536))', input: '' }),
      window.api.runExecute({ language: 'javascript', code: 'process.stdout.write("a".repeat(65537))', input: '' })
    ]).then(rs => rs.map(r => ({ ok: r.ok, exitCode: r.exitCode, length: r.stdout.length, truncated: r.stdoutTruncated })))`);
    assert(boundary[0].ok && boundary[0].exitCode === 0 && boundary[0].length === 65536 && boundary[0].truncated === false, `exact 64 KiB boundary mislabeled: ${JSON.stringify(boundary[0])}`);
    assert(boundary[1].ok && boundary[1].exitCode === 0 && boundary[1].length === 65536 && boundary[1].truncated === true, `64 KiB+1 boundary not truncated: ${JSON.stringify(boundary[1])}`);
    const utf8 = await cdp.evaluate(`window.api.runExecute({ language: 'javascript', code: 'process.stdout.write("汉".repeat(30000))', input: '' }).then(r => ({ ok: r.ok, length: r.stdout.length, bad: r.stdout.includes("\\uFFFD"), truncated: r.stdoutTruncated }))`);
    assert(utf8.ok && utf8.truncated && !utf8.bad && utf8.length > 21000 && utf8.length < 21846, `UTF-8 cut produced broken text: ${JSON.stringify(utf8)}`);
    const utf8Four = await cdp.evaluate(`window.api.runExecute({ language: 'javascript', code: 'process.stdout.write("a"+"😀".repeat(20000))', input: '' }).then(r => ({ ok: r.ok, text: r.stdout, bad: r.stdout.includes("\\uFFFD"), truncated: r.stdoutTruncated }))`);
    assert(utf8Four.ok && utf8Four.truncated && !utf8Four.bad && utf8Four.text === 'a' + '😀'.repeat(16383),
      `4-byte UTF-8 boundary was cut incorrectly: ${JSON.stringify({ ok: utf8Four.ok, truncated: utf8Four.truncated, bad: utf8Four.bad, length: utf8Four.text.length })}`);
    const mixedChannels = await cdp.evaluate(`window.api.runExecute({ language: 'javascript', code: 'process.stdout.write("a".repeat(65536));process.stderr.write("b".repeat(65537));process.exitCode=7', input: '' }).then(r => ({ ok: r.ok, exitCode: r.exitCode, outLength: r.stdout.length, errLength: r.stderr.length, outTruncated: r.stdoutTruncated, errTruncated: r.stderrTruncated }))`);
    assert(mixedChannels.ok && mixedChannels.exitCode === 7 && mixedChannels.outLength === 65536 && mixedChannels.errLength === 65536 && mixedChannels.outTruncated === false && mixedChannels.errTruncated === true,
      `per-channel truncation flags wrong on failing process: ${JSON.stringify(mixedChannels)}`);

    stage = 'nonzero-truncated-is-an-error-not-a-warning';
    await setCode('process.stdout.write("f".repeat(65537));process.exitCode=7', 'javascript');
    out = await runAndWait('failing truncated output run');
    s = out.ui;
    assert(s.state === 'error', `nonzero exit with truncated output must keep failure terminal state: ${JSON.stringify({ state: s.state, stateText: s.stateText })}`);
    assert(s.stateText.includes('失败') && s.stateText.includes('输出已截断') && s.stateText.includes('退出码 7'),
      `nonzero truncated state text did not expose both failure and truncation: ${JSON.stringify(s.stateText)}`);
    assert(!s.stdoutBadgeHidden && s.messageKind === 'error' && s.message.includes('只保留前面的内容') && s.message.includes('退出码 7'),
      `nonzero truncated explanation did not keep both signals: ${JSON.stringify({ type: typeof s.message, messageKind: s.messageKind, message: s.message, outBadge: s.stdoutBadgeHidden })}`);
    assert(!s.resultsHidden && s.stdout.length === 65536 && s.metaHidden === false, 'nonzero truncated output lost its partial result');

    stage = 'real-timeout-kills-process-tree';
    const timeoutCode = [
      "const { spawn } = require('child_process');",
      "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      "console.log('D5_TIMEOUT_PIDS=' + process.pid + ',' + child.pid);",
      "setInterval(() => {}, 1000);",
    ].join('\n');
    await setCode(timeoutCode, 'javascript');
    const timeoutStart = Date.now();
    out = await runAndWait('timeout result', 16000);
    const timeoutElapsed = Date.now() - timeoutStart;
    s = out.ui;
    assert(s.state === 'timeout' && s.stateText === '运行超时 · 已终止', `timeout state wrong: ${JSON.stringify({ state: s.state, text: s.stateText })}`);
    assert(timeoutElapsed >= 7700 && timeoutElapsed < 15000, `timeout fired at wrong time/did not terminate: ${timeoutElapsed}ms`);
    assert(!s.messageHidden && s.messageKind === 'warn' && s.message.includes('运行超过 8 秒') && s.message.includes('已终止本地进程及子进程') && s.message.includes('终止前已捕获的输出'), `timeout explanation wrong: ${JSON.stringify(s.message)}`);
    assert(!s.resultsHidden && s.metaHidden === false && s.meta.includes('Node.js') && s.stopHidden && s.stopText === '停止运行', 'timeout result/meta/controls wrong');
    const pids = (/D5_TIMEOUT_PIDS=(\d+),(\d+)/.exec(s.stdout) || []).slice(1).map(Number);
    assert(pids.length === 2 && pids[0] > 0 && pids[1] > 0 && pids[0] !== pids[1], `timeout did not preserve partial output with process IDs: ${JSON.stringify(s.stdout)}`);
    await waitFor(() => !pidAlive(pids[0]) && !pidAlive(pids[1]), 3500, 'timed-out process tree still alive');

    if (process.env.CODELENS_D5_SCREENSHOT) {
      await cdp.send('Page.bringToFront');
      await sleep(3800);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const dest = path.resolve(root, process.env.CODELENS_D5_SCREENSHOT);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + dest);
    }

    stage = 'stop-button-cancels-and-recovers';
    const cancelCode = [
      "console.log('D5_CANCEL_PID=' + process.pid);",
      "setInterval(() => {}, 1000);",
    ].join('\n');
    await setCode(cancelCode, 'javascript');
    const cancelStart = Date.now();
    await clickRun();
    await waitFor(async () => (await cdp.evaluate(STATUS)).state === 'running', 3000, 'cancel run started');
    await sleep(350);
    const running = await cdp.evaluate(UI);
    assert(running.btnDisabled && !running.stopHidden && running.stopText === '停止运行' && running.stopDisabled === false, `running controls wrong: ${JSON.stringify(running)}`);
    await cdp.evaluate(`document.getElementById('btnRunStop').click()`);
    await waitFor(async () => (await cdp.evaluate(STATUS)).stopText === '正在停止…' || (await cdp.evaluate(STATUS)).state === 'cancelled', 2000, 'stopping feedback');
    const cancelledDone = await waitDone('cancel result');
    const cancelElapsed = Date.now() - cancelStart;
    s = await cdp.evaluate(UI);
    assert(s.state === 'cancelled' && s.stateText === '已停止运行' && cancelElapsed < 6500, `cancel state/time wrong: ${JSON.stringify({ state: s.state, text: s.stateText, elapsed: cancelElapsed })}`);
    assert(!s.messageHidden && s.message.includes('运行已取消') && s.resultsHidden === false && s.metaHidden === false && s.stopHidden && !cancelledDone.btnDisabled, `cancel explanation/controls wrong: ${JSON.stringify(s)}`);
    const cancelPid = parsePid(s.stdout, 'D5_CANCEL_PID');
    assert(cancelPid > 0, `cancel did not keep partial output: ${JSON.stringify(s.stdout)}`);
    await waitFor(() => !pidAlive(cancelPid), 3000, 'cancelled process still alive');
    await setCode('console.log("D5_FIRST_OUTPUT")', 'javascript');
    out = await runAndWait('normal JS after cancel');
    s = out.ui;
    assert(s.state === 'success' && s.stdout === 'D5_FIRST_OUTPUT\n', 'normal run after cancel did not recover');

    stage = 'edit-during-run-discards-old-result';
    const staleCode = [
      "console.log('D5_STALE_OUTPUT');",
      "setInterval(() => {}, 1000);",
    ].join('\n');
    await setCode(staleCode, 'javascript');
    await clickRun();
    await waitFor(async () => (await cdp.evaluate(STATUS)).state === 'running', 3000, 'stale run started');
    await sleep(300);
    const newCode = 'console.log("D5_FRESH_OUTPUT")';
    await setCode(newCode, 'javascript');
    s = await cdp.evaluate(UI);
    assert(s.state === 'stale' && s.stateText.includes('当前文档已更改') && s.stateText.includes('旧运行已取消'), `editing active run did not mark stale: ${JSON.stringify(s)}`);
    assert(s.resultsHidden && s.metaHidden && s.stopHidden && !s.btnDisabled && !s.messageHidden && s.message.includes('旧运行已失效') && s.message.includes('不会显示在新文档中'), `stale run remained visible/controllable: ${JSON.stringify(s)}`);
    await sleep(500);
    s = await cdp.evaluate(UI);
    assert(s.resultsHidden && s.stdout === 'D5_FIRST_OUTPUT\n', 'late old result overwrote new document UI');
    out = await runAndWait('fresh run after edit');
    s = out.ui;
    assert(s.state === 'success' && s.stdout === 'D5_FRESH_OUTPUT\n' && !s.stdout.includes('D5_STALE_OUTPUT') && s.messageHidden, `fresh run leaked stale result: ${JSON.stringify(s)}`);

    stage = 'reanalyze-without-normalization-keeps-result';
    await setCode('console.log("D5_STABLE")', 'javascript');
    out = await runAndWait('stable run before reanalyze');
    assert(out.ui.state === 'success' && out.ui.stdout === 'D5_STABLE\n', 'stable run before reanalyze failed');
    await cdp.evaluate(`document.getElementById('btnAnalyze').click()`);
    await waitFor(async () => (await cdp.evaluate(`window.__codelens.state.busy`)) === false, 6000, 'stable reanalyze done');
    await sleep(100);
    s = await cdp.evaluate(UI);
    assert(s.state === 'success' && !s.resultsHidden && s.stdout === 'D5_STABLE\n' && s.messageHidden, `reanalyzing unchanged code discarded a valid result: ${JSON.stringify(s)}`);

    stage = 'parse-normalization-clears-result-and-unsupported-recovers';
    await setCode('console.log("D5_NORMALIZE")\t\t', 'javascript');
    out = await runAndWait('pre-normalize run');
    assert(out.ui.state === 'success', 'pre-normalize run failed');
    await cdp.evaluate(`document.getElementById('btnAnalyze').click()`);
    await waitFor(async () => (await cdp.evaluate(`({ busy: window.__codelens.state.busy, code: window.__codelens.state.code })`)).busy === false, 6000, 'reanalyze done');
    await sleep(100);
    s = await cdp.evaluate(UI);
    assert(s.state === 'idle' && s.resultsHidden && s.message.includes('上次运行结果已清除'), `parse normalization kept stale result: ${JSON.stringify(s)}`);

    stage = 'concurrent-limit-and-request-id';
    await cdp.evaluate(`(() => {
      const code = 'setInterval(() => {}, 1000)';
      window.__d5Runs = [1, 2, 3].map((i) => window.api.runExecute({ requestId: 'd5-concurrent-' + i, language: 'javascript', code, input: '' }));
    })()`);
    await sleep(350);
    const duplicate = await cdp.evaluate(`window.api.runExecute({ requestId: 'd5-concurrent-1', language: 'javascript', code: 'setInterval(() => {}, 1000)', input: '' })`);
    assert(duplicate.ok === false && duplicate.code === 'RUN_IN_PROGRESS', `duplicate request id not rejected: ${JSON.stringify(duplicate)}`);
    const fourth = await cdp.evaluate(`window.api.runExecute({ requestId: 'd5-concurrent-4', language: 'javascript', code: 'setInterval(() => {}, 1000)', input: '' })`);
    assert(fourth.ok === false && fourth.code === 'TOO_MANY_RUNS' && fourth.message.includes('上限（3 个）'), `fourth active run not rejected: ${JSON.stringify(fourth)}`);
    const invalidId = await cdp.evaluate(`window.api.runExecute({ requestId: 'bad id!', language: 'javascript', code: 'console.log(1)', input: '' })`);
    assert(invalidId.ok === false && invalidId.code === 'INVALID_REQUEST', `bad request id accepted: ${JSON.stringify(invalidId)}`);
    const cancelResponses = await cdp.evaluate(`Promise.all([1, 2, 3].map((i) => window.api.runCancel('d5-concurrent-' + i)))`);
    assert(cancelResponses.every((r) => r.ok), `parallel cancels failed: ${JSON.stringify(cancelResponses)}`);
    const parallelResults = await cdp.evaluate(`Promise.all(window.__d5Runs).then(rs => rs.map(r => ({ ok: r.ok, code: r.code })))`);
    assert(parallelResults.every((r) => r.ok === false && r.code === 'CANCELLED'), `parallel runs did not cancel: ${JSON.stringify(parallelResults)}`);
    const freed = await cdp.evaluate(`window.api.runExecute({ requestId: 'd5-concurrent-after', language: 'javascript', code: 'console.log("D5_FREE")', input: '' }).then(r => ({ ok: r.ok, stdout: r.stdout }))`);
    assert(freed.ok && freed.stdout === 'D5_FREE\n', `slots not released after cancels: ${JSON.stringify(freed)}`);
    const notRunning = await cdp.evaluate(`window.api.runCancel('d5-never-existed')`);
    assert(notRunning.ok === false && notRunning.code === 'NOT_RUNNING', `cancel unknown did not return NOT_RUNNING: ${JSON.stringify(notRunning)}`);
    await sleep(200);
    out = await runAndWait('UI run after direct concurrency tests');
    assert(out.ui.state === 'success' && out.ui.stdout === 'D5_NORMALIZE\n', `UI not recovered after concurrency tests: ${JSON.stringify(out.ui)}`);

    await sleep(150);
    assert(state.errors.length === 0, `page exceptions: ${state.errors.join(' | ')}`);
    assert(state.consoleErrors.length === 0, `console errors: ${state.consoleErrors.join(' | ')}`);
    await cleanupInstance(state);
    state = null;

    stage = 'missing-python-runtime-is-explicit';
    const systemPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
    missingState = await launchInstance({ pathValue: systemPath });
    const mcdp = missingState.cdp;
    const missingInfo = await mcdp.evaluate('window.api.runInfo()');
    assert(missingInfo.runtimes.python.available === false, `test environment still exposes Python with trimmed PATH: ${JSON.stringify(missingInfo.runtimes)}`);
    assert(missingInfo.runtimes.javascript.available === true, 'Node runtime should still be available');
    await mcdp.evaluate(`document.querySelector('#rightTabs .tab[data-tab="run"]').click()`);
    await mcdp.evaluate(`(() => {
      const c = window.__codelens;
      if (c.state.srcMode !== 'edit') document.getElementById('btnEdit').click();
      const sel = document.getElementById('langSelect');
      sel.value = 'python'; sel.dispatchEvent(new Event('change', { bubbles: true }));
      const ta = document.getElementById('codeInput');
      ta.value = 'print("D5_NO_RUNTIME")';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    s = await waitFor(async () => {
      const now = await mcdp.evaluate(UI);
      return now.state === 'unavailable' && now.message.includes('未检测到本地 Python 3') ? now : null;
    }, 5000, 'missing runtime preflight state');
    assert(s.resultsHidden && s.metaHidden && s.messageKind === 'warn' && s.message.includes('本次没有执行代码'), `missing runtime preflight wrong: ${JSON.stringify(s)}`);
    await mcdp.evaluate(`document.getElementById('btnRunCode').click()`);
    s = await waitFor(async () => {
      const now = await mcdp.evaluate(UI);
      return now.btnDisabled === false && now.state === 'unavailable' && now.stateText === '运行时不可用' ? now : null;
    }, 5000, 'missing runtime click handled');
    assert(s.resultsHidden && s.metaHidden && s.message.includes('未检测到本地 Python 3') && s.message.includes('本次没有执行代码'), `missing runtime click faked result: ${JSON.stringify(s)}`);
    const missingDirect = await mcdp.evaluate(`window.api.runExecute({ language: 'python', code: 'print(1)', input: '' })`);
    assert(missingDirect.ok === false && missingDirect.code === 'RUNTIME_UNAVAILABLE' && !('stdout' in missingDirect), `main did not reject unavailable runtime cleanly: ${JSON.stringify(missingDirect)}`);
    await mcdp.evaluate(`(() => {
      const sel = document.getElementById('langSelect');
      sel.value = 'javascript'; sel.dispatchEvent(new Event('change', { bubbles: true }));
      const ta = document.getElementById('codeInput');
      ta.value = 'console.log("D5_NODE_STILL_WORKS")';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    s = await mcdp.evaluate(UI);
    assert(s.state === 'idle' && s.resultsHidden, `switching from unavailable Python did not reset: ${JSON.stringify(s)}`);
    await mcdp.evaluate(`document.getElementById('btnRunCode').click()`);
    s = await waitFor(async () => {
      const now = await mcdp.evaluate(UI);
      return now.btnDisabled === false && now.btnText === '运行代码' && now.state === 'success' ? now : null;
    }, 12000, 'Node works without Python argument');
    assert(s.stdout === 'D5_NODE_STILL_WORKS\n' && !s.resultsHidden, `Node fallback run wrong: ${JSON.stringify(s)}`);
    await sleep(150);
    assert(missingState.errors.length === 0, `missing-runtime page exceptions: ${missingState.errors.join(' | ')}`);
    assert(missingState.consoleErrors.length === 0, `missing-runtime console errors: ${missingState.consoleErrors.join(' | ')}`);

    stage = 'cancel-during-runtime-detection-has-no-fake-output';
    await cleanupInstance(missingState);
    missingState = null;
    // 三个 Python 探测候选都存在，但对 --version 失去响应：在每次 3 秒探测超时
    // 生效前点停止，主进程尚未创建任何执行进程。
    slowProbeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-d5-slow-python-'));
    const fakePython = path.join(slowProbeDir, 'python.exe');
    fs.copyFileSync(process.execPath, fakePython);
    for (const alias of ['py.exe', 'python3.exe']) {
      try { fs.linkSync(fakePython, path.join(slowProbeDir, alias)); }
      catch { fs.copyFileSync(fakePython, path.join(slowProbeDir, alias)); }
    }
    const delayProbe = path.join(slowProbeDir, 'delay-version.js');
    fs.writeFileSync(delayProbe, "if (process.argv.includes('--version')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 12000);\n", 'utf8');
    missingState = await launchInstance({
      pathValue: slowProbeDir + path.delimiter + systemPath,
      envExtras: { NODE_OPTIONS: '--require ' + delayProbe },
    });
    const slowCdp = missingState.cdp;
    await slowCdp.evaluate(`document.querySelector('#rightTabs .tab[data-tab="run"]').click()`);
    await slowCdp.evaluate(`(() => {
      const c = window.__codelens;
      if (c.state.srcMode !== 'edit') document.getElementById('btnEdit').click();
      const sel = document.getElementById('langSelect');
      sel.value = 'python'; sel.dispatchEvent(new Event('change', { bubbles: true }));
      const ta = document.getElementById('codeInput');
      ta.value = 'print("D5_NEVER_STARTED")';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await slowCdp.evaluate(`document.getElementById('btnRunCode').click()`);
    await waitFor(async () => (await slowCdp.evaluate(STATUS)).state === 'running', 3000, 'detection-pending run entered running state');
    const beforeCancel = await slowCdp.evaluate(UI);
    assert(!beforeCancel.stopHidden && beforeCancel.stopDisabled === false, 'stop was not available during runtime detection');
    await slowCdp.evaluate(`document.getElementById('btnRunStop').click()`);
    await waitFor(async () => (await slowCdp.evaluate(STATUS)).btnDisabled === false, 20000, 'prestart cancellation settled');
    s = await slowCdp.evaluate(UI);
    assert(s.state === 'cancelled' && s.stateText === '已停止运行', `prestart cancel terminal wrong: ${JSON.stringify({ state: s.state, stateText: s.stateText })}`);
    assert(s.resultsHidden && s.metaHidden && s.emptyHidden, `prestart cancel exposed output cards/meta/empty placeholder: ${JSON.stringify({ resultsHidden: s.resultsHidden, metaHidden: s.metaHidden, emptyHidden: s.emptyHidden })}`);
    assert(s.message.includes('运行已取消') && s.message.includes('本地进程尚未启动') && s.message.includes('没有可显示的输出') && s.messageKind === 'warn',
      `prestart cancel explanation wrong: ${JSON.stringify({ messageKind: s.messageKind, message: s.message })}`);
    assert(s.stopHidden && s.stdout === '' && s.meta === '' && s.messageHidden === false, 'prestart cancel left stale controls/output/meta');
    await sleep(150);
    assert(missingState.errors.length === 0, `prestart-cancel page exceptions: ${missingState.errors.join(' | ')}`);
    assert(missingState.consoleErrors.length === 0, `prestart-cancel console errors: ${missingState.consoleErrors.join(' | ')}`);

    console.log(`[pass] Day 5 run boundaries: Node.js ${info.runtimes.javascript.version}; inclusive limits/nonzero+truncated/UTF-8 boundary/prestart-cancel/empty/oversize/truncated/timeout(kill tree ${pids.join(',')})/cancel/stale-result/3-concurrency/missing-Python preflight; timeout=${timeoutElapsed}ms cancel=${cancelElapsed}ms`);
  } catch (err) {
    recordFailure(err);
  } finally {
    await cleanupInstance(state);
    await cleanupInstance(missingState);
    if (slowProbeDir) {
      for (let i = 0; i < 8; i++) {
        try { fs.rmSync(slowProbeDir, { recursive: true, force: true }); break; } catch { await sleep(250); }
      }
    }
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
