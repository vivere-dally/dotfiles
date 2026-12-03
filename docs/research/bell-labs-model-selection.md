# Bell Labs: model and effort selection

> **Addendum (2026-12-02, later the same day).** The design changed after this note. The difficulty of a lane (`easy`, `medium`, `hard`, `extreme`) is now the one judgment of Linus, and `bell-labs` resolves the model and the effort at the spawn, from what the harness knows at that moment (`bell-labs/lib/rungs.ts`, spec section 13, `bell-labs models`). The "Recommended rubric" and the "Draft text" below are the research that led there, not the implementation.

- Research date: 2026-12-02.
- Scope: how Linus selects the model tier and the effort level for each Ken lane. Also, how Linus finds out at run time which models and effort levels exist. The note covers the Claude Code harness and the Pi harness. It gives a rubric for `bell-labs/prompts/linus-torvalds.md`, lines 48 and 57. The note does not change the prompt.
- Sources: the Claude Platform docs (platform.claude.com) for models, prices, effort, thinking, cost, and the Models API. The Claude Code docs (code.claude.com) for aliases, flags, settings, subagents, costs, and the Claude Agent SDK. The docs, the help output, and the source of the installed Pi package, version 1.7.0. The Bell Labs source in this repository.
- Method: on 2026-12-02, a Claude agent downloaded each docs page in this note as Markdown, and copied each quote from that text. The agent ran `pi --help` and `pi --list-models` with `PI_OFFLINE=1` (the value of the shell), and again with `/usr/bin/env -u PI_OFFLINE`. The output was the same. The agent did not call the Anthropic API, because the shell had no API key and no `ant` CLI. The prices of the bundled claude-api skill (cache date 2026-11-03) agree with the pricing page, but this note does not cite the skill. This note also does not use the blog post that the Claude Code docs link for model and effort choice.

Short forms for local paths:

- `<pi>` is `~/.pi/agent/install/releases/1.7.0/node_modules/@earendil-works/pi-coding-agent`.
- `<pi-ai>` is `~/.pi/agent/install/releases/1.7.0/node_modules/@earendil-works/pi-ai`.

Each statement in this note is a source fact, unless it starts with "Inference:" or its basis says "inference". Text in quotation marks is copied from the source that the statement cites.

## Conclusion

The sources give a ladder of tiers, not a fixed list of models. Anthropic writes: "From lowest to highest cost and capability, the current models are Claude Haiku 5.5, Claude Sonnet 5.5, Claude Opus 5.5, and Claude Fable 5.2 (the frontier model)" ([cost and intelligence](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence)). From Sonnet upward, each tier costs two times the tier below it for each input and output token ([pricing](https://platform.claude.com/docs/en/about-claude/pricing)).

The default for agent work is Opus at its default effort: "For most agent workloads, start with Claude Opus 5.5 at its default effort (`medium`)" ([cost and intelligence](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence#compare-models-on-cost-per-task)). Fable is for "demanding reasoning and long-horizon agentic work, or when your evals on Claude Opus 5.5 at higher effort still fall short" ([models overview](https://platform.claude.com/docs/en/about-claude/models/overview)). Effort comes before a model change: "Tuning effort is often a better lever than switching models" ([choosing a model](https://platform.claude.com/docs/en/about-claude/models/choosing-a-model)).

For escalation, the docs give one rule: "If you lowered effort, restore it". If not, "try the next tier up at its default effort" ([cost and intelligence, Start here](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence#start-here)).

Linus can write the rule with no model ID. The Claude Code aliases `haiku`, `sonnet`, `opus`, and `fable` "point to the recommended version for your provider and update over time" ([model configuration](https://code.claude.com/docs/en/model-config#model-aliases)). Pi resolves the same words to an undated ID in its catalog, and today that ID is the newest one. Claude Code and Pi each clamp an effort level that a model does not accept. Inference: thus a rule that names a tier and an effort level needs no edit when a new version of a tier ships. It needs an edit only when Anthropic adds or removes a tier.

For discovery at run time, the strongest mechanism for the Claude harness is `supportedModels()` of the Claude Agent SDK. It returns each alias, the model ID that the alias resolves to, and the effort levels that the model accepts ([Agent SDK reference](https://code.claude.com/docs/en/agent-sdk/typescript#modelinfo)). For Pi, it is `pi --list-models`. The Models API also reports effort support for each model, but each request must have an API key. The docs do not say that Claude Code tells a session which models exist.

## Question 1: selection guidance

### Tiers

The overview table describes each tier ([models overview](https://platform.claude.com/docs/en/about-claude/models/overview)). Claude Code uses a different default effort for some tiers ([model configuration](https://code.claude.com/docs/en/model-config#adjust-effort-level)).

| Tier | Model on 2026-12-02 | Description in the overview | Latency | Default effort, API | Default effort, Claude Code |
| --- | --- | --- | --- | --- | --- |
| Haiku | Claude Haiku 5.5 | "For high-volume, latency-sensitive tasks such as classification, extraction, and routing" | Fastest | `medium` | `medium` |
| Sonnet | Claude Sonnet 5.5 | "The best combination of speed and intelligence" | Fast | `high` | `medium` |
| Opus | Claude Opus 5.5 | "For long-running agentic coding and knowledge work" | Moderate | `medium` | `medium` |
| Fable | Claude Fable 5.2 | "For demanding reasoning and long-horizon agentic work" | Moderate | `high` | `medium` |

The model selection matrix gives example work for each tier ([choosing a model](https://platform.claude.com/docs/en/about-claude/models/choosing-a-model#model-selection-matrix)). Its first sentence is "Most workloads start with Claude Opus 5.5". The examples:

- Fable: "Agent sessions that run for hours, multistep deep research, analysis carried through to a finished document, spreadsheet, or deck".
- Opus: "Multihour autonomous coding agents, large-scale refactoring, complex systems engineering, vision-heavy workflows, computer use".
- Sonnet: "Code generation, data analysis, content creation, visual understanding, agentic tool use".
- Haiku: "Real-time applications, high-volume intelligent processing, cost-sensitive deployments needing strong reasoning, subagent tasks".

Claude Code adds guidance for Fable ([work with Fable](https://code.claude.com/docs/en/model-config#work-with-fable)):

- Fable models are "suited to tasks larger than a single sitting".
- "root-cause investigations, outage debugging, and architecture decisions are where the extra investigation and verification pay off".
- "No Fable model is the account-type default on any plan or provider. Select one explicitly".

The Claude Code cost page gives a different default: "Sonnet handles most coding tasks well and costs less than Opus. Reserve Opus for complex architectural decisions or multi-step reasoning." ([costs](https://code.claude.com/docs/en/costs#choose-the-right-model)). The platform docs start most work on Opus. This difference is a decision for the rubric (see "Open questions").

### Prices

The pricing page gives these base prices in USD per million tokens ([pricing](https://platform.claude.com/docs/en/about-claude/pricing#model-pricing)). The last column is a computed ratio, not a source value.

| Model | Input | Output | 5-minute cache write | Cache hit | Input and output price relative to Sonnet |
| --- | --- | --- | --- | --- | --- |
| Claude Haiku 5.5, prompt of 100,000 tokens or less | $0.10 | $0.50 | $0.125 | $0.01 | 0.05 |
| Claude Haiku 5.5, prompt of more than 100,000 tokens | $0.50 | $2.50 | $0.625 | $0.05 | 0.25 |
| Claude Sonnet 5.5 | $2 | $10 | $2.50 | $0.10 | 1 |
| Claude Opus 5.5 | $4 | $20 | $5 | $0.20 | 2 |
| Claude Fable 5.2 | $8 | $40 | $10 | $0.20 | 4 |

Facts that change the cost of a lane:

- For Haiku, "A request’s prompt length counts all of its input tokens, including cache reads and cache writes." ([long context pricing](https://platform.claude.com/docs/en/about-claude/pricing#long-context-pricing)).
- "Output tokens cost five times input tokens on Claude Haiku 5.5, Claude Sonnet 5.5, Claude Opus 5.5, Claude Fable 5.2, and Claude Fable 5.1" ([cost and intelligence](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence#set-budgets-and-output-caps)).
- Thinking costs output tokens: "the tokens Claude spends reasoning are billed as output tokens". This is also true when the API does not return the thinking text ([thinking](https://platform.claude.com/docs/en/build-with-claude/thinking)).
- "Compare models on cost per completed task, not per token, because you pay for completed tasks." ([cost and intelligence](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence#compare-models-on-cost-per-task)).
- On a Claude plan, "Depending on your plan and seat tier, Fable usage can bill to usage credits instead of drawing on your plan's included limits." ([Fable and usage credits](https://code.claude.com/docs/en/model-config#fable-and-usage-credits)).

Inference: a cache hit costs the same on Opus and on Fable. In a long agent loop, most input tokens are cache hits. Thus the extra cost of Fable over Opus comes mostly from output tokens and cache writes.

Inference: a Ken session carries a long prompt (the system prompt, the tools, CLAUDE.md, and the files that Ken reads). Thus many Haiku requests in a lane can go above 100,000 tokens and pay the higher Haiku price. The docs do not measure this case.

Bell Labs runs on the Claude usage limits (`bell-labs/prompts/linus-torvalds.md:45`). The docs that this note read do not say how each tier draws on the limits of a plan.

### Effort

What effort changes ([effort](https://platform.claude.com/docs/en/build-with-claude/effort#how-effort-works)):

- "The effort parameter affects **all tokens** in the response", which includes text, tool calls, and thinking.
- "Because effort applies to every output token, it works with or without thinking. Lower effort also means fewer and terser tool calls."
- "Effort is a behavioral signal, not a strict token budget."
- "The effort scale is calibrated per model, so the same level name does not represent the same underlying value across models." ([model configuration](https://code.claude.com/docs/en/model-config#choose-an-effort-level)).

The levels are `low`, `medium`, `high`, `xhigh`, and `max`. The general table of the effort page gives `xhigh` for "Long-running agentic and coding tasks (over 30 minutes) with token budgets in the millions". But "The per-model recommendations that follow override this table where they differ." The effort page says that Claude Fable 5.2, Claude Opus 5.5, Claude Sonnet 5.5, and Claude Haiku 5.5 each support "all five effort levels" ([recommended effort levels](https://platform.claude.com/docs/en/build-with-claude/effort#recommended-effort-levels)). Claude Code lists the same levels for these models, and no `xhigh` for Opus 4.6 and Sonnet 4.6 ([adjust effort level](https://code.claude.com/docs/en/model-config#adjust-effort-level)). On current models, the older `budget_tokens` mode is "not accepted" ([models overview](https://platform.claude.com/docs/en/about-claude/models/overview)).

The guidance for each tier ([effort](https://platform.claude.com/docs/en/build-with-claude/effort#recommended-effort-levels) and the prompting guides for [Fable 5.2](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2#calibrate-effort), [Opus 5.5](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-5#calibrate-effort), [Sonnet 5.5](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#calibrate-effort), and [Haiku 5.5](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-haiku-5-5#use-effort-to-control-thinking)):

- Haiku: "**Start with `medium`** for most work, including agentic coding." Also: "In long agent prompts, the model is more likely to skip a search, stop early, or skip a check at `low`."
- Sonnet: "For agentic coding and multistep tool use, start with `medium` for well-specified tasks and move to `high` for harder or longer ones." Also: "Use `xhigh` or `max` only where your evals show a quality gain". The Sonnet prompting guide adds a risk at `low` and `medium`. On long agentic tasks, the model stops more often to ask the user before it completes the work.
- Opus: "Claude Opus 5.5 supports all five effort levels, and `medium` is the default." The Opus prompting guide says to keep `xhigh` and `max` for work with a measured quality gain.
- Fable: "Start with `high`. Most of the gain in capability is already present at `high`, and above it, gains are uneven and depend on the task". The page gives `xhigh` to the hardest long coding and agentic work, after a measured gain. Also: "Reserve `max` for measuring the model’s ceiling". At low effort, "The model is more likely to stop early at lower effort levels."
- All tiers: "**Set effort explicitly:** The API defaults to `high` (`medium` on Claude Opus 5.5 and Claude Haiku 5.5), but the right starting point depends on your model and workload." ([effort, best practices](https://platform.claude.com/docs/en/build-with-claude/effort#best-practices)).

Claude Code gives a guide for each level ([choose an effort level](https://code.claude.com/docs/en/model-config#choose-an-effort-level)):

| Level | When to use it, in the words of Claude Code |
| --- | --- |
| `low` | "Quick exchanges where you review each result, such as brainstorming, a first sketch, or a small change like a rename" |
| `medium` | "day-to-day engineering work with a clear scope, such as implementing a new feature" |
| `high` | "Work where verification matters or edge cases are likely, such as fixing a bug in an existing codebase" |
| `xhigh` | "Deeper reasoning at higher token spend" |
| `max` | "Hard problems you want Claude to work through without you, such as finding security vulnerabilities". The page adds that `max` "is prone to overthinking". |

The same page says: "In tests on Opus 5.5 and Fable 5.1, Claude at a higher level tested more edge cases and verified more of its work before answering. It also made more choices on its own. At a lower level, Claude returned a starting point sooner, which fits work where you review each result and steer the next step."

Inference: Ken works with no person who reviews each step. Thus `low` fits a Ken lane only when the change is mechanical and a test or a reviewer catches each error.

Measured effects of effort ([tune effort](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence#tune-effort)):

- On the SWE-bench Pro subset, Claude Opus 5.5 gave these results for each effort level:
  - `low`: 87.4% of tasks solved, $0.11 per task.
  - `medium`: 92.8% solved, $0.21 per task.
  - `high`: 95.3% solved, $0.29 per task.
  - `xhigh`: 96.7% solved (a single run), $0.74 per task.
- At `medium`, Claude Sonnet 5.5 "scored about 7 points lower than at its default, `high`, on the SWE-bench Pro subset for about 59% of the cost per task".
- On an internal defect-search benchmark, "Claude Opus 5.5 scored 34 points lower at `low` than at `medium`, for about a fifth of the cost."
- On research tasks, "At `low`, Claude Opus 5.5’s typical task took 84% less time than at `medium` on DRACO", and it scored 13.3 points lower.

A policy that re-runs failures at a higher effort cost less than one fixed effort ([re-run failures](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence#re-run-failures-at-higher-effort)):

- "When a task’s outcome is checkable, the cheapest policy on the effort curve is not a fixed setting: run every task at a low setting and re-run only the failures at a higher one."
- With Opus 5.5, `low` with failures re-run at `high` solved about 97% for about $0.17 per task. All tasks at `high` solved 95.3% for $0.29.
- The first condition: "you need a failure signal (here, the benchmark’s own tests)". Also, "a checker that passes bad work lets those failures through".
- The second condition: "every first-pass failure takes two runs’ worth of wall-clock time, so the saving is paid for in latency on the failures."

### Measured cost per task across tiers

Anthropic measured cost per solved task on coding work ([compare models](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence#compare-models-on-cost-per-task) and [set budgets](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence#set-budgets-and-output-caps)). The page calls these results "directional, not guarantees".

| Benchmark | Model and effort | Score | Cost |
| --- | --- | --- | --- |
| SWE-bench Pro subset | Sonnet 5.5, `high` | 87.6% solved | $0.11 per solved task |
| SWE-bench Pro subset | Opus 5.5, `low` | 87.4% solved | $0.12 per solved task |
| SWE-bench Pro subset | Opus 5.5, `medium` | 92.8% solved | $0.22 per solved task |
| SWE-bench Pro subset, 463 problems | Opus 5.5, `high` | 95.5% solved | $0.30 per solved task |
| SWE-bench Pro subset, 463 problems | Opus 5.5, `xhigh` | 96.5% solved | $0.75 per solved task |
| SWE-bench Pro subset, 463 problems | Fable 5.2, `low` | 94.6% solved | $0.39 per solved task |
| SWE-bench Pro subset, 463 problems | Fable 5.2, `high` | 96.3% solved | $1.39 per solved task |
| Internal agentic-coding benchmark | Opus 5.5, `medium` | 86.6% | $0.84 per attempt |
| Internal agentic-coding benchmark | Fable 5.2, `medium` | 88.9% (a single run) | $1.34 per attempt |
| Internal repository tasks, `max_tokens` 64,000 | Opus 5.5, default effort | 75.6% solved | $5.38 per solved task |
| Internal repository tasks, `max_tokens` 64,000 | Fable 5.2, default effort | 77.4% solved | $24.42 per solved task |
| Claude Managed Agents task set | Haiku 5.5, `medium` | 93% of attempts passed (a single run) | about $0.011 per passed attempt |

The page also says:

- "The bill is decided by the tasks the cheaper model fails, because a failed task still bills its tokens, then the retry, then whatever the failure costs downstream."
- "Price the tail of your workload, not the median: compare models on the hardest tenth of your tasks, not the typical one."

Inference: on these coding benchmarks, Fable at `high` reaches the score of Opus at `xhigh` for about two times the cost. Thus Fable earns its price on open-ended or multi-hour work, not on a well-specified issue.

### A strong orchestrator and cheaper workers

The docs describe two patterns that combine models: "an executor that escalates hard decisions to an advisor, and an orchestrator that delegates bulk work to lower-cost workers" ([choosing a model](https://platform.claude.com/docs/en/about-claude/models/choosing-a-model#combine-models)). For the orchestrator ([orchestrator strategy](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence#orchestrator-strategy-delegate-bulk-work)):

- It fits "Work that fans out across genuinely independent files, documents, or cases, especially more than one context window of it".
- "In Anthropic’s measurements, delegation came out ahead in only two situations": routine work with a long cost tail, and work larger than one context window.
- "When the work is one dependent chain, or fits in a single context without a long cost tail, the orchestrator’s model alone at lower effort came out ahead in every case measured on earlier models".
- On a defect-search benchmark, Claude Opus 5.5 with Claude Sonnet 5.5 subagents cost about one third less than one Opus session for each part. The score was about the same.
- On the same benchmark, "Claude Fable 5.2 as the orchestrator in Claude Opus 5.5’s place cost 19% more and scored about the same."
- Of Haiku subagents on coding tasks: "they were an alternative to lowering effort, not better."
- "Tune one model before you add a second: sweep effort on your current model first, because most workloads end there".

Other sources:

- "Early testers had good results with Claude Fable 5.2 as the planner and orchestrator for other models." Also: "subagents can account for a large part of what a session costs, so check which model your subagents use by default." ([prompting Fable 5.2](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2#set-expectations-for-subagents)).
- For Claude Code agent teams: "Use Sonnet for teammates. It balances capability and cost for coordination tasks." ([costs](https://code.claude.com/docs/en/costs#agent-team-token-costs)).

Inference: Bell Labs lanes are independent issues in separate clones. This agrees with the "genuinely independent" shape of the orchestrator. But the docs measured a saving only in the two situations above. They do not measure an orchestrator that also talks with the user, as Linus does.

## Question 2: discovery without a list in the dotfiles

### Claude Code

Aliases ([model aliases](https://code.claude.com/docs/en/model-config#model-aliases)):

- The alias table lists `default`, `best`, `fable`, `sonnet`, `opus`, `haiku`, `sonnet[1m]`, `opus[1m]`, and `opusplan`. `default` is "Not itself a model alias", and `best` "Uses the same model as `opus`".
- "The `opus`, `sonnet`, and `haiku` aliases resolve to the newest version on the Anthropic API and to an earlier version on some other providers". On the Anthropic API they resolve to Opus 5.5, Sonnet 5.5, and Haiku 5.5.
- "the `fable` alias resolves to Fable 5 in Claude apps gateway sessions and to Fable 5.2 everywhere else".
- "Aliases point to the recommended version for your provider and update over time. To pin to a specific version, use the full model name, for example `claude-opus-5-5`, or set the corresponding environment variable like `ANTHROPIC_DEFAULT_OPUS_MODEL`."
- An alias moves with a Claude Code release. For example, "v2.1.321 | `fable` resolves to Fable 5.2" ([version history](https://code.claude.com/docs/en/model-config#version-history)). The installed version is 2.1.333.
- `ANTHROPIC_DEFAULT_FABLE_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, and `ANTHROPIC_DEFAULT_HAIKU_MODEL` set the model of each alias ([environment variables](https://code.claude.com/docs/en/model-config#environment-variables)).

Flags ([CLI reference](https://code.claude.com/docs/en/cli-reference)):

- `--model` "Sets the model for the current session with a model alias such as `sonnet`, `opus`, `haiku`, or `fable`, or a model's full name."
- Claude Code does not refuse a mistyped `--model` value at the start. "The session starts, and the first request produces" an error ([setting your model](https://code.claude.com/docs/en/model-config#setting-your-model)).
- `--effort` takes "`low`, `medium`, `high`, `xhigh`, `max`, or `ultracode`. Available levels depend on the model."
- "If you set a level the active model does not support, Claude Code falls back to the highest supported level at or below the one you set." ([adjust effort level](https://code.claude.com/docs/en/model-config#adjust-effort-level)).

The order of effort sources is: the `CLAUDE_CODE_EFFORT_LEVEL` environment variable, a level that a person picks in the session, `--effort`, the settings, and then the model default. Bell Labs does not set `CLAUDE_CODE_EFFORT_LEVEL` (a search of `bell-labs/` found no match). The user settings set `effortLevel` and per-model `modelSettings` entries (`claude/.claude/settings.json:97-107`). But the docs say that a top-level `effortLevel` in the user settings does not apply to Opus 5.5 and to later models. Inference: thus Linus must pass `--effort` on each spawn, or a Ken on a newer model starts at the default of that model.

Lists of models in Claude Code:

- No `claude` subcommand lists models ([CLI reference](https://code.claude.com/docs/en/cli-reference)). `/model` opens a picker, and `/status` shows the model of the session ([commands](https://code.claude.com/docs/en/commands), [checking your current model](https://code.claude.com/docs/en/model-config#checking-your-current-model)).
- The Claude Agent SDK has `supportedModels()`, which "Returns available models with display info" ([Agent SDK reference](https://code.claude.com/docs/en/agent-sdk/typescript)). Each `ModelInfo` has `value`, `resolvedModel`, `supportsEffort`, and `supportedEffortLevels`. `resolvedModel` is "The model ID that this entry's `value` resolves to, such as `claude-sonnet-5-5` for the `sonnet` alias entry." `supportedEffortLevels` gives the "Effort levels this model accepts". This research did not run it.
- For an LLM gateway only, `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1` fills the picker from the `/v1/models` endpoint of the gateway ([add a custom model option](https://code.claude.com/docs/en/model-config#add-a-custom-model-option)).

What a session knows:

- The docs do not say that the system prompt lists the models that exist. They say that "environment details such as the working directory, platform, shell, and OS version" come in the conversation ([modifying system prompts](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts)).
- For subagents, "On an Agent tool call, the parameter takes a model alias, not a full model ID or `inherit`." The aliases are "`sonnet`, `opus`, `haiku`, or `fable`" ([choose a model](https://code.claude.com/docs/en/sub-agents#choose-a-model)).
- Observation, not a documented interface: in this research session (a Claude Code 2.1.333 subagent), the environment block named the model and the model ID of the session. The schema of the `Agent` tool listed `sonnet`, `opus`, `haiku`, and `fable` as the values of its `model` parameter.

Fable in a Ken pane:

- "In interactive sessions, Claude Code can show a Fable usage-credits consent prompt." Also: "The mid-session prompt waits until you answer." In `-p` mode, "Claude Code never asks for consent" and bills usage credits ([Fable and usage credits](https://code.claude.com/docs/en/model-config#fable-and-usage-credits)).
- "**Fable models and Opus 5.5**: biology-flagged requests re-run on Opus 5, and cybersecurity-flagged requests re-run on Opus 4.8." ([automatic model fallback](https://code.claude.com/docs/en/model-config#automatic-model-fallback)).

### The Anthropic API

The Models API ([Models API reference](https://platform.claude.com/docs/en/api/models)):

- `GET /v1/models` lists models. "More recently released models are listed first." The `lifecycle` filter defaults to `active` and `deprecated` models.
- Each entry has `id`, `display_name`, `created_at`, `lifecycle`, `line`, `max_input_tokens`, `max_tokens`, and `capabilities`.
- `capabilities.effort` has a `supported` field for `low`, `medium`, `high`, `xhigh`, and `max`. For example, `xhigh` gives "Whether the model supports xhigh effort level."
- `line` names the model line. The values are `haiku`, `sonnet`, `opus`, `fable`, and `mythos`. The reference says that Anthropic can add more lines, and "do not infer a line from the `id`."
- `GET /v1/models/{model_id}` can "resolve a model alias to a model ID". But "Every Claude model ID is a pinned snapshot, including the dateless IDs used from the 4.6 generation on" ([models overview](https://platform.claude.com/docs/en/about-claude/models/overview)). The API aliases exist only for models before the 4.6 generation ([model IDs and versions](https://platform.claude.com/docs/en/about-claude/models/model-ids-and-versions)).
- Each request must have an `x-api-key` header.

Inference: the response has no price field and no rank field. Thus `line` and `created_at` give the newest model of each line, but the API does not give the order of the tiers. The order comes from the docs prose quoted in "Conclusion".

### Pi

The commands (`<pi>/docs/cli.md:65-76`):

- `--list-models [search]` "Lists available models, optionally filtered by a fuzzy search, then exits."
- `--model <pattern>` "Selects by exact ID or fuzzy ID/name match. It accepts `provider/id` and an optional `:<thinking>` suffix."
- `--thinking <level>` "Sets `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`. It overrides a `--model` suffix and is clamped to the model's capabilities."
- `/model` "shows models whose providers have usable authentication" (`<pi>/docs/models.md:29`).

The local output of `pi --list-models claude`:

- The only provider with Claude models is `cliproxy-anthropic`. Its rows include `claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-opus-5-5`, and `claude-fable-5-2`, and older models.
- The columns are `provider`, `model`, `context`, `max-out`, `thinking` (yes or no), and `images`. The output shows no effort levels and no prices.
- The `cliproxy-anthropic` provider comes from a Pi extension, `~/.pi/agent/extensions/cliproxy-provider.ts`. The file is a link to `~/.local/share/llm-capabilities/src/adapters/pi/cliproxy-provider.ts`. At run time it reads the models and their reasoning levels from `GET /v1/models` of a local proxy. It sets each cost to zero (lines 7-17).

How Pi resolves a fuzzy pattern (`<pi>/dist/core/model-resolver.js:206-213`):

- Pi prefers an ID without a date suffix, then the first ID in a descending string sort.
- This research ran a simulation of that sort over the listed IDs. It gave `haiku` to `claude-haiku-5-5`, `sonnet` to `claude-sonnet-5-5`, `opus` to `claude-opus-5-5`, and `fable` to `claude-fable-5-2`.
- Inference: a string sort puts `claude-opus-9` before `claude-opus-10`. The simulation showed this. Thus a pattern such as `opus` can select an older model after a two-digit version.

How Pi maps `--thinking` to Anthropic effort:

- A level in the `thinkingLevelMap` of the model goes to the API as written. Without a map entry, `minimal` and `low` become `low`, `medium` becomes `medium`, and `high`, `xhigh`, and `max` become `high` (`<pi-ai>/dist/api/anthropic-messages.js:819-837`).
- "`xhigh` and `max` are opt-in: Pi offers them only when the map gives them a string, which must be a value the provider accepts." (`<pi>/docs/models.md:126`).
- The bundled catalog maps `xhigh` and `max` for the current Claude models. It hides `off` for Claude Opus 5.5, Claude Sonnet 5.5, and Claude Fable 5.2 (`<pi-ai>/dist/providers/data/anthropic.json`). A level `off` that is not hidden sends `thinking: {type: "disabled"}` (`anthropic-messages.js:1072-1076`). Claude Opus 5.5 rejects that with a 400 error "at every effort level" ([effort](https://platform.claude.com/docs/en/build-with-claude/effort#recommended-effort-levels)). For the `cliproxy-anthropic` provider, the map comes from the proxy, not from this catalog.
- The RPC mode of Pi has `get_available_models`, which returns model objects with `cost`, and `get_available_thinking_levels`, which lists "the thinking levels supported by the current model" (`<pi>/docs/rpc-commands.md:252-311` and `836-838`). This research did not run the RPC mode.

Bell Labs gives `--effort` to Claude Code as `--effort` and to Pi as `--thinking` (`bell-labs/lib/sessions.ts:205` and `215`). Inference: the levels that `--effort` and `--thinking` each accept, and that the Claude models support, are `low`, `medium`, `high`, `xhigh`, and `max`. The rubric must use only these levels.

## Recommended rubric for Linus

Each rule below has its basis. "Source" means that a quote above supports the rule directly. "Inference" means that this note derived the rule.

### How to write the rule

1. Name a tier with its alias: `haiku`, `sonnet`, `opus`, or `fable`. Do not write a model ID, a price, or a benchmark number in the prompt. Basis: source for the aliases, inference for the ban.
2. Pass `--effort` on each spawn. Basis: source ("Set effort explicitly"), and the defaults of Claude Code differ from the defaults of the API.
3. Use only the levels `low`, `medium`, `high`, `xhigh`, and `max`. Claude Code and Pi clamp a level that a model does not accept. Basis: source.
4. Write the alias and the effort in the `Harness` line of the brief. Write the model ID that the session reports into the report of the lane. Basis: inference. A respawn after a release can get a newer model under the same alias.
5. Write a rung as `<tier>:<effort>`, for example `opus:high`. Basis: inference. Pi accepts this form as a `--model` suffix, and Bell Labs can split it for Claude Code.

### The discovery step

At the start of a session, Linus finds out which tiers resolve, and puts the result in the digest. Basis: inference, from the facts in "Question 2".

- Claude harness: add a `bell-labs models` command that calls `supportedModels()` of the Claude Agent SDK. It prints `value`, `resolvedModel`, and `supportedEffortLevels` for each alias. This command does not exist yet, and Bell Labs has no Agent SDK dependency today. Until it exists, rely on the aliases and the clamp. If the first request of a Ken fails on the model, the tier is not available.
- Pi harness: run `pi --list-models <alias>` for each alias. A tier with no row is not available on Pi.
- Remove a tier that does not resolve from the ladder for that session.
- With an API key, `GET /v1/models` gives the same facts for the API: the newest model of each `line`, and its `capabilities.effort`.

### The entry rung

Linus selects the first rung from the traits of the issue. The risk list (database, security, concurrency) is the current Bell Labs rule (`linus-torvalds.md:48`), not a source fact.

| Trait of the issue | First rung | Basis |
| --- | --- | --- |
| Mechanical change with a full specification, and a test or a linter catches each error. Examples: a rename, a version bump, a configuration value. | `haiku:medium` | Source: "High-volume work with outputs you can check" and "Try Claude Haiku 5.5 first", and Haiku "**Start with `medium`** for most work, including agentic coding." Inference: a Ken lane is not high-volume work, so use this rung only when a check exists. |
| Well-specified change in one module, with tests, in a short run. | `sonnet:medium` | Source: Sonnet "start with `medium` for well-specified tasks", and Claude Code `medium` for "day-to-day engineering work with a clear scope". |
| Bug fix in current code, edge cases likely, or a longer well-specified task. | `sonnet:high` | Source: Sonnet "move to `high` for harder or longer ones", and Claude Code `high` for "fixing a bug in an existing codebase". |
| An ordinary issue that fits no lower row, or a change across modules. This is the default. | `opus:medium` | Source: "For most agent workloads, start with Claude Opus 5.5 at its default effort (`medium`)." |
| A change in a risk area: a database, security, concurrency, a public API, or a data migration. | `opus:high` | Source: Claude Code `high` for "Work where verification matters or edge cases are likely". Inference: the risk areas come from Bell Labs. |
| A multi-hour lane, a large refactor, or complex systems work. | `opus:high` | Source: Opus for "Multihour autonomous coding agents, large-scale refactoring, complex systems engineering". The Opus guide keeps `xhigh` for a measured quality gain. |
| An open-ended task: the cause is unknown, an architecture decision, research, or work "larger than a single sitting". | `fable:high` | Source: Fable for "root-cause investigations, outage debugging, and architecture decisions", and Fable "Start with `high`". Inference: Ken runs unattended, and Fable "is more likely to stop early at lower effort levels". |

When the user says that a task is difficult, start one rung higher, and write the reason in the brief. Basis: the current Bell Labs rule.

Do not use `max` as a rung. Use it only when the user orders it, for example for a security audit lane. Basis: source ("Reserve `max` for measuring the model’s ceiling", and `max` "is prone to overthinking").

### The escalation ladder

The rungs, from low to high:

1. `haiku:medium`
2. `sonnet:medium`
3. `sonnet:high`
4. `opus:medium`
5. `opus:high`
6. `opus:xhigh`
7. `fable:high`
8. `fable:xhigh`

The basis for the order:

- The order of the tiers is a source fact: "From lowest to highest cost and capability".
- The step rule is a source fact: "If you lowered effort, restore it". If not, "try the next tier up at its default effort".
- The step to Fable is a source fact: "If your evals at `xhigh` or `max` effort still fall short on demanding reasoning or long-horizon agentic work, move to Claude Fable 5.2".
- The place of `opus:medium` above `sonnet:high` is an inference from the measured scores (87.6% for Sonnet at `high`, 92.8% for Opus at `medium`).
- The start effort for each tier is an inference. It uses the API guidance (`medium` for Sonnet on well-specified agentic work, `medium` for Opus, `high` for Fable), not the Claude Code defaults.

The rules for a step:

1. One step is the next rung. Skip a rung whose tier did not resolve. Basis: inference.
2. Before a step, read the open findings. If they show a gap in the brief, such as an absent decision or an unclear scope, correct the brief and keep the rung. Basis: inference. The docs name "a failure signal" as a condition of the re-run policy. A review finding that comes from the brief is not a signal about the model.
3. After 2 failed review rounds, move one rung higher. Basis: the current Bell Labs rule. The docs do not give a number of rounds.
4. After a failed round on the top rung, make a card with the open findings. Basis: the current Bell Labs rule.

### Draft text for the prompt

This draft is an inference. It replaces the model sentence of step 5 and the escalation sentence of `needs-decision:` in `linus-torvalds.md`.

```markdown
5. Select the harness, the tier, and the effort. Name the tier with its alias: `haiku`, `sonnet`, `opus`, or `fable`. Never write a model ID. Always pass `--effort` with the level of the rung. Use `max` only on an order of the user.
   - The ladder, from low to high: `haiku:medium`, `sonnet:medium`, `sonnet:high`, `opus:medium`, `opus:high`, `opus:xhigh`, `fable:high`, `fable:xhigh`. Skip a tier that the discovery at the start of the session did not find.
   - Start at `opus:medium`. For a well-specified change with tests, select `sonnet:medium`, or `sonnet:high` for a bug fix. Select `haiku:medium` only for a mechanical change that a test catches.
   - Select `opus:high` for a database, security, concurrency, a public API, a data migration, or a multi-hour lane. Select `fable:high` when the cause is unknown, for an architecture decision, or for research.
   - When the user says that a task is difficult, start one rung higher, and write the reason in the brief.

(needs-decision) After 2 failed review rounds, read the findings. If a finding shows a gap in the brief, correct the brief. If not, move one rung higher on the ladder. Write the new rung and the reason into the `Harness` line of the brief.
```

## Open questions

1. The default rung. The platform docs start most work on Opus, and the Claude Code cost page starts most coding on Sonnet. This note recommends `opus:medium` as the default. The platform docs measure cost per solved task, and in Bell Labs a failure costs a review round. The user must decide.
2. Fable on the plan of the user. If the plan bills Fable to usage credits, a Ken pane can show the consent prompt, and "The mid-session prompt waits until you answer." Nobody answers in a Ken pane. Do a test of one Fable spawn before `fable` goes on the ladder.
3. The cost of `supportedModels()`. This research did not run it. It is not known if the call sends a billed model request. Do a test before `bell-labs models` uses it.
4. The plan limits. The docs that this note read do not say how each tier draws on the usage limits of a Claude plan. The docs mention a usage limit message that is specific to Opus ([costs](https://code.claude.com/docs/en/costs)).
5. The meaning of a level after a release. The rubric survives a release, but a level can mean a different amount of work on the new model. The docs say: "Run an effort sweep on your own evals rather than carrying settings over". Bell Labs has no eval. One option is to record the rung, the review rounds, and the result of each lane, as the docs advise: "Record cost per task beside the score."
6. A policy of low effort first. The docs measured that `low` with failures re-run at `high` costs less than all tasks at `high`, when a failure signal exists. Bell Labs has a failure signal (the review). The user can decide to start a lane with tests one effort level lower, and go to `high` after the first failed round.
7. The fuzzy sort of Pi. After a two-digit version, `--model opus` in Pi can select an older model. This is an inference from the source of Pi 1.7.0. A full ID from the discovery step prevents it.
8. Safety fallback. On Fable and Opus 5.5, a cybersecurity-flagged request re-runs on Opus 4.8 in Claude Code. A security lane can thus run on an older model than its rung says.
