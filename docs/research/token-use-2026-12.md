# Token use of Bell Labs, 2026-12-07 to 2026-12-14

This document records where the Claude tokens of one week went, and the possible improvements. No change is made yet.

## Method

- The data is the Claude Code transcripts in `~/.claude/projects`, for the 7 days before 2026-12-14 16:00 UTC.
- The script `tmp/claude/token-week.mjs` reads each transcript. It counts each API call one time, by its message id and request id.
- The script gives each session a role:
  - A session whose `agentName` is a lane is a lane session (Ken or Hipp).
  - A session whose `agentName` starts with `dijkstra` is a Dijkstra.
  - A session in a Bell Labs home folder is Linus.
  - A subagent gets its `agentType` from its `.meta.json` file, and the role of its parent session.
- The context of a call is its input, its cache read, and its cache write.
- Theo on Pi uses GLM, thus this data does not include it.
- `llm-usage dashboard 168` gives the same totals by project and model.

## Totals

| Kind | Tokens |
| --- | --- |
| Cache read | 17.65B |
| Cache write | 0.35B |
| Output | 0.07B |
| Input | 0.0002B |
| Total | 18.07B |

The cache reads are 97.7% of the tokens. Thus the cost is the number of calls multiplied by the context size of each call. The output and the reasoning effort are a small part.

The account limits on 2026-12-14 were 78% of "Weekly all" and 54% of "Weekly Fable".

## Tokens by role

| Role | Sessions | Calls | Tokens | Share | Mean context | Largest context |
| --- | --- | --- | --- | --- | --- | --- |
| Lane session (Ken or Hipp) | 258 | 33255 | 9.45B | 52.0% | 283K | 837K |
| Subagent `ken-thompson-review` | 354 | 13742 | 1.99B | 10.9% | 144K | 517K |
| Linus | 22 | 5729 | 1.64B | 9.0% | 286K | 702K |
| Dijkstra | 25 | 7197 | 1.56B | 8.6% | 217K | 644K |
| Subagent `richard-hipp` of a lane | 76 | 5936 | 1.43B | 7.9% | 240K | 775K |
| Subagent `michael-stonebraker` | 79 | 4209 | 0.74B | 4.1% | 174K | 613K |
| Subagent `michael-stonebraker-review` | 114 | 3275 | 0.42B | 2.3% | 126K | 344K |
| Subagent `theo-de-raadt` (the Claude fallback) | 128 | 2128 | 0.24B | 1.3% | 110K | 437K |
| Other | | | 0.70B | 3.9% | | |

## Context read per call, by context size

| Role | Below 100K | 100K to 200K | 200K to 300K | 300K to 400K | 400K or more |
| --- | --- | --- | --- | --- | --- |
| Lane session | 2% | 14% | 25% | 30% | 29% |
| Dijkstra | 6% | 23% | 30% | 28% | 12% |
| Linus | 2% | 14% | 21% | 27% | 37% |
| Subagent `ken-thompson-review` | 14% | 45% | 30% | 9% | 2% |
| Subagent `richard-hipp` | 4% | 18% | 24% | 22% | 32% |

A lane and a Dijkstra must restart at 40% of the context (`RESTART_PERCENT` in `bell-labs/lib/events.ts`). This analysis assumes a context window of 1M tokens, thus 40% is 400K. A lane session reached 837K.

## Findings

1. **Lanes ran past the restart point.** The calls at 400K or more are 29% of the lane tokens, about 2.7B. Until 2026-12-14, a Ken that stopped for its handover often wrote `parked:`, and no session restarted it. PR #19 fixed the words of that rule. This is the largest waste that a fix can remove.
2. **Dijkstra restarts at the same point as a Ken.** A Dijkstra keeps its state in its notes and its lane list, thus a fresh Dijkstra loses almost nothing. Each pass reads the full history of the session again. A lower limit only for Dijkstra, for example 15%, can decrease its tokens by about half. The change is one constant and a test.
3. **A Hipp subagent of a lane has no restart.** 32% of its tokens are at 400K or more. A subagent grows until its task ends.
4. **Linus restarts at 50%,** and 37% of its tokens are at 400K or more. Linus restarts only at a pause in the conversation, thus a lower limit costs continuity of the discussion with the user.

## Next steps

1. On about 2026-12-21, run `node tmp/claude/token-week.mjs` again. Make sure that the lane calls at 400K or more decreased after PR #19.
2. Then decide on a separate restart limit for Dijkstra.
3. Measure before you lower the limit of a Ken. A lower limit decreases the tokens, but each restart loses the working memory of the session.
