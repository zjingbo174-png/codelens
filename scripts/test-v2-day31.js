/* Day 31 acceptance: persisted high contrast / reduced motion / UI scale and real keyboard operation. */
'use strict';
const { spawn } = require('node:child_process');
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
async function press(cdp, key, code, vk, modifiers) {
  const p = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: modifiers || 0 };
  const text = key === 'Enter' ? '\r' : key === ' ' ? ' ' : undefined;
  await cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, p, text ? { text } : {}));
  await cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, p));
}
async function launch(userData) {
  const port = await freePort();
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.CODELENS_DISABLE_AI;
  const state = { child: null, cdp: null, errors: [] };
  state.child = spawn(electron, [root, `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`], { cwd: root, env, stdio: ['ignore', 'ignore', 'ignore'] });
  const targets = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page'), 20000, 'page target');
  state.cdp = new Cdp(targets[0].webSocketDebuggerUrl); await state.cdp.open();
  state.cdp.ws.addEventListener('message', (event) => { let m; try { m = JSON.parse(event.data); } catch { return; } if (m.method === 'Runtime.exceptionThrown') state.errors.push((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text); });
  await state.cdp.send('Runtime.enable'); await state.cdp.send('Page.enable'); await state.cdp.send('Page.bringToFront');
  await waitFor(async () => state.cdp.evaluate(`!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready && window.CodeLensHost)`), 20000, 'application ready');
  return state;
}
async function closeState(state) { if (!state) return; try { if (state.cdp) await Promise.race([state.cdp.send('Browser.close'), sleep(900)]); } catch { /* close */ } state.cdp && state.cdp.close(); for (let i = 0; i < 40 && state.child.exitCode === null; i++) await sleep(100); if (state.child.exitCode === null) { try { state.child.kill(); } catch { /* exit */ } } await sleep(350); }
const STYLES = `(() => { const cs = (sel) => getComputedStyle(document.querySelector(sel)); const b = cs('body'); const p = cs('.panel'); const a = cs('.btn.primary'); const inp = cs('#setBase'); return {theme:document.documentElement.dataset.theme, contrast:document.documentElement.dataset.contrast||'', motion:document.documentElement.dataset.motion||'', bodyBg:b.backgroundColor,bodyColor:b.color,panelBg:p.backgroundColor,panelBorder:p.borderTopColor,actionBg:a.backgroundColor,actionColor:a.color,inputBg:inp.backgroundColor,inputColor:inp.color,backdrop:p.backdropFilter||p.webkitBackdropFilter,orbAnimation:cs('.orb').animationDuration,actionTransition:a.transitionDuration,scrollBehavior:cs('.code-scroll').scrollBehavior}; })()`;
(async () => {
  let app;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-d31-')); const userData = path.join(temp, 'profile'); fs.mkdirSync(userData, { recursive: true });
  try {
    app = await launch(userData); let cdp = app.cdp;
    assert((await cdp.evaluate(`document.documentElement.dataset.theme`)) === 'dark', 'fixture should begin in dark theme');
    const normal = await cdp.evaluate(STYLES);
    assert(!normal.contrast && !normal.motion, 'fresh profile should have no accessibility overrides');
    await cdp.evaluate(`btnSettings.focus(); btnSettings.click()`);
    await waitFor(async () => await cdp.evaluate(`!settingsModal.hidden && document.activeElement === setBase`), 6000, 'settings opened with initial focus');
    assert((await cdp.evaluate(`document.querySelector('#settingsModal .modal').getAttribute('role') === 'dialog' && document.querySelector('#settingsModal .modal').getAttribute('aria-modal') === 'true'`)), 'settings should expose modal dialog semantics');
    console.log('[ok] settings opens as a labelled modal and moves keyboard focus into the form');

    await cdp.evaluate(`prefContrast.click()`);
    await waitFor(async () => (await cdp.evaluate(`document.documentElement.dataset.contrast`)) === 'high', 2000, 'high contrast attribute');
    let darkHigh = await cdp.evaluate(STYLES);
    assert(darkHigh.bodyBg === 'rgb(0, 0, 0)' && darkHigh.bodyColor === 'rgb(255, 255, 255)', 'dark high contrast must use opaque black and white ink');
    assert(darkHigh.panelBg === 'rgb(0, 0, 0)' && darkHigh.panelBorder === 'rgb(255, 255, 255)' && darkHigh.backdrop === 'none', 'panels must lose translucency and gain strong borders');
    assert(darkHigh.actionBg === 'rgb(255, 230, 92)' && darkHigh.actionColor === 'rgb(0, 0, 0)', 'primary actions need an explicit high-contrast pair');
    assert(darkHigh.inputBg === 'rgb(0, 0, 0)' && darkHigh.inputColor === 'rgb(255, 255, 255)', 'form fields must also adopt high-contrast colours');
    assert(darkHigh.panelBg !== normal.panelBg && darkHigh.actionBg !== normal.actionBg && darkHigh.inputBg !== normal.inputBg, 'high contrast must change panels, actions and inputs together');
    await cdp.evaluate(`btnTheme.click()`);
    await waitFor(async () => (await cdp.evaluate(`document.documentElement.dataset.theme`)) === 'light', 2000, 'light theme for high contrast check');
    const lightHigh = await cdp.evaluate(STYLES);
    assert(lightHigh.bodyBg === 'rgb(255, 255, 255)' && lightHigh.bodyColor === 'rgb(0, 0, 0)' && lightHigh.panelBorder === 'rgb(0, 0, 0)', 'light high contrast should be white/black with black borders');
    assert(lightHigh.inputBg === 'rgb(255, 255, 255)' && lightHigh.inputColor === 'rgb(0, 0, 0)', 'light high contrast inputs must follow the theme');
    await cdp.evaluate(`btnTheme.click()`);
    await waitFor(async () => (await cdp.evaluate(`document.documentElement.dataset.theme`)) === 'dark', 2000, 'back to dark theme');
    console.log('[ok] high contrast changes panels, primary actions, inputs, borders and both dark/light palettes together');

    await cdp.evaluate(`prefReducedMotion.click()`);
    await waitFor(async () => (await cdp.evaluate(`document.documentElement.dataset.motion`)) === 'reduced', 2000, 'reduced motion attribute');
    const motion = await cdp.evaluate(STYLES);
    assert(parseFloat(motion.orbAnimation) <= 0.01 && parseFloat(motion.actionTransition) <= 0.01, 'reduced motion must collapse animations and transitions');
    assert(motion.scrollBehavior === 'auto', 'reduced motion must replace smooth CSS scrolling');
    const jump = await cdp.evaluate(`(() => { const modal = document.querySelector('#settingsModal .modal'); modal.scrollTop = 0; updateBox.scrollIntoView({behavior:'smooth', block:'center'}); const after = modal.scrollTop; modal.scrollTop=0; displayPrefs.scrollIntoView({behavior:'smooth', block:'center'}); return {immediate:after, afterDisplay:modal.scrollTop}; })()`);
    assert(jump.immediate > 30, 'explicit smooth scrollIntoView calls must jump immediately under reduced motion, got ' + jump.immediate);
    console.log('[ok] reduced motion collapses CSS animations/transitions and coerces explicit smooth scroll calls to an immediate jump');

    const baseRect = await cdp.evaluate(`({brand:document.querySelector('.brand-name').getBoundingClientRect().toJSON(), modal:document.querySelector('#settingsModal .modal').getBoundingClientRect().toJSON()})`);
    await cdp.evaluate(`prefUiFont.value='1.1'; prefUiFont.dispatchEvent(new Event('change',{bubbles:true}))`);
    await waitFor(async () => (await cdp.evaluate(`document.body.style.zoom`)) === '1.1', 2000, '110 percent UI scale');
    const r11 = await cdp.evaluate(`({brand:document.querySelector('.brand-name').getBoundingClientRect().toJSON(), modal:document.querySelector('#settingsModal .modal').getBoundingClientRect().toJSON(), hint:displayPrefsHint.textContent})`);
    assert(r11.brand.width > baseRect.brand.width * 1.07 && r11.modal.width > baseRect.modal.width * 1.07, '110% should visibly scale interface text and the settings surface');
    assert(r11.hint.includes('较大 110%'), 'status hint should describe the chosen UI scale');
    await cdp.evaluate(`prefUiFont.value='1.2'; prefUiFont.dispatchEvent(new Event('change',{bubbles:true}))`);
    await waitFor(async () => (await cdp.evaluate(`document.body.style.zoom`)) === '1.2', 2000, '120 percent UI scale');
    const r12 = await cdp.evaluate(`({brand:document.querySelector('.brand-name').getBoundingClientRect().toJSON(), modal:document.querySelector('#settingsModal .modal').getBoundingClientRect().toJSON(), hint:displayPrefsHint.textContent})`);
    assert(r12.brand.width > r11.brand.width * 1.05 && r12.modal.width > r11.modal.width * 1.05, '120% should scale further than 110%');
    assert(r12.hint.includes('特大 120%'), 'status hint should describe extra-large scale');
    await cdp.evaluate(`prefUiFont.value='1.1'; prefUiFont.dispatchEvent(new Event('change',{bubbles:true}))`);
    await waitFor(async () => (await cdp.evaluate(`document.body.style.zoom`)) === '1.1', 2000, '110 percent UI scale for persistence');
    console.log('[ok] UI scale 110%/120% measurably enlarges interface text and surfaces; status reflects each level');

    const trap = await cdp.evaluate(`(() => { const list=Array.from(document.querySelectorAll('#settingsModal button, #settingsModal input, #settingsModal select, #settingsModal textarea, #settingsModal [tabindex]')).filter(el=>!el.disabled&&!el.hidden&&el.tabIndex>=0&&el.getClientRects().length>0&&el.offsetParent!==null); list[list.length-1].focus(); return {first:list[0].id||list[0].className,last:list[list.length-1].id||list[list.length-1].className,count:list.length}; })()`);
    await press(cdp, 'Tab', 'Tab', 9);
    const wrapped = await cdp.evaluate(`document.activeElement.id || document.activeElement.className`);
    assert(trap.count > 8 && wrapped === trap.first, `Tab from the last modal control must wrap to the first (${trap.last} -> ${wrapped})`);

    if (process.env.CODELENS_D31_SCREENSHOT) {
      await cdp.evaluate(`displayPrefs.scrollIntoView({block:'center'})`); await sleep(450);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const output = path.join(root, process.env.CODELENS_D31_SCREENSHOT); fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot:', output);
    }

    await cdp.evaluate(`setBase.focus()`);
    await press(cdp, 'Escape', 'Escape', 27);
    await waitFor(async () => await cdp.evaluate(`settingsModal.hidden`), 2000, 'Escape closes settings');
    assert((await cdp.evaluate(`document.activeElement.id`)) === 'btnSettings', 'closing settings must return focus to the invoking settings button');
    console.log('[ok] Tab stays inside the modal and Escape closes it, returning focus to the settings trigger');

    await press(cdp, 'Enter', 'Enter', 13);
    await waitFor(async () => await cdp.evaluate(`!settingsModal.hidden && prefContrast.checked && prefReducedMotion.checked && prefUiFont.value==='1.1'`), 5000, 'keyboard reopened settings with saved controls');
    await cdp.evaluate(`setBase.focus()`); await press(cdp, 'Escape', 'Escape', 27); await waitFor(async () => await cdp.evaluate(`settingsModal.hidden`), 2000, 'close settings before restart');
    assert(app.errors.length === 0, 'first run renderer errors: ' + app.errors.join(' | '));
    await closeState(app); app = null;

    app = await launch(userData); cdp = app.cdp;
    const restored = await cdp.evaluate(STYLES);
    assert(restored.contrast === 'high' && restored.motion === 'reduced' && restored.theme === 'dark', 'high contrast and reduced motion must survive a real restart');
    assert((await cdp.evaluate(`document.body.style.zoom`)) === '1.1', 'UI scale must survive a real restart');
    assert(restored.bodyBg === 'rgb(0, 0, 0)' && restored.panelBorder === 'rgb(255, 255, 255)' && parseFloat(restored.orbAnimation) <= 0.01, 'restored presentation must be applied to the real interface on startup');
    await cdp.evaluate(`btnSettings.focus(); btnSettings.click()`);
    await waitFor(async () => await cdp.evaluate(`!settingsModal.hidden && prefContrast.checked && prefReducedMotion.checked && prefUiFont.value==='1.1'`), 6000, 'settings controls restored after restart');
    await cdp.evaluate(`setBase.focus()`); await press(cdp, 'Escape', 'Escape', 27); await waitFor(async () => await cdp.evaluate(`settingsModal.hidden`), 2000, 'close restored settings');
    console.log('[ok] all three display choices survive a real restart and the controls show the restored state');

    const tabsInfo = await cdp.evaluate(`(() => { const tabs=Array.from(document.querySelectorAll('#rightTabs .tab')); const active=document.querySelector('#rightTabs .tab.active'); active.focus(); return {count:tabs.length,active:active.dataset.tab,role:rightTabs.getAttribute('role'),allRoles:tabs.every(b=>b.getAttribute('role')==='tab'),selected:tabs.filter(b=>b.getAttribute('aria-selected')==='true').length,roving:tabs.filter(b=>b.tabIndex===0).map(b=>b.dataset.tab),hasProject:tabs.some(b=>b.dataset.tab==='project'),pageRoles:Array.from(document.querySelectorAll('.tab-page')).every(p=>p.getAttribute('role')==='tabpanel')}; })()`);
    assert(tabsInfo.count >= 9 && tabsInfo.role === 'tablist' && tabsInfo.allRoles && tabsInfo.selected === 1 && tabsInfo.roving.length === 1 && tabsInfo.roving[0] === 'overview' && tabsInfo.hasProject && tabsInfo.pageRoles, 'all static/dynamic tabs need tablist/tab/tabpanel semantics with a single roving tab stop: ' + JSON.stringify(tabsInfo));
    await press(cdp, 'ArrowRight', 'ArrowRight', 39);
    await waitFor(async () => await cdp.evaluate(`window.__codelens.state.activeTab==='explain' && document.activeElement.dataset.tab==='explain'`), 2500, 'ArrowRight selects explain');
    await press(cdp, 'End', 'End', 35);
    await waitFor(async () => await cdp.evaluate(`window.__codelens.state.activeTab==='project' && document.activeElement.dataset.tab==='project'`), 2500, 'End selects last project tab');
    await press(cdp, 'Home', 'Home', 36);
    await waitFor(async () => await cdp.evaluate(`window.__codelens.state.activeTab==='overview' && document.activeElement.dataset.tab==='overview'`), 2500, 'Home selects overview');
    await press(cdp, 'ArrowLeft', 'ArrowLeft', 37);
    await waitFor(async () => await cdp.evaluate(`window.__codelens.state.activeTab==='project' && document.activeElement.dataset.tab==='project'`), 2500, 'ArrowLeft wraps to project');
    await cdp.evaluate(`document.querySelector('#rightTabs .tab[data-tab="explain"]').focus()`);
    await press(cdp, ' ', 'Space', 32);
    await waitFor(async () => await cdp.evaluate(`window.__codelens.state.activeTab==='explain' && document.activeElement.dataset.tab==='explain'`), 2500, 'Space activates focused explain tab');
    console.log('[ok] roving tablist arrows/Home/End wrap through static and v2 tabs; Space activates the focused tab');

    const code = 'def double(x):\n    return x * 2\n\nprint(double(21))\n';
    await cdp.evaluate(`window.CodeLensHost.loadProjectFile(${JSON.stringify({ code, lang: 'python' })})`);
    await cdp.evaluate(`(async () => { await window.__codelens.runAnalyze(); window.__codelens.setTab('explain'); return true; })()`);
    await waitFor(async () => await cdp.evaluate(`document.querySelectorAll('#explainContent .explain-step').length > 0`), 5000, 'local explanation steps rendered');
    // The QA panel mounts on the active step; a fresh local render starts with none active.
    await cdp.evaluate(`document.querySelector('#explainContent .explain-step').click()`);
    await waitFor(async () => await cdp.evaluate(`!!(window.__codelens.state.analysis && window.__codelens.state.explain.content && document.querySelector('#explainContent .step-qa-input'))`), 9000, 'local analysis and step QA ready');
    const beforeQa = await cdp.evaluate(`({content:window.__codelens.state.explain.content,code:codeInput.value})`);
    await cdp.evaluate(`document.querySelector('#explainContent .step-qa-input').focus()`);
    await cdp.send('Input.insertText', { text: '这一步为什么要乘以二？' });
    await press(cdp, 'Enter', 'Enter', 13);
    await waitFor(async () => await cdp.evaluate(`document.querySelectorAll('#explainContent .step-qa-history .step-qa-turn').length === 1 && document.querySelector('#explainContent .step-qa.active, .step-qa') && document.querySelector('#explainContent .step-qa').dataset.state !== 'streaming'`), 7000, 'Enter submits typed step question');
    let qa = await cdp.evaluate(`(() => { const p=document.querySelector('#explainContent .explain-step.active .step-qa') || document.querySelector('#explainContent .step-qa'); const turns=Array.from(document.querySelectorAll('#explainContent .step-qa-turn')); return {turns:turns.length,q:(turns[turns.length-1].querySelector('.step-qa-question')||{}).textContent||'',a:(turns[turns.length-1].querySelector('.step-qa-answer')||{}).textContent||'',state:p?p.dataset.state:'',tab:window.__codelens.state.activeTab}; })()`);
    assert(qa.turns === 1 && qa.q.includes('乘以二') && qa.a.trim().length > 0 && qa.state !== 'streaming' && qa.tab === 'explain', 'Enter inside QA input must submit and answer locally without changing tabs: ' + JSON.stringify(qa));
    await cdp.evaluate(`document.querySelector('#explainContent .step-qa-quick').focus()`);
    await press(cdp, 'Enter', 'Enter', 13);
    await waitFor(async () => await cdp.evaluate(`document.querySelectorAll('#explainContent .step-qa-history .step-qa-turn').length >= 2`), 6000, 'keyboard quick question');
    const afterQa = await cdp.evaluate(`({turns:document.querySelectorAll('#explainContent .step-qa-history .step-qa-turn').length,code:codeInput.value,tab:window.__codelens.state.activeTab})`);
    assert(afterQa.turns >= 2 && afterQa.code === beforeQa.code && afterQa.tab === 'explain', 'keyboard QA must not alter code or active panel');
    console.log('[ok] Enter submits a typed step question and activates a quick-question button; typing does not trigger global shortcuts or alter code');

    await cdp.evaluate(`window.__codelens.setTab('run'); document.getElementById('btnRunCode').focus()`);
    await press(cdp, 'Enter', 'Enter', 13);
    await waitFor(async () => await cdp.evaluate(`document.getElementById('runState').dataset.state === 'success' && document.getElementById('runStdout').textContent.includes('42')`), 14000, 'Enter activates real local run');
    const run = await cdp.evaluate(`({state:runState.dataset.state,out:runStdout.textContent,tab:window.__codelens.state.activeTab})`);
    assert(run.state === 'success' && run.out.includes('42') && run.tab === 'run', 'keyboard should run real local code and show stdout: ' + JSON.stringify(run));
    console.log('[ok] Enter on the real run button executes local Python and shows the actual output');
    assert(app.errors.length === 0, 'second run renderer errors: ' + app.errors.join(' | '));
    console.log('[pass] Day 31 accessibility & display preferences: whole-interface high contrast, reduced motion including programmatic smooth scroll, live UI scale, keyboard tablist/QA/run/modal close, focus return/trap and real-restart persistence');
  } finally {
    await closeState(app);
    try { fs.rmSync(temp, { recursive: true, force: true }); } catch { /* temp */ }
  }
})().catch((e) => { console.error('[FAIL]', e && e.stack || e); process.exitCode = 1; });
