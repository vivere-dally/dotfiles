# Testing philosophy

This is the standard of each test in Bell Labs. The Ken of a lane writes its tests to it, the reviewers judge the tests by it, and Hipp improves the tests of a repo to it. It comes from the testing practice of D. Richard Hipp for SQLite (`docs/research/bell-labs-richard-hipp.md`), adapted to application teams with a CI budget.

## The goal

"If it isn't tested, it doesn't work." A test exists to find a defect before the user does, and to let the next change happen without fear. A test that cannot fail for a real defect has no value. The coverage that it adds does not change that.

## What to test, and how

- **Integration first.** Test behavior through the real entry point of the code: the HTTP handler, the command, the public function of the module. Use the real dependencies: a real database in a container, the real migrations, the real serializer. "Test what you fly and fly what you test."
- **Unit tests for logic only.** Write a unit test for code that makes a decision with many conditions: a parser, a state machine, a price or permission rule, a date calculation. Give one case for each condition that changes the result.
- **State, not interactions.** Assert on what the code returns and on the state that it leaves (rows, files, messages). Do not assert that one function called another.
- **No mocking libraries.** When a test must cut a boundary (a third-party API, the clock, a failure), use a small hand-written fake at that boundary. The repo's own test rules win over this rule.
- **Each scenario of the spec gets a test.** Name the scenario in the test, so that a reader can find the test of each requirement.

## The cases that find defects

- **Bugs first.** For a bug, write the test that shows the bug before the fix. Run it, and make sure that it fails for the reason of the bug, not for a typo, an import, or a fixture. A bug is not fixed until a test shows it.
- **Boundaries.** Test at each limit and one step past it: empty, one, many, the maximum, the maximum plus one.
- **Error paths.** For each error path, assert the specific error (type, code, or message). Then assert that the state is still consistent: no half-written row, no leaked lock.
- **Anomalies.** Where a failure of a dependency is plausible, inject it (the database refuses, the network times out, the disk is full) and assert the behavior and the state after it.

## Tests that do not waste time

- **Deterministic.** Seed each random source. Control the clock. Never depend on the order of tests or on the result of a different test. To wait for an event, wait on the event itself, not on a sleep.
- **Independent.** Each test makes its own data and leaves no state for the next test.
- **Fast.** Keep each test as small as its purpose. Share expensive setup (a database container) across the tests of one package, and isolate the data, not the container.
- **Not flaky.** Before you hand over a new test, run it 3 times, and a test of timing, order, or concurrency 10 times. A test that fails one time in many is a defect. Find its cause and fix the cause.
- **Cheap in CI.** Run the tests of the changed packages before each push, through `bell-labs permit --`. CI runs the full suite. Report the CI time that the new tests add.

## Coverage

Coverage is a test of the tests, not a goal. Read the coverage of the changed code to find a branch that no test reaches. Then decide: write a test for it, or state why it needs none. Full coverage is not a target: "it is probably not cost effective for a typical application".

## The report of each test task

- What the tests cover: each scenario and each bug, with its test name.
- What they do not cover, and why.
- The output that shows each test-first test fail before the fix and pass after it.
- The time that the new tests add to the suite.
