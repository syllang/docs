import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMermaid } from 'beautiful-mermaid';
import { read, requireTools } from './tutorial-test-eda.mjs';
import { workspaceGraph } from './tutorial-test-graph.mjs';
import { readExamples } from './tutorial-test-reader.mjs';
import { checkout } from './tutorial-test-source.mjs';

test('explanation/repository-map direct workspace dependencies', async (t) => {
  const source = checkout(t);
  if (!source || !requireTools(t, 'cargo')) return;
  const expected = workspaceGraph(source.root);
  for (const locale of ['', '.zh']) {
    const file = `docs/explanation/repository-map${locale}.mdx`;
    await t.test(file, () => {
      const diagrams = readExamples(file, read(file)).blocks.filter((b) => b.language === 'mermaid');
      assert.equal(diagrams.length, 1, `${file} expected one Mermaid diagram`);
      const { nodes, edges } = parseMermaid(diagrams[0].source);
      const shown = new Map();
      for (const { id, label } of nodes.values()) {
        assert.equal(label, id, `${file} expected the crate name as its label`);
        shown.set(id, []);
      }
      for (const edge of edges) {
        assert.ok(edge.hasArrowEnd && !edge.hasArrowStart, `${file} expected a directed dependency`);
        shown.get(edge.source).push(edge.target);
      }
      for (const targets of shown.values()) targets.sort();
      assert.deepEqual(shown, expected, `${file} differs from Cargo workspace dependencies`);
    });
  }
});
