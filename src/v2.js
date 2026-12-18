/* 码镜 CodeLens · v2 增量模块
 * Day 1：只实现执行流程的步骤导航、折叠与源码反向定位。
 * 其它 v2 能力由后续增量逐日接入，避免把未验收的半成品混入本文件。
 */
(function () {
  'use strict';

  let host = null;
  let initialized = false;
  const el = {};

  // 同一次讲解渲染期间保留折叠状态；内容/目标/等级变化时重置。
  let foldKey = '';
  const folded = new Set();

  function steps() {
    if (!host || typeof host.flowStepElements !== 'function') return [];
    try {
      // 只读查询。标注由应用的 renderExplain 完成；若在这里再次调用
      // annotateExplainSteps，classList.add 即使类已存在也可能产生属性记录，
      // 与下方 class 观察器形成无限微任务循环并卡死渲染进程。
      return host.flowStepElements().filter((node) => node.classList.contains('explain-step'));
    } catch (err) {
      return [];
    }
  }

  function lineOf(step) {
    const n = Number(step && step.dataset ? step.dataset.explainLine : NaN);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function titleOf(step, index) {
    const n = lineOf(step);
    return n ? `第 ${n} 行` : `步骤 ${index + 1}`;
  }

  function currentContentKey() {
    const s = host && host.state ? host.state : {};
    const content = String((s.explain && s.explain.content) || '');
    const digest = host && typeof host.hash === 'function' ? host.hash(content) : content.length;
    return [
      s.codeHash || '',
      (s.explain && s.explain.target) || '',
      s.level || '',
      digest,
    ].join('|');
  }

  function applyCollapsed(step, index, collapsed) {
    if (!step) return;
    const title = step.querySelector(':scope > .step-title');
    const button = step.querySelector(':scope > .step-fold-btn');
    step.classList.toggle('collapsed', !!collapsed);
    if (title) title.textContent = collapsed ? titleOf(step, index) : '';
    if (button) {
      button.textContent = collapsed ? '+' : '−';
      button.title = collapsed ? '展开这一步' : '折叠这一步';
      button.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      button.setAttribute('aria-label', collapsed ? '展开这一步' : '折叠这一步');
    }
    if (collapsed) folded.add(index);
    else folded.delete(index);
  }

  function decorate() {
    const items = steps();
    items.forEach((step, index) => {
      if (step.dataset.v2Decorated === '1') {
        applyCollapsed(step, index, folded.has(index));
        return;
      }

      // 把原有步骤内容整体包进 .step-body，折叠只隐藏正文，保留标题和按钮。
      const body = document.createElement('span');
      body.className = 'step-body';
      while (step.firstChild) body.appendChild(step.firstChild);

      const title = document.createElement('span');
      title.className = 'step-title';

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'step-fold-btn';
      button.textContent = '−';
      button.title = '折叠这一步';
      button.setAttribute('aria-expanded', 'true');
      button.setAttribute('aria-label', '折叠这一步');

      step.appendChild(title);
      step.appendChild(body);
      step.appendChild(button);
      step.dataset.v2Decorated = '1';

      if (folded.has(index)) applyCollapsed(step, index, true);
      else applyCollapsed(step, index, false);
    });
    return items;
  }

  function activeIndex(items) {
    for (let i = 0; i < items.length; i++) {
      if (items[i].classList.contains('active')) return i;
    }
    return -1;
  }

  function syncNav(items) {
    if (!el.nav) return;
    const list = items || steps();
    if (!list.length) {
      el.nav.hidden = true;
      if (el.label) el.label.textContent = '步骤 0 / 0';
      if (el.prev) el.prev.disabled = true;
      if (el.next) el.next.disabled = true;
      if (el.foldAll) {
        el.foldAll.disabled = true;
        el.foldAll.textContent = '折叠全部';
      }
      return;
    }

    el.nav.hidden = false;
    const index = activeIndex(list);
    if (el.label) el.label.textContent = `步骤 ${index < 0 ? 0 : index + 1} / ${list.length}`;
    if (el.prev) el.prev.disabled = index <= 0;
    if (el.next) el.next.disabled = index < 0 ? false : index >= list.length - 1;

    const allCollapsed = list.every((step, i) => step.classList.contains('collapsed') || folded.has(i));
    if (el.foldAll) {
      el.foldAll.disabled = false;
      el.foldAll.textContent = allCollapsed ? '展开全部' : '折叠全部';
    }
  }

  function highlightCodeLine(line) {
    if (!host || !host.state || !Number.isFinite(line) || line <= 0) return;
    host.state.activeLine = line;

    // 步骤在讲解页；如果左侧当前是编辑/截图模式，切回代码视图以便看到高亮。
    if (host.dom && host.dom.codeView && host.dom.codeView.hidden && typeof host.showCodeView === 'function') {
      host.showCodeView();
    }

    if (!host.dom || !host.dom.codeLines) return;
    const old = host.dom.codeLines.querySelectorAll('.code-line.line-active');
    old.forEach((node) => node.classList.remove('line-active'));
    const target = host.dom.codeLines.querySelector(`.code-line[data-line="${line}"]`);
    if (target) {
      target.classList.add('line-active');
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (typeof host.renderExplainMeta === 'function') host.renderExplainMeta();
  }

  function setActive(index, opts) {
    const list = steps();
    if (!list.length) return;
    const safe = Math.max(0, Math.min(list.length - 1, index));
    const target = list[safe];
    if (!target) return;

    list.forEach((step) => step.classList.remove('active'));
    target.classList.add('active');

    // 导航到一个被折叠的步骤时自动展开，否则用户只看到一个标题。
    if (target.classList.contains('collapsed')) applyCollapsed(target, safe, false);
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    highlightCodeLine(lineOf(target));
    syncNav(list);
    if (opts && opts.focus === false) return;
  }

  function move(delta) {
    const list = steps();
    if (!list.length) return;
    const index = activeIndex(list);
    if (index < 0) {
      setActive(delta >= 0 ? 0 : 0);
      return;
    }
    setActive(index + delta);
  }

  function toggleFold(step) {
    const list = steps();
    const index = list.indexOf(step);
    if (index < 0) return;
    applyCollapsed(step, index, !step.classList.contains('collapsed'));
    syncNav(list);
  }

  function foldAll() {
    const list = steps();
    if (!list.length) return;
    const allCollapsed = list.every((step, i) => step.classList.contains('collapsed') || folded.has(i));
    list.forEach((step, i) => applyCollapsed(step, i, !allCollapsed));
    syncNav(list);
  }

  function onExplainContentClick(event) {
    const target = event.target;
    if (!target || !target.closest) return;
    const foldButton = target.closest('.step-fold-btn');
    const step = target.closest('.explain-step');
    if (!step) return;

    if (foldButton) {
      event.preventDefault();
      event.stopPropagation();
      toggleFold(step);
      return;
    }
    // 用户正在选中文字复制时不要抢走点击。
    const selection = window.getSelection ? String(window.getSelection()) : '';
    if (selection) return;
    const list = steps();
    const index = list.indexOf(step);
    if (index >= 0) setActive(index);
  }

  function onKeyDown(event) {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    if (!host || !host.state || host.state.activeTab !== 'explain') return;
    const target = event.target;
    if (target && target.closest && target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (!steps().length) return;
    event.preventDefault();
    move(event.key === 'ArrowDown' ? 1 : -1);
  }

  function bind() {
    if (el.prev) el.prev.addEventListener('click', () => move(-1));
    if (el.next) el.next.addEventListener('click', () => move(1));
    if (el.foldAll) el.foldAll.addEventListener('click', foldAll);
    if (el.content) el.content.addEventListener('click', onExplainContentClick);
    document.addEventListener('keydown', onKeyDown);

    // app 自己也会在点击源码行时切换 .explain-step.active；只监听 class 变化，
    // 不监听 childList，避免流式输出时抢先生成导航/折叠按钮。
    if (el.content && window.MutationObserver) {
      const observer = new MutationObserver(() => {
        if (!host || !host.state || (host.state.explain && host.state.explain.status === 'streaming')) return;
        syncNav();
      });
      observer.observe(el.content, { subtree: true, attributes: true, attributeFilter: ['class'] });
    }
  }

  function onExplainRender() {
    const key = currentContentKey();
    if (key !== foldKey) {
      foldKey = key;
      folded.clear();
    }
    const list = decorate();
    syncNav(list);
  }

  function init(nextHost) {
    host = nextHost;
    if (initialized) {
      onExplainRender();
      return;
    }
    initialized = true;
    el.nav = document.getElementById('explainStepNav');
    el.prev = document.getElementById('btnStepPrev');
    el.next = document.getElementById('btnStepNext');
    el.foldAll = document.getElementById('btnStepFoldAll');
    el.label = document.getElementById('stepNavLabel');
    el.content = document.getElementById('explainContent');
    bind();
    onExplainRender();
  }

  window.CodeLensV2 = {
    init,
    onExplainRender,
  };
})();
