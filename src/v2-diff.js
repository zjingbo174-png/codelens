(function () {
  'use strict';

  const MAX_LINES = 2000;
  const MAX_CHARS = 300000;
  const CONTEXT = 3;
  const TEXT_EXT = /\.(txt|py|js|mjs|cjs|jsx|ts|tsx|json|md|css|html|htm|java|c|h|cpp|hpp|cs|go|rs|rb|php|sh|sql|ya?ml|xml|kt|swift|vue)$/i;
  const nav = document.getElementById('rightTabs');
  const body = document.querySelector('#tab-tests').parentElement;
  if (!nav || !body || document.getElementById('tab-diff')) return;

  const tab = document.createElement('button');
  tab.className = 'tab';
  tab.dataset.tab = 'diff';
  tab.textContent = '对比';
  nav.appendChild(tab);

  const page = document.createElement('section');
  page.className = 'tab-page diff-page';
  page.id = 'tab-diff';
  page.innerHTML = `
    <div class="run-hero diff-hero">
      <div class="run-hero-copy">
        <div class="box-title">LOCAL DIFF</div>
        <h2>改了什么，一眼看清</h2>
        <p>左侧编辑器是修改前；粘贴或导入修改后的代码，在浏览器本地逐行比较。不调用 AI，不执行代码，也不会改动原编辑器。</p>
      </div>
      <div class="run-identity">
        <span class="run-language-pill">本地逐行比较</span>
      </div>
    </div>
    <div class="run-input-card diff-input-card">
      <div class="run-card-head">
        <label for="diffAfterInput">修改后的代码 <span>当前编辑器始终保留为「修改前」</span></label>
        <div class="diff-file-actions">
          <button class="run-text-btn" id="btnDiffImport" type="button">导入文件</button>
          <input id="diffFileInput" type="file" hidden accept=".txt,.py,.js,.mjs,.cjs,.jsx,.ts,.tsx,.json,.md,.css,.html,.htm,.java,.c,.h,.cpp,.hpp,.cs,.go,.rs,.rb,.php,.sh,.sql,.yaml,.yml,.xml,.kt,.swift,.vue,text/*" />
        </div>
      </div>
      <textarea id="diffAfterInput" class="run-stdin diff-textarea" rows="8" spellcheck="false" autocomplete="off" placeholder="在这里粘贴修改后的代码，或点击「导入文件」选择一份文本代码。"></textarea>
      <div class="run-hint">只做本地文本比较，不联网、不上传、不执行。支持常见文本代码文件，单个文件上限 300 KB、2000 行；差异按行计算，修改是同一变更块内成对的删除与新增。</div>
    </div>
    <div class="diff-actions">
      <button class="btn primary" id="btnDiffRun" type="button">比较差异</button>
      <button class="btn ghost" id="btnDiffClear" type="button">清空修改后</button>
      <span class="diff-shortcut">Ctrl + Enter 比较</span>
    </div>
    <div class="diff-status" id="diffStatus" role="status" aria-live="polite" data-state="idle">等待输入修改后的代码。</div>
    <div class="diff-summary" id="diffSummary" hidden>
      <div class="diff-stat"><span>新增</span><strong id="diffAddCount">0</strong><em>行</em></div>
      <div class="diff-stat diff-stat-del"><span>删除</span><strong id="diffDelCount">0</strong><em>行</em></div>
      <div class="diff-stat diff-stat-mod"><span>修改</span><strong id="diffModCount">0</strong><em>处</em></div>
      <div class="diff-summary-note" id="diffSummaryNote"></div>
    </div>
    <div class="diff-output" id="diffOutput"></div>
  `;
  body.appendChild(page);

  const afterInput = document.getElementById('diffAfterInput');
  const fileInput = document.getElementById('diffFileInput');
  const btnRun = document.getElementById('btnDiffRun');
  const btnClear = document.getElementById('btnDiffClear');
  const btnImport = document.getElementById('btnDiffImport');
  const status = document.getElementById('diffStatus');
  const summary = document.getElementById('diffSummary');
  const output = document.getElementById('diffOutput');
  const codeInput = document.getElementById('codeInput');
  let lastRun = null;

  function normalize(text) {
    return String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  }

  function splitLines(text) {
    const normalized = normalize(text);
    if (!normalized.length) return [];
    const lines = normalized.split('\n');
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    return lines;
  }

  function computeDiff(beforeText, afterText) {
    const a = splitLines(beforeText);
    const b = splitLines(afterText);
    if (a.length > MAX_LINES || b.length > MAX_LINES) {
      const error = new Error('差异比较最多支持修改前、修改后各 2000 行。');
      error.code = 'TOO_MANY_LINES';
      throw error;
    }
    if (a.join('\n') === b.join('\n')) {
      return { changed: false, additions: 0, deletions: 0, modifications: 0, hunks: [] };
    }
    const n = a.length;
    const m = b.length;
    const cols = m + 1;
    const dp = new Uint32Array((n + 1) * cols);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * cols + j] = a[i] === b[j]
          ? dp[(i + 1) * cols + j + 1] + 1
          : Math.max(dp[(i + 1) * cols + j], dp[i * cols + j + 1]);
      }
    }
    const ops = [];
    let i = 0;
    let j = 0;
    let oldNo = 1;
    let newNo = 1;
    while (i < n || j < m) {
      if (i < n && j < m && a[i] === b[j]) {
        ops.push({ type: 'equal', text: a[i], beforeNo: oldNo++, afterNo: newNo++ });
        i++;
        j++;
      } else if (i < n && (j >= m || dp[(i + 1) * cols + j] >= dp[i * cols + j + 1])) {
        ops.push({ type: 'delete', text: a[i], beforeNo: oldNo++, afterNo: null });
        i++;
      } else {
        ops.push({ type: 'insert', text: b[j], beforeNo: null, afterNo: newNo++ });
        j++;
      }
    }

    let additions = 0;
    let deletions = 0;
    let modifications = 0;
    let blockStart = 0;
    while (blockStart < ops.length) {
      if (ops[blockStart].type === 'equal') {
        blockStart++;
        continue;
      }
      let blockEnd = blockStart;
      while (blockEnd < ops.length && ops[blockEnd].type !== 'equal') blockEnd++;
      const removed = ops.slice(blockStart, blockEnd).filter((op) => op.type === 'delete');
      const inserted = ops.slice(blockStart, blockEnd).filter((op) => op.type === 'insert');
      const paired = Math.min(removed.length, inserted.length);
      modifications += paired;
      additions += inserted.length - paired;
      deletions += removed.length - paired;
      for (let k = 0; k < paired; k++) removed[k].paired = true;
      blockStart = blockEnd;
    }

    const hunks = [];
    let index = 0;
    while (index < ops.length) {
      if (ops[index].type === 'equal') {
        index++;
        continue;
      }
      const start = Math.max(0, index - CONTEXT);
      let lastChange = index;
      let probe = index + 1;
      while (probe < ops.length) {
        let nextChange = probe;
        while (nextChange < ops.length && ops[nextChange].type === 'equal') nextChange++;
        if (nextChange >= ops.length || nextChange - probe > CONTEXT * 2) break;
        lastChange = nextChange;
        probe = nextChange + 1;
      }
      const end = Math.min(ops.length - 1, lastChange + CONTEXT);
      hunks.push(ops.slice(start, end + 1));
      index = end + 1;
    }
    return { changed: true, additions, deletions, modifications, hunks };
  }

  function setStatus(state, message) {
    status.dataset.state = state;
    status.textContent = message;
  }

  function clearResult() {
    lastRun = null;
    summary.hidden = true;
    output.innerHTML = '';
  }

  function makeRow(op) {
    const row = document.createElement('div');
    let kind = 'ctx';
    let mark = ' ';
    if (op.type === 'delete') {
      kind = op.paired ? 'del paired' : 'del';
      mark = '-';
    } else if (op.type === 'insert') {
      kind = 'add';
      mark = '+';
    }
    row.className = 'diff-line diff-' + kind;
    row.dataset.kind = kind.split(' ')[0];
    for (const no of [op.beforeNo, op.afterNo]) {
      const cell = document.createElement('span');
      cell.className = 'diff-line-no';
      cell.textContent = no == null ? '' : String(no);
      row.appendChild(cell);
    }
    const marker = document.createElement('span');
    marker.className = 'diff-line-mark';
    marker.textContent = mark;
    row.appendChild(marker);
    const text = document.createElement('code');
    text.className = 'diff-line-text';
    text.textContent = op.text || ' ';
    row.appendChild(text);
    return row;
  }

  function renderResult(result) {
    output.innerHTML = '';
    summary.hidden = false;
    document.getElementById('diffAddCount').textContent = String(result.additions);
    document.getElementById('diffDelCount').textContent = String(result.deletions);
    document.getElementById('diffModCount').textContent = String(result.modifications);
    document.getElementById('diffSummaryNote').textContent = result.changed
      ? `${result.hunks.length} 个变更块 · 灰色行是前后各 3 行上下文`
      : '修改前与修改后的内容一致。';
    if (!result.changed) return;
    result.hunks.forEach((hunk, hunkIndex) => {
      const block = document.createElement('div');
      block.className = 'diff-hunk';
      const change = hunk.find((op) => op.type !== 'equal');
      const oldAnchor = hunk.find((op) => op.beforeNo != null);
      const newAnchor = hunk.find((op) => op.afterNo != null);
      const head = document.createElement('div');
      head.className = 'diff-hunk-head';
      const label = document.createElement('span');
      label.textContent = `变更块 ${hunkIndex + 1} · 修改前第 ${oldAnchor ? oldAnchor.beforeNo : '—'} 行 / 修改后第 ${newAnchor ? newAnchor.afterNo : '—'} 行`;
      head.appendChild(label);
      const caption = document.createElement('span');
      caption.className = 'diff-hunk-caption';
      caption.textContent = change ? (change.paired ? '修改' : change.type === 'insert' ? '新增' : '删除') : '';
      head.appendChild(caption);
      block.appendChild(head);
      const rows = document.createElement('div');
      rows.className = 'diff-lines';
      hunk.forEach((op) => rows.appendChild(makeRow(op)));
      block.appendChild(rows);
      output.appendChild(block);
    });
  }

  function validate(after) {
    const before = codeInput ? codeInput.value : '';
    if (!normalize(before).trim()) return { error: '左侧当前没有可比较的代码。' };
    if (!normalize(after).trim()) return { empty: true, message: '请先粘贴或导入修改后的代码。' };
    if (normalize(before).length > MAX_CHARS || normalize(after).length > MAX_CHARS) {
      return { error: '文本过大：修改前、修改后各最多 300 KB。' };
    }
    if (splitLines(before).length > MAX_LINES || splitLines(after).length > MAX_LINES) {
      return { error: '差异比较最多支持修改前、修改后各 2000 行。' };
    }
    return { before, after };
  }

  function runCompare() {
    const input = validate(afterInput.value);
    if (input.empty) {
      clearResult();
      setStatus('empty', input.message);
      return null;
    }
    if (input.error) {
      clearResult();
      setStatus('error', input.error);
      return null;
    }
    try {
      const result = computeDiff(input.before, input.after);
      lastRun = { before: input.before, after: input.after, result };
      renderResult(result);
      if (result.changed) {
        setStatus('changed', `发现差异：新增 ${result.additions} 行、删除 ${result.deletions} 行、修改 ${result.modifications} 处。`);
      } else {
        setStatus('same', '两边内容一致，没有差异。');
      }
      return result;
    } catch (error) {
      clearResult();
      setStatus('error', error && error.message ? error.message : '比较失败，请检查文本。');
      return null;
    }
  }

  async function importFile(file) {
    if (!file) return;
    const name = String(file.name || '');
    if (file.size > MAX_CHARS) {
      clearResult();
      setStatus('error', `导入失败：文件超过 300 KB 上限（${name || '未命名文件'}）。`);
      return;
    }
    if (!TEXT_EXT.test(name) && !(file.type || '').startsWith('text/')) {
      clearResult();
      setStatus('error', `导入失败：只支持文本代码文件（${name || '未知文件'}）。`);
      return;
    }
    try {
      const text = await file.text();
      if (!text.trim()) {
        afterInput.value = '';
        clearResult();
        setStatus('empty', '导入的文本为空，没有可比较的新代码。');
        return;
      }
      afterInput.value = text;
      runCompare();
    } catch (error) {
      clearResult();
      setStatus('error', '导入失败：无法读取这个文件，请改用粘贴内容。');
    }
  }

  btnRun.addEventListener('click', runCompare);
  btnClear.addEventListener('click', () => {
    afterInput.value = '';
    clearResult();
    setStatus('idle', '修改后代码已清空。');
    afterInput.focus();
  });
  btnImport.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    await importFile(file);
    fileInput.value = '';
  });
  afterInput.addEventListener('input', () => {
    if (lastRun) {
      clearResult();
      setStatus('idle', '修改后的文本已变化，点击「比较差异」查看最新结果。');
    }
  });
  afterInput.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      runCompare();
    }
  });
  document.addEventListener('codelens:document-changed', () => {
    if (lastRun) {
      clearResult();
      setStatus('idle', '左侧原代码已变化，请重新比较。');
    }
  });

  window.CodeLensDiff = {
    computeDiff,
    runCompare,
    importFile,
    getLastRun: () => lastRun,
  };
})();
