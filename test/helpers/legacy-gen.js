// Generators and observer for the property-based tests
// (.kiro/specs/engine-property-tests/design.md).
//
// `program` generates small legacy-style programs that define `function f(a, b)`.
// Every loop is bounded, so every program terminates. `observe` runs a program in
// a fresh node:vm context and returns what an outside observer can see.
import fc from 'fast-check';
import vm from 'node:vm';

const NAMES = ['x', 'y', 'z', 'w'];
const name = fc.constantFrom(...NAMES);

const literal = fc.constantFrom('0', '1', "'1'", "''", "'a'", 'true', 'null', 'undefined');

// `G` is a top-level `var` (global-scope hazard); `el` is the fake element.
const operand = fc.oneof(
  literal,
  fc.constantFrom('a', 'b', 'G', 'el.innerHTML', 'el.textContent'),
  name,
  name.map((n) => `typeof ${n}`),
  name.map((n) => `!${n}`),
  name.map((n) => `${n} + 1`),
  name.map((n) => `(${n} - 0)`),
);

const comparison = fc
  .tuple(operand, fc.constantFrom('==', '!=', '===', '!=='), operand)
  .map(([l, op, r]) => `${l} ${op} ${r}`);

const expr = fc.oneof({ weight: 3, arbitrary: operand }, { weight: 2, arbitrary: comparison });

const htmlValue = fc.constantFrom(
  "'hello'",
  "'<b>hi</b>'",
  "'a &amp; b'",
  "'5'",
  '1',
  'true',
  'x',
  'a',
);

// Comparisons of the parameters (inputs include 0 and '0', '' and null, ...) with
// literals of another type: the cases where loose and strict equality differ.
const mixedOperand = fc.constantFrom('a', 'b', '0', "'0'", '1', "''", 'null', 'undefined', 'true', 'G');
const mixedComparison = fc
  .tuple(mixedOperand, fc.constantFrom('==', '!='), mixedOperand)
  .map(([l, op, r]) => `${l} ${op} ${r}`);

function leaf() {
  return fc.oneof(
    { weight: 2, arbitrary: mixedComparison.map((c) => `out.push(${c});`) },
    { weight: 1, arbitrary: mixedComparison.map((c) => `if (${c}) { out.push('t'); }`) },
    fc.tuple(name, expr).map(([n, e]) => `var ${n} = ${e};`),
    name.map((n) => `var ${n};`),
    fc.tuple(name, expr).map(([n, e]) => `${n} = ${e};`),
    expr.map((e) => `out.push(${e});`),
    name.map((n) => `fns.push(function () { return ${n}; });`),
    // `G$` is numbered per occurrence in frame(): the engine's parser rejects two
    // function declarations with one name in a block (see design.md, Findings).
    name.map((n) => `function G$() { return ${n}; }\nout.push(G$());`),
    htmlValue.map((v) => `el.innerHTML = ${v};`),
  );
}

function stmts(depth) {
  return fc.array(stmt(depth), { minLength: 1, maxLength: 3 }).map((l) => l.join('\n'));
}

function stmt(depth) {
  if (depth === 0) return leaf();
  const idx = depth === 2 ? 'i' : 'j';
  return fc.oneof(
    { weight: 4, arbitrary: leaf() },
    fc
      .tuple(expr, stmts(depth - 1))
      .map(([c, t]) => `if (${c}) {\n${t}\n}`),
    fc
      .tuple(expr, stmts(depth - 1), stmts(depth - 1))
      .map(([c, t, e]) => `if (${c}) {\n${t}\n} else {\n${e}\n}`),
    stmts(depth - 1).map((b) => `for (var ${idx} = 0; ${idx} < 3; ${idx}++) {\n${b}\n}`),
    stmts(depth - 1).map((b) => `for (var k${idx} in { p: 1, q: 2 }) {\n${b}\n}`),
    fc
      .tuple(stmts(depth - 1), stmts(depth - 1), fc.boolean())
      .map(
        ([s1, s2, brk]) =>
          `switch (a) {\ncase 1:\n${s1}\n${brk ? 'break;\n' : ''}case 2:\n${s2}\n}`,
      ),
  );
}

/** Wrap statements in the fixed frame the observer expects. */
export function frame(rawBody) {
  let counter = 0;
  const body = rawBody.replace(
    /function G\$\(\) \{ return (\w+); \}\nout\.push\(G\$\(\)\);/g,
    (_, n) => {
      const id = `g${counter++}`;
      return `function ${id}() { return ${n}; }\nout.push(${id}());`;
    },
  );
  return [
    'var G = 1;',
    'function f(a, b) {',
    '  var out = [];',
    '  var fns = [];',
    body,
    '  for (var q = 0; q < fns.length; q++) out.push(fns[q]());',
    "  return out.join('|');",
    '}',
    '',
  ].join('\n');
}

export const program = stmts(2).map(frame);

/** Inputs every generated program is run with. */
export const INPUTS = [
  [0, '0'],
  [1, 1],
  ['', null],
  [undefined, 'a'],
  [true, 0],
];

// A fake DOM element that models only what the rewrite touches: `innerHTML`
// stores markup, `textContent` stores text. For text without `<` and `&` both
// setters yield the same pair; for markup or entities they differ, so an unsafe
// rewrite is visible to the observer.
function makeEl() {
  const el = { html: '', text: '' };
  Object.defineProperty(el, 'innerHTML', {
    get() {
      return this.html;
    },
    set(v) {
      const s = String(v);
      this.html = s;
      this.text = s
        .replace(/<[^>]*>/g, '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
    },
  });
  Object.defineProperty(el, 'textContent', {
    get() {
      return this.text;
    },
    set(v) {
      const s = String(v);
      this.text = s;
      this.html = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    },
  });
  return el;
}

/**
 * Run `src` once per input tuple, each time in a fresh context with a fresh `el`.
 * Results are strings and exception class names, so values from different
 * contexts never compare by prototype.
 */
export function observe(src, inputs = INPUTS) {
  return inputs.map((args) => {
    const el = makeEl();
    // x y z w exist as globals so that reading a name the program never declares
    // gives a value instead of a ReferenceError that ends most programs before
    // they reach the code under test. A `var` of the same name in `f` still
    // shadows the global, so hoisting and TDZ hazards stay observable.
    const ctx = vm.createContext({ el, x: 0, y: '1', z: null, w: true });
    let result;
    try {
      vm.runInContext(src, ctx, { timeout: 1000 });
      const r = ctx.f(...args);
      result = { ok: `${typeof r}:${String(r)}` };
    } catch (e) {
      result = { threw: e && e.constructor ? e.constructor.name : String(e) };
    }
    return { ...result, html: el.html, text: el.text };
  });
}
