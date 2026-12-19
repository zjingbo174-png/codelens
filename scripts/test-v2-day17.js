/* Day 17 acceptance: read-only folder / multi-file / ZIP import, per-file drafts,
 * original single-file flow unaffected, and optional real-window screenshot. */
'use strict';
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const root = path.resolve(__dirname, '..');
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
function freePort() { return new Promise((resolve, reject) => { const server = net.createServer(); server.once('error', reject); server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); }); }); }
async function waitFor(fn, ms, label) { const end = Date.now() + ms; let last; while (Date.now() < end) { try { const value = await fn(); if (value) return value; } catch (error) { last = error; } await sleep(60); } throw new Error('timeout waiting for ' + label + (last ? ': ' + last.message : '')); }
class Cdp {
  constructor(url) { this.ws = new WebSocket(url); this.id = 1; this.pending = new Map(); }
  open() { return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('CDP connect timeout')), 10000); this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }); this.ws.addEventListener('error', reject); this.ws.addEventListener('message', (event) => { let message; try { message = JSON.parse(event.data); } catch (_) { return; } if (message.id && this.pending.has(message.id)) { const pending = this.pending.get(message.id); this.pending.delete(message.id); message.error ? pending.reject(new Error(message.error.message || 'CDP error')) : pending.resolve(message.result); } }); }); }
  send(method, params) { const id = this.id++; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params: params || {} })); }); }
  async evaluate(expression) { const result = await Promise.race([this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }), new Promise((_, reject) => setTimeout(() => reject(new Error('CDP evaluate timeout')), 25000))]); if (result.exceptionDetails) throw new Error('page error: ' + result.exceptionDetails.text + ' ' + ((result.exceptionDetails.exception || {}).description || '')); return result.result ? result.result.value : undefined; }
  close() { try { this.ws.close(); } catch (_) { /* already closed */ } }
}
function stopProcess(state) { if (!state || !state.child) return; state.cdp && state.cdp.close(); try { spawnSync('taskkill', ['/PID', String(state.child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) { /* best effort */ } }
async function launch(userData) {
  const port = await freePort();
  const env = { ...process.env, CODELENS_DISABLE_AI: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const state = { child: null, cdp: null, userData, errors: [], consoleErrors: [] };
  state.child = spawn(electron, [root, `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`], { cwd: root, env, stdio: ['ignore', 'ignore', 'ignore'] });
  const targets = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((target) => target.type === 'page'), 20000, 'page target');
  state.cdp = new Cdp(targets[0].webSocketDebuggerUrl);
  await state.cdp.open();
  state.cdp.ws.addEventListener('message', (event) => {
    let message; try { message = JSON.parse(event.data); } catch (_) { return; }
    if (message.method === 'Runtime.exceptionThrown') state.errors.push((message.params.exceptionDetails.exception || {}).description || message.params.exceptionDetails.text);
    if (message.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(message.params.type)) state.consoleErrors.push(message.params.args.map((arg) => arg.value !== undefined ? String(arg.value) : arg.description).join(' '));
  });
  await state.cdp.send('Runtime.enable');
  await state.cdp.send('Page.enable');
  await waitFor(async () => state.cdp.evaluate(`!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready && window.CodeLensProject && document.getElementById('projectTab'))`), 20000, 'application ready');
  return state;
}
async function closeState(state) { if (!state) return; stopProcess(state); await sleep(350); }

function makeZip(entries) {
  const localParts = [], centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressed = zlib.deflateRawSync(data);
    const crc = zlib.crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += 30 + name.length + compressed.length;
  }
  const cd = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cd, eocd]);
}

async function view(cdp) {
  return cdp.evaluate(`(() => ({ ...window.CodeLensProject.getView(), doc: window.CodeLensHost.getEditorDocument(), activeTab: window.__codelens.state.activeTab || '', uiActivePath: (document.querySelector('#projectFileList .project-file.active') || {}).dataset ? document.querySelector('#projectFileList .project-file.active').dataset.projectFile : '', statusText: document.getElementById('projectStatus').textContent, statusClass: document.getElementById('projectStatus').className, listTitles: Array.from(document.querySelectorAll('#projectFileList .project-file')).map((b) => b.querySelector('.project-file-name').textContent), listMarks: Array.from(document.querySelectorAll('#projectFileList .project-file')).map((b) => b.querySelector('.project-file-mark').textContent), skippedVisible: !document.getElementById('projectSkipped').hidden }))()`);
}
async function clickFile(cdp, filePath) {
  const ok = await cdp.evaluate(`(() => { const b = document.querySelector('#projectFileList button[data-project-file=${JSON.stringify(filePath)}]'); if (!b) return false; b.click(); return true; })()`);
  assert(ok, 'missing file row ' + filePath);
  await waitFor(async () => (await view(cdp)).activePath === filePath && (await view(cdp)).serverDocOk !== false, 3000, 'switch to ' + filePath);
  await sleep(100);
}
async function setEditorCode(cdp, text) {
  await cdp.evaluate(`(() => { const input = document.getElementById('codeInput'); input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(140);
}

(async () => {
  const tempDirs = [];
  let app = null;
  try {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d17-user-'));
    const fx = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d17-fx-'));
    tempDirs.push(userData, fx);
    const folder = path.join(fx, 'sample-project'); fs.mkdirSync(path.join(folder, 'lib'), { recursive: true });
    const mainPy = 'def total(items):\n    return sum(items)\n', helperJs = 'export function twice(n) {\n  return n * 2;\n}\n';
    fs.writeFileSync(path.join(folder, 'main.py'), mainPy, 'utf8');
    fs.writeFileSync(path.join(folder, 'lib', 'helper.js'), helperJs, 'utf8');
    fs.writeFileSync(path.join(folder, 'notes.md'), '# not code\n', 'utf8');
    fs.writeFileSync(path.join(folder, 'binary.py'), Buffer.from([0x50, 0x00, 0x59, 0x00]));
    const fileA = path.join(fx, 'alpha.py'), fileB = path.join(fx, 'beta.js');
    fs.writeFileSync(fileA, 'print("alpha")\n', 'utf8'); fs.writeFileSync(fileB, 'console.log("beta");\n', 'utf8');
    const zipPath = path.join(fx, 'bundle.zip');
    fs.writeFileSync(zipPath, makeZip([
      { name: 'pkg/app.py', data: 'class App:\n    pass\n' },
      { name: 'pkg/web/main.js', data: 'function boot() {\n  return true;\n}\n' },
      { name: 'pkg/readme.md', data: '# ignored\n' },
      { name: 'pkg/blob.py', data: Buffer.from([1, 0, 2, 0]) },
    ]));

    app = await launch(userData);
    // Real single-file draft before any project is opened.
    await app.cdp.evaluate(`window.CodeLensHost.loadProjectFile({ code: '# SOLO_D17\\nprint("solo")\\n', lang: 'python' })`);
    const soloCode = '# SOLO_D17\nprint("solo")\n';
    assert((await view(app.cdp)).doc.code === soloCode, 'solo document should be editable before project');
    await app.cdp.evaluate(`document.getElementById('projectTab').click()`);
    await sleep(200);
    let v = await view(app.cdp);
    assert(v.activeTab === 'project' && !v.open, 'project tab should show an honest empty state: ' + JSON.stringify(v));
    assert(await app.cdp.evaluate(`!!document.getElementById('projectOpenFolder') && !!document.getElementById('projectOpenFiles') && !!document.getElementById('projectOpenZip') && typeof window.api.projectChooseFolder === 'function' && typeof window.api.projectChooseFiles === 'function' && typeof window.api.projectChooseZip === 'function'`), 'three entry buttons and local choose bridges should exist');
    console.log('[ok] project tab and three local entries exist; single-file draft works before opening');

    await app.cdp.evaluate(`window.CodeLensProject.importDirect('folder', ${JSON.stringify(folder)})`);
    v = await waitFor(async () => { const x = await view(app.cdp); return x.open && x.activePath ? x : null; }, 5000, 'folder import');
    assert(v.kind === 'folder' && v.name === 'sample-project' && v.files.length === 2, 'folder import should list main.py and lib/helper.js: ' + JSON.stringify(v));
    assert(v.files.map((f) => f.path).join(',') === 'lib/helper.js,main.py', 'folder files should have project-relative paths in stable order');
    assert(v.files.find((f) => f.path === 'lib/helper.js').lang === 'javascript' && v.files.find((f) => f.path === 'main.py').lang === 'python', 'languages should follow real extensions');
    assert(v.skippedTotal === 2 && v.skipped.some((s) => s.name === 'notes.md') && v.skipped.some((s) => s.name === 'binary.py' && /二进制/.test(s.reason)), 'unsupported and binary files should be reported as skipped: ' + JSON.stringify(v.skipped));
    assert(v.doc.code === helperJs && v.doc.lang === 'javascript' && v.activePath === 'lib/helper.js' && v.uiActivePath === 'lib/helper.js', 'first imported file should load in the real editor');
    assert(v.listTitles.join(',') === 'lib/helper.js,main.py' && v.statusKind === 'ok', 'file list and status should be visible');

    await clickFile(app.cdp, 'main.py');
    v = await view(app.cdp);
    assert(v.doc.code === mainPy && v.doc.lang === 'python', 'switching should load main.py original text and language');
    const editedMain = mainPy + '# LOCAL_D17_DRAFT\n';
    await setEditorCode(app.cdp, editedMain);
    await waitFor(async () => { const x = await view(app.cdp); return x.files.find((f) => f.path === 'main.py').dirty; }, 3000, 'main.py dirty mark');
    await clickFile(app.cdp, 'lib/helper.js');
    v = await view(app.cdp);
    assert(v.doc.code === helperJs && v.doc.lang === 'javascript' && !v.files.find((f) => f.path === 'lib/helper.js').dirty, 'switching away must not leak main.py edits into helper.js');
    await clickFile(app.cdp, 'main.py');
    v = await view(app.cdp);
    assert(v.doc.code === editedMain && v.doc.lang === 'python' && v.files.find((f) => f.path === 'main.py').dirty, 'switching back must retain the unsaved per-file draft');
    assert(v.statusKind === '' || v.statusKind === 'ok', 'status should stay healthy: ' + JSON.stringify({ statusKind: v.statusKind, status: v.status }));
    assert(app.errors.length === 0 && app.consoleErrors.length === 0, 'no renderer errors expected: ' + JSON.stringify({ errors: app.errors, console: app.consoleErrors }));
    console.log('[ok] folder import: relative files, language mapping, unsupported/binary skipped; per-file draft survives switching without leaking');

    if (process.env.CODELENS_D17_SCREENSHOT) {
      await app.cdp.evaluate(`document.getElementById('projectTab').click()`);
      await sleep(300);
      const shot = await app.cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const file = path.join(root, process.env.CODELENS_D17_SCREENSHOT);
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + file);
    }

    // Close project through UI and restore the previous single-file draft.
    const beforeClose = await app.cdp.evaluate(`(() => { document.getElementById('projectClose').click(); return true; })()`);
    assert(beforeClose, 'close button should be clickable');
    v = await waitFor(async () => { const x = await view(app.cdp); return !x.open ? x : null; }, 5000, 'project close');
    assert(v.doc.code === soloCode && v.doc.lang === 'python', 'closing a project should restore the pre-project solo draft: ' + JSON.stringify(v.doc));
    assert(/关闭项目/.test(v.status) && v.statusKind === 'ok' && v.listTitles.length === 0, 'closing should show a clear status and clear the list: ' + JSON.stringify({ status: v.status, statusKind: v.statusKind, listTitles: v.listTitles, files: v.files, open: v.open }));
    console.log('[ok] closing clears the project list and restores the original single-file draft');

    // Multi-file entry: one or more explicit files, independent drafts, no project root scan.
    await app.cdp.evaluate(`window.CodeLensProject.importDirect('files', [${JSON.stringify(fileA)}, ${JSON.stringify(fileB)}])`);
    v = await waitFor(async () => { const x = await view(app.cdp); return x.open && x.activePath ? x : null; }, 5000, 'multi-file import');
    assert(v.kind === 'files' && v.name === '2 个文件' && v.files.map((f) => f.path).join(',') === 'alpha.py,beta.js', 'multi-file entry should import both selected files: ' + JSON.stringify(v));
    assert(v.doc.code === 'print("alpha")\n' && v.doc.lang === 'python', 'first multi-file should open in editor');
    await clickFile(app.cdp, 'beta.js');
    assert((await view(app.cdp)).doc.code === 'console.log("beta");\n', 'second multi-file should open independently');
    await setEditorCode(app.cdp, 'console.log("beta edited");\n');
    await clickFile(app.cdp, 'alpha.py');
    await clickFile(app.cdp, 'beta.js');
    v = await view(app.cdp);
    assert(v.doc.code === 'console.log("beta edited");\n' && v.files.find((f) => f.path === 'alpha.py').dirty === false, 'multi-file draft must stay with beta.js only');
    await app.cdp.evaluate(`window.CodeLensProject.close()`);
    await waitFor(async () => !(await view(app.cdp)).open, 5000, 'close multi-file');
    console.log('[ok] multi-file entry imports selected files and keeps drafts isolated');

    // ZIP entry: read in memory, only supported text reaches the file list.
    await app.cdp.evaluate(`window.CodeLensProject.importDirect('zip', ${JSON.stringify(zipPath)})`);
    v = await waitFor(async () => { const x = await view(app.cdp); return x.open && x.activePath ? x : null; }, 5000, 'zip import');
    assert(v.kind === 'zip' && v.name === 'bundle.zip' && v.files.map((f) => f.path).join(',') === 'pkg/app.py,pkg/web/main.js', 'ZIP should expose supported text with nested relative paths: ' + JSON.stringify(v));
    assert(v.doc.code === 'class App:\n    pass\n' && v.doc.lang === 'python', 'first ZIP code file should load');
    await clickFile(app.cdp, 'pkg/web/main.js');
    assert((await view(app.cdp)).doc.lang === 'javascript', 'nested JavaScript from ZIP should load');
    assert(v.skippedTotal === 2 && v.skipped.some((s) => s.name === 'pkg/blob.py' && /二进制/.test(s.reason)), 'ZIP binary should be skipped with explicit reason');
    await app.cdp.evaluate(`window.CodeLensProject.close()`);
    await waitFor(async () => !(await view(app.cdp)).open, 5000, 'close zip');
    assert((await view(app.cdp)).doc.code === soloCode, 'solo draft should still be restored after ZIP session');
    assert(app.errors.length === 0 && app.consoleErrors.length === 0, 'no renderer errors at end: ' + JSON.stringify({ errors: app.errors, console: app.consoleErrors }));
    console.log('[ok] ZIP entry reads files in memory, preserves nested paths and skips unsupported/binary entries');
    console.log('[pass] Day 17 project import and switching: folder + multi-file + ZIP real samples; relative list, language, skipped reasons; isolated unsaved drafts across switches; closing restores the original single-file draft');
  } finally {
    await closeState(app);
    for (const dir of tempDirs) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* best effort */ } }
  }
})().catch((error) => { console.error('[FAIL] ' + error.message); process.exit(1); });
