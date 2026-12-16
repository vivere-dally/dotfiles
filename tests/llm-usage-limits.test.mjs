import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { collectLimits, parseAgyUsage, parseZaiLimits, renderLimits } from '../.local/lib/llm-usage/limits.mjs'

const run = promisify(execFile)
const LIMITS_PATH = fileURLToPath(new URL('../.local/lib/llm-usage/limits.mjs', import.meta.url))
const BIN_PATH = fileURLToPath(new URL('../.local/bin/llm-usage', import.meta.url))
const HOUR = 3_600_000

function isolatedEnv(root, extra = {}) {
  const env = {
    ...process.env,
    HOME: root,
    XDG_CACHE_HOME: join(root, 'cache'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    ...extra,
  }
  delete env.CLAUDE_SECURESTORAGE_CONFIG_DIR
  return env
}

test('reads the z.ai credit windows as used percents, with the window from unit and number', () => {
  const windows = parseZaiLimits({
    code: 200,
    data: {
      limits: [
        { type: 'CREDIT_LIMIT', unit: 3, number: 5, percentage: 63, nextResetTime: 1797454379622 },
        { type: 'CREDIT_LIMIT', unit: 6, number: 1, percentage: 70, nextResetTime: 1797949928999 },
      ],
    },
  })
  assert.deepEqual(windows, [
    { label: '5-hour', utilization: 63, resetsAt: new Date(1797454379622).toISOString() },
    { label: 'Weekly', utilization: 70, resetsAt: new Date(1797949928999).toISOString() },
  ])
})

test('reads the older z.ai token and time windows', () => {
  const windows = parseZaiLimits({
    data: {
      limits: [
        { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 12, nextResetTime: 1 },
        { type: 'TIME_LIMIT', unit: 5, number: 1, percentage: 40 },
      ],
    },
  })
  assert.deepEqual(windows.map((w) => [w.label, w.utilization]), [['5-hour tokens', 12], ['Monthly tools', 40]])
})

test('a z.ai answer with no limits is an error, not an empty success', () => {
  assert.throws(() => parseZaiLimits({ code: 500, msg: 'no coding plan' }), /no coding plan/)
})

test('agy with no quota buckets gives no windows and the note of the account', () => {
  const answer = {
    command: {
      name: 'usage',
      data: { groups: [{ name: 'Gemini Models', description: 'Contact your administrator for usage details.', buckets: [] }] },
    },
  }
  assert.deepEqual(parseAgyUsage(answer), { windows: [], note: 'Gemini Models: Contact your administrator for usage details.' })
})

test('agy quota buckets become windows, from a used or a remaining fraction', () => {
  const answer = {
    command: {
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { name: 'Daily', usedFraction: 0.25, resetTime: '2026-12-17T00:00:00Z' },
              { name: 'Weekly', remainingFraction: 0.9 },
            ],
          },
        ],
      },
    },
  }
  assert.deepEqual(parseAgyUsage(answer).windows, [
    { label: 'Gemini Models · Daily', utilization: 25, resetsAt: '2026-12-17T00:00:00.000Z' },
    { label: 'Gemini Models · Weekly', utilization: 10, resetsAt: null },
  ])
})

test('an agy bucket with no fraction that the parser knows is an error, not a guess', () => {
  const answer = { command: { data: { groups: [{ name: 'G', buckets: [{ name: 'X', level: 'high' }] }] } } }
  assert.throws(() => parseAgyUsage(answer), /unknown quota bucket/)
})

test('one provider that fails does not hide the others', async () => {
  const rows = await collectLimits({
    nowMs: 0,
    claude: async () => ({ items: [{ kind: 'session', label: 'Current 5-hour', utilization: 9, resetsAt: null }], error: null }),
    zai: async () => {
      throw new Error('HTTP 401')
    },
    agy: async () => ({ windows: [], note: 'no quota yet' }),
  })
  assert.deepEqual(
    rows.map((r) => [r.provider, r.windows.length, r.error ?? r.note ?? null]),
    [
      ['Claude', 1, null],
      ['z.ai', 0, 'HTTP 401'],
      ['agy', 0, 'no quota yet'],
    ],
  )
})

test('the text view gives one line for each window, with the time until its reset', () => {
  const nowMs = Date.parse('2026-12-16T12:00:00Z')
  const text = renderLimits(
    [
      { provider: 'z.ai', windows: [{ label: '5-hour', utilization: 63, resetsAt: new Date(nowMs + 2 * HOUR + 15 * 60_000).toISOString() }] },
      { provider: 'agy', windows: [], note: 'no quota yet' },
    ],
    nowMs,
  )
  assert.match(text, /z\.ai\s+5-hour\s+\S+\s+63%.*resets in 2h 15m/)
  assert.match(text, /agy\s+no quota yet/)
})

test('runs when launched through a symlinked path with a parent segment', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'llm-usage-limits-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const bin = join(root, 'bin')
  const lib = join(root, 'lib')
  await mkdir(bin, { recursive: true })
  await mkdir(lib, { recursive: true })
  await symlink(dirname(LIMITS_PATH), join(lib, 'llm-usage'))
  const linked = join(bin, '..', 'lib', 'llm-usage', 'limits.mjs')

  const { stdout } = await run(process.execPath, [linked, '--json'], {
    env: isolatedEnv(root),
    timeout: 10_000,
  })
  const rows = JSON.parse(stdout)
  assert.deepEqual(rows.map((r) => r.provider), ['Claude', 'z.ai', 'agy'])
})

test('reads Claude credentials from CLAUDE_CONFIG_DIR when the keychain has no entry', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'llm-usage-limits-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const claudeDir = join(root, 'claude')
  const cacheDir = join(root, 'cache')
  const token = 'test-oauth-token'
  const tokenHash = createHash('sha256').update(token).digest('hex').slice(0, 16)
  await mkdir(claudeDir, { recursive: true })
  await mkdir(join(cacheDir, 'llm-usage'), { recursive: true })
  await writeFile(join(claudeDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: token } }))
  await writeFile(
    join(cacheDir, 'llm-usage', 'claude-limits.json'),
    JSON.stringify({
      tokenHash,
      fetchedAt: Date.now(),
      items: [{ kind: 'session', label: 'Current 5-hour', utilization: 42, resetsAt: null }],
    }),
  )

  const { stdout } = await run(process.execPath, [LIMITS_PATH, '--json'], {
    env: isolatedEnv(root, { CLAUDE_CONFIG_DIR: claudeDir, XDG_CACHE_HOME: cacheDir }),
    timeout: 10_000,
  })
  const claude = JSON.parse(stdout).find((r) => r.provider === 'Claude')
  assert.equal(claude.error, undefined)
  assert.deepEqual(claude.windows, [{ label: 'Current 5-hour', utilization: 42, resetsAt: null, resetsIn: null }])
})

test('a non-positive --watch interval falls back to 60 seconds instead of spinning', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'llm-usage-limits-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const child = spawn(process.execPath, [LIMITS_PATH, '--json', '--watch', '-5'], {
    env: isolatedEnv(root),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  t.after(() => child.kill('SIGTERM'))

  const lines = await new Promise((resolve, reject) => {
    let buffer = ''
    const collected = []
    let settleTimer = null
    const hardTimer = setTimeout(() => {
      child.kill('SIGTERM')
      reject(new Error(`timed out waiting for first --watch output; got ${collected.length} lines`))
    }, 5_000)

    child.on('error', (error) => {
      clearTimeout(hardTimer)
      clearTimeout(settleTimer)
      reject(error)
    })
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      const parts = buffer.split('\n')
      buffer = parts.pop()
      for (const part of parts) {
        if (part.trim()) collected.push(part)
      }
      if (collected.length >= 2) {
        clearTimeout(hardTimer)
        clearTimeout(settleTimer)
        child.kill('SIGTERM')
        resolve(collected)
      } else if (collected.length === 1 && !settleTimer) {
        settleTimer = setTimeout(() => {
          clearTimeout(hardTimer)
          child.kill('SIGTERM')
          resolve(collected)
        }, 350)
      }
    })
  })

  assert.equal(lines.length, 1)
})

test('llm-usage limits finds node through NVM_DIR when PATH has only system directories', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'llm-usage-limits-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const nvmDir = join(root, '.nvm')
  await mkdir(nvmDir, { recursive: true })
  await writeFile(
    join(nvmDir, 'nvm.sh'),
    'nvm() { if [[ $1 == which && $2 == default ]]; then printf "%s\\n" "$TEST_NODE"; fi; }\n',
  )

  const { stdout } = await run(BIN_PATH, ['limits', '--json'], {
    env: isolatedEnv(root, {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      NVM_DIR: nvmDir,
      TEST_NODE: process.execPath,
    }),
    timeout: 10_000,
  })
  const rows = JSON.parse(stdout)
  assert.deepEqual(rows.map((r) => r.provider), ['Claude', 'z.ai', 'agy'])
})
