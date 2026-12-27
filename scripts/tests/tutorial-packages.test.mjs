import assert from 'node:assert/strict';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { digest, read, sylcResult } from './tutorial-test-eda.mjs';
import { projectGuide } from './tutorial-test-source.mjs';

const ip = 'vendor/gates/rtl/Vendor.sv';
const files = [
  ['toml', 'syl.toml', 'packages/root_test.toml'],
  ['syl', 'src/top.syl', 'packages/top_test.syl'],
  ['toml', 'vendor/gates/syl.toml', 'packages/gates_test.toml'],
  ['syl', 'vendor/gates/core.syl', 'packages/core_test.syl'],
  ['verilog', ip, 'packages/vendor_test.sv'],
];
const deps = (action) => ['deps', action, '--offline', '--json'];
const show = (action) => `sylc ${deps(action).join(' ')} --diagnostics-format json` +
  ` >results/${action}.json 2>results/${action}.diagnostics.json`;
const commands = [
  'mkdir -p results',
  show('update'), show('check'),
  'cmp results/update.json results/check.json',
  'sylc check --diagnostics-format json 2>results/compiler.json',
];

// No source checkout or Git is needed for a local path package. When SYLC
// is unset, make just the installed sylc available on the child's PATH.
function offline(cwd) {
  const bin = join(cwd, 'bin');
  mkdirSync(bin);
  if (!process.env.SYLC) {
    const name = process.platform === 'win32' ? 'sylc.exe' : 'sylc';
    const sylc = process.env.PATH.split(delimiter).map((dir) => resolve(dir, name)).find(existsSync);
    assert.ok(sylc, 'Set SYLC or install sylc on PATH');
    symlinkSync(sylc, join(bin, name));
  }
  return (args, error) => sylcResult(cwd, args, error, { extraEnv: { PATH: bin } });
}

function graph(cwd) {
  return {
    schema_version: 1, dependencies: { logic: 'gates' }, ip_files: {},
    packages: [{
      name: 'gates', version: '1.0.0', path: 'vendor/gates', exports: ['core'], dependencies: {},
      files: {
        'core.syl': digest(join(cwd, 'vendor/gates/core.syl')),
        'syl.toml': digest(join(cwd, 'vendor/gates/syl.toml')),
      },
      ip_files: { 'rtl/Vendor.sv': digest(join(cwd, ip)) },
    }],
  };
}

projectGuide('packages-and-ip', files, commands, (cwd) => {
  mkdirSync(join(cwd, 'results'));
  const run = offline(cwd);
  const lock = join(cwd, 'syl.lock');
  const emit = ['emit', '--top', 'Top'];
  function resolvePackages(action) {
    const { stdout, stderr } = run(deps(action));
    assert.deepEqual(JSON.parse(stdout), graph(cwd));
    writeFileSync(join(cwd, 'results', action + '.json'), stdout);
    writeFileSync(join(cwd, 'results', action + '.diagnostics.json'), stderr);
    return stdout;
  }
  function build() {
    const update = resolvePackages('update');
    const bytes = read(lock);
    assert.equal(resolvePackages('check'), update);
    const { stdout, stderr } = run(['check']);
    assert.equal(stdout, '');
    writeFileSync(join(cwd, 'results/compiler.json'), stderr);
    const rtl = run(emit).stdout;
    assert.deepEqual([...rtl.matchAll(/^module (\w+)/gm)].map((m) => m[1]), ['Invert', 'Top']);
    assert.doesNotMatch(rtl, /Vendor/);
    assert.equal(read(lock), bytes);
    return { update, lock: bytes, rtl };
  }

  assert.match(run(['check'], 'E_DEPENDENCY_LOCK').diagnostics[0].message, /missing lockfile/);
  assert.ok(!existsSync(lock));
  const original = build();
  // The lock excludes root sources and unlisted sidecars.
  writeFileSync(join(cwd, 'vendor/gates/rtl/Other.sv'), '// unlisted\n');
  const top = join(cwd, 'src/top.syl');
  writeFileSync(top, read(top) + '// local edit\n');
  assert.equal(run(['deps', 'check', '--offline']).stdout,
    'logic -> gates\ngates 1.0.0 (vendor/gates)\n1 packages, 1 IP files\n');
  assert.deepEqual(build(), original);

  const file = join(cwd, ip);
  const vendor = read(file);
  writeFileSync(file, vendor + '// revised\n');
  for (const args of [['deps', 'check', '--offline'], ['check'], emit]) {
    const { stdout, diagnostics } = run(args, 'E_DEPENDENCY_LOCK');
    assert.equal(stdout, '');
    assert.match(diagnostics[0].message, /gates.*rtl\/Vendor\.sv/);
    assert.equal(read(lock), original.lock);
  }
  writeFileSync(file, vendor);
  assert.equal(resolvePackages('check'), original.update);
  assert.equal(run(['check']).stdout, '');
  assert.equal(run(emit).stdout, original.rtl);
  assert.equal(read(lock), original.lock);

  // An intentional update should change only the passive file's digest.
  writeFileSync(file, vendor + '// revised\n');
  const revised = build();
  assert.equal(revised.rtl, original.rtl);
  const oldHash = JSON.parse(original.update).packages[0].ip_files['rtl/Vendor.sv'];
  assert.ok(original.lock.includes(oldHash));
  assert.notEqual(digest(file), oldHash);
  assert.equal(revised.lock, original.lock.replace(oldHash, digest(file)));
});
