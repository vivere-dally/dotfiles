import assert from 'node:assert/strict'
import test from 'node:test'

import { collectLimits, parseAgyUsage, parseZaiLimits, renderLimits } from '../.local/lib/llm-usage/limits.mjs'

const HOUR = 3_600_000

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
