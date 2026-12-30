/* v2 Day 15–16 · local snippet library
 * Day 15 saved a real selection (or whole source) and inserted / replaced it undoed by the browser.
 * Day 16 adds tags, combined search + tag filters, pin / edit / two-step delete and stable ordering.
 * Everything is local manual text work: no AI, network, project-file writes or automatic insertion.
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
        <span class="section-kicker v2-kicker">SNIPPETS</span>
        <h3 class="section-title">代码片段</h3>
        <p class="section-caption">把常用写法留在这台电脑：在左侧选中一段代码，给它起个名字和标签，就能整理、插入或替换到编辑器里。</p>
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
        <label class="snippet-title-field" for="snippetTags">
          <span>标签（可选，逗号分隔）</span>
          <input id="snippetTags" type="text" maxlength="300" placeholder="例如：排序, 循环, 模板" autocomplete="off">
        </label>
        <button id="snippetSave" type="button" class="library-btn primary">保存为片段</button>
      </div>
      <p id="snippetStatus" class="library-status snippet-status" role="status" aria-live="polite">打开知识库后读取本地片段；片段只保存在本机，不会自动改动编辑器。</p>
    </div>
    <div class="snippet-toolbar" aria-label="整理代码片段">
      <label class="snippet-search-field" for="snippetSearch">
        <span>搜索标题、代码、标签</span>
        <input id="snippetSearch" type="search" placeholder="输入关键词…" autocomplete="off">
      </label>
      <div class="snippet-filter-block">
        <span class="snippet-filter-label">标签筛选（需同时包含）</span>
        <div id="snippetTagFilters" class="snippet-tag-filters"></div>
      </div>
      <div class="snippet-toolbar-foot">
        <span id="snippetFilterStatus" class="snippet-filter-status">未启用筛选</span>
        <button id="snippetClearFilters" type="button" class="library-btn secondary snippet-small-btn" disabled>清除筛选</button>
      </div>
    </div>
    <div id="snippetWarnings" class="snippet-warning" role="status" hidden></div>
    <div id="snippetList" class="snippet-list"></div>
    <div id="snippetEmpty" class="library-empty snippet-empty" hidden>
      <strong>还没有保存的片段</strong>
      <p>选中左侧的一段代码，填个标题再点“保存为片段”，以后就能在这里找回。</p>
    </div>
    <div id="snippetNoMatch" class="library-empty snippet-empty" hidden>
      <strong>没有匹配的片段</strong>
      <p>换个关键词，或取消部分标签筛选再试。</p>
    </div>`;
  historyHead.parentNode.insertBefore(section, historyHead);

  const countEl = document.getElementById('snippetCount');
  const titleInput = document.getElementById('snippetTitle');
  const tagsInput = document.getElementById('snippetTags');
  const saveButton = document.getElementById('snippetSave');
  const statusEl = document.getElementById('snippetStatus');
  const listEl = document.getElementById('snippetList');
  const emptyEl = document.getElementById('snippetEmpty');
  const noMatchEl = document.getElementById('snippetNoMatch');
  const sourceTitle = document.getElementById('snippetSourceTitle');
  const sourceHint = document.getElementById('snippetSourceHint');
  const searchInput = document.getElementById('snippetSearch');
  const tagFiltersEl = document.getElementById('snippetTagFilters');
  const filterStatusEl = document.getElementById('snippetFilterStatus');
  const clearFiltersButton = document.getElementById('snippetClearFilters');
  const warningsEl = document.getElementById('snippetWarnings');

  let snippets = [];
  let loadedOnce = false;
  let refreshing = false;
  let saving = false;
  let busyId = null;
  let requestSerial = 0;
  let searchQuery = '';
  let selectedTags = new Set();
  let editingId = null;
  let pendingDeleteId = null;

  const LANG_LABELS = {
    auto: '自动', python: 'Python', javascript: 'JavaScript', typescript: 'TypeScript',
    java: 'Java', cpp: 'C++', c: 'C', go: 'Go', rust: 'Rust', sql: 'SQL', bash: 'Bash',
  };
  function languageLabel(lang) {
    if (!lang || lang === 'auto') return '自动';
    const meta = window.CodeLensLang && typeof window.CodeLensLang.langMeta === 'function' ? window.CodeLensLang.langMeta(lang) : null;
    if (meta && meta.name && meta.id === lang) return meta.name;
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
      if (a.pinned && (Number(b.pinnedAt) || 0) !== (Number(a.pinnedAt) || 0)) {
        return (Number(b.pinnedAt) || 0) - (Number(a.pinnedAt) || 0);
      }
      return ((Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
        || ((Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
        || String(a.id).localeCompare(String(b.id));
    });
  }

  function splitTagInput(text) {
    return Array.from(new Set(String(text || '').split(/[,，]/).map((tag) => tag.trim()).filter(Boolean)));
  }

  function allTags() {
    const seen = new Set();
    const tags = [];
    for (const snippet of snippets) {
      for (const tag of Array.isArray(snippet.tags) ? snippet.tags : []) {
        if (!seen.has(tag)) {
          seen.add(tag);
          tags.push(tag);
        }
      }
    }
    return tags.sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }

  function pruneSelectedTags() {
    const existing = new Set(allTags());
    selectedTags = new Set(Array.from(selectedTags).filter((tag) => existing.has(tag)));
  }

  function visibleSnippets() {
    const q = searchQuery.trim().toLowerCase();
    return snippets.filter((snippet) => {
      const tags = Array.isArray(snippet.tags) ? snippet.tags : [];
      if (!Array.from(selectedTags).every((tag) => tags.includes(tag))) return false;
      if (!q) return true;
      const hay = [snippet.title, snippet.code, tags.join(' '), languageLabel(snippet.lang)].join('\n').toLowerCase();
      return hay.includes(q);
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

  function renderTagFilters() {
    tagFiltersEl.textContent = '';
    const tags = allTags();
    if (!tags.length) {
      const none = document.createElement('span');
      none.className = 'snippet-filter-empty';
      none.textContent = '保存片段并添加标签后，可在这里组合筛选。';
      tagFiltersEl.appendChild(none);
      return;
    }
    for (const tag of tags) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'snippet-tag-filter';
      chip.dataset.snippetFilterTag = tag;
      chip.setAttribute('aria-pressed', selectedTags.has(tag) ? 'true' : 'false');
      chip.textContent = '#' + tag;
      tagFiltersEl.appendChild(chip);
    }
  }

  function renderFilters(total, visible) {
    countEl.textContent = total === visible ? `${total} 条` : `${visible} / ${total} 条`;
    const hasFilter = !!(searchQuery.trim() || selectedTags.size);
    const parts = [`显示 ${visible} / ${total} 条`];
    if (searchQuery.trim()) parts.push(`搜索“${searchQuery.trim()}”`);
    if (selectedTags.size) parts.push(`${selectedTags.size} 个标签同时包含`);
    if (!hasFilter) parts[0] = '未启用筛选';
    filterStatusEl.textContent = parts.join(' · ');
    clearFiltersButton.disabled = !hasFilter;
    renderTagFilters();
  }

  function button(label, cls, attrs) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = cls;
    el.textContent = label;
    Object.entries(attrs || {}).forEach(([key, value]) => {
      el.setAttribute(key, value);
    });
    return el;
  }

  function renderEditForm(snippet, container) {
    const form = document.createElement('div');
    form.className = 'snippet-edit-form';
    const titleField = document.createElement('label');
    titleField.className = 'snippet-edit-field';
    titleField.textContent = '标题';
    const editTitle = document.createElement('input');
    editTitle.type = 'text';
    editTitle.maxLength = 120;
    editTitle.dataset.snippetEditTitle = snippet.id;
    editTitle.value = snippet.title;
    editTitle.autocomplete = 'off';
    titleField.appendChild(editTitle);
    const tagsField = document.createElement('label');
    tagsField.className = 'snippet-edit-field';
    tagsField.textContent = '标签（逗号分隔）';
    const editTags = document.createElement('input');
    editTags.type = 'text';
    editTags.maxLength = 300;
    editTags.dataset.snippetEditTags = snippet.id;
    editTags.value = (snippet.tags || []).join(', ');
    editTags.placeholder = '例如：排序, 循环';
    editTags.autocomplete = 'off';
    tagsField.appendChild(editTags);
    const buttons = document.createElement('div');
    buttons.className = 'snippet-edit-buttons';
    buttons.appendChild(button('保存整理', 'library-btn primary snippet-btn', { 'data-snippet-manage': 'save-edit', 'data-snippet-id': snippet.id }));
    buttons.appendChild(button('取消', 'library-btn secondary snippet-btn', { 'data-snippet-manage': 'cancel-edit', 'data-snippet-id': snippet.id }));
    form.append(titleField, tagsField, buttons);
    container.appendChild(form);
  }

  function renderList() {
    pruneSelectedTags();
    const visible = visibleSnippets();
    emptyEl.hidden = snippets.length > 0;
    noMatchEl.hidden = !(snippets.length > 0 && visible.length === 0);
    listEl.textContent = '';
    for (const snippet of visible) {
      const card = document.createElement('article');
      card.className = 'snippet-card' + (snippet.pinned ? ' pinned' : '');
      card.dataset.id = snippet.id;

      const head = document.createElement('div');
      head.className = 'snippet-card-head';
      const titleWrap = document.createElement('div');
      titleWrap.className = 'snippet-title-wrap';
      const title = document.createElement('h4');
      title.textContent = snippet.title;
      titleWrap.appendChild(title);
      if (snippet.pinned) {
        const pinBadge = document.createElement('span');
        pinBadge.className = 'snippet-pin-badge';
        pinBadge.textContent = '置顶';
        titleWrap.appendChild(pinBadge);
      }
      head.appendChild(titleWrap);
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

      const tagsRow = document.createElement('div');
      tagsRow.className = 'snippet-card-tags';
      const tags = Array.isArray(snippet.tags) ? snippet.tags : [];
      if (tags.length) {
        for (const tag of tags) {
          const chip = document.createElement('span');
          chip.className = 'snippet-card-tag';
          chip.textContent = '#' + tag;
          tagsRow.appendChild(chip);
        }
      } else {
        const none = document.createElement('span');
        none.className = 'snippet-card-tag empty';
        none.textContent = '暂无标签';
        tagsRow.appendChild(none);
      }

      const pre = document.createElement('pre');
      pre.className = 'snippet-code';
      pre.tabIndex = 0;
      pre.setAttribute('aria-label', `片段 ${snippet.title} 的代码`);
      pre.textContent = snippet.code;

      const manage = document.createElement('div');
      manage.className = 'snippet-manage';
      const manageHint = document.createElement('span');
      manageHint.className = 'snippet-manage-hint';
      manageHint.textContent = snippet.pinned ? '已置顶：同类置顶中最近置顶的排在前面。' : '整理只改变片段库，不会改动左侧代码。';
      const manageButtons = document.createElement('div');
      manageButtons.className = 'snippet-manage-buttons';
      const disabled = busyId !== null;
      const editButton = button(editingId === snippet.id ? '正在编辑' : '编辑标签', 'library-btn secondary snippet-small-btn', {
        'data-snippet-manage': 'edit', 'data-snippet-id': snippet.id, 'aria-expanded': editingId === snippet.id ? 'true' : 'false',
      });
      editButton.disabled = disabled;
      const pinButton = button(snippet.pinned ? '取消置顶' : '置顶', 'library-btn secondary snippet-small-btn', {
        'data-snippet-manage': 'pin', 'data-snippet-id': snippet.id,
      });
      pinButton.disabled = disabled;
      const deleteLabel = pendingDeleteId === snippet.id ? '确认删除' : '删除';
      const deleteButton = button(deleteLabel, 'library-btn snippet-small-btn danger' + (pendingDeleteId === snippet.id ? ' confirm' : ''), {
        'data-snippet-manage': 'delete', 'data-snippet-id': snippet.id,
      });
      deleteButton.disabled = disabled;
      manageButtons.append(editButton, pinButton, deleteButton);
      manage.append(manageHint, manageButtons);

      card.append(head, tagsRow, pre, manage);
      if (editingId === snippet.id) renderEditForm(snippet, card);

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
        const actionButton = document.createElement('button');
        actionButton.type = 'button';
        actionButton.className = cls;
        actionButton.dataset.snippetAction = action;
        actionButton.dataset.snippetId = snippet.id;
        actionButton.disabled = busyId !== null;
        actionButton.textContent = busyId === snippet.id ? '处理中…' : label;
        buttons.appendChild(actionButton);
      }
      actions.append(note, buttons);
      card.appendChild(actions);
      listEl.appendChild(card);
    }
    renderFilters(snippets.length, visible.length);
    updateSourceHint();
  }

  function snippetWarnings(warnings) {
    const relevant = (Array.isArray(warnings) ? warnings : []).filter((w) => w && (
      w.kind === 'file-quarantined' || w.kind === 'quarantine-failed'
      || (w.kind === 'records-quarantined' && w.recordType === 'snippets')
    ));
    if (!relevant.length) return '';
    const messages = [];
    for (const w of relevant) {
      if (w.kind === 'file-quarantined') messages.push(`本地数据文件损坏，已原样移入隔离文件 ${w.file}；片段库从空白重新开始。`);
      else if (w.kind === 'records-quarantined') messages.push(`${w.count} 条损坏片段已移入隔离文件 ${w.file}，其余片段正常保留。`);
      else messages.push('检测到损坏片段，但隔离副本未能写入；本次未自动覆盖原文件，请先备份 library.json。');
    }
    return messages.join(' ');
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
        editingId = null;
        pendingDeleteId = null;
        warningsEl.hidden = true;
        renderList();
        setStatus(`读取片段失败：${(result && result.error) || '未知错误'}`, 'error');
        return;
      }
      snippets = sortSnippets(Array.isArray(result.snippets) ? result.snippets : []);
      loadedOnce = true;
      editingId = null;
      pendingDeleteId = null;
      const warning = snippetWarnings(result.warnings);
      warningsEl.hidden = !warning;
      warningsEl.textContent = warning;
      renderList();
      if (!quiet) {
        if (snippets.length) setStatus(`已读取 ${snippets.length} 条本地片段。保存、插入、替换、整理都由你手动触发。`, warning ? 'warn' : 'ok');
        else setStatus('还没有保存的片段。选中左侧代码、填写标题，再保存即可。', warning ? 'warn' : '');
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
    const tags = splitTagInput(tagsInput.value);
    saving = true;
    requestSerial += 1;
    refreshing = false;
    saveButton.disabled = true;
    saveButton.setAttribute('aria-busy', 'true');
    saveButton.textContent = '保存中…';
    setStatus('正在保存到本机片段库…', '');
    try {
      const result = await api.librarySnippetSave({ title, code: source.code, lang: source.lang, tags });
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
      tagsInput.value = '';
      editingId = null;
      pendingDeleteId = null;
      renderList();
      const origin = source.scope === 'selection'
        ? `当前选区的 ${source.code.length} 个字符`
        : `当前编辑器全文（${source.code.length} 个字符）`;
      const tagNote = record.tags && record.tags.length ? `，标签：${record.tags.map((tag) => '#' + tag).join(' ')}` : '';
      setStatus(`已保存片段「${record.title}」${tagNote}，正文取自${origin}；你的编辑器和原选区没有被改动。`, 'ok');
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
  tagsInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveCurrentSnippet();
    }
  });

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    pendingDeleteId = null;
    renderList();
  });

  tagFiltersEl.addEventListener('click', (event) => {
    const chip = event.target.closest('button[data-snippet-filter-tag]');
    if (!chip) return;
    const tag = chip.dataset.snippetFilterTag;
    if (selectedTags.has(tag)) selectedTags.delete(tag);
    else selectedTags.add(tag);
    pendingDeleteId = null;
    renderList();
  });

  clearFiltersButton.addEventListener('click', () => {
    searchInput.value = '';
    searchQuery = '';
    selectedTags = new Set();
    pendingDeleteId = null;
    renderList();
    setStatus('已清除搜索和标签筛选，显示全部片段；整理操作仍由你手动进行。', 'ok');
  });

  async function handleManageClick(button) {
    const id = button.dataset.snippetId;
    const action = button.dataset.snippetManage;
    const snippet = snippets.find((item) => item.id === id);
    if (!snippet && !['save-edit', 'cancel-edit'].includes(action)) return;
    if (action === 'cancel-edit') {
      editingId = null;
      pendingDeleteId = null;
      renderList();
      setStatus('已取消编辑，片段没有改变。', '');
      return;
    }
    if (action === 'edit') {
      pendingDeleteId = null;
      editingId = editingId === id ? null : id;
      renderList();
      const input = document.querySelector(`#snippetList input[data-snippet-edit-title=${JSON.stringify(id)}]`);
      if (input) input.focus();
      return;
    }
    if (action === 'save-edit') {
      const form = button.closest('.snippet-edit-form');
      const editTitle = form && form.querySelector('input[data-snippet-edit-title]');
      const editTags = form && form.querySelector('input[data-snippet-edit-tags]');
      const title = editTitle ? editTitle.value.trim() : '';
      const tags = splitTagInput(editTags ? editTags.value : '');
      if (!title) {
        setStatus('片段标题不能为空，未保存整理。', 'error');
        if (editTitle) editTitle.focus();
        return;
      }
      if (typeof api.librarySnippetUpdate !== 'function') {
        setStatus('当前环境不支持整理本地片段。', 'error');
        return;
      }
      pendingDeleteId = null;
      busyId = id;
      renderList();
      let result;
      try {
        result = await api.librarySnippetUpdate({ id, title, tags });
      } catch (_) {
        result = null;
      }
      busyId = null;
      if (!result || !result.ok) {
        editingId = id;
        renderList();
        setStatus(`没有保存整理：${(result && result.error) || '本地保存失败'}`, 'error');
        return;
      }
      snippets = snippets.map((item) => item.id === id ? result.record : item);
      snippets = sortSnippets(snippets);
      editingId = null;
      renderList();
      const normalizedTags = result.record.tags && result.record.tags.length
        ? `标签为 ${result.record.tags.map((tag) => '#' + tag).join(' ')}` : '未添加标签';
      setStatus(`已保存片段「${result.record.title}」的标题和标签：${normalizedTags}；重复标签已合并，未改动代码或编辑器。`, 'ok');
      return;
    }
    if (!snippet || busyId !== null) return;
    if (action === 'pin') {
      if (typeof api.librarySnippetSetPinned !== 'function') {
        setStatus('当前环境不支持置顶本地片段。', 'error');
        return;
      }
      const wantPinned = !snippet.pinned;
      pendingDeleteId = null;
      editingId = null;
      busyId = id;
      renderList();
      let result;
      try {
        result = await api.librarySnippetSetPinned({ id, pinned: wantPinned });
      } catch (_) {
        result = null;
      }
      busyId = null;
      if (!result || !result.ok) {
        renderList();
        setStatus(`没有改变置顶状态：${(result && result.error) || '本地保存失败'}`, 'error');
        return;
      }
      snippets = sortSnippets(snippets.map((item) => item.id === id ? result.record : item));
      renderList();
      setStatus(wantPinned ? `已置顶片段「${snippet.title}」；同类置顶中最近置顶的排在前面。` : `已取消置顶片段「${snippet.title}」，恢复按更新时间排序。`, 'ok');
      return;
    }
    if (action === 'delete') {
      if (pendingDeleteId !== id) {
        pendingDeleteId = id;
        editingId = null;
        renderList();
        setStatus(`再点一次“确认删除”才会删除片段「${snippet.title}」；删除后不会出现在列表，也不能再插入。`, 'warn');
        return;
      }
      if (typeof api.librarySnippetDelete !== 'function') {
        setStatus('当前环境不支持删除本地片段。', 'error');
        return;
      }
      busyId = id;
      renderList();
      let result;
      try {
        result = await api.librarySnippetDelete({ id });
      } catch (_) {
        result = null;
      }
      busyId = null;
      pendingDeleteId = null;
      if (!result || !result.ok) {
        renderList();
        setStatus(`没有删除片段：${(result && result.error) || '本地删除失败'}`, 'error');
        return;
      }
      snippets = snippets.filter((item) => item.id !== id);
      if (editingId === id) editingId = null;
      renderList();
      setStatus(`已删除片段「${snippet.title}」；它已从本地片段库移除，不能再插入，重启后也不会恢复。`, 'ok');
    }
  }

  listEl.addEventListener('click', async (event) => {
    const manageButton = event.target.closest('button[data-snippet-manage]');
    if (manageButton) {
      const action = manageButton.dataset.snippetManage;
      if (!['save-edit', 'cancel-edit'].includes(action) && busyId !== null) return;
      await handleManageClick(manageButton);
      return;
    }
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
    pendingDeleteId = null;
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
      editingId,
      pendingDeleteId,
      count: snippets.length,
      titles: snippets.map((item) => item.title),
      visibleCount: visibleSnippets().length,
      searchQuery,
      selectedTags: Array.from(selectedTags),
      availableTags: allTags(),
      status: statusEl.textContent,
      statusKind: statusEl.dataset.kind || '',
      sourceTitle: sourceTitle.textContent,
      sourceHint: sourceHint.textContent,
      warning: warningsEl.hidden ? '' : warningsEl.textContent,
    }),
  };
})();
