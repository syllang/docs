import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { read, sylc, sylcResult, workspace } from './tutorial-test-eda.mjs';
import { checkPair, readExamples } from './tutorial-test-reader.mjs';

function guide(route, languages, exercise) {
  test(route, async (t) => {
    const pages = ['', '.zh'].map((locale) => {
      const file = 'docs/' + route + locale + '.mdx';
      return readExamples(file, read(file));
    });
    checkPair(...pages, languages);
    for (const page of pages) {
      await t.test(page.file, (sub) => exercise(workspace(sub), page.blocks));
    }
  });
}

// Only compare displayed shell text. Every process receives fixed arguments.
function commands(block, ...argv) {
  assert.equal(block.source, argv.map((args) => 'sylc ' + args.join(' ')).join('\n'), block.where);
}

guide('explanation/what-is-syl', ['syl', 'json', 'bash'], (cwd, [source, stimulus, shell]) => {
  const check = ['check', 'capture.syl'];
  const sim = [
    'sim', 'capture.syl', '--top', 'Capture', '--stimulus', 'capture.json',
    '--fail-on-x', '--vcd', 'capture.vcd',
  ];
  const trace = ['trace', '--vcd', 'capture.vcd', '--signal', 'Capture.q', '--changes'];
  commands(shell, check, sim, trace);

  const steps = JSON.parse(stimulus.source);
  assert.deepEqual(steps, [
    { drive: { rst: 1, d: 1 }, clocks: ['clk'], expect: { q: 0 } },
    { drive: { rst: 0, d: 1 }, clocks: ['clk'], expect: { q: 1 } },
    { drive: { d: 0 }, clocks: ['clk'], expect: { q: 0 } },
    { drive: { d: 1 }, clocks: ['clk'], expect: { q: 1 } },
  ], stimulus.where);
  writeFileSync(join(cwd, 'capture.syl'), source.source + '\n');
  writeFileSync(join(cwd, 'capture.json'), stimulus.source + '\n');
  assert.equal(sylc(cwd, check), '');
  assert.equal(sylc(cwd, sim), 'Capture cycles=4\nq=1\n');
  const changes = sylc(cwd, trace);
  assert.match(changes, /^Capture\.q = 1 /m);
  assert.deepEqual(changes.split('\n').map((line) => line.trim()).filter((line) => line.startsWith('#')),
    ['#0 x', '#1 0', '#4 1', '#7 0', '#10 1']);

  // An incorrect expectation at the reset edge must fail before the final 1.
  steps[0].expect.q = 1;
  writeFileSync(join(cwd, 'capture.json'), JSON.stringify(steps));
  assert.match(sylc(cwd, sim, 'E_SIM'), /step 0, Capture\.q: expected 1, observed 0/);
});

guide('reference/basic-types', ['syl', 'bash', 'syl', 'bash'], (cwd, [good, check, bad, error]) => {
  const valid = ['check', 'zero_flag.syl'];
  const invalid = ['check', 'bad_flag.syl'];
  commands(check, valid);
  commands(error, invalid);
  writeFileSync(join(cwd, 'zero_flag.syl'), good.source + '\n');
  assert.equal(sylc(cwd, valid), '');

  // Exercise both elaboration branches and drive the top bit of each word.
  for (const [params, width, inverted] of [
    [[], 4, 0],
    [['--param', 'W=8', '--param', 'INVERT=true'], 8, 1],
  ]) {
    const design = ['zero_flag.syl', '--top', 'ZeroFlag', ...params];
    const { hierarchy, signals } = JSON.parse(sylc(cwd, ['inspect', ...design, '--json']));
    assert.deepEqual(hierarchy[0].parameters, { W: String(width), INVERT: Boolean(inverted) });
    assert.equal(signals.find((s) => s.name === 'word').width, width);
    const word = 2 ** (width - 1);
    const steps = [
      { drive: { rst: 1, word: 0 }, clocks: ['clk'], expect: { flag: inverted } },
      { drive: { rst: 0, word: 0 }, clocks: ['clk'], expect: { flag: 1 - inverted } },
      { drive: { word }, clocks: ['clk'], expect: { flag: inverted } },
    ];
    writeFileSync(join(cwd, 'words.json'), JSON.stringify(steps));
    const sim = ['sim', ...design, '--stimulus', 'words.json', '--fail-on-x'];
    assert.equal(sylc(cwd, sim), 'ZeroFlag cycles=3\nflag=' + inverted + '\n');
  }

  const target = join(cwd, 'bad_flag.syl');
  const source = Buffer.from(bad.source + '\n');
  writeFileSync(target, source);
  const codes = ['E_MIDDLE_BOOL_IN_HARDWARE_VALUE', 'E_MIDDLE_TYPE_MISMATCH'];
  const result = sylcResult(cwd, invalid, codes);
  assert.equal(result.stdout, '');
  for (const { location } of result.diagnostics) {
    assert.equal(location.file, 'bad_flag.syl');
    assert.equal(source.subarray(location.byte_start, location.byte_end).toString(), 'true');
  }
  writeFileSync(target, bad.source.replace('flag := true', 'flag := 1') + '\n');
  assert.equal(sylc(cwd, invalid), '');
});
