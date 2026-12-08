import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const script = join(import.meta.dirname, '..', 'scripts', 'go-cache-trim.sh')

// Each entry is [path, size, mtime in seconds].
async function makeCache(entries) {
  const dir = await mkdtemp(join(tmpdir(), 'go-cache-trim-'))
  await writeFile(join(dir, 'README'), 'x'.repeat(1000))
  await writeFile(join(dir, 'trim.txt'), 'x'.repeat(1000))
  for (const [path, size, mtime] of entries) {
    await mkdir(join(dir, path, '..'), { recursive: true })
    await writeFile(join(dir, path), 'x'.repeat(size))
    await utimes(join(dir, path), mtime, mtime)
  }
  return dir
}

async function files(dir) {
  return (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(dir.length + 1))
    .sort()
}

test('a cache at or under the limit keeps each entry', async () => {
  const dir = await makeCache([
    ['0a/old-a', 100, 1000],
    ['ff/new-d', 100, 2000],
  ])

  execFileSync('/bin/sh', [script, '200', dir])

  assert.deepEqual(await files(dir), ['0a/old-a', 'README', 'ff/new-d', 'trim.txt'])
})

test('a cache over the limit loses its least recently used entries until it fits, and README and trim.txt stay', async () => {
  const dir = await makeCache([
    ['ff/oldest-a', 100, 1000],
    ['0a/older-d', 100, 2000],
    ['0a/newer-a', 100, 3000],
    ['ff/newest-d', 100, 4000],
  ])

  execFileSync('/bin/sh', [script, '250', dir])

  assert.deepEqual(await files(dir), ['0a/newer-a', 'README', 'ff/newest-d', 'trim.txt'])
})

test('a cache directory that does not exist is not an error', () => {
  execFileSync('/bin/sh', [script, '0', join(tmpdir(), 'go-cache-trim-missing')])
})
