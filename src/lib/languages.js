/* 码镜 CodeLens · 语言定义与识别（本地启发式，无需联网） */
(function () {
  'use strict';

  const LANGUAGES = [
    {
      id: 'python', name: 'Python', hljs: 'python', color: '#4b8bbe', ext: ['py', 'pyw'],
      patterns: [
        [/^#!.*\bpython/im, 8],
        [/^\s*(?:async\s+)?def\s+\w+\s*\([^)]*\)\s*(?:->[^:]+)?:/m, 9],
        [/^\s*class\s+\w+\s*(?:\([^)]*\))?\s*:/m, 6],
        [/\bself\./g, 4],
        [/^\s*(?:from\s+[\w.]+\s+)?import\s+[\w.]+/m, 5],
        [/\bprint\s*\(/g, 2],
        [/^\s*if\s+__name__\s*==\s*['"]__main__['"]\s*:/m, 10],
        [/\bNone\b|\bTrue\b|\bFalse\b/g, 3],
        [/^\s*#.*$/gm, 1],
        [/\bf["']/g, 2],
      ],
    },
    {
      id: 'javascript', name: 'JavaScript', hljs: 'javascript', color: '#f1e05a', ext: ['js', 'mjs', 'cjs', 'jsx'],
      patterns: [
        [/\bfunction\s+\w+\s*\(/g, 3],
        [/\b(?:const|let|var)\s+[\w$]+\s*=/g, 4],
        [/=>/g, 3],
        [/\bconsole\.\w+\s*\(/g, 6],
        [/\b(?:document|window)\./g, 5],
        [/\brequire\s*\(\s*['"]/g, 6],
        [/\bmodule\.exports\b/g, 6],
        [/\bexport\s+(?:default|const|function|class)\b/g, 4],
        [/\b(?:async|await)\b/g, 2],
        [/===|!==/g, 3],
        [/\baddEventListener\s*\(/g, 5],
      ],
    },
    {
      id: 'typescript', name: 'TypeScript', hljs: 'typescript', color: '#3178c6', ext: ['ts', 'tsx'],
      patterns: [
        [/\binterface\s+\w+\s*(?:extends[^{]+)?\{/g, 7],
        [/\btype\s+\w+\s*=\s*[^;]+;/g, 6],
        [/\benum\s+\w+\s*\{/g, 5],
        [/\b(?:public|private|protected|readonly)\s+\w+[:?]/g, 4],
        [/:\s*(?:string|number|boolean|void|any|unknown|never)\b/g, 5],
        [/\bimport\s+type\b/g, 6],
        [/\bas\s+(?:const|string|number)\b/g, 5],
        [/\b(?:const|let|var)\s+\w+\s*:\s*\w+/g, 5],
        [/=>/g, 1],
        [/\bfunction\s+\w+\s*</g, 3],
      ],
    },
    {
      id: 'java', name: 'Java', hljs: 'java', color: '#b07219', ext: ['java'],
      patterns: [
        [/\bpublic\s+(?:final\s+)?class\s+\w+/g, 8],
        [/\bimport\s+java\./g, 8],
        [/\bSystem\.out\.print/g, 8],
        [/\bpublic\s+static\s+void\s+main\s*\(\s*String\s*\[\s*\]/g, 12],
        [/\bprivate\s+static\s+final\b/g, 4],
        [/\bArrayList\s*<|\bHashMap\s*</g, 6],
        [/\b@Override\b/g, 6],
        [/\bnew\s+[A-Z]\w*\s*\(/g, 2],
        [/\bpackage\s+[\w.]+\s*;/g, 6],
      ],
    },
    {
      id: 'c', name: 'C', hljs: 'c', color: '#555555', ext: ['c', 'h'],
      patterns: [
        [/#include\s*<\s*(?:stdio|stdlib|string|math|stdint)\.h\s*>/g, 10],
        [/\bprintf\s*\(/g, 6],
        [/\bscanf\s*\(/g, 8],
        [/\bint\s+main\s*\(/g, 8],
        [/\bmalloc\s*\(|\bfree\s*\(/g, 5],
        [/\bstruct\s+\w+\s*\{/g, 3],
        [/\bsizeof\s*\(/g, 2],
        [/#include\s*</g, 4],
      ],
    },
    {
      id: 'cpp', name: 'C++', hljs: 'cpp', color: '#f34b7d', ext: ['cpp', 'cc', 'cxx', 'hpp'],
      patterns: [
        [/#include\s*<\s*(?:iostream|vector|string|algorithm|map|unordered_map|set|cmath)\s*>/g, 10],
        [/\bstd::/g, 9],
        [/\bcout\s*<</g, 8],
        [/\bcin\s*>>/g, 8],
        [/\busing\s+namespace\s+std\s*;/g, 10],
        [/\btemplate\s*</g, 5],
        [/\bvector\s*</g, 4],
        [/\bnullptr\b/g, 3],
      ],
    },
    {
      id: 'csharp', name: 'C#', hljs: 'csharp', color: '#178600', ext: ['cs'],
      patterns: [
        [/\busing\s+System(?:\.\w+)*\s*;/g, 10],
        [/\bConsole\.(?:Write|Read)/g, 9],
        [/\bnamespace\s+[\w.]+/g, 7],
        [/\bpublic\s+(?:sealed\s+)?class\s+\w+/g, 5],
        [/\bstatic\s+void\s+Main\s*\(/g, 10],
        [/\b(?:string|int|bool|double)\s*\[\]\s+\w+/g, 3],
        [/\bvar\s+\w+\s*=\s*new\b/g, 4],
        [/\bList\s*<\w+>\s+\w+/g, 5],
        [/\bConsole\.WriteLine\s*\(\s*["'$]/g, 7],
      ],
    },
    {
      id: 'go', name: 'Go', hljs: 'go', color: '#00ADD8', ext: ['go'],
      patterns: [
        [/^\s*package\s+\w+\s*$/m, 10],
        [/\bfunc\s+(?:\([^)]*\)\s*)?\w+\s*\(/g, 9],
        [/\bfmt\.\w+\s*\(/g, 9],
        [/:=/g, 5],
        [/\bimport\s*\(/g, 6],
        [/\bdefer\s+/g, 6],
        [/\bchan\s+/g, 6],
        [/\bgo\s+func\s*\(/g, 7],
      ],
    },
    {
      id: 'rust', name: 'Rust', hljs: 'rust', color: '#dea584', ext: ['rs'],
      patterns: [
        [/\bfn\s+\w+\s*(?:<[^>]*>)?\s*\(/g, 8],
        [/\blet\s+mut\s+/g, 9],
        [/\bprintln!\s*\(/g, 10],
        [/\buse\s+std::/g, 8],
        [/\b(?:Vec|String|HashMap|Option|Result)\s*</g, 4],
        [/\bimpl\s+\w+/g, 6],
        [/\bmatch\s+\w+\s*\{/g, 4],
        [/\bpub\s+fn\b/g, 7],
      ],
    },
    {
      id: 'php', name: 'PHP', hljs: 'php', color: '#4F5D95', ext: ['php'],
      patterns: [
        [/<\?php/g, 15],
        [/\$\w+\s*=/g, 5],
        [/\becho\s+/g, 5],
        [/\bfunction\s+\w+\s*\(\s*\$/g, 7],
        [/\b(?:public|private|protected)\s+function\b/g, 7],
        [/\bforeach\s*\(\s*\$\w+/g, 6],
        [/\b(?:strlen|array_push|json_encode|isset)\s*\(/g, 5],
      ],
    },
    {
      id: 'ruby', name: 'Ruby', hljs: 'ruby', color: '#701516', ext: ['rb'],
      patterns: [
        [/\bdef\s+\w+[?!=]?\s*(?:\([^)]*\))?/g, 6],
        [/\bputs\s+/g, 7],
        [/\bend\s*$/gm, 3],
        [/\brequire\s+['"]/g, 5],
        [/\battr_(?:accessor|reader|writer)\b/g, 8],
        [/\bdo\s*\|\w+\|/g, 5],
        [/\bunless\s+/g, 5],
        [/\bnil\b|\belsif\b/g, 4],
      ],
    },
    {
      id: 'swift', name: 'Swift', hljs: 'swift', color: '#F05138', ext: ['swift'],
      patterns: [
        [/\bimport\s+(?:UIKit|Foundation|SwiftUI)\b/g, 12],
        [/\bfunc\s+\w+\s*\(/g, 6],
        [/\bguard\s+let\b/g, 8],
        [/\bvar\s+\w+\s*:\s*\w+/g, 4],
        [/\b(?:if|guard)\s+let\b/g, 7],
        [/\b@(?:IBOutlet|IBAction|State|Published)\b/g, 9],
        [/\bstruct\s+\w+\s*:\s*(?:View|Codable)\b/g, 8],
      ],
    },
    {
      id: 'kotlin', name: 'Kotlin', hljs: 'kotlin', color: '#A97BFF', ext: ['kt', 'kts'],
      patterns: [
        [/\bfun\s+\w+\s*\(/g, 8],
        [/\bfun\s+main\s*\(/g, 10],
        [/\bval\s+\w+\s*[:=]/g, 5],
        [/\bprintln\s*\(/g, 4],
        [/\b(?:data|sealed)\s+class\b/g, 8],
        [/\bimport\s+kotlinx?\./g, 7],
        [/\?\.|\?:/g, 3],
        [/\bwhen\s*\(/g, 4],
      ],
    },
    {
      id: 'sql', name: 'SQL', hljs: 'sql', color: '#e38c00', ext: ['sql'],
      patterns: [
        [/\bSELECT\b[\s\S]{0,400}?\bFROM\b/gi, 12],
        [/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\b/gi, 8],
        [/\b(?:CREATE|ALTER|DROP)\s+(?:TABLE|VIEW|INDEX|DATABASE)\b/gi, 8],
        [/\bJOIN\b[\s\S]{0,120}?\bON\b/gi, 7],
        [/\bGROUP\s+BY\b|\bORDER\s+BY\b|\bHAVING\b/gi, 5],
        [/\bWHERE\b[\s\S]{0,80}?(?:=|>|<|LIKE|IN)\b/gi, 5],
      ],
    },
    {
      id: 'html', name: 'HTML', hljs: 'xml', color: '#e34c26', ext: ['html', 'htm'],
      patterns: [
        [/<!DOCTYPE\s+html>/i, 15],
        [/<html[\s>]/i, 10],
        [/<(?:div|span|p|body|head|script|style|section|header|footer|a|img|button|ul|li)\b[^>]*>/gi, 3],
        [/<\/[a-z][\w-]*>/gi, 3],
        [/<(?:meta|link|input|br|hr)\b[^>]*\/?>/gi, 2],
      ],
    },
    {
      id: 'css', name: 'CSS', hljs: 'css', color: '#563d7c', ext: ['css', 'scss', 'less'],
      patterns: [
        [/^\s*[.#]?[\w-]+(?:\s*[,>+~]\s*[.#]?[\w-]+)*\s*\{/gm, 4],
        [/\b(?:color|background|margin|padding|display|font-size|border|flex|grid)\s*:/g, 4],
        [/@(?:media|keyframes|import|font-face)\b/g, 7],
        [/:[a-z-]+\s*;\s*$/gm, 3],
      ],
    },
    {
      id: 'shell', name: 'Shell', hljs: 'bash', color: '#89e051', ext: ['sh', 'bash', 'ps1'],
      patterns: [
        [/^#!.*\b(?:bash|sh|zsh)\b/m, 15],
        [/\becho\s+["'$]/g, 5],
        [/\bif\s*\[\s/g, 6],
        [/\bfi\s*$/gm, 5],
        [/\$\{\w+\}|\$\(/g, 6],
        [/\b(?:export|alias|source)\s+\w+/g, 4],
        [/\b(?:curl|grep|awk|sed|cat)\s+/g, 3],
      ],
    },
    {
      id: 'json', name: 'JSON', hljs: 'json', color: '#292929', ext: ['json'],
      patterns: [
        [/^\s*\{[\s\S]*\}\s*$/m, 2],
        [/"[^"]+"\s*:\s*(?:"[^"]*"|\d+|true|false|null|\{|\[)/g, 4],
      ],
    },
    {
      id: 'yaml', name: 'YAML', hljs: 'yaml', color: '#cb171e', ext: ['yml', 'yaml'],
      patterns: [
        [/^---\s*$/m, 8],
        [/^\s*[\w.-]+:\s*(?:$|[\w"'[{])/gm, 3],
        [/^\s*-\s+\w+/gm, 3],
        [/\b(?:apiVersion|kind|metadata|spec):/g, 8],
      ],
    },
    {
      id: 'lua', name: 'Lua', hljs: 'lua', color: '#000080', ext: ['lua'],
      patterns: [
        [/\blocal\s+\w+\s*=/g, 8],
        [/\bfunction\s+[\w.:]+\s*\(/g, 7],
        [/\bthen\s*$/gm, 5],
        [/\bend\s*$/gm, 4],
        [/\bipairs\s*\(|\bpairs\s*\(/g, 6],
        [/\bnil\b/g, 3],
      ],
    },
    {
      id: 'dart', name: 'Dart', hljs: 'dart', color: '#00B4AB', ext: ['dart'],
      patterns: [
        [/\bimport\s+['"]package:/g, 10],
        [/\bvoid\s+main\s*\(\s*\)/g, 8],
        [/\bWidget\s+build\s*\(/g, 8],
        [/\b(?:StatelessWidget|StatefulWidget)\b/g, 8],
        [/\bfinal\s+\w+\s*=/g, 3],
        [/\b@override\b/g, 4],
      ],
    },
    {
      id: 'r', name: 'R', hljs: 'r', color: '#198CE7', ext: ['r'],
      patterns: [
        [/<-/g, 8],
        [/\bfunction\s*\([^)]*\)\s*\{/g, 6],
        [/\blibrary\s*\(/g, 8],
        [/\b(?:ggplot|dplyr|tidyverse|read\.csv|data\.frame)\b/g, 6],
        [/\bc\s*\(/g, 3],
      ],
    },
    {
      id: 'scala', name: 'Scala', hljs: 'scala', color: '#c22d40', ext: ['scala'],
      patterns: [
        [/\bobject\s+\w+\s*(?:extends\s+\w+)?\s*\{/g, 8],
        [/\bdef\s+\w+\s*\(/g, 5],
        [/\bval\s+\w+\s*[:=]/g, 4],
        [/\bcase\s+class\b/g, 7],
        [/\bprintln\s*\(/g, 3],
        [/\bimplicit\b|\bimplicitly\b/g, 6],
      ],
    },
    {
      id: 'matlab', name: 'MATLAB', hljs: 'matlab', color: '#e16737', ext: ['m'],
      patterns: [
        [/\bfunction\s+(?:\[[^\]]*\]\s*=\s*)?\w+\s*\(/g, 9],
        [/^\s*%/gm, 2],
        [/\b(?:zeros|ones|length|size|disp|plot)\s*\(/g, 3],
        [/\bend\s*$/gm, 4],
      ],
    },
    {
      id: 'powershell', name: 'PowerShell', hljs: 'powershell', color: '#012456', ext: ['ps1'],
      patterns: [
        [/\bparam\s*\(/g, 7],
        [/\$env:/g, 9],
        [/\bWrite-Host\b|\bWrite-Output\b/g, 8],
        [/\bGet-ChildItem\b|\bGet-Content\b|\bSet-Item\b/g, 8],
        [/\[Parameter\(/g, 7],
        [/\bif\s*\(\s*\$/g, 3],
      ],
    },
  ];

  const BY_ID = Object.fromEntries(LANGUAGES.map((l) => [l.id, l]));

  function countMatches(code, re) {
    try {
      if (!re.global) {
        const m = code.match(re);
        return m ? 1 : 0;
      }
      re.lastIndex = 0;
      let n = 0;
      let m;
      while ((m = re.exec(code)) !== null && n < 12) {
        n++;
        if (m.index === re.lastIndex) re.lastIndex++;
      }
      return n;
    } catch {
      return 0;
    }
  }

  function detect(code) {
    const text = String(code || '').slice(0, 30000);
    if (!text.trim()) return { id: 'plaintext', name: '未知', confidence: 0, scores: {} };

    const trimmed = text.trim();
    // 结构化格式优先判断
    if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && trimmed.length < 200000) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') {
          return { id: 'json', name: 'JSON', confidence: 0.96, scores: { json: 100 } };
        }
      } catch {
        /* not json */
      }
    }

    const scores = {};
    for (const lang of LANGUAGES) {
      let score = 0;
      for (const [re, weight] of lang.patterns) {
        const n = countMatches(text, re);
        if (n > 0) score += weight * Math.min(n, 3);
      }
      scores[lang.id] = score;
    }

    // 一些互斥修正
    if (scores.typescript > 0) scores.javascript = Math.max(0, scores.javascript - 3);
    if (scores.cpp > 0) scores.c = Math.max(0, scores.c - 2);
    if (scores.csharp > 0) scores.java = Math.max(0, scores.java - 2);
    if (scores.swift > 0) scores.kotlin = Math.max(0, scores.kotlin - 2);

    const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
    const [topId, topScore] = ranked[0];
    const second = ranked[1] ? ranked[1][1] : 0;
    if (!topId || topScore < 3) {
      return { id: 'plaintext', name: '纯文本', confidence: 0.3, scores };
    }
    const confidence = Math.max(0.35, Math.min(0.98, topScore / (topScore + second * 1.35 + 4)));
    return {
      id: topId,
      name: BY_ID[topId].name,
      confidence: Number(confidence.toFixed(2)),
      scores,
    };
  }

  function langMeta(id) {
    return BY_ID[id] || { id: 'plaintext', name: '纯文本', hljs: 'plaintext', color: '#8b9bb8' };
  }

  window.CodeLensLang = { LANGUAGES, detect, langMeta, BY_ID };
})();
