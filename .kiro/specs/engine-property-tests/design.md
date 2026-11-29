# Design Document

## Overview

Two new files under `test/` and one dependency:

```
test/helpers/legacy-gen.js        generators (fast-check arbitraries) + the observer
test/engine-properties.test.js    the properties, one `test()` per requirement
package.json                      devDependency "fast-check": "4.11.0" (exact)
```

`node --test "test/**/*.test.js"` already globs `test/**`, and `test/helpers/` holds no `*.test.js`, so the helper is not run as a test.

`src/` is untouched. The properties call the public functions `exorcise`, `transmute`, `processFile` and `processBytes`, the same entry points the existing tests use.

## Generators (`legacy-gen.js`)

A program has this fixed frame, so the observer always has a function `f` to call and the result is always a string:

```js
function f(a, b) {
  var out = [];
  var fns = [];
  /* generated statements */
  for (var q = 0; q < fns.length; q++) out.push(fns[q]());
  return out.join('|');
}
```

`out` and `fns` are function-level `var`s that the engine can convert. The generated statements use the name pool `x y z w`, so a name can be declared, read before it is declared, assigned, redeclared or shadowed.

| Statement | Purpose |
|---|---|
| `var N = EXPR;` and `var N;` | the core rewrite and the uninitialized-in-loop hazard |
| `N = EXPR;` | reassignment and use-before-declaration |
| `out.push(EXPR);` | makes any value difference visible |
| `if (EXPR) { S } else { S }` | block scope and `non-block-position` |
| `for (var i = 0; i < 3; i++) { S }` and `for (var k in {p:1,q:2}) { S }` | loops, `for-loop-init`, `loop-closure-capture` |
| `switch (a) { case 1: S break; case 2: S }` | `switch-case` |
| `fns.push(function () { return N; });` | closure capture |
| `function g() { return N; }` plus `out.push(g());` | `hoisted-function-capture` |
| `el.innerHTML = <plain \| markup \| entity \| N>;` | the Exorcism rule |

Compound statements are generated to depth 2. Loops are `i < 3` with a literal bound, `for-in` runs over a two-key literal, and nothing calls `f` recursively, so every program terminates. The observer also runs each program with a `vm` timeout of 1000 ms.

`EXPR` is one of: a literal (`0`, `1`, `'1'`, `''`, `'a'`, `true`, `null`, `undefined`), `a`, `b`, a pool name, `typeof N`, `!N`, `N + 1`, `(N - 0)`, `el.innerHTML`, `el.textContent`, or a comparison `E1 op E2` with `op` in `== != === !==` over the same operand kinds.

## Observer

```js
observe(src, inputs) -> [{ ok: 'string:...' | threw: 'TypeError', html, text }, ...]
```

For each input tuple the observer builds a fresh `vm` context with a fresh fake element `el`, runs the source, calls `f`, and records the string form of the result (`typeof` plus `String`), so objects from different contexts never compare by prototype. An exception is recorded by the name of its constructor, as in `test/zero-breaking-logic.test.js`.

The fake element models only what the rewrite touches:

- Setting `innerHTML = s` stores `html = s` and `text = decode(strip tags(s))`.
- Setting `textContent = s` stores `text = s` and `html = escape(s)`.
- Reading either property returns the stored value.

For text without `<` and `&` both setters give the same pair, so a correct rewrite is invisible to the observer. For markup or entities the pair differs, so an unsafe rewrite is caught.

Fixed inputs: `[0,'0']`, `[1,1]`, `['',null]`, `[undefined,'a']`, `[true,0]`.

## Properties (`engine-properties.test.js`)

| Test | Requirement | Property |
|---|---|---|
| behavior preserved | 1 | `observe(src) deepEqual observe(resurrect(src))`, and the output parses |
| idempotent | 2 | `resurrect(resurrect(s)) === resurrect(s)` |
| report consistent | 3 | counts, `output`/`linesChanged`/`transforms_applied` agree, remaining sites have skipped entries with valid lines |
| unknown equality untouched | 4 | `processFile` leaves `a == b`, `f() != b`, `a.b == c` unchanged |
| innerHTML markup vs plain | 5 | string values from `fc.string` and `fc.fullUnicodeString`, written with `JSON.stringify` |
| never throws | 6 | `fc.string`, `fc.uint8Array` against `processFile` and `processBytes` |
| line endings | 7 | CRLF in, no bare LF out; LF in, no CR out |

`fc.assert` receives `{ numRuns, seed }` where `numRuns` is fixed per property by `cfg(...)` in the test file and `FC_RUNS` / `FC_SEED` override them. A sensitivity test also applies three naive regex rewrites (`var` to `let`, `==` to `===`, `innerHTML` to `textContent`) and requires the behavior property to fail for each, so a green run cannot come from a generator that never reaches the code. On failure fast-check prints the seed and the shrunk counterexample, and the equality assertion prints both programs.

## Dependency

`fast-check` 4.11.0, exact version in `devDependencies`, as the repository pins `esbuild`. It runs only in `test/`. `.kiro/steering/tech.md` gets one row.

## Findings

Recorded as the properties ran. A finding is either **fixed** (with a regression case in `test/zero-breaking-logic.test.js`) or **conservative** (the engine skipped or produced something safe but unexpected).

**No behavior defect was found in `src/`.** Deep run: 500 programs per property (`FC_RUNS=500`), all pass. The first run, with the generators as first written, passed 4 of 7 properties and failed 3 for the reason in finding 1.

1. **Conservative: duplicate function declarations in one block.** Shrunk example:
   ```js
   function f() { if (1) { function g() { return 1; } function g() { return 2; } return g(); } }
   ```
   Node accepts it (sloppy mode, Annex B) and the engine's parser rejects it with `Identifier 'g' has already been declared`. The file is reported as a `parse` skip and never rewritten, so no behavior changes. It is locked in by the test `known gap: duplicate function declarations in a block...`. The generator numbers inner functions (`g0`, `g1`, ...) so the properties exercise the transforms and not this parser limit.

2. **Generator flaw, fixed (mine, not the engine's).** The sensitivity test (`PBT sensitivity`, which applies naive regex rewrites and requires the properties to fail) showed the first generator did not catch a naive `==` to `===` rewrite. Cause: 185 of 300 programs threw `ReferenceError` on every input, because they read `x y z w` without declaring them, so they never reached the code under test. Fixes: the observer defines `x y z w` as globals (a `var` in `f` still shadows them), and a statement kind compares the parameters with literals of other types. Detection of the naive rewrites in 300 programs went from 7 to 44 (`==`) and 59 (`!=`).

3. **Cost.** The property file uses about 30 s of CPU on a developer machine. Runs per property are fixed in `cfg(...)` in the test file and are lower than a deep run; use `FC_RUNS` to search harder.
