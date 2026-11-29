# Implementation Plan

## Overview

Build the feature in `design.md` in small steps. Only `test/`, `package.json`, `package-lock.json` and `.kiro/steering/tech.md` change. `src/` changes only if a property finds a real defect (Requirement 8).

## Tasks

- [x] 1. Add `fast-check` 4.11.0 as an exact `devDependency` (Requirement 9.3)
  - Lockfile updated with `npm install --save-dev --save-exact`.

- [x] 2. Write `test/helpers/legacy-gen.js`: program generators and the observer with the fake element (Requirements 1.4, 1.1)

- [x] 3. Write `test/engine-properties.test.js` (Requirements 1 to 7)
  - [x] 3.1 Behavior preserved and output parses
  - [x] 3.2 Idempotence
  - [x] 3.3 Report consistency
  - [x] 3.4 Unknown-type equality untouched
  - [x] 3.5 `innerHTML` markup versus plain text
  - [x] 3.6 Never throws, `processFile` and `processBytes`
  - [x] 3.7 Line endings
  - [x] 3.8 Sensitivity: naive regex rewrites must be caught by the same generator

- [x] 4. Triage every failure (Requirement 8)
  - Fix real defects with a regression case in `test/zero-breaking-logic.test.js`, or record conservative gaps in `design.md` Findings.

- [x] 5. Document and verify (Requirement 9)
  - [x] 5.1 Add `fast-check` to `.kiro/steering/tech.md`
  - [x] 5.2 Update the test count in `README.md`
  - [x] 5.3 `npm test` passes (170 tests, 0 failures); the property file uses about 30 s of CPU. Wall-clock time depends on machine load.
