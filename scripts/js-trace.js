/*
 * CodeLens JavaScript trace collector.
 *
 * A small learning debugger, not a security sandbox. It runs the learner's
 * trusted script in a separate Node/Electron-Node process, records real
 * Debugger pauses, and writes trace metadata to a separate file. User output
 * stays on real stdout/stderr and can never corrupt the trace protocol.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');

const MAX_STEPS = 500;
const MAX_OUTPUT_CHARS = 65536;
const MAX_VALUE_CHARS = 180;
const IGNORED_NAMES = new Set(['module', 'exports', 'require', '__filename', '__dirname', 'arguments']);
const DEBUGGER_LINE = /^(?:Debugger listening on ws:\/\/\S+|For help, see: https:\/\/nodejs.org\/learn\/getting-started\/debugging|Debugger attached\.|Waiting for the debugger to disconnect\.\.\.|Debugger ending on ws:\/\/\S+)$/;

const sourceFile = path.resolve(process.argv[2]);
const traceFile = path.resolve(process.argv[3]);
const inputFile = path.resolve(process.argv[4]);
const source = fs.readFileSync(sourceFile, 'utf8').replace(/^\uFEFF/, '');
const sourceLines = source.split(/\r?\n/);
const cwd = path.dirname(sourceFile);

const steps = [];
let truncated = false;
let traceDone = false;
let debuggee = null;
let socket = null;
let nextMessageId = 1;
const pending = new Map();
const breakpoints = new Set();
const breakpointRequests = [];
let previewDepth = 0;
let previewFunction = '';
let initialHandled = false;
let ended = false;
let rawStdout = '';
let rawStderr = '';
const stdoutDecoder = new StringDecoder('utf8');
const stderrDecoder = new StringDecoder('utf8');

function appendLimited(current, text, limit) {
  if (!text || current.length >= limit) return current;
  return current + text.slice(0, limit - current.length);
}

function cleanStderr(text) {
  return text.split(/\r?\n/).filter((line) => !DEBUGGER_LINE.test(line.trim())).join('\n');
}

function errorFromStderr(text) {
  const lines = cleanStderr(text).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const line = lines.find((item) => /^[A-Za-z_$][\w$]*Error:/.test(item)) || lines[lines.length - 1] || '';
  const match = /^([A-Za-z_$][\w$]*Error):\s*(.*)$/.exec(line);
  return { type: match ? match[1] : 'RuntimeError', message: match ? match[2] : (line || '程序真实运行失败') };
}

function writeResult() {
  if (ended) return;
  ended = true;
  const clean = cleanStderr(rawStderr);
  const exitCode = debuggee && typeof debuggee.exitCode === 'number' ? debuggee.exitCode : -1;
  const payload = exitCode === 0
    ? { ok: true, steps, stdout: rawStdout, stderr: clean, truncated }
    : { ok: false, steps: [], stdout: rawStdout, stderr: clean, error: errorFromStderr(rawStderr), exitCode };
  try { fs.writeFileSync(traceFile, JSON.stringify(payload), 'utf8'); }
  catch (err) { try { process.stderr.write('CodeLens tracer could not write trace: ' + err.message + '\n'); } catch {} }
}

function closeSocket() {
  try { if (socket && socket.readyState === 1) socket.close(); } catch {}
}

function outputValue(remote, forConsole) {
  if (!remote || typeof remote !== 'object') return String(remote);
  if (Object.prototype.hasOwnProperty.call(remote, 'value')) {
    if (typeof remote.value === 'string') return forConsole ? remote.value : JSON.stringify(remote.value);
    return String(remote.value);
  }
  if (remote.type === 'undefined') return 'undefined';
  if (remote.subtype === 'null') return 'null';
  if (remote.type === 'function') {
    const name = /^(?:async\s+)?function\s*([\w$]*)/.exec(remote.description || '');
    return 'ƒ ' + (name && name[1] ? name[1] + '()' : '匿名函数');
  }
  if (remote.unserializableValue != null) return String(remote.unserializableValue);
  let text;
  try { text = remote.description != null ? String(remote.description) : String(remote.type || 'undefined'); }
  catch { text = '<无法显示>'; }
  return text.length > MAX_VALUE_CHARS ? text.slice(0, MAX_VALUE_CHARS - 1) + '…' : text;
}

function sourceText(line) {
  const text = sourceLines[line - 1] != null ? sourceLines[line - 1].trim() : '';
  return text.length > 90 ? text.slice(0, 89) + '…' : text;
}

function appendStep(step) {
  if (traceDone) return false;
  if (steps.length >= MAX_STEPS) {
    stopTracing();
    return false;
  }
  steps.push(step);
  return true;
}

function send(method, params) {
  return new Promise((resolve) => {
    if (!socket || socket.readyState !== 1) { resolve(null); return; }
    const id = nextMessageId++;
    pending.set(id, resolve);
    try { socket.send(JSON.stringify({ id, method, params: params || {} })); }
    catch { pending.delete(id); resolve(null); }
  });
}

async function snapshot(frame) {
  const rows = new Map();
  const scopes = (frame.scopeChain || []).filter((scope) => scope && scope.type !== 'global' && scope.object && scope.object.objectId);
  for (const scope of scopes) {
    const result = await send('Runtime.getProperties', { objectId: scope.object.objectId, ownProperties: true, generatePreview: false });
    const properties = result && Array.isArray(result.result) ? result.result : [];
    for (const property of properties) {
      const name = property && property.name;
      if (typeof name !== 'string' || !property.enumerable || IGNORED_NAMES.has(name) || name.startsWith('__')) continue;
      rows.set(name, { name, value: outputValue(property.value || {}) });
    }
  }
  return Array.from(rows.values());
}

async function stopTracing() {
  if (traceDone) return;
  traceDone = true;
  truncated = true;
  for (const id of Array.from(breakpoints)) await send('Debugger.removeBreakpoint', { breakpointId: id });
  breakpoints.clear();
  await send('Debugger.resume');
}

async function onPaused(params) {
  const frames = params && Array.isArray(params.callFrames) ? params.callFrames : [];
  const top = frames[0];
  if (!top || !top.location) return;
  if (steps.length >= MAX_STEPS) { await stopTracing(); return; }
  const line = top.location.lineNumber + 1;
  const fn = typeof top.functionName === 'string' ? top.functionName : '';
  const depth = frames.length;
  const vars = await snapshot(top);
  const entered = fn && (fn !== previewFunction || depth > previewDepth);
  if (entered) {
    const callLine = top.functionLocation && Number.isInteger(top.functionLocation.lineNumber)
      ? top.functionLocation.lineNumber + 1 : line;
    appendStep({
      line: callLine, event: 'call', title: '调用函数 ' + fn + '()',
      detail: '进入函数 ' + fn + '；变量快照是本次调用刚收到的真实参数。', vars,
    });
    if (traceDone) return;
  }
  if (steps.length === 0) {
    appendStep({
      line, event: 'start', title: '开始执行',
      detail: '程序启动，停在第一条可执行语句；变量快照是执行该行前的真实状态。', vars,
    });
  } else {
    const text = sourceText(line);
    appendStep({
      line, event: 'line', title: '执行第 ' + line + ' 行',
      detail: (text ? '运行到 `' + text + '`' : '运行到这一行') + '；变量是执行该行之前的真实快照。', vars,
    });
  }
  previewFunction = fn;
  previewDepth = depth;
  if (!traceDone) await send('Debugger.resume');
}

function onConsole(params) {
  if (traceDone || !steps.length || !params || !Array.isArray(params.args)) return;
  const type = params.type || 'log';
  const stream = (type === 'error' || type === 'warning' || type === 'assert') ? 'errorOutput' : 'output';
  const line = params.args.map((arg) => outputValue(arg, true)).join(' ') + '\n';
  const last = steps[steps.length - 1];
  last[stream] = appendLimited(last[stream] || '', line, MAX_OUTPUT_CHARS);
}

function setupScript(id) {
  if (breakpointRequests.length) return;
  for (let line = 1; line <= sourceLines.length; line++) {
    breakpointRequests.push(send('Debugger.setBreakpoint', {
      location: { scriptId: id, lineNumber: line - 1, columnNumber: 0 },
    }).then((result) => {
      if (result && result.breakpointId) breakpoints.add(result.breakpointId);
    }));
  }
}

async function begin(params) {
  const frames = params.callFrames || [];
  const top = frames[0];
  if (!top || !top.location) return;
  setupScript(top.location.scriptId);
  await Promise.all(breakpointRequests);
  const line = top.location.lineNumber + 1;
  const vars = await snapshot(top);
  appendStep({
    line, event: 'start', title: '开始执行',
    detail: '程序启动，停在第一条可执行语句；变量快照是执行该行前的真实状态。', vars,
  });
  previewFunction = '';
  previewDepth = frames.length;
  await new Promise((resolve) => setTimeout(resolve, 20));
  await send('Debugger.resume');
}

function attachProtocol(url) {
  socket = new WebSocket(url);
  socket.addEventListener('message', async (message) => {
    let parsed;
    try { parsed = JSON.parse(typeof message.data === 'string' ? message.data : Buffer.from(message.data).toString('utf8')); }
    catch { return; }
    if (parsed.id && pending.has(parsed.id)) {
      const resolve = pending.get(parsed.id);
      pending.delete(parsed.id);
      resolve(parsed.result || null);
      return;
    }
    if (parsed.method === 'Runtime.consoleAPICalled') { onConsole(parsed.params); return; }
    if (parsed.method !== 'Debugger.paused') return;
    if (!initialHandled) {
      initialHandled = true;
      await begin(parsed.params);
    } else {
      try { await onPaused(parsed.params); }
      catch { try { await send('Debugger.resume'); } catch {} }
    }
  });
  socket.addEventListener('error', () => {});
  socket.addEventListener('close', () => {
    for (const resolve of pending.values()) resolve(null);
    pending.clear();
  });
  socket.addEventListener('open', async () => {
    await send('Runtime.enable');
    await send('Debugger.enable');
    await send('Debugger.setPauseOnExceptions', { state: 'none' });
    await send('Runtime.runIfWaitingForDebugger');
  });
}

process.stdin.pause();
try {
  const env = Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' });
  debuggee = spawn(process.execPath, ['--inspect-brk=0', sourceFile], {
    cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
} catch (err) {
  try { fs.writeFileSync(traceFile, JSON.stringify({ ok: false, steps: [], stdout: '', stderr: err.message, error: { type: 'RuntimeError', message: err.message } }), 'utf8'); } catch {}
  process.exit(0);
}

const inputStream = fs.createReadStream(inputFile);
inputStream.on('error', () => {});
inputStream.pipe(debuggee.stdin);
debuggee.stdin.on('error', () => {});
debuggee.stdout.on('data', (chunk) => {
  rawStdout = appendLimited(rawStdout, stdoutDecoder.write(chunk), MAX_OUTPUT_CHARS);
});
debuggee.stderr.on('data', (chunk) => {
  rawStderr = appendLimited(rawStderr, stderrDecoder.write(chunk), MAX_OUTPUT_CHARS);
  if (!socket) {
    const match = /(ws:\/\/[^\s]+)/.exec(rawStderr);
    if (match) {
      try { attachProtocol(match[1]); } catch (err) { try { writeResult(); } catch {} }
    }
  }
  if (/Waiting for the debugger to disconnect/.test(rawStderr)) closeSocket();
});
debuggee.on('error', () => {});
debuggee.on('close', () => {
  closeSocket();
  writeResult();
});
