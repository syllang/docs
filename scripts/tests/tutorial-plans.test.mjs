import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { json, read, sylc, sylcResult } from './tutorial-test-eda.mjs';
import { fixture, sourceGuide } from './tutorial-test-source.mjs';

const skid = ['examples/std/skid.syl', '--std-root', 'examples/std'];
const skidPlan = 'examples/verification/skid_test.json';
const probe = 'examples/verification/backpressure_test.syl';
const faultPlan = 'examples/verification/backpressure_test.json';
const runSkid = ['test', ...skid, '--plan', skidPlan, '--json', '--replay', 'steps.json'];
const replaySkid = ['sim', ...skid, '--top', 'SkidBuffer', '--param', 'T_WIDTH=8', '--stimulus', 'steps.json'];
const runFault = ['test', probe, '--plan', faultPlan, '--seed', '7', '--json'];
const reduce = ['--replay', 'fail.json', '--minimize', '--failure-vcd', 'fail.vcd'];
const replayFault = ['sim', probe, '--top', 'BackpressureProbe', '--param', 'INJECT=true', '--stimulus', 'fail.json'];
const commands = [
  'cargo build --locked -p sylc',
  'export PATH="$PWD/target/debug:$PATH"',
  'sylc ' + runSkid.join(' '),
  'sylc ' + replaySkid.join(' '),
  'sylc ' + [...runFault, '--diagnostics-format', 'json', ...reduce].join(' '),
  'sylc ' + replayFault.join(' '),
];

function skidChecks(cwd) {
  const data = JSON.parse(sylc(cwd, runSkid));
  assert.equal(data.schema_version, 1);
  assert.equal(data.top, 'SkidBuffer');
  assert.deepEqual(data.params, { T_WIDTH: 8 });
  assert.deepEqual([data.status, data.seed, data.ticks, data.cycles], ['PASS', 42, 7, 7]);
  assert.equal(data.monitors.full_head, 1);
  assert.deepEqual(data.scoreboards.received, { expected: 2, observed: 2, matched: 2 });
  for (const bin of ['stall', 'transfer']) {
    assert.deepEqual(data.coverage[bin], { hits: 2, min_hits: 2 });
  }
  assert.equal(data.replay.kind, 'pass');
  const original = read(join(cwd, 'steps.json'));
  const steps = JSON.parse(original);
  assert.equal(steps.length, 10);
  assert.equal(steps.filter((s) => s.clocks).length, 7);
  // The monitor and scoreboard sample before the rising edge.
  assert.deepEqual(steps.filter((s) => !s.clocks).map((s) => s.expect.down_payload),
    ['00010001', '00010001', '00100010']);
  assert.match(sylc(cwd, replaySkid), /SkidBuffer cycles=7\nup_ready=1\ndown_payload=00100010\ndown_valid=0/);

  function failingPlan(plan, code) {
    writeFileSync(join(cwd, 'changed.json'), JSON.stringify(plan));
    const result = sylcResult(cwd, ['test', ...skid, '--plan', 'changed.json', '--json',
      '--replay', 'steps.json'], code);
    return JSON.parse(result.stdout);
  }
  const wrong = json(join(cwd, skidPlan));
  wrong.scoreboards.received.expected[0] = 34;
  const { failure, replay } = failingPlan(wrong, 'E_TEST_SCOREBOARD');
  assert.deepEqual([failure.phase, failure.transaction, replay.kind], ['pre', 0, 'mismatch']);
  assert.deepEqual([failure.expected, failure.observed], ['00100010', '00010001']);
  assert.match(sylc(cwd, replaySkid, 'E_SIM'), /expected 00100010, observed 00010001/);

  // A coverage target belongs to the plan. Replaying the same pins cannot test it.
  const coverage = json(join(cwd, skidPlan));
  coverage.coverage.transfer.min_hits = 3;
  const { replay: only } = failingPlan(coverage, 'E_TEST_COVERAGE');
  assert.deepEqual([only.kind, only.cycle], ['plan_only', null]);
  assert.equal(read(join(cwd, 'steps.json')), original);
  sylc(cwd, replaySkid);
}

function faultChecks(cwd) {
  const result = sylcResult(cwd, [...runFault, ...reduce], 'E_TEST_ASSERT');
  const data = JSON.parse(result.stdout);
  assert.equal(data.schema_version, 1);
  assert.equal(data.top, 'BackpressureProbe');
  assert.deepEqual([data.status, data.seed, data.params.INJECT], ['FAIL', 7, true]);
  const { failure, replay } = data;
  assert.equal(data.cycles, 18);
  assert.equal(failure.code, 'E_TEST_ASSERT');
  assert.equal(result.diagnostics[0].location.file, probe);
  assert.match(result.diagnostics[0].message, /step 1 iteration 0 tick 18 \(rising\): cycle 19/);
  assert.deepEqual([failure.phase, failure.tick, failure.cycle], ['rising', 18, 19]);
  assert.deepEqual([replay.kind, replay.original_steps, replay.steps, replay.cycle], ['assertion', 19, 4, 4]);
  assert.equal(replay.budget_exhausted, false);
  assert.equal(json(join(cwd, 'fail.json')).length, 4);
  const trace = JSON.parse(sylc(cwd, ['trace', probe, '--top', 'BackpressureProbe', '--param', 'INJECT=true',
    '--vcd', 'fail.vcd', '--signal', 'BackpressureProbe.clk', '--json']));
  assert.equal(trace.vcd.provenance.status, 'verified');
  assert.deepEqual([trace.at, trace.signals[0].value], ['10', '1']);

  const sim = sylcResult(cwd, replayFault, 'E_SIM');
  assert.deepEqual(sim.diagnostics[0].location, result.diagnostics[0].location);
  assert.match(sim.diagnostics[0].message, /cycle 4, BackpressureProbe\.assert\[0\]: payload changed under backpressure/);

  const plan = json(join(cwd, faultPlan));
  plan.params.INJECT = false;
  writeFileSync(join(cwd, 'fixed.json'), JSON.stringify(plan));
  const fixed = JSON.parse(sylc(cwd, ['test', probe, '--plan', 'fixed.json', '--seed', '7',
    '--json', '--failure-vcd', 'fixed.vcd']));
  assert.deepEqual([fixed.status, fixed.ticks, fixed.cycles], ['PASS', 216, 216]);
  assert.ok(!existsSync(join(cwd, 'fixed.vcd')));
  assert.match(sylc(cwd, ['sim', probe, '--top', 'BackpressureProbe', '--param', 'INJECT=false',
    '--stimulus', 'fail.json']), /BackpressureProbe cycles=4/);
}

sourceGuide('test-plans', 'bash json bash bash json bash bash', commands, (t, page, source, cwd) => {
  const [first, second] = page.blocks.filter((block) => block.language === 'json');
  for (const file of [skid[0], 'examples/std/stream.syl', probe]) fixture(source, cwd, file);
  fixture(source, cwd, skidPlan, first);
  fixture(source, cwd, faultPlan, second);
  skidChecks(cwd);
  faultChecks(cwd);
});
