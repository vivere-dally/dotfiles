---
name: viv-research
description: Investigate a question against high-trust primary sources and capture the findings. Use when the user wants a topic researched, docs or API facts gathered, reading legwork delegated to a background agent, or a deep dive across many angles distilled into one page.
---

Select the mode from the request:

- **Single**: one question with one answer. Do the "Single question" section.
- **Fan-out**: a deep dive, a comparison, or a question with distinct angles that agents can read in parallel. Do the "Fan-out" section.

## Single question

{{delegate}}

The job:

1. Investigate the question against **primary sources** (official docs, source code, specs, first-party APIs), not a secondary write-up of them. Follow every claim back to the source that owns it.
2. Write the findings to a single Markdown file, citing each claim's source.
3. Save it where the repo already keeps such notes, and match the existing convention. If there is none, put it somewhere sensible and say where.

## Fan-out

The findings files are raw material for agents. The user reads one page and one reply.

1. Divide the question into angles that do not overlap. For each angle, write a brief: the goal of the user, the scope, the exclusions, and the oldest permitted source date.
2. For the angles, {{start_subagents}}. Tell each agent to use **primary sources** and to write its findings to `{{scratch_dir}}/research/<topic>/<angle>.md`. Each claim in the file must have a source and a date. Tell each agent to return a summary of 150 words or less.
3. Tell the user in one line which angles run. Then stay silent in the chat until the synthesis returns, also when one agent finishes.
4. When the last agent returns, {{synthesizer}}. Give it the goal of the user, the path of each findings file, and the files that the question is about. Tell it to do these steps:
   - Do a check of each claim against its cited source. Drop each finding that does not bear on the goal.
   - Name the points where the agents disagree or overreach.
   - Write `synthesis.md` and one HTML page next to the findings files, with the page shape below.
5. {{publish_page}}
6. Reply in 300 words or less. Give the conclusion, each decision that the user must make with a recommendation, and the page link. Name the findings files only as backup.

The page is one self-contained HTML file that opens from the disk. Its shape, from top to bottom:

- The conclusion, in two sentences.
- A diagram of the mechanism or of the proposed design, as inline SVG.
- A table of decisions. Each row gives a recommendation and its reason.
- The evidence that changes a decision. Each item gives its source.
- The open questions and the risks.
- The sources and the findings files, in a closed `<details>` element.
