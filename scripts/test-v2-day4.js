/* Day 4 验收测试：隔离 Electron 用户目录，真实启动本地 Node.js 与 Python 进程。
 * 运行：node scripts/test-v2-day4.js
 * 不读取真实密钥、不访问外网；只执行测试内固定的两语言样例。
 */
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d4-'));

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
    await sleep(60);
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

const UI = `(() => {
  const q = (id) => document.getElementById(id);
  const st = window.__codelens.state;
  return {
    activeTab: st.activeTab,
    code: st.code,
    lang: st.lang,
    codeInput: q('codeInput').value,
    codeHash: window.CodeLensHost.hash(st.code),
    state: q('runState').dataset.state,
    stateText: q('runStateText').textContent,
    stdout: q('runStdout').textContent,
    stderr: q('runStderr').textContent,
    resultsHidden: q('runResults').hidden,
    stdoutCardHidden: q('runStdoutCard').hidden,
    stderrCardHidden: q('runStderrCard').hidden,
    messageHidden: q('runMessage').hidden,
    message: q('runMessage').textContent,
    emptyHidden: q('runEmpty').hidden,
    meta: q('runMeta').textContent,
    metaHidden: q('runMeta').hidden,
    langPill: q('runLangPill').textContent,
    runtimePill: q('runRuntimePill').textContent,
    btnDisabled: q('btnRunCode').disabled,
    btnText: q('runBtnText').textContent,
    stdin: q('runStdin').value,
    stdoutClass: q('runStdout').className,
    stderrClass: q('runStderr').className,
    stdoutCardClass: q('runStdoutCard').className,
    stderrCardClass: q('runStderrCard').className,
  };
})()`;

async function main() {
  if (!fs.existsSync(electron)) throw new Error(`Electron not found: ${electron}`);
  const port = await getFreePort();
  const env = { ...process.env, CODELENS_DISABLE_AI: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [root, `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let spawnLog = '';
  child.stdout.on('data', (d) => { spawnLog += String(d); });
  child.stderr.on('data', (d) => { spawnLog += String(d); });
  let childExit = null;
  child.once('exit', (code, signal) => { childExit = { code, signal }; });
  let cdp = null;
  const errors = [];
  const consoleErrors = [];
  let stage = 'boot';
  try {
    const targets = await waitFor(async () => {
      if (childExit) throw new Error(`Electron exited early: ${spawnLog.slice(-1200)}`);
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      return list.filter((t) => t.type === 'page');
    }, 20000, 'Electron page target');
    const page = targets.find((t) => /src[\\/]+index\.html/.test(t.url || '')) || targets[0];
    cdp = new Cdp(page.webSocketDebuggerUrl);
    await cdp.open();
    cdp.ws.addEventListener('message', (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        errors.push(d.exception && d.exception.description ? d.exception.description : d.text);
      }
      if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'assert')) {
        consoleErrors.push((msg.params.args || []).map((arg) => (
          arg.value !== undefined ? String(arg.value) : (arg.description || arg.type)
        )).join(' '));
      }
    });
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await waitFor(() => cdp.evaluate('!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready)'), 20000, 'app ready');
    const boot = await cdp.evaluate(`(() => ({
      hasV2: !!window.CodeLensV2,
      hasRunInfo: typeof window.api.runInfo === 'function',
      hasRunExecute: typeof window.api.runExecute === 'function',
      hasTab: !!document.getElementById('tab-run'),
      hasKey: !!window.__codelens.state.config.hasKey,
    }))()`);
    assert(boot.hasV2 && boot.hasRunInfo && boot.hasRunExecute && boot.hasTab && !boot.hasKey, `bad isolated boot: ${JSON.stringify(boot)}`);

    stage = 'runtime-info';
    const info = await cdp.evaluate('window.api.runInfo()');
    assert(info && info.supported.includes('python') && info.supported.includes('javascript'), `supported runtimes wrong: ${JSON.stringify(info)}`);
    assert(info.runtimes.javascript.available && /^\d+\.\d+/.test(info.runtimes.javascript.version), `Node runtime unavailable: ${JSON.stringify(info.runtimes)}`);
    assert(info.runtimes.python.available && /^3\.\d+/.test(info.runtimes.python.version), `Python 3 runtime unavailable: ${JSON.stringify(info.runtimes)}`);
    const nodeVersion = info.runtimes.javascript.version;
    const pythonVersion = info.runtimes.python.version;

    stage = 'open-panel';
    await cdp.evaluate(`(async () => { const c = window.__codelens; c.loadSample(0); await c.runAnalyze(); })()`);
    await cdp.evaluate(`document.querySelector('#rightTabs .tab[data-tab="run"]').click()`);
    await waitFor(() => cdp.evaluate(`window.__codelens.state.activeTab === 'run' && document.getElementById('tab-run').classList.contains('active')`), 3000, 'run tab active');
    await waitFor(() => cdp.evaluate(`document.getElementById('runRuntimePill').textContent.includes(${JSON.stringify(pythonVersion)})`), 6000, 'runtime identity');
    let s = await cdp.evaluate(UI);
    assert(s.state === 'idle' && s.stateText === '尚未运行' && s.btnDisabled === false && s.btnText === '运行代码', `idle controls wrong: ${JSON.stringify(s)}`);
    assert(s.resultsHidden && !s.emptyHidden && s.messageHidden && s.metaHidden, 'initial run panel is not empty');
    assert(s.langPill === 'Python' && s.runtimePill.includes(pythonVersion), `Python identity not shown: ${JSON.stringify(s)}`);

    const setCode = async (code, expectedLanguage, language = 'auto') => {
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
      await sleep(70);
      const detected = await cdp.evaluate(`window.__codelens.state.lang === 'auto' ? window.CodeLensLang.detect(window.__codelens.state.code).id : window.__codelens.state.lang`);
      assert((await cdp.evaluate('window.__codelens.state.code')) === code, 'editor input did not update application code');
      assert(detected === expectedLanguage, `expected ${expectedLanguage}, detected ${detected}`);
    };
    const run = async (stdin, label) => {
      if (stdin !== undefined) {
        await cdp.evaluate(`(() => { document.getElementById('runStdin').value = ${JSON.stringify(stdin)}; })()`);
      }
      await cdp.evaluate(`document.getElementById('btnRunCode').click()`);
      return waitFor(async () => {
        const now = await cdp.evaluate(UI);
        return now.btnDisabled === false && now.btnText === '运行代码' ? now : null;
      }, 15000, label);
    };

    stage = 'javascript-real-output-and-stderr-separation';
    const jsCode = [
      "const fs = require('fs');",
      "const raw = fs.readFileSync(0, 'utf8').trim();",
      "const nums = raw.split(/\\s+/).map(Number).sort((a, b) => a - b);",
      "console.log('JS真实输出 ' + nums.join(','));",
      "console.log('Node ' + process.version);",
      "console.error('JS警告通道：这是一条标准错误');",
    ].join('\n');
    await setCode(jsCode, 'javascript');
    const jsHashBefore = await cdp.evaluate('window.CodeLensHost.hash(window.__codelens.state.code)');
    s = await run('5 1 3', 'JavaScript run finished');
    assert(s.state === 'success' && s.stateText === '运行完成 · 退出码 0', `JS success state wrong: ${JSON.stringify(s)}`);
    assert(s.stdout === `JS真实输出 1,3,5\nNode v${nodeVersion}\n`, `JS stdout wrong: ${JSON.stringify(s.stdout)}`);
    assert(s.stderr === 'JS警告通道：这是一条标准错误\n', `JS stderr wrong: ${JSON.stringify(s.stderr)}`);
    assert(!s.resultsHidden && !s.stdoutCardHidden && !s.stderrCardHidden && s.messageHidden && !s.metaHidden, 'JS result panels wrong');
    assert(s.meta.includes('Node.js') && s.meta.includes(nodeVersion) && /ms|s$/.test(s.meta), `JS meta wrong: ${s.meta}`);
    assert(!s.stdoutClass.includes('is-placeholder') && s.stderrCardClass.includes('has-content'), 'JS output channel styling wrong');
    assert(s.langPill === 'JavaScript' && s.runtimePill.includes(nodeVersion), `JS identity wrong: ${JSON.stringify(s)}`);
    assert((await cdp.evaluate('window.__codelens.state.code')) === jsCode && (await cdp.evaluate('window.CodeLensHost.hash(window.__codelens.state.code)')) === jsHashBefore, 'JS run modified editor code');
    assert((await cdp.evaluate(`document.getElementById('codeInput').value`)) === jsCode, 'JS run modified editor textarea');
    if (process.env.CODELENS_D4_SCREENSHOT) {
      await cdp.send('Page.bringToFront');
      await sleep(4000);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const out = path.resolve(root, process.env.CODELENS_D4_SCREENSHOT);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + out);
    }

    stage = 'python-real-output-and-utf8-stdin';
    const pyCode = [
      'import sys',
      'name = input().strip()',
      'nums = [int(x) for x in input().split()]',
      'nums.sort(reverse=True)',
      'print(f"你好，{name}：" + ",".join(map(str, nums)))',
      'print("Python " + sys.version.split()[0])',
    ].join('\n');
    await setCode(pyCode, 'python');
    s = await run('码镜\n3 1 2\n', 'Python run finished');
    assert(s.state === 'success' && s.stateText === '运行完成 · 退出码 0', `Python success state wrong: ${JSON.stringify(s)}`);
    assert(s.stdout.replace(/\r\n/g, '\n') === `你好，码镜：3,2,1\nPython ${pythonVersion}\n`, `Python stdout/UTF-8 wrong: ${JSON.stringify(s.stdout)}`);
    assert(s.stderr === '（没有标准错误）' && s.stderrClass.includes('is-placeholder'), `Python empty stderr placeholder wrong: ${JSON.stringify(s.stderr)}`);
    assert(s.meta.includes('Python') && s.meta.includes(pythonVersion), `Python meta wrong: ${s.meta}`);
    assert(s.langPill === 'Python' && s.runtimePill.includes(pythonVersion), `Python identity wrong after language switch: ${JSON.stringify(s)}`);
    assert(!s.stdoutClass.includes('is-placeholder') && !s.stderrCardClass.includes('has-content'), 'Python output channel styling wrong');
    assert((await cdp.evaluate('window.__codelens.state.code')) === pyCode, 'Python run modified editor code');

    stage = 'python-nonzero-exit-keeps-channels-separate';
    await cdp.evaluate(`document.getElementById('btnRunClearInput').click()`);
    s = await cdp.evaluate(UI);
    assert(s.stdin === '', 'clear input button did not clear stdin');
    const pyErrorCode = [
      'print("执行前的真实输出")',
      'raise ValueError("D4真实错误")',
    ].join('\n');
    // 很短的错误样例不足以让启发式识别出 Python；模拟用户在语言下拉框显式选择 Python。
    await setCode(pyErrorCode, 'python', 'python');
    s = await run(undefined, 'Python error run finished');
    assert(s.state === 'error' && s.stateText === '运行结束 · 退出码 1', `Python error state wrong: ${JSON.stringify(s)}`);
    assert(s.stdout.replace(/\r\n/g, '\n') === '执行前的真实输出\n', `Python error stdout mixed or wrong: ${JSON.stringify(s.stdout)}`);
    assert(s.stderr.includes('Traceback (most recent call last)') && s.stderr.includes('ValueError: D4真实错误'), `Python stderr traceback missing: ${JSON.stringify(s.stderr)}`);
    assert(!s.stderr.includes('执行前的真实输出'), 'stdout leaked into stderr');
    assert(!s.stdout.includes('Traceback'), 'stderr leaked into stdout');
    assert(!s.resultsHidden && s.stderrCardClass.includes('has-content') && !s.stdoutClass.includes('is-placeholder'), 'Python error panels not both visible');
    assert((await cdp.evaluate('window.__codelens.state.code')) === pyErrorCode, 'failed Python run modified editor code');

    stage = 'javascript-explicit-exit-code';
    const jsExitCode = [
      'console.log("退出前输出");',
      'console.error("退出前的标准错误");',
      'process.exit(7);',
    ].join('\n');
    await setCode(jsExitCode, 'javascript');
    s = await run(undefined, 'JS exit 7 finished');
    assert(s.state === 'error' && s.stateText === '运行结束 · 退出码 7', `JS exit 7 state wrong: ${JSON.stringify(s)}`);
    assert(s.stdout === '退出前输出\n' && s.stderr === '退出前的标准错误\n', `JS exit 7 channels wrong: ${JSON.stringify({ stdout: s.stdout, stderr: s.stderr })}`);

    stage = 'javascript-syntax-error';
    const broken = 'const broken = ;';
    await setCode(broken, 'javascript');
    s = await run(undefined, 'JS syntax error finished');
    assert(s.state === 'error' && s.stateText === '运行结束 · 退出码 1', `JS syntax state wrong: ${JSON.stringify(s)}`);
    assert(s.stdout === '（没有标准输出）' && s.stdoutClass.includes('is-placeholder'), `Syntax error stdout should be empty: ${JSON.stringify(s.stdout)}`);
    assert(s.stderr.includes('SyntaxError'), `Syntax error missing from stderr: ${JSON.stringify(s.stderr)}`);
    assert((await cdp.evaluate('window.__codelens.state.code')) === broken, 'syntax error run modified editor code');

    stage = 'unsupported-language';
    const javaCode = 'public class Main {\n  public static void main(String[] args) {\n    System.out.println("not run");\n  }\n}';
    await setCode(javaCode, 'java');
    await waitFor(async () => (await cdp.evaluate(UI)).state === 'unavailable', 3000, 'unsupported language notice');
    s = await cdp.evaluate(UI);
    assert(s.langPill === 'Java' && s.message.includes('仅支持 Python 和 JavaScript') && !s.messageHidden, `unsupported language notice wrong: ${JSON.stringify(s)}`);
    assert(s.resultsHidden && s.metaHidden && s.btnDisabled === false, 'unsupported language left old results visible');
    await cdp.evaluate(`document.getElementById('btnRunCode').click()`);
    s = await waitFor(async () => {
      const now = await cdp.evaluate(UI);
      return now.btnDisabled === false && now.state === 'unavailable' && now.message.includes('仅支持 Python 和 JavaScript') ? now : null;
    }, 5000, 'unsupported language handled');
    assert(s.resultsHidden && s.metaHidden && s.messageHidden === false, `unsupported run exposed output/meta: ${JSON.stringify(s)}`);
    const directUnsupported = await cdp.evaluate(`window.api.runExecute({ language: 'java', code: 'System.out.println(1);', input: '' })`);
    assert(directUnsupported && directUnsupported.ok === false && directUnsupported.code === 'UNSUPPORTED_LANGUAGE', `main did not reject unsupported language: ${JSON.stringify(directUnsupported)}`);
    assert(!('stdout' in directUnsupported) && !('stderr' in directUnsupported), 'unsupported response looked like executed output');
    assert((await cdp.evaluate('window.__codelens.state.code')) === javaCode, 'unsupported run modified editor code');

    await sleep(120);
    assert(errors.length === 0, `page exceptions: ${errors.join(' | ')}`);
    assert(consoleErrors.length === 0, `console errors: ${consoleErrors.join(' | ')}`);
    console.log(`[pass] Day 4 real execution: Node.js ${nodeVersion} + Python ${pythonVersion}; stdin/stdout/stderr, exit 0/1/7, syntax failure, unsupported language, editor unchanged`);
  } catch (err) {
    console.error(`[FAIL:${stage}] ${err.message}`);
    if (errors.length) console.error('page exceptions:\n' + errors.join('\n'));
    if (consoleErrors.length) console.error('console errors:\n' + consoleErrors.join('\n'));
    if (spawnLog.trim()) console.error('electron log tail:\n' + spawnLog.slice(-3000));
    process.exitCode = 1;
  } finally {
    if (cdp) cdp.close();
    if (child.pid) {
      try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000 }); } catch {}
    }
    await sleep(300);
    for (let i = 0; i < 8; i++) {
      try { fs.rmSync(userData, { recursive: true, force: true }); break; } catch { await sleep(250); }
    }
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
