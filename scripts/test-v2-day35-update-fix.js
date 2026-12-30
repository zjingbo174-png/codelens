/* Day 35 audit: release-candidate ordering and the real NSIS restart switch.
 * Fast static/unit coverage; the installed-package relaunch is verified
 * separately by the real installer run. */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { parseSemver, compareSemver, installerArgs } = require('../src/lib/semver');

const root = path.resolve(__dirname, '..');

// A stable release outranks its release candidates. Ignoring the suffix
// (the old regex-based comparator) made v2.0.1 final look "already current"
// for an installed v2.0.1-rc.1 and hid the stable release from the updater.
assert.equal(compareSemver('2.0.1', '2.0.1-rc.1'), 1);
assert.equal(compareSemver('2.0.1-rc.1', '2.0.1'), -1);
assert.equal(compareSemver('2.0.1-rc.1', '2.0.1-rc.2'), -1);
assert.equal(compareSemver('2.0.1-rc.9', '2.0.1-rc.10'), -1);
assert.equal(compareSemver('2.0.1-beta.2', '2.0.1-rc.1'), -1);
assert.equal(compareSemver('2.0.1-alpha', '2.0.1-alpha.1'), -1);
assert.equal(compareSemver('2.0.1-1', '2.0.1-alpha'), -1);
assert.equal(compareSemver('v2.0.1+build.9', '2.0.1+build.1'), 0);
assert.equal(compareSemver('2.0.10', '2.0.9'), 1);
assert.equal(compareSemver('10.0.0', '9.99.99'), 1);
assert.equal(compareSemver('2.0.1', '2.0.1'), 0);
assert.deepEqual(parseSemver('v2.0.2'), parseSemver('2.0.2'));
assert.deepEqual(parseSemver('2.0.2-rc.1+local').prerelease, ['rc', '1']);
assert.ok(parseSemver('2.0.2-rc.1+local'));
for (const invalid of ['', 'v', '2.0', '02.0.1', '2.0.1-', '2.0.1-../../escape', '2.0.1-rc..1', '2.0.1+', '2.0.1+bad tag', 'not-a-version']) {
  assert.equal(parseSemver(invalid), null, 'invalid version accepted: ' + invalid);
}

// electron-builder's assisted installer only reads START_APP after silent
// installation when --force-run is present. /S alone exits without restarting.
assert.deepEqual(installerArgs(), ['/S', '--force-run']);
const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
assert.ok(main.includes("const installer = spawn(updateState.filePath, installerArgs(), { detached: true, stdio: 'ignore', windowsHide: true });"), 'production update must use the verified restart arguments');
assert.ok(main.includes("require('./src/lib/semver')"), 'updater must load the shared SemVer helper');
assert.ok(!main.includes("spawn(updateState.filePath, ['/S'],"), 'silent install without force-run must not return');
assert.ok(main.includes("compareSemver(version, current) <= 0"), 'updater must use SemVer ordering to decide if a release is newer');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
assert.ok(compareSemver(pkg.version, '2.0.2') >= 0, 'package version should be >= 2.0.2: ' + pkg.version);
console.log(`[pass] Day 35 update audit: SemVer prerelease/stable ordering fixed and invalid tags rejected; production NSIS args now include --force-run so the already-promised automatic relaunch can occur; v${pkg.version} metadata consistent`);
