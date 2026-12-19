/* Day 3 验收测试：隔离 Electron 用户目录 + 本机假模型服务，验证按步骤隔离的多轮对话。
 * 运行：node scripts/test-v2-day3.js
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
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d3-'));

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
      const users = (body.messages || []).filter((m) => m.role === 'user');
      const userText = (users[users.length - 1] || {}).content || '';
      if (userText.includes('触发失败')) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'D3_FAKE_UPSTREAM_BOOM' } }));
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
      let answer = `模型回答#${requests.length}：已结合当前步骤和上文回答。`;
      if (userText.includes('为什么要先求长度')) {
        answer = '后面的 range(n - 1) 需要用到 n。如果不知道列表长度，就无法确定外层循环要遍历多少轮。';
      } else if (userText.includes('如果删掉这一行')) {
        answer = 'n 就没有定义，第 4 行的 range(n - 1) 会报 NameError；排序也就无法开始。';
      }
      chunk(answer.slice(0, 8));
      setTimeout(() => {
        if (res.destroyed || res.writableEnded) return;
        if (answer.length > 8) chunk(answer.slice(8));
        res.write('data: [DONE]\n\n');
        res.end();
      }, 70);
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
  const error = q('.step-qa-error');
  const input = q('.step-qa-input');
  const stop = q('.step-qa-stop');
  const send = q('.step-qa-send');
  const clear = q('.step-qa-clear');
  const count = q('.step-qa-count');
  const empty = q('.step-qa-empty');
  const turns = panel ? Array.from(panel.querySelectorAll('.step-qa-turn')).map((node) => {
    const answer = node.querySelector('.step-qa-answer');
    return {
      question: (node.querySelector('.step-qa-question') || {}).textContent || '',
      answer: answer ? answer.textContent : '',
      answerHidden: answer ? answer.hidden : true,
      meta: (node.querySelector('.step-qa-turn-meta') || {}).textContent || '',
      status: node.dataset.status || '',
      source: node.dataset.source || '',
    };
  }) : [];
  return {
    activeLine: active ? active.dataset.explainLine : '',
    label: document.getElementById('stepNavLabel').textContent,
    panelCount: document.querySelectorAll('#explainContent .step-qa').length,
    turnCount: turns.length,
    turns,
    allTurnText: Array.from(document.querySelectorAll('#explainContent .step-qa-turn')).map((el) => el.textContent).join('|'),
    status: panel ? panel.dataset.state : '',
    source: panel ? panel.dataset.source : '',
    badge: q('.step-qa-badge') ? q('.step-qa-badge').textContent : '',
    badgeHidden: q('.step-qa-badge') ? q('.step-qa-badge').hidden : true,
    countText: count ? count.textContent : '',
    countHidden: count ? count.hidden : true,
    emptyHidden: empty ? empty.hidden : true,
    error: error ? error.textContent : '',
    errorHidden: error ? error.hidden : true,
    value: input ? input.value : '',
    readOnly: input ? input.readOnly : false,
    sendDisabled: send ? send.disabled : false,
    sendText: send ? send.textContent : '',
    stopHidden: stop ? stop.hidden : true,
    clearDisabled: clear ? clear.disabled : false,
    quickButtons: panel ? Array.from(panel.querySelectorAll('.step-qa-quick')).map((b) => ({ text: b.textContent, disabled: b.disabled })) : [],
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
    await waitFor(async () => {
      const now = await cdp.evaluate(PANEL);
      return now.activeLine === '3' && now.panelCount === 1;
    }, 3000, 'active Day 3 panel');
    let s = await cdp.evaluate(PANEL);
    assert(s.status === 'idle' && s.turnCount === 0 && s.emptyHidden === false, `new panel not empty/idle: ${JSON.stringify(s)}`);
    assert(s.badgeHidden && s.stopHidden && !s.sendDisabled && !s.readOnly, 'idle controls wrong');
    assert(s.quickButtons.length === 3 && s.quickButtons.every((b) => !b.disabled), `quick questions missing: ${JSON.stringify(s.quickButtons)}`);
    assert(s.countHidden && s.countText === '' && !s.clearDisabled, 'empty conversation count/clear wrong');

    const ask = async (question) => {
      await cdp.evaluate(`(() => {
        const input = document.querySelector('#explainContent .explain-step.active .step-qa-input');
        input.value = ${JSON.stringify(question)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.closest('form').requestSubmit();
      })()`);
    };
    const waitDone = (count, label) => waitFor(async () => {
      const now = await cdp.evaluate(PANEL);
      return now.status === 'done' && now.turnCount === count && now.turns[count - 1].status !== 'streaming';
    }, 5000, label);

    stage = 'quick-local';
    await cdp.evaluate(`document.querySelector('#explainContent .explain-step.active .step-qa-quick').click()`);
    await waitDone(1, 'quick local answer');
    s = await cdp.evaluate(PANEL);
    assert(s.source === 'local' && s.badge.includes('本地回答') && s.badge.includes('未调用 AI'), `local badge wrong: ${JSON.stringify(s)}`);
    assert(s.turns[0].question === '这一步在做什么？' && s.turns[0].source === 'local', 'quick question was not submitted as a turn');
    assert(s.turns[0].answer.includes('用 len(nums) 计算列表长度') && s.turns[0].answer.includes('3|     n = len(nums)'), `local answer lacks step basis: ${s.turns[0].answer}`);
    assert(s.turns[0].meta.includes('本地回答') && !s.turns[0].answerHidden, 'local turn not visibly labeled');
    assert(s.value === '' && s.errorHidden && fake.requests.length === 0, 'local path changed input/error or called fake AI');
    assert(s.countText === '1 轮对话' && !s.countHidden && s.emptyHidden, 'local history count/empty wrong');
    assert(s.activeLineState === 3 && s.codeActive === '3' && s.explainLength > 20, 'local answer disturbed Day 1 state');

    stage = 'configure fake service';
    const configured = await cdp.evaluate(`(async () => {
      const res = await window.api.saveConfig({
        apiBase: 'http://127.0.0.1:${fake.port}/v1',
        model: 'local-fake',
        d3: true,
        apiKey: 'sk-d3-test-only',
      });
      window.__codelens.state.config = res.config;
      return res.config;
    })()`);
    assert(configured && configured.hasKey, `fake config not active: ${JSON.stringify(configured)}`);

    stage = 'multi-turn-context';
    const firstQuestion = '第一问：这一步的 n 有什么作用？';
    await ask(firstQuestion);
    s = await cdp.evaluate(PANEL);
    assert(s.status === 'streaming' && s.source === 'ai' && s.badge.includes('生成中'), `streaming state not immediate: ${JSON.stringify(s)}`);
    assert(s.turnCount === 2 && s.turns[1].question === firstQuestion && s.turns[1].source === 'ai', 'streaming turn not appended');
    assert(s.sendDisabled && s.readOnly && !s.stopHidden && s.aiBusy === 'true', 'streaming controls not locked');
    assert(s.quickButtons.every((b) => b.disabled), 'quick questions not locked during stream');
    await waitDone(2, 'first AI answer');
    s = await cdp.evaluate(PANEL);
    assert(s.source === 'ai' && s.badge === 'AI 回答 · 已完成' && s.turns[1].answer === '模型回答#1：已结合当前步骤和上文回答。', `first AI answer wrong: ${JSON.stringify(s)}`);
    assert(!s.answerHidden && s.errorHidden && !s.sendDisabled && s.stopHidden && !s.readOnly, 'completed controls wrong');
    assert(s.quickButtons.every((b) => !b.disabled) && s.value === '', 'post-answer input/quick state wrong');
    assert(fake.requests.length === 1, `expected one fake request, got ${fake.requests.length}`);
    const req1 = fake.requests[0];
    assert(/\/v1\/chat\/completions$/.test(req1.url), `wrong fake endpoint: ${req1.url}`);
    assert(req1.body.stream === true && req1.body.model === 'local-fake', 'request did not use streaming and saved model');
    assert(JSON.stringify(req1.body.messages.map((m) => m.role)) === JSON.stringify(['system', 'user', 'assistant', 'user']), 'first AI request lacks prior local turn');
    assert(req1.body.messages[1].content.includes('这一步在做什么？') && req1.body.messages[1].content.includes('"step": "第 3 行"'), 'first AI request lost prior question or step context');
    assert(req1.body.messages[2].content.includes('本地回答（未调用 AI）'), 'first AI request lacks previous assistant answer');
    assert(req1.body.messages[3].content.includes(firstQuestion), 'first AI request lacks current question');

    stage = 'follow-up-uses-previous-answer';
    const followQuestion = '追问：上一轮说的 n 还能用在哪里？';
    await ask(followQuestion);
    await waitDone(3, 'follow-up answer');
    s = await cdp.evaluate(PANEL);
    assert(s.turnCount === 3 && s.turns[1].answer === '模型回答#1：已结合当前步骤和上文回答。', 'previous AI turn changed');
    assert(s.turns[2].question === followQuestion && s.turns[2].answer === '模型回答#2：已结合当前步骤和上文回答。', `follow-up answer wrong: ${JSON.stringify(s.turns[2])}`);
    assert(s.value === '' && s.errorHidden && s.error === '', 'follow-up completion state wrong');
    assert(fake.requests.length === 2, `follow-up did not reach fake server: ${fake.requests.length}`);
    const req2 = fake.requests[1];
    const roles2 = req2.body.messages.map((m) => m.role);
    assert(JSON.stringify(roles2) === JSON.stringify(['system', 'user', 'assistant', 'user', 'assistant', 'user']), `follow-up roles wrong: ${JSON.stringify(roles2)}`);
    assert(req2.body.messages[4].content === '模型回答#1：已结合当前步骤和上文回答。', 'follow-up lacks previous assistant answer verbatim');
    assert(req2.body.messages[3].content.includes(firstQuestion), 'follow-up lacks previous user question');
    assert(req2.body.messages[5].content.includes(followQuestion), 'follow-up lacks current question');
    assert(req2.body.messages[1].content.includes('"step": "第 3 行"'), 'history lost current step context');

    stage = 'clear-really-empties-context';
    await cdp.evaluate(`document.querySelector('#explainContent .explain-step.active .step-qa-clear').click()`);
    s = await cdp.evaluate(PANEL);
    assert(s.status === 'idle' && s.turnCount === 0 && s.turns.length === 0 && s.emptyHidden === false, `clear did not empty panel: ${JSON.stringify(s)}`);
    assert(s.badgeHidden && s.source === '' && s.value === '' && s.errorHidden && s.countHidden && s.allTurnText === '', 'clear left old answer/badge/count/draft');
    const freshQuestion = '为什么要先求长度？';
    const freshAnswer = '后面的 range(n - 1) 需要用到 n。如果不知道列表长度，就无法确定外层循环要遍历多少轮。';
    await ask(freshQuestion);
    await waitDone(1, 'fresh-context first answer');
    s = await cdp.evaluate(PANEL);
    assert(s.turns[0].answer === freshAnswer && s.source === 'ai', `fresh answer wrong: ${JSON.stringify(s.turns[0])}`);
    assert(fake.requests.length === 3, 'clear did not start a new AI request');
    const req3 = fake.requests[2];
    assert(JSON.stringify(req3.body.messages.map((m) => m.role)) === JSON.stringify(['system', 'user']), 'clear left messages in model context');
    const json3 = JSON.stringify(req3.body.messages);
    assert(req3.body.messages[1].content.includes('"step": "第 3 行"') && req3.body.messages[1].content.includes(freshQuestion), 'fresh context lacks step or new question');
    assert(!json3.includes('第一问') && !json3.includes('这一轮先') && !json3.includes('模型回答#1') && !json3.includes('前述'), 'cleared content leaked into model context');
    assert(!json3.includes('这一步在做什么'), 'local quick turn survived clear');

    stage = 'multi-turn-in-fresh-context';
    const secondFresh = '如果删掉这一行会怎样？';
    const secondFreshAnswer = 'n 就没有定义，第 4 行的 range(n - 1) 会报 NameError；排序也就无法开始。';
    await ask(secondFresh);
    await waitDone(2, 'second fresh AI answer');
    s = await cdp.evaluate(PANEL);
    assert(s.turns.length === 2 && s.turns[0].answer === freshAnswer && s.turns[1].answer === secondFreshAnswer, `fresh follow-up wrong: ${JSON.stringify(s.turns)}`);
    assert(s.turns[1].source === 'ai' && s.turns[1].meta === 'AI 回答 · 已完成', 'fresh follow-up metadata wrong');
    const req4 = fake.requests[3];
    assert(JSON.stringify(req4.body.messages.map((m) => m.role)) === JSON.stringify(['system', 'user', 'assistant', 'user']), 'fresh follow-up should carry only one prior turn');
    assert(req4.body.messages[2].content === freshAnswer && req4.body.messages[3].content.includes(secondFresh), 'fresh follow-up context wrong');
    assert(!JSON.stringify(req4.body.messages).includes('模型回答#1'), 'pre-clear answer still in fresh follow-up');

    if (process.env.CODELENS_D3_SCREENSHOT) {
      await sleep(250);
      await cdp.send('Page.bringToFront');
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const out = path.resolve(root, process.env.CODELENS_D3_SCREENSHOT);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
      console.log(`[evidence] screenshot: ${out}`);
    }

    stage = 'step-isolation';
    await cdp.evaluate(`document.getElementById('btnStepNext').click()`);
    await waitFor(async () => {
      const now = await cdp.evaluate(PANEL);
      return now.activeLine === '4' && now.panelCount === 1;
    }, 3000, 'step 2 active');
    s = await cdp.evaluate(PANEL);
    assert(s.status === 'idle' && s.turnCount === 0 && s.emptyHidden === false && s.badgeHidden && s.value === '', `new step inherited conversation: ${JSON.stringify(s)}`);
    const step4Question = '第 4 行：外层循环做什么？';
    await ask(step4Question);
    await waitDone(1, 'step 4 answer');
    s = await cdp.evaluate(PANEL);
    const step4Answer = s.turns[0].answer;
    assert(step4Answer === '模型回答#5：已结合当前步骤和上文回答。', `step 4 answer wrong: ${step4Answer}`);
    const req5 = fake.requests[4];
    assert(JSON.stringify(req5.body.messages.map((m) => m.role)) === JSON.stringify(['system', 'user']), 'new step received another step history');
    assert(req5.body.messages[1].content.includes('"step": "第 4 行"') && req5.body.messages[1].content.includes(step4Question), 'step 4 prompt wrong');
    assert(!req5.body.messages[1].content.includes('为什么要先求长度') && !req5.body.messages[1].content.includes('模型回答#'), 'step 3 conversation leaked into step 4 request');

    await cdp.evaluate(`document.getElementById('btnStepPrev').click()`);
    await waitFor(async () => {
      const now = await cdp.evaluate(PANEL);
      return now.activeLine === '3' && now.turnCount === 2;
    }, 3000, 'step 3 history restored');
    s = await cdp.evaluate(PANEL);
    assert(s.turns[0].answer === freshAnswer && s.turns[1].answer === secondFreshAnswer && s.turns[0].question === freshQuestion, 'step 3 history changed after returning');
    assert(s.status === 'done' && s.source === 'ai' && s.value === '' && s.emptyHidden, 'restored step 3 chrome wrong');
    await cdp.evaluate(`document.getElementById('btnStepNext').click()`);
    await waitFor(async () => {
      const now = await cdp.evaluate(PANEL);
      return now.activeLine === '4' && now.turnCount === 1;
    }, 3000, 'step 4 history restored');
    s = await cdp.evaluate(PANEL);
    assert(s.turns[0].answer === step4Answer && s.turns[0].question === step4Question, 'step 4 history changed after returning');
    assert(s.countText === '1 轮对话' && s.activeLineState === 4, 'step 4 restored count/state wrong');

    stage = 'late-reply-after-step-switch';
    await cdp.evaluate(`(() => {
      const ai = window.CodeLensHost.AI;
      window.__lateOriginal = { chat: ai.chat, abort: ai.abort };
      window.__lateCancelled = null;
      ai.abort = function (id) { window.__lateCancelled = id; };
      ai.chat = function (opts) {
        let resolve;
        const promise = new Promise((r) => { resolve = r; });
        window.__lateGate = { opts, resolve };
        return promise;
      };
    })()`);
    const lateQuestion = '迟到测试：不应污染任何步骤';
    await ask(lateQuestion);
    await waitFor(() => cdp.evaluate('!!window.__lateGate'), 2000, 'controllable in-flight request');
    s = await cdp.evaluate(PANEL);
    assert(s.status === 'streaming' && s.turnCount === 2 && s.turns[1].question === lateQuestion, 'late test request not active');
    await cdp.evaluate(`window.__lateGate.opts.onStart('late-request-id')`);
    await cdp.evaluate(`document.getElementById('btnStepNext').click()`);
    await waitFor(async () => {
      const now = await cdp.evaluate(PANEL);
      return now.activeLine === '5' && now.panelCount === 1;
    }, 3000, 'step 5 active after late test switch');
    s = await cdp.evaluate(PANEL);
    assert(s.status === 'idle' && s.turnCount === 0 && s.allTurnText === '', 'late test polluted step 5');
    assert((await cdp.evaluate('window.__lateCancelled')) === 'late-request-id', 'in-flight request was not explicitly aborted on switch');
    // 故意不遵守 abort：旧回调仍被调用，只有请求令牌能拦住它们。
    await cdp.evaluate(`(async () => {
      window.__lateGate.opts.onDelta('迟到文本');
      window.__lateGate.resolve('迟到最终文本');
      await new Promise((r) => setTimeout(r, 100));
    })()`);
    s = await cdp.evaluate(PANEL);
    assert(s.status === 'idle' && s.turnCount === 0 && s.allTurnText === '' && !s.allTurnText.includes('迟到'), 'late callbacks wrote into new step');
    const explainLate = await cdp.evaluate(`document.getElementById('explainContent').textContent.includes('迟到最终文本') || document.getElementById('explainContent').textContent.includes('迟到文本')`);
    assert(!explainLate, 'late text appeared anywhere in explanation');
    await cdp.evaluate(`document.getElementById('btnStepPrev').click()`);
    await waitFor(async () => {
      const now = await cdp.evaluate(PANEL);
      return now.activeLine === '4' && now.turnCount === 1;
    }, 3000, 'step 4 after late callbacks');
    s = await cdp.evaluate(PANEL);
    assert(s.turns[0].answer === step4Answer && !s.allTurnText.includes('迟到') && s.status === 'done', 'old step was polluted by discarded in-flight turn');
    await cdp.evaluate(`(() => {
      const ai = window.CodeLensHost.AI;
      ai.chat = window.__lateOriginal.chat;
      ai.abort = window.__lateOriginal.abort;
      delete window.__lateGate;
      delete window.__lateOriginal;
    })()`);

    stage = 'stop-keeps-partial';
    await ask('请慢速回答：这次会中途停止');
    await waitFor(async () => {
      const now = await cdp.evaluate(PANEL);
      const last = now.turns[now.turns.length - 1];
      return now.status === 'streaming' && last && last.status === 'streaming' && last.answer === '慢速第一段';
    }, 4000, 'first stop delta');
    await cdp.evaluate(`document.querySelector('#explainContent .explain-step.active .step-qa-stop').click()`);
    s = await cdp.evaluate(PANEL);
    assert(s.status === 'stopped' && s.source === 'ai' && s.badge === 'AI 回答 · 已停止', `stop state wrong: ${JSON.stringify(s)}`);
    assert(s.turnCount === 2 && s.turns[1].answer === '慢速第一段' && s.turns[1].status === 'stopped', 'stop did not retain partial turn');
    assert(s.value === '' && s.stopHidden && !s.sendDisabled && !s.readOnly && s.aiBusy === 'false' && s.quickButtons.every((b) => !b.disabled), 'stop controls wrong');
    await sleep(1650);
    s = await cdp.evaluate(PANEL);
    assert(s.status === 'stopped' && s.turnCount === 2 && s.turns[1].answer === '慢速第一段', `late delta appeared after stop: ${JSON.stringify(s)}`);
    assert(fake.requests.length === 6, 'stopped scenario never reached fake server');

    stage = 'visible-error-and-recovery';
    const failingQuestion = '请触发失败场景';
    await ask(failingQuestion);
    await waitFor(async () => (await cdp.evaluate(PANEL)).status === 'error', 5000, 'AI error state');
    s = await cdp.evaluate(PANEL);
    assert(s.source === 'ai' && s.badge === 'AI 回答 · 失败' && s.error.includes('回答失败') && s.error.includes('D3_FAKE_UPSTREAM_BOOM'), `visible error wrong: ${JSON.stringify(s)}`);
    assert(!s.errorHidden && s.value === failingQuestion && !s.sendDisabled && !s.readOnly && s.stopHidden, 'error lost question or locked controls');
    assert(s.turnCount === 2 && !s.allTurnText.includes(failingQuestion), 'failed request should not enter completed history');
    assert(s.quickButtons.every((b) => !b.disabled), 'quick questions locked after error');
    const recoveryQuestion = '错误之后重新提问';
    await ask(recoveryQuestion);
    await waitDone(3, 'recover after error');
    s = await cdp.evaluate(PANEL);
    assert(s.errorHidden && s.error === '' && s.value === '' && s.source === 'ai', 'recovery did not clear error/draft');
    assert(s.turns[2].question === recoveryQuestion && s.turns[2].answer === '模型回答#8：已结合当前步骤和上文回答。', `recovery answer wrong: ${JSON.stringify(s.turns[2])}`);
    assert(fake.requests.length === 8, 'recovery request count wrong');
    const req8 = fake.requests[7];
    assert(!JSON.stringify(req8.body.messages).includes(failingQuestion), 'failed turn polluted later AI context');
    assert(req8.body.messages.some((m) => m.role === 'assistant' && m.content === '慢速第一段'), 'stopped partial answer missing from later context');

    stage = 'clear-during-streaming';
    await ask('请慢速回答：清空在途请求');
    await waitFor(async () => {
      const now = await cdp.evaluate(PANEL);
      const last = now.turns[now.turns.length - 1];
      return now.status === 'streaming' && last && last.answer === '慢速第一段';
    }, 4000, 'delta before streaming clear');
    await cdp.evaluate(`document.querySelector('#explainContent .explain-step.active .step-qa-clear').click()`);
    s = await cdp.evaluate(PANEL);
    assert(s.status === 'idle' && s.turnCount === 0 && s.value === '' && s.badgeHidden && s.emptyHidden === false, 'streaming clear did not reset current step');
    await sleep(1650);
    s = await cdp.evaluate(PANEL);
    assert(s.status === 'idle' && s.turnCount === 0 && s.allTurnText === '' && s.errorHidden, 'late delta appeared after clearing stream');
    const afterClearQuestion = '清空在途请求后的新问题';
    await ask(afterClearQuestion);
    await waitDone(1, 'fresh after streaming clear');
    s = await cdp.evaluate(PANEL);
    assert(s.turns[0].answer === '模型回答#10：已结合当前步骤和上文回答。', `answer after streaming clear wrong: ${JSON.stringify(s.turns[0])}`);
    const req10 = fake.requests[9];
    assert(JSON.stringify(req10.body.messages.map((m) => m.role)) === JSON.stringify(['system', 'user']), 'context survived clearing an in-flight answer');
    assert(!JSON.stringify(req10.body.messages).includes('请慢速回答') && !JSON.stringify(req10.body.messages).includes('慢速第一段'), 'aborted partial turn leaked after clear');
    // 清空本步不应波及已经完成的其它步骤；第 3 行仍保留截图前的两轮。
    await cdp.evaluate(`document.getElementById('btnStepPrev').click()`);
    await waitFor(async () => {
      const now = await cdp.evaluate(PANEL);
      return now.activeLine === '3' && now.turnCount === 2;
    }, 3000, 'step 3 survives clearing step 4');
    s = await cdp.evaluate(PANEL);
    assert(s.turns[0].answer === freshAnswer && s.turns[1].answer === secondFreshAnswer, 'clearing step 4 changed step 3 history');
    await cdp.evaluate(`document.getElementById('btnStepNext').click()`);
    await waitFor(async () => {
      const now = await cdp.evaluate(PANEL);
      return now.activeLine === '4' && now.turnCount === 1;
    }, 3000, 'step 4 fresh history after clearing');
    s = await cdp.evaluate(PANEL);
    assert(s.turns[0].question === afterClearQuestion && s.turns[0].answer === '模型回答#10：已结合当前步骤和上文回答。', 'step 4 fresh history changed after round trip');

    stage = 'rerender-clears-all-and-aborts';
    await ask('请慢速回答：重新讲解将清空会话');
    await waitFor(async () => {
      const now = await cdp.evaluate(PANEL);
      const last = now.turns[now.turns.length - 1];
      return now.status === 'streaming' && last && last.answer === '慢速第一段';
    }, 4000, 'delta before rerender');
    await cdp.evaluate(`window.CodeLensHost.renderExplain()`);
    await waitFor(async () => {
      const now = await cdp.evaluate(PANEL);
      return now.panelCount === 1 && now.status === 'idle' && now.turnCount === 0;
    }, 3000, 'panel reset after rerender');
    s = await cdp.evaluate(PANEL);
    assert(s.value === '' && s.badgeHidden && s.emptyHidden === false && s.countHidden, 'rerender did not reset active conversation');
    await sleep(1650);
    s = await cdp.evaluate(PANEL);
    assert(s.status === 'idle' && s.turnCount === 0 && s.allTurnText === '', 'late response appeared after rerender');
    assert((await cdp.evaluate(`document.querySelectorAll('#explainContent .step-qa-turn').length`)) === 0, 'rerender kept turns in another step');
    await cdp.evaluate(`document.querySelector('.code-line[data-line="3"]').click()`);
    await waitFor(async () => (await cdp.evaluate(PANEL)).activeLine === '3', 3000, 'step 3 after rerender');
    s = await cdp.evaluate(PANEL);
    assert(s.panelCount === 1 && s.status === 'idle' && s.turnCount === 0 && s.allTurnText === '', 'rerender did not clear step 3 history');

    stage = 'refresh-does-not-restore-history';
    await ask('刷新前的对话不应恢复');
    await waitDone(1, 'turn before reload');
    s = await cdp.evaluate(PANEL);
    assert(s.turns[0].answer === '模型回答#12：已结合当前步骤和上文回答。', `pre-reload answer wrong: ${JSON.stringify(s.turns[0])}`);
    const storageHasChat = await cdp.evaluate(`(() => {
      const values = [];
      for (let i = 0; i < localStorage.length; i++) values.push(localStorage.getItem(localStorage.key(i)) || '');
      for (let i = 0; i < sessionStorage.length; i++) values.push(sessionStorage.getItem(sessionStorage.key(i)) || '');
      const joined = values.join('\\n');
      return joined.includes('刷新前的对话') || joined.includes('模型回答#');
    })()`);
    assert(!storageHasChat, 'conversation was unexpectedly written to web storage');
    await cdp.send('Page.reload', { ignoreCache: true });
    await waitFor(() => cdp.evaluate('!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready)'), 20000, 'app ready after reload');
    const afterReload = await cdp.evaluate(`(() => ({
      turns: document.querySelectorAll('#explainContent .step-qa-turn').length,
      inMemory: document.getElementById('explainContent').textContent.includes('刷新前的对话'),
    }))()`);
    assert(afterReload.turns === 0 && !afterReload.inMemory, `history restored after refresh: ${JSON.stringify(afterReload)}`);
    await sleep(80);
    assert(errors.length === 0, `page exceptions: ${errors.join(' | ')}`);
    assert(consoleErrors.length === 0, `console errors: ${consoleErrors.join(' | ')}`);
    console.log(`[pass] Day 3 scoped multi-turn QA: local quick ask, AI context carry, clear resets context, per-step history isolation, late reply after switch/stop/clear/rerender, error recovery, reload; fake requests=${fake.requests.length}`);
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
