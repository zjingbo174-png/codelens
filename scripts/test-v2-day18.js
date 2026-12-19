/* Day 18 acceptance: project limits, unsafe/invalid archives and clean close. */
'use strict';
const h = require('./test-harness-v2.js');
const { fs, path, os, zlib, root, sleep, assert, launch, closeState, makeZip } = h;

async function importProject(cdp, payload) { return cdp.evaluate(`window.api.projectImport(${JSON.stringify(payload)})`); }
function makeZipBuffer(entries) { return makeZip(entries); }
function mutateCentralField(buf, fieldOffset, value) {
  const copy = Buffer.from(buf); const cd = copy.readUInt32LE(copy.length - 6);
  copy.writeUInt32LE(value, cd + fieldOffset); return copy;
}

(async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-d18-user-'));
  const fx = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-d18-fx-'));
  let app = null;
  try {
    app = await h.launch(userData);
    const cdp = app.cdp;
    const tmp = (name, value) => { const file = path.join(fx, name); fs.writeFileSync(file, value); return file; };
    const solo = 'print("D18 SOLO")\n';
    await cdp.evaluate(`window.CodeLensHost.loadProjectFile({code:${JSON.stringify(solo)},lang:'python'})`);

    // Real UI close with a dirty draft and skipped entries must explain exactly what is discarded.
    const normal = path.join(fx, 'normal'); fs.mkdirSync(path.join(normal, '.git'), { recursive: true }); fs.mkdirSync(path.join(normal, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(normal, 'main.py'), 'x = 1\n'); fs.writeFileSync(path.join(normal, 'notes.md'), '# no');
    fs.writeFileSync(path.join(normal, 'blob.py'), Buffer.from([1, 0, 2])); fs.writeFileSync(path.join(normal, '.git', 'hidden.py'), 'x=0\n'); fs.writeFileSync(path.join(normal, 'node_modules', 'dep.js'), 'let x;\n');
    await cdp.evaluate(`window.CodeLensProject.importDirect('folder',${JSON.stringify(normal)})`);
    await h.waitFor(async () => (await cdp.evaluate(`window.CodeLensProject.getView().open`)), 5000, 'normal folder import');
    assert(await cdp.evaluate(`window.CodeLensProject.getView().skipped.some(s => /git\\/|构建或依赖目录/.test(s.reason)) || window.CodeLensProject.getView().skipped.some(s => s.name === '.git/')`), 'ignored directories should be explained');
    const escapeZip = path.join(fx, 'escape.zip');
    fs.writeFileSync(escapeZip, makeZip([{ name: '../escape.py', data: 'print("must not load")\n' }]));
    const beforeAttack = await cdp.evaluate(`window.CodeLensProject.getView()`);
    await cdp.evaluate(`window.CodeLensProject.importDirect('zip',${JSON.stringify(escapeZip)})`);
    await h.waitFor(async () => /越出项目根目录/.test(await cdp.evaluate(`document.getElementById('projectStatus').textContent`)), 5000, 'unsafe ZIP visible error');
    const afterAttack = await cdp.evaluate(`window.CodeLensProject.getView()`);
    assert(afterAttack.open && afterAttack.id === beforeAttack.id && afterAttack.files.length === beforeAttack.files.length, 'unsafe ZIP through the UI must preserve the already-open project');
    if (process.env.CODELENS_D18_SCREENSHOT) {
      await cdp.evaluate(`document.getElementById('projectTab').click()`);
      await sleep(300);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(path.join(root, process.env.CODELENS_D18_SCREENSHOT), Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + path.join(root, process.env.CODELENS_D18_SCREENSHOT));
    }
    await cdp.evaluate(`(() => { const input = document.getElementById('codeInput'); input.value = 'x = 2\\n'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(180);
    assert(await cdp.evaluate(`window.CodeLensProject.getView().files[0].dirty === true`), 'draft should be marked dirty before closing');
    await cdp.evaluate(`document.getElementById('projectClose').click()`);
    const closed = await h.waitFor(async () => { const v = await cdp.evaluate(`({ view: window.CodeLensProject.getView(), doc: window.CodeLensHost.getEditorDocument(), status: document.getElementById('projectStatus').textContent, list: document.querySelectorAll('#projectFileList button').length, skipped: document.querySelectorAll('#projectSkipped *').length, hidden: document.getElementById('projectBody').hidden })`); return !v.view.open ? v : null; }, 5000, 'dirty project close');
    assert(closed.doc.code === solo && closed.doc.lang === 'python', 'closing modified project restores exact solo draft');
    assert(/丢弃 1 个文件/.test(closed.status) && /原磁盘文件未改动/.test(closed.status), 'close status must explicitly say dirty edits were discarded: ' + closed.status);
    assert(closed.list === 0 && closed.skipped === 0 && closed.hidden && closed.view.files.length === 0, 'closing must clear hidden DOM and in-memory files');
    assert(fs.readFileSync(path.join(normal, 'main.py'), 'utf8') === 'x = 1\n', 'closing must never write a draft back to disk');
    console.log('[ok] dirty close states discarded count, restores solo draft, clears all project DOM/memory and leaves disk untouched');

    // Failed import must not change an open project or the editor.
    await cdp.evaluate(`window.CodeLensProject.importDirect('folder',${JSON.stringify(normal)})`);
    await h.waitFor(async () => (await cdp.evaluate(`window.CodeLensProject.getView().open`)), 5000, 'reopen normal project');
    const beforeFail = await cdp.evaluate(`({ view: window.CodeLensProject.getView(), doc: window.CodeLensHost.getEditorDocument() })`);
    await cdp.evaluate(`window.CodeLensProject.importDirect('folder',${JSON.stringify(path.join(fx, 'does-not-exist'))})`);
    await h.waitFor(async () => /导入失败/.test(await cdp.evaluate(`document.getElementById('projectStatus').textContent`)), 5000, 'missing folder error status');
    const afterFail = await cdp.evaluate(`({ view: window.CodeLensProject.getView(), doc: window.CodeLensHost.getEditorDocument(), status: document.getElementById('projectStatus').textContent })`);
    assert(afterFail.view.open && afterFail.view.id === beforeFail.view.id && afterFail.doc.code === beforeFail.doc.code, 'failed import must preserve the current project and document');
    assert(/导入失败/.test(afterFail.status), 'failed import must show a visible error state');
    await cdp.evaluate(`window.CodeLensProject.close()`);
    assert((await cdp.evaluate(`window.CodeLensProject.getView().open`)) === false, 'clean close');
    console.log('[ok] failed import preserves the open project, current code and shows an explicit error');

    // Empty, unsupported, and size/quantity boundaries for folders/multi-file selection.
    const empty = path.join(fx, 'empty'); fs.mkdirSync(empty);
    let r = await importProject(cdp, { kind: 'folder', path: empty });
    assert(!r.ok && /没有可导入/.test(r.error), 'empty folder rejected: ' + JSON.stringify(r));
    const unsupported = path.join(fx, 'unsupported'); fs.mkdirSync(unsupported); fs.writeFileSync(path.join(unsupported, 'readme.md'), '# text');
    r = await importProject(cdp, { kind: 'folder', path: unsupported });
    assert(!r.ok && /没有可导入/.test(r.error), 'folder with no supported code rejected');
    const many = path.join(fx, 'many'); fs.mkdirSync(many);
    for (let i = 0; i < 200; i += 1) fs.writeFileSync(path.join(many, `f${String(i).padStart(3, '0')}.py`), 'pass\n');
    r = await importProject(cdp, { kind: 'folder', path: many });
    assert(r.ok && r.project.files.length === 200, 'exactly 200 code files accepted');
    fs.writeFileSync(path.join(many, 'extra.py'), 'pass\n');
    r = await importProject(cdp, { kind: 'folder', path: many });
    assert(!r.ok && /文件数超过/.test(r.error), '201st folder code file rejected: ' + JSON.stringify(r));
    r = await importProject(cdp, { kind: 'folder', path: many + '-missing' });
    assert(!r.ok, 'missing folder rejected');
    const paths201 = fs.readdirSync(many).map((name) => path.join(many, name));
    r = await importProject(cdp, { kind: 'files', paths: paths201 });
    assert(!r.ok && /文件数超过/.test(r.error), '201 multi-selected code files rejected');
    r = await importProject(cdp, { kind: 'files', paths: paths201.slice(0, 200) });
    assert(r.ok && r.project.files.length === 200, 'exactly 200 multi-selected files accepted');
    console.log('[ok] folder/multi-file: empty/unsupported honest errors; 200 accepted; 201 rejected for both sources');

    const exact = path.join(fx, 'exact'); fs.mkdirSync(exact);
    fs.writeFileSync(path.join(exact, 'exact.py'), '#' + 'x'.repeat(199999));
    fs.writeFileSync(path.join(exact, 'large.py'), '#' + 'x'.repeat(200000));
    fs.writeFileSync(path.join(exact, 'binary.py'), Buffer.from([0x61, 0, 0x62]));
    fs.writeFileSync(path.join(exact, 'ignore.md'), '# ignored');
    r = await importProject(cdp, { kind: 'folder', path: exact });
    assert(r.ok && r.project.files.length === 1 && r.project.files[0].size === 200000, 'single file at exact 200 KB accepted');
    assert(r.project.skipped.length === 3 && r.project.skipped.some((s) => s.name === 'large.py' && /单个文件超过/.test(s.reason)) && r.project.skipped.some((s) => s.name === 'binary.py' && /二进制/.test(s.reason)) && r.project.skipped.some((s) => s.name === 'ignore.md' && /不支持/.test(s.reason)), 'large/binary/unsupported reasons explicit');
    r = await importProject(cdp, { kind: 'files', paths: [path.join(exact, 'exact.py'), path.join(exact, 'large.py'), path.join(exact, 'ignore.md'), path.join(exact, 'binary.py')] });
    assert(r.ok && r.project.files.length === 1 && r.project.skipped.length === 3, 'multi-file applies the same skip rules');
    r = await importProject(cdp, { kind: 'files', paths: [path.join(exact, 'large.py')] });
    assert(!r.ok && /没有可导入/.test(r.error), 'only oversized file yields honest no-import state');
    const totalBad = path.join(fx, 'total-bad'); fs.mkdirSync(totalBad);
    for (let i = 0; i < 11; i += 1) fs.writeFileSync(path.join(totalBad, `part${i}.py`), '#' + 'y'.repeat(189999));
    r = await importProject(cdp, { kind: 'folder', path: totalBad });
    assert(!r.ok && /总内容超过/.test(r.error), 'total over 2 MB rejected: ' + JSON.stringify(r));
    r = await importProject(cdp, { kind: 'files', paths: fs.readdirSync(totalBad).map((name) => path.join(totalBad, name)) });
    assert(!r.ok && /总内容超过/.test(r.error), 'multi-file total over 2 MB rejected');
    console.log('[ok] exact 200 KB accepted; oversized skipped per file; >2 MB total rejected for folder and multi-file');

    // Archive boundaries, malformed input and path traversal.
    const zdir = path.join(fx, 'zips'); fs.mkdirSync(zdir);
    const writeZip = (name, buffer) => { const file = path.join(zdir, name); fs.writeFileSync(file, buffer); return file; };
    const goodEntry = { name: 'ok.py', data: 'print("zip ok")\n' };
    const importZip = (name, buffer) => importProject(cdp, { kind: 'zip', path: writeZip(name, buffer) });
    r = await importZip('empty-file.zip', Buffer.alloc(0));
    assert(!r.ok && /空的/.test(r.error), 'empty ZIP file rejected');
    r = await importZip('empty-archive.zip', makeZip([]));
    assert(!r.ok && /空的/.test(r.error), 'ZIP without entries rejected: ' + JSON.stringify(r));
    r = await importZip('damaged.zip', Buffer.from('PK\u0003\u0004 definitely not a complete zip'));
    assert(!r.ok && /损坏/.test(r.error), 'garbage archive rejected');
    const base = makeZipBuffer([goodEntry]);
    r = await importZip('bad-crc.zip', mutateCentralField(base, 16, base.readUInt32LE(base.readUInt32LE(base.length - 6) + 16) ^ 0x12345678));
    assert(!r.ok && /校验和/.test(r.error), 'CRC mismatch rejected: ' + JSON.stringify(r));
    r = await importZip('duplicate.zip', makeZipBuffer([goodEntry, { ...goodEntry, data: 'print("second")\n' }]));
    assert(!r.ok && /重复/.test(r.error), 'duplicate path rejected: ' + JSON.stringify(r));
    const large = 'z'.repeat(300000);
    const bomb = makeZipBuffer([{ name: 'bomb.py', data: large }]);
    bomb.writeUInt32LE(10, bomb.readUInt32LE(bomb.length - 6) + 24); // declared 10 bytes
    bomb.writeUInt32LE(10, 22); // first local header at offset 0, uncompressed size field
    r = await importZip('bomb.zip', bomb);
    assert(!r.ok && /压缩炸弹/.test(r.error), 'inflate output over limit rejected as suspected bomb: ' + JSON.stringify(r));
    const zip64 = makeZipBuffer([goodEntry]); zip64.writeUInt32LE(0xffffffff, zip64.readUInt32LE(zip64.length - 6) + 24);
    r = await importZip('zip64-entry.zip', zip64);
    assert(!r.ok && /ZIP64/.test(r.error), 'ZIP64 entry marker rejected');
    const zip64eocd = makeZipBuffer([goodEntry]); zip64eocd.writeUInt16LE(0xffff, zip64eocd.length - 22 + 10);
    r = await importZip('zip64-count.zip', zip64eocd);
    assert(!r.ok && /ZIP64/.test(r.error), 'ZIP64 count marker rejected');
    const traversalNames = ['../evil.py', '/abs.py', 'C:\\evil.py', 'a/../../evil.py', 'a\\b.py', './../evil.py'];
    for (let i = 0; i < traversalNames.length; i += 1) {
      r = await importZip(`traversal-${i}.zip`, makeZipBuffer([{ name: traversalNames[i], data: goodEntry.data }]));
      assert(!r.ok && /已拒绝导入：ZIP 含越出项目根目录或可疑路径/.test(r.error), 'unsafe path rejected: ' + traversalNames[i] + ' -> ' + JSON.stringify(r));
    }
    const tooManyEntries = Array.from({ length: 401 }, (_, i) => ({ name: `many/f${i}.py`, data: 'pass\n' }));
    r = await importZip('too-many-entries.zip', makeZipBuffer(tooManyEntries));
    assert(!r.ok && /条目数超过/.test(r.error), '401 ZIP entries rejected');
    const oversizedDeclared = makeZipBuffer([goodEntry, { name: 'big.py', data: 'q'.repeat(200001) }, { name: 'note.md', data: '# no' }]);
    r = await importZip('normal-skips.zip', oversizedDeclared);
    assert(r.ok && r.project.files.length === 1 && r.project.skipped.some((s) => s.name === 'big.py' && /单个文件超过/.test(s.reason)) && r.project.skipped.some((s) => s.name === 'note.md' && /不支持/.test(s.reason)), 'ZIP skips oversized and unsupported with reasons');
    const totalZip = makeZipBuffer(Array.from({ length: 11 }, (_, i) => ({ name: `parts/p${i}.py`, data: '#' + 'm'.repeat(189999) })));
    r = await importZip('total-too-big.zip', totalZip);
    assert(!r.ok && /总内容超过/.test(r.error), 'ZIP total over 2 MB rejected');
    r = await importZip('too-big-outer.zip', Buffer.alloc(20000001));
    assert(!r.ok && /超过 20 MB/.test(r.error), 'ZIP outer size over 20 MB rejected before parsing');
    console.log('[ok] ZIP: empty/damaged/CRC/duplicates/ZIP64/traversal/bomb/401 entries/>20 MB rejected; skips and total limit enforced');

    // Failed archives must not alter the existing solo document or leak a project to the next import.
    const finalDoc = await cdp.evaluate(`({ view: window.CodeLensProject.getView(), doc: window.CodeLensHost.getEditorDocument() })`);
    assert(!finalDoc.view.open && finalDoc.doc.code === solo, 'direct backend boundary failures do not create a UI project or change the editor');
    assert(app.errors.length === 0 && app.consoleErrors.length === 0, 'no renderer exceptions/console errors: ' + JSON.stringify({ errors: app.errors, console: app.consoleErrors }));
    console.log('[pass] Day 18 project boundaries: real dirty-close status and cleanup; honest errors; file/count/size limits; binary/unsupported skips; ZIP traversal, bombs, duplicate and corrupt archives rejected; no disk writes or AI');
  } finally {
    await closeState(app);
    for (const dir of [userData, fx]) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* best effort */ } }
  }
})().catch((error) => { console.error('[FAIL] ' + error.message); process.exit(1); });
