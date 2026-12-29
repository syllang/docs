import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { eda, json, read, requireTools, sylc, sylcUsageError, workspace } from './tutorial-test-eda.mjs';
import { checkPair, readExamples } from './tutorial-test-reader.mjs';
import { tutorialCommit } from './tutorial-test-source.mjs';

const guide = 'how-to/signed-register-fields';
const fixtures = 'scripts/tests/signed-csr';
const files = [
  [0, 'registers.toml', 'registers_test.toml'],
  [2, 'bias_test.c', 'bias_test.c'],
  [3, 'bias_test.rs', 'bias_test.rs'],
  [5, 'top.syl', 'top_test.syl'],
  [6, 'steps.json', 'steps_test.json'],
];
const validate = ['csr', 'registers.toml', '--check'];
const generate = ['csr', 'registers.toml', '--out-dir', 'generated', '--wiring'];
const root = ['--package-root', 'generated'];
const wiring = ['check', ...root, 'generated/PixelCsrWiring.syl'];
const check = ['check', ...root, 'top.syl'];
const simulate = (steps) => ['sim', ...root, 'top.syl', '--top', 'Top', '--stimulus', steps, '--fail-on-x'];
const emit = ['emit', ...root, 'top.syl', '--top', 'Top', '--out', 'top.sv'];
const consumers = [
  ['cc', ['-std=c11', '-Wall', '-Wextra', '-Werror', '-Igenerated', 'bias_test.c'], 'bias_c'],
  ['rustc', ['--edition=2024', '-Dwarnings', 'bias_test.rs'], 'bias_rs'],
];
const show = (args) => 'sylc ' + args.join(' ');
const commands = [
  [1, [validate, generate, wiring].map(show)],
  [4, consumers.flatMap(([tool, args, exe]) => [[tool, ...args, '-o', exe].join(' '), './' + exe])],
  [7, [check, simulate('steps.json'), emit].map(show)],
];

function prepare(page, cwd) {
  assert.ok(page.inline.has(tutorialCommit().slice(0, 7)), page.file);
  for (const [index, expected] of commands) {
    const block = page.blocks[index];
    assert.deepEqual(block.source.split('\n'), expected, block.where);
  }
  // Compile only reviewed copies. Keep MDX shell snippets and host code inert.
  for (const [index, name, fixture] of files) {
    const block = page.blocks[index];
    const reviewed = join(fixtures, fixture);
    assert.ok(page.inline.has(name), page.file + ' missing ' + name);
    assert.equal(block.source + '\n', read(reviewed), block.where);
    copyFileSync(reviewed, join(cwd, name));
  }

  const hex = (value, digits) => '0x' + value.toString(16).padStart(digits, '0');
  const rows = page.rows.filter(([value]) => /^-?\d+$/.test(value));
  assert.deepEqual(rows, [-128, -1, 0, 127].map((value) => [
    String(value), hex(value & 255, 2), hex((value & 255) << 8, 8), hex(value & 65535, 4),
  ]), page.file);
}

function generateBank(cwd) {
  const before = readdirSync(cwd).sort();
  assert.equal(sylc(cwd, validate), '');
  assert.deepEqual(readdirSync(cwd).sort(), before);
  assert.match(sylcUsageError(cwd, [...validate, '--wiring']), /--check.*--wiring/);
  sylc(cwd, generate);
  sylc(cwd, wiring);
  const reference = read(join(cwd, 'generated/PixelCsr.md'));
  assert.ok(reference.includes('Stored reset value `0x0000ff80`'));
  assert.ok(reference.includes('| 15:8 | `bias` | RW | `0x0000ff00` | `0xff` (-1) |'));
  assert.match(read(join(cwd, 'generated/PixelCsr.syl')), /rw_transform_bias: out UInt<8>/);
  assert.match(read(join(cwd, 'generated/PixelCsrWiring.syl')), /rw_transform_bias: SInt<8>/);

  const original = read(join(cwd, 'registers.toml'));
  const edited = join(cwd, 'edited_test.toml');
  for (const reset of ['255', '0xff', '-129']) {
    writeFileSync(edited, original.replace('reset = -1', 'reset = ' + reset));
    assert.match(sylc(cwd, ['csr', 'edited_test.toml', '--check'], 'E_CSR_RESET'), /-128\.\.=127/);
  }
  writeFileSync(edited, original.replace('signed = true, ', ''));
  assert.match(sylc(cwd, ['csr', 'edited_test.toml', '--check'], 'E_CSR_RESET'), /unsigned/);
  assert.match(sylc(cwd, ['explain', 'E_CSR_RESET']), /^E_CSR_RESET\b/);

  // Raw bits 0xff encode -1. All generated files must agree, and asking
  // for the wiring template must leave the flat artifacts byte-identical.
  writeFileSync(edited, original.replace('reset = -1', 'reset = "0xff"'));
  sylc(cwd, ['csr', 'edited_test.toml', '--out-dir', 'quoted', '--wiring']);
  sylc(cwd, ['csr', 'registers.toml', '--out-dir', 'flat']);
  const flat = ['PixelCsr.h', 'PixelCsr.md', 'PixelCsr.rs', 'PixelCsr.syl'];
  const full = [...flat, 'PixelCsrWiring.syl'];
  assert.deepEqual(readdirSync(join(cwd, 'generated')).sort(), full);
  for (const [dir, expected] of [['quoted', full], ['flat', flat]]) {
    assert.deepEqual(readdirSync(join(cwd, dir)).sort(), expected);
    for (const name of expected) {
      assert.deepEqual(readFileSync(join(cwd, dir, name)), readFileSync(join(cwd, 'generated', name)), name);
    }
  }
}

function wiringFaults(cwd) {
  sylc(cwd, ['check', 'top.syl'], Array(4).fill('E_IMPORT_RESOLVE'));
  const decode = 'syl_pixelcsr_transform_bias_decode';
  const top = read(join(cwd, 'top.syl'));
  writeFileSync(join(cwd, 'double_test.syl'), 'use PixelCsr.' + decode + '\n' +
    top.replace(':= regs.rw_transform_bias', ':= ' + decode + '(regs.rw_transform_bias)'));
  assert.match(sylc(cwd, ['check', ...root, 'double_test.syl'], 'E_MIDDLE_TYPE_MISMATCH'),
    /expected UInt<8>, got SInt<8>/);
}

function laneFaults(cwd, steps) {
  for (const [field, value, gain] of [['bus_wstrb', 1, 0], ['bus_wdata', 128, 128]]) {
    const bad = structuredClone(steps);
    bad[3].drive[field] = value;
    const name = 'bad_test.json';
    writeFileSync(join(cwd, name), JSON.stringify(bad));
    assert.match(sylc(cwd, simulate(name), 'E_SIM'), /^step 3, Top\./);
    // Both faults leave bias at zero. Only the wrong strobe overwrites gain.
    Object.assign(bad[3].expect, { gain, raw: 0, extended: 0 });
    writeFileSync(join(cwd, name), JSON.stringify(bad.slice(0, 4)));
    assert.match(sylc(cwd, simulate(name)), /^Top cycles=4\n/);
  }
}

function sweep(cwd, steps) {
  // Continue with gain set to unity and interrupts enabled.
  // Exercise all the values from the C and Rust loops through the bus too.
  const vectors = steps.slice();
  for (let value = -128; value <= 127; value++) {
    const raw = value & 255;
    const field = raw << 8;
    vectors.push({
      drive: { bus_addr: 20, bus_write: 1, bus_wstrb: 2, bus_wdata: field },
      clocks: ['clk'], expect: { raw, extended: value & 65535, gain: 128, enabled: 1, bus_err: 0 },
    }, {
      drive: { bus_write: 0 },
      clocks: ['clk'], expect: { bus_rsp_valid: 1, bus_rdata: 0x10080 | field, bus_err: 0 },
    });
  }
  writeFileSync(join(cwd, 'sweep_test.json'), JSON.stringify(vectors));
  assert.equal(sylc(cwd, simulate('sweep_test.json')).split('\n')[0], 'Top cycles=' + vectors.length);
  return vectors;
}

function rtl(t, cwd, vectors) {
  if (!requireTools(t, 'iverilog', 'vvp')) return;
  const inputs = ['rst', 'bus_req_valid', 'bus_rsp_ready', 'bus_addr', 'bus_write',
    'bus_wdata', 'bus_wstrb', 'busy', 'done_set'];
  const outputs = ['bus_req_ready', 'bus_rsp_valid', 'bus_err', 'bus_rdata',
    'start', 'done', 'enabled', 'gain', 'raw', 'extended'];
  const pins = {};
  const lines = vectors.map(({ drive, clocks }) => {
    assert.deepEqual(clocks, ['clk']);
    Object.assign(pins, drive);
    return inputs.map((key) => pins[key]).join(' ');
  });
  writeFileSync(join(cwd, 'drive_test.txt'), lines.join('\n') + '\n');
  copyFileSync(join(fixtures, 'bias_test.sv'), join(cwd, 'bias_test.sv'));
  eda(cwd, 'iverilog', ['-g2012', '-s', 'BiasTest', '-o', 'bias.vvp', 'top.sv', 'bias_test.sv']);
  const samples = eda(cwd, 'vvp', ['bias.vvp']).split(/\r?\n/).filter((s) => s.startsWith('sample '));
  assert.equal(samples.length, vectors.length);
  for (const [i, { expect }] of vectors.entries()) {
    const values = samples[i].split(' ').slice(1).map(Number);
    assert.equal(values.length, outputs.length);
    assert.ok(values.every(Number.isInteger), 'RTL unknown at step ' + i);
    for (const [key, value] of Object.entries(expect)) {
      assert.equal(values[outputs.indexOf(key)], value, 'RTL step ' + i + ', ' + key);
    }
  }
}

test(guide, async (t) => {
  const pages = ['', '.zh'].map((locale) => {
    const file = 'docs/' + guide + locale + '.mdx';
    return readExamples(file, read(file));
  });
  checkPair(...pages, 'toml bash c rust bash syl json bash'.split(' '));
  for (const page of pages) {
    await t.test(page.file, async (sub) => {
      const cwd = workspace(sub);
      prepare(page, cwd);
      generateBank(cwd);
      for (const [tool, args, exe] of consumers) {
        await sub.test(exe, (host) => {
          if (!requireTools(host, tool)) return;
          eda(cwd, tool, [...args, '-o', exe]);
          assert.equal(eda(cwd, join(cwd, exe), []), '');
        });
      }
      sylc(cwd, check);
      const sim = simulate('steps.json');
      const output = sylc(cwd, sim);
      const final = ['Top cycles=11', 'raw=01111111', 'extended=0000000001111111',
        'start=0', 'done=0', 'enabled=1', 'gain=10000000'];
      for (const line of final) {
        assert.ok(page.inline.has(line), page.file + ' missing ' + line);
        assert.ok(output.split('\n').includes(line), line);
      }
      sylc(cwd, emit);
      assert.match(read(join(cwd, 'top.sv')), /^module Top \(/m);
      const steps = json(join(cwd, 'steps.json'));
      wiringFaults(cwd);
      laneFaults(cwd, steps);
      assert.equal(sylc(cwd, sim), output);
      const vectors = sweep(cwd, steps);
      await sub.test('Icarus byte writes and readbacks', (bench) => rtl(bench, cwd, vectors));
    });
  }
});
