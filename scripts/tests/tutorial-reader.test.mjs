import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPair, readExamples } from './tutorial-test-reader.mjs';

test('MDX expressions are inert and only actual fences are extracted', () => {
  const page = readExamples('demo.mdx', [
    '---', 'title: Demo', '---',
    '{(() => { throw Error("must never run") })()}',
    '{/*', '```syl', 'hidden', '```', '*/}',
    '`E_EXAMPLE`',
    '````bash', '```syl', 'hidden', '```', '````',
    '~~~syl title="demo.syl"', 'cell Demo() {}', '~~~~',
  ].join('\r\n'));

  assert.deepEqual(page.inline, new Set(['E_EXAMPLE']));
  assert.deepEqual(page.blocks, [
    { language: 'bash', source: '```syl\nhidden\n```', where: 'demo.mdx:11' },
    { language: 'syl', source: 'cell Demo() {}', where: 'demo.mdx:16' },
  ]);
});

test('empty or unterminated fences include the page and source line', () => {
  assert.throws(() => readExamples('a.mdx', '\n\n~~~syl\n   \n~~~'), /a.mdx:3 empty/);
  for (const close of ['```', '```\n', 'suffix````']) {
    assert.throws(() => readExamples('b.mdx', '````syl\ncell A() {}\n' + close), /b.mdx:1 unclosed/);
  }
});

test('both translations must include every planned block and agree on the code', () => {
  const text = '```syl\ncell A() {}\n```';
  const en = readExamples('demo.mdx', text);
  const zh = (body) => readExamples('demo.zh.mdx', body);
  checkPair(en, zh(text), ['syl']);
  assert.throws(() => checkPair(en, zh(text.replace('A', 'B')), ['syl']), /demo.zh.mdx:1 differs/);
  for (const body of ['', text.replace('syl', 'text'), text + '\n' + text]) {
    assert.throws(() => checkPair(en, zh(body), ['syl']), /demo.zh.mdx unexpected/);
  }
  assert.throws(() => checkPair(en, zh(text), ['syl', 'toml']), /demo.mdx unexpected/);
});

test('C++ translations can localize comments while assertions must match', () => {
  const en = readExamples('demo.mdx', '```cpp\n// check\nassert(x);\n```');
  const zh = readExamples('demo.zh.mdx', '```cpp\n// 验证\nassert(x);\n```');
  checkPair(en, zh, ['cpp']);
  zh.blocks[0].source = '// 验证\nassert(y);';
  assert.throws(() => checkPair(en, zh, ['cpp']), /differs/);
});

test('compare numeric table cells across languages without matching the translated labels', () => {
  const en = readExamples('demo.mdx', '| Input | Output |\n| --- | --- |\n| `0x11` | `3` |');
  const zh = readExamples('demo.zh.mdx', '| 输入 | 输出 |\n| --- | --- |\n| `0x11` | `3` |');
  checkPair(en, zh, []);
  zh.rows[0][1] = '4';
  assert.throws(() => checkPair(en, zh, []), /numeric examples differ/);
});
