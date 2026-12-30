/* CodeLens v2 · Day 13–14 — persistent local explanations, then findable and manageable history. */
(() => {
  'use strict';
  const api = window.api || {};
  const nav = document.getElementById('rightTabs');
  const body = document.querySelector('#tab-tests') && document.querySelector('#tab-tests').parentElement;
  if (!nav || !body || document.getElementById('tab-library')) return;

  const LEVEL_LABEL = { newbie: '新手', beginner: '初学者', reader: '能看懂', expert: '大佬' };
  const LANG_LABEL = { auto: '自动识别', python: 'Python', javascript: 'JavaScript', cpp: 'C / C++', java: 'Java', go: 'Go', rust: 'Rust' };
  function languageLabel(lang) {
    if (!lang || lang === 'auto') return '自动识别';
    const meta = window.CodeLensLang && typeof window.CodeLensLang.langMeta === 'function' ? window.CodeLensLang.langMeta(lang) : null;
    if (meta && meta.name && meta.id === lang) return meta.name;
    return LANG_LABEL[lang] || String(lang);
  }
  let histories = [];
  let loadingId = '';
  let actingId = '';
  let pendingDeleteId = '';
  let requestSerial = 0;
  let latestWarning = '';
  let query = '';
  let filterLang = '';
  let filterTarget = '';
  let filterLevel = '';

  const tab = document.createElement('button');
  tab.className = 'tab tab-group-start';
  tab.dataset.tab = 'library';
  tab.id = 'libraryTab';
  tab.textContent = '知识库';
  nav.appendChild(tab);

  const page = document.createElement('section');
  page.className = 'tab-page library-page';
  page.id = 'tab-library';
  page.innerHTML = `
    <div class="run-hero library-hero v2-view-header">
      <div class="eyebrow v2-kicker">LOCAL LIBRARY</div>
      <div class="library-heading">
        <div>
          <h2>讲过的代码、存下的片段，留在这里</h2>
          <p>完整讲解会自动保存在本机，常用代码也可存成片段。关闭再打开仍能找回；不需要联网，也不会上传到云端。</p>
        </div>
        <span class="run-language-pill run-lang-badge">本地保存 · 关闭后仍在</span>
      </div>
    </div>
    <div class="library-section-head">
      <div>
        <span class="box-title v2-kicker">HISTORY</span>
        <h3>讲解历史</h3>
      </div>
      <span id="historyCount" class="library-count">0 条</span>
    </div>
    <div class="library-toolbar" role="search" aria-label="搜索和筛选讲解历史">
      <label class="library-field library-search-field">
        <span>搜索</span>
        <input id="historySearch" type="search" autocomplete="off" placeholder="搜索标题、代码或讲解内容">
      </label>
      <label class="library-field">
        <span>语言</span>
        <select id="historyLangFilter" aria-label="按语言筛选历史"><option value="">全部语言</option></select>
      </label>
      <label class="library-field">
        <span>目标</span>
        <select id="historyTargetFilter" aria-label="按讲解目标筛选历史"><option value="">全部目标</option></select>
      </label>
      <label class="library-field">
        <span>等级</span>
        <select id="historyLevelFilter" aria-label="按讲解等级筛选历史"><option value="">全部等级</option></select>
      </label>
      <button id="historyClearFilters" class="library-btn secondary" type="button" disabled>清除筛选</button>
    </div>
    <div id="libraryStatus" class="library-status" role="status" aria-live="polite">正在读取本机历史…</div>
    <div id="historyList" class="history-list" aria-label="已保存的讲解历史"></div>
    <div id="historyEmpty" class="library-empty" hidden>
      <strong>还没有历史记录</strong>
      <p>选一段代码，点「解析并讲解」。完整讲解生成后，会在这里自动出现。讲解失败、取消或还没结束时，不会保存半截内容。</p>
    </div>
    <div id="historyNoMatch" class="library-empty" hidden>
      <strong>没有符合条件的记录</strong>
      <p>换一个关键词，或清除语言、目标和等级筛选。这里只筛选列表，不会修改已经保存的历史。</p>
    </div>
    <div class="library-footnote">相同的代码、语言、等级和讲解目标会更新原记录；不同语言、等级或目标会分别保留。置顶记录排在最前，其余按最近更新排序。载入会替换当前编辑器和讲解；载入后仍可正常编辑、重新讲解或继续调试。</div>
  `;
  body.appendChild(page);

  const list = page.querySelector('#historyList');
  const empty = page.querySelector('#historyEmpty');
  const noMatch = page.querySelector('#historyNoMatch');
  const status = page.querySelector('#libraryStatus');
  const count = page.querySelector('#historyCount');
  const search = page.querySelector('#historySearch');
  const langFilter = page.querySelector('#historyLangFilter');
  const targetFilter = page.querySelector('#historyTargetFilter');
  const levelFilter = page.querySelector('#historyLevelFilter');
  const clearFilters = page.querySelector('#historyClearFilters');

  function setStatus(text, tone) {
    status.textContent = text;
    status.dataset.tone = tone || '';
  }

  function setActionStatus(text, tone) {
    if (latestWarning) setStatus(latestWarning, 'warn');
    else setStatus(text, tone);
  }

  function formatTime(ms) {
    try {
      return new Date(ms).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
    } catch (_) {
      return '时间未知';
    }
  }

  function codeExcerpt(code) {
    const lines = String(code || '').split(/\r?\n/);
    return lines.slice(0, 4).join('\n').slice(0, 220);
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function targetLabel(record) {
    return record.targetLabel || (record.target === 'overall' ? '整体代码' : '模块片段');
  }

  function warningMessage(warnings) {
    if (!Array.isArray(warnings) || !warnings.length) return '';
    if (warnings.some((item) => item && item.kind === 'quarantine-failed')) {
      return '发现损坏的历史数据，但暂时无法写入隔离文件。当前不会覆盖原数据；请检查本机磁盘权限后重试。';
    }
    const movedFile = warnings.find((item) => item && item.kind === 'file-quarantined');
    if (movedFile) return '本机历史文件损坏，已原样移到隔离文件「' + movedFile.file + '」，列表从空开始；之后的新记录仍可正常保存。';
    const movedRecords = warnings.find((item) => item && item.kind === 'records-quarantined');
    if (movedRecords) {
      return '发现并隔离了 ' + movedRecords.count + ' 条损坏的历史记录，原始数据保留在本机隔离文件「' + movedRecords.file + '」，其余记录可正常使用。';
    }
    if (warnings.some((item) => item && item.kind === 'repair-write-failed')) {
      return '已读取可用的历史记录，但整理后的文件暂时未能写回本机；列表仍可使用，稍后重试保存。';
    }
    return '';
  }

  function fillSelect(select, entries, selected) {
    const keep = entries.some((entry) => entry.value === selected) ? selected : '';
    select.textContent = '';
    const all = el('option', '', select.dataset.allLabel || '全部');
    all.value = '';
    select.appendChild(all);
    entries.forEach((entry) => {
      const option = el('option', '', entry.label);
      option.value = entry.value;
      select.appendChild(option);
    });
    select.value = keep;
    return keep;
  }

  function syncFilterOptions() {
    const languages = new Map();
    const targets = new Map();
    const levels = new Map();
    histories.forEach((record) => {
      const lang = record.lang || 'auto';
      languages.set(lang, languageLabel(lang));
      const target = record.target || 'overall';
      targets.set(target, targetLabel(record));
      const level = record.level || 'reader';
      levels.set(level, LEVEL_LABEL[level] || level);
    });
    const entries = (map) => Array.from(map, ([value, label]) => ({ value, label }))
      .sort((a, b) => String(a.label).localeCompare(String(b.label), 'zh-CN'));
    langFilter.dataset.allLabel = '全部语言';
    targetFilter.dataset.allLabel = '全部目标';
    levelFilter.dataset.allLabel = '全部等级';
    filterLang = fillSelect(langFilter, entries(languages), filterLang);
    filterTarget = fillSelect(targetFilter, entries(targets), filterTarget);
    filterLevel = fillSelect(levelFilter, entries(levels), filterLevel);
  }

  function filtersActive() {
    return !!(query.trim() || filterLang || filterTarget || filterLevel);
  }

  function filteredHistories() {
    const needle = query.trim().toLowerCase();
    return histories.filter((record) => {
      if (filterLang && record.lang !== filterLang) return false;
      if (filterTarget && record.target !== filterTarget) return false;
      if (filterLevel && record.level !== filterLevel) return false;
      if (!needle) return true;
      const haystack = [record.title, record.code, record.explanation.content, targetLabel(record), languageLabel(record.lang), LEVEL_LABEL[record.level] || record.level]
        .join('\n').toLowerCase();
      return haystack.includes(needle);
    });
  }

  function makeHistoryCard(record) {
    const busy = actingId === record.id || loadingId === record.id;
    const article = el('article', 'history-card' + (record.pinned ? ' is-pinned' : ''));
    article.dataset.id = record.id;
    article.dataset.lang = record.lang || 'auto';
    article.dataset.level = record.level || 'reader';
    article.dataset.target = record.target || 'overall';
    article.dataset.pinned = record.pinned ? 'true' : 'false';
    const head = el('div', 'history-card-head');
    const titleWrap = el('div', 'history-title-wrap');
    const title = el('h4', 'history-title', record.title || '未命名代码');
    title.title = record.title || '未命名代码';
    const meta = el('div', 'history-meta');
    if (record.pinned) meta.appendChild(el('span', 'history-pin-badge', '置顶'));
    meta.appendChild(el('span', 'history-pill', languageLabel(record.lang)));
    meta.appendChild(el('span', 'history-pill history-level', LEVEL_LABEL[record.level] || record.level || '能看懂'));
    meta.appendChild(el('span', 'history-pill history-target', targetLabel(record)));
    meta.appendChild(el('span', 'history-source' + (record.explanation.ai ? ' is-ai' : ''), record.explanation.ai ? 'AI 生成 · 保存的完整讲解' : '本地解析 · 保存的完整讲解'));
    meta.appendChild(el('span', 'history-time', formatTime(record.updatedAt || record.createdAt)));
    titleWrap.appendChild(title);
    titleWrap.appendChild(meta);
    head.appendChild(titleWrap);

    const actions = el('div', 'history-actions');
    const load = el('button', 'library-btn history-load', loadingId === record.id ? '载入中…' : '载入这份记录');
    load.type = 'button';
    load.dataset.action = 'load-history';
    load.dataset.id = record.id;
    load.disabled = busy;
    load.setAttribute('aria-label', '载入历史记录：' + (record.title || '未命名代码'));
    actions.appendChild(load);
    const pin = el('button', 'library-btn secondary history-pin', record.pinned ? '取消置顶' : '置顶');
    pin.type = 'button';
    pin.dataset.action = 'pin-history';
    pin.dataset.id = record.id;
    pin.disabled = busy;
    pin.setAttribute('aria-pressed', record.pinned ? 'true' : 'false');
    pin.setAttribute('aria-label', (record.pinned ? '取消置顶：' : '置顶：') + (record.title || '未命名代码'));
    actions.appendChild(pin);
    if (pendingDeleteId === record.id) {
      const confirmDelete = el('button', 'library-btn danger', busy ? '删除中…' : '确认删除');
      confirmDelete.type = 'button';
      confirmDelete.dataset.action = 'confirm-delete-history';
      confirmDelete.dataset.id = record.id;
      confirmDelete.disabled = busy;
      actions.appendChild(confirmDelete);
      const cancelDelete = el('button', 'library-btn secondary', '取消');
      cancelDelete.type = 'button';
      cancelDelete.dataset.action = 'cancel-delete-history';
      cancelDelete.dataset.id = record.id;
      cancelDelete.disabled = busy;
      actions.appendChild(cancelDelete);
    } else {
      const del = el('button', 'library-btn ghost-danger', '删除');
      del.type = 'button';
      del.dataset.action = 'delete-history';
      del.dataset.id = record.id;
      del.disabled = busy;
      del.setAttribute('aria-label', '删除历史记录：' + (record.title || '未命名代码'));
      actions.appendChild(del);
    }
    head.appendChild(actions);
    article.appendChild(head);

    const grid = el('div', 'history-preview-grid');
    const codeBox = el('div', 'history-preview history-code-preview');
    codeBox.appendChild(el('span', 'history-preview-label', '保存的代码 · ' + String(record.code).split(/\r?\n/).length + ' 行'));
    codeBox.appendChild(el('pre', '', codeExcerpt(record.code)));
    const explainBox = el('div', 'history-preview history-explain-preview');
    explainBox.appendChild(el('span', 'history-preview-label', '保存的讲解 · 摘录'));
    const excerpt = String(record.explanation.content).replace(/[#*`>_|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
    explainBox.appendChild(el('p', '', excerpt || '（无摘录）'));
    grid.appendChild(codeBox);
    grid.appendChild(explainBox);
    article.appendChild(grid);
    return article;
  }

  function renderHistories() {
    syncFilterOptions();
    if (pendingDeleteId && !histories.some((record) => record.id === pendingDeleteId)) pendingDeleteId = '';
    const visible = filteredHistories();
    const active = filtersActive();
    count.textContent = active ? visible.length + ' / ' + histories.length + ' 条' : histories.length + ' 条';
    empty.hidden = histories.length > 0;
    noMatch.hidden = !(histories.length > 0 && visible.length === 0);
    list.hidden = visible.length === 0;
    clearFilters.disabled = !active;
    list.textContent = '';
    visible.forEach((record) => list.appendChild(makeHistoryCard(record)));
  }

  async function refreshHistories() {
    if (!api.libraryHistoryList) {
      latestWarning = '';
      setStatus('当前环境不支持本地历史记录。', 'error');
      histories = [];
      renderHistories();
      return;
    }
    const serial = ++requestSerial;
    try {
      const result = await api.libraryHistoryList();
      if (serial !== requestSerial) return;
      if (!result || !result.ok) {
        setStatus('读取历史失败：' + ((result && result.error) || '未知错误'), 'error');
        return;
      }
      histories = Array.isArray(result.histories) ? result.histories : [];
      latestWarning = warningMessage(result.warnings);
      renderHistories();
      if (latestWarning) setStatus(latestWarning, 'warn');
      else if (histories.length) {
        setStatus('已从本机读取 ' + histories.length + ' 份保存记录。相同的文档会更新原记录；可以搜索、筛选、置顶或删除。', '');
      } else setStatus('本机还没有保存过讲解。', '');
    } catch (err) {
      if (serial !== requestSerial) return;
      setStatus('读取历史失败，请稍后再试。', 'error');
    }
  }

  async function onExplainCompleted(event) {
    const detail = event && event.detail;
    if (!detail || !String(detail.code || '').trim() || !String(detail.content || '').trim()) return;
    if (!api.libraryHistorySave) return;
    try {
      const result = await api.libraryHistorySave({
        code: detail.code,
        lang: detail.lang,
        level: detail.level,
        target: detail.target,
        targetLabel: detail.targetLabel,
        explanation: { content: detail.content, ai: !!detail.ai },
      });
      if (!result || !result.ok) {
        setStatus('自动保存失败：' + ((result && result.error) || '未能写入本机') + '。当前编辑器里的内容不受影响。', 'error');
        return;
      }
      await refreshHistories();
      const title = result.record && result.record.title || '未命名代码';
      setActionStatus((result.updated ? '已更新原记录：「' : '已自动保存到本机：「') + title + '」。', 'saved');
    } catch (err) {
      setStatus('自动保存失败，当前编辑器里的内容不受影响。', 'error');
    }
  }

  async function loadRecord(record) {
    // app.js publishes CodeLensHost during its init, after this module file is evaluated.
    const host = window.CodeLensHost || {};
    if (typeof host.loadHistoryRecord !== 'function') {
      setStatus('暂时无法载入记录。', 'error');
      return;
    }
    loadingId = record.id;
    renderHistories();
    try {
      const result = await host.loadHistoryRecord(record);
      if (!result || !result.ok) {
        setStatus('载入失败：' + ((result && result.error) || '记录不可用') + '。当前内容未被替换。', 'error');
        return;
      }
      setActionStatus('已载入「' + (record.title || '未命名代码') + '」保存时的代码和完整讲解。', 'saved');
    } catch (err) {
      setStatus('载入失败：' + ((err && err.message) || '未知错误'), 'error');
    } finally {
      loadingId = '';
      renderHistories();
    }
  }

  async function togglePin(record) {
    if (!api.libraryHistoryPin) {
      setStatus('当前环境不支持置顶历史记录。', 'error');
      return;
    }
    actingId = record.id;
    pendingDeleteId = '';
    renderHistories();
    try {
      const result = await api.libraryHistoryPin(record.id, !record.pinned);
      if (!result || !result.ok) {
        setStatus('置顶状态未改变：' + ((result && result.error) || '未知错误'), 'error');
        return;
      }
      await refreshHistories();
      setActionStatus(result.record && result.record.pinned ? '已置顶「' + (record.title || '未命名代码') + '」，置顶记录排在最前。' : '已取消置顶「' + (record.title || '未命名代码') + '」。', 'saved');
    } catch (err) {
      setStatus('置顶状态未改变，请稍后再试。', 'error');
    } finally {
      actingId = '';
      renderHistories();
    }
  }

  async function confirmDelete(record) {
    if (!api.libraryHistoryDelete) {
      setStatus('当前环境不支持删除历史记录。', 'error');
      return;
    }
    actingId = record.id;
    renderHistories();
    try {
      const result = await api.libraryHistoryDelete(record.id);
      if (!result || !result.ok) {
        setStatus('删除失败：' + ((result && result.error) || '未知错误') + '。原记录仍保留。', 'error');
        return;
      }
      pendingDeleteId = '';
      await refreshHistories();
      setActionStatus('已删除「' + (record.title || '未命名代码') + '」。这次删除会保存到本机，重启后也不会回来。', 'saved');
    } catch (err) {
      setStatus('删除失败，原记录仍保留在本机。', 'error');
    } finally {
      actingId = '';
      renderHistories();
    }
  }

  list.addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-action]');
    if (!btn || btn.disabled) return;
    const record = histories.find((item) => item.id === btn.dataset.id);
    if (!record) return;
    const action = btn.dataset.action;
    if (action === 'load-history') await loadRecord(record);
    else if (action === 'pin-history') await togglePin(record);
    else if (action === 'delete-history') {
      pendingDeleteId = record.id;
      renderHistories();
    } else if (action === 'cancel-delete-history') {
      pendingDeleteId = '';
      renderHistories();
    } else if (action === 'confirm-delete-history') await confirmDelete(record);
  });

  search.addEventListener('input', () => {
    query = search.value || '';
    renderHistories();
  });
  langFilter.addEventListener('change', () => {
    filterLang = langFilter.value;
    renderHistories();
  });
  targetFilter.addEventListener('change', () => {
    filterTarget = targetFilter.value;
    renderHistories();
  });
  levelFilter.addEventListener('change', () => {
    filterLevel = levelFilter.value;
    renderHistories();
  });
  clearFilters.addEventListener('click', () => {
    query = '';
    filterLang = '';
    filterTarget = '';
    filterLevel = '';
    search.value = '';
    renderHistories();
    setStatus('已清除搜索和筛选条件，' + histories.length + ' 条记录全部显示。', '');
  });

  document.addEventListener('codelens:explain-completed', onExplainCompleted);
  refreshHistories();

  // Small read-only hook for acceptance tests and later library management.
  window.CodeLensLibrary = {
    refresh: refreshHistories,
    getHistories: () => histories.slice(),
    getView: () => ({
      total: histories.length,
      visibleIds: filteredHistories().map((record) => record.id),
      query,
      filterLang,
      filterTarget,
      filterLevel,
      pendingDeleteId,
    }),
  };
})();
