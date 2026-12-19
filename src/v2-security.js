(function () {
  'use strict';

  const nav = document.getElementById('rightTabs');
  const body = document.querySelector('#tab-tests').parentElement;
  if (!nav || !body || document.getElementById('tab-security')) return;

  const tab = document.createElement('button');
  tab.className = 'tab';
  tab.dataset.tab = 'security';
  tab.textContent = '安全';
  nav.appendChild(tab);

  const page = document.createElement('section');
  page.className = 'tab-page security-page';
  page.id = 'tab-security';
  page.innerHTML = `
    <div class="run-hero security-hero">
      <div class="run-hero-copy">
        <div class="box-title">LOCAL SECURITY</div>
        <h2>先扫清明显风险</h2>
        <p>用本地静态规则检查当前代码里的危险调用、不安全写法与疑似硬编码凭据。它只提供线索，不会执行代码，也不调用 AI。</p>
      </div>
      <div class="run-identity">
        <span class="run-language-pill">本地规则 · 不调用 AI</span>
        <span class="security-no-guarantee">静态线索不等于安全保证</span>
      </div>
    </div>
    <div class="security-scan-card">
      <div class="security-scan-copy">
        <strong>扫描当前编辑器里的代码</strong>
        <span id="securityCodeMeta">等待扫描</span>
      </div>
      <div class="security-scan-actions">
        <button class="btn primary" id="btnSecurityScan" type="button">开始扫描</button>
        <button class="btn ghost" id="btnSecurityClear" type="button">清空结果</button>
      </div>
      <div class="security-privacy">只在本地按规则分析，不上传代码、不改动编辑器、不生成确定的安全结论。</div>
    </div>
    <div class="security-status" id="securityStatus" role="status" aria-live="polite" data-state="idle">点击「开始扫描」，查看当前代码的本地风险线索。</div>
    <div class="security-result" id="securityResult" hidden>
      <div class="security-summary" id="securitySummary">
        <div class="security-total"><span>发现</span><strong id="securityTotal">0</strong><em>项风险线索</em></div>
        <div class="security-sev high"><span>高</span><strong id="securityHigh">0</strong></div>
        <div class="security-sev medium"><span>中</span><strong id="securityMedium">0</strong></div>
        <div class="security-sev low"><span>低</span><strong id="securityLow">0</strong></div>
        <div class="security-summary-note">本地规则命中 · 点击风险项可定位到对应源码行</div>
      </div>
      <div class="security-findings" id="securityFindings"></div>
    </div>
    <div class="security-clean" id="securityClean" hidden>
      <div class="security-clean-mark">✓</div>
      <div><strong>本次扫描未发现已覆盖规则的风险线索</strong><p>这只表示规则没有命中，不代表代码绝对安全，也无法证明运行行为一定安全。</p></div>
    </div>
    <div class="security-scope">
      <strong>这套规则看什么</strong>
      <span>动态执行、命令执行、不安全反序列化、不安全的 C 字符串操作、SQL 拼接、未转义的 DOM 写入、关闭证书校验、弱哈希与疑似硬编码凭据。注释和字符串中的示例不会被当作调用。</span>
      <span>容量上限：30,000 字符。结果只对应扫描时的代码快照；静态规则会漏报，也不能替代人工审计或真实测试。</span>
    </div>
  `;
  body.appendChild(page);

  const btnScan = document.getElementById('btnSecurityScan');
  const btnClear = document.getElementById('btnSecurityClear');
  const statusEl = document.getElementById('securityStatus');
  const metaEl = document.getElementById('securityCodeMeta');
  const resultEl = document.getElementById('securityResult');
  const summaryEl = document.getElementById('securitySummary');
  const findingsEl = document.getElementById('securityFindings');
  const cleanEl = document.getElementById('securityClean');
  const totalEl = document.getElementById('securityTotal');
  const highEl = document.getElementById('securityHigh');
  const mediumEl = document.getElementById('securityMedium');
  const lowEl = document.getElementById('securityLow');
  const codeInput = document.getElementById('codeInput');
  const MAX_SCAN_CHARS = 30000;
  let lastResult = null;
  let hitTimer = 0;

  function normalize(text) {
    return String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  }

  function familyOf(language) {
    if (language === 'python') return 'python';
    if (language === 'sql') return 'sql';
    if (language === 'html' || language === 'xml') return 'html';
    if (['shell', 'ruby', 'yaml', 'powershell'].includes(language)) return 'hash';
    return 'clike';
  }

  function detectLanguage(code, parsedLanguage) {
    const text = normalize(code);
    if (/^\s*<!doctype\s+html|^\s*<html\b/im.test(text)) return 'html';
    if (/\b(?:function|const|let|var)\s+[A-Za-z_$]|=>/.test(text) || /\bconsole\.(?:log|error)\s*\(/.test(text)) return 'javascript';
    if (/^\s*#include\s*[<"]/m.test(text)) return /std::|using\s+namespace|#include\s*<(?:iostream|vector|string)>/.test(text) ? 'cpp' : 'c';
    if (/\bpublic\s+(?:static\s+)?(?:void\s+)?\w+\s*\([^)]*\)\s*\{/.test(text) && /\bclass\s+\w+/.test(text)) return 'java';
    if (/^\s*(?:def|class)\s+[\w.]+\s*(?:\([^)]*\))?\s*:|^\s*(?:from|import)\s+[\w.]+/m.test(text)) return 'python';
    if (/^\s*(?:select|insert|update|delete)\b/im.test(text) && /\bfrom\b|\binto\b|\bset\b/i.test(text)) return 'sql';
    if (['python', 'javascript', 'typescript', 'java', 'c', 'cpp', 'sql', 'html', 'css', 'go', 'rust', 'ruby', 'php', 'shell', 'csharp', 'kotlin', 'swift', 'dart', 'json'].includes(parsedLanguage)) return parsedLanguage;
    return 'plain';
  }

  function languageLabel(language) {
    const labels = { python: 'Python', javascript: 'JavaScript', typescript: 'TypeScript', java: 'Java', c: 'C', cpp: 'C++', csharp: 'C#', go: 'Go', rust: 'Rust', ruby: 'Ruby', php: 'PHP', shell: 'Shell', sql: 'SQL', html: 'HTML', css: 'CSS', kotlin: 'Kotlin', swift: 'Swift', dart: 'Dart', json: 'JSON', plain: '纯文本' };
    return labels[language] || String(language || '纯文本');
  }

  // Two aligned views keep line numbers intact. `plain` only removes comments;
  // `masked` additionally blanks string contents so "eval(x)" inside text is not a call.
  function buildViews(code, family) {
    const plain = code.split('');
    const masked = code.split('');
    const kinds = Array.from(code, (ch) => (ch === '\n' ? '\n' : 'c'));
    const isPython = family === 'python';
    const isHash = family === 'hash';
    const isSql = family === 'sql';
    const isHtml = family === 'html';
    const lineComment = isPython || isHash || isSql;
    const blockComment = !isPython && !isHash;
    let mode = 'normal';
    let quote = '';
    let triple = false;
    let escaped = false;
    const blank = (index, count) => {
      for (let k = 0; k < count && index + k < code.length; k++) {
        if (code[index + k] !== '\n') {
          plain[index + k] = ' ';
          masked[index + k] = ' ';
        }
      }
    };
    const canCloseBlock = (index) => (isSql ? code.startsWith('*/', index) : isHtml ? code.startsWith('-->', index) : code.startsWith('*/', index));
    const blockCloseLength = isHtml ? 3 : 2;
    for (let i = 0; i < code.length; i++) {
      const c = code[i];
      if (mode === 'line') {
        if (c === '\n') mode = 'normal';
        else {
          plain[i] = ' ';
          masked[i] = ' ';
          kinds[i] = 'm';
        }
        continue;
      }
      if (mode === 'block') {
        if (canCloseBlock(i)) {
          blank(i, blockCloseLength);
          for (let k = 0; k < blockCloseLength; k++) kinds[i + k] = 'm';
          i += blockCloseLength - 1;
          mode = 'normal';
        } else if (c === '\n') {
          mode = 'normal';
        } else {
          plain[i] = ' ';
          masked[i] = ' ';
          kinds[i] = 'm';
        }
        continue;
      }
      if (mode === 'string') {
        kinds[i] = 's';
        masked[i] = ' ';
        if (c === '\n') {
          if (!triple && quote !== '`') mode = 'normal';
          escaped = false;
          continue;
        }
        if (escaped) {
          escaped = false;
          continue;
        }
        if (c === '\\') {
          escaped = true;
          continue;
        }
        if (triple) {
          if (code.startsWith(quote.repeat(3), i)) {
            blank(i, 3);
            kinds[i] = 'd';
            kinds[i + 1] = 'd';
            kinds[i + 2] = 'd';
            i += 2;
            mode = 'normal';
          }
        } else if (c === quote) {
          masked[i] = ' ';
          kinds[i] = 'd';
          mode = 'normal';
        }
        continue;
      }
      if (lineComment && c === '#') {
        plain[i] = ' ';
        masked[i] = ' ';
        kinds[i] = 'm';
        mode = 'line';
        continue;
      }
      if (isSql && c === '-' && code[i + 1] === '-') {
        blank(i, 2);
        kinds[i] = 'm';
        kinds[i + 1] = 'm';
        i++;
        mode = 'line';
        continue;
      }
      if (blockComment && c === '/' && code[i + 1] === '*') {
        blank(i, 2);
        kinds[i] = 'm';
        kinds[i + 1] = 'm';
        i++;
        mode = 'block';
        continue;
      }
      if (!isHtml && !isSql && c === '/' && code[i + 1] === '/') {
        blank(i, 2);
        kinds[i] = 'm';
        kinds[i + 1] = 'm';
        i++;
        mode = 'line';
        continue;
      }
      if (isHtml && code.startsWith('<!--', i)) {
        blank(i, 4);
        for (let k = 0; k < 4; k++) kinds[i + k] = 'm';
        i += 3;
        mode = 'block';
        continue;
      }
      if (isPython && (c === "'" || c === '"')) {
        if (code.startsWith(c.repeat(3), i)) {
          blank(i, 3);
          kinds[i] = 'd';
          kinds[i + 1] = 'd';
          kinds[i + 2] = 'd';
          quote = c;
          triple = true;
          escaped = false;
          mode = 'string';
          i += 2;
        } else {
          quote = c;
          triple = false;
          escaped = false;
          masked[i] = ' ';
          kinds[i] = 'd';
          mode = 'string';
        }
        continue;
      }
      if (!isPython && (c === "'" || c === '"' || c === '`') && (!isHtml || ['"', "'"].includes(c))) {
        quote = c;
        triple = false;
        escaped = false;
        masked[i] = ' ';
        kinds[i] = 'd';
        mode = 'string';
        continue;
      }
    }
    return { plain: plain.join(''), masked: masked.join(''), kinds: kinds.join('') };
  }

  const RULES = [
    {
      id: 'dynamic-eval', severity: 'high', title: '动态代码执行',
      reason: 'eval / exec / Function 会把文本当作代码执行；若文本来自外部输入，攻击者可能借它运行任意逻辑。',
      test(ctx) {
        if (ctx.language === 'python') return /\b(?:eval|exec)\s*\(/.test(ctx.maskedLine);
        if (['javascript', 'typescript', 'jsx', 'tsx'].includes(ctx.language)) return /\beval\s*\(|\bnew\s+Function\s*\(/.test(ctx.maskedLine);
        return false;
      },
    },
    {
      id: 'os-command', severity: 'high', title: '直接执行系统命令',
      reason: 'os.system / os.popen 会经过系统 shell 执行命令；外部参数拼接进来时可能变成命令注入。',
      test(ctx) { return ctx.language === 'python' && /\bos\.(?:system|popen)\s*\(/.test(ctx.maskedLine); },
    },
    {
      id: 'subprocess-shell', severity: 'high', title: '子进程启用 shell',
      reason: 'subprocess 使用 shell=True 且拼接外部参数时，shell 元字符可能让数据变成命令。',
      test(ctx) { return ctx.language === 'python' && /\bsubprocess\.(?:run|Popen|call|check_call|check_output)\s*\([^)\n]*\bshell\s*=\s*True/.test(ctx.maskedLine); },
    },
    {
      id: 'node-exec', severity: 'high', title: 'Node 命令执行',
      reason: 'child_process.exec / execSync 会经过系统 shell；拼接不可信字符串可能造成命令注入。',
      test(ctx) { return ['javascript', 'typescript', 'jsx', 'tsx'].includes(ctx.language) && /(?:child_process\.\s*exec(?:Sync)?|(?<![.\w])exec(?:Sync)?)\s*\(\s*[`'"]/.test(ctx.plainLine); },
    },
    {
      id: 'java-exec', severity: 'high', title: 'Java 执行外部命令',
      reason: 'Runtime.exec 直接启动系统进程，把外部输入传给命令可能造成命令注入。',
      test(ctx) { return ctx.language === 'java' && /\bRuntime\s*\.\s*getRuntime\s*\(\s*\)\s*\.exec\s*\(/.test(ctx.maskedLine); },
    },
    {
      id: 'unsafe-c-string', severity: 'medium', title: '不安全字符串操作',
      reason: 'gets / strcpy / strcat / sprintf 等函数不检查目标缓冲区边界，恶意输入可能造成内存越界。',
      test(ctx) { return ['c', 'cpp'].includes(ctx.language) && /\b(?:gets|strcpy|strcat|sprintf|vsprintf)\s*\(/.test(ctx.maskedLine); },
    },
    {
      id: 'unsafe-deserialization', severity: 'high', title: '不安全反序列化',
      reason: 'pickle / marshal 等反序列化可执行任意代码；不要加载来源不可信或可被篡改的数据。',
      test(ctx) { return ctx.language === 'python' && /\b(?:pickle|cPickle|dill|marshal)\.loads?\s*\(/.test(ctx.maskedLine); },
    },
    {
      id: 'yaml-unsafe-load', severity: 'medium', title: '不安全的 YAML 读取',
      reason: 'yaml.load 默认行为依版本可能构造任意对象；改用 SafeLoader 或 yaml.safe_load。',
      test(ctx) { return ctx.language === 'python' && /\byaml\.load\s*\(/.test(ctx.maskedLine) && !/SafeLoader|CSafeLoader/.test(ctx.maskedLine); },
    },
    {
      id: 'tls-verify-off', severity: 'medium', title: '关闭证书校验',
      reason: 'verify=False 或 rejectUnauthorized:false 会让请求接受无效证书，容易被中间人冒充服务端。',
      test(ctx) {
        if (['javascript', 'typescript', 'jsx', 'tsx'].includes(ctx.language)) return /\brejectUnauthorized\s*:\s*false\b/.test(ctx.maskedLine);
        return ctx.language === 'python' && /\bverify\s*=\s*False\b/.test(ctx.maskedLine);
      },
    },
    {
      id: 'hardcoded-secret', severity: 'high', title: '疑似硬编码凭据',
      reason: '密钥或口令直接写在源码里，容易随代码、截图或提交记录泄露；应改用受保护的配置或密钥管理。',
      secret: true,
      test(ctx) {
        const key = '(?:password|passwd|pwd|secret|api[_-]?key|apikey|access[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key|token)';
        const pattern = "(?:\\b" + key + "\\b|[\"']" + key + "[\"'])\\s*(?::|=(?!=))\\s*(['\"`])([^'\"`\\n]{6,})\\1";
        const match = new RegExp(pattern, 'i').exec(ctx.plainLine);
        if (!match) return false;
        const kind = ctx.kindsLine && ctx.kindsLine[match.index];
        return kind === 'c' || kind === 'd';
      },
    },
    {
      id: 'sql-injection', severity: 'high', title: '疑似 SQL 拼接',
      reason: '把动态内容拼进 SQL 文本可能改变查询结构；应使用参数化查询，让数据库把输入当作数据。',
      test(ctx) {
        if (!['python', 'javascript', 'typescript', 'jsx', 'tsx', 'java', 'php', 'ruby'].includes(ctx.language)) return false;
        const line = ctx.plainLine;
        const match = /\b(?:select|insert|update|delete)\b/i.exec(line);
        if (!match) return false;
        const tail = line.slice(match.index);
        return /["'`]\s*\+\s*[A-Za-z_$]/.test(tail) || /\$\{[^}]+\}/.test(tail) || /\{[A-Za-z_$][\w$]*\}/.test(tail) || /\.format\s*\(/.test(tail) || /["']\s*%\s*[A-Za-z_(]/.test(tail);
      },
    },
    {
      id: 'dom-raw-html', severity: 'medium', title: '未转义的 DOM 写入',
      reason: '把动态内容写进 innerHTML / outerHTML 可能被当作 HTML 脚本执行；优先使用 textContent 或可靠转义。',
      test(ctx) {
        if (!['javascript', 'typescript', 'jsx', 'tsx'].includes(ctx.language)) return false;
        if (/\bdangerouslySetInnerHTML\s*=\s*\{\{\s*__html\s*:/.test(ctx.plainLine)) return true;
        const match = /\.(?:innerHTML|outerHTML)\s*=\s*(?!=)(.+?)(?:;|$)/.exec(ctx.plainLine);
        if (!match) return false;
        const rhs = match[1].trim();
        if (rhs.startsWith('`')) return /\$\{/.test(rhs);
        // A quoted literal is inert; even a quoted prefix becomes risky once concatenated or interpolated.
        return !/^(['"])(?:\\.|(?!\1).)*\1\s*$/.test(rhs);
      },
    },
    {
      id: 'weak-hash', severity: 'low', title: '弱哈希算法',
      reason: 'MD5 / SHA-1 已不适合用于口令或安全校验，容易受到碰撞或暴力破解影响；校验完整性可选 SHA-256。',
      test(ctx) {
        if (ctx.language === 'python') return /\bhashlib\.(?:md5|sha1)\s*\(/.test(ctx.maskedLine);
        if (['javascript', 'typescript'].includes(ctx.language)) return /\bcreateHash\s*\(\s*['"](?:md5|sha1)['"]\s*\)/i.test(ctx.plainLine);
        return false;
      },
    },
  ];

  function scan(code, languageHint) {
    const source = normalize(code);
    if (!source.trim()) return { language: languageHint || 'plain', findings: [], empty: true, chars: 0 };
    if (source.length > MAX_SCAN_CHARS) {
      const error = new Error('扫描文本最多支持 30,000 个字符，请缩短当前代码后再试。');
      error.code = 'TOO_LARGE';
      throw error;
    }
    const language = detectLanguage(source, languageHint);
    const family = familyOf(language);
    const views = buildViews(source, family);
    const rawLines = source.split('\n');
    const plainLines = views.plain.split('\n');
    const maskedLines = views.masked.split('\n');
    const kindLines = views.kinds.split('\n');
    const findings = [];
    for (let index = 0; index < rawLines.length; index++) {
      const rawLine = rawLines[index];
      if (!rawLine.trim()) continue;
      const ctx = { language, family, plainLine: plainLines[index] || '', maskedLine: maskedLines[index] || '', kindsLine: kindLines[index] || '', rawLine };
      const lineFindings = [];
      for (const rule of RULES) {
        let matched = false;
        try { matched = !!rule.test(ctx); } catch (_) { matched = false; }
        if (!matched) continue;
        lineFindings.push({
          ruleId: rule.id,
          severity: rule.severity,
          title: rule.title,
          reason: rule.reason,
          line: index + 1,
          evidence: rule.secret ? '[已隐藏疑似凭据内容]' : rawLine.trim().slice(0, 180),
        });
      }
      // Hide the whole evidence line when it contains a suspected credential, not only the credential rule's own card.
      if (lineFindings.some((item) => item.ruleId === 'hardcoded-secret')) {
        lineFindings.forEach((item) => { item.evidence = '[已隐藏疑似凭据内容]'; });
      }
      findings.push(...lineFindings);
    }
    const rank = { high: 0, medium: 1, low: 2 };
    findings.sort((a, b) => (a.line - b.line) || (rank[a.severity] - rank[b.severity]));
    return { language, findings, empty: false, chars: source.length };
  }

  function currentCode() {
    const host = window.CodeLensHost || window.__codelens;
    if (host && host.state && typeof host.state.code === 'string' && host.state.code) return host.state.code;
    return codeInput ? codeInput.value : '';
  }

  function currentLanguageHint() {
    const host = window.CodeLensHost || window.__codelens;
    return host && host.state && host.state.analysis && host.state.analysis.language;
  }

  function setStatus(state, message) {
    statusEl.dataset.state = state;
    statusEl.textContent = message;
  }

  function clearResult(message) {
    lastResult = null;
    resultEl.hidden = true;
    cleanEl.hidden = true;
    findingsEl.replaceChildren();
    if (typeof message === 'string') setStatus('idle', message);
  }

  function syncMeta() {
    const code = normalize(currentCode());
    if (!code.trim()) {
      metaEl.textContent = '当前没有代码';
      return;
    }
    const language = detectLanguage(code, currentLanguageHint());
    metaEl.textContent = languageLabel(language) + ' · ' + code.length + ' 个字符' + (code.length > MAX_SCAN_CHARS ? ' · 超出扫描上限' : '');
  }

  function locateLine(line) {
    const host = window.CodeLensHost || window.__codelens;
    if (!host || typeof host.showCodeView !== 'function') return;
    host.showCodeView();
    const paint = () => {
      const lineEl = document.querySelector('#codeLines .code-line[data-line="' + Number(line) + '"]');
      if (!lineEl) return;
      document.querySelectorAll('#codeLines .security-line-hit').forEach((node) => node.classList.remove('security-line-hit'));
      lineEl.classList.add('security-line-hit');
      if (typeof lineEl.scrollIntoView === 'function') lineEl.scrollIntoView({ block: 'center' });
      clearTimeout(hitTimer);
      hitTimer = setTimeout(() => lineEl.classList.remove('security-line-hit'), 2600);
    };
    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(paint);
    else setTimeout(paint, 0);
  }

  function findingCard(item) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'security-finding sev-' + item.severity;
    card.dataset.severity = item.severity;
    card.dataset.rule = item.ruleId;
    card.dataset.line = String(item.line);
    card.setAttribute('aria-label', item.title + '，第 ' + item.line + ' 行，点击定位');
    const head = document.createElement('span');
    head.className = 'security-finding-head';
    const line = document.createElement('span');
    line.className = 'security-line-no';
    line.textContent = '第 ' + item.line + ' 行';
    const title = document.createElement('strong');
    title.textContent = item.title;
    const severityLabel = { high: '高', medium: '中', low: '低' }[item.severity];
    const badge = document.createElement('span');
    badge.className = 'security-sev-pill';
    badge.textContent = severityLabel + '风险';
    head.append(line, title, badge);
    const reason = document.createElement('span');
    reason.className = 'security-finding-reason';
    reason.textContent = item.reason;
    const evidence = document.createElement('code');
    evidence.className = 'security-finding-evidence';
    evidence.textContent = item.evidence;
    const action = document.createElement('span');
    action.className = 'security-finding-action';
    action.textContent = '定位到第 ' + item.line + ' 行 →';
    card.append(head, reason, evidence, action);
    return card;
  }

  function renderFindings(result) {
    const counts = { high: 0, medium: 0, low: 0 };
    result.findings.forEach((item) => { counts[item.severity] = (counts[item.severity] || 0) + 1; });
    totalEl.textContent = String(result.findings.length);
    highEl.textContent = String(counts.high);
    mediumEl.textContent = String(counts.medium);
    lowEl.textContent = String(counts.low);
    findingsEl.replaceChildren();
    result.findings.forEach((item) => findingsEl.appendChild(findingCard(item)));
    resultEl.hidden = false;
    cleanEl.hidden = true;
  }

  function runScan() {
    const code = normalize(currentCode());
    syncMeta();
    if (!code.trim()) {
      clearResult('当前没有可扫描的代码，请先解析或粘贴一段代码。');
      setStatus('empty', '当前没有可扫描的代码，请先解析或粘贴代码。');
      return null;
    }
    try {
      const result = scan(code, currentLanguageHint());
      lastResult = result;
      if (!result.findings.length) {
        resultEl.hidden = true;
        findingsEl.replaceChildren();
        cleanEl.hidden = false;
        setStatus('clean', '扫描完成 · 未发现已覆盖规则的风险线索（不代表绝对安全）。');
      } else {
        renderFindings(result);
        const high = result.findings.filter((item) => item.severity === 'high').length;
        const medium = result.findings.filter((item) => item.severity === 'medium').length;
        const low = result.findings.filter((item) => item.severity === 'low').length;
        setStatus('found', '扫描完成 · 发现 ' + result.findings.length + ' 项风险线索（高 ' + high + ' / 中 ' + medium + ' / 低 ' + low + '）。请逐项核对，不要只依赖工具结论。');
      }
      syncMeta();
      return result;
    } catch (error) {
      clearResult();
      if (error && error.code === 'TOO_LARGE') {
        setStatus('too-large', '当前代码超过 30,000 字符的扫描上限，未执行扫描。请缩短后再试。');
      } else {
        setStatus('error', '扫描没有完成，请稍后重试。');
      }
      return null;
    }
  }

  btnScan.addEventListener('click', runScan);
  btnClear.addEventListener('click', () => {
    clearResult('已清空扫描结果，代码保持不变。点击「开始扫描」可重新检查。');
    syncMeta();
  });
  findingsEl.addEventListener('click', (event) => {
    const card = event.target.closest('.security-finding');
    if (!card) return;
    locateLine(Number(card.dataset.line));
  });
  document.addEventListener('codelens:document-changed', () => {
    const hadResult = !!lastResult;
    if (hadResult) clearResult('编辑器代码已变化，请重新扫描。');
    syncMeta();
  });
  codeInput.addEventListener('input', () => {
    if (!lastResult) syncMeta();
  });
  syncMeta();

  window.CodeLensSecurity = {
    scan,
    runScan,
    detectLanguage,
    getLastResult: () => lastResult,
    limits: { maxChars: MAX_SCAN_CHARS },
  };
})();
