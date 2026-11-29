// Property-based tests for the engine (.kiro/specs/engine-property-tests).
//
// The example-based suites check cases we thought of. These generate many
// legacy-style programs and require properties that must hold for all of them,
// above all: the original and the resurrected program behave identically.
//
// FC_RUNS overrides the number of runs per property; FC_SEED replays a failure
// (fast-check prints the seed and the shrunk counterexample when a property fails).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fc from 'fast-check';
import { exorcise } from '../src/exorcise.js';
import { transmute } from '../src/transmute.js';
import { processFile, processBytes } from '../src/engine.js';
import { countPatterns } from '../src/scan.js';
import { program, observe, INPUTS } from './helpers/legacy-gen.js';

const resurrect = (src) => transmute(exorcise(src).code).code;

const cfg = (runs) => ({
  numRuns: Number(process.env.FC_RUNS) || runs,
  seed: process.env.FC_SEED ? Number(process.env.FC_SEED) : undefined,
});

const countSkipped = (entry, transform) =>
  entry.skipped.filter((s) => s.transform === transform).length;

test('PBT: the resurrected program behaves like the original (Requirement 1)', () => {
  fc.assert(
    fc.property(program, (src) => {
      const out = resurrect(src);
      assert.doesNotThrow(() => new vm.Script(out), 'output must parse');
      assert.deepEqual(
        observe(out, INPUTS),
        observe(src, INPUTS),
        `behavior changed\n--- before\n${src}\n--- after\n${out}`,
      );
    }),
    cfg(100),
  );
});

test('PBT: resurrecting twice changes nothing more (Requirement 2)', () => {
  fc.assert(
    fc.property(program, (src) => {
      const once = resurrect(src);
      assert.equal(resurrect(once), once, `second pass changed the code\n--- once\n${once}`);
    }),
    cfg(40),
  );
});

test('PBT: the report is consistent with the code (Requirement 3)', () => {
  fc.assert(
    fc.property(program, (src) => {
      const r = processFile('x.js', src);
      const { entry, output, linesChanged } = r;
      assert.equal(r.parseFailed, false);

      for (const key of Object.keys(entry.before)) {
        assert.ok(entry.after[key] <= entry.before[key], `${key} grew`);
      }
      if (output === null) {
        assert.deepEqual(entry.transforms_applied, []);
        assert.equal(linesChanged, 0);
      } else {
        assert.notEqual(output, src);
        assert.ok(linesChanged > 0);
        assert.ok(entry.transforms_applied.length > 0);
      }

      // `after` is a real re-measure of what would be written.
      const remaining = countPatterns(output ?? src);
      assert.deepEqual(entry.after, remaining);

      // Nothing left behind is unlisted.
      assert.ok(remaining.var <= countSkipped(entry, 'var_to_const_let'), 'unlisted var');
      assert.ok(
        remaining.loose_equality <= countSkipped(entry, 'loose_equality'),
        'unlisted loose equality',
      );
      assert.ok(
        remaining.innerHTML <= countSkipped(entry, 'insecure_innerHTML'),
        'unlisted innerHTML',
      );

      const lastLine = src.split('\n').length;
      for (const s of entry.skipped) {
        assert.ok(Number.isInteger(s.line) && s.line >= 1 && s.line <= lastLine, `bad line ${s.line}`);
      }
    }),
    cfg(40),
  );
});

test('PBT: equality between unknown types is never rewritten (Requirement 4)', () => {
  const operand = fc.constantFrom('a', 'b', 'c', 'g()', 'o.p', 'a.b', 'arr[0]', 'null');
  const comparison = fc
    .tuple(operand, fc.constantFrom('==', '!='), operand)
    .map(([l, op, r]) => `g(${l} ${op} ${r});`);
  fc.assert(
    fc.property(fc.array(comparison, { minLength: 1, maxLength: 6 }), (lines) => {
      const src = `function f(a, b, c, o, arr) {\n${lines.join('\n')}\n}\n`;
      const { entry, output } = processFile('x.js', src);
      assert.equal(output, null, 'source must stay unchanged');
      assert.equal(entry.after.loose_equality, lines.length);
      assert.equal(countSkipped(entry, 'loose_equality'), lines.length);
      for (const s of entry.skipped) {
        assert.ok(['operand-types-unknown', 'nullish-idiom'].includes(s.reason), s.reason);
      }
    }),
    cfg(100),
  );
});

// A string literal written as [source fragment, cooked value] pieces, so escapes
// such as \u003c are generated too. The rule looks at the value, not the spelling.
const piece = fc.constantFrom(
  ['a', 'a'],
  [' ', ' '],
  ['<', '<'],
  ['&', '&'],
  ['\\u003c', '<'],
  ['\\x26', '&'],
  ['\\u0026', '&'],
  ['\\n', '\n'],
  ['\\\\', '\\'],
  ["\\'", "'"],
);

test('PBT: innerHTML is rewritten only for plain-text values (Requirement 5)', () => {
  const wrap = (literal) => `function f() {\n  el.innerHTML = ${literal};\n  return 1;\n}\n`;
  const check = (literal, cooked) => {
    const src = wrap(literal);
    const { entry, output } = processFile('x.js', src);
    if (/[<&]/.test(cooked)) {
      assert.equal(output, null, `markup/entity value was rewritten: ${literal}`);
      assert.equal(countSkipped(entry, 'insecure_innerHTML'), 1);
    } else {
      assert.equal(output, src.replace('innerHTML', 'textContent'), `plain value: ${literal}`);
      assert.deepEqual(observe(output, [[]]), observe(src, [[]]));
    }
  };

  fc.assert(
    fc.property(fc.array(piece, { maxLength: 8 }), (pieces) =>
      check(`"${pieces.map((p) => p[0]).join('')}"`, pieces.map((p) => p[1]).join('')),
    ),
    cfg(150),
  );
  fc.assert(
    fc.property(fc.string({ unit: 'binary', maxLength: 12 }), (s) =>
      check(JSON.stringify(s), s),
    ),
    cfg(150),
  );
});

test('PBT: processFile and processBytes never throw (Requirement 6)', () => {
  const truncated = fc
    .tuple(program, fc.nat())
    .map(([src, n]) => src.slice(0, n % (src.length + 1)));

  fc.assert(
    fc.property(
      fc.oneof(fc.string({ unit: 'binary', maxLength: 80 }), truncated),
      (source) => {
        const r = processFile('x.js', source);
        if (r.parseFailed) {
          assert.equal(r.output, null);
          assert.equal(r.entry.before, null);
          assert.equal(r.entry.skipped[0].transform, 'parse');
        } else {
          assert.notEqual(r.entry.before, null);
        }
      },
    ),
    cfg(200),
  );

  fc.assert(
    fc.property(fc.uint8Array({ maxLength: 120 }), (bytes) => {
      const r = processBytes('x.js', bytes);
      let validUtf8 = true;
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        validUtf8 = false;
      }
      if (!validUtf8) {
        assert.equal(r.output, null);
        assert.equal(r.parseFailed, true);
        assert.equal(r.original, null);
      }
    }),
    cfg(200),
  );
});

test('PBT: line endings are preserved (Requirement 7)', () => {
  fc.assert(
    fc.property(program, (src) => {
      const crlf = processFile('x.js', src.replace(/\n/g, '\r\n')).output;
      if (crlf !== null) assert.ok(!/(^|[^\r])\n/.test(crlf), 'bare LF in CRLF file');
      const lf = processFile('x.js', src).output;
      if (lf !== null) assert.ok(!lf.includes('\r'), 'CR in LF file');
    }),
    cfg(40),
  );
});

// Sensitivity check: a property that never fails proves nothing. These are the
// naive regex rewrites GhostRepo exists to avoid; the generators and the observer
// must catch every one of them, so a green run above means something.
test('PBT sensitivity: naive regex rewrites are caught by the same properties', () => {
  const naive = {
    'var -> let everywhere': (s) => s.replace(/\bvar\b/g, 'let'),
    '== -> === everywhere': (s) => s.replace(/([^=!])==([^=])/g, '$1===$2'),
    'innerHTML -> textContent everywhere': (s) => s.replace(/\.innerHTML = /g, '.textContent = '),
  };
  for (const [label, rewrite] of Object.entries(naive)) {
    const result = fc.check(
      fc.property(program, (src) => {
        const out = rewrite(src);
        new vm.Script(out);
        assert.deepEqual(observe(out, INPUTS), observe(src, INPUTS));
      }),
      { numRuns: 150 },
    );
    assert.equal(result.failed, true, `the properties did not catch: ${label}`);
  }
});

// Finding found by the properties above (design.md, Findings): Node accepts two
// function declarations with one name in a block (sloppy mode, Annex B); the
// engine's parser does not. The file is skipped and listed, never rewritten, so
// this is a conservative gap and not a behavior change. If the parser is ever
// relaxed, this test fails and should be replaced by a behavior case.
test('known gap: duplicate function declarations in a block are skipped as a parse failure', () => {
  const src =
    'function f() {\n  if (1) {\n    function g() { return 1; }\n    function g() { return 2; }\n    return g();\n  }\n}\n';
  assert.doesNotThrow(() => new vm.Script(src), 'Node accepts it');
  const r = processFile('x.js', src);
  assert.equal(r.parseFailed, true);
  assert.equal(r.output, null);
  assert.equal(r.entry.skipped[0].transform, 'parse');
});
