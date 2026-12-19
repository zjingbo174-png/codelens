/* D35 real relaunch regression for the local, unreleased v2.0.2 candidate.
 * The packaged candidate reads a controlled localhost feed and executes our
 * own built NSIS installer through the production spawn path. The installer
 * updates the existing isolated fixture and must relaunch the GUI itself.
 * Run only from a wrapper that moved the real %APPDATA%\CodeLens aside.
 */
'use strict';

const { spawn, spawnSync, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const h = require('./test-harness-v2');

const root = h.root;
const installer = path.join(root, 'release-installer', 'CodeLens-Setup-2.0.2.exe');
const fixtureExe = path.join(os.tmpdir(), 'codelens-d34-upgrade-source', 'CodeLens.exe');
// Run the copy installed by our v2.0.2 installer. It owns the fixture's
// uninstall registration, so this mirrors an installed app updating itself.
const candidate = fixtureExe;
const realProfile = path.join(process.env.APPDATA, 'CodeLens');
const docs = path.join(root, 'docs');
let active = null;
let relaunchedPid = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function ps(script) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`], { encoding: 'utf8', timeout: 15000 }).trim();
}
function processes() {
  const raw = ps(`Get-CimInstance Win32_Process -Filter "Name='CodeLens.exe'" | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress`);
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return (Array.isArray(parsed) ? parsed : [parsed]).filter(Boolean);
}
function fileVersion(exe) {
  return ps(`(Get-Item -LiteralPath '${exe.replace(/'/g, "''")}').VersionInfo.ProductVersion`).trim();
}
function isFixtureProcess(p) {
  // CIM can report the 8.3 executable path (ZHANGJ~1); the package folder name
  // is preserved, so match either that or the canonical absolute path.
  const exe = String(p.ExecutablePath || '').toLowerCase();
  return exe === fixtureExe.toLowerCase() || exe.includes('\\codelens-d34-upgrade-source\\');
}

(async () => {
  h.assert(process.platform === 'win32', 'relaunch test requires Windows');
  h.assert(fs.existsSync(candidate), 'packaged candidate missing: ' + candidate);
  h.assert(fs.existsSync(installer), 'built installer missing: ' + installer);
  h.assert(fs.existsSync(fixtureExe), 'old isolated installation fixture missing: ' + fixtureExe);
  h.assert(!fs.existsSync(realProfile), 'real profile must be moved aside before this isolated real-install test');
  h.assert(processes().length === 0, 'no CodeLens process may be running before relaunch test');
  fs.mkdirSync(docs, { recursive: true });

  const bytes = fs.readFileSync(installer);
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests++;
    if (req.url === '/latest') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ tag_name: 'v2.0.3', body: '修复了更新后自动重新打开应用的问题。', assets: [{
        name: 'CodeLens-Setup-2.0.2.exe', size: bytes.length, digest: 'sha256:' + hash,
        browser_download_url: `http://127.0.0.1:${server.address().port}/asset.exe`,
      }] }));
      return;
    }
    if (req.url === '/asset.exe') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length });
      res.end(bytes);
      return;
    }
    res.writeHead(404); res.end('missing');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = await h.freePort();
  const env = { ...process.env, CODELENS_D30_TEST: '1', CODELENS_D30_TEST_INSTALL: '1', CODELENS_D30_FEED: `http://127.0.0.1:${server.address().port}/latest` };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CODELENS_D30_SCREENSHOT;
  active = spawn(candidate, [`--remote-debugging-port=${port}`], { cwd: path.dirname(candidate), env, stdio: ['ignore', 'ignore', 'ignore'] });
  try {
    const targets = await h.waitFor(async () => {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        return list.filter((x) => x.type === 'page' && /index\.html/i.test(x.url));
      } catch { return null; }
    }, 30000, 'packaged v2.0.2 renderer');
    const cdp = new h.Cdp(targets[0].webSocketDebuggerUrl);
    await cdp.open(); await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
    active.cdp = cdp;
    await h.waitFor(async () => cdp.evaluate(`!!(window.__codelens && window.__codelens.state.ready && window.CodeLensHost && window.api)`), 30000, 'packaged v2.0.2 ready');
    const before = await cdp.evaluate(`window.api.appInfo()`);
    h.assert(before.version === '2.0.2', 'candidate must be the unreleased v2.0.2 build: ' + JSON.stringify(before));
    console.log('[start] packaged candidate=' + before.version + ' pid=' + active.pid + ' oldFixtureVersion=' + fileVersion(fixtureExe));

    await cdp.evaluate(`document.getElementById('btnSettings').click()`);
    await h.waitFor(async () => cdp.evaluate(`!document.getElementById('settingsModal').hidden`), 5000, 'settings dialog');
    await cdp.evaluate(`document.getElementById('btnUpdateCheck').click()`);
    await h.waitFor(async () => (await cdp.evaluate(`(()=>{const t=document.getElementById('updateSummary').textContent||'';return /发现新版本 v2\\.0\\.3/.test(t)?t:''})()`)), 15000, 'controlled update offer');
    const offered = await cdp.evaluate(`window.api.updateState()`);
    h.assert(offered.status === 'available' && offered.version === '2.0.3' && offered.assetSha256 === hash, 'real-update harness offered wrong asset: ' + JSON.stringify(offered));
    await cdp.evaluate(`document.getElementById('btnUpdateDownload').click()`);
    await h.waitFor(async () => (await cdp.evaluate(`window.api.updateState()`)).status === 'ready', 120000, 'hash-verified local installer download');
    await cdp.evaluate(`document.getElementById('btnUpdateInstall').click()`);
    await h.waitFor(async () => cdp.evaluate(`!document.getElementById('updateConfirm').hidden`), 3000, 'second confirmation');
    h.assert((await cdp.evaluate(`window.api.updateState()`)).status === 'ready', 'one click must not install');
    if (process.env.CODELENS_D35_SCREENSHOT) {
      await cdp.evaluate(`(() => { const box = document.getElementById('updateBox'); box.scrollIntoView({ block: 'center' }); })()`);
      await sleep(350);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(path.join(docs, process.env.CODELENS_D35_SCREENSHOT), Buffer.from(shot.data, 'base64'));
    }
    const oldPid = active.pid;
    const exited = new Promise((resolve) => active.once('exit', (code, signal) => resolve({ code, signal })));
    await cdp.evaluate(`document.getElementById('btnUpdateConfirm').click()`).catch(() => {});
    console.log('[confirm] production spawn path invoked; waiting for installer to close candidate and update existing fixture');
    const exit = await Promise.race([exited, sleep(90000).then(() => null)]);
    h.assert(exit !== null, 'candidate was not closed by the confirmed installer');
    let found = null;
    await h.waitFor(async () => {
      found = processes().find((p) => p.ProcessId !== oldPid && isFixtureProcess(p));
      return found || null;
    }, 45000, 'automatic GUI relaunch after silent NSIS install');
    relaunchedPid = Number(found.ProcessId);
    await sleep(2500);
    const stillAlive = processes().some((p) => Number(p.ProcessId) === relaunchedPid);
    h.assert(stillAlive, 'relaunched GUI exited immediately');
    const installed = fileVersion(fixtureExe);
    h.assert(installed === '2.0.2', 'fixture was not updated to fixed v2.0.2: ' + installed);
    console.log('[pass] Day 35 real relaunch: fixed packaged v2.0.2 used production /S --force-run path; NSIS installed v2.0.2 and automatically reopened a live new GUI pid=' + relaunchedPid + ' (old pid=' + oldPid + ' exited)');
  } finally {
    try { active && active.cdp && active.cdp.close(); } catch {}
    try { if (active && active.exitCode === null) spawnSync('taskkill', ['/PID', String(active.pid), '/T', '/F'], { stdio: 'ignore', timeout: 15000 }); } catch {}
    if (relaunchedPid) {
      try { spawnSync('taskkill', ['/PID', String(relaunchedPid), '/T', '/F'], { stdio: 'ignore', timeout: 15000 }); } catch {}
    }
    for (const p of processes()) {
      if (isFixtureProcess(p)) {
        try { spawnSync('taskkill', ['/PID', String(p.ProcessId), '/T', '/F'], { stdio: 'ignore', timeout: 15000 }); } catch {}
      }
    }
    await new Promise((resolve) => server.close(resolve));
    await sleep(800);
  }
})().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 200);
});
