import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const command = join(import.meta.dirname, '..', '.local', 'bin', 'mtplx-retrieval')

// A stand-in for `mtplx serve`: it records its arguments, then answers /health as a retrieval-only server.
// The real one replaces itself with another process, thus nothing may find the server by this command line.
const FAKE_MTPLX = `#!/usr/bin/env node
const { writeFileSync } = require('node:fs')
const { createServer } = require('node:http')
const args = process.argv.slice(2)
writeFileSync(process.env.FAKE_ARGS, JSON.stringify(args))
const port = Number(args[args.indexOf('--port') + 1])
const health = { ok: true, chat_enabled: false, generation_mode: 'retrieval_only', retrieval: { models: [{ id: 'embed', role: 'embedding', loaded: false }] } }
const server = createServer((req, res) => res.end(JSON.stringify(health))).listen(port, '127.0.0.1')
process.on('SIGINT', () => server.close(() => process.exit(0)))
`

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1')
  await new Promise((ok) => server.once('listening', ok))
  const { port } = server.address()
  await new Promise((ok) => server.close(ok))
  return port
}

async function setup(settings = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'mtplx-retrieval-'))
  const port = await freePort()
  await writeFile(join(dir, 'mtplx'), FAKE_MTPLX)
  await chmod(join(dir, 'mtplx'), 0o755)
  await writeFile(
    join(dir, 'settings.json'),
    JSON.stringify({ host: '127.0.0.1', port, embedding_models: ['org/embed'], reranker_models: ['org/rerank'], retrieval_max_resident: 2, retrieval_idle_timeout: 300, ...settings }),
  )
  const env = { ...process.env, MTPLX_BIN: join(dir, 'mtplx'), MTPLX_SETTINGS: join(dir, 'settings.json'), MTPLX_RETRIEVAL_LOG: join(dir, 'serve.log'), FAKE_ARGS: join(dir, 'args.json') }
  const run = (...args) => spawnSync(command, args, { encoding: 'utf8', env, timeout: 60_000 })
  // A server of this process answers only while the event loop runs, thus a call to it cannot block.
  const runAsync = (...args) =>
    new Promise((ok) => {
      const child = spawn(command, args, { env })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d) => (stdout += d))
      child.stderr.on('data', (d) => (stderr += d))
      child.on('close', (status) => ok({ status, stdout, stderr }))
    })
  return { dir, port, run, runAsync }
}

test('start serves the retrieval models of the app settings with no chat model, status reads it, and stop ends it', async (t) => {
  const { dir, port, run } = await setup()
  t.after(() => run('stop'))

  const started = run('start')
  assert.equal(started.status, 0, started.stderr)
  assert.match(started.stdout, new RegExp(`retrieval only at http://127\\.0\\.0\\.1:${port}`))
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'args.json'), 'utf8')), [
    'serve', '--host', '127.0.0.1', '--port', String(port), '--no-chat-model',
    '--embedding-model', 'org/embed', '--reranker-model', 'org/rerank',
    '--retrieval-max-resident', '2', '--retrieval-idle-timeout', '300', '--yes',
  ])

  const again = run('start')
  assert.equal(again.status, 0, again.stderr)
  assert.match(again.stdout, /already runs/)

  const status = run('status')
  assert.equal(status.status, 0, status.stderr)
  assert.match(status.stdout, /retrieval_only/)

  const stopped = run('stop')
  assert.equal(stopped.status, 0, stopped.stderr)
  assert.equal(stopped.stdout, 'mtplx-retrieval stopped\n')
  assert.equal(run('status').status, 1)
})

test('start refuses a port where another server answers, such as the server of the MTPLX app', async (t) => {
  const { port, runAsync } = await setup()
  const app = createServer((req, res) => res.end(JSON.stringify({ ok: true, chat_enabled: true, generation_mode: 'mtp' }))).listen(port, '127.0.0.1')
  await new Promise((ok) => app.once('listening', ok))
  t.after(() => app.close())

  const started = await runAsync('start')
  assert.equal(started.status, 1)
  assert.match(started.stderr, new RegExp(`port ${port} already serves a chat model\\. Quit the MTPLX app first\\.`))
  const stopped = await runAsync('stop')
  assert.deepEqual([stopped.status, stopped.stdout], [0, 'mtplx-retrieval does not run\n'])
})

test('settings with no embedding or reranker model are an error that names the file', async () => {
  const { dir, run } = await setup({ embedding_models: [], reranker_models: [] })

  const started = run('start')
  assert.equal(started.status, 1)
  assert.equal(started.stderr, `mtplx-retrieval: ${join(dir, 'settings.json')} has no embedding_models and no reranker_models\n`)
})

test('an unknown subcommand prints the usage', async () => {
  const { run } = await setup()

  const ran = run('restart-everything')
  assert.equal(ran.status, 2)
  assert.match(ran.stderr, /^usage: mtplx-retrieval \[start\|stop\|status\|log\]/)
})
