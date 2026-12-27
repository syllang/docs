import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { eda, read, requireTools } from './tutorial-test-eda.mjs';
import { replayGuide } from './tutorial-test-source.mjs';

const fixture = 'scripts/tests/embedding/embedding_test.rs';
const file = 'target/embedding_test.rs';
const exe = 'target/embedding_test';
const build = ['build', '--locked', '-p', 'syl_session'];
const compile = [
  '--edition=2024', '-Dwarnings', file, '--extern', 'syl_session=target/debug/libsyl_session.rlib',
  '-L', 'dependency=target/debug/deps', '-o', exe,
];

replayGuide('rust-embedding', [
  ['bash', 'cargo ' + build.join(' ')],
  ['rust', read(fixture).trimEnd()],
  ['bash', 'rustc ' + compile.join(' ') + '\n' + exe],
], (t, page, source, cwd) => {
  assert.ok(page.inline.has(file), page.file);
  if (!requireTools(t, 'cargo', 'rustc')) return;
  const target = join(source, 'target');
  eda(source, 'cargo', build, { extraEnv: { CARGO_TARGET_DIR: target }, timeout: 300_000 });

  // Reuse Cargo's dependency cache. Compile the trusted copy and keep both
  // its source and executable in the disposable lab.
  mkdirSync(join(cwd, 'target'));
  symlinkSync(join(target, 'debug'), join(cwd, 'target/debug'), 'junction');
  copyFileSync(fixture, join(cwd, file));
  eda(cwd, 'rustc', compile);
  assert.equal(eda(cwd, join(cwd, exe), []), 'Link.y before=8 after=16\n');
});
