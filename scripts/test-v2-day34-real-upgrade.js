/* D34 real online upgrade evidence. Requires installed public v2.0.0 EXE.
 * No mock feed, no mock installer: official /releases/latest -> downloaded
 * installer -> second confirmation -> NSIS silent update -> relaunched 2.0.1.
 * Isolation: before this script runs, the caller must atomically move the
 * real %APPDATA%\CodeLens aside. Electron resolves known folders through
 * Windows, not through APPDATA, so only an absent real directory guarantees
 * isolation. The caller restores that directory after this script exits.
 */
'use strict';

const { spawn, spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('./test-harness-v2');

const root = h.root;
const executable = process.env.CODELENS_D34_OLD_INSTALL
  ? path.join(path.resolve(process.env.CODELENS_D34_OLD_INSTALL), 'CodeLens.exe')
  : path.join(os.tmpdir(), 'codelens-d34-upgrade-source', 'CodeLens.exe');
const profile = path.join(process.env.APPDATA, 'CodeLens');
const appData = process.env.APPDATA;
const docs = path.join(root, 'docs');
let activeAfter = null;
let activeAutoPid = null;

function ps(script) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`], { encoding: 'utf8', timeout: 15000 }).trim();
}
function processes() {
  const raw = ps(`Get-CimInstance Win32_Process -Filter "Name='CodeLens.exe'" | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress`);
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return (Array.isArray(parsed) ? parsed : [parsed]).filter(Boolean);
}
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
async function launch(port, childOut = []) {
  const env = { ...process.env,
    HTTPS_PROXY: 'http://127.0.0.1:7897', HTTP_PROXY: 'http://127.0.0.1:7897', NO_PROXY: '127.0.0.1,localhost',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  // Chromium on Windows does not take its proxy from *_PROXY. Route only this
  // isolated verification instance through the same reachable local proxy
  // used by the repository's GitHub CLI commands.
  const child = spawn(executable, [`--remote-debugging-port=${port}`, '--proxy-server=http://127.0.0.1:7897'], { cwd: path.dirname(executable), env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: false });
  child.stderr.on('data', (chunk) => { childOut.push(String(chunk)); });
  let targets;
  try {
    targets = await h.waitFor(async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`);
        const list = await response.json();
        const pages = list.filter((x) => x.type === 'page' && /index\.html/i.test(x.url));
        return pages.length ? pages : null;
      } catch { return null; }
    }, 30000, 'CodeLens page target');
  } catch (error) { throw new Error(error.message + '\nstderr=' + childOut.join('').slice(-1800)); }
  const cdp = new h.Cdp(targets[0].webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await h.waitFor(async () => cdp.evaluate(`!!(window.__codelens && window.__codelens.state.ready && window.CodeLensHost && window.api)`), 30000, 'CodeLens renderer ready');
  return { child, cdp, port };
}

(async () => {
  h.assert(process.platform === 'win32', 'real upgrade evidence requires Windows');
  h.assert(fs.existsSync(executable), 'install public v2.0.0 installer first: ' + executable);
  h.assert(path.resolve(path.dirname(executable)).toLowerCase() === path.join(os.tmpdir(), 'codelens-d34-upgrade-source').toLowerCase(), 'only the dedicated isolated upgrade fixture may be automated');
  h.assert(!fs.existsSync(profile), 'real profile must be moved aside before starting isolated upgrade evidence: ' + profile);
  h.assert(processes().length === 0, 'no CodeLens process may be running before isolated upgrade evidence');
  fs.mkdirSync(docs, { recursive: true });

  let port = await h.freePort();
  let state = await launch(port);
  const before = await state.cdp.evaluate(`window.api.appInfo()`);
  h.assert(before.version === '2.0.0', 'fixture must start from installed public v2.0.0: ' + JSON.stringify(before));
  console.log('[start] public installed version=' + before.version + ' pid=' + state.child.pid + ' isolatedProfile=' + profile);

  // Write through the real preload APIs into the isolated profile.
  const seed = await state.cdp.evaluate(`(async()=>{
    const out={};
    out.prefs=await window.api.editorPrefsSave({fontSize:17.5,wrap:true});
    out.config=await window.api.saveConfig({explainPrefs:{examples:true,plain:true,usage:false,keypoints:true,brief:false,custom:'D34 更新保留测试'},pricing:{inputPerMillion:3,outputPerMillion:9}});
    out.preset=await window.api.savePreset({name:'D34 升级保留预设',apiBase:'http://127.0.0.1:9/v1',model:'keep-model-d34',apiKey:''});
    out.snippet=await window.api.librarySnippetSave({title:'D34 升级保留片段',code:'def keep_snippet():\\n    return 3401\\n',lang:'python',tags:['升级保留','D34']});
    out.history=await window.api.libraryHistorySave({id:'h_d34_keep',title:'D34 升级保留讲解',code:'def keep_history():\\n    return 3402\\n',lang:'python',level:'newbie',target:'overall',targetLabel:'整体代码',explanation:{content:'D34 更新前保存的完整讲解正文。\\n第二行保留。',ai:false}});
    return out;
  })()`);
  h.assert(seed.prefs.ok && seed.config.ok && seed.config.config.explainPrefs.custom === 'D34 更新保留测试', 'preferences seed: ' + JSON.stringify(seed.config));
  h.assert(seed.preset.ok && seed.snippet.ok && seed.history.ok, 'library/preset seed failed: ' + JSON.stringify(seed));
  console.log('[seed] saved editor prefs, explanation prefs, custom-model preset, snippet and history in isolated v2.0.0 profile');

  const filesBefore = fs.readdirSync(profile, { recursive: true }).map(String).filter((x) => /\.json$/i.test(x));
  h.assert(filesBefore.some((x) => /library\.json$/i.test(x)) && filesBefore.some((x) => /config\.json$/i.test(x)) && filesBefore.some((x) => /editor-prefs\.json$/i.test(x)), 'seeded files not found: ' + JSON.stringify(filesBefore));

  // Real UI: gear -> check -> download -> confirm dialog -> confirm button.
  await state.cdp.evaluate(`document.getElementById('btnSettings').click()`);
  await h.waitFor(async () => state.cdp.evaluate(`!document.getElementById('settingsModal').hidden`), 5000, 'settings dialog');
  await state.cdp.evaluate(`document.getElementById('btnUpdateCheck').click()`);
  await h.waitFor(async () => (await state.cdp.evaluate(`(()=>{const t=(document.getElementById('updateSummary').textContent||'')+' '+(document.getElementById('updateStatus').textContent||'');return /发现新版本 v2\\.0\\.1|更新未完成|失败|超时|HTTP/.test(t)?t:''})()`)), 40000, 'official update check result');
  const available = await state.cdp.evaluate(`window.api.updateState()`);
  h.assert(available.status === 'available' && available.version === '2.0.1', 'expected real official v2.0.1 offer: ' + JSON.stringify(available));
  h.assert(available.assetName === 'CodeLens-Setup-2.0.1.exe', 'must select NSIS EXE, not ZIP/first asset: ' + available.assetName);
  const expectedSha = fs.readFileSync(path.join(root, 'release-installer', 'CodeLens-Setup-2.0.1.exe.sha256'), 'utf8').trim().split(/\s+/)[0];
  h.assert(available.assetSha256 === expectedSha, 'official digest differs from our built installer');
  console.log('[check] official latest feed offers v2.0.1 with chosen asset=' + available.assetName + ' size=' + available.assetSize + ' sha256=' + available.assetSha256);

  await state.cdp.evaluate(`document.getElementById('btnUpdateDownload').click()`);
  try {
    await h.waitFor(async () => (await state.cdp.evaluate(`window.api.updateState()`)).status === 'ready', 180000, 'official installer download + SHA-256');
  } catch (error) {
    const failed = await state.cdp.evaluate(`window.api.updateState()`);
    throw new Error(error.message + '\nupdateState=' + JSON.stringify(failed));
  }
  const ready = await state.cdp.evaluate(`window.api.updateState()`);
  h.assert(ready.assetSha256 === expectedSha && fs.existsSync(ready.filePath) && fs.statSync(ready.filePath).size === ready.assetSize, 'downloaded verified file missing or wrong size');
  h.assert((await state.cdp.evaluate(`document.getElementById('btnUpdateInstall').hidden`)) === false, 'install button should be visible only after verified download');
  await state.cdp.evaluate(`document.getElementById('btnUpdateInstall').click()`);
  await h.waitFor(async () => state.cdp.evaluate(`!document.getElementById('updateConfirm').hidden`), 3000, 'second confirmation UI');
  const stillBeforeConfirm = (await state.cdp.evaluate(`window.api.updateState()`)).status;
  h.assert(stillBeforeConfirm === 'ready', 'first install click must not install before second confirmation');
  console.log('[ready] official 137 MB-class installer downloaded and SHA-256 verified; second confirmation shown, not yet installed');

  if (process.env.CODELENS_D34_READY_SCREENSHOT) {
    const shot = await state.cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(docs, process.env.CODELENS_D34_READY_SCREENSHOT), Buffer.from(shot.data, 'base64'));
    console.log('[evidence] ready screenshot: ' + path.join(docs, process.env.CODELENS_D34_READY_SCREENSHOT));
  }

  const oldPid = state.child.pid;
  const oldExit = new Promise((resolve) => state.child.once('exit', (code, signal) => resolve({ code, signal })));
  await state.cdp.evaluate(`document.getElementById('btnUpdateConfirm').click()`).catch(() => {});
  console.log('[confirm] second confirmation clicked; waiting for old app exit, real NSIS install and automatic relaunch...');
  const exit = await Promise.race([oldExit, sleep(90000).then(() => null)]);
  h.assert(exit !== null, 'old v2.0.0 process did not exit during install');
  console.log('[old-exit] pid=' + oldPid + ' code=' + exit.code + ' signal=' + exit.signal);

  let relaunched = null;
  await h.waitFor(async () => {
    // CIM may report the 8.3 executable path. Match the unique main-process
    // command line instead: NSIS relaunches the upgraded app with the args the
    // old instance was started with, including our port and proxy flags.
    const found = processes().find((p) => p.ProcessId !== oldPid && String(p.CommandLine || '').includes(`--remote-debugging-port=${port}`));
    if (found) relaunched = found;
    return found || null;
  }, 30000, 'installer relaunch of upgraded app').catch(() => {});
  const installedVersion = ps(`(Get-Item -LiteralPath '${executable.replace(/'/g, "''")}').VersionInfo.ProductVersion`).trim();
  h.assert(installedVersion === '2.0.1', 'installed EXE version should be 2.0.1: ' + installedVersion);
  const automaticRelaunch = !!relaunched;
  console.log(automaticRelaunch
    ? '[relaunch] automatic new process pid=' + relaunched.ProcessId + ' exe=' + executable + ' version=' + installedVersion
    : '[relaunch] NSIS silent upgrade installed version=' + installedVersion + ' but did not relaunch the GUI in this environment; opening the installed binary manually');

  const traces = [];
  let after;
  let autoPid = null;
  if (automaticRelaunch) {
    autoPid = relaunched.ProcessId;
    const targets = await h.waitFor(async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`);
        const pages = (await response.json()).filter((x) => x.type === 'page' && /index\.html/i.test(x.url));
        return pages.length ? pages : null;
      } catch { return null; }
    }, 30000, 'CDP target of installer-relaunched upgraded app');
    const cdp = new h.Cdp(targets[0].webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await h.waitFor(async () => cdp.evaluate(`!!(window.__codelens && window.__codelens.state.ready && window.CodeLensHost && window.api)`), 30000, 'renderer of installer-relaunched upgraded app');
    after = { cdp, child: { pid: autoPid, kill() {} }, port };
  } else {
    port = await h.freePort();
    after = await launch(port, traces);
  }
  activeAfter = after;
  activeAutoPid = autoPid;
  const info = await after.cdp.evaluate(`window.api.appInfo()`);
  h.assert(info.version === '2.0.1', 'relaunched upgraded app must report 2.0.1: ' + JSON.stringify(info));
  const restored = await after.cdp.evaluate(`(async()=>({
    prefs:(await window.api.editorPrefsGet()).prefs,
    config:await window.api.getConfig(),
    presets:await window.api.listPresets(),
    snippets:await window.api.librarySnippetList(),
    histories:await window.api.libraryHistoryList()
  }))()`);
  h.assert(restored.prefs.wrap === true && String(restored.prefs.fontSize) === '17.5', 'editor prefs not retained: ' + JSON.stringify(restored.prefs));
  h.assert(restored.config.explainPrefs && restored.config.explainPrefs.custom === 'D34 更新保留测试' && restored.config.explainPrefs.examples === true && restored.config.explainPrefs.brief === false, 'explanation prefs not retained: ' + JSON.stringify(restored.config.explainPrefs));
  h.assert(restored.config.pricing.inputPerMillion === 3 && restored.config.pricing.outputPerMillion === 9, 'pricing not retained: ' + JSON.stringify(restored.config.pricing));
  h.assert(restored.presets.ok && restored.presets.presets.some((x) => x.name === 'D34 升级保留预设' && x.model === 'keep-model-d34' && x.apiBase === 'http://127.0.0.1:9/v1'), 'preset not retained: ' + JSON.stringify(restored.presets));
  h.assert(restored.snippets.ok && restored.snippets.snippets.some((x) => x.title === 'D34 升级保留片段' && x.code === 'def keep_snippet():\n    return 3401\n' && x.tags.includes('D34')), 'snippet not retained: ' + JSON.stringify(restored.snippets));
  // The renderer's library API generates a fresh persistent id on save.
  h.assert(restored.histories.ok && restored.histories.histories.some((x) => x.title === 'def keep_history():' && x.code === 'def keep_history():\n    return 3402\n' && x.explanation.content === 'D34 更新前保存的完整讲解正文。\n第二行保留。'), 'history not retained: ' + JSON.stringify(restored.histories));
  console.log('[retained] upgraded v2.0.1 reads editor/prefs/pricing/preset/snippet/history from same isolated profile');

  // Final visible UI evidence: upgraded version in settings and persisted values.
  await after.cdp.evaluate(`(()=>{document.getElementById('btnSettings').click();const el=document.getElementById('prefCustom');el.scrollIntoView({block:'center'});})()`);
  await h.waitFor(async () => after.cdp.evaluate(`!document.getElementById('settingsModal').hidden && document.getElementById('prefCustom').value === 'D34 更新保留测试'`), 5000, 'upgraded settings UI shows retained preferences');
  if (process.env.CODELENS_D34_AFTER_SCREENSHOT) {
    await sleep(400);
    const shot = await after.cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(docs, process.env.CODELENS_D34_AFTER_SCREENSHOT), Buffer.from(shot.data, 'base64'));
    console.log('[evidence] after screenshot: ' + path.join(docs, process.env.CODELENS_D34_AFTER_SCREENSHOT));
  }
  console.log('[pass] Day 34 real online upgrade: official v2.0.0-rc.1 installer -> installed v2.0.0 -> app found official stable v2.0.1, chose Setup EXE, downloaded and SHA-256 verified; two explicit clicks; NSIS silently upgraded to v2.0.1; automatic relaunch=' + automaticRelaunch + ' (installed binary opened manually when false); same isolated profile retained editor prefs, explanation prefs/custom pricing, model preset, snippet and history');
  try { after.cdp.close(); } catch {}
  try { after.child.kill(); } catch {}
  if (autoPid) spawnSync('taskkill', ['/PID', String(autoPid), '/T', '/F'], { stdio: 'ignore', timeout: 15000 });
  await sleep(700);
})().catch((error) => {
  console.error(error.stack || error);
  try { activeAfter && activeAfter.cdp.close(); } catch {}
  try {
    if (activeAutoPid) spawnSync('taskkill', ['/PID', String(activeAutoPid), '/T', '/F'], { stdio: 'ignore', timeout: 15000 });
    else if (activeAfter && activeAfter.child && activeAfter.child.kill) activeAfter.child.kill();
  } catch {}
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 150);
});

async function waitUntilGone(pid) {
  await h.waitFor(async () => !processes().some((p) => p.ProcessId === pid), 15000, 'old diagnostic child exit');
}
