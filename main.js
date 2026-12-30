'use strict';

const { app, BrowserWindow, ipcMain, net, dialog, shell, safeStorage, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile, spawn } = require('child_process');
const crypto = require('crypto');
const zlib = require('zlib');
const http = require('http');
const Tesseract = require('tesseract.js');
const { parseSemver, compareSemver, installerArgs } = require('./src/lib/semver');

app.setName('CodeLens');
app.setAppUserModelId('com.codelens.app');

const isDev = !app.isPackaged;
const controllers = new Map();
let mainWindow = null;

// ---------------------------------------------------------------------------
// D29: sanitized, size-bounded local diagnostics. Never log prompts, keys or
// editor input; callers only pass event names and short error summaries.
// ---------------------------------------------------------------------------
const DIAG_LOG_MAX_BYTES = 64 * 1024;
const DIAG_RING_MAX = 200;
const diagRing = [];
function sanitizeDiagnostic(value) {
  let text = String(value == null ? '' : value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  text = text
    .replace(/Bearer\s+[A-Za-z0-9._~+\/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{4,}\b/g, 'sk-[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[JWT REDACTED]')
    .replace(/((?:api[_-]?key|authorization|password|passwd|secret|access[_-]?token|refresh[_-]?token|token|密钥|密码|口令|令牌|私钥|用户输入)\s*["']?\s*[:：=是为]?\s*["']?)([^\s,，;；。"'}\]]+)/gi, '$1[REDACTED]')
    .replace(/([?&](?:token|key|api_key|apikey|access_token|secret|password)=)[^&\s#]+/gi, '$1[REDACTED]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[EMAIL REDACTED]')
    .replace(/\b1[3-9]\d{9}\b/g, '[PHONE REDACTED]');
  return text.slice(0, 1200);
}
function diagLogDir() { return path.join(app.getPath('userData'), 'logs'); }
function diagLogPath() { return path.join(diagLogDir(), 'codelens.log'); }
function logEvent(level, event, detail) {
  try {
    const entry = { time: new Date().toISOString(), level: ['info', 'warn', 'error'].includes(level) ? level : 'info', event: sanitizeDiagnostic(event).slice(0, 80), detail: sanitizeDiagnostic(detail) };
    diagRing.push(entry);
    if (diagRing.length > DIAG_RING_MAX) diagRing.shift();
    const dir = diagLogDir();
    fs.mkdirSync(dir, { recursive: true });
    const line = `[${entry.time}] [${entry.level.toUpperCase()}] ${entry.event}${entry.detail ? ' - ' + entry.detail : ''}\n`;
    const active = diagLogPath();
    let size = fs.existsSync(active) ? fs.statSync(active).size : 0;
    if (size + Buffer.byteLength(line, 'utf8') > DIAG_LOG_MAX_BYTES) {
      if (fs.existsSync(active)) {
        try { fs.rmSync(active + '.1', { force: true }); } catch { /* best effort rotation */ }
        fs.renameSync(active, active + '.1');
      }
      size = 0;
    }
    if (size + Buffer.byteLength(line, 'utf8') <= DIAG_LOG_MAX_BYTES) fs.appendFileSync(active, line, 'utf8');
  } catch {
    /* diagnostics must never break the requested action */
  }
}
const rawConsoleError = console.error.bind(console);
const rawConsoleWarn = console.warn.bind(console);
console.error = (...args) => { logEvent('error', 'main.console.error', args.map((a) => a && a.message ? a.message : String(a)).join(' ')); rawConsoleError(...args); };
console.warn = (...args) => { logEvent('warn', 'main.console.warn', args.map((a) => a && a.message ? a.message : String(a)).join(' ')); rawConsoleWarn(...args); };

// ---------------------------------------------------------------------------
// Local library (history and snippets; never leaves this device unless the
// user explicitly inserts text back into the editor and asks AI about it).
// ---------------------------------------------------------------------------
const LIBRARY_MAX_TEXT = 500000;
const LIBRARY_VERSION = 2;
// A shared file repair can be observed by either the history or snippet list first.
// Remember one repair batch in memory so both visible channels can explain it once.
// It never latches across a restart and does not quarantine the same records twice.
let libraryWarningBatch = { signature: '', warnings: [], delivered: new Set() };
function rememberLibraryWarnings(warnings) {
  if (!Array.isArray(warnings) || !warnings.length) return;
  const signature = JSON.stringify(warnings);
  if (libraryWarningBatch.signature === signature) return;
  libraryWarningBatch = { signature, warnings: warnings.slice(), delivered: new Set() };
}
function consumeLibraryWarnings(channel, warnings) {
  const own = Array.isArray(warnings) ? warnings.slice() : [];
  rememberLibraryWarnings(own);
  if (libraryWarningBatch.warnings.length && !libraryWarningBatch.delivered.has(channel)) {
    for (const warning of libraryWarningBatch.warnings) {
      if (!own.some((item) => JSON.stringify(item) === JSON.stringify(warning))) own.push(warning);
    }
    libraryWarningBatch.delivered.add(channel);
  }
  return own;
}
function libraryFilePath() {
  return path.join(app.getPath('userData'), 'library.json');
}
function libraryQuarantinePath() {
  return path.join(app.getPath('userData'), 'library.quarantine.json');
}
function emptyLibrary() {
  return { version: LIBRARY_VERSION, histories: [], snippets: [] };
}
function writeJsonAtomic(target, data) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = target + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, target);
}
function writeLibraryFile(data) {
  writeJsonAtomic(libraryFilePath(), data);
}
function finiteLibraryTime(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}
function libraryTitle(code) {
  const first = String(code || '').split(/\r?\n/).map((line) => line.trim()).find((line) => line && !/^(\/\/|#|\/\*|\*|--)/.test(line));
  return (first || '未命名代码').slice(0, 64);
}
function historyIdentityKey(record) {
  return JSON.stringify([record.code, record.lang, record.level, record.target]);
}
function normalizeHistoryRecord(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  const code = typeof item.code === 'string' ? item.code : '';
  const explanation = item.explanation && typeof item.explanation === 'object' && !Array.isArray(item.explanation) ? item.explanation : {};
  const content = typeof explanation.content === 'string' ? explanation.content : '';
  if (!id || id.length > 128 || !code.trim() || code.length > LIBRARY_MAX_TEXT) return null;
  if (!content.trim() || content.length > LIBRARY_MAX_TEXT) return null;
  const now = Date.now();
  const updatedAt = finiteLibraryTime(item.updatedAt) || finiteLibraryTime(item.createdAt) || now;
  const createdAt = finiteLibraryTime(item.createdAt) || updatedAt;
  const pinned = item.pinned === true;
  const lang = typeof item.lang === 'string' && item.lang.trim() ? item.lang.trim().slice(0, 32) : 'auto';
  const level = typeof item.level === 'string' && item.level.trim() ? item.level.trim().slice(0, 32) : 'reader';
  const target = typeof item.target === 'string' && item.target.trim() ? item.target.trim().slice(0, 128) : 'overall';
  const targetLabel = typeof item.targetLabel === 'string' && item.targetLabel.trim()
    ? item.targetLabel.trim().slice(0, 80) : (target === 'overall' ? '整体代码' : '模块片段');
  return {
    id,
    title: typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 120) : libraryTitle(code),
    code,
    lang,
    level,
    target,
    targetLabel,
    explanation: { content, ai: explanation.ai === true },
    pinned,
    pinnedAt: pinned ? (finiteLibraryTime(item.pinnedAt) || updatedAt) : null,
    createdAt,
    updatedAt,
  };
}
function betterDuplicateHistory(a, b) {
  if (a.pinned !== b.pinned) return a.pinned;
  if (a.pinned && (a.pinnedAt || 0) !== (b.pinnedAt || 0)) return (a.pinnedAt || 0) > (b.pinnedAt || 0);
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt;
  if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt;
  return a.id < b.id;
}
function mergeDuplicateHistory(a, b) {
  const winner = betterDuplicateHistory(a, b) ? a : b;
  const pinned = a.pinned || b.pinned;
  return {
    ...winner,
    createdAt: Math.min(a.createdAt, b.createdAt),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
    pinned,
    pinnedAt: pinned ? Math.max(a.pinnedAt || 0, b.pinnedAt || 0) : null,
  };
}
function sortHistories(histories) {
  return histories.slice().sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.pinned && (a.pinnedAt || 0) !== (b.pinnedAt || 0)) return (b.pinnedAt || 0) - (a.pinnedAt || 0);
    return (b.updatedAt - a.updatedAt) || (b.createdAt - a.createdAt) || a.id.localeCompare(b.id);
  });
}
function appendLibraryQuarantine(records, kind) {
  const target = libraryQuarantinePath();
  let current = { version: 1, items: [] };
  if (fs.existsSync(target)) {
    try {
      const old = JSON.parse(fs.readFileSync(target, 'utf8'));
      if (!old || typeof old !== 'object' || Array.isArray(old) || !Array.isArray(old.items)) throw new Error('bad quarantine file');
      current = { version: 1, items: old.items };
    } catch (_) {
      // Never overwrite even the quarantine of a previous damaged batch.
      fs.renameSync(target, target.replace(/\.json$/, '.corrupt-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid + '.json'));
    }
  }
  const now = Date.now();
  records.forEach((record, index) => {
    current.items.push({
      id: 'q_' + now.toString(36) + '_' + index + '_' + crypto.randomBytes(3).toString('hex'),
      quarantinedAt: now,
      kind: kind === 'snippets' ? 'snippet' : 'history',
      reason: kind === 'snippets' ? '片段字段不完整、标签不合法或 ID 重复' : '历史记录字段不完整或类型错误',
      record: record === undefined ? null : record,
    });
  });
  writeJsonAtomic(target, current);
  return path.basename(target);
}
function quarantineWholeLibrary() {
  const target = libraryFilePath();
  const aside = path.join(path.dirname(target), 'library.corrupt-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid + '.json');
  try {
    fs.renameSync(target, aside);
    return { ok: true, file: path.basename(aside) };
  } catch (_) {
    return { ok: false };
  }
}
function readLibraryFile() {
  const warnings = [];
  const file = libraryFilePath();
  if (!fs.existsSync(file)) return { data: emptyLibrary(), warnings, blocked: false };
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad root');
    if (parsed.histories !== undefined && !Array.isArray(parsed.histories)) throw new Error('bad histories');
    if (parsed.snippets !== undefined && !Array.isArray(parsed.snippets)) throw new Error('bad snippets');
  } catch (err) {
    const moved = quarantineWholeLibrary();
    if (!moved.ok) {
      warnings.push({ kind: 'quarantine-failed' });
      rememberLibraryWarnings(warnings);
      return { data: emptyLibrary(), warnings, blocked: true };
    }
    warnings.push({ kind: 'file-quarantined', file: moved.file });
    rememberLibraryWarnings(warnings);
    return { data: emptyLibrary(), warnings, blocked: false };
  }
  const rawHistories = Array.isArray(parsed.histories) ? parsed.histories : [];
  const invalid = [];
  const valid = [];
  const seenIds = new Set();
  rawHistories.forEach((item) => {
    const normalized = normalizeHistoryRecord(item);
    if (!normalized || seenIds.has(normalized.id)) invalid.push(item);
    else {
      seenIds.add(normalized.id);
      valid.push(normalized);
    }
  });
  let blocked = false;
  if (invalid.length) {
    try {
      const quarantineFile = appendLibraryQuarantine(invalid);
      warnings.push({ kind: 'records-quarantined', count: invalid.length, file: quarantineFile });
    } catch (_) {
      blocked = true;
      warnings.push({ kind: 'quarantine-failed', count: invalid.length });
    }
  }
  const unique = new Map();
  let mergedDuplicates = false;
  valid.forEach((record) => {
    const key = historyIdentityKey(record);
    if (unique.has(key)) {
      mergedDuplicates = true;
      unique.set(key, mergeDuplicateHistory(unique.get(key), record));
    } else unique.set(key, record);
  });
  const invalidSnippets = [];
  const validSnippets = [];
  const seenSnippetIds = new Set();
  let snippetsChanged = false;
  const rawSnippets = Array.isArray(parsed.snippets) ? parsed.snippets : [];
  rawSnippets.forEach((item) => {
    const normalized = normalizeSnippetRecord(item);
    if (!normalized || seenSnippetIds.has(normalized.id)) invalidSnippets.push(item);
    else {
      seenSnippetIds.add(normalized.id);
      validSnippets.push(normalized);
      if (JSON.stringify(item) !== JSON.stringify(normalized)) snippetsChanged = true;
    }
  });
  if (invalidSnippets.length) {
    try {
      const quarantineFile = appendLibraryQuarantine(invalidSnippets, 'snippets');
      warnings.push({ kind: 'records-quarantined', recordType: 'snippets', count: invalidSnippets.length, file: quarantineFile });
    } catch (_) {
      blocked = true;
      warnings.push({ kind: 'quarantine-failed', count: invalidSnippets.length });
    }
  }
  const data = {
    version: LIBRARY_VERSION,
    histories: sortHistories(Array.from(unique.values())),
    snippets: sortSnippets(validSnippets),
  };
  const needsRepair = invalid.length > 0 || mergedDuplicates || snippetsChanged
    || invalidSnippets.length > 0 || parsed.version !== LIBRARY_VERSION;
  if (needsRepair && !blocked) {
    try {
      writeLibraryFile(data);
    } catch (_) {
      warnings.push({ kind: 'repair-write-failed' });
    }
  }
  rememberLibraryWarnings(warnings);
  return { data, warnings, blocked };
}
function validateHistoryPayload(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const code = typeof p.code === 'string' ? p.code : '';
  const explanation = p.explanation && typeof p.explanation === 'object' ? p.explanation : {};
  const content = typeof explanation.content === 'string' ? explanation.content : '';
  if (!code.trim()) return { error: '没有可保存的代码' };
  if (!content.trim()) return { error: '没有可保存的完整讲解' };
  if (code.length > LIBRARY_MAX_TEXT || content.length > LIBRARY_MAX_TEXT) return { error: '内容超过本地保存上限' };
  return {
    record: {
      code,
      lang: typeof p.lang === 'string' ? p.lang.slice(0, 32) : 'auto',
      level: typeof p.level === 'string' ? p.level.slice(0, 32) : 'reader',
      target: typeof p.target === 'string' ? p.target.slice(0, 128) : 'overall',
      targetLabel: typeof p.targetLabel === 'string' && p.targetLabel.trim()
        ? p.targetLabel.trim().slice(0, 80) : (p.target === 'overall' ? '整体代码' : '模块片段'),
      explanation: { content, ai: !!explanation.ai },
    },
  };
}
function libraryHistorySave(payload) {
  try {
    const checked = validateHistoryPayload(payload);
    if (checked.error) return { ok: false, error: checked.error };
    const loaded = readLibraryFile();
    if (loaded.blocked) return { ok: false, error: '损坏的历史数据尚未隔离，未写入新记录' };
    const data = loaded.data;
    const now = Date.now();
    const key = historyIdentityKey(checked.record);
    const existing = data.histories.find((item) => historyIdentityKey(item) === key);
    let record;
    if (existing) {
      record = {
        ...existing,
        ...checked.record,
        id: existing.id,
        title: libraryTitle(checked.record.code),
        createdAt: existing.createdAt,
        updatedAt: Math.max(now, existing.updatedAt + 1),
      };
      data.histories = data.histories.filter((item) => item.id !== existing.id && historyIdentityKey(item) !== key);
      data.histories.push(record);
    } else {
      record = {
        id: 'h_' + now.toString(36) + '_' + crypto.randomBytes(4).toString('hex'),
        title: libraryTitle(checked.record.code),
        ...checked.record,
        pinned: false,
        pinnedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      data.histories.push(record);
    }
    data.histories = sortHistories(data.histories);
    writeLibraryFile(data);
    return { ok: true, record, updated: !!existing, warnings: loaded.warnings };
  } catch (err) {
    return { ok: false, error: '本地保存失败，未写入历史记录' };
  }
}
function libraryHistoryList() {
  try {
    const loaded = readLibraryFile();
    const data = loaded.data;
    const histories = data.histories.filter((item) => item && typeof item.id === 'string' && typeof item.code === 'string'
      && item.explanation && typeof item.explanation.content === 'string');
    return { ok: true, histories, warnings: consumeLibraryWarnings('histories', loaded.warnings) };
  } catch (err) {
    return { ok: false, histories: [], error: '读取本地历史失败' };
  }
}
function libraryHistorySetPinned(payload) {
  try {
    const id = payload && typeof payload.id === 'string' ? payload.id : '';
    const pinned = !!(payload && payload.pinned);
    const loaded = readLibraryFile();
    if (loaded.blocked) return { ok: false, error: '损坏的历史数据尚未隔离，未修改置顶状态' };
    const record = loaded.data.histories.find((item) => item.id === id);
    if (!record) return { ok: false, error: '没有找到这条历史记录' };
    if (record.pinned !== pinned) {
      record.pinned = pinned;
      record.pinnedAt = pinned ? Date.now() : null;
      loaded.data.histories = sortHistories(loaded.data.histories);
      writeLibraryFile(loaded.data);
    }
    return { ok: true, record, warnings: loaded.warnings };
  } catch (_) {
    return { ok: false, error: '本地保存失败，置顶状态未改变' };
  }
}
function libraryHistoryDelete(payload) {
  try {
    const id = payload && typeof payload.id === 'string' ? payload.id : '';
    const loaded = readLibraryFile();
    if (loaded.blocked) return { ok: false, error: '损坏的历史数据尚未隔离，未删除记录' };
    const before = loaded.data.histories.length;
    loaded.data.histories = loaded.data.histories.filter((item) => item.id !== id);
    if (loaded.data.histories.length === before) return { ok: false, error: '没有找到这条历史记录' };
    writeLibraryFile(loaded.data);
    return { ok: true, id, warnings: loaded.warnings };
  } catch (_) {
    return { ok: false, error: '本地删除失败，历史记录未改变' };
  }
}

// D15 · local code snippets. A snippet is plain local text, never a project file.
function parseSnippetTags(value) {
  if (value === undefined || value === null) return { tags: [] };
  if (!Array.isArray(value)) return { error: '标签必须是文本列表' };
  const tags = [];
  for (const item of value) {
    if (typeof item !== 'string') return { error: '每个标签都必须是文本' };
    const clean = item.trim();
    if (!clean) return { error: '标签不能为空' };
    if (clean.length > 24) return { error: '单个标签最多 24 个字符' };
    if (!tags.includes(clean)) tags.push(clean);
    if (tags.length > 12) return { error: '每条片段最多添加 12 个标签' };
  }
  return { tags };
}
function normalizeSnippetRecord(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  const title = typeof item.title === 'string' ? item.title.trim() : '';
  const code = typeof item.code === 'string' ? item.code : '';
  if (!id || id.length > 128 || !title || title.length > 120) return null;
  if (!code.trim() || code.length > LIBRARY_MAX_TEXT) return null;
  const now = Date.now();
  const updatedAt = finiteLibraryTime(item.updatedAt) || finiteLibraryTime(item.createdAt) || now;
  const createdAt = finiteLibraryTime(item.createdAt) || updatedAt;
  const lang = typeof item.lang === 'string' && item.lang.trim() ? item.lang.trim().slice(0, 32) : 'auto';
  const pinned = item.pinned === true;
  const parsedTags = parseSnippetTags(item.tags);
  if (parsedTags.error) return null;
  const tags = parsedTags.tags;
  return {
    id,
    title,
    code,
    lang,
    tags,
    pinned,
    pinnedAt: pinned ? (finiteLibraryTime(item.pinnedAt) || updatedAt) : null,
    createdAt,
    updatedAt,
  };
}
function sortSnippets(snippets) {
  return snippets.slice().sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.pinned && (a.pinnedAt || 0) !== (b.pinnedAt || 0)) return (b.pinnedAt || 0) - (a.pinnedAt || 0);
    return (b.updatedAt - a.updatedAt) || (b.createdAt - a.createdAt) || a.id.localeCompare(b.id);
  });
}
function validateSnippetPayload(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const title = typeof p.title === 'string' ? p.title.trim() : '';
  const code = typeof p.code === 'string' ? p.code : '';
  if (!title) return { error: '请先填写片段标题' };
  if (title.length > 120) return { error: '片段标题最多 120 个字符' };
  if (!code.trim()) return { error: '没有可保存的代码或选区' };
  if (code.length > LIBRARY_MAX_TEXT) return { error: '片段内容超过本地保存上限' };
  const lang = typeof p.lang === 'string' && p.lang.trim() ? p.lang.trim().slice(0, 32) : 'auto';
  const parsedTags = parseSnippetTags(p.tags);
  if (parsedTags.error) return { error: parsedTags.error };
  return { snippet: { title, code, lang, tags: parsedTags.tags } };
}
function librarySnippetList() {
  try {
    const loaded = readLibraryFile();
    const seen = new Set();
    const snippets = [];
    const raw = Array.isArray(loaded.data.snippets) ? loaded.data.snippets : [];
    raw.forEach((item) => {
      const normalized = normalizeSnippetRecord(item);
      if (!normalized || seen.has(normalized.id)) return;
      seen.add(normalized.id);
      snippets.push(normalized);
    });
    return { ok: true, snippets: sortSnippets(snippets), warnings: consumeLibraryWarnings('snippets', loaded.warnings) };
  } catch (_) {
    return { ok: false, snippets: [], error: '读取本地片段失败' };
  }
}
function librarySnippetSave(payload) {
  try {
    const checked = validateSnippetPayload(payload);
    if (checked.error) return { ok: false, error: checked.error };
    const loaded = readLibraryFile();
    if (loaded.blocked) return { ok: false, error: '损坏的本地数据尚未隔离，未写入新片段' };
    const data = loaded.data;
    const now = Date.now();
    const record = {
      id: 's_' + now.toString(36) + '_' + crypto.randomBytes(4).toString('hex'),
      ...checked.snippet,
      tags: checked.snippet.tags,
      pinned: false,
      pinnedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    const existing = (Array.isArray(data.snippets) ? data.snippets : [])
      .map(normalizeSnippetRecord).filter(Boolean);
    data.snippets = sortSnippets(existing.concat([record]));
    writeLibraryFile(data);
    return { ok: true, record, warnings: loaded.warnings };
  } catch (_) {
    return { ok: false, error: '本地保存失败，未写入片段' };
  }
}
function librarySnippetUpdate(payload) {
  try {
    const id = payload && typeof payload.id === 'string' ? payload.id : '';
    const loaded = readLibraryFile();
    if (loaded.blocked) return { ok: false, error: '损坏的本地数据尚未隔离，未修改片段' };
    const record = loaded.data.snippets.find((item) => item.id === id);
    if (!record) return { ok: false, error: '没有找到这条片段' };
    const checked = validateSnippetPayload({
      title: payload.title,
      code: record.code,
      lang: record.lang,
      tags: payload.tags,
    });
    if (checked.error) return { ok: false, error: checked.error };
    record.title = checked.snippet.title;
    record.tags = checked.snippet.tags;
    record.updatedAt = Math.max(Date.now(), record.updatedAt + 1);
    loaded.data.snippets = sortSnippets(loaded.data.snippets);
    writeLibraryFile(loaded.data);
    return { ok: true, record, warnings: loaded.warnings };
  } catch (_) {
    return { ok: false, error: '本地保存失败，片段未修改' };
  }
}
function librarySnippetSetPinned(payload) {
  try {
    const id = payload && typeof payload.id === 'string' ? payload.id : '';
    const pinned = !!(payload && payload.pinned);
    const loaded = readLibraryFile();
    if (loaded.blocked) return { ok: false, error: '损坏的本地数据尚未隔离，未修改片段置顶' };
    const record = loaded.data.snippets.find((item) => item.id === id);
    if (!record) return { ok: false, error: '没有找到这条片段' };
    if (record.pinned !== pinned) {
      record.pinned = pinned;
      record.pinnedAt = pinned ? Date.now() : null;
      loaded.data.snippets = sortSnippets(loaded.data.snippets);
      writeLibraryFile(loaded.data);
    }
    return { ok: true, record, warnings: loaded.warnings };
  } catch (_) {
    return { ok: false, error: '本地保存失败，片段置顶状态未改变' };
  }
}
function librarySnippetDelete(payload) {
  try {
    const id = payload && typeof payload.id === 'string' ? payload.id : '';
    const loaded = readLibraryFile();
    if (loaded.blocked) return { ok: false, error: '损坏的本地数据尚未隔离，未删除片段' };
    const before = loaded.data.snippets.length;
    loaded.data.snippets = loaded.data.snippets.filter((item) => item.id !== id);
    if (loaded.data.snippets.length === before) return { ok: false, error: '没有找到这条片段' };
    writeLibraryFile(loaded.data);
    return { ok: true, id, warnings: loaded.warnings };
  } catch (_) {
    return { ok: false, error: '本地删除失败，片段未改变' };
  }
}

// ---------------------------------------------------------------------------
// Config (API key stored encrypted with the OS keychain when available)
// ---------------------------------------------------------------------------
function configPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function editorPrefsPath() {
  return path.join(app.getPath('userData'), 'editor-prefs.json');
}

function normalizeEditorPrefs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const size = Number(src.fontSize);
  return {
    fontSize: Number.isFinite(size) ? Math.max(11, Math.min(24, Math.round(size * 10) / 10)) : 13.5,
    wrap: src.wrap === true,
  };
}

function readEditorPrefs() {
  try {
    return normalizeEditorPrefs(JSON.parse(fs.readFileSync(editorPrefsPath(), 'utf8')));
  } catch {
    return null;
  }
}

function readRawConfig() {
  try {
    return JSON.parse(fs.readFileSync(configPath(), 'utf8'));
  } catch {
    return {};
  }
}

function decryptKey(raw) {
  if (!raw) return '';
  try {
    if (raw.startsWith('v1:')) {
      const buf = Buffer.from(raw.slice(3), 'base64');
      return safeStorage.decryptString(buf);
    }
    return raw; // legacy/plain
  } catch {
    return '';
  }
}

function encryptKey(key) {
  if (!key) return '';
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return 'v1:' + safeStorage.encryptString(key).toString('base64');
    }
  } catch {
    /* fall through to plain text */
  }
  return key;
}

function detectLocalDeepSeekKey() {
  const envKey = process.env.DEEPSEEK_API_KEY;
  if (envKey && envKey.startsWith('sk-')) return envKey;
  return '';
}

let config = null;

function normalizeExplainPrefs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const key of ['examples', 'plain', 'usage', 'keypoints', 'brief']) out[key] = src[key] === true;
  out.custom = String(src.custom == null ? '' : src.custom)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  return out;
}

function cleanPresetText(value, max, fallback = '') {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) || fallback;
}

function normalizePricing(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const price = (v) => {
    if (v === '' || v == null) return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 1000000 ? n : null;
  };
  return { inputPerMillion: price(src.inputPerMillion), outputPerMillion: price(src.outputPerMillion) };
}

function normalizePreset(raw, idFallback = '') {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    id: cleanPresetText(src.id, 64, idFallback) || idFallback || `preset_${crypto.randomBytes(5).toString('hex')}`,
    name: cleanPresetText(src.name, 40, '未命名预设'),
    apiBase: normalizeBase(src.apiBase),
    model: cleanPresetText(src.model, 80, 'deepseek-chat'),
    apiKey: decryptKey(src.apiKey || ''),
    keySource: cleanPresetText(src.keySource, 16),
    keyCleared: !!src.keyCleared,
  };
}

function publicPreset(p) {
  return { id: p.id, name: p.name, apiBase: p.apiBase, model: p.model, hasKey: !!p.apiKey, keyHint: p.apiKey ? 'sk-••••••' : '', active: p.id === config.activePresetId };
}

function syncActivePreset() {
  const active = (config.presets || []).find((p) => p.id === config.activePresetId);
  if (!active) return;
  active.apiBase = config.apiBase;
  active.model = config.model;
  active.apiKey = config.apiKey || '';
  active.keySource = config.keySource || '';
  active.keyCleared = !!config.keyCleared;
}

function loadConfig() {
  const raw = readRawConfig();
  config = {
    apiBase: raw.apiBase || 'https://api.deepseek.com/v1',
    model: raw.model || 'deepseek-chat',
    apiKey: decryptKey(raw.apiKey),
    keySource: raw.keySource || '',
    keyCleared: !!raw.keyCleared,
    firstRunDone: !!raw.firstRunDone,
    explainPrefs: normalizeExplainPrefs(raw.explainPrefs),
    pricing: normalizePricing(raw.pricing),
    activePresetId: cleanPresetText(raw.activePresetId, 64),
    presets: [],
  };
  config.presets = (Array.isArray(raw.presets) ? raw.presets : []).slice(0, 20).map((p) => normalizePreset(p)).filter((p) => p.id);
  if (!config.presets.length) {
    config.activePresetId = 'default';
    config.presets.push({ id: 'default', name: '默认配置', apiBase: config.apiBase, model: config.model, apiKey: config.apiKey, keySource: config.keySource, keyCleared: config.keyCleared });
  }
  if (!config.presets.some((p) => p.id === config.activePresetId)) config.activePresetId = config.presets[0].id;

  if (!config.apiKey && !config.keyCleared) {
    const auto = detectLocalDeepSeekKey();
    if (auto) {
      config.apiKey = auto;
      config.keySource = 'auto';
    }
  }
  if (process.env.CODELENS_DISABLE_AI === '1') {
    config.apiKey = '';
    config.keySource = '';
    for (const p of config.presets) { p.apiKey = ''; p.keySource = ''; }
  }
  syncActivePreset();
  if (!config.firstRunDone) {
    config.firstRunDone = true;
    persistConfig();
  }
}

function persistConfig() {
  try {
    writeJsonAtomic(configPath(), {
      apiBase: config.apiBase,
      model: config.model,
      apiKey: encryptKey(config.apiKey),
      keySource: config.keySource,
      keyCleared: !!config.keyCleared,
      firstRunDone: true,
      explainPrefs: normalizeExplainPrefs(config.explainPrefs),
      pricing: normalizePricing(config.pricing),
      activePresetId: config.activePresetId,
      presets: (config.presets || []).map((p) => ({ id: p.id, name: p.name, apiBase: p.apiBase, model: p.model, apiKey: encryptKey(p.apiKey), keySource: p.keySource, keyCleared: !!p.keyCleared })),
    });
    return true;
  } catch (err) {
    console.error('Failed to save config', err);
    return false;
  }
}

function publicConfig() {
  const key = config.apiKey || '';
  return {
    apiBase: config.apiBase,
    model: config.model,
    hasKey: !!key,
    keyHint: key ? 'sk-••••••' : '',
    keySource: config.keySource,
    explainPrefs: normalizeExplainPrefs(config.explainPrefs),
    pricing: normalizePricing(config.pricing),
    activePresetId: config.activePresetId,
    presets: (config.presets || []).map(publicPreset),
    encryption: (() => {
      try {
        return safeStorage.isEncryptionAvailable();
      } catch {
        return false;
      }
    })(),
  };
}

// ---------------------------------------------------------------------------
// AI request helpers
// ---------------------------------------------------------------------------
function normalizeBase(base) {
  let b = String(base || 'https://api.deepseek.com/v1').trim().replace(/\/+$/, '');
  if (!/\/v\d+$/.test(b) && !/\/chat\/completions$/.test(b)) {
    if (/api\.deepseek\.com$/i.test(b)) b += '/v1';
  }
  return b;
}

function chatEndpoint(base) {
  const b = normalizeBase(base);
  return /\/chat\/completions$/.test(b) ? b : `${b}/chat/completions`;
}

function cleanApiError(status, text) {
  let detail = '';
  try {
    const j = JSON.parse(text);
    detail = j.error?.message || j.message || '';
  } catch {
    detail = String(text || '').slice(0, 300);
  }
  if (status === 401) return 'API 密钥无效或已过期，请在设置中检查密钥。';
  if (status === 402) return '账户余额不足，请到模型服务商充值后再试。';
  if (status === 429) return '请求过于频繁（429），请稍后再试。';
  if (status >= 500) return `模型服务暂时不可用（${status}）${detail ? '：' + detail : ''}`;
  return `请求失败（${status}）${detail ? '：' + detail : ''}`;
}

function modelsEndpoint(base) {
  const b = normalizeBase(base).replace(/\/chat\/completions$/i, '');
  return `${b}/models`;
}

async function listModelsFrom(input) {
  const src = input && typeof input === 'object' ? input : {};
  const base = normalizeBase(src.apiBase);
  if (!/^https?:\/\//i.test(base)) return { ok: false, error: '接口地址必须以 http:// 或 https:// 开头，无法拉取模型列表。' };
  let key = typeof src.apiKey === 'string' ? src.apiKey.trim() : '';
  // A saved key is only ever sent to the same endpoint it belongs to. A different base must supply its own key.
  if (!key && base === normalizeBase(config.apiBase)) key = config.apiKey || '';
  if (!key) return { ok: false, error: '请先填写该服务的 API Key（已保存的密钥只会发送到它所属的接口地址）。' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await net.fetch(modelsEndpoint(base), { method: 'GET', headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, signal: controller.signal });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return { ok: false, error: cleanApiError(res.status, text).replace(/^API Key 无效/, '拉取模型列表失败：API Key 无效') };
    }
    let data;
    try { data = await res.json(); } catch { return { ok: false, error: '服务返回的模型列表不是有效 JSON，当前配置未改变。' }; }
    const rows = Array.isArray(data && data.data) ? data.data : (Array.isArray(data && data.models) ? data.models : []);
    const names = [];
    for (const row of rows) {
      const value = typeof row === 'string' ? row : (row && (row.id || row.name));
      const name = typeof value === 'string' ? value.trim() : '';
      if (name && name.length <= 120 && !names.includes(name)) names.push(name);
      if (names.length >= 200) break;
    }
    names.sort((a, b) => a.localeCompare(b));
    if (!names.length) return { ok: false, error: '服务返回了空模型列表；可手动填写模型名，或确认接口支持 /models。' };
    return { ok: true, models: names, count: names.length };
  } catch (err) {
    if (err && err.name === 'AbortError') return { ok: false, error: '拉取模型列表超时（8 秒），当前配置未改变。' };
    return { ok: false, error: '无法连接模型服务拉取列表，当前配置未改变。' };
  } finally {
    clearTimeout(timer);
  }
}

function normalizeUsage(raw) {
  if (!raw || typeof raw !== 'object') return { known: false, inputTokens: null, outputTokens: null, totalTokens: null };
  const pick = (a, b) => (Number.isFinite(Number(a)) ? Number(a) : (Number.isFinite(Number(b)) ? Number(b) : null));
  const inputTokens = pick(raw.prompt_tokens, raw.input_tokens);
  const outputTokens = pick(raw.completion_tokens, raw.output_tokens);
  if (inputTokens == null || outputTokens == null || inputTokens < 0 || outputTokens < 0) {
    return { known: false, inputTokens: null, outputTokens: null, totalTokens: null };
  }
  return { known: true, inputTokens, outputTokens, totalTokens: pick(raw.total_tokens, inputTokens + outputTokens) };
}

async function callChat({ messages, json = false, stream = false, temperature = 0.3, maxTokens = 4096, onDelta = null, onUsage = null, signal = null, timeoutMs = 180000, overrideConfig = null }) {
  const cfg = overrideConfig || config;
  if (!cfg || !cfg.apiKey) {
    const err = new Error('NO_KEY');
    err.code = 'NO_KEY';
    throw err;
  }
  const base = normalizeBase(cfg.apiBase);
  if (!/^https?:\/\//i.test(base)) {
    const err = new Error('接口地址必须以 http:// 或 https:// 开头。');
    err.code = 'INVALID_URL';
    throw err;
  }
  const endpoint = chatEndpoint(base);
  const body = {
    model: cfg.model,
    messages,
    temperature,
    max_tokens: maxTokens,
    stream: !!stream,
  };
  if (json) body.response_format = { type: 'json_object' };
  if (stream) body.stream_options = { include_usage: true };

  const internalController = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => internalController.abort();
  if (signal) {
    if (signal.aborted) internalController.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const effectiveTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 180000;
  const timeout = setTimeout(() => {
    timedOut = true;
    internalController.abort();
  }, effectiveTimeout);

  const cleanupSignal = () => {
    clearTimeout(timeout);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  };

  let res;
  try {
    res = await net.fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: internalController.signal,
    });
  } catch (err) {
    cleanupSignal();
    if (timedOut) {
      const e = new Error(`模型服务响应超时（${Math.round(effectiveTimeout / 1000)} 秒），请稍后重试。`);
      e.code = 'TIMEOUT';
      throw e;
    }
    if (err && (err.name === 'AbortError' || signal?.aborted)) {
      const e = new Error('已取消');
      e.code = 'ABORTED';
      throw e;
    }
    const e = new Error(`无法连接模型服务：${err?.message || err}`);
    e.code = 'NETWORK';
    throw e;
  }

  if (!res.ok) {
    cleanupSignal();
    const text = await res.text().catch(() => '');
    throw new Error(cleanApiError(res.status, text));
  }

  try {
    if (!stream) {
      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content || '';
      if (!content) throw new Error('模型返回了空内容，请重试。');
      if (onUsage) onUsage(normalizeUsage(data?.usage));
      return content;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';
    let usageRaw = null;
    const processChunk = (chunk) => {
      for (const line of chunk.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const j = JSON.parse(payload);
          if (j.usage && typeof j.usage === 'object') usageRaw = j.usage;
          const delta = j.choices?.[0]?.delta?.content || '';
          if (delta) {
            full += delta;
            if (onDelta) onDelta(delta);
          }
        } catch {
          /* ignore malformed keep-alive */
        }
      }
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      let idx;
      while ((idx = buffer.indexOf('\n\n')) >= 0) {
        const chunk = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        processChunk(chunk);
      }
    }
    const tail = (buffer + decoder.decode()).replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    if (tail) processChunk(tail);
    if (onUsage) onUsage(normalizeUsage(usageRaw));
    return full;
  } catch (err) {
    if (timedOut) {
      const e = new Error(`模型服务响应超时（${Math.round(effectiveTimeout / 1000)} 秒），请稍后重试。`);
      e.code = 'TIMEOUT';
      throw e;
    }
    if (err && (err.name === 'AbortError' || signal?.aborted)) {
      const e = new Error('已取消');
      e.code = 'ABORTED';
      throw e;
    }
    throw err;
  } finally {
    cleanupSignal();
  }
}

// ---------------------------------------------------------------------------
// OCR: Tesseract.js first (much better on code), Windows OCR as fallback
// ---------------------------------------------------------------------------
let tesseractWorkerPromise = null;
let ocrServer = null;

function tesseractLangPath() {
  return path.join(__dirname, 'ocr-lang').replace(/\\/g, '/');
}

// tesseract.js 在 Electron 主进程里会走浏览器分支，只接受 URL 形式的 langPath，
// 因此起一个只监听 127.0.0.1 的临时静态服务器来提供本地语言包。
function ensureOcrServer() {
  if (ocrServer) return Promise.resolve(ocrServer);
  return new Promise((resolve, reject) => {
    const baseDir = path.join(__dirname, 'ocr-lang');
    const server = http.createServer((req, res) => {
      try {
        const name = decodeURIComponent(String(req.url || '').split('?')[0]).replace(/^\/+/, '');
        if (!/^(?:eng|chi_sim)\.traineddata\.gz$/.test(name)) {
          res.writeHead(404);
          res.end();
          return;
        }
        const file = path.join(baseDir, name);
        const data = fs.readFileSync(file);
        res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Length': data.length });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end();
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      ocrServer = { server, base: `http://127.0.0.1:${port}` };
      resolve(ocrServer);
    });
  });
}

async function getTesseractWorker() {
  if (!tesseractWorkerPromise) {
    const cachePath = path.join(app.getPath('userData'), 'tesseract-cache');
    try {
      fs.mkdirSync(cachePath, { recursive: true });
    } catch {
      /* ignore */
    }
    tesseractWorkerPromise = (async () => {
      const local = await ensureOcrServer();
      const worker = await Tesseract.createWorker('eng+chi_sim', 1, {
        langPath: local.base,
        gzip: true,
        cachePath,
        logger: () => {},
        errorHandler: (err) => console.error('tesseract worker error', err),
      });
      await worker.setParameters({
        tessedit_pageseg_mode: '6',
        preserve_interword_spaces: '1',
      });
      return worker;
    })().catch((err) => {
      tesseractWorkerPromise = null;
      throw err;
    });
  }
  return tesseractWorkerPromise;
}

function cleanOcrTextMain(text) {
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
    .replace(/\u00a0/g, ' ');
  out = out.replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '$1');
  out = out.replace(/\s+([,;:)\]}]])/g, '$1');
  out = out.replace(/([,;])\s*/g, '$1 ');
  out = out.replace(/\s+([([{<])/g, '$1');
  out = out.replace(/([([{<])\s+/g, '$1');
  out = out.replace(/[ ]{2,}/g, ' ');
  return out.trimEnd();
}

function buildTesseractCode(data) {
  const lines = (data.lines || []).filter((l) => l && l.text && l.text.trim());
  if (!lines.length) return '';
  const asciiWords = [];
  for (const line of lines) {
    for (const word of line.words || []) {
      if (/^[\x20-\x7E]+$/.test(word.text || '')) asciiWords.push(word);
    }
  }
  const widths = asciiWords
    .map((w) => (w.bbox.x1 - w.bbox.x0) / Math.max(1, w.text.length))
    .filter((n) => n > 3)
    .sort((a, b) => a - b);
  let charW = widths.length ? Math.max(5, Math.min(30, widths[Math.floor(widths.length / 2)])) : 12;
  const baseX = Math.min(...lines.map((l) => l.bbox.x0));

  // 缩进推断：同一段代码的起始 x 往往落在几个固定档位上，取最小档位差作为一级缩进（默认 4 空格）
  const xs = Array.from(new Set(lines.map((l) => Math.round(l.bbox.x0)))).sort((a, b) => a - b);
  const diffs = xs.slice(1).map((x, i) => x - xs[i]).filter((d) => d > 4 && d < 200);
  if (diffs.length) {
    const step = Math.min(...diffs);
    if (step >= 8) charW = step / 4;
  }

  return lines
    .map((line) => {
      const text = cleanOcrTextMain(String(line.text || '').replace(/\n/g, '').trim());
      const indent = Math.max(0, Math.min(80, Math.round(Math.round((line.bbox.x0 - baseX) / charW) / 4) * 4));
      return ' '.repeat(indent) + text;
    })
    .join('\n');
}

async function runTesseract(imagePath) {
  const worker = await getTesseractWorker();
  const { data } = await worker.recognize(imagePath);
  const code = buildTesseractCode(data);
  if (!code.trim()) throw new Error('Tesseract 没有识别到文字');
  return { code, lines: (data.lines || []).length, confidence: data.confidence };
}

function ocrScriptPath() {
  if (app.isPackaged) {
    const unpacked = path.join(process.resourcesPath, 'app.asar.unpacked', 'scripts', 'ocr.ps1');
    if (fs.existsSync(unpacked)) return unpacked;
  }
  return path.join(__dirname, 'scripts', 'ocr.ps1');
}

function runOcr(imagePath) {
  return new Promise((resolve, reject) => {
    const outPath = path.join(os.tmpdir(), `codelens-ocr-${Date.now()}.json`);
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      ocrScriptPath(),
      '-ImagePath',
      imagePath,
      '-OutFile',
      outPath,
    ];
    execFile(ps, args, { timeout: 90000, windowsHide: true, maxBuffer: 1024 * 1024 * 8 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`截图识别失败：${(stderr || stdout || err.message || '').toString().trim().slice(0, 400)}`));
        return;
      }
      try {
        const data = JSON.parse(fs.readFileSync(outPath, 'utf8'));
        resolve(data);
      } catch (readErr) {
        reject(new Error('截图识别结果解析失败：' + readErr.message));
      } finally {
        fs.unlink(outPath, () => {});
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Local code execution (Day 4–5)
// 主进程是唯一的执行入口；渲染进程只能提交「语言 + 代码 + stdin」，
// 不能指定可执行文件、参数、工作目录或文件路径。
// ---------------------------------------------------------------------------
const RUN_MAX_CODE_CHARS = 200000;
const RUN_MAX_INPUT_CHARS = 100000;
const RUN_HARD_TIMEOUT_MS = 8000;
const RUN_MAX_OUTPUT_BYTES = 64 * 1024;
const RUN_KILL_GRACE_MS = 2000;
const RUN_MAX_ACTIVE = 3;
const RUN_SUPPORTED = ['python', 'javascript'];
const RUN_REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const activeRuns = new Map();
let autoRunId = 0;
let pythonRuntimePromise = null;

function execFileCapture(command, args, options) {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      Object.assign({ windowsHide: true, timeout: 3000, maxBuffer: 1024 * 1024 }, options || {}),
      (err, stdout, stderr) => {
        if (err) reject(err);
        else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    );
  });
}

let pythonRuntimeCache = null;

function detectPythonRuntime() {
  if (pythonRuntimeCache) return Promise.resolve(pythonRuntimeCache);
  if (pythonRuntimePromise) return pythonRuntimePromise;
  pythonRuntimePromise = (async () => {
    const candidates = [
      { command: 'python', prefixArgs: [] },
      { command: 'py', prefixArgs: ['-3'] },
      { command: 'python3', prefixArgs: [] },
    ];
    for (const candidate of candidates) {
      try {
        const { stdout, stderr } = await execFileCapture(candidate.command, candidate.prefixArgs.concat('--version'));
        const text = (stdout + ' ' + stderr).trim();
        const match = /Python\s+(\d+)\.(\d+)(?:\.(\d+))?/i.exec(text);
        if (match && Number(match[1]) === 3) {
          pythonRuntimeCache = {
            command: candidate.command,
            prefixArgs: candidate.prefixArgs,
            version: `${match[1]}.${match[2]}${match[3] ? '.' + match[3] : ''}`,
          };
          return pythonRuntimeCache;
        }
      } catch {
        // 尝试下一个候选；缺少运行时不是异常页面，而是明确的不可用状态。
      }
    }
    return null;
  })().finally(() => {
    pythonRuntimePromise = null;
  });
  return pythonRuntimePromise;
}

function terminateRunProcess(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      // Windows 的 child.kill() 只结束直接子进程；/T 连同它启动的子进程一起结束。
      const killer = execFile(
        'taskkill',
        ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true, timeout: RUN_KILL_GRACE_MS },
        (err) => {
          if (err && !child.killed) {
            try { child.kill('SIGKILL'); } catch {}
          }
        }
      );
      if (killer && typeof killer.on === 'function') killer.on('error', () => {});
    } catch {
      try { child.kill('SIGKILL'); } catch {}
    }
  } else {
    try { child.kill('SIGKILL'); } catch {}
  }
}

function cleanupRunDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 });
  } catch {
    // 临时目录清理失败不能掩盖执行结果。
  }
}

// 每个输出通道独立限额。达到上限后继续读取并丢弃后续字节，避免子进程
// 因管道写满而阻塞；最终结果明确携带截断标记，绝不把截断内容当作完整输出。
function createRunOutputCollector(limitBytes) {
  const chunks = [];
  let kept = 0;
  let truncated = false;
  return {
    push(chunk) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (!bytes.length) return;
      if (kept >= limitBytes) {
        truncated = true;
        return;
      }
      const room = limitBytes - kept;
      if (bytes.length > room) {
        chunks.push(bytes.subarray(0, room));
        kept += room;
        truncated = true;
      } else {
        chunks.push(bytes);
        kept += bytes.length;
      }
    },
    text() {
      return decodeRunOutput(Buffer.concat(chunks, kept), truncated);
    },
    get truncated() {
      return truncated;
    },
  };
}

// 截断点可能正好落在多字节 UTF-8 字符中间；去掉末尾不完整的序列，
// 不把一个正常汉字误显示成替换符。
function decodeRunOutput(buffer, cut) {
  if (!cut) return buffer.toString('utf8');
  let end = buffer.length;
  let start = end - 1;
  while (start >= 0 && end - start < 4 && (buffer[start] & 0xC0) === 0x80) start--;
  if (start >= 0) {
    const lead = buffer[start];
    const expected = lead < 0x80 ? 1 : lead >= 0xF0 ? 4 : lead >= 0xE0 ? 3 : lead >= 0xC0 ? 2 : 1;
    if (expected > 1 && end - start < expected) end = start;
  }
  return buffer.subarray(0, end).toString('utf8');
}

function cancelledRunResult(message, extra) {
  return Object.assign({ ok: false, code: 'CANCELLED', message }, extra || {});
}

function cancelRunRequest(requestId) {
  if (typeof requestId !== 'string' || !requestId) {
    return { ok: false, code: 'INVALID_REQUEST', message: '取消请求无效：缺少运行标识。' };
  }
  const entry = activeRuns.get(requestId);
  if (!entry || entry.settled) {
    return { ok: false, code: 'NOT_RUNNING', message: '这次运行已经结束，无需停止。' };
  }
  entry.cancelled = true;
  if (typeof entry.abort === 'function') entry.abort('cancel');
  return { ok: true, message: '已请求停止本地运行。' };
}

async function runUserCode(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  if (typeof p.language !== 'string' || typeof p.code !== 'string') {
    return { ok: false, code: 'INVALID_REQUEST', message: '运行请求无效：缺少语言或代码。' };
  }
  const suppliedRequestId = p.requestId == null ? '' : p.requestId;
  if (suppliedRequestId && (typeof suppliedRequestId !== 'string' || !RUN_REQUEST_ID_RE.test(suppliedRequestId))) {
    return { ok: false, code: 'INVALID_REQUEST', message: '运行请求无效：运行标识格式不正确。' };
  }
  if (suppliedRequestId && activeRuns.has(suppliedRequestId)) {
    return { ok: false, code: 'RUN_IN_PROGRESS', message: '这次运行仍在进行中，请先停止或等待它结束。' };
  }
  if (activeRuns.size >= RUN_MAX_ACTIVE) {
    return {
      ok: false,
      code: 'TOO_MANY_RUNS',
      message: `同时进行的本地运行已达上限（${RUN_MAX_ACTIVE} 个），请稍后再试。`,
    };
  }
  const runKey = suppliedRequestId || `auto-${Date.now().toString(36)}-${++autoRunId}`;
  const entry = { key: runKey, cancelled: false, timedOut: false, settled: false, child: null, abort: null };
  activeRuns.set(runKey, entry);
  try {
    return await runUserCodeInner(p, entry);
  } finally {
    entry.settled = true;
    if (activeRuns.get(runKey) === entry) activeRuns.delete(runKey);
  }
}

async function runUserCodeInner(p, entry) {
  if (!RUN_SUPPORTED.includes(p.language)) {
    return {
      ok: false,
      code: 'UNSUPPORTED_LANGUAGE',
      message: '当前语言暂不支持真实运行。目前仅支持 Python 和 JavaScript；仍可使用讲解与调试演示。',
    };
  }
  if (!p.code.trim()) {
    return { ok: false, code: 'EMPTY_CODE', message: '编辑器里还没有可运行的代码。' };
  }
  if (p.code.length > RUN_MAX_CODE_CHARS) {
    return {
      ok: false,
      code: 'CODE_TOO_LARGE',
      message: `代码共有 ${p.code.length} 个字符，超过 ${RUN_MAX_CODE_CHARS} 字符上限；本次没有执行。请缩减后再运行。`,
    };
  }
  const input = p.input == null ? '' : p.input;
  if (typeof input !== 'string') {
    return { ok: false, code: 'INVALID_REQUEST', message: '标准输入必须是文本。' };
  }
  if (input.length > RUN_MAX_INPUT_CHARS) {
    return {
      ok: false,
      code: 'INPUT_TOO_LARGE',
      message: `标准输入共有 ${input.length} 个字符，超过 ${RUN_MAX_INPUT_CHARS} 字符上限；本次没有执行。请缩减后再运行。`,
    };
  }
  if (entry.cancelled) return cancelledRunResult('运行已取消。');

  let runtime;
  if (p.language === 'python') {
    const python = await detectPythonRuntime();
    if (entry.cancelled) return cancelledRunResult('运行已取消。');
    if (!python) {
      return {
        ok: false,
        code: 'RUNTIME_UNAVAILABLE',
        message: '未检测到本地 Python 3 运行时。请安装 Python 3 后重试；本次没有执行代码。',
      };
    }
    runtime = {
      label: 'Python',
      version: python.version,
      command: python.command,
      prefixArgs: python.prefixArgs,
      extension: '.py',
    };
  } else {
    runtime = {
      label: 'Node.js',
      version: process.versions.node,
      command: process.execPath,
      prefixArgs: [],
      extension: '.js',
    };
  }
  if (entry.cancelled) return cancelledRunResult('运行已取消。');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-run-'));
  const sourceFile = path.join(dir, 'main' + runtime.extension);
  try {
    fs.writeFileSync(sourceFile, p.code, 'utf8');
    const args = p.language === 'python'
      ? runtime.prefixArgs.concat(['-I', '-u', '-X', 'utf8', sourceFile])
      : runtime.prefixArgs.concat([sourceFile]);
    const env = Object.assign({}, process.env, p.language === 'python'
      ? { PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
      : { ELECTRON_RUN_AS_NODE: '1' });
    const startedAt = Date.now();
    return await new Promise((resolve) => {
      let settled = false;
      let timer = null;
      let child = null;
      const stdoutCollector = createRunOutputCollector(RUN_MAX_OUTPUT_BYTES);
      const stderrCollector = createRunOutputCollector(RUN_MAX_OUTPUT_BYTES);
      const finish = (result) => {
        if (settled) return;
        settled = true;
        entry.settled = true;
        if (timer) clearTimeout(timer);
        cleanupRunDir(dir);
        resolve(result);
      };
      const base = () => ({
        runtime: { language: p.language, label: runtime.label, version: runtime.version },
        durationMs: Date.now() - startedAt,
        stdout: stdoutCollector.text(),
        stderr: stderrCollector.text(),
        stdoutTruncated: stdoutCollector.truncated,
        stderrTruncated: stderrCollector.truncated,
      });
      const finishInterrupted = (reason) => {
        if (settled) return;
        if (reason === 'timeout') {
          finish(Object.assign(base(), {
            ok: false,
            code: 'TIMEOUT',
            message: `运行超过 ${RUN_HARD_TIMEOUT_MS / 1000} 秒，已终止本地进程及子进程。`,
          }));
        } else {
          finish(Object.assign(base(), cancelledRunResult('运行已取消；以下为停止前已捕获的输出。')));
        }
      };
      let graceTimer = null;
      const abortRun = (reason) => {
        if (settled) return;
        if (reason === 'timeout') entry.timedOut = true;
        else entry.cancelled = true;
        terminateRunProcess(child);
        if (!graceTimer) {
          // 正常由 taskkill/SIGKILL 触发 close；万一系统迟迟不回报退出，
          // 也在有限时间内结束请求并明确标记为超时/取消，绝不让界面永久卡住。
          graceTimer = setTimeout(() => {
            if (settled) return;
            try { if (child) child.kill('SIGKILL'); } catch {}
            finishInterrupted(entry.timedOut ? 'timeout' : 'cancel');
          }, RUN_KILL_GRACE_MS);
        }
      };
      try {
        child = spawn(runtime.command, args, {
          cwd: dir,
          env,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (err) {
        finish({ ok: false, code: 'RUN_FAILED', message: '无法启动本地运行时：' + (err && err.message ? err.message : '未知错误') });
        return;
      }
      entry.child = child;
      entry.abort = abortRun;
      child.stdout.on('data', (chunk) => stdoutCollector.push(chunk));
      child.stderr.on('data', (chunk) => stderrCollector.push(chunk));
      child.stdin.on('error', () => {});
      child.on('error', (err) => {
        finish({ ok: false, code: 'RUN_FAILED', message: '无法启动本地运行时：' + (err && err.message ? err.message : '未知错误') });
      });
      child.on('close', (exitCode, signal) => {
        if (entry.timedOut) {
          finishInterrupted('timeout');
          return;
        }
        if (entry.cancelled) {
          finishInterrupted('cancel');
          return;
        }
        finish(Object.assign(base(), {
          ok: true,
          exitCode: typeof exitCode === 'number' ? exitCode : -1,
          signal: signal || '',
        }));
      });
      timer = setTimeout(() => {
        if (!settled && !entry.cancelled) abortRun('timeout');
      }, RUN_HARD_TIMEOUT_MS);
      if (entry.cancelled) abortRun('cancel');
      try { child.stdin.end(input, 'utf8'); } catch {}
    });
  } catch (err) {
    cleanupRunDir(dir);
    return { ok: false, code: 'RUN_FAILED', message: '运行准备失败：' + (err && err.message ? err.message : '未知错误') };
  }
}

// ---------------------------------------------------------------------------
// Python real trace (Day 6)
// The renderer submits only Python source + optional stdin. The real Python
// process runs the program under scripts/py-trace.py; events come from
// sys.settrace, never from the AI or a static simulation.
// ---------------------------------------------------------------------------
function pythonTraceScriptPath() {
  if (app.isPackaged) {
    const unpacked = path.join(process.resourcesPath, 'app.asar.unpacked', 'scripts', 'py-trace.py');
    if (fs.existsSync(unpacked)) return unpacked;
  }
  return path.join(__dirname, 'scripts', 'py-trace.py');
}

function javascriptTraceScriptPath() {
  if (app.isPackaged) {
    const unpacked = path.join(process.resourcesPath, 'app.asar.unpacked', 'scripts', 'js-trace.js');
    if (fs.existsSync(unpacked)) return unpacked;
  }
  return path.join(__dirname, 'scripts', 'js-trace.js');
}

async function runPythonTrace(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  if (p.language !== 'python') {
    return { ok: false, code: 'UNSUPPORTED_LANGUAGE', message: '真实轨迹目前仅支持 Python；本次没有执行代码。', steps: [] };
  }
  if (typeof p.code !== 'string' || !p.code.trim()) {
    return { ok: false, code: 'EMPTY_CODE', message: '编辑器里还没有可追踪的 Python 代码。', steps: [] };
  }
  if (p.code.length > RUN_MAX_CODE_CHARS) {
    return { ok: false, code: 'CODE_TOO_LARGE', message: `代码超过 ${RUN_MAX_CODE_CHARS} 字符上限；本次没有执行，也没有生成调试步骤。`, steps: [] };
  }
  const input = p.input == null ? '' : p.input;
  if (typeof input !== 'string') {
    return { ok: false, code: 'INVALID_REQUEST', message: '标准输入必须是文本。', steps: [] };
  }
  if (input.length > RUN_MAX_INPUT_CHARS) {
    return { ok: false, code: 'INPUT_TOO_LARGE', message: `标准输入超过 ${RUN_MAX_INPUT_CHARS} 字符上限；本次没有执行，也没有生成调试步骤。`, steps: [] };
  }
  const python = await detectPythonRuntime();
  if (!python) {
    return { ok: false, code: 'RUNTIME_UNAVAILABLE', message: '未检测到本地 Python 3 运行时。安装 Python 后重试；本次没有执行，也没有生成调试步骤。', steps: [] };
  }
  const script = pythonTraceScriptPath();
  if (!fs.existsSync(script)) {
    return { ok: false, code: 'TRACE_HELPER_MISSING', message: '找不到本地 Python 轨迹采集器；本次没有执行，也没有生成调试步骤。', steps: [] };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-trace-'));
  const sourceFile = path.join(dir, 'main.py');
  const traceFile = path.join(dir, 'trace.json');
  fs.writeFileSync(sourceFile, p.code, 'utf8');
  const startedAt = Date.now();
  return await new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let graceTimer = null;
    let child = null;
    let timer = null;
    const stdoutCollector = createRunOutputCollector(RUN_MAX_OUTPUT_BYTES);
    const stderrCollector = createRunOutputCollector(RUN_MAX_OUTPUT_BYTES);
    const runtime = { language: 'python', label: 'Python', version: python.version };
    const base = () => ({
      runtime,
      durationMs: Date.now() - startedAt,
      stdout: stdoutCollector.text(),
      stderr: stderrCollector.text(),
      stdoutTruncated: stdoutCollector.truncated,
      stderrTruncated: stderrCollector.truncated,
    });
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      cleanupRunDir(dir);
      resolve(result);
    };
    const failed = (code, message, extra) => finish(Object.assign(base(), {
      ok: false, code, message, steps: [], ...(extra || {}),
    }));
    try {
      child = spawn(python.command, python.prefixArgs.concat(['-I', '-u', '-X', 'utf8', script, sourceFile, traceFile]), {
        cwd: dir,
        env: Object.assign({}, process.env, { PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }),
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      failed('TRACE_FAILED', '无法启动 Python 真实运行：' + (err && err.message ? err.message : '未知错误'));
      return;
    }
    child.stdout.on('data', (chunk) => stdoutCollector.push(chunk));
    child.stderr.on('data', (chunk) => stderrCollector.push(chunk));
    child.stdin.on('error', () => {});
    child.on('error', (err) => failed('TRACE_FAILED', '无法启动 Python 真实运行：' + (err && err.message ? err.message : '未知错误')));
    child.on('close', (exitCode) => {
      if (timedOut) {
        failed('TIMEOUT', `真实轨迹运行超过 ${RUN_HARD_TIMEOUT_MS / 1000} 秒，已终止 Python 进程；未生成调试步骤。`);
        return;
      }
      let trace = null;
      try {
        trace = JSON.parse(fs.readFileSync(traceFile, 'utf8'));
      } catch {
        trace = null;
      }
      if (!trace) {
        failed('TRACE_UNAVAILABLE', `Python 进程结束（退出码 ${exitCode}），但没有返回可读取的轨迹；未生成调试步骤。`);
        return;
      }
      if (exitCode !== 0 || trace.ok !== true) {
        const err = trace.error || {};
        const statement = err.type ? `${err.type}: ${err.message}` : `退出码 ${exitCode}`;
        failed('TRACE_EXECUTION_FAILED', '真实运行失败：' + statement, {
          exitCode: typeof exitCode === 'number' ? exitCode : -1,
          error: { type: err.type || 'RuntimeError', message: err.message || statement, line: err.line || null },
        });
        return;
      }
      const steps = Array.isArray(trace.steps) ? trace.steps : [];
      if (!steps.length) {
        failed('NO_TRACE_EVENTS', 'Python 进程已结束，但没有记录到可展示的语句事件；不生成模拟步骤。', { exitCode: 0 });
        return;
      }
      // These events are written by the tracer, but retain a defensive shape
      // check because malformed trace data must never become fake UI steps.
      const valid = steps.every((s) => s && Number.isInteger(s.line) && s.line > 0 && typeof s.title === 'string');
      if (!valid) {
        failed('TRACE_INVALID', '轨迹数据格式无效，无法确认步骤来源；不显示可能误导的调试步骤。', { exitCode: 0 });
        return;
      }
      finish(Object.assign(base(), {
        ok: true,
        code: 'TRACE_OK',
        exitCode: typeof exitCode === 'number' ? exitCode : 0,
        traceTruncated: trace.truncated === true,
        steps,
      }));
    });
    timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      terminateRunProcess(child);
      graceTimer = setTimeout(() => {
        if (settled) return;
        try { if (child) child.kill('SIGKILL'); } catch {}
        failed('TIMEOUT', `真实轨迹运行超过 ${RUN_HARD_TIMEOUT_MS / 1000} 秒，已终止 Python 进程；未生成调试步骤。`);
      }, RUN_KILL_GRACE_MS);
    }, RUN_HARD_TIMEOUT_MS);
    try { child.stdin.end(input, 'utf8'); } catch {}
  });
}

// ---------------------------------------------------------------------------
// JavaScript real trace (Day 7)
// Node's inspector pauses the actual child process at executable lines. The
// helper records those pauses and real debugger variable snapshots; it never
// asks the AI to invent values. The child runs with Electron-as-Node when the
// app itself is Electron, so no global Node installation is required.
// ---------------------------------------------------------------------------
async function runJavaScriptTrace(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  if (p.language !== 'javascript') {
    return { ok: false, code: 'UNSUPPORTED_LANGUAGE', message: 'JavaScript 真实轨迹只接受 JavaScript 代码；本次没有执行代码。', steps: [] };
  }
  if (typeof p.code !== 'string' || !p.code.trim()) {
    return { ok: false, code: 'EMPTY_CODE', message: '编辑器里还没有可追踪的 JavaScript 代码。', steps: [] };
  }
  if (p.code.length > RUN_MAX_CODE_CHARS) {
    return { ok: false, code: 'CODE_TOO_LARGE', message: `代码超过 ${RUN_MAX_CODE_CHARS} 字符上限；本次没有执行，也没有生成调试步骤。`, steps: [] };
  }
  const input = p.input == null ? '' : p.input;
  if (typeof input !== 'string') {
    return { ok: false, code: 'INVALID_REQUEST', message: '标准输入必须是文本。', steps: [] };
  }
  if (input.length > RUN_MAX_INPUT_CHARS) {
    return { ok: false, code: 'INPUT_TOO_LARGE', message: `标准输入超过 ${RUN_MAX_INPUT_CHARS} 字符上限；本次没有执行，也没有生成调试步骤。`, steps: [] };
  }
  const script = javascriptTraceScriptPath();
  if (!fs.existsSync(script)) {
    return { ok: false, code: 'TRACE_HELPER_MISSING', message: '找不到本地 JavaScript 轨迹采集器；本次没有执行，也没有生成调试步骤。', steps: [] };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-jstrace-'));
  const sourceFile = path.join(dir, 'main.js');
  const traceFile = path.join(dir, 'trace.json');
  const inputFile = path.join(dir, 'stdin.txt');
  fs.writeFileSync(sourceFile, p.code, 'utf8');
  fs.writeFileSync(inputFile, input, 'utf8');
  const startedAt = Date.now();
  return await new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let graceTimer = null;
    let child = null;
    let timer = null;
    const stdoutCollector = createRunOutputCollector(RUN_MAX_OUTPUT_BYTES);
    const stderrCollector = createRunOutputCollector(RUN_MAX_OUTPUT_BYTES);
    const runtime = { language: 'javascript', label: 'JavaScript', version: process.versions.node };
    const base = () => ({
      runtime,
      durationMs: Date.now() - startedAt,
      stdout: stdoutCollector.text(),
      stderr: stderrCollector.text(),
      stdoutTruncated: stdoutCollector.truncated,
      stderrTruncated: stderrCollector.truncated,
    });
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      cleanupRunDir(dir);
      resolve(result);
    };
    const failed = (code, message, extra) => finish(Object.assign(base(), {
      ok: false, code, message, steps: [], ...(extra || {}),
    }));
    try {
      child = spawn(process.execPath, [script, sourceFile, traceFile, inputFile], {
        cwd: dir,
        env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '', ELECTRON_NO_ATTACH_CONSOLE: '1' }),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      failed('TRACE_FAILED', '无法启动 JavaScript 真实运行：' + (err && err.message ? err.message : '未知错误'));
      return;
    }
    child.stdout.on('data', (chunk) => stdoutCollector.push(chunk));
    child.stderr.on('data', (chunk) => stderrCollector.push(chunk));
    child.on('error', (err) => failed('TRACE_FAILED', '无法启动 JavaScript 真实运行：' + (err && err.message ? err.message : '未知错误')));
    child.on('close', (exitCode) => {
      if (timedOut) {
        failed('TIMEOUT', `真实轨迹运行超过 ${RUN_HARD_TIMEOUT_MS / 1000} 秒，已终止 JavaScript 进程；未生成调试步骤。`);
        return;
      }
      let trace = null;
      try { trace = JSON.parse(fs.readFileSync(traceFile, 'utf8')); }
      catch { trace = null; }
      if (!trace) {
        failed('TRACE_UNAVAILABLE', `JavaScript 进程结束（退出码 ${exitCode}），但没有返回可读取的轨迹；未生成调试步骤。`);
        return;
      }
      if (exitCode !== 0 || trace.ok !== true) {
        const err = trace.error || {};
        const statement = err.type ? `${err.type}: ${err.message}` : `退出码 ${exitCode}`;
        failed('TRACE_EXECUTION_FAILED', '真实运行失败：' + statement, {
          exitCode: typeof exitCode === 'number' ? exitCode : -1,
          stdout: trace.stdout || stdoutCollector.text(),
          stderr: trace.stderr || stderrCollector.text(),
          error: { type: err.type || 'RuntimeError', message: err.message || statement, line: err.line || null },
        });
        return;
      }
      const steps = Array.isArray(trace.steps) ? trace.steps : [];
      if (!steps.length) {
        failed('NO_TRACE_EVENTS', 'JavaScript 进程已结束，但没有记录到可展示的语句事件；不生成模拟步骤。', { exitCode: 0 });
        return;
      }
      const valid = steps.every((s) => s && Number.isInteger(s.line) && s.line > 0 && typeof s.title === 'string');
      if (!valid) {
        failed('TRACE_INVALID', '轨迹数据格式无效，无法确认步骤来源；不显示可能误导的调试步骤。', { exitCode: 0 });
        return;
      }
      finish(Object.assign(base(), {
        ok: true,
        code: 'TRACE_OK',
        stdout: trace.stdout != null ? trace.stdout : stdoutCollector.text(),
        stderr: trace.stderr != null ? trace.stderr : stderrCollector.text(),
        exitCode: typeof exitCode === 'number' ? exitCode : 0,
        traceTruncated: trace.truncated === true,
        steps,
      }));
    });
    timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      terminateRunProcess(child);
      graceTimer = setTimeout(() => {
        if (settled) return;
        try { if (child) child.kill('SIGKILL'); } catch {}
        failed('TIMEOUT', `真实轨迹运行超过 ${RUN_HARD_TIMEOUT_MS / 1000} 秒，已终止 JavaScript 进程；未生成调试步骤。`);
      }, RUN_KILL_GRACE_MS);
    }, RUN_HARD_TIMEOUT_MS);
  });
}

// ---------------------------------------------------------------------------
// Local tests (Day 8)
// The renderer submits source + explicit local cases. The first supported
// language is Python; each case runs in a fresh namespace against the same
// source, and lines are collected only from real interpreter trace events.
// Nothing here calls AI, rewrites the editor, or changes run/trace state.
// ---------------------------------------------------------------------------
const TEST_SUPPORTED = ['python'];
const TEST_MAX_CASES = 50;
const TEST_MAX_CONFIG_CHARS = 120000;
const TEST_TIMEOUT_MS = 12000;
const TEST_MAX_ACTIVE = 2;
let activeTestRuns = 0;

function pythonTestRunnerPath() {
  if (app.isPackaged) {
    const unpacked = path.join(process.resourcesPath, 'app.asar.unpacked', 'scripts', 'py-test-runner.py');
    if (fs.existsSync(unpacked)) return unpacked;
  }
  return path.join(__dirname, 'scripts', 'py-test-runner.py');
}

function validateLocalTestPayload(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  if (typeof p.language !== 'string' || typeof p.code !== 'string' || !Array.isArray(p.tests)) {
    return { error: { ok: false, code: 'INVALID_REQUEST', message: '测试请求无效：需要语言、代码和测试用例数组。' } };
  }
  if (!TEST_SUPPORTED.includes(p.language)) {
    return { error: { ok: false, code: 'UNSUPPORTED_LANGUAGE', message: '本地测试暂只支持 Python；本次没有执行任何测试。' } };
  }
  if (!p.code.trim()) return { error: { ok: false, code: 'EMPTY_CODE', message: '编辑器里还没有可测试的代码。' } };
  if (p.code.length > RUN_MAX_CODE_CHARS) {
    return { error: { ok: false, code: 'CODE_TOO_LARGE', message: `代码超过 ${RUN_MAX_CODE_CHARS} 字符上限；本次没有执行测试。` } };
  }
  if (!p.tests.length || p.tests.length > TEST_MAX_CASES) {
    return { error: { ok: false, code: 'INVALID_TESTS', message: `请提供 1 到 ${TEST_MAX_CASES} 条测试用例。` } };
  }
  const tests = [];
  for (let i = 0; i < p.tests.length; i++) {
    const t = p.tests[i];
    if (!t || typeof t !== 'object' || typeof t.name !== 'string' || typeof t.expression !== 'string' ||
        !t.name.trim() || !t.expression.trim() || !Object.prototype.hasOwnProperty.call(t, 'expected')) {
      return { error: { ok: false, code: 'INVALID_TESTS', message: `第 ${i + 1} 条用例无效：需要名称、表达式和期望值（expected）。` } };
    }
    if (t.name.length > 100 || t.expression.length > 2000) {
      return { error: { ok: false, code: 'INVALID_TESTS', message: `第 ${i + 1} 条用例过长：名称最多 100 字，表达式最多 2000 字。` } };
    }
    tests.push({ name: t.name.trim(), expression: t.expression.trim(), expected: t.expected });
  }
  let serialized;
  try { serialized = JSON.stringify({ language: p.language, code: p.code, tests }); } catch {
    return { error: { ok: false, code: 'INVALID_TESTS', message: '测试用例的期望值必须是可序列化的 JSON 值。' } };
  }
  if (serialized.length > TEST_MAX_CONFIG_CHARS) {
    return { error: { ok: false, code: 'TESTS_TOO_LARGE', message: `测试配置超过 ${TEST_MAX_CONFIG_CHARS} 字符上限；本次没有执行测试。` } };
  }
  return { language: p.language, code: p.code, tests };
}

async function runLocalTests(payload) {
  const validated = validateLocalTestPayload(payload);
  if (validated.error) return validated.error;
  if (activeTestRuns >= TEST_MAX_ACTIVE) {
    return { ok: false, code: 'TOO_MANY_TEST_RUNS', message: `同时进行的本地测试已达上限（${TEST_MAX_ACTIVE} 个），请稍后再试。` };
  }
  activeTestRuns += 1;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-test-'));
  const configPath = path.join(dir, 'tests-input.json');
  const resultPath = path.join(dir, 'tests-result.json');
  try {
    const python = await detectPythonRuntime();
    if (!python) {
      return { ok: false, code: 'RUNTIME_UNAVAILABLE', message: '未检测到本地 Python 3 运行时。请安装 Python 3 后重试；本次没有执行测试。' };
    }
    fs.writeFileSync(configPath, JSON.stringify(validated), 'utf8');
    const startedAt = Date.now();
    const outcome = await new Promise((resolve) => {
      let child = null;
      let settled = false;
      let timedOut = false;
      let graceTimer = null;
      let timer = null;
      const stdout = createRunOutputCollector(RUN_MAX_OUTPUT_BYTES);
      const stderr = createRunOutputCollector(RUN_MAX_OUTPUT_BYTES);
      const finish = (value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (graceTimer) clearTimeout(graceTimer);
        resolve(value);
      };
      const timeoutResult = () => ({
        ok: false,
        code: 'TEST_TIMEOUT',
        message: `本地测试运行超过 ${TEST_TIMEOUT_MS / 1000} 秒，已终止测试进程；没有得到完整结果。`,
        stdout: stdout.text(), stderr: stderr.text(),
      });
      try {
        child = spawn(python.command, python.prefixArgs.concat(['-I', '-u', '-X', 'utf8', pythonTestRunnerPath(), configPath, resultPath]), {
          cwd: dir,
          env: Object.assign({}, process.env, { PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }),
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        finish({ ok: false, code: 'TEST_RUN_FAILED', message: '无法启动本地测试：' + (err && err.message ? err.message : '未知错误') });
        return;
      }
      child.stdout.on('data', (chunk) => stdout.push(chunk));
      child.stderr.on('data', (chunk) => stderr.push(chunk));
      child.on('error', (err) => {
        finish({ ok: false, code: 'TEST_RUN_FAILED', message: '无法启动本地测试：' + (err && err.message ? err.message : '未知错误') });
      });
      child.on('close', (exitCode) => {
        if (timedOut) {
          finish(timeoutResult());
          return;
        }
        let data = null;
        try { data = JSON.parse(fs.readFileSync(resultPath, 'utf8')); } catch { /* 下方统一报错 */ }
        if (!data || typeof data !== 'object') {
          finish({
            ok: false, code: 'TEST_RUN_FAILED',
            message: `本地测试没有返回可读取的结果（退出码 ${typeof exitCode === 'number' ? exitCode : -1}）。`,
            exitCode: typeof exitCode === 'number' ? exitCode : -1,
            stdout: stdout.text(), stderr: stderr.text(),
          });
          return;
        }
        if (data.ok !== true) {
          finish({
            ok: false,
            code: typeof data.code === 'string' ? data.code : 'TEST_RUN_FAILED',
            message: typeof data.message === 'string' ? data.message : '本地测试运行失败。',
            exitCode: typeof exitCode === 'number' ? exitCode : -1,
          });
          return;
        }
        if (!Array.isArray(data.results) || !Array.isArray(data.coveredLines) || !Array.isArray(data.executableLines)) {
          finish({ ok: false, code: 'TEST_RUN_FAILED', message: '本地测试结果格式无效，未采用不可信的部分结果。' });
          return;
        }
        const covered = data.coveredLines.filter((n) => Number.isInteger(n) && n > 0);
        const executable = data.executableLines.filter((n) => Number.isInteger(n) && n > 0);
        const uncovered = executable.filter((n) => !covered.includes(n));
        finish({
          ok: true,
          language: 'python',
          runtime: { label: 'Python', version: python.version },
          results: data.results,
          coveredLines: covered,
          executableLines: executable,
          uncoveredLines: uncovered,
          exitCode: typeof exitCode === 'number' ? exitCode : 1,
          durationMs: Date.now() - startedAt,
        });
      });
      timer = setTimeout(() => {
        if (settled || timedOut) return;
        timedOut = true;
        terminateRunProcess(child);
        graceTimer = setTimeout(() => finish(timeoutResult()), RUN_KILL_GRACE_MS);
      }, TEST_TIMEOUT_MS);
    });
    return outcome;
  } finally {
    activeTestRuns -= 1;
    cleanupRunDir(dir);
  }
}

// ---------------------------------------------------------------------------
// D17 / D18 · read-only multi-file project import
// Nothing here writes project files. ZIPs are unpacked in memory only.
// ---------------------------------------------------------------------------
const PROJECT_LIMITS = { maxFiles: 200, maxFileBytes: 200000, maxTotalBytes: 2000000, maxZipBytes: 20000000, maxZipEntries: 400 };
const PROJECT_EXT_LANG = {
  '.py': 'python', '.pyw': 'python',
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript',
  '.ts': 'typescript', '.tsx': 'typescript',
  '.java': 'java', '.c': 'c', '.h': 'c', '.cpp': 'cpp', '.cc': 'cpp', '.cxx': 'cpp', '.hpp': 'cpp', '.hh': 'cpp',
  '.cs': 'csharp', '.go': 'go', '.rs': 'rust',
};
let currentProjectSummary = null;
function projectLanguage(name) { return PROJECT_EXT_LANG[path.extname(String(name || '')).toLowerCase()] || ''; }
function projectDecodeText(buffer) {
  if (buffer.includes(0)) return null;
  try {
    let text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return text;
  } catch { return null; }
}
function safeZipEntryName(rawName) {
  const name = String(rawName || '');
  if (!name || name.includes('\0') || /^[a-zA-Z]:/.test(name) || name.startsWith('/') || name.startsWith('\\')) return null;
  const normalized = name.replace(/\\/g, '/');
  const parts = normalized.split('/').filter((part) => part && part !== '.');
  if (!parts.length || parts.some((part) => part === '..')) return null;
  return parts.join('/');
}
function readZipProject(zipPath) {
  let buf;
  try { buf = fs.readFileSync(zipPath); } catch { return { ok: false, error: '无法读取 ZIP 文件，请确认路径与读取权限' }; }
  if (!buf.length) return { ok: false, error: 'ZIP 文件是空的' };
  if (buf.length > PROJECT_LIMITS.maxZipBytes) return { ok: false, error: 'ZIP 文件超过 20 MB 安全上限，未导入' };
  let eocd = -1;
  const stop = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= stop; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return { ok: false, error: 'ZIP 已损坏或不完整：找不到目录尾部' };
  if (buf.readUInt16LE(eocd + 4) !== 0 || buf.readUInt16LE(eocd + 6) !== 0) return { ok: false, error: '不支持分卷 ZIP，请重新压缩为单个文件' };
  const count = buf.readUInt16LE(eocd + 10);
  if (count === 0xffff) return { ok: false, error: '暂不支持 ZIP64 格式，请使用普通 ZIP' };
  if (!count) return { ok: false, error: 'ZIP 是空的，没有可导入的文件' };
  if (count > PROJECT_LIMITS.maxZipEntries) return { ok: false, error: 'ZIP 条目数超过安全上限，未导入' };
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > buf.length) return { ok: false, error: 'ZIP 已损坏或不完整：目录越出文件范围' };
  const entries = [];
  const seenNames = new Set();
  let cursor = cdOffset;
  for (let n = 0; n < count; n += 1) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== 0x02014b50) return { ok: false, error: 'ZIP 已损坏：中央目录无效' };
    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) return { ok: false, error: '暂不支持 ZIP64 格式，请使用普通 ZIP' };
    if (cursor + 46 + nameLen + extraLen + commentLen > buf.length) return { ok: false, error: 'ZIP 已损坏：文件名越界' };
    const rawName = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    const safeName = safeZipEntryName(rawName);
    const crc = buf.readUInt32LE(cursor + 16);
    if (!safeName || rawName.includes('\\')) return { ok: false, error: '已拒绝导入：ZIP 含越出项目根目录或可疑路径 ' + rawName.slice(0, 100) };
    if (seenNames.has(safeName)) return { ok: false, error: '已拒绝导入：ZIP 含重复文件路径 ' + safeName.slice(0, 100) };
    seenNames.add(safeName);
    entries.push({ rawName, name: safeName, isDir: /\/$/.test(rawName), flags, method, crc, compSize, uncompSize, localOffset });
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  if (entries.length !== count) return { ok: false, error: 'ZIP 已损坏：条目数量不一致' };
  const files = [], skipped = [];
  let totalBytes = 0;
  for (const entry of entries) {
    if (entry.isDir) continue;
    if (entry.flags & 1) { skipped.push({ name: entry.name, reason: '加密条目，未导入' }); continue; }
    if (entry.method !== 0 && entry.method !== 8) { skipped.push({ name: entry.name, reason: '不支持的压缩方式' }); continue; }
    if (entry.uncompSize > PROJECT_LIMITS.maxFileBytes) { skipped.push({ name: entry.name, reason: '单个文件超过安全大小上限' }); continue; }
    if (entry.compSize > buf.length) return { ok: false, error: '已拒绝导入：ZIP 条目的压缩大小异常' };
    const at = entry.localOffset;
    if (at + 30 > buf.length || buf.readUInt32LE(at) !== 0x04034b50) return { ok: false, error: 'ZIP 已损坏：本地文件头无效' };
    const localNameLen = buf.readUInt16LE(at + 26);
    const localExtraLen = buf.readUInt16LE(at + 28);
    const dataStart = at + 30 + localNameLen + localExtraLen;
    if (dataStart + entry.compSize > buf.length) return { ok: false, error: 'ZIP 已损坏：文件数据越界' };
    const compressed = buf.subarray(dataStart, dataStart + entry.compSize);
    let data;
    try {
      if (entry.method === 0) {
        if (entry.compSize !== entry.uncompSize) return { ok: false, error: 'ZIP 已损坏：未压缩条目的大小不一致' };
        data = Buffer.from(compressed);
      } else {
        data = zlib.inflateRawSync(compressed, { maxOutputLength: PROJECT_LIMITS.maxFileBytes + 1 });
      }
    } catch (err) {
      const tooLarge = err && (err.code === 'ERR_BUFFER_TOO_LARGE' || /larger than|buffer|output/i.test(String(err.message || '')));
      return { ok: false, error: tooLarge ? '已拒绝导入：ZIP 条目解压后超过安全上限（疑似压缩炸弹）' : 'ZIP 已损坏：无法解压条目' };
    }
    if (data.length > PROJECT_LIMITS.maxFileBytes) return { ok: false, error: '已拒绝导入：ZIP 条目解压后超过安全上限（疑似压缩炸弹）' };
    if (data.length !== entry.uncompSize) return { ok: false, error: 'ZIP 已损坏：解压长度与目录不一致' };
    if ((zlib.crc32(data) >>> 0) !== entry.crc) return { ok: false, error: 'ZIP 已损坏：条目校验和不一致' };
    totalBytes += data.length;
    if (totalBytes > PROJECT_LIMITS.maxTotalBytes) return { ok: false, error: '项目总内容超过 ' + PROJECT_LIMITS.maxTotalBytes + ' 字符的安全上限，未导入' };
    if (!projectLanguage(entry.name)) { skipped.push({ name: entry.name, reason: '不支持的文件类型' }); continue; }
    const code = projectDecodeText(data);
    if (code === null) { skipped.push({ name: entry.name, reason: '二进制或非 UTF-8 文本' }); continue; }
    if (files.length >= PROJECT_LIMITS.maxFiles) return { ok: false, error: '项目文件数超过 ' + PROJECT_LIMITS.maxFiles + ' 个的安全上限，未导入' };
    files.push({ path: entry.name, name: path.posix.basename(entry.name), lang: projectLanguage(entry.name), size: data.length, code });
  }
  if (!files.length) return { ok: false, error: 'ZIP 中没有可导入的支持文本文件' };
  return { ok: true, files: files.sort((a, b) => a.path.localeCompare(b.path)), skipped };
}
function readFileProject(filePaths) {
  const files = [], skipped = [];
  let totalBytes = 0;
  for (const raw of filePaths) {
    if (typeof raw !== 'string' || !raw) continue;
    const abs = path.resolve(raw);
    let stat;
    try { stat = fs.statSync(abs); } catch { skipped.push({ name: path.basename(abs), reason: '文件不可读取' }); continue; }
    if (!stat.isFile()) { skipped.push({ name: path.basename(abs), reason: '不是普通文件' }); continue; }
    if (!projectLanguage(abs)) { skipped.push({ name: path.basename(abs), reason: '不支持的文件类型' }); continue; }
    if (stat.size > PROJECT_LIMITS.maxFileBytes) { skipped.push({ name: path.basename(abs), reason: '单个文件超过安全大小上限' }); continue; }
    totalBytes += stat.size;
    if (totalBytes > PROJECT_LIMITS.maxTotalBytes) return { ok: false, error: '项目总内容超过 ' + PROJECT_LIMITS.maxTotalBytes + ' 字符的安全上限，未导入' };
    let buf;
    try { buf = fs.readFileSync(abs); } catch { skipped.push({ name: path.basename(abs), reason: '文件不可读取' }); continue; }
    const code = projectDecodeText(buf);
    if (code === null) { skipped.push({ name: path.basename(abs), reason: '二进制或非 UTF-8 文本' }); continue; }
    if (files.length >= PROJECT_LIMITS.maxFiles) return { ok: false, error: '项目文件数超过 ' + PROJECT_LIMITS.maxFiles + ' 个的安全上限，未导入' };
    files.push({ path: path.basename(abs), name: path.basename(abs), lang: projectLanguage(abs), size: buf.length, code });
  }
  if (!files.length) return { ok: false, error: '没有可导入的支持文本文件' };
  return { ok: true, files, skipped };
}
function readFolderProject(rootPath) {
  let root;
  try { root = fs.realpathSync(path.resolve(rootPath)); } catch { return { ok: false, error: '无法打开文件夹，请确认路径与读取权限' }; }
  if (!fs.statSync(root).isDirectory()) return { ok: false, error: '所选路径不是文件夹' };
  const files = [], skipped = [], queue = [''];
  let scanned = 0;
  while (queue.length) {
    const relDir = queue.shift();
    const absDir = relDir ? path.join(root, relDir) : root;
    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = relDir ? relDir + '/' + entry.name : entry.name;
      const abs = path.join(absDir, entry.name);
      if (entry.isSymbolicLink()) { skipped.push({ name: rel, reason: '符号链接未跟随' }); continue; }
      if (entry.isDirectory()) {
        if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'build') { skipped.push({ name: rel + '/', reason: '构建或依赖目录未导入' }); continue; }
        if (rel.split('/').length > 20) { skipped.push({ name: rel + '/', reason: '目录层级过深' }); continue; }
        queue.push(rel); continue;
      }
      if (!entry.isFile()) continue;
      scanned += 1;
      if (scanned > PROJECT_LIMITS.maxFiles * 10) return { ok: false, error: '文件夹内文件过多，超过扫描安全上限' };
      let real;
      try { real = fs.realpathSync(abs); } catch { skipped.push({ name: rel, reason: '无法解析文件路径' }); continue; }
      if (real !== root && !real.startsWith(root + path.sep)) { skipped.push({ name: rel, reason: '越出项目根目录的路径' }); continue; }
      if (!projectLanguage(rel)) { skipped.push({ name: rel, reason: '不支持的文件类型' }); continue; }
      let stat;
      try { stat = fs.statSync(real); } catch { skipped.push({ name: rel, reason: '文件不可读取' }); continue; }
      if (stat.size > PROJECT_LIMITS.maxFileBytes) { skipped.push({ name: rel, reason: '单个文件超过安全大小上限' }); continue; }
      const total = files.reduce((sum, file) => sum + file.size, 0) + stat.size;
      if (total > PROJECT_LIMITS.maxTotalBytes) return { ok: false, error: '项目总内容超过 ' + PROJECT_LIMITS.maxTotalBytes + ' 字符的安全上限，未导入' };
      let buf;
      try { buf = fs.readFileSync(real); } catch { skipped.push({ name: rel, reason: '文件不可读取' }); continue; }
      const code = projectDecodeText(buf);
      if (code === null) { skipped.push({ name: rel, reason: '二进制或非 UTF-8 文本' }); continue; }
      if (files.length >= PROJECT_LIMITS.maxFiles) return { ok: false, error: '项目文件数超过 ' + PROJECT_LIMITS.maxFiles + ' 个的安全上限，未导入' };
      files.push({ path: rel, name: entry.name, lang: projectLanguage(rel), size: buf.length, code });
    }
  }
  if (!files.length) return { ok: false, error: '文件夹中没有可导入的支持文本文件' };
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { ok: true, files, skipped };
}
function projectLoad(kind, input) {
  let result, name;
  const filePaths = Array.isArray(input) ? input : (typeof input === 'string' ? [input] : []);
  if (kind === 'folder') {
    name = path.basename(path.resolve(String(filePaths[0] || '')));
    result = readFolderProject(String(filePaths[0] || ''));
  } else if (kind === 'zip') {
    name = path.basename(String(filePaths[0] || ''));
    result = readZipProject(String(filePaths[0] || ''));
  } else {
    name = filePaths.length > 1 ? filePaths.length + ' 个文件' : path.basename(String(filePaths[0] || ''));
    result = readFileProject(filePaths);
  }
  if (!result.ok) return { ok: false, error: result.error };
  currentProjectSummary = { id: crypto.randomBytes(6).toString('hex'), kind, name, files: result.files.length, skipped: result.skipped.length };
  return {
    ok: true,
    project: { id: currentProjectSummary.id, kind, name, files: result.files, skipped: result.skipped, limits: { ...PROJECT_LIMITS }, skippedTotal: result.skipped.length },
  };
}
async function projectChoose(kind) {
  const options = kind === 'folder'
    ? { properties: ['openDirectory'], title: '选择代码项目文件夹' }
    : kind === 'zip'
      ? { properties: ['openFile'], title: '选择 ZIP 项目', filters: [{ name: 'ZIP', extensions: ['zip'] }] }
      : { properties: ['openFile', 'multiSelections'], title: '选择一个或多个代码文件' };
  const picked = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
  if (picked.canceled || !picked.filePaths || !picked.filePaths.length) return { ok: false, canceled: true, error: '已取消选择' };
  const result = kind === 'folder' ? projectLoad('folder', picked.filePaths[0]) : kind === 'zip' ? projectLoad('zip', picked.filePaths[0]) : projectLoad('files', picked.filePaths);
  if (result.ok) result.project.path = picked.filePaths[0];
  return result;
}
function projectCloseCurrent() { currentProjectSummary = null; return { ok: true }; }

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------
ipcMain.handle('run:info', async () => {
  const python = await detectPythonRuntime();
  return {
    supported: RUN_SUPPORTED.slice(),
    runtimes: {
      python: python ? { available: true, version: python.version } : { available: false, version: '' },
      javascript: { available: true, version: process.versions.node },
    },
    limits: {
      timeoutMs: RUN_HARD_TIMEOUT_MS,
      maxOutputBytes: RUN_MAX_OUTPUT_BYTES,
      maxCodeChars: RUN_MAX_CODE_CHARS,
      maxInputChars: RUN_MAX_INPUT_CHARS,
      maxActive: RUN_MAX_ACTIVE,
    },
  };
});

ipcMain.handle('run:execute', async (_evt, payload) => runUserCode(payload));
ipcMain.handle('run:cancel', async (_evt, requestId) => cancelRunRequest(requestId));
ipcMain.handle('trace:python', async (_evt, payload) => runPythonTrace(payload));
ipcMain.handle('trace:javascript', async (_evt, payload) => runJavaScriptTrace(payload));
ipcMain.handle('test:run', async (_evt, payload) => runLocalTests(payload));
ipcMain.handle('library:history:list', () => libraryHistoryList());
ipcMain.handle('library:history:save', (_evt, payload) => libraryHistorySave(payload));
ipcMain.handle('library:history:pin', (_evt, payload) => libraryHistorySetPinned(payload));
ipcMain.handle('library:history:delete', (_evt, payload) => libraryHistoryDelete(payload));
  ipcMain.handle('library:snippet:list', () => librarySnippetList());
  ipcMain.handle('library:snippet:save', (_evt, payload) => librarySnippetSave(payload));
  ipcMain.handle('library:snippet:update', (_evt, payload) => librarySnippetUpdate(payload));
  ipcMain.handle('library:snippet:pin', (_evt, payload) => librarySnippetSetPinned(payload));
  ipcMain.handle('library:snippet:delete', (_evt, payload) => librarySnippetDelete(payload));
ipcMain.handle('project:import', (_evt, payload) => {
  if (!payload || typeof payload !== 'object') return { ok: false, error: '缺少项目来源' };
  return projectLoad(payload.kind, payload.kind === 'zip' ? payload.path : payload.kind === 'folder' ? payload.path : payload.paths);
});
ipcMain.handle('project:choose-folder', () => projectChoose('folder'));
ipcMain.handle('project:choose-files', () => projectChoose('files'));
ipcMain.handle('project:choose-zip', () => projectChoose('zip'));
ipcMain.handle('project:close', () => projectCloseCurrent());
ipcMain.handle('project:limits', () => ({ ...PROJECT_LIMITS }));

ipcMain.handle('config:get', () => publicConfig());

ipcMain.handle('editor:prefs:get', () => {
  const prefs = readEditorPrefs();
  return { ok: true, prefs };
});

ipcMain.handle('editor:prefs:save', (_evt, payload) => {
  try {
    const prefs = normalizeEditorPrefs(payload);
    writeJsonAtomic(editorPrefsPath(), prefs);
    return { ok: true, prefs };
  } catch (err) {
    console.error('Failed to save editor preferences', err);
    return { ok: false };
  }
});

ipcMain.handle('config:save', (_evt, payload) => {
  const p = payload || {};
  if (typeof p.apiBase === 'string' && p.apiBase.trim()) {
    const normalized = normalizeBase(p.apiBase);
    if (!/^https?:\/\//i.test(normalized)) {
      return { ok: false, error: '接口地址必须以 http:// 或 https:// 开头。', config: publicConfig() };
    }
    config.apiBase = normalized;
  }
  if (typeof p.model === 'string' && p.model.trim()) config.model = p.model.trim();
  if (typeof p.apiKey === 'string' && p.apiKey.trim()) {
    config.apiKey = p.apiKey.trim();
    config.keySource = 'manual';
    config.keyCleared = false;
  }
  if (p.clearKey) {
    config.apiKey = '';
    config.keySource = '';
    config.keyCleared = true;
  }
  if (p.explainPrefs && typeof p.explainPrefs === 'object') config.explainPrefs = normalizeExplainPrefs(p.explainPrefs);
  if (p.pricing && typeof p.pricing === 'object') config.pricing = normalizePricing(p.pricing);
  syncActivePreset();
  const ok = persistConfig();
  return { ok, config: publicConfig() };
});

ipcMain.handle('config:presets:list', () => ({
  ok: true,
  activePresetId: config.activePresetId,
  presets: (config.presets || []).map(publicPreset),
}));

ipcMain.handle('config:preset:save', (_evt, payload) => {
  const p = payload && typeof payload === 'object' ? payload : {};
  const name = cleanPresetText(p.name, 40);
  if (!name) return { ok: false, error: '请先给预设起个名字（最多 40 字）。', config: publicConfig() };
  const base = normalizeBase(p.apiBase);
  if (!/^https?:\/\//i.test(base)) return { ok: false, error: '接口地址必须以 http:// 或 https:// 开头。', config: publicConfig() };
  const model = cleanPresetText(p.model, 80, 'deepseek-chat');
  let existing = p.id ? (config.presets || []).find((x) => x.id === p.id) : null;
  if (!existing && (config.presets || []).length >= 20) return { ok: false, error: '最多保存 20 个服务预设。', config: publicConfig() };
  const typedKey = typeof p.apiKey === 'string' ? p.apiKey.trim() : '';
  const inheritCurrent = !typedKey && !existing && base === normalizeBase(config.apiBase) && !!config.apiKey;
  const next = normalizePreset({
    id: existing ? existing.id : `preset_${crypto.randomBytes(5).toString('hex')}`,
    name, apiBase: base, model,
    apiKey: typedKey ? typedKey : (existing ? existing.apiKey : (inheritCurrent ? config.apiKey : '')),
    keySource: typedKey ? 'manual' : (existing ? existing.keySource : (inheritCurrent ? config.keySource : '')),
    keyCleared: typedKey ? false : (existing ? !!existing.keyCleared : !inheritCurrent),
  });
  if (existing) {
    Object.assign(existing, next);
  } else {
    config.presets.push(next);
    existing = next;
  }
  if (p.makeActive !== false) {
    config.activePresetId = existing.id;
    config.apiBase = existing.apiBase;
    config.model = existing.model;
    config.apiKey = existing.apiKey;
    config.keySource = existing.keySource;
    config.keyCleared = existing.keyCleared;
  }
  const ok = persistConfig();
  return ok ? { ok: true, activePresetId: config.activePresetId, config: publicConfig() } : { ok: false, error: '预设保存失败，请检查本地配置目录权限。', config: publicConfig() };
});

ipcMain.handle('config:preset:activate', (_evt, payload) => {
  const id = cleanPresetText(payload && payload.id, 64);
  const preset = (config.presets || []).find((p) => p.id === id);
  if (!preset) return { ok: false, error: '找不到该服务预设，可能已被移除。', config: publicConfig() };
  config.activePresetId = preset.id;
  config.apiBase = preset.apiBase;
  config.model = preset.model;
  config.apiKey = preset.apiKey || '';
  config.keySource = preset.keySource || '';
  config.keyCleared = !!preset.keyCleared;
  const ok = persistConfig();
  return ok ? { ok: true, config: publicConfig() } : { ok: false, error: '切换预设失败：无法写入本地配置。', config: publicConfig() };
});

ipcMain.handle('ai:test', async (_evt, payload) => {
  const src = payload && typeof payload === 'object' ? payload : {};
  const base = normalizeBase(src.apiBase || config.apiBase);
  if (!/^https?:\/\//i.test(base)) {
    return { ok: false, error: '接口地址必须以 http:// 或 https:// 开头。' };
  }
  const typedKey = typeof src.apiKey === 'string' ? src.apiKey.trim() : '';
  const inheritedKey = !typedKey && base === normalizeBase(config.apiBase) ? (config.apiKey || '') : '';
  const key = typedKey || inheritedKey;
  if (!key) {
    return { ok: false, error: '请先填写该服务的 API Key（已保存的密钥只会发送到它所属的接口地址）。' };
  }
  const candidate = {
    apiBase: base,
    model: cleanPresetText(src.model, 80, config.model || 'deepseek-chat'),
    apiKey: key,
  };
  try {
    const content = await callChat({
      messages: [{ role: 'user', content: '回复两个字：正常' }],
      maxTokens: 16,
      temperature: 0,
      timeoutMs: 15000,
      overrideConfig: candidate,
    });
    return { ok: true, reply: content.trim().slice(0, 40), config: publicConfig() };
  } catch (err) {
    logEvent('error', 'ai.test', err && err.message ? err.message : 'connection failed');
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('ai:list-models', (_evt, payload) => listModelsFrom(payload));

ipcMain.handle('ai:chat', async (event, payload) => {
  const { requestId, messages, json, stream, temperature, maxTokens } = payload || {};
  const controller = new AbortController();
  if (requestId) controllers.set(requestId, controller);
  try {
    const content = await callChat({
      messages,
      json: !!json,
      stream: !!stream,
      temperature: typeof temperature === 'number' ? temperature : 0.3,
      maxTokens: maxTokens || 4096,
      signal: controller.signal,
      onDelta: (text) => {
        if (!event.sender.isDestroyed()) event.sender.send('ai:delta', { requestId, text });
      },
      onUsage: (usage) => {
        if (!event.sender.isDestroyed()) event.sender.send('ai:usage', { requestId, ...usage });
      },
    });
    return { ok: true, content };
  } catch (err) {
    if (!controller.signal.aborted) logEvent('error', 'ai.chat', err && err.message ? err.message : 'request failed');
    return { ok: false, error: err.message, code: err.code || 'ERROR' };
  } finally {
    if (requestId) controllers.delete(requestId);
  }
});

ipcMain.handle('ai:abort', (_evt, requestId) => {
  const c = controllers.get(requestId);
  if (c) c.abort();
  return true;
});

ipcMain.handle('ocr:warm', async () => {
  try {
    await getTesseractWorker();
    return true;
  } catch {
    return false;
  }
});

const OCR_EXT_MAP = { png: 'png', jpg: 'jpg', jpeg: 'jpg', webp: 'webp', bmp: 'bmp', gif: 'gif' };
const OCR_MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const CODE_FILE_MAX_BYTES = 300 * 1024;

ipcMain.handle('ocr:recognize', async (_evt, dataUrl) => {
  if (!dataUrl || typeof dataUrl !== 'string') throw new Error('没有收到图片数据');
  const m = dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!m) throw new Error('图片格式不受支持');
  const ext = OCR_EXT_MAP[String(m[1] || '').toLowerCase()];
  if (!ext) throw new Error('图片格式不受支持');
  if (m[2].length > Math.ceil((OCR_MAX_IMAGE_BYTES * 4) / 3) + 16) throw new Error('图片超过 25 MB 上限');
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > OCR_MAX_IMAGE_BYTES) throw new Error('图片大小无效或超过 25 MB 上限');
  const file = path.join(os.tmpdir(), `codelens-shot-${crypto.randomBytes(6).toString('hex')}.${ext}`);
  fs.writeFileSync(file, buf);
  try {
    try {
      const tess = await runTesseract(file);
      return { engine: 'tesseract', ...tess };
    } catch (err) {
      console.error('Tesseract OCR failed, falling back to Windows OCR:', err && err.message);
      const data = await runOcr(file);
      return { engine: 'windows', code: '', ...data };
    }
  } finally {
    fs.unlink(file, () => {});
  }
});

// ---------------------------------------------------------------------------
// Clipboard image (Electron first, Windows Forms fallback for formats
// Chromium does not expose, e.g. images copied by some chat apps / Explorer)
// ---------------------------------------------------------------------------
function clipboardScriptPath() {
  if (app.isPackaged) {
    const unpacked = path.join(process.resourcesPath, 'app.asar.unpacked', 'scripts', 'clipboard-image.ps1');
    if (fs.existsSync(unpacked)) return unpacked;
  }
  return path.join(__dirname, 'scripts', 'clipboard-image.ps1');
}

function imageBufferToDataUrl(buffer) {
  if (!buffer || !buffer.length) return '';
  return 'data:image/png;base64,' + buffer.toString('base64');
}

function isUncPath(filePath) {
  return /^\\\\|^\/\//.test(String(filePath || ''));
}

function fileToDataUrl(file) {
  try {
    if (!file || typeof file !== 'string' || isUncPath(file)) return '';
    const ext = path.extname(file).toLowerCase();
    const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.bmp': 'image/bmp', '.gif': 'image/gif' }[ext];
    if (!mime) return '';
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size <= 0 || stat.size > OCR_MAX_IMAGE_BYTES) return '';
    const buf = fs.readFileSync(file);
    return `data:${mime};base64,` + buf.toString('base64');
  } catch {
    return '';
  }
}

function decodeClipboardFiles(buffer, wide) {
  try {
    if (!buffer || !buffer.length) return [];
    const text = wide ? buffer.toString('utf16le') : buffer.toString('latin1');
    return text.split(/\0+/).map((s) => s.trim()).filter((s) => /\.(png|jpe?g|bmp|webp|gif)$/i.test(s));
  } catch {
    return [];
  }
}

function clipboardViaElectron() {
  try {
    const image = clipboard.readImage();
    if (image && !image.isEmpty()) {
      return { dataUrl: imageBufferToDataUrl(image.toPNG()), source: 'electron-bitmap' };
    }
  } catch { /* ignore */ }

  for (const format of ['PNG', 'image/png']) {
    try {
      const buf = clipboard.readBuffer(format);
      if (buf && buf.length > 16) return { dataUrl: imageBufferToDataUrl(buf), source: 'electron-buffer' };
    } catch { /* ignore */ }
  }

  for (const [format, wide] of [['FileNameW', true], ['FileName', false]]) {
    try {
      const files = decodeClipboardFiles(clipboard.readBuffer(format), wide);
      for (const file of files) {
        const url = fileToDataUrl(file);
        if (url) return { dataUrl: url, source: 'electron-file' };
      }
    } catch { /* ignore */ }
  }

  try {
    const html = clipboard.readHTML();
    const match = html && html.match(/<img[^>]+src=["']([^"']+)["']/i);
    if (match) {
      const src = match[1].replace(/&amp;/g, '&');
      if (/^data:image\//i.test(src)) return { dataUrl: src, source: 'html-data' };
      if (/^file:\/\//i.test(src)) {
        let file = decodeURIComponent(src.replace(/^file:\/\/\/?/i, ''));
        if (/^\/[A-Za-z]:/.test(file)) file = file.slice(1);
        const url = fileToDataUrl(file);
        if (url) return { dataUrl: url, source: 'html-file' };
      }
    }
  } catch { /* ignore */ }

  try {
    const text = String(clipboard.readText() || '').trim();
    if (/^data:image\//i.test(text)) return { dataUrl: text, source: 'text-data' };
    if (!isUncPath(text) && /\.(png|jpe?g|bmp|webp|gif)$/i.test(text) && fs.existsSync(text)) {
      const url = fileToDataUrl(text);
      if (url) return { dataUrl: url, source: 'text-file' };
    }
  } catch { /* ignore */ }

  return null;
}

function clipboardViaPowerShell() {
  return new Promise((resolve) => {
    const outFile = path.join(os.tmpdir(), `codelens-clip-${Date.now()}.png`);
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    execFile(
      ps,
      ['-STA', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', clipboardScriptPath(), '-OutFile', outFile],
      { timeout: 20000, windowsHide: true },
      (err, stdout) => {
        try {
          const status = String(stdout || '').trim();
          if (!err && (status === 'image' || status === 'file') && fs.existsSync(outFile)) {
            const stat = fs.statSync(outFile);
            if (stat.size > 0) {
              const url = imageBufferToDataUrl(fs.readFileSync(outFile));
              fs.unlink(outFile, () => {});
              resolve({ dataUrl: url, source: 'windows-forms' });
              return;
            }
          }
        } catch { /* ignore */ }
        fs.unlink(outFile, () => {});
        resolve(null);
      }
    );
  });
}

async function readClipboardImage() {
  const direct = clipboardViaElectron();
  if (direct && direct.dataUrl) return direct;
  const fallback = await clipboardViaPowerShell();
  if (fallback && fallback.dataUrl) return fallback;
  return { dataUrl: '', source: 'none' };
}

  ipcMain.handle('clipboard:read-image', async () => readClipboardImage());
  ipcMain.handle('clipboard:write-text', (_event, text) => {
    // Only text explicitly selected by the user in the editor is sent here.
    if (typeof text !== 'string' || text.length > 2 * 1024 * 1024) return { ok: false, error: '选区文本无效或过大' };
    clipboard.writeText(text);
    return { ok: true, chars: text.length, lines: text.split('\n').length };
  });

ipcMain.handle('clipboard:formats', () => {
  try {
    return clipboard.availableFormats();
  } catch {
    return [];
  }
});

ipcMain.handle('file:save', async (_evt, payload) => {
  const { defaultName, content } = payload && typeof payload === 'object' ? payload : {};
  if (typeof content !== 'string') return { ok: false, error: '导出内容无效' };
  const win = BrowserWindow.getFocusedWindow() || mainWindow;
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: '导出讲解',
    defaultPath: defaultName || 'codelens-notes.md',
    filters: [
      { name: 'Markdown', extensions: ['md'] },
      { name: '文本文件', extensions: ['txt'] },
    ],
  });
  if (canceled || !filePath) return { ok: false };
  try {
    fs.writeFileSync(filePath, content, 'utf8');
    return { ok: true, filePath };
  } catch (err) {
    logEvent('error', 'file.save', err && err.message ? err.message : 'write failed');
    return { ok: false, error: '无法写入目标文件，请检查路径与权限' };
  }
});

ipcMain.handle('dialog:open-code-file', async () => {
  try {
    const win = BrowserWindow.getFocusedWindow() || mainWindow;
    const picked = await dialog.showOpenDialog(win, {
      title: '打开代码文件（只读）',
      properties: ['openFile'],
      filters: [
        {
          name: '代码与文本文件',
          extensions: [
            'py', 'pyw', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx',
            'java', 'c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'hh', 'cs',
            'go', 'rs', 'php', 'rb', 'swift', 'kt', 'sql', 'sh', 'bash', 'ps1',
            'html', 'css', 'json', 'yaml', 'yml', 'toml', 'xml', 'md', 'txt',
          ],
        },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (picked.canceled || !picked.filePaths || !picked.filePaths.length) {
      return { ok: false, canceled: true, name: '', content: '', error: '' };
    }
    const filePath = picked.filePaths[0];
    const name = path.basename(filePath);
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return { ok: false, canceled: false, name, content: '', error: '所选目标不是普通文件' };
    if (stat.size > CODE_FILE_MAX_BYTES) {
      return { ok: false, canceled: false, name, content: '', error: `文件超过 ${Math.round(CODE_FILE_MAX_BYTES / 1024)} KB 上限，未打开` };
    }
    const buf = fs.readFileSync(filePath);
    const content = projectDecodeText(buf);
    if (content === null) {
      return { ok: false, canceled: false, name, content: '', error: '不支持打开二进制或非 UTF-8 编码文件' };
    }
    return { ok: true, canceled: false, name, content, error: '' };
  } catch {
    return { ok: false, canceled: false, name: '', content: '', error: '无法读取所选文件，请检查读取权限' };
  }
});

ipcMain.handle('shell:open', (_evt, url) => {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  return true;
});

ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  electron: process.versions.electron,
  platform: process.platform,
  userData: app.getPath('userData'),
}));

ipcMain.handle('window:setTitleBarOverlay', (_evt, opts) => {
  try {
    if (process.platform !== 'win32' || !mainWindow || mainWindow.isDestroyed() || typeof mainWindow.setTitleBarOverlay !== 'function') {
      return { ok: false };
    }
    const safe = {};
    if (opts && typeof opts.color === 'string' && /^#[0-9a-fA-F]{6,8}$/.test(opts.color)) safe.color = opts.color;
    if (opts && typeof opts.symbolColor === 'string' && /^#[0-9a-fA-F]{6,8}$/.test(opts.symbolColor)) safe.symbolColor = opts.symbolColor;
    if (opts && Number.isFinite(Number(opts.height))) {
      const h = Math.round(Number(opts.height));
      if (h >= 24 && h <= 80) safe.height = h;
    }
    mainWindow.setTitleBarOverlay(safe);
    return { ok: true };
  } catch {
    return { ok: false };
  }
});

async function buildDiagnostics() {
  let python = null;
  try { python = await detectPythonRuntime(); } catch { python = null; }
  let encryption = false;
  try { encryption = safeStorage.isEncryptionAvailable(); } catch { encryption = false; }
  const publicState = config ? publicConfig() : { hasKey: false, presets: [] };
  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    app: {
      name: '码镜 CodeLens',
      version: app.getVersion(),
      electron: process.versions.electron,
      node: process.versions.node,
      chromium: process.versions.chrome,
      platform: process.platform,
      arch: process.arch,
    },
    runtime: {
      python: python ? { available: true, version: python.version, name: python.command || 'Python' } : { available: false, version: '', name: '' },
      javascript: { available: true, version: process.versions.node, name: process.execPath ? 'Node/Electron runtime' : '' },
      safeStorage: { available: encryption },
    },
    support: {
      runAndTrace: ['python', 'javascript'],
      ocr: ['tesseract', 'windows-ocr-fallback'],
      localCodeAnalysis: true,
    },
    ai: { configured: !!publicState.hasKey, presetCount: (publicState.presets || []).length },
    logs: {
      maxFileBytes: DIAG_LOG_MAX_BYTES,
      rotatedFiles: 1,
      maxRingEntries: DIAG_RING_MAX,
      recent: diagRing.slice(),
    },
  };
}
ipcMain.handle('diag:snapshot', () => buildDiagnostics());
ipcMain.handle('diag:report', (_evt, payload) => {
  const message = payload && typeof payload.message === 'string' ? payload.message : '';
  if (message) logEvent('error', 'renderer.error', message);
  return { ok: true };
});
ipcMain.handle('diag:open-logs', async () => {
  try {
    fs.mkdirSync(diagLogDir(), { recursive: true });
    logEvent('info', 'diag.open-logs', 'opened local log directory');
    if (process.env.CODELENS_D29_TEST !== '1') {
      const err = await shell.openPath(diagLogDir());
      if (err) return { ok: false, error: '无法打开日志目录，请检查文件管理器权限。' };
    }
    return { ok: true, path: diagLogDir() };
  } catch {
    return { ok: false, error: '无法打开日志目录。' };
  }
});
ipcMain.handle('diag:export', async (_evt, options) => {
  try {
    const opts = options && typeof options === 'object' ? options : {};
    const testMode = process.env.CODELENS_D29_TEST === '1' ? opts.testMode : '';
    if (testMode === 'cancel') return { ok: false, canceled: true };
    if (testMode === 'fail') return { ok: false, error: '导出失败：目标文件无法写入。' };
    let target = '';
    if (process.env.CODELENS_D29_TEST === '1' && typeof opts.testPath === 'string' && opts.testPath) {
      target = opts.testPath;
    } else {
      const win = BrowserWindow.getFocusedWindow() || mainWindow;
      const result = await dialog.showSaveDialog(win, {
        title: '导出脱敏诊断包',
        defaultPath: `codelens-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (result.canceled || !result.filePath) return { ok: false, canceled: true };
      target = result.filePath;
    }
    logEvent('info', 'diag.export', 'sanitized diagnostics exported');
    const snapshot = await buildDiagnostics();
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, JSON.stringify(snapshot, null, 2), 'utf8');
    return { ok: true, filePath: target, bytes: Buffer.byteLength(JSON.stringify(snapshot)), errors: snapshot.logs.recent.filter((e) => e.level === 'error').length };
  } catch (err) {
    logEvent('error', 'diag.export', err && err.message ? err.message : 'export failed');
    return { ok: false, error: '导出失败，请检查目标位置是否可写。' };
  }
});

// ---------------------------------------------------------------------------
// D30: explicit, user-triggered update check. Production accepts only the
// official GitHub release API and GitHub-hosted assets; test feeds are local.
// Nothing starts automatically and no update ever closes the editor for you.
// ---------------------------------------------------------------------------
const OFFICIAL_UPDATE_FEED = 'https://api.github.com/repos/zjingbo174-png/codelens/releases/latest';
const UPDATE_TEST_ENABLED = process.env.CODELENS_D30_TEST === '1';
// Normal controlled-feed tests stop before executing a payload. The real
// relaunch regression opts into the same production spawn path explicitly;
// its installer must come from our own local build and its feed is localhost.
const UPDATE_TEST_REAL_INSTALL = UPDATE_TEST_ENABLED && process.env.CODELENS_D30_TEST_INSTALL === '1';
const UPDATE_CHECK_TIMEOUT_MS = UPDATE_TEST_ENABLED ? 700 : 8000;
const UPDATE_MAX_BYTES = 300 * 1024 * 1024;
let updateState = { status: 'idle', version: '', notes: '', assetUrl: '', assetName: '', assetSha256: '', assetSize: 0, error: '', filePath: '', manualRestart: false, confirmed: false };
function updateFeedUrl() {
  if (UPDATE_TEST_ENABLED && process.env.CODELENS_D30_FEED) return process.env.CODELENS_D30_FEED;
  return OFFICIAL_UPDATE_FEED;
}
function parseUpdateUrl(raw) {
  try { return new URL(raw); } catch { return null; }
}
function trustedUpdateFeed(raw) {
  const u = parseUpdateUrl(raw);
  if (!u) return false;
  if (UPDATE_TEST_ENABLED && process.env.CODELENS_D30_FEED) {
    const test = parseUpdateUrl(process.env.CODELENS_D30_FEED);
    return !!test && u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname) && u.origin === test.origin;
  }
  return u.protocol === 'https:' && u.hostname === 'api.github.com' && u.pathname === '/repos/zjingbo174-png/codelens/releases/latest';
}
function trustedAssetUrl(raw) {
  const u = parseUpdateUrl(raw);
  if (!u) return false;
  if (UPDATE_TEST_ENABLED && process.env.CODELENS_D30_FEED) {
    const test = parseUpdateUrl(process.env.CODELENS_D30_FEED);
    return !!test && u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname) && u.origin === test.origin;
  }
  return u.protocol === 'https:' && ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'].includes(u.hostname);
}
async function fetchUpdateWithTimeout(url, timeout) {
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const headers = { 'Accept': 'application/json, application/octet-stream', 'Cache-Control': 'no-cache' };
    // Public unauthenticated GitHub API quota is shared per NAT/proxy address.
    // Power users may opt into authenticated reads with GITHUB_TOKEN. Only the
    // fixed official feed receives it; test feeds, asset downloads and diagnostics never do.
    const token = String(process.env.GITHUB_TOKEN || '').trim();
    if (token && url === OFFICIAL_UPDATE_FEED && /^[A-Za-z0-9_]+$/.test(token)) headers.Authorization = `Bearer ${token}`;
    return await net.fetch(url, { signal: controller.signal, headers });
  }
  finally { clearTimeout(timer); }
}
ipcMain.handle('updates:state', () => ({ ...updateState }));
ipcMain.handle('updates:check', async () => {
  updateState = { status: 'checking', version: '', notes: '', assetUrl: '', assetName: '', assetSha256: '', assetSize: 0, error: '', filePath: '', manualRestart: false, confirmed: false };
  try {
    const feed = updateFeedUrl();
    if (!trustedUpdateFeed(feed)) throw new Error('更新源不在受信任列表内，已拒绝检查。');
    let response;
    try { response = await fetchUpdateWithTimeout(feed, UPDATE_CHECK_TIMEOUT_MS); }
    catch (err) { throw new Error(err && err.name === 'AbortError' ? '检查更新超时，请稍后重试；当前编辑未受影响。' : '无法连接更新源，请检查网络后重试。'); }
    if (!response.ok) throw new Error(`更新源返回错误（HTTP ${response.status}），当前版本未改变。`);
    const text = await response.text();
    if (text.length > 256 * 1024) throw new Error('更新元数据过大，已拒绝读取。');
    let data; try { data = JSON.parse(text); } catch { throw new Error('更新源返回了无法识别的信息，请稍后重试。'); }
    const version = String(data.version || data.tag_name || '').trim().replace(/^v/i, '');
    if (!parseSemver(version)) throw new Error('更新信息缺少有效的版本号。');
    const current = app.getVersion();
    if (compareSemver(version, current) <= 0) {
      updateState = { ...updateState, status: 'uptodate', version, notes: '', error: '' };
      return { ...updateState };
    }
    const rawAssets = Array.isArray(data.assets) ? data.assets : (data.file ? [data.file] : []);
    // A release also contains ZIPs, blockmaps and checksum files. Only an NSIS
    // installer is allowed to become an in-app update, never an arbitrary first asset.
    const installers = rawAssets.filter((a) => a && typeof a === 'object'
      && /^[\w.-]+\.exe$/i.test(String(a.name || '')) && !/unins|portable/i.test(String(a.name || '')));
    const wantedName = `CodeLens-Setup-${version}.exe`.toLowerCase();
    const asset = installers.find((a) => String(a.name || '').toLowerCase() === wantedName)
      || installers.find((a) => /setup/i.test(String(a.name || ''))) || installers[0] || null;
    if (!asset) throw new Error('该更新版本没有提供可用的 Windows 安装包，已停止更新；当前版本仍可使用。');
    const rawUrl = asset.browser_download_url || asset.url || data.downloadUrl || '';
    const digest = String(asset.sha256 || asset.digest || '').replace(/^sha256:/i, '').trim().toLowerCase();
    updateState = {
      status: 'available', version, notes: String(data.notes || data.body || '').slice(0, 1200), error: '', filePath: '', manualRestart: false, confirmed: false,
      assetUrl: rawUrl, assetName: String(asset.name || `CodeLens-Setup-${version}.exe`).replace(/[^\w.\-]/g, '_').slice(0, 120), assetSha256: /^[a-f0-9]{64}$/.test(digest) ? digest : '', assetSize: Number.isFinite(Number(asset.size)) ? Number(asset.size) : 0,
    };
    return { ...updateState };
  } catch (err) {
    updateState = { ...updateState, status: 'error', error: err && err.message ? err.message : '检查更新失败，当前版本仍可使用。' };
    logEvent('warn', 'updates.check', updateState.error);
    return { ...updateState };
  }
});
ipcMain.handle('updates:download', async () => {
  if (updateState.status !== 'available') return { ...updateState, error: updateState.error || '请先检查更新，再下载已核实的新版本。' };
  if (!trustedAssetUrl(updateState.assetUrl)) { updateState = { ...updateState, status: 'error', error: '更新包地址不在受信任范围，已拒绝下载。' }; return { ...updateState }; }
  if (!updateState.assetSha256) { updateState = { ...updateState, status: 'error', error: '更新包缺少校验值，已拒绝下载和安装。' }; return { ...updateState }; }
  updateState = { ...updateState, status: 'downloading', error: '', filePath: '', confirmed: false, manualRestart: false };
  const folder = path.join(app.getPath('userData'), 'updates'); const target = path.join(folder, `${updateState.version}-${updateState.assetName}`); const partial = target + '.part';
  try {
    fs.mkdirSync(folder, { recursive: true });
    let response;
    try { response = await fetchUpdateWithTimeout(updateState.assetUrl, UPDATE_TEST_ENABLED ? 5000 : 120000); }
    catch (err) { throw new Error(err && err.name === 'AbortError' ? '下载更新超时，请稍后重试；当前版本仍可使用。' : '下载失败，请检查网络后重试；当前版本仍可使用。'); }
    if (!response.ok) throw new Error(`下载失败（HTTP ${response.status}），当前版本仍可使用。`);
    if (response.url && !trustedAssetUrl(response.url)) throw new Error('更新包重定向到了不受信任的地址，已拒绝下载。');
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > UPDATE_MAX_BYTES) throw new Error('更新包超过 300 MB 上限，已拒绝下载。');
    const hash = crypto.createHash('sha256');
    let totalBytes = 0;
    const fh = await fs.promises.open(partial, 'w');
    try {
      if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || !value.byteLength) continue;
          totalBytes += value.byteLength;
          if (totalBytes > UPDATE_MAX_BYTES) {
            try { await reader.cancel(); } catch { /* ignore */ }
            throw new Error('更新包超过 300 MB 上限，已拒绝保存。');
          }
          const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
          hash.update(buf);
          await fh.write(buf);
        }
      } else {
        const bytes = Buffer.from(await response.arrayBuffer());
        totalBytes = bytes.length;
        if (totalBytes > UPDATE_MAX_BYTES) throw new Error('更新包超过 300 MB 上限，已拒绝保存。');
        if (totalBytes) {
          hash.update(bytes);
          await fh.write(bytes);
        }
      }
    } finally {
      try { await fh.close(); } catch { /* ignore */ }
    }
    if (!totalBytes) {
      try { fs.rmSync(partial, { force: true }); } catch { /* no partial */ }
      throw new Error('下载到的更新包为空，未安装任何内容。');
    }
    const actual = hash.digest('hex');
    if (actual !== updateState.assetSha256) {
      try { fs.rmSync(partial, { force: true }); } catch { /* no partial */ }
      throw new Error('更新包校验不一致，已丢弃下载内容，未安装任何内容。');
    }
    fs.renameSync(partial, target);
    updateState = { ...updateState, status: 'ready', filePath: target, error: '', confirmed: false, manualRestart: true };
    logEvent('info', 'updates.ready', `version ${updateState.version}, sha256 verified`);
    return { ...updateState };
  } catch (err) {
    try { fs.rmSync(partial, { force: true }); } catch { /* no partial */ }
    updateState = { ...updateState, status: 'error', error: err && err.message ? err.message : '下载更新失败，当前版本仍可使用。' };
    return { ...updateState };
  }
});
ipcMain.handle('updates:install', async (_evt, payload) => {
  const opts = payload && typeof payload === 'object' ? payload : {};
  if (opts.confirmed !== true) return { ok: false, error: '安装前需要你在应用内明确确认；应用不会静默安装或重启。', state: { ...updateState } };
  if (opts.hasUnsaved === true) return { ok: false, error: '当前代码有尚未重新解析的修改，请先保存或导出你的工作，再确认安装更新。', state: { ...updateState } };
  if (updateState.status !== 'ready' || !updateState.filePath || !fs.existsSync(updateState.filePath)) return { ok: false, error: '没有已下载并通过校验的更新包，不会安装任何内容。', state: { ...updateState } };
  if (UPDATE_TEST_ENABLED && !UPDATE_TEST_REAL_INSTALL) {
    updateState = { ...updateState, status: 'installing', confirmed: true, manualRestart: true };
    return { ok: true, simulated: true, restarting: false, manualRestart: true, state: { ...updateState } };
  }
  try {
    await cleanupResources();
    // The user already pressed the explicit install button and confirmed a
    // second time. Hand the verified NSIS installer to Windows in silent
    // update mode. /S installs silently; --force-run is required for the
    // assisted NSIS installer to relaunch the GUI after that silent install.
    // Both flags together implement the double-confirmed restart promised in
    // the UI. We never write to the install directory from this process itself.
    const installer = spawn(updateState.filePath, installerArgs(), { detached: true, stdio: 'ignore', windowsHide: true });
    await new Promise((resolve, reject) => {
      installer.once('spawn', resolve);
      installer.once('error', reject);
    });
    installer.unref();
    updateState = { ...updateState, status: 'installing', confirmed: true, manualRestart: false };
    return { ok: true, silent: true, restarting: true, state: { ...updateState } };
  } catch {
    updateState = { ...updateState, error: '无法启动已下载的安装包，请检查系统权限；当前编辑仍保留。' };
    return { ok: false, error: updateState.error, state: { ...updateState } };
  }
});

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------
const CAPTURE_DIR = process.env.CODELENS_CAPTURE_DIR || '';

function captureLog(message) {
  if (!CAPTURE_DIR) return;
  try {
    fs.mkdirSync(CAPTURE_DIR, { recursive: true });
    fs.appendFileSync(path.join(CAPTURE_DIR, 'capture.log'), `[${new Date().toISOString()}] ${message}\n`, 'utf8');
  } catch {
    /* ignore */
  }
}

async function runCapture(win, dir) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => {
    const image = await win.webContents.capturePage();
    fs.writeFileSync(path.join(dir, name), image.toPNG());
    captureLog('saved ' + name);
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    await sleep(1800);
    captureLog('captureAll start');
    await Promise.race([js('window.__codelens.captureAll()'), sleep(240000)]);
    captureLog('captureAll done');
    await sleep(1200);
    await shot('01-overview.png');

    await js('window.__codelens.setTab("explain")');
    await sleep(900);
    await shot('02-explain.png');

    await js('window.__codelens.jumpToLine(7)');
    await sleep(900);
    await shot('08-line-jump.png');

    captureLog('trace start');
    await Promise.race([js('window.__codelens.generateTrace("")'), sleep(180000)]);
    captureLog('trace done');
    await sleep(1600);
    await js('window.__codelens.setTab("debug")');
    await sleep(1000);
    await shot('03-debug.png');

    await js('window.__codelens.setTab("overview")');
    await js('document.getElementById("btnSettings").click()');
    await sleep(700);
    await shot('04-settings.png');
    await js('document.getElementById("btnSettingsClose").click()');
    await sleep(300);
    await js('document.querySelector(`.src-tab[data-srctab="image"]`).click()');
    await sleep(900);
    await shot('05-image.png');
    await js('document.getElementById("btnEdit").click()');
    await sleep(700);
    await shot('07-editor.png');
  } catch (err) {
    captureLog('CAPTURE ERROR: ' + (err && (err.stack || err.message || err)));
  } finally {
    await sleep(400);
    app.quit();
  }
}

function createWindow() {
  const winOptions = {
    width: 1460,
    height: 940,
    minWidth: 1080,
    minHeight: 700,
    show: false,
    backgroundColor: '#0c0d10',
    title: '码镜 CodeLens',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  };
  if (process.platform === 'win32') {
    winOptions.titleBarStyle = 'hidden';
    winOptions.titleBarOverlay = {
      color: '#0c0d10',
      symbolColor: '#a1a1aa',
      height: 46,
    };
  }
  mainWindow = new BrowserWindow(winOptions);

  mainWindow.removeMenu();
  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (process.env.CODELENS_DEVTOOLS === '1') mainWindow.webContents.openDevTools({ mode: 'detach' });
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!String(url || '').startsWith('file://')) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (isDev || process.env.CODELENS_LOG === '1' || CAPTURE_DIR) {
      console.log(`[renderer:${level}] ${message} (${sourceId}:${line})`);
    }
    if (CAPTURE_DIR) captureLog(`[renderer:${level}] ${message} (${sourceId}:${line})`);
  });

  if (CAPTURE_DIR) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(() => runCapture(mainWindow, CAPTURE_DIR), 600);
    });
  }

  if (process.env.CODELENS_EVAL) {
    mainWindow.webContents.once('did-finish-load', async () => {
      await new Promise((r) => setTimeout(r, 1500));
      try {
        const result = await mainWindow.webContents.executeJavaScript(process.env.CODELENS_EVAL, true);
        console.log('EVAL RESULT:', result);
      } catch (err) {
        console.error('EVAL FAILED', err);
      } finally {
        setTimeout(() => app.quit(), 500);
      }
    });
  }

  if (process.env.CODELENS_TEST_PASTE) {
    mainWindow.webContents.once('did-finish-load', async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      try {
        await sleep(1500);
        await mainWindow.webContents.executeJavaScript("document.getElementById('codeInput').focus()", true);
        await sleep(300);
        mainWindow.webContents.paste();
        await sleep(15000);
        const result = await mainWindow.webContents.executeJavaScript(
          "JSON.stringify({ocr: document.getElementById('ocrText').value, visible: !document.getElementById('ocrResult').hidden, active: document.activeElement && document.activeElement.id})",
          true
        );
        console.log('PASTE TEST RESULT:', result);
        fs.writeFileSync(path.join(process.cwd(), 'paste-test-result.txt'), result, 'utf8');
      } catch (err) {
        console.error('PASTE TEST FAILED', err);
      } finally {
        setTimeout(() => app.quit(), 500);
      }
    });
  }

  if (process.env.CODELENS_TEST_IMAGE) {
    mainWindow.webContents.once('did-finish-load', async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      try {
        await sleep(1200);
        const image = fs.readFileSync(process.env.CODELENS_TEST_IMAGE);
        const dataUrl = 'data:image/png;base64,' + image.toString('base64');
        const code = await mainWindow.webContents.executeJavaScript(`window.__codelens.testImage(${JSON.stringify(dataUrl)})`, true);
        console.log('OCR IMAGE FLOW RESULT:\n' + code);
        await sleep(800);
        if (process.env.CODELENS_TEST_IMAGE_OUT) {
          const shot = await mainWindow.webContents.capturePage();
          fs.writeFileSync(process.env.CODELENS_TEST_IMAGE_OUT, shot.toPNG());
        }
      } catch (err) {
        console.error('OCR IMAGE FLOW FAILED', err);
        captureLog('OCR IMAGE FLOW FAILED ' + (err.stack || err.message));
      } finally {
        setTimeout(() => app.quit(), 600);
      }
    });
  }

  if (process.env.CODELENS_TEST_OCR) {
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        const image = fs.readFileSync(process.env.CODELENS_TEST_OCR);
        const dataUrl = 'data:image/png;base64,' + image.toString('base64');
        const result = await mainWindow.webContents.executeJavaScript(`window.__codelens.testOcr(${JSON.stringify(dataUrl)})`, true);
        console.log('OCR TEST RESULT:\n' + result.code);
        fs.writeFileSync(path.join(process.cwd(), 'ocr-test-result.txt'), result.code, 'utf8');
        captureLog('OCR tested lines=' + result.lines + ' language=' + result.language);
      } catch (err) {
        console.error('OCR TEST FAILED', err);
        captureLog('OCR TEST FAILED ' + (err.stack || err.message));
      } finally {
        setTimeout(() => app.quit(), 500);
      }
    });
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    loadConfig();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

async function cleanupResources() {
  for (const controller of controllers.values()) {
    try { controller.abort(); } catch { /* ignore */ }
  }
  controllers.clear();
  for (const entry of activeRuns.values()) {
    try {
      entry.cancelled = true;
      if (typeof entry.abort === 'function') entry.abort('cancel');
      else if (entry.child) terminateRunProcess(entry.child);
    } catch { /* ignore */ }
  }
  activeRuns.clear();
  if (ocrServer && ocrServer.server) {
    try { ocrServer.server.close(); } catch { /* ignore */ }
    ocrServer = null;
  }
  if (tesseractWorkerPromise) {
    const p = tesseractWorkerPromise;
    tesseractWorkerPromise = null;
    try {
      const worker = await Promise.race([p, new Promise((r) => setTimeout(() => r(null), 1500))]);
      if (worker && typeof worker.terminate === 'function') {
        await Promise.race([worker.terminate(), new Promise((r) => setTimeout(r, 1500))]);
      }
    } catch { /* ignore */ }
  }
}

app.on('before-quit', () => {
  void cleanupResources();
});

app.on('window-all-closed', () => {
  void cleanupResources();
  app.quit();
});
