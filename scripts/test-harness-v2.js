'use strict';
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const root = path.resolve(__dirname, '..');
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
function freePort() { return new Promise((resolve, reject) => { const server = net.createServer(); server.once('error', reject); server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); }); }); }
async function waitFor(fn, ms, label) { const end = Date.now() + ms; let last; while (Date.now() < end) { try { const value = await fn(); if (value) return value; } catch (error) { last = error; } await sleep(60); } throw new Error('timeout waiting for ' + label + (last ? ': ' + last.message : '')); }
class Cdp {
  constructor(url) { this.ws = new WebSocket(url); this.id = 1; this.pending = new Map(); }
  open() { return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('CDP connect timeout')), 10000); this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }); this.ws.addEventListener('error', reject); this.ws.addEventListener('message', (event) => { let message; try { message = JSON.parse(event.data); } catch (_) { return; } if (message.id && this.pending.has(message.id)) { const pending = this.pending.get(message.id); this.pending.delete(message.id); message.error ? pending.reject(new Error(message.error.message || 'CDP error')) : pending.resolve(message.result); } }); }); }
  send(method, params) { const id = this.id++; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params: params || {} })); }); }
  async evaluate(expression) { const result = await Promise.race([this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }), new Promise((_, reject) => setTimeout(() => reject(new Error('CDP evaluate timeout')), 25000))]); if (result.exceptionDetails) throw new Error('page error: ' + result.exceptionDetails.text + ' ' + ((result.exceptionDetails.exception || {}).description || '')); return result.result ? result.result.value : undefined; }
  close() { try { this.ws.close(); } catch (_) { /* already closed */ } }
}
function stopProcess(state) { if (!state || !state.child) return; state.cdp && state.cdp.close(); try { spawnSync('taskkill', ['/PID', String(state.child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) { /* best effort */ } }
async function launch(userData) {
  const port = await freePort();
  const env = { ...process.env, CODELENS_DISABLE_AI: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const state = { child: null, cdp: null, userData, errors: [], consoleErrors: [] };
  state.child = spawn(electron, [root, `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`], { cwd: root, env, stdio: ['ignore', 'ignore', 'ignore'] });
  const targets = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((target) => target.type === 'page'), 20000, 'page target');
  state.cdp = new Cdp(targets[0].webSocketDebuggerUrl);
  await state.cdp.open();
  state.cdp.ws.addEventListener('message', (event) => {
    let message; try { message = JSON.parse(event.data); } catch (_) { return; }
    if (message.method === 'Runtime.exceptionThrown') state.errors.push((message.params.exceptionDetails.exception || {}).description || message.params.exceptionDetails.text);
    if (message.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(message.params.type)) state.consoleErrors.push(message.params.args.map((arg) => arg.value !== undefined ? String(arg.value) : arg.description).join(' '));
  });
  await state.cdp.send('Runtime.enable');
  await state.cdp.send('Page.enable');
  await waitFor(async () => state.cdp.evaluate(`!!(window.__codelens && window.__codelens.state && window.__codelens.state.ready && window.CodeLensProject && document.getElementById('projectTab'))`), 20000, 'application ready');
  return state;
}
async function closeState(state) { if (!state) return; stopProcess(state); await sleep(350); }

function makeZip(entries) {
  const localParts = [], centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressed = zlib.deflateRawSync(data);
    const crc = zlib.crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += 30 + name.length + compressed.length;
  }
  const cd = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cd, eocd]);
}

module.exports = { fs, path, os, zlib, root, electron, sleep, assert, freePort, waitFor, Cdp, stopProcess, launch, closeState, makeZip };
