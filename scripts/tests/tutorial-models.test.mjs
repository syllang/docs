import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eda, read, requireTools, sylc } from './tutorial-test-eda.mjs';
import { fixture, sourceGuide } from './tutorial-test-source.mjs';

const build = ['build', '--locked', '-p', 'sylc', '--bin', 'sylc', '--example', 'model_register'];
const integration = ['test', '--locked', '-p', 'sylc', '--test', 'model_examples_test'];
const script = 'scripts/model_examples_test.py';
const design = 'examples/models/register.syl';
const stimulus = 'examples/models/stimulus.json';
const python = 'examples/models/register.py';
const rust = 'target/debug/examples/model_register';
const sim = (top) => ['sim', design, '--top', top, '--stimulus', stimulus];
const swap = [...sim('Swap'), '--reference-model', python];
const mixed = [...sim('MixedSwap'), '--extern-model', 'MixedSwap.ip=examples/models/icarus.py',
  '--reference-model', rust, '--vcd', 'target/mixed.vcd'];

const commands = [
  'cargo ' + build.join(' '),
  'target/debug/sylc ' + swap.join(' '),
  'target/debug/sylc ' + mixed.join(' '),
  'python3 ' + script,
  'cargo ' + integration.join(' '),
];

function checkHistory(cwd, failed) {
  const trace = JSON.parse(sylc(cwd, ['trace', design, '--top', 'MixedSwap', '--vcd', 'target/mixed.vcd',
    '--signal', 'MixedSwap.q', '--signal', 'MixedSwap.ip.q', '--changes', '--json']));
  assert.equal(trace.vcd.provenance.status, 'verified');
  assert.equal(trace.vcd.end, failed ? '4' : '18');
  assert.deepEqual(trace.signals.map((s) => s.path).sort(), ['MixedSwap.ip.q', 'MixedSwap.q']);
  for (const signal of trace.signals) {
    assert.deepEqual(signal.changes.map(({ time, value }) => [time, value]), failed ? [
      ['0', 'xxxxxxxx'], ['1', '00000000'], ['4', '11011110'],
    ] : [
      ['0', 'xxxxxxxx'], ['1', '00000000'], ['4', '00100001'],
      ['11', '001101xz'], ['14', '00000000'], ['17', '10100101'],
    ]);
  }
}

async function models(t, page, source, cwd) {
  fixture(source, cwd, stimulus, page.blocks[1]);
  for (const file of [design, python, 'examples/models/icarus.py',
    'examples/models/vendor_register.sv', 'examples/models/register_bridge.sv']) {
    fixture(source, cwd, file);
  }
  if (!requireTools(t, 'python3')) return;
  assert.equal(sylc(cwd, swap), 'reference samples=19\nSwap cycles=6\nq=10100101\n');

  await t.test('Rust and Python peers in both directions', async (peers) => {
    if (!requireTools(peers, 'cargo')) return;
    const options = {
      extraEnv: { CARGO_TARGET_DIR: join(source, 'target'), PYTHONDONTWRITEBYTECODE: '1' },
      timeout: 300_000,
    };
    eda(source, 'cargo', build, options);
    assert.equal(eda(source, 'python3', [script], options), 'PASS Rust and Python register models\n');
    await peers.test('Icarus against Rust and the injected RTL fault', (rtl) => {
      if (!requireTools(rtl, 'iverilog', 'vvp')) return;
      fixture(source, cwd, rust);
      assert.equal(sylc(cwd, mixed), 'reference samples=19\nMixedSwap cycles=6\nq=10100101\n');
      checkHistory(cwd, false);
      // Check the same temporary RTL fault against Rust as well as the
      // Python reference exercised by the compiler integration test.
      const vendor = join(cwd, 'examples/models/vendor_register.sv');
      writeFileSync(vendor, read(vendor).replace('q <= d;', 'q <= ~d;'));
      assert.equal(sylc(cwd, mixed, 'E_SIM'),
        'step 1, rising (cycle 2, sample 4): reference mismatch at MixedSwap.q: expected 00100001, observed 11011110');
      checkHistory(cwd, true);
      const output = eda(source, 'cargo', integration, options);
      assert.match(output, /icarus_register_agrees_with_reference_until_an_rtl_bug_is_introduced \.\.\. ok/);
    });
  });
}

sourceGuide('reference-models', 'bash json bash bash bash bash', commands, models);
