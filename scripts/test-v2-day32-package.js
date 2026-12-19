/* Day 32 packaged-candidate smoke: launch CodeLens.exe from the packaged folder,
 * use a brand-new user-data directory, complete one local explanation and one real run.
 * No model key, no external network. Run after `npm run pack`.
 */
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('./test-harness-v2');

const root = h.root;
// Optional override lets release verification run the same smoke test from a freshly extracted ZIP.
const packageDir = process.env.CODELENS_D32_PACKAGE_DIR
  ? path.resolve(process.env.CODELENS_D32_PACKAGE_DIR)
  : path.join(root, 'release', 'CodeLens-win32-x64');
const executable = path.join(packageDir, 'CodeLens.exe');
const packagedManifest = path.join(packageDir, 'resources', 'app', 'package.json');
const cleanUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d32-package-'));
const state = { child: null, cdp: null, errors: [] };
let stderr = '';

async function close() {
  if (state.child) {
    try { spawnSync('taskkill', ['/PID', String(state.child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000 }); } catch (_) {}
  }
  if (state.cdp) state.cdp.close();
  await h.sleep(450);
  try { fs.rmSync(cleanUserData, { recursive: true, force: true }); } catch (_) {}
}

(async () => {
  h.assert(fs.existsSync(executable), 'packaged CodeLens.exe is missing: ' + executable);
  const manifest = JSON.parse(fs.readFileSync(packagedManifest, 'utf8'));
  const expectedVersion = require('../package.json').version;
  h.assert(manifest.version === expectedVersion, 'packaged manifest version should be ' + expectedVersion + ': ' + manifest.version);
  const resources = path.join(packageDir, 'resources', 'app');
  for (const rel of ['src/app.js', 'src/v2.js', 'src/v2-project.js', 'scripts/py-trace.py', 'scripts/js-trace.js', 'scripts/py-test-runner.py', 'ocr-lang/eng.traineddata.gz', 'ocr-lang/chi_sim.traineddata.gz']) {
    h.assert(fs.existsSync(path.join(resources, rel)), 'packaged resource missing: ' + rel);
  }
  console.log(`[ok] candidate folder has CodeLens.exe, v${expectedVersion} manifest and required local JS/Python/OCR assets`);

  const port = await h.freePort();
  const env = { ...process.env, CODELENS_DISABLE_AI: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  state.child = spawn(executable, [`--remote-debugging-port=${port}`, `--user-data-dir=${cleanUserData}`], {
    cwd: os.tmpdir(), env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: false,
  });
  state.child.stderr.on('data', (chunk) => { stderr += String(chunk); });
  const targets = await h.waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`);
    const list = await response.json();
    return list.filter((target) => target.type === 'page' && /index\.html/i.test(target.url));
  }, 25000, 'packaged CodeLens page target');
  state.cdp = new h.Cdp(targets[0].webSocketDebuggerUrl);
  await state.cdp.open();
  state.cdp.ws.addEventListener('message', (event) => {
    let message; try { message = JSON.parse(event.data); } catch (_) { return; }
    if (message.method === 'Runtime.exceptionThrown') state.errors.push((message.params.exceptionDetails.exception || {}).description || message.params.exceptionDetails.text);
  });
  await state.cdp.send('Runtime.enable');
  await state.cdp.send('Page.enable');
  try {
    await h.waitFor(async () => state.cdp.evaluate(`!!(window.__codelens && window.__codelens.state.ready && window.CodeLensHost && document.querySelector('#rightTabs .tab[data-tab="tests"]'))`), 25000, 'packaged application ready');
  } catch (error) {
    let diagnostic = '';
    try {
      diagnostic = await state.cdp.evaluate(`JSON.stringify({url:location.href,title:document.title,ready:!!(window.__codelens&&window.__codelens.state&&window.__codelens.state.ready),host:!!window.CodeLensHost,testTab:!!document.getElementById('testTab'),body:String(document.body.innerText||'').slice(0,600),scripts:[...document.scripts].map(s=>s.getAttribute('src')).slice(-8)})`);
    } catch (inner) { diagnostic = 'diagnostic failed: ' + inner.message; }
    console.log('[debug packaged page]', diagnostic, 'errors:', JSON.stringify(state.errors));
    throw error;
  }
  console.log('[ok] packaged CodeLens.exe launched from a clean user-data directory and reached ready state');

  const config = await state.cdp.evaluate(`({hasKey:window.__codelens.state.config.hasKey, srcMode:window.__codelens.state.srcMode, tabs:document.querySelectorAll('#rightTabs .tab').length})`);
  h.assert(config.hasKey === false && config.tabs >= 9, 'packaged candidate should start honestly in local mode with full tabs: ' + JSON.stringify(config));
  const code = 'def double(x):\n    return x * 2\n\nprint(double(21))\n';
  await state.cdp.evaluate(`window.CodeLensHost.loadProjectFile(${JSON.stringify({ code, lang: 'python' })})`);
  await state.cdp.evaluate(`(async () => { await window.__codelens.runAnalyze(); window.__codelens.setTab('explain'); return true; })()`);
  await h.waitFor(async () => await state.cdp.evaluate(`document.querySelectorAll('#explainContent .explain-step').length > 0 && String(window.__codelens.state.explain.content || '').includes('double')`), 8000, 'packaged local explanation');
  const explained = await state.cdp.evaluate(`({steps:document.querySelectorAll('#explainContent .explain-step').length, ai:!!window.__codelens.state.explain.ai, len:String(window.__codelens.state.explain.content||'').length})`);
  h.assert(explained.steps >= 2 && explained.len > 40, 'packaged local explanation should be complete: ' + JSON.stringify(explained));
  console.log('[ok] packaged app completed a local explanation: ' + JSON.stringify(explained));

  await state.cdp.evaluate(`window.__codelens.setTab('run'); document.getElementById('btnRunCode').click()`);
  const ran = await h.waitFor(async () => {
    const value = await state.cdp.evaluate(`({state:document.getElementById('runState').dataset.state, stdout:document.getElementById('runStdout').textContent, stderr:document.getElementById('runStderr').textContent, message:document.getElementById('runMessage').textContent})`);
    return value.state === 'success' ? value : (value.state === 'error' || value.state === 'timeout' ? Promise.reject(new Error(JSON.stringify(value))) : null);
  }, 15000, 'packaged real run');
  h.assert(ran.stdout.includes('42'), 'packaged real run should print 42: ' + JSON.stringify(ran));
  await h.sleep(350);
  const shot = await state.cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  const shotPath = path.join(root, 'docs', 'v2-day32-packaged-run.png');
  fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
  h.assert(state.errors.length === 0, 'packaged page errors: ' + state.errors.join(' | '));
  console.log('[evidence] packaged screenshot: ' + shotPath);
  console.log('[ok] packaged app ran real Python and showed stdout: ' + JSON.stringify({ state: ran.state, stdout: ran.stdout.trim(), stderr: ran.stderr.trim() }));
  await close();
  console.log('[pass] Day 32 packaged candidate: clean user-data launch, local explanation, real Python run, no page exceptions');
})().catch(async (error) => {
  await close();
  console.error('[FAIL] ' + (error && error.stack || error));
  if (stderr.trim()) console.error('packaged stderr tail:\n' + stderr.slice(-2000));
  process.exit(1);
});
