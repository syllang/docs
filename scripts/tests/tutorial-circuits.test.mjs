import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { read, sylc, sylcResult, workspace } from './tutorial-test-eda.mjs';
import { checkPair, readExamples } from './tutorial-test-reader.mjs';
import { tutorialCommit } from './tutorial-test-source.mjs';

// Each fenced example is a fresh file. The expected codes and source selections
// live outside the article so an unrelated error cannot make a negative case pass.
const ok = [];
const at = (code, selection) => ({ code, selection });
const normalized = (value) => value.replace(/\s+/g, ' ').trim();

function circuitGuide(route, cases) {
  test(route, async (t) => {
    const pages = ['', '.zh'].map((locale) => {
      const file = 'docs/' + route + locale + '.mdx';
      const page = readExamples(file, read(file));
      assert.ok(page.inline.has(tutorialCommit().slice(0, 7)), file + ' has a stale revision');
      return page;
    });
    checkPair(...pages, cases.map(() => 'syl'));

    // checkPair requires byte-identical Syl in both languages. Never interpret
    // command lines, filenames or expected verdicts supplied by the document.
    for (const [index, block] of pages[0].blocks.entries()) {
      await t.test(block.where, (sub) => {
        const cwd = workspace(sub);
        const source = Buffer.from(block.source + '\n');
        writeFileSync(join(cwd, 'example.syl'), source);
        const expected = cases[index];
        const { diagnostics } = sylcResult(cwd, ['check', 'example.syl'], expected.map((e) => e.code));
        if (!expected.length) {
          assert.ok(sylc(cwd, ['emit', 'example.syl']).trim(), 'Expected SystemVerilog output');
          return;
        }
        for (const [i, issue] of diagnostics.entries()) {
          const { byte_start: start, byte_end: end } = issue.location;
          assert.ok(Number.isInteger(start) && Number.isInteger(end));
          assert.ok(0 <= start && start < end && end <= source.length);
          assert.equal(normalized(source.subarray(start, end).toString()), expected[i].selection, issue.code);
        }
      });
    }
  });
}

circuitGuide('explanation/missing-drivers', [
  [at('E_MIDDLE_UNDRIVEN_OUT', 'flags: UInt<2>')],
  [at('E_MIDDLE_SELECT_REQUIRES_DEFAULT', 'select priority { visible => failed, }')],
  ok,
  [
    at('E_MIDDLE_UNDRIVEN_READ', 'flags[1] := alarm'),
    at('E_MIDDLE_UNDRIVEN_SIGNAL', 'signal alarm: Bit'),
  ],
  ok,
]);

circuitGuide('explanation/driver-overlap', [
  [at('E_MIDDLE_DUPLICATE_HARDWARE_DRIVER', 'y := backup')],
  ok,
  [at('E_MIDDLE_DUPLICATE_HARDWARE_DRIVER', 'word[0] := low')],
  ok,
  ok,
]);

circuitGuide('explanation/aggregate-completeness', [
  [at('E_MIDDLE_MISSING_AGGREGATE_FIELD', 'Pair { left: a }')],
  [at('E_MIDDLE_MISSING_AGGREGATE_FIELD', 'link.right')],
  [at('E_MIDDLE_INVALID_MATCH', 'side')],
  [at('E_MIDDLE_UNDRIVEN_OUT', 'y: out Bit')],
  ok,
]);

circuitGuide('explanation/capability-violations', [
  [at('E_MIDDLE_NOT_DRIVABLE', 'x')],
  [at('E_MIDDLE_NOT_READABLE', 'y')],
  ok,
  [at('E_MIDDLE_CONTINUOUS_DRIVE_TO_REG', 'sample')],
  ok,
]);

circuitGuide('explanation/bounds-and-indexing', [
  [at('E_MIDDLE_DRIVER_PLACE_OUT_OF_BOUNDS', 'y := words[4]')],
  [at('E_MIDDLE_DRIVER_PLACE_OUT_OF_BOUNDS', 'y := words[sel]')],
  [at('E_MIDDLE_DRIVER_PLACE_OUT_OF_BOUNDS', 'y := word[8]')],
  [at('E_MIDDLE_FORMAT', '8:5')],
  ok,
]);

circuitGuide('explanation/width-and-type-mismatches', [
  [at('E_MIDDLE_TYPE_MISMATCH', 'a')],
  [at('E_MIDDLE_LITERAL_OUT_OF_RANGE', '16')],
  [at('E_MIDDLE_RETURN_TYPE_MISMATCH', 'wide')],
  [at('E_MIDDLE_TYPE_MISMATCH', 'b')],
  ok,
]);

circuitGuide('explanation/cycles-and-disambiguation', [
  [
    at('E_MIDDLE_CONST_CYCLE', 'B'),
    at('E_MIDDLE_CONST_CYCLE', 'A'),
  ],
  ok,
  [at('E_MIDDLE_RECURSIVE_BUNDLE', 'link: Node')],
  ok,
  ok,
]);

circuitGuide('explanation/why-static-analyzability', [
  [at('E_MIDDLE_TYPE_MISMATCH', 'x')],
  [at('E_MIDDLE_DUPLICATE_HARDWARE_DRIVER', 'y := 0')],
  [at('E_MIDDLE_DUPLICATE_ARGUMENT', 'x')],
  [at('E_MIDDLE_INVALID_MATCH', 'op')],
  ok,
]);

circuitGuide('explanation/diagnostic-index', [
  [at('E_SYNTAX_PARSE', '}')],
  [at('E_MIDDLE_UNRESOLVED_NAME', 'data')],
  [at('E_MIDDLE_TYPE_MISMATCH', 'x')],
  [at('E_MIDDLE_UNDRIVEN_OUT', 'y: out Bit')],
  ok,
]);

circuitGuide('reference/diagnostics', [
  [at('E_MIDDLE_DUPLICATE_HARDWARE_DRIVER', 'y := b')],
  ok,
  [at('E_MIDDLE_FORMAT', ':foo')],
  ok,
  ok,
]);

circuitGuide('reference/lexical-syntax', [
  ok,
  [at('E_SYNTAX_UNEXPECTED_CHARACTER', '&')],
  [at('E_SYNTAX_INTEGER_LITERAL', '0x_0F')],
  ok,
  ok,
]);

circuitGuide('reference/grammar', [
  ok,
  ok,
  [at('E_SYNTAX_PARSE', '=')],
  ok,
  ok,
]);

circuitGuide('reference/attributes', [
  ok,
  ok,
  ok,
  [at('E_MIDDLE_CDC_VIOLATION', '@cdc_sync(raw, clean, clk) cell Sync<D: Domain>(clk: in Clock<D>, rst: in Reset<D>, raw: in Bit) -> clean: Bit { reg meta: Bit reset(rst, 0) next meta := raw clean := meta }')],
  ok,
]);

circuitGuide('reference/compile-time-constructs', [
  ok,
  ok,
  ok,
  [at('E_MIDDLE_COMPILE_ERROR', 'compile_error("expected 1 to 4 lanes")')],
  [at('E_MIDDLE_CONST_CYCLE', 'A + 1')],
]);

circuitGuide('reference/builtins', [
  ok,
  ok,
  ok,
  [at('E_MIDDLE_DUPLICATE_MEM_WRITE_PORT', 'mem_write(words, clk, b, addr, 22)')],
  ok,
]);

circuitGuide('reference/composite-types', [
  ok,
  ok,
  ok,
  [at('E_MIDDLE_INVALID_MATCH', 'phase')],
  [at('E_MIDDLE_DRIVER_PLACE_OUT_OF_BOUNDS', 'data := x[4]')],
]);

circuitGuide('reference/hardware-semantics', [
  [at('E_MIDDLE_NOT_READABLE', 'code')],
  [at('E_MIDDLE_DUPLICATE_HARDWARE_DRIVER', 'code[1] := a')],
  ok,
  ok,
  ok,
]);

circuitGuide('reference/sequential-logic', [
  ok,
  [at('E_MIDDLE_RESET_CONFIG_CONFLICT', 'reset(rst_n, 0, sync)')],
  ok,
  ok,
  ok,
]);

circuitGuide('reference/structural-constructs', [
  ok,
  [at('E_MIDDLE_UNKNOWN_AGGREGATE_FIELD', 'first.sum')],
  ok,
  ok,
  [at('E_MIDDLE_UNKNOWN_PARAMETER', 'x')],
]);

circuitGuide('reference/interfaces-and-views', [
  ok,
  ok,
  [at('E_MIDDLE_MISSING_AGGREGATE_FIELD', 'bus.code')],
  ok,
  ok,
]);

circuitGuide('how-to/structural-design', [
  ok,
  ok,
  [at('E_MIDDLE_UNDRIVEN_READ', 'place ReadPort(d: d)')],
  ok,
  ok,
]);

circuitGuide('how-to/interfaces', [
  ok,
  [at('E_MIDDLE_NOT_DRIVABLE', 'aw.valid')],
  ok,
  ok,
  ok,
]);

circuitGuide('how-to/parameterization', [
  ok,
  ok,
  [at('E_MIDDLE_TYPE_MISMATCH', '_')],
  [at('E_MIDDLE_COMPILE_ERROR', 'compile_error("bank count must be a power of two")')],
  ok,
]);

circuitGuide('how-to/elaboration-vs-hardware', [
  ok,
  [at('E_MIDDLE_REQUIRES_NAT', 'limit')],
  [at('E_MIDDLE_ELAB_IF_REQUIRES_BOOL', 'enable')],
  ok,
  ok,
]);

circuitGuide('how-to/cdc-and-async-reset', [
  ok,
  [at('E_MIDDLE_RESET_CONFIG_CONFLICT', 'reset(rst_n, 0, async, active_high)')],
  ok,
  ok,
  ok,
]);

circuitGuide('explanation/cdc-and-reset-domains', [
  [at('E_MIDDLE_CDC_VIOLATION', 'next capture := gated')],
  [at('E_MIDDLE_CDC_VIOLATION', '@cdc_sync(din, dout, clk_dst) cell TooShort<D: Domain>( clk_dst: in Clock<D>, rst_dst: in Reset<D>, din: in Bit, ) -> dout: Bit { reg first: Bit reset(rst_dst, 0) next first := din dout := first }')],
  ok,
  [at('E_MIDDLE_INPLACE_ON_CDC_SYNC', 'inplace TwoStageBitSync<D>( dst_clk: clk, dst_rst: rst, async_in: x, )')],
  [at('E_MIDDLE_RESET_DOMAIN_MISMATCH', 'reg q: Bit reset(rst_a, 0)')],
]);

circuitGuide('how-to/from-verilog', [
  ok,
  [at('E_MIDDLE_TYPE_MISMATCH', 'a + b')],
  ok,
  ok,
  ok,
]);

circuitGuide('how-to/from-vhdl', [
  ok,
  [at('E_MIDDLE_TYPE_MISMATCH', 'raw')],
  ok,
  ok,
  ok,
]);

circuitGuide('how-to/from-chisel', [
  [at('E_MIDDLE_DUPLICATE_NEXT_DRIVER', 'next value := select priority { clear => 0, default => value, }')],
  ok,
  ok,
  ok,
]);

circuitGuide('how-to/from-spinalhdl', [
  ok,
  [at('E_MIDDLE_CDC_VIOLATION', 'next seen := sent')],
  ok,
  ok,
  ok,
]);

circuitGuide('explanation/pipeline', [
  ok,
  [at('E_MIDDLE_DUPLICATE_HARDWARE_DRIVER', 'y := not x')],
  ok,
  ok,
]);

circuitGuide('explanation/syntax-ast', [
  ok,
  [at('E_SYNTAX_PARSE', ';')],
  ok,
  ok,
]);

circuitGuide('explanation/hir-and-tir', [
  ok,
  [at('E_MIDDLE_RETURN_TYPE_MISMATCH', 'x')],
  ok,
  [at('E_MIDDLE_NOT_DRIVABLE', 'x')],
  ok,
]);

circuitGuide('explanation/const-mir-and-map-ir', [
  ok,
  [at('E_MIDDLE_HW_GENERATOR_CALL_IN_MAP', 'Increment')],
  ok,
  [at('E_MIDDLE_CONST_STEP_LIMIT', 'i + 1')],
]);

circuitGuide('explanation/elab-and-eir', [
  ok,
  [at('E_MIDDLE_DUPLICATE_HARDWARE_DRIVER', 'y := b')],
  ok,
  [at('E_MIDDLE_DUPLICATE_MEM_WRITE_PORT', 'mem_write(words, clk, clear, addr, 0)')],
  ok,
]);

circuitGuide('explanation/hw-and-sv-ir', [
  ok,
  ok,
  ok,
  ok,
]);

circuitGuide('explanation/salsa-incremental-architecture', [
  ok,
  [at('E_MIDDLE_DUPLICATE_HARDWARE_DRIVER', 'hit := x eq 1')],
  ok,
]);

circuitGuide('explanation/testing-and-contributing', [
  [at('E_MIDDLE_UNDRIVEN_OUT', 'word: UInt<2>')],
  ok,
]);

circuitGuide('how-to/native-simulation', [
  ok,
  ok,
  ok,
]);

circuitGuide('explanation/simulation-and-gpu', [
  ok,
  ok,
  ok,
]);

circuitGuide('explanation/users', [
  ok,
  [at('E_MIDDLE_NOT_DRIVABLE', 'button')],
  [at('E_MIDDLE_TYPE_MISMATCH', 'x')],
  [at('E_MIDDLE_UNDRIVEN_OUT', 'y: out UInt<8>')],
  ok,
]);

circuitGuide('reference/release-policy', [
]);

circuitGuide('reference/versioning-and-compatibility', [
  [at('E_MIDDLE_DUPLICATE_HARDWARE_DRIVER', 'y := x')],
  ok,
]);

circuitGuide('reference/faq', [
  ok,
  ok,
  ok,
]);

circuitGuide('reference/support', [
  [at('E_MIDDLE_TYPE_MISMATCH', 'data')],
  ok,
]);
