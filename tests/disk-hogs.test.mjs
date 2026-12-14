import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const command = join(import.meta.dirname, '..', '.local', 'bin', 'disk-hogs')
const MiB = 1024 * 1024

const fill = (path, bytes) => writeFile(path, Buffer.alloc(bytes, 1))

async function tree(t) {
  const root = await mkdtemp(join(tmpdir(), 'disk-hogs-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'a', 'sub'), { recursive: true })
  await mkdir(join(root, 'b'))
  await fill(join(root, 'a', 'big'), 3 * MiB)
  await fill(join(root, 'a', 'sub', 'deep'), 2 * MiB)
  await fill(join(root, 'b', 'small'), 100 * 1024)
  await fill(join(root, 'c'), 2 * MiB)
  return root
}

const run = (...args) => spawnSync(command, args, { encoding: 'utf8', timeout: 60_000 })

// Each tree line is "<size> <percent>%  <indent><path>".
const lines = (stdout, root) =>
  stdout
    .split('\n')
    .filter((line) => line.includes(root))
    .filter((line) => !line.includes(' used of '))
    .map((line) => {
      const [, size, path] = line.match(/^\s*(\S+)\s+\S+% {2}(.*)$/)
      return { size, path: path.trimStart(), indent: path.length - path.trimStart().length }
    })

test('shows each path over the minimum as a tree, siblings largest first, with the sizes of the levels above the units', async (t) => {
  const root = await tree(t)
  const result = run('-m', '1M', '-d', '3', '-j', '2', root)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(lines(result.stdout, root), [
    { size: '7.1M', path: root, indent: 0 },
    { size: '5.0M', path: join(root, 'a'), indent: 2 },
    { size: '3.0M', path: join(root, 'a', 'big'), indent: 4 },
    { size: '2.0M', path: join(root, 'a', 'sub'), indent: 4 },
    { size: '2.0M', path: join(root, 'a', 'sub', 'deep'), indent: 6 },
    { size: '2.0M', path: join(root, 'c'), indent: 2 },
  ])
})

test('stops at the depth', async (t) => {
  const root = await tree(t)
  const result = run('-m', '1M', '-d', '1', root)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(
    lines(result.stdout, root).map((line) => line.path),
    [root, join(root, 'a'), join(root, 'c')],
  )
})

test('refuses a minimum size with no number', () => {
  const result = run('-m', 'G', '/tmp')
  assert.equal(result.status, 2)
  assert.match(result.stderr, /^usage: disk-hogs/)
})
