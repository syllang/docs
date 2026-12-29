import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { eda, json, read, sylc } from './tutorial-test-eda.mjs';
import { fixture, sourceGuide } from './tutorial-test-source.mjs';

const output = 'target/syl-lab';
const show = (args) => 'sylc ' + args.join(' ');

function system({ slug, group, design, top, inputs, extra, counts, modules, verify }) {
  const target = [design, '--top', top];
  const check = ['check', design];
  const inspect = ['inspect', ...target, '--json'];
  const report = `${output}/${group}.json`;
  const rtl = `${output}/${group}.sv`;
  const emit = ['emit', ...target, '--out', rtl];
  const commands = [
    'mkdir -p ' + output, show(check), show(inspect) + ' > ' + report, show(emit), ...extra.map(show),
  ];
  // The compiler's hardware CI runs proofs, firmware boot and FPGA routing.
  // Docs CI validates the handoff text without running the second block.
  const hardware = 'python3 scripts/hardware_gate.py --group ' + group;
  sourceGuide(slug, 'bash bash', [...commands, hardware], (t, page, source, cwd) => {
    assert.equal(page.blocks[0].source, commands.join('\n'), page.blocks[0].where);
    assert.equal(page.blocks[1].source, hardware, page.blocks[1].where);

    // Keep relative imports and output paths identical to a clean checkout.
    const files = eda(source, 'git', ['ls-files', '-z', '--', 'examples/std/*.syl', ...inputs]);
    for (const file of files.split('\0').filter(Boolean)) fixture(source, cwd, file);
    mkdirSync(join(cwd, output), { recursive: true });
    assert.equal(sylc(cwd, check), '');
    writeFileSync(join(cwd, report), sylc(cwd, inspect));
    const data = json(join(cwd, report));
    assert.deepEqual([data.schema_version, data.top, data.selected, data.truncated], [1, top, null, false]);
    assert.deepEqual([data.hierarchy.length, data.signals.length, data.cdc_edges.length], counts);
    assert.equal(data.hierarchy[0].source.uri, pathToFileURL(join(cwd, design)).href);
    assert.equal(data.hierarchy[0].id, top);
    sylc(cwd, emit);
    const text = read(join(cwd, rtl));
    const declarations = [...text.matchAll(/^module (\w+)/gm)].map((m) => m[1]);
    assert.deepEqual(declarations, modules);
    // Check the figures readers see as well as the compiler snapshots.
    for (const token of ['hierarchy', 'signals', 'cdc_edges', ...counts, declarations.length]) {
      assert.ok(page.inline.has(String(token)), `${page.file} missing system summary value ${token}`);
    }
    const results = extra.map((args) => sylc(cwd, args));
    verify({ cwd, data, text, results, target });
  });
}

system({
  slug: 'fpga-peripherals', group: 'board', top: 'IcebreakerLogger',
  design: 'examples/boards/icebreaker/logger.syl',
  inputs: ['examples/boards/icebreaker/logger.syl', 'examples/soc/serial_logger.syl'],
  extra: [['check', 'examples/std/spi.syl'], ['check', 'examples/std/i2c.syl']],
  counts: [26, 223, 2],
  modules: [
    'Sync2FFAsyncLow', 'IcebreakerReset', 'LoggerReadback', 'LoggerSources', 'ByteLane',
    'MergeBytes', 'ByteMaskedRam', 'WireBit', 'GrantReady', 'GrantedLane', 'GrantedLanes',
    'OneHotMux', 'PackBits', 'RoundRobinArbiter', 'StreamRoundRobinArbiter', 'SyncFifo',
    'StreamSyncFifo', 'UartTx', 'SerialLogger', 'IcebreakerLogger',
  ],
  verify({ data }) {
    const uart = data.hierarchy.find((h) => h.module === 'UartTx');
    assert.equal(uart.parameters.CLOCKS_PER_BIT, '104');
    for (const edge of data.cdc_edges) {
      assert.equal(edge.kind, 'two_flop_sync');
      assert.equal(edge.destination_clock, 'IcebreakerLogger.clk');
    }
  },
});

const csr = ['csr', 'examples/dma/registers.toml'];
system({
  slug: 'axi-dma', group: 'dma', top: 'AxiDma', design: 'examples/dma/axi_dma.syl',
  inputs: ['examples/dma/*.syl', 'examples/dma/*.toml', 'examples/dma/generated/DmaCsr.rs'],
  extra: [
    [...csr, '--check'],
    ['sim', '--top', 'AxiDma', 'examples/dma/axi_dma.syl', '--cycles', '4', '--fail-on-x'],
  ],
  counts: [29, 669, 0],
  modules: [
    'AxiLiteTarget', 'Axi4LiteMasterRules', 'Axi4LiteSlaveRules', 'Axi4LitePins', 'Axi4LiteContract',
    'CheckedAxi4Lite', 'DmaCsr', 'AdjustPixel', 'ElasticDelay', 'map_stage', 'RegisteredStageMap',
    'stage_from_stream', 'stage_to_stream', 'RegisteredMap', 'AdjustPixels', 'BurstStore',
    'PlanBurst', 'ValidateTransfer', 'DmaEngine', 'AxiDma',
  ],
  verify({ cwd, results: [, simulation] }) {
    // Idle cycles only. No descriptor is programmed or transferred here.
    const lines = simulation.trimEnd().split('\n');
    assert.equal(lines[0], 'AxiDma cycles=4');
    for (const value of ['ctrl_awready=1', 'bus_awvalid=0', 'bus_wvalid=0', 'bus_arvalid=0', 'irq=0']) {
      assert.ok(lines.includes(value), value);
    }
    sylc(cwd, [...csr, '--out-dir', 'target/csr']);
    for (const name of ['DmaCsr.syl', 'DmaCsr.rs']) {
      assert.equal(read(join(cwd, 'target/csr', name)), read(join(cwd, 'examples/dma/generated', name)));
    }
  },
});

system({
  slug: 'rv32im-soc', group: 'rv32', top: 'Rv32Soc', design: 'examples/rv32/soc.syl',
  inputs: ['examples/rv32/*.syl'], extra: [['check', 'examples/rv32/core.syl']],
  counts: [12, 329, 0],
  modules: [
    'UartTx', 'Rv32Mmio', 'Rv32Bus', 'Rv32Decode', 'Rv32Execute', 'Rv32Fetch', 'Rv32Load',
    'Rv32MulDiv', 'Rv32Registers', 'Rv32Store', 'Rv32Core', 'Rv32Soc',
  ],
  verify({ cwd, data, text, target }) {
    assert.equal(data.hierarchy[0].parameters.CLKS_PER_BIT, '16');
    assert.ok(text.includes('$readmemh("firmware.hex", rom)'));
    // Successful RTL emission does not supply the boot image.
    const build = ['build', ...target, '--out-dir', 'target/soc'];
    assert.match(sylc(cwd, build, 'E_BUILD'), /expected a memory image file at firmware\.hex/);
  },
});
