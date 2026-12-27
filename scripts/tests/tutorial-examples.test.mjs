import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest, json, read, sylc, sylcResult } from './tutorial-test-eda.mjs';
import { fixture, sourceGuide } from './tutorial-test-source.mjs';

const counter = 'examples/mvp/counter.syl';
const skid = 'examples/std/skid.syl';
const plan = 'examples/verification/skid_test.json';
const steps = 'target/tour/skid.json';
const checkCounter = ['check', counter];
const emitCounter = ['emit', counter, '--top', 'CounterPair', '--out', 'target/tour/counter.sv'];
const checkSkid = ['check', skid];
const testSkid = ['test', skid, '--plan', plan, '--replay', steps];
const top = [skid, '--top', 'SkidBuffer'];
const instance = [...top, '--param', 'T_WIDTH=8'];
const vcd = ['--vcd', 'target/tour/skid.vcd'];
const simulate = ['sim', ...instance, '--stimulus', steps, ...vcd];
const changes = ['trace', ...instance, ...vcd, '--signal', 'SkidBuffer.down.payload', '--changes'];
const emitSkid = ['emit', ...top, '--out', 'target/tour/skid.sv', '--source-map', 'target/tour/skid.map.json'];
const show = (args) => 'sylc ' + args.join(' ');
const blocks = [
  ['mkdir -p target/tour', show(checkCounter), show(emitCounter)],
  [show(checkSkid), show(testSkid)],
  [show(simulate), show(changes), show(emitSkid)],
];

sourceGuide('examples', 'bash bash bash', blocks.flat(), (t, page, source, cwd) => {
  assert.deepEqual(page.blocks.map((b) => b.source), blocks.map((lines) => lines.join('\n')));
  for (const path of [counter, skid, 'examples/std/stream.syl', plan]) fixture(source, cwd, path);
  mkdirSync(join(cwd, 'target/tour'), { recursive: true });
  sylc(cwd, checkCounter);
  sylc(cwd, emitCounter);
  const pair = read(join(cwd, 'target/tour/counter.sv'));
  assert.deepEqual([...pair.matchAll(/^module (\w+)/gm)].map((m) => m[1]), ['Counter', 'CounterPair']);
  assert.equal(pair.match(/Counter #\(\.W\(W\)\)/g).length, 2);

  sylc(cwd, checkSkid);
  const result = sylc(cwd, testSkid);
  assert.match(result, /^PASS SkidBuffer seed=42 ticks=7 cycles=7 checks=10 assertions=0$/m);
  assert.match(result, /^scoreboard received matched=2 expected=2 observed=2$/m);
  for (const bin of ['stall', 'transfer']) assert.ok(result.includes('coverage ' + bin + ' hits=2 required=2'));
  assert.equal(json(join(cwd, steps)).length, 10);
  assert.equal(sylc(cwd, simulate), 'SkidBuffer cycles=7\nup_ready=1\ndown_payload=00100010\ndown_valid=0\n');
  const wave = sylc(cwd, changes);
  assert.match(wave, /ticks 0\.\.=23  sample #23/);
  assert.match(wave, /source digest verified  0 unmapped/);
  assert.deepEqual(wave.trimEnd().split('\n').slice(-2), ['  #4 00010001', '  #15 00100010']);

  sylc(cwd, emitSkid);
  const map = json(join(cwd, 'target/tour/skid.map.json'));
  assert.deepEqual([map.kind, map.schema_version, map.layout, map.top], ['syl.sourceMap', 1, 'combined', 'SkidBuffer']);
  const rtl = join(cwd, 'target/tour/skid.sv');
  assert.match(read(rtl), /parameter T_WIDTH = 1\b/);
  assert.equal(map.modules[0].sha256, digest(rtl));
  const port = map.modules[0].symbols.find((symbol) => symbol.name === 'down_payload');
  const file = join(cwd, skid);
  assert.equal(port.source_name, 'down.payload');
  assert.equal(port.source.uri, pathToFileURL(file).href);
  assert.equal(map.sources.find((entry) => entry.uri === port.source.uri).sha256, digest(file));

  // The higher goal fails at plan completion. Editing the source invalidates the whole recording.
  const raised = json(join(cwd, plan));
  raised.coverage.transfer.min_hits = 3;
  writeFileSync(join(cwd, plan), JSON.stringify(raised));
  const failed = sylcResult(cwd, testSkid, 'E_TEST_COVERAGE');
  assert.match(failed.stdout, /^FAIL SkidBuffer seed=42 ticks=7 cycles=7 checks=9 assertions=0$/m);
  assert.match(failed.stdout, /^coverage transfer hits=2 required=3$/m);
  writeFileSync(file, read(file) + '// edited\n');
  assert.equal(sylcResult(cwd, changes, 'E_TRACE_STALE').stdout, '');
});
