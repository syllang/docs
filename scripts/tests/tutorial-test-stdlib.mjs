import assert from 'node:assert/strict';
import { join } from 'node:path';
import { eda, read } from './tutorial-test-eda.mjs';

// The bundled sources start top-level declarations in column one.
// Constants inside cells and generate blocks are indented.
const declaration = /^(?:cell|extern[ \t]+cell|map|fn|const|enum|struct|bundle|interface)[ \t]+([A-Za-z_]\w*)/gm;
const code = (name) => '`' + name + '`';

export function standardLibrary(root) {
  const tracked = eda(root, 'git', ['ls-files', '-z', '--', 'examples/std/*.syl']);
  const files = tracked.split('\0').filter(Boolean);
  assert.ok(files.length, 'No tracked standard library modules');
  return files.map((file) => {
    const module = file.slice('examples/'.length, -4).replaceAll('/', '.');
    const names = [...read(join(root, file)).matchAll(declaration)].map((m) => m[1]).sort();
    assert.ok(names.length, `${file} has no top-level declarations`);
    return [module, ...names];
  });
}

export function declarationRow([module, ...names]) {
  return `| ${code(module)} | ${names.map(code).join(', ')} |`;
}

// SYL_TUTORIAL_SOURCE=/path/to/syl node scripts/tests/tutorial-test-stdlib.mjs
if (import.meta.main) {
  const root = process.env.SYL_TUTORIAL_SOURCE ?? '.syl-compiler';
  console.log(standardLibrary(root).map(declarationRow).join('\n'));
}
