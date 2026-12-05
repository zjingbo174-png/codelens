/* 码镜 CodeLens · 本地静态分析（语言识别 + 函数/类/变量/调用抽取） */
(function () {
  'use strict';

  const L = window.CodeLensLang;
  const B = window.CodeLensBuiltins;

  const CONTROL = new Set([
    'if', 'for', 'while', 'switch', 'catch', 'return', 'else', 'do', 'try', 'finally',
    'synchronized', 'using', 'lock', 'with', 'function', 'def', 'new', 'throw', 'typeof',
    'sizeof', 'delete', 'await', 'yield', 'case', 'when', 'match', 'fn', 'func', 'except',
    'elif', 'unless', 'until', 'loop', 'guard', 'repeat', 'select', 'where', 'import',
    'require', 'super', 'this', 'self', 'assert', 'raise',
  ]);

  const DECL = new Set([
    'if', 'for', 'while', 'switch', 'catch', 'return', 'else', 'do', 'try', 'finally',
    'class', 'struct', 'interface', 'enum', 'record', 'namespace', 'package', 'import',
    'using', 'include', 'lambda', 'function', 'def', 'func', 'fn', 'new', 'throw',
  ]);

  function splitTopLevel(text, sep) {
    const out = [];
    let depth = 0;
    let quote = null;
    let buf = '';
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quote) {
        buf += ch;
        if (ch === '\\') { buf += text[++i] || ''; continue; }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') { quote = ch; buf += ch; continue; }
      if (ch === '(' || ch === '[' || ch === '{' || ch === '<') depth++;
      if (ch === ')' || ch === ']' || ch === '}' || ch === '>') depth = Math.max(0, depth - 1);
      if (ch === sep && depth === 0) { out.push(buf); buf = ''; continue; }
      buf += ch;
    }
    if (buf.trim()) out.push(buf);
    return out.map((s) => s.trim()).filter(Boolean);
  }

  function findTopLevelChar(text, target) {
    let depth = 0;
    let quote = null;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quote) {
        if (ch === '\\') { i++; continue; }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
      if (ch === '(' || ch === '[' || ch === '{' || ch === '<') depth++;
      else if (ch === ')' || ch === ']' || ch === '}' || ch === '>') depth = Math.max(0, depth - 1);
      else if (ch === target && depth === 0) return i;
    }
    return -1;
  }

  function parseParam(raw, langId) {
    let s = String(raw || '').trim();
    if (!s) return null;
    if (s === '*' || s === '/' || s === '...') return null;
    if (langId === 'php') s = s.replace(/^\$/, '');
    if (/^(?:public|private|protected|readonly|final|in|out|ref|params|this|mut)\s+/.test(s) && (langId === 'csharp' || langId === 'rust' || langId === 'swift' || langId === 'kotlin')) {
      // keep modifiers out of the name below
    }

    const eq = findTopLevelChar(s, '=');
    if (eq > 0) s = s.slice(0, eq).trim();

    if (langId === 'python') {
      s = s.replace(/^\*{1,2}/, '').trim();
      const colon = findTopLevelChar(s, ':');
      if (colon > 0) s = s.slice(0, colon).trim();
      const name = (s.match(/^([A-Za-z_]\w*)/) || [])[1];
      return name ? { name, typeHint: null, defaultValue: null } : null;
    }

    if (langId === 'javascript' || langId === 'typescript') {
      s = s.replace(/^\.\.\./, '').trim();
      if (s.startsWith('{') || s.startsWith('[')) return null;
      const colon = findTopLevelChar(s, ':');
      if (colon > 0) s = s.slice(0, colon).trim();
      const name = (s.match(/^([A-Za-z_$][\w$]*)/) || [])[1];
      return name ? { name, typeHint: null, defaultValue: null } : null;
    }

    if (langId === 'go') {
      const parts = s.split(/\s+/);
      if (parts.length === 1) return { name: parts[0].replace(/^\*/, ''), typeHint: null };
      return { name: parts[0].replace(/^\*/, ''), typeHint: parts.slice(1).join(' ') };
    }

    if (langId === 'rust' || langId === 'swift' || langId === 'kotlin' || langId === 'scala' || langId === 'dart') {
      const colon = findTopLevelChar(s, ':');
      const head = colon > 0 ? s.slice(0, colon) : s;
      const name = (head.match(/([A-Za-z_$][\w$]*)\s*$/) || [])[1];
      return name ? { name, typeHint: colon > 0 ? s.slice(colon + 1).trim() : null } : null;
    }

    if (langId === 'c' || langId === 'cpp' || langId === 'java' || langId === 'csharp') {
      const cleaned = s.replace(/\[\s*\]/g, '[]');
      const m = cleaned.match(/([A-Za-z_$][\w$]*)\s*$/);
      return m ? { name: m[1], typeHint: cleaned.slice(0, m.index).trim() || null } : null;
    }

    if (langId === 'php' || langId === 'ruby' || langId === 'lua' || langId === 'shell') {
      const m = s.match(/^([A-Za-z_$][\w$]*)/);
      return m ? { name: m[1] } : null;
    }

    const m = s.match(/^([A-Za-z_$][\w$]*)/);
    return m ? { name: m[1] } : null;
  }

  function parseParams(text, langId) {
    return splitTopLevel(text || '', ',').map((p) => parseParam(p, langId)).filter(Boolean);
  }

  function computeLineStarts(code) {
    const starts = [0];
    for (let i = 0; i < code.length; i++) if (code[i] === '\n') starts.push(i + 1);
    return starts;
  }

  function lineOfIndex(starts, index) {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  // 匹配从 openIndex 的 { 开始的右花括号，跳过字符串与注释
  function matchBrace(code, openIndex) {
    let i = openIndex;
    let depth = 0;
    let state = null;
    while (i < code.length) {
      const ch = code[i];
      const next = code[i + 1];
      if (state) {
        if (state === 'line') {
          if (ch === '\n') state = null;
          i++;
          continue;
        }
        if (state === 'block') {
          if (ch === '*' && next === '/') { state = null; i += 2; continue; }
          i++;
          continue;
        }
        if (ch === '\\') { i += 2; continue; }
        if (ch === state) state = null;
        if (state === '`' && ch === '$' && next === '{') {
          // 模板字符串插值：粗略跳过到匹配的 }
          let d = 1;
          i += 2;
          while (i < code.length && d > 0) {
            if (code[i] === '{') d++;
            else if (code[i] === '}') d--;
            i++;
          }
          continue;
        }
        i++;
        continue;
      }
      if (ch === '/' && next === '/') { state = 'line'; i += 2; continue; }
      if (ch === '/' && next === '*') { state = 'block'; i += 2; continue; }
      if (ch === '"' || ch === "'" || ch === '`') { state = ch; i++; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) return i;
      }
      i++;
    }
    return code.length - 1;
  }

  function findBlockEnd(code, starts, lineIdx, lineText) {
    const line = lineText;
    let open = line.indexOf('{');
    let searchFrom = starts[lineIdx];
    if (open < 0) {
      // 花括号可能在下一行
      let idx = lineIdx + 1;
      while (idx < lineIdx + 3 && idx < starts.length) {
        if (code.slice(starts[idx], starts[idx] + 200).includes('{')) {
          searchFrom = starts[idx];
          open = code.indexOf('{', searchFrom);
          break;
        }
        idx++;
      }
    }
    if (open < 0) return lineIdx + 1;
    const absolute = /^[^\n]*\{/.test(line) ? starts[lineIdx] + line.indexOf('{') : open;
    const endIdx = matchBrace(code, absolute);
    return lineOfIndex(starts, endIdx);
  }

  function indentOf(line) {
    const m = line.match(/^[ \t]*/)[0];
    let n = 0;
    for (const ch of m) n += ch === '\t' ? 4 : 1;
    return n;
  }

  function pythonEnd(lines, startIdx, indent) {
    for (let i = startIdx + 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      if (indentOf(line) <= indent) return i;
    }
    return lines.length;
  }

  function trimEndLine(lines, startIdx) {
    let end = lines.length;
    while (end > startIdx + 1 && !lines[end - 1].trim()) end--;
    return end;
  }

  function stripCodeForCalls(line) {
    return line
      .replace(/\/\/.*$/, '')
      .replace(/#(?![a-fA-F0-9]{3,8}\b).*$/, '')
      .replace(/'(?:\\.|[^'\\])*'/g, "''")
      .replace(/"(?:\\.|[^"\\])*"/g, '""')
      .replace(/`(?:\\.|[^`\\])*`/g, '``');
  }

  function extractCallNames(line, moduleName) {
    const cleaned = stripCodeForCalls(line);
    const re = /([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*\(/g;
    const names = [];
    let m;
    while ((m = re.exec(cleaned)) !== null) {
      const raw = m[1].replace(/\s+/g, '');
      const name = raw.split('.').pop();
      if (!name || CONTROL.has(name) || DECL.has(name)) continue;
      if (raw === moduleName) continue;
      if (/^\d/.test(name)) continue;
      names.push({ raw, name });
    }
    return names;
  }

  function extractVariables(lines, startLine, endLine, langId, params) {
    const out = [];
    const seen = new Set();
    const paramNames = new Set((params || []).map((p) => p.name));
    const push = (name, lineNo, expr) => {
      if (!name || seen.has(name)) return;
      if (name === 'self' || name === 'this' || name === 'super') return;
      seen.add(name);
      out.push({ name, line: lineNo, expr: (expr || '').trim().slice(0, 80), isParam: paramNames.has(name) });
    };

    for (let i = startLine; i < endLine; i++) {
      const line = lines[i];
      if (!line || !line.trim()) continue;
      const ln = i + 1;
      let m;
      if (langId === 'python') {
        if ((m = line.match(/^\s*([A-Za-z_]\w*)\s*(?:[-+*/%]|\/\/|\*\*)?=(?!=)\s*(.+)$/))) {
          push(m[1], ln, m[2]);
          continue;
        }
        if ((m = line.match(/^\s*for\s+([A-Za-z_]\w*)\s+in\s+(.+?):/))) { push(m[1], ln, '循环变量：' + m[2]); continue; }
        if ((m = line.match(/\bwith\b.*\bas\s+([A-Za-z_]\w*)\s*:/))) { push(m[1], ln, '上下文管理器'); continue; }
      } else if (langId === 'javascript' || langId === 'typescript') {
        if ((m = line.match(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(.+)$/))) { push(m[1], ln, m[2]); continue; }
        if ((m = line.match(/\bfor\s*\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s+(?:of|in)\s+(.+?)\)/))) { push(m[1], ln, '循环变量：' + m[2]); continue; }
      } else if (langId === 'go') {
        if ((m = line.match(/^\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)+)\s*=\s*(.+)$/))) {
          for (const nm of m[1].split(',')) push(nm.trim(), ln, m[2]);
          continue;
        }
        if ((m = line.match(/\b([A-Za-z_]\w*)\s*:=\s*(.+)$/))) { push(m[1], ln, m[2]); continue; }
        if ((m = line.match(/\bvar\s+([A-Za-z_]\w*)\s*(?:[A-Za-z_][\w.\[\]*]*)?\s*=\s*(.+)$/))) { push(m[1], ln, m[2]); continue; }
      } else if (langId === 'rust') {
        if ((m = line.match(/\blet\s+(?:mut\s+)?([A-Za-z_]\w*)\s*(?::[^=]+)?=\s*(.+)$/))) { push(m[1], ln, m[2]); continue; }
      } else if (langId === 'php') {
        if ((m = line.match(/^\s*\$([A-Za-z_]\w*)\s*=\s*(.+)$/))) { push(m[1], ln, m[2]); continue; }
      } else if (langId === 'ruby') {
        if ((m = line.match(/^\s*([a-z_]\w*)\s*=\s*(.+)$/))) { push(m[1], ln, m[2]); continue; }
      } else if (langId === 'swift' || langId === 'kotlin') {
        if ((m = line.match(/\b(?:let|var|val)\s+([A-Za-z_]\w*)\s*(?::[^=]+)?=\s*(.+)$/))) { push(m[1], ln, m[2]); continue; }
      } else if (langId === 'java' || langId === 'csharp' || langId === 'c' || langId === 'cpp' || langId === 'dart' || langId === 'scala') {
        if ((m = line.match(/^\s*(?:final\s+|const\s+|val\s+|var\s+)?[A-Za-z_$][\w$<>\[\],.?*&]*(?:\s+[A-Za-z_$][\w$<>\[\],.?*&]*)*\s+([A-Za-z_$][\w$]*)\s*=\s*(.+);\s*$/))) {
          const name = m[1];
          if (!CONTROL.has(name) && !DECL.has(name)) push(name, ln, m[2]);
          continue;
        }
      }
    }
    return out;
  }

  function makeCall(langId, name, raw, line, moduleName, knownModules) {
    const info = B.getBuiltin(langId, raw) || B.getBuiltin(langId, name);
    let kind = 'unknown';
    if (info && raw.includes('.')) kind = info.kind;
    else if (knownModules.has(name)) kind = 'user';
    else if (info) kind = info.kind;
    else if (raw.includes('.')) kind = 'library';
    return {
      name,
      raw,
      line,
      kind,
      desc: info ? info.desc : '',
      params: info ? info.params : [],
      returns: info ? info.returns : '',
      sig: info ? info.sig : '',
    };
  }

  function attachCalls(lines, startLine, endLine, langId, moduleName, knownModules) {
    const found = [];
    const seen = new Set();
    for (let i = startLine; i < endLine; i++) {
      const line = lines[i];
      if (!line || !line.trim()) continue;
      if (i === startLine - 1) continue; // 跳过函数签名本身
      if (langId === 'cpp') {
        if (/\bstd::cout\b|\bcout\s*<</.test(line) && !seen.has('std::cout')) {
          seen.add('std::cout');
          found.push(makeCall(langId, 'std::cout', 'std::cout', i + 1, moduleName, knownModules));
        }
        if (/\bstd::cin\b|\bcin\s*>>/.test(line) && !seen.has('std::cin')) {
          seen.add('std::cin');
          found.push(makeCall(langId, 'std::cin', 'std::cin', i + 1, moduleName, knownModules));
        }
      }
      for (const { raw, name } of extractCallNames(line, moduleName)) {
        if (seen.has(raw)) continue;
        seen.add(raw);
        found.push(makeCall(langId, name, raw, i + 1, moduleName, knownModules));
        if (found.length >= 60) return found;
      }
    }
    return found;
  }

  const VERBS = [
    ['sort', '对数据进行排序'], ['search', '查找目标数据'], ['find', '查找目标数据'],
    ['calc', '进行计算'], ['compute', '进行计算'], ['sum', '求和统计'], ['count', '计数统计'],
    ['print', '输出结果'], ['read', '读取数据'], ['write', '写入数据'], ['load', '加载数据'],
    ['save', '保存数据'], ['parse', '解析内容'], ['format', '格式化内容'], ['check', '检查条件'],
    ['validate', '校验数据'], ['convert', '转换数据'], ['build', '构建结果'], ['init', '完成初始化'],
    ['render', '渲染界面'], ['handle', '处理事件'], ['solve', '求解问题'], ['dfs', '进行深度优先遍历'],
    ['bfs', '进行广度优先遍历'], ['main', '作为程序入口'], ['test', '执行测试'], ['run', '执行主流程'],
    ['update', '更新数据'], ['add', '添加数据'], ['remove', '删除数据'], ['delete', '删除数据'],
    ['get', '获取数据'], ['set', '设置数据'], ['create', '创建对象'], ['make', '构造数据'],
    ['draw', '绘制内容'], ['merge', '合并数据'], ['swap', '交换数据'], ['reverse', '反转数据'],
    ['traverse', '遍历数据'], ['visit', '访问节点'], ['insert', '插入数据'], ['push', '添加元素'],
    ['pop', '弹出元素'], ['filter', '过滤数据'], ['map', '映射转换'],
  ];

  function inferPurpose(module, langName) {
    const lower = module.name.toLowerCase();
    for (const [key, text] of VERBS) {
      if (lower === key || lower.startsWith(key) || lower.includes('_' + key) || lower.includes(key + '_')) {
        return `该${module.kind === 'class' ? '类' : '函数'}主要用于${text}。`;
      }
    }
    if (module.kind === 'class') return '该类封装了一组相关的数据与操作。';
    if (module.name === 'main') return '该函数是程序入口，负责组织并启动主要流程。';
    return `该函数把一段${langName}逻辑封装起来，便于复用与阅读。`;
  }

  function guessParamDesc(name) {
    const s = String(name || '').toLowerCase();
    const hint = (text) => `${text}（按参数名推测，配置 AI 可获得准确说明）`;
    if (/(?:^|_)(?:arr|nums|array|list|items|values|data|seq)$/.test(s) || /(?:array|list|items)$/.test(s)) return hint('待处理的序列 / 列表');
    if (/(?:target|goal|need)$/.test(s)) return hint('要查找或匹配的目标值');
    if (/(?:^|_)(?:key)$/.test(s) || s === 'k') return hint('用作索引的键');
    if (/(?:^|_)(?:count|size|len|length|total|num)$/.test(s) || s === 'n') return hint('数量或规模');
    if (/(?:^|_)(?:idx|index|pos|position)$/.test(s) || /^[ij]$/.test(s)) return hint('下标 / 位置');
    if (/(?:^|_)(?:text|str|string|msg|message|s)$/.test(s)) return hint('文本内容');
    if (/(?:fn|func|callback|cb|predicate|compare|comparator)$/.test(s)) return hint('回调函数');
    if (/(?:left|right|low|high|start|end|lo|hi|begin)$/.test(s)) return hint('区间边界');
    if (/(?:flag|found|ok|valid|swapped)$/.test(s)) return hint('布尔标志');
    if (/(?:result|res|ret|output|out)$/.test(s)) return hint('保存结果的变量');
    return '';
  }

  function buildSummary(langName, modules, metrics) {    const fns = modules.filter((m) => m.kind === 'function' || m.kind === 'method').length;
    const classes = modules.filter((m) => m.kind === 'class').length;
    let text = `这是一段 ${langName} 代码，共 ${metrics.totalLines} 行`;
    if (classes) text += `，包含 ${classes} 个类`;
    if (fns) text += `${classes ? '、' : '，包含 '}${fns} 个函数`;
    text += '。';
    if (!fns && !classes) text += '代码以顶层语句的形式顺序执行。';
    return text;
  }

  function finalize(code, langId, modules, metrics) {
    const lines = code.split('\n');
    const known = new Set(modules.map((m) => m.name));
    modules.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
    modules.forEach((m, i) => {
      m.id = 'm' + i;
      m.startLine = Math.max(1, Math.min(m.startLine, lines.length));
      m.endLine = Math.max(m.startLine, Math.min(m.endLine, lines.length));
      m.kind = m.kind || 'function';
      m.owner = m.owner || null;
      m.params = m.params || [];
      m.variables = m.variables || [];
      m.calls = m.calls || [];
      for (const p of m.params) {
        if (!p.desc) {
          const guess = guessParamDesc(p.name);
          if (guess) p.desc = guess;
        }
      }
      m.purpose = m.purpose || inferPurpose(m, L.langMeta(langId).name);
      m.returns = m.returns || '';
      m.flow = m.flow || [];
      m.ai = false;
      m.lineCount = m.endLine - m.startLine + 1;
    });

    // 类内的函数归属到类
    const classes = modules.filter((m) => m.kind === 'class');
    for (const m of modules) {
      if (m.kind === 'function') {
        const owner = classes.find((c) => c.startLine < m.startLine && c.endLine >= m.endLine);
        if (owner) {
          m.kind = 'method';
          m.owner = owner.name;
        }
      }
    }

    // 去掉完全重复的条目
    const dedup = [];
    const seen = new Set();
    for (const m of modules) {
      const key = `${m.kind}:${m.name}:${m.startLine}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (m.kind !== 'class' && m.endLine > m.startLine + 400) m.endLine = m.startLine + 400;
      dedup.push(m);
    }

    let summary = buildSummary(L.langMeta(langId).name, dedup, metrics);
    return { language: langId, languageName: L.langMeta(langId).name, modules: dedup, summary, metrics };
  }

  // -------------------------------------------------------------------------
  // Python
  // -------------------------------------------------------------------------
  function analyzePython(code, lines) {
    const modules = [];
    const defRe = /^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^()]*)\)\s*(?:->\s*[^:]+)?\s*:/;
    const classRe = /^(\s*)class\s+([A-Za-z_]\w*)\s*(?:\(([^()]*)\))?\s*:/;

    const classRanges = [];
    lines.forEach((line, idx) => {
      const m = line.match(classRe);
      if (!m) return;
      const indent = indentOf(line);
      const end = pythonEnd(lines, idx, indent);
      classRanges.push({ name: m[2], startLine: idx + 1, endLine: end });
      modules.push({
        name: m[2],
        kind: 'class',
        startLine: idx + 1,
        endLine: end,
        params: parseParams(m[3] || '', 'python'),
        variables: [],
        calls: [],
        owner: null,
      });
    });

    lines.forEach((line, idx) => {
      const m = line.match(defRe);
      if (!m) return;
      const indent = indentOf(line);
      const end = pythonEnd(lines, idx, indent);
      modules.push({
        name: m[2],
        kind: 'function',
        startLine: idx + 1,
        endLine: end,
        params: parseParams(m[3], 'python'),
        variables: [],
        calls: [],
        owner: null,
      });
    });

    const known = new Set(modules.map((m) => m.name));
    for (const mod of modules) {
      mod.variables = extractVariables(lines, mod.startLine, mod.endLine, 'python', mod.params);
      mod.calls = attachCalls(lines, mod.startLine, mod.endLine, 'python', mod.name, known);
      const cls = classRanges.find((c) => c.startLine < mod.startLine && c.endLine >= mod.endLine);
      if (cls && mod.kind === 'function') { mod.kind = 'method'; mod.owner = cls.name; }
    }
    return modules;
  }

  // -------------------------------------------------------------------------
  // JavaScript / TypeScript
  // -------------------------------------------------------------------------
  function analyzeJS(code, lines, langId) {
    const starts = computeLineStarts(code);
    const modules = [];
    const classRanges = [];

    lines.forEach((line, idx) => {
      const cm = line.match(/^\s*(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/);
      if (cm) {
        const end = findBlockEnd(code, starts, idx, line);
        classRanges.push({ name: cm[1], startLine: idx + 1, endLine: end });
        modules.push({ name: cm[1], kind: 'class', startLine: idx + 1, endLine: end, params: [], variables: [], calls: [], owner: null });
      }
    });

    lines.forEach((line, idx) => {
      const ln = idx + 1;
      let m;
      let paramsText = '';
      let name = '';
      let kind = 'function';

      if ((m = line.match(/^\s*(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/))) {
        name = m[1];
        paramsText = m[2];
      } else if ((m = line.match(/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\s*\*?\s*)?\(([^)]*)\)\s*=>/))) {
        name = m[1];
        paramsText = m[2];
      } else if ((m = line.match(/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?function\s*\*?\s*\(([^)]*)\)/))) {
        name = m[1];
        paramsText = m[2];
      } else {
        const inClass = classRanges.find((c) => c.startLine < ln && c.endLine >= ln);
        if (inClass) {
          const mm = line.match(/^\s*(?:public\s+|private\s+|protected\s+|static\s+|async\s+|readonly\s+|get\s+|set\s+|\*\s*)*([A-Za-z_$][\w$]*)\s*\(([^()]*)\)\s*(?::\s*[^{]+)?\{/);
          if (mm && !CONTROL.has(mm[1])) {
            name = mm[1];
            paramsText = mm[2];
            kind = 'method';
          }
        }
      }

      if (!name) return;
      if (CONTROL.has(name)) return;
      if (modules.some((x) => x.startLine === ln && x.name === name)) return;
      const end = findBlockEnd(code, starts, idx, line);
      modules.push({
        name,
        kind,
        startLine: ln,
        endLine: end,
        params: parseParams(paramsText, langId),
        variables: [],
        calls: [],
        owner: null,
      });
    });

    const known = new Set(modules.map((m) => m.name));
    for (const mod of modules) {
      if (mod.kind === 'class') continue;
      mod.variables = extractVariables(lines, mod.startLine, mod.endLine, langId, mod.params);
      mod.calls = attachCalls(lines, mod.startLine, mod.endLine, langId, mod.name, known);
      const cls = classRanges.find((c) => c.startLine < mod.startLine && c.endLine >= mod.endLine);
      if (cls) { mod.kind = 'method'; mod.owner = cls.name; }
    }
    return modules;
  }

  // -------------------------------------------------------------------------
  // 花括号系语言：Java / C / C++ / C# / Go / Rust / Swift / Kotlin / Dart / PHP
  // -------------------------------------------------------------------------
  function analyzeBrace(code, lines, langId) {
    const starts = computeLineStarts(code);
    const modules = [];
    const classRanges = [];

    lines.forEach((line, idx) => {
      const cm =
        line.match(/^\s*(?:(?:public|private|protected|internal|open|sealed|abstract|final|static|partial|export|default)\s+)*(?:class|struct|interface|enum|record|object)\s+([A-Za-z_]\w*)/) ||
        line.match(/^\s*object\s+([A-Za-z_]\w*)/);
      if (!cm) return;
      if (!line.includes('{')) return;
      const end = findBlockEnd(code, starts, idx, line);
      classRanges.push({ name: cm[1], startLine: idx + 1, endLine: end });
      modules.push({ name: cm[1], kind: 'class', startLine: idx + 1, endLine: end, params: [], variables: [], calls: [], owner: null });
    });

    lines.forEach((line, idx) => {
      const ln = idx + 1;
      if (!line.includes('(') || !line.includes('{')) return;
      if (line.trim().startsWith('//') || line.trim().startsWith('*')) return;
      let m;
      let name = '';
      let paramsText = '';
      let owner = null;

      if (langId === 'go') {
        if ((m = line.match(/^\s*func\s+(?:\(\s*\w+\s+\*?([A-Za-z_]\w*)\s*\)\s*)?([A-Za-z_]\w*)\s*\(([^)]*)\)/))) {
          owner = m[1] || null;
          name = m[2];
          paramsText = m[3];
        }
      } else if (langId === 'rust') {
        if ((m = line.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?fn\s+([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/))) {
          name = m[1];
          paramsText = m[2];
        }
      } else if (langId === 'swift') {
        if ((m = line.match(/^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|internal|open|fileprivate|static|class|override|mutating|nonmutating|async|throws|rethrows|final|required|convenience)\s+)*func\s+([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/))) {
          name = m[1];
          paramsText = m[2];
        }
      } else if (langId === 'kotlin') {
        if ((m = line.match(/^\s*(?:(?:public|private|protected|internal|open|override|suspend|inline|operator|tailrec|external|actual|expect|abstract|final)\s+)*fun\s+(?:<[^>]*>\s*)?(?:[A-Za-z_][\w.<>?]*\.)?([A-Za-z_]\w*)\s*\(([^)]*)\)/))) {
          name = m[1];
          paramsText = m[2];
        }
      } else if (langId === 'php') {
        if ((m = line.match(/^\s*(?:(?:public|private|protected|static|final|abstract)\s+)*function\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/))) {
          name = m[1];
          paramsText = m[2];
        }
      } else if (langId === 'dart' || langId === 'scala' || langId === 'java' || langId === 'csharp' || langId === 'c' || langId === 'cpp') {
        // 构造函数：ClassName(...) { / ClassName(...) : init(...) {
        const inClass = classRanges.find((c) => c.startLine < ln && c.endLine >= ln);
        if (inClass) {
          const ctor = new RegExp('^\\s*(?:public|private|protected|internal)?\\s*' + inClass.name.replace(/[$]/g, '\\$&') + '\\s*\\(([^)]*)\\)\\s*(?::[^{]*)?\\{');
          if (ctor.test(line)) {
            name = inClass.name;
            paramsText = (line.match(/\(([^)]*)\)/) || [])[1] || '';
            owner = inClass.name;
          }
        }
        if (!name) {
          const mm = line.match(/^\s*(?:(?:public|private|protected|internal|static|final|abstract|synchronized|native|default|sealed|partial|virtual|override|async|extern|constexpr|inline|suspend|open|operator|unsafe|const)\s+)*(?:[A-Za-z_$][\w$<>\[\],.?*&:]*\s+)+([A-Za-z_$][\w$]*)\s*\(([^;{}]*)\)\s*(?:const|noexcept|override|final|throws\s+[^{]+)?\{/);
          if (mm) {
            name = mm[1];
            paramsText = mm[2];
          }
        }
      }

      if (!name || CONTROL.has(name) || DECL.has(name)) return;
      if (!line.includes('{')) return;
      const end = findBlockEnd(code, starts, idx, line);
      if (modules.some((x) => x.startLine === ln && x.name === name)) return;
      modules.push({
        name,
        kind: 'function',
        startLine: ln,
        endLine: end,
        params: parseParams(paramsText, langId),
        variables: [],
        calls: [],
        owner,
      });
    });

    const known = new Set(modules.map((m) => m.name));
    for (const mod of modules) {
      if (mod.kind === 'class') continue;
      mod.variables = extractVariables(lines, mod.startLine, mod.endLine, langId, mod.params);
      mod.calls = attachCalls(lines, mod.startLine, mod.endLine, langId, mod.name, known);
      if (!mod.owner) {
        const cls = classRanges.find((c) => c.startLine < mod.startLine && c.endLine >= mod.endLine);
        if (cls) { mod.kind = 'method'; mod.owner = cls.name; }
      } else {
        mod.kind = 'method';
      }
    }
    return modules;
  }

  // -------------------------------------------------------------------------
  // Ruby / Lua / Shell（按 end 或花括号）
  // -------------------------------------------------------------------------
  function analyzeEndLang(code, lines, langId) {
    const starts = computeLineStarts(code);
    const modules = [];
    const re = langId === 'ruby'
      ? /^(\s*)def\s+(?:self\.)?([A-Za-z_]\w*[?!=]?)\s*(?:\(([^)]*)\))?/
      : /^(\s*)(?:local\s+)?function\s+([A-Za-z_][\w.:]*)\s*\(([^)]*)\)/;
    lines.forEach((line, idx) => {
      const m = line.match(re);
      if (!m) return;
      const indent = indentOf(line);
      let end = lines.length;
      for (let i = idx + 1; i < lines.length; i++) {
        if (new RegExp('^\\s{0,' + (indent + 2) + '}end\\b').test(lines[i])) { end = i + 1; break; }
      }
      modules.push({
        name: m[2],
        kind: 'function',
        startLine: idx + 1,
        endLine: end,
        params: parseParams(m[3] || '', langId),
        variables: [],
        calls: [],
        owner: null,
      });
    });
    const known = new Set(modules.map((m) => m.name));
    for (const mod of modules) {
      mod.variables = extractVariables(lines, mod.startLine, mod.endLine, langId, mod.params);
      mod.calls = attachCalls(lines, mod.startLine, mod.endLine, langId, mod.name, known);
    }
    return modules;
  }

  function analyzeShell(code, lines) {
    const starts = computeLineStarts(code);
    const modules = [];
    lines.forEach((line, idx) => {
      const m = line.match(/^\s*(?:function\s+)?([A-Za-z_]\w*)\s*\(\)\s*\{/);
      if (!m) return;
      const end = findBlockEnd(code, starts, idx, line);
      modules.push({
        name: m[1], kind: 'function', startLine: idx + 1, endLine: end,
        params: [], variables: [], calls: [], owner: null,
      });
    });
    const known = new Set(modules.map((m) => m.name));
    for (const mod of modules) {
      mod.variables = extractVariables(lines, mod.startLine, mod.endLine, 'shell', mod.params);
      mod.calls = attachCalls(lines, mod.startLine, mod.endLine, 'shell', mod.name, known);
    }
    return modules;
  }

  // -------------------------------------------------------------------------
  function analyze(code, explicitLang) {
    const normalized = String(code || '').replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');
    const detected = explicitLang && explicitLang !== 'auto' ? null : L.detect(normalized);
    const langId = explicitLang && explicitLang !== 'auto' ? explicitLang : detected.id;
    const meta = L.langMeta(langId);

    let modules = [];
    if (langId === 'python') modules = analyzePython(normalized, lines);
    else if (langId === 'javascript' || langId === 'typescript') modules = analyzeJS(normalized, lines, langId);
    else if (['java', 'c', 'cpp', 'csharp', 'go', 'rust', 'swift', 'kotlin', 'dart', 'scala', 'php'].includes(langId)) modules = analyzeBrace(normalized, lines, langId);
    else if (langId === 'ruby' || langId === 'lua') modules = analyzeEndLang(normalized, lines, langId);
    else if (langId === 'shell') modules = analyzeShell(normalized, lines);

    const commentLines = lines.filter((l) => /^\s*(?:\/\/|#|\/\*|\*|--|<!--)/.test(l)).length;
    const codeLines = lines.filter((l) => l.trim()).length;

    if (!modules.length) {
      const single = {
        name: '整体代码', kind: 'block', startLine: 1, endLine: Math.max(1, lines.length),
        params: [], variables: [], calls: [], owner: null, purpose: '这是代码的顶层部分，按顺序执行主要逻辑。',
      };
      const known = new Set([single.name]);
      single.variables = extractVariables(lines, 1, lines.length, langId, []);
      single.calls = attachCalls(lines, 1, lines.length, langId, single.name, known);
      modules = [single];
    }

    const metrics = {
      totalLines: lines.length,
      codeLines,
      commentLines,
      functions: modules.filter((m) => m.kind === 'function' || m.kind === 'method').length,
      classes: modules.filter((m) => m.kind === 'class').length,
    };
    const result = finalize(normalized, langId, modules, metrics);
    result.detected = detected;
    result.confidence = explicitLang && explicitLang !== 'auto' ? 1 : detected.confidence;
    result.lines = lines;
    return result;
  }

  function mergeAI(analysis, ai) {
    if (!ai || typeof ai !== 'object') return analysis;
    if (typeof ai.summary === 'string' && ai.summary.trim()) analysis.summary = ai.summary.trim();
    if (Array.isArray(ai.concepts)) analysis.concepts = ai.concepts.filter((x) => typeof x === 'string').slice(0, 12);
    if (Array.isArray(ai.notes)) analysis.notes = ai.notes.filter((x) => typeof x === 'string').slice(0, 10);
    analysis.ai = true;

    const aiModules = Array.isArray(ai.modules) ? ai.modules : [];
    for (const mod of analysis.modules) {
      const idx = analysis.modules.indexOf(mod);
      let detail = aiModules.find((x) => Number(x.index) === idx);
      if (!detail) detail = aiModules.find((x) => x && x.name && x.name.toLowerCase() === mod.name.toLowerCase());
      if (!detail) continue;
      if (detail.purpose) mod.purpose = String(detail.purpose);
      if (detail.returns) mod.returns = String(detail.returns);
      if (Array.isArray(detail.flow)) mod.flow = detail.flow.filter((x) => typeof x === 'string').slice(0, 12);

      if (Array.isArray(detail.params)) {
        for (const p of mod.params) {
          const hit = detail.params.find((x) => x && String(x.name || '').replace(/^\*+/, '') === p.name);
          if (hit) { p.desc = String(hit.desc || ''); p.type = hit.type ? String(hit.type) : p.typeHint || ''; }
        }
        for (const hit of detail.params) {
          const nm = String((hit && hit.name) || '').replace(/^\*+/, '');
          if (!nm) continue;
          if (!mod.params.some((p) => p.name === nm)) {
            mod.params.push({ name: nm, desc: String(hit.desc || ''), type: String(hit.type || ''), aiOnly: true });
          }
        }
      }

      if (Array.isArray(detail.variables)) {
        for (const v of mod.variables) {
          const hit = detail.variables.find((x) => x && String(x.name || '') === v.name);
          if (hit) v.desc = String(hit.desc || '');
        }
        for (const hit of detail.variables) {
          const nm = String((hit && hit.name) || '');
          if (!nm) continue;
          if (!mod.variables.some((v) => v.name === nm)) {
            mod.variables.push({ name: nm, desc: String(hit.desc || ''), line: 0, expr: '', aiOnly: true });
          }
        }
      }

      if (Array.isArray(detail.calls)) {
        for (const c of detail.calls) {
          if (!c || !c.name) continue;
          const nm = String(c.name).replace(/\s+/g, '');
          let target = mod.calls.find((x) => x.name === nm || x.raw === nm || x.raw === c.name);
          if (!target) {
            target = {
              name: nm.split('.').pop(), raw: nm, line: 0, kind: 'library',
              desc: '', params: [], returns: '', sig: '',
            };
            mod.calls.push(target);
          }
          if (c.desc) target.desc = String(c.desc);
          if (c.kind && ['builtin', 'library', 'user', 'unknown'].includes(c.kind)) target.kind = c.kind;
          if (c.returns) target.returns = String(c.returns);
          if (Array.isArray(c.params)) {
            target.params = c.params
              .filter((p) => p && p.name)
              .map((p) => ({ name: String(p.name), desc: String(p.desc || '') }));
          }
        }
      }
      mod.ai = true;
    }
    return analysis;
  }

  function getModuleAtLine(analysis, line) {
    if (!analysis) return null;
    const hits = analysis.modules.filter((m) => m.kind !== 'class' && m.startLine <= line && m.endLine >= line);
    if (!hits.length) {
      const cls = analysis.modules.find((m) => m.kind === 'class' && m.startLine <= line && m.endLine >= line);
      return cls || null;
    }
    hits.sort((a, b) => (a.endLine - a.startLine) - (b.endLine - b.startLine));
    return hits[0];
  }

  window.CodeLensAnalyze = { analyze, mergeAI, getModuleAtLine, splitTopLevel, parseParams };
})();

