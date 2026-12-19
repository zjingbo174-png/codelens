/* Day 23 acceptance: multi-line selection edits keep line numbers out of the clipboard and touch only selected lines. */
'use strict';
const h = require('./test-harness-v2.js');
const { fs, path, os, sleep, assert, closeState } = h;
const { spawnSync } = require('node:child_process');

const CODE = [
  'def total(nums):',
  '    s = 0',
  '    for n in nums:',
  '        s += n',
  '    return s',
  '',
  'print(total([1, 2, 3]))',
  '',
].join('\n');
const LINES = CODE.split('\n');
const lineStart = (n) => LINES.slice(0, n - 1).reduce((sum, line) => sum + line.length + 1, 0);
const lineEnd = (n) => lineStart(n) + LINES[n - 1].length;

async function key(cdp, keyName, code, vk, modifiers) {
  const p = { key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: modifiers || 0 };
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...p });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...p });
}

async function shiftDown(cdp) { await key(cdp, 'ArrowDown', 'ArrowDown', 40, 8); }

async function selection(cdp) {
  return await cdp.evaluate(`({s:codeInput.selectionStart,e:codeInput.selectionEnd,text:codeInput.value.slice(codeInput.selectionStart,codeInput.selectionEnd),value:codeInput.value,info:selectionInfo.textContent,copyDisabled:btnCopySelection.disabled,focus:document.activeElement && document.activeElement.id})`);
}

(async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-d23-user-'));
  let app = null;
  try {
    app = await h.launch(userData);
    const cdp = app.cdp;
    await cdp.evaluate(`window.CodeLensHost.loadProjectFile(${JSON.stringify({ code: CODE, lang: 'python' })})`);
    await cdp.evaluate(`document.getElementById('btnEdit').click()`);
    await h.waitFor(async () => await cdp.evaluate(`!editorView.hidden && codeInput.value.length === ${CODE.length}`), 4000, 'editable source');
    await sleep(120);
    assert(await cdp.evaluate(`!!document.getElementById('editorOps') && !!btnCopySelection && btnCopySelection.disabled`), 'selection toolbar should start with copy disabled for a collapsed caret');

    // Keyboard: place caret at line 3 column 0, then extend with real Shift+Down twice to line 5 column 0.
    await cdp.evaluate(`(() => { codeInput.focus(); codeInput.setSelectionRange(${lineStart(3)}, ${lineStart(3)}); codeInput.dispatchEvent(new Event('select')); })()`);
    await sleep(80);
    await shiftDown(cdp);
    await shiftDown(cdp);
    let sel = await selection(cdp);
    const keyboardRange = { start: lineStart(3), end: lineStart(5) };
    assert(sel.s === keyboardRange.start && sel.e === keyboardRange.end, 'Shift+Down twice should select exactly lines 3-4 including their newlines: ' + JSON.stringify({ s: sel.s, e: sel.e, expected: keyboardRange }));
    assert(sel.info === `已选 2 行 · ${keyboardRange.end - keyboardRange.start} 个字符（不含行号）` && !sel.copyDisabled, 'selection info should report two logical lines and enable copy: ' + sel.info);

    // Mouse drag over the very same two logical lines should produce the identical native selection range.
    const geom = await cdp.evaluate(`(() => {
      const r = codeInput.getBoundingClientRect(); const cs = getComputedStyle(codeInput);
      const canvas = document.createElement('canvas'); const ctx = canvas.getContext('2d'); ctx.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
      return { left:r.left, top:r.top, padL:parseFloat(cs.paddingLeft), padT:parseFloat(cs.paddingTop), lh:parseFloat(cs.lineHeight), cw:ctx.measureText('M').width };
    })()`);
    const x = geom.left + geom.padL + 2;
    const y3 = geom.top + geom.padT + geom.lh * 2 + geom.lh / 2;
    const y5 = geom.top + geom.padT + geom.lh * 4 + geom.lh / 2;
    // Collapse selection first so the drag starts cleanly.
    await cdp.evaluate(`codeInput.focus(); codeInput.setSelectionRange(${lineStart(3)}, ${lineStart(3)});`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: y3, button: 'none', buttons: 0 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y: y3, button: 'left', buttons: 1, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: y5, button: 'left', buttons: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y: y5, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(120);
    const mouseSel = await selection(cdp);
    assert(mouseSel.s === sel.s && mouseSel.e === sel.e && mouseSel.text === sel.text, `mouse drag and Shift+Down should select the same range (mouse ${mouseSel.s}-${mouseSel.e}, keyboard ${sel.s}-${sel.e})`);
    assert(mouseSel.value === CODE, 'selection itself must not edit code');

    // Copy the selected text (no line numbers) through the explicit button, then read the real OS clipboard losslessly.
    await cdp.evaluate(`btnCopySelection.click()`);
    await h.waitFor(async () => await cdp.evaluate(`document.querySelector('.toast') && document.querySelector('.toast').textContent.includes('不含行号')`), 3000, 'copy confirmation');
    const probe = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((Get-Clipboard -Raw)))'], { encoding: 'ascii', windowsHide: true });
    assert(probe.status === 0 && /^[A-Za-z0-9+/=]+$/.test(probe.stdout.trim()), 'should be able to read the real Windows clipboard for verification');
    const clipText = Buffer.from(probe.stdout.trim(), 'base64').toString('utf8');
    await cdp.evaluate(`codeInput.focus(); codeInput.setSelectionRange(${sel.s}, ${sel.e});`);
    assert(clipText === sel.text && clipText === CODE.slice(lineStart(3), lineStart(5)), 'copied text must equal the selected source with newlines and no line numbers: ' + JSON.stringify(clipText));
    assert(!/^\s*\d+\s/m.test(clipText), 'clipboard must not contain gutter numbers');

    // Indent button: only lines 3 and 4 gain four spaces; selection still covers the same logical lines.
    await cdp.evaluate(`btnIndentSelection.click()`);
    await h.waitFor(async () => await cdp.evaluate(`codeInput.value !== ${JSON.stringify(CODE)}`), 3000, 'indent applied');
    const afterIndentValue = await cdp.evaluate(`codeInput.value`);
    const expectedIndent = LINES.map((line, i) => (i === 2 || i === 3) ? '    ' + line : line).join('\n');
    assert(afterIndentValue === expectedIndent, 'indent must prepend four spaces to exactly lines 3-4 and leave all other lines untouched');
    sel = await selection(cdp);
    assert(sel.s === lineStart(3) + 4 && sel.e === lineStart(5) + 8 && sel.text.includes('    for n in nums:') && sel.text.includes('        s += n'), 'selection should stay aligned after indentation: ' + JSON.stringify({ s: sel.s, e: sel.e }));
    assert(await cdp.evaluate(`window.__codelens.state.code === codeInput.value`), 'state source should update with indentation');

    // Shift+Tab: real key event outdents both selected lines, restoring original text.
    await cdp.evaluate(`codeInput.focus(); codeInput.setSelectionRange(${sel.s}, ${sel.e});`);
    await key(cdp, 'Tab', 'Tab', 9, 8);
    await h.waitFor(async () => await cdp.evaluate(`codeInput.value === ${JSON.stringify(CODE)}`), 3000, 'Shift+Tab outdent applied');
    sel = await selection(cdp);
    assert(sel.s === lineStart(3) && sel.e === lineStart(5), 'outdent should preserve a two-line selection over the original range: ' + JSON.stringify({ s: sel.s, e: sel.e }));

    // Explicit outdent removes only four leading spaces from the two selected lines.
    await cdp.evaluate(`btnOutdentSelection.click()`);
    await h.waitFor(async () => await cdp.evaluate(`codeInput.value !== ${JSON.stringify(CODE)}`), 3000, 'button outdent applied');
    const afterOutdent = LINES.map((line, i) => (i === 2 || i === 3) ? line.replace(/^ {4}/, '') : line).join('\n');
    assert(await cdp.evaluate(`codeInput.value`) === afterOutdent, 'outdent must remove at most one indent unit from selected lines only');
    assert(afterOutdent.split('\n')[0] === LINES[0] && afterOutdent.split('\n')[1] === LINES[1] && afterOutdent.split('\n')[4] === LINES[4], 'unrelated lines keep their exact indentation');

    // Ctrl+] is the keyboard counterpart for indenting the same two lines back one level.
    // Offsets changed by the previous outdent, so derive columns from the current value.
    await cdp.evaluate(`(() => { codeInput.focus(); const starts=[]; let at=0; for (const line of codeInput.value.split('\\n')) { starts.push(at); at += line.length + 1; } codeInput.setSelectionRange(starts[2], starts[4]); codeInput.dispatchEvent(new Event('select')); })()`);
    await key(cdp, ']', 'BracketRight', 221, 2);
    await h.waitFor(async () => await cdp.evaluate(`codeInput.value === ${JSON.stringify(CODE)}`), 3000, 'Ctrl+] re-indents the same two lines');
    assert(await cdp.evaluate(`codeInput.value`) === CODE, 'Ctrl+] should indent selected lines back to the original source');

    // A single ordinary click in analyzed read-only view still locates that source line.
    await cdp.evaluate(`window.CodeLensHost.loadProjectFile(${JSON.stringify({ code: CODE, lang: 'python' })})`);
    await cdp.evaluate(`btnAnalyze.click()`);
    await h.waitFor(async () => await cdp.evaluate(`!!window.__codelens.state.analysis && !window.__codelens.state.busy && window.__codelens.state.srcMode === 'view'`), 12000, 'analysis for single click');
    const rect4 = await cdp.evaluate(`(() => { const r = document.querySelector('#codeLines .code-line[data-line="4"]').getBoundingClientRect(); return {x:r.left+120,y:r.top+r.height/2}; })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect4.x, y: rect4.y, button: 'left', buttons: 1, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect4.x, y: rect4.y, button: 'left', buttons: 0, clickCount: 1 });
    await h.waitFor(async () => await cdp.evaluate(`window.__codelens.state.activeLine === 4 && !!document.querySelector('#codeLines .code-line[data-line="4"].line-active')`), 3000, 'ordinary click locates line 4');
    assert(app.consoleErrors.length === 0 && app.errors.length === 0, 'renderer should have no console/runtime errors');

    if (process.env.CODELENS_D23_SCREENSHOT) {
      await cdp.evaluate(`btnEdit.click()`);
      await h.waitFor(async () => await cdp.evaluate(`!editorView.hidden && codeInput.value === ${JSON.stringify(CODE)}`), 3000, 'edit fixture for screenshot');
      await cdp.evaluate(`(() => { codeInput.focus(); codeInput.setSelectionRange(${lineStart(3)}, ${lineStart(5)}); codeInput.dispatchEvent(new Event('select')); })()`);
      await sleep(350);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.resolve(h.root, process.env.CODELENS_D23_SCREENSHOT), Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + path.resolve(h.root, process.env.CODELENS_D23_SCREENSHOT));
    }

    console.log('[pass] Day 23 multi-line selection: real Shift+Down and mouse drag select the identical range; clipboard equals raw selected source with newlines and no gutter; indent/outdent via buttons, Shift+Tab and Ctrl+] touch only selected lines and preserve selection; ordinary source click still locates explanation');
  } catch (err) {
    console.error('[FAIL]', err.stack || err.message);
    process.exitCode = 1;
  } finally {
    await closeState(app);
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
})();
