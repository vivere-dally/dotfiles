#!/usr/bin/env node
// The account limits of each AI subscription: Claude, the z.ai GLM Coding Plan of pi, and agy.
//
//   usage: llm-usage limits [--json] [--watch [seconds]]

import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { fetchClaudeLimits } from './dashboard.mjs'

const run = promisify(execFile)

// The z.ai console reads this endpoint. z.ai does not document it, thus a change of it shows as an error row.
const ZAI_QUOTA_URL = 'https://api.z.ai/api/monitor/usage/quota/limit'
const ZAI_UNITS = { 1: 'day', 3: 'hour', 5: 'month', 6: 'week' }
const ZAI_KINDS = { CREDIT_LIMIT: '', TOKENS_LIMIT: ' tokens', TIME_LIMIT: ' tools' }

function windowName(unit, number) {
  const name = ZAI_UNITS[unit]
  if (!name) return `${number} × unit ${unit}`
  if (number === 1) return { day: 'Daily', hour: 'Hourly', week: 'Weekly', month: 'Monthly' }[name]
  return `${number}-${name}`
}

const isoOrNull = (value) => {
  const ms = typeof value === 'number' ? value : Date.parse(value ?? '')
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

export function parseZaiLimits(answer) {
  const limits = answer?.data?.limits
  if (!Array.isArray(limits)) throw new Error(`z.ai gave no limits: ${answer?.msg ?? 'unknown answer'}`)
  return limits
    .filter((limit) => Number.isFinite(limit?.percentage))
    .map((limit) => ({
      label: `${windowName(limit.unit, limit.number)}${ZAI_KINDS[limit.type] ?? ` ${limit.type}`}`,
      utilization: limit.percentage,
      resetsAt: isoOrNull(limit.nextResetTime),
    }))
}

/** The quota buckets of `agy usage --json`. With no bucket, the note of each group says why. */
export function parseAgyUsage(answer) {
  const groups = answer?.command?.data?.groups
  if (!Array.isArray(groups)) throw new Error('agy usage gave no quota groups')
  const windows = []
  const notes = []
  for (const group of groups) {
    const buckets = Array.isArray(group.buckets) ? group.buckets : []
    if (buckets.length === 0 && group.description) notes.push(`${group.name}: ${group.description}`)
    for (const bucket of buckets) {
      const used = Number.isFinite(bucket.usedFraction)
        ? bucket.usedFraction
        : Number.isFinite(bucket.remainingFraction)
          ? 1 - bucket.remainingFraction
          : undefined
      if (used === undefined) throw new Error(`unknown quota bucket in agy usage: ${JSON.stringify(bucket).slice(0, 200)}`)
      windows.push({
        label: `${group.name} · ${bucket.name ?? bucket.label ?? 'quota'}`,
        utilization: Math.round(used * 1000) / 10,
        resetsAt: isoOrNull(bucket.resetTime ?? bucket.resetsAt),
      })
    }
  }
  return { windows, note: notes.join(' ') || undefined }
}

async function zaiWindows() {
  const auth = JSON.parse(await readFile(join(homedir(), '.pi', 'agent', 'auth.json'), 'utf8'))
  const key = auth?.zai?.key
  if (!key) throw new Error('pi has no z.ai key in ~/.pi/agent/auth.json')
  // Refuse redirects so the key can only reach the z.ai host.
  const response = await fetch(ZAI_QUOTA_URL, { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(10_000) })
  if (!response.ok) throw new Error(`z.ai quota request failed with HTTP ${response.status}`)
  return { windows: parseZaiLimits(await response.json()) }
}

async function agyWindows() {
  const agy = join(homedir(), '.local', 'bin', 'agy')
  const { stdout } = await run(agy, ['usage', '--json'], { timeout: 20_000 })
  return parseAgyUsage(JSON.parse(stdout))
}

async function claudeWindows(nowMs) {
  const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  const { items, error } = await fetchClaudeLimits(configDir, nowMs)
  if (error) throw new Error(error)
  return { windows: items.map(({ label, utilization, resetsAt }) => ({ label, utilization, resetsAt: isoOrNull(resetsAt) })) }
}

const DEFAULT_SOURCES = { claude: claudeWindows, zai: zaiWindows, agy: agyWindows }

/** One row for each provider. A provider that fails gets its error, and the others still show. */
export async function collectLimits({ nowMs = Date.now(), ...sources } = {}) {
  const use = { ...DEFAULT_SOURCES, ...sources }
  const providers = [
    ['Claude', () => use.claude(nowMs)],
    ['z.ai', () => use.zai(nowMs)],
    ['agy', () => use.agy(nowMs)],
  ]
  return Promise.all(
    providers.map(async ([provider, read]) => {
      try {
        const { windows, items, note } = await read()
        return { provider, windows: windows ?? items ?? [], ...(note ? { note } : {}) }
      } catch (error) {
        return { provider, windows: [], error: error.message }
      }
    }),
  )
}

function untilReset(resetsAt, nowMs) {
  if (!resetsAt) return ''
  const minutes = Math.max(0, Math.round((Date.parse(resetsAt) - nowMs) / 60_000))
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  return `resets in ${days ? `${days}d ` : ''}${hours}h ${minutes % 60}m`
}

const bar = (percent) => {
  const filled = Math.round(Math.min(100, Math.max(0, percent)) / 10)
  return `${'█'.repeat(filled)}${'░'.repeat(10 - filled)}`
}

export function renderLimits(rows, nowMs = Date.now()) {
  const lines = []
  for (const row of rows) {
    if (row.windows.length === 0) {
      const text = row.error ? `error: ${row.error}` : (row.note ?? 'no quota data')
      lines.push(`${row.provider.padEnd(8)} ${text.length > 100 ? `${text.slice(0, 99)}…` : text}`)
      continue
    }
    for (const w of row.windows) {
      lines.push(`${row.provider.padEnd(8)} ${w.label.padEnd(22)} ${bar(w.utilization)} ${`${Math.round(w.utilization)}%`.padStart(4)}  ${untilReset(w.resetsAt, nowMs)}`)
    }
  }
  return lines.join('\n')
}

async function main(args) {
  const json = args.includes('--json')
  const watchAt = args.indexOf('--watch')
  const parsed = watchAt >= 0 ? Number(args[watchAt + 1]) : 0
  const every = watchAt >= 0 ? (Number.isFinite(parsed) && parsed > 0 ? parsed : 60) : 0
  do {
    const rows = await collectLimits()
    const nowMs = Date.now()
    if (json) console.log(JSON.stringify(rows.map((row) => ({ ...row, windows: row.windows.map((w) => ({ ...w, resetsIn: untilReset(w.resetsAt, nowMs) || null })) }))))
    else {
      if (every) process.stdout.write('\x1b[2J\x1b[H')
      console.log(renderLimits(rows))
      if (every) console.log(`\nUpdated ${new Date().toLocaleTimeString()}. Press Ctrl-C to close.`)
    }
    if (every) await new Promise((resolve) => setTimeout(resolve, every * 1000))
  } while (every)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) await main(process.argv.slice(2))
