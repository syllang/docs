import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { eda, read, requireTools, sylc, sylcResult, workspace } from './tutorial-test-eda.mjs';
import { checkPair, readExamples } from './tutorial-test-reader.mjs';

function guide(path, languages, run) {
  test(path, async (t) => {
    const pages = ['', '.zh'].map((locale) => {
      const file = `docs/${path}${locale}.mdx`;
      return readExamples(file, read(file));
    });
    checkPair(pages[0], pages[1], languages);
    for (const page of pages) {
      await t.test(page.file, (sub) => run(sub, page.blocks));
    }
  });
}

// Only the reviewed argument lists reach sylc. Displayed shell text is data.
function example(t, source, shell, file, commands) {
  assert.equal(shell.source, commands.map((args) => 'sylc ' + args.join(' ')).join('\n'), shell.where);
  const cwd = workspace(t);
  writeFileSync(join(cwd, file), source.source + '\n');
  return cwd;
}

guide('reference/numeric-word-types', ['syl', 'bash'], (t, [words, commands]) => {
  const check = ['check', 'words.syl'];
  const sim = ['sim', 'words.syl', '--top', 'Words'];
  const cwd = example(t, words, commands, 'words.syl', [check, sim]);
  assert.equal(sylc(cwd, check), '');
  assert.equal(sylc(cwd, sim), 'Words cycles=0\nwide_u=00001111\nwide_s=11111111\nlow=111\nraw=1000\n');

  // Step just beyond the unsigned maximum and each signed endpoint.
  for (const [valid, outside] of [[15, 16], [7, 8], [-8, -9]]) {
    const source = words.source.replace(`:= ${valid}\n`, `:= ${outside}\n`);
    writeFileSync(join(cwd, 'boundary.syl'), source + '\n');
    const issue = sylc(cwd, ['check', 'boundary.syl'], 'E_MIDDLE_LITERAL_OUT_OF_RANGE');
    assert.ok(issue.includes(`literal ${outside} out of range`), issue);
  }
});

guide('how-to/bool-vs-bit', ['syl', 'bash', 'syl', 'bash'], (t, [choice, commands, wrong, failure]) => {
  const check = ['check', 'choice.syl'];
  const sim = ['sim', 'choice.syl', '--top', 'Demo'];
  const flip = [...sim, '--param', 'FLIP=true'];
  const cwd = example(t, choice, commands, 'choice.syl', [check, sim, flip]);
  assert.equal(sylc(cwd, check), '');
  assert.equal(sylc(cwd, sim), 'Demo cycles=0\nlow=0010\nhigh=1001\n');
  assert.equal(sylc(cwd, flip), 'Demo cycles=0\nlow=1101\nhigh=0110\n');

  // Drive one instance twice so both choices are observed with FLIP held fixed.
  const steps = [2, 9].map((y, sel) => ({ drive: { sel }, expect: { y } }));
  writeFileSync(join(cwd, 'inputs.json'), JSON.stringify(steps));
  const pick = ['sim', 'choice.syl', '--top', 'Pick', '--stimulus', 'inputs.json', '--fail-on-x'];
  assert.equal(sylc(cwd, pick), 'Pick cycles=0\ny=1001\n');

  const reject = ['check', 'wrong.syl'];
  const bad = example(t, wrong, failure, 'wrong.syl', [reject]);
  const { diagnostics: [issue] } = sylcResult(bad, reject, 'E_MIDDLE_ELAB_IF_REQUIRES_BOOL');
  const { file, byte_start, byte_end } = issue.location;
  assert.equal(file, 'wrong.syl');
  assert.equal(Buffer.from(wrong.source).subarray(byte_start, byte_end).toString(), 'sel');

  const repaired = wrong.source.replace('if sel { y := 1 } else { y := 0 }',
    'y := select priority { sel => 1, default => 0, }');
  writeFileSync(join(bad, 'fixed.syl'), repaired + '\n');
  assert.equal(sylc(bad, ['check', 'fixed.syl']), '');
});

guide('reference/changelog', ['syl', 'bash'], (t, [constants, commands]) => {
  const check = ['check', 'constants.syl'];
  const sim = ['sim', 'constants.syl', '--top', 'CheckConstants'];
  const emit = ['emit', 'constants.syl', '--out', 'constants.sv'];
  const cwd = example(t, constants, commands, 'constants.syl', [check, sim, emit]);
  assert.equal(sylc(cwd, check), '');
  assert.equal(sylc(cwd, sim),
    'CheckConstants cycles=0\nn=00000000\nk=11111110\nraw=10000000\nwrapped=00000000\n');
  sylc(cwd, emit);

  if (!requireTools(t, 'iverilog', 'vvp')) return;
  writeFileSync(join(cwd, 'constants_test.sv'), `module bench;
  wire [7:0] n, k, raw, wrapped;
  CheckConstants dut(.*);
  initial begin
    #1;
    if ({n, k, raw, wrapped} !== 32'h00fe8000) $fatal(1, "unexpected constant values");
    $finish;
  end
endmodule
`);
  eda(cwd, 'iverilog', ['-g2012', '-s', 'bench', '-o', 'constants_test', 'constants.sv', 'constants_test.sv']);
  eda(cwd, 'vvp', ['constants_test']);
});
