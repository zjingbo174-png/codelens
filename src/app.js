/* 码镜 CodeLens · 主界面逻辑 */
(function () {
  'use strict';

  const AI = window.CodeLensAI;
  const A = window.CodeLensAnalyze;
  const L = window.CodeLensLang;
  const MD = window.CodeLensMarkdown;

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // 大段粘贴保持可编辑优先；高亮是装饰，不能让编辑和运行边界校验卡住。
  const HIGHLIGHT_MAX_CHARS = 60000;

  const LS = {
    doc: 'codelens.doc.v1',
    theme: 'codelens.theme.v1',
    level: 'codelens.level.v1',
    explainPrefs: 'codelens.explainPrefs.v1',
    displayPrefs: 'codelens.display-prefs.v1',
  };

  const SAMPLES = [
    {
      name: 'Python · 冒泡排序',
      lang: 'python',
      code: `# 冒泡排序：每一轮把当前最大的元素“冒”到末尾
def bubble_sort(nums):
    n = len(nums)
    for i in range(n - 1):
        swapped = False
        for j in range(0, n - 1 - i):
            if nums[j] > nums[j + 1]:
                nums[j], nums[j + 1] = nums[j + 1], nums[j]
                swapped = True
        if not swapped:
            break
    return nums


if __name__ == "__main__":
    data = [5, 2, 9, 1, 3]
    print(bubble_sort(data))
`,
    },
    {
      name: 'JavaScript · 两数之和',
      lang: 'javascript',
      code: `// 用哈希表把“查找另一个数”从 O(n) 降到 O(1)
function twoSum(nums, target) {
  const seen = new Map();
  for (let i = 0; i < nums.length; i++) {
    const need = target - nums[i];
    if (seen.has(need)) {
      return [seen.get(need), i];
    }
    seen.set(nums[i], i);
  }
  return [];
}

const nums = [2, 7, 11, 15];
const answer = twoSum(nums, 9);
console.log("结果:", answer);
`,
    },
    {
      name: 'Java · 二分查找',
      lang: 'java',
      code: `import java.util.Arrays;

public class BinarySearch {
    // 在有序数组中查找目标值，返回下标，找不到返回 -1
    static int search(int[] arr, int target) {
        int left = 0;
        int right = arr.length - 1;
        while (left <= right) {
            int mid = left + (right - left) / 2;
            if (arr[mid] == target) {
                return mid;
            } else if (arr[mid] < target) {
                left = mid + 1;
            } else {
                right = mid - 1;
            }
        }
        return -1;
    }

    public static void main(String[] args) {
        int[] arr = {1, 3, 5, 7, 9};
        System.out.println(search(arr, 7));
    }
}
`,
    },
  ];

  const state = {
    code: '',
    lang: 'auto',
    analysis: null,
    analysisStale: false,
    codeHash: '',
    folds: new Set(),
    srcMode: 'edit',
    srcTab: 'paste',
    activeTab: 'overview',
    level: 'reader',
    explainPrefs: AI.normalizeExplainPrefs(null),
    // Session-only metering: successful service-reported token counts, never estimates.
    sessionUsage: { requests: [], unknown: 0 },
    config: { hasKey: false, apiBase: '', model: '', keyHint: '', keySource: '' },
    explain: { target: 'overall', content: '', status: 'idle', requestId: null, ai: false, cache: new Map(), seq: 0 },
    trace: { target: 'overall', data: null, index: 0, playing: false, timer: null, speed: 1, sourceMode: 'auto', status: 'idle', cache: new Map(), hint: '', error: '', reqSeq: 0 },
    selectedModuleId: null,
    activeLine: 0,
    pendingExplainLine: 0,
    busy: false,
    runId: 0,
    ocr: {
      text: '', busy: false, warm: false, image: null, crop: null, zoom: 1, requestId: 0,
      batch: [], activeId: null, epoch: 0, jobs: [], processing: false,
      seq: 0, jobSeq: 0, undoStack: [], merged: null,
    },
    sampleIndex: 0,
    ready: false,
    aiBusy: false,
  };

  let editorTimer = null;
  let detectTimer = null;
  // D15: a full-document snippet replacement may change the editor language. Undo/redo
  // should restore that presentation state together with the native text history.
  let snippetLanguageUndo = null;
  let saveTimer = null;
  let levelTimer = null;
  let explainPaintTimer = null;
  const EDITOR_PREFS_KEY = 'codelens.editor-prefs.v1';
  let editorPrefs = { fontSize: 13.5, wrap: false };
  // D31: presentation-only accessibility choices. They never enter code/AI/runtime inputs.
  let displayPrefs = { highContrast: false, reducedMotion: false, uiScale: 1 };
  let settingsReturnFocus = null;
  // Honor reduced motion for every smooth scroll in the app, including the v2 modules.
  if (!Element.prototype.__codelensMotionAware) {
    const nativeScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (options) {
      if (document.documentElement.getAttribute('data-motion') === 'reduced' && options && typeof options === 'object') {
        const next = Object.assign({}, options, { behavior: 'auto' });
        return nativeScrollIntoView.call(this, next);
      }
      return nativeScrollIntoView.call(this, options);
    };
    Element.prototype.__codelensMotionAware = true;
  }
  // D24/D25: OCR injection seam and per-image source elements are renderer-local only.
  let ocrTransport = null;
  let ocrDrag = null;
  const ocrSourceElements = new Map();

  const dom = {};

  function cacheDom() {
    [
      'workspace', 'langPill', 'langDot', 'langLabel', 'langConf', 'langSelect', 'levelPicker',
      'btnTheme', 'btnSettings', 'btnOpenFile', 'btnCopySource', 'btnSample', 'btnEdit', 'btnClear', 'srcTabs', 'fnStrip',
      'editorTools', 'editorWrapMeasure', 'findInput', 'findCount', 'btnFindPrev', 'btnFindNext', 'btnFindClose',
      'btnWrap', 'btnFontDown', 'btnFontUp', 'fontValue',
      'editorOps', 'selectionInfo', 'btnCopySelection', 'btnIndentSelection', 'btnOutdentSelection',
      'editorView', 'imageView', 'codeView', 'codeScroll', 'codeLines', 'codeInput',
      'editorGutter', 'editorHighlight', 'btnAnalyze', 'footMeta',
      'dropZone', 'fileInput', 'btnPickImage', 'btnPasteImage', 'ocrResult', 'ocrText',
      'ocrBadge', 'btnOcrCancel', 'btnOcrFix', 'btnOcrUse', 'ocrLoading',
      'ocrCropPanel', 'btnOcrZoomOut', 'btnOcrZoomIn', 'ocrZoomLabel', 'btnOcrCropClear',
      'ocrCropViewport', 'ocrCropStage', 'ocrCropImage', 'ocrCropBox', 'ocrCropBoxLabel', 'ocrCropInfo',
      'ocrBatch', 'ocrBatchSummary', 'ocrBatchList', 'btnOcrAddMore', 'btnOcrMerge',
      'btnOcrReplace', 'btnOcrUndo', 'btnOcrCloseBatch', 'ocrMergedNotice', 'ocrItemError',
      'ocrItemErrorText', 'btnOcrRetry',
      'overviewEmpty', 'overviewContent', 'btnEmptySample', 'btnEmptyOpenFile', 'ovLang', 'ovMeta', 'ovAiBadge', 'ovSummary',
      'ovConcepts', 'btnExplainAll', 'btnDebugAll', 'ovStructCount', 'structure', 'moduleDetail',
      'explainTarget', 'btnStopExplain', 'btnRegenExplain', 'btnCopyExplain', 'btnExport', 'btnDebug', 'explainMeta',
      'explainContent', 'explainEmpty', 'btnExplainStart',
      'debugEmpty', 'debugContent', 'debugLoading', 'debugLoadingText', 'debugHint', 'btnTrace',
      'debugSource', 'debugSourceHint', 'dbgOutputTitle',
      'debugError', 'debugErrorText', 'btnDebugErrorRetry',
      'dbgTitle', 'dbgInput', 'dbgLocalBadge', 'dbgPrev', 'dbgPlay', 'dbgPlayIcon', 'dbgNext',
      'dbgProgress', 'dbgProgressText', 'dbgSpeed', 'dbgStepLine', 'dbgStepTitle', 'dbgStepDetail',
      'dbgStepCode', 'dbgVars', 'dbgOutput', 'dbgTimeline', 'dbgResult', 'debugDot',
      'settingsModal', 'settingsNav', 'btnSettingsClose', 'btnSettingsCancel', 'btnSettingsSave',
      'explainPrefs', 'prefExamples', 'prefPlain', 'prefUsage', 'prefKeypoints', 'prefBrief', 'prefCustom', 'explainPrefsHint',
      'displayPrefs', 'prefContrast', 'prefReducedMotion', 'prefUiFont', 'displayPrefsHint',
      'usageBox', 'priceInput', 'priceOutput', 'usageSummary', 'usageDetail', 'btnUsageReset',
      'diagnosticBox', 'diagSummary', 'diagDetail', 'diagStatus', 'btnDiagRefresh', 'btnDiagOpenLogs', 'btnDiagExport',
      'updateBox', 'updateSummary', 'updateNotes', 'updateStatus', 'updateConfirm', 'btnUpdateCheck', 'btnUpdateDownload', 'btnUpdateInstall', 'btnUpdateConfirm', 'btnUpdateCancel',
      'setBase', 'setModel', 'setKey', 'keyState', 'keyHint', 'btnTestKey', 'btnClearKey',
      'presetBox', 'presetSelect', 'presetState', 'presetName', 'presetHint', 'btnPresetActivate', 'btnPresetSave',
      'btnFetchModels', 'modelListSelect', 'modelListStatus',
      'testResult', 'aboutVersion', 'linkGithub', 'toasts', 'splitter', 'aiChip', 'aiChipText',
      'rightTabs',
    ].forEach((id) => { dom[id] = document.getElementById(id); });
  }

  // -------------------------------------------------------------------------
  // 基础工具
  // -------------------------------------------------------------------------
  function hash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36);
  }

  function toast(message, type, ms) {
    const t = document.createElement('div');
    t.className = `toast ${type || 'info'}`;
    t.innerHTML = `<span class="ic">${type === 'err' ? '!' : type === 'ok' ? '✓' : type === 'warn' ? '!' : 'i'}</span><span>${esc(message)}</span>`;
    dom.toasts.appendChild(t);
    setTimeout(() => {
      t.classList.add('out');
      setTimeout(() => t.remove(), 240);
    }, ms || 3200);
  }

  function cleanErr(err) {
    let msg = String((err && err.message) || err || '未知错误');
    msg = msg.replace(/^Error invoking remote method '[^']+':\s*/i, '').replace(/^Error:\s*/i, '');
    if (err && err.code === 'NO_KEY') return '还没有配置 API Key，请先在设置里填入。';
    return msg;
  }

  function levelMeta(id) {
    return AI.LEVELS[id] || AI.LEVELS.reader;
  }

  function currentLangMeta() {
    if (state.analysis) return L.langMeta(state.analysis.language);
    const d = state.code.trim() ? L.detect(state.code) : { id: 'plaintext' };
    return L.langMeta(state.lang !== 'auto' ? state.lang : d.id);
  }

  function moduleLabel(m) {
    if (!m) return '';
    if (m.kind === 'class') return `类 ${m.name}`;
    if (m.kind === 'method') return `${m.owner || ''}.${m.name}`;
    if (m.kind === 'block') return '整体代码';
    return m.name;
  }

  function applyWindowChromeMode() {
    const plat = (window.codelens && window.codelens.platform)
      || (window.api && window.api.platform)
      || '';
    const isWinElectron = plat === 'win32'
      || (!plat && !!(window.codelens || window.api) && /Win/i.test(navigator.platform || navigator.userAgent || ''));
    document.documentElement.classList.toggle('is-frameless', isWinElectron);
  }

  function syncTitleBarOverlay() {
    const bridge = (window.codelens && typeof window.codelens.setTitleBarOverlay === 'function')
      ? window.codelens
      : (window.api && typeof window.api.setTitleBarOverlay === 'function' ? window.api : null);
    if (!bridge) return;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const isHigh = document.documentElement.getAttribute('data-contrast') === 'high';
    const opts = isHigh
      ? (isLight
        ? { color: '#ffffff', symbolColor: '#000000', height: 46 }
        : { color: '#000000', symbolColor: '#ffffff', height: 46 })
      : (isLight
        ? { color: '#f5f6f8', symbolColor: '#525866', height: 46 }
        : { color: '#0c0d10', symbolColor: '#9da4b0', height: 46 });
    try {
      const res = bridge.setTitleBarOverlay(opts);
      if (res && typeof res.catch === 'function') res.catch(() => {});
    } catch { /* ignore unsupported platforms */ }
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme === 'light' ? 'light' : 'dark');
    localStorage.setItem(LS.theme, theme === 'light' ? 'light' : 'dark');
    syncTitleBarOverlay();
  }

  function normalizeDisplayPrefs(raw) {
    const scale = Number(raw && raw.uiScale);
    return {
      highContrast: !!(raw && raw.highContrast === true),
      reducedMotion: !!(raw && raw.reducedMotion === true),
      uiScale: [1, 1.1, 1.2].includes(scale) ? scale : 1,
    };
  }

  function displayFontLabel(scale) {
    return scale === 1.2 ? '特大 120%' : scale === 1.1 ? '较大 110%' : '标准 100%';
  }

  function applyDisplayPrefs(next, persist) {
    displayPrefs = normalizeDisplayPrefs(next);
    const root = document.documentElement;
    if (displayPrefs.highContrast) root.setAttribute('data-contrast', 'high');
    else root.removeAttribute('data-contrast');
    if (displayPrefs.reducedMotion) root.setAttribute('data-motion', 'reduced');
    else root.removeAttribute('data-motion');
    document.body.style.zoom = displayPrefs.uiScale === 1 ? '' : String(displayPrefs.uiScale);
    if (dom.prefContrast) dom.prefContrast.checked = displayPrefs.highContrast;
    if (dom.prefReducedMotion) dom.prefReducedMotion.checked = displayPrefs.reducedMotion;
    if (dom.prefUiFont) dom.prefUiFont.value = String(displayPrefs.uiScale);
    if (dom.displayPrefsHint) {
      dom.displayPrefsHint.textContent = `高对比度：${displayPrefs.highContrast ? '开' : '关'} · 减少动效：${displayPrefs.reducedMotion ? '开' : '关'} · 界面字号：${displayFontLabel(displayPrefs.uiScale)}`;
    }
    if (persist) {
      try { localStorage.setItem(LS.displayPrefs, JSON.stringify(displayPrefs)); } catch { /* this session still applies */ }
    }
    syncTitleBarOverlay();
  }

  function updateDisplayPrefs(patch) {
    applyDisplayPrefs(Object.assign({}, displayPrefs, patch), true);
  }

  function normalizeCode(code) {
    return String(code || '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ');
  }

  function friendlyTime() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  // -------------------------------------------------------------------------
  // 编辑器与代码视图
  // -------------------------------------------------------------------------
  function highlightCode(code, langId) {
    const meta = L.langMeta(langId);
    if (!window.hljs) return esc(code);
    try {
      if (meta.hljs === 'plaintext' || !meta.hljs) return esc(code);
      return window.hljs.highlight(code, { language: meta.hljs, ignoreIllegals: true }).value;
    } catch {
      return esc(code);
    }
  }

  function splitHighlighted(html) {
    const lines = [];
    const stack = [];
    let cur = '';
    let i = 0;
    while (i < html.length) {
      const ch = html[i];
      if (ch === '<') {
        const end = html.indexOf('>', i);
        if (end < 0) { cur += esc(html.slice(i)); break; }
        const tag = html.slice(i, end + 1);
        if (/^<\//.test(tag)) {
          stack.pop();
        } else if (!/\/>$/.test(tag)) {
          const m = tag.match(/^<([a-zA-Z0-9-]+)/);
          if (m) stack.push({ tag, name: m[1] });
        }
        cur += tag;
        i = end + 1;
        continue;
      }
      if (ch === '\n') {
        cur += stack.slice().reverse().map((s) => `</${s.name}>`).join('');
        lines.push(cur);
        cur = stack.map((s) => s.tag).join('');
        i++;
        continue;
      }
      cur += ch;
      i++;
    }
    lines.push(cur);
    return lines;
  }

  function updateEditorGutter(value) {
    const lines = value.split('\n');
    const numbers = [];
    // With soft wrapping a logical line may span several visual rows. Keep its
    // number on the first row and leave continuation rows blank so the gutter
    // never pretends a continuation is another source line.
    if (editorPrefs.wrap && !dom.editorView.hidden && dom.editorWrapMeasure && dom.codeInput.clientWidth > 0) {
      const cs = getComputedStyle(dom.codeInput);
      const lineHeight = parseFloat(cs.lineHeight) || 22;
      const contentWidth = Math.max(1, dom.codeInput.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
      dom.editorWrapMeasure.style.width = contentWidth + 'px';
      lines.forEach((line, index) => {
        dom.editorWrapMeasure.textContent = line || ' ';
        const rows = Math.max(1, Math.round(dom.editorWrapMeasure.getBoundingClientRect().height / lineHeight));
        numbers.push(String(index + 1));
        for (let row = 1; row < rows; row++) numbers.push('');
      });
      dom.editorWrapMeasure.textContent = '';
    } else {
      for (let i = 1; i <= lines.length; i++) numbers.push(String(i));
    }
    dom.editorGutter.textContent = numbers.join('\n');
  }

  function updateEditorNow() {
    const value = dom.codeInput.value;
    state.code = value;
    updateEditorGutter(value);

    const langId = state.lang === 'auto' ? L.detect(value).id : state.lang;
    const highlighted = value.length > HIGHLIGHT_MAX_CHARS ? esc(value) : highlightCode(value, langId);
    dom.editorHighlight.innerHTML = highlighted + '\n';
    syncEditorScroll();
  }

  // D21: editor comfort preferences stay local and presentation-only. They never
  // mutate the document, selection, analysis, or any AI request.
  function normalizeEditorPrefs(raw) {
    const prefs = { fontSize: 13.5, wrap: false };
    if (raw && Number.isFinite(Number(raw.fontSize))) {
      prefs.fontSize = Math.max(11, Math.min(24, Math.round(Number(raw.fontSize) * 10) / 10));
    }
    prefs.wrap = !!(raw && raw.wrap === true);
    return prefs;
  }

  function loadEditorPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(EDITOR_PREFS_KEY) || 'null');
      if (raw) return normalizeEditorPrefs(raw);
    } catch { /* corrupt preference uses safe defaults */ }
    return normalizeEditorPrefs(null);
  }

  function saveEditorPrefs() {
    try { localStorage.setItem(EDITOR_PREFS_KEY, JSON.stringify(editorPrefs)); } catch { /* ignore quota */ }
    if (window.api && typeof window.api.editorPrefsSave === 'function') window.api.editorPrefsSave(editorPrefs).catch(() => {});
  }

  function applyEditorPrefs() {
    const lineHeight = Math.round(editorPrefs.fontSize * 22 / 13.5);
    dom.editorView.style.setProperty('--editor-font-size', editorPrefs.fontSize + 'px');
    dom.editorView.style.setProperty('--editor-line-height', lineHeight + 'px');
    dom.editorView.classList.toggle('wrap-code', editorPrefs.wrap === true);
    dom.btnWrap.setAttribute('aria-pressed', editorPrefs.wrap ? 'true' : 'false');
    dom.btnWrap.textContent = editorPrefs.wrap ? '已换行 · 点此还原' : '自动换行';
    dom.fontValue.textContent = editorPrefs.fontSize + ' px';
    dom.fontValue.title = `当前编辑器字号 ${editorPrefs.fontSize} px，等宽高亮与行号同步缩放`;
    updateEditorNow();
    syncEditorScroll();
  }

  function changeEditorFont(delta) {
    editorPrefs.fontSize = Math.max(11, Math.min(24, Math.round((editorPrefs.fontSize + delta) * 10) / 10));
    applyEditorPrefs();
    saveEditorPrefs();
  }

  function editorFindMatches() {
    const needle = (dom.findInput.value || '').toLocaleLowerCase();
    if (!needle) return [];
    const hay = state.code.toLocaleLowerCase();
    const found = [];
    let at = 0;
    while (at <= hay.length - needle.length) {
      const hit = hay.indexOf(needle, at);
      if (hit < 0) break;
      found.push(hit);
      at = hit + needle.length;
    }
    return found;
  }

  function refreshFindCount(position) {
    const matches = editorFindMatches();
    if (!(dom.findInput.value || '')) dom.findCount.textContent = '0 处';
    else if (!matches.length) dom.findCount.textContent = '无匹配';
    else dom.findCount.textContent = position >= 0 ? `${position + 1}/${matches.length}` : `${matches.length} 处`;
    return matches;
  }

  function openEditorFind() {
    if (state.srcMode !== 'edit' || dom.editorView.hidden) return;
    dom.findInput.focus();
    dom.findInput.select();
  }

  function closeEditorFind() {
    dom.findInput.value = '';
    refreshFindCount(-1);
    dom.codeInput.focus();
  }

  function moveEditorFind(direction) {
    if (state.srcMode !== 'edit' || dom.editorView.hidden) return;
    const matches = refreshFindCount(-1);
    if (!matches.length) return;
    const needleLen = dom.findInput.value.length;
    const start = dom.codeInput.selectionStart;
    const end = dom.codeInput.selectionEnd;
    const current = end - start === needleLen ? matches.indexOf(start) : -1;
    let target = -1;
    if (direction > 0) {
      target = current >= 0 ? (current + 1) % matches.length : matches.findIndex((x) => x >= end);
      if (target < 0) target = 0;
    } else {
      target = current >= 0 ? (current - 1 + matches.length) % matches.length : -1;
      if (target < 0) {
        for (let i = matches.length - 1; i >= 0; i--) if (matches[i] < start) { target = i; break; }
        if (target < 0) target = matches.length - 1;
      }
    }
    dom.codeInput.focus();
    dom.codeInput.setSelectionRange(matches[target], matches[target] + needleLen);
    refreshFindCount(target);
  }

  // D23: selection operations reason about whole logical lines in the textarea value.
  // Line numbers are rendered by a separate element and therefore never enter copied text.
  const EDITOR_INDENT = '    ';

  function editorLineBlock(value, start, end) {
    const blockStart = value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    // A selection ending at column zero of the next line does not include that line.
    const effectiveEnd = end > start && value[end - 1] === '\n' ? end - 1 : end;
    const foundEnd = value.indexOf('\n', effectiveEnd);
    return { blockStart, blockEnd: foundEnd < 0 ? value.length : foundEnd };
  }

  function refreshEditorSelectionInfo() {
    if (!dom.selectionInfo || !dom.btnCopySelection) return;
    const value = dom.codeInput.value;
    const start = Math.max(0, Math.min(value.length, dom.codeInput.selectionStart || 0));
    const end = Math.max(start, Math.min(value.length, dom.codeInput.selectionEnd || start));
    dom.btnCopySelection.disabled = end <= start;
    if (end <= start) {
      const before = value.slice(0, start);
      const line = before.split('\n').length;
      const col = start - before.lastIndexOf('\n');
      dom.selectionInfo.textContent = `光标：第 ${line} 行，第 ${col} 列 · 没有选区`;
      return;
    }
    const block = editorLineBlock(value, start, end);
    const lines = value.slice(block.blockStart, block.blockEnd).split('\n').length;
    dom.selectionInfo.textContent = `已选 ${lines} 行 · ${end - start} 个字符（不含行号）`;
  }

  function replaceEditorRange(start, end, text, selStart, selEnd) {
    const input = dom.codeInput;
    input.focus();
    input.setSelectionRange(start, end);
    let sawInput = false;
    const markInput = () => { sawInput = true; };
    input.addEventListener('input', markInput, { once: true });
    let ok = false;
    try { ok = document.execCommand('insertText', false, text); } catch (_) { ok = false; }
    input.removeEventListener('input', markInput);
    if (!ok) {
      // Keep the operation usable when the browser blocks native editing commands.
      input.setRangeText(text, start, end, 'end');
      sawInput = false;
    }
    if (!sawInput) input.dispatchEvent(new Event('input', { bubbles: true }));
    const max = input.value.length;
    input.setSelectionRange(Math.max(0, Math.min(max, selStart)), Math.max(0, Math.min(max, selEnd)));
    refreshEditorSelectionInfo();
    return ok;
  }

  function changeEditorIndent(outdent) {
    if (state.srcMode !== 'edit' || dom.editorView.hidden) return;
    const input = dom.codeInput;
    const value = input.value;
    const start = Math.max(0, Math.min(value.length, input.selectionStart || 0));
    const end = Math.max(start, Math.min(value.length, input.selectionEnd || start));
    if (!outdent && start === end) {
      replaceEditorRange(start, end, EDITOR_INDENT, start + EDITOR_INDENT.length, start + EDITOR_INDENT.length);
      return;
    }
    const block = editorLineBlock(value, start, end);
    const rawLines = value.slice(block.blockStart, block.blockEnd).split('\n');
    const removed = [];
    const lines = rawLines.map((line) => {
      if (!outdent) return EDITOR_INDENT + line;
      const hit = line.match(/^(?: {1,4}|\t)/);
      const count = hit ? hit[0].length : 0;
      removed.push(count);
      return line.slice(count);
    });
    const replacement = lines.join('\n');
    if (replacement === rawLines.join('\n')) {
      refreshEditorSelectionInfo();
      return;
    }
    if (!outdent) {
      const added = EDITOR_INDENT.length * lines.length;
      replaceEditorRange(block.blockStart, block.blockEnd, replacement, start + EDITOR_INDENT.length, end + added);
    } else {
      const total = removed.reduce((sum, n) => sum + n, 0);
      replaceEditorRange(block.blockStart, block.blockEnd, replacement, Math.max(block.blockStart, start - removed[0]), end - total);
    }
  }

  async function copyTextToClipboard(text) {
    if (window.api && typeof window.api.copyText === 'function') {
      const result = await window.api.copyText(text);
      if (result && result.ok) return true;
    }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
    throw new Error('剪贴板不可用');
  }

  async function copyEditorSelection() {
    const value = dom.codeInput.value;
    const start = Math.max(0, Math.min(value.length, dom.codeInput.selectionStart || 0));
    const end = Math.max(start, Math.min(value.length, dom.codeInput.selectionEnd || start));
    if (end <= start) {
      toast('先在编辑器里选中要复制的代码', 'warn', 2200);
      return;
    }
    const text = value.slice(start, end);
    try {
      await copyTextToClipboard(text);
      const block = editorLineBlock(value, start, end);
      const lines = value.slice(block.blockStart, block.blockEnd).split('\n').length;
      toast(`已复制 ${lines} 行，共 ${text.length} 个字符（不含行号）`, 'ok', 2000);
    } catch (err) {
      toast('复制失败：' + cleanErr(err), 'err', 3000);
    }
  }

  function syncSourceActions() {
    if (!dom.btnCopySource) return;
    const hasCode = !!String(state.code || (dom.codeInput && dom.codeInput.value) || '').trim();
    dom.btnCopySource.hidden = !hasCode;
  }

  const LOCAL_CODE_EXT = /\.(txt|py|pyw|js|mjs|cjs|jsx|ts|tsx|json|md|css|scss|less|html|htm|java|c|h|cpp|cc|cxx|hpp|cs|go|rs|rb|php|sh|bash|zsh|ps1|sql|ya?ml|xml|kt|kts|swift|vue|svelte|r|lua|dart|scala|toml|ini|cfg)$/i;
  const LOCAL_CODE_MAX_BYTES = 300 * 1024;

  function loadLocalCodeFile(file) {
    const name = String((file && file.name) || '本地文件').replace(/[\r\n]+/g, ' ').slice(0, 140);
    const raw = String((file && file.content) == null ? '' : file.content);
    if (raw.includes('\u0000')) {
      toast(`无法打开 ${name}：检测到二进制内容，仅支持 UTF-8 文本代码文件`, 'warn', 3600);
      return false;
    }
    if (new Blob([raw]).size > LOCAL_CODE_MAX_BYTES) {
      toast(`无法打开 ${name}：单文件上限 300 KB`, 'warn', 3400);
      return false;
    }
    if (state.explain.requestId) AI.abort(state.explain.requestId);
    pauseDebug();
    const code = normalizeCode(raw);
    state.code = code;
    state.lang = 'auto';
    state.analysis = null;
    state.analysisStale = false;
    state.explain = { target: 'overall', content: '', status: 'idle', requestId: null, ai: false, cache: new Map(), seq: (state.explain.seq || 0) + 1 };
    state.trace = { target: 'overall', data: null, index: 0, playing: false, timer: null, speed: state.trace.speed || 1, sourceMode: state.trace.sourceMode || 'auto', status: 'idle', cache: new Map(), hint: '', error: '', reqSeq: 0 };
    state.selectedModuleId = null;
    state.activeLine = 0;
    state.pendingExplainLine = 0;
    dom.codeInput.value = code;
    dom.langSelect.value = 'auto';
    showEditor(false);
    updateEditorNow();
    updateLangPill();
    renderOverview();
    renderExplain();
    renderDebug();
    syncSourceActions();
    saveDoc();
    notifyDocumentChanged();
    toast(`已载入本地文件：${name}（只读导入）`, 'ok', 2800);
    return true;
  }

  async function openLocalCodeFile() {
    const opener = (window.codelens && typeof window.codelens.openCodeFile === 'function' && window.codelens.openCodeFile)
      || (window.api && typeof window.api.openCodeFile === 'function' && window.api.openCodeFile);
    if (opener) {
      try {
        const res = await opener();
        if (!res || res.canceled) return;
        if (!res.ok) {
          toast(res.error || '打开文件失败', 'warn', 3400);
          return;
        }
        loadLocalCodeFile({ name: res.name, content: res.content });
        return;
      } catch (err) {
        toast('打开文件失败：' + cleanErr(err), 'err', 3400);
        return;
      }
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.txt,.py,.js,.mjs,.cjs,.jsx,.ts,.tsx,.json,.md,.css,.html,.htm,.java,.c,.h,.cpp,.hpp,.cs,.go,.rs,.rb,.php,.sh,.sql,.yaml,.yml,.xml,.kt,.swift,.vue,text/*';
    input.addEventListener('change', async () => {
      const f = input.files && input.files[0];
      if (!f) return;
      if (f.size > LOCAL_CODE_MAX_BYTES) { toast(`无法打开 ${f.name}：单文件上限 300 KB`, 'warn', 3400); return; }
      try {
        const text = await f.text();
        loadLocalCodeFile({ name: f.name, content: text });
      } catch {
        toast('读取文件失败', 'err', 3000);
      }
    }, { once: true });
    input.click();
  }

  async function bindEditorComfort() {
    editorPrefs = loadEditorPrefs();
    applyEditorPrefs();
    dom.btnWrap.addEventListener('click', () => {
      editorPrefs.wrap = !editorPrefs.wrap;
      applyEditorPrefs();
      saveEditorPrefs();
    });
    dom.btnFontDown.addEventListener('click', () => changeEditorFont(-1));
    dom.btnFontUp.addEventListener('click', () => changeEditorFont(1));
    dom.btnFindNext.addEventListener('click', () => moveEditorFind(1));
    dom.btnFindPrev.addEventListener('click', () => moveEditorFind(-1));
    dom.btnFindClose.addEventListener('click', closeEditorFind);
    dom.btnCopySelection.addEventListener('click', copyEditorSelection);
    dom.btnIndentSelection.addEventListener('click', () => changeEditorIndent(false));
    dom.btnOutdentSelection.addEventListener('click', () => changeEditorIndent(true));
    ['input', 'keyup', 'mouseup', 'focus', 'select'].forEach((name) => dom.codeInput.addEventListener(name, refreshEditorSelectionInfo));
    document.addEventListener('selectionchange', () => { if (document.activeElement === dom.codeInput) refreshEditorSelectionInfo(); });
    refreshEditorSelectionInfo();
    dom.findInput.addEventListener('input', () => refreshFindCount(-1));
    dom.findInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); moveEditorFind(e.shiftKey ? -1 : 1); }
      if (e.key === 'Escape') { e.preventDefault(); closeEditorFind(); }
    });
    window.addEventListener('resize', () => { if (editorPrefs.wrap) updateEditorNow(); });
    // The main process stores preferences as a small user-data file. This keeps
    // them durable even if Electron closes before the renderer's disk cache flushes.
    if (window.api && typeof window.api.editorPrefsGet === 'function') {
      try {
        const saved = await window.api.editorPrefsGet();
        if (saved && saved.ok && saved.prefs) {
          editorPrefs = normalizeEditorPrefs(saved.prefs);
          try { localStorage.setItem(EDITOR_PREFS_KEY, JSON.stringify(editorPrefs)); } catch { /* optional mirror */ }
          applyEditorPrefs();
        }
      } catch { /* localStorage fallback remains usable */ }
    }
  }

  function scheduleEditorUpdate() {
    clearTimeout(editorTimer);
    editorTimer = setTimeout(updateEditorNow, 50);
  }

  function syncEditorScroll() {
    dom.editorHighlight.scrollTop = dom.codeInput.scrollTop;
    dom.editorHighlight.scrollLeft = dom.codeInput.scrollLeft;
    dom.editorGutter.scrollTop = dom.codeInput.scrollTop;
  }

  function renderCodeView() {
    if (!state.code.trim()) {
      dom.codeLines.innerHTML = '<div class="loading-block">还没有代码</div>';
      return;
    }
    const langId = state.analysis ? state.analysis.language : (state.lang === 'auto' ? L.detect(state.code).id : state.lang);
    const highlighted = state.code.length > HIGHLIGHT_MAX_CHARS ? esc(state.code) : highlightCode(state.code, langId);
    const lines = splitHighlighted(highlighted);
    const startLines = new Map();
    const foldAtLine = new Map();
    if (state.analysis) {
      for (const m of state.analysis.modules) {
        if (!startLines.has(m.startLine)) startLines.set(m.startLine, m);
        if (m.endLine > m.startLine) {
          const existing = foldAtLine.get(m.startLine);
          if (!existing || m.endLine > existing.endLine) foldAtLine.set(m.startLine, m);
        }
      }
    }
    const foldedRanges = state.analysis
      ? state.analysis.modules.filter((m) => m.endLine > m.startLine && state.folds.has(m.id))
      : [];
    const selected = selectedModule();
    const html = lines.map((lineHtml, idx) => {
      const lineNo = idx + 1;
      const mod = startLines.get(lineNo);
      const fold = state.analysis ? foldAtLine.get(lineNo) : null;
      const collapsed = !!(fold && state.folds.has(fold.id));
      const classes = ['code-line'];
      if (mod) classes.push('fn-start', 'module-start');
      if (selected && lineNo >= selected.startLine && lineNo <= selected.endLine) classes.push('in-module');
      if (lineNo === state.activeLine) classes.push('line-active');
      if (foldedRanges.some((m) => lineNo > m.startLine && lineNo <= m.endLine)) classes.push('fold-hidden');
      if (state.trace.data && state.trace.data.steps[state.trace.index] && state.trace.data.steps[state.trace.index].line === lineNo) {
        classes.push('debug-current');
      }
      if (state.analysis) classes.push('clickable');
      const title = state.analysis ? ' title="点击定位到这一行的讲解"' : '';
      const foldControl = fold
        ? `<button type="button" class="fold-toggle" data-fold-id="${fold.id}" aria-expanded="${!collapsed}" aria-label="${collapsed ? '展开' : '折叠'}${esc(moduleLabel(fold))}" title="${collapsed ? '展开' : '折叠'} ${esc(moduleLabel(fold))}">${collapsed ? '&#9656;' : '&#9662;'}</button>`
        : '<span class="fold-toggle fold-spacer" aria-hidden="true"></span>';
      const foldNote = collapsed && fold
        ? `<span class="fold-summary">⋯ 已折叠 ${fold.endLine - fold.startLine} 行，点击行首箭头展开</span>`
        : '';
      return `<div class="${classes.join(' ')}" data-line="${lineNo}"${title}>${foldControl}<span class="line-no">${lineNo}</span><span class="line-code">${lineHtml || ' '}${foldNote}</span></div>`;
    });
    dom.codeLines.innerHTML = html.join('');
  }

  function toggleCodeFold(id) {
    if (!state.analysis) return;
    const m = state.analysis.modules.find((x) => x.id === id && x.endLine > x.startLine);
    if (!m) return;
    if (state.folds.has(id)) state.folds.delete(id); else state.folds.add(id);
    const top = dom.codeScroll.scrollTop;
    renderCodeView();
    dom.codeScroll.scrollTop = top;
  }

  // A fold must never hide the target of a step, explanation jump or project link.
  function revealFoldForLine(line) {
    if (!state.analysis || !state.folds.size) return false;
    let changed = false;
    for (const m of state.analysis.modules) {
      if (m.endLine > m.startLine && state.folds.has(m.id) && line > m.startLine && line <= m.endLine) {
        state.folds.delete(m.id);
        changed = true;
      }
    }
    if (changed) {
      const top = dom.codeScroll.scrollTop;
      renderCodeView();
      dom.codeScroll.scrollTop = top;
    }
    return changed;
  }

  function renderCodeSelection() {
    if (!dom.codeLines) return;
    const selected = selectedModule();
    $$('.code-line', dom.codeLines).forEach((el) => {
      const ln = Number(el.dataset.line);
      el.classList.toggle('in-module', !!(selected && ln >= selected.startLine && ln <= selected.endLine));
    });
  }

  function scrollCodeToLine(lineNo, smooth) {
    revealFoldForLine(lineNo);
    const el = dom.codeLines.querySelector(`.code-line[data-line="${lineNo}"]`);
    if (el) el.scrollIntoView({ block: 'center', behavior: smooth === false ? 'auto' : 'smooth' });
  }

  function markActiveCodeLine(line) {
    if (!dom.codeLines) return;
    $$('.code-line.line-active', dom.codeLines).forEach((el) => el.classList.remove('line-active'));
    const el = dom.codeLines.querySelector(`.code-line[data-line="${line}"]`);
    if (el) el.classList.add('line-active');
  }

  // View-only location helper for the local project tools (call graph, dependencies, flow).
  // Unlike handleCodeLineClick/jumpToLineExplain it never triggers explanation generation or
  // switches the right-hand tab; it only marks and reveals an already-parsed source line.
  function revealSourceLine(line) {
    if (!state.analysis) return false;
    const n = Number(line);
    if (!Number.isFinite(n) || n < 1 || n > codeLineCount()) return false;
    revealFoldForLine(n);
    state.activeLine = n;
    markActiveCodeLine(n);
    const el = dom.codeLines && dom.codeLines.querySelector(`.code-line[data-line="${n}"]`);
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center' });
    renderExplainMeta();
    return true;
  }

  function showCodeView() {
    state.srcMode = 'view';
    switchSourceTab('paste');
    dom.editorView.hidden = true;
    dom.imageView.hidden = true;
    dom.codeView.hidden = false;
    dom.btnEdit.hidden = false;
    dom.fnStrip.hidden = !state.analysis;
    dom.btnAnalyze.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m13 2-3 7h6l-3 13"/></svg> 重新解析 <kbd>Ctrl ↵</kbd>';
    renderCodeView();
    renderFnStrip();
    renderFootMeta();
    syncSourceActions();
  }

  function showEditor(focus, options) {
    const preserve = !!(options && options.preserveTextState);
    if (!state.code && dom.codeInput.value) state.code = dom.codeInput.value;
    state.srcMode = 'edit';
    switchSourceTab('paste');
    dom.editorView.hidden = false;
    dom.imageView.hidden = true;
    dom.codeView.hidden = true;
    dom.btnEdit.hidden = true;
    dom.fnStrip.hidden = true;
    if (!preserve) {
      dom.codeInput.value = state.code || dom.codeInput.value || '';
      dom.codeInput.setSelectionRange(0, 0);
    }
    updateEditorNow();
    dom.btnAnalyze.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m13 2-3 7h6l-3 13"/></svg> 解析并讲解 <kbd>Ctrl ↵</kbd>';
    renderFootMeta();
    syncSourceActions();
    if (focus) {
      dom.codeInput.focus();
      if (!preserve) dom.codeInput.setSelectionRange(0, 0);
    }
  }

  function switchSourceTab(tab) {
    state.srcTab = tab;
    $$('.src-tab').forEach((b) => b.classList.toggle('active', b.dataset.srctab === tab));
    if (tab === 'image') {
      state.srcMode = 'image';
      dom.editorView.hidden = true;
      dom.codeView.hidden = true;
      dom.imageView.hidden = false;
      dom.btnEdit.hidden = !state.analysis;
      dom.fnStrip.hidden = true;
      if (!state.ocr.warm) {
        state.ocr.warm = true;
        if (window.api && window.api.warmOcr) window.api.warmOcr().catch(() => {});
      }
    } else if (state.srcMode === 'image') {
      state.srcMode = state.analysis ? 'view' : 'edit';
      dom.imageView.hidden = true;
      if (state.srcMode === 'view') {
        dom.codeView.hidden = false;
        dom.editorView.hidden = true;
        dom.btnEdit.hidden = false;
        dom.fnStrip.hidden = !state.analysis;
        renderCodeView();
      } else {
        dom.editorView.hidden = false;
        dom.codeView.hidden = true;
        dom.btnEdit.hidden = true;
        dom.fnStrip.hidden = true;
      }
    }
    renderFootMeta();
  }

  // -------------------------------------------------------------------------
  // 语言
  // -------------------------------------------------------------------------
  function buildLangSelect() {
    const options = ['<option value="auto">自动识别</option>'];
    for (const l of L.LANGUAGES) options.push(`<option value="${l.id}">${esc(l.name)}</option>`);
    dom.langSelect.innerHTML = options.join('');
    dom.langSelect.value = state.lang;
  }

  function updateLangPill() {
    let meta;
    let conf = '';
    if (!state.code.trim()) {
      meta = { name: '等待代码', color: 'var(--faint)' };
    } else if (state.lang !== 'auto') {
      meta = L.langMeta(state.lang);
      conf = '手动';
    } else {
      const d = L.detect(state.code);
      meta = L.langMeta(d.id);
      conf = d.confidence ? `${Math.round(d.confidence * 100)}%` : '';
    }
    dom.langLabel.textContent = meta.name;
    dom.langConf.textContent = conf;
    dom.langDot.style.background = meta.color || 'var(--faint)';
    dom.langDot.style.boxShadow = `0 0 0 3px ${meta.color ? meta.color + '22' : 'rgba(148,163,184,.1)'}`;
    dom.langSelect.value = state.lang;
  }

  // -------------------------------------------------------------------------
  // 状态与底栏
  // -------------------------------------------------------------------------
  function selectedModule() {
    if (!state.analysis || !state.selectedModuleId) return null;
    return state.analysis.modules.find((m) => m.id === state.selectedModuleId) || null;
  }

  function setAnalyzeLoading(on) {
    dom.btnAnalyze.classList.toggle('loading', on);
    dom.btnAnalyze.disabled = on;
  }

  function setAiStatus(mode, label) {
    dom.aiChip.classList.remove('online', 'busy');
    if (mode === 'online') dom.aiChip.classList.add('online');
    if (mode === 'busy') dom.aiChip.classList.add('busy');
    dom.aiChipText.textContent = label || (mode === 'online' ? 'AI 已就绪' : mode === 'busy' ? 'AI 工作中…' : '本地模式');
  }

  function activeProjectFootHtml() {
    const view = window.CodeLensProject && typeof window.CodeLensProject.getView === 'function'
      ? window.CodeLensProject.getView()
      : null;
    if (!view || !view.open || !view.activePath) return '';
    const activeFile = Array.isArray(view.files) ? view.files.find((f) => f.path === view.activePath) : null;
    const dirty = activeFile && activeFile.dirty ? ' · 已修改' : '';
    return `<span class="foot-project-pill" title="${esc((view.name ? view.name + ' / ' : '') + view.activePath)}">${esc(view.activePath + dirty)}</span>`;
  }

  function renderFootMeta() {
    if (!dom.footMeta) return;
    const projectPill = activeProjectFootHtml();
    if (state.analysisStale) {
      dom.footMeta.innerHTML = `${projectPill}<span class="foot-stats">代码已修改 · 重新解析后生效</span>`;
      return;
    }
    if (!state.analysis) {
      dom.footMeta.innerHTML = `${projectPill}<span class="foot-hint">Ctrl + Enter 快速解析</span>`;
      return;
    }
    if (state.srcMode === 'view' && state.selectedModuleId) {
      const m = selectedModule();
      if (m) {
        dom.footMeta.innerHTML = `${projectPill}<span class="foot-selected"><span class="fn">${m.kind === 'class' ? 'C' : 'ƒ'} ${esc(moduleLabel(m))}</span><span class="desc">${esc(m.purpose || '')}</span><button class="link-btn" data-act="foot-detail">详情</button></span>`;
        return;
      }
    }
    const fns = state.analysis.modules.filter((m) => m.kind === 'function' || m.kind === 'method').length;
    const classes = state.analysis.modules.filter((m) => m.kind === 'class').length;
    dom.footMeta.innerHTML = `${projectPill}<span class="foot-stats"><span><b>${state.analysis.metrics.totalLines}</b> 行</span><span><b>${fns}</b> 函数</span><span><b>${classes}</b> 类</span></span>`;
  }

  function renderFnStrip() {
    if (!state.analysis) {
      dom.fnStrip.hidden = true;
      return;
    }
    const items = state.analysis.modules.filter((m) => m.kind !== 'class');
    if (!items.length) {
      dom.fnStrip.hidden = true;
      return;
    }
    dom.fnStrip.hidden = false;
    dom.fnStrip.innerHTML = items
      .map((m) => `<button class="fn-chip ${m.id === state.selectedModuleId ? 'active' : ''}" data-id="${m.id}"><span>${m.kind === 'block' ? '{}' : 'ƒ'}</span>${esc(m.name)}<span class="k">L${m.startLine}</span></button>`)
      .join('');
  }

  // -------------------------------------------------------------------------
  // 概览
  // -------------------------------------------------------------------------
  function renderOverview() {
    if (!state.analysis) {
      dom.overviewEmpty.hidden = false;
      dom.overviewContent.hidden = true;
      return;
    }
    const a = state.analysis;
    dom.overviewEmpty.hidden = true;
    dom.overviewContent.hidden = false;
    dom.ovLang.textContent = a.languageName;
    dom.ovMeta.textContent = `${a.metrics.totalLines} 行 · ${a.metrics.functions} 个函数 · ${a.metrics.classes} 个类`;
    dom.ovAiBadge.textContent = a.ai ? 'AI 已增强' : '本地分析';
    dom.ovAiBadge.classList.toggle('on', !!a.ai);
    dom.ovSummary.textContent = a.summary;
    const concepts = Array.isArray(a.concepts) && a.concepts.length ? a.concepts : [];
    dom.ovConcepts.innerHTML = concepts.map((c) => `<span class="concept">${esc(c)}</span>`).join('');
    dom.ovConcepts.hidden = !concepts.length;
    dom.ovStructCount.textContent = `${a.modules.length} 个结构单元`;
    renderStructure();
    renderModuleDetail();
  }

  function renderStructure() {
    if (!state.analysis) return;
    const mods = state.analysis.modules;
    const classes = mods.filter((m) => m.kind === 'class');
    const rendered = new Set();
    const rows = [];

    const itemHtml = (m, child) => {
      const icon = m.kind === 'class' ? 'C' : m.kind === 'block' ? '{}' : 'ƒ';
      const iconCls = m.kind === 'class' ? 'cls' : m.kind === 'block' ? 'block' : '';
      const owner = m.kind === 'method' && m.owner ? `<span class="owner">${esc(m.owner)}</span>` : '';
      return `<div class="struct-item ${child ? 'child' : ''} ${m.id === state.selectedModuleId ? 'active' : ''}" data-id="${m.id}">
        <span class="struct-icon ${iconCls}">${icon}</span>
        <span class="struct-main"><span class="struct-name">${esc(m.name)}${owner}</span><span class="struct-purpose">${esc(m.purpose || '')}</span></span>
        <span class="struct-lines">L${m.startLine}-${m.endLine}</span>
      </div>`;
    };

    for (const cls of classes) {
      rendered.add(cls.id);
      rows.push(itemHtml(cls, false));
      const methods = mods.filter((m) => m.kind === 'method' && m.owner === cls.name).sort((a, b) => a.startLine - b.startLine);
      for (const m of methods) {
        rendered.add(m.id);
        rows.push(itemHtml(m, true));
      }
    }
    const rest = mods.filter((m) => !rendered.has(m.id)).sort((a, b) => a.startLine - b.startLine);
    for (const m of rest) rows.push(itemHtml(m, m.kind === 'method' && m.owner));
    dom.structure.innerHTML = rows.join('') || '<div class="empty-hint">没有识别到函数或类</div>';
  }

  function varDescription(v) {
    if (v.desc) return esc(v.desc);
    if (v.expr) {
      if (v.expr.startsWith('循环变量：')) return `循环变量，遍历 <code>${esc(v.expr.slice(5))}</code>`;
      return `保存 <code>${esc(v.expr)}</code> 的结果`;
    }
    return '<span class="muted">用于保存中间结果</span>';
  }

  function renderModuleDetail() {
    const m = selectedModule();
    if (!m) {
      dom.moduleDetail.innerHTML = '';
      return;
    }
    const aiTag = m.ai ? '<span class="call-kind user">AI 解析</span>' : '';
    const params = m.params.length
      ? m.params.map((p) => `<div class="param-row"><div class="param-name">${esc(p.name)}${p.type ? `<span class="param-type">${esc(p.type)}</span>` : ''}</div><div class="param-desc">${p.desc ? esc(p.desc) : '<span class="muted">本地分析暂未推断出用途</span>'}</div></div>`).join('')
      : '<div class="empty-hint">这个单元没有参数</div>';
    const vars = m.variables.length
      ? m.variables.map((v) => `<div class="param-row"><div class="param-name">${esc(v.name)}${v.line ? `<span class="var-line">L${v.line}</span>` : ''}</div><div class="param-desc">${varDescription(v)}</div></div>`).join('')
      : '<div class="empty-hint">函数内部没有识别到局部变量</div>';
    const calls = m.calls.length
      ? m.calls.map((c) => {
        const kindName = c.kind === 'builtin' ? '内置' : c.kind === 'library' ? '库函数' : c.kind === 'user' ? '项目内' : '未识别';
        const ps = c.params && c.params.length ? `<ul class="call-params">${c.params.map((p) => `<li><b>${esc(p.name)}</b>：${esc(p.desc || '')}</li>`).join('')}</ul>` : '';
        return `<div class="call-item"><div class="call-top"><span class="call-name">${esc(c.raw || c.name)}</span><span class="call-kind ${esc(c.kind)}">${kindName}</span>${c.returns ? `<span class="var-line">→ ${esc(c.returns)}</span>` : ''}</div><div class="call-desc">${c.desc ? esc(c.desc) : '本地词典暂未收录，配置 AI 后会补充功能说明。'}</div>${ps}</div>`;
      }).join('')
      : '<div class="empty-hint">没有识别到函数调用</div>';
    const flow = m.flow && m.flow.length
      ? `<div class="detail-section"><h4>执行流程</h4><ol class="flow-list">${m.flow.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></div>`
      : '';

    dom.moduleDetail.innerHTML = `<div class="detail-card" id="detailCard">
      <div class="detail-head">
        <span class="struct-icon ${m.kind === 'class' ? 'cls' : ''}">${m.kind === 'class' ? 'C' : 'ƒ'}</span>
        <div><span class="detail-title">${esc(m.name)}</span> ${aiTag}<div class="detail-sub">${m.kind === 'class' ? '类' : m.kind === 'method' ? '方法' : '函数'} · 第 ${m.startLine}-${m.endLine} 行${m.owner ? ' · ' + esc(m.owner) : ''}</div></div>
        <div class="detail-actions">
          <button class="btn sm ghost" data-act="locate">定位</button>
          <button class="btn sm accent" data-act="explain-mod">讲解</button>
          <button class="btn sm" data-act="debug-mod">调试</button>
        </div>
      </div>
      <div class="detail-purpose"><strong>主要功能：</strong>${esc(m.purpose || '')}</div>
      <div class="detail-section"><h4>参数 · ${m.params.length}</h4>${params}</div>
      <div class="detail-section"><h4>内部变量 · ${m.variables.length}</h4>${vars}</div>
      <div class="detail-section"><h4>调用的底层函数 · ${m.calls.length}</h4>${calls}</div>
      ${m.returns ? `<div class="detail-section"><h4>返回值</h4><div class="param-desc">${esc(m.returns)}</div></div>` : ''}
      ${flow}
    </div>`;
  }

  function selectModule(id, opts) {
    const options = opts || {};
    state.selectedModuleId = id || null;
    renderStructure();
    renderCodeSelection();
    renderFnStrip();
    renderFootMeta();
    renderModuleDetail();
    if (id) {
      const m = selectedModule();
      if (options.scroll && m) {
        if (state.srcMode === 'view') scrollCodeToLine(m.startLine);
      }
      if (options.openDetail) {
        setTab('overview');
        setTimeout(() => {
          const card = document.getElementById('detailCard');
          if (card) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }, 60);
      }
    }
    if (state.explain.content && options.resetExplain) {
      state.explain.content = '';
      renderExplain();
    }
  }

  // -------------------------------------------------------------------------
  // 讲解
  // -------------------------------------------------------------------------
  function renderExplainTargets() {
    if (!state.analysis) {
      dom.explainTarget.innerHTML = '<option value="overall">整体代码</option>';
      return;
    }
    const mods = state.analysis.modules;
    const options = ['<option value="overall">整体代码</option>'];
    for (const m of mods) {
      const label = m.kind === 'class' ? `类 ${m.name}` : m.owner ? `${m.owner}.${m.name}` : m.name;
      options.push(`<option value="${m.id}">${esc(label)} · 第 ${m.startLine}-${m.endLine} 行</option>`);
    }
    dom.explainTarget.innerHTML = options.join('');
    if (state.explain.target !== 'overall' && !mods.some((m) => m.id === state.explain.target)) {
      state.explain.target = 'overall';
    }
    dom.explainTarget.value = state.explain.target;
  }

  function explainCacheKey(target) {
    return `${state.codeHash}|${target}|${state.level}|${state.explain.contextKey || ''}|${JSON.stringify(AI.normalizeExplainPrefs(state.explainPrefs))}`;
  }

  function explainPrefsCount(prefs) {
    const p = AI.normalizeExplainPrefs(prefs);
    return ['examples', 'plain', 'usage', 'keypoints', 'brief'].filter((k) => p[k]).length + (p.custom ? 1 : 0);
  }

  function codeLineCount() {
    if (state.analysis && Array.isArray(state.analysis.lines)) return state.analysis.lines.length;
    return String(state.code || '').split(/\r?\n/).length;
  }

  function currentExplainModule() {
    if (!state.analysis || !state.explain.target || state.explain.target === 'overall') return null;
    return state.analysis.modules.find((m) => m.id === state.explain.target) || null;
  }

  // 「执行流程」小节里可被定位的步骤（有序列表项，也兼容 AI 偶尔写成段落的情况）
  function flowStepElements() {
    if (!dom.explainContent) return [];
    const flow = $$('h2', dom.explainContent).find((h) => /执行流程/.test(h.textContent || ''));
    if (!flow) return [];
    const items = [];
    let node = flow.nextElementSibling;
    while (node && node.tagName !== 'H2') {
      if (node.tagName === 'OL' || node.tagName === 'UL') {
        for (const li of Array.from(node.children)) {
          if (li.tagName === 'LI') items.push(li);
        }
      } else if (node.tagName === 'P') {
        items.push(node);
      }
      node = node.nextElementSibling;
    }
    return items;
  }

  function annotateExplainSteps() {
    const items = flowStepElements();
    if (!items.length) return [];
    const mod = currentExplainModule();
    const min = mod ? mod.startLine : 1;
    const max = mod ? mod.endLine : codeLineCount();

    for (const item of items) {
      const text = item.textContent || '';
      const exact = new Set();
      const ranges = [];
      const re = /第\s*(\d+)\s*(?:[-–—~～至到]\s*(\d+))?\s*行/g;
      let m;
      let first = null;
      while ((m = re.exec(text))) {
        const start = Number(m[1]);
        if (!Number.isFinite(start)) continue;
        if (first === null) first = start;
        exact.add(start);
        if (m[2]) {
          const end = Number(m[2]);
          if (Number.isFinite(end) && end >= start) ranges.push([start, end]);
        }
      }
      if (first === null) continue;
      item.classList.add('explain-step');
      item.dataset.explainLine = String(first);
      item.__explainExact = exact;
      item.__explainRanges = ranges;
    }

    const steps = items.filter((el) => el.classList.contains('explain-step'));
    for (let i = 0; i < steps.length; i++) {
      const el = steps[i];
      const start = Number(el.dataset.explainLine);
      const next = steps[i + 1] ? Number(steps[i + 1].dataset.explainLine) : max + 1;
      let end = next > start ? next - 1 : start;
      end = Math.max(start, Math.min(end, max));
      el.dataset.explainEnd = String(end);
    }
    return steps;
  }

  function findExplainStepForLine(line) {
    if (!dom.explainContent) return null;
    const items = $$('.explain-step', dom.explainContent);
    if (!items.length) return null;
    const mod = currentExplainModule();
    const min = mod ? mod.startLine : 1;
    const max = mod ? mod.endLine : codeLineCount();
    if (line < min || line > max) return null;

    // 1. 优先命中以「第 N 行」开头的步骤本身
    for (const el of items) {
      if (Number(el.dataset.explainLine) === line) return el;
    }
    // 2. 其次命中正文里提到「第 N 行」的步骤
    for (const el of items) {
      if (el.__explainExact && el.__explainExact.has(line)) return el;
    }
    // 3. 再命中「第 A-B 行」这样的范围（空行/注释行不参与范围匹配，避免落到整段入口步骤）
    const sourceText = state.analysis ? String(state.analysis.lines[line - 1] || '').trim() : '';
    const skipRange = !sourceText || /^(?:\/\/|#|\/\*|\*|<!--)/.test(sourceText);
    if (!skipRange) {
      for (const el of items) {
        for (const [a, b] of el.__explainRanges || []) {
          if (line >= a && line <= b) return el;
        }
      }
    }
    // 4. 最后退到最近的前一个步骤，保证点击空白/注释行也有落点
    let best = null;
    let bestScore = Infinity;
    for (const el of items) {
      const anchor = Number(el.dataset.explainLine);
      if (!Number.isFinite(anchor) || anchor < min || anchor > max) continue;
      const score = anchor <= line ? line - anchor : (anchor - line) * 1.6;
      if (score < bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  }

  function restoreExplainActiveStep() {
    if (!state.activeLine || !String(state.explain.content || '').trim()) return;
    const step = findExplainStepForLine(state.activeLine);
    if (!step) return;
    $$('.explain-step.active', dom.explainContent).forEach((el) => el.classList.remove('active'));
    step.classList.add('active');
  }

  function focusExplainLine(line) {
    if (!dom.explainContent || !String(state.explain.content || '').trim()) return false;
    annotateExplainSteps();
    const step = findExplainStepForLine(line);
    if (!step) return false;
    const switched = state.activeTab !== 'explain';
    if (switched) setTab('explain');
    const activate = () => {
      $$('.explain-step.active', dom.explainContent).forEach((el) => el.classList.remove('active'));
      step.classList.add('active');
      step.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    if (switched) {
      requestAnimationFrame(activate);
    } else {
      activate();
    }
    return true;
  }

  function applyPendingExplainJump() {
    if (!state.pendingExplainLine) return;
    if (state.explain.status === 'streaming') return;
    if (!String(state.explain.content || '').trim()) return;
    const line = state.pendingExplainLine;
    state.pendingExplainLine = 0;
    setTimeout(() => {
      if (!focusExplainLine(line)) {
        toast(`讲解里暂时没有第 ${line} 行的对应步骤`, 'warn', 3000);
      }
    }, 70);
  }

  async function jumpToLineExplain(line) {
    if (!state.analysis) return;
    if (!Number.isFinite(line) || line < 1 || line > codeLineCount()) return;

    const clicked = A.getModuleAtLine(state.analysis, line);
    const cur = currentExplainModule();
    let target = state.explain.target || 'overall';

    // 当前讲解只覆盖某个函数时，点到别的函数/顶层代码就切换到对应范围
    if (cur && (line < cur.startLine || line > cur.endLine)) {
      target = clicked && clicked.kind !== 'block' ? clicked.id : 'overall';
    }

    if (target !== state.explain.target) {
      // 交给 generateExplain 处理：它会中止旧请求、按缓存/本地/AI 重新生成
      state.pendingExplainLine = line;
      await generateExplain(target, {});
      return;
    }

    if (state.explain.status === 'streaming') {
      state.pendingExplainLine = line;
      if (state.activeTab !== 'explain') setTab('explain');
      toast(`讲解生成中，完成后会自动定位到第 ${line} 行`, 'info', 2200);
      return;
    }

    if (!String(state.explain.content || '').trim()) {
      state.pendingExplainLine = line;
      await generateExplain(target, {});
      return;
    }

    if (!focusExplainLine(line)) {
      if (state.activeTab !== 'explain') setTab('explain');
      toast(`讲解里没有第 ${line} 行的对应步骤，可以点「重新讲解」`, 'warn', 3200);
    }
  }

  function handleCodeLineClick(line) {
    if (!state.analysis) return;
    if (!Number.isFinite(line) || line < 1 || line > codeLineCount()) return;
    state.activeLine = line;
    markActiveCodeLine(line);
    renderExplainMeta();
    const mod = A.getModuleAtLine(state.analysis, line);
    if (mod && mod.id !== state.selectedModuleId) selectModule(mod.id);
    jumpToLineExplain(line).catch((err) => toast('定位讲解失败：' + cleanErr(err), 'err', 3600));
  }

  function renderExplain() {
    if (dom.btnStopExplain) dom.btnStopExplain.hidden = state.explain.status !== 'streaming';
    if (!state.analysis) {
      dom.explainEmpty.hidden = false;
      dom.explainContent.hidden = true;
      dom.explainEmpty.querySelector('h2').textContent = '还没有解析代码';
      dom.explainEmpty.querySelector('p').textContent = '先在左侧粘贴代码或上传截图，点击「解析并讲解」。';
      dom.btnExplainStart.textContent = '去解析代码';
      renderExplainMeta();
      if (window.CodeLensV2 && window.CodeLensV2.onExplainRender) window.CodeLensV2.onExplainRender();
      return;
    }
    const has = !!String(state.explain.content || '').trim();
    dom.explainEmpty.hidden = has || state.explain.status === 'streaming';
    dom.explainContent.hidden = !has && state.explain.status !== 'streaming';
    dom.explainEmpty.querySelector('h2').textContent = '还没有讲解内容';
    dom.explainEmpty.querySelector('p').textContent = '选择讲解范围与受众等级，让 AI 用你能听懂的方式讲一遍。';
    dom.btnExplainStart.textContent = '生成讲解';
    if (has || state.explain.status === 'streaming') {
      MD.renderInto(dom.explainContent, state.explain.content || (state.explain.status === 'streaming' ? '正在组织讲解…' : ''));
    } else {
      dom.explainContent.innerHTML = '';
    }
    renderExplainMeta();
    annotateExplainSteps();
    restoreExplainActiveStep();
    applyPendingExplainJump();
    if (window.CodeLensV2 && window.CodeLensV2.onExplainRender) window.CodeLensV2.onExplainRender();
  }

  function renderExplainMeta() {
    if (!state.analysis) {
      dom.explainMeta.innerHTML = '';
      return;
    }
    const target = state.explain.target === 'overall' ? '整体代码' : moduleLabel(state.analysis.modules.find((m) => m.id === state.explain.target));
    const level = levelMeta(state.level);
    const prefCount = explainPrefsCount(state.explainPrefs);
    const aiLabel = state.config.hasKey
      ? (state.explain.ai ? 'AI 生成' : '待生成') + (prefCount ? ` · 偏好 ${prefCount} 项` : '')
      : '本地解析' + (prefCount ? ' · 未应用 AI 偏好' : '');
    const streaming = state.explain.status === 'streaming' ? '<span class="streaming">正在生成</span>' : '';
    const loc = state.activeLine && String(state.explain.content || '').trim()
      ? `<span class="pill loc">第 ${state.activeLine} 行</span>`
      : '';
    const cm = state.config.hasKey ? state.explain.contextMeta : null;
    let contextBadge = '';
    if (cm) {
      const parts = [`项目背景 ${cm.includedFiles}/${cm.totalFiles} 文件`];
      if (cm.omittedFiles) parts.push(`省略 ${cm.omittedFiles} 文件`);
      if (cm.omittedFunctions) parts.push(`省略 ${cm.omittedFunctions} 个函数摘要`);
      if (cm.omittedCalls) parts.push(`省略 ${cm.omittedCalls} 条调用`);
      contextBadge = `<span class="pill project-context-pill" id="projectContextMeta" title="最近一次 AI 讲解使用的只读项目背景；只含受限文件摘要与调用线索，不含源码注释或字符串正文">${esc(parts.join(' · '))}</span>`;
    }
    dom.explainMeta.innerHTML = `<span class="pill level">${level.icon} ${level.name}</span><span class="pill">${esc(target)}</span><span class="pill">${aiLabel}</span>${loc}${contextBadge}${streaming}`;
  }

  function notifyExplainCompleted(snapshot) {
    if (!snapshot || !String(snapshot.content || '').trim()) return;
    document.dispatchEvent(new CustomEvent('codelens:explain-completed', { detail: snapshot }));
  }

  async function generateExplain(target, opts) {
    const options = opts || {};
    if (!state.analysis) {
      toast('请先解析代码', 'warn');
      return;
    }
    state.explain.seq = (state.explain.seq || 0) + 1;
    const seq = state.explain.seq;
    if (state.explain.status === 'streaming') {
      if (state.explain.requestId) AI.abort(state.explain.requestId);
      state.explain.status = 'idle';
      state.explain.requestId = null;
    }
    const t = target || state.explain.target || 'overall';
    state.explain.target = state.analysis.modules.some((m) => m.id === t) ? t : 'overall';
    renderExplainTargets();
    // History belongs to the document and explanation that were requested,
    // not whatever the editor contains when a late stream happens to end.
    const completedSnapshot = {
      code: state.code,
      lang: state.lang,
      level: state.level,
      target: state.explain.target,
      targetLabel: state.explain.target === 'overall' ? '整体代码'
        : (moduleLabel(state.analysis.modules.find((m) => m.id === state.explain.target)) || '模块片段'),
      ai: false,
      content: '',
    };
    // Build background at request time from the live in-memory project only. Once a project
    // is closed its snapshot is gone, and the cache key changes so an old project's AI answer
    // can never be silently reused for the single-file flow.
    let projectContext = null;
    if (state.config.hasKey && window.CodeLensProjectContext) {
      try { projectContext = window.CodeLensProjectContext.build(); } catch (_) { projectContext = null; }
    }
    state.explain.contextKey = projectContext ? projectContext.signature : '';
    state.explain.contextMeta = projectContext ? projectContext.meta : null;
    state.explain.contextProjectId = projectContext ? projectContext.projectId : '';
    const key = explainCacheKey(state.explain.target);
    if (!options.force && state.explain.cache.has(key)) {
      const hit = state.explain.cache.get(key);
      state.explain.content = hit.content;
      state.explain.ai = hit.ai;
      state.explain.status = 'idle';
      setTab('explain');
      renderExplain();
      return;
    }

    setTab('explain');
    if (!state.config.hasKey) {
      state.explain.content = AI.buildLocalExplain(state.analysis, state.explain.target, state.level);
      state.explain.ai = false;
      state.explain.status = 'idle';
      state.explain.cache.set(key, { content: state.explain.content, ai: false });
      renderExplain();
      notifyExplainCompleted({ ...completedSnapshot, ai: false, content: state.explain.content });
      return;
    }

    state.explain.content = '';
    state.explain.ai = true;
    state.explain.status = 'streaming';
    state.explain.requestId = null;
    renderExplain();
    setAiStatus('busy', 'AI 讲解中…');

    let acc = '';
    let last = 0;
    const paint = () => {
      if (explainPaintTimer) return;
      explainPaintTimer = setTimeout(() => {
        explainPaintTimer = null;
        if (state.explain.seq !== seq) return;
        state.explain.content = acc;
        if (state.explain.status === 'streaming') MD.renderInto(dom.explainContent, acc);
      }, 110);
    };

    try {
      const full = await AI.explainCode({
        analysis: state.analysis,
        target: state.explain.target,
        level: state.level,
        code: state.code,
        preferences: state.explainPrefs,
        projectContext: projectContext ? projectContext.prompt : '',
        onStart: (id) => { state.explain.requestId = id; },
        onDelta: (delta) => {
          acc += delta;
          const now = Date.now();
          if (now - last > 90) { last = now; paint(); }
        },
      });
      if (state.explain.seq !== seq) return;
      if (explainPaintTimer) { clearTimeout(explainPaintTimer); explainPaintTimer = null; }
      state.explain.content = String(full || acc).trim();
      state.explain.ai = true;
      state.explain.status = 'idle';
      state.explain.requestId = null;
      state.explain.cache.set(key, { content: state.explain.content, ai: true });
      renderExplain();
      notifyExplainCompleted({ ...completedSnapshot, ai: true, content: state.explain.content });
    } catch (err) {
      if (explainPaintTimer) { clearTimeout(explainPaintTimer); explainPaintTimer = null; }
      if (err && (err.code === 'ABORTED' || /已取消/.test(err.message))) {
        if (state.explain.seq === seq) {
          const partial = String(acc || state.explain.content || '').trim();
          state.explain.content = partial;
          state.explain.status = partial ? 'done' : 'idle';
          state.explain.requestId = null;
          renderExplain();
        }
        return;
      }
      if (state.explain.seq !== seq) return;
      const msg = cleanErr(err);
      toast('AI 讲解失败：' + msg, 'err', 5200);
      const partial = String(acc || state.explain.content || '').trim();
      if (partial) {
        state.explain.content = partial + `\n\n> ⚠️ 生成中断：${msg}`;
        state.explain.ai = true;
      } else {
        state.explain.content = AI.buildLocalExplain(state.analysis, state.explain.target, state.level);
        state.explain.ai = false;
        toast('已切换到本地结构讲解', 'info');
      }
      state.explain.status = 'idle';
      state.explain.requestId = null;
      renderExplain();
    } finally {
      if (state.explain.seq === seq) setAiStatus(state.config.hasKey ? 'online' : 'offline');
      if (state.aiBusy && state.explain.seq === seq) setAiStatus('busy', 'AI 解析中…');
    }
  }

  function stopExplainStream() {
    if (state.explain.status !== 'streaming') return;
    const reqId = state.explain.requestId;
    state.explain.requestId = null;
    if (explainPaintTimer) { clearTimeout(explainPaintTimer); explainPaintTimer = null; }
    if (reqId) {
      try { AI.abort(reqId); } catch { /* ignore */ }
    }
    const partial = String(state.explain.content || '').trim();
    state.explain.content = partial;
    state.explain.status = partial ? 'done' : 'idle';
    renderExplain();
    setAiStatus(state.config.hasKey ? 'online' : 'offline');
    toast('已停止生成', 'info', 2200);
  }

  function scheduleLevelRegenerate() {
    clearTimeout(levelTimer);
    levelTimer = setTimeout(() => {
      if (state.analysis && state.activeTab === 'explain' && state.explain.content) {
        generateExplain(state.explain.target, { force: true });
      }
    }, 500);
  }

  // -------------------------------------------------------------------------
  // 调试
  // -------------------------------------------------------------------------
  function traceCacheKey(target, hint, mode) {
    return `${state.codeHash}|${target}|${mode || 'auto'}|${hint || ''}`;
  }

  function setDebugLoading(on, text) {
    state.trace.status = on ? 'loading' : 'idle';
    dom.debugLoading.hidden = !on;
    if (text) dom.debugLoadingText.textContent = text;
    if (on) {
      dom.debugEmpty.hidden = true;
      dom.debugError.hidden = true;
      dom.debugContent.hidden = true;
    }
  }

  function renderDebug() {
    if (state.trace.status === 'loading') {
      setDebugLoading(true);
      return;
    }
    if (state.trace.error && !state.trace.data) {
      dom.debugEmpty.hidden = true;
      dom.debugContent.hidden = true;
      dom.debugLoading.hidden = true;
      dom.debugError.hidden = false;
      dom.debugErrorText.textContent = state.trace.error;
      dom.dbgLocalBadge.hidden = true;
      dom.dbgLocalBadge.classList.remove('real');
      return;
    }
    dom.debugError.hidden = true;
    const data = state.trace.data;
    if (!data) {
      dom.debugEmpty.hidden = false;
      dom.debugContent.hidden = true;
      dom.debugLoading.hidden = true;
      dom.dbgLocalBadge.hidden = true;
      dom.dbgLocalBadge.classList.remove('real');
      return;
    }
    dom.debugEmpty.hidden = true;
    dom.debugLoading.hidden = true;
    dom.debugContent.hidden = false;
    dom.dbgTitle.textContent = data.title || '调试演示';
    dom.dbgInput.textContent = [data.input ? '输入：' + data.input : '', data.expect ? '预期：' + data.expect : ''].filter(Boolean).join('  ·  ');
    const traceSource = data.source || (data.real ? 'python-real' : (data.local ? 'local-demo' : 'ai-demo'));
    const sourceLabels = {
      'python-real': '真实运行 · Python', 'js-real': '真实运行 · JavaScript',
      'local-demo': '本地结构演示 · 未执行', 'ai-demo': 'AI 推演 · 未真实运行',
    };
    dom.dbgLocalBadge.hidden = !(data.local || data.real || data.source);
    dom.dbgLocalBadge.textContent = sourceLabels[traceSource] || '来源未知';
    dom.dbgLocalBadge.classList.toggle('real', traceSource === 'python-real' || traceSource === 'js-real');
    dom.debugContent.dataset.source = traceSource;
    dom.dbgOutputTitle.textContent = data.real ? '真实输出' : '演示输出（非真实运行）';
    const steps = data.steps || [];
    const step = steps[state.trace.index] || steps[0];
    if (!step) return;
    dom.dbgStepLine.textContent = `第 ${step.line} 行`;
    dom.dbgStepTitle.textContent = step.title || '';
    dom.dbgStepDetail.textContent = step.detail || '';
    dom.dbgStepCode.textContent = (state.analysis && state.analysis.lines[step.line - 1]) || '';
    dom.dbgVars.innerHTML = step.vars && step.vars.length
      ? step.vars.map((v) => `<div class="var-row"><span class="var-key">${esc(v.name)}</span><span class="var-val">${esc(v.value)}</span></div>`).join('')
      : '<div class="var-empty">这一步还没有变量</div>';

    const outputs = [];
    let realOut = '';
    let realErr = '';
    for (let i = 0; i <= state.trace.index && i < steps.length; i++) {
      if (data.real) {
        if (steps[i].output) realOut += steps[i].output;
        if (steps[i].errorOutput) realErr += steps[i].errorOutput;
      } else if (steps[i].output) outputs.push(steps[i].output);
    }
    if (data.real) {
      dom.dbgOutput.textContent = realOut && realErr
        ? '标准输出：\n' + realOut + (realOut.endsWith('\n') ? '' : '\n') + '标准错误：\n' + realErr
        : (realOut || realErr || '（暂无输出）');
    } else {
      dom.dbgOutput.textContent = outputs.length ? outputs.join('\n') : '（暂无输出）';
    }

    dom.dbgProgress.style.width = `${steps.length <= 1 ? 100 : (state.trace.index / (steps.length - 1)) * 100}%`;
    dom.dbgProgressText.textContent = `${state.trace.index + 1} / ${steps.length}`;

    dom.dbgTimeline.innerHTML = steps
      .map((s, i) => `<button class="tl-chip ${i === state.trace.index ? 'active' : i < state.trace.index ? 'past' : ''}" data-step="${i}" title="${esc(s.detail || '')}">${i + 1} · L${s.line}</button>`)
      .join('');

    if (state.trace.index >= steps.length - 1) {
      dom.dbgResult.hidden = false;
      dom.dbgResult.innerHTML = data.real
        ? `<b>真实运行结束：</b>${esc(data.summary || '')}${data.traceTruncated ? '<br><span class="var-line">轨迹事件超过保留上限，只展示了前一部分真实事件；程序仍真实执行完毕。</span>' : ''}`
        : `<b>演示结束：</b>${esc(data.summary || '')}${data.expect ? `<br><span class="var-line">预期结果：${esc(data.expect)}</span>` : ''}`;
    } else {
      dom.dbgResult.hidden = true;
    }

    renderDebugHighlight(step.line);
    renderPlayIcon();
  }

  function renderDebugHighlight(line) {
    $$('.code-line', dom.codeLines).forEach((el) => el.classList.remove('debug-current'));
    const el = dom.codeLines.querySelector(`.code-line[data-line="${line}"]`);
    if (el) {
      el.classList.add('debug-current');
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }

  function renderPlayIcon() {
    dom.dbgPlayIcon.innerHTML = state.trace.playing
      ? '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>'
      : '<path d="M8 5v14l11-7z"/>';
  }

  function pauseDebug() {
    state.trace.playing = false;
    clearTimeout(state.trace.timer);
    state.trace.timer = null;
    renderPlayIcon();
  }

  function scheduleDebugTick() {
    clearTimeout(state.trace.timer);
    if (!state.trace.playing) return;
    const delay = 1900 / (Number(state.trace.speed) || 1);
    state.trace.timer = setTimeout(() => {
      const data = state.trace.data;
      if (!data) { pauseDebug(); return; }
      if (state.trace.index < data.steps.length - 1) {
        state.trace.index++;
        renderDebug();
        scheduleDebugTick();
      } else {
        pauseDebug();
      }
    }, delay);
  }

  function toggleDebugPlay() {
    if (!state.trace.data) return;
    if (state.trace.playing) {
      pauseDebug();
      return;
    }
    if (state.trace.index >= state.trace.data.steps.length - 1) {
      state.trace.index = 0;
      renderDebug();
    }
    state.trace.playing = true;
    renderPlayIcon();
    scheduleDebugTick();
  }

  function setDebugIndex(i, fromUser) {
    if (!state.trace.data) return;
    const max = state.trace.data.steps.length - 1;
    state.trace.index = Math.max(0, Math.min(max, i));
    if (fromUser) pauseDebug();
    renderDebug();
  }

  function traceErrorText(res) {
    let text = (res && res.message) || '真实运行失败，但没有返回错误说明。';
    const detail = String((res && res.stderr) || '').trim();
    if (detail && !text.includes(detail)) text += '\n\n' + detail;
    return text;
  }

  async function generateRealTrace(traceState, seq, hint, language) {
    pauseDebug();
    traceState.error = '';
    traceState.data = null;
    const codeHash = state.codeHash;
    const isJs = language === 'javascript';
    const label = isJs ? 'JavaScript' : 'Python';
    const apiName = isJs ? 'runJavaScriptTrace' : 'runPythonTrace';
    setDebugLoading(true, `正在本地运行 ${label} 并采集真实轨迹…`);
    try {
      if (!window.api || typeof window.api[apiName] !== 'function') {
        throw new Error(`当前桌面环境没有提供本地 ${label} 轨迹服务。`);
      }
      const res = await window.api[apiName]({ language, code: state.code, input: hint });
      if (state.trace !== traceState || traceState.reqSeq !== seq || state.codeHash !== codeHash) return;
      setDebugLoading(false);
      if (!res || !res.ok) {
        traceState.data = null;
        traceState.error = traceErrorText(res);
        traceState.index = 0;
        renderDebug();
        toast(label + ' 真实轨迹未生成：' + ((res && res.message) || '本地运行失败'), 'err', 5200);
        return;
      }
      const runtime = res.runtime || {};
      const inputText = hint ? (hint.length > 140 ? hint.slice(0, 139) + '…' : hint) : '（无标准输入）';
      traceState.data = {
        title: label + ' 真实运行轨迹',
        real: true,
        local: false,
        source: isJs ? 'js-real' : 'python-real',
        input: inputText,
        runtime,
        stdout: res.stdout,
        stderr: res.stderr,
        exitCode: res.exitCode,
        traceTruncated: !!res.traceTruncated,
        summary: `${runtime.label || label} ${runtime.version || ''} · 退出码 ${res.exitCode} · ${res.durationMs} ms · ${res.steps.length} 个真实事件`,
        steps: res.steps,
      };
      traceState.index = 0;
      renderDebug();
      toast(label + ' 真实轨迹已生成：' + res.steps.length + ' 个事件，按空格或 ▶ 回放', 'ok');
    } catch (err) {
      if (state.trace !== traceState || traceState.reqSeq !== seq || state.codeHash !== codeHash) return;
      setDebugLoading(false);
      traceState.data = null;
      traceState.error = `无法取得 ${label} 真实轨迹：` + cleanErr(err) + '\n没有执行成功证据时，不会用模拟步骤代替。';
      traceState.index = 0;
      renderDebug();
      toast(`无法取得 ${label} 真实轨迹：` + cleanErr(err), 'err', 5200);
    }
  }

  function localTraceData(analysis, target) {
    const data = AI.buildLocalTrace(analysis, target);
    data.source = 'local-demo';
    data.local = true;
    return data;
  }

  async function generateTrace(hint, force) {
    if (!state.analysis) {
      toast('请先解析代码', 'warn');
      return;
    }
    if (state.trace.status === 'loading' && !force) return;
    if (state.srcMode !== 'view') showCodeView();
    setTab('debug');
    const target = state.explain.target && state.explain.target !== 'overall' && state.analysis.modules.some((m) => m.id === state.explain.target)
      ? state.explain.target
      : state.selectedModuleId || 'overall';
    const traceState = state.trace;
    const seq = ++traceState.reqSeq;
    traceState.target = target;
    traceState.hint = String(hint || '').trim();
    traceState.error = '';
    const mode = traceState.sourceMode || 'auto';
    const supported = state.analysis.language === 'python' || state.analysis.language === 'javascript';

    if (mode === 'real' || (mode === 'auto' && supported)) {
      if (!supported) {
        pauseDebug();
        traceState.data = null;
        traceState.error = '真实轨迹目前只支持 Python 与 JavaScript；本次没有执行代码。请切换到「本地结构演示」或「AI 推演演示」。';
        traceState.index = 0;
        setDebugLoading(false);
        renderDebug();
        return;
      }
      await generateRealTrace(traceState, seq, traceState.hint, state.analysis.language);
      return;
    }

    const key = traceCacheKey(target, traceState.hint, mode);
    if (mode === 'local' || (mode === 'auto' && !state.config.hasKey)) {
      pauseDebug();
      traceState.status = 'idle';
      const cached = traceState.cache.get(key);
      traceState.data = cached || localTraceData(state.analysis, target);
      traceState.cache.set(key, traceState.data);
      traceState.index = 0;
      renderDebug();
      if (!cached) toast('本地结构演示：仅展示逐行结构，没有执行代码，变量与输出不是运行结果', 'info', 4800);
      return;
    }

    if (mode === 'ai' && !state.config.hasKey) {
      pauseDebug();
      traceState.status = 'idle';
      traceState.data = null;
      traceState.error = '未配置 AI API Key，无法生成 AI 推演演示；本次没有执行代码。请切换到「本地结构演示」或配置模型。';
      traceState.index = 0;
      renderDebug();
      return;
    }

    if (traceState.cache.has(key)) {
      traceState.data = traceState.cache.get(key);
      traceState.index = 0;
      renderDebug();
      return;
    }
    if (!state.config.hasKey) {
      pauseDebug();
      traceState.data = localTraceData(state.analysis, target);
      traceState.cache.set(key, traceState.data);
      traceState.index = 0;
      renderDebug();
      return;
    }

    pauseDebug();
    setDebugLoading(true, 'AI 正在推演执行步骤（不会运行代码）…');
    setAiStatus('busy', 'AI 调试中…');
    try {
      const data = await AI.traceCode({ analysis: state.analysis, target, hint: traceState.hint, code: state.code });
      if (state.trace !== traceState || traceState.reqSeq !== seq || state.codeHash !== hash(state.code)) return;
      data.source = 'ai-demo';
      data.local = false;
      traceState.data = data;
      traceState.cache.set(key, data);
      traceState.index = 0;
      traceState.status = 'idle';
      renderDebug();
      toast('AI 推演轨迹已生成（非真实运行），按空格或 ▶ 开始播放', 'ok');
    } catch (err) {
      if (state.trace !== traceState || traceState.reqSeq !== seq || state.codeHash !== hash(state.code)) return;
      traceState.data = localTraceData(state.analysis, target);
      traceState.cache.set(key, traceState.data);
      traceState.index = 0;
      traceState.status = 'idle';
      renderDebug();
      toast('AI 推演失败，已改为本地结构演示（没有执行代码）：' + cleanErr(err), 'err', 5200);
    } finally {
      if (state.trace === traceState && traceState.reqSeq === seq) setDebugLoading(false);
      setAiStatus(state.config.hasKey ? 'online' : 'offline');
    }
  }

  // -------------------------------------------------------------------------
  // 分析
  // -------------------------------------------------------------------------
  // 文档身份的唯一变更广播：真实运行页据此取消旧任务、清理旧输出并刷新空态/不可用态。
  // 发出前必须已经更新 state.code / state.lang（以及对应的 DOM 控件）。
  function notifyDocumentChanged() {
    state.folds.clear();
    document.dispatchEvent(new CustomEvent('codelens:document-changed', {
      detail: { code: state.code, lang: state.lang },
    }));
  }

  async function runAnalyze(opts) {
    const options = opts || {};
    const code = normalizeCode(state.code || dom.codeInput.value);
    if (!code.trim()) {
      toast('请先粘贴代码或上传一张代码截图', 'warn');
      return;
    }
    if (state.busy) return;
    const runId = ++state.runId;
    state.busy = true;
    setAnalyzeLoading(true);
    if (state.explain.requestId) AI.abort(state.explain.requestId);
    pauseDebug();
    setTab('overview');

    state.code = code;
    dom.codeInput.value = code;
    notifyDocumentChanged();
    const analysis = A.analyze(code, state.lang);
    state.analysis = analysis;
    state.folds.clear();
    state.analysisStale = false;
    state.codeHash = hash(code);
    state.explain = { target: 'overall', content: '', status: 'idle', requestId: null, ai: false, cache: new Map(), seq: 0 };
    state.trace = { target: 'overall', data: null, index: 0, playing: false, timer: null, speed: state.trace.speed || 1, sourceMode: state.trace.sourceMode || 'auto', status: 'idle', cache: new Map(), hint: '', error: '', reqSeq: 0 };
    state.activeLine = 0;
    state.pendingExplainLine = 0;
    const first = analysis.modules.find((m) => m.kind !== 'class') || analysis.modules[0];
    state.selectedModuleId = first ? first.id : null;
    state.explain.target = 'overall';

    updateLangPill();
    updateEditorNow();
    showCodeView();
    renderAll();
    saveDoc();
    setAnalyzeLoading(false);
    state.busy = false;

    if (!options.silent) {
      toast(`已识别为 ${analysis.languageName}，拆出 ${analysis.modules.length} 个结构单元`, 'ok');
    }

    if (state.config.hasKey && options.ai !== false) {
      await enrichWithAI(runId);
      if (runId !== state.runId) return;
    }

    if (options.explain !== false) {
      await generateExplain('overall', { force: true, runId });
    } else {
      renderExplain();
    }
  }

  async function enrichWithAI(runId) {
    if (!state.analysis || !state.config.hasKey) return;
    state.aiBusy = true;
    setAiStatus('busy', 'AI 解析结构…');
    try {
      const ai = await AI.analyzeCode(state.analysis, state.code);
      if (runId !== state.runId) return;
      A.mergeAI(state.analysis, ai);
      state.selectedModuleId = state.selectedModuleId || (state.analysis.modules[0] && state.analysis.modules[0].id);
      renderOverview();
      renderFnStrip();
      renderExplainTargets();
      renderExplainMeta();
      renderFootMeta();
      toast('AI 已补全参数、变量与底层函数说明', 'ok');
    } catch (err) {
      if (runId !== state.runId) return;
      toast('AI 结构增强失败：' + cleanErr(err) + '（已使用本地分析）', 'warn', 5200);
    } finally {
      state.aiBusy = false;
      setAiStatus(state.config.hasKey ? 'online' : 'offline');
    }
  }

  function renderAll() {
    updateLangPill();
    renderOverview();
    renderExplainTargets();
    renderExplain();
    renderDebug();
    renderFootMeta();
    renderFnStrip();
    if (state.srcMode === 'view') renderCodeView();
  }

  // -------------------------------------------------------------------------
  // 截图识别
  // -------------------------------------------------------------------------
  function cleanOcrText(text) {
    let out = String(text || '')
      .replace(/[（]/g, '(').replace(/[）]/g, ')')
      .replace(/[［【]/g, '[').replace(/[］】]/g, ']')
      .replace(/[｛]/g, '{').replace(/[｝]/g, '}')
      .replace(/[，]/g, ',').replace(/[；]/g, ';').replace(/[：]/g, ':')
      .replace(/[。]/g, '.').replace(/[＝]/g, '=').replace(/[＋]/g, '+')
      .replace(/[－]/g, '-').replace(/[＊]/g, '*').replace(/[／]/g, '/')
      .replace(/[＜]/g, '<').replace(/[＞]/g, '>').replace(/[＿]/g, '_')
      .replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
      .replace(/[｜]/g, '|').replace(/[＆]/g, '&')
      .replace(/\u200b/g, '')
      .replace(/\u00a0/g, ' ')
      .replace(/\s+$/g, '');
    out = out.replace(/\b(?:[A-Za-z] ){3,}[A-Za-z]\b/g, (m) => m.replace(/ /g, ''));
    out = out.replace(/\s*([,;:)\]}])\s*/g, '$1 ').replace(/\s*([([{<])\s*/g, '$1');
    out = out.replace(/[ ]{2,}/g, ' ');
    return out.trimEnd();
  }

  function reconstructOcr(data) {
    const rawLines = (data.lines || []).filter(Boolean);
    const words = [];
    for (const line of rawLines) {
      for (const w of line.words || []) {
        const text = String(w.text || '').trim();
        if (!text) continue;
        words.push({
          text,
          x: Number(w.x) || 0,
          y: Number(w.y) || 0,
          w: Number(w.w) || 0,
          h: Number(w.h) || 0,
        });
      }
    }
    if (!words.length) {
      const charW = Math.max(6, Math.min(24, (Number(data.width) || 1200) / 95));
      const base = Math.min(...rawLines.map((l) => Number(l.x) || 0));
      return rawLines
        .filter((l) => String(l.text || '').trim())
        .map((l) => {
          const indent = Math.max(0, Math.min(80, Math.round(((Number(l.x) || 0) - base) / charW)));
          return ' '.repeat(indent) + cleanOcrText(l.text);
        })
        .join('\n');
    }

    const heights = words.map((w) => w.h).filter((h) => h > 2).sort((a, b) => a - b);
    const lineH = heights.length ? heights[Math.floor(heights.length / 2)] : 20;
    words.sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2) || a.x - b.x);

    const clusters = [];
    for (const w of words) {
      const cy = w.y + w.h / 2;
      let cluster = null;
      for (const c of clusters) {
        if (Math.abs(c.cy - cy) < lineH * 0.62) { cluster = c; break; }
      }
      if (!cluster) {
        cluster = { cy, words: [] };
        clusters.push(cluster);
      }
      cluster.words.push(w);
      cluster.cy = (cluster.cy * (cluster.words.length - 1) + cy) / cluster.words.length;
    }
    clusters.sort((a, b) => a.cy - b.cy);

    const widths = words
      .map((w) => w.w / Math.max(1, w.text.length))
      .filter((n) => n > 3)
      .sort((a, b) => a - b);
    const charW = widths.length ? Math.max(5, Math.min(30, widths[Math.floor(widths.length / 2)])) : 12;

    const baseX = Math.min(...clusters.map((c) => Math.min(...c.words.map((w) => w.x))));
    return clusters
      .map((c) => {
        c.words.sort((a, b) => a.x - b.x);
        let text = '';
        let prev = null;
        for (const w of c.words) {
          if (prev) {
            const gap = w.x - (prev.x + prev.w);
            if (gap > charW * 0.55) text += ' ';
          }
          text += w.text;
          prev = w;
        }
        text = cleanOcrText(text);
        const minX = Math.min(...c.words.map((w) => w.x));
        const indent = Math.max(0, Math.min(80, Math.round((minX - baseX) / charW)));
        return ' '.repeat(indent) + text;
      })
      .join('\n');
  }

  // D24/D25: OCR image pixels and batch jobs live only in this renderer session.
  // A crop rectangle is stored in each image's original pixels and rasterized on a canvas.
  function getActiveOcrItem() {
    return state.ocr.batch.find((item) => item.id === state.ocr.activeId) || null;
  }

  function loadOcrPreviewImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        if (!img.naturalWidth || !img.naturalHeight) reject(new Error('图片尺寸无效'));
        else resolve({ width: img.naturalWidth, height: img.naturalHeight, element: img });
      };
      img.onerror = () => reject(new Error('图片无法解码，请换一张 PNG / JPG / WebP 图片'));
      img.src = dataUrl;
    });
  }

  function clampOcrNumber(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function normalizeOcrCrop(a, b, image) {
    const left = clampOcrNumber(Math.floor(Math.min(a.x, b.x)), 0, image.width);
    const top = clampOcrNumber(Math.floor(Math.min(a.y, b.y)), 0, image.height);
    const right = clampOcrNumber(Math.ceil(Math.max(a.x, b.x)), 0, image.width);
    const bottom = clampOcrNumber(Math.ceil(Math.max(a.y, b.y)), 0, image.height);
    return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
  }

  function ocrPointFromPointer(e) {
    const image = state.ocr.image;
    if (!image) return null;
    const rect = dom.ocrCropStage.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: clampOcrNumber((e.clientX - rect.left) / rect.width * image.width, 0, image.width),
      y: clampOcrNumber((e.clientY - rect.top) / rect.height * image.height, 0, image.height),
    };
  }

  function ocrFitScale() {
    const image = state.ocr.image;
    if (!image) return 1;
    const available = dom.ocrCropViewport.clientWidth - 24;
    return available > 40 ? Math.min(1, available / image.width) : 1;
  }

  function renderOcrCropStage() {
    const image = state.ocr.image;
    if (!image || !image.width) return;
    const zoom = state.ocr.zoom || 1;
    dom.ocrCropStage.style.width = `${image.width * zoom}px`;
    dom.ocrCropStage.style.height = `${image.height * zoom}px`;
    dom.ocrZoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    renderOcrCropOverlay();
  }

  function renderOcrCropOverlay() {
    const image = state.ocr.image;
    const crop = state.ocr.crop;
    if (!image || !crop || crop.width <= 0 || crop.height <= 0) {
      dom.ocrCropBox.hidden = true;
      dom.ocrCropInfo.textContent = image ? `尚未框选 · 当前识别整张图片（${image.width} × ${image.height} px）` : '尚未框选';
      return;
    }
    const zoom = state.ocr.zoom || 1;
    dom.ocrCropBox.hidden = false;
    dom.ocrCropBox.style.left = `${crop.x * zoom}px`;
    dom.ocrCropBox.style.top = `${crop.y * zoom}px`;
    dom.ocrCropBox.style.width = `${crop.width * zoom}px`;
    dom.ocrCropBox.style.height = `${crop.height * zoom}px`;
    dom.ocrCropBoxLabel.textContent = `${crop.width} × ${crop.height} px`;
    dom.ocrCropInfo.textContent = `已选原图像素 ${crop.x}, ${crop.y} 起 ${crop.width} × ${crop.height} · 只识别框内代码`;
  }

  function setOcrZoom(next) {
    const item = getActiveOcrItem();
    if (!item || !item.width) return;
    const fit = ocrFitScale();
    const zoom = clampOcrNumber(next, Math.max(0.1, fit * 0.5), Math.max(4, fit * 4));
    state.ocr.zoom = zoom;
    item.zoom = zoom;
    renderOcrCropStage();
  }

  function changeOcrZoom(factor) {
    if (!state.ocr.image) return;
    setOcrZoom((state.ocr.zoom || 1) * factor);
  }

  function imageCropToDataUrl(imageEl, crop) {
    const canvas = document.createElement('canvas');
    canvas.width = crop.width;
    canvas.height = crop.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(imageEl, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
    return canvas.toDataURL('image/png');
  }

  function invokeOcr(dataUrl, meta) {
    if (ocrTransport) return Promise.resolve().then(() => ocrTransport(dataUrl, meta));
    return window.api.ocr(dataUrl);
  }

  function captureOcrUndo(label) {
    return {
      label,
      activeId: state.ocr.activeId,
      merged: state.ocr.merged ? { ...state.ocr.merged, skipped: [...(state.ocr.merged.skipped || [])] } : null,
      items: state.ocr.batch.map((item) => ({
        id: item.id, text: item.text, draft: item.draft, status: item.status, error: item.error,
        badge: item.badge, engine: item.engine, regionLabel: item.regionLabel, manual: item.manual,
        crop: item.crop ? { ...item.crop } : null, zoom: item.zoom,
      })),
    };
  }

  function pushOcrUndo(snapshot) {
    state.ocr.undoStack.push(snapshot);
    if (state.ocr.undoStack.length > 20) state.ocr.undoStack.shift();
  }

  function updateOcrActionButtons() {
    const ocr = state.ocr;
    const done = ocr.batch.filter((item) => item.status === 'done' && String(item.text || '').trim()).length;
    const active = getActiveOcrItem();
    dom.btnOcrAddMore.disabled = false;
    dom.btnOcrMerge.disabled = ocr.busy || done < 2;
    dom.btnOcrReplace.disabled = ocr.busy || !active || dom.ocrResult.hidden || !dom.ocrText.value.trim();
    dom.btnOcrUndo.disabled = ocr.busy || ocr.undoStack.length === 0;
    dom.btnOcrUndo.title = ocr.undoStack.length ? `撤销：${ocr.undoStack[ocr.undoStack.length - 1].label}` : '暂无可撤销的操作';
    dom.btnOcrCloseBatch.disabled = false;
    dom.btnOcrRetry.disabled = ocr.busy;
  }

  const OCR_STATUS_LABELS = {
    queued: '等待识别', recognizing: '识别中…', done: '识别完成', error: '识别失败',
  };

  function renderOcrBatch() {
    const ocr = state.ocr;
    dom.ocrBatch.hidden = ocr.batch.length === 0;
    dom.ocrBatchList.replaceChildren();
    for (let i = 0; i < ocr.batch.length; i++) {
      const item = ocr.batch[i];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ocr-batch-item' + (item.id === ocr.activeId ? ' active' : '');
      btn.dataset.id = item.id;
      btn.dataset.status = item.status;
      btn.setAttribute('role', 'listitem');
      const index = document.createElement('span');
      index.className = 'ocr-batch-index';
      index.textContent = String(i + 1).padStart(2, '0');
      const name = document.createElement('span');
      name.className = 'ocr-batch-name';
      name.textContent = item.name;
      name.title = item.name;
      const status = document.createElement('span');
      status.className = 'ocr-batch-state';
      status.textContent = OCR_STATUS_LABELS[item.status] || item.status;
      if (item.status === 'error' && item.error) btn.title = `查看失败原因：${item.error}`;
      btn.append(index, name, status);
      dom.ocrBatchList.append(btn);
    }
    const done = ocr.batch.filter((item) => item.status === 'done').length;
    const failed = ocr.batch.filter((item) => item.status === 'error').length;
    const pending = ocr.batch.filter((item) => item.status === 'queued' || item.status === 'recognizing').length;
    dom.ocrBatchSummary.textContent = `${ocr.batch.length} 张 · ${done} 成功 · ${failed} 失败${pending ? ` · ${pending} 处理中` : ''} · 按添加顺序逐张识别`;
    updateOcrActionButtons();
  }

  function renderOcrActiveView() {
    const ocr = state.ocr;
    const item = getActiveOcrItem();
    if (!item) {
      dom.ocrCropPanel.hidden = true;
      dom.ocrResult.hidden = true;
      dom.ocrItemError.hidden = true;
      dom.ocrLoading.hidden = true;
      return;
    }
    ocr.image = item;
    ocr.crop = item.crop ? { ...item.crop } : null;
    const canPreview = Boolean(item.dataUrl && item.width && item.height && ocrSourceElements.has(item.id));
    dom.ocrCropPanel.hidden = !canPreview;
    if (canPreview) {
      if (dom.ocrCropImage.getAttribute('src') !== item.dataUrl) dom.ocrCropImage.src = item.dataUrl;
      if (!item.zoom) {
        ocr.zoom = 1;
        item.zoom = ocrFitScale();
        dom.ocrCropViewport.scrollLeft = 0;
        dom.ocrCropViewport.scrollTop = 0;
      }
      ocr.zoom = item.zoom;
      ocr.crop = item.crop ? { ...item.crop } : null;
      renderOcrCropStage();
    }
    const merged = ocr.merged;
    if (merged) {
      dom.ocrLoading.hidden = true;
      dom.ocrItemError.hidden = true;
      dom.ocrResult.hidden = false;
      if (dom.ocrText.value !== merged.text) dom.ocrText.value = merged.text;
      dom.ocrBadge.textContent = `合并预览 · ${merged.count} 张成功结果 · 按添加顺序`;
      dom.ocrMergedNotice.hidden = false;
      dom.ocrMergedNotice.textContent = merged.skipped && merged.skipped.length
        ? `未混入 ${merged.skipped.length} 张失败/未完成图片；可编辑，替换或使用前请核对分隔行`
        : '只合并成功结果；分隔行可手动调整，点「使用这段代码」前请核对';
      ocr.text = merged.text;
      updateOcrActionButtons();
      return;
    }
    dom.ocrMergedNotice.hidden = true;
    if (item.status === 'error') {
      dom.ocrResult.hidden = true;
      dom.ocrLoading.hidden = true;
      dom.ocrItemError.hidden = false;
      dom.ocrItemErrorText.textContent = item.error || '未知识别错误';
      ocr.text = '';
      updateOcrActionButtons();
      return;
    }
    dom.ocrItemError.hidden = true;
    if (item.status !== 'done') {
      dom.ocrResult.hidden = true;
      dom.ocrLoading.hidden = false;
      const label = item.status === 'recognizing' ? '正在识别当前图片…' : '已加入队列，正在等待前一张完成…';
      const line = dom.ocrLoading.querySelector('div:last-child');
      if (line) line.textContent = `${label} 本机本地 OCR 逐张处理；单张失败不会中断其他图片。`;
      ocr.text = '';
      updateOcrActionButtons();
      return;
    }
    dom.ocrLoading.hidden = true;
    dom.ocrResult.hidden = false;
    const draft = item.draft !== undefined ? item.draft : item.text;
    if (dom.ocrText.value !== draft) dom.ocrText.value = draft;
    dom.ocrBadge.textContent = item.badge || `识别完成 · ${linesCount(draft)} 行 · ${item.regionLabel || '整图'}`;
    ocr.text = draft;
    updateOcrActionButtons();
  }

  function refreshOcrUI() {
    renderOcrActiveView();
    renderOcrBatch();
  }

  function selectOcrItem(id) {
    const item = state.ocr.batch.find((entry) => entry.id === id);
    if (!item) return;
    state.ocr.activeId = id;
    state.ocr.merged = null;
    ocrDrag = null;
    refreshOcrUI();
  }

  function resetOcrView(showDropZone) {
    const ocr = state.ocr;
    ocr.epoch += 1;
    for (const job of ocr.jobs) job.resolve();
    if (ocr.currentJob) ocr.currentJob.resolve();
    ocr.jobs = [];
    ocr.currentJob = null;
    ocr.processing = false;
    ocr.running = false;
    ocr.busy = false;
    ocr.image = null;
    ocr.crop = null;
    ocr.text = '';
    ocr.batch = [];
    ocr.activeId = null;
    ocr.merged = null;
    ocr.undoStack = [];
    ocr.runningEpoch = null;
    ocrSourceElements.clear();
    ocrDrag = null;
    dom.ocrCropPanel.hidden = true;
    dom.ocrCropBox.hidden = true;
    dom.ocrCropImage.removeAttribute('src');
    dom.ocrBatch.hidden = true;
    dom.ocrBatchList.replaceChildren();
    dom.ocrResult.hidden = true;
    dom.ocrItemError.hidden = true;
    dom.ocrLoading.hidden = true;
    dom.ocrMergedNotice.hidden = true;
    dom.ocrText.value = '';
    if (showDropZone) dom.dropZone.hidden = false;
  }

  function enqueueOcrItem(item, crop) {
    const ocr = state.ocr;
    if (!item || item.epoch !== ocr.epoch) return Promise.resolve();
    const before = captureOcrUndo('替换本张结果');
    const job = {
      id: ++ocr.jobSeq, itemId: item.id, epoch: ocr.epoch, seq: ++item.jobSeq,
      crop: crop ? { ...crop } : null, before,
      beforeStatus: item.status, beforeText: item.draft !== undefined ? item.draft : item.text,
    };
    job.promise = new Promise((resolve) => { job.resolve = resolve; });
    item.crop = job.crop ? { ...job.crop } : null;
    item.status = 'queued';
    item.error = '';
    if (ocr.activeId === item.id) {
      ocr.merged = null;
      ocr.crop = item.crop ? { ...item.crop } : null;
    }
    ocr.jobs.push(job);
    ocr.busy = true;
    refreshOcrUI();
    pumpOcrQueue();
    return job.promise;
  }

  async function pumpOcrQueue() {
    const ocr = state.ocr;
    if (ocr.processing) return;
    ocr.processing = true;
    const pumpEpoch = ocr.epoch;
    try {
      while (pumpEpoch === ocr.epoch && ocr.jobs.length) {
        const job = ocr.jobs.shift();
        ocr.currentJob = job;
        const item = ocr.batch.find((entry) => entry.id === job.itemId);
        if (!item || item.epoch !== pumpEpoch || job.seq !== item.jobSeq) {
          job.resolve();
          ocr.currentJob = null;
          continue;
        }
        item.status = 'recognizing';
        item.error = '';
        refreshOcrUI();
        try {
          const regionLabel = job.crop
            ? `裁剪 ${job.crop.width} × ${job.crop.height} px`
            : `整图 ${item.width} × ${item.height} px`;
          let dataUrl = item.dataUrl;
          if (job.crop) {
            const source = ocrSourceElements.get(item.id);
            if (!source) throw new Error('裁剪原图已失效，请重新导入这张图片');
            dataUrl = imageCropToDataUrl(source, job.crop);
          }
          const data = await invokeOcr(dataUrl, {
            crop: job.crop ? { ...job.crop } : null, source: 'renderer-crop', regionLabel,
            itemId: item.id, name: item.name, index: ocr.batch.indexOf(item) + 1,
          });
          if (pumpEpoch !== ocr.epoch || job.seq !== item.jobSeq) continue;
          const text = data && data.code && String(data.code).trim() ? String(data.code) : reconstructOcr(data || {});
          const message = job.crop ? '这个选区没有识别到文字，请调整选区或取消裁剪试试' : '没有识别到文字，请换一张更清晰的截图';
          if (!String(text || '').trim()) throw new Error(message);
          if (job.beforeStatus === 'done' && String(job.beforeText || '').trim() && job.beforeText !== text) {
            pushOcrUndo(job.before);
          }
          item.text = text;
          item.draft = text;
          item.status = 'done';
          item.error = '';
          item.engine = data && data.engine;
          item.regionLabel = regionLabel;
          item.manual = false;
          item.badge = `识别完成 · ${linesCount(text)} 行 · ${data && data.engine === 'tesseract' ? 'Tesseract' : '系统 OCR'} · ${regionLabel}${job.crop ? ' · 仅选区' : ''}`;
        } catch (err) {
          if (pumpEpoch === ocr.epoch && job.seq === item.jobSeq) {
            if (job.beforeStatus === 'done' && String(job.beforeText || '').trim()) pushOcrUndo(job.before);
            item.status = 'error';
            item.error = cleanErr(err);
            item.badge = '识别失败';
            item.draft = '';
            if (ocr.activeId === item.id) toast(`第 ${ocr.batch.indexOf(item) + 1} 张：${item.error}`, 'err', 4200);
          }
        } finally {
          if (job.epoch === pumpEpoch && ocr.currentJob === job) ocr.currentJob = null;
          job.resolve();
          if (pumpEpoch === ocr.epoch) refreshOcrUI();
        }
      }
    } finally {
      if (pumpEpoch === ocr.epoch) {
        ocr.processing = false;
        ocr.busy = ocr.jobs.length > 0;
        refreshOcrUI();
      }
    }
  }

  function recognizeOcrRegion(crop) {
    const item = getActiveOcrItem();
    return item ? enqueueOcrItem(item, crop) : Promise.resolve();
  }

  function onOcrPointerDown(e) {
    if (e.button !== 0 || !state.ocr.image || state.ocr.busy || !state.ocr.image.width) return;
    const point = ocrPointFromPointer(e);
    if (!point) return;
    const item = getActiveOcrItem();
    // Remember the previous crop for the undo snapshot; the live overlay can move independently.
    ocrDrag = { pointerId: e.pointerId, start: point, previousCrop: item && item.crop ? { ...item.crop } : null };
    state.ocr.crop = null;
    if (item) item.crop = null;
    renderOcrCropOverlay();
    e.preventDefault();
  }

  function onOcrPointerMove(e) {
    if (!ocrDrag || e.pointerId !== ocrDrag.pointerId || !state.ocr.image) return;
    const point = ocrPointFromPointer(e);
    if (!point) return;
    state.ocr.crop = normalizeOcrCrop(ocrDrag.start, point, state.ocr.image);
    renderOcrCropOverlay();
    e.preventDefault();
  }

  function finishOcrPointerDrag(e, cancelled) {
    if (!ocrDrag || (e && e.pointerId !== undefined && e.pointerId !== ocrDrag.pointerId)) return;
    const drag = ocrDrag;
    ocrDrag = null;
    const item = getActiveOcrItem();
    if (cancelled || !state.ocr.image || !item) {
      const previous = drag.previousCrop ? { ...drag.previousCrop } : null;
      state.ocr.crop = previous;
      if (item) item.crop = previous ? { ...previous } : null;
      renderOcrCropOverlay();
      return;
    }
    const point = e ? ocrPointFromPointer(e) : drag.start;
    const crop = normalizeOcrCrop(drag.start, point || drag.start, state.ocr.image);
    state.ocr.crop = crop;
    // Keep the prior crop until enqueue captures its undo snapshot; enqueue then installs the new crop.
    item.crop = drag.previousCrop ? { ...drag.previousCrop } : null;
    renderOcrCropOverlay();
    if (crop.width < 2 || crop.height < 2) {
      state.ocr.crop = drag.previousCrop ? { ...drag.previousCrop } : null;
      item.crop = drag.previousCrop ? { ...drag.previousCrop } : null;
      renderOcrCropOverlay();
      toast('选区太小，请拖大一些再识别', 'warn', 2400);
      return;
    }
    enqueueOcrItem(item, crop);
  }

  async function handleImageFiles(files) {
    const accepted = Array.from(files || []).filter((file) => file && /^image\//.test(file.type) && file.size <= 12 * 1024 * 1024);
    if (!accepted.length) {
      if (files && files.length) toast('请选择不超过 12MB 的图片文件', 'warn');
      return;
    }
    const ocr = state.ocr;
    const epoch = ocr.epoch;
    switchSourceTab('image');
    dom.dropZone.hidden = true;
    const added = [];
    for (const file of accepted) {
      let dataUrl = '';
      let dimensions = null;
      let readError = '';
      try {
        dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error('读取图片失败'));
          reader.readAsDataURL(file);
        });
        dimensions = await loadOcrPreviewImage(dataUrl);
      } catch (err) {
        readError = cleanErr(err);
      }
      if (epoch !== ocr.epoch) return;
      const safeName = String(file.name || `screenshot-${ocr.seq + 1}.png`).replace(/[\r\n]+/g, ' ').slice(0, 120);
      const item = {
        id: `ocr-${++ocr.seq}`, epoch, name: safeName, type: file.type || 'image/png', size: file.size || 0,
        dataUrl: readError ? '' : dataUrl, width: dimensions ? dimensions.width : 0, height: dimensions ? dimensions.height : 0,
        crop: null, zoom: null, status: 'queued', text: '', draft: '', error: readError, badge: '等待识别',
        engine: '', regionLabel: '', manual: false, jobSeq: 0,
      };
      if (dimensions) ocrSourceElements.set(item.id, dimensions.element);
      if (readError) { item.status = 'error'; item.error = readError; item.badge = '图片读取失败'; }
      ocr.batch.push(item);
      added.push(item);
      ocr.undoStack = [];
      ocr.merged = null;
      if (ocr.activeId === null) ocr.activeId = item.id;
      if (readError) toast(`${safeName}：${readError}`, 'err', 4200);
      refreshOcrUI();
    }
    if (!added.length) return;
    const jobs = added.filter((item) => item.status !== 'error').map((item) => enqueueOcrItem(item, null));
    await Promise.all(jobs);
  }

  async function handleImageFile(file) {
    await handleImageFiles([file]);
  }

  function mergeOcrResults() {
    const ocr = state.ocr;
    if (ocr.busy) return;
    // A completed item may have been hand-corrected in the preview; merge the visible draft.
    const itemText = (item) => String(item.draft || item.text || '');
    const done = ocr.batch.filter((item) => item.status === 'done' && itemText(item).trim());
    if (done.length < 2) {
      toast('至少需要 2 张成功识别的图片才能合并', 'warn');
      return;
    }
    pushOcrUndo(captureOcrUndo('合并结果'));
    const skipped = ocr.batch.filter((item) => item.status !== 'done' || !itemText(item).trim());
    const parts = [];
    done.forEach((item, i) => {
      const ordinal = ocr.batch.indexOf(item) + 1;
      parts.push(`# ===== 图片 ${ordinal}/${ocr.batch.length} · ${item.name} =====`);
      parts.push(itemText(item).trim());
      if (i < done.length - 1) parts.push('');
    });
    ocr.merged = {
      text: parts.join('\n'), count: done.length, ids: done.map((item) => item.id),
      skipped: skipped.map((item) => item.name),
    };
    refreshOcrUI();
    toast(`已合并 ${done.length} 张成功结果；分隔行标明添加顺序，失败或未完成的图片没有混入`, 'ok', 3600);
  }

  function replaceActiveOcrResult() {
    const ocr = state.ocr;
    const item = getActiveOcrItem();
    if (!item || ocr.busy) return;
    const text = dom.ocrText.value;
    if (!text.trim()) { toast('当前文本为空，无法替换', 'warn'); return; }
    const fromMerged = Boolean(ocr.merged);
    pushOcrUndo(captureOcrUndo(fromMerged ? '合并结果替换本张' : '替换本张结果'));
    item.text = text;
    item.draft = text;
    item.status = 'done';
    item.error = '';
    item.manual = true;
    item.badge = `已替换本张结果 · ${linesCount(text)} 行${fromMerged ? ' · 来自合并预览' : ' · 手动修订'}`;
    ocr.merged = null;
    refreshOcrUI();
    toast(`已替换第 ${ocr.batch.indexOf(item) + 1} 张的结果；可点「撤销上次操作」恢复`, 'ok', 3200);
  }

  function undoOcrAction() {
    const ocr = state.ocr;
    const snapshot = ocr.undoStack.pop();
    if (!snapshot || ocr.busy) return;
    ocr.activeId = snapshot.activeId;
    ocr.merged = snapshot.merged ? { ...snapshot.merged, skipped: [...(snapshot.merged.skipped || [])] } : null;
    for (const saved of snapshot.items) {
      const item = ocr.batch.find((entry) => entry.id === saved.id);
      if (!item) continue;
      Object.assign(item, {
        text: saved.text, draft: saved.draft, status: saved.status, error: saved.error, badge: saved.badge,
        engine: saved.engine, regionLabel: saved.regionLabel, manual: saved.manual,
        crop: saved.crop ? { ...saved.crop } : null, zoom: saved.zoom,
      });
    }
    refreshOcrUI();
    toast(`已撤销：${snapshot.label}，原有文本和预览已恢复`, 'ok', 3000);
  }

  function linesCount(text) {
    return String(text || '').split('\n').filter((l) => l.trim()).length;
  }

  function dataUrlToFile(dataUrl, name) {
    const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(String(dataUrl || ''));
    if (!match) throw new Error('图片数据格式不正确');
    const mime = match[1] || 'image/png';
    if (!match[2]) throw new Error('暂不支持非 base64 的图片数据');
    const binary = atob(match[3]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const ext = (mime.split('/')[1] || 'png').replace('jpeg', 'jpg');
    return new File([bytes], name || `clipboard.${ext}`, { type: mime });
  }

  async function pasteImageFromClipboard() {
    try {
      const res = await window.api.readClipboardImage();
      if (!res || !res.dataUrl) {
        toast('剪贴板里没有图片。请先截图（Win+Shift+S）或复制一张图片，再按 Ctrl+V', 'warn', 4500);
        return;
      }
      switchSourceTab('image');
      await handleImageFile(dataUrlToFile(res.dataUrl));
    } catch (err) {
      toast('读取剪贴板图片失败：' + cleanErr(err), 'err');
    }
  }

  function useOcrText() {
    const text = dom.ocrText.value.trim();
    if (!text) {
      toast('识别结果为空', 'warn');
      return;
    }
    state.code = normalizeCode(text);
    state.lang = 'auto';
    dom.langSelect.value = 'auto';
    state.analysis = null;
    state.explain.content = '';
    state.trace.data = null;
    state.activeLine = 0;
    state.pendingExplainLine = 0;
    showEditor(true);
    updateLangPill();
    renderOverview();
    renderExplain();
    renderDebug();
    saveDoc();
    notifyDocumentChanged();
    toast('已放入源码编辑区，确认后点「解析并讲解」', 'ok');
  }

  async function fixOcrText() {
    if (!state.config.hasKey) {
      toast('AI 修复需要先配置 API Key', 'warn');
      return;
    }
    const text = dom.ocrText.value;
    if (!text.trim()) return;
    const btn = dom.btnOcrFix;
    btn.disabled = true;
    btn.textContent = '修复中…';
    try {
      const fixed = await AI.fixOcr(text);
      const value = fixed.trim();
      dom.ocrText.value = value;
      if (state.ocr.merged) state.ocr.merged.text = value;
      else {
        const item = getActiveOcrItem();
        if (item && item.status === 'done') {
          item.draft = value;
          item.badge = `AI 修复建议 · ${linesCount(value)} 行 · 尚未替换本张结果`;
        }
      }
      state.ocr.text = value;
      refreshOcrUI();
      toast('AI 已给出修复建议，已填入编辑框；点「替换本张结果」确认并保留撤销点', 'ok', 3600);
    } catch (err) {
      toast('AI 修复失败：' + cleanErr(err), 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = 'AI 修复识别错误';
    }
  }

  // -------------------------------------------------------------------------
  // 设置
  // -------------------------------------------------------------------------
  function renderUsage() {
    if (!dom.usageSummary) return;
    const usage = state.sessionUsage;
    const known = usage.requests;
    const input = known.reduce((sum, r) => sum + r.inputTokens, 0);
    const output = known.reduce((sum, r) => sum + r.outputTokens, 0);
    if (!known.length && !usage.unknown) {
      dom.usageSummary.textContent = '本会话尚无已完成的 AI 请求';
      dom.usageDetail.textContent = '服务返回多少就记多少，不估算、不把缺失的用量当零。';
      return;
    }
    if (!known.length) {
      dom.usageSummary.textContent = `用量未知 ${usage.unknown} 次（服务未返回 token 用量）`;
      dom.usageDetail.textContent = '不会把缺失的用量当作 0，也无法给出参考费用。';
      return;
    }
    dom.usageSummary.textContent = `输入 ${input} tokens · 输出 ${output} tokens · 已核对 ${known.length} 次${usage.unknown ? ` · 用量未知 ${usage.unknown} 次` : ''}`;
    const prices = state.config.pricing || {};
    const ip = prices.inputPerMillion;
    const op = prices.outputPerMillion;
    if (ip == null || op == null) {
      dom.usageDetail.textContent = '尚未设置输入与输出单价，费用未知。填写两项单价并保存后只做参考换算。';
    } else if (usage.unknown) {
      dom.usageDetail.textContent = '部分请求未返回用量，无法给出完整参考费用。可在下方清零本会话后重新核对。';
    } else {
      const cost = (input * ip + output * op) / 1000000;
      dom.usageDetail.textContent = `按已保存单价估算：¥${cost.toFixed(6)}（输入 ¥${ip}/百万，输出 ¥${op}/百万）。仅作参考，实际以服务账单为准。`;
    }
  }

  function recordAiUsage(event) {
    const usage = state.sessionUsage;
    if (!event || !event.known) usage.unknown += 1;
    else usage.requests.push({ inputTokens: event.inputTokens, outputTokens: event.outputTokens, totalTokens: event.totalTokens });
    renderUsage();
  }

  function resetUsage() {
    state.sessionUsage = { requests: [], unknown: 0 };
    renderUsage();
  }

  async function loadConfig() {
    try {
      state.config = await window.api.getConfig();
    } catch {
      state.config = { hasKey: false, apiBase: 'https://api.deepseek.com/v1', model: 'deepseek-chat' };
    }
    // Main-process config is the durable source of truth for explanation preferences.
    if (state.config && state.config.explainPrefs) state.explainPrefs = AI.normalizeExplainPrefs(state.config.explainPrefs);
    setAiStatus(state.config.hasKey ? 'online' : 'offline');
    renderExplainMeta();
  }

  function renderPresetOptions(preferredId) {
    const presets = Array.isArray(state.config.presets) ? state.config.presets : [];
    dom.presetSelect.innerHTML = presets.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} · ${esc(p.model)}${p.hasKey ? ' · 已存密钥' : ''}</option>`).join('');
    const wanted = preferredId || state.config.activePresetId || (presets[0] && presets[0].id) || '';
    if (presets.some((p) => p.id === wanted)) dom.presetSelect.value = wanted;
    const active = presets.find((p) => p.id === state.config.activePresetId);
    dom.presetState.textContent = active ? `当前生效：${active.name} · ${active.apiBase}` : '可保存多套接口地址、模型与密钥，切换只影响后续请求。';
  }

  let latestDiagnostics = null;
  function renderDiagnostics(snapshot) {
    if (!snapshot || !snapshot.app) return;
    const py = snapshot.runtime && snapshot.runtime.python || {};
    const js = snapshot.runtime && snapshot.runtime.javascript || {};
    const platform = ({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[snapshot.app.platform] || snapshot.app.platform || '未知');
    dom.diagSummary.textContent = `CodeLens v${snapshot.app.version} · Electron ${snapshot.app.electron} · ${platform} ${snapshot.app.arch || ''}`.trim();
    const errors = (snapshot.logs && Array.isArray(snapshot.logs.recent) ? snapshot.logs.recent : []).filter((e) => e.level === 'error').length;
    const pythonState = py.available ? `Python ${py.version || ''} 可用` : 'Python 未检测到';
    const jsState = js.available ? `JavaScript ${js.version || ''} 可用` : 'JavaScript 不可用';
    dom.diagDetail.textContent = `运行支持：${pythonState} · ${jsState} · ${snapshot.ai && snapshot.ai.configured ? 'AI 已配置' : '本地模式（未配置 AI）'} · 凭据加密${snapshot.runtime && snapshot.runtime.safeStorage && snapshot.runtime.safeStorage.available ? '可用' : '不可用'} · 近期错误 ${errors} 条 · 单个日志上限 ${Math.round((snapshot.logs && snapshot.logs.maxFileBytes || 0) / 1024)} KB，保留 1 份轮转。`;
  }
  async function refreshDiagnostics() {
    try {
      latestDiagnostics = await window.api.diagnosticsSnapshot();
      renderDiagnostics(latestDiagnostics);
      return latestDiagnostics;
    } catch {
      dom.diagSummary.textContent = '暂时无法读取运行环境状态。';
      dom.diagDetail.textContent = '';
      return null;
    }
  }
  async function openLogDirectory() {
    dom.btnDiagOpenLogs.disabled = true;
    try {
      const result = await window.api.openLogDir();
      dom.diagStatus.className = result && result.ok ? 'field-hint diag-status' : 'field-hint diag-status error';
      dom.diagStatus.textContent = result && result.ok ? `已打开本地日志目录：${result.path || ''}` : ((result && result.error) || '无法打开日志目录。');
    } catch {
      dom.diagStatus.className = 'field-hint diag-status error';
      dom.diagStatus.textContent = '无法打开日志目录，请检查系统权限。';
    } finally { dom.btnDiagOpenLogs.disabled = false; }
  }
  async function exportDiagnostics(options) {
    dom.btnDiagExport.disabled = true;
    dom.diagStatus.className = 'field-hint diag-status';
    dom.diagStatus.textContent = '正在整理脱敏诊断包…';
    try {
      const result = await window.api.diagnosticsExport(options || {});
      if (result && result.ok) {
        dom.diagStatus.textContent = `诊断包已导出（${result.bytes || 0} 字节，${result.errors || 0} 条错误记录）。密钥、授权头与敏感输入已脱敏。`;
        await refreshDiagnostics();
      } else if (result && result.canceled) {
        dom.diagStatus.textContent = '已取消导出，没有写入文件。';
      } else {
        dom.diagStatus.className = 'field-hint diag-status error';
        dom.diagStatus.textContent = (result && result.error) || '导出失败，请检查目标位置是否可写。';
      }
      return result;
    } catch {
      dom.diagStatus.className = 'field-hint diag-status error';
      dom.diagStatus.textContent = '导出失败，应用仍可继续使用。';
      return { ok: false, error: '导出失败' };
    } finally { dom.btnDiagExport.disabled = false; }
  }

  let updateView = { status: 'idle', version: '', notes: '', assetUrl: '', error: '', manualRestart: false };
  function updateVersionLabel() {
    return (latestDiagnostics && latestDiagnostics.app && latestDiagnostics.app.version) || state.config.version || '当前版本';
  }
  function hasUnsavedWork() {
    return !!(state.analysisStale || ((state.code || '').trim() && !state.analysis));
  }
  function renderUpdateState(next) {
    updateView = { ...updateView, ...(next || {}) };
    const u = updateView;
    const current = updateVersionLabel();
    const busy = ['checking', 'downloading'].includes(u.status);
    dom.btnUpdateCheck.disabled = busy;
    dom.btnUpdateDownload.hidden = !(u.status === 'available' || (u.status === 'error' && u.assetUrl));
    dom.btnUpdateDownload.disabled = busy;
    dom.btnUpdateDownload.textContent = u.status === 'error' && u.assetUrl ? '重试下载' : '下载更新';
    dom.btnUpdateInstall.hidden = u.status !== 'ready';
    dom.btnUpdateInstall.disabled = busy;
    if (u.status !== 'ready') dom.updateConfirm.hidden = true;
    dom.updateNotes.textContent = ['available', 'downloading', 'ready', 'installing'].includes(u.status) ? (u.notes || '') : '';
    dom.updateStatus.className = 'field-hint diag-status' + (u.status === 'error' ? ' error' : '');
    let summary = `当前版本 ${current} · 尚未检查更新。`;
    let status = '';
    if (u.status === 'checking') { summary = '正在检查更新…'; status = '正在联系受信任的发布源，不会影响当前编辑。'; }
    else if (u.status === 'uptodate') { summary = `当前已是最新版本 v${u.version || current}。`; status = '没有可用更新；未下载或执行任何内容。'; }
    else if (u.status === 'available') { summary = `发现新版本 v${u.version}（当前 ${current}）。`; status = '更新尚未下载；点击「下载更新」只保存并校验安装包，不会执行。'; }
    else if (u.status === 'downloading') { summary = `正在下载并校验 v${u.version}…`; status = '下载在后台进行，编辑器仍可继续使用；校验通过前不会进入可安装状态。'; }
    else if (u.status === 'ready') { summary = `v${u.version} 已下载并通过 SHA-256 校验，尚未安装。`; status = '需要你点击「确认安装更新…」并在下一步再次确认；在你确认前，应用不会关闭或安装任何内容。'; }
    else if (u.status === 'installing') { summary = `v${u.version} 已交由安装程序处理。`; status = '安装程序将关闭当前窗口、静默安装并重新启动新版本。请先确保编辑内容已保存或导出；本地偏好、历史与片段不会被卸载删除。'; }
    else if (u.status === 'error') { summary = '更新未完成，当前版本仍可正常使用。'; status = u.error || '更新失败，请稍后重试。'; }
    dom.updateSummary.textContent = summary;
    dom.updateStatus.textContent = status;
  }
  async function syncUpdateView() {
    try { renderUpdateState(await window.api.updateState()); } catch { renderUpdateState({ status: 'error', error: '暂时无法读取更新状态，当前编辑未受影响。' }); }
  }
  async function checkForUpdates() {
    renderUpdateState({ status: 'checking', version: '', notes: '', assetUrl: '', error: '' });
    try {
      const next = await window.api.updateCheck();
      renderUpdateState(next);
    } catch { renderUpdateState({ status: 'error', version: '', assetUrl: '', error: '检查更新失败，当前版本仍可使用。' }); }
  }
  async function downloadUpdate() {
    renderUpdateState({ status: 'downloading', error: '' });
    try {
      const next = await window.api.updateDownload();
      updateView = { ...updateView, ...next };
      renderUpdateState(next);
    } catch { renderUpdateState({ status: 'error', version: updateView.version, assetUrl: updateView.assetUrl, error: '下载更新失败，当前版本仍可使用。' }); }
  }
  function askToInstallUpdate() {
    if (updateView.status !== 'ready') return;
    dom.updateConfirm.hidden = false;
    dom.updateStatus.className = 'field-hint diag-status';
    dom.updateStatus.textContent = '请再次确认：点击后将立即关闭当前窗口、安装已校验的更新并重新启动新版本。';
  }
  async function confirmInstallUpdate() {
    dom.btnUpdateConfirm.disabled = true;
    try {
      const result = await window.api.updateInstall({ confirmed: true, hasUnsaved: hasUnsavedWork() });
      dom.updateConfirm.hidden = true;
      if (result && result.state) renderUpdateState(result.state);
      if (!result || !result.ok) {
        dom.updateStatus.className = 'field-hint diag-status error';
        dom.updateStatus.textContent = (result && result.error) || '无法安装更新，当前编辑未受影响。';
      } else if (result.simulated) {
        dom.updateStatus.textContent = '模拟安装已确认；测试模式不会自动重启，真实安装会由安装程序关闭旧窗口并重启新版本。';
      } else {
        dom.updateStatus.textContent = '已确认并启动安装程序；它将关闭当前窗口、安装并重新启动新版本。';
      }
      return result;
    } catch {
      dom.diagStatus.textContent = '';
      dom.updateStatus.className = 'field-hint diag-status error';
      dom.updateStatus.textContent = '无法安装更新，当前编辑未受影响。';
      return { ok: false };
    } finally { dom.btnUpdateConfirm.disabled = false; }
  }

  const SETTINGS_SECTIONS = ['presetBox', 'explainPrefs', 'displayPrefs', 'usageBox', 'diagnosticBox', 'updateBox', 'shortcutsBox'];

  function setActiveSettingsNav(sectionId) {
    if (!dom.settingsNav) return;
    $$('.settings-nav-item', dom.settingsNav).forEach((btn) => {
      const active = btn.dataset.section === sectionId;
      btn.classList.toggle('active', active);
      if (active) btn.setAttribute('aria-current', 'true');
      else btn.removeAttribute('aria-current');
    });
  }

  function syncSettingsNavActive() {
    const modal = dom.settingsModal && dom.settingsModal.querySelector('.modal');
    if (!modal || dom.settingsModal.hidden) return;
    if (modal.scrollHeight > modal.clientHeight + 20 && modal.scrollTop + modal.clientHeight >= modal.scrollHeight - 8) {
      setActiveSettingsNav(SETTINGS_SECTIONS[SETTINGS_SECTIONS.length - 1]);
      return;
    }
    const head = modal.querySelector('.modal-head');
    const headHeight = head ? head.getBoundingClientRect().height : 0;
    const threshold = modal.getBoundingClientRect().top + headHeight + 28;
    let activeId = SETTINGS_SECTIONS[0];
    for (const id of SETTINGS_SECTIONS) {
      const el = document.getElementById(id);
      if (!el) continue;
      if (el.getBoundingClientRect().top <= threshold) activeId = id;
    }
    setActiveSettingsNav(activeId);
  }

  function scrollSettingsToSection(sectionId) {
    const modal = dom.settingsModal && dom.settingsModal.querySelector('.modal');
    const target = sectionId ? document.getElementById(sectionId) : null;
    if (!modal || !target) return;
    const head = modal.querySelector('.modal-head');
    const headHeight = head ? head.getBoundingClientRect().height : 0;
    const nextTop = Math.max(0, modal.scrollTop + (target.getBoundingClientRect().top - modal.getBoundingClientRect().top) - headHeight - 16);
    const reduced = document.documentElement.getAttribute('data-motion') === 'reduced'
      || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (typeof modal.scrollTo === 'function') {
      modal.scrollTo({ top: nextTop, behavior: reduced ? 'auto' : 'smooth' });
    } else {
      modal.scrollTop = nextTop;
    }
    setActiveSettingsNav(sectionId);
  }

  async function openSettings() {
    const wasHidden = dom.settingsModal.hidden;
    if (wasHidden) settingsReturnFocus = document.activeElement;
    renderPresetOptions();
    dom.presetName.value = '';
    dom.presetHint.textContent = '切换会立即启用所选预设；失败不会改动当前可用配置。';
    dom.presetHint.className = 'field-hint';
    dom.modelListSelect.hidden = true;
    dom.modelListSelect.innerHTML = '';
    dom.modelListStatus.textContent = '失败、空列表或超时不会改变当前已保存配置。';
    dom.modelListStatus.className = 'field-hint';
    dom.setBase.value = state.config.apiBase || 'https://api.deepseek.com/v1';
    dom.setModel.value = state.config.model || 'deepseek-chat';
    dom.setKey.value = '';
    dom.setKey.placeholder = state.config.hasKey ? '已保存密钥，留空保持不变' : 'sk-...';
    dom.keyState.textContent = state.config.hasKey ? '已配置' : '未配置';
    dom.keyState.style.display = state.config.hasKey ? '' : 'none';
    dom.keyHint.textContent = state.config.hasKey
      ? `当前密钥：${state.config.keyHint || '已保存'}（仅保存在本机配置目录）`
      : '密钥只保存在本机配置目录，不会上传到除模型服务商之外的任何地方。';
    dom.testResult.textContent = '';
    dom.testResult.className = 'test-result';
    const prefs = AI.normalizeExplainPrefs(state.explainPrefs);
    dom.prefExamples.checked = prefs.examples;
    dom.prefPlain.checked = prefs.plain;
    dom.prefUsage.checked = prefs.usage;
    dom.prefKeypoints.checked = prefs.keypoints;
    dom.prefBrief.checked = prefs.brief;
    dom.prefCustom.value = prefs.custom;
    applyDisplayPrefs(displayPrefs, false);
    const pricing = state.config.pricing || {};
    dom.priceInput.value = pricing.inputPerMillion == null ? '' : String(pricing.inputPerMillion);
    dom.priceOutput.value = pricing.outputPerMillion == null ? '' : String(pricing.outputPerMillion);
    renderUsage();
    dom.diagStatus.textContent = '';
    dom.diagStatus.className = 'field-hint diag-status';
    void refreshDiagnostics();
    dom.updateConfirm.hidden = true;
    void syncUpdateView();
    dom.explainPrefsHint.textContent = state.config.hasKey
      ? '保存设置时一并保存；下一次 AI 讲解会带上所选偏好。'
      : '当前是本地无 Key 模式：偏好会保存，但不会调用 AI，也不会声称已应用 AI 偏好。';
    try {
      const info = await window.api.appInfo();
      dom.aboutVersion.textContent = `码镜 CodeLens v${info.version} · Electron ${info.electron}`;
    } catch { /* ignore */ }
    dom.settingsModal.hidden = false;
    const modal = dom.settingsModal.querySelector('.modal');
    if (wasHidden && modal) modal.scrollTop = 0;
    syncSettingsNavActive();
    dom.setBase.focus();
  }

  async function activateSelectedPreset() {
    const id = dom.presetSelect.value;
    if (!id || id === state.config.activePresetId) {
      dom.presetHint.textContent = '下拉框里选中的已经是当前生效预设；可在上方表单修改后保存设置。';
      return;
    }
    dom.btnPresetActivate.disabled = true;
    try {
      const res = await window.api.activatePreset(id);
      if (!res || !res.ok) {
        dom.presetHint.textContent = (res && res.error) || '切换预设失败，当前配置未改变。';
        dom.presetHint.className = 'field-hint false';
        toast((res && res.error) || '切换预设失败', 'err');
        return;
      }
      state.config = res.config;
      state.explain.cache.clear();
      setAiStatus(state.config.hasKey ? 'online' : 'offline');
      if (state.analysis) renderOverview();
      const chosen = (state.config.presets || []).find((p) => p.id === res.config.activePresetId);
      await openSettings();
      renderExplainMeta();
      dom.presetHint.textContent = `已切换到「${chosen ? chosen.name : '所选预设'}」；下一次 AI 请求使用 ${state.config.model}。`;
      dom.presetHint.className = 'field-hint true';
      toast('预设已切换', 'ok');
    } catch (err) {
      dom.presetHint.textContent = cleanErr(err);
      dom.presetHint.className = 'field-hint false';
    } finally {
      dom.btnPresetActivate.disabled = false;
    }
  }

  async function saveNewPreset() {
    const name = dom.presetName.value.trim();
    if (!name) {
      dom.presetHint.textContent = '请先填写新预设名称（最多 40 字）。';
      dom.presetHint.className = 'field-hint false';
      dom.presetName.focus();
      return;
    }
    dom.btnPresetSave.disabled = true;
    try {
      const res = await window.api.savePreset({
        name,
        apiBase: dom.setBase.value.trim(),
        model: dom.setModel.value.trim(),
        apiKey: dom.setKey.value.trim(),
        makeActive: true,
      });
      if (!res || !res.ok) {
        dom.presetHint.textContent = (res && res.error) || '保存预设失败，当前配置未改变。';
        dom.presetHint.className = 'field-hint false';
        toast((res && res.error) || '保存预设失败', 'err');
        return;
      }
      state.config = res.config;
      state.explain.cache.clear();
      setAiStatus(state.config.hasKey ? 'online' : 'offline');
      if (state.analysis) renderOverview();
      await openSettings();
      renderExplainMeta();
      dom.presetHint.textContent = `已保存并切换到新预设「${name}」。`;
      dom.presetHint.className = 'field-hint true';
      toast('新预设已保存', 'ok');
    } catch (err) {
      dom.presetHint.textContent = cleanErr(err);
      dom.presetHint.className = 'field-hint false';
    } finally {
      dom.btnPresetSave.disabled = false;
    }
  }

  async function fetchModelList() {
    dom.btnFetchModels.disabled = true;
    dom.modelListStatus.textContent = '正在向当前表单的接口地址拉取模型列表…';
    dom.modelListStatus.className = 'field-hint';
    try {
      const res = await window.api.listModels({
        apiBase: dom.setBase.value.trim(),
        apiKey: dom.setKey.value.trim() || undefined,
      });
      if (!res || !res.ok) {
        dom.modelListSelect.hidden = true;
        dom.modelListSelect.innerHTML = '';
        dom.modelListStatus.textContent = (res && res.error) || '拉取模型列表失败，当前已保存配置未改变。';
        dom.modelListStatus.className = 'field-hint false';
        return;
      }
      const models = Array.isArray(res.models) ? res.models : [];
      dom.modelListSelect.innerHTML = `<option value="">选择模型（共 ${models.length} 个）…</option>` + models.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
      dom.modelListSelect.hidden = false;
      const current = dom.setModel.value.trim();
      if (models.includes(current)) dom.modelListSelect.value = current;
      dom.modelListStatus.textContent = `已获取 ${models.length} 个模型；选择后只更新模型输入框，保存设置后才生效。`;
      dom.modelListStatus.className = 'field-hint true';
    } catch (err) {
      dom.modelListSelect.hidden = true;
      dom.modelListStatus.textContent = cleanErr(err);
      dom.modelListStatus.className = 'field-hint false';
    } finally {
      dom.btnFetchModels.disabled = false;
    }
  }

  function closeSettings() {
    if (dom.settingsModal.hidden) return;
    dom.settingsModal.hidden = true;
    const target = settingsReturnFocus && document.contains(settingsReturnFocus) ? settingsReturnFocus : dom.btnSettings;
    settingsReturnFocus = null;
    if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
  }

  async function saveSettings() {
    const price = (input, label) => {
      const raw = input.value.trim();
      if (!raw) return null;
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > 1000000) {
        toast(`${label}单价无效：请输入 0 到 1000000 之间的数字，或留空表示未设置。`, 'err');
        input.focus();
        return undefined;
      }
      return n;
    };
    const inputPrice = price(dom.priceInput, '输入');
    if (inputPrice === undefined) return;
    const outputPrice = price(dom.priceOutput, '输出');
    if (outputPrice === undefined) return;
    const nextPrefs = AI.normalizeExplainPrefs({
      examples: dom.prefExamples.checked,
      plain: dom.prefPlain.checked,
      usage: dom.prefUsage.checked,
      keypoints: dom.prefKeypoints.checked,
      brief: dom.prefBrief.checked,
      custom: dom.prefCustom.value,
    });
    const payload = {
      apiBase: dom.setBase.value.trim() || 'https://api.deepseek.com/v1',
      model: dom.setModel.value.trim() || 'deepseek-chat',
      explainPrefs: nextPrefs,
      pricing: { inputPerMillion: inputPrice, outputPerMillion: outputPrice },
    };
    if (dom.setKey.value.trim()) payload.apiKey = dom.setKey.value.trim();
    const res = await window.api.saveConfig(payload);
    if (!res || !res.ok) {
      toast('保存失败，请检查配置文件权限', 'err');
      return;
    }
    state.config = res.config;
    const prefsChanged = JSON.stringify(nextPrefs) !== JSON.stringify(AI.normalizeExplainPrefs(state.explainPrefs));
    state.explainPrefs = nextPrefs;
    try { localStorage.setItem(LS.explainPrefs, JSON.stringify(nextPrefs)); } catch { /* session copy still applies */ }
    if (prefsChanged) state.explain.cache.clear();
    setAiStatus(state.config.hasKey ? 'online' : 'offline');
    renderExplainMeta();
    closeSettings();
    toast(state.config.hasKey ? '设置已保存，AI 已就绪' : '设置已保存', 'ok');
    if (state.analysis) renderOverview();
  }

  async function testConnection() {
    const btn = dom.btnTestKey;
    btn.disabled = true;
    dom.testResult.textContent = '测试中…';
    dom.testResult.className = 'test-result';
    try {
      const res = await window.api.testConnection({
        apiBase: dom.setBase.value.trim(),
        model: dom.setModel.value.trim(),
        apiKey: dom.setKey.value.trim() || undefined,
      });
      if (res.ok) {
        dom.testResult.textContent = `连接正常：${res.reply || 'OK'}`;
        dom.testResult.className = 'test-result ok';
      } else {
        dom.testResult.textContent = res.error || '连接失败';
        dom.testResult.className = 'test-result err';
      }
    } catch (err) {
      dom.testResult.textContent = cleanErr(err);
      dom.testResult.className = 'test-result err';
    } finally {
      btn.disabled = false;
    }
  }

  // -------------------------------------------------------------------------
  // 持久化
  // -------------------------------------------------------------------------
  function saveDoc() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(LS.doc, JSON.stringify({
          code: state.code,
          lang: state.lang,
          savedAt: Date.now(),
        }));
      } catch { /* ignore quota */ }
    }, 450);
  }

  async function restoreDoc() {
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(LS.doc) || 'null');
    } catch { saved = null; }
    if (!saved || typeof saved.code !== 'string') return false;
    state.code = saved.code;
    state.lang = saved.lang || 'auto';
    dom.codeInput.value = saved.code;
    dom.langSelect.value = state.lang;
    updateEditorNow();
    updateLangPill();
    saveDoc();
    await runAnalyze({ silent: true, explain: false, ai: false });
    return true;
  }

  async function loadHistoryRecord(record) {
    if (!record || typeof record.code !== 'string' || !record.code.trim()) {
      return { ok: false, error: '这份历史记录没有可加载的代码' };
    }
    if (!record.explanation || typeof record.explanation.content !== 'string' || !record.explanation.content.trim()) {
      return { ok: false, error: '这份历史记录没有完整讲解' };
    }
    if (state.busy) return { ok: false, error: '当前正在解析代码，请稍后再载入历史记录' };
    state.runId += 1;
    if (state.explain.requestId) AI.abort(state.explain.requestId);
    pauseDebug();
    state.code = record.code;
    state.lang = typeof record.lang === 'string' && record.lang ? record.lang : 'auto';
    dom.codeInput.value = state.code;
    dom.langSelect.value = state.lang;
    state.analysis = A.analyze(state.code, state.lang);
    state.analysisStale = false;
    state.codeHash = hash(state.code);
    const first = state.analysis.modules.find((m) => m.kind !== 'class') || state.analysis.modules[0];
    state.selectedModuleId = first ? first.id : null;
    const target = state.analysis.modules.some((m) => m.id === record.target) ? record.target : 'overall';
    state.explain = {
      target,
      content: record.explanation.content,
      status: 'idle',
      requestId: null,
      ai: !!record.explanation.ai,
      cache: new Map(),
      seq: 0,
    };
    state.trace = { target: 'overall', data: null, index: 0, playing: false, timer: null, speed: state.trace.speed || 1, sourceMode: state.trace.sourceMode || 'auto', status: 'idle', cache: new Map(), hint: '', error: '', reqSeq: 0 };
    state.activeLine = 0;
    state.pendingExplainLine = 0;
    if (record.level && AI.LEVELS && AI.LEVELS[record.level]) {
      state.level = record.level;
      $$('#levelPicker button').forEach((b) => b.classList.toggle('active', b.dataset.level === state.level));
    }
    updateLangPill();
    updateEditorNow();
    showCodeView();
    renderAll();
    setTab('explain');
    saveDoc();
    notifyDocumentChanged();
    return { ok: true };
  }

  // D17 · project files share the real editor without inventing an explanation.
  function getEditorDocument() {
    return { code: state.code, lang: state.lang, activeTab: state.activeTab };
  }

  async function loadProjectFile(file) {
    if (!file || typeof file.code !== 'string') return { ok: false, error: '这个项目文件没有可打开的文本' };
    if (state.busy) return { ok: false, error: '当前正在解析代码，请稍后再切换文件' };
    state.runId += 1;
    if (state.explain.requestId) AI.abort(state.explain.requestId);
    pauseDebug();
    state.code = file.code;
    state.lang = typeof file.lang === 'string' && file.lang ? file.lang : 'auto';
    dom.codeInput.value = state.code;
    dom.langSelect.value = state.lang;
    state.analysis = A.analyze(state.code, state.lang);
    state.analysisStale = false;
    state.codeHash = hash(state.code);
    const first = state.analysis.modules.find((m) => m.kind !== 'class') || state.analysis.modules[0];
    state.selectedModuleId = first ? first.id : null;
    state.explain = { target: 'overall', content: '', status: 'idle', requestId: null, ai: false, cache: new Map(), seq: 0 };
    state.trace = { target: 'overall', data: null, index: 0, playing: false, timer: null, speed: state.trace.speed || 1, sourceMode: state.trace.sourceMode || 'auto', status: 'idle', cache: new Map(), hint: '', error: '', reqSeq: 0 };
    state.activeLine = 0;
    state.pendingExplainLine = 0;
    updateLangPill();
    updateEditorNow();
    showCodeView();
    renderAll();
    saveDoc();
    notifyDocumentChanged();
    return { ok: true };
  }

  // -------------------------------------------------------------------------
  // D15 · save a real editor selection / full text and put a snippet back
  // -------------------------------------------------------------------------
  function captureSnippetSource() {
    const value = dom.codeInput.value;
    const editing = state.srcMode === 'edit' && !dom.editorView.hidden;
    if (!editing) {
      return { scope: 'full', code: value, start: 0, end: value.length, lang: state.lang };
    }
    const rawStart = Number(dom.codeInput.selectionStart);
    const rawEnd = Number(dom.codeInput.selectionEnd);
    const start = Math.max(0, Math.min(value.length, Number.isFinite(rawStart) ? rawStart : 0));
    const end = Math.max(start, Math.min(value.length, Number.isFinite(rawEnd) ? rawEnd : start));
    if (end > start) return { scope: 'selection', code: value.slice(start, end), start, end, lang: state.lang };
    return { scope: 'full', code: value, start: 0, end: value.length, lang: state.lang };
  }

  function setEditorLanguagePreference(lang) {
    const known = Array.from(dom.langSelect.options).some((option) => option.value === lang);
    state.lang = known ? lang : 'auto';
    dom.langSelect.value = state.lang;
    updateLangPill();
    updateEditorNow();
    saveDoc();
  }

  function insertSnippetNative(text) {
    const input = dom.codeInput;
    let sawInput = false;
    const markInput = () => { sawInput = true; };
    input.addEventListener('input', markInput, { once: true });
    let inserted = false;
    try {
      inserted = document.execCommand('insertText', false, text);
    } catch (_) {
      inserted = false;
    }
    input.removeEventListener('input', markInput);
    if (!inserted) {
      // Keep a working fallback for environments that disallow execCommand.
      // Chromium's native editing command is the primary path and preserves undo.
      input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end');
      sawInput = false;
    }
    if (!sawInput) input.dispatchEvent(new Event('input', { bubbles: true }));
    return inserted;
  }

  function applySnippet(snippet, mode) {
    if (!snippet || typeof snippet.code !== 'string' || !snippet.code.trim()) {
      return { ok: false, error: '这个片段没有可插入的内容' };
    }
    if (mode !== 'insert' && mode !== 'replace') return { ok: false, error: '未知的片段使用方式' };
    const text = snippet.code;
    const editingBefore = state.srcMode === 'edit' && !dom.editorView.hidden;
    const previousValue = dom.codeInput.value;
    const rawStart = Number(dom.codeInput.selectionStart);
    const rawEnd = Number(dom.codeInput.selectionEnd);
    const selectionStart = Math.max(0, Math.min(previousValue.length, Number.isFinite(rawStart) ? rawStart : 0));
    const selectionEnd = Math.max(selectionStart, Math.min(previousValue.length, Number.isFinite(rawEnd) ? rawEnd : selectionStart));
    const hasSelection = editingBefore && selectionEnd > selectionStart;
    snippetLanguageUndo = null;
    // Preserve the textarea value and native undo stack when revealing the editor.
    showEditor(false, { preserveTextState: true });
    dom.codeInput.focus();
    const input = dom.codeInput;
    if (mode === 'insert') {
      if (hasSelection) {
        // Plain "insert" is additive: keep the selected text and put the snippet after it.
        // Restore the original selection range afterwards, so saving/inserting does not destroy it.
        input.setSelectionRange(selectionEnd, selectionEnd);
        insertSnippetNative(text);
        input.setSelectionRange(selectionStart, selectionEnd);
        return {
          ok: true,
          mode,
          scope: 'after-selection',
          insertedAt: selectionEnd,
          selectionStart,
          selectionEnd,
          language: state.lang,
          restoredLanguage: false,
        };
      }
      const at = editingBefore ? selectionStart : previousValue.length;
      input.setSelectionRange(at, at);
      insertSnippetNative(text);
      return {
        ok: true,
        mode,
        scope: editingBefore ? 'at-caret' : 'at-end',
        insertedAt: at,
        selectionStart: input.selectionStart,
        selectionEnd: input.selectionEnd,
        language: state.lang,
        restoredLanguage: false,
      };
    }
    const replaceStart = hasSelection ? selectionStart : 0;
    const replaceEnd = hasSelection ? selectionEnd : previousValue.length;
    const scope = hasSelection ? 'selection' : 'document';
    input.setSelectionRange(replaceStart, replaceEnd);
    insertSnippetNative(text);
    let restoredLanguage = false;
    if (scope === 'document') {
      const oldLang = state.lang;
      setEditorLanguagePreference(snippet.lang || 'auto');
      restoredLanguage = true;
      if (state.lang !== oldLang) snippetLanguageUndo = { previousLang: oldLang, appliedLang: state.lang, stage: 'applied' };
    }
    return {
      ok: true,
      mode,
      scope,
      replacedStart: replaceStart,
      replacedEnd: replaceEnd,
      selectionStart: input.selectionStart,
      selectionEnd: input.selectionEnd,
      language: state.lang,
      restoredLanguage,
    };
  }

  // -------------------------------------------------------------------------
  // 标签页
  // -------------------------------------------------------------------------
  function syncTabAccessibility(tab) {
    dom.rightTabs.setAttribute('role', 'tablist');
    dom.rightTabs.setAttribute('aria-label', '功能面板');
    const tabs = $$('.tab', dom.rightTabs).filter((b) => b.dataset.tab && !b.hidden);
    tabs.forEach((b) => {
      const active = b.dataset.tab === tab;
      if (!b.id) b.id = 'rightTab-' + b.dataset.tab;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', active ? 'true' : 'false');
      b.setAttribute('aria-controls', 'tab-' + b.dataset.tab);
      b.tabIndex = active ? 0 : -1;
    });
    $$('.tab-page').forEach((p) => {
      const active = p.id === 'tab-' + tab;
      p.setAttribute('role', 'tabpanel');
      p.setAttribute('aria-hidden', active ? 'false' : 'true');
      const owner = tabs.find((b) => 'tab-' + b.dataset.tab === p.id);
      if (owner) p.setAttribute('aria-labelledby', owner.id);
    });
  }

  function setTab(tab) {
    state.activeTab = tab;
    $$('.tab', dom.rightTabs).forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $$('.tab-page').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + tab));
    syncTabAccessibility(tab);
    if (tab !== 'debug') pauseDebug();
    const body = $('.tab-body');
    if (body) body.scrollTop = 0;
  }

  // -------------------------------------------------------------------------
  // 演示 / 截图辅助
  // -------------------------------------------------------------------------
  function loadSample(index) {
    const i = typeof index === 'number' ? index : state.sampleIndex % SAMPLES.length;
    state.sampleIndex = (i + 1) % SAMPLES.length;
    const s = SAMPLES[i];
    state.code = s.code;
    state.lang = 'auto';
    state.analysis = null;
    state.explain.content = '';
    state.trace.data = null;
    state.selectedModuleId = null;
    state.activeLine = 0;
    state.pendingExplainLine = 0;
    dom.codeInput.value = s.code;
    dom.langSelect.value = 'auto';
    showEditor(false);
    updateEditorNow();
    updateLangPill();
    renderOverview();
    renderExplain();
    renderDebug();
    saveDoc();
    notifyDocumentChanged();
    toast(`已载入示例：${s.name}`, 'info', 2200);
  }

  async function captureAll(dir) {
    // 用于生成 README 截图：由主进程调用
    loadSample(0);
    console.log('captureAll: hasKey=' + state.config.hasKey + ' base=' + state.config.apiBase + ' model=' + state.config.model);
    await runAnalyze({ explain: false, silent: true });
    console.log('captureAll: analyzed ai=' + (state.analysis && state.analysis.ai));
    await generateExplain('overall', { force: true });
    console.log('captureAll: explain len=' + (state.explain.content || '').length + ' ai=' + state.explain.ai);
    setTab('overview');
    return true;
  }

  // -------------------------------------------------------------------------
  // 事件
  // -------------------------------------------------------------------------
  function bindEvents() {
    dom.codeInput.addEventListener('input', () => {
      state.code = dom.codeInput.value;
      notifyDocumentChanged();
      if (state.analysis) state.analysisStale = true;
      scheduleEditorUpdate();
      updateLangPill();
      renderFootMeta();
      syncSourceActions();
      saveDoc();
      clearTimeout(detectTimer);
      detectTimer = setTimeout(() => { if (!state.analysis) renderOverview(); }, 600);
    });
    dom.codeInput.addEventListener('beforeinput', (e) => {
      if (!snippetLanguageUndo) return;
      if (e.inputType === 'historyUndo' && snippetLanguageUndo.stage === 'applied') {
        const previous = snippetLanguageUndo.previousLang;
        snippetLanguageUndo.stage = 'undone';
        setEditorLanguagePreference(previous);
      } else if (e.inputType === 'historyRedo' && snippetLanguageUndo.stage === 'undone') {
        const applied = snippetLanguageUndo.appliedLang;
        snippetLanguageUndo.stage = 'applied';
        setEditorLanguagePreference(applied);
      } else if (e.inputType !== 'historyUndo' && e.inputType !== 'historyRedo') {
        snippetLanguageUndo = null;
      }
    });
    dom.codeInput.addEventListener('scroll', syncEditorScroll);
    dom.codeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        changeEditorIndent(e.shiftKey);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === ']' || e.key === '[')) {
        e.preventDefault();
        changeEditorIndent(e.key === '[');
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        runAnalyze();
      }
    });

    dom.btnAnalyze.addEventListener('click', () => runAnalyze());
    dom.btnEdit.addEventListener('click', () => showEditor(false));
    dom.btnClear.addEventListener('click', () => {
      if (!state.code && !dom.codeInput.value) return;
      if (!window.confirm('清空当前代码？此操作不可撤销。')) return;
      state.code = '';
      dom.codeInput.value = '';
      state.analysis = null;
      state.analysisStale = false;
      state.explain.content = '';
      state.trace.data = null;
      state.selectedModuleId = null;
      state.activeLine = 0;
      state.pendingExplainLine = 0;
      showEditor(true);
      updateEditorNow();
      updateLangPill();
      renderAll();
      saveDoc();
      notifyDocumentChanged();
      toast('已清空', 'info');
    });
    if (dom.btnOpenFile) dom.btnOpenFile.addEventListener('click', () => openLocalCodeFile());
    if (dom.btnCopySource) {
      dom.btnCopySource.addEventListener('click', async () => {
        const text = String(state.code || dom.codeInput.value || '');
        if (!text.trim()) { toast('当前没有可复制的代码', 'warn', 2000); return; }
        try {
          await copyTextToClipboard(text);
          toast('已复制当前代码', 'ok', 2000);
        } catch (err) {
          toast('复制失败：' + cleanErr(err), 'err', 3000);
        }
      });
    }
    if (dom.btnEmptySample) {
      dom.btnEmptySample.addEventListener('click', () => {
        loadSample();
        runAnalyze();
      });
    }
    if (dom.btnEmptyOpenFile) dom.btnEmptyOpenFile.addEventListener('click', () => openLocalCodeFile());
    dom.btnSample.addEventListener('click', () => loadSample());

    dom.srcTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-srctab]');
      if (!btn) return;
      if (btn.dataset.srctab === 'image') {
        switchSourceTab('image');
        if (state.code && state.srcMode === 'image') { /* keep */ }
      } else {
        if (state.srcMode === 'image') {
          if (state.analysis) showCodeView();
          else showEditor(false);
        }
      }
    });

    dom.btnPickImage.addEventListener('click', () => dom.fileInput.click());
    dom.fileInput.addEventListener('change', () => {
      const files = Array.from(dom.fileInput.files || []);
      dom.fileInput.value = '';
      if (files.length) handleImageFiles(files);
    });
    dom.dropZone.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      dom.fileInput.click();
    });
    ['dragenter', 'dragover'].forEach((ev) => dom.dropZone.addEventListener(ev, (e) => {
      e.preventDefault();
      dom.dropZone.classList.add('drag');
    }));
    ['dragleave', 'drop'].forEach((ev) => dom.dropZone.addEventListener(ev, (e) => {
      e.preventDefault();
      dom.dropZone.classList.remove('drag');
    }));
    dom.dropZone.addEventListener('drop', (e) => {
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []).filter((f) => /^image\//.test(f.type));
      if (files.length) handleImageFiles(files);
    });
    document.addEventListener('dragover', (e) => { if (e.dataTransfer && e.dataTransfer.types.includes('Files')) e.preventDefault(); });
    document.addEventListener('drop', async (e) => {
      if (e.target && e.target.closest && e.target.closest('#dropZone')) return;
      const allFiles = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      if (!allFiles.length) return;
      e.preventDefault();
      const imageFiles = allFiles.filter((f) => /^image\//.test(f.type));
      if (imageFiles.length) {
        switchSourceTab('image');
        handleImageFiles(imageFiles);
        return;
      }
      const codeFile = allFiles[0];
      const name = String((codeFile && codeFile.name) || '');
      if (codeFile.size > LOCAL_CODE_MAX_BYTES) {
        toast(`无法打开 ${name || '文件'}：单文件上限 300 KB`, 'warn', 3400);
        return;
      }
      if (!LOCAL_CODE_EXT.test(name) && !(codeFile.type || '').startsWith('text/')) {
        toast(`不支持拖入该文件类型（${name || '未知文件'}），请拖入代码文本或截图`, 'warn', 3200);
        return;
      }
      try {
        const text = await codeFile.text();
        loadLocalCodeFile({ name, content: text });
      } catch {
        toast('读取拖入的文件失败', 'err', 3000);
      }
    });
    dom.btnPasteImage.addEventListener('click', pasteImageFromClipboard);
    document.addEventListener('paste', (e) => {
      const dt = e.clipboardData;
      if (!dt) return;
      const isEditable = !!(e.target && e.target.closest && e.target.closest('input, textarea, [contenteditable="true"]'));
      const types = Array.from((dt && dt.types) || []);
      const hasText = types.some((t) => t === 'text/plain' || t === 'text/html' || t === 'text/rtf');
      const hasFiles = types.includes('Files');

      let imageFile = null;
      for (const item of dt.items || []) {
        if (item.type && item.type.startsWith('image/')) {
          imageFile = item.getAsFile();
          if (imageFile) break;
        }
      }
      if (!imageFile) {
        for (const f of dt.files || []) {
          if (f.type && f.type.startsWith('image/')) { imageFile = f; break; }
        }
      }
      if (imageFile && (!isEditable || !hasText)) {
        e.preventDefault();
        switchSourceTab('image');
        handleImageFile(imageFile);
        return;
      }

      if (isEditable && (hasText || !hasFiles)) return;
      if (!isEditable && hasText && !hasFiles) return;
      e.preventDefault();

      // 某些应用（QQ/微信/文件管理器）只提供文件路径或 HTML，用系统剪贴板兜底
      window.api.readClipboardImage().then((res) => {
        if (res && res.dataUrl) {
          switchSourceTab('image');
          handleImageFile(dataUrlToFile(res.dataUrl));
        }
      }).catch(() => {});
    });
    dom.btnOcrCancel.addEventListener('click', () => {
      resetOcrView(true);
    });
    dom.btnOcrAddMore.addEventListener('click', () => dom.fileInput.click());
    dom.btnOcrCloseBatch.addEventListener('click', () => resetOcrView(true));
    dom.btnOcrMerge.addEventListener('click', mergeOcrResults);
    dom.btnOcrReplace.addEventListener('click', replaceActiveOcrResult);
    dom.btnOcrUndo.addEventListener('click', undoOcrAction);
    dom.btnOcrRetry.addEventListener('click', () => {
      const item = getActiveOcrItem();
      if (item && item.status === 'error') enqueueOcrItem(item, item.crop);
    });
    dom.ocrBatchList.addEventListener('click', (e) => {
      const btn = e.target.closest('.ocr-batch-item');
      if (btn) selectOcrItem(btn.dataset.id);
    });
    dom.ocrText.addEventListener('input', () => {
      const value = dom.ocrText.value;
      if (state.ocr.merged) state.ocr.merged.text = value;
      else {
        const item = getActiveOcrItem();
        if (item && item.status === 'done') item.draft = value;
      }
      state.ocr.text = value;
      updateOcrActionButtons();
    });
    dom.btnOcrZoomOut.addEventListener('click', () => changeOcrZoom(0.8));
    dom.btnOcrZoomIn.addEventListener('click', () => changeOcrZoom(1.25));
    dom.btnOcrCropClear.addEventListener('click', () => {
      const item = getActiveOcrItem();
      if (!item || state.ocr.busy) return;
      ocrDrag = null;
      state.ocr.crop = null;
      item.crop = null;
      state.ocr.merged = null;
      renderOcrCropOverlay();
      enqueueOcrItem(item, null);
    });
    dom.ocrCropStage.addEventListener('pointerdown', onOcrPointerDown);
    window.addEventListener('pointermove', onOcrPointerMove, { passive: false });
    window.addEventListener('pointerup', (e) => finishOcrPointerDrag(e, false));
    window.addEventListener('pointercancel', (e) => finishOcrPointerDrag(e, true));
    dom.btnOcrUse.addEventListener('click', useOcrText);
    dom.btnOcrFix.addEventListener('click', fixOcrText);

    dom.langSelect.addEventListener('change', () => {
      state.lang = dom.langSelect.value;
      updateLangPill();
      notifyDocumentChanged();
      if (state.analysis && state.srcMode === 'view') {
        runAnalyze({ explain: false, silent: true, ai: false });
      }
      toast(state.lang === 'auto' ? '语言：自动识别' : `语言：${L.langMeta(state.lang).name}`, 'info', 1800);
    });

    $$('#levelPicker button').forEach((btn) => btn.addEventListener('click', () => {
      setLevel(btn.dataset.level);
    }));

    dom.rightTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tab]');
      if (!btn) return;
      setTab(btn.dataset.tab);
      if (btn.dataset.tab === 'explain' && state.analysis && !state.explain.content) renderExplain();
      if (btn.dataset.tab === 'debug') renderDebug();
    });

    dom.rightTabs.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      const tabs = $$('.tab', dom.rightTabs).filter((b) => b.dataset.tab && !b.hidden && b.getClientRects().length > 0);
      const current = tabs.indexOf(document.activeElement);
      if (current < 0 || !tabs.length) return;
      let next = current;
      if (e.key === 'ArrowRight') next = (current + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') next = (current - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = tabs.length - 1;
      e.preventDefault();
      tabs[next].focus();
      tabs[next].click();
    });

    dom.fnStrip.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-id]');
      if (!chip) return;
      selectModule(chip.dataset.id, { scroll: true });
    });
    dom.codeLines.addEventListener('click', (e) => {
      const foldBtn = e.target.closest('button.fold-toggle[data-fold-id]');
      if (foldBtn) {
        e.stopPropagation();
        toggleCodeFold(foldBtn.dataset.foldId);
        return;
      }
      const el = e.target.closest('.code-line');
      if (!el || !state.analysis) return;
      handleCodeLineClick(Number(el.dataset.line));
    });
    dom.codeLines.addEventListener('dblclick', (e) => {
      const el = e.target.closest('.code-line');
      if (!el || !state.analysis) return;
      const mod = A.getModuleAtLine(state.analysis, Number(el.dataset.line));
      if (mod) selectModule(mod.id, { openDetail: true });
    });
    dom.footMeta.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act="foot-detail"]');
      if (btn) selectModule(state.selectedModuleId, { openDetail: true });
    });
    dom.structure.addEventListener('click', (e) => {
      const item = e.target.closest('[data-id]');
      if (!item) return;
      selectModule(item.dataset.id, { openDetail: true, scroll: true });
    });
    dom.moduleDetail.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === 'locate') {
        const m = selectedModule();
        if (m && state.srcMode === 'view') scrollCodeToLine(m.startLine);
      } else if (act === 'explain-mod') {
        state.explain.target = state.selectedModuleId;
        setTab('explain');
        generateExplain(state.selectedModuleId, { force: false });
      } else if (act === 'debug-mod') {
        state.explain.target = state.selectedModuleId;
        generateTrace('');
      }
    });

    dom.explainTarget.addEventListener('change', () => {
      state.explain.target = dom.explainTarget.value;
      state.explain.content = '';
      state.explain.status = 'idle';
      state.explain.ai = false;
      renderExplain();
      if (state.analysis) {
        generateExplain(state.explain.target, { force: false });
      }
    });
    if (dom.btnStopExplain) dom.btnStopExplain.addEventListener('click', stopExplainStream);
    dom.btnRegenExplain.addEventListener('click', () => generateExplain(state.explain.target, { force: true }));
    if (dom.btnCopyExplain) {
      dom.btnCopyExplain.addEventListener('click', async () => {
        if (!state.explain.content) { toast('还没有可复制的讲解', 'warn', 2000); return; }
        try {
          await copyTextToClipboard(state.explain.content);
          toast('已复制讲解 Markdown', 'ok', 2000);
        } catch (err) {
          toast('复制失败：' + cleanErr(err), 'err', 3000);
        }
      });
    }
    dom.btnExplainAll.addEventListener('click', () => {
      state.explain.target = 'overall';
      setTab('explain');
      generateExplain('overall', { force: true });
    });
    dom.btnExplainStart.addEventListener('click', () => {
      if (!state.analysis) { showEditor(true); return; }
      generateExplain(state.explain.target, { force: true });
    });
    dom.btnDebugAll.addEventListener('click', () => generateTrace(''));
    dom.btnDebug.addEventListener('click', () => generateTrace(''));
    dom.btnTrace.addEventListener('click', () => generateTrace(dom.debugHint.value));
    dom.btnDebugErrorRetry.addEventListener('click', () => generateTrace(dom.debugHint.value));
    dom.debugSource.addEventListener('change', () => {
      state.trace.sourceMode = dom.debugSource.value || 'auto';
      if (state.analysis) generateTrace(state.trace.hint, true);
    });

    dom.dbgPrev.addEventListener('click', () => setDebugIndex(state.trace.index - 1, true));
    dom.dbgNext.addEventListener('click', () => setDebugIndex(state.trace.index + 1, true));
    dom.dbgPlay.addEventListener('click', toggleDebugPlay);
    dom.dbgSpeed.addEventListener('input', () => {
      state.trace.speed = Number(dom.dbgSpeed.value) || 1;
      if (state.trace.playing) scheduleDebugTick();
    });
    dom.dbgTimeline.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-step]');
      if (chip) setDebugIndex(Number(chip.dataset.step), true);
    });

    dom.btnExport.addEventListener('click', async () => {
      if (!state.explain.content) { toast('还没有可导出的讲解', 'warn'); return; }
      const level = levelMeta(state.level);
      const target = state.explain.target === 'overall' ? '整体代码' : moduleLabel(state.analysis.modules.find((m) => m.id === state.explain.target));
      const header = `# 码镜 CodeLens · 代码讲解\n\n- 语言：${state.analysis.languageName}\n- 范围：${target}\n- 受众：${level.name}\n- 生成时间：${friendlyTime()}\n\n---\n\n`;
      const res = await window.api.saveFile({ defaultName: `codelens-${Date.now()}.md`, content: header + state.explain.content });
      if (res && res.ok) toast('已导出到 ' + res.filePath, 'ok', 3800);
    });

    dom.btnSettings.addEventListener('click', openSettings);
    dom.aiChip.addEventListener('click', openSettings);
    dom.btnSettingsClose.addEventListener('click', closeSettings);
    dom.btnSettingsCancel.addEventListener('click', closeSettings);
    dom.btnSettingsSave.addEventListener('click', saveSettings);
    dom.btnUsageReset.addEventListener('click', resetUsage);
    dom.btnDiagRefresh.addEventListener('click', () => { refreshDiagnostics(); });
    dom.btnDiagOpenLogs.addEventListener('click', openLogDirectory);
    dom.btnDiagExport.addEventListener('click', () => { exportDiagnostics(); });
    dom.btnUpdateCheck.addEventListener('click', () => { checkForUpdates(); });
    dom.btnUpdateDownload.addEventListener('click', () => { downloadUpdate(); });
    dom.btnUpdateInstall.addEventListener('click', askToInstallUpdate);
    dom.btnUpdateConfirm.addEventListener('click', () => { confirmInstallUpdate(); });
    dom.btnUpdateCancel.addEventListener('click', () => {
      dom.updateConfirm.hidden = true;
      dom.updateStatus.className = 'field-hint diag-status';
      dom.updateStatus.textContent = '已取消安装，更新包不会执行。';
    });
    dom.btnTestKey.addEventListener('click', testConnection);
    dom.btnPresetActivate.addEventListener('click', activateSelectedPreset);
    dom.btnPresetSave.addEventListener('click', saveNewPreset);
    dom.btnFetchModels.addEventListener('click', fetchModelList);
    dom.modelListSelect.addEventListener('change', () => {
      if (!dom.modelListSelect.value) return;
      dom.setModel.value = dom.modelListSelect.value;
      dom.modelListStatus.textContent = `已选择模型 ${dom.modelListSelect.value}；点击「保存设置」后才会生效。`;
      dom.modelListStatus.className = 'field-hint true';
    });
    dom.btnClearKey.addEventListener('click', async () => {
      if (!state.config.hasKey) { toast('当前没有配置密钥', 'info'); return; }
      const res = await window.api.saveConfig({ clearKey: true });
      if (res && res.ok) {
        state.config = res.config;
        setAiStatus('offline');
        dom.keyState.style.display = 'none';
        dom.keyHint.textContent = '已清除本机保存的密钥。';
        dom.setKey.value = '';
        toast('已清除密钥，切换到本地模式', 'info');
        if (state.analysis) { state.explain.content = ''; renderExplain(); renderOverview(); }
      }
    });
    dom.settingsModal.addEventListener('click', (e) => { if (e.target === dom.settingsModal) closeSettings(); });
    if (dom.settingsNav) {
      dom.settingsNav.addEventListener('click', (e) => {
        const btn = e.target.closest('.settings-nav-item');
        if (!btn || !btn.dataset.section) return;
        scrollSettingsToSection(btn.dataset.section);
      });
    }
    const settingsDialog = dom.settingsModal && dom.settingsModal.querySelector('.modal');
    if (settingsDialog) {
      let scrollSpyRaf = 0;
      settingsDialog.addEventListener('scroll', () => {
        if (scrollSpyRaf) return;
        scrollSpyRaf = requestAnimationFrame(() => {
          scrollSpyRaf = 0;
          syncSettingsNavActive();
        });
      }, { passive: true });
    }
    dom.settingsModal.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab' || dom.settingsModal.hidden) return;
      const focusable = $$('button, input, select, textarea, [tabindex]', dom.settingsModal)
        .filter((el) => !el.disabled && !el.hidden && el.tabIndex >= 0 && el.getClientRects().length > 0 && !(el.offsetParent === null));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    dom.linkGithub.addEventListener('click', (e) => {
      e.preventDefault();
      window.api.openExternal('https://github.com/zjingbo174-png/codelens');
    });

    dom.btnTheme.addEventListener('click', () => {
      const now = document.documentElement.getAttribute('data-theme');
      applyTheme(now === 'dark' ? 'light' : 'dark');
    });

    dom.prefContrast.addEventListener('change', () => updateDisplayPrefs({ highContrast: dom.prefContrast.checked }));
    dom.prefReducedMotion.addEventListener('change', () => updateDisplayPrefs({ reducedMotion: dom.prefReducedMotion.checked }));
    dom.prefUiFont.addEventListener('change', () => updateDisplayPrefs({ uiScale: Number(dom.prefUiFont.value) }));

    document.addEventListener('keydown', (e) => {
      if (!dom.settingsModal.hidden) {
        if (e.key === 'Escape') closeSettings();
        return;
      }
      const tag = (e.target && e.target.tagName) || '';
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && (state.srcMode === 'edit' || state.srcMode === 'view') && (!typing || e.target === dom.codeInput)) {
        e.preventDefault();
        if (state.srcMode === 'view') showEditor(false);
        openEditorFind();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        if (e.defaultPrevented) return;
        if (typing && e.target !== dom.codeInput) return;
        e.preventDefault();
        runAnalyze();
        return;
      }
      if (typing) return;
      if (state.activeTab === 'debug' && state.trace.data) {
        if (e.code === 'Space') { e.preventDefault(); toggleDebugPlay(); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); setDebugIndex(state.trace.index + 1, true); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); setDebugIndex(state.trace.index - 1, true); }
      }
    });

    // 左右分栏拖拽
    let dragging = false;
    const onMove = (e) => {
      if (!dragging) return;
      const rect = dom.workspace.getBoundingClientRect();
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      const clamped = Math.max(28, Math.min(64, pct));
      dom.workspace.style.setProperty('--src-w', clamped + '%');
    };
    dom.splitter.addEventListener('pointerdown', (e) => {
      dragging = true;
      dom.splitter.classList.add('dragging');
      dom.splitter.setPointerCapture(e.pointerId);
      document.body.style.cursor = 'col-resize';
    });
    dom.splitter.addEventListener('pointermove', onMove);
    dom.splitter.addEventListener('pointerup', () => {
      dragging = false;
      dom.splitter.classList.remove('dragging');
      document.body.style.cursor = '';
      localStorage.setItem('codelens.srcw', dom.workspace.style.getPropertyValue('--src-w'));
    });
    dom.splitter.addEventListener('pointercancel', () => { dragging = false; dom.splitter.classList.remove('dragging'); document.body.style.cursor = ''; });
  }

  function setLevel(levelId) {
    state.level = levelId;
    localStorage.setItem(LS.level, levelId);
    $$('#levelPicker button').forEach((b) => b.classList.toggle('active', b.dataset.level === levelId));
    renderExplainMeta();
    if (state.analysis && state.explain.content) {
      if (state.activeTab === 'explain') {
        scheduleLevelRegenerate();
      } else {
        state.explain.content = '';
        state.explain.ai = false;
        renderExplain();
      }
    }
  }

  // -------------------------------------------------------------------------
  // 启动
  // -------------------------------------------------------------------------
  async function init() {
    cacheDom();
    applyWindowChromeMode();
    if (window.api && window.api.onUsage) window.api.onUsage(recordAiUsage);
    buildLangSelect();
    bindEvents();
    await bindEditorComfort();

    const theme = localStorage.getItem(LS.theme) || 'dark';
    applyTheme(theme);
    let savedDisplay = null;
    try { savedDisplay = JSON.parse(localStorage.getItem(LS.displayPrefs) || 'null'); } catch { savedDisplay = null; }
    applyDisplayPrefs(savedDisplay, false);
    const savedLevel = localStorage.getItem(LS.level);
    if (savedLevel && AI.LEVELS[savedLevel]) state.level = savedLevel;
    try { state.explainPrefs = AI.normalizeExplainPrefs(JSON.parse(localStorage.getItem(LS.explainPrefs) || 'null')); } catch { state.explainPrefs = AI.normalizeExplainPrefs(null); }
    $$('#levelPicker button').forEach((b) => b.classList.toggle('active', b.dataset.level === state.level));

    const savedWidth = localStorage.getItem('codelens.srcw');
    if (savedWidth && /%$/.test(savedWidth)) dom.workspace.style.setProperty('--src-w', savedWidth);

    dom.dbgSpeed.value = String(state.trace.speed);
    dom.debugSource.value = state.trace.sourceMode || 'auto';
    await loadConfig();
    setAiStatus(state.config.hasKey ? 'online' : 'offline');
    renderDebug();
    renderExplain();

    const restored = await restoreDoc();
    if (!restored) {
      showEditor(false);
      updateLangPill();
      renderOverview();
      renderExplain();
    }
    state.ready = true;

    // 允许主进程在截图模式下驱动界面
    window.__codelens = {
      state,
      loadSample,
      runAnalyze,
      generateExplain,
      generateTrace,
      setTab,
      selectModule,
      jumpToLine: handleCodeLineClick,
      captureAll,
      setLevel,
      setOcrTransport: (handler) => { ocrTransport = typeof handler === 'function' ? handler : null; return true; },
      testOcr: async (dataUrl) => {
        const data = await window.api.ocr(dataUrl);
        return {
          code: data.code && String(data.code).trim() ? data.code : reconstructOcr(data),
          lines: data.lines || 0,
          language: data.language || (data.engine === 'tesseract' ? 'eng+chi_sim' : ''),
          engine: data.engine,
        };
      },
      testImage: async (dataUrl) => {
        const res = await fetch(dataUrl);
        const blob = await res.blob();
        const file = new File([blob], 'screenshot.png', { type: blob.type || 'image/png' });
        await handleImageFile(file);
        return dom.ocrText.value;
      },
    };
    window.CodeLensHost = {
      state,
      dom,
      hash,
      flowStepElements,
      renderExplain,
      renderExplainMeta,
      showCodeView,
      loadHistoryRecord,
      getEditorDocument,
      loadProjectFile,
      revealSourceLine,
      captureSnippetSource,
      applySnippet,
      AI,
      cleanErr,
      refreshDiagnostics,
      exportDiagnostics,
      openLogDirectory,
      checkForUpdates,
      downloadUpdate,
      askToInstallUpdate,
      confirmInstallUpdate,
      renderUpdateState,
      hasUnsavedWork,
    };
    if (window.CodeLensV2 && window.CodeLensV2.init) window.CodeLensV2.init(window.CodeLensHost);
    syncTabAccessibility(state.activeTab);
  }

  window.addEventListener('error', (e) => {
    console.error('RENDER ERROR:', e.message, e.filename + ':' + e.lineno);
    if (window.api && window.api.reportDiagnosticError) window.api.reportDiagnosticError(`render error: ${e.message || 'unknown'}`).catch(() => {});
  });
  window.addEventListener('unhandledrejection', (e) => {
    console.error('UNHANDLED REJECTION:', e.reason && (e.reason.stack || e.reason.message || e.reason));
    const summary = e.reason && (e.reason.message || e.reason.stack || e.reason);
    if (window.api && window.api.reportDiagnosticError) window.api.reportDiagnosticError(`unhandled rejection: ${summary || 'unknown'}`).catch(() => {});
  });

  // A project change invalidates the visible AI background badge immediately. The next AI
  // request rebuilds its own snapshot from whatever project is open at that moment.
  document.addEventListener('codelens:project-rendered', (event) => {
    const detail = event.detail || {};
    const previous = state.explain.contextProjectId || '';
    if (previous && (!detail.open || detail.id !== previous)) {
      state.explain.contextKey = '';
      state.explain.contextMeta = null;
      state.explain.contextProjectId = '';
      if (state.analysis) renderExplainMeta();
    }
    renderFootMeta();
  });

  window.addEventListener('DOMContentLoaded', init);
})();
