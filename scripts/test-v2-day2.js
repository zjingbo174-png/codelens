/* Day 2 冒烟测试：隔离 Electron 用户目录 + 本机假模型服务，验证当前步骤单步问答。
 * 运行：node scripts/test-v2-day2.js
 * 不读取真实密钥、不访问外网；假服务仅监听 127.0.0.1。
 */
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d2-'));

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

function startFakeAi() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw); } catch {}
      requests.push({ url: req.url, body });
      res.on('error', () => {});
      // Day 3 sends prior history; the newest question is the final user message.
      const userText = ((body.messages || []).filter((m) => m.role === 'user').pop() || {}).content || '';
      if (userText.includes('触发失败')) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'D2_FAKE_UPSTREAM_BOOM' } }));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      });
      const chunk = (text) => res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
      if (userText.includes('慢速')) {
        chunk('慢速第一段');
        // 故意慢于用户的操作：客户端必须自行丢弃迟到增量。
        setTimeout(() => {
          if (res.destroyed || res.writableEnded) return;
          chunk('不应出现的迟到文本');
          res.write('data: [DONE]\n\n');
          res.end();
        }, 1400);
        return;
      }
      chunk('这一步');
      setTimeout(() => {
        if (res.destroyed || res.writableEnded) return;
        chunk('计算列表的长度。');
        res.write('data: [DONE]\n\n');
        res.end();
      }, 100);
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, requests, port: server.address().port }));
  });
}

const PANEL = `(() => {
  const c = window.__codelens;
  const active = document.querySelector('#explainContent .explain-step.active');
  const panel = active && active.querySelector(':scope > .step-qa');
  const q = (sel) => panel ? panel.querySelector(sel) : null;
  // Day 3 keeps completed turns per step; this legacy regression checks the latest turn.
  const answers = panel ? Array.from(panel.querySelectorAll('.step-qa-answer')) : [];
  const answer = answers[answers.length - 1] || null;
  const error = q('.step-qa-error');
  const input = q('.step-qa-input');
  const stop = q('.step-qa-stop');
  const send = q('.step-qa-send');
  return {
    activeLine: active ? active.dataset.explainLine : '',
    label: document.getElementById('stepNavLabel').textContent,
    panelCount: document.querySelectorAll('#explainContent .step-qa').length,
    allAnswers: Array.from(document.querySelectorAll('#explainContent .step-qa-answer')).map((el) => el.textContent),
    status: panel ? panel.dataset.state : '',
    source: panel ? panel.dataset.source : '',
    badge: q('.step-qa-badge') ? q('.step-qa-badge').textContent : '',
    badgeHidden: q('.step-qa-badge') ? q('.step-qa-badge').hidden : true,
    answer: answer ? answer.textContent : '',
    answerHidden: answer ? answer.hidden : true,
    answerDisplay: answer ? getComputedStyle(answer).display : '',
    error: error ? error.textContent : '',
    errorHidden: error ? error.hidden : true,
    value: input ? input.value : '',
    readOnly: input ? input.readOnly : false,
    sendDisabled: send ? send.disabled : false,
    sendText: send ? send.textContent : '',
    stopHidden: stop ? stop.hidden : true,
    aiBusy: panel ? panel.getAttribute('aria-busy') : '',
    activeLineState: c.state.activeLine,
    explainLength: String(c.state.explain.content || '').length,
    codeActive: (document.querySelector('.code-line.line-active') || {}).dataset?.line || '',
  };
})()`;

async function main() {
  if (!fs.existsSync(electron)) throw new Error(`Electron not found: ${electron}`);
  const fake = await startFakeAi();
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
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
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
        const text = (msg.params.args || []).map((arg) => (
          arg.value !== undefined ? String(arg.value) : (arg.description || arg.type)
        )).join(' ');
        consoleErrors.push(text);
      }
    });
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await waitFor(() => cdp.evaluate('!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready)'), 20000, 'app ready');

    const boot = await cdp.evaluate(`(() => ({
      hasV2: !!window.CodeLensV2,
      hasHost: !!window.CodeLensHost,
      hasKey: !!window.__codelens.state.config.hasKey,
    }))()`);
    assert(boot.hasV2 && boot.hasHost && !boot.hasKey, `bad isolated boot: ${JSON.stringify(boot)}`);

    stage = 'fixture';
    await cdp.evaluate(`(async () => {
      const c = window.__codelens;
      c.loadSample(0);
      await c.runAnalyze();
      c.setTab('explain');
      c.state.explain.content = [
        '## 函数整体功能',
        '这段代码对列表做冒泡排序，返回排序后的列表。',
        '',
        '## 执行流程',
        '1. 第 3 行：用 len(nums) 计算列表长度，保存到变量 n。',
        '2. 第 4 行：外层循环遍历每一轮。',
        '3. 第 5 行：把 swapped 设为 False。',
        '4. 第 8 行：交换相邻的两个元素。',
      ].join('\\n');
      c.state.explain.status = 'idle';
      c.state.explain.target = 'overall';
      c.state.explain.ai = false;
      c.state.activeLine = 0;
      window.CodeLensHost.renderExplain();
    })()`);
    await cdp.evaluate(`document.getElementById('btnStepNext').click()`);
    let s = await cdp.evaluate(PANEL);
    assert(s.activeLine === '3' && s.status === 'idle' && s.panelCount === 1, `active panel not mounted idle: ${JSON.stringify(s)}`);
    assert(s.answerHidden && s.badgeHidden && s.stopHidden && !s.sendDisabled, 'idle panel controls wrong');

    stage = 'local-answer';
    const ask = async (question) => {
      await cdp.evaluate(`(() => {
        const input = document.querySelector('#explainContent .explain-step.active .step-qa-input');
        input.value = ${JSON.stringify(question)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.closest('form').requestSubmit();
      })()`);
    };
    await ask('这一步用了什么函数？');
    await waitFor(async () => (await cdp.evaluate(PANEL)).status === 'done', 3000, 'local done');
    s = await cdp.evaluate(PANEL);
    assert(s.source === 'local' && s.badge.includes('本地回答') && s.badge.includes('未调用 AI'), `local badge wrong: ${JSON.stringify(s)}`);
    assert(s.answer.includes('用 len(nums) 计算列表长度') && s.answer.includes('3|     n = len(nums)'), `local answer lacks step basis: ${s.answer}`);
    assert(s.answer.includes('这一步用了什么函数？') && s.answerDisplay !== 'none' && !s.answerHidden, 'local answer not visible');
    assert(s.value === '' && s.errorHidden && fake.requests.length === 0, 'local path should clear composer/error and not call fake AI');
    assert(s.activeLineState === 3 && s.codeActive === '3' && s.explainLength > 20, 'local answer disturbed Day 1 state');

    stage = 'configure fake service';
    const configured = await cdp.evaluate(`(async () => {
      const res = await window.api.saveConfig({
        apiBase: 'http://127.0.0.1:${fake.port}/v1',
        model: 'local-fake',
        apiKey: 'sk-d2-test-only',
      });
      window.__codelens.state.config = res.config;
      return res.config;
    })()`);
    assert(configured && configured.hasKey, `fake config not active: ${JSON.stringify(configured)}`);

    stage = 'ai-stream';
    await ask('这一步为什么先求长度？');
    s = await cdp.evaluate(PANEL);
    assert(s.status === 'streaming' && s.source === 'ai' && s.badge.includes('生成中'), `streaming state not immediate: ${JSON.stringify(s)}`);
    assert(s.sendDisabled && s.readOnly && !s.stopHidden && s.aiBusy === 'true', 'streaming controls not locked');
    await waitFor(async () => (await cdp.evaluate(PANEL)).status === 'done', 4000, 'AI done');
    s = await cdp.evaluate(PANEL);
    assert(s.source === 'ai' && s.badge === 'AI 回答 · 已完成' && s.answer === '这一步计算列表的长度。', `AI answer wrong: ${JSON.stringify(s)}`);
    assert(!s.answerHidden && s.errorHidden && !s.sendDisabled && s.stopHidden && !s.readOnly, 'completed controls wrong');
    assert(s.value === '', 'composer should clear after AI success while history keeps the question');
    assert(fake.requests.length === 1, `expected one fake request, got ${fake.requests.length}`);
    const req1 = fake.requests[0];
    assert(/\/v1\/chat\/completions$/.test(req1.url), `wrong fake endpoint: ${req1.url}`);
    assert(req1.body.stream === true && req1.body.model === 'local-fake', 'request did not use streaming and saved model');
    assert(JSON.stringify(req1.body.messages.map((m) => m.role)) === JSON.stringify(['system', 'user', 'assistant', 'user']), 'request should include the completed local turn before the current AI question');
    const prompt = req1.body.messages[req1.body.messages.length - 1].content;
    const contextPrompt = req1.body.messages[1].content;
    assert(contextPrompt.includes('"step": "第 3 行"'), `step context lacks current step title: ${contextPrompt}`);
    assert(contextPrompt.includes('用 len(nums) 计算列表长度') && contextPrompt.includes('3|     n = len(nums)'), `step context lacks explanation/source: ${contextPrompt}`);
    assert(prompt.includes('这一步为什么先求长度？'), 'prompt lacks question');
    assert(s.panelCount === 1 && s.allAnswers.length === 2, 'same-step local and AI turns should both remain in this step only');

    if (process.env.CODELENS_D2_SCREENSHOT) {
      await sleep(250);
      await cdp.send('Page.bringToFront');
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const out = path.resolve(root, process.env.CODELENS_D2_SCREENSHOT);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
      console.log(`[evidence] screenshot: ${out}`);
    }

    stage = 'switch-step-aborts';
    await ask('请触发慢速回答，然后我切换步骤');
    await waitFor(async () => {
      const now = await cdp.evaluate(PANEL);
      return now.status === 'streaming' && now.answer === '慢速第一段';
    }, 4000, 'first slow delta');
    const beforeSwitch = fake.requests.length;
    await cdp.evaluate(`document.getElementById('btnStepNext').click()`);
    s = await cdp.evaluate(PANEL);
    assert(s.activeLine === '4' && s.label === '步骤 2 / 4' && s.panelCount === 1 && s.status === 'idle', `new step not clean: ${JSON.stringify(s)}`);
    assert(s.answer === '' && s.answerHidden && s.value === '' && s.badgeHidden && s.source === '', 'old answer/question leaked to new step');
    await sleep(1700);
    s = await cdp.evaluate(PANEL);
    assert(s.status === 'idle' && s.answer === '' && s.allAnswers.join('') === '', 'late delta appeared after switching');

    stage = 'stop-keeps-partial';
    await ask('请触发慢速回答并让我停止');
    await waitFor(async () => {
      const now = await cdp.evaluate(PANEL);
      return now.status === 'streaming' && now.answer === '慢速第一段';
    }, 4000, 'first stop delta');
    await cdp.evaluate(`document.querySelector('#explainContent .explain-step.active .step-qa-stop').click()`);
    s = await cdp.evaluate(PANEL);
    assert(s.status === 'stopped' && s.source === 'ai' && s.badge === 'AI 回答 · 已停止', `stop state wrong: ${JSON.stringify(s)}`);
    assert(s.answer === '慢速第一段' && !s.answerHidden && s.stopHidden && !s.sendDisabled && !s.readOnly && s.aiBusy === 'false', 'stop controls/partial wrong');
    assert(s.value === '', 'stop should leave the partial turn in history with an empty composer');
    await sleep(1750);
    s = await cdp.evaluate(PANEL);
    assert(s.status === 'stopped' && s.answer === '慢速第一段', `late delta appeared after stop: ${JSON.stringify(s)}`);
    assert(fake.requests.length > beforeSwitch, 'stopped scenario never reached fake server');

    stage = 'retry-after-stop';
    await ask('这一步循环做什么？');
    await waitFor(async () => (await cdp.evaluate(PANEL)).status === 'done', 4000, 'AI retry done');
    s = await cdp.evaluate(PANEL);
    assert(s.answer === '这一步计算列表的长度。' && s.source === 'ai' && s.value === '', 'retry after stop failed');
    assert(s.errorHidden && s.error === '', 'retry kept stale error');
    await sleep(1500);
    s = await cdp.evaluate(PANEL);
    assert(s.status === 'done' && s.answer === '这一步计算列表的长度。', 'old stopped stream contaminated retry');

    stage = 'reverse-source-switches-qa';
    await cdp.evaluate(`document.querySelector('.code-line[data-line="3"]').click()`);
    await waitFor(async () => (await cdp.evaluate(PANEL)).activeLine === '3', 2000, 'reverse source step change');
    s = await cdp.evaluate(PANEL);
    assert(s.label === '步骤 1 / 4' && s.panelCount === 1 && s.status === 'done' && s.answer === '这一步计算列表的长度。' && s.value === '' && s.allAnswers.length === 2, `reverse jump should restore this step's completed QA: ${JSON.stringify(s)}`);
    await cdp.evaluate(`document.querySelector('.code-line[data-line="4"]').click()`);
    await waitFor(async () => (await cdp.evaluate(PANEL)).activeLine === '4', 2000, 'reverse source second step');
    s = await cdp.evaluate(PANEL);
    assert(s.panelCount === 1 && s.status === 'done' && s.answer === '这一步计算列表的长度。' && s.allAnswers.length >= 2, `second reverse jump should restore this step's QA: ${JSON.stringify(s)}`);

    stage = 'error-visible';
    await ask('请触发失败场景');
    await waitFor(async () => (await cdp.evaluate(PANEL)).status === 'error', 5000, 'AI error state');
    s = await cdp.evaluate(PANEL);
    assert(s.source === 'ai' && s.badge === 'AI 回答 · 失败' && s.error.includes('回答失败') && s.error.includes('D2_FAKE_UPSTREAM_BOOM'), `visible error wrong: ${JSON.stringify(s)}`);
    assert(s.errorHidden === false && s.value === '请触发失败场景' && !s.sendDisabled && !s.readOnly && s.stopHidden, `error should keep the failed question available for retry: ${JSON.stringify(s)}`);
    assert(s.answer === '这一步计算列表的长度。' && s.allAnswers.length === 2, 'failed request must not append a fake answer or erase prior completed turns');
    await ask('这一步改变了哪个变量？');
    await waitFor(async () => (await cdp.evaluate(PANEL)).status === 'done', 4000, 'recover after error');
    s = await cdp.evaluate(PANEL);
    assert(s.answer === '这一步计算列表的长度。' && s.errorHidden && s.error === '', 'retry after error did not clear error');

    stage = 'render-clears-and-aborts';
    await ask('请触发慢速回答，然后我重新讲解');
    await waitFor(async () => {
      const now = await cdp.evaluate(PANEL);
      return now.status === 'streaming' && now.answer === '慢速第一段';
    }, 4000, 'first rerender delta');
    await cdp.evaluate(`window.CodeLensHost.renderExplain()`);
    s = await cdp.evaluate(PANEL);
    assert(s.panelCount === 1 && s.status === 'idle' && s.answer === '' && s.value === '' && s.answerHidden, `rerender did not reset QA: ${JSON.stringify(s)}`);
    await sleep(1700);
    s = await cdp.evaluate(PANEL);
    assert(s.status === 'idle' && s.answer === '' && s.allAnswers.join('') === '', 'late delta appeared after rerender');
    await sleep(50);
    assert(errors.length === 0, `page exceptions: ${errors.join(' | ')}`);
    assert(consoleErrors.length === 0, `console errors: ${consoleErrors.join(' | ')}`);
    console.log(`[pass] Day 2 single-step QA: local, AI stream, step switch, stop, retry, visible error, rerender; fake requests=${fake.requests.length}`);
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
    fake.server.closeAllConnections?.();
    await new Promise((resolve) => fake.server.close(() => resolve()));
    await sleep(300);
    for (let i = 0; i < 8; i++) {
      try {
        fs.rmSync(userData, { recursive: true, force: true });
        break;
      } catch {
        await sleep(250);
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
