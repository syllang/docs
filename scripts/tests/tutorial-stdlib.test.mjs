import assert from 'node:assert/strict';
import test from 'node:test';
import { read } from './tutorial-test-eda.mjs';
import { readExamples } from './tutorial-test-reader.mjs';
import { checkout } from './tutorial-test-source.mjs';
import { declarationRow, standardLibrary } from './tutorial-test-stdlib.mjs';

test('how-to/standard-library declaration inventory', async (t) => {
  const source = checkout(t);
  if (!source) return;
  const expected = standardLibrary(source.root);
  const rows = expected.map(declarationRow);
  for (const locale of ['', '.zh']) {
    const file = `docs/how-to/standard-library${locale}.mdx`;
    await t.test(file, () => {
      const text = read(file);
      // Only count visible inline code, excluding comments and fenced examples.
      const shown = readExamples(file, text).rows.filter(([name]) => name.startsWith('std.'));
      assert.deepEqual(shown, expected, `${file} declarations differ from examples/std`);

      // Check the actual table too, including separators and extra plain text.
      const lines = text.split(/\r?\n/);
      const header = /^\|\s*(?:Module\s*\|\s*Declarations|模块\s*\|\s*声明)\s*\|$/;
      const start = lines.findIndex((line) => header.test(line)) + 2;
      assert.ok(start >= 2, `${file} needs a two-column header`);
      assert.match(lines[start - 1] ?? '', /^\|\s*---+\s*\|\s*---+\s*\|$/, `${file} missing table separator`);
      let end = start;
      while (lines[end]?.trimStart().startsWith('|')) end++;
      assert.deepEqual(lines.slice(start, end), rows, `${file} expected generated declaration rows`);
    });
  }
});
