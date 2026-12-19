/* v2 Day 15 · local snippet library
 * Saves the real editor selection (or the whole source when nothing is selected)
 * and puts a stored snippet back with insert (additive) or replace (undoable).
 * No AI, network, project-file writes or automatic insertion is involved.
 */
(() => {
  'use strict';

  const api = window.api || {};
  const tab = document.getElementById('libraryTab');
  const page = document.getElementById('tab-library');
  if (!tab || !page) return;
  const historyHead = page.querySelector('.library-section-head');
  if (!historyHead) return;

  const section = document.createElement('section');
  section.id = 'snippetSection';
  section.className = 'snippet-section';
  section.setAttribute('aria-label', '代码片段');
  section.innerHTML = `
    <div class="library-section-head snippet-head">
      <div>
        <span class="section-kicker">SNIPPETS</span>
        <h3 class="section-title">代码片段</h3>
        <p class="section-caption">把常用写法留在这台电脑：在左侧选中一段代码，给它起个名字，就能插入或替换到编辑器里。</p>
      </div>
      <span id="snippetCount" class="library-count">0 条</span>
    </div>
    <div class="snippet-save-card">
      <div class="snippet-save-copy">
        <strong id="snippetSourceTitle">保存当前选中的代码</strong>
        <span id="snippetSourceHint">先在左侧编辑器选中一段代码；没有选区时保存当前完整代码。</span>
      </div>
      <div class="snippet-save-row">
        <label class="snippet-title-field" for="snippetTitle">
          <span>片段标题</span>
          <input id="snippetTitle" type="text" maxlength="120" placeholder="例如：带提前退出的冒泡排序" autocomplete="off">
        </label>
        <button id="snippetSave" type="button" class="library-btn primary">保存为片段</button>
      </div>
      <p id="snippetStatus" class="library-status snippet-status" role="status" aria-live="polite">打开知识库后读取本地片段；片段只保存在本机，不会自动改动编辑器。</p>
    </div>
    <div id="snippetList" class="snippet-list"></div>
    <div id="snippetEmpty" class="library-empty snippet-empty" hidden>
      <strong>还没有保存的片段</strong>
      <p>选中左侧的一段代码，填个标题再点“保存为片段”，以后就能在这里找回。</p>
    </div>`;
  historyHead.parentNode.insertBefore(section, historyHead);

  const countEl = document.getElementById('snippetCount');
  const titleInput = document.getElementById('snippetTitle');
  const saveButton = document.getElementById('snippetSave');
  const statusEl = document.getElementById('snippetStatus');
  const listEl = document.getElementById('snippetList');
  const emptyEl = document.getElementById('snippetEmpty');
  const sourceTitle = document.getElementById('snippetSourceTitle');
  const sourceHint = document.getElementById('snippetSourceHint');

  let snippets = [];
  let loadedOnce = false;
  let refreshing = false;
  let saving = false;
  let busyId = null;
  let requestSerial = 0;

  const LANG_LABELS = {
    auto: '自动', python: 'Python', javascript: 'JavaScript', typescript: 'TypeScript',
    java: 'Java', cpp: 'C++', c: 'C', go: 'Go', rust: 'Rust', sql: 'SQL', bash: 'Bash',
  };
  function languageLabel(lang) {
    if (!lang) return '自动';
    return LANG_LABELS[lang] || String(lang);
  }

  function setStatus(text, kind) {
    statusEl.textContent = text;
    if (kind) statusEl.dataset.kind = kind;
    else delete statusEl.dataset.kind;
  }

  function countLines(text) {
    return String(text).split(/\r\n|\r|\n/).length;
  }

  function sortSnippets(list) {
    return list.slice().sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      if (a.pinned) {
        const pinOrder = String(b.pinnedAt || '').localeCompare(String(a.pinnedAt || ''));
        if (pinOrder) return pinOrder;
      }
      return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
        || String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
        || String(a.id).localeCompare(String(b.id));
    });
  }

  function updateSourceHint() {
    const host = window.CodeLensHost || {};
    if (typeof host.captureSnippetSource !== 'function') {
      sourceTitle.textContent = '保存当前代码';
      sourceHint.textContent = '编辑器尚未准备好，请稍后再试。';
      return;
    }
    const source = host.captureSnippetSource();
    if (source && source.scope === 'selection') {
      sourceTitle.textContent = '保存当前选中的代码';
      sourceHint.textContent = `当前选区：${source.code.length} 个字符 · ${countLines(source.code)} 行（只保存选区，原选区不会改变）。`;
    } else {
      sourceTitle.textContent = '保存当前编辑器的完整代码';
      sourceHint.textContent = `当前没有选区：将保存完整代码，共 ${source ? source.code.length : 0} 个字符。`;
    }
  }

  function renderList() {
    countEl.textContent = `${snippets.length} 条`;
    emptyEl.hidden = snippets.length > 0;
    listEl.textContent = '';
    for (const snippet of snippets) {
      const card = document.createElement('article');
      card.className = 'snippet-card';
      card.dataset.id = snippet.id;

      const head = document.createElement('div');
      head.className = 'snippet-card-head';
      const title = document.createElement('h4');
      title.textContent = snippet.title;
      head.appendChild(title);
      const pills = document.createElement('div');
      pills.className = 'snippet-pills';
      const langPill = document.createElement('span');
      langPill.className = 'snippet-pill';
      langPill.textContent = languageLabel(snippet.lang);
      const sizePill = document.createElement('span');
      sizePill.className = 'snippet-pill muted';
      sizePill.textContent = `${countLines(snippet.code)} 行 · ${snippet.code.length} 字符`;
      pills.append(langPill, sizePill);
      head.appendChild(pills);

      const pre = document.createElement('pre');
      pre.className = 'snippet-code';
      pre.tabIndex = 0;
      pre.setAttribute('aria-label', `片段 ${snippet.title} 的代码`);
      pre.textContent = snippet.code;

      const actions = document.createElement('div');
      actions.className = 'snippet-actions';
      const note = document.createElement('span');
      note.className = 'snippet-action-note';
      note.textContent = '插入 = 追加到光标／选区之后；替换 = 覆盖光标处选区或整篇代码。';
      const buttons = document.createElement('div');
      buttons.className = 'snippet-action-buttons';
      for (const [action, label, cls] of [
        ['insert', '插入到编辑器', 'library-btn snippet-btn'],
        ['replace', '替换编辑器', 'library-btn snippet-btn warn'],
      ]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = cls;
        button.dataset.snippetAction = action;
        button.dataset.snippetId = snippet.id;
        button.disabled = busyId !== null;
        button.textContent = busyId === snippet.id ? '处理中…' : label;
        buttons.appendChild(button);
      }
      actions.append(note, buttons);

      card.append(head, pre, actions);
      listEl.appendChild(card);
    }
    updateSourceHint();
  }

  async function refreshSnippets({ quiet = false } = {}) {
    if (refreshing) return;
    refreshing = true;
    const serial = ++requestSerial;
    if (typeof api.librarySnippetList !== 'function') {
      refreshing = false;
      setStatus('当前环境不支持读取本地片段。', 'error');
      return;
    }
    if (!quiet) setStatus('正在读取本机片段…', '');
    try {
      const result = await api.librarySnippetList();
      if (serial !== requestSerial) return;
      if (!result || !result.ok) {
        snippets = [];
        renderList();
        setStatus(`读取片段失败：${(result && result.error) || '未知错误'}`, 'error');
        return;
      }
      snippets = sortSnippets(Array.isArray(result.snippets) ? result.snippets : []);
      loadedOnce = true;
      renderList();
      if (!quiet) {
        if (snippets.length) setStatus(`已读取 ${snippets.length} 条本地片段。保存、插入或替换都由你手动触发。`, 'ok');
        else setStatus('还没有保存的片段。选中左侧代码、填写标题，再保存即可。', '');
      }
    } catch (_) {
      if (serial !== requestSerial) return;
      setStatus('读取片段失败，请重试；你已有的历史讲解不受影响。', 'error');
    } finally {
      if (serial === requestSerial) refreshing = false;
    }
  }

  async function saveCurrentSnippet() {
    if (saving) return;
    const host = window.CodeLensHost || {};
    if (typeof host.captureSnippetSource !== 'function') {
      setStatus('编辑器尚未准备好，无法保存片段。', 'error');
      return;
    }
    const source = host.captureSnippetSource();
    const title = titleInput.value.trim();
    if (!title) {
      setStatus('请先给片段起个标题。', 'error');
      titleInput.focus();
      return;
    }
    if (!source || !source.code || !source.code.trim()) {
      setStatus('当前没有可保存的代码：请先选中一段非空代码，或在编辑器里输入代码。', 'error');
      return;
    }
    if (typeof api.librarySnippetSave !== 'function') {
      setStatus('当前环境不支持保存本地片段。', 'error');
      return;
    }
    saving = true;
    requestSerial += 1;
    refreshing = false;
    saveButton.disabled = true;
    saveButton.setAttribute('aria-busy', 'true');
    saveButton.textContent = '保存中…';
    setStatus('正在保存到本机片段库…', '');
    try {
      const result = await api.librarySnippetSave({ title, code: source.code, lang: source.lang });
      if (!result || !result.ok) {
        setStatus(`保存失败：${(result && result.error) || '本地保存失败，未写入片段'}`, 'error');
        return;
      }
      const record = result.record;
      const existing = snippets.findIndex((item) => item.id === record.id);
      if (existing >= 0) snippets[existing] = record;
      else snippets.push(record);
      snippets = sortSnippets(snippets);
      loadedOnce = true;
      titleInput.value = '';
      renderList();
      const origin = source.scope === 'selection'
        ? `当前选区的 ${source.code.length} 个字符`
        : `当前编辑器全文（${source.code.length} 个字符）`;
      setStatus(`已保存片段「${record.title}」，正文取自${origin}；你的编辑器和原选区没有被改动。`, 'ok');
    } catch (_) {
      setStatus('保存失败，未确认写入片段；请稍后重试。', 'error');
    } finally {
      saving = false;
      saveButton.disabled = false;
      saveButton.removeAttribute('aria-busy');
      saveButton.textContent = '保存为片段';
    }
  }

  saveButton.addEventListener('click', saveCurrentSnippet);
  titleInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveCurrentSnippet();
    }
  });

  listEl.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-snippet-action]');
    if (!button || busyId !== null) return;
    const snippet = snippets.find((item) => item.id === button.dataset.snippetId);
    const action = button.dataset.snippetAction;
    if (!snippet) return;
    const host = window.CodeLensHost || {};
    if (typeof host.applySnippet !== 'function') {
      setStatus('编辑器尚未准备好，无法放入片段。', 'error');
      return;
    }
    busyId = snippet.id;
    renderList();
    let result;
    try {
      result = host.applySnippet(snippet, action);
    } catch (_) {
      result = { ok: false, error: '浏览器拒绝了编辑器操作' };
    }
    busyId = null;
    renderList();
    if (!result || !result.ok) {
      setStatus(`没有${action === 'replace' ? '替换' : '插入'}：${(result && result.error) || '操作失败'}`, 'error');
      return;
    }
    const name = `「${snippet.title}」`;
    if (action === 'insert') {
      if (result.scope === 'after-selection') {
        setStatus(`已把${name}插入到原选区之后；原选区的文字和范围都保留，可撤销。`, 'ok');
      } else if (result.scope === 'at-caret') {
        setStatus(`已把${name}插入到编辑器光标处，可撤销。`, 'ok');
      } else {
        setStatus(`已把${name}追加到编辑器末尾，语言保持为 ${languageLabel(result.language)}；可撤销。`, 'ok');
      }
    } else if (result.scope === 'document') {
      if (result.restoredLanguage) {
        setStatus(`已用${name}替换全文，并把语言恢复为 ${languageLabel(result.language)}；Ctrl+Z 可撤销。`, 'ok');
      } else {
        setStatus(`已用${name}替换全文，语言保持为 ${languageLabel(result.language)}；可撤销。`, 'ok');
      }
    } else {
      setStatus(`已用${name}替换当前选区，其余代码和原语言保持不变；可撤销。`, 'ok');
    }
  });

  tab.addEventListener('click', () => {
    refreshSnippets();
  });

  // Keep the source summary honest when the user changes / clears selection and returns.
  document.addEventListener('selectionchange', () => {
    if (tab.classList.contains('active')) updateSourceHint();
  });

  renderList();
  window.CodeLensSnippets = {
    refresh: refreshSnippets,
    getSnippets: () => snippets.slice(),
    getView: () => ({
      loadedOnce,
      saving,
      busyId,
      count: snippets.length,
      titles: snippets.map((item) => item.title),
      status: statusEl.textContent,
      statusKind: statusEl.dataset.kind || '',
      sourceTitle: sourceTitle.textContent,
      sourceHint: sourceHint.textContent,
    }),
  };
})();
