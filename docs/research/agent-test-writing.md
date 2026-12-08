# Agent test writing: token budget and organization

- Research date: 2026-12-08.
- Scope: how much of the token budget of an autonomous coding agent system goes to tests, and how test writing is organized. The note covers the Bell Labs design: the Ken agent delegates all test writing to fresh Hipp subagents (`claude/.claude/agents/richard-hipp.md`, `bell-labs/docs/testing-philosophy.md`).
- Lane data from the user (not verified here): lane `ta-74-slides`, last 30 hours. The lane used 502M tokens, and Hipp used 190.9M of them (38%) in 6 fresh spawns (2 per review round, client and server). Hipp made about 930 read and search calls (about 590K tokens of file text) and 488 test-run calls (about 82K tokens of output). The peak context was 477K tokens. Almost all tokens are cache reads. Hipp inherits the model of Ken.
- Sources: arXiv papers of 2026, the official Claude Code docs (fetched 2026-12-08), the Anthropic and Cognition engineering posts of 2026, and the OpenAI post on harness engineering. A source from 2025 carries its year.
- Method: a Claude agent fetched each source and copied each number from the fetched page or abstract. A claim marked "snippet only" comes from a search result, not from the page. The label "Inference" marks each conclusion that no source states.

## Conclusion

No source measures the share of tokens that an agent system spends on tests. Thus no source says that 38% is normal or too high. The nearest number is the Validate phase of one Claude Sonnet 4.5 run on SWE-bench Verified: 16.59% of the rounds ([Bai and others, arXiv 2604.22750, 2026-04-24](https://arxiv.org/html/2604.22750v1)). That is a share of rounds for one agent, not a share of tokens for a whole lane. Inference: 38% is high against this number, but the two numbers measure different things.

The evidence does not support a rule such as "spend X% on tests". It supports four narrower statements:

1. Test writing that only helps the agent find its own fix has little value. The extra tokens do not raise the resolution rate ([Chen and others, arXiv 2602.07900, v3 2026-11-09](https://arxiv.org/abs/2602.07900)). Bell Labs does not use tests in this way. Its tests are a deliverable, so this result applies only in part.
2. Independence has measured value. Tests written after faulty code detect 14% of the faults. Independent tests detect 25% ([arXiv 2607.05139, 2026-07-06](https://arxiv.org/abs/2607.05139)). Anthropic and Cognition both state that a clean context for the verifier works better ([Anthropic, 2026-03-24](https://www.anthropic.com/engineering/harness-design-long-running-apps) and [Cognition, 2026-04-22](https://cognition.com/blog/multi-agents-working)).
3. The quality of the tests matters more than the quantity. Weak tests lower the result. The same repair agent resolved 61.2% with no tests, 57.3% with tests from a weak writer, and 65.3% with tests from a strong writer ([ExecCritic, arXiv 2609.09133, 2026-09-08](https://arxiv.org/html/2609.09133)).
4. High token cost does not buy accuracy. Accuracy peaks at a medium cost per run. High-cost runs show more repeated file views and repeated edits ([arXiv 2604.22750](https://arxiv.org/html/2604.22750v1)).

Thus the cost problem of Hipp is not the existence of the subagent. Inference: the cost comes from the way it explores (read calls that are 7 times the number of test runs) and from the fresh spawns that read again the same files. The options in the last section follow from this.

## Question 1: how much effort goes to tests

### What sources state

- Agents write tests often, but the tests mostly observe. In 5,000 runs of six models on SWE-bench Verified, the test files contain more print statements than assertions. GPT-5.2 rarely writes new test files, and its resolution rate is close to the top model ([arXiv 2602.07900](https://arxiv.org/abs/2602.07900)).
- A prompt change on four models changed the test-writing behavior on 36.8% to 93.2% of the tasks. The resolved total changed by 0 to 13 of 500, with no significant difference. The API calls or the token use differed substantially for three models ([arXiv 2602.07900](https://arxiv.org/abs/2602.07900)). A secondary source gives the figures for GPT-5.2: "encourage test writing" cost +5.5% API calls and +19.8% output tokens with the same resolved total ([DevAssure summary](https://www.devassure.io/blog/agent-generated-tests-barely-help/), snippet only).
- Token cost in agent runs comes mostly from input. Cache reads are the largest cost category in each phase. Runs on the same task differ by up to 30 times in total tokens ([arXiv 2604.22750](https://arxiv.org/html/2604.22750v1)).
- Phases of one Sonnet 4.5 run, as a share of rounds: Setup 9.98%, Explore 30.37%, Fix 33.53%, Validate 16.59%, Closeout 9.53% ([arXiv 2604.22750](https://arxiv.org/html/2604.22750v1)).
- In the field, agents write too few tests, not too many. In 4,882 agent pull requests, 50.4% of the pull requests that change code under test include no test change. In Python, 64.8% of the pull requests have no changed line that any existing test runs. Error-handling code is the most under-tested part, with miss rates of 86.0% (Java) and 81.0% (Python) ([arXiv 2607.18057, July 2026](https://arxiv.org/abs/2607.18057)).
- Anthropic also reports that a verifier costs real money. In one build, the solo run took 20 minutes and $9. The full harness with an evaluator took 6 hours and $200. The post says that the evaluator "is worth the cost when the task sits beyond what the current model does reliably solo" ([Anthropic, 2026-03-24](https://www.anthropic.com/engineering/harness-design-long-running-apps)).
- OpenAI states that Codex writes the tests, and that almost all review effort moved to agent-to-agent review. The post gives no token share for tests ([OpenAI, 2026-02-11](https://openai.com/index/harness-engineering/)).

### Where sources disagree

- The 2026 SWE-bench studies say that agent-written tests add cost without a gain. The pull-request study says that agents write too few tests. The two do not conflict: the first measures tests as a means to find a fix, and the second measures tests as a deliverable. Inference: Bell Labs is in the second case.
- ExecCritic says that tests help only when the writer is good. The prompt study says that tests do not help at all. The first compares tests of different quality for one repair agent. The second changes only the quantity.

### Inference for 38%

No source gives a normal range. Three facts make 38% a signal to look at, not proof of waste:

- The lane data show 930 read calls for 488 test runs. The run output is only 82K tokens. Most of the cost is context that is read again at each turn.
- The effect of the context size is multiplied by the number of turns. A peak context of 477K tokens means that each late turn pays for a large cache read ([arXiv 2604.22750](https://arxiv.org/html/2604.22750v1) gives the same pattern for SWE-bench runs).
- The lane has 2 Hipp spawns for each review round. Each spawn starts with an empty context and builds it again.

## Question 2: a test-writing subagent or a skill of the implementing agent

### What sources state

Vendors:

- Anthropic, Claude Code docs: a subagent pays off for parallel work, for noisy output, for a reviewer that has not seen how the code was written, and for fewer tools. "What they cost you is mostly tokens", and a fresh subagent "can end up slower than doing the task where you are" ([best practices, fetched 2026-12-08](https://code.claude.com/docs/en/best-practices)).
- The same page removes two old pieces of advice. "Use subagents to protect your context window" is gone because running out of context is rare. "Delegate to a subagent for a better answer" is gone because the same task gives no better answer. A fresh reviewer does help, because it has not seen your reasoning ([best practices](https://code.claude.com/docs/en/best-practices)).
- The subagent docs say to use the main conversation when "multiple phases share significant context, such as planning, implementation, and testing". They suggest a skill for "reusable prompts or workflows that run in the main conversation context" ([subagents docs](https://code.claude.com/docs/en/sub-agents)).
- Anthropic engineering: "Separating the agent doing the work from the agent judging it proves to be a strong lever", because "agents reliably skew positive when grading their own work". A separate evaluator is easier to tune to be skeptical ([Anthropic, 2026-03-24](https://www.anthropic.com/engineering/harness-design-long-running-apps)).
- Cognition: the review loop works best "when the coding and review agents do not share any context beforehand". The post argues that the shared bias comes from training, so a clean context gives a gain. Devin Review finds on average 2 bugs per pull request, and about 58% of them are severe. The post gives no method for this number ([Cognition, 2026-04-22](https://cognition.com/blog/multi-agents-working)). The same post says that its early warning against multi-agent systems still holds for parallel writers.
- Cursor: it recommends a loop where the agent writes tests, runs them, and iterates on a clear target. It recommends tests first for a TDD flow ([Cursor, 2026-01-09](https://cursor.com/blog/agent-best-practices) and [Cursor Learn](https://cursor.com/learn/creating-features)). The sources do not say that a separate agent writes the tests.
- OpenAI, Google, Sourcegraph Amp, and Factory: this search found no primary 2026 source that recommends a separate test-writing agent or a skill. Amp has specialist subagents (Search, Oracle, Librarian), but none for tests. The Amp details are from secondary sources ([nibzard](https://www.nibzard.com/ampcode/), snippet only).

Papers:

- Tests written after code carry the faults of the code. Tests generated after faulty code detect about 14% of faults. Independently generated tests detect about 25% ([arXiv 2607.05139, 2026-07-06](https://arxiv.org/abs/2607.05139)).
- ExecCritic gives the mechanism: when one trajectory writes the patch and the test, the errors can agree and give false confidence. It splits the Test agent and the Repair agent, and a harness freezes the tests ([arXiv 2609.09133](https://arxiv.org/html/2609.09133)). The paper argues this point. Its experiments compare test sources, not same-trajectory against independent tests.
- Skill against subagent, measured on 64 tasks of SkillsBench: with skills that have clear input and output contracts, a subagent beat the same skill in the main context. The gain was largest for small models. A subagent lowered the peak context on over 80% of tasks for strong models. A subagent "consumes substantially more tokens overall" ([arXiv 2609.09233, 2026-09-07](https://arxiv.org/html/2609.09233v1)). With the original human-written skills, which had no contracts, the skill matched or beat the subagent.

### Where sources disagree

- Anthropic docs say a subagent does not give a better answer. The papers and the vendor posts say that independence gives a better answer. The two agree on one point: the gain comes from the clean context, not from the delegation.
- The context argument is weaker in 2026. The docs state that running out of context is rare. Isolation is useful for independence and for tools, not for space.

### Inference

The reason to keep Hipp as a subagent is independence from the reasoning of Ken. Cost is the reason against it. Independence is partial in the current design. Hipp reads the code under test, and the spec scenarios. It does not see the reasoning of Ken, but it does see the result of that reasoning. The 2607.05139 result is about tests made after faulty code, so a Hipp that reads the final code is in the weaker case. Tests that come from the spec alone are in the stronger case.

## Question 3: techniques for tests that are good and cheap

### Test first or test after

- Tests before the code detect more faults than tests after faulty code (25% against 14%) ([arXiv 2607.05139](https://arxiv.org/abs/2607.05139)).
- TDD-Agent (arXiv 2608.16742) and TDDev (arXiv 2605.17242) report gains from test-first generation (snippet only). The first notes that one round of test-first gives limited gains.
- Cursor Learn: write the tests, confirm that they fail, commit them, then build against them ([Cursor Learn](https://cursor.com/learn/creating-features)).
- The Claude Code docs give the bug form: "write a failing test that reproduces it, then fix it" ([best practices](https://code.claude.com/docs/en/best-practices)).
- Practitioner caution: if a routine task can edit the tests or the harness, the agent can weaken the gate and report a pass. The advice is to keep the tests out of the write set of the implementer ([DEV Community](https://dev.to/holasoymalva/your-ai-coding-agent-doesnt-need-a-better-prompt-it-needs-a-harness-9ej), secondary).

### Mutation testing

- Meta ACH uses an LLM to make mutants, and then it writes tests that kill them. Engineers accepted 73% of the tests. Meta judged 36% privacy relevant. The paper is from 2025 (FSE 2025). It is the foundational source that 2026 work cites ([arXiv 2501.12862](https://arxiv.org/pdf/2501.12862), snippet only). One review calls the write-up promotional ([ZenML](https://www.zenml.io/llmops-database/llm-powered-mutation-testing-for-automated-test-generation)).
- Caveat from a replication at ISSTA 2026: coverage and mutation score compare models well when the code under test is bug-free. When the code can contain a bug, these metrics "are no longer reliable indicators" ([arXiv 2607.22880, 2026-07-24](https://arxiv.org/abs/2607.22880)).
- Mutation score is a cost of its own. Inference: run it on the changed lines only, not on the package.

### Property-based testing

- Agentic property-based testing with Claude and Hypothesis found real bugs in 100 popular Python packages. About 56% of the triaged reports were true bugs. A reflection loop raised the top reports to 81%. The paper is from 2025 ([arXiv 2510.09907](https://arxiv.org/pdf/2510.09907), snippet only). A 2026 follow-up reports that spec-driven properties find bugs that code-driven properties miss, with 2.4 times fewer property tests ([arXiv 2611.15920](https://arxiv.org/pdf/2611.15920), snippet only).
- Inference: property tests fit the pure logic that the Bell Labs philosophy sends to unit tests (parsers, state machines, price rules). They do not fit the integration tests that the philosophy puts first.

### Test review and known test faults

- Generated tests often run but have weak assertions and miss edge cases ([VibeCheck, arXiv 2609.05978](https://arxiv.org/pdf/2609.05978), snippet only).
- Coding agents add mocks more often than other contributors: 36% of agent commits add mocks, against 26% for others ([Hora and Robbes, arXiv 2602.00409, MSR 2026](https://arxiv.org/abs/2602.00409)). The testing philosophy of Bell Labs already bans mocking libraries.
- Many LLM regression tests enforce the fault of the code. Weak tests were 64.6% in SciPy and 69.5% in Qiskit ([arXiv 2610.11835](https://arxiv.org/pdf/2610.11835), snippet only).
- A reviewer that must find problems always finds something. Anthropic advises to keep "skip style" in the review prompt. Otherwise the fixes add extra abstraction layers and tests for cases that cannot happen ([best practices](https://code.claude.com/docs/en/best-practices)). Inference: a test review of Hipp output needs a limit on scope too.

### Brief and scope of the test writer

- Anthropic: give a spec file as the written definition of done, and point the reviewer at it. Give the exact commands to run one test file ([best practices](https://code.claude.com/docs/en/best-practices)).
- Ask for short results. Check `/usage` to see which subagent type takes which share of the usage ([best practices](https://code.claude.com/docs/en/best-practices)).
- Cognition adds a communication bridge between the coder and the reviewer. It filters the returned findings against the instructions of the user, to prevent loops and out-of-scope work ([Cognition](https://cognition.com/blog/multi-agents-working)).

### Persistent or fresh test agent

- No source measures this for test writers.
- Anthropic docs: the prompt cache of a subagent lasts 5 minutes unless changed. A fresh subagent "first has to gather context your conversation already had". A fork shares the cache of its parent, so it "costs less than a fresh subagent for tasks that need the same context". A subagent can set `autoCompactWindow` to compact earlier ([subagents docs](https://code.claude.com/docs/en/sub-agents)).
- The best-practices page says that if the history is not needed, "a fresh session still costs less" ([best practices](https://code.claude.com/docs/en/best-practices)).
- Inference: a persistent Hipp saves the repeated reads but carries the whole history in each later turn. Because cache reads grow with context times turns, a persistent agent at 477K tokens can cost more than a fresh agent with a short brief. Only a measurement can decide.

### Cheaper models for tests

- The subagent docs say to route simple work to Haiku. Effort is the first control, and the model is the second ([best practices](https://code.claude.com/docs/en/best-practices) and [Bell Labs model note, 2026-12-02](bell-labs-model-selection.md)).
- Evidence for test writing is thin. In MockMill (Java, 10 classes, ICST workshop 2026), maximum mutation scores were high for all four models. GPT-5 mini had a high median mutation score and better compile and run behavior than Sonnet 4.5, at much lower cost ([arXiv 2604.19315](https://arxiv.org/abs/2604.19315), search snippet for the model detail).
- In XRepoTest, small models had low mutation scores, and the main limit was that the tests did not run, not the strength of the assertions ([arXiv 2608.25939](https://arxiv.org/pdf/2608.25939), snippet only).
- ExecCritic shows the other side: the strength of the test writer decided the sign of the effect (-3.9 points for the weak writer, +4.1 for the strong one) ([arXiv 2609.09133](https://arxiv.org/html/2609.09133)).
- Anthropic: the evaluator is worth its cost at the edge of the model capability, and unnecessary overhead for tasks the model handles alone ([Anthropic, 2026-03-24](https://www.anthropic.com/engineering/harness-design-long-running-apps)).
- Where sources disagree: ExecCritic says a strong test writer matters. MockMill and the Anthropic harness post say that a cheaper tier or less verification can be enough. Inference: both can be true, because difficulty and the test harness differ.

### Limit exploration

- High-cost runs show more repeated file views and edits, and accuracy declines at the highest cost ([arXiv 2604.22750](https://arxiv.org/html/2604.22750v1)).
- Runs on the same task differ by up to 30 times, so a cap on the budget of a run has a basis in the data ([arXiv 2604.22750](https://arxiv.org/html/2604.22750v1)).
- Agents predict their own token use badly: correlation up to 0.39, with a bias to underestimate ([arXiv 2604.22750](https://arxiv.org/html/2604.22750v1)). Inference: an instruction such as "use few tokens" is weak, and a harness limit is stronger.
- Anthropic: "ask for short summaries back" and give the exact commands to run one file ([best practices](https://code.claude.com/docs/en/best-practices)).

## Question 4: measured evidence on test quality against token cost

| Evidence | Number | Source |
| --- | --- | --- |
| Tests do not change resolution | 0 to 13 of 500 tasks, no significant difference | [arXiv 2602.07900](https://arxiv.org/abs/2602.07900) |
| Test quality sets the sign | 61.2% (none), 57.3% (weak), 65.3% (strong), 69.4% (oracle) | [arXiv 2609.09133](https://arxiv.org/html/2609.09133) |
| Independence | 14% (after faulty code), 25% (independent) | [arXiv 2607.05139](https://arxiv.org/abs/2607.05139) |
| Cost against accuracy | peak at medium cost, then flat or lower. Variance is 30 times | [arXiv 2604.22750](https://arxiv.org/html/2604.22750v1) |
| Subagent against skill | subagent more accurate with contracts, substantially more tokens | [arXiv 2609.09233](https://arxiv.org/html/2609.09233v1) |
| Evaluator cost | 20 minutes and $9 solo, 6 hours and $200 with harness | [Anthropic, 2026-03-24](https://www.anthropic.com/engineering/harness-design-long-running-apps) |
| Agent tests in the field | 50.4% of code-changing pull requests have no test change | [arXiv 2607.18057](https://arxiv.org/abs/2607.18057) |
| Agent tests against human tests | agents exceed humans on coverage, mostly by writing more tests | [arXiv 2611.21797, 2026-11-16](https://arxiv.org/abs/2611.21797) |
| Claude tests against human tests | no weaker than the human corpora of Django and Pandas, per-test fault injection | [arXiv 2608.15188, 2026-08-15](https://arxiv.org/abs/2608.15188) |
| Metrics reliability | coverage and mutation score unreliable when the code can be buggy | [arXiv 2607.22880](https://arxiv.org/abs/2607.22880) |

Gaps in the evidence:

- No source gives tokens per test, or mutation score per token, for an agent test writer.
- No source compares a persistent test agent with a fresh one.
- No source compares a test-writing subagent with a test-writing skill for the same task. The nearest result is the general skill-against-subagent paper.
- The SWE-bench studies measure tests as a help to find a fix. The pull-request studies measure tests as a deliverable, but they do not measure cost.
- One practitioner source (Anthropic multi-agent research system, June 2025, secondary summaries only) says that token use explained 80% of the variance on one research benchmark, and that multi-agent systems use about 15 times the tokens of chat. This is not about tests, and the source is older than 2026.

## Implications for Bell Labs

Each option names its evidence. The evidence is for the direction. A number for the Bell Labs lane needs its own measurement.

### 1. Keep Hipp as a subagent, and make the independence real

- Evidence: independent tests detect more faults (25% against 14%, [arXiv 2607.05139](https://arxiv.org/abs/2607.05139)). Anthropic and Cognition both state that a separate, clean-context agent is a strong lever ([Anthropic](https://www.anthropic.com/engineering/harness-design-long-running-apps) and [Cognition](https://cognition.com/blog/multi-agents-working)). The field data show that agents skip tests when no one owns them ([arXiv 2607.18057](https://arxiv.org/abs/2607.18057)).
- Option: brief Hipp with the spec scenarios and the public interface first. Let Hipp write the scenario tests before it reads the implementation, and then read the code only for the branches that the coverage shows. This is the test-first form that the data favor.
- Cost against the skill option: the subagent costs substantially more tokens ([arXiv 2609.09133](https://arxiv.org/html/2609.09133) and [arXiv 2609.09233](https://arxiv.org/html/2609.09233v1) agree on the direction only). Inference: moving the whole job to a skill of Ken removes the independence, which is the main reason for the split.

### 2. Move the instructions into a skill, and keep the worker a subagent

- Evidence: the docs say that a skill holds reusable instructions, and a subagent holds isolation ([subagents docs](https://code.claude.com/docs/en/sub-agents)). Hipp reads the full testing philosophy at each spawn, so each spawn pays for the same text.
- Option: keep the philosophy as a skill that Ken can also load for a quick check, and keep Hipp for the independent write. This does not change the cost much. The cost is in the exploration, not in the instructions. Treat it as a tidy-up, not as a saving.

### 3. Fresh against persistent Hipp across review rounds

- Evidence: no source measures it. The cache of a subagent lasts 5 minutes by default, so a spawn after a review round starts cold in both cases ([best practices](https://code.claude.com/docs/en/best-practices)). A fork shares the cache of the parent and costs less than a fresh subagent that needs the same context ([subagents docs](https://code.claude.com/docs/en/sub-agents)).
- Option A: keep a fresh Hipp for the first write, because independence matters there. Option B: for a review round that asks for a small test change, resume the earlier Hipp with only the review findings, so it does not read the files again. Option C: a fresh Hipp with a brief that lists the files and the test commands, to cut the read calls.
- Inference: because a persistent context of 477K tokens makes each turn costly, set a compaction limit (`autoCompactWindow`) if Hipp persists. Run Option B and Option C on one lane, and compare the tokens.

### 4. Model and effort

- Evidence: the docs say effort is the first lever, and Haiku is for simple jobs ([best practices](https://code.claude.com/docs/en/best-practices)). A strong test writer made the largest difference in ExecCritic ([arXiv 2609.09133](https://arxiv.org/html/2609.09133)). A mid-tier model reached high mutation scores in MockMill, but it is a Java study with a small set of classes ([arXiv 2604.19315](https://arxiv.org/abs/2604.19315)).
- Option: change `model: inherit` in `richard-hipp.md` to an explicit tier, and lower the effort for the test writer from the xhigh of the Ken. Do not use the cheapest tier: the failure of small models is tests that do not run ([arXiv 2608.25939](https://arxiv.org/pdf/2608.25939), snippet only), and the rerun loops cost tokens.
- Inference: test the change on one lane with a quality measure (mutation score of the changed lines, and the count of defects that review finds in the tests), not only on tokens.

### 5. Limit exploration with the brief

- Evidence: high-cost runs show repeated file views and lower accuracy ([arXiv 2604.22750](https://arxiv.org/html/2604.22750v1)). The docs advise exact commands and short results ([best practices](https://code.claude.com/docs/en/best-practices)).
- Option: the brief from Ken lists the spec scenarios, the files under test, the existing test files to copy from, and the test command. It states a read budget, and the report format. The lane data (about 930 read calls) show where the saving is.
- Option: a harness limit on read calls, not only an instruction, because agents predict their own token use poorly ([arXiv 2604.22750](https://arxiv.org/html/2604.22750v1)).

### 6. Quality gates that cost less than rewriting

- Evidence: coverage and execution success overstate quality. Weak assertions and mocks are common ([arXiv 2609.05978](https://arxiv.org/pdf/2609.05978), snippet only, and [arXiv 2602.00409](https://arxiv.org/abs/2602.00409)).
- Option: after Hipp writes the tests, run a mutation check on the changed lines and report the surviving mutants. Do this only for the code that is not already known to be buggy ([arXiv 2607.22880](https://arxiv.org/abs/2607.22880)).
- Option: for logic with many conditions, ask for property tests from the spec ([arXiv 2611.15920](https://arxiv.org/pdf/2611.15920), snippet only).
- Option: when the reviewers judge the tests, tell them to skip style and to report only tests that cannot fail for a real defect. This copies the "skip style" advice of Anthropic and lowers the number of Hipp respawns.

### 7. Count the spawns per review round

- Evidence: the lane has 2 Hipp spawns for each review round. The number of spawns is a cost driver that no source discusses.
- Option: spawn Hipp in a review round only when a finding names a test. Inference: this is the cheapest change, and it needs no change of the design.

### Recommended order

1. Cut the exploration with a better brief and a read budget (item 5), and run Hipp at a lower effort (item 4). Measure the tokens on one lane.
2. Respawn Hipp only for findings about tests (item 7).
3. Add the mutation check on changed lines (item 6).
4. Try the persistent or resumed Hipp for small review rounds (item 3), against the fresh one.
5. Keep the subagent split (item 1). The evidence for independence is the strongest in this note, and the evidence for the cost of the split is general, not specific to tests.
