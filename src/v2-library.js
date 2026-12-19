/* CodeLens v2 · Day 13 — local explain history (offline-first closure). */
(() => {
  'use strict';
  const api = window.api || {};
  const nav = document.getElementById('rightTabs');
  const body = document.querySelector('#tab-tests') && document.querySelector('#tab-tests').parentElement;
  if (!nav || !body || document.getElementById('tab-library')) return;

  const LEVEL_LABEL = { newbie: '新手', beginner: '初学者', reader: '能看懂', expert: '大佬' };
  const LANG_LABEL = { auto: '自动识别', python: 'Python', javascript: 'JavaScript', cpp: 'C / C++', java: 'Java', go: 'Go', rust: 'Rust' };
  let histories = [];
  let loadingId = '';
  let requestSerial = 0;

  const tab = document.createElement('button');
  tab.className = 'tab';
  tab.dataset.tab = 'library';
  tab.id = 'libraryTab';
  tab.textContent = '知识库';
  nav.appendChild(tab);

  const page = document.createElement('section');
  page.className = 'tab-page library-page';
  page.id = 'tab-library';
  page.innerHTML = `
    <div class="run-hero library-hero">
      <div class="eyebrow">LOCAL LIBRARY</div>
      <div class="library-heading">
        <div>
          <h2>讲过的代码，留在这里</h2>
          <p>每次讲解正常完成后自动保存在这台电脑。关闭再打开，仍能找回来继续看；不需要联网，也不会上传到云端。</p>
        </div>
        <span class="run-lang-badge">本地保存 · 关闭后仍在</span>
      </div>
    </div>
    <div class="library-section-head">
      <div>
        <span class="box-title">HISTORY</span>
        <h3>讲解历史</h3>
      </div>
      <span id="historyCount" class="library-count">0 条</span>
    </div>
    <div id="libraryStatus" class="library-status" role="status" aria-live="polite">正在读取本机历史…</div>
    <div id="historyList" class="history-list" aria-label="已保存的讲解历史"></div>
    <div id="historyEmpty" class="library-empty" hidden>
      <strong>还没有历史记录</strong>
      <p>选一段代码，点「解析并讲解」。完整讲解生成后，会在这里自动出现。讲解失败、取消或还没结束时，不会保存半截内容。</p>
    </div>
    <div class="library-footnote">这里只保存讲解完成时的代码与完整讲解。载入会替换当前编辑器和讲解；载入后仍可正常编辑、重新讲解或继续调试。</div>
  `;
  body.appendChild(page);

  const list = page.querySelector('#historyList');
  const empty = page.querySelector('#historyEmpty');
  const status = page.querySelector('#libraryStatus');
  const count = page.querySelector('#historyCount');

  function setStatus(text, tone) {
    status.textContent = text;
    status.dataset.tone = tone || '';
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

  function makeHistoryCard(record) {
    const article = el('article', 'history-card');
    article.dataset.id = record.id;
    article.dataset.lang = record.lang || 'auto';
    const head = el('div', 'history-card-head');
    const titleWrap = el('div', 'history-title-wrap');
    const title = el('h4', 'history-title', record.title || '未命名代码');
    title.title = record.title || '未命名代码';
    const meta = el('div', 'history-meta');
    meta.appendChild(el('span', 'history-pill', LANG_LABEL[record.lang] || record.lang || '自动识别'));
    meta.appendChild(el('span', 'history-pill history-level', LEVEL_LABEL[record.level] || record.level || '能看懂'));
    meta.appendChild(el('span', 'history-source' + (record.explanation.ai ? ' is-ai' : ''), record.explanation.ai ? 'AI 生成 · 保存的完整讲解' : '本地解析 · 保存的完整讲解'));
    meta.appendChild(el('span', 'history-time', formatTime(record.updatedAt || record.createdAt)));
    titleWrap.appendChild(title);
    titleWrap.appendChild(meta);
    head.appendChild(titleWrap);
    const load = el('button', 'library-btn history-load', loadingId === record.id ? '载入中…' : '载入这份记录');
    load.type = 'button';
    load.dataset.action = 'load-history';
    load.dataset.id = record.id;
    load.disabled = loadingId === record.id;
    load.setAttribute('aria-label', '载入历史记录：' + (record.title || '未命名代码'));
    head.appendChild(load);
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
    list.textContent = '';
    count.textContent = histories.length + ' 条';
    empty.hidden = histories.length > 0;
    list.hidden = histories.length === 0;
    histories.forEach((record) => list.appendChild(makeHistoryCard(record)));
  }

  async function refreshHistories() {
    if (!api.libraryHistoryList) {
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
      renderHistories();
      setStatus(histories.length ? '已从本机读取 ' + histories.length + ' 份保存记录。点击任意一条即可恢复当时的代码与讲解。' : '本机还没有保存过讲解。');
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
        explanation: { content: detail.content, ai: !!detail.ai },
      });
      if (!result || !result.ok) {
        setStatus('自动保存失败：' + ((result && result.error) || '未能写入本机') + '。当前编辑器里的内容不受影响。', 'error');
        return;
      }
      await refreshHistories();
      setStatus('已自动保存到本机：「' + (result.record && result.record.title || '未命名代码') + '」。', 'saved');
    } catch (err) {
      setStatus('自动保存失败，当前编辑器里的内容不受影响。', 'error');
    }
  }

  list.addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-action="load-history"]');
    if (!btn || btn.disabled) return;
    const record = histories.find((item) => item.id === btn.dataset.id);
    if (!record) return;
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
      setStatus('已载入「' + (record.title || '未命名代码') + '」保存时的代码和完整讲解。', 'saved');
    } catch (err) {
      setStatus('载入失败：' + ((err && err.message) || '未知错误'), 'error');
    } finally {
      loadingId = '';
      renderHistories();
    }
  });

  document.addEventListener('codelens:explain-completed', onExplainCompleted);
  refreshHistories();

  // Small read-only hook for acceptance tests and later library management.
  window.CodeLensLibrary = {
    refresh: refreshHistories,
    getHistories: () => histories.slice(),
  };
})();
