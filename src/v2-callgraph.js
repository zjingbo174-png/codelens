/* CodeLens v2 · D19 — local, read-only static call graph for imported projects. */
(() => {
  'use strict';
  const section = document.getElementById('projectGraphSection');
  if (!section) return;

  const MAX_FUNCTIONS = 1000;
  const MAX_EDGES = 3000;
  const MAX_RENDERED_NODES = 300;
  const MAX_RENDERED_EDGES = 300;
  const $ = (id) => document.getElementById(id);
  let result = null;
  let lastProjectId = '';
  let stale = false;

  // Replace comments and string/template/regex literals with spaces while keeping every newline
  // and every code offset intact. This lets the small parsers below see syntax, never string text.
  function maskSource(code, lang) {
    const out = code.split('');
    const n = code.length;
    const python = lang === 'python';
    const blank = (a, b) => { for (let k = a; k < b && k < n; k++) if (code[k] !== '\n' && code[k] !== '\r') out[k] = ' '; };
    let i = 0;
    let prev = '';
    while (i < n) {
      const c = code[i];
      const d = code[i + 1];
      if (/\s/.test(c)) { i++; continue; }
      if (!python && c === '/' && d === '/') {
        let j = i + 2; while (j < n && code[j] !== '\n') j++;
        blank(i, j); i = j; continue;
      }
      if (!python && c === '/' && d === '*') {
        let j = i + 2;
        while (j < n && !(code[j] === '*' && code[j + 1] === '/')) j++;
        j = Math.min(n, j + 2); blank(i, j); i = j; continue;
      }
      if (python && c === '#') {
        let j = i + 1; while (j < n && code[j] !== '\n') j++;
        blank(i, j); i = j; continue;
      }
      if (c === '"' || c === "'" || (!python && c === '`')) {
        const triple = python && code[i + 1] === c && code[i + 2] === c;
        let j = i + (triple ? 3 : 1);
        let closed = false;
        while (j < n) {
          if (code[j] === '\\') { j += 2; continue; }
          if (triple) {
            if (code[j] === c && code[j + 1] === c && code[j + 2] === c) { j += 3; closed = true; break; }
          } else if (code[j] === c) { j++; closed = true; break; }
          else if (!python && c === '`' && code[j] === '\n') { j++; continue; }
          else if (code[j] === '\n' && !triple) { break; }
          j++;
        }
        // An unterminated single-line literal masks to the end of that line; balance checks catch
        // malformed source where that matters.
        blank(i, closed ? j : Math.min(j, n)); i = closed ? j : j; prev = 'string'; continue;
      }
      if (!python && c === '/' && /^(?:|\(|=|,|:|\[|!|&|\||\?|\{|\}|;|return|typeof|case|throw|in|of|delete|void|new|=>)$/.test(prev)) {
        let j = i + 1, cls = false, closed = false;
        while (j < n && code[j] !== '\n') {
          if (code[j] === '\\') { j += 2; continue; }
          if (code[j] === '[') cls = true;
          else if (code[j] === ']') cls = false;
          else if (code[j] === '/' && !cls) { j++; closed = true; break; }
          j++;
        }
        if (closed) { while (j < n && /[a-z]/i.test(code[j])) j++; blank(i, j); i = j; prev = 'regex'; continue; }
      }
      if (/[A-Za-z_$]/.test(c)) {
        let j = i + 1; while (j < n && /[\w$]/.test(code[j])) j++;
        prev = code.slice(i, j); i = j; continue;
      }
      if (/[0-9]/.test(c)) {
        let j = i + 1; while (j < n && /[\w.]/.test(code[j])) j++;
        prev = 'number'; i = j; continue;
      }
      prev = c; i++;
    }
    return out.join('');
  }

  function balanced(masked) {
    const stack = [];
    const pairs = { ')': '(', ']': '[', '}': '{' };
    for (const c of masked) {
      if (c === '(' || c === '[' || c === '{') stack.push(c);
      else if (c === ')' || c === ']' || c === '}') {
        if (stack.pop() !== pairs[c]) return false;
      }
    }
    return stack.length === 0;
  }

  function lineStarts(code) {
    const starts = [0];
    for (let i = 0; i < code.length; i++) if (code[i] === '\n') starts.push(i + 1);
    return starts;
  }
  function lineAt(starts, index) {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= index) lo = mid; else hi = mid - 1; }
    return lo + 1;
  }
  function matching(masked, open, opener, closer) {
    let depth = 0;
    for (let i = open; i < masked.length; i++) {
      if (masked[i] === opener) depth++;
      else if (masked[i] === closer && --depth === 0) return i;
    }
    return -1;
  }

  function parsePython(code) {
    const masked = maskSource(code, 'python');
    if (!balanced(masked)) return { error: '括号或花括号不配对，可能不是有效的 Python 源码' };
    const lines = masked.split('\n');
    const defs = [];
    const indentOf = (text) => { let w = 0; for (const ch of text) { if (ch === ' ') w++; else if (ch === '\t') w += 4; else break; } return w; };
    for (let idx = 0; idx < lines.length; idx++) {
      const m = lines[idx].match(/^([ \t]*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/);
      if (!m) continue;
      const indent = indentOf(m[1]);
      let endLine = lines.length;
      for (let j = idx + 1; j < lines.length; j++) {
        if (!lines[j].trim()) continue;
        if (indentOf(lines[j]) <= indent) { endLine = j; break; }
      }
      defs.push({ name: m[2], line: idx + 1, endLine: Math.max(idx + 1, endLine), indent, parentId: '' });
    }
    const stack = [];
    for (const def of defs) {
      while (stack.length && (def.line > stack[stack.length - 1].endLine || def.indent <= stack[stack.length - 1].indent)) stack.pop();
      if (stack.length) def._parent = stack[stack.length - 1];
      stack.push(def);
    }
    return { masked, defs, kind: 'python' };
  }

  function parseJavaScript(code) {
    const masked = maskSource(code, 'javascript');
    if (!balanced(masked)) return { error: '括号或花括号不配对，可能不是有效的 JavaScript 源码' };
    const starts = lineStarts(masked);
    const defs = [];
    const seen = new Set();
    const pushDef = (name, start, bodyStart, bodyEnd) => {
      if (!name || !/^[A-Za-z_$][\w$]*$/.test(name) || bodyStart < 0 || bodyEnd <= bodyStart) return;
      const key = start + ':' + name;
      if (seen.has(key)) return;
      seen.add(key);
      defs.push({ name, start, bodyStart, bodyEnd, line: lineAt(starts, start), endLine: lineAt(starts, bodyEnd), parentId: '' });
    };
    // Function declarations (skip named function expressions after '=' / ':' / ',' / '(').
    const decl = /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g;
    let m;
    while ((m = decl.exec(masked))) {
      let p = m.index - 1; while (p >= 0 && /\s/.test(masked[p])) p--;
      const before = p >= 0 ? masked[p] : '';
      if (before === '=' || before === ':' || before === ',' || before === '(' || before === '?') continue;
      const openParen = m.index + m[0].lastIndexOf('(');
      const closeParen = matching(masked, openParen, '(', ')');
      if (closeParen < 0) continue;
      let b = closeParen + 1; while (b < masked.length && /\s/.test(masked[b])) b++;
      if (masked[b] !== '{') continue;
      const end = matching(masked, b, '{', '}');
      if (end < 0) return { error: '函数体花括号没有闭合' };
      pushDef(m[1], m.index, b, end);
    }
    // const f = function (...) { ... } and named function expressions.
    const expr = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function\s*\*?\s*(?:[A-Za-z_$][\w$]*)?\s*\(/g;
    while ((m = expr.exec(masked))) {
      const openParen = m.index + m[0].lastIndexOf('(');
      const closeParen = matching(masked, openParen, '(', ')');
      if (closeParen < 0) continue;
      let b = closeParen + 1; while (b < masked.length && /\s/.test(masked[b])) b++;
      if (masked[b] !== '{') continue;
      const end = matching(masked, b, '{', '}');
      if (end < 0) return { error: '函数体花括号没有闭合' };
      pushDef(m[1], m.index, b, end);
    }
    // const f = (x) => { ... } / const f = x => expression
    const arrow = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>/g;
    while ((m = arrow.exec(masked))) {
      const arrowEnd = m.index + m[0].length;
      let b = arrowEnd; while (b < masked.length && /\s/.test(masked[b])) b++;
      if (masked[b] === '{') {
        const end = matching(masked, b, '{', '}');
        if (end < 0) return { error: '箭头函数体花括号没有闭合' };
        pushDef(m[1], m.index, b, end);
      } else {
        let depth = 0, j = b;
        for (; j < masked.length; j++) {
          const c = masked[j];
          if (c === '(' || c === '[' || c === '{') depth++;
          else if (c === ')' || c === ']' || c === '}') { if (depth === 0) break; depth--; }
          else if (depth === 0 && (c === ';' || c === '\n')) break;
        }
        pushDef(m[1], m.index, b, Math.max(b, j - 1));
      }
    }
    // Parent is the smallest other function body that contains the entire nested definition.
    for (const def of defs) {
      let parent = null, span = Infinity;
      for (const other of defs) {
        if (other === def || !(other.bodyStart < def.start && other.bodyEnd >= def.bodyEnd)) continue;
        const len = other.bodyEnd - other.bodyStart;
        if (len < span) { span = len; parent = other; }
      }
      if (parent) def._parent = parent;
    }
    return { masked, defs, kind: 'javascript', starts };
  }

  const PY_KEEP = new Set(['if', 'elif', 'else', 'for', 'while', 'with', 'try', 'except', 'finally', 'def', 'class', 'async', 'await', 'return', 'yield', 'import', 'from', 'as', 'lambda', 'assert', 'raise', 'del', 'in', 'is', 'not', 'and', 'or', 'match', 'case', 'type']);
  const JS_KEEP = new Set(['if', 'else', 'for', 'while', 'do', 'switch', 'case', 'catch', 'finally', 'try', 'function', 'class', 'new', 'typeof', 'instanceof', 'in', 'of', 'return', 'throw', 'yield', 'await', 'async', 'void', 'delete', 'super', 'import', 'export', 'with', 'debugger', 'extends']);

  function makeGraph(files) {
    const parsed = [], warnings = [];
    let totalFunctions = 0, unsupported = 0, parseErrors = 0;
    for (const input of files) {
      const path = String(input.path || '');
      const lang = input.lang === 'javascript' ? 'javascript' : input.lang === 'python' ? 'python' : '';
      const code = String(input.code || '');
      if (!lang) {
        unsupported++;
        warnings.push({ type: 'unsupported', path, message: '当前本地调用图只解析 Python 与 JavaScript，这个文件未生成函数节点。' });
        continue;
      }
      let info;
      try { info = lang === 'python' ? parsePython(code) : parseJavaScript(code); }
      catch (err) { info = { error: '本地解析失败：' + ((err && err.message) || '未知错误') }; }
      if (info.error) {
        parseErrors++;
        warnings.push({ type: 'parse', path, message: info.error + '；这个文件未生成函数节点，其余文件仍会继续分析。' });
        continue;
      }
      totalFunctions += info.defs.length;
      parsed.push({ path, lang, code, info });
    }

    const included = [];
    const omittedByFile = new Map();
    for (const file of parsed) {
      for (const def of file.info.defs) {
        if (included.length < MAX_FUNCTIONS) { def.file = file; included.push(def); }
        else omittedByFile.set(file.path, (omittedByFile.get(file.path) || 0) + 1);
      }
    }
    const omittedFunctions = totalFunctions - included.length;
    const nodes = [], byId = new Map(), includedIds = new Set(), defsByFile = new Map(), globalByName = new Map();
    for (const file of parsed) {
      const list = included.filter((def) => def.file === file);
      defsByFile.set(file.path, list);
      const moduleId = file.path + '::__module__';
      const moduleNode = { id: moduleId, type: 'file', name: '模块顶层', path: file.path, line: 1, lang: file.lang, fileNode: true };
      nodes.push(moduleNode); byId.set(moduleId, moduleNode);
      for (const def of list) {
        def.id = file.path + '::' + def.name + '@' + def.line;
        def.parentId = def._parent && def._parent.id && list.some((candidate) => candidate.id === def._parent.id) ? def._parent.id : '';
        def.childIds = [];
        includedIds.add(def.id);
        const node = { id: def.id, type: 'function', name: def.name, path: def.file.path, line: def.line, endLine: def.endLine || def.line, lang: def.file.lang, parentId: def.parentId, childIds: [] };
        nodes.push(node); byId.set(def.id, node);
      }
    }
    for (const file of parsed) {
      for (const def of defsByFile.get(file.path)) {
        if (def.parentId && includedIds.has(def.parentId)) byId.get(def.parentId).childIds.push(byId.get(def.id));
        if (!def.parentId) {
          if (!globalByName.has(def.name)) globalByName.set(def.name, []);
          globalByName.get(def.name).push(byId.get(def.id));
        }
      }
    }
    if (omittedFunctions > 0) warnings.push({
      type: 'limit', path: '', message: '函数较多：只分析前 ' + MAX_FUNCTIONS + ' 个函数定义，另有 ' + omittedFunctions + ' 个未纳入本次图；可拆分文件后分别分析。',
    });

    const edges = [];
    let produced = 0;
    const topOf = (filePath) => defsByFile.get(filePath).filter((def) => !def.parentId).map((def) => byId.get(def.id));
    function localDefs(from, name) {
      let scope = from || null;
      while (scope) {
        if (scope.name === name) return [scope];
        const children = scope.childIds.filter((child) => child.name === name);
        if (children.length) return children;
        scope = scope.parentId ? byId.get(scope.parentId) : null;
      }
      return [];
    }
    function resolve(name, fromNode, filePath) {
      if (fromNode) {
        const local = localDefs(fromNode, name);
        if (local.length) return { status: 'resolved', target: local[0].id, candidates: local };
        if (local.length > 1) return { status: 'ambiguous', candidates: local };
      }
      const own = topOf(filePath).filter((def) => def.name === name);
      if (own.length === 1) return { status: 'resolved', target: own[0].id, candidates: own };
      if (own.length > 1) return { status: 'ambiguous', candidates: own };
      const global = (globalByName.get(name) || []).filter((node) => node.id !== (fromNode && fromNode.id));
      if (global.length === 1) return { status: 'resolved', target: global[0].id, candidates: global };
      if (global.length > 1) return { status: 'ambiguous', candidates: global };
      return null; // external / builtin / dynamic: intentionally not drawn as a project edge
    }
    function addEdge(fromId, name, line, fromDef, filePath) {
      const hit = resolve(name, fromDef ? byId.get(fromDef.id) : null, filePath);
      if (!hit) return;
      produced++;
      if (edges.length >= MAX_EDGES) return;
      const candidates = hit.candidates.map((def) => ({ id: def.id, name: def.name, path: def.path, line: def.line }));
      const edge = { from: fromId, name, line, path: filePath, status: hit.status, to: hit.status === 'resolved' ? hit.target : null, candidates };
      if (hit.status === 'resolved') {
        const target = byId.get(hit.target);
        edge.toPath = target.path; edge.toLine = target.line; edge.toName = target.name;
      }
      edges.push(edge);
    }

    for (const file of parsed) {
      const lines = file.info.masked.split('\n');
      const defs = defsByFile.get(file.path);
      const moduleId = file.path + '::__module__';
      if (file.lang === 'python') {
        for (let idx = 0; idx < lines.length; idx++) {
          const lineNo = idx + 1, text = lines[idx];
          if (!text.trim()) continue;
          // Definition signatures/decorators establish names; calls in default arguments are not
          // attributed to runtime function bodies in this small static model.
          if (/^\s*(?:async\s+)?def\s+/.test(text) || /^\s*@/.test(text)) continue;
          const owners = defs.filter((def) => def.line < lineNo && lineNo <= (def.endLine || def.line));
          owners.sort((a, b) => b.line - a.line);
          const owner = owners[0] || null;
      const fromId = owner ? owner.id : moduleId;
          const re = /\b([A-Za-z_]\w*)\s*\(/g;
          let m;
          while ((m = re.exec(text))) {
            const name = m[1];
            if (PY_KEEP.has(name)) continue;
            const prefix = text.slice(0, m.index).replace(/\s+$/, '');
            if (prefix.endsWith('.')) continue;
            if (/\bdef$/.test(prefix)) continue;
            addEdge(fromId, name, lineNo, owner, file.path);
          }
        }
      } else {
        const starts = file.info.starts;
        const re = /\b([A-Za-z_$][\w$]*)\s*\(/g;
        let m;
        while ((m = re.exec(file.info.masked))) {
          const name = m[1];
          if (JS_KEEP.has(name)) continue;
          const prefix = file.info.masked.slice(0, m.index).replace(/\s+$/, '');
          if (prefix.endsWith('.') || prefix.endsWith('?.')) continue;
          if (/\b(?:function|new|class)$/.test(prefix)) continue;
          const owners = defs.filter((def) => def.bodyStart <= m.index && m.index <= def.bodyEnd);
          owners.sort((a, b) => (a.bodyEnd - a.bodyStart) - (b.bodyEnd - b.bodyStart));
          const owner = owners[0] || null;
          addEdge(owner ? owner.id : moduleId, name, lineAt(starts, m.index), owner, file.path);
        }
      }
    }

    const omittedEdges = produced - edges.length;
    if (omittedEdges > 0) warnings.push({
      type: 'limit', path: '', message: '调用线索较多：只保留前 ' + MAX_EDGES + ' 条，另有 ' + omittedEdges + ' 条未展示。',
      });
    const incident = new Map();
    for (const node of nodes) incident.set(node.id, 0);
    let resolved = 0, ambiguous = 0;
    for (const edge of edges) {
      if (edge.status === 'resolved') {
        resolved++;
        incident.set(edge.from, incident.get(edge.from) + 1);
        incident.set(edge.to, incident.get(edge.to) + 1);
        if (edge.from === edge.to) byId.get(edge.from).recursive = true;
      } else ambiguous++;
    }
    for (const node of nodes) if (node.type === 'function') node.isolated = incident.get(node.id) === 0;
    const functionNodes = nodes.filter((node) => node.type === 'function');
    return {
      nodes, edges, warnings,
      stats: {
        files: files.length, parsedFiles: parsed.length, unsupported, parseErrors,
        totalFunctions, functions: functionNodes.length, nodes: nodes.length, edges: edges.length,
        resolved, ambiguous, isolated: functionNodes.filter((node) => node.isolated).length,
        truncatedFunctions: omittedFunctions > 0, omittedFunctions,
        truncatedEdges: omittedEdges > 0, omittedEdges,
        truncated: omittedFunctions > 0 || omittedEdges > 0,
      },
    };
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function renderIdle() {
    $('projectGraphSummary').hidden = true;
    $('projectGraphWarnings').hidden = true;
    $('projectGraphColumns').hidden = true;
    $('projectGraphEmpty').hidden = false;
    $('projectGraphEmpty').textContent = '还没有分析。点击「分析调用关系」，查看当前项目里的函数和调用线索。';
    $('projectGraphStale').hidden = true;
  }
  function renderResult() {
    const summary = $('projectGraphSummary'), warnings = $('projectGraphWarnings'), columns = $('projectGraphColumns');
    if (!result) { renderIdle(); return; }
    clear(summary);
    const s = result.stats;
    const addMetric = (label, value, cls) => {
      const item = el('div', 'graph-metric' + (cls ? ' ' + cls : ''));
      item.append(el('span', 'graph-metric-value', String(value)), el('span', 'graph-metric-label', label));
      summary.appendChild(item);
    };
    addMetric('函数定义', s.functions);
    addMetric('确定的调用', s.resolved);
    addMetric('同名待确认', s.ambiguous, s.ambiguous ? 'warn' : '');
    addMetric('无项目内调用线索', s.isolated);
    summary.hidden = false;

    clear(warnings);
    if (result.warnings.length) {
      warnings.hidden = false;
      for (const item of result.warnings) warnings.appendChild(el('div', 'graph-warning', (item.path ? item.path + '：' : '') + item.message));
    } else warnings.hidden = true;

    const nodeList = $('projectGraphNodes'), edgeList = $('projectGraphEdges');
    clear(nodeList); clear(edgeList);
    const fnNodes = result.nodes.filter((node) => node.type === 'function');
    const shownNodes = result.nodes.slice(0, MAX_RENDERED_NODES);
    $('projectGraphNodeNote').textContent = result.nodes.length > shownNodes.length
      ? '显示 ' + shownNodes.length + ' / ' + result.nodes.length + ' 个节点'
      : fnNodes.length + ' 个函数，' + (result.nodes.length - fnNodes.length) + ' 个文件入口';
    for (const node of shownNodes) {
      const row = el('button', 'graph-node' + (node.type === 'file' ? ' graph-node-file' : '') + (node.isolated ? ' graph-node-isolated' : ''));
      row.type = 'button'; row.dataset.graphNode = node.id;
      const head = el('span', 'graph-node-head');
      head.append(el('span', 'graph-node-name', node.type === 'file' ? node.path : node.name));
      if (node.recursive) head.append(el('span', 'graph-chip graph-chip-recursive', '递归'));
      if (node.isolated) head.append(el('span', 'graph-chip graph-chip-isolated', '无项目内调用线索'));
      row.append(head, el('span', 'graph-node-where', node.type === 'file' ? '模块顶层 · 第 1 行' : node.path + ' · 第 ' + node.line + ' 行'));
      nodeList.appendChild(row);
    }
    if (!shownNodes.length) nodeList.appendChild(el('div', 'graph-list-empty', '已读入文件中没有可展示的函数节点。'));
    const shownEdges = result.edges.slice(0, MAX_RENDERED_EDGES);
    for (const edge of shownEdges) {
      const index = result.edges.indexOf(edge);
      const from = result.nodes.find((node) => node.id === edge.from);
      const fromLabel = from ? (from.type === 'file' ? from.path + '（顶层）' : from.name) : '未知来源';
      if (edge.status === 'resolved') {
        const row = el('button', 'graph-edge');
        row.type = 'button'; row.dataset.graphEdge = String(index);
        const head = el('span', 'graph-edge-head');
        head.append(el('span', 'graph-edge-from', fromLabel), el('span', 'graph-edge-arrow', '→'), el('span', 'graph-edge-to', edge.toName));
        row.append(head, el('span', 'graph-edge-where', edge.name + '() · 调用在 ' + edge.path + ' 第 ' + edge.line + ' 行'));
        edgeList.appendChild(row);
      } else {
        const row = el('div', 'graph-edge graph-edge-ambiguous');
        const head = el('span', 'graph-edge-head');
        head.append(el('span', 'graph-edge-from', fromLabel), el('span', 'graph-edge-arrow', '⇢'), el('span', 'graph-edge-to', edge.name + '（同名待确认）'));
        const where = edge.path + ' 第 ' + edge.line + ' 行 · 项目内有 ' + edge.candidates.length + ' 个同名函数：' + edge.candidates.map((c) => c.path + ':' + c.line).join('、');
        row.append(head, el('span', 'graph-edge-where', where));
        edgeList.appendChild(row);
      }
    }
    if (!shownEdges.length) edgeList.appendChild(el('div', 'graph-list-empty', '没有匹配到项目内的函数调用。外部库、动态调用和反射不会被猜成项目内关系。'));
    if (result.edges.length > shownEdges.length) edgeList.appendChild(el('div', 'graph-more', '还有 ' + (result.edges.length - shownEdges.length) + ' 条调用线索未逐条渲染；统计仍按完整结果。'));
    columns.hidden = false;
    $('projectGraphEmpty').hidden = true;
    $('projectGraphStale').hidden = !stale;
    $('projectGraphStale').textContent = stale ? '代码已修改：下面是修改前的分析结果。请重新点击「分析调用关系」再查看当前关系。' : '';
    $('projectGraphHint').textContent = '只分析当前已读入的 ' + s.parsedFiles + ' 个可解析文件；按名称与作用域静态配对，不代表运行时证明。';
  }

  function analyzeFiles(files) { return makeGraph(files); }
  function analyzeCurrent() {
    const project = window.CodeLensProject;
    if (!project || typeof project.getSources !== 'function') return null;
    const sources = project.getSources();
    if (!sources) { result = null; stale = false; lastProjectId = ''; renderIdle(); return null; }
    result = makeGraph(sources.files);
    result.projectId = sources.id;
    lastProjectId = sources.id;
    stale = false;
    renderResult();
    return result;
  }

  async function openNode(id) {
    const node = result && result.nodes.find((item) => item.id === id);
    if (!node) return false;
    const ok = await window.CodeLensProject.openFile(node.path, true);
    if (!ok) return false;
    const host = window.CodeLensHost || {};
    if (typeof host.revealSourceLine === 'function') return !!host.revealSourceLine(node.line);
    return false;
  }
  async function openEdge(index) {
    const edge = result && result.edges[index];
    if (!edge || edge.status !== 'resolved') return false;
    return openNode(edge.to);
  }

  $('projectGraphRun').addEventListener('click', () => {
    const next = analyzeCurrent();
    if (!next) return;
    const s = next.stats;
    $('projectGraphStale').hidden = true;
    $('projectGraphHint').textContent = '分析完成：' + s.parsedFiles + ' 个可解析文件；' + s.functions + ' 个函数，' + s.edges + ' 条线索（' + s.resolved + ' 确定 / ' + s.ambiguous + ' 同名待确认）。';
  });
  $('projectGraphNodes').addEventListener('click', (event) => {
    const row = event.target.closest('[data-graph-node]');
    if (row) openNode(row.dataset.graphNode);
  });
  $('projectGraphEdges').addEventListener('click', (event) => {
    const row = event.target.closest('[data-graph-edge]');
    if (row) openEdge(Number(row.dataset.graphEdge));
  });
  document.addEventListener('codelens:project-rendered', (event) => {
    const detail = event.detail || {};
    if (!detail.open) {
      lastProjectId = ''; result = null; stale = false; renderIdle();
    } else if (detail.id !== lastProjectId) {
      lastProjectId = detail.id; result = null; stale = false; renderIdle();
    }
  });
  document.addEventListener('codelens:project-draft-changed', () => {
    if (!result) return;
    stale = true;
    $('projectGraphStale').hidden = false;
    $('projectGraphStale').textContent = '代码已修改：下面是修改前的分析结果。请重新点击「分析调用关系」再查看当前关系。';
  });

  const initial = window.CodeLensProject && window.CodeLensProject.getSources && window.CodeLensProject.getSources();
  if (initial) lastProjectId = initial.id;
  renderIdle();
  window.CodeLensCallGraph = {
    analyzeCurrent, analyzeFiles, openNode, openEdge,
    getResult: () => result,
    isStale: () => stale,
    limits: { functions: MAX_FUNCTIONS, edges: MAX_EDGES, renderedNodes: MAX_RENDERED_NODES, renderedEdges: MAX_RENDERED_EDGES },
  };
})();
