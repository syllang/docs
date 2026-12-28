import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { json, read, sylc, sylcResult, workspace } from './tutorial-test-eda.mjs';
import { checkPair, readExamples } from './tutorial-test-reader.mjs';
import { checkout, fixture } from './tutorial-test-source.mjs';

const skid = 'examples/std/skid.syl';
const wrapper = 'examples/formal/checked_skid.syl';
const plan = 'examples/verification/skid_test.json';
const buffer = [skid, '--top', 'SkidBuffer', '--param', 'T_WIDTH=8'];
const checked = [wrapper, '--top', 'CheckedSkid'];
const run = ['test', skid, '--plan', plan, '--replay', 'skid.json', '--json'];
const simulate = (design, steps, wave) =>
  ['sim', ...design, '--stimulus', steps, '--vcd', wave, '--fail-on-x', '--strict-unique'];
const original = simulate(buffer, 'skid.json', 'skid.vcd');
const changed = simulate(buffer, 'changed.json', 'changed.vcd');
const replay = simulate(checked, 'skid.json', 'checked.vcd');
const formal = [...checked, '--assume-stream', 'up', '--depth', '8'];
const prove = ['prove', ...formal, '--json'];
const cover = ['cover', ...formal, '--cover-stream', 'down', '--json'];
const payload = 'SkidBuffer.down.payload';
const inspect = ['inspect', ...buffer, '--signal', payload, '--json'];
const trace = ['trace', ...buffer, '--vcd', 'skid.vcd', '--signal', payload];
const changes = [...trace, '--changes', '--json'];
const compare = [...trace, '--compare', 'changed.vcd', '--clock', 'SkidBuffer.clk', '--json'];
const wrapped = ['trace', ...checked, '--vcd', 'checked.vcd', '--signal', 'CheckedSkid.down.payload', '--changes', '--json'];
const blocks = [[run, original], [prove, cover], [inspect, changes], [changed, compare], [replay, wrapped]];

function planExercises(cwd, output) {
  const wrong = json(join(cwd, plan));
  wrong.scoreboards.received.expected[1] = 35;
  writeFileSync(join(cwd, 'wrong.json'), JSON.stringify(wrong));
  const failure = ['test', skid, '--plan', 'wrong.json', '--failure-vcd', 'failure.vcd', '--json'];
  const { failure: miss } = JSON.parse(sylcResult(cwd, failure, 'E_TEST_SCOREBOARD').stdout);
  assert.deepEqual([miss.cycle, miss.expected, miss.observed], [5, '00100011', '00100010']);
  assert.match(read(join(cwd, 'failure.vcd')), /\$enddefinitions/);

  const threshold = json(join(cwd, plan));
  threshold.coverage.stall.min_hits = 3;
  writeFileSync(join(cwd, 'threshold.json'), JSON.stringify(threshold));
  const raised = ['test', skid, '--plan', 'threshold.json', '--replay', 'steps.json', '--json'];
  const report = JSON.parse(sylcResult(cwd, raised, 'E_TEST_COVERAGE').stdout);
  assert.deepEqual([report.replay.kind, report.scoreboards.received.matched], ['plan_only', 2]);
  assert.deepEqual(report.coverage.stall, { hits: 2, min_hits: 3 });
  assert.deepEqual(json(join(cwd, 'steps.json')), json(join(cwd, 'skid.json')));
  assert.equal(sylc(cwd, simulate(buffer, 'steps.json', 'steps.vcd')), output);
}

function compareInputs(cwd) {
  const text = read(join(cwd, 'skid.json'));
  assert.equal(text.match(/00100010/g)?.length, 2);
  const edited = text.replaceAll('00100010', '00100011');
  const steps = JSON.parse(edited);
  assert.equal(steps.filter((s) => s.drive?.up_payload === '00100011').length, 1);
  assert.equal(steps.filter((s) => s.expect?.down_payload === '00100011').length, 1);
  writeFileSync(join(cwd, 'changed.json'), edited);
  assert.match(sylc(cwd, changed), /^down_payload=00100011$/m);
  const { vcd, comparison: right, mismatch: diff } =
    JSON.parse(sylcResult(cwd, compare, 'E_TRACE_MISMATCH').stdout);
  assert.equal(vcd.provenance.status, 'verified');
  assert.deepEqual(right.vcd.provenance, vcd.provenance);
  assert.deepEqual([right.equal, right.coverage.complete, right.coverage.left_edges, right.coverage.right_edges],
    [false, true, '7', '7']);
  // Clock-aligned time is an edge ordinal. The VCD ticks are separate fields.
  assert.deepEqual([right.clock, diff.path, diff.alignment, diff.time], ['SkidBuffer.clk', payload, 'rising_edge', '5']);
  assert.deepEqual([diff.left_tick, diff.right_tick, diff.left, diff.right], ['15', '15', '00100010', '00100011']);
  const stale = changes.map((arg) => arg === 'T_WIDTH=8' ? 'T_WIDTH=16' : arg);
  assert.equal(sylcResult(cwd, stale, 'E_TRACE_STALE').stdout, '');
}

function exercise(source, cwd) {
  for (const file of [skid, wrapper, plan, 'examples/std/stream.syl', 'examples/std/contract.syl']) {
    fixture(source, cwd, file);
  }
  const result = JSON.parse(sylc(cwd, run));
  assert.deepEqual([result.status, result.seed, result.cycles, result.assertions], ['PASS', 42, 7, 0]);
  assert.deepEqual([result.scoreboards.received.matched, result.coverage.stall.hits, result.coverage.transfer.hits],
    [2, 2, 2]);
  const output = sylc(cwd, original);
  assert.equal(output, 'SkidBuffer cycles=7\nup_ready=1\ndown_payload=00100010\ndown_valid=0\n');
  planExercises(cwd, output);
  if (process.env.SYL_RUN_FORMAL === '1') {
    const proof = JSON.parse(sylc(cwd, prove));
    assert.deepEqual([proof.status, proof.depth, proof.assertions.length], ['proved', 8, 2]);
    assert.deepEqual(proof.environment.hold_valid_and_payload_after_stall, ['up']);
    const witness = JSON.parse(sylc(cwd, cover));
    assert.deepEqual([witness.status, witness.goal.kind, witness.goal.stream], ['covered', 'stall_then_transfer', 'down']);
  }

  const [signal] = JSON.parse(sylc(cwd, inspect)).signals;
  assert.deepEqual([signal.id, signal.width, signal.drivers[0].signal], [payload, 8, 'SkidBuffer.head']);
  const first = JSON.parse(sylc(cwd, changes));
  assert.equal(first.vcd.provenance.status, 'verified');
  assert.deepEqual(first.signals[0].changes.map(({ time, value }) => [time, value]),
    [['0', 'xxxxxxxx'], ['1', '00000000'], ['4', '00010001'], ['15', '00100010']]);
  compareInputs(cwd);
  assert.equal(sylc(cwd, replay), output.replace('SkidBuffer', 'CheckedSkid'));
  const second = JSON.parse(sylc(cwd, wrapped));
  assert.deepEqual([second.vcd.provenance.status, second.signals[0].path], ['verified', 'CheckedSkid.down.payload']);
  assert.deepEqual(second.signals[0].changes, first.signals[0].changes);
  const query = ['inspect', ...checked, '--signal', 'CheckedSkid.down.payload', '--json'];
  assert.equal(JSON.parse(sylc(cwd, query)).signals[0].drivers[0].signal, 'CheckedSkid.buffered.payload');
}

test('reference/roadmap', async (t) => {
  const pages = ['', '.zh'].map((locale) => {
    const file = `docs/reference/roadmap${locale}.mdx`;
    return readExamples(file, read(file));
  });
  checkPair(...pages, blocks.map(() => 'sh'));
  // Render the reviewed argv for comparison only. Never execute the page text.
  const expected = blocks.map((pair) => pair.map((args) => 'sylc ' + args.join(' ')).join('\n'));
  for (const page of pages) {
    assert.deepEqual(page.blocks.map((b) => b.source), expected, page.file);
    for (const token of ['E_TEST_SCOREBOARD', 'E_TEST_COVERAGE', 'plan_only', '00100010', '00100011',
      'E_TRACE_MISMATCH', 'T_WIDTH=16', 'E_TRACE_STALE', 'CheckedSkid.buffered.payload']) {
      assert.ok(page.inline.has(token), `${page.file} missing ${token}`);
    }
  }
  const source = checkout(t);
  if (!source) return;
  for (const page of pages) {
    await t.test(page.file, (sub) => {
      assert.ok(page.inline.has(source.pin.slice(0, 7)));
      exercise(source.root, workspace(sub));
    });
  }
});
