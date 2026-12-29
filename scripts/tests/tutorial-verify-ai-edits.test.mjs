import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { digest, json, read, sylc, sylcResult, workspace } from './tutorial-test-eda.mjs';
import { checkPair, readExamples } from './tutorial-test-reader.mjs';
import { tutorialCommit } from './tutorial-test-source.mjs';

const source = `// Inverter — check both input values.
cell Invert(x: in Bit, y: out Bit) {
    y := not x
    y := not x
}`;

// Shell syntax and redirects are checked as text. Only fixed argument arrays reach sylc.
const commands = [
  `sylc check . --diagnostics-format=json 2>diagnostic.json
sylc explain E_MIDDLE_DUPLICATE_HARDWARE_DRIVER --json
sylc fix . --json > candidate.json`,
  `sylc fix . --json --verify candidate.json --plan plan.json > verified.json`,
  `sylc fix . --json --verify candidate.json --plan wrong.json --diagnostics-format=json 2>mismatch.json`,
  `printf 'cell Helper() {}\\n' > helper.syl
sylc fix . --json --verify candidate.json --plan plan.json --diagnostics-format=json 2>stale.json
sylc fix . --json > current.json`,
  `python3 -B review.py`,
  `sylc check .
sylc test . --plan plan.json --replay steps.json --json
sylc sim invert.syl --top Invert --stimulus steps.json`,
];

const code = 'E_MIDDLE_DUPLICATE_HARDWARE_DRIVER';
const planText = `{
  "schema_version": 1,
  "top": "Invert",
  "steps": [
    {"drive": {"x": 0}, "expect": {"y": 1}},
    {"drive": {"x": 1}, "expect": {"y": 0}}
  ]
}
`;
const fix = ['fix', '.', '--json'];
const verify = (claim, plan) => [...fix, '--verify', claim, '--plan', plan];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function discovery(cwd) {
  const { commands } = JSON.parse(sylc(cwd, ['capabilities', '--json']));
  const entry = commands.find((c) => c.name === 'fix');
  const format = entry.outputs.find((out) => out.format === 'json');
  assert.ok(format.supported_diagnostics.includes(code));
  assert.equal(format.writes_sources, false);
  assert.deepEqual([format.offset_encoding, format.range_encoding], ['utf-8', 'utf-16']);
  assert.deepEqual([format.verify_input.max_bytes, format.verify_input.stdin], [128 * 1024, '-']);
  assert.deepEqual([format.plan_input.max_bytes, format.plan_input.minimum_concrete_output_observations,
    format.plan_input.external_memory_files], [4 * 1024 * 1024, 1, false]);
}

function preview(cwd, name) {
  const text = sylc(cwd, fix);
  const claim = JSON.parse(text);
  assert.deepEqual([claim.schema_version, claim.status, claim.verification], [1, 'candidate', null]);
  writeFileSync(join(cwd, name), text);
  return claim.candidate;
}

function inspectEdit(cwd, file, original) {
  const { stdout, diagnostics: [issue] } = sylcResult(cwd, ['check', '.'], code);
  assert.equal(stdout, '');
  assert.equal(issue.source, 'syl_sema::driver');
  const advice = JSON.parse(sylc(cwd, ['explain', code, '--json']));
  assert.equal(advice.code, code);
  assert.ok(advice.suggestion.length);

  const edit = preview(cwd, 'candidate.json');
  assert.deepEqual([edit.code, edit.kind, edit.output, edit.document_version],
    [code, 'remove_duplicate_output_drive', 'y', 0]);
  assert.equal(edit.uri, pathToFileURL(file).href);
  assert.ok(edit.requires.includes('passing_plan_observing_output'));
  assert.equal(edit.source_sha256, sha256(original));
  assert.match(edit.workspace_sha256, /^[a-f0-9]{64}$/);
  for (const [span, loc, line, start] of [
    [edit.previous, issue.related[0].location, 3, 82],
    [edit.primary, issue.location, 4, 97],
  ]) {
    assert.equal(loc.uri, edit.uri);
    assert.deepEqual([loc.start_line, loc.start_column, loc.byte_start, loc.byte_end], [line, 5, start, start + 10]);
    assert.deepEqual([span.byte_start, span.byte_end], [loc.byte_start, loc.byte_end]);
    assert.deepEqual(span.range.start, { line: line - 1, character: 4 });
    assert.equal(original.subarray(span.byte_start, span.byte_end).toString(), 'y := not x');
  }
  assert.deepEqual(edit.remove, {
    byte_start: 93, byte_end: 108,
    range: { start: { line: 3, character: 0 }, end: { line: 4, character: 0 } },
  });
  assert.deepEqual([edit.expected_text, edit.new_text], ['    y := not x\n', '']);
  assert.deepEqual(original.subarray(93, 108), Buffer.from(edit.expected_text));
  assert.deepEqual(readFileSync(file), original);
  return edit;
}

function verdict(report, candidate, plan) {
  assert.deepEqual([report.schema_version, report.status], [1, 'verified']);
  assert.deepEqual(report.candidate, candidate);
  const v = report.verification;
  assert.deepEqual([v.status, v.top, v.ticks, v.cycles, v.checks, v.observations, v.replay],
    ['PASS', 'Invert', 2, 0, 2, 2, 'pass']);
  assert.equal(v.plan_sha256, digest(plan));
}

function review(cwd, file, original) {
  const candidate = inspectEdit(cwd, file, original);
  const plan = join(cwd, 'plan.json');
  writeFileSync(plan, planText);
  const verified = sylc(cwd, verify('candidate.json', 'plan.json'));
  verdict(JSON.parse(verified), candidate, plan);
  assert.deepEqual(readFileSync(file), original);

  // A previous verdict cannot serve as the input candidate.
  writeFileSync(join(cwd, 'verified.json'), verified);
  assert.equal(sylcResult(cwd, verify('verified.json', 'plan.json'), 'E_FIX_STALE').stdout, '');
  const wrong = planText.replace('"y": 1', '"y": 0');
  writeFileSync(join(cwd, 'wrong.json'), wrong);
  const mismatch = sylcResult(cwd, verify('candidate.json', 'wrong.json'), 'E_TEST_EXPECT');
  assert.equal(mismatch.stdout, '');
  assert.match(mismatch.diagnostics[0].message, /step 0 .*tick 0.*expected 0, observed 1/);
  assert.deepEqual(readFileSync(file), original);

  writeFileSync(join(cwd, 'helper.syl'), 'cell Helper() {}\n');
  const stale = sylcResult(cwd, verify('candidate.json', 'plan.json'), 'E_FIX_STALE');
  assert.equal(stale.stdout, '');
  assert.deepEqual(readFileSync(file), original);
  const fresh = preview(cwd, 'current.json');
  assert.notEqual(fresh.workspace_sha256, candidate.workspace_sha256);
  assert.deepEqual(fresh, { ...candidate, workspace_sha256: fresh.workspace_sha256 });

  // Reproduce the client's stdin exchange in Node without executing the displayed Python.
  const binary = process.env.SYLC ? resolve(process.env.SYLC) : 'sylc';
  const run = spawnSync(binary, verify('-', 'plan.json'), {
    cwd, input: readFileSync(join(cwd, 'current.json')), encoding: 'utf8', timeout: 30_000,
    env: { ...process.env, SYL_STD_ROOT: undefined },
  });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  verdict(JSON.parse(run.stdout), fresh, plan);
  assert.deepEqual(readFileSync(file), original);
  assert.equal(read(plan), planText);
  assert.equal(read(join(cwd, 'helper.syl')), 'cell Helper() {}\n');

  // Offsets address UTF-8 bytes. Undoing the single deletion must recover the exact source.
  const { byte_start: start, byte_end: end } = fresh.remove;
  const proposed = Buffer.concat([original.subarray(0, start), original.subarray(end)]);
  assert.equal(sha256(proposed), fresh.edited_sha256);
  assert.deepEqual(Buffer.concat([proposed.subarray(0, start), Buffer.from(fresh.expected_text),
    proposed.subarray(start)]), original);
  return proposed;
}

function saveAndReplay(cwd, file, proposed) {
  writeFileSync(file, proposed);
  assert.equal(sylc(cwd, ['check', '.']), '');
  const result = JSON.parse(sylc(cwd, ['test', '.', '--plan', 'plan.json', '--replay', 'steps.json', '--json']));
  assert.deepEqual([result.status, result.checks, result.ticks, result.cycles, result.replay.kind],
    ['PASS', 2, 2, 0, 'pass']);
  assert.deepEqual(json(join(cwd, 'steps.json')), [
    { drive: { x: '0' }, expect: { y: '1' } }, { drive: { x: '1' }, expect: { y: '0' } },
  ]);
  const trace = sylc(cwd, ['sim', 'invert.syl', '--top', 'Invert', '--stimulus', 'steps.json']);
  assert.equal(trace, 'Invert cycles=0\ny=0\n');
  assert.deepEqual(readFileSync(file), proposed);
}

function ambiguous(cwd) {
  const other = source.replace('    y := not x\n}', '    y := x\n}') + '\n';
  const file = join(cwd, 'invert.syl');
  writeFileSync(file, other);
  assert.equal(sylcResult(cwd, fix, [code, 'E_FIX_UNAVAILABLE']).stdout, '');
  assert.equal(read(file), other);
}

test('how-to/verify-ai-edits', async (t) => {
  const pages = ['', '.zh'].map((locale) => {
    const file = 'docs/how-to/verify-ai-edits' + locale + '.mdx';
    return readExamples(file, read(file));
  });
  checkPair(...pages, ['syl', 'bash', 'json', 'bash', 'bash', 'bash', 'python', 'bash', 'bash']);
  for (const page of pages) {
    await t.test(page.file, (sub) => {
      assert.ok(page.inline.has(tutorialCommit().slice(0, 7)));
      assert.equal(page.blocks[0].source, source);
      assert.deepEqual(page.blocks.filter((b) => b.language === 'bash').map((b) => b.source), commands);
      assert.equal(page.blocks[2].source + '\n', planText);
      // Pin the full reviewed client, including its guard conditions and preview-only output.
      assert.equal(sha256(page.blocks[6].source),
        '68f976888e3574f9bf71e94b4835fd0ea2c85aa3a208cd976027b19898ce2e64', page.blocks[6].where);
      const cwd = workspace(sub);
      const file = join(cwd, 'invert.syl');
      const original = Buffer.from(source + '\n');
      writeFileSync(file, original);
      discovery(cwd);
      const proposed = review(cwd, file, original);
      saveAndReplay(cwd, file, proposed);
      ambiguous(workspace(sub));
    });
  }
});
