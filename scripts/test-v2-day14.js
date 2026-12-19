/* Day 14 acceptance: dedupe/update identity, language/target distinction, search + filters, pin ordering, two-step delete, persistent quarantine of damaged data, real restart and offline load. */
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
  await waitFor(async () => state.cdp.evaluate(`!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready && window.CodeLensLibrary && document.getElementById('historySearch'))`), 20000, 'application ready');
  return state;
}
async function closeState(state) { if (!state) return; stopProcess(state); await sleep(350); }
const apiList = (cdp) => cdp.evaluate(`window.api.libraryHistoryList()`);
const apiSave = (cdp, payload) => cdp.evaluate(`window.api.libraryHistorySave(${JSON.stringify(payload)})`);
async function refreshUi(cdp) { await cdp.evaluate(`window.CodeLensLibrary.refresh()`); await sleep(120); }
async function ui(cdp) {
  return cdp.evaluate(`(() => {
    const q = (selector) => document.querySelector(selector);
    return {
      total: window.CodeLensLibrary.getHistories().length,
      view: window.CodeLensLibrary.getView(),
      count: q('#historyCount').textContent,
      cards: Array.from(document.querySelectorAll('#historyList .history-card')).map((card) => ({ id: card.dataset.id, lang: card.dataset.lang, level: card.dataset.level, target: card.dataset.target, pinned: card.dataset.pinned, title: card.querySelector('.history-title').textContent, badge: !!card.querySelector('.history-pin-badge'), pinText: card.querySelector('[data-action="pin-history"]').textContent, deleteText: card.querySelector('[data-action="delete-history"]') ? card.querySelector('[data-action="delete-history"]').textContent : '' })),
      status: q('#libraryStatus').textContent,
      tone: q('#libraryStatus').dataset.tone,
      emptyHidden: q('#historyEmpty').hidden,
      noMatchHidden: q('#historyNoMatch').hidden,
      listHidden: q('#historyList').hidden,
      clearDisabled: q('#historyClearFilters').disabled,
      searchValue: q('#historySearch').value,
      filterLang: q('#historyLangFilter').value,
      filterTarget: q('#historyTargetFilter').value,
      filterLevel: q('#historyLevelFilter').value,
      activeTab: window.__codelens.state.activeTab,
    };
  })()`);
}
async function refreshAndWait(cdp, predicate, label) { await refreshUi(cdp); return waitFor(async () => { const view = await ui(cdp); return predicate(view) ? view : null; }, 5000, label); }
async function clickCardAction(cdp, id, action) { const clicked = await cdp.evaluate(`(() => { const button = document.querySelector('#historyList .history-card[data-id=${JSON.stringify(id)}] button[data-action=${JSON.stringify(action)}]'); if (!button) return false; button.click(); return true; })()`); assert(clicked, 'missing card action ' + action + ' for ' + id); await sleep(120); }
async function click(cdp, id) { await cdp.evaluate(`document.getElementById(${JSON.stringify(id)}).click()`); await sleep(90); }
async function setInput(cdp, id, value, eventName) { await cdp.evaluate(`(() => { const input = document.getElementById(${JSON.stringify(id)}); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event(${JSON.stringify(eventName)}, { bubbles: true })); })()`); await sleep(90); }
(async () => {
  const tempDirs = [];
  let first = null, second = null, third = null;
  try {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d14-'));
    tempDirs.push(userData);
    first = await launch(userData);
    let view = await ui(first.cdp);
    assert(view.total === 0 && view.emptyHidden === false && view.cards.length === 0, 'fresh userData should start with an empty usable library');

    const CODE = "def greet(name):\n    message = 'hello ' + name\n    return message\n";
    const seed = { id: 'h_legacy_001', title: 'def greet(name):', code: CODE, lang: 'python', level: 'newbie', target: 'overall', explanation: { content: 'D14_LEGACY_MARKER 旧讲解', ai: false }, createdAt: 1700000000000, updatedAt: 1700000000001 };
    const duplicate = { ...seed, id: 'h_legacy_002', updatedAt: 1700000000500, explanation: { content: 'DUPLICATE_WINNER_MARKER 最新的重复讲解', ai: false } };
    const badRecords = [
      { id: 'h_bad_empty', code: 'x = 1', explanation: { content: '' } },
      { id: 'h_bad_type', code: 12345, explanation: { content: 'not code' } },
      null,
      { id: 'h_legacy_001', code: 'print(42)', explanation: { content: 'duplicate id must not shadow the original' } },
    ];
    fs.writeFileSync(path.join(userData, 'library.json'), JSON.stringify({ version: 1, histories: [seed, duplicate, ...badRecords], snippets: [] }), 'utf8');
    // The UI's refresh is the one read that receives the one-shot warning; later reads see the repaired file.
    await refreshUi(first.cdp);
    view = await waitFor(async () => { const x = await ui(first.cdp); return x.total === 1 && x.cards.length === 1 && /隔离/.test(x.status) && /4/.test(x.status) && x.tone === 'warn' ? x : null; }, 5000, 'quarantine warning in UI');
    let listed = await apiList(first.cdp);
    assert(listed.ok && listed.histories.length === 1 && !(listed.warnings || []).length, 'subsequent reads after UI recovery should see one active record and no repeated warning');
    const canonical = listed.histories[0];
    assert(canonical.id === 'h_legacy_002' && canonical.explanation.content.includes('DUPLICATE_WINNER_MARKER') && canonical.createdAt === 1700000000000 && canonical.updatedAt === 1700000000500 && canonical.pinned === false, 'duplicate merge should keep newest explanation, stable id and merged timestamps: ' + JSON.stringify(canonical));
    const quarantined = JSON.parse(fs.readFileSync(path.join(userData, 'library.quarantine.json'), 'utf8'));
    assert(quarantined.items.length === 4 && quarantined.items.some((item) => item.record === null) && quarantined.items.some((item) => item.record && item.record.id === 'h_bad_empty'), 'damaged raw records should be preserved in quarantine, not discarded');
    const repaired = JSON.parse(fs.readFileSync(path.join(userData, 'library.json'), 'utf8'));
    assert(repaired.version === 2 && repaired.histories.length === 1 && repaired.histories[0].id === canonical.id, 'active library should be repaired without damaged entries');
    console.log('[ok] legacy duplicates collapse; four damaged records quarantined intact with visible warning');

    const basePayload = { code: CODE, lang: 'python', level: 'newbie', target: 'overall', targetLabel: '整体代码', explanation: { content: 'BASE_UPDATED_MARKER 更新后的完整讲解', ai: false } };
    const baseSave = await apiSave(first.cdp, basePayload);
    assert(baseSave.ok && baseSave.updated === true && baseSave.record.id === canonical.id, 'same code/lang/level/target must update the existing record in place');
    listed = await apiList(first.cdp);
    assert(listed.histories.length === 1 && listed.histories[0].id === canonical.id && listed.histories[0].createdAt === 1700000000000 && listed.histories[0].updatedAt > 1700000000500 && listed.histories[0].explanation.content.includes('BASE_UPDATED_MARKER') && !(listed.warnings || []).length, 'updated record should keep id/createdAt and not re-quarantine');
    assert(JSON.parse(fs.readFileSync(path.join(userData, 'library.quarantine.json'), 'utf8')).items.length === 4, 'subsequent reads must not append the same quarantined records again');

    // A real module target from the analyzer, not a fabricated display tag.
    await first.cdp.evaluate(`window.CodeLensHost.loadHistoryRecord(window.CodeLensLibrary.getHistories()[0])`);
    await sleep(180);
    const moduleInfo = await first.cdp.evaluate(`(() => { const mod = window.CodeLensHost.state.analysis.modules.find((item) => item.kind !== 'class'); return mod ? { id: mod.id, name: mod.name, kind: mod.kind } : null; })()`);
    assert(moduleInfo && moduleInfo.id, 'analyzer should provide a real module target for the distinction test');

    await sleep(20);
    const jsPayload = { code: CODE, lang: 'javascript', level: 'newbie', target: 'overall', targetLabel: '整体代码', explanation: { content: 'JS_VARIANT_MARKER JavaScript 版本的完整讲解', ai: false } };
    const jsSave = await apiSave(first.cdp, jsPayload);
    assert(jsSave.ok && jsSave.updated === false && jsSave.record.id !== canonical.id, 'same code with different language must be a separate record');
    await sleep(20);
    const moduleContent = 'MODULE_VARIANT_MARKER 只讲 greet 函数的完整讲解';
    const modulePayload = { code: CODE, lang: 'python', level: 'newbie', target: moduleInfo.id, targetLabel: moduleInfo.name, explanation: { content: moduleContent, ai: false } };
    const moduleSave = await apiSave(first.cdp, modulePayload);
    assert(moduleSave.ok && moduleSave.updated === false && moduleSave.record.target === moduleInfo.id && moduleSave.record.targetLabel === moduleInfo.name, 'same code with a different explanation target must be separate');
    await sleep(20);
    const expertPayload = { code: CODE, lang: 'python', level: 'expert', target: 'overall', targetLabel: '整体代码', explanation: { content: 'EXPERT_VARIANT_MARKER 大佬等级的完整讲解', ai: false } };
    const expertSave = await apiSave(first.cdp, expertPayload);
    assert(expertSave.ok && expertSave.updated === false, 'same code and target at a different audience level must remain separately available');
    listed = await apiList(first.cdp);
    const ids = new Set(listed.histories.map((record) => record.id));
    assert(listed.histories.length === 4 && ids.size === 4 && [canonical.id, jsSave.record.id, moduleSave.record.id, expertSave.record.id].every((id) => ids.has(id)), 'expected exactly four distinct records');
    await click(first.cdp, 'libraryTab');
    view = await refreshAndWait(first.cdp, (x) => x.total === 4 && x.cards.length === 4 && x.count === '4 条' && x.activeTab === 'library', 'four rendered records');
    view = await waitFor(async () => { const x = await ui(first.cdp); return x.cards.length === 4 ? x : null; }, 3000, 'stable render');
    console.log('[ok] identical snapshot updates in place; language, target and level variants keep distinct ids');

    // Pin via real UI, then verify newest pin is first and persists.
    await clickCardAction(first.cdp, jsSave.record.id, 'pin-history');
    view = await waitFor(async () => { const x = await ui(first.cdp); return x.cards[0] && x.cards[0].id === jsSave.record.id && x.cards[0].badge && x.cards[0].pinned === 'true' ? x : null; }, 4000, 'first pinned card on top');
    assert(/已置顶/.test(view.status), 'pin action should show saved confirmation');
    await clickCardAction(first.cdp, expertSave.record.id, 'pin-history');
    view = await waitFor(async () => { const x = await ui(first.cdp); return x.cards[0] && x.cards[0].id === expertSave.record.id && x.cards[1].id === jsSave.record.id && x.cards[0].badge ? x : null; }, 4000, 'newest pinned order');
    await clickCardAction(first.cdp, jsSave.record.id, 'pin-history');
    view = await waitFor(async () => { const x = await ui(first.cdp); return x.cards[0] && x.cards[0].id === expertSave.record.id && x.cards.filter((card) => card.pinned === 'true').length === 1 && x.cards.some((card) => card.id === jsSave.record.id && !card.badge) ? x : null; }, 4000, 'unpin the earlier record');
    listed = await apiList(first.cdp);
    assert(listed.histories[0].id === expertSave.record.id && listed.histories[0].pinned === true && listed.histories.find((record) => record.id === jsSave.record.id).pinned === false, 'pin state should persist in main process');
    console.log('[ok] pin via UI moves to top; latest pin first; unpin works and persists');

    // Search (title/code/explanation, case-insensitive), select filters and combined no-result state.
    await setInput(first.cdp, 'historySearch', 'js_variant_marker', 'input');
    view = await ui(first.cdp);
    assert(view.view.visibleIds.length === 1 && view.view.visibleIds[0] === jsSave.record.id && view.cards.length === 1 && view.count === '1 / 4 条' && view.clearDisabled === false, 'search should match explanation content case-insensitively');
    await click(first.cdp, 'historyClearFilters');
    view = await ui(first.cdp);
    assert(view.cards.length === 4 && view.count === '4 条' && view.searchValue === '' && view.clearDisabled === true, 'clear filters should restore all records');
    await setInput(first.cdp, 'historyLangFilter', 'javascript', 'change');
    view = await ui(first.cdp);
    assert(view.cards.length === 1 && view.cards[0].id === jsSave.record.id && view.view.filterLang === 'javascript', 'language select should filter exactly');
    await click(first.cdp, 'historyClearFilters');
    await setInput(first.cdp, 'historyTargetFilter', moduleInfo.id, 'change');
    view = await ui(first.cdp);
    assert(view.cards.length === 1 && view.cards[0].id === moduleSave.record.id && view.view.filterTarget === moduleInfo.id, 'target select should filter exactly');
    await click(first.cdp, 'historyClearFilters');
    await setInput(first.cdp, 'historyLevelFilter', 'expert', 'change');
    view = await ui(first.cdp);
    assert(view.cards.length === 1 && view.cards[0].id === expertSave.record.id && view.view.filterLevel === 'expert', 'level select should filter exactly');
    await setInput(first.cdp, 'historySearch', 'greet', 'input');
    view = await ui(first.cdp);
    assert(view.cards.length === 1 && view.cards[0].id === expertSave.record.id, 'search and select filters should combine');
    await setInput(first.cdp, 'historySearch', 'MODULE_VARIANT_MARKER', 'input');
    view = await ui(first.cdp);
    assert(view.cards.length === 0 && view.listHidden === true && view.noMatchHidden === false && view.emptyHidden === true && view.count === '0 / 4 条', 'zero matches should show a dedicated state, not the no-history message');
    await click(first.cdp, 'historyClearFilters');
    view = await waitFor(async () => { const x = await ui(first.cdp); return x.cards.length === 4 ? x : null; }, 3000, 'filters cleared before screenshot/delete');
    console.log('[ok] search, language/target/level filters, combined filters and zero-match state work without changing records');

    if (process.env.CODELENS_D14_SCREENSHOT) {
      await click(first.cdp, 'libraryTab');
      await first.cdp.evaluate(`document.querySelector('.tab-body').scrollTop = 0`);
      await sleep(500);
      const shot = await first.cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const file = path.join(root, process.env.CODELENS_D14_SCREENSHOT);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + file);
    }

    // Two-step inline delete: first click arms, cancel restores; confirmed delete does not return after restart.
    await clickCardAction(first.cdp, jsSave.record.id, 'delete-history');
    view = await ui(first.cdp);
    let jsCard = view.cards.find((card) => card.id === jsSave.record.id);
    assert(jsCard && jsCard.deleteText === '' && view.view.pendingDeleteId === jsSave.record.id && (await apiList(first.cdp)).histories.some((record) => record.id === jsSave.record.id), 'first delete click must only ask for confirmation');
    await clickCardAction(first.cdp, jsSave.record.id, 'cancel-delete-history');
    view = await ui(first.cdp);
    jsCard = view.cards.find((card) => card.id === jsSave.record.id);
    assert(jsCard && jsCard.deleteText === '删除' && view.view.pendingDeleteId === '' && view.cards.length === 4, 'cancel should restore the normal delete button');
    await clickCardAction(first.cdp, jsSave.record.id, 'delete-history');
    await clickCardAction(first.cdp, jsSave.record.id, 'confirm-delete-history');
    view = await waitFor(async () => { const x = await ui(first.cdp); return x.total === 3 && x.cards.length === 3 && x.view.pendingDeleteId === '' ? x : null; }, 5000, 'confirmed delete reflected in UI');
    assert(!view.cards.some((card) => card.id === jsSave.record.id) && /已删除/.test(view.status), 'deleted card should disappear with a clear confirmation');
    listed = await apiList(first.cdp);
    assert(listed.histories.length === 3 && !listed.histories.some((record) => record.id === jsSave.record.id), 'deleted record should be removed from main-process library');
    assert(!JSON.parse(fs.readFileSync(path.join(userData, 'library.json'), 'utf8')).histories.some((record) => record.id === jsSave.record.id), 'deleted record should be removed from disk file');
    console.log('[ok] two-step delete requires confirmation; cancel keeps it; confirm removes it from UI and disk');

    // Loading a saved record still restores its exact snapshot, including module target, without saving a duplicate.
    await clickCardAction(first.cdp, moduleSave.record.id, 'load-history');
    const loadedState = await waitFor(async () => first.cdp.evaluate(`(() => { const state = window.__codelens.state; return state.code === ${JSON.stringify(CODE)} && state.explain.content === ${JSON.stringify(moduleContent)} ? { code: state.code, input: document.getElementById('codeInput').value, lang: state.lang, level: state.level, target: state.explain.target, content: state.explain.content, ai: state.explain.ai, activeTab: state.activeTab } : null; })()`), 5000, 'load module-target record');
    assert(loadedState.input === CODE && loadedState.lang === 'python' && loadedState.level === 'newbie' && loadedState.target === moduleInfo.id && loadedState.ai === false && loadedState.activeTab === 'explain', 'loading should restore target and snapshot exactly: ' + JSON.stringify(loadedState));
    assert((await apiList(first.cdp)).histories.length === 3, 'loading a saved record must not create a duplicate');

    // Real restart: records, pin and deletion persist; quarantine warning is not permanently latched.
    await closeState(first); first = null;
    second = await launch(userData);
    listed = await apiList(second.cdp);
    assert(listed.ok && listed.histories.length === 3 && !(listed.warnings || []).length, 'restart should keep three records and no active corruption warning');
    assert(!listed.histories.some((record) => record.id === jsSave.record.id) && listed.histories[0].id === expertSave.record.id && listed.histories[0].pinned === true, 'restart should preserve deleted-absent state and pinned first');
    await click(second.cdp, 'libraryTab');
    view = await waitFor(async () => { const x = await ui(second.cdp); return x.total === 3 && x.cards.length === 3 && x.cards[0].id === expertSave.record.id && x.cards[0].badge ? x : null; }, 5000, 'restart UI history');
    assert(JSON.parse(fs.readFileSync(path.join(userData, 'library.quarantine.json'), 'utf8')).items.length === 4, 'quarantine copy should remain available after restart');
    console.log('[ok] real restart keeps three records, the pinned order and the deletion; quarantine warning does not repeat');

    // Whole-file corruption during runtime: moved intact to a timestamped file; new saves still work.
    const badUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d14-corrupt-'));
    tempDirs.push(badUserData);
    third = await launch(badUserData);
    const rawDamage = '{ D14_TRUNCATED_RAW_FILE_MARKER';
    fs.writeFileSync(path.join(badUserData, 'library.json'), rawDamage, 'utf8');
    await refreshUi(third.cdp);
    view = await waitFor(async () => { const x = await ui(third.cdp); return x.total === 0 && /损坏/.test(x.status) && /隔离/.test(x.status) && x.emptyHidden === false && x.tone === 'warn' ? x : null; }, 5000, 'whole-file corruption warning');
    listed = await apiList(third.cdp);
    assert(listed.ok && listed.histories.length === 0 && !(listed.warnings || []).length, 'after the UI receives the one-shot warning, subsequent reads should see a clean empty library');
    const corruptFiles = fs.readdirSync(badUserData).filter((name) => name.startsWith('library.corrupt-'));
    assert(corruptFiles.length === 1 && corruptFiles[0].endsWith('.json'), 'invalid JSON root should be moved intact to one timestamped quarantine file');
    const moved = path.join(badUserData, corruptFiles[0]);
    assert(fs.existsSync(moved) && fs.readFileSync(moved, 'utf8') === rawDamage && !fs.existsSync(path.join(badUserData, 'library.json')), 'corrupt file should be preserved byte-for-byte under quarantine name and not overwritten');
    const recoverPayload = { code: "print('after corrupt file')", lang: 'python', level: 'reader', target: 'overall', explanation: { content: 'RECOVERY_MARKER 损坏后仍可保存新记录', ai: false } };
    const recovered = await apiSave(third.cdp, recoverPayload);
    assert(recovered.ok, 'saving after whole-file quarantine should succeed: ' + JSON.stringify(recovered));
    listed = await apiList(third.cdp);
    assert(listed.histories.length === 1 && listed.histories[0].explanation.content.includes('RECOVERY_MARKER') && fs.existsSync(path.join(badUserData, 'library.json')), 'fresh library should be usable after corruption recovery');
    view = await refreshAndWait(third.cdp, (x) => x.total === 1 && x.cards.length === 1 && !/隔离/.test(x.status), 'recovered UI');
    console.log('[ok] invalid JSON is quarantined byte-for-byte; empty state warns clearly and later saves work');

    for (const state of [second, third]) {
      assert(state.errors.length === 0, 'page exceptions: ' + state.errors.join('\n'));
      assert(state.consoleErrors.length === 0, 'console errors: ' + state.consoleErrors.join('\n'));
    }
    console.log('[pass] Day 14 history management: update in place without growth; language/target/level variants distinct; search + three filters + zero match; pinned ordering and unpin; two-step delete persists across real restart; damaged records and invalid JSON quarantined intact with visible non-blocking warnings');
  } catch (error) {
    console.error('[FAIL] ' + error.stack);
    for (const state of [first, second, third]) if (state) {
      if (state.errors.length) console.error('page errors: ' + state.errors.join('\n'));
      if (state.consoleErrors.length) console.error('console errors: ' + state.consoleErrors.join('\n'));
    }
    process.exitCode = 1;
  } finally {
    await closeState(first);
    await closeState(second);
    await closeState(third);
    for (const dir of tempDirs) {
      for (let attempt = 0; attempt < 8; attempt++) {
        try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch (_) { await sleep(200); }
      }
    }
  }
})();
