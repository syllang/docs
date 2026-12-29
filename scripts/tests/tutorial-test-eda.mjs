import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const compiler = process.env.SYLC ? resolve(process.env.SYLC) : 'sylc';
const versions = {
  verilator: '--version', iverilog: '-V', vvp: '-V', yosys: '-V',
  git: '--version', cargo: '--version', python3: '--version', cc: '--version', rustc: '--version',
};
const available = new Map();
const env = { ...process.env, SYL_STD_ROOT: undefined };

export const read = (file) => readFileSync(file, 'utf8');
export const json = (file) => JSON.parse(read(file));
export const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

export function workspace(t) {
  const cwd = mkdtempSync(join(realpathSync(tmpdir()), 'syl-toolchain-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}

// Optional locally only when absent. Installed tools that fail always fail the test.
export function requireTools(t, ...names) {
  for (const name of names) {
    if (available.has(name)) continue;
    const result = spawnSync(name, [versions[name]], { env, encoding: 'utf8', timeout: 10_000 });
    if (result.error?.code === 'ENOENT') {
      available.set(name, false);
      continue;
    }
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `${name} version check failed\n${result.stderr}`);
    available.set(name, true);
  }
  const missing = names.filter((name) => !available.get(name));
  if (!missing.length) return true;
  const reason = `Missing tutorial tools: ${missing.join(', ')}`;
  if (process.env.SYL_REQUIRE_EDA === '1') assert.fail(reason);
  t.skip(reason);
  return false;
}

// All executable names and arguments are chosen in the test, never parsed from MDX.
function run(cwd, program, args, status, { extraEnv, timeout = 90_000 } = {}) {
  const result = spawnSync(program, args, {
    cwd,
    env: { ...env, ...extraEnv },
    encoding: 'utf8',
    timeout,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  assert.equal(
    result.status, status,
    `${program} ${args.join(' ')}\n${result.stderr}\n${result.stdout}`,
  );
  return result;
}

export function eda(cwd, program, args, options) {
  return run(cwd, program, args, 0, options).stdout;
}

export function edaFailure(cwd, program, args) {
  return run(cwd, program, args, 1).stderr;
}

// Clap handles --help before the compiler initializes structured diagnostics.
export function sylcHelp(cwd, command) {
  return run(cwd, compiler, command ? [command, '--help'] : ['--help'], 0).stdout;
}

export function sylcUsageError(cwd, args, binary = compiler) {
  const { stdout, stderr } = run(cwd, binary, args, 2);
  assert.equal(stdout, '');
  return stderr;
}

export function sylc(cwd, args, error) {
  const { stdout, diagnostics } = sylcResult(cwd, args, error);
  return error ? diagnostics[0].message : stdout;
}

// A failing trace can carry both a JSON comparison on stdout and a diagnostic.
export function sylcResult(cwd, args, error, { binary = compiler, ...options } = {}) {
  const expected = Array.isArray(error) ? error : error ? [error] : [];
  const argv = ['--diagnostics-format', 'json', ...args];
  const { stdout, stderr } = run(cwd, binary, argv, expected.length ? 1 : 0, options);
  const { schema_version, diagnostics } = JSON.parse(stderr);
  assert.equal(schema_version, 1);
  assert.deepEqual(diagnostics.map((d) => [d.severity, d.code]), expected.map((code) => ['error', code]), stderr);
  return { stdout, stderr, diagnostics };
}

export function filelist(dir, files) {
  assert.deepEqual(read(join(dir, 'filelist.f')).trimEnd().split(/\r?\n/), files);
  assert.deepEqual(readdirSync(dir).filter((file) => file.endsWith('.sv')).sort(), [...files].sort());
}

function position(bytes, offset) {
  const lines = bytes.subarray(0, offset).toString().split('\n');
  return { line: lines.length - 1, character: lines.at(-1).length };
}

// Verify the bytes we just emitted, without following paths supplied by a map.
export function sourceMap(cwd, dir, names, sources, comments) {
  const map = json(join(dir, 'map.json'));
  assert.equal(map.kind, 'syl.sourceMap');
  assert.equal(map.schema_version, 1);
  assert.equal(map.layout, 'split');
  assert.equal(map.output, dir);
  assert.equal(map.top, names.at(-1));
  assert.equal(map.source_comments, comments);
  const inputs = sources.map((file) => join(cwd, file));
  assert.deepEqual(map.sources, inputs.map((file) => ({
    uri: pathToFileURL(file).href, sha256: digest(file),
  })));
  assert.deepEqual(map.modules.map((m) => m.name), names);
  const source = readFileSync(inputs.at(-1));
  for (const module of map.modules) {
    const file = join(dir, module.name + '.sv');
    const bytes = readFileSync(file);
    assert.deepEqual(module.canonical_path, [sources.at(-1).slice(0, -4), module.name]);
    assert.equal(module.file, file);
    assert.equal(module.uri, pathToFileURL(file).href);
    assert.equal(module.sha256, digest(file));
    assert.ok(module.symbols.some((s) => s.kind === 'module' && s.name === module.name));
    for (const symbol of module.symbols) {
      assert.equal(symbol.generated.uri, module.uri);
      const spans = [[bytes, symbol.generated]];
      if (symbol.source === null) {
        // The emitted W parameter has no corresponding source span.
        assert.equal(symbol.kind, 'parameter');
      } else {
        assert.equal(symbol.source.uri, map.sources.at(-1).uri);
        spans.push([source, symbol.source]);
      }
      for (const [data, loc] of spans) {
        assert.ok(0 <= loc.start_byte && loc.start_byte < loc.end_byte && loc.end_byte <= data.length);
        assert.deepEqual(loc.range.start, position(data, loc.start_byte));
        assert.deepEqual(loc.range.end, position(data, loc.end_byte));
      }
      const { start_byte, end_byte } = symbol.generated;
      assert.equal(bytes.subarray(start_byte, end_byte).toString(), symbol.name);
    }
  }
  return map;
}
