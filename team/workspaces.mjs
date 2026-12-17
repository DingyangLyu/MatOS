// Docker operations run only in the gateway. Workspaces never receive a host
// directory, a Docker socket, the account database or another user's home.
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { createHmac } from 'node:crypto'
import { createConnection } from 'node:net'
import http from 'node:http'
import { digest, Problem, requireThat } from './accountStore.mjs'

const uidPattern = /^[0-9a-f]{32}$/
const hardening = [
  '--cap-drop=ALL',
  '--security-opt=no-new-privileges',
  '--read-only',
  '--pids-limit=384',
  '--user=1000:1000',
  '--tmpfs=/tmp:rw,nosuid,nodev,size=512m,mode=1777',
]

export function docker(args, input, timeout = 60000) {
  return new Promise((resolve, reject) => {
    const proc = spawn('docker', args, {
      timeout,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        DOCKER_HOST: process.env.DOCKER_HOST,
        DOCKER_CONTEXT: process.env.DOCKER_CONTEXT,
        DOCKER_CONFIG: process.env.DOCKER_CONFIG,
        SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
      },
    })
    const out = [],
      err = []
    let size = 0
    function collect(chunks, part) {
      size += part.length
      if (size > 16 * 1024 * 1024) {
        proc.kill()
        return
      }
      chunks.push(part)
    }
    proc.stdout.on('data', (b) => collect(out, b))
    proc.stderr.on('data', (b) => collect(err, b))
    proc.on('error', reject)
    proc.stdin.on('error', () => {})
    proc.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(out).toString().trim())
      else
        reject(new Error('Docker ' + args[0] + ' failed: ' + Buffer.concat(err).toString().slice(-480)))
    })
    proc.stdin.end(input)
  })
}

// All filenames are relative to a fresh, empty named volume. No user-supplied
// code is executed by the importer. The snapshot is read-only when consumed.
const writeFiles = String.raw`
const fs=require('node:fs'), path=require('node:path')
const data=JSON.parse(fs.readFileSync(0,'utf8'))
for (const [name,text] of data) {
  const dest=path.resolve('/resource',name)
  if (!dest.startsWith('/resource/')) throw Error('bad path')
  fs.mkdirSync(path.dirname(dest),{recursive:true})
  fs.writeFileSync(dest,Buffer.from(text,'base64'),{flag:'wx',mode:0o600})
}
`
// A missing subpath aborts Docker's entire container creation. Inspect each
// owner's catalog in a short-lived, offline helper, never in the recipient.
// Only matching project IDs leave the helper. Do not follow replaced folders.
const inspectProjects = String.raw`
const fs = require('node:fs')
const {DatabaseSync} = require('node:sqlite')
const db = new DatabaseSync('/source/matos/ui/app.sqlite', { readOnly: true })
const lookup = db.prepare('SELECT metadata_json FROM projects WHERE id = ?')
const grants = JSON.parse(fs.readFileSync(0, 'utf8'))
const usable = grants.filter(({folder, mountId}) => {
  try {
    const dir = '/source/projects/' + folder
    const meta = JSON.parse(lookup.get(mountId).metadata_json)
    if (meta.projectLocationId !== 'workspace' || meta.baseDir !== '/home/node/state/projects/' + folder) return false
    const file = dir + '/.open-design/project.json'
    if (fs.realpathSync(file) !== file) return false
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > 1024 * 1024) return false
    return JSON.parse(fs.readFileSync(file,'utf8')).id === mountId
  } catch { return false }
})
db.close()
console.log(JSON.stringify(usable.map(g=>g.id)))
`
const types = new Map(
  Object.entries({
    role: 'roles',
    data: 'data',
    knowledge: 'knowledges',
    skill: 'skills',
    workflow: 'workflows',
    tool: 'tools',
    experience: 'experiences',
    mcp: 'mcp',
  }),
)
function safeRelative(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 400 &&
    !/[\\:\0-\x1f]/.test(name) &&
    name.split('/').every((s) => s && !s.startsWith('.') && s === s.trim())
  )
}
export function prepareFiles(resource, files = []) {
  if (resource.kind === 'project') {
    const now = Date.now()
    const manifest = JSON.stringify({
      schemaVersion: 1,
      id: resource.id,
      name: resource.name,
      createdAt: now,
      updatedAt: now,
    })
    return [['.open-design/project.json', Buffer.from(manifest).toString('base64')]]
  }
  requireThat(
    resource.kind === 'asset' && Array.isArray(files) && files.length > 0 && files.length <= 256,
    400,
    '请选择一个含 asset.json 的资产目录',
  )
  const entries = new Map()
  let size = 0
  for (const file of files) {
    const name = file?.path
    requireThat(
      safeRelative(name) &&
        !entries.has(name) &&
        !/(^|\/)(id_rsa|credentials|auth\.json|[^/]+\.(pem|key))$/i.test(name),
      400,
      '文件名不合法或包含凭据文件',
    )
    requireThat(
      typeof file.data === 'string' && Buffer.from(file.data, 'base64').toString('base64') === file.data,
      400,
      '文件内容编码有误',
    )
    size += file.data.length
    requireThat(size <= 14 * 1024 * 1024, 413, '资产包过大')
    entries.set(name, file.data)
  }
  let manifest
  try {
    manifest = JSON.parse(Buffer.from(entries.get('asset.json'), 'base64').toString())
  } catch {}
  requireThat(
    manifest?.schemaVersion === 1 &&
      types.has(manifest.type) &&
      typeof manifest.id === 'string' &&
      /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(manifest.id) &&
      typeof manifest.version === 'string' &&
      manifest.version.trim() &&
      typeof manifest.name === 'string' &&
      manifest.name.trim(),
    400,
    '请检查资产的类型、ID、名称、版本及 schemaVersion',
  )
  const entry = typeof manifest.entry === 'string' ? manifest.entry.replace(/^\.\//, '') : null
  requireThat(safeRelative(entry) && entries.has(entry), 400, '缺少资产入口文件')
  resource.assetRef = manifest.type + ':' + manifest.id
  const base = types.get(manifest.type) + '/' + manifest.id + '/'
  return Array.from(entries, ([name, content]) => [base + name, content])
}

export class DockerWorkspaces {
  constructor(
    store,
    { image = 'matos-team-workspace:local', runner = docker, cpus = '2', memory = '4g' } = {},
  ) {
    this.store = store
    this.prefix = 'matos-team-' + store.instance
    this.image = image
    this.docker = runner
    this.limits = ['--cpus=' + cpus, '--memory=' + memory, '--memory-swap=' + memory]
    this.running = new Map()
    this.locks = new Map()
    this.writing = new Set()
    this.collecting = null
  }
  async initialize() {
    const hash = await this.docker(['image', 'inspect', '--format', '{{.Id}}', this.image])
    requireThat(/^sha256:[0-9a-f]{64}$/.test(hash), 500, '请先构建工作区镜像')
    this.image = hash
    const networks = await this.docker(['network', 'ls', '--format', '{{.Name}}'])
    if (!networks.split('\n').includes(this.prefix)) {
      await this.docker([
        'network',
        'create',
        '--opt',
        'com.docker.network.bridge.enable_icc=false',
        this.prefix,
      ])
    }
    // A gateway restarted after an unclean shutdown must not leave old grants mounted.
    const orphans = await this.docker([
      'ps',
      '-aq',
      '--filter',
      'label=matos.team=' + this.store.instance,
    ])
    for (const cid of orphans.split('\n').filter(Boolean)) await this.remove(cid)
    await this.sweepSnapshots()
  }
  name(kind, uid) {
    if (!uidPattern.test(uid)) throw Error('Invalid workspace identifier')
    return this.prefix + '-' + kind + '-' + uid
  }
  volume(kind, uid, target, readOnly = false) {
    return (
      'type=volume,source=' + this.name(kind, uid) + ',target=' + target + (readOnly ? ',readonly' : '')
    )
  }
  // Never prune user homes or project volumes. Docker itself refuses to remove
  // volumes still mounted by any container. Retry those on the next sweep.
  sweepSnapshots() {
    if (this.collecting) {
      // A revocation may have arrived after a previous pass visited its volume.
      this.resweep = true
    } else {
      this.collecting = this.sweepUntilIdle()
        .catch((err) => {
          console.warn('MatOS snapshot cleanup deferred:', err.message.slice(0, 160))
          return { removed: 0, deferred: 1 }
        })
        .finally(() => {
          this.collecting = null
        })
    }
    return this.collecting
  }
  async sweepUntilIdle() {
    const total = { removed: 0, deferred: 0 }
    do {
      this.resweep = false
      const pass = await this.collectSnapshots()
      total.removed += pass.removed
      total.deferred = pass.deferred
    } while (this.resweep)
    return total
  }
  async collectSnapshots() {
    const volumes = await this.docker([
      'volume',
      'ls',
      '-q',
      '--filter',
      'label=matos.team=' + this.store.instance,
    ])
    const result = { removed: 0, deferred: 0 }
    const prefix = this.prefix + '-asset-'
    for (const name of volumes.split('\n')) {
      if (!name.startsWith(prefix)) continue
      const id = name.slice(prefix.length)
      if (!uidPattern.test(id) || this.writing.has(id) || this.store.retainAsset(id)) continue
      try {
        await this.docker(['volume', 'rm', name])
        result.removed++
      } catch {
        result.deferred++
      }
    }
    return result
  }
  async snapshot(target, project, refs, linkId, commit) {
    const serialized = await this.docker(
      [
        'exec',
        '-i',
        '-e',
        'MATOS_BUNDLED_ASSET_ROOT=/opt/matos/distribution/benchmark-minimal/assets',
        '-e',
        'MATOS_STANDALONE_WORKSPACE=/home/node/state/matos/workspace',
        target.cid,
        'bun',
        'team/export-assets.ts',
      ],
      JSON.stringify({ project, refs }),
    ).catch(() => {
      throw new Problem(422, '请检查所选资产及依赖是否可导出，目录不能包含链接或超过 10 MiB')
    })
    requireThat(serialized.length <= 16000000, 413, '资产超过大小限制')
    const packs = JSON.parse(serialized)
    requireThat(
      Array.isArray(packs) && packs.length > 0 && packs.length <= 256,
      422,
      '未找到可导出的资产',
    )
    const files = packs.flatMap((pack) => prepareFiles({ kind: 'asset' }, pack))
    requireThat(new Set(files.map((entry) => entry[0])).size === files.length, 409, '资产标识有冲突')
    return this.writeVolume({ kind: 'asset', id: linkId }, files, commit)
  }
  async prepare(resource, files, uid) {
    const data = prepareFiles(resource, files)
    this.store.assertResourceAvailable(uid, resource)
    return this.writeVolume(resource, data, () => this.store.createResource(uid, resource))
  }
  async writeVolume(resource, data, commit) {
    const name = this.name(resource.kind, resource.id)
    this.writing.add(resource.id)
    let created = false
    try {
      await this.docker(['volume', 'create', '--label', 'matos.team=' + this.store.instance, name])
      created = true
      await this.docker(
        [
          'run',
          '--rm',
          '-i',
          '--network=none',
          ...hardening,
          '--memory=256m',
          '--cpus=1',
          '--mount',
          this.volume(resource.kind, resource.id, '/resource'),
          '--entrypoint',
          'node',
          this.image,
          '-e',
          writeFiles,
        ],
        JSON.stringify(data),
      )
      // Check the database again at commit time. A concurrent request can
      // win after the preflight but before the Docker write has completed.
      return await commit()
    } catch (err) {
      if (created) await this.docker(['volume', 'rm', name]).catch(() => {})
      throw err
    } finally {
      this.writing.delete(resource.id)
    }
  }
  async exited(target) {
    return (await this.docker(['ps', '-q', '--filter', 'id=' + target.cid])) === ''
  }
  async remove(cid) {
    try {
      await this.docker(['rm', '-f', cid])
    } catch (e) {
      if (!/no such container/i.test(e.message)) throw e
    }
  }
  locked(uid, fn) {
    const prev = this.locks.get(uid) ?? Promise.resolve()
    const work = prev
      .catch(() => {})
      .then(fn)
      .finally(() => {
        if (this.locks.get(uid) === work) this.locks.delete(uid)
      })
    this.locks.set(uid, work)
    return work
  }
  async invalidate(uid) {
    const prior = this.running.get(uid)
    if (prior) prior.blocked = true
    return this.locked(uid, async () => {
      const current = this.running.get(uid)
      if (current) {
        current.blocked = true
        await this.remove(current.cid)
        this.running.delete(uid)
      }
    })
  }
  fingerprint(uid) {
    const grants = this.store.mounts(uid)
    return { grants, hash: digest(JSON.stringify(grants.map((g) => [g.kind, g.id]))) }
  }
  get(uid) {
    const current = this.running.get(uid)
    if (!current || current.blocked || !current.ready || current.hash !== this.fingerprint(uid).hash)
      return null
    return current
  }
  async availableProjects(grants) {
    const owners = new Map()
    const unavailable = new Set()
    for (const g of grants) {
      if (g.kind !== 'project' || !g.sourceOwner) continue
      if (!owners.has(g.sourceOwner)) owners.set(g.sourceOwner, [])
      owners.get(g.sourceOwner).push({ id: g.id, folder: g.folder, mountId: g.mountId })
    }
    for (const [owner, entries] of owners) {
      let valid = []
      try {
        await this.docker(['volume', 'inspect', '--format', '{{.Name}}', this.name('home', owner)])
        const output = await this.docker(
          [
            'run',
            '--rm',
            '-i',
            '--network=none',
            ...hardening,
            '--memory=192m',
            '--cpus=1',
            '--mount',
            this.volume('home', owner, '/source', true) + ',volume-nocopy',
            '--entrypoint',
            'node',
            this.image,
            '-e',
            inspectProjects,
          ],
          JSON.stringify(entries),
          15000,
        )
        valid = JSON.parse(output)
      } catch {
        // An unavailable or unreadable owner volume must not prevent login.
        console.warn('MatOS shared project catalog temporarily unavailable:', owner)
      }
      for (const grant of entries) if (!valid.includes(grant.id)) unavailable.add(grant.id)
    }
    return unavailable
  }
  ensure(uid) {
    return this.locked(uid, async () => {
      const user = this.store.active(uid)
      const { grants, hash } = this.fingerprint(uid)
      const current = this.running.get(uid)
      const missing = await this.availableProjects(grants)
      const available = grants.filter((g) => !missing.has(g.id))
      const unavailable = grants.filter((g) => missing.has(g.id)).map((g) => g.mountId)
      if (current) {
        if (
          current.ready &&
          !current.blocked &&
          current.hash === hash &&
          JSON.stringify(current.unavailable) === JSON.stringify(unavailable) &&
          (await healthy(current))
        )
          return current
        current.blocked = true
        await this.remove(current.cid)
        this.running.delete(uid)
      }
      try {
        return await this.launch(uid, user, hash, available, unavailable)
      } catch (error) {
        // A project can be moved in the gap between validation and docker run.
        if (!/subpath|cannot access path|no such file or directory/i.test(error.message)) throw error
        const disappeared = await this.availableProjects(available)
        if (!disappeared.size) throw error
        const remaining = available.filter((g) => !disappeared.has(g.id))
        const lost = available.filter((g) => disappeared.has(g.id)).map((g) => g.mountId)
        return this.launch(uid, user, hash, remaining, [...unavailable, ...lost])
      }
    })
  }
  async launch(uid, user, hash, grants, unavailable) {
    requireThat(
      this.store.active(uid).version === user.version && this.fingerprint(uid).hash === hash,
      409,
      '授权已变化，请重新进入工作区',
    )
    const token = createHmac('sha256', this.store.signingKey)
      .update('relay:' + uid + ':' + hash + ':' + user.version)
      .digest('hex')
    const projectIds = [],
      assetIds = [],
      mounts = []
    for (const grant of grants) {
      const project = grant.kind === 'project'
      const mountId = grant.mountId || grant.id
      requireThat(/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,127}$/.test(mountId), 400, '无效的项目 ID')
      if (project) projectIds.push(mountId)
      else assetIds.push(mountId)
      const target = (project ? '/srv/projects/' : '/srv/assets/') + mountId
      if (project && grant.sourceOwner) {
        requireThat(
          safeRelative(grant.folder) && !/[,/"\\]/.test(grant.folder),
          400,
          '无效的共享项目路径',
        )
        mounts.push(
          '--mount',
          this.volume('home', grant.sourceOwner, target) +
            ',volume-nocopy,volume-subpath=projects/' +
            grant.folder,
        )
      } else mounts.push('--mount', this.volume(grant.kind, grant.id, target, !project))
    }
    const cid = await this.docker([
      'run',
      '--detach',
      '--init',
      '--rm',
      ...hardening,
      ...this.limits,
      '--name',
      this.name('workspace', uid),
      '--label',
      'matos.team=' + this.store.instance,
      '--network',
      this.prefix,
      '--publish',
      '127.0.0.1::18080',
      '--mount',
      this.volume('home', uid, '/home/node/state'),
      ...mounts,
      '--env',
      'MATOS_TEAM_PROJECTS=' + projectIds.join(','),
      '--env',
      'MATOS_TEAM_ASSETS=' + assetIds.join(','),
      '--env',
      'MATOS_TMP_DIR=/home/node/state/tmp',
      '--env',
      'HOME=/home/node/state',
      '--env',
      'MATOS_STATE_DIR=/home/node/state/matos',
      '--env',
      'MATOS_TEAM_USER=' + uid,
      '--env',
      'MATOS_RELAY_TOKEN=' + token,
      this.image,
    ])
    const target = { cid, uid, hash, token, unavailable, port: null, ready: false, blocked: false }
    this.running.set(uid, target)
    try {
      const binding = await this.docker(['port', cid, '18080/tcp'])
      requireThat(/^127\.0\.0\.1:\d+$/.test(binding), 503, '工作区端口未正确绑定')
      target.port = Number(binding.split(':')[1])
      const until = Date.now() + 150000
      while (Date.now() < until && !target.blocked) {
        if (await healthy(target)) {
          requireThat(
            this.fingerprint(uid).hash === hash &&
              this.store.active(uid).version === user.version &&
              !target.blocked,
            409,
            '授权已变化，请重新进入工作区',
          )
          target.ready = true
          return target
        }
        await delay(650)
        if ((await this.docker(['ps', '-q', '--filter', 'id=' + cid])) === '') break
      }
      throw new Problem(503, '工作区启动失败，请检查工作区日志')
    } catch (e) {
      target.blocked = true
      await this.remove(cid)
      this.running.delete(uid)
      throw e
    }
  }
  async close() {
    await this.collecting
    await Promise.all(
      [...new Set([...this.running.keys(), ...this.locks.keys()])].map((uid) => this.invalidate(uid)),
    )
  }
}

// Bind the first bytes of each private relay connection to this container only.
export function relayAgent(target) {
  const agent = new http.Agent({ keepAlive: false })
  agent.createConnection = (_options, ready) => {
    const socket = createConnection({ host: '127.0.0.1', port: target.port })
    const fail = (e) => ready(e)
    socket.once('error', fail)
    socket.setTimeout(10000, () => socket.destroy(Error('Relay unavailable')))
    socket.once('connect', () =>
      socket.write(target.token + '\n', () => {
        socket.removeListener('error', fail)
        socket.setTimeout(0)
        if (!socket.destroyed) ready(null, socket)
      }),
    )
  }
  return agent
}
export function readWorkspace(target, path, timeout = 30000) {
  return workspaceRequest(target, 'GET', path, timeout)
}

export function workspaceRequest(target, method, path, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        method,
        path,
        hostname: '127.0.0.1',
        port: 17463,
        agent: relayAgent(target),
        headers: { accept: 'application/json', origin: 'http://127.0.0.1:17463' },
      },
      (res) => {
        const chunks = []
        let length = 0
        res.on('data', (b) => {
          length += b.length
          if (length > 2 ** 20) req.destroy(Error('Response too large'))
          else chunks.push(b)
        })
        res.once('error', reject)
        res.once('end', () => {
          try {
            requireThat(res.statusCode === 200, 502, '工作区服务暂不可用')
            resolve(JSON.parse(Buffer.concat(chunks).toString()))
          } catch (err) {
            reject(err)
          }
        })
      },
    )
    req.once('error', reject)
    req.setTimeout(timeout, () => req.destroy(Error('Workspace timeout')))
    req.end()
  })
}
async function healthy(target) {
  try {
    await readWorkspace(target, '/api/health', 1400)
    return true
  } catch {
    return false
  }
}
