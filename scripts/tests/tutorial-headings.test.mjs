import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createProcessor } from '@mdx-js/mdx';
import { resolveMdxInputs, stripFrontmatter } from '../mdx-utils.mjs';

test('every guide has one visible top-level title in the article body', () => {
  const { files, error } = resolveMdxInputs(['docs']);
  assert.equal(error, null);
  assert.ok(files.length > 0);
  const mdx = createProcessor();
  for (const file of files) {
    // Frontmatter supplies the browser title. DocsBody only renders the MDX.
    // Parse headings so shell comments and fenced examples do not count.
    const body = stripFrontmatter(readFileSync(file, 'utf8'));
    const headings = mdx.parse(body).children.filter((node) => node.type === 'heading');
    assert.equal(headings.filter((node) => node.depth === 1).length, 1, file);
    assert.equal(headings[0].depth, 1, file);
    assert.ok(headings[0].children.length, file);
  }
});
