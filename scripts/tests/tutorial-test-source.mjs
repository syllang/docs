import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { eda, json, read, requireTools, workspace } from './tutorial-test-eda.mjs';
import { checkPair, readExamples } from './tutorial-test-reader.mjs';

export function tutorialCommit() {
  const pin = process.env.SYL_TUTORIAL_COMMIT ??
    read('.github/workflows/ci.yml').match(/repository:\s*syllang\/syl\s+ref:\s*([a-f0-9]{40})\b/)?.[1];
  assert.match(pin, /^[a-f0-9]{40}$/, 'Expected a full Syl tutorial commit');
  return pin;
}

function checkout(t) {
  const dir = process.env.SYL_TUTORIAL_SOURCE ?? '.syl-compiler';
  if (!process.env.SYL_TUTORIAL_SOURCE && !existsSync(dir)) {
    const reason = 'Set SYL_TUTORIAL_SOURCE to the pinned Syl checkout';
    if (process.env.SYL_REQUIRE_EDA === '1') assert.fail(reason);
    t.skip(reason);
    return;
  }
  if (!requireTools(t, 'git')) return;
  const root = realpathSync(dir);
  assert.ok(existsSync(join(root, '.git')), `Expected a Syl checkout at ${root}`);
  const pin = tutorialCommit();
  assert.equal(eda(root, 'git', ['rev-parse', 'HEAD']).trim(), pin, 'Wrong Syl tutorial checkout');
  assert.equal(eda(root, 'git', ['diff', '--name-only', 'HEAD']).trim(), '', 'Modified Syl sources');
  return { root, pin };
}

// Check displayed commands even on a machine without a compiler source tree.
// Neither shell text nor paths from the page are used to launch a process.
export function sourceGuide(name, inventory, commands, exercise) {
  test('how-to/' + name, async (t) => {
    const pages = ['', '.zh'].map((locale) => {
      const file = `docs/how-to/${name}${locale}.mdx`;
      return readExamples(file, read(file));
    });
    checkPair(pages[0], pages[1], inventory.split(' '));
    for (const page of pages) {
      const shown = page.blocks.filter((b) => b.language === 'bash')
        .flatMap((b) => b.source.replace(/[ \t]*\\\n\s*/g, ' ').split('\n')).filter(Boolean);
      assert.deepEqual(shown, commands, page.file);
      for (const block of page.blocks.filter((b) => b.language === 'json')) JSON.parse(block.source);
    }
    const source = checkout(t);
    if (!source) return;
    for (const page of pages) {
      await t.test(page.file, (sub) => {
        assert.ok(page.inline.has(source.pin.slice(0, 7)), 'Guide must identify the pinned revision');
        return exercise(sub, page, source.root, workspace(sub));
      });
    }
  });
}

// Preserve repository-relative paths in the isolated lab. Run the page's data
// only after checking it against the corresponding tracked example.
export function fixture(source, cwd, name, block) {
  const from = join(source, name);
  const to = join(cwd, name);
  mkdirSync(dirname(to), { recursive: true });
  if (!block) return copyFileSync(from, to);
  if (block.language === 'json') {
    assert.deepEqual(JSON.parse(block.source), json(from), block.where);
  } else {
    assert.equal(block.source, read(from).trimEnd(), block.where);
  }
  writeFileSync(to, block.source + '\n');
}
