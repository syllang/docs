import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { eda, read, requireTools, sylcResult, sylcUsageError } from './tutorial-test-eda.mjs';
import { replayGuide } from './tutorial-test-source.mjs';

const code = 'E_MIDDLE_DUPLICATE_HARDWARE_DRIVER';
const duplicate = `cell Invert(x: in Bit, y: out Bit) {
    y := not x
    y := not x
}`;
const wrong = `cell Invert(x: in Bit, y: out Bit) {
    y := x
}`;
const plan = JSON.stringify({
  schema_version: 1, top: 'Invert',
  steps: [{ drive: { x: 0 }, expect: { y: 1 } }, { drive: { x: 1 }, expect: { y: 0 } }],
});
const build = ['build', '--locked', '-p', 'sylc'];
const python = ['examples/agent/diagnose.py', '--sylc', 'target/debug/sylc'];
const discover = ['capabilities', '--json'];
const design = ['invert.syl', '--no-std'];
const check = ['check', ...design];
const explain = (name) => ['explain', name, '--json'];
const testPlan = ['test', ...design, '--plan', 'plan.json', '--json'];
const emit = ['emit', ...design, '--top', 'Invert', '--out', 'invert.sv'];
const show = (args) => 'sylc ' + args.join(' ') + ' --diagnostics-format json';
const fails = (args) => show(args) + ' || test "$?" -eq 1';

// Compare the exact shell text, including redirections and here-documents.
// The runner below uses fixed programs, arguments and fixture data only.
const blocks = [
  [
    'cargo ' + build.join(' '), 'set -eu', 'export PATH="$PWD/target/debug:$PATH"', 'sylc --version',
    'python3 ' + python.join(' '), 'work=$(mktemp -d)', 'cd "$work"',
    'sylc ' + discover.join(' ') + ' > capabilities.json',
    `python3 -c 'import json; d=json.load(open("capabilities.json")); print(d["schema_version"], len(d["commands"]), d["diagnostics"]["stream"], len(d["diagnostics"]["explainable_codes"]))'`,
  ],
  [
    "cat > invert.syl <<'SYL'", duplicate, 'SYL', 'cp invert.syl original.txt',
    fails(check), show(explain(code)), fails(explain('E_UNKNOWN')), 'cmp original.txt invert.syl',
  ],
  [
    "cat > plan.json <<'JSON'", plan, 'JSON', "cat > invert.syl <<'SYL'", wrong, 'SYL',
    show(check), fails(testPlan), 'cp original.txt invert.syl', 'cmp original.txt invert.syl',
  ],
  [
    "sed '3d' original.txt > invert.syl", show(check), show(testPlan), show(emit), 'test -s invert.sv',
  ],
].map((lines) => ['bash', lines.join('\n')]);

function discovery(cwd, binary, page) {
  const file = join(cwd, 'capabilities.json');
  writeFileSync(file, eda(cwd, binary, discover));
  const report = JSON.parse(read(file));
  const { commands, diagnostics } = report;
  const summary = [report.schema_version, commands.length, diagnostics.stream,
    diagnostics.explainable_codes.length];
  assert.deepEqual(summary, [1, 22, 'stderr', 94]);
  assert.ok(page.inline.has(summary.join(' ')), `${page.file} must show ${summary.join(' ')}`);
  assert.deepEqual(report.exit_codes, { success: 0, failure: 1, usage_error: 2 });
  assert.equal(diagnostics.unsupported_explanation, 'E_EXPLAIN');
  assert.equal(diagnostics.stdout_may_accompany_failure, true);
  assert.equal(diagnostics.location.byte_base, 0);
  assert.equal(diagnostics.location.end_exclusive, true);
  assert.equal(diagnostics.location.column_unit, 'unicode_scalar');
  assert.equal(diagnostics.usage_error_format, 'text');
  assert.ok(diagnostics.explainable_codes.includes(code));
  assert.ok(!diagnostics.explainable_codes.includes('E_UNKNOWN'));
  for (const name of ['check', 'emit', 'test', 'explain', 'capabilities']) {
    assert.ok(commands.some((command) => command.name === name), name);
  }
  return report.version;
}

replayGuide('ai-prompt', blocks, (t, page, source, cwd) => {
  if (!requireTools(t, 'cargo', 'rustc', 'python3')) return;
  const options = { extraEnv: { CARGO_TARGET_DIR: join(source, 'target'), PYTHONDONTWRITEBYTECODE: '1' } };
  eda(source, 'cargo', build, { ...options, timeout: 300_000 });
  const binary = join(source, 'target/debug/sylc');
  const version = eda(source, binary, ['--version']);
  const agent = eda(source, 'python3', python, options);
  assert.equal(version, `sylc ${discovery(cwd, binary, page)}\n`);
  const run = (args, error) => sylcResult(cwd, args, error, { binary });

  const file = join(cwd, 'invert.syl');
  const backup = join(cwd, 'original.txt');
  writeFileSync(file, duplicate + '\n');
  copyFileSync(file, backup);
  const { diagnostics: [issue] } = run(check, code);
  const bytes = readFileSync(backup);
  for (const [line, loc] of [[3, issue.location], [2, issue.related[0].location]]) {
    assert.equal(loc.uri, pathToFileURL(file).href);
    assert.equal(loc.start_line, line);
    assert.equal(bytes.subarray(loc.byte_start, loc.byte_end).toString(), 'y := not x');
  }
  const advice = JSON.parse(run(explain(code)).stdout);
  assert.deepEqual([advice.schema_version, advice.code], [1, code]);
  assert.ok(advice.suggestion.length);
  assert.equal(run(explain('E_UNKNOWN'), 'E_EXPLAIN').stdout, '');
  assert.deepEqual(readFileSync(file), bytes);
  assert.deepEqual(agent.trimEnd().split('\n'), [
    code + ' on line 4', advice.suggestion,
    'Verified both inputs on the compiler overlay before replacing the fixture',
    'TestInvert passed in 5 cycles',
    'Replayed both input values and verified Invert.y in Syl and RTL',
    'Emitted 134 bytes of SystemVerilog',
  ]);

  writeFileSync(join(cwd, 'plan.json'), plan + '\n');
  writeFileSync(file, wrong + '\n');
  run(check);
  const failed = JSON.parse(run(testPlan, 'E_TEST_EXPECT').stdout);
  const { failure } = failed;
  assert.deepEqual([failed.schema_version, failed.status, failure.code, failure.step,
    failure.path, failure.expected, failure.observed], [1, 'FAIL', 'E_TEST_EXPECT', 0, 'Invert.y', '1', '0']);
  copyFileSync(backup, file);
  assert.deepEqual(readFileSync(file), bytes);

  // Remove line three only in the exact reviewed fixture.
  assert.equal(read(file), duplicate + '\n');
  writeFileSync(file, read(file).split('\n').filter((_, i) => i !== 2).join('\n'));
  run(check);
  const passed = JSON.parse(run(testPlan).stdout);
  assert.deepEqual([passed.schema_version, passed.status, passed.ticks, passed.cycles,
    passed.checks, passed.failure], [1, 'PASS', 2, 0, 2, null]);
  run(emit);
  assert.match(read(join(cwd, 'invert.sv')), /assign y = \$unsigned\(\(~x\)\);/);
  assert.deepEqual(readFileSync(backup), bytes);

  // Parsing the source and parsing the command line have different contracts.
  const fixed = read(file);
  writeFileSync(file, fixed.replace('}\n', ''));
  run(check, 'E_SYNTAX_PARSE');
  copyFileSync(backup, file);
  const usage = sylcUsageError(cwd, ['check', '--no-such-flag', '--diagnostics-format', 'json', 'invert.syl'], binary);
  assert.match(usage, /Usage: .* check/);

  const prefix = '// 设计 — Invert\n';
  writeFileSync(file, prefix + duplicate + '\n');
  const { location } = run(check, code).diagnostics[0];
  assert.equal(location.start_line, 4);
  assert.equal(location.start_column, issue.location.start_column);
  assert.equal(location.byte_start, issue.location.byte_start + Buffer.byteLength(prefix));
  writeFileSync(file, fixed);
  run(check);
});
