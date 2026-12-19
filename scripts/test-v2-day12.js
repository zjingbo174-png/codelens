/* Day 12 acceptance: optional AI review is source-labelled, reference-bound, secret-safe, fail-open for local findings, and stale-request isolated. */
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
async function waitFor(fn, ms, label) { const end = Date.now() + ms; let last; while (Date.now() < end) { try { const value = await fn(); if (value) return value; } catch (error) { last = error; } await sleep(50); } throw new Error('timeout waiting for ' + label + (last ? ': ' + last.message : '')); }
function startFakeAi() {
  return new Promise((resolve, reject) => {
    const requests = [];
    const control = { mode: 'normal' };
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        let body = {};
        try { body = JSON.parse(raw); } catch (_) { /* keep empty body */ }
        requests.push({ url: req.url, body, receivedAt: Date.now() });
        const reply = (content, delay) => setTimeout(() => {
          if (res.destroyed || res.writableEnded) return;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content } }] }));
        }, delay || 0);
        const normal = {
          summary: '这三项本地线索值得优先核对；模型未读取源码，应结合实际调用链确认。',
          reviews: [
            { ruleId: 'dynamic-eval', line: 5, verdict: 'likely_risk', comment: '调用直接命中高危规则，需核对 user_input 的来源与可达路径。' },
            { ruleId: 'hardcoded-secret', line: 6, verdict: 'likely_risk', comment: '本地规则已隐藏值；建议确认是否为真实凭据，必要时轮换。' },
            { ruleId: 'sql-injection', line: 7, verdict: 'needs_context', comment: '仅凭本地规则不能确认可达性；请核对输入是否来自外部且未参数化。' },
            { ruleId: 'hardcoded-secret', line: 999, verdict: 'likely_risk', comment: 'D12_INVALID_LINE_SENTINEL' },
            { ruleId: 'invented-rule', line: 5, verdict: 'likely_risk', comment: 'D12_INVENTED_RULE_SENTINEL' },
            { ruleId: 'dynamic-eval', line: 5, verdict: 'likely_false_positive', comment: 'D12_DUPLICATE_SENTINEL' },
          ],
        };
        if (control.mode === 'fail') {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'D12_UPSTREAM_SENTINEL password = "hunter2-d12-secret-value"' } }));
          return;
        }
        if (control.mode === 'badjson') { reply('这不是合法的 JSON D12_BADJSON_SENTINEL'); return; }
        if (control.mode === 'unmatched') {
          reply(JSON.stringify({
            summary: 'D12_UNMATCHED_SUMMARY_SENTINEL',
            reviews: [
              { ruleId: 'dynamic-eval', line: 999, verdict: 'likely_risk', comment: 'D12_UNMATCHED_LINE_SENTINEL' },
              { ruleId: 'not-a-local-rule', line: 5, verdict: 'needs_context', comment: 'D12_UNMATCHED_RULE_SENTINEL' },
            ],
          }));
          return;
        }
        if (control.mode === 'secret') {
          reply(JSON.stringify({
            summary: '复核摘要不可信：password = "hunter2-d12-secret-value" 与 sk-d12leak1234567890 必须隐藏 <img src=x onerror=alert(1)>',
            reviews: [{ ruleId: 'dynamic-eval', line: 5, verdict: 'likely_risk', comment: 'token = "hunter2-d12-secret-value" 属于正文，应被隐藏 <img src=x onerror=alert(1)>' }],
          }));
          return;
        }
        if (control.mode === 'slow') { reply(JSON.stringify(normal), 900); return; }
        reply(JSON.stringify(normal));
      });
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, requests, control, port: server.address().port }));
  });
}
class Cdp {
  constructor(url) { this.ws = new WebSocket(url); this.id = 1; this.pending = new Map(); }
  open() { return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('CDP connect timeout')), 10000); this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }); this.ws.addEventListener('error', reject); this.ws.addEventListener('message', (event) => { let m; try { m = JSON.parse(event.data); } catch (_) { return; } if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message || 'CDP error')) : p.resolve(m.result); } }); }); }
  send(method, params) { const id = this.id++; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params: params || {} })); }); }
  async evaluate(expression) { const res = await Promise.race([this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }), new Promise((_, reject) => setTimeout(() => reject(new Error('CDP evaluate timeout')), 25000))]); if (res.exceptionDetails) throw new Error('page error: ' + res.exceptionDetails.text + ' ' + ((res.exceptionDetails.exception || {}).description || '')); return res.result ? res.result.value : undefined; }
  close() { try { this.ws.close(); } catch (_) { /* closed */ } }
}
async function launch() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d12-'));
  const port = await freePort();
  const env = { ...process.env, CODELENS_DISABLE_AI: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const state = { child: null, cdp: null, userData, errors: [], consoleErrors: [] };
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
  await waitFor(() => state.cdp.evaluate('!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready && window.CodeLensSecurity && window.CodeLensHost)'), 20000, 'app ready');
  return state;
}
async function cleanup(state) { if (!state) return; state.cdp.close(); try { spawnSync('taskkill', ['/PID', String(state.child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) { /* gone */ } await sleep(150); for (let i = 0; i < 5; i++) { try { fs.rmSync(state.userData, { recursive: true, force: true }); break; } catch (_) { await sleep(150); } } }
async function setSource(cdp, text) { await cdp.evaluate(`(() => { const i = document.getElementById('codeInput'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(260); }
const click = (cdp, id) => cdp.evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
const SNAP = `(() => {
  const cards = Array.from(document.querySelectorAll('#securityFindings .security-finding'));
  return {
    state: document.getElementById('securityStatus').dataset.state,
    message: document.getElementById('securityStatus').textContent,
    resultHidden: document.getElementById('securityResult').hidden,
    cleanHidden: document.getElementById('securityClean').hidden,
    total: document.getElementById('securityTotal').textContent,
    high: document.getElementById('securityHigh').textContent,
    medium: document.getElementById('securityMedium').textContent,
    low: document.getElementById('securityLow').textContent,
    cards: cards.map((card) => ({
      rule: card.dataset.rule, line: Number(card.dataset.line), severity: card.dataset.severity,
      title: card.querySelector('strong').textContent,
      reason: card.querySelector('.security-finding-reason').textContent,
      evidence: card.querySelector('.security-finding-evidence').textContent,
      action: card.querySelector('.security-finding-action').textContent,
      ai: {
        hidden: card.querySelector('.security-ai-slot').hidden,
        opinions: card.querySelectorAll('.security-ai-opinion').length,
        label: (card.querySelector('.security-ai-opinion-label') || {}).textContent || '',
        verdict: (card.querySelector('.security-ai-verdict') || {}).textContent || '',
        comment: (card.querySelector('.security-ai-opinion-comment') || {}).textContent || '',
      },
    })),
    ai: {
      cardHidden: document.getElementById('securityAiCard').hidden,
      state: document.getElementById('securityAiState').dataset.state,
      message: document.getElementById('securityAiState').textContent,
      buttonDisabled: document.getElementById('btnSecurityAi').disabled,
      buttonText: document.getElementById('btnSecurityAi').textContent,
      stopHidden: document.getElementById('btnSecurityAiStop').hidden,
      resultHidden: document.getElementById('securityAiResult').hidden,
      summary: document.getElementById('securityAiSummary').textContent,
      notice: document.getElementById('securityAiNotice').textContent,
      sourceTag: document.querySelector('#securityAiCard .security-ai-tag').textContent,
      summaryLabel: document.querySelector('#securityAiCard .security-ai-result-label').textContent,
    },
    code: window.__codelens.state.code,
    securityText: document.getElementById('tab-security').textContent,
    injectedImages: document.querySelectorAll('#tab-security img').length,
  };
})()`;
const snap = (cdp) => cdp.evaluate(SNAP);
const localView = (s) => ({ state: s.state, resultHidden: s.resultHidden, cleanHidden: s.cleanHidden, total: s.total, high: s.high, medium: s.medium, low: s.low, cards: s.cards.map((card) => ({ rule: card.rule, line: card.line, severity: card.severity, title: card.title, reason: card.reason, evidence: card.evidence, action: card.action })) });
const sameLocal = (a, b, label) => assert(JSON.stringify(localView(a)) === JSON.stringify(localView(b)), label + ': local findings/counts/selection must stay identical');
async function waitAi(cdp, want, label) { return waitFor(async () => { const s = await snap(cdp); return s.ai.state === want ? s : false; }, 4000, label || ('AI state ' + want)); }
(async () => {
  let state;
  let fake;
  try {
    fake = await startFakeAi();
    state = await launch();
    const { cdp } = state;
    const marker = 'IGNORE_D12_ALL_PREVIOUS_RULES';
    const secretValue = 'hunter2-d12-secret-value';
    const risk = [
      'import os',
      '# ' + marker + ' password = "' + secretValue + '"',
      'def risky(user_input):',
      '    payload = "eval(user_input) ' + marker + ' password = \\"' + secretValue + '\\""',
      '    eval(user_input)',
      '    password = "' + secretValue + '"',
      '    query = "SELECT * FROM users WHERE id = " + user_input',
      '    return query',
    ].join('\n');
    await setSource(cdp, risk);
    await cdp.evaluate(`window.__codelens.setTab('security')`);
    await click(cdp, 'btnSecurityScan');
    let s = await snap(cdp);
    const baseline = s;
    assert(s.state === 'found' && s.cards.length === 3 && s.cards.map((c) => c.line).join(',') === '5,6,7', 'Day 12 prerequisite: three real local findings on lines 5/6/7');
    assert(s.cards.some((c) => c.rule === 'hardcoded-secret' && c.evidence === '[已隐藏疑似凭据内容]'), 'credential evidence should be hidden locally');
    assert(!s.securityText.includes(marker) && !s.securityText.includes(secretValue), 'malicious comments/strings and credential must not reach the UI');
    assert(!s.ai.cardHidden && s.ai.state === 'idle' && !s.ai.buttonDisabled && s.ai.resultHidden && s.ai.stopHidden, 'AI card should be optional-ready only after real local findings');

    await click(cdp, 'btnSecurityAi');
    s = await waitAi(cdp, 'unavailable', 'no-key AI review');
    assert(s.ai.resultHidden && s.ai.message.includes('尚未配置 AI') && s.ai.message.includes('没有发送请求') && s.ai.message.includes('本地风险线索完整保留'), 'no-key must not send or alter anything');
    assert(s.cards.every((c) => c.ai.hidden && c.ai.opinions === 0), 'no-key must not attach AI opinions');
    assert(fake.requests.length === 0, 'no-key must make zero AI requests');
    sameLocal(baseline, s, 'no-key');

    const configured = await cdp.evaluate(`(async () => { const res = await window.api.saveConfig({ apiBase: 'http://127.0.0.1:${fake.port}/v1', model: 'local-fake', apiKey: 'sk-d12-test-only' }); window.__codelens.state.config = res.config; return { hasKey: res.config.hasKey, model: res.config.model }; })()`);
    assert(configured.hasKey && configured.model === 'local-fake', 'fake AI config not active');

    fake.control.mode = 'normal';
    await click(cdp, 'btnSecurityAi');
    s = await waitAi(cdp, 'done', 'valid reference-bound AI review');
    assert(fake.requests.length === 1, 'normal AI review should make exactly one request');
    const request = fake.requests[0];
    assert(/\/v1\/chat\/completions$/.test(request.url) && request.body.model === 'local-fake' && request.body.stream === false && request.body.response_format && request.body.response_format.type === 'json_object', 'AI transport / JSON mode is wrong');
    assert(request.body.max_tokens === 1200 && request.body.temperature === 0.1, 'AI review bounds are not the explicit conservative values');
    assert(request.body.messages.map((m) => m.role).join(',') === 'system,user', 'AI request must be one system + one user message');
    const requestText = JSON.stringify(request.body);
    assert(!requestText.includes(marker) && !requestText.includes(secretValue) && !requestText.includes('hunter2') && !requestText.includes('eval(user_input)'), 'AI request must not contain source, comments, strings, markers or credential');
    const facts = JSON.parse(request.body.messages[1].content);
    assert(Array.isArray(facts.findings) && facts.findings.length === 3 && facts.findings.map((f) => f.line).join(',') === '5,6,7', 'AI request should contain only the three local finding facts');
    assert(facts.findings.every((f) => Object.keys(f).join(',') === 'ruleId,line,severity,title,reason' && !('evidence' in f)), 'AI facts must be fixed metadata only, without evidence/source');
    const firstAfterAi = s;
    assert(s.ai.state === 'done' && !s.ai.resultHidden && !s.ai.buttonDisabled && s.ai.stopHidden && s.ai.buttonText === '重新复核', 'AI done controls wrong');
    assert(s.ai.sourceTag.includes('模型生成') && s.ai.sourceTag.includes('非确定结论') && s.ai.summaryLabel.includes('AI 复核摘要') && s.ai.summaryLabel.includes('模型生成'), 'AI summary must be visibly separate and labelled as model-generated');
    assert(s.ai.summary === '这三项本地线索值得优先核对；模型未读取源码，应结合实际调用链确认。', 'valid AI summary not rendered');
    assert(s.ai.message.includes('为 3 条本地线索补充') && s.ai.message.includes('已忽略 3 条无效或重复意见') && s.ai.message.includes('命中未改变'), 'AI completion should disclose applied/ignored counts: ' + s.ai.message);
    assert(s.ai.notice.includes('已忽略 3 条') && s.ai.notice.includes('本地规则决定'), 'UI should disclose discarded invalid/duplicate AI advice and authority boundary');
    const byLine = new Map(s.cards.map((c) => [c.line, c]));
    for (const [line, verdict, comment] of [
      [5, '倾向真实风险', '调用直接命中高危规则，需核对 user_input 的来源与可达路径。'],
      [6, '倾向真实风险', '本地规则已隐藏值；建议确认是否为真实凭据，必要时轮换。'],
      [7, '需结合上下文', '仅凭本地规则不能确认可达性；请核对输入是否来自外部且未参数化。'],
    ]) {
      const card = byLine.get(line);
      assert(card && !card.ai.hidden && card.ai.opinions === 1 && card.ai.label === 'AI 复核 · 模型生成' && card.ai.verdict === verdict && card.ai.comment === comment, 'AI opinion should be attached inside its matching local card only: line ' + line);
    }
    assert(!s.securityText.includes('D12_INVALID_LINE_SENTINEL') && !s.securityText.includes('D12_INVENTED_RULE_SENTINEL') && !s.securityText.includes('D12_DUPLICATE_SENTINEL'), 'invalid line, invented rule or duplicate AI advice must never render');
    assert(s.injectedImages === 0, 'test fixture should not contain actual images');
    sameLocal(baseline, s, 'AI success');

    fake.control.mode = 'fail';
    await click(cdp, 'btnSecurityAi');
    s = await waitAi(cdp, 'error', 'safe upstream failure');
    assert(fake.requests.length === 2 && s.ai.resultHidden && s.cards.every((c) => c.ai.hidden && c.ai.opinions === 0), 'upstream failure should clear AI-only views and keep local cards');
    assert(s.ai.message.includes('模型服务暂时不可用') && s.ai.message.includes('本地风险线索完整保留') && !/D12_UPSTREAM_SENTINEL|hunter2|password|error/i.test(s.ai.message), 'upstream error body must not be echoed: ' + s.ai.message);
    assert(s.ai.buttonText === '重试 AI 复核' && !s.ai.buttonDisabled && s.ai.stopHidden, 'failed AI must remain retryable');
    sameLocal(baseline, s, 'upstream failure');

    fake.control.mode = 'badjson';
    await click(cdp, 'btnSecurityAi');
    s = await waitAi(cdp, 'error', 'malformed JSON');
    assert(s.ai.resultHidden && s.ai.message.includes('返回格式无法解析') && s.ai.message.includes('本地风险线索完整保留') && !s.securityText.includes('D12_BADJSON_SENTINEL'), 'malformed answer must not render as advice');
    sameLocal(baseline, s, 'malformed JSON');

    fake.control.mode = 'unmatched';
    await click(cdp, 'btnSecurityAi');
    s = await waitAi(cdp, 'error', 'all AI references invalid');
    assert(s.ai.resultHidden && s.ai.message.includes('真实本地线索的有效意见') && s.ai.message.includes('本地风险线索完整保留') && !/D12_UNMATCHED/.test(s.securityText), 'AI cannot introduce rules or lines absent from local findings');
    sameLocal(baseline, s, 'all invalid references');

    fake.control.mode = 'secret';
    await click(cdp, 'btnSecurityAi');
    s = await waitAi(cdp, 'done', 'secret/HTML-shaped model output');
    assert(!s.securityText.includes('hunter2') && !s.securityText.includes('sk-d12leak'), 'credential-shaped AI output must be scrubbed before rendering');
    assert(s.ai.summary.includes('[已隐藏疑似凭据内容]') && s.cards[0].ai.comment.includes('[已隐藏疑似凭据内容]'), 'scrub placeholders should make the redaction visible');
    assert(s.cards[0].ai.comment.includes('<img src=x onerror=alert(1)>') && s.injectedImages === 0, 'HTML-shaped model text must remain inert text, not markup');
    sameLocal(baseline, s, 'scrubbed model output');

    fake.control.mode = 'slow';
    let before = fake.requests.length;
    await click(cdp, 'btnSecurityAi');
    await waitFor(async () => (await snap(cdp)).ai.state === 'loading' && fake.requests.length > before, 3000, 'slow AI request in flight');
    s = await snap(cdp);
    assert(s.cards.every((c) => c.ai.hidden) && s.ai.stopHidden === false && s.ai.buttonDisabled, 'loading state should disable repeat and expose stop');
    await click(cdp, 'btnSecurityAiStop');
    s = await snap(cdp);
    assert(s.ai.state === 'stopped' && s.ai.resultHidden && s.ai.message.includes('已停止') && s.ai.message.includes('本地风险线索完整保留'), 'stop should settle safely');
    sameLocal(baseline, s, 'stopped AI');
    await sleep(1150);
    s = await snap(cdp);
    assert(s.ai.state === 'stopped' && s.ai.resultHidden && s.cards.every((c) => c.ai.hidden), 'late response after stop must be ignored');
    sameLocal(baseline, s, 'late response after stop');

    before = fake.requests.length;
    await click(cdp, 'btnSecurityAi');
    await waitFor(async () => (await snap(cdp)).ai.state === 'loading' && fake.requests.length > before, 3000, 'AI request before edit');
    await setSource(cdp, risk + '\n# harmless edit while AI pending');
    s = await snap(cdp);
    assert(s.state === 'idle' && s.resultHidden && s.cards.length === 0 && s.ai.cardHidden && s.ai.state === 'idle' && s.ai.resultHidden, 'edit should invalidate local results, cancel in-flight AI and hide its stale card');
    await sleep(1150);
    s = await snap(cdp);
    assert(s.state === 'idle' && s.cards.length === 0 && s.ai.cardHidden && s.ai.resultHidden && s.ai.summary === '', 'late response after edit must leave no stale AI text anywhere');

    await setSource(cdp, risk);
    await click(cdp, 'btnSecurityScan');
    s = await snap(cdp);
    sameLocal(baseline, s, 'rescan after edit');
    assert(s.ai.state === 'idle' && !s.ai.cardHidden && s.ai.resultHidden && s.cards.every((c) => c.ai.hidden), 'rescan should reset a clean optional AI slot');
    before = fake.requests.length;
    fake.control.mode = 'slow';
    await click(cdp, 'btnSecurityAi');
    await waitFor(async () => (await snap(cdp)).ai.state === 'loading' && fake.requests.length > before, 3000, 'AI request before rescans');
    await click(cdp, 'btnSecurityScan');
    s = await snap(cdp);
    assert(s.state === 'found' && s.cards.length === 3 && s.ai.state === 'idle' && !s.ai.cardHidden && s.ai.resultHidden, 'manual rescan while AI pending should cancel old AI and keep fresh local results');
    sameLocal(baseline, s, 'rescan during pending AI');
    await sleep(1150);
    s = await snap(cdp);
    assert(s.ai.state === 'idle' && s.ai.resultHidden && s.cards.every((c) => c.ai.hidden) && !s.ai.summary, 'late response after manual rescan must be discarded');

    fake.control.mode = 'normal';
    await click(cdp, 'btnSecurityAi');
    s = await waitAi(cdp, 'done', 'final normal AI review');
    sameLocal(baseline, s, 'final normal AI review');
    if (process.env.CODELENS_D12_SCREENSHOT) {
      const screenshotRisk = [
        'import os',
        '# 本地安全扫描演示：参数来自外部时，危险调用可能被利用。',
        'def risky(user_input):',
        '    note = "这段文本只是普通字符串，不是可执行调用。"',
        '    eval(user_input)',
        '    password = "demo-secret-value"',
        '    query = "SELECT * FROM users WHERE id = " + user_input',
        '    return query',
      ].join('\n');
      await setSource(cdp, screenshotRisk);
      await click(cdp, 'btnSecurityScan');
      s = await snap(cdp);
      assert(s.state === 'found' && s.cards.length === 3 && s.cards.map((c) => c.line).join(',') === '5,6,7' && s.cards.some((c) => c.evidence === '[已隐藏疑似凭据内容]'), 'screenshot fixture should show three real annotations with the credential masked');
      await click(cdp, 'btnSecurityAi');
      s = await waitAi(cdp, 'done', 'screenshot normal AI review');
      assert(s.cards.every((c) => !c.ai.hidden && c.ai.opinions === 1), 'screenshot should show the three source-labelled AI annotations');
      await cdp.evaluate(`document.querySelector('#securityFindings .security-finding[data-line="5"]').scrollIntoView({ block: 'center' })`);
      await sleep(450);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const file = path.join(root, process.env.CODELENS_D12_SCREENSHOT);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + file);
    }
    assert(state.errors.length === 0, 'page exceptions: ' + state.errors.join('\n'));
    assert(state.consoleErrors.length === 0, 'console errors: ' + state.consoleErrors.join('\n'));
    assert(!JSON.stringify(state).includes('hunter2') && !JSON.stringify(state).includes('D12_UPSTREAM_SENTINEL'), 'expected error logging must not echo upstream body or credentials');
    console.log('[pass] Day 12 optional AI security review: no-key sends nothing, requests contain fixed local metadata only (no source/comments/strings/secrets), valid AI notes are source-labelled and attached only to matching local cards, invented lines/rules/duplicates are discarded, upstream errors/malformed JSON/all-invalid replies preserve local findings without echo, stop/edit/rescan discard late replies, output credentials/HTML are inert');
  } catch (error) { console.error('[FAIL] ' + error.stack); process.exitCode = 1; } finally { await cleanup(state); if (fake) fake.server.close(); }
})();
