/* Day 30 acceptance: explicit trusted update checks, verified download, confirmation and dirty-edit guard. */
'use strict';
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
function freePort() { return new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }
async function waitFor(fn, ms, label) { const end = Date.now() + ms; let last; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(60); } throw new Error('timeout waiting for ' + label + (last ? ': ' + last.message : '')); }
class Cdp {
  constructor(url) { this.ws = new WebSocket(url); this.id = 1; this.pending = new Map(); }
  open() { return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('CDP connect timeout')), 10000); this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }); this.ws.addEventListener('error', reject); this.ws.addEventListener('message', (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message || 'CDP error')) : p.resolve(m.result); } }); }); }
  send(method, params) { const id = this.id++; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params: params || {} })); }); }
  async evaluate(expression) { const res = await Promise.race([this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }), new Promise((_, reject) => setTimeout(() => reject(new Error('CDP evaluate timeout')), 30000))]); if (res.exceptionDetails) throw new Error('page error: ' + res.exceptionDetails.text + ' ' + ((res.exceptionDetails.exception || {}).description || '')); return res.result ? res.result.value : undefined; }
  close() { try { this.ws.close(); } catch { /* closed */ } }
}
async function launch(userData, feed) {
  const port = await freePort(); const env = { ...process.env, CODELENS_D30_TEST: '1', CODELENS_D30_FEED: feed }; delete env.ELECTRON_RUN_AS_NODE; delete env.CODELENS_DISABLE_AI;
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
(async () => {
  let app; let server;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-d30-')); const userData = path.join(temp, 'profile'); fs.mkdirSync(userData, { recursive: true });
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const verMatch = String(pkg.version || '2.0.0').match(/^(\d+)\.(\d+)\.(\d+)/);
  const nextVersion = verMatch ? `${verMatch[1]}.${Number(verMatch[2]) + 1}.0` : '9.0.0';
  const good = Buffer.from('MZ-CODELENS-D30-CONTROLLED-TEST-INSTALLER-PAYLOAD-' + 'A'.repeat(2048));
  const goodHash = sha256(good); let mode = 'uptodate'; const requests = [];
  server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/latest') {
      const json = (v) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
      if (mode === 'error500') { res.writeHead(500); res.end('no'); return; }
      if (mode === 'invalid') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{oops'); return; }
      if (mode === 'slow') { setTimeout(() => json({ tag_name: `v${nextVersion}`, body: 'slow' }), 1200); return; }
      if (mode === 'uptodate') { json({ tag_name: `v${pkg.version}`, body: 'same', assets: [] }); return; }
      const assetUrl = `http://127.0.0.1:${server.address().port}/asset.exe`;
      json({
        tag_name: `v${nextVersion}`, body: mode === 'untrusted' ? 'D30 notes: <img src=x onerror="window.__updatePwned=1"> fixed things' : '修复了若干边界问题，并改进了稳定性。', assets: [{
          name: `codelens-${nextVersion}.exe`, size: good.length,
          browser_download_url: mode === 'untrusted' ? 'https://untrusted.example.invalid/asset.exe' : assetUrl,
          digest: 'sha256:' + goodHash,
        }],
      });
      return;
    }
    if (req.url === '/asset.exe') {
      if (mode === 'badhash') { res.writeHead(200, { 'content-type': 'application/octet-stream' }); res.end(Buffer.from(good).fill('B', 0, 20)); return; }
      if (mode === 'slowsend') { res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': good.length }); res.flushHeaders(); setTimeout(() => res.end(good), 900); return; }
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': good.length }); res.end(good); return;
    }
    res.writeHead(404); res.end('missing');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const feed = `http://127.0.0.1:${server.address().port}/latest`;
  try {
    app = await launch(userData, feed); const cdp = app.cdp;
    await sleep(1200);
    assert(requests.length === 0, 'updates must never check automatically at startup');
    await cdp.evaluate(`document.getElementById('btnSettings').click()`);
    await waitFor(async () => (await cdp.evaluate(`updateSummary.textContent`)).includes('尚未检查更新'), 5000, 'idle update state');
    assert((await cdp.evaluate(`btnUpdateDownload.hidden && btnUpdateInstall.hidden`)), 'download/install controls must stay hidden before an available update');
    console.log('[ok] update check is explicit: zero feed requests on startup, idle UI and hidden install actions');

    await cdp.evaluate(`btnUpdateCheck.click()`);
    await waitFor(async () => (await cdp.evaluate(`updateSummary.textContent`)).includes('最新版本'), 5000, 'up-to-date state');
    assert(requests.length === 1 && requests[0] === '/latest', 'check should call the configured feed once');
    assert((await cdp.evaluate(`btnUpdateDownload.hidden && btnUpdateInstall.hidden`)), 'up-to-date offer must not offer a download');
    console.log('[ok] same/older version is reported as up-to-date with no download or install controls');

    mode = 'error500'; await cdp.evaluate(`btnUpdateCheck.click()`); await waitFor(async () => (await cdp.evaluate(`updateStatus.textContent`)).includes('HTTP 500'), 5000, 'HTTP failure state');
    assert(!(await cdp.evaluate(`btnUpdateCheck.disabled`)), 'check must recover to enabled after HTTP failure');
    mode = 'slow'; await cdp.evaluate(`btnUpdateCheck.click()`); await waitFor(async () => (await cdp.evaluate(`updateStatus.textContent`)).includes('超时'), 5000, 'timeout state');
    mode = 'invalid'; await cdp.evaluate(`btnUpdateCheck.click()`); await waitFor(async () => (await cdp.evaluate(`updateStatus.textContent`)).includes('无法识别'), 5000, 'invalid metadata state');
    assert(!(await cdp.evaluate(`btnUpdateInstall.hidden`)) === false, 'failed checks must not expose install');
    assert((await cdp.evaluate(`btnUpdateDownload.hidden`)), 'failed checks with no version must not expose download');
    console.log('[ok] HTTP error, real timeout and malformed metadata show explicit recoverable errors without install controls');

    mode = 'untrusted'; await cdp.evaluate(`btnUpdateCheck.click()`); await waitFor(async () => (await cdp.evaluate(`updateSummary.textContent`)).includes('发现新版本'), 5000, 'untrusted asset offer');
    const notes = await cdp.evaluate(`({text:updateNotes.textContent,pwned:!!window.__updatePwned,imgs:updateNotes.querySelectorAll('img').length})`);
    assert(notes.text.includes('<img') && !notes.pwned && notes.imgs === 0, 'release notes must render as literal text');
    await cdp.evaluate(`btnUpdateDownload.click()`);
    await waitFor(async () => (await cdp.evaluate(`updateStatus.textContent`)).includes('受信任范围'), 5000, 'untrusted asset rejection');
    assert(!fs.existsSync(path.join(userData, 'updates')) || fs.readdirSync(path.join(userData, 'updates')).length === 0, 'untrusted asset must not be saved');
    console.log('[ok] release notes are literal text; untrusted download host is rejected before any file is written');

    mode = 'badhash'; await cdp.evaluate(`btnUpdateCheck.click()`); await waitFor(async () => (await cdp.evaluate(`updateSummary.textContent`)).includes('发现新版本'), 5000, 'offer before tampered download');
    await cdp.evaluate(`btnUpdateDownload.click()`);
    await waitFor(async () => (await cdp.evaluate(`updateStatus.textContent`)).includes('校验不一致'), 6000, 'hash mismatch rejection');
    let st = await cdp.evaluate(`window.api.updateState()`); assert(st.status === 'error' && !st.filePath, 'hash mismatch must not produce ready state');
    assert(!fs.existsSync(path.join(userData, 'updates')) || fs.readdirSync(path.join(userData, 'updates')).length === 0, 'tampered package/partial must be deleted');
    assert((await cdp.evaluate(`!btnUpdateDownload.hidden`)) && (await cdp.evaluate(`btnUpdateInstall.hidden`)), 'download retry offered but install remains hidden');
    console.log('[ok] SHA-256 mismatch is rejected, ready state is not entered, partial/tampered file is removed and retry is offered');

    mode = 'slowsend'; await cdp.evaluate(`btnUpdateCheck.click()`); await waitFor(async () => (await cdp.evaluate(`updateSummary.textContent`)).includes('发现新版本'), 5000, 'good offer');
    await cdp.evaluate(`btnUpdateDownload.click()`);
    await waitFor(async () => (await cdp.evaluate(`updateSummary.textContent`)).includes('正在下载并校验'), 3000, 'visible downloading state');
    const editProof = await cdp.evaluate(`(()=>{const input=document.getElementById('codeInput'); input.value='x = 1\\n# edit while download runs'; input.dispatchEvent(new Event('input',{bubbles:true})); return {code:input.value,dirty:window.CodeLensHost.hasUnsavedWork(),modal:!settingsModal.hidden};})()`);
    assert(editProof.dirty && editProof.modal && editProof.code.includes('edit while download runs'), 'the editor must stay usable and keep edits while download runs');
    await waitFor(async () => (await cdp.evaluate(`updateSummary.textContent`)).includes('尚未安装'), 7000, 'verified ready state');
    st = await cdp.evaluate(`window.api.updateState()`); assert(st.status === 'ready' && st.confirmed === false && st.manualRestart === true, 'verified package awaits explicit confirmation');
    assert(fs.existsSync(st.filePath) && sha256(fs.readFileSync(st.filePath)) === goodHash, 'saved package bytes must match the trusted digest');
    assert(!fs.existsSync(st.filePath + '.part'), 'completed download must not leave a partial file');
    assert((await cdp.evaluate(`codeInput.value`)).includes('edit while download runs'), 'download completion must not discard the concurrent edit');
    assert((await cdp.evaluate(`!btnUpdateInstall.hidden && btnUpdateDownload.hidden`)), 'ready state shows confirmation action only');
    console.log('[ok] download is non-blocking, verified bytes are saved with no partial, and the concurrent edit is preserved');

    if (process.env.CODELENS_D30_SCREENSHOT) {
      await cdp.evaluate(`btnUpdateInstall.click()`);
      await cdp.evaluate(`document.getElementById('updateBox').scrollIntoView({block:'center'})`);
      await sleep(350);
      await cdp.send('Page.bringToFront');
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const output = path.join(root, process.env.CODELENS_D30_SCREENSHOT);
      fs.mkdirSync(path.dirname(output), { recursive: true });
      fs.writeFileSync(output, Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot:', output);
    }

    assert(app.child.exitCode === null, 'app must remain running after download');
    await cdp.evaluate(`btnUpdateInstall.click()`); await sleep(250);
    st = await cdp.evaluate(`window.api.updateState()`); assert(st.status === 'ready' && !(await cdp.evaluate(`updateConfirm.hidden`)), 'first click only reveals explicit in-app confirmation');
    await cdp.evaluate(`btnUpdateCancel.click()`); await sleep(200);
    assert((await cdp.evaluate(`updateConfirm.hidden`)) && (await cdp.evaluate(`window.api.updateState()`)).status === 'ready', 'cancel keeps ready package uninstalled');
    const noConfirm = await cdp.evaluate(`window.api.updateInstall({confirmed:false,hasUnsaved:false})`); assert(noConfirm.ok === false && /确认/.test(noConfirm.error), 'main process must reject unconfirmed install');
    await cdp.evaluate(`btnUpdateInstall.click()`); await sleep(150); await cdp.evaluate(`btnUpdateConfirm.click()`);
    await waitFor(async () => (await cdp.evaluate(`updateStatus.textContent`)).includes('尚未重新解析'), 3000, 'dirty edit install guard');
    st = await cdp.evaluate(`window.api.updateState()`); assert(st.status === 'ready' && st.confirmed === false, 'dirty guard must block install before confirmed state');
    assert((await cdp.evaluate(`codeInput.value`)).includes('edit while download runs') && app.child.exitCode === null, 'blocked install must preserve dirty code and keep app open');
    console.log('[ok] install requires two explicit actions; cancel and missing confirmation do nothing; dirty code blocks install and is preserved');

    // Clearing the unsaved editor gives an honest clean state; the already verified package can then be installed in controlled test mode.
    await cdp.evaluate(`window.confirm = () => true`);
    await cdp.evaluate(`document.getElementById('btnClear').click()`); await sleep(250);
    assert(!(await cdp.evaluate(`window.CodeLensHost.hasUnsavedWork()`)), 'cleared editor should be clean');
    await cdp.evaluate(`btnSettings.click()`); await waitFor(async () => (await cdp.evaluate(`updateSummary.textContent`)).includes('尚未安装'), 3000, 'ready view restored');
    await cdp.evaluate(`btnUpdateInstall.click()`); await sleep(150); await cdp.evaluate(`btnUpdateConfirm.click()`);
    await waitFor(async () => (await cdp.evaluate(`updateSummary.textContent`)).includes('已交由安装程序'), 3000, 'confirmed installing state');
    st = await cdp.evaluate(`window.api.updateState()`); assert(st.status === 'installing' && st.confirmed === true, 'only explicit confirmed clean install enters installing state');
    const installUi = await cdp.evaluate(`({status:updateStatus.textContent,alive:document.readyState,modal:!settingsModal.hidden})`);
    assert(installUi.status.includes('不会自动重启') && installUi.alive === 'complete' && app.child.exitCode === null, 'installer handoff must not silently restart/quit the app');
    assert(requests.filter((r) => r === '/asset.exe').length >= 2, 'downloads must have gone through the controlled feed only');
    assert(app.errors.length === 0, 'renderer errors: ' + app.errors.join(' | '));
    console.log('[pass] Day 30 update flow: explicit user-triggered trusted check, up-to-date/HTTP timeout/invalid states, untrusted host rejected, SHA-256 mismatch cleaned, verified non-blocking download, double confirmation with dirty-edit guard, no silent restart or data loss');
  } finally {
    await closeState(app);
    if (server) await new Promise((resolve) => server.close(resolve));
    try { fs.rmSync(temp, { recursive: true, force: true }); } catch { /* temp */ }
  }
})().catch((e) => { console.error('[FAIL]', e && e.stack || e); process.exitCode = 1; });
