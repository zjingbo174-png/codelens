/* Day 29 acceptance: runtime/support diagnostics, bounded logs, redaction, export cancel/failure. */
'use strict';
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
function freePort() { return new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
async function waitFor(fn, ms, label) { const end = Date.now() + ms; let last; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(60); } throw new Error('timeout waiting for ' + label + (last ? ': ' + last.message : '')); }
class Cdp {
  constructor(url) { this.ws = new WebSocket(url); this.id = 1; this.pending = new Map(); }
  open() { return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('CDP connect timeout')), 10000); this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }); this.ws.addEventListener('error', reject); this.ws.addEventListener('message', (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message || 'CDP error')) : p.resolve(m.result); } }); }); }
  send(method, params) { const id = this.id++; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params: params || {} })); }); }
  async evaluate(expression) { const res = await Promise.race([this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }), new Promise((_, reject) => setTimeout(() => reject(new Error('CDP evaluate timeout')), 30000))]); if (res.exceptionDetails) throw new Error('page error: ' + res.exceptionDetails.text + ' ' + ((res.exceptionDetails.exception || {}).description || '')); return res.result ? res.result.value : undefined; }
  close() { try { this.ws.close(); } catch { /* closed */ } }
}
async function launch(userData) {
  const port = await freePort(); const env = { ...process.env, CODELENS_D29_TEST: '1' }; delete env.ELECTRON_RUN_AS_NODE; delete env.CODELENS_DISABLE_AI;
  const state = { child: null, cdp: null, errors: [] };
  state.child = spawn(electron, [root, `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`], { cwd: root, env, stdio: ['ignore', 'ignore', 'ignore'] });
  const targets = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page'), 20000, 'page target');
  state.cdp = new Cdp(targets[0].webSocketDebuggerUrl); await state.cdp.open();
  state.cdp.ws.addEventListener('message', (event) => { let m; try { m = JSON.parse(event.data); } catch { return; } if (m.method === 'Runtime.exceptionThrown') state.errors.push((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text); });
  await state.cdp.send('Runtime.enable'); await state.cdp.send('Page.enable');
  await waitFor(async () => state.cdp.evaluate(`!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready && window.CodeLensHost)`), 20000, 'application ready');
  return state;
}
async function closeState(state) { if (!state) return; try { if (state.cdp) await Promise.race([state.cdp.send('Browser.close'), sleep(800)]); } catch { /* close */ } state.cdp && state.cdp.close(); for (let i = 0; i < 30 && state.child.exitCode === null; i++) await sleep(100); if (state.child.exitCode === null) spawnSync('taskkill', ['/PID', String(state.child.pid), '/T', '/F'], { stdio: 'ignore' }); await sleep(300); }
const click = (cdp, id) => cdp.evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-d29-')); const userData = path.join(temp, 'profile'); fs.mkdirSync(userData, { recursive: true });
const exportPath = path.join(temp, 'diagnostics.json'); const cancelPath = path.join(temp, 'cancel.json'); const failPath = path.join(temp, 'fail.json');
let app;
(async () => {
  try {
    app = await launch(userData); const cdp = app.cdp;
    const configured = await cdp.evaluate(`window.api.saveConfig({apiBase:'https://example.invalid/v1', model:'diag-test', apiKey:'sk-d29-config-secret-XYZ'})`);
    assert(configured.ok && configured.config.hasKey, 'fixture key must be saved encrypted');
    // Controlled bad input deliberately contains several kinds of secrets and personal data.
    const rawSecrets = ['sk-d29-supersecret-123', 'hunter-pro-password', 'sk-d29-json-secret', 'VERY_PRIVATE_CODE_9841', 'private.person@example.com', '13800138000', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzZWNyZXQifQ.signatureVALUE'];
    const proof = await cdp.evaluate(`(async()=>{
      await window.api.reportDiagnosticError('Authorization: Bearer sk-d29-supersecret-123 password=hunter-pro-password apiKey: "sk-d29-json-secret"');
      await window.api.reportDiagnosticError('用户输入：VERY_PRIVATE_CODE_9841 email private.person@example.com phone 13800138000 jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzZWNyZXQifQ.signatureVALUE');
      return window.api.diagnosticsSnapshot();
    })()`);
    const rawJson = JSON.stringify(proof);
    for (const secret of rawSecrets) assert(!rawJson.includes(secret), 'diagnostic snapshot leaked a controlled secret: ' + secret.slice(0, 8));
    assert(proof.logs.recent.some((e) => e.level === 'error' && e.event === 'renderer.error'), 'recent renderer errors must be collected');
    assert(proof.logs.recent.some((e) => e.detail.includes('[REDACTED]')), 'redaction marker must be visible in sanitized log detail');
    assert(proof.app.version && proof.app.electron && proof.app.node && proof.app.platform, 'snapshot must include app/runtime versions');
    assert(proof.runtime.javascript.available && proof.runtime.javascript.version, 'JavaScript runtime availability must be reported');
    assert(proof.runtime.python && typeof proof.runtime.python.available === 'boolean', 'Python availability must be explicitly reported');
    assert(Array.isArray(proof.support.runAndTrace) && proof.support.runAndTrace.includes('javascript'), 'supported languages must be reported');
    assert(!rawJson.includes('diag-test') && !rawJson.includes('sk-d29-config-secret'), 'diagnostics must not export saved configuration secrets/model');
    console.log('[ok] snapshot includes version, real runtime availability and redacted error summaries; controlled secrets/PII absent');

    await click(cdp, 'btnSettings');
    await waitFor(async () => (await cdp.evaluate(`diagSummary.textContent`)).includes('CodeLens'), 5000, 'diagnostic summary rendered');
    const uiText = await cdp.evaluate(`diagSummary.textContent + ' ' + diagDetail.textContent`); assert(uiText.includes('运行支持') && uiText.includes('JavaScript'), 'settings must visibly show runtime/support status');
    await click(cdp, 'btnDiagOpenLogs');
    const opened = await waitFor(async () => { const t = await cdp.evaluate(`diagStatus.textContent`); return t.includes('已打开本地日志目录') ? t : null; }, 4000, 'open logs status');
    const logDir = path.join(userData, 'logs'); const logFile = path.join(logDir, 'codelens.log'); assert(fs.existsSync(logFile), 'open-log action must ensure real local log file exists');
    const diskBefore = fs.readFileSync(logFile, 'utf8'); for (const secret of rawSecrets) assert(!diskBefore.includes(secret), 'disk log leaked controlled secret'); assert(diskBefore.includes('[REDACTED]'), 'disk log must contain sanitized marker');
    console.log('[ok] settings UI shows support status and opens the real log directory; disk log is sanitized');

    const exported = await cdp.evaluate(`window.CodeLensHost.exportDiagnostics({testPath:${JSON.stringify(exportPath)}})`);
    assert(exported && exported.ok && exported.bytes > 100, 'normal export must succeed through host action');
    assert(fs.existsSync(exportPath), 'exported diagnostics file missing');
    const saved = JSON.parse(fs.readFileSync(exportPath, 'utf8')); assert(saved.app && saved.runtime && saved.logs && saved.logs.recent.length >= 2, 'export must include version/runtime/recent logs');
    assert(saved.logs.recent.some((e) => e.event === 'renderer.error'), 'export must include recent errors'); assert(!JSON.stringify(saved).includes('sk-d29-config-secret'), 'exported file contains config key');
    const successText = await cdp.evaluate(`diagStatus.textContent`); assert(successText.includes('已导出') && successText.includes('脱敏'), 'UI must show nonblocking export success');
    console.log('[ok] exported JSON contains version/runtime/recent errors and stays sanitized');

    const cancelResult = await cdp.evaluate(`window.CodeLensHost.exportDiagnostics({testMode:'cancel',testPath:${JSON.stringify(cancelPath)}})`);
    assert(cancelResult && cancelResult.ok === false && cancelResult.canceled === true, 'cancel must be reported as cancel, not failure');
    assert(!fs.existsSync(cancelPath), 'cancelled export must write no file');
    assert((await cdp.evaluate(`diagStatus.textContent`)).includes('已取消导出'), 'UI must show cancellation');
    const failResult = await cdp.evaluate(`window.CodeLensHost.exportDiagnostics({testMode:'fail',testPath:${JSON.stringify(failPath)}})`);
    assert(failResult && failResult.ok === false && failResult.error, 'write failure must return explicit error'); assert(!fs.existsSync(failPath), 'failed export must write no file');
    const failUi = await cdp.evaluate(`({text:diagStatus.textContent,cls:diagStatus.className,modal:settingsModal.hidden})`); assert(failUi.text.includes('导出失败') && failUi.cls.includes('error') && !failUi.modal, 'failure must be shown without closing UI');
    await click(cdp, 'btnDiagRefresh'); await waitFor(async () => (await cdp.evaluate(`diagSummary.textContent`)).includes('CodeLens'), 3000, 'refresh after failure');
    console.log('[ok] export cancel and write failure are explicit, write no file, and leave UI usable');

    // Flood enough long entries to rotate the active file; both files and the ring must stay bounded.
    const flood = await cdp.evaluate(`(async()=>{ for(let i=0;i<130;i++){ await window.api.reportDiagnosticError('bounded-log-sample-'+i+' '+'x'.repeat(900)); } return window.api.diagnosticsSnapshot(); })()`);
    const active = fs.statSync(logFile).size; const rotatedPath = logFile + '.1'; const rotated = fs.existsSync(rotatedPath) ? fs.statSync(rotatedPath).size : 0;
    assert(active <= 65536 && rotated <= 65536, `log files exceed cap: active=${active}, rotated=${rotated}`); assert(rotated > 0, 'large logging should exercise rotation'); assert(flood.logs.recent.length <= 200, 'in-memory recent log exceeds ring cap');
    console.log(`[ok] bounded logs: active=${active} B, rotated=${rotated} B, ring=${flood.logs.recent.length} entries`);

    if (process.env.CODELENS_D29_SCREENSHOT) {
      await cdp.evaluate(`window.CodeLensHost.exportDiagnostics({testPath:${JSON.stringify(exportPath)}})`);
      await cdp.evaluate(`document.getElementById('diagnosticBox').scrollIntoView({block:'center'})`); await sleep(500);
      const image = await cdp.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(root, process.env.CODELENS_D29_SCREENSHOT), Buffer.from(image.data, 'base64'));
      console.log('[evidence] screenshot: ' + path.join(root, process.env.CODELENS_D29_SCREENSHOT));
    }
    assert(app.errors.length === 0, 'unexpected renderer exception: ' + app.errors.join(' | '));
    console.log('[pass] Day 29 diagnostics: runtime/support snapshot, recent redacted errors, local size-capped rotating log, cancel/failure-safe sanitized export');
  } finally { await closeState(app); }
})().catch((err) => { console.error(err.stack || err); process.exit(1); });
