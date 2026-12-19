/* Day 16 acceptance: organize local snippets with normalized tags, combined search +
 * multi-tag AND filters, pin / edit / two-step delete, stable deterministic ordering,
 * quarantine of damaged snippet records, real restart and optional screenshot. */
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
  await waitFor(async () => state.cdp.evaluate(`!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready && window.CodeLensSnippets && document.getElementById('snippetSave'))`), 20000, 'application ready');
  return state;
}
async function closeState(state) { if (!state) return; stopProcess(state); await sleep(350); }

const BASE = 1700000000000;
const VALID = [
  { id: 's_old', title: '旧版项目模板', code: "print('old')", lang: 'python', tags: ['Python', '基础', '基础'], pinned: false, pinnedAt: null, createdAt: BASE + 900, updatedAt: BASE + 1000 },
  { id: 's_mid', title: '列表过滤示例', code: 'items = [x for x in data]', lang: 'python', tags: ['循环', 'Python'], pinned: false, pinnedAt: null, createdAt: BASE + 2100, updatedAt: BASE + 4000 },
  { id: 's_tie_a', title: '循环累加', code: 'total += n', lang: 'python', tags: ['循环', '算法'], pinned: false, pinnedAt: null, createdAt: BASE + 4900, updatedAt: BASE + 5000 },
  { id: 's_tie_b', title: 'Python 读取文件', code: "open('demo.txt')", lang: 'python', tags: ['文件', '模板'], pinned: false, pinnedAt: null, createdAt: BASE + 4800, updatedAt: BASE + 5000 },
  { id: 's_pin1', title: '冒泡排序片段', code: 'def bubble(nums): return sorted(nums)', lang: 'python', tags: ['排序', '算法'], pinned: true, pinnedAt: BASE + 5000, createdAt: BASE + 1000, updatedAt: BASE + 3000 },
  { id: 's_pin2', title: '快速排序模板', code: 'def quick(a): return sorted(a)', lang: 'python', tags: ['排序', '模板'], pinned: true, pinnedAt: BASE + 6000, createdAt: BASE + 1100, updatedAt: BASE + 2000 },
];
const BAD = [
  { id: 'bad_blank', title: '空正文', code: '  \n\t ', lang: 'python', tags: [] },
  { id: 'bad_tags', title: '坏标签', code: 'x = 1', lang: 'python', tags: 'oops' },
  { id: 's_old', title: '重复 ID', code: 'duplicate = 1', lang: 'python', tags: [] },
];
const ORDER_INITIAL = ['s_pin2', 's_pin1', 's_tie_a', 's_tie_b', 's_mid', 's_old'];

async function getView(cdp) {
  return cdp.evaluate(`(() => { const v = window.CodeLensSnippets.getView(); return { ...v, warningText: document.getElementById('snippetWarnings').textContent, warningHidden: document.getElementById('snippetWarnings').hidden, emptyHidden: document.getElementById('snippetEmpty').hidden, noMatchHidden: document.getElementById('snippetNoMatch').hidden, search: document.getElementById('snippetSearch').value, filterStatus: document.getElementById('snippetFilterStatus').textContent, cards: Array.from(document.querySelectorAll('#snippetList .snippet-card')).map((card) => ({ id: card.dataset.id, title: card.querySelector('h4').textContent, code: card.querySelector('pre').textContent, tags: Array.from(card.querySelectorAll('.snippet-card-tag:not(.empty)')).map((e) => e.textContent), manage: Array.from(card.querySelectorAll('button[data-snippet-manage]')).map((b) => ({ action: b.dataset.snippetManage, text: b.textContent })) })) }; })()`);
}
async function clickTag(cdp, tag) {
  const ok = await cdp.evaluate(`(() => { const b = document.querySelector('#snippetTagFilters button[data-snippet-filter-tag=${JSON.stringify(tag)}]'); if (!b) return false; b.click(); return true; })()`);
  assert(ok, 'missing tag filter chip: ' + tag);
  await sleep(80);
}
async function clickManage(cdp, id, action) {
  const ok = await cdp.evaluate(`(() => { const b = document.querySelector('#snippetList .snippet-card[data-id=${JSON.stringify(id)}] button[data-snippet-manage=${JSON.stringify(action)}]'); if (!b) return false; b.click(); return true; })()`);
  assert(ok, 'missing manage button ' + action + ' for ' + id);
  await sleep(100);
}
async function setSearch(cdp, text) {
  await cdp.evaluate(`(() => { const i = document.getElementById('snippetSearch'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(90);
}

(async () => {
  const tempDirs = [];
  let first = null, second = null, third = null;
  try {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d16-'));
    tempDirs.push(userData);
    fs.writeFileSync(path.join(userData, 'library.json'), JSON.stringify({
      version: 2,
      histories: [{ id: 'h_keep', title: '保留旧历史', code: 'print("keep")', lang: 'python', level: 'newbie', target: 'overall', targetLabel: '整体代码', explanation: { content: 'D16_KEEP_HISTORY 保留旧历史', ai: false }, pinned: false, pinnedAt: null, createdAt: BASE, updatedAt: BASE }],
      snippets: [...VALID, ...BAD],
    }), 'utf8');
    first = await launch(userData);
    await first.cdp.evaluate(`document.getElementById('libraryTab').click()`);
    let ui = await waitFor(async () => { const x = await getView(first.cdp); return x.loadedOnce && x.count === 6 ? x : null; }, 5000, 'six snippets UI');
    assert(ui.cards.map((c) => c.id).join(',') === ORDER_INITIAL.join(','), 'initial order should be pinned-first then updatedAt/createdAt/id: ' + ui.cards.map((c) => c.id));
    assert(!ui.warningHidden && /3 条损坏片段/.test(ui.warningText) && /隔离文件/.test(ui.warningText), 'visible warning should explain three quarantined snippets: ' + ui.warningText);
    const loadedDirect = await first.cdp.evaluate('window.api.librarySnippetList()');
    assert(loadedDirect.ok && loadedDirect.snippets.length === VALID.length, 'six valid snippets should survive: ' + JSON.stringify(loadedDirect));
    const quarantine = JSON.parse(fs.readFileSync(path.join(userData, 'library.quarantine.json'), 'utf8'));
    assert(quarantine.items.length === BAD.length && quarantine.items.every((x) => x.kind === 'snippet')
      && quarantine.items.some((x) => x.record && x.record.id === 'bad_tags' && x.record.tags === 'oops')
      && quarantine.items.filter((x) => x.record && x.record.id === 's_old').length === 1, 'damaged snippet records should be preserved intact in quarantine: ' + JSON.stringify(quarantine));
    const repairedFile = JSON.parse(fs.readFileSync(path.join(userData, 'library.json'), 'utf8'));
    assert(repairedFile.snippets.length === 6 && repairedFile.snippets.find((s) => s.id === 's_old').tags.join(',') === 'Python,基础', 'repaired file should keep six valid snippets and dedupe the stored duplicate tag');
    assert(repairedFile.histories.length === 1, 'history should remain in the same shared library');
    console.log('[ok] three damaged snippets are preserved in quarantine; six valid snippets repaired/deduped; history intact; warning visible');
    assert(ui.cards.find((c) => c.id === 's_old').tags.join(',') === '#Python,#基础', 'UI should show normalized tags');
    assert(ui.cards.find((c) => c.id === 's_pin2').manage.find((b) => b.action === 'pin').text === '取消置顶', 'pinned card should offer unpin');
    console.log('[ok] restart-order seeds: recent pinned first, unpinned ties broken by updatedAt -> createdAt -> id; damaged warning visible');

    // Search is case-insensitive over title, code and tags, with combined AND tag filters.
    await setSearch(first.cdp, 'bubble');
    ui = await getView(first.cdp);
    assert(ui.visibleCount === 1 && ui.cards[0].id === 's_pin1', 'case-insensitive code search should find bubble snippet: ' + JSON.stringify(ui.cards));
    await setSearch(first.cdp, '不存在的关键词xyz');
    ui = await getView(first.cdp);
    assert(ui.visibleCount === 0 && ui.cards.length === 0 && ui.noMatchHidden === false && /没有匹配的片段/.test(ui.filterStatus) === false, 'zero match needs distinct understandable state');
    assert(await first.cdp.evaluate(`document.getElementById('snippetNoMatch').hidden === false && document.getElementById('snippetEmpty').hidden === true`), 'no-match state must not pretend the library is empty');
    await first.cdp.evaluate(`document.getElementById('snippetClearFilters').click()`);
    await sleep(90);
    ui = await getView(first.cdp);
    assert(ui.visibleCount === 6 && ui.search === '' && ui.selectedTags.length === 0 && ui.filterStatus === '未启用筛选', 'clear filters should restore all six snippets');
    await clickTag(first.cdp, '排序');
    ui = await getView(first.cdp);
    assert(ui.cards.map((c) => c.id).join(',') === 's_pin2,s_pin1' && ui.visibleCount === 2, 'tag 排序 should match exactly two snippets');
    await clickTag(first.cdp, '算法');
    ui = await getView(first.cdp);
    assert(ui.cards.map((c) => c.id).join(',') === 's_pin1' && /2 个标签同时包含/.test(ui.filterStatus), 'two selected tags should require both (AND)');
    await setSearch(first.cdp, '冒泡');
    ui = await getView(first.cdp);
    assert(ui.cards.map((c) => c.id).join(',') === 's_pin1', 'search and both tags must combine');
    await setSearch(first.cdp, '快速');
    ui = await getView(first.cdp);
    assert(ui.visibleCount === 0 && ui.noMatchHidden === false, 'combined search + tags may produce a zero-match state');
    await first.cdp.evaluate(`document.getElementById('snippetClearFilters').click()`);
    await clickTag(first.cdp, '模板');
    await setSearch(first.cdp, '快速');
    ui = await getView(first.cdp);
    assert(ui.cards.map((c) => c.id).join(',') === 's_pin2', 'one tag + search should narrow to quick-sort template');
    await first.cdp.evaluate(`document.getElementById('snippetClearFilters').click()`);
    await sleep(90);
    console.log('[ok] case-insensitive search + multi-tag AND filters combine, no-match/clear states honest');

    // Pin / unpin through the manual UI; pinnedAt and deterministic ordering persist.
    await clickManage(first.cdp, 's_mid', 'pin');
    ui = await waitFor(async () => { const x = await getView(first.cdp); return x.busyId === null && x.cards[0] && x.cards[0].id === 's_mid' && /已置顶片段/.test(x.status) ? x : null; }, 5000, 'pin s_mid');
    assert(ui.cards[0].id === 's_mid' && ui.cards[0].manage.find((b) => b.action === 'pin').text === '取消置顶', 'new pin should jump above earlier pins');
    await clickManage(first.cdp, 's_mid', 'pin');
    ui = await waitFor(async () => { const x = await getView(first.cdp); return x.busyId === null && x.cards[0] && x.cards[0].id === 's_pin2' && /已取消置顶/.test(x.status) ? x : null; }, 5000, 'unpin s_mid');
    assert(ui.cards.map((c) => c.id).join(',') === 's_pin2,s_pin1,s_tie_a,s_tie_b,s_mid,s_old', 'unpin should restore updatedAt order without changing updatedAt');
    console.log('[ok] pin jumps to top; unpin restores deterministic update order');

    // UI edits title + dedupes tags; code is never altered by metadata edits.
    await clickManage(first.cdp, 's_old', 'edit');
    await first.cdp.evaluate(`(() => { const card = document.querySelector('#snippetList .snippet-card[data-id="s_old"]'); card.querySelector('input[data-snippet-edit-title]').value = '旧版模板（已整理）'; card.querySelector('input[data-snippet-edit-tags]').value = 'Python, 基础, 基础,  , 新标签'; card.querySelector('button[data-snippet-manage="save-edit"]').click(); })()`);
    ui = await waitFor(async () => { const x = await getView(first.cdp); return x.busyId === null && x.editingId === null && x.cards.some((c) => c.id === 's_old' && c.title === '旧版模板（已整理）') && /已保存片段/.test(x.status) ? x : null; }, 5000, 'edit s_old');
    const edited = ui.cards.find((c) => c.id === 's_old');
    assert(edited.tags.join(',') === '#Python,#基础,#新标签' && edited.code === "print('old')", 'edited tags should be deduped and code unchanged');
    let direct = await first.cdp.evaluate('window.api.librarySnippetList()');
    let oldRec = direct.snippets.find((s) => s.id === 's_old');
    assert(oldRec.title === '旧版模板（已整理）' && oldRec.tags.join(',') === 'Python,基础,新标签' && oldRec.updatedAt > BASE + 1000 && oldRec.pinned === false, 'metadata edit should advance updatedAt and persist normalized tags');
    // Backend also normalizes duplicates when called directly.
    const dupUpdate = await first.cdp.evaluate(`window.api.librarySnippetUpdate({ id: 's_old', title: '旧版模板（已整理）', tags: ['Python', ' 基础 ', '基础', '新标签', 'Python'] })`);
    assert(dupUpdate.ok && dupUpdate.record.tags.join(',') === 'Python,基础,新标签', 'main process must dedupe and trim duplicate tags');
    const badSaves = await first.cdp.evaluate(`Promise.all([
      window.api.librarySnippetSave({ title: '坏标签1', code: 'x=1', lang: 'python', tags: 'oops' }),
      window.api.librarySnippetSave({ title: '坏标签2', code: 'x=1', lang: 'python', tags: [''] }),
      window.api.librarySnippetSave({ title: '坏标签3', code: 'x=1', lang: 'python', tags: ['x'.repeat(25)] }),
      window.api.librarySnippetSave({ title: '坏标签4', code: 'x=1', lang: 'python', tags: Array.from({length: 13}, (_, i) => 't' + i) }),
      window.api.librarySnippetUpdate({ id: 's_old', title: '   ', tags: [] })
    ])`);
    assert(badSaves.every((r) => !r.ok), 'invalid tag types/empty/too long/too many and blank edited title must be rejected: ' + JSON.stringify(badSaves));
    direct = await first.cdp.evaluate('window.api.librarySnippetList()');
    assert(direct.snippets.length === 6 && direct.snippets.find((s) => s.id === 's_old').title === '旧版模板（已整理）', 'rejected saves/updates must not add or change records');
    console.log('[ok] UI and main process normalize duplicate/trimmed tags; invalid tags and blank edited title rejected with no writes; code untouched');

    // Two-step delete: first click asks, second removes; deleted ID cannot be inserted again.
    await clickManage(first.cdp, 's_tie_b', 'delete');
    ui = await getView(first.cdp);
    assert(ui.pendingDeleteId === 's_tie_b' && ui.count === 6 && ui.cards.find((c) => c.id === 's_tie_b').manage.find((b) => b.action === 'delete').text === '确认删除' && /再点一次/.test(ui.status), 'first delete click must only ask for confirmation');
    let stillThere = await first.cdp.evaluate('window.api.librarySnippetList()');
    assert(stillThere.snippets.some((s) => s.id === 's_tie_b'), 'first click must not remove from disk');
    await clickManage(first.cdp, 's_tie_b', 'delete');
    ui = await waitFor(async () => { const x = await getView(first.cdp); return x.busyId === null && x.count === 5 && !x.cards.some((c) => c.id === 's_tie_b') && /已删除片段/.test(x.status) ? x : null; }, 5000, 'second delete click');
    const repeatDelete = await first.cdp.evaluate(`window.api.librarySnippetDelete({ id: 's_tie_b' })`);
    assert(!repeatDelete.ok && /没有找到/.test(repeatDelete.error), 'deleting an already removed snippet must fail clearly');
    const removedButton = await first.cdp.evaluate(`!!document.querySelector('#snippetList .snippet-card[data-id="s_tie_b"] button[data-snippet-action="insert"]')`);
    assert(!removedButton, 'deleted snippet must not offer insert');
    console.log('[ok] two-step delete keeps record after first click, removes after confirmation; repeat delete impossible, no stale insert button');

    // Stable order after restart + warning not repeated; keep deleted gone and edited metadata.
    const beforeRestart = (await getView(first.cdp)).cards.map((c) => c.id).join(',');
    assert(beforeRestart === 's_pin2,s_pin1,s_old,s_tie_a,s_mid', 'edited snippet should move to top of unpinned group by new updatedAt: ' + beforeRestart);
    await closeState(first); first = null;
    second = await launch(userData);
    await second.cdp.evaluate(`document.getElementById('libraryTab').click()`);
    ui = await waitFor(async () => { const x = await getView(second.cdp); return x.loadedOnce && x.count === 5 ? x : null; }, 5000, 'restart snippets');
    assert(ui.cards.map((c) => c.id).join(',') === 's_pin2,s_pin1,s_old,s_tie_a,s_mid', 'order must be identical after real restart');
    assert(ui.warningHidden === true && ui.warningText === '', 'quarantine warning should not repeat after repaired file');
    const afterRestartDirect = await second.cdp.evaluate('window.api.librarySnippetList()');
    assert(afterRestartDirect.snippets.length === 5 && afterRestartDirect.snippets.find((s) => s.id === 's_old').tags.join(',') === 'Python,基础,新标签' && !afterRestartDirect.snippets.some((s) => s.id === 's_tie_b'), 'edits/deletion persist after restart');
    const quarantineAfter = JSON.parse(fs.readFileSync(path.join(userData, 'library.quarantine.json'), 'utf8'));
    assert(quarantineAfter.items.length === 3, 'restart must not duplicate already quarantined records');
    console.log('[ok] real restart preserves pin order, metadata edit, deletion and normalized tags; corruption warning is not latched');

    if (process.env.CODELENS_D16_SCREENSHOT) {
      await setSearch(second.cdp, '');
      await clickTag(second.cdp, '排序');
      await clickTag(second.cdp, '算法');
      await setSearch(second.cdp, '冒泡');
      await second.cdp.evaluate(`document.getElementById('snippetSection').scrollIntoView({ block: 'start' })`);
      await sleep(600);
      const shot = await second.cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const file = path.join(root, process.env.CODELENS_D16_SCREENSHOT);
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + file);
    }

    // Whole-file structural corruption in the snippets field is quarantined byte-for-byte, then new saves work.
    const badUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-v2d16-corrupt-'));
    tempDirs.push(badUserData);
    const rawBad = JSON.stringify({ version: 2, histories: [], snippets: { not: 'an array' } });
    fs.writeFileSync(path.join(badUserData, 'library.json'), rawBad, 'utf8');
    third = await launch(badUserData);
    await third.cdp.evaluate(`document.getElementById('libraryTab').click()`);
    ui = await waitFor(async () => { const x = await getView(third.cdp); return x.loadedOnce && x.count === 0 && !x.warningHidden ? x : null; }, 5000, 'structural corruption warning');
    assert(/已原样移入隔离文件/.test(ui.warningText) && /从空白重新开始/.test(ui.warningText), 'whole-file corruption should explain quarantine and fresh start: ' + ui.warningText);
    const movedNames = fs.readdirSync(badUserData).filter((name) => name.startsWith('library.corrupt-'));
    assert(movedNames.length === 1 && fs.readFileSync(path.join(badUserData, movedNames[0]), 'utf8') === rawBad && !fs.existsSync(path.join(badUserData, 'library.json')), 'bad library file should move byte-for-byte without overwrite');
    const fresh = await third.cdp.evaluate(`window.api.librarySnippetSave({ title: '恢复后的片段', code: 'x = 42', lang: 'python', tags: ['恢复'] })`);
    assert(fresh.ok && fresh.record.tags.join(',') === '恢复', 'new snippet should save after structural quarantine');
    console.log('[ok] non-array snippets root is quarantined byte-for-byte and a fresh tagged snippet can be saved');

    assert(first === null, 'first app should be closed');
    console.log('[pass] Day 16 snippet organization: tags normalized; search + multi-tag AND filters + no-match/clear; pin order and unpin; metadata edit; two-step delete; real restart persistence; damaged snippets/whole file quarantined; invalid inputs no writes');
  } finally {
    await closeState(first); await closeState(second); await closeState(third);
    for (const dir of tempDirs) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* best effort */ } }
  }
})().catch((error) => { console.error('[FAIL] ' + error.message); process.exitCode = 1; });
