import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { eda } from './tutorial-test-eda.mjs';

export function workspaceGraph(root) {
  const metadata = JSON.parse(eda(root, 'cargo', [
    'metadata', '--format-version=1', '--no-deps', '--offline', '--locked',
  ]));
  const members = new Set(metadata.workspace_members);
  const crates = metadata.packages.filter((pkg) => members.has(pkg.id));
  assert.ok(crates.length, 'No Cargo workspace members');
  // Match by package path so a renamed import resolves to the actual crate
  // and external packages with the same name stay outside the graph.
  const names = new Map(crates.map((pkg) => [dirname(pkg.manifest_path), pkg.name]));
  return new Map(crates.map(({ name, dependencies }) => {
    const targets = dependencies.filter((d) => d.kind === null && names.has(d.path))
      .map((d) => names.get(d.path));
    return [name, [...new Set(targets)].sort()];
  }));
}

// SYL_TUTORIAL_SOURCE=/path/to/syl node scripts/tests/tutorial-test-graph.mjs
if (import.meta.main) {
  const graph = workspaceGraph(process.env.SYL_TUTORIAL_SOURCE ?? '.syl-compiler');
  console.log('flowchart TB');
  for (const name of [...graph.keys()].sort()) {
    const deps = graph.get(name);
    console.log('  ' + name + (deps.length ? ' --> ' + deps.join(' & ') : ''));
  }
}
