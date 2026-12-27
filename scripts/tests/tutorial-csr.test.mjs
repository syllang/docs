import assert from 'node:assert/strict';
import { copyFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eda, read, requireTools, sylc, sylcResult } from './tutorial-test-eda.mjs';
import { fixture, sourceGuide } from './tutorial-test-source.mjs';

const map = 'examples/csr/timer.toml';
const dir = 'target/csr';
const cell = dir + '/TimerCsr.syl';
const validate = ['csr', map, '--check'];
const generate = ['csr', map, '--out-dir', dir];
const check = ['check', cell];
const emit = ['emit', cell, '--top', 'TimerCsr', '--out', dir + '/TimerCsr.sv'];
const consumers = [
  { tool: 'cc', flags: ['-std=c11', '-Wall', '-Werror'], file: 'timer_test.c', exe: 'timer_c' },
  { tool: 'rustc', flags: ['--edition=2024', '-Dwarnings'], file: 'timer_test.rs', exe: 'timer_rust' },
];
const compile = ({ flags, file, exe }) => [...flags, dir + '/' + file, '-o', dir + '/' + exe];
const commands = [
  'sylc ' + validate.join(' ') + ' --diagnostics-format json',
  ...[generate, check, emit].map((args) => 'sylc ' + args.join(' ')),
  ...consumers.flatMap((c) => [[c.tool, ...compile(c)].join(' '), dir + '/' + c.exe]),
];

function exerciseBus(cwd) {
  const step = (drive, expect) => ({ drive, clocks: ['clk'], expect });
  const steps = [
    step({ rst: 1, bus_req_valid: 1, bus_rsp_ready: 0, bus_write: 0, bus_addr: 0, bus_wdata: 0,
      bus_wstrb: 15, ro_status_busy: 0, set_status_events: 0, ro_count_value: 0 },
      { bus_req_ready: 0, bus_rsp_valid: 0, rw_control_enable: 0, rw_control_divider: 0x123 }),
    step({ rst: 0, set_status_events: 7 }, { bus_req_ready: 0, bus_rsp_valid: 1, bus_rdata: 0x1230 }),
    // Backpressure holds the read response and defers the write to lanes 0 and 3.
    step({ bus_write: 1, bus_wdata: 0x800000a1, bus_wstrb: 9, set_status_events: 0 },
      { bus_rdata: 0x1230, rw_control_divider: 0x123, pulse_control_reload: 0 }),
    step({ bus_rsp_ready: 1 }, { rw_control_enable: 1, rw_control_divider: 0x12a, pulse_control_reload: 1 }),
    step({ bus_wdata: 0xbc00, bus_wstrb: 2 }, { rw_control_divider: 0xbca, pulse_control_reload: 0 }),
    // Clear event bits 0 and 2, setting bit 0 again on the same edge.
    step({ bus_addr: 4, bus_wdata: 0x280, bus_wstrb: 3, set_status_events: 1 },
      { bus_err: 0, w1c_status_events: 3 }),
    step({ bus_write: 0, set_status_events: 0, ro_status_busy: 1 }, { bus_rdata: 0x181 }),
    step({ bus_write: 1, bus_wdata: 0x380, bus_wstrb: 1 }, { w1c_status_events: 2 }),
    step({ bus_write: 0, bus_addr: 8, ro_count_value: 165 }, { bus_rdata: 165, bus_err: 0 }),
    step({ bus_rsp_ready: 0, ro_count_value: 9 }, { bus_req_ready: 0, bus_rdata: 165 }),
    step({ bus_rsp_ready: 1, bus_write: 1 }, { bus_err: 1, bus_rdata: 0 }),
    step({ bus_addr: 2, bus_write: 0 }, { bus_err: 1, bus_rdata: 0 }),
    step({ bus_addr: 12 }, { bus_err: 1, bus_rdata: 0 }),
  ];
  writeFileSync(join(cwd, 'bus.json'), JSON.stringify(steps));
  const output = sylc(cwd, ['sim', cell, '--top', 'TimerCsr', '--stimulus', 'bus.json', '--fail-on-x']);
  assert.equal(output.split('\n')[0], 'TimerCsr cycles=' + steps.length);
}

function invalidMaps(cwd) {
  const original = read(join(cwd, map));
  const file = dir + '/scratch_timer.toml';
  function conflict(before, after, related, codes) {
    writeFileSync(join(cwd, file), original.replace(before, after));
    const { diagnostics } = sylcResult(cwd, ['csr', file, '--check'], codes);
    const span = (loc, declaration) => {
      assert.equal(loc.file, file);
      assert.ok(original.split('\n')[loc.start_line - 1].includes(declaration), declaration);
    };
    for (const issue of diagnostics) span(issue.location, before);
    span(diagnostics.at(-1).related[0].location, related);
  }
  conflict('offset = 0x04', 'offset = 0x02', 'offset = 0x00', ['E_CSR_ALIGNMENT', 'E_CSR_OVERLAP']);
  conflict('offset = 0x04', 'offset = 0x00', 'offset = 0x00', 'E_CSR_OVERLAP');
  conflict('lsb = 7', 'lsb = 0', '"busy"', 'E_CSR_OVERLAP');
}

sourceGuide('register-maps', 'toml bash c rust bash', commands, async (t, page, source, cwd) => {
  fixture(source, cwd, map, page.blocks[0]);
  assert.equal(sylc(cwd, validate), '');
  assert.ok(!existsSync(join(cwd, dir)));
  sylc(cwd, generate);
  assert.deepEqual(readdirSync(join(cwd, dir)).sort(), ['TimerCsr.h', 'TimerCsr.md', 'TimerCsr.rs', 'TimerCsr.syl']);
  const reference = read(join(cwd, dir, 'TimerCsr.md'));
  for (const value of ['0x00001230', '0x0000fff0', '0x00000380', '0x80000000', '0xffffffff']) {
    assert.ok(reference.includes(value), value);
  }
  sylc(cwd, check);
  sylc(cwd, emit);
  assert.match(read(join(cwd, dir, 'TimerCsr.sv')), /^module TimerCsr \(/m);
  exerciseBus(cwd);
  invalidMaps(cwd);

  // Compare both displayed programs with reviewed fixtures. Only compile the fixtures.
  for (const [index, consumer] of consumers.entries()) {
    const block = page.blocks[index + 2];
    const reviewed = join('scripts/tests/csr', consumer.file);
    assert.deepEqual(Buffer.from(block.source + '\n'), readFileSync(reviewed), block.where);
    await t.test(consumer.file, (sub) => {
      if (!requireTools(sub, consumer.tool)) return;
      copyFileSync(reviewed, join(cwd, dir, consumer.file));
      eda(cwd, consumer.tool, compile(consumer));
      assert.equal(eda(cwd, join(cwd, dir, consumer.exe), []), '');
    });
  }
});
