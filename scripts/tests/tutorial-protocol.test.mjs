import assert from 'node:assert/strict';
import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { json, read, requireTools, sylc, workspace } from './tutorial-test-eda.mjs';
import { checkPair, readExamples } from './tutorial-test-reader.mjs';
import { tutorialCommit } from './tutorial-test-source.mjs';

const guide = 'how-to/registered-streams-and-protocol-taps';
const fixtures = 'scripts/tests/protocol';
const offset = 'offset_test.syl';
const beats = 'beats_test.json';
const address = 'address_test.syl';
const checked = 'checked_test.syl';
const requests = 'address_test.json';
const files = [[0, offset], [1, beats], [4, address], [5, requests], [7, checked]];
const check = (source) => ['check', source];
const emit = ['emit', offset, '--top', 'AddOffset', '--out', 'offset_test.sv'];
const simulate = (source, top, steps) =>
  ['sim', source, '--top', top, '--backend', 'cpu-ref', '--stimulus', steps, '--fail-on-x'];
const wave = ['--vcd', 'offset_test.vcd'];
const stream = [...simulate(offset, 'AddOffset', beats), ...wave];
const synth = (source, dir) => ['synth', source, '--top', 'AddOffset', '--target', 'generic', '--out-dir', dir];
const commands = [
  [2, [check(offset), emit, stream]],
  [3, [synth(offset, 'area_test')]],
  [6, [check(address), simulate(address, 'AddressProbe', requests)]],
  [8, [check(checked), simulate(checked, 'AddressProbe', requests)]],
];

function prepare(page, cwd) {
  for (const text of [tutorialCommit().slice(0, 7), 'AddOffset cycles=9', 'AddressProbe cycles=4']) {
    assert.ok(page.inline.has(text), page.file + ' missing ' + text);
  }
  for (const [index, args] of commands) {
    const block = page.blocks[index];
    assert.deepEqual(block.source.split('\n'), args.map((a) => 'sylc ' + a.join(' ')), block.where);
  }
  for (const [index, name] of files) {
    const block = page.blocks[index];
    const reviewed = join(fixtures, name);
    assert.ok(page.inline.has(name), page.file + ' missing ' + name);
    assert.equal(block.source + '\n', read(reviewed), block.where);
    copyFileSync(reviewed, join(cwd, name));
  }

  // The walkthrough includes a clockless observation. Compare every settled
  // output column with the expectations the simulator will actually check.
  const steps = json(join(cwd, beats));
  const rows = page.rows.filter((row) => row.includes('down_valid'));
  assert.equal(rows.length, steps.length, page.file);
  // The first two columns are plain text, so the inline-code reader skips them.
  const indices = [...read(page.file).matchAll(/^\|\s*(\d+)\s*\|\s*([^|]+?)\s*\|/gm)];
  assert.equal(indices.length, steps.length, page.file);
  let edge = 0;
  for (const [i, { clocks, expect }] of steps.entries()) {
    assert.equal(indices[i][1], String(i + 1), page.file);
    if (clocks.length) assert.equal(indices[i][2], String(++edge), page.file);
    else assert.doesNotMatch(indices[i][2], /\d/, page.file);
    const outputs = Object.entries(expect).flatMap(([name, value]) => [name, String(value)]);
    assert.deepEqual(rows[i].slice(-outputs.length), outputs, page.file + ' object ' + (i + 1));
  }
}

function transfers(cwd) {
  const names = ['clk', 'rst', 'offset', 'up.valid', 'up.ready', 'up.payload',
    'down.valid', 'down.ready', 'down.payload'];
  const select = names.flatMap((name) => ['--signal', 'AddOffset.' + name]);
  const trace = JSON.parse(sylc(cwd, ['trace', offset, '--top', 'AddOffset', ...wave,
    ...select, '--changes', '--json']));
  assert.equal(trace.vcd.provenance.status, 'verified');
  const changes = (name) => trace.signals.find((s) => s.path === 'AddOffset.' + name).changes;
  const edges = changes('clk').filter((c) => c.value === '1');
  assert.equal(edges.length, 9);
  const accepted = [];
  const delivered = [];
  for (const [i, edge] of edges.entries()) {
    // Handshakes use the settled value strictly before the rising edge.
    // Sampling at the edge would substitute a replacement for the retiring word.
    function before(name) {
      const { value } = changes(name).findLast((c) => Number(c.time) < Number(edge.time));
      assert.match(value, /^[01]+$/, name + ' at edge ' + (i + 1));
      return parseInt(value, 2);
    }
    if (before('rst')) assert.deepEqual([before('up.ready'), before('down.valid')], [0, 0]);
    if (before('up.ready') && before('up.valid')) {
      accepted.push([i + 1, before('up.payload'), before('offset')]);
    }
    if (before('down.valid') && before('down.ready')) {
      delivered.push([i + 1, before('down.payload')]);
    }
  }
  assert.deepEqual(accepted, [[2, 250, 9], [4, 7, 3], [5, 255, 255], [7, 19, 2]]);
  assert.deepEqual(delivered, [[4, 259], [5, 10], [6, 510]]);
}

function streamFaults(cwd) {
  for (const [field, value, reason] of [
    ['up_payload', 8, 'Stream payload changed during stall (0x07 -> 0x08, ready=1)'],
    ['up_valid', 0, 'Stream valid dropped during stall (ready=1)'],
  ]) {
    const bad = json(join(cwd, beats));
    bad[3].drive[field] = value;
    const file = 'bad_beats_test.json';
    const sim = simulate(offset, 'AddOffset', file);
    writeFileSync(join(cwd, file), JSON.stringify(bad.slice(0, 4)));
    assert.match(sylc(cwd, sim), /^AddOffset cycles=3\n/);
    writeFileSync(join(cwd, file), JSON.stringify(bad));
    const message = sylc(cwd, sim, 'E_SIM');
    assert.match(message, /^cycle 4, AddOffset\.StreamContract.*\.StreamStable/);
    assert.ok(message.endsWith(reason), message);
  }

  const original = read(join(cwd, offset));
  const expr = 'zext<9>(up.payload) + zext<9>(offset)';
  const file = 'fault_test.syl';
  writeFileSync(join(cwd, file), original.replace(expr, 'zero<UInt<9>>()'));
  assert.equal(sylc(cwd, simulate(file, 'AddOffset', beats), 'E_SIM'),
    'step 1, AddOffset.down_payload: expected 100000011, observed 000000000');
  writeFileSync(join(cwd, file), original.replace(expr, 'up.payload + offset'));
  assert.match(sylc(cwd, check(file), 'E_MIDDLE_TYPE_MISMATCH'), /expected UInt<9>, got UInt<8>/);
  writeFileSync(join(cwd, file), original.replace('slot.ready := down.ready', ''));
  assert.match(sylc(cwd, check(file), 'E_MIDDLE_NOT_READABLE'), /slot\.ready/);
}

function addressFault(cwd) {
  const bad = json(join(cwd, requests));
  bad.at(-1).drive.ctrl_awaddr = 16;
  const file = 'bad_address_test.json';
  writeFileSync(join(cwd, file), JSON.stringify(bad));
  const outputs = [];
  for (const [source, prefix] of [[address, 'AddressProbe.'], [checked, 'AddressProbe.link.']]) {
    sylc(cwd, check(source));
    const output = sylc(cwd, simulate(source, 'AddressProbe', requests));
    assert.match(output, /^AddressProbe cycles=4\n/);
    outputs.push(output);
    const message = sylc(cwd, simulate(source, 'AddressProbe', file), 'E_SIM');
    assert.ok(message.startsWith('cycle 4, ' + prefix + 'Axi4LiteContract'), message);
    assert.match(message, /\.Axi4LiteMasterRules.*: AXI4-Lite AWADDR changed during stall$/);
  }
  assert.equal(outputs[0], outputs[1]);
}

function area(t, cwd) {
  if (!requireTools(t, 'yosys')) return;
  const bare = read(join(cwd, offset)).replace(/^ +place StreamContract.*\n/gm, '');
  writeFileSync(join(cwd, 'bare_test.syl'), bare);
  for (const [source, dir] of [[offset, 'area_test'], ['bare_test.syl', 'bare_area_test']]) {
    sylc(cwd, synth(source, dir));
    const { modules, synthesis } = json(join(cwd, dir, 'report.json'));
    assert.equal(modules.includes('StreamContract'), source === offset);
    assert.equal(synthesis.target, 'generic');
    assert.equal(synthesis.port_widths.down_payload, 9);
    // Resource counts depend on the installed mapper and its optimizations.
    assert.ok(synthesis.resources.ff > 0 && synthesis.resources.lut > 0);
  }
}

test(guide, async (t) => {
  const pages = ['', '.zh'].map((locale) => {
    const file = 'docs/' + guide + locale + '.mdx';
    return readExamples(file, read(file));
  });
  checkPair(...pages, 'syl json bash bash syl json bash syl bash'.split(' '));
  for (const page of pages) {
    await t.test(page.file, async (sub) => {
      const cwd = workspace(sub);
      prepare(page, cwd);
      sylc(cwd, check(offset));
      sylc(cwd, emit);
      assert.match(read(join(cwd, 'offset_test.sv')), /^module AddOffset \(/m);
      assert.match(sylc(cwd, stream), /^AddOffset cycles=9\n/);
      transfers(cwd);
      streamFaults(cwd);
      addressFault(cwd);
      await sub.test('generic area with and without taps', (areaTest) => area(areaTest, cwd));
    });
  }
});
