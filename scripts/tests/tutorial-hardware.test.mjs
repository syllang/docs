import assert from 'node:assert/strict';
import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eda, json, read, requireTools, sylc, sylcResult } from './tutorial-test-eda.mjs';
import { fixture, sourceGuide } from './tutorial-test-source.mjs';

const fixtures = 'scripts/tests/hardware';

// Stage state is visible in the worked tables but absent from the stimulus.
// Read it after each rising edge, including edges where the value holds.
function checkTable(page, cwd, design, top, steps, registers) {
  const rows = page.rows.filter(([n]) => /^\d+$/.test(n));
  assert.deepEqual(rows.map(([n]) => n), steps.map((_, i) => String(i)), page.file);
  const payloads = { v0: ['data0', 'tag0'], v1: ['data1', 'tag1'] };
  const signals = ['clk', ...registers, ...registers.flatMap((name) => payloads[name] ?? [])];
  const select = signals.flatMap((name) => ['--signal', top + '.' + name]);
  const trace = JSON.parse(sylc(cwd, ['trace', design, '--top', top, '--vcd', 'lab.vcd',
    ...select, '--changes', '--json']));
  assert.equal(trace.vcd.provenance.status, 'verified');
  const changes = (name) => trace.signals.find((s) => s.path === top + '.' + name).changes;
  const edges = changes('clk').filter((c) => c.value === '1');
  assert.equal(edges.length, steps.length);
  function fields(values = {}) {
    return Object.entries(values).map(([key, value]) => key + '=' + value);
  }
  for (const [i, { drive, expect }] of steps.entries()) {
    function sample(name) {
      const { value } = changes(name).findLast((c) => Number(c.time) <= Number(edges[i].time));
      assert.match(value, /^[01]+$/);
      return name === 'phase' ? value : String(parseInt(value, 2));
    }
    const state = registers.flatMap((name) => {
      const value = sample(name);
      if (name === 'phase') return [value];
      const token = value === '1' && payloads[name] ? payloads[name].map(sample) : [];
      return [name + '=' + value, ...token];
    });
    const shown = rows[i].slice(1).filter((s) => /^\w+=|^\d+$/.test(s));
    const outputs = expect.status ? [] : fields(expect);
    assert.deepEqual(shown, [...fields(drive), ...state, ...outputs], `${page.file} edge ${i}`);
  }
}

function scratch(cwd, text, error) {
  writeFileSync(join(cwd, 'scratch.syl'), text);
  return sylcResult(cwd, ['check', 'scratch.syl'], error).diagnostics;
}

async function controller(t, cwd, text, sim, output) {
  scratch(cwd, text.replace('reset(rst, Phase.Idle)', ''), 'E_MIDDLE_INVALID_FSM');
  scratch(cwd, text.replace(/        \.Done => [\s\S]*?        _ =>/, '        _ =>'),
    'E_MIDDLE_FSM_MISSING_TRANSITION');
  const broken = text.replace('=> Phase.Busy', '=> Phase.Idle');
  const [issue] = scratch(cwd, broken, 'E_MIDDLE_FSM_UNREACHABLE_STATE');
  function span(loc) {
    assert.equal(loc.file, 'scratch.syl');
    return Buffer.from(broken).subarray(loc.byte_start, loc.byte_end).toString();
  }
  assert.equal(span(issue.location), '.Busy');
  assert.equal(span(issue.related[0].location), 'Phase.Idle');

  scratch(cwd, text.replace('_ => Phase.Idle', '_ => phase'), 'E_MIDDLE_FSM_ILLEGAL_STATE');
  scratch(cwd, text.replace('_ => Phase.Idle', '_ => Phase.Done'));
  assert.equal(sylc(cwd, ['sim', 'scratch.syl', ...sim.slice(2)]), output);
  await t.test('unused one-hot encodings', (sub) => {
    if (!requireTools(sub, 'iverilog', 'vvp')) return;
    const bench = 'controller_test.sv';
    copyFileSync(join(fixtures, bench), join(cwd, bench));
    sylc(cwd, ['emit', 'scratch.syl', '--top', 'JobController', '--out', 'fallback.sv']);
    for (const [rtl, next] of [['lab.sv', '001'], ['fallback.sv', '100']]) {
      eda(cwd, 'iverilog', ['-g2012', '-s', 'RecoveryBench', '-o', 'recovery', bench, rtl]);
      const result = eda(cwd, 'vvp', ['recovery']).trimEnd().split(/\r?\n/);
      assert.deepEqual(result, ['000', '011', '101', '110', '111'].map((code) => code + ' -> ' + next));
    }
  });
}

function pipeline(t, cwd, text) {
  const latency = 'E_MIDDLE_PIPELINE_LATENCY_MISMATCH';
  const flow = 'E_MIDDLE_PIPELINE_FLOW_MISMATCH';
  scratch(cwd, text.replace('out_tag := tag1', 'out_tag := tag0'), latency);
  // Both payloads share the valid chain, so breaking it must flag both paths.
  scratch(cwd, text.replace('valid := v1', 'valid := v0'), [latency, latency]);
  scratch(cwd, text.replace('flush => 0, stall => v1', 'stall => v1, flush => 0'), [flow, flow]);
}

function fir(t, cwd, text) {
  const invalid = text.replace('y: out SFixed<12, 8>', 'y: out SFixed<12, 12>')
    .replace('SFixedRescale<22, 14, 12, 8', 'SFixedRescale<22, 14, 12, 12')
    .replace(/reg result: .+/, (line) => line.replaceAll('SFixed<12, 8>', 'SFixed<12, 12>'));
  const [issue] = scratch(cwd, invalid, 'E_MIDDLE_COMPILE_ERROR');
  assert.match(issue.message, /SFixedRescale requires W > F and OUT_W > OUT_F/);
}

function lab({ slug, design, top, name, registers, output, mismatch, exercise }) {
  const check = ['check', design];
  const sim = ['sim', design, '--top', top, '--stimulus', name + '.json', '--fail-on-x'];
  const commands = [check, sim].map((args) => 'sylc ' + args.join(' '));
  sourceGuide(slug, 'syl bash json bash', commands, async (t, page, source, cwd) => {
    fixture(source, cwd, design, page.blocks[0]);
    const block = page.blocks[2];
    const steps = JSON.parse(block.source);
    assert.deepEqual(steps, json(join(fixtures, name + '_test.json')), block.where);
    const stimulus = join(cwd, name + '.json');
    writeFileSync(stimulus, block.source + '\n');
    assert.equal(sylc(cwd, check), '');
    assert.equal(sylc(cwd, sim), output);
    sylc(cwd, ['emit', design, '--top', top, '--out', 'lab.sv']);
    assert.ok(read(join(cwd, 'lab.sv')).includes('module ' + top + ' ('));
    await exercise(t, cwd, page.blocks[0].source, sim, output);

    const [edge, signal, wrong, values] = mismatch;
    const bad = structuredClone(steps);
    bad[edge].expect[signal] = wrong;
    writeFileSync(stimulus, JSON.stringify(bad));
    assert.equal(sylc(cwd, sim, 'E_SIM'), `step ${edge}, ${top}.${signal}: ${values}`);
    writeFileSync(stimulus, block.source + '\n');
    assert.equal(sylc(cwd, [...sim, '--vcd', 'lab.vcd']), output);
    checkTable(page, cwd, design, top, steps, registers);
  });
}

lab({
  slug: 'state-machines', design: 'examples/mvp/job_controller.syl', top: 'JobController',
  name: 'controller', registers: ['phase'], exercise: controller,
  output: 'JobController cycles=7\nstatus=001\n',
  mismatch: [6, 'status', '100', 'expected 100, observed 001'],
});
lab({
  slug: 'pipeline', design: 'examples/mvp/aligned_pipeline.syl', top: 'AlignedPipeline',
  name: 'pipe', registers: ['v0', 'v1'], exercise: pipeline,
  output: 'AlignedPipeline cycles=7\nout_data=0000000001100011\nout_tag=0111\nvalid=0\n',
  mismatch: [3, 'out_tag', 7, 'expected 0111, observed 0011'],
});
lab({
  slug: 'fixed-point', design: 'examples/dsp/fir3.syl', top: 'FixedFir3',
  name: 'impulse', registers: ['z1', 'z2'], exercise: fir,
  output: 'FixedFir3 cycles=7\nresult_valid=0\ny=000000000000\n',
  mismatch: [3, 'y', 127, 'expected 000001111111, observed 000010000000'],
});
