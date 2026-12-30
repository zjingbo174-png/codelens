/* CodeLens v2 · D17 — read-only local multi-file project with isolated per-file drafts. */
(() => {
  'use strict';
  const api = window.api || {};
  const nav = document.getElementById('rightTabs');
  const testsPage = document.getElementById('tab-tests');
  const body = testsPage && testsPage.parentElement;
  if (!nav || !body || document.getElementById('tab-project')) return;

  const tab = document.createElement('button');
  tab.className = 'tab';
  tab.dataset.tab = 'project';
  tab.id = 'projectTab';
  tab.textContent = '项目';
  nav.appendChild(tab);

  const page = document.createElement('section');
  page.className = 'tab-page project-page';
  page.id = 'tab-project';
  page.innerHTML = `
    <div class="project-hero v2-view-header">
      <div class="project-eyebrow v2-kicker">LOCAL PROJECT</div>
      <div class="project-hero-row">
        <div>
          <h2>把一个小项目，逐个文件读明白</h2>
          <p>从这台电脑读取文件夹、多个代码文件或 ZIP。只在内存中只读导入，不上传、不改写你的项目文件。</p>
        </div>
        <span class="project-badge">本地只读 · 按文件切换</span>
      </div>
      <div class="project-entry-row" role="group" aria-label="导入项目">
        <button class="btn primary sm" id="projectOpenFolder" type="button">打开文件夹</button>
        <button class="btn sm" id="projectOpenFiles" type="button">选择多个文件</button>
        <button class="btn sm" id="projectOpenZip" type="button">导入 ZIP</button>
        <button class="btn sm project-close-btn" id="projectClose" type="button" disabled>关闭项目</button>
      </div>
      <div class="project-limits">最多 200 个文件 · 单个文件不超过 200 KB · 总内容不超过 2 MB · 跳过二进制与不支持的文件</div>
      <div class="project-status" id="projectStatus" role="status">还没有打开项目。单个粘贴、截图与讲解仍按原来的单文件流程工作。</div>
    </div>
    <div class="project-body" id="projectBody" hidden>
      <div class="project-summary">
        <div>
          <div class="project-kicker">当前项目</div>
          <h3 id="projectName"></h3>
          <div class="project-meta" id="projectMeta"></div>
        </div>
        <div class="project-current" id="projectCurrent"></div>
      </div>
      <div class="project-list-head"><h3>文件</h3><span id="projectFileCount"></span></div>
      <div class="project-file-list" id="projectFileList" role="list"></div>
      <div class="project-skipped" id="projectSkipped" hidden></div>
      <div class="project-note">切换文件时，每个文件未保存的编辑会留在本次项目会话里；关闭项目后不写回磁盘，并恢复打开项目前的单文件草稿。</div>
      <section class="project-graph" id="projectGraphSection" aria-label="项目调用关系">
        <div class="graph-heading">
          <div>
            <div class="graph-kicker v2-kicker">LOCAL CALL GRAPH</div>
            <h3>函数之间，谁调用了谁</h3>
            <p>只看当前项目已读入的 Python / JavaScript 代码；按文件、函数名和行号用本地静态规则配对，不联网、不执行代码。</p>
          </div>
          <span class="graph-badge">静态线索 · 非运行时证明</span>
        </div>
        <div class="graph-controls">
          <button class="btn primary sm" id="projectGraphRun" type="button">分析调用关系</button>
          <span class="graph-hint" id="projectGraphHint">只指出可能调用，不推断业务语义。</span>
        </div>
        <div class="graph-stale" id="projectGraphStale" hidden></div>
        <div class="graph-summary" id="projectGraphSummary" hidden></div>
        <div class="graph-warnings" id="projectGraphWarnings" hidden></div>
        <div class="graph-columns" id="projectGraphColumns" hidden>
          <div class="graph-panel">
            <div class="graph-panel-head"><h4>函数节点</h4><span class="graph-panel-note" id="projectGraphNodeNote"></span></div>
            <div class="graph-list" id="projectGraphNodes"></div>
          </div>
          <div class="graph-panel">
            <div class="graph-panel-head"><h4>调用线索</h4><span class="graph-panel-note">点击确定目标可定位源码</span></div>
            <div class="graph-list" id="projectGraphEdges"></div>
          </div>
        </div>
        <div class="graph-empty" id="projectGraphEmpty">还没有分析。点击「分析调用关系」，查看当前项目里的函数和调用线索。</div>
      </section>
    </div>`;
  body.appendChild(page);

  const $ = (id) => document.getElementById(id);
  const host = () => window.CodeLensHost || {};
  const LANG = { python: 'Python', javascript: 'JavaScript', typescript: 'TypeScript', java: 'Java', c: 'C', cpp: 'C / C++', csharp: 'C#', go: 'Go', rust: 'Rust', auto: '自动' };
  function languageLabel(lang) {
    if (!lang || lang === 'auto') return '自动';
    const meta = window.CodeLensLang && typeof window.CodeLensLang.langMeta === 'function' ? window.CodeLensLang.langMeta(lang) : null;
    if (meta && meta.name && meta.id === lang) return meta.name;
    return LANG[lang] || String(lang);
  }
  let project = null;
  let activePath = '';
  let soloDoc = null;
  let busy = false;
  let switching = false;
  let status = '还没有打开项目。单个粘贴、截图与讲解仍按原来的单文件流程工作。';
  let statusKind = '';
  let renderQueued = false;

  function setStatus(text, kind) {
    status = text;
    statusKind = kind || '';
    const el = $('projectStatus');
    if (el) { el.textContent = text; el.className = 'project-status' + (statusKind ? ' ' + statusKind : ''); }
  }
  function sizeLabel(bytes) {
    if (bytes < 1024) return bytes + ' B';
    return (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + ' KB';
  }
  function fileByPath(path) { return project ? project.files.find((f) => f.path === path) : null; }

  function render() {
    renderQueued = false;
    const el = $('projectBody');
    if (!el) return;
    const folder = $('projectOpenFolder'), files = $('projectOpenFiles'), zip = $('projectOpenZip'), close = $('projectClose');
    folder.disabled = busy;
    files.disabled = busy;
    zip.disabled = busy;
    close.disabled = busy || !project;
    el.hidden = !project;
    if (!project) {
      // Closing a project must remove its old file rows from the DOM, not only hide them.
      $('projectName').textContent = '';
      $('projectMeta').textContent = '';
      $('projectCurrent').textContent = '';
      $('projectFileCount').textContent = '';
      $('projectFileList').replaceChildren();
      $('projectSkipped').replaceChildren();
      $('projectSkipped').hidden = true;
      document.dispatchEvent(new CustomEvent('codelens:project-rendered', { detail: { open: false, id: '', activePath: '' } }));
      return;
    }
    $('projectName').textContent = project.name;
    $('projectMeta').textContent = (project.kind === 'folder' ? '文件夹' : project.kind === 'zip' ? 'ZIP 项目' : '多个文件') + ' · ' + project.files.length + ' 个可读文件' + (project.skippedTotal ? ' · 跳过 ' + project.skippedTotal + ' 项' : '');
    $('projectCurrent').textContent = activePath ? '正在编辑：' + activePath : '请选择一个文件';
    $('projectFileCount').textContent = project.files.length + ' 个' + (project.files.some((f) => f.dirty) ? ' · 有未保存修改' : '');
    const list = $('projectFileList');
    list.replaceChildren();
    for (const file of project.files) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'project-file' + (file.path === activePath ? ' active' : '');
      row.setAttribute('role', 'listitem');
      row.dataset.projectFile = file.path;
      row.setAttribute('aria-current', file.path === activePath ? 'true' : 'false');
      row.title = file.path;
      const main = document.createElement('span');
      main.className = 'project-file-main';
      const name = document.createElement('span');
      name.className = 'project-file-name';
      name.textContent = file.path;
      const sub = document.createElement('span');
      sub.className = 'project-file-sub';
      sub.textContent = languageLabel(file.lang) + ' · ' + sizeLabel(file.size);
      main.appendChild(name);
      main.appendChild(sub);
      const mark = document.createElement('span');
      mark.className = 'project-file-mark';
      mark.textContent = file.path === activePath ? (file.dirty ? '编辑中 · 已修改' : '编辑中') : file.dirty ? '已修改' : '打开';
      row.appendChild(main);
      row.appendChild(mark);
      list.appendChild(row);
    }
    const skipped = $('projectSkipped');
    if (!project.skipped || !project.skipped.length) { skipped.hidden = true; skipped.replaceChildren(); }
    else {
      skipped.hidden = false;
      skipped.replaceChildren();
      const title = document.createElement('strong');
      title.textContent = '已安全跳过 ' + project.skippedTotal + ' 项，未送入编辑器';
      skipped.appendChild(title);
      const detail = document.createElement('div');
      detail.className = 'project-skipped-list';
      const shown = project.skipped.slice(0, 5).map((item) => item.name + '（' + item.reason + '）').join('；');
      detail.textContent = shown + (project.skippedTotal > 5 ? '；另有 ' + (project.skippedTotal - 5) + ' 项' : '');
      skipped.appendChild(detail);
    }
    document.dispatchEvent(new CustomEvent('codelens:project-rendered', {
      detail: { open: !!project, id: project.id, activePath },
    }));
  }
  function queueRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(render);
  }

  async function openFile(path, quiet) {
    if (switching || !project || (busy && !quiet)) return false;
    const target = fileByPath(path);
    if (!target) return false;
    if (path === activePath && !quiet) { setStatus('当前已经在编辑 ' + path + '。', ''); return true; }
    const current = host();
    if (!current || typeof current.loadProjectFile !== 'function') { setStatus('编辑器尚未准备好，请稍后重试。', 'error'); return false; }
    if (current.state && current.state.busy) { setStatus('当前正在解析代码，请稍候再切换文件。', 'warn'); return false; }
    if (activePath) {
      const live = fileByPath(activePath);
      const doc = typeof current.getEditorDocument === 'function' ? current.getEditorDocument() : null;
      if (live && doc) { live.code = doc.code; live.lang = doc.lang; live.dirty = live.code !== live.originalCode; }
    }
    switching = true;
    let result;
    try { result = await current.loadProjectFile({ code: target.code, lang: target.lang }); }
    catch (err) { result = { ok: false, error: '切换文件时编辑器出错' }; }
    switching = false;
    if (!result || !result.ok) { setStatus('没有切换文件：' + ((result && result.error) || '未知错误'), 'error'); render(); return false; }
    activePath = path;
    if (!quiet) setStatus('已打开 ' + path + '。编辑只保留在当前项目会话中，不会写回原文件。', '');
    render();
    return true;
  }

  async function adopt(result, sourceLabel) {
    if (!result || !result.ok) {
      if (result && result.canceled) setStatus('已取消选择，当前文档没有改变。', '');
      else setStatus('导入失败：' + ((result && result.error) || '未知错误'), 'error');
      render();
      return false;
    }
    const current = host();
    if (!project && current && typeof current.getEditorDocument === 'function') {
      const snapshot = current.getEditorDocument();
      soloDoc = { code: snapshot.code, lang: snapshot.lang };
    }
    const incoming = result.project;
    project = {
      id: incoming.id, kind: incoming.kind, name: incoming.name,
      skipped: Array.isArray(incoming.skipped) ? incoming.skipped.slice() : [],
      skippedTotal: Number(incoming.skippedTotal) || (incoming.skipped ? incoming.skipped.length : 0),
      files: incoming.files.map((file) => ({ ...file, originalCode: file.code, dirty: false })),
    };
    activePath = '';
    const first = project.files[0];
    setStatus('已从' + (sourceLabel || '本地') + '只读导入「' + project.name + '」，共 ' + project.files.length + ' 个文件' + (project.skippedTotal ? '，安全跳过 ' + project.skippedTotal + ' 项' : '') + '。', 'ok');
    render();
    await openFile(first.path, true);
    return true;
  }

  async function withBusy(work) {
    if (busy) return;
    busy = true; render();
    try { await work(); }
    catch (err) { setStatus('项目操作失败，请重试。', 'error'); }
    busy = false; render();
  }
  async function choose(kind) {
    await withBusy(async () => {
      const fn = kind === 'folder' ? api.projectChooseFolder : kind === 'files' ? api.projectChooseFiles : api.projectChooseZip;
      if (typeof fn !== 'function') { setStatus('当前版本没有接通这个本地入口。', 'error'); return; }
      const result = await fn();
      await adopt(result, kind === 'folder' ? '文件夹' : kind === 'zip' ? ' ZIP ' : '多个文件');
    });
  }
  async function closeProject() {
    if (!project) { setStatus('当前没有打开的项目。', ''); return; }
    await withBusy(async () => {
      const restore = soloDoc || { code: '', lang: 'auto' };
      const current = host();
      switching = true;
      let ok = true;
      if (current && typeof current.loadProjectFile === 'function') {
        const result = await current.loadProjectFile(restore);
        ok = !!(result && result.ok);
      }
      switching = false;
      try { if (api.projectClose) await api.projectClose(); } catch { /* main only keeps a summary */ }
      const dirtyCount = project ? project.files.filter((file) => file.dirty).length : 0;
      project = null; activePath = ''; soloDoc = null;
      setStatus(ok
        ? (dirtyCount
          ? '已关闭项目并丢弃 ' + dirtyCount + ' 个文件的会话内未保存修改（原磁盘文件未改动）；已恢复打开项目前的单文件草稿。'
          : '已关闭项目，旧项目内容不再显示或提供给后续能力；已恢复打开项目前的单文件草稿。')
        : '项目已关闭' + (dirtyCount ? '并丢弃 ' + dirtyCount + ' 个文件的未保存修改' : '') + '，但恢复单文件草稿时编辑器正忙，请重新粘贴或打开文件。', ok ? 'ok' : 'warn');
    });
  }

  $('projectOpenFolder').addEventListener('click', () => choose('folder'));
  $('projectOpenFiles').addEventListener('click', () => choose('files'));
  $('projectOpenZip').addEventListener('click', () => choose('zip'));
  $('projectClose').addEventListener('click', closeProject);
  $('projectFileList').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-project-file]');
    if (button) openFile(button.dataset.projectFile, false);
  });
  nav.addEventListener('click', (event) => {
    const button = event.target.closest('[data-tab]');
    if (button && button.dataset.tab === 'project') render();
  });
  document.addEventListener('codelens:document-changed', (event) => {
    if (switching || !project || !activePath) return;
    const file = fileByPath(activePath);
    const detail = event.detail || {};
    if (!file || typeof detail.code !== 'string') return;
    file.code = detail.code;
    if (detail.lang) file.lang = detail.lang;
    file.dirty = file.code !== file.originalCode;
    queueRender();
    document.dispatchEvent(new CustomEvent('codelens:project-draft-changed', { detail: { path: activePath } }));
  });

  window.CodeLensProject = {
    getView() {
      return {
        open: !!project,
        name: project ? project.name : '',
        kind: project ? project.kind : '',
        activePath,
        status, statusKind, busy,
        files: project ? project.files.map((file) => ({ path: file.path, name: file.name, lang: file.lang, dirty: file.dirty, size: file.size })) : [],
        skipped: project ? project.skipped.slice() : [],
        skippedTotal: project ? project.skippedTotal : 0,
      };
    },
    importDirect(kind, payload) {
      return withBusy(async () => {
        const result = await api.projectImport({ kind, ...(kind === 'files' ? { paths: payload } : { path: payload }) });
        await adopt(result, '本地');
      });
    },
    close: closeProject,
    openFile,
    // Read-only in-memory snapshot for local project tools. The live editor is synced first so
    // unsaved session edits are analysed without ever writing them back to disk.
    getSources() {
      if (!project) return null;
      if (activePath) {
        const live = fileByPath(activePath);
        const current = host();
        const doc = current && typeof current.getEditorDocument === 'function' ? current.getEditorDocument() : null;
        if (live && doc) { live.code = doc.code; live.lang = doc.lang; live.dirty = live.code !== live.originalCode; }
      }
      return {
        id: project.id, name: project.name, kind: project.kind, activePath,
        files: project.files.map((file) => ({ path: file.path, name: file.name, lang: file.lang, code: file.code, dirty: file.dirty })),
      };
    },
  };
  render();
})();
