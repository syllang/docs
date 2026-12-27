import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { digest, read, sylcResult, workspace } from './tutorial-test-eda.mjs';
import { checkPair, readExamples } from './tutorial-test-reader.mjs';
import { tutorialCommit } from './tutorial-test-source.mjs';

const ip = 'vendor/gates/rtl/Vendor.sv';
const files = [
  ['syl.toml', 'root_test.toml'],
  ['src/top.syl', 'top_test.syl'],
  ['vendor/gates/syl.toml', 'gates_test.toml'],
  ['vendor/gates/core.syl', 'core_test.syl'],
  [ip, 'vendor_test.sv'],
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

function project(cwd, page) {
  assert.ok(page.inline.has(tutorialCommit().slice(0, 7)), page.file);
  assert.deepEqual(page.blocks[5].source.split('\n'), commands, page.file);
  for (const [i, [path, fixture]] of files.entries()) {
    const block = page.blocks[i];
    const reviewed = join('scripts/tests/packages', fixture);
    assert.ok(page.inline.has(path), `${page.file} missing ${path}`);
    assert.equal(block.source + '\n', read(reviewed), block.where);
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    copyFileSync(reviewed, join(cwd, path));
  }
  mkdirSync(join(cwd, 'results'));
}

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

function exercise(cwd) {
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
}

test('how-to/packages-and-ip', async (t) => {
  const pages = ['', '.zh'].map((locale) => {
    const file = `docs/how-to/packages-and-ip${locale}.mdx`;
    return readExamples(file, read(file));
  });
  checkPair(pages[0], pages[1], ['toml', 'syl', 'toml', 'syl', 'verilog', 'bash']);
  for (const page of pages) {
    await t.test(page.file, (sub) => {
      const cwd = workspace(sub);
      project(cwd, page);
      exercise(cwd);
    });
  }
});
