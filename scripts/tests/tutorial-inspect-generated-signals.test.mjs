import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { read, sylc, sylcResult, workspace } from './tutorial-test-eda.mjs';
import { checkPair, readExamples } from './tutorial-test-reader.mjs';
import { tutorialCommit } from './tutorial-test-source.mjs';

const source = `cell Stage<D: Domain>(clk: in Clock<D>, d: in Bit, q: out Bit) {
    reg held: Bit
    next held := d
    q := held
}

cell Bank<N: nat = 4, D: Domain>(
    clk: in Clock<D>, d: in [N] Bit, q: out [N] Bit,
) {
    let lanes = for lane in 0..N {
        place Stage<D>(clk: clk, d: d[lane], q: q[lane])
    }
}`;

// Shell syntax and redirects are checked as text. Only fixed argument arrays reach sylc.
const commands = [
  `sylc inspect lanes_test.syl --no-std --top Bank --signal 'lanes[1].held' --json > full.json
sylc inspect lanes_test.syl --no-std --top Bank --signal 'lanes[1].held' --focus --json > held.json
jq '{schema_version, selected, instances: [.hierarchy[].id]}' full.json held.json
jq '.hierarchy_total, .signals[0].latency, .signals[0].clocks' held.json`,
  `clock=(sylc inspect lanes_test.syl --no-std --top Bank --signal clk
       --focus --json --max-depth 1 --max-paths 1)
"\${clock[@]}" --page-size 2 > one.json
cursor=$(jq -er '.page.next' one.json)
"\${clock[@]}" --page-size 2 --cursor "$cursor" > two.json
jq '{page, truncated, peers: [.signals[0].consumers[].signal]}' one.json two.json`,
  `printf '\\n// New revision\\n' >> lanes_test.syl
"\${clock[@]}" --page-size 2 --cursor "$cursor" > rejected.json || printf 'exit %s\\n' "$?"
"\${clock[@]}" --page-size 2 > fresh.json
jq -s '.[0].page.snapshot != .[1].page.snapshot' one.json fresh.json`,
  `(
  set -e
  pages=()
  next=()
  while true; do
    file="page-\${#pages[@]}.json"
    "\${clock[@]}" --param N=1024 --page-size 64 "\${next[@]}" > "$file"
    pages+=("$file")
    jq -e '.page | has("next")' "$file" > /dev/null
    cursor=$(jq -r '.page.next // empty' "$file")
    [[ -n "$cursor" ]] || break
    next=(--cursor "$cursor")
  done
  jq -s '{pages: length, snapshots: (map(.page.snapshot) | unique | length),
          consumers: (map(.signals[0].consumers | length) | add)}' "\${pages[@]}"
)`,
  `sylc capabilities --json | jq '.machine | {stream, status_exit_codes}'
probe=(sylc --machine inspect lanes_test.syl --no-std --top Bank --json)
"\${probe[@]}" --signal clk > ok.json 2> ok-status.json
"\${probe[@]}" --signal missing > failed.json 2> failed-status.json || printf 'exit %s\\n' "$?"
"\${probe[@]}" --signall clk > usage.json 2> usage-status.json || printf 'exit %s\\n' "$?"
jq '{status, exit_code, codes: [.diagnostics[].code], kind: .usage.kind}' \\
  ok-status.json failed-status.json usage-status.json`,
];

const inspect = ['inspect', 'lanes_test.syl', '--no-std', '--top', 'Bank'];
const clock = [...inspect, '--signal', 'clk', '--focus', '--json', '--max-depth', '1', '--max-paths', '1'];
const ids = (report) => report.hierarchy.map((instance) => instance.id);
const report = (cwd, args) => JSON.parse(sylc(cwd, args));

function selection(cwd) {
  const query = [...inspect, '--signal', 'lanes[1].held'];
  const full = report(cwd, [...query, '--json']);
  const held = report(cwd, [...query, '--focus', '--json']);
  const lane = 'Bank.lanes[1]';
  assert.deepEqual([full.schema_version, full.selected], [1, lane + '.held']);
  assert.deepEqual(ids(full), ['Bank', ...[0, 1, 2, 3].map((i) => `Bank.lanes[${i}]`)]);
  assert.deepEqual([held.schema_version, held.selected, held.hierarchy_total], [2, full.selected, 5]);
  assert.deepEqual(ids(held), ['Bank', lane]);
  assert.deepEqual([held.cdc_edges_total, held.cdc_edges, full.cdc_edges], [0, [], []]);
  assert.deepEqual(held.signals, full.signals);
  assert.deepEqual(held.paths, full.paths);
  assert.ok(held.paths.length > 0);
  const [reg] = held.signals;
  assert.deepEqual([held.signals.length, reg.id, reg.kind, reg.width], [1, held.selected, 'register', 1]);
  assert.deepEqual(reg.latency, { cycles: 1, reason: null });
  assert.deepEqual(reg.clocks, ['Bank.clk']);
  assert.deepEqual(reg.drivers.map((d) => [d.signal, d.role]),
    [[lane + '.clk', 'clock'], [lane + '.d', 'data']]);
  assert.deepEqual(reg.drivers[0].source, reg.drivers[1].source);
  assert.deepEqual(reg.consumers.map((d) => d.signal), [lane + '.q']);
}

// Read exactly the expected pages. An absent, repeated or extra token must fail the walk.
function clockPages(cwd, lanes, size, extra) {
  const args = [...clock, ...extra, '--page-size', String(size)];
  let first;
  let cursor;
  for (let offset = 0; offset < lanes; offset += size) {
    const result = report(cwd, cursor ? [...args, '--cursor', cursor] : args);
    const { page, signals: [clk] } = result;
    first ??= page;
    assert.deepEqual([result.schema_version, result.top, result.selected, result.hierarchy_total],
      [2, 'Bank', 'Bank.clk', lanes + 1]);
    assert.equal(result.truncated, true);
    assert.deepEqual(clk.latency, { cycles: null, reason: 'control' });
    assert.deepEqual([page.offset, page.total, page.drivers, page.consumers], [offset, lanes, 0, lanes]);
    assert.match(page.snapshot, /.+/);
    assert.equal(page.snapshot, first.snapshot);
    assert.deepEqual(clk.drivers, []);
    assert.deepEqual(clk.consumers.map((c) => c.signal),
      Array.from({ length: size }, (_, i) => `Bank.lanes[${offset + i}].clk`));
    for (const edge of clk.consumers) assert.equal(edge.source.range.start.line, 10);
    cursor = page.next;
    if (offset + size < lanes) assert.match(cursor, /.+/);
    else assert.equal(cursor, null);
  }
  return first;
}

function pagination(cwd) {
  const first = clockPages(cwd, 4, 2, []);
  appendFileSync(join(cwd, 'lanes_test.syl'), '\n// New revision\n');
  const stale = [...clock, '--page-size', '2', '--cursor', first.next];
  assert.equal(sylcResult(cwd, stale, 'E_INSPECT').stdout, '');
  const fresh = report(cwd, [...clock, '--page-size', '2']);
  assert.notEqual(fresh.page.snapshot, first.snapshot);
  for (const size of ['0', '257']) sylc(cwd, [...clock, '--page-size', size], 'E_INSPECT_LIMIT');
  clockPages(cwd, 1024, 64, ['--param', 'N=1024']);
}

function machine(cwd) {
  const binary = process.env.SYLC ? resolve(process.env.SYLC) : 'sylc';
  const caps = report(cwd, ['capabilities', '--json']).machine;
  assert.equal(caps.stream, 'stderr');
  assert.deepEqual(caps.status_exit_codes, { success: 0, failure: 1, usage_error: 2 });
  for (const [flag, name, status, codes] of [
    ['--signal', 'clk', 'success', []],
    ['--signal', 'missing', 'failure', ['E_INSPECT_SIGNAL']],
    ['--signall', 'clk', 'usage_error', ['E_USAGE']],
  ]) {
    const args = ['--machine', ...inspect, '--json', flag, name];
    const run = spawnSync(binary, args, { cwd, encoding: 'utf8', timeout: 30_000 });
    if (run.error) throw run.error;
    assert.equal(run.status, caps.status_exit_codes[status], run.stderr);
    const result = JSON.parse(run.stderr);
    assert.deepEqual([result.schema_version, result.status, result.exit_code], [1, status, run.status]);
    assert.deepEqual(result.diagnostics.map((d) => d.code), codes);
    if (status === 'usage_error') assert.equal(result.usage.kind, 'unknown_argument');
    if (status === 'success') {
      const ok = JSON.parse(run.stdout);
      assert.deepEqual([ok.schema_version, ok.selected], [1, 'Bank.clk']);
    } else assert.equal(run.stdout, '');
  }
}

function editorExamples(cwd, settings, request) {
  assert.deepEqual(JSON.parse(settings.source), {
    'syl.hardware.top': 'Bank', 'syl.hardware.parameters': { N: '1024' },
    'syl.hardware.maxDepth': 1, 'syl.hardware.maxPaths': 1,
  });
  const rpc = JSON.parse(request.source);
  assert.deepEqual(rpc, {
    jsonrpc: '2.0', id: 7, method: 'syl/inspect',
    params: {
      textDocument: { uri: 'file:///lab/lanes_test.syl', version: 1 },
      top: 'Bank', parameters: { N: '4' }, position: { line: 1, character: 8 }, focus: true, pageSize: 2,
    },
  });
  const { line, character } = rpc.params.position;
  assert.equal(source.split('\n')[line].slice(character, character + 4), 'held');

  // Exercise the documented selection with the CLI. Drivers and consumers share one cursor.
  const lane = 'Bank.lanes[2]';
  const args = [...inspect, '--signal', lane + '.held', '--focus', '--json', '--page-size', '2'];
  const first = report(cwd, args);
  assert.equal(first.signals[0].source.range.start.line, line);
  assert.deepEqual([first.page.offset, first.page.total, first.page.drivers, first.page.consumers], [0, 3, 2, 1]);
  assert.deepEqual(first.signals[0].drivers.map((d) => d.signal), [lane + '.clk', lane + '.d']);
  assert.deepEqual(first.signals[0].consumers, []);
  assert.match(first.page.next, /.+/);
  sylc(cwd, [...clock, '--page-size', '2', '--cursor', first.page.next], 'E_INSPECT');
  const last = report(cwd, [...args, '--cursor', first.page.next]);
  assert.deepEqual([last.page.snapshot, last.page.offset, last.page.next], [first.page.snapshot, 2, null]);
  assert.deepEqual(last.signals[0].drivers, []);
  assert.deepEqual(last.signals[0].consumers.map((c) => c.signal), [lane + '.q']);
}

test('how-to/inspect-generated-signals', async (t) => {
  const pages = ['', '.zh'].map((locale) => {
    const file = 'docs/how-to/inspect-generated-signals' + locale + '.mdx';
    return readExamples(file, read(file));
  });
  checkPair(...pages, ['syl', 'bash', 'bash', 'bash', 'bash', 'bash', 'json', 'json']);
  for (const page of pages) {
    await t.test(page.file, (sub) => {
      assert.ok(page.inline.has(tutorialCommit().slice(0, 7)));
      assert.equal(page.blocks[0].source, source);
      assert.deepEqual(page.blocks.slice(1, 6).map((b) => b.source), commands);
      const cwd = workspace(sub);
      writeFileSync(join(cwd, 'lanes_test.syl'), source + '\n');
      selection(cwd);
      pagination(cwd);
      machine(cwd);
      editorExamples(cwd, page.blocks[6], page.blocks[7]);
    });
  }
});
