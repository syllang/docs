import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { checkPair, readExamples } from './tutorial-test-reader.mjs';
import { stimulus } from './tutorial-test-stimulus.mjs';

// CI builds the pinned checkout. Set SYLC to a local build to run pnpm check:tutorials.
const compiler = process.env.SYLC ? resolve(process.env.SYLC) : 'sylc';
const read = (path) => readFileSync(path, 'utf8');
const examplesIn = (file) => readExamples(file, read(file));

// Each source fence is consumed once, in reading order. Successive versions
// of a design and deliberate failures always get their own project directory.
const lessons = {
  'first-cell': {
    fences: 'bash bash syl bash syl bash bash verilog syl bash',
    examples: [
      { file: 'alu_add.syl', top: 'Add8' },
      { file: 'alu_add.syl', top: 'AluAdd8', showRTL: true },
      { file: 'bad_driver.syl', error: 'E_MIDDLE_DUPLICATE_HARDWARE_DRIVER', line: 'sum := b' },
    ],
  },
  'sequential-counter-sim': {
    fences: 'syl bash verilog cpp bash text',
    examples: [{ file: 'counter8.syl', top: 'Counter8', showRTL: true, out: 'Counter8.sv' }],
  },
  'multi-file-project': {
    fences: 'bash toml syl syl bash bash json bash bash text',
    examples: [{ files: ['syl.toml', 'src/frontend.syl', 'src/main.syl'], top: 'PulseSkidTop' }],
  },
  'interfaces-and-pipelines': {
    fences: 'syl syl bash syl bash',
    examples: [
      { file: 'pipeline_demo.syl', declarations: true },
      { file: 'pipeline_demo.syl', top: 'TwoStagePipe' },
      { file: 'bad_dir.syl', error: 'E_MIDDLE_NOT_DRIVABLE', line: 'up.valid := 1' },
    ],
  },
  'cdc-and-fifo': {
    fences: 'syl bash syl syl bash syl bash bash',
    examples: [
      { file: 'bad_cdc.syl', error: 'E_MIDDLE_CDC_VIOLATION', line: 'next stage_b := stage_a' },
      { file: 'synchronizer.syl', top: 'TwoStageBitSync' },
      { file: 'cdc_fifo.syl', top: 'CdcFifoBridge' },
      { file: 'async_stream_bridge.syl', top: 'AsyncStreamBridge' },
    ],
  },
};

function workspace(t) {
  const directory = mkdtempSync(join(tmpdir(), 'syl-tutorial-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

// The executable, options and paths always come from the test plan, never MDX.
function sylc(cwd, args, errors = []) {
  const result = spawnSync(compiler, ['--diagnostics-format', 'json', ...args], {
    cwd,
    env: { ...process.env, SYL_STD_ROOT: undefined },
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.error) throw result.error;
  const { status, stdout, stderr } = result;
  const context = `sylc ${args.join(' ')} exited ${status}\n${stderr}`;
  assert.equal(status, errors.length ? 1 : 0, context);
  const report = JSON.parse(stderr);
  assert.equal(report.schema_version, 1, context);
  assert.deepEqual(
    report.diagnostics.map(({ severity, code }) => [severity, code]),
    errors.map((code) => ['error', code]),
    context,
  );
  return { stdout, report };
}

test('both tutorial indexes cover the tested lessons and starter workflow', () => {
  const revision = process.env.SYL_TUTORIAL_COMMIT?.slice(0, 7) ?? '89853af';
  for (const locale of ['', '.zh']) {
    const pages = JSON.parse(read(`docs/tutorials/meta${locale}.json`)).pages;
    assert.deepEqual(pages, ['index', ...Object.keys(lessons)]);
    for (const name of ['index', 'first-cell']) {
      const page = examplesIn(`docs/tutorials/${name}${locale}.mdx`);
      const commands = page.blocks.filter((b) => b.language === 'bash');
      assert.equal(
        commands[0].source,
        `git checkout ${revision}\ncargo install --locked --path crates/sylc\nsylc --version`,
        commands[0].where,
      );
      assert.equal(
        commands[1].source,
        'sylc new demo\ncd demo\nsylc check\nsylc fmt --check\nsylc test',
        commands[1].where,
      );
    }
  }
});

test('starter project checks, formats and runs its generated test', (t) => {
  const cwd = workspace(t);
  sylc(cwd, ['new', 'demo']);
  const demo = join(cwd, 'demo');
  sylc(demo, ['check']);
  sylc(demo, ['fmt', '--check']);
  const { stdout } = sylc(demo, ['test']);
  assert.match(stdout, /^PASS TestCounter /m);
  assert.match(stdout, /^1 passed, 0 failed$/m);
});

// Compare the worked table's numeric cells with the actual simulation inputs
// and outputs. Explanations and punctuation can differ across languages.
function checkPackedVectors(page) {
  const hex = (n, width = 2) => '0x' + n.toString(16).toUpperCase().padStart(width, '0');
  const rows = page.rows.filter((tokens) => tokens.some((v) => v.startsWith("9'b")));
  const expected = stimulus.AluAdd8.map(({ drive: { a, b, use_xor }, expect: { rsp } }) => {
    const sum = rsp >> 1;
    const flag = rsp & 1;
    return [
      String(a), hex(a), String(b), hex(b), String(use_xor), use_xor ? 'a xor b' : 'a + b',
      String(sum), hex(sum), String(flag), `9'b${sum.toString(2).padStart(8, '0')}_${flag}`, hex(rsp, 3),
    ];
  });
  assert.deepEqual(rows, expected, `${page.file} packed output vectors`);
}

function emitProject(cwd, page, report) {
  const json = page.blocks.find((b) => b.language === 'json');
  assert.deepEqual(JSON.parse(json.source), report, json.where);
  sylc(cwd, ['emit', '--out-dir', 'sv_out', '--filelist', 'sv_out/files.f', '--source-comments', '.']);
  const dir = join(cwd, 'sv_out');
  const list = read(join(dir, 'files.f')).trimEnd();
  const shown = page.blocks.find((b) => b.language === 'text');
  assert.equal(list, shown.source, shown.where);
  const files = readdirSync(dir).filter((file) => file.endsWith('.sv'));
  assert.deepEqual(list.split('\n').sort(), files.sort());
  // Also exercise the explicit-manifest and disabled-library probes.
  sylc(cwd, ['emit', '--manifest', 'syl.toml', '--out', 'design.sv']);
  const design = read(join(cwd, 'design.sv'));
  for (const file of files) assert.ok(design.includes(`module ${file.slice(0, -3)} `), file);
  sylc(cwd, ['--no-std', 'check'], Array(3).fill('E_IMPORT_RESOLVE'));

  const rtl = read(join(dir, 'PulseSkidTop.sv'));
  assert.match(rtl, /^\/\/ source: .*\/src\/main\.syl:\d+$/m);
  return rtl;
}

function simulate(cwd, top, input, steps = stimulus[top]) {
  assert.ok(steps?.length && steps.every((s) => Object.keys(s.expect).length), `missing checks for ${top}`);
  writeFileSync(join(cwd, 'test_stimulus.json'), JSON.stringify(steps));
  const { stdout } = sylc(cwd, [
    'sim', input, '--top', top, '--backend', 'cpu-ref',
    '--strict-unique', '--fail-on-x', '--stimulus', 'test_stimulus.json',
  ]);
  const cycles = steps.filter((s) => s.clocks.length > 0).length;
  assert.match(stdout, new RegExp(`^${top} cycles=${cycles}$`, 'm'));
}

// These exercises ask readers to edit a successful example in place.
const edits = {
  PulseSkidTop: ['src.frontend.ButtonPulse', 'frontend.ButtonPulse', 'E_IMPORT_RESOLVE'],
  TwoStagePipe: ['s2.ready := down.ready', 'down.ready := s2.ready', 'E_MIDDLE_NOT_DRIVABLE'],
  AsyncStreamBridge: [
    'inplace CheckAsyncFifo<8, 3>()',
    'inplace CheckAsyncFifo<6, 3>()',
    'E_MIDDLE_INVALID_ELAB_EXPR',
  ],
};

function exercise(cwd, page, example, blocks) {
  const { file, files, error, top } = example;
  for (const [i, name] of (files ?? [file]).entries()) {
    const block = blocks[i];
    assert.equal(block.language, name.endsWith('.syl') ? 'syl' : 'toml', block.where);
    if (block.language === 'toml') {
      // Do not let a manifest example redirect discovery outside our project.
      assert.equal(
        block.source,
        '[project]\nname = "pulse_skid"\nversion = "0.1.0"\nedition = "2026"',
        block.where,
      );
    }
    const path = join(cwd, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, block.source + '\n');
  }

  // No positional input for the multi-file lesson. This exercises syl.toml discovery.
  const check = files ? ['check'] : ['check', file];
  const { report } = sylc(cwd, check, error ? [error] : []);
  if (error) {
    const location = report.diagnostics[0].location;
    assert.equal(location.file, file);
    assert.equal(blocks[0].source.split('\n')[location.start_line - 1]?.trim(), example.line);
    assert.ok(page.inline.has(error), `${page.file} should explain ${error}`);
    return;
  }
  if (example.declarations) {
    assert.match(blocks[0].source, /^bundle Packet /m);
    assert.match(blocks[0].source, /^interface SimpleBus<T> /m);
    assert.ok(
      page.blocks[1].source.includes(blocks[0].source),
      'the final pipeline must keep both declarations',
    );
    return;
  }

  let rtl;
  if (files) {
    rtl = emitProject(cwd, page, report);
  } else if (example.out) {
    sylc(cwd, ['emit', '--out', example.out, file]);
    rtl = read(join(cwd, example.out));
  } else {
    rtl = sylc(cwd, ['emit', file]).stdout;
  }
  assert.match(rtl, new RegExp(`^module ${top} `, 'm'));
  if (example.showRTL) {
    const shown = page.blocks.find((b) => b.language === 'verilog');
    const actual = shown.source.startsWith('module ') ? rtl.slice(rtl.indexOf('module ')) : rtl;
    assert.equal(shown.source, actual.trimEnd(), shown.where);
  }
  if (top === 'AluAdd8') checkPackedVectors(page);
  simulate(cwd, top, file ?? '.');

  if (edits[top]) {
    const [before, after, code] = edits[top];
    const path = join(cwd, file ?? 'src/main.syl');
    const source = read(path);
    assert.ok(source.includes(before), `missing original expression ${before}`);
    assert.ok(page.inline.has(after) && page.inline.has(code), `missing ${after} or ${code}`);
    writeFileSync(path, source.replace(before, after));
    sylc(cwd, check, [code]);
  }
}

for (const [lesson, { fences, examples }] of Object.entries(lessons)) {
  test(lesson, async (t) => {
    const pages = ['', '.zh'].map((locale) => examplesIn(`docs/tutorials/${lesson}${locale}.mdx`));
    checkPair(pages[0], pages[1], fences.split(' '));

    for (const page of pages) {
      const inputs = page.blocks.filter((b) => b.language === 'syl' || b.language === 'toml');
      for (const example of examples) {
        const blocks = inputs.splice(0, example.files?.length ?? 1);
        const label = example.top
          ? `${example.top} check, emit, simulate`
          : example.error ?? 'Packet and SimpleBus';
        await t.test(`${blocks[0].where} ${label}`, (subtest) => {
          exercise(workspace(subtest), page, example, blocks);
        });
      }
      assert.equal(inputs.length, 0, `${page.file} uncovered examples`);
    }
  });
}

// Each source in these guides is a standalone file. The first reference
// example imports SkidBuffer. The others each define their own top module.
const standalone = {
  'reference/standard-library': {
    fences: 'syl syl syl syl',
    modules: ['SkidBuffer', 'ByteSkid', 'HoldStage', 'TwoWayMux'],
  },
  'reference/standard-library-storage': {
    fences: 'syl syl',
    modules: ['CrossDomainByteQueue', 'SyncResetSkid'],
  },
  'how-to/standard-library': {
    fences: 'syl bash syl bash syl bash',
    modules: ['SkidFifoIngress', 'SourcePulseShaper', 'MaybeCounterStep'],
  },
  'how-to/stream': {
    fences: 'mermaid syl bash syl bash syl bash syl bash cpp bash',
    modules: ['StreamLinkDemo', 'StreamTapCounter', 'PacketIngressBuffer', 'StreamSkidDemo'],
  },
  'how-to/pipeline': {
    fences: 'syl bash syl bash',
    modules: ['AddThreeStage', 'GuardedAddPipe'],
  },
  'how-to/synthesizable-ram-fifo': {
    fences: 'syl bash syl bash syl bash syl bash syl bash',
    modules: ['RawSdpRam', 'GuardedSdpRam', 'ConfigTableRam', 'PacketQueue', 'DualClockFifo'],
  },
};

// Exercise the valid resize and then the failing one from the original
// source each time. The displayed arguments must match the tested ones.
const queueEdits = {
  SkidFifoIngress: {
    sizes: ['8, 3, 4', '6, 3, 3', '6, 2, 3'],
    calls: (size) => [`CheckSyncFifo<${size}>()`, `StreamSyncFifo<UInt<8>, ${size}, D>`],
  },
  PacketQueue: {
    sizes: ['6, 3, 3', '8, 3, 4', '8, 3, 3'],
    calls: (size) => [`CheckSyncFifo<${size}>()`, `SyncFifo<UInt<16>, ${size}, D>`],
  },
  DualClockFifo: {
    sizes: ['8, 3', '16, 4', '6, 3'],
    calls: (size) => [`CheckAsyncFifo<${size}>()`, `AsyncFifo<UInt<16>, ${size}, W_DOM, R_DOM>`],
  },
};

function checkGuideEdits(cwd, page, top, file, source) {
  if (top === 'StreamSkidDemo') {
    const before = 'fire => value + 1';
    const after = 'active => value + 1';
    for (const text of [before, after, 'captured_out = 6']) assert.ok(page.inline.has(text), text);
    writeFileSync(join(cwd, file), source.replace(before, after));
    const steps = structuredClone(stimulus[top]);
    steps.at(-1).expect.captured_out = 6;
    simulate(cwd, top, file, steps);
  }

  if (!queueEdits[top]) return;
  const { sizes: [base, valid, invalid], calls } = queueEdits[top];
  const code = 'E_MIDDLE_INVALID_ELAB_EXPR';
  assert.ok(page.inline.has(code), code);
  for (const size of [valid, invalid]) {
    let variant = source;
    for (const [i, text] of calls(size).entries()) {
      const before = calls(base)[i];
      assert.ok(variant.includes(before) && page.inline.has(text), `${before} → ${text}`);
      variant = variant.replace(before, text);
    }
    if (top === 'PacketQueue' && size === valid) {
      variant = variant.replace('count: out UInt<3>', 'count: out UInt<4>');
    }
    writeFileSync(join(cwd, file), variant);
    sylc(cwd, ['check', file], size === invalid ? [code] : []);
  }
}

for (const [name, { fences, modules }] of Object.entries(standalone)) {
  test(name, async (t) => {
    const pages = ['', '.zh'].map((locale) => examplesIn(`docs/${name}${locale}.mdx`));
    checkPair(pages[0], pages[1], fences.split(' '));

    for (const page of pages) {
      const sources = page.blocks.filter((block) => block.language === 'syl');
      assert.equal(sources.length, modules.length, `${page.file} uncovered examples`);
      for (const [i, block] of sources.entries()) {
        const top = modules[i];
        await t.test(`${block.where} ${top} check and emit`, (subtest) => {
          const cwd = workspace(subtest);
          const file = 'example_test.syl';
          writeFileSync(join(cwd, file), block.source + '\n');
          sylc(cwd, ['check', file]);
          const { stdout } = sylc(cwd, ['emit', file]);
          assert.match(stdout, new RegExp(`^module ${top} `, 'm'));
          if (stimulus[top]) simulate(cwd, top, file);
          checkGuideEdits(cwd, page, top, file, block.source + '\n');
        });
      }
    }
  });
}
