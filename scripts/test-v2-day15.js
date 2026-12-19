/* Day 15 acceptance: save exact selection / full source as a local snippet,
 * validate input, survive a real restart, insert after a real selection without
 * losing it, replace a selection / whole document with real Ctrl+Z undo, and
 * render user text safely. */
'use strict';
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
function freePort() { return new Promise((resolve, reject) => { const server = net.createServer(); server.once('error', reject); server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); }); }); }
async function waitFor(fn, ms, label) { const end = Date.now() + ms; let last; while (Date.now() < end) { try { const value = await fn(); if (value) return value; } catch (error) { last = error; } await sleep(50); } throw new Error('timeout waiting for ' + label + (last ? ': ' + last.message : '')); }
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
  await waitFor(async () => state.cdp.evaluate(`!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready && window.CodeLensSnippets && window.CodeLensHost && document.getElementById('snippetSave'))`), 20000, 'application ready');
  return state;
}
async function closeState(state) { if (!state) return; stopProcess(state); await sleep(350); }

const SOURCE = "def total(nums):\n    s = 0\n    for n in nums:\n        s += n\n    print('sum', s)\n    return s\n";
const SELECTED = '        s += n';
const JS_SOURCE = 'const add = (a, b) => a + b;\nconsole.log(add(2, 3));\n';

async function setEditor(cdp, code, lang) {
  await cdp.evaluate(`(() => {
    if (window.__codelens.state.srcMode !== 'edit') document.getElementById('btnEdit').click();
    const select = document.getElementById('langSelect');
    select.value = ${JSON.stringify(lang)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const ta = document.getElementById('codeInput');
    ta.value = ${JSON.stringify(code)};
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(90);
  const actual = await editorSnapshot(cdp);
  assert(actual.srcMode === 'edit' && actual.value === code && actual.lang === lang && actual.stateLang === lang, 'editor did not accept code/lang: ' + JSON.stringify(actual));
  return actual;
}
async function editorSnapshot(cdp) {
  return cdp.evaluate(`(() => {
    const ta = document.getElementById('codeInput');
    const state = window.__codelens.state;
    return {
      value: ta.value, stateCode: state.code, lang: document.getElementById('langSelect').value, stateLang: state.lang,
      start: ta.selectionStart, end: ta.selectionEnd, srcMode: state.srcMode, activeTab: state.activeTab,
      focus: document.activeElement ? document.activeElement.id : '',
    };
  })()`);
}
async function selectRange(cdp, start, end) {
  await cdp.evaluate(`(() => { const ta = document.getElementById('codeInput'); ta.focus(); ta.setSelectionRange(${start}, ${end}); })()`);
  await sleep(120);
}
async function uiSnapshot(cdp) {
  return cdp.evaluate(`(() => {
    const view = window.CodeLensSnippets.getView();
    return {
      view, count: view.count, status: view.status, statusKind: view.statusKind,
      sourceTitle: view.sourceTitle, sourceHint: view.sourceHint, saving: view.saving, busyId: view.busyId,
      emptyHidden: document.getElementById('snippetEmpty').hidden,
      countText: document.getElementById('snippetCount').textContent,
      titleValue: document.getElementById('snippetTitle').value,
      saveDisabled: document.getElementById('snippetSave').disabled,
      cards: Array.from(document.querySelectorAll('#snippetList .snippet-card')).map((card) => ({
        id: card.dataset.id,
        title: card.querySelector('h4').textContent,
        code: card.querySelector('pre').textContent,
        pills: Array.from(card.querySelectorAll('.snippet-pill')).map((pill) => pill.textContent),
        buttons: Array.from(card.querySelectorAll('button[data-snippet-action]')).map((button) => ({ action: button.dataset.snippetAction, label: button.textContent, disabled: button.disabled })),
      })),
    };
  })()`);
}
const apiSnippets = (cdp) => cdp.evaluate(`window.api.librarySnippetList()`);
const apiHistories = (cdp) => cdp.evaluate(`window.api.libraryHistoryList()`);
async function refreshSnippets(cdp) { await cdp.evaluate(`window.CodeLensSnippets.refresh()`); await sleep(120); }
async function saveThroughUi(cdp, title, expectedCount) {
  await cdp.evaluate(`(() => { const input = document.getElementById('snippetTitle'); input.value = ${JSON.stringify(title)}; input.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('snippetSave').click(); })()`);
  return waitFor(async () => { const x = await uiSnapshot(cdp); return x.count === expectedCount && !x.saving && !x.saveDisabled && /已保存片段/.test(x.status) ? x : null; }, 5000, 'saved snippet UI: ' + title);
}
async function clickSnippetAction(cdp, id, action) {
  const clicked = await cdp.evaluate(`(() => { const button = document.querySelector('#snippetList .snippet-card[data-id=${JSON.stringify(id)}] button[data-snippet-action=${JSON.stringify(action)}]'); if (!button) return false; button.click(); return true; })()`);
  assert(clicked, 'missing snippet action ' + action + ' on ' + id);
  await sleep(140);
}
async function ctrlKey(cdp, key, code, vk) {
  const base = { key, code, modifiers: 2, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

(async () => {
  const tempDirs = [];
  let first = null, second = null;
  try {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d15-'));
    tempDirs.push(userData);
    first = await launch(userData);

    // A preserved history entry proves snippet writes do not replace the shared library file.
    const keep = await first.cdp.evaluate(`window.api.libraryHistorySave(${JSON.stringify({ code: 'print("keep history")', lang: 'python', level: 'newbie', target: 'overall', targetLabel: '整体代码', explanation: { content: 'D15_KEEP_HISTORY 保留原历史', ai: false } })})`);
    assert(keep.ok, 'seed history should save');
    await first.cdp.evaluate(`document.getElementById('libraryTab').click()`);
    let ui = await waitFor(async () => { const x = await uiSnapshot(first.cdp); return x.view.loadedOnce && x.count === 0 ? x : null; }, 5000, 'empty snippet library');
    assert(ui.emptyHidden === false && ui.cards.length === 0 && ui.countText === '0 条' && /还没有保存的片段/.test(ui.status), 'fresh app should show a clear empty snippet state: ' + JSON.stringify(ui));
    assert(/保存当前编辑器的完整代码/.test(ui.sourceTitle), 'source hint should explain the no-selection case');
    console.log('[ok] knowledge tab loads an honest empty snippet library without touching editor');

    // 1. Whole-source save equals the real editor text and leaves the editor alone.
    await setEditor(first.cdp, SOURCE, 'python');
    const beforeFull = await editorSnapshot(first.cdp);
    ui = await saveThroughUi(first.cdp, '整篇求和', 1);
    let afterFull = await editorSnapshot(first.cdp);
    assert(afterFull.value === SOURCE && afterFull.start === beforeFull.start && afterFull.end === beforeFull.end && afterFull.stateLang === 'python' && afterFull.srcMode === 'edit', 'saving full source changed editor or selection');
    let listed = await apiSnippets(first.cdp);
    let whole = listed.snippets.find((item) => item.title === '整篇求和');
    assert(whole && whole.code === SOURCE && whole.lang === 'python' && /完整代码/.test(ui.sourceHint), 'whole source was not saved byte-for-byte from the real editor');
    assert(/当前编辑器全文/.test(ui.status) && ui.titleValue === '' && ui.cards.length === 1, 'whole-source save should confirm origin and clear the title');
    console.log('[ok] full editor source saved byte-for-byte; title clears; original editor state is untouched');

    // 2. A real non-empty selection is saved exactly, preserving whitespace and the live selection.
    const selStart = SOURCE.indexOf(SELECTED), selEnd = selStart + SELECTED.length;
    assert(selStart > 0 && selEnd > selStart, 'fixture selection must exist');
    await selectRange(first.cdp, selStart, selEnd);
    ui = await waitFor(async () => { const x = await uiSnapshot(first.cdp); return /保存当前选中的代码/.test(x.sourceTitle) && x.sourceHint.includes(SELECTED.length + ' 个字符') ? x : null; }, 3000, 'selection hint');
    ui = await saveThroughUi(first.cdp, '循环累加', 2);
    const afterSelSave = await editorSnapshot(first.cdp);
    assert(afterSelSave.value === SOURCE && afterSelSave.start === selStart && afterSelSave.end === selEnd && afterSelSave.stateLang === 'python', 'saving selection changed source or its selected range: ' + JSON.stringify(afterSelSave));
    listed = await apiSnippets(first.cdp);
    const loop = listed.snippets.find((item) => item.title === '循环累加');
    assert(loop && loop.code === SELECTED && loop.code.length === SELECTED.length && loop.lang === 'python' && /当前选区/.test(ui.status), 'selection body should equal exactly the selected substring including indentation: ' + JSON.stringify(loop));
    assert(ui.cards.find((card) => card.id === loop.id).code === SELECTED, 'rendered snippet body differs from stored selection');
    console.log('[ok] real selection saved exactly (leading spaces intact); original text and range remain selected');

    // 3. A different-language snippet is also persisted for the language-restore test.
    await setEditor(first.cdp, JS_SOURCE, 'javascript');
    ui = await saveThroughUi(first.cdp, '箭头函数', 3);
    listed = await apiSnippets(first.cdp);
    const arrow = listed.snippets.find((item) => item.title === '箭头函数');
    assert(arrow && arrow.code === JS_SOURCE && arrow.lang === 'javascript', 'JavaScript snippet should persist its language');
    let hist = await apiHistories(first.cdp);
    assert(hist.histories.length === 1 && hist.histories[0].explanation.content.includes('D15_KEEP_HISTORY') && !(hist.warnings || []).length, 'snippet saves must not lose or rewrite existing history');
    console.log('[ok] second-language snippet saved; existing history stays intact');

    if (process.env.CODELENS_D15_SCREENSHOT) {
      await setEditor(first.cdp, SOURCE, 'python');
      await selectRange(first.cdp, selStart, selEnd);
      await first.cdp.evaluate(`(() => { const input = document.getElementById('snippetTitle'); input.value = '循环累加步骤'; input.dispatchEvent(new Event('input', { bubbles: true })); const section = document.getElementById('snippetSection'); section.scrollIntoView({ block: 'start' }); window.scrollTo(0, 0); })()`);
      // Let the language-switch toasts clear so they do not cover the snippet actions.
      await sleep(3100);
      const shot = await first.cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const file = path.join(root, process.env.CODELENS_D15_SCREENSHOT);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + file);
    }

    // 4. Blank titles / whitespace-only code fail clearly and never add a record.
    await setEditor(first.cdp, SOURCE, 'python');
    await first.cdp.evaluate(`(() => { const input = document.getElementById('snippetTitle'); input.value = '   '; document.getElementById('snippetTitle').dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('snippetSave').click(); })()`);
    ui = await waitFor(async () => { const x = await uiSnapshot(first.cdp); return x.statusKind === 'error' && /标题/.test(x.status) ? x : null; }, 3000, 'blank title error');
    assert(ui.count === 3 && ui.cards.length === 3 && (await apiSnippets(first.cdp)).snippets.length === 3, 'blank title must not save a snippet');
    await setEditor(first.cdp, '  \n\t\n', 'python');
    await first.cdp.evaluate(`(() => { const input = document.getElementById('snippetTitle'); input.value = '空白代码'; document.getElementById('snippetTitle').dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('snippetSave').click(); })()`);
    ui = await waitFor(async () => { const x = await uiSnapshot(first.cdp); return x.statusKind === 'error' && /没有可保存的代码/.test(x.status) ? x : null; }, 3000, 'blank code error');
    assert(ui.count === 3 && (await apiSnippets(first.cdp)).snippets.length === 3, 'whitespace-only code must not save');
    const badApi = await first.cdp.evaluate(`Promise.all([window.api.librarySnippetSave({ title: '   ', code: 'x=1' }), window.api.librarySnippetSave({ title: '空正文', code: '  \\n\\t ' }), window.api.librarySnippetSave({ title: 'x'.repeat(121), code: 'x=1' })])`);
    assert(badApi.every((result) => result && result.ok === false && result.error), 'main-process validation should reject blank title, blank body and overlong title: ' + JSON.stringify(badApi));
    assert((await apiSnippets(first.cdp)).snippets.length === 3, 'invalid IPC saves must not create records');
    console.log('[ok] blank title, whitespace-only body and overlong title are rejected by UI/API with no writes');

    // 5. Real restart: snippets are loaded from disk with exact punctuation, whitespace and language.
    await closeState(first); first = null;
    second = await launch(userData);
    await second.cdp.evaluate(`document.getElementById('libraryTab').click()`);
    ui = await waitFor(async () => { const x = await uiSnapshot(second.cdp); return x.view.loadedOnce && x.count === 3 ? x : null; }, 5000, 'restart snippets');
    listed = await apiSnippets(second.cdp);
    const afterRestart = Object.fromEntries(listed.snippets.map((item) => [item.title, item]));
    assert(afterRestart['整篇求和'].code === SOURCE && afterRestart['循环累加'].code === SELECTED && afterRestart['箭头函数'].code === JS_SOURCE && afterRestart['循环累加'].id === loop.id && afterRestart['箭头函数'].lang === 'javascript', 'restart lost or altered snippets');
    assert(ui.cards.some((card) => card.code === SOURCE) && ui.cards.some((card) => card.code === SELECTED), 'rehydrated UI does not show exact stored bodies');
    console.log('[ok] real restart reloads three local snippets with exact bodies, ids and languages');

    // 6. Insert with a real selection is additive: original selection stays put and its range is restored.
    await setEditor(second.cdp, SOURCE, 'python');
    await selectRange(second.cdp, selStart, selEnd);
    await clickSnippetAction(second.cdp, loop.id, 'insert');
    let expectedInsert = SOURCE.slice(0, selEnd) + SELECTED + SOURCE.slice(selEnd);
    let editor = await editorSnapshot(second.cdp);
    ui = await uiSnapshot(second.cdp);
    assert(editor.value === expectedInsert && editor.stateCode === expectedInsert && editor.start === selStart && editor.end === selEnd, 'insert-after-selection should keep selected source and restore its exact range: ' + JSON.stringify(editor));
    assert(editor.stateLang === 'python' && editor.srcMode === 'edit' && /原选区之后/.test(ui.status) && /保留/.test(ui.status), 'insert-after-selection feedback or mode wrong: ' + ui.status);
    console.log('[ok] insert appends after real selection without overwriting it; original selection range is restored');

    // 7. Insert at a collapsed caret keeps position math and the current language.
    const CARET_BASE = 'start\nend\n';
    await setEditor(second.cdp, CARET_BASE, 'python');
    await selectRange(second.cdp, 6, 6);
    await clickSnippetAction(second.cdp, loop.id, 'insert');
    editor = await editorSnapshot(second.cdp);
    ui = await uiSnapshot(second.cdp);
    assert(editor.value === CARET_BASE.slice(0, 6) + SELECTED + CARET_BASE.slice(6) && editor.start === 6 + SELECTED.length && editor.end === 6 + SELECTED.length, 'caret insert landed at the wrong place: ' + JSON.stringify(editor));
    assert(editor.stateLang === 'python' && /光标处/.test(ui.status), 'caret insert should keep language and report the caret path');
    console.log('[ok] insert at a collapsed caret lands in the right place and keeps language');

    // 8. Replace a partial selection without changing surrounding code or language.
    await setEditor(second.cdp, SOURCE, 'python');
    const targetStart = SOURCE.indexOf('s = 0'), targetEnd = targetStart + 's = 0'.length;
    await selectRange(second.cdp, targetStart, targetEnd);
    await clickSnippetAction(second.cdp, loop.id, 'replace');
    editor = await editorSnapshot(second.cdp);
    ui = await uiSnapshot(second.cdp);
    const replacedPartial = SOURCE.slice(0, targetStart) + SELECTED + SOURCE.slice(targetEnd);
    assert(editor.value === replacedPartial && editor.stateCode === replacedPartial && editor.stateLang === 'python', 'replace selection should touch only the selected range: ' + JSON.stringify(editor));
    assert(editor.start === targetStart + SELECTED.length && editor.end === editor.start && /替换当前选区/.test(ui.status) && /原语言保持不变/.test(ui.status), 'replace-selection cursor/feedback wrong: ' + JSON.stringify({ editor, status: ui.status }));
    console.log('[ok] replace overwrites only the selected range and preserves surrounding code + language');

    // 9. Replace the whole editor document: restores snippet language; Ctrl+Z restores text and language.
    const OLD_PY = 'old_value = 1\nprint(old_value)\n';
    await setEditor(second.cdp, OLD_PY, 'python');
    await clickSnippetAction(second.cdp, arrow.id, 'replace');
    editor = await editorSnapshot(second.cdp);
    ui = await uiSnapshot(second.cdp);
    assert(editor.value === JS_SOURCE && editor.stateCode === JS_SOURCE && editor.stateLang === 'javascript' && editor.lang === 'javascript', 'full replace should insert stored code and restore its JavaScript language: ' + JSON.stringify(editor));
    assert(/替换全文/.test(ui.status) && /恢复为 JavaScript/.test(ui.status) && /可撤销/.test(ui.status), 'full replace should explain language restore and undo: ' + ui.status);
    await ctrlKey(second.cdp, 'z', 'KeyZ', 90);
    editor = await waitFor(async () => { const x = await editorSnapshot(second.cdp); return x.value === OLD_PY && x.stateLang === 'python' && x.lang === 'python' ? x : null; }, 4000, 'Ctrl+Z undo text + language');
    console.log('[ok] full replace restores snippet language; real Ctrl+Z restores both the original text and language');

    // 10. Stored title/code are text, never executable markup.
    const xssTitle = '<img src=x onerror="window.__snippetXss=1">';
    const xssCode = '<script>window.__snippetXss=2<\/script>\nconst safe = 1;';
    const xssSave = await second.cdp.evaluate(`window.api.librarySnippetSave(${JSON.stringify({ title: xssTitle, code: xssCode, lang: 'javascript' })})`);
    assert(xssSave.ok, 'markup-looking snippet should be storable as plain text');
    await refreshSnippets(second.cdp);
    ui = await waitFor(async () => { const x = await uiSnapshot(second.cdp); return x.count === 4 ? x : null; }, 3000, 'markup snippet rendered');
    const safe = await second.cdp.evaluate(`(() => { const card = document.querySelector('#snippetList .snippet-card[data-id=${JSON.stringify(xssSave.record.id)}]'); return { title: card.querySelector('h4').textContent, code: card.querySelector('pre').textContent, imgs: card.querySelectorAll('img').length, scripts: card.querySelectorAll('script').length, executed: typeof window.__snippetXss !== 'undefined' }; })()`);
    assert(safe.title === xssTitle && safe.code === xssCode && safe.imgs === 0 && safe.scripts === 0 && safe.executed === false, 'snippet title/code must render literally with no markup execution: ' + JSON.stringify(safe));
    assert(ui.cards.find((card) => card.id === arrow.id).code === JS_SOURCE, 'other snippets should remain intact after safe render');
    console.log('[ok] user-supplied title/code render as literal text, with no injected elements or script execution');

    for (const state of [first, second]) if (state) {
      assert(state.errors.length === 0, 'page exceptions: ' + state.errors.join('\n'));
      assert(state.consoleErrors.length === 0, 'console errors: ' + state.consoleErrors.join('\n'));
    }
    console.log('[pass] Day 15 local snippet library: exact selection/full save; validation; real restart persistence; additive selection/ caret insert; partial/full replace with language restore; real Ctrl+Z undo restores text + language; safe text rendering; history preserved');
  } catch (error) {
    console.error('[FAIL] ' + error.stack);
    for (const state of [first, second]) if (state) {
      if (state.errors.length) console.error('page errors: ' + state.errors.join('\n'));
      if (state.consoleErrors.length) console.error('console errors: ' + state.consoleErrors.join('\n'));
    }
    process.exitCode = 1;
  } finally {
    await closeState(first);
    await closeState(second);
    for (const dir of tempDirs) {
      for (let attempt = 0; attempt < 8; attempt++) {
        try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch (_) { await sleep(200); }
      }
    }
  }
})();
