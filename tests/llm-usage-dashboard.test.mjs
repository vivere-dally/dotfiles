import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { collectBellLabsUsage, collectClaudeUsage, parseClaudeLimits } from '../.local/lib/llm-usage/dashboard.mjs'

function entry({ id, request, timestamp, cwd, model, effort, usage }) {
  return JSON.stringify({
    type: 'assistant',
    requestId: request,
    timestamp,
    cwd,
    effort,
    message: { id, model, usage },
  })
}

test('groups Claude usage by project, model, and reasoning level', async () => {
  const root = await mkdtemp(join(tmpdir(), 'llm-usage-'))
  const session = join(root, 'project', 'session', 'subagents')
  await mkdir(session, { recursive: true })
  const nowMs = Date.now()
  const recent = new Date(nowMs - 60_000).toISOString()
  const old = new Date(nowMs - 6 * 60 * 60 * 1000).toISOString()
  const opus = entry({
    id: 'message-opus',
    request: 'request-opus',
    timestamp: recent,
    cwd: '/work/alpha',
    model: 'claude-opus-5',
    effort: 'high',
    usage: { input_tokens: 2, cache_creation_input_tokens: 3, cache_read_input_tokens: 100, output_tokens: 5 },
  })
  const fable = entry({
    id: 'message-fable',
    request: 'request-fable',
    timestamp: recent,
    cwd: '/work/alpha',
    model: 'claude-fable-5-1',
    effort: 'xhigh',
    usage: { input_tokens: 1, cache_creation_input_tokens: 4, cache_read_input_tokens: 40, output_tokens: 10 },
  })
  const excluded = entry({
    id: 'message-old',
    request: 'request-old',
    timestamp: old,
    cwd: '/work/beta',
    model: 'claude-opus-5',
    effort: 'medium',
    usage: { input_tokens: 100, output_tokens: 100 },
  })
  await writeFile(join(session, 'agent.jsonl'), `${opus}\n${opus}\n${fable}\n${excluded}\n`)

  const report = await collectClaudeUsage({
    projectsDir: root,
    sinceMs: nowMs - 5 * 60 * 60 * 1000,
    untilMs: nowMs,
  })

  assert.equal(report.projects.length, 1)
  assert.equal(report.projects[0].path, '/work/alpha')
  assert.deepEqual(report.projects[0].models.map(({ model, reasoning }) => [model, reasoning]), [
    ['claude-opus-5', 'high'],
    ['claude-fable-5-1', 'xhigh'],
  ])
  assert.deepEqual(report.totals, {
    input: 3,
    cacheCreation: 7,
    cacheRead: 140,
    output: 15,
    total: 165,
  })
})

test('reads current and model-specific limit windows', () => {
  const limits = parseClaudeLimits({
    limits: [
      { kind: 'session', percent: 42, resets_at: '2026-09-21T17:00:00Z' },
      { kind: 'weekly_all', percent: 31, resets_at: '2026-09-25T17:00:00Z' },
      {
        kind: 'weekly_scoped',
        percent: 73,
        resets_at: '2026-09-25T17:00:00Z',
        scope: { model: { display_name: 'Fable' } },
      },
    ],
  })

  assert.deepEqual(limits.map(({ label, utilization }) => [label, utilization]), [
    ['Current 5-hour', 42],
    ['Weekly all', 31],
    ['Weekly Fable', 73],
  ])
})

function prompt(text, cwd) {
  return JSON.stringify({ type: 'user', cwd, timestamp: new Date().toISOString(), message: { role: 'user', content: text } })
}

function piSession(cwd, parentSession) {
  return JSON.stringify({ type: 'session', cwd, timestamp: new Date().toISOString(), ...(parentSession ? { parentSession } : {}) })
}

function piPrompt(text) {
  return JSON.stringify({ type: 'message', timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'text', text }] } })
}

function piTurn(id, timestamp, usage) {
  return JSON.stringify({
    type: 'message',
    timestamp,
    message: { role: 'assistant', provider: 'zai', model: 'glm-5.4', thinkingLevel: 'high', responseId: id, usage },
  })
}

test('groups Bell Labs usage of Claude and Pi by home, role, lane, and agent, and leaves other projects out', async () => {
  const root = await mkdtemp(join(tmpdir(), 'llm-usage-bell-labs-'))
  const home = join(root, 'repos', 'work')
  const clone = join(home, 'api-eddard-stark')
  await mkdir(join(home, '.bell-labs', 'lanes'), { recursive: true })
  await mkdir(clone, { recursive: true })
  const claude = join(root, 'claude')
  const pi = join(root, 'pi')
  await mkdir(join(claude, 'home', 'ken-session', 'subagents'), { recursive: true })
  const runId = 'f487b0a2-3dd5-4c98-b4bf-09657d1a907c'
  await mkdir(join(pi, 'clone', 'pi-ken', runId, 'run-0'), { recursive: true })
  const nowMs = Date.now()
  const recent = new Date(nowMs - 60_000).toISOString()
  const usage = (n) => ({ input_tokens: n, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 })
  const turn = (id, cwd, n) => entry({ id, request: `r-${id}`, timestamp: recent, cwd, model: 'claude-opus-5', effort: 'high', usage: usage(n) })

  await writeFile(join(claude, 'home', 'linus.jsonl'), `${prompt('What merged today?', home)}\n${turn('l1', home, 10)}\n`)
  await writeFile(join(claude, 'home', 'dijkstra.jsonl'), `${prompt('/color purple', home)}\n${prompt('You are dijkstra-1. Read your lane list at x and start your pass.', home)}\n${turn('d1', home, 20)}\n`)
  await writeFile(join(claude, 'home', 'ken-session.jsonl'), `${prompt('You are the Ken of lane api-264. Read your brief at x.', clone)}\n${turn('k1', clone, 30)}\n`)
  await writeFile(join(claude, 'home', 'ken-session', 'subagents', 'agent-a.jsonl'), `${prompt('Write the tests of the lane.', clone)}\n${turn('h1', clone, 5)}\n`)
  await writeFile(join(claude, 'home', 'ken-session', 'subagents', 'agent-a.meta.json'), JSON.stringify({ agentType: 'michael-stonebraker' }))
  await writeFile(join(claude, 'home', 'hipp.jsonl'), `${prompt('You are the Hipp of lane api-pass. Read your brief at x.', clone)}\n${turn('hp1', clone, 7)}\n`)
  await writeFile(join(claude, 'home', 'other.jsonl'), `${prompt('Fix the bug.', '/elsewhere')}\n${turn('o1', '/elsewhere', 99)}\n`)
  const piParent = join(pi, 'clone', 'pi-ken.jsonl')
  const launched = JSON.stringify({ type: 'message', message: { role: 'toolResult', toolName: 'subagent', content: [{ type: 'text', text: `Async: ken-thompson-review [${runId}]` }] } })
  await writeFile(piParent, `${piSession(clone)}\n${piPrompt('You are the Ken of lane B-02. Read your brief at x.')}\n${launched}\n${piTurn('p1', recent, { input: 40, output: 2, cacheRead: 100, cacheWrite: 0 })}\n`)
  await writeFile(join(pi, 'clone', 'pi-ken', runId, 'run-0', 'session.jsonl'), `${piSession(clone, piParent)}\n${piPrompt('Review the PR.')}\n${piTurn('p2', recent, { input: 8, output: 0, cacheRead: 0, cacheWrite: 0 })}\n`)
  await writeFile(join(pi, 'clone', 'theo.jsonl'), `${piSession(clone)}\n${piPrompt('Do the security review of lane B-02, for the issue 7.')}\n${piTurn('p3', recent, { input: 3, output: 0, cacheRead: 0, cacheWrite: 0 })}\n`)

  const report = await collectBellLabsUsage({ claudeDir: claude, piDir: pi, sinceMs: nowMs - 60 * 60 * 1000, untilMs: nowMs })

  assert.equal(report.totals.total, 10 + 20 + 30 + 5 + 7 + 142 + 8 + 3)
  assert.equal(report.homes.length, 1)
  assert.equal(report.homes[0].path, home)
  assert.deepEqual(
    report.homes[0].roles.map((role) => [role.role, role.tokens.total, role.sessions.map((s) => [s.id, s.tokens.total])]),
    [
      ['linus', 10, [['linus', 10]]],
      ['dijkstra', 20, [['dijkstra-1', 20]]],
      ['ken', 188, [['B-02', 153], ['api-264', 35]]],
      ['hipp', 7, [['api-pass', 7]]],
    ],
  )
  const agents = (session) => session.agents.map((agent) => [agent.name, agent.tokens.total])
  assert.deepEqual(agents(report.homes[0].roles[2].sessions[0]), [['ken', 142], ['ken-thompson-review', 8], ['theo-de-raadt', 3]])
  assert.deepEqual(agents(report.homes[0].roles[2].sessions[1]), [['ken', 30], ['michael-stonebraker', 5]])
  assert.deepEqual(report.homes[0].roles[2].sessions[0].agents[0].models.map((m) => [m.model, m.reasoning]), [['zai/glm-5.4', 'high']])
})
