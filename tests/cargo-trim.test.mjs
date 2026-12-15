import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const command = join(import.meta.dirname, '..', '.local', 'bin', 'cargo-trim')

// A crate with a feature: each feature set is its own build variant of the same units.
async function crate(t) {
  const dir = await mkdtemp(join(tmpdir(), 'cargo-trim-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'src'))
  await writeFile(join(dir, 'Cargo.toml'), '[package]\nname = "probe"\nversion = "0.1.0"\nedition = "2021"\n\n[features]\nx = []\n')
  await writeFile(join(dir, 'src', 'main.rs'), 'fn main() {}\n')
  return dir
}

const cargo = (dir, ...args) => {
  const r = spawnSync('cargo', ['build', ...args], { cwd: dir, encoding: 'utf8', timeout: 120_000 })
  assert.equal(r.status, 0, r.stderr)
  return r.stderr
}
const trim = (...args) => spawnSync(command, args, { encoding: 'utf8', timeout: 60_000 })
const variants = (dir) => readdirSync(join(dir, 'target', 'debug', 'build', 'probe')).sort()

test('removes the build variants that no build read since the run before, and keeps the variant in use', async (t) => {
  const dir = await crate(t)
  cargo(dir, '--features', 'x')
  const withX = variants(dir)
  cargo(dir)
  const all = variants(dir)
  const inUse = all.filter((v) => !withX.includes(v))
  assert.ok(inUse.length > 0)

  const first = trim('--min-hours', '0', dir)
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, /armed/)
  assert.deepEqual(variants(dir), all)

  cargo(dir)
  const second = trim('--min-hours', '0', dir)
  assert.equal(second.status, 0, second.stderr)
  assert.match(second.stdout, /removed \d+ unused build/)
  assert.deepEqual(variants(dir), inUse)
  assert.doesNotMatch(cargo(dir), /Compiling/)
})

test('a dry run removes nothing and does not arm', async (t) => {
  const dir = await crate(t)
  cargo(dir)
  const result = trim('--dry-run', '--min-hours', '0', dir)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /dry run/)
  assert.equal(existsSync(join(dir, 'target', 'debug', '.cargo-trim-stamp')), false)
})

test('skips a target while a cargo build holds its lock', async (t) => {
  const dir = await crate(t)
  cargo(dir)
  const lock = join(dir, 'target', 'debug', '.cargo-build-lock')
  const holder = spawn('python3', ['-c', 'import fcntl, sys, time; f = open(sys.argv[1]); fcntl.flock(f, fcntl.LOCK_EX); print("locked", flush=True); time.sleep(30)', lock])
  t.after(() => holder.kill())
  await new Promise((ok) => holder.stdout.once('data', ok))

  const result = trim('--min-hours', '0', dir)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /skipped: a cargo build holds the lock/)
  assert.equal(existsSync(join(dir, 'target', 'debug', '.cargo-trim-stamp')), false)
})

test('refuses a path with no cargo target folder', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cargo-trim-empty-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const result = trim(dir)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /has no target folder/)
})
