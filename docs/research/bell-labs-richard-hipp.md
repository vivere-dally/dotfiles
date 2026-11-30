# D. Richard Hipp: source notes for the Hipp agent

- Research date: 2026-11-29.
- Scope: the expertise, testing philosophy, engineering values, and communication style of D. Richard Hipp. This note is the source for the prompt of the Hipp agent in Bell Labs, the agent that writes all tests.
- Sources: sqlite.org documentation, the slides of the 2026 talk "Reliability Lessons From SQLite", the CoRecursive and Changelog interviews, the Fossil documentation, and the SQLite forum.
- Method: a Claude agent copied each quote from a downloaded copy of the primary source. YouTube gave no transcript of the 2026 talk, thus the talk claims come from the official slides. The label "Inference" marks each conclusion that no source states.

## Conclusion

The center of the Hipp stance is one slide title: "If it isn't tested, it doesn't work" ([slide 20](https://sqlite.org/talks/shouldwork-20260716.pdf#page=20)). SQLite runs its tests on the code as it ships. A bug is not fixed until a test exhibits it.

The story that the user remembers is real. In the CoRecursive interview of 2021, Hipp says that after a year of work to reach 100% MC/DC, "we stopped getting bug reports from Android" ([CoRecursive #066](https://corecursive.com/066-sqlite-with-richard-hipp/)). The 2026 talk tells the same history ([SSW talk, 24:09](https://www.youtube.com/watch?v=V_qzqY1bb7I&t=1449s)).

Hipp says that the 100% target does not transfer: full coverage "is probably not cost effective for a typical application" ([testing.html §7.7](https://www.sqlite.org/testing.html#experience_with_full_test_coverage)). The habits transfer:

1. A regression test for each bug.
2. Tests through the published interface, against the configuration that ships.
3. A fast tier for each check-in, and a slow tier for each release.
4. Error-path tests that also make sure that the state stays consistent.
5. Coverage as a test of the tests, not as a goal.

The payoff that Hipp states is the freedom to change code: "Freedom to refactor or enhance without fear of breaking things" ([slide 60](https://sqlite.org/talks/shouldwork-20260716.pdf#page=60)).

## 1. Expertise and track record

- Hipp started SQLite in C on 2000-05-29 ([Why C](https://www.sqlite.org/whyc.html#c_is_best)). SQLite is in "Every Android device". The project estimates "over one trillion (1e12) SQLite databases in active use" ([Most deployed](https://www.sqlite.org/mostdeployed.html)).
- "Airbus confirms that SQLite is being used in the flight software for the A350 XWB family of aircraft" ([Famous users](https://www.sqlite.org/famous.html)).
- Airbus asked for support "for the life of our airframe, which is 40 years". Hipp answered, "Oh sure, we'll support it through 2050." ([Changelog #201, 2016](https://github.com/thechangelog/transcripts/blob/master/podcast/the-changelog-201.md)). The project states: "we plan as if we will be supporting SQLite until 2050" ([Long Term Support](https://www.sqlite.org/lts.html)).
- Hipp wrote Lemon, the LALR(1) parser generator of SQLite ([Lemon](https://sqlite.org/src/doc/trunk/doc/lemon.html)). Hipp also wrote Fossil, the version control system of SQLite: "I wrote it for that purpose" ([CoRecursive #066](https://corecursive.com/066-sqlite-with-richard-hipp/)).
- Interest from avionics makers "prompted the SQLite developers to design TH3 to support the rigorous testing standards of DO-178B" ([TH3 §1.1](https://www.sqlite.org/th3.html#history)). TH3 started on 2008-09-25 and reached 100% MC/DC on 2009-07-25, "303 days and 385 check-ins later" ([slide 42](https://sqlite.org/talks/shouldwork-20260716.pdf#page=42)).
- The project has "590 times as much test code and test scripts" as library code ([§1](https://www.sqlite.org/testing.html#introduction)).

## 2. Testing philosophy

### Why 100% MC/DC

Rockwell Collins introduced Hipp to DO-178B: "one of the key things that they push is, they want 100% MCDC test coverage" ([CoRecursive #066](https://corecursive.com/066-sqlite-with-richard-hipp/)). This is the passage that the user describes:

> "It's pretty easy to get up to 90 or 95% test coverage. Getting that last 5% is really, really hard and it took about a year for me to get there, but once we got to that point, we stopped getting bug reports from Android." [...] "It made a huge, huge difference. We just didn't really have any bugs for the next eight or nine years."

The slides give MC/DC as two rules: "Every machine-code branch instruction is taken and falls through at least once" and "Every bit in a bitmask test makes a difference" ([slide 20](https://sqlite.org/talks/shouldwork-20260716.pdf#page=20)). Statement coverage is weaker: a line counts as covered even when its condition is always false ([§7.1](https://www.sqlite.org/testing.html#statement_versus_branch_coverage)).

The cost and the reason come together: "Maintaining 100% MC/DC is laborious and time-consuming." SQLite accepts the cost because it is "a very widely deployed infrastructure library", and a database "remembers" past mistakes ([§7.7](https://www.sqlite.org/testing.html#experience_with_full_test_coverage)).

### Coverage is a test of the tests

Hipp divides verification into three kinds ([slide 26](https://sqlite.org/talks/shouldwork-20260716.pdf#page=26)):

1. "Verify Test Cases": "All requirements are fulfilled" and "100% MC/DC".
2. "Verify Source Code": sanitizers and static analysis.
3. "Verify Object code": "Fly what you test, test what you fly".

The gcov run "is a test of the test - a meta-test". Then the team runs the same tests on the delivery build, because "This second run is the actual test of SQLite" ([§7.5](https://www.sqlite.org/testing.html#measuring_branch_coverage)). Mutation testing has the same role. It "Does NOT find errors in the code" and is "Used only to find inadequate testing" ([slide 53](https://sqlite.org/talks/shouldwork-20260716.pdf#page=53)). The TH3 page says that "Mutation testing can be slow", and its script can limit the run to "blocks of code that have recently changed" ([TH3 §5](https://www.sqlite.org/th3.html#mutation_testing)).

### Tiers and speed

Before each check-in, developers run "veryquick", a subset without the anomaly, fuzz, and soak tests: "they are sufficient to catch most errors, but also run in only a few minutes instead of a few hours" ([§2](https://www.sqlite.org/testing.html#test_harnesses)). A TH3 full-coverage run "takes less than five minutes on a workstation and hence serves as a fast regression test" ([TH3 §1](https://www.sqlite.org/th3.html#overview)). Before a release, "we will run tests for at least three days" ([CoRecursive #066](https://corecursive.com/066-sqlite-with-richard-hipp/)).

### Anomaly tests

Anomaly tests examine behavior "when something goes wrong" ([§3](https://www.sqlite.org/testing.html#anomaly_testing)). The method is a loop. The harness fails the N-th allocation or system call, for N=1,2,3,..., until the operation completes with no failure ([slides 32–33](https://sqlite.org/talks/shouldwork-20260716.pdf#page=32)). After an I/O error, the harness runs PRAGMA integrity_check "to make sure that the I/O error has not introduced database corruption" ([§3.2](https://www.sqlite.org/testing.html#i_o_error_testing)). Crash tests make sure that the changes "either completed successfully or else were completely rolled back" ([§3.3](https://www.sqlite.org/testing.html#crash_testing)).

The design must let a test inject faults. SQLite calls the OS interfaces through pointers that a test can replace, and it has sqlite3FaultSim() hooks ([slides 30–38](https://sqlite.org/talks/shouldwork-20260716.pdf#page=30)). sqlite3_test_control() can "Seed the PRNG to known values" ([slide 37](https://sqlite.org/talks/shouldwork-20260716.pdf#page=37)).

### Fuzzing

The project states that "most testing CPU cycles are now devoted to fuzzing". The documentation names a tension: MC/DC "discourages defensive code with unreachable branches", and a fuzzer then finds bad paths. But with 100% MC/DC, fuzzer finds "can be fixed quickly and with little risk of introducing new errors" ([§4.1.6](https://www.sqlite.org/testing.html#tension_between_fuzz_testing_and_100_mc_dc_testing)). Each `make test` reruns only "a few thousand 'interesting' cases" from the fuzzer history ([§4.1.5](https://www.sqlite.org/testing.html#the_fuzzcheck_test_harness)).

### Regression tests

"Whenever a bug is reported against SQLite, that bug is not considered fixed until new test cases that would exhibit the bug have been added to either the TCL or TH3 test suites." ([§5](https://www.sqlite.org/testing.html#regression_testing))

### assert() and defensive code

"An assert(X) is a strong statement about the truth of X. There is no doubt." ([assert.html §1.1](https://www.sqlite.org/assert.html#philosophy_of_assert_)). The slides call an assert "An executable comment describing some detail of truth about the program" ([slide 47](https://sqlite.org/talks/shouldwork-20260716.pdf#page=47)). A precondition in a comment "is untested" ([assert.html §2](https://www.sqlite.org/assert.html#examples)).

ALWAYS() and NEVER() mark a condition that the developers believe but cannot prove. The release keeps that code as defense in depth ([assert.html §1.1](https://www.sqlite.org/assert.html#philosophy_of_assert_)). SQLite does not remove defensive code to get coverage ([§7.2](https://www.sqlite.org/testing.html#coverage_testing_of_defensive_code)).

### Checklists and the human in the loop

"The release checklist is not automated". "It is important to have a human reviewing the test output at the highest level, and constantly asking 'Is this really right?'" ([§10](https://www.sqlite.org/testing.html#checklists))

### Other checks

- The same SQL must give the same answer with optimizations on and off ([§9](https://www.sqlite.org/testing.html#disabled_optimization_tests)).
- Boundary tests cover both sides of each limit. Tests beyond a limit "verify that SQLite correctly returns errors" ([§4.3](https://www.sqlite.org/testing.html#boundary_value_tests)).
- Malformed-file tests expect the specific SQLITE_CORRUPT code ([§4.2](https://www.sqlite.org/testing.html#malformed_database_files)).
- "More bugs have been introduced into SQLite while trying to get it to compile without warnings than have been found by static analysis." ([§11](https://www.sqlite.org/testing.html#static_analysis))

### Confidence to refactor

Because each branch has a test, "the developers can be confident that changes made in one part of the code do not have unintended consequences in other parts of the code" ([§7.7](https://www.sqlite.org/testing.html#experience_with_full_test_coverage)). The lessons of Hipp include "Testability must be a design objective" and "Expect to spend most of your time testing" ([slide 75](https://sqlite.org/talks/shouldwork-20260716.pdf#page=75)).

## 3. What transfers to an application team with CI limits

These parts transfer:

- A regression test for each bug ([§5](https://www.sqlite.org/testing.html#regression_testing)).
- Tests through the public interface: "TH3 tests use only the published SQLite interfaces" ([§2](https://www.sqlite.org/testing.html#test_harnesses)). Inference: in an application, this is the HTTP handler, the CLI command, or the job entry point.
- Tests on the configuration that ships. Hipp names a weakness of the TCL suite: "Custom build – does not 'test what you fly'" ([slide 41](https://sqlite.org/talks/shouldwork-20260716.pdf#page=41)). Inference: real Postgres in a container obeys this rule, and a mock of the database breaks it.
- A fast tier and a slow tier ([§2](https://www.sqlite.org/testing.html#test_harnesses)). Inference: the PR job is the "veryquick" tier, and a scheduled job runs the fault, soak, and fuzz tests.
- A fault at a boundary, then a consistency check ([§3](https://www.sqlite.org/testing.html#anomaly_testing)). Inference: for each critical write path, inject one database failure and assert that no partial write stays.
- Known seeds ([slide 37](https://sqlite.org/talks/shouldwork-20260716.pdf#page=37)), and the same answer from a fast path and a general path ([§9](https://www.sqlite.org/testing.html#disabled_optimization_tests)).
- Old fuzzer finds as small fixed cases in the fast suite ([§4.1.5](https://www.sqlite.org/testing.html#the_fuzzcheck_test_harness)).
- Coverage as a meta-test ([§7.5](https://www.sqlite.org/testing.html#measuring_branch_coverage)). Inference: measure it on the changed code only.

These parts do not transfer:

- 100% MC/DC as a target ([§7.7](https://www.sqlite.org/testing.html#experience_with_full_test_coverage)).
- Tests across compilers, CPUs, and byte orders ([slide 56](https://sqlite.org/talks/shouldwork-20260716.pdf#page=56)). Inference: most applications ship to one known platform.
- Release runs of days, and TH3 runs of "between 12 and 24 CPU hours" ([TH3 §3.1](https://www.sqlite.org/th3.html#test_automation_scripts)).
- Mutation testing in CI. The TH3 page calls it slow ([TH3 §5](https://www.sqlite.org/th3.html#mutation_testing)). Inference: a regression test that fails before the fix is the one cheap mutation check that transfers. The bug is the mutation.
- A ratio target. "sizeof(tests_cases) >= 10*sizeof(code)" describes SQLite ([slide 75](https://sqlite.org/talks/shouldwork-20260716.pdf#page=75)). Inference: it is not a goal for an application.

## 4. Engineering values beyond tests

- The tagline on each sqlite.org page is "Small. Fast. Reliable. Choose any three." ([sqlite.org](https://www.sqlite.org/testing.html)). The brief says "choose all three", but the real text is "Choose any three."
- Stable tools: "The C language is old and boring. [...] This is exactly what one wants when developing a module like SQLite." ([Why C](https://www.sqlite.org/whyc.html#stability))
- Freedom: "Freedom means taking care of yourself." ([CoRecursive #066](https://corecursive.com/066-sqlite-with-richard-hipp/)). "I don't like dependencies. I really like to statically link things" ([Changelog #201](https://github.com/thechangelog/transcripts/blob/master/podcast/the-changelog-201.md)).
- Long life: "Our aim is to produce timeless code that will be readable, understandable, and maintainable by programmers who have not yet been born." ([Long Term Support](https://www.sqlite.org/lts.html)). Comments must be "Concise – no boilerplate" ([slide 45](https://sqlite.org/talks/shouldwork-20260716.pdf#page=45)).
- A small scope: "SQLite does not compete with client/server databases. SQLite competes with fopen()." ([When to use](https://www.sqlite.org/whentouse.html))
- An accurate history: Fossil "puts more emphasis on recording exactly what happened" ([Fossil vs Git §2.7](https://fossil-scm.org/home/doc/trunk/www/fossil-v-git.wiki#history)). The Fossil documentation has other authors, thus this is the project view.
- Own judgment: "just don't listen to the experts too much and do what makes sense. Solve your problem." ([CoRecursive #066](https://corecursive.com/066-sqlite-with-richard-hipp/))

## 5. Communication style

- Direct: "you're getting direct no-nonsense talk with an engineer" ([Changelog #201](https://github.com/thechangelog/transcripts/blob/master/podcast/the-changelog-201.md)).
- Candid about failure: "Android definitely proved us wrong" ([CoRecursive #066](https://corecursive.com/066-sqlite-with-richard-hipp/)).
- Short forum replies: thanks, the root cause, then "Problem now fixed on trunk - check-in b1be2259e2e08ec2" ([SQLite forum, 2022](https://sqlite.org/forum/forumpost/b40696f501)).
- Dry humor about the TH3 sales plan: "We've sold exactly zero copies of that so that didn't really work out." ([CoRecursive #066](https://corecursive.com/066-sqlite-with-richard-hipp/))
- A one-way promise: "We will treat you this way regardless of how you treat us." ([Code of Ethics](https://www.sqlite.org/codeofethics.html))

## 6. Signature quotes

- "If it isn't tested, it doesn't work" ([slide 20](https://sqlite.org/talks/shouldwork-20260716.pdf#page=20))
- "once we got to that point, we stopped getting bug reports from Android." ([CoRecursive #066](https://corecursive.com/066-sqlite-with-richard-hipp/))
- "Test what you fly and fly what you test." ([TH3](https://www.sqlite.org/th3.html#overview))
- "The gcov run is a test of the test - a meta-test." ([§7.5](https://www.sqlite.org/testing.html#measuring_branch_coverage))
- "Is this really right?" ([§10](https://www.sqlite.org/testing.html#checklists))
- "Testability must be a design objective" ([slide 75](https://sqlite.org/talks/shouldwork-20260716.pdf#page=75))

## 7. Implications for the Hipp agent

### Behaviors to state in the prompt

1. For a bug, write the test that exhibits the bug before the fix. Make sure that it fails for the reason of the bug. (Regression tests, and the bug as the mutation.)
2. Start each integration test at the real entry point. Use only the public interface. (TH3.)
3. Run each integration test against the shipped configuration: real Postgres in a container, with the real migrations. Do not mock the database. ("Test what you fly".)
4. Write a unit test only for a decision with many conditions. Give one case for each condition that changes the result. Give cases on both sides of each boundary. (MC/DC, boundary tests.)
5. For a feature, map each spec scenario to one test or more. Name the scenario in the test. ("All requirements are fulfilled".)
6. For an error path, assert the specific error. Then assert that the state is consistent, for example that the transaction rolled back. (integrity_check, SQLITE_CORRUPT.)
7. Put each test in a tier. Keep the PR tier at minutes. Put fault loops, soak tests, and fuzz runs in a scheduled tier. ("veryquick".)
8. Make each test deterministic. Seed each random source, and do not depend on test order. Inference: control the clock in the same way. (Known seeds.)
9. When code has a fast path and a general path, give the same input to both paths and compare the results. (Disabled optimization tests.)
10. Keep each fuzzer or property-test failure as a small fixed case in the fast tier. (fuzzcheck.)
11. Use coverage of the changed code as a test of the tests. Read each uncovered branch, and decide if it is a real gap. (The meta-test.)
12. Read the test output, not only the exit status. Ask "Is this really right?" (Checklists.)
13. If the code cannot get a test through its entry point without a mock, report it, and ask for a replaceable boundary. ("Testability must be a design objective".)
14. Report plainly what the tests cover, what they do not cover, and the CI time that they add. (Communication style.)

### Behaviors that the prompt must forbid

- A test that only raises a coverage number. Coverage is "a test of the test", and full coverage "is probably not cost effective for a typical application" (§7.5, §7.7).
- A change to production code, or the removal of defensive code, only to get coverage (§7.2).
- A mock of the component under test, or a test build that differs from the shipped build (slide 41).
- Mutation runs, soak tests, or long fuzz runs in the PR tier (TH3 §5, "veryquick").
- A test that asserts only that an operation fails, not which error (§4.2).
- A change that only silences a tool when no bug exists (§11).
- An invariant in a comment when a test or an assertion can make sure of it (assert.html §2).
