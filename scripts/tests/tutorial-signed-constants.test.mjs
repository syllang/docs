import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  eda, edaFailure, read, requireTools, sylc, sylcResult, workspace,
} from './tutorial-test-eda.mjs';
import { standaloneGuide } from './tutorial-test-source.mjs';

const fixture = (file) => read(join('scripts/tests/constants', file));
const bounds = fixture('bounds_test.syl');
const midpoint = fixture('midpoint_test.syl');
const reference = fixture('compare_test.py');
const bench = fixture('midpoint_tb_test.sv');
const checkBounds = ['check', 'bounds.syl'];
const emitBounds = ['emit', 'bounds.syl', '--top', 'CheckSum', '--out', 'bounds.sv'];
const check = ['check', 'midpoint.syl'];
const simulate = ['sim', 'midpoint.syl', '--top', 'Midpoint'];
const emit = ['emit', 'midpoint.syl', '--top', 'Midpoint', '--out', 'midpoint.sv'];
const compile = ['-g2012', '-s', 'midpoint_tb', '-o', 'midpoint.vvp', 'midpoint.sv', 'midpoint_tb.sv'];
const show = (args) => 'sylc ' + args.join(' ');
const blocks = [
  ['syl', bounds.trimEnd()],
  ['bash', [show(checkBounds), show(emitBounds)].join('\n')],
  ['syl', midpoint.trimEnd()],
  ['bash', [show(check), show(simulate) + ' > native.txt', show(emit)].join('\n')],
  ['python', reference.trimEnd()],
  ['bash', 'python3 compare.py native.txt'],
  ['verilog', bench.trimEnd()],
  ['bash', ['iverilog ' + compile.join(' '), 'vvp midpoint.vvp > rtl.txt', 'python3 compare.py rtl.txt'].join('\n')],
];

// Keep wide values as strings through both table and reference comparisons.
const rows = [
  ['total', '65', '-9223372036854775811', '0x17ffffffffffffffd'],
  ['floor_code', '64', '-4611686018427387906', '0xbffffffffffffffe'],
  ['zero_code', '64', '-4611686018427387905', '0xbfffffffffffffff'],
  ['late_code', '64', '4611686018427387902', '0x3ffffffffffffffe'],
];
const bits = rows.map(([name, width, , hex]) => name + '=' + BigInt(hex).toString(2).padStart(+width, '0'));
const expected = rows.map(([name, , value, hex]) => [name, value, hex].join(' ')).join('\n') + '\n';

function checkRange(cwd) {
  const path = join(cwd, 'bounds.syl');
  const code = 'E_MIDDLE_LITERAL_OUT_OF_RANGE';
  writeFileSync(path, bounds);
  for (const args of [checkBounds, emitBounds]) {
    const { diagnostics: [issue] } = sylcResult(cwd, args, code);
    assert.deepEqual([issue.location.start_line, issue.location.start_column], [1, 23]);
    assert.ok(issue.message.includes(rows[0][2]));
    assert.ok(!existsSync(join(cwd, 'bounds.sv')));
  }
  assert.ok(sylc(cwd, ['explain', code]).includes(code));
  writeFileSync(path, bounds.replace('SInt<64>', 'SInt<65>'));
  sylc(cwd, checkBounds);
  sylc(cwd, emitBounds);
  assert.ok(existsSync(join(cwd, 'bounds.sv')));
  assert.equal(sylc(cwd, ['sim', 'bounds.syl', '--top', 'CheckSum']), 'CheckSum cycles=0\n' + bits[0] + '\n');
}

function controls(cwd) {
  const compare = ['compare.py', 'native.txt'];
  const zeroExtended = midpoint.replace('sext<65>(A) + sext<65>(B)', 'zext<65>(A) + zext<65>(B)');
  function run(source, b) {
    writeFileSync(join(cwd, 'midpoint.syl'), source.replace(' = -3', ' = ' + b));
    writeFileSync(join(cwd, 'compare.py'), reference.replace('b = -3', 'b = ' + b));
    sylc(cwd, check);
    writeFileSync(join(cwd, 'native.txt'), sylc(cwd, simulate));
  }
  run(midpoint, -4);
  const even = eda(cwd, 'python3', compare).trimEnd().split('\n');
  assert.deepEqual(even.slice(1, 3).map((line) => line.split(' ')[1]), [rows[1][2], rows[1][2]]);

  // Two negative operands hide the extension error. Opposite signs expose it.
  run(zeroExtended, -3);
  assert.equal(eda(cwd, 'python3', compare), expected);
  run(zeroExtended, 3);
  assert.match(edaFailure(cwd, 'python3', compare), /^total expected /);
  run(midpoint, 3);
  assert.match(eda(cwd, 'python3', compare), /^total -9223372036854775805 /);
}

standaloneGuide('signed-constants', blocks, async (t, page) => {
  assert.deepEqual(page.rows, rows, page.file);
  checkRange(workspace(t));
  const cwd = workspace(t);
  writeFileSync(join(cwd, 'midpoint.syl'), midpoint);
  sylc(cwd, check);
  const native = sylc(cwd, simulate);
  assert.deepEqual(native.trimEnd().split('\n'), ['Midpoint cycles=0', ...bits]);
  writeFileSync(join(cwd, 'native.txt'), native);
  sylc(cwd, emit);
  if (!requireTools(t, 'python3')) return;
  writeFileSync(join(cwd, 'compare.py'), reference);
  assert.equal(eda(cwd, 'python3', ['compare.py', 'native.txt']), expected);
  controls(workspace(t));

  await t.test('compare the emitted RTL with the same integer reference', (sub) => {
    if (!requireTools(sub, 'iverilog', 'vvp')) return;
    writeFileSync(join(cwd, 'midpoint_tb.sv'), bench);
    eda(cwd, 'iverilog', compile);
    const rtl = eda(cwd, 'vvp', ['midpoint.vvp']);
    assert.deepEqual(rtl.trimEnd().split('\n'), bits);
    writeFileSync(join(cwd, 'rtl.txt'), rtl);
    assert.equal(eda(cwd, 'python3', ['compare.py', 'rtl.txt']), expected);
  });
});
