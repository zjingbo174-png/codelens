/* Day 27 acceptance: named compatible-service presets persist and switch the real next request; model list fetch is honest and isolated from saved config. */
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
async function waitFor(fn, ms, label) { const end = Date.now() + ms; let last; while (Date.now() < end) { try { const value = await fn(); if (value) return value; } catch (err) { last = err; } await sleep(50); } throw new Error('timeout waiting for ' + label + (last ? ': ' + last.message : '')); }
class Cdp {
  constructor(url) { this.ws = new WebSocket(url); this.id = 1; this.pending = new Map(); }
  open() { return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('CDP connect timeout')), 10000); this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }); this.ws.addEventListener('error', reject); this.ws.addEventListener('message', (event) => { let m; try { m = JSON.parse(event.data); } catch (_) { return; } if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message || 'CDP error')) : p.resolve(m.result); } }); }); }
  send(method, params) { const id = this.id++; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params: params || {} })); }); }
  async evaluate(expression) { const res = await Promise.race([this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }), new Promise((_, reject) => setTimeout(() => reject(new Error('CDP evaluate timeout')), 20000))]); if (res.exceptionDetails) throw new Error('page error: ' + res.exceptionDetails.text + ' ' + ((res.exceptionDetails.exception || {}).description || '')); return res.result ? res.result.value : undefined; }
  close() { try { this.ws.close(); } catch (_) {} }
}
async function launch(userData, clearOnStart = true) {
  const port = await freePort();
  const env = { ...process.env }; delete env.CODELENS_DISABLE_AI; delete env.ELECTRON_RUN_AS_NODE;
  const state = { child: null, cdp: null, userData, errors: [], consoleErrors: [] };
  state.child = spawn(electron, [root, `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`], { cwd: root, env, stdio: ['ignore', 'ignore', 'ignore'] });
  const targets = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page'), 20000, 'page target');
  state.cdp = new Cdp(targets[0].webSocketDebuggerUrl); await state.cdp.open();
  state.cdp.ws.addEventListener('message', (event) => { let m; try { m = JSON.parse(event.data); } catch (_) { return; } if (m.method === 'Runtime.exceptionThrown') state.errors.push((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text); if (m.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(m.params.type)) state.consoleErrors.push(m.params.args.map((a) => a.value !== undefined ? String(a.value) : a.description).join(' ')); });
  await state.cdp.send('Runtime.enable'); await state.cdp.send('Page.enable');
  await waitFor(async () => state.cdp.evaluate(`!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready && window.CodeLensHost)`), 20000, 'application ready');
  if (clearOnStart) {
    await state.cdp.evaluate(`(async()=>{const r=await window.api.saveConfig({clearKey:true});window.CodeLensHost.state.config=r.config;window.CodeLensHost.renderExplainMeta();})()`);
    await sleep(120);
  }
  return state;
}
async function closeState(state) { if (!state) return; try { if (state.cdp) await Promise.race([state.cdp.send('Browser.close'), sleep(800)]); } catch (_) {} state.cdp && state.cdp.close(); for (let i = 0; i < 30 && state.child && state.child.exitCode === null; i++) await sleep(100); if (state.child && state.child.exitCode === null) spawnSync('taskkill', ['/PID', String(state.child.pid), '/T', '/F'], { stdio: 'ignore' }); await sleep(300); }
function startServer() {
  return new Promise((resolve, reject) => {
    const requests = [];
    const server = http.createServer((req, res) => {
      let raw = ''; req.on('data', (c) => { raw += c; }); req.on('end', () => {
        let body = {}; try { body = JSON.parse(raw); } catch (_) {}
        const auth = req.headers.authorization || '';
        requests.push({ method: req.method, url: req.url, auth, model: body.model, stream: body.stream === true });
        const sendJson = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
        if (req.method === 'GET' && req.url === '/v1/models') { if (auth !== 'Bearer sk-first-secret-D27') return sendJson(401, { error: { message: 'bad first key' } }); return sendJson(200, { object: 'list', data: [{ id: 'model-beta' }, { id: 'model-alpha' }, { id: 'model-beta' }, { id: 'gpt-4o-mini' }, { id: '' }, { id: 42 }] }); }
        if (req.method === 'GET' && req.url === '/alt/v1/models') { if (auth !== 'Bearer sk-second-secret-D27') return sendJson(401, { error: { message: 'bad second key' } }); return sendJson(200, { data: [{ id: 'second-model' }, { id: 'second-extra' }] }); }
        if (req.method === 'GET' && req.url === '/empty/v1/models') return sendJson(200, { data: [] });
        if (req.method === 'GET' && req.url === '/bad/v1/models') return sendJson(500, { error: { message: 'controlled D27 failure' } });
        if (req.method === 'GET' && req.url === '/slow/v1/models') { res.on('close', () => {}); return; /* deliberately never answers: main must time out */ }
        if (req.method === 'GET' && req.url === '/other/v1/models') return sendJson(200, { data: [{ id: 'should-never-be-requested-with-saved-key' }] });
        if (req.method === 'POST' && (req.url === '/v1/chat/completions' || req.url === '/alt/v1/chat/completions')) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
          const text = req.url.startsWith('/alt/') ? '## 代码整体功能\n服务乙回答。\n\n## 执行流程\n1. 第 1 行：乙。' : '## 代码整体功能\n服务甲回答。\n\n## 执行流程\n1. 第 1 行：甲。';
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`); res.write('data: [DONE]\n\n'); res.end(); return;
        }
        sendJson(404, { error: { message: 'not found' } });
      });
    });
    server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve({ server, requests, port: server.address().port }));
  });
}
const click = (cdp, id) => cdp.evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
const snap = (cdp) => cdp.evaluate(`(()=>{const H=window.CodeLensHost,s=H.state;return {config:s.config,active:s.config.activePresetId,hasKey:s.config.hasKey,status:s.explain.status,ai:s.explain.ai,content:s.explain.content,presets:s.config.presets||[],presetOptions:[...presetSelect.options].map(o=>o.textContent),presetValue:presetSelect.value,fields:{base:setBase.value,model:setModel.value,key:setKey.value,name:presetName.value},hint:presetHint.textContent,modelStatus:modelListStatus.textContent,modelListHidden:modelListSelect.hidden,modelOptions:[...modelListSelect.options].map(o=>o.value),selectedModel:modelListSelect.value,modalHidden:settingsModal.hidden};})()`);
(async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-d27-')); const userData = path.join(temp, 'profile'); fs.mkdirSync(userData, { recursive: true });
  let server, fake, first, second, cdp;
  try {
    for (const value of Object.values(process.env)) { /* environment names are intentionally not printed */ void value; }
    fake = await startServer(); server = fake.server; const base = `http://127.0.0.1:${fake.port}/v1`; const alt = `http://127.0.0.1:${fake.port}/alt/v1`;
    first = await launch(userData); cdp = first.cdp;
    await click(cdp, 'btnSettings'); await waitFor(async () => !(await snap(cdp)).modalHidden, 2500, 'settings open');
    let s = await snap(cdp); assert(s.presets.length === 1 && s.active === 'default' && s.presetOptions.length === 1 && s.presetOptions[0].includes('默认配置'), 'fresh profile should have one honest default preset');
    console.log('[ok] fresh profile has a default preset without any stored key');

    await cdp.evaluate(`(()=>{setBase.value=${JSON.stringify(base)};setBase.dispatchEvent(new Event('input',{bubbles:true}));setModel.value='model-alpha';setModel.dispatchEvent(new Event('input',{bubbles:true}));setKey.value='sk-first-secret-D27';setKey.dispatchEvent(new Event('input',{bubbles:true}));presetName.value='预设甲';presetName.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await click(cdp, 'btnPresetSave');
    s = await waitFor(async () => { const x = await snap(cdp); return x.presets.some((p) => p.name === '预设甲') && x.active && x.active !== 'default' ? x : null; }, 4000, 'first named preset saved');
    const firstId = s.active; assert(s.presets.length === 2 && s.config.model === 'model-alpha' && s.hasKey && s.fields.key === '', 'new preset should activate and clear the key field/plain display');
    assert(s.presetOptions.some((o) => o.includes('预设甲') && o.includes('已存密钥')), 'preset options should reflect saved key state without showing the key');
    const publicText = JSON.stringify(s.config); assert(!publicText.includes('sk-first-secret-D27') && !publicText.includes('sk-second-secret-D27'), 'public/general config must never contain raw API keys'); assert(s.presets.every((p) => !('apiKey' in p)), 'public presets must omit key material entirely');
    console.log('[ok] saving first preset activates it and public state exposes only masked key availability');

    await click(cdp, 'btnFetchModels');
    s = await waitFor(async () => { const x = await snap(cdp); return !x.modelListHidden && x.modelOptions.length > 1 ? x : null; }, 4000, 'model list fetch');
    assert(JSON.stringify(s.modelOptions) === JSON.stringify(['', 'gpt-4o-mini', 'model-alpha', 'model-beta']), 'models should be trimmed, unique, sorted, capped to valid strings: ' + JSON.stringify(s.modelOptions));
    assert(s.modelStatus.includes('已获取 3 个模型') && fake.requests.some((r) => r.method === 'GET' && r.url === '/v1/models' && r.auth === 'Bearer sk-first-secret-D27'), 'model fetch must use the current preset endpoint and key: ' + JSON.stringify({status:s.modelStatus, reqs:fake.requests.slice(-3)}));
    await cdp.evaluate(`(()=>{modelListSelect.value='model-beta';modelListSelect.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    s = await snap(cdp); assert(s.fields.model === 'model-beta' && s.config.model === 'model-alpha' && s.presets.find((p) => p.id === firstId).model === 'model-alpha', 'choosing a model should only edit the form until settings are saved');
    await click(cdp, 'btnSettingsSave'); s = await waitFor(async () => { const x = await snap(cdp); return x.modalHidden && x.config.model === 'model-beta' ? x : null; }, 3000, 'selected model saved');
    assert(s.presets.find((p) => p.id === firstId).model === 'model-beta', 'saving settings should update the active named preset too');
    console.log('[ok] /models list populates a chooser; selection is explicit and only takes effect on save');

    await click(cdp, 'btnSettings'); await waitFor(async () => !(await snap(cdp)).modalHidden, 2500, 'settings reopen');
    await cdp.evaluate(`(()=>{setBase.value=${JSON.stringify(alt)};setBase.dispatchEvent(new Event('input',{bubbles:true}));setModel.value='second-model';setModel.dispatchEvent(new Event('input',{bubbles:true}));setKey.value='sk-second-secret-D27';setKey.dispatchEvent(new Event('input',{bubbles:true}));presetName.value='预设乙';presetName.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await click(cdp, 'btnPresetSave'); s = await waitFor(async () => { const x = await snap(cdp); return x.presets.length === 3 && x.presets.some((p) => p.name === '预设乙') && x.config.model === 'second-model' ? x : null; }, 4000, 'second preset saved');
    const secondId = s.active; assert(s.config.apiBase === alt && s.hasKey, 'second preset should be active with its own endpoint');
    if (process.env.CODELENS_D27_SCREENSHOT) {
      await click(cdp, 'btnFetchModels');
      s = await waitFor(async () => { const x = await snap(cdp); return x.modelOptions.includes('second-extra') ? x : null; }, 4000, 'second preset models for screenshot');
      await cdp.evaluate(`(()=>{modelListSelect.value='second-extra';modelListSelect.dispatchEvent(new Event('change',{bubbles:true}));settingsModal.scrollTop=0;})()`);
      await sleep(320);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(root, process.env.CODELENS_D27_SCREENSHOT), Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + process.env.CODELENS_D27_SCREENSHOT);
      // Restore form model so the following save behavior is still checked from the known model.
      await cdp.evaluate(`(()=>{setModel.value='second-model';})()`);
    }
    // Raw config on disk: secrets encrypted, never plaintext.
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]);
    const configFile = walk(userData).find((p) => p.endsWith('config.json')); const rawText = fs.readFileSync(configFile, 'utf8'); const raw = JSON.parse(rawText);
    assert(!rawText.includes('sk-first-secret-D27') && !rawText.includes('sk-second-secret-D27'), 'raw config must not store test keys in plaintext'); assert(raw.presets.length === 3 && raw.presets.filter((p) => p.apiKey).every((p) => String(p.apiKey).startsWith('v1:')), 'stored preset keys must be encrypted envelopes');
    console.log('[ok] two service presets plus default persist with encrypted key envelopes and no plaintext secrets');

    // Switch through the real UI and verify that no network request is sent by switching itself.
    let beforeRequests = fake.requests.length;
    await cdp.evaluate(`(()=>{presetSelect.value=${JSON.stringify(firstId)};presetSelect.dispatchEvent(new Event('change',{bubbles:true}));})()`); await click(cdp, 'btnPresetActivate');
    s = await waitFor(async () => { const x = await snap(cdp); return x.active === firstId && x.config.model === 'model-beta' && x.hint.includes('已切换') ? x : null; }, 4000, 'switch back to first preset'); assert(fake.requests.length === beforeRequests, 'switching presets must not call AI or model list');
    // Real AI request must use first preset endpoint/key/model.
    await cdp.evaluate(`window.CodeLensHost.loadProjectFile({code:'def add(a, b):\\n    return a + b\\n',lang:'python'})`); await sleep(220);
    if (process.env.CODELENS_D27_SCREENSHOT) { /* modal would hide the result; capture a clean UI in a separate evidence run below */ }
    await cdp.evaluate(`document.getElementById('btnSettingsCancel').click()`); await waitFor(async () => (await snap(cdp)).modalHidden, 2000, 'settings closed');
    await click(cdp, 'btnRegenExplain');
    s = await waitFor(async () => { const x = await snap(cdp); return x.status === 'idle' && x.ai === true && x.content.includes('服务甲回答') ? x : null; }, 7000, 'first preset AI explanation');
    let chat = fake.requests.filter((r) => r.url.endsWith('/chat/completions')).pop(); assert(chat && chat.url === '/v1/chat/completions' && chat.auth === 'Bearer sk-first-secret-D27' && chat.model === 'model-beta', 'next AI request did not use first preset endpoint/key/model: ' + JSON.stringify(chat));
    // Switch to second preset; switching clears the old provider answer cache and next request uses second trio.
    await click(cdp, 'btnSettings'); await waitFor(async () => !(await snap(cdp)).modalHidden, 2000, 'settings reopen for switch');
    await cdp.evaluate(`(()=>{presetSelect.value=${JSON.stringify(secondId)};presetSelect.dispatchEvent(new Event('change',{bubbles:true}));})()`); await click(cdp, 'btnPresetActivate');
    s = await waitFor(async () => { const x = await snap(cdp); return x.active === secondId && x.config.model === 'second-model' && x.hint.includes('已切换') ? x : null; }, 4000, 'switch to second preset');
    await click(cdp, 'btnSettingsCancel'); await sleep(120); await click(cdp, 'btnRegenExplain');
    s = await waitFor(async () => { const x = await snap(cdp); return x.status === 'idle' && x.ai === true && x.content.includes('服务乙回答') ? x : null; }, 7000, 'second preset AI explanation');
    chat = fake.requests.filter((r) => r.url.endsWith('/chat/completions')).pop(); assert(chat && chat.url === '/alt/v1/chat/completions' && chat.auth === 'Bearer sk-second-secret-D27' && chat.model === 'second-model', 'next AI request did not use second preset endpoint/key/model: ' + JSON.stringify(chat));
    console.log('[ok] switching presets changes the actual next streaming request endpoint, bearer key and model');

    // Model list failure modes must never mutate the active saved config or model field.
    const savedBefore = JSON.stringify({ active: s.active, config: s.config }); const requestsBeforeErrors = fake.requests.length;
    await click(cdp, 'btnSettings'); await waitFor(async () => !(await snap(cdp)).modalHidden, 2000, 'settings open for model failures');
    await cdp.evaluate(`(()=>{setBase.value=${JSON.stringify(`http://127.0.0.1:${fake.port}/empty/v1`)};setKey.value='sk-temp-empty';})()`); await click(cdp, 'btnFetchModels');
    s = await waitFor(async () => { const x = await snap(cdp); return x.modelStatus.includes('空模型列表') ? x : null; }, 4000, 'empty model list state'); assert(s.modelListHidden && s.fields.model === 'second-model' && JSON.stringify({ active: s.active, config: s.config }) === savedBefore, 'empty list must leave saved preset and form model unchanged');
    await cdp.evaluate(`(()=>{setBase.value=${JSON.stringify(`http://127.0.0.1:${fake.port}/bad/v1`)};setKey.value='sk-temp-bad';})()`); await click(cdp, 'btnFetchModels');
    s = await waitFor(async () => { const x = await snap(cdp); return x.modelStatus && (x.modelStatus.includes('请求失败') || x.modelStatus.includes('暂时不可用')) ? x : null; }, 4000, 'failed model list state'); assert(s.modelListHidden && JSON.stringify({ active: s.active, config: s.config }) === savedBefore, 'failed list must leave saved config unchanged and not echo any key');
    await cdp.evaluate(`(()=>{setBase.value=${JSON.stringify(`http://127.0.0.1:${fake.port}/other/v1`)};setKey.value='';})()`); await click(cdp, 'btnFetchModels');
    s = await waitFor(async () => { const x = await snap(cdp); return x.modelStatus.includes('请先填写该服务的 API Key') ? x : null; }, 3000, 'different base without its own key'); assert(!fake.requests.slice(requestsBeforeErrors).some((r) => r.url.startsWith('/other/v1/')), 'a saved key must never be sent to a different base URL'); assert(JSON.stringify({ active: s.active, config: s.config }) === savedBefore, 'missing-key refusal must not alter saved config');
    await cdp.evaluate(`(()=>{setBase.value=${JSON.stringify(`http://127.0.0.1:${fake.port}/slow/v1`)};setKey.value='sk-temp-slow';})()`); const started = Date.now(); await click(cdp, 'btnFetchModels');
    s = await waitFor(async () => { const x = await snap(cdp); return x.modelStatus.includes('超时（8 秒）') ? x : null; }, 10500, 'model list timeout'); assert(Date.now() - started >= 7000 && s.modelListHidden && JSON.stringify({ active: s.active, config: s.config }) === savedBefore, 'timeout state must be honest and isolated'); assert(!fake.requests.slice(requestsBeforeErrors).some((r) => r.url.startsWith('/slow/v1/') && r.auth === 'Bearer sk-second-secret-D27'), 'temporary typed key must be used for its list call, not the previously saved key');
    console.log('[ok] empty, HTTP-failure, missing-key-for-other-base and real 8s timeout all report honestly without changing saved config');

    // Missing name / invalid base validation through UI.
    await click(cdp, 'btnSettingsCancel'); await click(cdp, 'btnSettings'); await waitFor(async () => !(await snap(cdp)).modalHidden, 2000, 'settings reopen for validation');
    const countBefore = s.presets.length;
    await cdp.evaluate(`(()=>{presetName.value='';setBase.value='ftp://not-http.example';})()`); await click(cdp, 'btnPresetSave');
    s = await waitFor(async () => { const x = await snap(cdp); return x.hint.includes('请先填写新预设名称') ? x : null; }, 2000, 'blank preset name validation');
    await cdp.evaluate(`(()=>{presetName.value='非法地址预设';})()`); await click(cdp, 'btnPresetSave');
    s = await waitFor(async () => { const x = await snap(cdp); return x.hint.includes('http://') ? x : null; }, 2000, 'invalid preset base validation'); assert(s.presets.length === countBefore && s.active === secondId, 'invalid presets must not overwrite active config');
    console.log('[ok] invalid preset name/address are rejected without changing active preset');

    // Real graceful restart restores all presets, active choice, names and usable encrypted keys.
    first = await (async () => { const old = first; await closeState(old); return null; })();
    second = await launch(userData, false); cdp = second.cdp; s = await snap(cdp);
    assert(s.presets.length === countBefore && s.active === secondId && s.config.apiBase === alt && s.config.model === 'second-model' && s.hasKey, 'presets/active service did not survive real restart: ' + JSON.stringify({presets:s.presets.map(p=>p.name),active:s.active,hasKey:s.hasKey}));
    await click(cdp, 'btnSettings'); await waitFor(async () => !(await snap(cdp)).modalHidden, 2500, 'settings after restart'); s = await snap(cdp);
    assert(s.presetOptions.some((o) => o.includes('预设甲')) && s.presetOptions.some((o) => o.includes('预设乙')) && s.fields.key === '', 'restart should restore readable preset names/options with keys still masked in the form'); assert(!JSON.stringify(s).includes('secret-D27'), 'runtime snapshot/state UI must not expose raw saved keys');
    await cdp.evaluate(`(()=>{presetSelect.value=${JSON.stringify(firstId)};})()`); await click(cdp, 'btnPresetActivate'); s = await waitFor(async () => { const x = await snap(cdp); return x.active === firstId && x.config.model === 'model-beta' && x.hasKey ? x : null; }, 4000, 'switch to first after restart');
    console.log('[ok] real restart restores both named presets, active selection and still-encrypted keys; switch after restart works');
    assert(first === null && second.errors.length === 0 && second.consoleErrors.length === 0, 'runtime/console errors: ' + JSON.stringify(second.errors.concat(second.consoleErrors)));
    console.log('[pass] Day 27 model presets/list: multiple compatible services persist/restart/switch; next AI request uses selected endpoint/key/model; /models list is trimmed/sorted and failure/empty/timeout never corrupt active config; saved keys stay encrypted and are never sent to a different base');
  } catch (err) {
    console.error('[FAIL] ' + (err && err.stack || err));
    if (first) console.error('first errors', first.errors, first.consoleErrors); if (second) console.error('second errors', second.errors, second.consoleErrors);
    process.exitCode = 1;
  } finally {
    try { await closeState(first); } catch (_) {} try { await closeState(second); } catch (_) {}
    try { fake && fake.server.close(); } catch (_) {} try { fs.rmSync(temp, { recursive: true, force: true }); } catch (_) {}
  }
})();
