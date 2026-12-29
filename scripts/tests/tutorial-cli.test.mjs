import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  digest, filelist, json, read, sylc, sylcHelp, sylcResult, sylcUsageError, workspace,
} from './tutorial-test-eda.mjs';
import { checkPair, readExamples } from './tutorial-test-reader.mjs';
import { tutorialCommit } from './tutorial-test-source.mjs';

// Both tours start without any source checkout. Keep shell redirects and cd
// in the displayed text only. All processes receive fixed argument arrays.
function tour(route, blocks, exercise) {
  test(route, async (t) => {
    const pages = ['', '.zh'].map((locale) => {
      const file = `docs/${route}${locale}.mdx`;
      return readExamples(file, read(file));
    });
    checkPair(...pages, blocks.map(() => 'bash'));
    for (const page of pages) {
      await t.test(page.file, (sub) => {
        assert.ok(page.inline.has(tutorialCommit().slice(0, 7)), page.file);
        assert.deepEqual(page.blocks.map((b) => b.source), blocks.map((lines) => lines.join('\n')));
        exercise(workspace(sub), page);
      });
    }
  });
}

const show = (args) => 'sylc ' + args.join(' ');
const discover = ['capabilities', '--json'];
const check = ['check'];
const init = ['init'];
const format = ['fmt', '--check'];
const usage = ['check', '--out', 'bad.sv'];
const machineUsage = ['--machine', ...usage];
const deps = ['deps', 'check', '--offline', '--json'];
const split = ['emit', '--out-dir', 'build', '--source-map', 'build/map.json'];

tour('reference/cli', [['sylc --help', show(discover)]], (cwd, page) => {
  const help = sylcHelp(cwd);
  const caps = JSON.parse(sylc(cwd, discover));
  const commands = caps.commands.map((command) => command.name);
  assert.deepEqual([caps.schema_version, caps.default_command, commands.length], [1, 'emit', 20]);
  assert.deepEqual(page.rows.map((row) => row[0]).sort(), commands.sort());
  for (const [name, example] of page.rows) assert.equal(example.split(' ', 2).join(' '), 'sylc ' + name, example);
  for (const name of commands) assert.match(help, new RegExp(`^  ${name}\\s`, 'm'));

  for (const args of [[...check, '--diagnostics-format', 'json'], init, check, usage, machineUsage, deps, split]) {
    assert.ok(page.inline.has(show(args)), show(args));
  }
  assert.equal(sylcResult(cwd, check, 'E_CLI').stdout, '');
  sylc(cwd, init);
  assert.equal(sylc(cwd, check), '');
  sylc(cwd, format);
  const stdout = sylc(cwd, ['emit']);
  assert.match(stdout, /^module TestCounter /m);
  assert.equal(sylc(cwd, []), stdout);
  assert.match(sylcUsageError(cwd, usage), /unexpected argument '--out'/);
  const error = JSON.parse(sylcUsageError(cwd, machineUsage));
  assert.deepEqual([error.schema_version, error.status, error.exit_code], [1, 'usage_error', 2]);
  assert.deepEqual([error.usage.kind, error.usage.arguments], ['unknown_argument', ['--out']]);
  assert.deepEqual(error.diagnostics.map((d) => [d.severity, d.code]), [['error', 'E_USAGE']]);
  sylc(cwd, ['--out', 'bad.sv', 'check'], 'E_CLI');
  assert.ok(!existsSync(join(cwd, 'bad.sv')));
  assert.deepEqual(JSON.parse(sylc(cwd, deps)), {
    schema_version: 1, dependencies: {}, ip_files: {}, packages: [],
  });
  sylc(cwd, split);
  const dir = join(cwd, 'build');
  filelist(dir, ['Counter.sv', 'TestCounter.sv']);
  const map = json(join(dir, 'map.json'));
  assert.deepEqual([map.kind, map.schema_version, map.layout, map.top], ['syl.sourceMap', 1, 'split', null]);
  assert.deepEqual(map.modules.map((m) => m.name), ['Counter', 'TestCounter']);
});

const create = ['new', 'demo'];
const tests = ['test', '--json'];
const top = ['--top', 'Counter'];
const selection = ['--signal', 'Counter.count'];
const inspect = ['inspect', ...top, ...selection, '--json'];
const vcd = ['--vcd', 'counter.vcd'];
const simulate = ['sim', 'src/top.syl', ...top, '--cycles', '4', ...vcd, '--fail-on-x'];
const trace = ['trace', ...top, ...vcd, ...selection, '--changes'];
const emit = ['emit', ...top, '--out', 'counter.sv', '--source-map', 'counter.map.json'];

function native(report, passed) {
  const [entry] = report.tests;
  assert.equal(report.schema_version, undefined);
  assert.deepEqual([report.tests.length, report.passed, report.failed, report.reset_cycles],
    passed ? [1, 1, 0, 1] : [1, 0, 1, 1]);
  assert.equal(entry.name, 'TestCounter');
  assert.ok(Number.isSafeInteger(entry.elapsed_us) && entry.elapsed_us >= 0);
  assert.deepEqual([entry.status, entry.cycles, entry.failure_cycle],
    passed ? ['PASS', 17, null] : ['FAIL', 3, 3]);
}

tour('how-to/sylc', [
  [show(create), 'cd demo', show(check), show(format)],
  [show(tests) + ' > test.json', show(inspect) + ' > inspect.json'],
  [show(simulate), show(trace)],
  [show(emit)],
], (root) => {
  sylc(root, create);
  const cwd = join(root, 'demo');
  const file = join(cwd, 'src/top.syl');
  const starter = read(file);
  assert.match(starter, /next value := value \+ 1/);
  assert.match(read(join(cwd, 'syl.toml')), /name = "counter"[\s\S]+workspace_roots = \["src"\]/);
  assert.deepEqual(read(join(cwd, '.gitignore')).trim().split('\n'), [
    '/build/', '/.syl/deps/', '**/target/syl-formal/', '*.vcd',
  ]);
  sylc(root, create, 'E_INIT');
  sylc(cwd, check);
  sylc(cwd, format);
  for (const [args, name] of [[tests, 'test.json'], [inspect, 'inspect.json']]) {
    writeFileSync(join(cwd, name), sylc(cwd, args));
  }
  native(json(join(cwd, 'test.json')), true);
  const view = json(join(cwd, 'inspect.json'));
  assert.equal(view.selected, 'Counter.count');
  assert.deepEqual(view.signals.map((s) => s.id), ['Counter.count']);
  assert.equal(sylc(cwd, simulate), 'Counter cycles=4\ncount=00000011\n');
  const wave = sylc(cwd, trace);
  assert.match(wave, /ticks 0\.\.=11  sample #11/);
  assert.match(wave, /source digest verified  0 unmapped/);
  assert.deepEqual(wave.match(/^  #.*$/gm), [
    '  #0 xxxxxxxx', '  #1 00000000', '  #4 00000001', '  #7 00000010', '  #10 00000011',
  ]);
  sylc(cwd, emit);
  const rtl = join(cwd, 'counter.sv');
  assert.deepEqual(read(rtl).match(/^module \w+/gm), ['module Counter']);
  const map = json(join(cwd, 'counter.map.json'));
  assert.deepEqual([map.kind, map.schema_version, map.layout, map.top], ['syl.sourceMap', 1, 'combined', 'Counter']);
  assert.deepEqual(map.sources.map((s) => s.sha256), [digest(file)]);
  assert.deepEqual(map.modules.map((m) => [m.name, m.sha256]), [['Counter', digest(rtl)]]);

  const missing = ['inspect', ...top, '--signal', 'Counter.missing', '--json'];
  assert.equal(sylcResult(cwd, missing, 'E_INSPECT_SIGNAL').stdout, '');
  const full = JSON.parse(sylc(cwd, ['inspect', ...top, '--json']));
  assert.equal(full.selected, null);
  assert.deepEqual(full.signals.map((s) => s.id).sort(), ['Counter.clk', 'Counter.count', 'Counter.rst', 'Counter.value']);

  // Keep the original waveform. Only the implementation changes, so static
  // checks still pass but both the native assertion and digest check fail.
  writeFileSync(file, starter.replace('value + 1', 'value + 2'));
  sylc(cwd, check);
  native(JSON.parse(sylcResult(cwd, tests, 'E_TEST').stdout), false);
  assert.equal(sylcResult(cwd, trace, 'E_TRACE_STALE').stdout, '');
  writeFileSync(file, starter);
  sylc(cwd, check);
  native(JSON.parse(sylc(cwd, tests)), true);
  assert.equal(sylc(cwd, trace), wave);
});
