import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { checkPair, readExamples } from './tutorial-test-reader.mjs';
import { digest, json, read, sylc, sylcResult, workspace } from './tutorial-test-eda.mjs';

function guide(name, inventory, exercise) {
  test('how-to/' + name, async (t) => {
    const pages = ['', '.zh'].map((locale) => {
      const file = `docs/how-to/${name}${locale}.mdx`;
      return readExamples(file, read(file));
    });
    checkPair(pages[0], pages[1], inventory.split(' '));
    for (const page of pages) {
      await t.test(page.file, (sub) => exercise(page, sub));
    }
  });
}

// Shell examples, including redirects, remain inert text. Only fixed argv run.
function commands(page) {
  return page.blocks.filter((b) => b.language === 'bash')
    .flatMap((b) => b.source.replace(/[ \t]*\\\n\s*/g, ' ').split('\n'));
}

const design = ['counter.syl', '--top', 'CounterPair'];
const lab = [...design, '--param', 'W=4'];
const count = 'CounterPair.right.count';
const enable = 'CounterPair.enable_right';
const clock = 'CounterPair.clk';
const inspect = ['inspect', ...lab];
const focused = [...inspect, '--signal', count];
const emit = ['emit', ...design, '--out', 'counter.sv', '--source-map', 'map.json'];
const sim = (name, stimulus = name) =>
  ['sim', ...lab, '--vcd', name + '.vcd', '--stimulus', stimulus + '.json'];
const sample = (name, signal, tick) =>
  ['trace', ...lab, '--vcd', name + '.vcd', '--signal', signal, '--at', tick, '--changes'];
const compare = (name, signal = count) => [
  'trace', ...lab, '--vcd', 'good.vcd', '--compare', name + '.vcd', '--signal', signal,
  '--clock', clock, ...(signal === count ? ['--source-map', 'map.json'] : []), '--json',
];

function labCommands(page) {
  const show = (args) => 'sylc ' + args.join(' ');
  assert.deepEqual(commands(page), [
    'mkdir counter-lab && cd counter-lab',
    show(inspect), show(focused), show(emit), show(sim('good')), show(sim('missed')),
    show(sample('good', count, '7')),
    show(compare('missed')) + ' --diagnostics-format json > mismatch.json 2> diagnostic.json',
    'echo $?',
    show(sample('good', enable, '7')), show(sample('missed', enable, '7')), 'sha256sum counter.sv',
    show(sim('fixed', 'repaired-stimulus')),
    show(compare('fixed')) + ' --diagnostics-format json > fixed.json 2> fixed-diagnostic.json',
    'echo $?',
    show(sample('good', count, '10')), show(sample('missed', count, '10')),
    show(compare('missed', 'CounterPair.sum')),
  ]);
}

function hierarchy(cwd) {
  assert.ok(sylc(cwd, inspect).includes('CounterPair.right = counter.Counter'));
  assert.ok(sylc(cwd, focused).includes(count + ' (register, 4 bits)'));
  const all = JSON.parse(sylc(cwd, [...inspect, '--json']));
  assert.deepEqual(all.hierarchy.map((h) => [h.id, h.parameters.W]), [
    ['CounterPair', '4'], ['CounterPair.left', '4'], ['CounterPair.right', '4'],
  ]);
  assert.deepEqual(all.paths, []);
  assert.deepEqual(all.cdc_edges, []);
  const find = (id) => all.signals.find((s) => s.id === id);
  for (const id of [enable, 'CounterPair.enable_left', 'CounterPair.clear', count + '_next']) {
    assert.equal(find(id).unknown_clock, true, id);
  }
  const inputs = new Set(find(count + '_next').drivers.map((d) => d.signal));
  assert.deepEqual(inputs, new Set([count, 'CounterPair.right.enable', 'CounterPair.right.clear']));
  const focus = JSON.parse(sylc(cwd, [...focused, '--json']));
  assert.deepEqual(focus.signals, [find(count)]);
  const [reg] = focus.signals;
  assert.equal(reg.kind, 'register');
  assert.equal(reg.width, 4);
  assert.equal(reg.unknown_clock, false);
  assert.deepEqual(reg.clocks, [clock]);
  assert.deepEqual(reg.reset, { signal: 'CounterPair.rst', mode: 'sync', polarity: 'active_high' });
  assert.deepEqual(reg.latency, { cycles: null, reason: 'feedback' });
  assert.deepEqual(reg.drivers.map((d) => d.signal).sort(), [
    'CounterPair.right.clk', count + '_next', 'CounterPair.right.rst',
  ]);
  assert.ok(focus.paths.some((p) => p.direction === 'upstream' && p.stop === 'sequential'));
  assert.ok(focus.paths.some((p) => p.direction === 'downstream' && p.signals.at(-1) === 'CounterPair.sum'));
  return reg.source;
}

function mapping(cwd, signal, declaration, diagnostic) {
  const { source, rtl } = signal;
  const { location } = diagnostic;
  assert.equal(rtl.path, 'CounterPair.right_inst.count');
  assert.deepEqual(source, { ...declaration, sha256: digest(join(cwd, 'counter.syl')) });
  assert.equal(location.uri, source.uri);
  assert.equal(location.byte_start, source.byte_start);
  assert.equal(location.byte_end, source.byte_end);
  assert.equal(location.start_line, source.range.start.line + 1);
  assert.equal(location.start_column, source.range.start.character + 1);

  const map = json(join(cwd, 'map.json'));
  assert.equal(map.layout, 'combined');
  const symbol = map.modules.find((m) => m.name === 'Counter').symbols.find((s) => s.name === 'count');
  for (const [name, link, span, text] of [
    ['counter.syl', source, symbol.source, 'reg count: UInt<W> reset(rst, 0)'],
    ['counter.sv', rtl, symbol.generated, 'count'],
  ]) {
    const file = join(cwd, name);
    assert.equal(link.sha256, digest(file));
    assert.equal(link.uri, pathToFileURL(file).href);
    const { uri, range, byte_start, byte_end } = link;
    assert.deepEqual(span, { uri, range, start_byte: byte_start, end_byte: byte_end });
    assert.equal(readFileSync(file).subarray(byte_start, byte_end).toString(), text);
  }
}

function report(cwd, name, expected) {
  const args = compare(name, expected?.path);
  const { stdout, diagnostics } = sylcResult(cwd, args, expected && 'E_TRACE_MISMATCH');
  const data = JSON.parse(stdout);
  assert.equal(data.kind, 'syl.trace');
  assert.equal(data.schema_version, 1);
  const { comparison } = data;
  assert.equal(data.vcd.provenance.status, 'verified');
  assert.equal(comparison.vcd.provenance.status, 'verified');
  assert.equal(comparison.samples, '6');
  assert.equal(comparison.equal, !expected);
  assert.deepEqual(comparison.coverage, {
    complete: true, left_edges: '6', right_edges: '6', warning: null,
  });
  if (expected) {
    const { context, ...mismatch } = data.mismatch;
    assert.deepEqual(mismatch, expected);
    const edge = context.find((e) => e.time === expected.time);
    assert.deepEqual([edge.left, edge.right], [expected.left, expected.right]);
  } else {
    assert.equal(data.mismatch, null);
  }
  return { data, diagnostics };
}

function reportTable(page, data, diagnostic) {
  const { mismatch, comparison } = data;
  const quote = JSON.stringify;
  const rows = page.rows.filter(([file]) => file === 'mismatch.json' || file === 'diagnostic.json');
  assert.deepEqual(rows, [
    ['mismatch.json', 'kind', 'schema_version', quote(data.kind), quote(data.schema_version)],
    ['mismatch.json', 'mismatch.path', 'mismatch.alignment', quote(mismatch.path), quote(mismatch.alignment)],
    ['mismatch.json', 'mismatch.time', 'left_tick', 'right_tick',
      quote(mismatch.time), quote(mismatch.left_tick), quote(mismatch.right_tick)],
    ['mismatch.json', 'mismatch.left', 'mismatch.right', quote(mismatch.left), quote(mismatch.right)],
    ['mismatch.json', 'comparison.samples', 'comparison.equal', quote(comparison.samples), quote(comparison.equal)],
    ['mismatch.json', 'comparison.coverage.complete', quote(comparison.coverage.complete),
      'warning', quote(comparison.coverage.warning)],
    ['mismatch.json', 'vcd.provenance.status', 'comparison.vcd.provenance.status', quote(data.vcd.provenance.status)],
    ['diagnostic.json', 'diagnostics[0].code', quote(diagnostic.code), 'location', 'signals[0].source', 'reg count'],
  ]);
}

guide('hardware-debugging', 'bash syl bash bash json json bash bash bash bash bash bash', (page, t) => {
  const cwd = workspace(t);
  labCommands(page);
  const write = (name, text) => writeFileSync(join(cwd, name), text + '\n');
  const [, source, , , good, missed] = page.blocks;
  write('counter.syl', source.source);
  write('good.json', good.source);
  write('missed.json', missed.source);
  const declaration = hierarchy(cwd);
  sylc(cwd, emit);
  for (const name of ['good', 'missed']) {
    assert.match(sylc(cwd, sim(name)), /CounterPair cycles=6\nsum=0000\b/);
  }

  for (const [name, signal, tick, value] of [
    ['good', count, '7', '0001'], ['good', enable, '7', '1'], ['missed', enable, '7', '0'],
    ['good', count, '10', '0010'], ['missed', count, '10', '0001'],
  ]) {
    const args = sample(name, signal, tick);
    assert.ok(sylc(cwd, args).includes(`${signal} = ${value} `));
    const trace = JSON.parse(sylc(cwd, [...args, '--json']));
    assert.equal(trace.at, tick);
    assert.equal(trace.signals[0].value, value);
    if (name === 'good' && signal === enable) {
      assert.deepEqual(trace.signals[0].changes.at(-1), { time: '6', value: '1' });
    }
  }

  const fault = {
    path: count, alignment: 'rising_edge', time: '3', left_tick: '7', right_tick: '7',
    left: '0001', right: '0000',
  };
  const { data, diagnostics } = report(cwd, 'missed', fault);
  reportTable(page, data, diagnostics[0]);
  mapping(cwd, data.signals[0], declaration, diagnostics[0]);
  const repaired = JSON.parse(missed.source);
  repaired[2].drive = repaired[3].drive;
  delete repaired[3].drive;
  assert.deepEqual(repaired, JSON.parse(good.source));
  write('repaired-stimulus.json', JSON.stringify(repaired));
  sylc(cwd, sim('fixed', 'repaired-stimulus'));
  report(cwd, 'fixed');

  report(cwd, 'missed', { ...fault, path: 'CounterPair.sum', left: '0011', right: '0010' });

  // An earlier mismatch retains its report even when the final edge is missing.
  for (const [steps, code] of [[JSON.parse(missed.source), 'E_TRACE_MISMATCH'], [repaired, 'E_TRACE']]) {
    write('short.json', JSON.stringify(steps.slice(0, 5)));
    sylc(cwd, sim('short'));
    const result = sylcResult(cwd, compare('short'), code);
    if (code === 'E_TRACE') {
      assert.equal(result.stdout, '');
      assert.match(result.diagnostics[0].message, /unequal clock edge counts/);
    } else {
      const short = JSON.parse(result.stdout);
      assert.deepEqual(short.mismatch, data.mismatch);
      const { complete, left_edges, right_edges, warning } = short.comparison.coverage;
      assert.deepEqual([complete, left_edges, right_edges], [false, '6', '5']);
      assert.match(warning, /unequal clock edge counts/);
    }
  }

  // The compiler regenerates RTL in memory. The editor must verify the disk copy.
  const sv = join(cwd, 'counter.sv');
  const original = read(sv);
  write('counter.sv', original);
  assert.notEqual(digest(sv), report(cwd, 'fixed').data.signals[0].rtl.sha256);
  writeFileSync(sv, original);
  write('counter.syl', source.source + ' ');
  sylc(cwd, compare('fixed'), 'E_TRACE_MAP');
  sylc(cwd, sample('good', count, '7'), 'E_TRACE_STALE');
});

guide('lsp-and-editors', 'bash bash json', (page) => {
  assert.deepEqual(commands(page), [
    'cargo install --path crates/syl_lsp',
    'cargo build -p syl_lsp',
    'cd editors/vscode && npm ci',
    'code --extensionDevelopmentPath="$PWD" /path/to/counter-lab',
  ]);
  assert.deepEqual(JSON.parse(page.blocks[2].source), {
    'syl.hardware.top': 'CounterPair',
    'syl.hardware.parameters': { W: '4' },
    'syl.hardware.maxDepth': 32,
    'syl.hardware.maxPaths': 64,
  });
  const entries = page.rows.filter(([id]) => id.startsWith('syl.'));
  assert.deepEqual(entries.map(([id, title]) => [id, title]), [
    ['syl.goToDriver', 'Syl: Go to Driver'],
    ['syl.findConsumers', 'Syl: Find Consumers'],
    ['syl.inspectSignal', 'Syl: Inspect Signal'],
    ['syl.showSignalPaths', 'Syl: Explore Signal Paths and Latency'],
    ['syl.showHierarchy', 'Syl: Show Instance Hierarchy'],
    ['syl.showClockDomains', 'Syl: Show Clock Domains'],
    ['syl.showCdc', 'Syl: Show Clock Domain Crossings'],
    ['syl.openHardwareReport', 'Syl: Open RTL Map or Trace Report…'],
    ['syl.goToMappedSource', 'Syl: Switch Between Syl and Generated RTL'],
    ['syl.sampleTrace', 'Syl: Sample Trace at Tick…'],
    ['syl.hardware.refresh', 'Syl: Refresh Hardware View'],
    ['syl.hardware.close', 'Syl: Close Hardware View'],
  ]);
});
