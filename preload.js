'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (payload) => ipcRenderer.invoke('config:save', payload),
  listPresets: () => ipcRenderer.invoke('config:presets:list'),
  savePreset: (payload) => ipcRenderer.invoke('config:preset:save', payload),
  activatePreset: (id) => ipcRenderer.invoke('config:preset:activate', { id }),
  editorPrefsGet: () => ipcRenderer.invoke('editor:prefs:get'),
  editorPrefsSave: (payload) => ipcRenderer.invoke('editor:prefs:save', payload),
  testConnection: (payload) => ipcRenderer.invoke('ai:test', payload),
  listModels: (payload) => ipcRenderer.invoke('ai:list-models', payload),
  chat: (payload) => ipcRenderer.invoke('ai:chat', payload),
  abort: (requestId) => ipcRenderer.invoke('ai:abort', requestId),
  onDelta: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('ai:delta', handler);
    return () => ipcRenderer.removeListener('ai:delta', handler);
  },
  onUsage: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('ai:usage', handler);
    return () => ipcRenderer.removeListener('ai:usage', handler);
  },
  ocr: (dataUrl) => ipcRenderer.invoke('ocr:recognize', dataUrl),
  warmOcr: () => ipcRenderer.invoke('ocr:warm'),
  readClipboardImage: () => ipcRenderer.invoke('clipboard:read-image'),
  copyText: (text) => ipcRenderer.invoke('clipboard:write-text', text),
  saveFile: (payload) => ipcRenderer.invoke('file:save', payload),
  openExternal: (url) => ipcRenderer.invoke('shell:open', url),
  appInfo: () => ipcRenderer.invoke('app:info'),
  diagnosticsSnapshot: () => ipcRenderer.invoke('diag:snapshot'),
  diagnosticsExport: (options) => ipcRenderer.invoke('diag:export', options),
  openLogDir: () => ipcRenderer.invoke('diag:open-logs'),
  reportDiagnosticError: (message) => ipcRenderer.invoke('diag:report', { message }),
  updateState: () => ipcRenderer.invoke('updates:state'),
  updateCheck: () => ipcRenderer.invoke('updates:check'),
  updateDownload: () => ipcRenderer.invoke('updates:download'),
  updateInstall: (payload) => ipcRenderer.invoke('updates:install', payload),
  runInfo: () => ipcRenderer.invoke('run:info'),
  runExecute: (payload) => ipcRenderer.invoke('run:execute', payload),
  runCancel: (requestId) => ipcRenderer.invoke('run:cancel', requestId),
  runPythonTrace: (payload) => ipcRenderer.invoke('trace:python', payload),
  runJavaScriptTrace: (payload) => ipcRenderer.invoke('trace:javascript', payload),
  runLocalTests: (payload) => ipcRenderer.invoke('test:run', payload),
  libraryHistoryList: () => ipcRenderer.invoke('library:history:list'),
  libraryHistorySave: (payload) => ipcRenderer.invoke('library:history:save', payload),
  libraryHistoryPin: (id, pinned) => ipcRenderer.invoke('library:history:pin', { id, pinned }),
  libraryHistoryDelete: (id) => ipcRenderer.invoke('library:history:delete', { id }),
  librarySnippetList: () => ipcRenderer.invoke('library:snippet:list'),
  librarySnippetSave: (payload) => ipcRenderer.invoke('library:snippet:save', payload),
  librarySnippetUpdate: (payload) => ipcRenderer.invoke('library:snippet:update', payload),
  librarySnippetSetPinned: (payload) => ipcRenderer.invoke('library:snippet:pin', payload),
  librarySnippetDelete: (payload) => ipcRenderer.invoke('library:snippet:delete', payload),
  projectImport: (payload) => ipcRenderer.invoke('project:import', payload),
  projectChooseFolder: () => ipcRenderer.invoke('project:choose-folder'),
  projectChooseFiles: () => ipcRenderer.invoke('project:choose-files'),
  projectChooseZip: () => ipcRenderer.invoke('project:choose-zip'),
  projectClose: () => ipcRenderer.invoke('project:close'),
  projectLimits: () => ipcRenderer.invoke('project:limits'),
  openCodeFile: () => ipcRenderer.invoke('dialog:open-code-file'),
  platform: typeof process !== 'undefined' ? process.platform : '',
  setTitleBarOverlay: (opts) => ipcRenderer.invoke('window:setTitleBarOverlay', opts),
});

contextBridge.exposeInMainWorld('codelens', {
  platform: typeof process !== 'undefined' ? process.platform : '',
  setTitleBarOverlay: (opts) => ipcRenderer.invoke('window:setTitleBarOverlay', opts),
  openCodeFile: () => ipcRenderer.invoke('dialog:open-code-file'),
});
