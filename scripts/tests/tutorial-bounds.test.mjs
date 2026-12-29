import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { read, sylc, sylcResult, workspace } from './tutorial-test-eda.mjs';
import { standaloneGuide } from './tutorial-test-source.mjs';

const outside = 'E_MIDDLE_DRIVER_PLACE_OUT_OF_BOUNDS';
const unresolved = 'E_MIDDLE_BOUNDS_UNRESOLVED';
const missing = 'E_MIDDLE_UNDRIVEN_OUT';
const duplicate = 'E_MIDDLE_DUPLICATE_HARDWARE_DRIVER';
const designs = ['bounds', 'pair'].map((name) => ({
  source: read('scripts/tests/bounds/' + name + '_test.syl'),
  check: ['check', name + '.syl'],
  emit: ['emit', name + '.syl', '--top', 'Top', '--out', name + '.sv'],
}));
const blocks = designs.flatMap(({ source, check, emit }) => [
  ['syl', source.trimEnd()],
  ['bash', [check, emit].map((args) => 'sylc ' + args.join(' ')).join('\n')],
]);

function bounds(cwd, { source, check, emit }) {
  const write = (text) => writeFileSync(join(cwd, 'bounds.syl'), text);
  const rtl = join(cwd, 'bounds.sv');
  write(source);
  for (const args of [check, emit]) {
    const { diagnostics: [issue] } = sylcResult(cwd, args, outside);
    const projection = issue.related[0].location;
    assert.deepEqual([issue.location.start_line, projection.start_line], [7, 3]);
    assert.match(source.slice(projection.byte_start, projection.byte_end), /q\[7\]/);
    for (const token of ['Top.Drive_0', 'K=2', 'C=2002', 'i=1024']) {
      assert.ok(issue.message.includes(token), issue.message);
    }
    assert.ok(!existsSync(rtl));
  }

  // The range ends just before C. Only the second range reaches i = 1024.
  write(source.replace('2002', '1024'));
  sylc(cwd, check);
  write(source.replace('2002', '1025'));
  assert.match(sylc(cwd, check, outside), /i=1024/);
  write(source.replace('i * 2 == 2048', 'i % 50021 == 1024').replace('2002', '50000'));
  sylc(cwd, check, unresolved);
  assert.ok(sylc(cwd, ['explain', unresolved]).includes(unresolved));

  for (const variant of [source.replace('q[7]', 'q[3]'), source.replace('2048', '2049')]) {
    write(variant);
    sylc(cwd, check);
    sylc(cwd, emit);
    assert.match(read(rtl), /^module Top\b/m);
  }
}

function pair(cwd, { source, check, emit }) {
  const write = (text) => writeFileSync(join(cwd, 'pair.syl'), text);
  write(source);
  sylc(cwd, check);
  sylc(cwd, emit);
  assert.match(read(join(cwd, 'pair.sv')), /^module Top\b/m);
  const steps = ['01010101', '10101010'].map((q, d) => ({ drive: { d }, clocks: [], expect: { q } }));
  writeFileSync(join(cwd, 'pair.json'), JSON.stringify(steps));
  sylc(cwd, ['sim', 'pair.syl', '--top', 'Top', '--stimulus', 'pair.json']);

  write(source.replace('q[i].y := not d', ''));
  assert.ok(sylc(cwd, check, missing).includes('q[*].y'));
  write(source.replace('q[i].y', 'q[i].x'));
  const { diagnostics } = sylcResult(cwd, check, [duplicate, missing]);
  assert.ok(diagnostics[0].message.includes('q[*].x'));
  assert.ok(diagnostics[1].message.includes('q[*].y'));
}

standaloneGuide('check-parameter-bounds', blocks, (t, page) => {
  for (const token of [outside, unresolved, missing, duplicate, 'Top.Drive_0', '01010101', '10101010']) {
    assert.ok(page.inline.has(token), page.file + ' missing ' + token);
  }
  bounds(workspace(t), designs[0]);
  pair(workspace(t), designs[1]);
});
