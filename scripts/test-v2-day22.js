/* Day 22 acceptance: structure-aware source folding stays a view concern and never hides a jump target. */
'use strict';
const h = require('./test-harness-v2.js');
const { fs, path, os, sleep, assert, closeState } = h;

const CODE = [
  'def helper(x):',
  '    if x > 0:',
  '        return x * 2',
  '    return 0',
  '',
  'def main(nums):',
  '    total = 0',
  '    for n in nums:',
  '        total += helper(n)',
  '    return total',
  '',
  'print(main([1, 2, 3]))',
  '',
].join('\n');
const EDITED = ['# one new leading line shifts every following number', CODE].join('\n');

async function analyzeAndWait(cdp, source, label) {
  await h.waitFor(async () => {
    const s = await cdp.evaluate(`({code:window.__codelens.state.code, busy:window.__codelens.state.busy, has:!!window.__codelens.state.analysis, mode:window.__codelens.state.srcMode})`);
    return s.code === source && s.has && !s.busy && s.mode === 'view';
  }, 15000, label);
  await h.waitFor(async () => await cdp.evaluate(`document.querySelectorAll('#codeLines .code-line').length > 8`), 5000, 'source lines rendered');
  await sleep(120);
}

(async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-d22-user-'));
  let app = null;
  try {
    app = await h.launch(userData);
    const cdp = app.cdp;
    await cdp.evaluate(`window.CodeLensHost.loadProjectFile(${JSON.stringify({ code: CODE, lang: 'python' })})`);
    await cdp.evaluate(`document.getElementById('btnAnalyze').click()`);
    await analyzeAndWait(cdp, CODE, 'analysis ready');
    const info = await cdp.evaluate(`(() => {
      const m = window.__codelens.state.analysis.modules;
      return { modules: m.map(x => ({id:x.id,name:x.name,kind:x.kind,start:x.startLine,end:x.endLine})),
        buttons: Array.from(document.querySelectorAll('#codeLines button.fold-toggle')).map(b => ({id:b.dataset.foldId,expanded:b.getAttribute('aria-expanded'),label:b.getAttribute('aria-label')})),
        visible: Array.from(document.querySelectorAll('#codeLines .code-line')).filter(el => getComputedStyle(el).display !== 'none').map(el => Number(el.dataset.line)) };
    })()`);
    const helper = info.modules.find((m) => m.name === 'helper');
    const main = info.modules.find((m) => m.name === 'main');
    assert(helper && main && helper.start === 1 && helper.end === 5 && main.start === 6 && main.end === 11, 'fixture analysis should expose real helper/main ranges: ' + JSON.stringify(info.modules));
    assert(info.buttons.some((b) => b.id === helper.id && b.expanded === 'true' && b.label.includes('折叠')), 'analyzed function should have an expanded fold control');
    assert(info.visible.length === 13 && info.visible[0] === 1 && info.visible[12] === 13, 'all logical source lines should be visible before folding');

    // Collapse helper: its body disappears, its first line and the original line numbers remain.
    await cdp.evaluate(`document.querySelector('#codeLines button.fold-toggle[data-fold-id=${JSON.stringify(helper.id)}]').click()`);
    const folded = await cdp.evaluate(`(() => {
      const rows = Array.from(document.querySelectorAll('#codeLines .code-line'));
      return { folds:Array.from(window.__codelens.state.folds), code:window.__codelens.state.code,
        hidden: rows.filter(el => getComputedStyle(el).display === 'none').map(el => Number(el.dataset.line)),
        visible: rows.filter(el => getComputedStyle(el).display !== 'none').map(el => Number(el.dataset.line)),
        summary: document.querySelector('#codeLines .fold-summary') && document.querySelector('#codeLines .fold-summary').textContent,
        arrow: document.querySelector('#codeLines button.fold-toggle[data-fold-id=${JSON.stringify(helper.id)}]').getAttribute('aria-expanded') };
    })()`);
    assert(JSON.stringify(folded.folds) === JSON.stringify([helper.id]) && folded.arrow === 'false', 'clicking the arrow should collapse exactly the helper module');
    assert(JSON.stringify(folded.hidden) === '[2,3,4,5]' && folded.visible.includes(1) && folded.visible.includes(6), 'fold should hide only the body, not its declaration or later line numbers: ' + JSON.stringify(folded.hidden));
    assert(folded.summary.includes('已折叠 4 行') && folded.code === CODE, 'collapsed declaration should explain how many lines are hidden without changing source');

    // An explanation step targeting a hidden body line must reveal the containing function and mark the exact line.
    await cdp.evaluate(`document.querySelector('.tab[data-tab="explain"]').click()`);
    const stepInfo = await h.waitFor(async () => await cdp.evaluate(`(() => {
      const steps = Array.from(document.querySelectorAll('#explainContent .explain-step'));
      const hit = steps.map(el => Number(el.dataset.explainLine)).find(n => n >= 2 && n <= 4);
      if (!hit) return null;
      const node = steps.find(el => Number(el.dataset.explainLine) === hit);
      node.click();
      return { line: hit, count: steps.length };
    })()`), 5000, 'an explanation step inside the folded helper body');
    await h.waitFor(async () => await cdp.evaluate(`!window.__codelens.state.folds.has(${JSON.stringify(helper.id)}) && !!document.querySelector('#codeLines .code-line[data-line="${stepInfo.line}"].line-active')`), 3000, 'fold auto-expansion at the explanation target');
    const jumped = await cdp.evaluate(`(() => { const el = document.querySelector('#codeLines .code-line[data-line="${stepInfo.line}"]'); return {display:getComputedStyle(el).display, active:window.__codelens.state.activeLine, folds:window.__codelens.state.folds.size}; })()`);
    assert(jumped.display !== 'none' && jumped.active === stepInfo.line && jumped.folds === 0, 'step click must expand the function and leave its target visible and highlighted');
    assert(await cdp.evaluate(`window.__codelens.state.code === ${JSON.stringify(CODE)}`), 'folding and step jumps must never alter code');

    // Nested/independent folds compose predictably; screenshot captures both functions folded.
    await cdp.evaluate(`document.querySelector('#codeLines button.fold-toggle[data-fold-id=${JSON.stringify(helper.id)}]').click()`);
    await cdp.evaluate(`document.querySelector('#codeLines button.fold-toggle[data-fold-id=${JSON.stringify(main.id)}]').click()`);
    const both = await cdp.evaluate(`(() => { const rows = Array.from(document.querySelectorAll('#codeLines .code-line')); return {folds:Array.from(window.__codelens.state.folds), hidden:rows.filter(el => getComputedStyle(el).display === 'none').map(el => Number(el.dataset.line)), code:window.__codelens.state.code}; })()`);
    assert(both.folds.length === 2 && JSON.stringify(both.hidden) === '[2,3,4,5,7,8,9,10,11]' && both.code === CODE, 'folding two functions should hide both bodies without touching code');
    if (process.env.CODELENS_D22_SCREENSHOT) {
      await cdp.evaluate(`document.querySelector('.tab[data-tab="explain"]').click()`);
      await sleep(500);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.resolve(h.root, process.env.CODELENS_D22_SCREENSHOT), Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + path.resolve(h.root, process.env.CODELENS_D22_SCREENSHOT));
    }

    // Editing (even one inserted line above the functions) invalidates every old fold anchor.
    await cdp.evaluate(`document.getElementById('btnEdit').click()`);
    await h.waitFor(async () => await cdp.evaluate(`!document.getElementById('editorView').hidden`), 3000, 'editor view');
    await cdp.evaluate(`(() => { const el = document.getElementById('codeInput'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(el, ${JSON.stringify(EDITED)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await h.waitFor(async () => await cdp.evaluate(`window.__codelens.state.code === ${JSON.stringify(EDITED)}`), 3000, 'edited source applied');
    assert(await cdp.evaluate(`window.__codelens.state.folds.size === 0`), 'source edits must clear folds anchored to old line numbers');
    await cdp.evaluate(`document.getElementById('btnAnalyze').click()`);
    await analyzeAndWait(cdp, EDITED, 'reanalysis after line shift');
    const shifted = await cdp.evaluate(`(() => ({hidden:Array.from(document.querySelectorAll('#codeLines .code-line.fold-hidden')).length, visible:Array.from(document.querySelectorAll('#codeLines .code-line')).filter(el => getComputedStyle(el).display !== 'none').length, first:Number(document.querySelector('#codeLines .code-line').dataset.line), helper:window.__codelens.state.analysis.modules.find(m => m.name === 'helper'), last:Number(Array.from(document.querySelectorAll('#codeLines .code-line')).pop().dataset.line)}))()`);
    assert(shifted.hidden === 0 && shifted.visible === 14 && shifted.first === 1 && shifted.last === 14 && shifted.helper.startLine === 2 && shifted.helper.endLine === 6, 'after inserting a line and reanalyzing, no old fold may hide shifted source: ' + JSON.stringify(shifted));
    assert(app.consoleErrors.length === 0 && app.errors.length === 0, 'renderer should have no console/runtime errors');

    console.log('[pass] Day 22 source folding: real helper/main structure, body-only collapse with original line numbers and visible counts, explanation step expands hidden target and marks exact line, independent folds, source/edit untouched, line-shifting edit clears stale folds');
  } catch (err) {
    console.error('[FAIL]', err.stack || err.message);
    process.exitCode = 1;
  } finally {
    await closeState(app);
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
})();
