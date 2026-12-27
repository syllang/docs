import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { eda, json, requireTools, sylc, sylcHelp } from './tutorial-test-eda.mjs';
import { fixture, sourceGuide } from './tutorial-test-source.mjs';

const design = 'examples/formal/checked_skid.syl';
const script = 'tests/formal/stream_test.py';
const experiment = (binary, out) =>
  ['-B', script, '--sylc', binary, '--require-rtl', '--solver', 'yices', '--out-dir', out];
const commands = [
  'cargo build --locked -p sylc',
  'python3 ' + experiment('target/debug/sylc', 'target/stream-proof').join(' '),
];

function options(help, flags) {
  const available = new Set(help.match(/--[a-z][a-z-]*/g));
  for (const flag of flags) assert.ok(available.has(flag), `Missing ${flag} in ${help.split('\n')[0]}`);
}

function experimentResult(source, cwd) {
  const binary = process.env.SYLC ? resolve(process.env.SYLC) : 'sylc';
  const out = join(cwd, 'target/stream-proof');
  const stdout = eda(source, 'python3', experiment(binary, out), { timeout: 300_000 });
  const result = json(join(out, 'result.json'));
  assert.deepEqual(JSON.parse(stdout), { ...result, out_dir: out });
  assert.deepEqual([result.status, result.proof, result.cover, result.cover_cycle], ['passed', 'proved', 'covered', 4]);
  assert.deepEqual([result.mutant_bmc, result.failure.cycle, result.replay], ['failed', 4, 'reproduced']);
  assert.deepEqual([result.witness_steps, result.stimulus_steps], [5, 4]);
  // Solver witnesses may choose any two distinct payloads.
  assert.notEqual(result.stalled_payload, result.overwrite_payload);
  const first = result.rtl.first_difference;
  assert.deepEqual([result.rtl.status, first.cycle, first.phase, first.rising_tick], ['compared', 3, 'after', '7']);
}

sourceGuide('formal-verification', 'syl bash bash', commands, (t, page, source, cwd) => {
  fixture(source, cwd, design, page.blocks[0]);
  for (const file of ['contract.syl', 'skid.syl', 'stream.syl']) fixture(source, cwd, 'examples/std/' + file);
  const files = [design, '--no-std', '--std-root', 'examples/std'];
  sylc(cwd, ['check', ...files]);
  const target = [...files, '--top', 'CheckedSkid'];
  const inspection = JSON.parse(sylc(cwd, ['inspect', ...target, '--signal', 'CheckedSkid.down.payload', '--json']));
  const [payload] = inspection.signals;
  assert.deepEqual([payload.id, payload.width, payload.physical_name], ['CheckedSkid.down.payload', 8, 'down_payload']);
  assert.deepEqual(inspection.hierarchy.map((h) => h.module).sort(), ['CheckedSkid', 'SkidBuffer', 'StreamStable']);

  // Reject an input used as a cover goal during elaboration, before any solver runs.
  assert.match(sylc(cwd, ['cover', ...target, '--cover-stream', 'up'], 'E_FORMAL'), /top output named "up_valid"/);
  const common = ['--depth', '--solver', '--timeout', '--reset-cycles', '--assume-stream', '--out-dir'];
  options(sylcHelp(cwd, 'prove'), [...common, '--bmc']);
  options(sylcHelp(cwd, 'cover'), [...common, '--cover-stream', '--goal']);
  options(sylcHelp(cwd, 'replay'), ['--witness', '--stimulus-out', '--vcd']);
  options(sylcHelp(cwd, 'trace'), ['--scope', '--compare-scope', '--clock', '--source-map', '--signal']);
  if (!requireTools(t, 'python3')) return;
  options(eda(source, 'python3', ['-B', script, '--help']),
    ['--sylc', '--require-rtl', '--no-rtl', '--solver', '--out-dir', '--depth', '--timeout']);

  // The docs job does not install SBY. Opt in to the real solver and RTL run locally.
  if (process.env.SYL_RUN_FORMAL === '1') experimentResult(source, cwd);
});
