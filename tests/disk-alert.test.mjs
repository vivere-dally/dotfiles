import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const script = join(import.meta.dirname, '..', 'scripts', 'disk-alert.sh')

// A fake df gives the percent of the test, and a fake osascript records the text of each notification.
async function machine(t) {
  const home = await mkdtemp(join(tmpdir(), 'disk-alert-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const bin = join(home, 'bin')
  const sent = join(home, 'sent')
  await mkdir(bin)
  await writeFile(sent, '')
  const program = async (name, body) => {
    await writeFile(join(bin, name), `#!/bin/sh\n${body}\n`)
    await chmod(join(bin, name), 0o755)
  }
  await program('df', 'echo "Filesystem 1024-blocks Used Available Capacity Mounted on"\necho "/dev/disk3s5 482797652 0 $FREE_KIB $PERCENT% /System/Volumes/Data"')
  await program('osascript', `[ -z "$OSASCRIPT_FAILS" ] || exit 1\nfor text; do :; done\necho "$text" >> "${sent}"`)
  return {
    stamp: join(home, '.cache', 'disk-alert.stamp'),
    sent: async () => (await readFile(sent, 'utf8')).split('\n').filter(Boolean),
    check: (percent, env = {}) =>
      spawnSync('/bin/sh', [script, '95'], {
        encoding: 'utf8',
        env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, PERCENT: String(percent), FREE_KIB: String(20 * 1024 * 1024), ...env },
      }),
  }
}

test('a disk below the limit sends nothing, and a disk at the limit sends the percent and the free space', async (t) => {
  const m = await machine(t)
  assert.equal(m.check(94).status, 0)
  assert.deepEqual(await m.sent(), [])
  const result = m.check(95)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(await m.sent(), ['The disk is 95% full, with 20 GiB free. Run disk-hogs to see what uses it.'])
})

test('a disk that stays over the limit sends again only after an hour', async (t) => {
  const m = await machine(t)
  m.check(96)
  m.check(97)
  assert.equal((await m.sent()).length, 1)
  const before = Date.now() / 1000 - 61 * 60
  await utimes(m.stamp, before, before)
  m.check(97)
  assert.equal((await m.sent()).length, 2)
})

test('a disk that went below the limit sends at once when it is full again', async (t) => {
  const m = await machine(t)
  m.check(96)
  m.check(90)
  m.check(96)
  assert.equal((await m.sent()).length, 2)
})

test('a notification that fails is an error, and the next check sends it again', async (t) => {
  const m = await machine(t)
  assert.notEqual(m.check(96, { OSASCRIPT_FAILS: '1' }).status, 0)
  m.check(96)
  assert.equal((await m.sent()).length, 1)
})
