/* Day 1 冒烟测试：在隔离的 Electron 用户目录中启动真实应用，通过 CDP 验证步骤导航/折叠/反向定位。
 * 运行：node scripts/test-v2-day1.js
 * 不读取用户配置、不调用 AI、不会修改真实数据。
 */
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d1-'));

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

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
    } catch (err) {
      lastError = err;
    }
    await sleep(200);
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
      this.ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      this.ws.addEventListener('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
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
    let res;
    try {
      res = await Promise.race([
        this.send('Runtime.evaluate', {
          expression,
          awaitPromise: true,
          returnByValue: true,
          userGesture: true,
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('CDP evaluate timeout (renderer may be blocked)')), 10000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (res.exceptionDetails) {
      throw new Error(`page error: ${res.exceptionDetails.text} ${(res.exceptionDetails.exception || {}).description || ''}`);
    }
    return res.result ? res.result.value : undefined;
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

async function main() {
  if (!fs.existsSync(electron)) throw new Error(`Electron not found: ${electron}`);
  const stage = (name) => console.log(`[stage] ${name}`);

  const port = await getFreePort();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(
    electron,
    [root, `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`],
    { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  let spawnLog = '';
  child.stdout.on('data', (d) => { spawnLog += String(d); });
  child.stderr.on('data', (d) => { spawnLog += String(d); });
  let childExit = null;
  child.once('exit', (code, signal) => {
    childExit = { code, signal };
  });

  let cdp = null;
  try {
    const targets = await waitFor(async () => {
      if (childExit) {
        throw new Error(`Electron exited (code=${childExit.code}, signal=${childExit.signal}): ${spawnLog.trim().slice(-2000)}`);
      }
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      return list.filter((t) => t.type === 'page');
    }, 20000, 'Electron page target');
    const page = targets.find((t) => /src[\\/]+index\.html/.test(t.url || '')) || targets[0];
    cdp = new Cdp(page.webSocketDebuggerUrl);
    await cdp.open();
    const errors = [];
    const consoleErrors = [];
    cdp.ws.addEventListener('message', (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        errors.push(d.exception && d.exception.description ? d.exception.description : d.text);
      }
      if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'assert')) {
        const text = (msg.params.args || []).map((arg) => (
          arg.value !== undefined ? String(arg.value) : (arg.description || arg.type)
        )).join(' ');
        consoleErrors.push(text);
      }
    });
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');

    stage('wait app ready');
    await waitFor(async () => cdp.evaluate('!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready)'), 20000, 'app ready');
    const boot = await cdp.evaluate(`(() => {
      const c = window.__codelens;
      return { hasV2: !!window.CodeLensV2, hasHost: !!window.CodeLensHost, hasKey: !!(c.state.config && c.state.config.hasKey) };
    })()`);
    assert(boot.hasV2 && boot.hasHost, 'v2/host not initialized');
    assert(!boot.hasKey, 'test must run without API key');
    stage('load sample + render fake explanation');

    const local = await cdp.evaluate(`(async () => {
      const c = window.__codelens;
      c.loadSample(0);
      await c.runAnalyze();
      const before = {
        status: c.state.explain.status,
        ai: c.state.explain.ai,
        length: String(c.state.explain.content || '').length,
        steps: document.querySelectorAll('#explainContent .explain-step').length,
      };
      c.setTab('explain');
      const content = [
        '## 函数整体功能',
        '这段代码对列表做冒泡排序，返回排序后的列表。',
        '',
        '## 执行流程',
        '1. 第 3 行：用 len(nums) 计算列表长度，保存到变量 n。',
        '2. 第 4 行：外层循环遍历每一轮。',
        '3. 第 5 行：把 swapped 设为 False。',
        '4. 第 8 行：交换相邻的两个元素。',
      ].join('\\n');
      c.state.explain.content = content;
      c.state.explain.status = 'idle';
      c.state.explain.target = 'overall';
      c.state.explain.ai = false;
      c.state.activeLine = 0;
      window.CodeLensHost.renderExplain();
      return before;
    })()`);
    assert(local.status === 'idle' && local.ai === false, `local explanation state wrong: ${JSON.stringify(local)}`);
    assert(local.length > 20 && local.steps > 0, `local explanation has no annotated flow steps: ${JSON.stringify(local)}`);

    let state = await cdp.evaluate(`(() => {
      const steps = Array.from(document.querySelectorAll('#explainContent .explain-step'));
      const nav = document.getElementById('explainStepNav');
      return {
        count: steps.length,
        navHidden: nav.hidden,
        label: document.getElementById('stepNavLabel').textContent,
        decorated: steps.every((s) => s.dataset.v2Decorated === '1'),
        bodies: steps.filter((s) => s.querySelector(':scope > .step-body')).length,
        hasFoldAll: !!document.getElementById('btnStepFoldAll'),
        prevDisabled: document.getElementById('btnStepPrev').disabled,
        nextDisabled: document.getElementById('btnStepNext').disabled,
      };
    })()`);
    assert(state.count === 4, `expected 4 steps, got ${state.count}`);
    assert(state.navHidden === false, 'step nav should be visible');
    assert(state.label === '步骤 0 / 4', `unexpected initial label: ${state.label}`);
    assert(state.decorated && state.bodies === 4, 'steps not decorated');
    assert(state.prevDisabled, 'prev should be disabled initially');
    assert(state.hasFoldAll, 'fold all button missing');
    stage('next');

    // next -> first step (line 3)
    await cdp.evaluate(`document.getElementById('btnStepNext').click()`);
    await sleep(80);
    state = await cdp.evaluate(`(() => {
      const c = window.__codelens;
      return {
        label: document.getElementById('stepNavLabel').textContent,
        active: document.querySelectorAll('#explainContent .explain-step.active').length,
        activeLine: c.state.activeLine,
        codeActive: (document.querySelector('.code-line.line-active') || {}).dataset?.line || '',
        codeViewHidden: document.getElementById('codeView').hidden,
      };
    })()`);
    assert(state.label === '步骤 1 / 4', `unexpected label after next: ${state.label}`);
    assert(state.active === 1 && state.activeLine === 3, `wrong active after next: ${JSON.stringify(state)}`);
    assert(String(state.codeActive) === '3', `code line 3 not highlighted: ${JSON.stringify(state)}`);
    assert(state.codeViewHidden === false, 'code view should be visible for reverse highlighting');
    if (process.env.CODELENS_D1_SCREENSHOT) {
      await sleep(400);
      await cdp.send('Page.bringToFront');
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const out = path.resolve(root, process.env.CODELENS_D1_SCREENSHOT);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
      console.log(`[evidence] screenshot: ${out}`);
    }
    stage('single fold');

    // single fold -> body hidden; then navigation should auto-expand when returning.
    await cdp.evaluate(`document.querySelector('#explainContent .explain-step .step-fold-btn').click()`);
    state = await cdp.evaluate(`(() => {
      const s = document.querySelector('#explainContent .explain-step');
      const body = s.querySelector(':scope > .step-body');
      return {
        collapsed: s.classList.contains('collapsed'),
        display: body ? getComputedStyle(body).display : '',
        foldLabel: document.getElementById('btnStepFoldAll').textContent,
        title: (s.querySelector(':scope > .step-title') || {}).textContent || '',
      };
    })()`);
    assert(state.collapsed, 'single fold failed');
    assert(state.display === 'none', 'folded body should be hidden');
    assert(state.foldLabel === '折叠全部', `unexpected fold-all label with partial fold: ${state.foldLabel}`);
    assert(state.title.includes('第 3 行'), `collapsed title should show line: ${state.title}`);
    stage('auto expand');

    // next then prev returns to first and auto-expands it
    await cdp.evaluate(`document.getElementById('btnStepNext').click()`);
    await sleep(50);
    await cdp.evaluate(`document.getElementById('btnStepPrev').click()`);
    await sleep(80);
    state = await cdp.evaluate(`(() => {
      const s = document.querySelector('#explainContent .explain-step');
      return { active: s.classList.contains('active'), collapsed: s.classList.contains('collapsed'), label: document.getElementById('stepNavLabel').textContent };
    })()`);
    assert(state.active && !state.collapsed && state.label === '步骤 1 / 4', `auto-expand failed: ${JSON.stringify(state)}`);
    stage('fold all');

    // fold all -> expand all
    await cdp.evaluate(`document.getElementById('btnStepFoldAll').click()`);
    state = await cdp.evaluate(`(() => ({
      collapsed: document.querySelectorAll('#explainContent .explain-step.collapsed').length,
      label: document.getElementById('btnStepFoldAll').textContent,
    }))()`);
    assert(state.collapsed === 4 && state.label === '展开全部', `fold all failed: ${JSON.stringify(state)}`);
    await cdp.evaluate(`document.getElementById('btnStepFoldAll').click()`);
    state = await cdp.evaluate(`(() => ({
      collapsed: document.querySelectorAll('#explainContent .explain-step.collapsed').length,
      label: document.getElementById('btnStepFoldAll').textContent,
    }))()`);
    assert(state.collapsed === 0 && state.label === '折叠全部', `expand all failed: ${JSON.stringify(state)}`);
    stage('last step');

    // navigate to the last step; next must be disabled
    for (let i = 0; i < 3; i++) {
      await cdp.evaluate(`document.getElementById('btnStepNext').click()`);
      await sleep(40);
    }
    state = await cdp.evaluate(`(() => ({
      label: document.getElementById('stepNavLabel').textContent,
      activeLine: window.__codelens.state.activeLine,
      nextDisabled: document.getElementById('btnStepNext').disabled,
      prevDisabled: document.getElementById('btnStepPrev').disabled,
    }))()`);
    assert(state.label === '步骤 4 / 4' && state.activeLine === 8, `last step failed: ${JSON.stringify(state)}`);
    assert(state.nextDisabled === true && state.prevDisabled === false, 'boundary buttons wrong');
    stage('reverse source click');

    // reverse: click source line 3, app's existing handler should activate step 1
    await cdp.evaluate(`document.querySelector('.code-line[data-line="3"]').click()`);
    await sleep(100);
    state = await cdp.evaluate(`(() => {
      const active = document.querySelector('#explainContent .explain-step.active');
      return { line: active ? active.dataset.explainLine : '', label: document.getElementById('stepNavLabel').textContent };
    })()`);
    assert(state.line === '3' && state.label === '步骤 1 / 4', `reverse jump failed: ${JSON.stringify(state)}`);
    stage('alt down');

    // Alt+Down keyboard support
    await cdp.evaluate(`document.getElementById('explainContent').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }))`);
    await sleep(80);
    state = await cdp.evaluate(`document.getElementById('stepNavLabel').textContent`);
    assert(state === '步骤 2 / 4', `Alt+Down failed: ${state}`);

    await sleep(100);
    assert(errors.length === 0, `page exceptions: ${errors.join(' | ')}`);
    assert(consoleErrors.length === 0, `console errors: ${consoleErrors.join(' | ')}`);
    console.log('Day 1 smoke test PASSED');
    console.log('Verified: no-key local explanation, 4 steps, prev/next, individual fold, fold all, auto-expand, boundary disable, reverse source-line jump, Alt+Arrow navigation, no page/console errors.');
  } finally {
    if (cdp) cdp.close();
    if (process.platform === 'win32' && child.pid) {
      // Electron 会派生多个子进程；只杀父进程可能在 Windows 留下占用用户目录的进程。
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      try { child.kill(); } catch {}
    }
    await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(3000)]);
    try { fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
    if (spawnLog.trim()) {
      // 只输出异常摘要，避免把大段 Chromium 日志刷到终端。
      const bad = spawnLog.split(/\r?\n/).filter((l) => /ERROR|Error|exception|failed/i.test(l)).slice(0, 30);
      if (bad.length) console.error('Electron stderr (filtered):\n' + bad.join('\n'));
    }
  }
}

main().catch((err) => {
  console.error('Day 1 smoke test FAILED:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
