/* Day 11 acceptance: local static security scan, truthful line findings, jump links, stale/empty/large states. */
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
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d11-'));
  const port = await freePort();
  const env = { ...process.env, CODELENS_DISABLE_AI: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const state = { child: null, cdp: null, userData, errors: [], consoleErrors: [] };
  state.child = spawn(electron, [root, `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`], { cwd: root, env, stdio: ['ignore', 'ignore', 'ignore'] });
  const targets = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page'), 20000, 'page target');
  state.cdp = new Cdp(targets[0].webSocketDebuggerUrl); await state.cdp.open();
  state.cdp.ws.addEventListener('message', (event) => { let m; try { m = JSON.parse(event.data); } catch { return; } if (m.method === 'Runtime.exceptionThrown') state.errors.push((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text); if (m.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(m.params.type)) state.consoleErrors.push(m.params.args.map((a) => a.value !== undefined ? String(a.value) : a.description).join(' ')); });
  await state.cdp.send('Runtime.enable');
  await waitFor(() => state.cdp.evaluate('!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready && window.CodeLensSecurity)'), 20000, 'app ready');
  return state;
}
async function cleanup(state) { if (!state) return; state.cdp.close(); try { spawnSync('taskkill', ['/PID', String(state.child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} await sleep(150); for (let i = 0; i < 5; i++) { try { fs.rmSync(state.userData, { recursive: true, force: true }); break; } catch { await sleep(150); } } }
async function setSource(cdp, text) { await cdp.evaluate(`(() => { const i = document.getElementById('codeInput'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(260); }
const click = (cdp, id) => cdp.evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
const SNAP = `(() => ({
  state: document.getElementById('securityStatus').dataset.state,
  message: document.getElementById('securityStatus').textContent,
  resultHidden: document.getElementById('securityResult').hidden,
  cleanHidden: document.getElementById('securityClean').hidden,
  total: document.getElementById('securityTotal').textContent,
  high: document.getElementById('securityHigh').textContent,
  medium: document.getElementById('securityMedium').textContent,
  low: document.getElementById('securityLow').textContent,
  cards: Array.from(document.querySelectorAll('#securityFindings .security-finding')).map((c) => ({ line: Number(c.dataset.line), severity: c.dataset.severity, rule: c.dataset.rule, title: c.querySelector('strong').textContent, evidence: c.querySelector('.security-finding-evidence').textContent, text: c.textContent })),
  tabNames: Array.from(document.querySelectorAll('#rightTabs .tab')).map((t) => t.dataset.tab),
  meta: document.getElementById('securityCodeMeta').textContent,
  code: window.__codelens.state.code,
  active: window.__codelens.state.activeTab,
  securityText: document.getElementById('tab-security').textContent,
}))()`;
const snap = (cdp) => cdp.evaluate(SNAP);

const risk = [
  'import os',
  '',
  'def risky(user_input):',
  '    eval(user_input)',
  '    os.system("echo " + user_input)',
  '    pickle.loads(user_input)',
  '    yaml.load(user_input)',
  '    requests.get("https://example.test", verify=False)',
  '    hashlib.md5(user_input.encode()).hexdigest()',
  '    password = "hunter2-secret-value"',
  '    query = "SELECT * FROM users WHERE id = " + user_input',
  '    return query',
].join('\n');
const riskIds = ['dynamic-eval', 'os-command', 'unsafe-deserialization', 'yaml-unsafe-load', 'tls-verify-off', 'weak-hash', 'hardcoded-secret', 'sql-injection'];
const jsRisk = [
  "const note = 'safe text';",
  "const password = 'js-secret-value';",
  'eval(input);',
  "child_process.exec('ls ' + input);",
  "document.getElementById('out').innerHTML = userInput;",
  'const sql = `SELECT * FROM users WHERE id = ${userId}`;',
  "crypto.createHash('md5').update(input).digest('hex');",
  "// eval(input) child_process.exec('rm -rf /')",
  "const hint = 'eval(input) and child_process.exec(cmd)';",
].join('\n');
const safe = [
  '# eval(user_input) and os.system(cmd) are dangerous',
  'def add(a, b):',
  '    """Never call eval(x) or pickle.loads(data)."""',
  '    hint = "eval(x); os.system(cmd); password = \'not-a-real-secret\'"',
  '    return a + b',
].join('\n');
const screenshotCode = [
  'import os',
  'def risky(user_input):',
  '    eval(user_input)',
  '    os.system("echo " + user_input)',
  '    password = "demo-secret-value"',
  '    query = "SELECT * FROM users WHERE id = " + user_input',
  '    return query',
].join('\n');

(async () => {
  let state;
  try {
    state = await launch();
    const { cdp } = state;
    assert((await cdp.evaluate(`window.__codelens.state.config.hasKey`)) === false, 'security scan must run without an AI key');
    const pure = await cdp.evaluate(`(() => {
      const S = window.CodeLensSecurity;
      const p = S.scan(${JSON.stringify(risk)}, 'python');
      const j = S.scan(${JSON.stringify(jsRisk)}, 'javascript');
      const s = S.scan(${JSON.stringify(safe)}, 'python');
      const empty = S.scan('   \\n ', 'python');
      const dom = S.scan("box.innerHTML = '<b>static</b>';\\nbox.innerHTML = '<b>' + input;\\nbox.innerHTML = '<b>safe</b>';", 'javascript');
      const mixed = S.scan('eval(input); password = "hunter2-secret-value"', 'python');
      const incomplete = S.scan('def broken(:\\n    eval(input)', 'python');
      let big = null; try { S.scan('x'.repeat(30001), 'plain'); } catch (e) { big = e.code; }
      return { p, j, s, empty, big, dom, mixed, incomplete };
    })()`);
    assert(JSON.stringify(pure.p.findings.map((f) => f.ruleId)) === JSON.stringify(riskIds), 'Python rules should each hit exactly the intended line: ' + JSON.stringify(pure.p.findings));
    assert(pure.p.findings.map((f) => f.line).join(',') === '4,5,6,7,8,9,10,11', 'Python findings should point to original source lines');
    const py = Object.fromEntries(pure.p.findings.map((f) => [f.ruleId, f]));
    assert(py['dynamic-eval'].severity === 'high' && py['tls-verify-off'].severity === 'medium' && py['weak-hash'].severity === 'low', 'severity labels should be high/medium/low');
    assert(py['hardcoded-secret'].evidence === '[已隐藏疑似凭据内容]' && !JSON.stringify(pure.p).includes('hunter2'), 'static report must not echo the matched credential value');
    assert(pure.j.findings.map((f) => f.ruleId).join(',') === 'hardcoded-secret,dynamic-eval,node-exec,dom-raw-html,sql-injection,weak-hash', 'JS rules should hit only real calls or assignments, not comments/strings: ' + JSON.stringify(pure.j.findings));
    assert(pure.j.findings.map((f) => f.line).join(',') === '2,3,4,5,6,7', 'JS line numbers should remain exact');
    assert(pure.s.findings.length === 0, 'comments, docstrings and string examples must not produce findings: ' + JSON.stringify(pure.s.findings));
    assert(pure.dom.findings.length === 1 && pure.dom.findings[0].ruleId === 'dom-raw-html' && pure.dom.findings[0].line === 2, 'static HTML literals should be safe, while a quoted prefix concatenated with input remains dynamic: ' + JSON.stringify(pure.dom.findings));
    assert(pure.mixed.findings.length === 2 && pure.mixed.findings.every((f) => f.evidence === '[已隐藏疑似凭据内容]') && !JSON.stringify(pure.mixed).includes('hunter2'), 'all findings on a line containing a credential must hide its value');
    assert(pure.incomplete.findings.length === 1 && pure.incomplete.findings[0].line === 2 && pure.incomplete.findings[0].ruleId === 'dynamic-eval', 'incomplete syntax should be scanned as lines without crashing or inventing findings');
    assert(pure.empty.empty === true && pure.empty.findings.length === 0, 'blank text should be explicitly empty');
    assert(pure.big === 'TOO_LARGE', 'scan cap should fail explicitly');

    let s = await snap(cdp);
    assert(s.active === 'overview' && s.resultHidden && s.cleanHidden && s.cards.length === 0 && s.meta === '当前没有代码', 'initial view should be idle and show no stale findings');
    // Day 13+ intentionally append more tabs after security; this day only owns its place after diff.
    assert(s.tabNames.slice(0, 7).join(',') === 'overview,explain,debug,run,tests,diff,security', 'security tab should append after existing tabs without removing them');
    await cdp.evaluate(`document.querySelector('#rightTabs [data-tab="security"]').click()`);
    await waitFor(() => cdp.evaluate(`document.getElementById('tab-security').classList.contains('active')`), 2000, 'security tab active');
    await click(cdp, 'btnSecurityScan');
    s = await snap(cdp);
    assert(s.state === 'empty' && /没有可扫描/.test(s.message) && s.resultHidden, 'empty code should be rejected gently');

    await setSource(cdp, risk);
    await click(cdp, 'btnSecurityScan');
    s = await snap(cdp);
    assert(s.state === 'found' && s.resultHidden === false && s.cleanHidden === true, 'risky code should show findings');
    assert(s.total === '8' && s.high === '5' && s.medium === '2' && s.low === '1', 'summary should count 8 findings as high 5 / medium 2 / low 1: ' + JSON.stringify(s));
    assert(s.cards.length === 8 && s.cards.every((card, i) => card.rule === riskIds[i] && card.line === i + 4), 'each rule should appear once at the right line');
    assert(s.cards.every((card) => card.text.includes('定位到第 ' + card.line + ' 行')), 'each finding should be an explicit jump affordance');
    assert(!s.securityText.includes('hunter2'), 'credential must not appear anywhere in the rendered security report');
    assert(s.code === risk, 'scanning must not modify the code');

    await cdp.evaluate(`document.querySelector('#securityFindings .security-finding[data-line="4"]').click()`);
    await waitFor(() => cdp.evaluate(`!!document.querySelector('#codeLines .code-line.security-line-hit[data-line="4"]')`), 2500, 'finding jump highlights source line');
    assert(await cdp.evaluate(`document.querySelector('#codeLines .security-line-hit').textContent.includes('eval(user_input)')`), 'jump target should contain the risky call from the report');

    await setSource(cdp, risk + '\n# harmless edit');
    await waitFor(async () => (await snap(cdp)).state === 'idle', 2000, 'code edit invalidates old findings');
    s = await snap(cdp);
    assert(/重新扫描/.test(s.message) && s.resultHidden && s.cards.length === 0 && s.code.endsWith('# harmless edit'), 'stale result must disappear after an edit; no auto rescan');

    await setSource(cdp, safe);
    await click(cdp, 'btnSecurityScan');
    s = await snap(cdp);
    assert(s.state === 'clean' && s.resultHidden === true && s.cleanHidden === false && s.cards.length === 0, 'safe sample should explicitly say no covered risk, not prove safety');
    assert(/不代表代码绝对安全/.test(s.securityText) && /无法证明/.test(s.securityText), 'clean state must bound its claim');
    await click(cdp, 'btnSecurityClear');
    s = await snap(cdp);
    assert(s.state === 'idle' && s.resultHidden && s.cleanHidden && s.code === safe, 'clear should only clear the report');

    await setSource(cdp, jsRisk);
    await cdp.evaluate(`window.__codelens.setTab('security')`);
    await click(cdp, 'btnSecurityScan');
    s = await snap(cdp);
    assert(s.state === 'found' && s.cards.some((c) => c.rule === 'dom-raw-html' && c.line === 5) && s.cards.some((c) => c.rule === 'sql-injection' && c.line === 6), 'JS findings should be shown through the same UI');
    assert(!s.cards.some((c) => c.line === 8 || c.line === 9), 'commented or stringified dangerous examples should not reach the UI');

    await setSource(cdp, 'x'.repeat(30001));
    await cdp.evaluate(`window.__codelens.setTab('security')`);
    await click(cdp, 'btnSecurityScan');
    s = await snap(cdp);
    assert(s.state === 'too-large' && /30,000/.test(s.message) && s.resultHidden, 'oversized input should explain the cap without scanning');

    await setSource(cdp, screenshotCode);
    await cdp.evaluate(`window.__codelens.setTab('security')`);
    await cdp.evaluate(`window.__codelens.runAnalyze()`);
    await waitFor(() => cdp.evaluate(`!!window.__codelens.state.analysis`), 6000, 'source analysis for screenshot/line jump');
    await cdp.evaluate(`window.__codelens.setTab('security')`);
    await cdp.evaluate(`window.__netCount = 0; if (!window.__origFetch) { window.__origFetch = window.fetch; window.fetch = function () { window.__netCount++; return window.__origFetch.apply(this, arguments); }; }`);
    await click(cdp, 'btnSecurityScan');
    s = await snap(cdp);
    assert(s.state === 'found' && s.total === '4' && s.high === '4' && s.cards.length === 4, 'screenshot sample should show four high-risk findings: ' + JSON.stringify(s));
    assert((await cdp.evaluate(`window.__netCount`)) === 0, 'local scan must not issue network requests');
    if (process.env.CODELENS_D11_SCREENSHOT) {
      await cdp.evaluate(`document.querySelector('.tab-body').scrollTop = 0`);
      await sleep(450);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const file = path.join(root, process.env.CODELENS_D11_SCREENSHOT); fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64')); console.log('[evidence] screenshot: ' + file);
    }
    assert(state.errors.length === 0, 'page exceptions: ' + state.errors.join('\n'));
    assert(state.consoleErrors.length === 0, 'console errors: ' + state.consoleErrors.join('\n'));
    console.log('[pass] Day 11 local security scan: 13 local rules, Python + JS exact line/severity findings, comments/strings ignored, credential value redacted, click-to-source, clean/empty/too-large/stale/clear states, no code modification or network/AI key required');
  } catch (err) { console.error('[FAIL] ' + err.stack); process.exitCode = 1; }
  finally { await cleanup(state); }
})();
