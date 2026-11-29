# Requirements Document

## Introduction

GhostRepo's central claim is "provably safe or untouched". Today that claim rests on example-based tests: `test/zero-breaking-logic.test.js` holds a hand-picked list of hazards, and `test/transforms.test.js` and `test/engine.test.js` hold hand-picked cases. A hand-picked list only covers the hazards its author thought of.

This feature adds **property-based tests (PBT)** with `fast-check`. A generator writes many small legacy-style programs, and the tests assert properties that must hold for every one of them. The most important property is the one behind the product promise: the original and the resurrected program give the same observable result in a `node:vm` sandbox.

Only `test/` and the development dependencies change. `src/` and `web/` do not change unless a property finds a real defect (see Requirement 8).

**Out of scope:** new transforms; changing the generator into a general JavaScript fuzzer; running PBT in a browser; PBT of `web/src/` modules.

## Glossary

- **Generated program**: a string that defines `function f(a, b)` and is built by the generators in `test/helpers/legacy-gen.js`. It uses `var`, loose and strict equality, `innerHTML`, loops, closures, `switch` and nested functions. Every loop is bounded, so every generated program terminates.
- **Observable result**: what a program does when run in a `node:vm` context, namely the returned value converted to a string, the name of the exception class if one is thrown, and the final `html` and `text` of a fake DOM element named `el`.
- **Fake element**: a host object with `innerHTML` and `textContent` accessors. It follows the DOM rule that `textContent` stores text and `innerHTML` stores markup, so a rewrite of markup into `textContent` changes the observable result.
- **Resurrect**: `transmute(exorcise(source).code).code`, the same composition used by `test/zero-breaking-logic.test.js`.

## Requirements

### Requirement 1: Behavior is preserved for every generated program

**User Story:** As a maintainer, I want evidence that no combination of legacy patterns changes behavior, so that "Zero Breaking Logic" is a measured property and not a list of cases I remembered.

#### Acceptance Criteria

1. FOR ALL generated programs and a fixed set of inputs, THE observable result of the original program SHALL equal the observable result of the resurrected program, exceptions included.
2. FOR ALL generated programs, THE resurrected source SHALL parse.
3. WHEN a property fails, THE test output SHALL include the fast-check seed, the shrunk program and the resurrected program.
4. THE generators SHALL cover `var` at function level, in blocks, in `if`/`else`, in `for` and `for-in` loops and in `switch` cases; reads before and after the declaration; assignments; closures created in loops; inner function declarations; `==`, `!=`, `===`, `!==` over literals, `typeof`, `!`, parameters and `null`; and `innerHTML` assignments of plain text, markup, entities and variables.

### Requirement 2: Resurrecting twice changes nothing more

**User Story:** As a user, I want a second run on already-resurrected code to be a no-op, so that the tool never churns a repository.

#### Acceptance Criteria

1. FOR ALL generated programs, `resurrect(resurrect(s))` SHALL equal `resurrect(s)`.

### Requirement 3: Reported numbers are consistent

**User Story:** As a judge, I want the report to be internally consistent, so that "every number is measured" holds on arbitrary input.

#### Acceptance Criteria

1. FOR ALL generated programs, `processFile` SHALL report `after[c] <= before[c]` for every category `c`.
2. WHEN `output` is `null`, THE entry SHALL list no applied transform and `linesChanged` SHALL be `0`.
3. WHEN `output` is not `null`, THE output SHALL differ from the original, `linesChanged` SHALL be greater than `0`, and at least one transform SHALL be listed as applied.
4. FOR ALL generated programs, every remaining `var` and every remaining loose equality in the output SHALL have a `skipped` entry for its category, and each `skipped` entry SHALL carry a positive integer `line` that is not past the last line of the source.

### Requirement 4: Unproven equality is never rewritten

**User Story:** As a maintainer, I want `==` between operands of unknown type to stay untouched, so that coercion idioms keep working.

#### Acceptance Criteria

1. FOR ALL comparisons whose operands are parameters, calls or member expressions, THE engine SHALL leave the source unchanged and SHALL record one `skipped` entry per comparison.

### Requirement 5: `innerHTML` is rewritten only for plain text

**User Story:** As a maintainer, I want the plain-text rule to hold for every string, so that markup and entities are never turned into text.

#### Acceptance Criteria

1. FOR ALL string values that contain `<` or `&`, including values written with escapes such as `\u003c`, THE engine SHALL leave `el.innerHTML = <literal>` unchanged.
2. FOR ALL string values that contain neither `<` nor `&`, THE engine SHALL rewrite the assignment to `textContent` and SHALL change nothing else.

### Requirement 6: The engine never throws and never corrupts

**User Story:** As a user who pastes any public repository, I want a file the engine cannot handle to be reported and not to crash the run.

#### Acceptance Criteria

1. FOR ALL strings, `processFile` SHALL return without throwing.
2. WHEN `parseFailed` is `true`, THE `output` SHALL be `null` and the first `skipped` entry SHALL have `transform: "parse"`.
3. FOR ALL byte arrays, `processBytes` SHALL return without throwing, and WHEN the bytes are not valid UTF-8, THE `output` SHALL be `null`.

### Requirement 7: Line endings are preserved

**User Story:** As a user, I want the patch to contain only real changes, so that a CRLF file does not turn into an all-lines diff.

#### Acceptance Criteria

1. FOR ALL generated programs written with CRLF line endings, THE output SHALL contain no bare `\n`.
2. FOR ALL generated programs written with LF line endings, THE output SHALL contain no `\r`.

### Requirement 8: Findings are handled honestly

**User Story:** As the author, I want a property that fails because of a real defect to be fixed or recorded, not hidden.

#### Acceptance Criteria

1. WHEN a property finds a real defect in `src/`, THE defect SHALL be fixed with a regression case in `test/zero-breaking-logic.test.js`, or, when the defect is a conservative gap and not a behavior change, THE gap SHALL be recorded in the Findings section of `design.md` with its shrunk example.
2. THE suite SHALL NOT weaken a property, narrow a generator or raise a tolerance only to make a failure disappear.

### Requirement 9: The suite fits the project rules

**User Story:** As a maintainer, I want PBT to run with the rest of the tests without slowing the hooks.

#### Acceptance Criteria

1. `npm test` SHALL run the property tests, and the property test file SHALL use less than 60 seconds of CPU time on a developer machine. (CPU time, not wall-clock time: wall-clock time depends on the load of the machine, which made it impossible to measure fairly.)
2. THE number of runs per property SHALL be fixed in code and SHALL be overridable with the environment variable `FC_RUNS`; a seed SHALL be overridable with `FC_SEED`.
3. `fast-check` SHALL be a `devDependency` pinned to an exact version, and `.kiro/steering/tech.md` SHALL list it.
4. NOTHING under `src/` or `web/` SHALL import `fast-check`.
