import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const script = join(import.meta.dirname, '..', 'scripts', 'launchd-setenv.sh')

test('each assignment of environment.d goes to launchctl setenv, and comments and blank lines do not', async () => {
  const root = await mkdtemp(join(tmpdir(), 'launchd-setenv-'))
  const dir = join(root, 'environment.d')
  const bin = join(root, 'bin')
  const log = join(root, 'launchctl.log')
  await mkdir(dir)
  await mkdir(bin)
  await writeFile(join(dir, '10-editor.conf'), '# the editor\n\nEDITOR=nvim\nVISUAL=nvim\n')
  await writeFile(join(dir, '20-pager.conf'), 'LESS=-R --mouse\n')
  await writeFile(join(dir, 'notes.txt'), 'IGNORED=yes\n')
  await writeFile(join(bin, 'launchctl'), `#!/bin/sh\nprintf '%s|' "$@" >> "${log}"\necho >> "${log}"\n`)
  await chmod(join(bin, 'launchctl'), 0o755)

  execFileSync('/bin/sh', [script, dir], { env: { PATH: `${bin}:/usr/bin:/bin` } })

  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n'), [
    'setenv|EDITOR|nvim|',
    'setenv|VISUAL|nvim|',
    'setenv|LESS|-R --mouse|',
  ])
})
