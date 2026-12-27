import assert from 'node:assert/strict';
import { createProcessor } from '@mdx-js/mdx';
import { visit } from 'unist-util-visit';
import { stripFrontmatter } from '../mdx-utils.mjs';

const mdx = createProcessor();

// Only parse the MDX tree. Neither MDX expressions nor shell snippets run here.
export function readExamples(file, text) {
  const body = stripFrontmatter(text.replace(/\r\n?/g, '\n'));
  const lines = body.split('\n');
  const offset = text.split(/\r\n?|\n/).length - lines.length;
  const blocks = [];
  const inline = new Set();
  const rows = new Map();

  visit(mdx.parse(body), (node) => {
    if (node.type === 'inlineCode') {
      inline.add(node.value);
      // The worked tables put each vector on one pipe-delimited line.
      const line = node.position.start.line;
      if (lines[line - 1].trimStart().startsWith('|')) {
        if (!rows.has(line)) rows.set(line, []);
        rows.get(line).push(node.value);
      }
    }
    if (node.type !== 'code') return;

    const { start, end } = node.position;
    const where = `${file}:${offset + start.line}`;
    assert.ok(node.value.trim(), `${where} empty example`);
    // CommonMark accepts an open fence at EOF. Require a line after the code
    // and a nonempty end position there, even for a file ending in a newline.
    const contentLines = node.value.split('\n').length;
    assert.ok(end.line === start.line + contentLines + 1 && end.column > 1, `${where} unclosed fence`);
    blocks.push({ language: node.lang, source: node.value, where });
  });

  return { file, blocks, inline, rows: [...rows.values()] };
}

function comparable({ language, source }) {
  // The Verilator bench translates its standalone comments.
  return language === 'cpp' ? source.replace(/^[ \t]*\/\/.*$/gm, '') : source;
}

export function checkPair(en, zh, languages) {
  for (const page of [en, zh]) {
    assert.deepEqual(
      page.blocks.map((block) => block.language),
      languages,
      `${page.file} unexpected example inventory`,
    );
  }

  const vectors = (page) => page.rows
    .map((row) => row.filter((value) => /^(?:\d+|0x[\da-f]+|\d+'b[01_]+)$/i.test(value)))
    .filter((row) => row.length);
  assert.deepEqual(vectors(zh), vectors(en), `${zh.file} numeric examples differ from ${en.file}`);

  en.blocks.forEach((block, i) => {
    const other = zh.blocks[i];
    assert.equal(comparable(other), comparable(block), `${other.where} differs from ${block.where}`);
  });
}
