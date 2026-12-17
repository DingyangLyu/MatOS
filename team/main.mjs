import { spawn } from 'node:child_process'
import { createServer, createConnection } from 'node:net'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { chmod, mkdir, open, readFile, unlink } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { AccountStore } from './accountStore.mjs'
import { DockerWorkspaces } from './workspaces.mjs'
import { createTeamServer } from './server.mjs'

process.umask(0o077)
const env = process.env
const state = resolve(
  env.MATOS_TEAM_DIR || join(env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'matos-team'),
  'gateway',
)
const socket = './control.sock'
const passwordFile = env.MATOS_TEAM_ADMIN_PASSWORD_FILE && resolve(env.MATOS_TEAM_ADMIN_PASSWORD_FILE)
const port = Number(env.MATOS_TEAM_PORT || 17474)
const origin = env.MATOS_TEAM_ORIGIN || 'http://localhost:' + port
const command = process.argv[2] || 'serve'

function control(action) {
  return new Promise((resolve, reject) => {
    const client = createConnection(socket, () => client.write(action))
    let result = ''
    client.on('data', (data) => {
      result += data
    })
    client.once('end', () => resolve(result))
    client.once('error', reject)
    client.setTimeout(30000, () => client.destroy(Error('Control socket timeout')))
  })
}
const status = () =>
  control('status').catch((e) => {
    if (['ENOENT', 'ECONNREFUSED'].includes(e.code)) return ''
    throw e
  })

async function main() {
  await mkdir(state, { recursive: true, mode: 0o700 })
  process.chdir(state)
  if (command === 'status') {
    const value = await status()
    console.log(value || 'MatOS team stopped')
    if (!value) process.exitCode = 1
    return
  }
  if (command === 'stop') {
    console.log((await status()) ? await control('stop') : 'MatOS team stopped')
    return
  }
  if (command === 'start') {
    const current = await status()
    if (current) {
      console.log(current)
      return
    }
    const file = join(state, 'gateway.log')
    const fd = await open(file, 'a', 0o600)
    const proc = spawn(process.execPath, [fileURLToPath(import.meta.url), 'serve'], {
      detached: true,
      stdio: ['ignore', fd.fd, fd.fd],
    })
    proc.unref()
    await fd.close()
    for (let n = 0; n < 150; n++) {
      await wait(300)
      const value = await status()
      if (value?.startsWith('MatOS team ready')) {
        console.log(value)
        return
      }
      if (proc.exitCode != null) break
    }
    throw Error('Startup incomplete. See ' + file)
  }
  const store = await AccountStore.open(state)
  if (command === 'initialized' || command === 'init') {
    if (command === 'initialized') process.exitCode = store.hasAdmin() ? 0 : 1
    else {
      const password = passwordFile
        ? (await readFile(passwordFile, 'utf8')).replace(/\r?\n$/, '')
        : env.MATOS_TEAM_ADMIN_PASSWORD
      await store.register({ name: 'Administrator', email: env.MATOS_TEAM_ADMIN_EMAIL, password }, true)
    }
    store.db.close()
    return
  }
  if (command !== 'serve' || !store.hasAdmin())
    throw Error('Initialize the gateway with ./deploy.sh --multi-user')
  const pool = new DockerWorkspaces(store, {
    image: env.MATOS_TEAM_IMAGE,
    cpus: env.MATOS_TEAM_CPUS,
    memory: env.MATOS_TEAM_MEMORY,
  })
  const server = createTeamServer({
    store,
    pool,
    origin,
    allowRegistration: env.MATOS_TEAM_REGISTRATION !== 'off',
  })
  if (await status()) throw Error('Gateway is already running')
  await unlink(socket).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  let ready = false,
    closing
  const stop = () => {
    if (!closing)
      closing = (async () => {
        ready = false
        server.close()
        server.closeAllConnections()
        await pool.close()
        store.db.close()
        controlSocket.close()
      })()
    return closing
  }
  const controlSocket = createServer((client) => {
    client.once('error', () => {})
    client.once('data', (data) => {
      if (data.toString() === 'stop' && ready) {
        stop()
          .then(() => client.end('MatOS team stopped'))
          .catch(() => client.end('Shutdown incomplete'))
      } else client.end(ready ? 'MatOS team ready · ' + origin : 'MatOS team starting')
    })
  })
  await new Promise((ok, fail) => controlSocket.once('error', fail).listen(socket, ok))
  await chmod(socket, 0o600)
  try {
    await pool.initialize()
    await new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok))
    ready = true
    console.log('MatOS team ready · ' + origin)
    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
  } catch (e) {
    await stop()
    throw e
  }
}
main().catch((err) => {
  console.error(err.message)
  process.exitCode = 1
})
