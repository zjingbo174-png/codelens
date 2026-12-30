'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { packager } = require('@electron/packager');

const root = path.resolve(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));

function findElectronZipDir() {
  const cacheRoot = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'electron', 'Cache');
  try {
    for (const entry of fs.readdirSync(cacheRoot)) {
      const dir = path.join(cacheRoot, entry);
      const zip = path.join(dir, `electron-v${pkg.devDependencies.electron.replace(/^[^0-9]*/, '')}-win32-x64.zip`);
      if (fs.existsSync(zip)) return dir;
    }
  } catch {
    /* ignore */
  }
  return null;
}

(async () => {
  const started = Date.now();
  const electronZipDir = findElectronZipDir();
  if (electronZipDir) console.log('Using cached Electron zip:', electronZipDir);
  const appPaths = await packager({
    dir: root,
    out: path.join(root, 'release'),
    name: 'CodeLens',
    platform: 'win32',
    arch: 'x64',
    icon: path.join(root, 'assets', 'icon.ico'),
    appVersion: pkg.version,
    overwrite: true,
    asar: false,
    prune: true,
    electronZipDir: electronZipDir || undefined,
    ignore: [
      /^\/release($|\/)/,
      /^\/release-installer($|\/)/,
      /^\/dist($|\/)/,
      /^\/docs($|\/)/,
      /^\/\.git($|\/)/,
      /^\/\.github($|\/)/,
      /^\/\.dsh-study($|\/)/,
      /^\/\.tmp-/,
      /^\/tmp-/,
      /^\/(?:GEMINI\.md|README\.md|electron-builder\.yml|\.gitignore|\.gitattributes)$/,
      /^\/scripts\/(?:build\.js|make-icon\.py|make-ocr.*\.py|test-.*\.js|syntax-check\.js|capture\.js|js-runner\.js|js-trace-runner\.js|py-runner\.py)$/,
      /^\/src\/lib\/analyze\.worker\.js$/,
      /^\/electron-.*\.log$/,
      /^\/ocr-test.*/,
      /^\/ocr-lang\/.*\.traineddata$/,
      /^\/src\/vendor\/.*\.map$/,
    ],
    win32metadata: {
      CompanyName: 'CodeLens',
      FileDescription: '码镜 CodeLens · AI 代码讲解助手',
      ProductName: '码镜 CodeLens',
      OriginalFilename: 'CodeLens.exe',
      InternalName: 'CodeLens',
    },
  });

  console.log('Packaged to:');
  appPaths.forEach((p) => console.log('  ' + p));
  console.log('Elapsed: ' + ((Date.now() - started) / 1000).toFixed(1) + 's');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
