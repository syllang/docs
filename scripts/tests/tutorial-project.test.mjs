import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { read, sylc, sylcResult } from './tutorial-test-eda.mjs';
import { projectGuide } from './tutorial-test-source.mjs';

const files = [
  ['toml', 'syl.toml', 'project/root_test.toml'],
  ['syl', 'rtl/gates.syl', 'project/gates_test.syl'],
  ['syl', 'rtl/top.syl', 'project/top_test.syl'],
  ['json', 'inputs.json', 'project/inputs_test.json'],
];
const checks = [['check'], ['check', 'rtl/top.syl'], ['check', '--manifest', 'syl.toml']];
const emit = ['emit', '--top', 'Top', '--out', 'top.sv'];
const sim = ['sim', 'rtl/top.syl', '--top', 'Top', '--stimulus', 'inputs.json', '--fail-on-x'];
const show = (args) => 'sylc ' + args.join(' ');
const commands = [...checks, emit, sim].map(show);

function emitGate(cwd) {
  sylc(cwd, emit);
  const rtl = read(join(cwd, 'top.sv'));
  assert.deepEqual([...rtl.matchAll(/^module (\w+)/gm)].map((m) => m[1]), ['Gate', 'Top']);
  assert.ok(rtl.includes('Gate #(.W(8))'));
}

projectGuide('packages-and-imports', files.slice(0, 3), [checks[1], emit].map(show), (cwd) => {
  sylc(cwd, checks[1]);
  emitGate(cwd);
  const entry = join(cwd, 'rtl/top.syl');
  writeFileSync(entry, read(entry).replace('use gates.Gate', 'use gates.*'));
  sylc(cwd, checks[1], 'E_SYNTAX_PARSE');
}, 'reference');

projectGuide('configure-syl-toml', files, commands, (cwd) => {
  for (const args of checks) assert.equal(sylc(cwd, args), '');
  emitGate(cwd);
  const output = 'Top cycles=0\ny=00000000\n';
  assert.equal(sylc(cwd, sim), output);
  assert.ok(!existsSync(join(cwd, 'syl.lock')));

  // Both settled outputs are checked without any clock edges.
  const inputs = join(cwd, 'inputs.json');
  const original = read(inputs);
  for (const [step, bits] of ['00100110, observed 00100101', '00000001, observed 00000000'].entries()) {
    const bad = JSON.parse(original);
    bad[step].expect.y += 1;
    writeFileSync(inputs, JSON.stringify(bad));
    const { diagnostics: [issue] } = sylcResult(cwd, sim, 'E_SIM');
    assert.equal(issue.message, `step ${step}, Top.y: expected ${bits}`);
    assert.equal(issue.location.file, 'rtl/top.syl');
  }
  writeFileSync(inputs, original);
  assert.equal(sylc(cwd, sim), output);

  const manifest = join(cwd, 'syl.toml');
  const config = read(manifest);
  writeFileSync(manifest, config.replace('schema_version = 1', 'schema_version = 2'));
  sylc(cwd, checks[0], 'E_MANIFEST_INVALID');
  writeFileSync(manifest, config + 'invalid_key = true\n');
  sylc(cwd, checks[0], 'E_MANIFEST_PARSE');
  writeFileSync(manifest, config.replace('["rtl"]', '[]'));
  sylc(cwd, checks[0], 'E_CLI');
  assert.match(sylc(cwd, checks[1], 'E_IMPORT_RESOLVE'), /gates\.Gate/);
  writeFileSync(manifest, config);
  for (const args of checks) assert.equal(sylc(cwd, args), '');

  const nested = join(cwd, 'rtl');
  assert.equal(sylc(nested, ['check']), '');
  writeFileSync(join(nested, 'syl.toml'), 'schema_version = 2\n');
  assert.match(sylc(nested, ['check'], 'E_MANIFEST_INVALID'), /unsupported schema_version/);
  assert.equal(sylc(nested, ['check', '--manifest', '../syl.toml']), '');
});
