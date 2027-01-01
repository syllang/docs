import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  digest, eda, json, read, requireTools, sylc, sylcResult, sylcUsageError, workspace,
} from './tutorial-test-eda.mjs';
import { standaloneGuide } from './tutorial-test-source.mjs';

const fixture = (name) => resolve('scripts/tests/replay', name);
const block = (language, name) => [language, read(fixture(name)).trimEnd()];
const bash = (...lines) => ['bash', lines.join('\n')];
const show = (args) => 'sylc ' + args.join(' ');
const source = 'backpressure_test.syl';
const top = 'BackpressureProbe';
const selected = 'selected_test.json';
const saved = 'case_test.json';
const steps = 'steps_test.json';
const plan = ['--plan', 'plan_test.json'];
const select = ['instance', source, '--top', top, '--param', 'INJECT=true', '--out', selected];
const bound = [source, '--instance', selected];
const inspect = ['inspect', ...bound, '--json'];
const emit = ['emit', ...bound, '--out', 'bound_test.sv'];
const capture = ['test', source, ...plan, '--case-out', saved, '--replay', steps, '--minimize', '--json'];
const plain = ['sim', source, '--top', top, '--stimulus', steps];
const injected = ['sim', ...bound, '--stimulus', steps];
const replay = ['replay', source, '--case', saved];
const receive = [...replay, '--stimulus-out', 'returned_test.json', '--json'];
const compare = [...replay, '--compare-source', '--json'];
const conflict = [...replay, '--param', 'INJECT=false', '--json'];
const retest = ['test', 'receiver/' + source, ...plan, '--json'];
const rom = 'rom_test.syl';
const image = 'images/main_test.hex';
const resource = ['--resource', 'fw_test.hex=' + image];
const pin = ['instance', rom, '--top', 'Rom', ...resource, '--out', 'rom_binding_test.json'];
const runRom = ['sim', rom, '--instance', 'rom_binding_test.json'];
const testRom = ['test', rom, '--plan', 'rom_plan_test.json', ...resource, '--case-out', 'rom_case_test.json', '--json'];
const replayRom = ['replay', rom, '--case', 'rom_case_test.json'];
const checker = fixture('read_case_test.py');

const blocks = [
  block('syl', source),
  bash(show(select), show(['check', ...bound]), show(inspect) + ' > inspect_test.json', show(emit)),
  block('json', 'plan_test.json'),
  bash(show(capture) + ' > report_test.json'),
  bash("python3 - <<'PYTHON'", read(checker).trimEnd(), 'PYTHON'),
  bash(show(plain), show(injected)),
  bash('mkdir receiver', 'cp backpressure_test.syl case_test.json receiver/',
    '(cd receiver && ' + show(receive) + ' > replay_test.json)',
    'cmp steps_test.json receiver/returned_test.json', 'cat receiver/replay_test.json'),
  bash('(cd receiver && ' + show(replay) + ' --json)', '(cd receiver && ' + show(compare) + ')'),
  block('syl', rom),
  block('json', 'rom_plan_test.json'),
  bash('mkdir images', "printf '00\\n00\\n' > fw_test.hex", "printf '5a\\n01\\n' > images/main_test.hex",
    show(pin), show([...runRom, ...resource, '--cycles', '1'])),
  bash(show(testRom) + ' > rom_report_test.json'),
  bash(show([...replayRom, '--json']), show([...replayRom, ...resource, '--json'])),
];

function report(cwd, args, error, file) {
  const { stdout, diagnostics } = sylcResult(cwd, args, error);
  if (file) writeFileSync(join(cwd, file), stdout);
  const data = JSON.parse(stdout);
  assert.equal(data.schema_version, 1);
  return { data, issue: diagnostics[0] };
}

function mismatch(cwd, args, status) {
  const result = report(cwd, args, 'E_REPLAY_MISMATCH');
  assert.equal(result.data.status, status);
  return result;
}

function sender(cwd) {
  for (const name of [source, 'plan_test.json']) copyFileSync(fixture(name), join(cwd, name));
  sylc(cwd, select);
  const instance = json(join(cwd, selected));
  assert.deepEqual(
    [instance.mode, instance.top, instance.module, instance.parameters, instance.defaulted, instance.port_widths.payload],
    ['concrete', 'backpressure_test.BackpressureProbe', top, { INJECT: true }, [], 8],
  );
  assert.equal(instance.inputs[0].sha256, digest(join(cwd, source)));
  sylc(cwd, ['check', ...bound]);
  assert.equal(report(cwd, inspect, undefined, 'inspect_test.json').data.hierarchy[0].parameters.INJECT, true);
  sylc(cwd, emit);
  assert.ok(read(join(cwd, 'bound_test.sv')).includes("localparam INJECT = 1'b1"));

  sylc(cwd, ['test', ...bound, ...plan], 'E_TEST_ASSERT');
  const { data, issue } = report(cwd, capture, 'E_TEST_ASSERT', 'report_test.json');
  assert.deepEqual([issue.location.start_line, issue.location.start_column], [26, 5]);
  assert.deepEqual([data.status, data.ticks, data.cycles, data.failure.tick, data.failure.cycle,
    data.failure.phase, data.replay.original_steps, data.replay.steps], ['FAIL', 19, 18, 18, 19, 'rising', 19, 4]);
  // Use the reviewed Python file for the displayed here-document. It also
  // checks the saved instance, stimulus, seed and both failure cycles.
  assert.equal(eda(cwd, 'python3', ['-I', '-B', checker]), 'assertion BackpressureProbe.assert[0] rising\n');
  assert.deepEqual(json(join(cwd, steps)), [
    { active: '0', ready: '1', rst: '1' }, { rst: '0' }, { active: '1', ready: '0' }, { ready: '0' },
  ].map((drive) => ({ drive, clocks: ['clk'] })));
  assert.equal(sylc(cwd, plain), 'BackpressureProbe cycles=4\nvalid=1\npayload=00000000\n');
  const failure = sylcResult(cwd, injected, 'E_SIM').diagnostics[0];
  assert.match(failure.message, /cycle 4, backpressure_test\.BackpressureProbe\.assert\[0\]/);
  assert.deepEqual([failure.location.start_line, failure.location.start_column], [26, 5]);
  mismatch(cwd, conflict, 'input_mismatch');
  assert.match(sylcUsageError(cwd, [...replay, '--instance', selected, '--json']), /--instance/);
  const invalid = report(cwd, ['replay', source, '--case', steps, '--json'], 'E_REPLAY_INPUT');
  assert.equal(invalid.data.status, 'invalid');
}

function receiver(cwd) {
  const dir = join(cwd, 'receiver');
  mkdirSync(dir);
  for (const name of [source, saved]) copyFileSync(join(cwd, name), join(dir, name));
  const { data } = report(dir, receive, undefined, 'replay_test.json');
  assert.deepEqual(readFileSync(join(dir, 'returned_test.json')), readFileSync(join(cwd, steps)));
  assert.deepEqual([data.status, data.kind, data.original_cycle, data.replay_cycle], ['reproduced', 'assertion', 19, 4]);
  const event = data.observed;
  assert.deepEqual(
    [event.step, event.phase, event.cycle, event.path, event.message, event.location.line, event.location.column],
    [3, 'rising', 4, 'BackpressureProbe.assert[0]', 'payload changed under backpressure', 26, 5],
  );

  const original = read(fixture(source));
  writeFileSync(join(dir, source), original.replace('advance := active\n', 'advance := active and ready\n'));
  mismatch(dir, [...replay, '--json'], 'input_mismatch');
  mismatch(dir, compare, 'passed');
  const full = report(cwd, retest).data;
  assert.deepEqual([full.status, full.ticks], ['PASS', 216]);
  writeFileSync(join(dir, source), original.replace('payload changed', 'payload moved'));
  const changed = mismatch(dir, compare, 'different_failure');
  assert.equal(changed.data.observed.message, 'payload moved under backpressure');
  assert.equal(read(join(cwd, source)), original);
}

function firmware(cwd) {
  for (const name of [rom, 'rom_plan_test.json']) copyFileSync(fixture(name), join(cwd, name));
  mkdirSync(join(cwd, 'images'));
  writeFileSync(join(cwd, 'fw_test.hex'), '00\n00\n');
  const writeImage = (byte) => writeFileSync(join(cwd, image), '5a\n' + byte + '\n');
  writeImage('01');
  sylc(cwd, pin);
  const binding = json(join(cwd, 'rom_binding_test.json'));
  assert.deepEqual(binding.resources, [
    { declared: 'fw_test.hex', source: 'override', path: image, sha256: digest(join(cwd, image)) },
  ]);
  assert.match(sylc(cwd, [...runRom, ...resource, '--cycles', '1']), /^q=01011010$/m);
  sylc(cwd, [...runRom, '--cycles', '1'], 'E_RESOURCE');
  const failure = report(cwd, testRom, 'E_TEST_EXPECT', 'rom_report_test.json').data.failure;
  assert.deepEqual([failure.path, failure.phase, failure.cycle, failure.expected, failure.observed],
    ['Rom.q', 'post', 1, '00000000', '01011010']);
  assert.deepEqual(json(join(cwd, 'rom_case_test.json')).instance, binding);
  const absent = mismatch(cwd, [...replayRom, '--json'], 'input_mismatch');
  assert.equal(absent.issue.location.start_line, 2);
  const boundReplay = [...replayRom, ...resource, '--json'];
  const result = report(cwd, boundReplay).data;
  assert.deepEqual([result.status, result.kind, result.observed.phase, result.observed.cycle, result.observed.observed],
    ['reproduced', 'mismatch', 'post', 1, '01011010']);
  writeImage('02');
  assert.match(mismatch(cwd, boundReplay, 'input_mismatch').issue.message, /SHA-256/);
  writeImage('01');
  assert.equal(report(cwd, boundReplay).data.status, 'reproduced');
}

standaloneGuide('reproduce-a-failing-test', blocks, (t, page) => {
  for (const args of [conflict, retest]) assert.ok(page.inline.has(show(args)), page.file + ' missing ' + show(args));
  firmware(workspace(t));
  if (!requireTools(t, 'python3')) return;
  const cwd = workspace(t);
  sender(cwd);
  receiver(cwd);
});
