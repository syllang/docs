// Each expectation is sampled after the listed edges. An empty clock list
// only settles combinational logic. Undriven inputs keep their previous values.
const step = (drive, expect, ...clocks) => ({ drive, expect, clocks });
const tick = (drive, expect) => step(drive, expect, 'clk');

export const stimulus = {
  // Empty stages can fill while the sink stalls. Once the result appears,
  // two more stalled edges hold the word until the receiver takes it.
  AddThreeStage: [
    tick({ rst: 1, bias0: 1, bias1: 2, bias2: 4, up_valid: 0, up_payload: 10, down_ready: 1 },
      { down_valid: 0 }),
    tick({ rst: 0, up_valid: 1 }, { down_valid: 0 }),
    tick({ up_valid: 0, down_ready: 0 }, { down_valid: 0 }),
    tick({}, { down_valid: 1, down_payload: 17 }),
    tick({}, { down_valid: 1, down_payload: 17 }),
    tick({}, { down_valid: 1, down_payload: 17 }),
    tick({ down_ready: 1 }, { down_valid: 0 }),
  ],

  StreamSkidDemo: [0, 0, 0, 1, 1, 1, 2, 3, 4].map((captured_out, cycle) => tick({
    rst: Number(cycle === 0),
    enable: Number(cycle > 0),
    allow: Number(![0, 4, 5].includes(cycle)),
  }, { captured_out })),

  Add8: [
    step({ a: 27, b: 5 }, { sum: 32 }),
    step({ a: 255, b: 1 }, { sum: 0 }),
  ],

  // Worked vectors from lesson 1. rsp packs the result above is_zero.
  AluAdd8: [
    step({ a: 12, b: 5, use_xor: 0 }, { rsp: 0x022 }),
    step({ a: 255, b: 1, use_xor: 0 }, { rsp: 0x001 }),
    step({ a: 200, b: 100, use_xor: 0 }, { rsp: 0x058 }),
    step({ a: 170, b: 85, use_xor: 1 }, { rsp: 0x1fe }),
    step({ a: 90, b: 90, use_xor: 1 }, { rsp: 0x001 }),
    step({ a: 0, b: 0, use_xor: 0 }, { rsp: 0x001 }),
  ],

  Counter8: [
    // The same six ticks as the C++ testbench.
    tick({ rst: 1, enable: 0, clear: 0 }, { value: 0 }),
    tick({ rst: 0, enable: 1 }, { value: 1 }),
    tick({}, { value: 2 }),
    tick({}, { value: 3 }),
    tick({ enable: 0 }, { value: 3 }),
    tick({ clear: 1 }, { value: 0 }),
    // A simultaneous clear beats an increment. Count through wrap and
    // show that asserting rst without a rising edge has no effect.
    tick({ clear: 0, enable: 1 }, { value: 1 }),
    tick({ clear: 1 }, { value: 0 }),
    ...Array.from({ length: 256 }, (_, i) => tick({ clear: 0 }, { value: (i + 1) % 256 })),
    tick({}, { value: 1 }),
    step({ rst: 1 }, { value: 1 }),
    tick({}, { value: 0 }),
  ],

  PulseSkidTop: [
    tick({ rst: 1, raw_btn: 0, up_valid: 0, up_payload: 0, down_ready: 0 },
      { btn_pulse: 0, up_ready: 1, down_valid: 0 }),
    step({ rst: 0, raw_btn: 1 }, { btn_pulse: 1 }),
    tick({ up_valid: 1, up_payload: 17 }, { btn_pulse: 0, down_valid: 1, down_payload: 17 }),
    tick({ up_payload: 42 }, { btn_pulse: 0, up_ready: 0, down_payload: 17 }),
    tick({ up_valid: 0, down_ready: 1 }, { up_ready: 1, down_valid: 1, down_payload: 42 }),
    tick({}, { down_valid: 0 }),
  ],

  // Hold the fifth word upstream through the stall in lesson 4. Both
  // two-slot buffers must drain in order. The grant is combinational.
  TwoStagePipe: [
    tick({ rst: 1, req: 0, up_valid: 0, up_payload: 0, down_ready: 1 },
      { grant: 0, up_ready: 1, down_valid: 0 }),
    step({ req: 5 }, { grant: 1 }),
    step({ req: 12 }, { grant: 4 }),
    step({ req: 8 }, { grant: 8 }),
    tick({ rst: 0, up_valid: 1, up_payload: 0x10 }, { up_ready: 1, down_valid: 0 }),
    tick({ up_payload: 0x20 }, { up_ready: 1, down_valid: 1, down_payload: 0x10 }),
    tick({ up_payload: 0x30, down_ready: 0 }, { up_ready: 1, down_valid: 1, down_payload: 0x10 }),
    tick({ up_payload: 0x40 }, { up_ready: 0, down_valid: 1, down_payload: 0x10 }),
    tick({ up_payload: 0x50 }, { up_ready: 0, down_valid: 1, down_payload: 0x10 }),
    tick({ down_ready: 1 }, { up_ready: 0, down_valid: 1, down_payload: 0x20 }),
    tick({}, { up_ready: 1, down_valid: 1, down_payload: 0x30 }),
    tick({}, { up_ready: 1, down_valid: 1, down_payload: 0x40 }),
    tick({ up_valid: 0 }, { down_valid: 1, down_payload: 0x50 }),
    tick({}, { down_valid: 0 }),
  ],

  TwoStageBitSync: [
    step({ dst_rst: 1, async_in: 0 }, { sync_out: 0 }, 'dst_clk'),
    step({ dst_rst: 0, async_in: 1 }, { sync_out: 0 }, 'dst_clk'),
    step({}, { sync_out: 1 }, 'dst_clk'),
    step({ async_in: 0 }, { sync_out: 1 }, 'dst_clk'),
    step({}, { sync_out: 0 }, 'dst_clk'),
  ],

  // Only req crosses domains. Both queue operations happen on clk_b.
  CdcFifoBridge: [
    step({ rst_a: 1, rst_b: 1, req_a: 0, push: 0, pop: 0, wdata: 0 },
      { count: 0, empty: 1, req_b: 0 }, 'clk_a', 'clk_b'),
    step({ rst_a: 0, rst_b: 0, req_a: 1 }, { req_b: 0 }, 'clk_a'),
    step({ push: 1, pop: 1, wdata: 5 }, { count: 1, empty: 0, rdata: 5, req_b: 0 }, 'clk_b'),
    step({ pop: 0, wdata: 9 }, { count: 2, rdata: 5, req_b: 1 }, 'clk_b'),
    step({ pop: 1, push: 0 }, { count: 1, rdata: 9 }, 'clk_b'),
    step({}, { count: 0, empty: 1 }, 'clk_b'),
  ],

  // Reset both sides for two edges, write two words, wait for pointer sync
  // and prefetch, stall the first word, then consume both on the read clock.
  AsyncStreamBridge: [
    step({ rst_a: 1, rst_b: 1, up_valid: 0, up_payload: 0, down_ready: 0 },
      { up_ready: 0, down_valid: 0 }, 'clk_a', 'clk_b'),
    step({}, { up_ready: 0, down_valid: 0 }, 'clk_a', 'clk_b'),
    step({ rst_a: 0, rst_b: 0 }, { up_ready: 1, down_valid: 0 }),
    step({ up_valid: 1, up_payload: 0x51 }, { up_ready: 1, down_valid: 0 }, 'clk_a'),
    step({ up_payload: 0xe2 }, { down_valid: 0 }, 'clk_a'),
    step({ up_valid: 0 }, { down_valid: 0 }, 'clk_b'),
    step({}, { down_valid: 0 }, 'clk_b'),
    step({}, { down_valid: 1, down_payload: 0x51 }, 'clk_b'),
    step({}, { down_valid: 1, down_payload: 0x51 }, 'clk_b'),
    step({ down_ready: 1 }, { down_valid: 1, down_payload: 0xe2 }, 'clk_b'),
    step({}, { down_valid: 0 }, 'clk_b'),
  ],
};
