/* Day 19 acceptance: local static project call graph, cycles, ambiguity and source jumps. */
'use strict';
const h = require('./test-harness-v2.js');
const { fs, path, os, root, sleep, assert, closeState } = h;

(async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-d19-user-'));
  const fx = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-d19-fx-'));
  let app = null;
  try {
    const writeProject = (name, files) => {
      const dir = path.join(fx, name); fs.mkdirSync(dir, { recursive: true });
      for (const [file, code] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), code);
      return dir;
    };
    const mainPy = [
      'from shared import helper', '', 'def alpha(n):', '    if n > 0:', '        return alpha(n - 1)', '    return beta(n)', '',
      'def beta(x):', '    return helper() + x', '', 'def isolated():', '    return 42', '',
      'def ping():', '    return pong()', '', 'def pong():', '    return ping()', '', 'alpha(3)', '',
    ].join('\n');
    const sharedPy = 'def helper():\n    return 1\n';
    const aPy = 'def dup():\n    return 1\n\ndef call_a():\n    return dup()\n';
    const bPy = 'def dup():\n    return 2\n\ndef call_b():\n    return dup()\n';
    const cPy = 'def caller():\n    return dup()\n';
    const stringsPy = [
      'def ghost():', '    """fake() in a docstring', '    ghost()', '    """', '    x = "ghost()"', '    # ghost()', '    return x', '',
      'def string_caller():', '    return ghost()', '',
    ].join('\n');
    const rich = writeProject('rich', { 'main.py': mainPy, 'shared.py': sharedPy, 'a.py': aPy, 'b.py': bPy, 'c.py': cPy, 'strings.py': stringsPy });

    app = await h.launch(userData);
    const cdp = app.cdp;
    const evalJson = async (js) => cdp.evaluate(js);
    await cdp.evaluate(`window.CodeLensHost.loadProjectFile({code:'print("D19 SOLO")\\n',lang:'python'})`);
    assert(await cdp.evaluate(`!!window.CodeLensCallGraph && !!window.CodeLensProject`), 'call graph and project modules should be present');

    // Parser unit checks in the real renderer, including nesting, expression arrows, regex and comments.
    const parsed = await evalJson(`window.CodeLensCallGraph.analyzeFiles([
      {path:'nested.py',lang:'python',code:${JSON.stringify('def outer():\n    def inner():\n        return inner()\n    return inner()\n')}},
      {path:'extra.js',lang:'javascript',code:${JSON.stringify('const twice = x => helper(x);\nfunction helper(x) { return x * 2; }\n// twice();\nconst s = "helper()";\nconst re = /helper\\(/;\ntwice(3);\n')}},
    ])`);
    assert(parsed.stats.functions === 4 && parsed.stats.resolved === 4 && parsed.stats.ambiguous === 0, 'pure parser: nested + arrow graph expected 4 funcs / 4 calls, got ' + JSON.stringify(parsed.stats));
    if (process.env.CODELENS_D19_DEBUG) console.log(JSON.stringify(parsed.nodes.map((n) => ({ id: n.id, parentId: n.parentId, children: (n.childIds || []).length }))), JSON.stringify(parsed.edges.map((e) => ({ from: e.from, to: e.to, name: e.name, line: e.line }))));
    assert(parsed.edges.some((e) => e.status === 'resolved' && e.from.includes('outer@1') && e.to.includes('inner@2')), 'outer should resolve its lexical inner function');
    assert(parsed.edges.some((e) => e.status === 'resolved' && e.from.includes('inner@2') && e.to === e.from), 'nested recursion should resolve to itself');
    assert(parsed.edges.some((e) => e.status === 'resolved' && e.from.includes('twice@1') && e.to.includes('helper@2')), 'expression-bodied arrow should find its call target');
    assert(parsed.edges.filter((e) => e.from.includes('extra.js::__module__')).length === 1, 'only the real top-level twice(3) call should count; comment and strings are ignored');
    console.log('[ok] pure parser: nested Python scope + recursion, expression-bodied JS arrow, comment/string/regex masking');

    // Real project imported through the existing local import path, then analysed with the UI button.
    await cdp.evaluate(`window.CodeLensProject.importDirect('folder',${JSON.stringify(rich)})`);
    await h.waitFor(async () => { const v = await cdp.evaluate(`window.CodeLensProject.getView()`); return v.open && v.statusKind === 'ok' && v.activePath; }, 8000, 'rich project opened');
    await cdp.evaluate(`document.getElementById('projectTab').click()`);
    await sleep(150);
    assert(await cdp.evaluate(`!!document.getElementById('projectGraphRun') && !document.getElementById('projectGraphRun').disabled`), 'call graph controls visible and enabled');
    await cdp.evaluate(`document.getElementById('projectGraphRun').click()`);
    let g = await h.waitFor(async () => { const x = await cdp.evaluate(`window.CodeLensCallGraph.getResult()`); return x ? x : null; }, 5000, 'rich graph result');
    assert(g.stats.files === 6 && g.stats.parsedFiles === 6 && g.stats.unsupported === 0 && g.stats.parseErrors === 0, 'all six rich files should parse');
    assert(g.stats.functions === 13 && g.stats.nodes === 19, 'expected 13 functions + 6 file entry nodes, got ' + JSON.stringify(g.stats));
    assert(g.stats.resolved === 9 && g.stats.ambiguous === 1 && g.stats.edges === 10, 'expected 9 resolved + 1 ambiguous call clues, got ' + JSON.stringify(g.stats));
    assert(g.stats.isolated === 2, 'isolated function count should reflect no resolved incident edges (isolated(), caller())');
    if (process.env.CODELENS_D19_DEBUG) console.log(JSON.stringify(g.nodes.map((n) => ({id:n.id,parentId:n.parentId,isolated:n.isolated,recursive:n.recursive}))), JSON.stringify(g.edges.map((e) => ({from:e.from,to:e.to,name:e.name,line:e.line,status:e.status,toPath:e.toPath}))));
    const nodeByName = (name, file) => g.nodes.find((n) => n.type === 'function' && n.name === name && (!file || n.path === file));
    const edge = (fromName, toName, fromFile, toFile) => g.edges.find((e) => e.status === 'resolved' && e.from === nodeByName(fromName, fromFile).id && e.to === nodeByName(toName, toFile).id);
    assert(edge('alpha', 'alpha') && nodeByName('alpha').recursive, 'direct recursion must keep the node and self edge');
    assert(edge('alpha', 'beta'), 'same-file alpha -> beta edge missing');
    assert(edge('beta', 'helper') && edge('beta', 'helper').toPath === 'shared.py', 'cross-file beta -> shared.helper edge missing');
    assert(edge('ping', 'pong') && edge('pong', 'ping'), 'mutual recursion ping <-> pong must keep both edges');
    assert(edge('call_a', 'dup', 'a.py', 'a.py').to === nodeByName('dup', 'a.py').id && edge('call_b', 'dup', 'b.py', 'b.py').to === nodeByName('dup', 'b.py').id, 'same-name dup must resolve locally in a.py/b.py');
    assert(nodeByName('dup', 'a.py').id !== nodeByName('dup', 'b.py').id, 'same-name functions in different files must be separate nodes');
    const amb = g.edges.find((e) => e.status === 'ambiguous');
    assert(amb && amb.name === 'dup' && amb.path === 'c.py' && amb.to === null && amb.candidates.length === 2 && amb.candidates.some((c) => c.path === 'a.py') && amb.candidates.some((c) => c.path === 'b.py'), 'caller -> dup must stay ambiguous with both candidates, not force an edge');
    assert(g.edges.some((e) => e.from.includes('main.py::__module__') && e.to === nodeByName('alpha').id), 'top-level alpha(3) should produce a file-entry -> alpha edge');
    assert(g.edges.some((e) => e.from === nodeByName('string_caller').id && e.to === nodeByName('ghost').id), 'string_caller -> ghost call should resolve');
    assert(!g.edges.some((e) => e.from === nodeByName('ghost').id), 'docstring, string and comment mentions of ghost() must not become outgoing edges');
    assert(nodeByName('isolated').isolated === true && nodeByName('caller').isolated === true, 'functions without resolved incident edges should be marked isolated');
    let allText = await cdp.evaluate(`document.getElementById('projectGraphSection').innerText`);
    assert(/同名待确认/.test(allText) && /同名待确认/.test(allText), 'UI should show ambiguous label');

    // Click a node and then a resolved edge; the project file, language and exact source line follow.
    const beta = nodeByName('beta', 'main.py');
    const helper = nodeByName('helper', 'shared.py');
    assert(await cdp.evaluate(`!!document.querySelector('#projectGraphNodes [data-graph-node=${JSON.stringify(beta.id)}]')`), 'beta node row rendered');
    await cdp.evaluate(`document.querySelector('#projectGraphNodes [data-graph-node=${JSON.stringify(beta.id)}]').click()`);
    let located = await h.waitFor(async () => { const x = await evalJson(`({active:window.CodeLensProject.getView().activePath,line:document.querySelector('#codeLines .line-active') && Number(document.querySelector('#codeLines .line-active').dataset.line),lang:window.CodeLensHost.getEditorDocument().lang})`); return x.active === 'main.py' && x.line === beta.line && x.lang === 'python' ? x : null; }, 7000, 'node click reveals main.py:beta');
    assert(located.line === 8, 'beta line should be exact (8), got ' + located.line);
    const betaHelper = edge('beta', 'helper');
    const edgeIndex = g.edges.indexOf(betaHelper);
    if (process.env.CODELENS_D19_SCREENSHOT) {
      await cdp.evaluate(`document.getElementById('projectGraphSection').scrollIntoView({ block: 'start' })`);
      await sleep(450);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(path.join(root, process.env.CODELENS_D19_SCREENSHOT), Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + path.join(root, process.env.CODELENS_D19_SCREENSHOT));
    }
    assert(await cdp.evaluate(`!!document.querySelector('#projectGraphEdges [data-graph-edge="${edgeIndex}"]')`), 'resolved beta -> helper edge rendered');
    await cdp.evaluate(`document.querySelector('#projectGraphEdges [data-graph-edge="${edgeIndex}"]').click()`);
    await h.waitFor(async () => { const x = await evalJson(`({active:window.CodeLensProject.getView().activePath,line:document.querySelector('#codeLines .line-active') && Number(document.querySelector('#codeLines .line-active').dataset.line)})`); return x.active === 'shared.py' && x.line === helper.line ? x : null; }, 7000, 'edge click reveals shared.py:helper');
    assert(await cdp.evaluate(`document.querySelector('#projectGraphStale').hidden === true && window.CodeLensCallGraph.isStale() === false`), 'merely navigating within the project must not mark the graph stale');
    console.log('[ok] node and edge clicks restore Python source, switch to the exact target file and highlight the real definition line');

    // Edit only the in-memory draft: graph must flag stale, then re-analyse the new code, never disk.
    const editedShared = sharedPy + '\ndef helper_extra():\n    return beta()\n';
    await cdp.evaluate(`(() => { const input = document.getElementById('codeInput'); input.value = ${JSON.stringify(editedShared)}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await h.waitFor(async () => await cdp.evaluate(`window.CodeLensCallGraph.isStale() === true && window.CodeLensProject.getView().files.find(f => f.path === 'shared.py').dirty === true`), 5000, 'draft edit marks graph stale');
    assert(await cdp.evaluate(`document.getElementById('projectGraphStale').hidden === false && /代码已修改/.test(document.getElementById('projectGraphStale').textContent)`), 'stale warning should be visible');
    await cdp.evaluate(`document.getElementById('projectGraphRun').click()`);
    const refreshed = await h.waitFor(async () => { const x = await cdp.evaluate(`({result:window.CodeLensCallGraph.getResult(),stale:window.CodeLensCallGraph.isStale()})`); return x.result && x.result.stats.functions === 14 && !x.stale ? x.result : null; }, 5000, 're-analysed edited draft');
    const extra = refreshed.nodes.find((n) => n.name === 'helper_extra');
    assert(extra && refreshed.edges.some((e) => e.from === extra.id && e.to.includes('main.py::beta@') && e.toPath === 'main.py'), 're-analysis should include new unsaved helper_extra -> main.beta cross-file edge');
    assert(fs.readFileSync(path.join(rich, 'shared.py'), 'utf8') === sharedPy, 'graph analysis and draft edits must never rewrite project files');
    console.log('[ok] draft edit marks graph stale; re-analysis sees the new unsaved cross-file call; disk remains untouched');

    // Unsupported languages and empty supported files get honest warnings, never fabricated nodes.
    const misc = writeProject('misc', { 'empty.py': '# only a comment\n', 'Main.java': 'class Main { public static void main(String[] a) { } }\n' });
    await cdp.evaluate(`window.CodeLensProject.importDirect('folder',${JSON.stringify(misc)})`);
    await h.waitFor(async () => { const v = await cdp.evaluate(`window.CodeLensProject.getView()`); return v.open && v.name === 'misc' && v.activePath; }, 7000, 'misc project opened');
    assert(await cdp.evaluate(`window.CodeLensCallGraph.getResult() === null`), 'new project should reset old graph');
    await cdp.evaluate(`document.getElementById('projectGraphRun').click()`);
    const m = await h.waitFor(async () => await cdp.evaluate(`window.CodeLensCallGraph.getResult()`), 3000, 'misc graph');
    assert(m.stats.functions === 0 && m.stats.nodes === 1 && m.stats.unsupported === 1 && m.stats.parseErrors === 0, 'misc graph expected only empty.py module node: ' + JSON.stringify(m.stats));
    assert(m.nodes[0].type === 'file' && m.nodes[0].path === 'empty.py', 'empty supported file should be shown as a file entry only');
    assert(m.warnings.some((w) => w.path === 'Main.java' && /只解析 Python 与 JavaScript/.test(w.message)), 'unsupported language should be explained per file');
    assert(/只解析 Python 与 JavaScript/.test(await cdp.evaluate(`document.getElementById('projectGraphWarnings').innerText`)), 'unsupported warning visible in UI');
    console.log('[ok] empty supported files are honest file-only entries; unsupported languages are listed as skipped warnings');

    // Parse failure is per file: a broken JS file gets an error, while another JS file still yields a graph.
    const badjs = writeProject('badjs', {
      'good.js': 'function helper(x) { return x + 1; }\nconst arrow = (x) => { return helper(x); };\nfunction run() { return arrow(3); }\nrun();\n',
      'broken.js': 'function broken( {\n  return 1;\n}\n',
    });
    await cdp.evaluate(`window.CodeLensProject.importDirect('folder',${JSON.stringify(badjs)})`);
    await h.waitFor(async () => { const v = await cdp.evaluate(`window.CodeLensProject.getView()`); return v.open && v.name === 'badjs' && v.activePath; }, 7000, 'badjs project opened');
    await cdp.evaluate(`document.getElementById('projectGraphRun').click()`);
    const j = await h.waitFor(async () => await cdp.evaluate(`window.CodeLensCallGraph.getResult()`), 3000, 'badjs graph');
    assert(j.stats.parsedFiles === 1 && j.stats.parseErrors === 1 && j.stats.functions === 3 && j.stats.resolved === 3, 'badjs graph should keep good.js and skip broken.js: ' + JSON.stringify(j.stats));
    assert(j.warnings.some((w) => w.path === 'broken.js' && w.type === 'parse'), 'broken JS should have a friendly parse warning');
    assert(!j.nodes.some((n) => n.path === 'broken.js' || n.name === 'broken'), 'failed JS file must not be presented as a normal function node');
    assert(j.edges.some((e) => e.from.includes('arrow@2') && e.to.includes('helper@1')) && j.edges.some((e) => e.from.includes('run@3') && e.to.includes('arrow@2')), 'good JS arrow/function calls should resolve');
    console.log('[ok] broken JavaScript gets a per-file error and no fake nodes; good.js still builds its helper/arrow/run graph');

    // Large project: bounded work, explicit limit, disabled? no — the UI remains usable.
    const bigCode = Array.from({ length: 1205 }, (_, i) => `def f${i}():\n    return ${i}\n`).join('\n');
    const big = writeProject('big', { 'big.py': bigCode });
    await cdp.evaluate(`window.CodeLensProject.importDirect('folder',${JSON.stringify(big)})`);
    await h.waitFor(async () => { const v = await cdp.evaluate(`window.CodeLensProject.getView()`); return v.open && v.name === 'big' && v.activePath; }, 7000, 'big project opened');
    const t0 = Date.now();
    await cdp.evaluate(`document.getElementById('projectGraphRun').click()`);
    const b = await h.waitFor(async () => await cdp.evaluate(`window.CodeLensCallGraph.getResult()`), 8000, 'big graph');
    const ms = Date.now() - t0;
    assert(b.stats.totalFunctions === 1205 && b.stats.functions === 1000 && b.stats.omittedFunctions === 205 && b.stats.truncatedFunctions === true, 'big project should disclose bounded 1000-function analysis: ' + JSON.stringify(b.stats));
    assert(b.warnings.some((w) => w.type === 'limit' && /前 1000 个函数/.test(w.message)), 'big project should warn about the explicit function limit');
    assert(await cdp.evaluate(`!document.getElementById('projectGraphRun').disabled && document.getElementById('projectGraphSummary').hidden === false`), 'UI remains usable after a limited analysis');
    assert(b.nodes.some((n) => n.name === 'f0') && b.nodes.some((n) => n.name === 'f999') && !b.nodes.some((n) => n.name === 'f1000'), 'the first 1000 functions are shown; omitted functions are not silently claimed as analysed');
    const renderedNodes = await cdp.evaluate(`document.querySelectorAll('#projectGraphNodes [data-graph-node]').length`);
    assert(renderedNodes <= 300, 'large graph must bound the DOM rows (<=300), got ' + renderedNodes);
    console.log('[ok] large project: 1205 functions -> first 1000 analysed, 205 omitted and disclosed; UI remains responsive with bounded rows (' + ms + ' ms)');

    await cdp.evaluate(`window.CodeLensProject.close()`);
    await sleep(100);
    assert(await cdp.evaluate(`window.CodeLensProject.getView().open === false && window.CodeLensCallGraph.getResult() === null && document.getElementById('projectGraphColumns').hidden === true`), 'closing project should clear graph state and result');
    console.log('[pass] Day 19 local project call graph: scoped Python/JS parsing, exact cross-file edges, same-name ambiguity, recursion/mutual cycles, source jumps, stale-on-edit, per-file errors, limits and clean reset');
  } finally {
    await closeState(app, userData);
  }
})().catch((err) => { console.error('FAIL', err); process.exitCode = 1; });
