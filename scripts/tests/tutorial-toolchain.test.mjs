import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { checkPair, readExamples } from './tutorial-test-reader.mjs';
import {
  digest, eda, filelist, json, read, requireTools, sourceMap, sylc, workspace,
} from './tutorial-test-eda.mjs';

function guide(name, inventory, exercise) {
  test(`how-to/${name}`, async (t) => {
    const pages = ['', '.zh'].map((locale) => {
      const file = `docs/how-to/${name}${locale}.mdx`;
      return readExamples(file, read(file));
    });
    checkPair(pages[0], pages[1], inventory.split(' '));

    for (const page of pages) {
      await t.test(page.file, async (subtest) => {
        const cwd = workspace(subtest);
        // Compare displayed commands as inert text. Only fixed argv arrays run.
        const commands = page.blocks.filter((b) => b.language === 'bash')
          .flatMap((b) => b.source.replace(/\\\n\s*/g, ' ').split('\n'));
        function example(args, error) {
          const shown = 'sylc ' + args.join(' ');
          assert.ok(commands.includes(shown), `Missing command: ${shown}`);
          return sylc(cwd, args, error);
        }
        await exercise(subtest, cwd, page.blocks, example);
      });
    }
  });
}

const counterFiles = ['Counter.sv', 'CounterPair.sv'];
const lint = (dir, top) =>
  eda(dir, 'verilator', ['--lint-only', '--sv', '--top-module', top, '-f', 'filelist.f']);

function counter(cwd, blocks, example) {
  const source = blocks.find((b) => b.language === 'syl');
  writeFileSync(join(cwd, 'counter.syl'), source.source + '\n');
  assert.equal(example(['check', 'counter.syl']), '');
  assert.equal(blocks.find((b) => b.language === 'text').source, counterFiles.join('\n'));
}

async function emission(t, cwd, blocks, example) {
  counter(cwd, blocks, example);
  const args = ['emit', 'counter.syl', '--top'];
  example([...args, 'CounterPair', '--out', 'counter_pair.sv']);
  const combined = read(join(cwd, 'counter_pair.sv'));
  assert.equal(combined, sylc(cwd, [...args, 'CounterPair']));
  assert.deepEqual([...combined.matchAll(/^module (\w+)/gm)].map((m) => m[1]), ['Counter', 'CounterPair']);

  for (const [top, output, modules] of [
    ['CounterPair', 'rtl', ['Counter', 'CounterPair']],
    ['Counter', 'leaf_rtl', ['Counter']],
    ['counter.CounterPair', 'rtl_qualified', ['Counter', 'CounterPair']],
  ]) {
    example([...args, top, '--out-dir', output, '--source-map', output + '/map.json', '--source-comments']);
    const dir = join(cwd, output);
    filelist(dir, modules.map((name) => name + '.sv'));
    const map = sourceMap(cwd, dir, modules, ['counter.syl'], true);
    assert.match(read(join(dir, 'Counter.sv')), /^\/\/ source: .*counter\.syl:1$/m);
    if (modules.length === 2) {
      const instances = map.modules[1].symbols.filter((s) => s.kind === 'instance');
      assert.deepEqual(instances.map((s) => [s.name, s.target]), [
        ['left_inst', 'Counter'], ['right_inst', 'Counter'],
      ]);
    }
  }
  for (const file of counterFiles) {
    assert.equal(read(join(cwd, 'rtl', file)), read(join(cwd, 'rtl_qualified', file)));
  }
  const error = example([...args, 'MissingTop', '--out-dir', 'bad_out'], 'E_EMIT_TOP');
  assert.match(error, /unknown top module .*MissingTop/);
  assert.ok(!existsSync(join(cwd, 'bad_out')));
  await t.test('Verilator reads the emitted filelist', (subtest) => {
    if (requireTools(subtest, 'verilator')) lint(join(cwd, 'rtl'), 'CounterPair');
  });
}

guide('systemverilog-emission', 'syl bash bash bash text bash bash bash bash bash', emission);

function report(dir, top, files) {
  filelist(dir, files);
  const data = json(join(dir, 'report.json'));
  assert.equal(data.schema_version, 1);
  assert.equal(data.top, top);
  assert.deepEqual(data.filelist, files);
  assert.ok(read(join(dir, 'interface.md')).includes(top));
  return data;
}

function widths(cwd, example) {
  const [small, large] = [8, 16].map((width) => {
    const output = 'width' + width;
    const stdout = example(['synth', 'counter.syl', '--top', 'CounterPair', '--param', 'W=' + width,
      '--target', 'generic', '--out-dir', output, '--json']);
    const dir = join(cwd, output);
    const data = report(dir, 'CounterPair', counterFiles);
    assert.deepEqual(JSON.parse(stdout), data);
    // The packaged RTL already binds W. Yosys must see that same width
    // without a second parameter override in the synthesis script.
    assert.deepEqual([data.mode, data.parameters], ['concrete', { W: String(width) }]);
    const sum = data.interface.ports.find((p) => p.name === 'sum');
    assert.deepEqual([sum.width_expr, sum.effective_width], ['W', width]);
    const rtl = read(join(dir, 'CounterPair.sv'));
    assert.equal(rtl.match(/^\s*localparam W = (\d+)$/m)?.[1], String(width));
    const script = read(join(dir, 'synth.ys'));
    assert.doesNotMatch(script, /^\s*chparam\b/m);
    assert.deepEqual(script.match(/^read_verilog .*$/gm), counterFiles.map((f) => 'read_verilog -sv -defer ' + f));
    const { synthesis } = data;
    assert.equal(synthesis.target, 'generic');
    assert.deepEqual(synthesis.parameters, { W: width });
    assert.equal(synthesis.port_widths.sum, width);
    assert.equal(synthesis.resources.ff, 2 * width);
    assert.ok(synthesis.resources.lut > 0);
    for (const file of ['synth.ys', 'rtl.json', 'rtl-path.txt', 'netlist.json', 'yosys.log']) {
      assert.ok(existsSync(join(dir, file)), file);
    }
    return data;
  });

  const { delta, ...current } = JSON.parse(example(['report', 'width16', '--compare', 'width8', '--json']));
  assert.deepEqual(current, large);
  assert.deepEqual(delta.previous_parameters, small.synthesis.parameters);
  // LUT mapping varies by Yosys version. Compare this run's actual measurements.
  for (const key of ['ff', 'lut']) {
    const difference = large.synthesis.resources[key] - small.synthesis.resources[key];
    assert.ok(difference > 0);
    assert.equal(delta.resources[key], difference);
  }
  assert.equal(delta.memory_bits, 0);
  const reverse = example(['report', 'width8', '--compare', 'width16']);
  assert.ok(reverse.includes(`LUT -${delta.resources.lut}  FF -${delta.resources.ff}`));
  assert.ok(reverse.includes('Parameter values differ.'));
  const incompatible = example(['report', 'width16', '--compare', 'build'], 'E_REPORT');
  assert.match(incompatible, /requires two synthesis reports/);
  const bad = example(['synth', 'counter.syl', '--top', 'Counter', '--param', 'W=0', '--out-dir', 'bad_width'], 'E_SYNTH');
  assert.match(bad, /dimension W = 0/);
  assert.ok(!existsSync(join(cwd, 'bad_width')));
}

async function verification(t, cwd, blocks, example) {
  counter(cwd, blocks, example);
  example(['emit', 'counter.syl', '--top', 'CounterPair', '--out-dir', 'rtl', '--source-comments']);
  const rtl = join(cwd, 'rtl');
  filelist(rtl, counterFiles);
  example(['build', 'counter.syl', '--top', 'CounterPair', '--out-dir', 'build']);
  const bundle = report(join(cwd, 'build'), 'CounterPair', counterFiles);
  assert.deepEqual([bundle.mode, bundle.parameters], ['template', {}]);
  assert.match(read(join(cwd, 'build', 'CounterPair.sv')), /^\s*parameter W = 16$/m);
  assert.equal(bundle.synthesis, null);
  await t.test('Verilator lint', (subtest) => {
    if (requireTools(subtest, 'verilator')) lint(rtl, 'CounterPair');
  });
  await t.test('Yosys hierarchy, width specialization and signed report changes', (subtest) => {
    if (!requireTools(subtest, 'yosys')) return;
    eda(rtl, 'yosys', ['-p', 'read_verilog -sv Counter.sv CounterPair.sv; hierarchy -check -top CounterPair; proc; check -assert']);
    widths(cwd, example);
  });
}

guide('verilator-and-yosys', 'bash syl bash text bash bash bash bash bash bash bash bash bash', verification);

const importArgs = ['import-sv', 'vendor.sv', '--top', 'Vendor', '--name', 'Bias', '--out-dir', 'generated',
  '--param', 'W=8', '--param', 'BIAS=-2', '--port', 'signal=x', '--domain', 'D', '--clock', 'clk',
  '--reset', 'rst_n:async-low'];
const boundTop = ['--top', 'Top', 'top.syl', '--binding', 'generated/Bias.json', '--out-dir'];
const mixedFiles = ['external.0.sv', 'external.1.sv', 'Top.sv'];

function binding(cwd) {
  const dir = join(cwd, 'generated');
  const data = json(join(dir, 'Bias.json'));
  assert.equal(data.schema_version, 1);
  assert.deepEqual(data.sources, [{ path: '../vendor.sv', sha256: digest(join(cwd, 'vendor.sv')) }]);
  assert.deepEqual(data.adapter, { path: 'Bias.sv', sha256: digest(join(dir, 'Bias.sv')) });
  assert.deepEqual(data.declaration, { path: 'Bias.syl', sha256: digest(join(dir, 'Bias.syl')) });
  const { abi } = data;
  assert.deepEqual([abi.module, abi.cell, abi.domain], ['Vendor', 'Bias', 'D']);
  assert.deepEqual(abi.parameters.map((p) => [p.name, p.value, p.overridden]), [
    ['W', '8', true], ['BIAS', '-2', true], ['ENABLE', '1', false],
  ]);
  assert.deepEqual(abi.ports.map((p) => [p.sv_name, p.syl_name, p.syl_type]), [
    ['clk', 'clk', 'Clock<D>'], ['rst_n', 'rst_n', 'Reset<D, Async, ActiveLow>'],
    ['signal', 'x', 'SInt<8>'], ['result', 'result', 'SInt<8>'],
  ]);
  const adapter = read(join(dir, 'Bias.sv'));
  assert.ok(adapter.includes("Vendor #(.W(32'sh8), .BIAS(4'she))"));
  assert.ok(adapter.includes('.signal(x)'));
}

async function mixedBundle(t, cwd, output) {
  const dir = join(cwd, output);
  const data = report(dir, 'Top', mixedFiles);
  assert.deepEqual(data.bindings, [{ cell: 'Bias', sources: mixedFiles.slice(0, 2) }]);
  assert.equal(read(join(dir, mixedFiles[0])), read(join(cwd, 'vendor.sv')));
  assert.equal(read(join(dir, mixedFiles[1])), read(join(cwd, 'generated/Bias.sv')));
  lint(dir, 'Top');
  await t.test(`Icarus checks signed bias and asynchronous reset in ${output}`, (subtest) => {
    if (!requireTools(subtest, 'iverilog', 'vvp')) return;
    eda(dir, 'iverilog', ['-g2012', '-s', 'tb', '-o', 'test', '-f', 'filelist.f', '../bench.sv']);
    assert.equal(eda(dir, 'vvp', ['test']).trim(), 'PASS');
  });
  return data;
}

function staleBindings(cwd) {
  const files = ['generated/Bias.syl', 'generated/Bias.sv', 'vendor.sv'];
  const snapshot = () => [...files, 'generated/Bias.json'].map((file) => digest(join(cwd, file)));
  for (const name of files) {
    const file = join(cwd, name);
    const original = read(file);
    writeFileSync(file, original + '\n');
    const changed = snapshot();
    const checks = [[...importArgs, '--check'], ['build', ...boundTop, 'stale']];
    // Reimport accepts an updated vendor but protects hand-edited generated files.
    if (name !== 'vendor.sv') checks.push(importArgs);
    for (const args of checks) {
      const message = sylc(cwd, args, 'E_IMPORT_SV');
      assert.match(message, /stale binding/);
      assert.ok(message.replaceAll('\\', '/').endsWith(name), message);
      assert.deepEqual(snapshot(), changed, 'a failed check must preserve the edited source and binding');
    }
    assert.ok(!existsSync(join(cwd, 'stale')));
    if (name === 'vendor.sv') sylc(cwd, importArgs);
    else writeFileSync(file, original);
    sylc(cwd, [...importArgs, '--check']);
    binding(cwd);
  }
  sylc(cwd, ['build', ...boundTop, 'repaired']);
  assert.equal(read(join(cwd, 'repaired/external.0.sv')), read(join(cwd, 'vendor.sv')));
}

async function externalIP(t, cwd, blocks, example) {
  if (!requireTools(t, 'verilator')) return;
  const [vendor, source, bench] = blocks.filter((b) => b.language === 'verilog' || b.language === 'syl');
  writeFileSync(join(cwd, 'vendor.sv'), vendor.source + '\n');
  writeFileSync(join(cwd, 'top.syl'), source.source + '\n');
  writeFileSync(join(cwd, 'bench.sv'), bench.source + '\n');
  example(importArgs);
  assert.equal(example([...importArgs, '--check']), '');
  binding(cwd);
  example(['check', 'top.syl']);
  const stdout = example(['build', ...boundTop, 'rtl', '--source-map', 'rtl/map.json', '--json']);
  const bundle = await mixedBundle(t, cwd, 'rtl');
  assert.deepEqual(JSON.parse(stdout), bundle);
  const map = sourceMap(cwd, join(cwd, 'rtl'), ['Top'], ['generated/Bias.syl', 'top.syl'], false);
  const bias = map.modules[0].symbols.find((s) => s.kind === 'instance');
  assert.deepEqual([bias.name, bias.target, bias.external], ['bias_inst', 'Bias', true]);

  await t.test('Yosys synthesizes the mixed IP', async (subtest) => {
    if (!requireTools(subtest, 'yosys')) return;
    example(['synth', ...boundTop, 'mapped']);
    const mapped = await mixedBundle(subtest, cwd, 'mapped');
    assert.deepEqual(JSON.parse(example(['report', 'mapped', '--json'])), mapped);
    assert.equal(mapped.synthesis.resources.ff, 8);
    assert.equal(read(join(cwd, 'mapped/Top.sv')), read(join(cwd, 'rtl/Top.sv')));
  });
  staleBindings(cwd);
}

guide('extern-and-ip', 'verilog bash bash syl verilog bash bash bash bash', externalIP);
