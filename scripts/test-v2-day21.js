/* Day 21 acceptance: editor find/wrap/font are presentation-only, keyboard-friendly, and persist across restart. */
'use strict';
const h = require('./test-harness-v2.js');
const { fs, path, os, sleep, assert, closeState } = h;

const CODE = [
  'function greet(name) {',
  '  const message = "Hello " + name + " — this is a deliberately long line used to verify that soft wrapping never changes the saved source code.";',
  '  return message + message;',
  '}',
  '// greet once',
  'console.log(greet("Ada"));',
  '',
].join('\n');

async function ctrlF(cdp) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'f', code: 'KeyF', modifiers: 2, windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 70 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'f', code: 'KeyF', modifiers: 2, windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 70 });
}

(async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-d21-user-'));
  let first = null, second = null;
  try {
    first = await h.launch(userData);
    const cdp = first.cdp;
    await h.waitFor(async () => await cdp.evaluate(`!!(window.__codelens && window.__codelens.state.ready)`), 15000, 'first app ready');
    await cdp.evaluate(`window.CodeLensHost.loadProjectFile(${JSON.stringify({ code: CODE, lang: 'javascript' })})`);
    await cdp.evaluate(`document.getElementById('btnEdit').click()`);
    await h.waitFor(async () => await cdp.evaluate(`!document.getElementById('editorView').hidden && document.getElementById('codeInput').value.length === ${CODE.length}`), 5000, 'editor source shown');
    await sleep(150);
    assert(await cdp.evaluate(`window.__codelens.state.code === ${JSON.stringify(CODE)}`), 'test code should be loaded unchanged');
    assert(await cdp.evaluate(`document.querySelectorAll('#editorTools .tool-btn').length >= 6 && document.getElementById('btnWrap').getAttribute('aria-pressed') === 'false'`), 'comfort toolbar should be present with wrap off');
    assert(await cdp.evaluate(`getComputedStyle(document.querySelector('.editor-textarea')).whiteSpace === 'pre'`), 'default editor should not wrap');

    // Ctrl+F opens the find field from the real editor and selects its query.
    await cdp.evaluate(`document.getElementById('codeInput').focus()`);
    await ctrlF(cdp);
    assert(await cdp.evaluate(`document.activeElement && document.activeElement.id === 'findInput'`), 'Ctrl+F should focus the find box');
    await cdp.evaluate(`(() => { const el = document.getElementById('findInput'); el.value = 'MESSAGE'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    assert(await cdp.evaluate(`document.getElementById('findCount').textContent`) === '3 处', 'find should count three case-insensitive matches without moving the caret');
    const starts = [];
    for (let p = CODE.indexOf('message'); p >= 0; p = CODE.indexOf('message', p + 1)) starts.push(p);
    assert(starts.length === 3, 'fixture should contain three literal occurrences');
    for (let i = 0; i < 3; i++) {
      await cdp.evaluate(`document.getElementById('btnFindNext').click()`);
      const sel = await cdp.evaluate(`({s:codeInput.selectionStart,e:codeInput.selectionEnd,text:codeInput.value.slice(codeInput.selectionStart,codeInput.selectionEnd),count:findCount.textContent})`);
      assert(sel.s === starts[i] && sel.text.toLowerCase() === 'message' && sel.count === `${i + 1}/3`, `find next #${i + 1} should land on the real occurrence and report rank`);
      assert(await cdp.evaluate(`window.__codelens.state.code === ${JSON.stringify(CODE)}`), 'finding must never change source');
    }
    await cdp.evaluate(`document.getElementById('btnFindNext').click()`);
    let sel = await cdp.evaluate(`({s:codeInput.selectionStart,count:findCount.textContent})`);
    assert(sel.s === starts[0] && sel.count === '1/3', 'next after the last match should wrap to the first');
    await cdp.evaluate(`document.getElementById('btnFindPrev').click()`);
    sel = await cdp.evaluate(`({s:codeInput.selectionStart,count:findCount.textContent})`);
    assert(sel.s === starts[2] && sel.count === '3/3', 'previous from the first match should wrap to the last');
    await cdp.evaluate(`(() => { const el = document.getElementById('findInput'); el.value = 'not-present-anywhere'; el.dispatchEvent(new Event('input', { bubbles: true })); btnFindNext.click(); })()`);
    assert(await cdp.evaluate(`findCount.textContent`) === '无匹配', 'missing query should honestly say no match');
    await cdp.evaluate(`(() => { findInput.value = 'message'; findInput.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await cdp.evaluate(`btnFindNext.click()`);
    assert(await cdp.evaluate(`document.activeElement.id === 'codeInput'`), 'moving between matches should return focus to the editor');
    await cdp.evaluate(`findInput.focus()`);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    assert(await cdp.evaluate(`findInput.value === '' && document.activeElement.id === 'codeInput'`), 'Escape should clear find and return focus');

    // Wrapping changes only presentation, not text or selection.
    const geometryBefore = await cdp.evaluate(`({tw:codeInput.scrollWidth,tc:codeInput.clientWidth,hw:editorHighlight.scrollWidth,hc:editorHighlight.clientWidth})`);
    assert(geometryBefore.tw > geometryBefore.tc, 'long fixture line should horizontally overflow before wrapping');
    const selectionBefore = await cdp.evaluate(`(() => { codeInput.focus(); codeInput.setSelectionRange(${starts[1]}, ${starts[1] + 7}); return codeInput.selectionStart; })()`);
    await cdp.evaluate(`btnWrap.click()`);
    assert(await cdp.evaluate(`btnWrap.getAttribute('aria-pressed') === 'true' && editorView.classList.contains('wrap-code')`), 'wrap control should visibly turn on');
    const wrapped = await cdp.evaluate(`({ws:getComputedStyle(codeInput).whiteSpace,hs:getComputedStyle(editorHighlight).whiteSpace,tw:codeInput.scrollWidth,tc:codeInput.clientWidth,hw:editorHighlight.scrollWidth,hc:editorHighlight.clientWidth,code:window.__codelens.state.code,s:codeInput.selectionStart})`);
    assert(wrapped.ws === 'pre-wrap' && wrapped.hs === 'pre-wrap', 'textarea and syntax overlay must wrap identically');
    assert(wrapped.tw <= wrapped.tc + 1 && wrapped.hw <= wrapped.hc + 1, 'wrapped line should not require horizontal scrolling');
    assert(wrapped.code === CODE && wrapped.s === selectionBefore, 'wrap must not change code or selection');

    // Font size scales the textarea, highlight layer and gutter together; numbers stay in sync.
    const fontBefore = await cdp.evaluate(`({v:parseFloat(getComputedStyle(codeInput).fontSize),lh:parseFloat(getComputedStyle(codeInput).lineHeight),sel:codeInput.selectionStart,text:window.__codelens.state.code})`);
    await cdp.evaluate(`btnFontUp.click(); btnFontUp.click()`);
    const fontAfter = await cdp.evaluate(`({v:parseFloat(getComputedStyle(codeInput).fontSize),gv:parseFloat(getComputedStyle(editorGutter).fontSize),hv:parseFloat(getComputedStyle(editorHighlight).fontSize),lh:parseFloat(getComputedStyle(codeInput).lineHeight),glh:parseFloat(getComputedStyle(editorGutter).lineHeight),label:fontValue.textContent,sel:codeInput.selectionStart,text:window.__codelens.state.code,gutterLines:editorGutter.textContent.split('\\n').length,codeLines:window.__codelens.state.code.split('\\n').length,gutterLabels:editorGutter.textContent.split('\\n').filter((x) => x.trim()).join(',')})`);
    assert(fontBefore.v === 13.5 && fontAfter.v === 15.5 && fontAfter.gv === 15.5 && fontAfter.hv === 15.5, 'all three editor layers should use the chosen font size');
    assert(fontAfter.lh === fontAfter.glh && fontAfter.lh > fontBefore.lh && fontAfter.label.includes('15.5'), 'line spacing should grow consistently and the toolbar should report it');
    assert(fontAfter.sel === fontBefore.sel && fontAfter.text === fontBefore.text && fontAfter.gutterLabels === '1,2,3,4,5,6,7' && fontAfter.gutterLines > fontAfter.codeLines, 'font change must preserve selection/source, and wrapped rows keep only real logical gutter numbers');
    await h.waitFor(async () => {
      const r = await cdp.evaluate(`window.api.editorPrefsGet()`);
      return r && r.ok && r.prefs && r.prefs.fontSize === 15.5 && r.prefs.wrap === true;
    }, 4000, 'editor preferences saved to user-data file');
    if (process.env.CODELENS_D21_SCREENSHOT) {
      await sleep(2600);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.resolve(h.root, process.env.CODELENS_D21_SCREENSHOT), Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + path.resolve(h.root, process.env.CODELENS_D21_SCREENSHOT));
    }

    // Real process restart on the same user-data directory restores both preferences and the document.
    await sleep(650);
    const firstConsoleErrors = first.consoleErrors.slice();
    await closeState(first); first = null;
    second = await h.launch(userData);
    const cdp2 = second.cdp;
    await h.waitFor(async () => await cdp2.evaluate(`!!(window.__codelens && window.__codelens.state.ready)`), 15000, 'second app ready');
    const restored = await cdp2.evaluate(`({raw:localStorage.getItem('codelens.editor-prefs.v1'),font:parseFloat(getComputedStyle(codeInput).fontSize),wrap:btnWrap.getAttribute('aria-pressed'),cls:editorView.classList.contains('wrap-code'),ws:getComputedStyle(codeInput).whiteSpace,label:fontValue.textContent,code:window.__codelens.state.code})`);
    assert(restored.font === 15.5 && restored.wrap === 'true' && restored.cls && restored.ws === 'pre-wrap' && restored.label === '15.5 px', 'restart should restore font and wrap from the local profile: ' + JSON.stringify(restored));
    assert(restored.raw && JSON.parse(restored.raw).fontSize === 15.5 && JSON.parse(restored.raw).wrap === true, 'saved preference record should be explicit and local');
    assert(firstConsoleErrors.length === 0 && (second.consoleErrors.length === 0), 'renderer should have no console errors');

    console.log('[pass] Day 21 editor find/wrap/font: Ctrl+F plus case-insensitive next/previous/wrap cycle and missing state; wrap preserves code and selection without horizontal overflow; font scales textarea/highlight/gutter, preserves selection and line mapping; real restart restores preferences');
  } catch (err) {
    console.error('[FAIL]', err.stack || err.message);
    process.exitCode = 1;
  } finally {
    await closeState(second);
    await closeState(first);
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
})();
