import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { eda, read, requireTools, workspace } from './tutorial-test-eda.mjs';
import { checkPair, readExamples } from './tutorial-test-reader.mjs';
import { checkout, fixture, tutorialCommit } from './tutorial-test-source.mjs';

const aotLanguages = ['mermaid', 'bash', 'rust', 'bash', 'bash'];
const bindingsLanguages = ['mermaid', 'bash', 'rust', 'scala', 'bash', 'python', 'bash'];

const checkedSkidScript = `
from syltest import Design

design = Design("examples/formal/checked_skid.syl", "CheckedSkid")
with design.sim() as dut:
    dut.poke(up_valid=0, up_payload=0, down_ready=0)
    dut.reset()
    for word in (17, 34):
        dut.up_ready.expect(1)
        dut.step(drive={"up_valid": 1, "up_payload": word})
    dut.buffered.head.expect(17)
    dut.buffered.full.expect(1)
    dut.step(drive={"up_valid": 0, "down_ready": 1})
    dut.down_payload.expect(34)
print("ok")
`;

function verifyGuidePair(name, languages) {
  const revision = tutorialCommit().slice(0, 7);
  const pages = ['', '.zh'].map((locale) => {
    const file = `docs/how-to/${name}${locale}.mdx`;
    const page = readExamples(file, read(file));
    assert.ok(page.inline.has(revision), `${file} missing pinned revision ${revision}`);
    return page;
  });
  checkPair(pages[0], pages[1], languages);
  return pages;
}

test('how-to/aot-fused-simulation EN/ZH pair', () => {
  verifyGuidePair('aot-fused-simulation', aotLanguages);
});

test('how-to/multilang-verification EN/ZH pair and live Python syltest check', async (t) => {
  verifyGuidePair('multilang-verification', bindingsLanguages);
  const source = checkout(t);
  if (!source || !requireTools(t, 'python3')) return;

  await t.test('Python syltest interactive CheckedSkid check', (sub) => {
    const cwd = workspace(sub);
    fixture(source.root, cwd, 'examples/formal/checked_skid.syl');
    const extraEnv = {
      PYTHONPATH: join(source.root, 'bindings/python/src'),
      SYLC: process.env.SYLC ? resolve(process.env.SYLC) : 'sylc',
    };
    const stdout = eda(cwd, 'python3', ['-B', '-c', checkedSkidScript], { extraEnv });
    assert.equal(stdout.trim(), 'ok');
  });
});
