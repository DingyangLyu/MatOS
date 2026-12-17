import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { AccountStore, id } from '../accountStore.mjs'
import { DockerWorkspaces, docker, prepareFiles } from '../workspaces.mjs'
import { createTeamServer } from '../server.mjs'

const password = 'example-password-' + id()
const origin = 'http://localhost:17474'
const address = { email: 'alice@example.test', name: 'Alice', password }
const peer = { email: 'bob@example.test', name: 'Bob', password: password + '-other' }
function fixtureFiles() {
  const manifest = {
    schemaVersion: 1,
    id: 'alloy-notes',
    name: 'Test alloy notes',
    type: 'knowledge',
    version: '1.0.0',
    entry: 'NOTES.md',
    description: 'Example research notes.',
  }
  return [
    ['asset.json', JSON.stringify(manifest)],
    ['NOTES.md', '# Alloy notes\nExample only.\n'],
  ].map(([path, text]) => ({ path, data: Buffer.from(text).toString('base64') }))
}
async function cleanupDeployment(prefix) {
  assert.match(prefix, /^matos-team-[a-f0-9]{16}$/)
  const names = await docker(['volume', 'ls', '--format', '{{.Name}}', '--filter', 'name=' + prefix])
  for (const name of names.split('\n'))
    if (name.startsWith(prefix + '-')) await docker(['volume', 'rm', name])
  await docker(['network', 'rm', prefix]).catch(() => {})
}
async function fixture(t, live = false) {
  const dir = await mkdtemp(join(tmpdir(), 'matos-test-'))
  const store = await AccountStore.open(dir)
  const admin = await store.register(address, true)
  const pool = live
    ? new DockerWorkspaces(store, { image: process.env.MATOS_TEAM_TEST_IMAGE })
    : {
        get: () => null,
        invalidate: async () => {},
        prepare: async (resource, files, uid) => {
          prepareFiles(resource, files)
          store.createResource(uid, resource)
        },
        close: async () => {},
      }
  const server = createTeamServer({ store, pool, origin })
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    await pool.close()
    if (live) await cleanupDeployment(pool.prefix)
    store.db.close()
    await rm(dir, { recursive: true, force: true })
  })
  if (live) await pool.initialize()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { request, post, enter } = client(server.address().port)
  const a = (await post('login', '', address)).cookie
  await post('register', '', { ...peer, role: 'admin' }, 201)
  const b = store.byEmail(peer.email)
  assert.equal(b.role, 'member')
  await post('login', '', peer, 403)
  await post('admin/status', a, { userId: b.id, action: 'approve' })
  const bCookie = (await post('login', '', peer)).cookie
  return { store, admin, pool, request, post, a, b, bCookie, enter }
}

function client(port, site = origin) {
  function request(
    path,
    { cookie = '', body, host = new URL(site).host, from = site, form = false, method } = {},
  ) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path,
          method: method || (body ? 'POST' : 'GET'),
          headers: {
            host,
            cookie,
            origin: from,
            'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json',
          },
        },
        (res) => {
          let text = ''
          res.setEncoding('utf8')
          res.on('data', (chunk) => (text += chunk))
          res.on('end', () => {
            let data
            try {
              data = JSON.parse(text)
            } catch {
              data = text
            }
            resolve({
              data,
              status: res.statusCode,
              cookie: res.headers['set-cookie']?.[0].split(';')[0],
              text,
            })
          })
        },
      )
      req.on('error', reject)
      req.end(body ? (form ? new URLSearchParams(body).toString() : JSON.stringify(body)) : undefined)
    })
  }
  const post = async (path, cookie, body = {}, status = 200) => {
    const reply = await request('/api/' + path, { cookie, body })
    assert.equal(reply.status, status, path + ' ' + reply.text.slice(0, 190))
    return reply
  }
  async function enter(cookie) {
    const { data } = await post('workspace/open', cookie)
    const host = new URL(data.action).host
    const enter = { host, form: true, body: { ticket: data.ticket } }
    const session = await request('/__team/enter', enter)
    assert.equal(session.status, 303, session.text.slice(0, 120))
    assert.equal((await request('/__team/enter', enter)).status, 403)
    return { host, from: 'http://' + host, cookie: session.cookie }
  }
  return { request, post, enter }
}

test('approval, admin-only access, origin, login rotation and global disabling', async (t) => {
  const { store, admin, a, b, bCookie, request, post } = await fixture(t)
  await post('admin/status', bCookie, { userId: admin.id, action: 'disable' }, 403)
  assert.equal(
    (await request('/api/logout', { cookie: a, body: {}, from: 'https://other.test' })).status,
    403,
  )
  assert.equal((await request('/api/team', { cookie: a + 'x' })).data.user, null)
  assert.equal((await request('/api/team', { cookie: bCookie })).data.accounts, undefined)
  await post('admin/status', a, { userId: b.id, action: 'disable' })
  await post('login', '', peer, 403)
  await post('admin/status', a, { userId: b.id, action: 'enable' })
  await post('resources', bCookie, { kind: 'project', name: 'stale' }, 401)
  const next = (await post('login', '', peer)).cookie
  await post('password', next, { current: peer.password, password: password + 'new' })
  await post('logout', next, {}, 401)
  await post('login', '', peer, 401)
  const fresh = (await post('login', '', { ...peer, password: password + 'new' })).cookie
  await post('logout', fresh)
  await post('logout', fresh, {}, 401)
  assert.equal(store.byId(admin.id).role, 'admin')
  assert.ok((await request('/api/team', { cookie: a })).data.events.length >= 6)
})

test('access is granted on acceptance, owned grants can be revoked and duplicates are blocked', async (t) => {
  const { store, admin, a, b, bCookie, post } = await fixture(t)
  const resourceId = (await post('resources', a, { name: 'phase', kind: 'project' }, 201)).data.id
  await post('accept', bCookie, { resourceId }, 403)
  await post('invite', a, { resourceId, email: peer.email })
  await post('invite', a, { resourceId, email: peer.email }, 409)
  assert.deepEqual(store.accessible(b.id), [])
  await post('accept', bCookie, { resourceId })
  assert.equal(store.accessible(b.id)[0].access, 'accepted')
  await post('invite', bCookie, { resourceId, email: address.email }, 403)
  await post('revoke', bCookie, { resourceId, userId: admin.id }, 403)
  await post('revoke', a, { resourceId, userId: b.id })
  assert.deepEqual(store.accessible(b.id), [])
  await post('accept', bCookie, { resourceId }, 403)
})

test('asset snapshot validates identifiers, path boundaries, entry and sensitive files', () => {
  const data = fixtureFiles()
  const res = { kind: 'asset' }
  assert.equal(prepareFiles(res, data).length, 2)
  assert.equal(res.assetRef, 'knowledge:alloy-notes')
  for (const path of ['../other', '/bad', 'notes/.env', 'auth.json', 'a/b.pem', 'a\\b', 'asset.json']) {
    assert.throws(() => prepareFiles(res, [...data, { path, data: '' }]))
  }
  assert.throws(() => prepareFiles(res, data.slice(0, 1)))
})

test(
  'real isolated OpenDesign and DSH containers: session, files, credentials, mounts, usage and revocation',
  { skip: !process.env.MATOS_TEAM_TEST_IMAGE, timeout: 300000 },
  async (t) => {
    const { store, pool, admin, a, b, bCookie, request, post, enter } = await fixture(t, true)
    const project = (await post('resources', a, { name: 'Shared PXRD', kind: 'project' }, 201)).data.id
    const asset = (
      await post('resources', a, { name: 'Alloy notes', kind: 'asset', files: fixtureFiles() }, 201)
    ).data.id
    for (const resourceId of [project, asset]) await post('invite', a, { resourceId, email: peer.email })
    const left = await enter(a)
    const home = await request('/', left)
    assert.equal(home.status, 200)
    assert.match(home.text, /html/i)
    const cid = (uid) => pool.get(uid).cid
    const root = '/home/node/state/matos/workspace'
    const shared = '/srv/projects/' + project
    const marker = id()
    await docker([
      'exec',
      cid(admin.id),
      'sh',
      '-ec',
      'echo private > "$HOME/private"; echo ' + marker + ' > ' + shared + '/visible.txt',
    ])
    await docker([
      'exec',
      '-w',
      root,
      '-e',
      'DUMMY_KEY=dummy-' + marker,
      cid(admin.id),
      '/opt/matos/bin/matos',
      'login',
      'set',
      '--api-key-env',
      'DUMMY_KEY',
      '--json',
    ])
    const projects = async (who) => (await request('/api/projects', who)).data.projects.map((r) => r.id)
    assert.ok((await projects(left)).includes(project))
    const before = await enter(bCookie)
    assert.ok(!(await projects(before)).includes(project))
    assert.equal((await request('/api/projects', { ...before, cookie: left.cookie })).status, 401)
    assert.equal(
      (await request('/api/projects', { ...before, from: origin, body: { id: 'bad' } })).status,
      403,
    )
    assert.equal((await request('/api/matos/login/status', before)).data.status.hasSecret, false)
    assert.equal((await request('/api/matos/login/status', left)).data.status.hasSecret, true)
    for (const resourceId of [project, asset]) await post('accept', bCookie, { resourceId })
    const right = await enter(bCookie)
    assert.ok((await projects(right)).includes(project))
    const shell = (cmd) => docker(['exec', cid(b.id), 'sh', '-ec', cmd])
    assert.equal(
      await shell(
        'test ! -e "$HOME/private" && test ! -e /var/run/docker.sock && cat ' + shared + '/visible.txt',
      ),
      marker,
    )
    await shell('echo peer > ' + shared + '/updated.txt')
    assert.equal(await docker(['exec', cid(admin.id), 'cat', shared + '/updated.txt']), 'peer')
    await assert.rejects(shell('echo overwrite > /srv/assets/' + asset + '/test'))
    assert.match((await request('/api/matos/assets?refresh=1', right)).text, /alloy-notes/)
    await post('usage', bCookie)
    assert.ok(store.overview(b).usage.tokens >= 0)
    await post('revoke', a, { resourceId: project, userId: b.id })
    await post('revoke', a, { resourceId: asset, userId: b.id })
    assert.equal((await request('/api/projects', right)).status, 409)
    const after = await enter(bCookie)
    assert.ok(!(await projects(after)).includes(project))
    await shell('test ! -e ' + shared + ' && test ! -e /srv/assets/' + asset)
    assert.doesNotMatch((await request('/api/matos/assets?refresh=1', after)).text, /alloy-notes/)
    await post('admin/status', a, { userId: b.id, action: 'disable' })
    assert.equal((await request('/api/projects', after)).status, 401)
    assert.equal(pool.get(b.id), null)
    assert.equal((await request('/api/matos/login/status', left)).data.status.hasSecret, true)
  },
)

test(
  'main login, approval pages and OpenDesign invite links share only the selected project or assets',
  { skip: !process.env.MATOS_TEAM_TEST_IMAGE, timeout: 300000 },
  async (t) => {
    const { store, pool, a, b, bCookie, request, post, enter, admin } = await fixture(t, true)
    assert.match((await request('/login')).text, /matos-auth-shell/)
    assert.match((await request('/register')).text, /Register for MatOS/)
    assert.equal((await request('/admin/users', { cookie: bCookie })).status, 403)
    assert.match((await request('/admin/users', { cookie: a })).text, /Recent Account Audit/)
    const left = await enter(a)
    const projectId = id()
    const create = await request('/api/projects', {
      ...left,
      body: { id: projectId, name: 'ZnO synthesis', metadata: { kind: 'prototype' } },
    })
    assert.ok([200, 201].includes(create.status), create.text.slice(0, 240))
    const project = (await request('/api/projects', left)).data.projects.find((p) => p.id === projectId)
    const projectPath = project.overview.projectDir
    assert.match(projectPath, /^\/home\/node\/state\/projects\//)
    const run = (uid, cmd) => docker(['exec', pool.get(uid).cid, 'sh', '-ec', cmd])
    await run(admin.id, 'echo source > "' + projectPath + '/sample.txt"')
    const pathname = '/api/projects/invites'
    const pkg = { projectPath, label: project.name, maxUses: 1, expiresInHours: 3 }
    const link = await request(pathname, { ...left, body: pkg })
    assert.equal(link.status, 201, link.text.slice(0, 220))
    const invite = new URL(link.data.inviteUrl).pathname
    assert.ok((await request(invite, { cookie: bCookie })).text.includes('ZnO synthesis'))
    const response = await request(invite + '/accept', { cookie: bCookie, body: {}, form: true })
    assert.equal(response.status, 303, response.text.slice(0, 120))
    const right = await enter(bCookie)
    const shared = await request('/api/projects', right)
    assert.ok(
      shared.data.projects.some((p) => p.id === projectId),
      shared.text.slice(0, 230),
    )
    const sharedDir = '/srv/projects/' + projectId
    assert.equal(await run(b.id, 'cat ' + sharedDir + '/sample.txt'), 'source')
    await run(b.id, 'echo recipient > ' + sharedDir + '/answer.txt')
    assert.equal(await run(admin.id, 'cat "' + projectPath + '/answer.txt"'), 'recipient')
    const revokePath = pathname + '/' + link.data.invite.id + '/revoke'
    assert.equal((await request(revokePath, { ...right, body: {} })).status, 403)
    assert.equal((await request(revokePath, { ...left, body: {} })).status, 200)
    assert.equal((await request(invite, { cookie: bCookie })).status, 404)
    assert.equal((await request('/api/projects', right)).status, 409)
    const root = projectPath + '/.matos/assets/knowledges/alloy-notes'
    await run(admin.id, 'mkdir -p "' + root + '"')
    for (const file of fixtureFiles())
      await run(admin.id, 'echo ' + file.data + ' | base64 -d > "' + root + '/' + file.path + '"')
    const dataLink = await request('/api/assets/invites', {
      ...left,
      body: { ...pkg, assetRefs: ['knowledge:alloy-notes'] },
    })
    assert.equal(dataLink.status, 201, dataLink.text.slice(0, 130))
    const assetUrl = new URL(dataLink.data.inviteUrl).pathname
    const volume = pool.name('asset', dataLink.data.invite.id)
    const unused = await request('/api/assets/invites', {
      ...left,
      body: { ...pkg, assetRefs: ['knowledge:alloy-notes'] },
    })
    assert.equal(unused.status, 201)
    const unusedVolume = pool.name('asset', unused.data.invite.id)
    assert.deepEqual(await assetVolumes(pool), [volume, unusedVolume].sort())
    store.run('UPDATE links SET expires=0 WHERE id=?', unused.data.invite.id)
    const expired = await request(
      '/api/assets/invites?projectPath=' + encodeURIComponent(projectPath),
      left,
    )
    assert.equal(expired.data.invites.find((row) => row.id === unused.data.invite.id).active, false)
    assert.equal(
      (await request(new URL(unused.data.inviteUrl).pathname, { cookie: bCookie })).status,
      410,
    )
    await pool.sweepSnapshots()
    assert.deepEqual(await assetVolumes(pool), [volume])
    assert.equal(
      (await request(assetUrl + '/accept', { cookie: bCookie, body: {}, form: true })).status,
      303,
    )
    // Expiration closes admissions without destroying existing mounts.
    store.run('UPDATE links SET expires=0 WHERE id=?', dataLink.data.invite.id)
    await pool.sweepSnapshots()
    assert.deepEqual(await assetVolumes(pool), [volume])
    const imported = await enter(bCookie)
    assert.match((await request('/api/matos/assets?refresh=1', imported)).text, /alloy-notes/)
    await run(b.id, 'test ! -e ' + sharedDir)
    assert.equal(
      (await request('/api/assets/invites/' + dataLink.data.invite.id + '/revoke', { ...left, body: {} }))
        .status,
      200,
    )
    assert.equal(store.mounts(b.id).length, 0)
    assert.deepEqual(await assetVolumes(pool), [])
    const again = await request('/api/assets/invites', {
      ...left,
      body: { ...pkg, assetRefs: ['knowledge:alloy-notes'] },
    })
    assert.equal(again.status, 201)
    const sharedAsset = new URL(again.data.inviteUrl).pathname
    assert.equal(
      (await request(sharedAsset + '/accept', { cookie: bCookie, body: {}, form: true })).status,
      303,
    )
    assert.equal(store.mounts(b.id).length, 1)
    assert.equal((await request('/api/projects/' + projectId, { ...left, method: 'DELETE' })).status, 200)
    assert.equal((await request(sharedAsset, { cookie: bCookie })).status, 404)
    assert.equal(store.mounts(b.id).length, 0)
    assert.deepEqual(await assetVolumes(pool), [])
    await run(admin.id, 'test -f "' + root + '/asset.json"')
  },
)

test('invite links are bound to the owner, kind, usage limit and live permissions', async (t) => {
  const { store, admin, post, b, bCookie, a } = await fixture(t)
  const other = await store.register({ email: 'third@example.test', password })
  store.setStatus(admin.id, other.id, 'approve')
  const key = id()
  const token = store.newLink(
    admin.id,
    'project',
    { id: id(), folder: 'Sample' },
    'Sample',
    [],
    1,
    24,
    key,
  )
  assert.throws(() => store.redeem(admin.id, 'project', token))
  assert.throws(() => store.redeem(b.id, 'asset', token))
  assert.throws(() => store.revokeLink(b.id, 'project', key))
  assert.equal(store.redeem(b.id, 'project', token), true)
  assert.equal(store.redeem(b.id, 'project', token), false)
  assert.throws(() => store.redeem(other.id, 'project', token))
  assert.deepEqual(store.affected(admin.id), [b.id])
  assert.equal(store.mounts(b.id).length, 1)
  assert.deepEqual(store.revokeLink(admin.id, 'project', key), [b.id])
  assert.equal(store.mounts(b.id).length, 0)
  assert.throws(() => store.preview(token))
  const expired = store.newLink(
    b.id,
    'asset',
    { id: id(), folder: 'Example' },
    'Assets',
    ['knowledge:test'],
    2,
    -1,
    id(),
  )
  assert.throws(() => store.redeem(other.id, 'asset', expired))
  const otherLink = store.newLink(
    b.id,
    'asset',
    { id: id(), folder: 'Example' },
    'Assets',
    ['knowledge:test'],
    2,
    1,
    id(),
  )
  store.redeem(other.id, 'asset', otherLink)
  await post('admin/status', a, { userId: b.id, action: 'disable' })
  assert.throws(() => store.preview(otherLink))
  assert.equal(store.mounts(other.id).length, 0)
  await post('workspace/open', bCookie, {}, 401)
})

test('team login is isolated from invitation redirects and workspace domains', async (t) => {
  const { request, a, store, admin } = await fixture(t)
  const external = await request('/login?redirect=https://example.invalid')
  assert.doesNotMatch(external.text, /example.invalid/)
  assert.equal((await request('/login', { host: 'untrusted.example' })).status, 403)
  const guest = await request('/admin/users')
  assert.match(guest.text, /Sign in/)
  const form = await request('/login', {
    form: true,
    body: { ...address, redirect: 'https://example.invalid' },
  })
  assert.equal(form.status, 303)
  assert.ok(form.cookie.startsWith('matos_control='))
  const browser = await request('/api/team', { cookie: a })
  assert.equal(browser.data.user.role, 'admin')
  assert.ok(!browser.text.includes('password_hash') && !browser.text.includes(store.signingKey))
  assert.equal(
    (await request('/api/me', { host: 'w-' + admin.id + '.localhost:17474', cookie: a })).status,
    401,
  )
})

const liveTest = { skip: !process.env.MATOS_TEAM_TEST_IMAGE, timeout: 300000 }

async function thirdMember({ store, post, a }) {
  const account = { ...peer, name: 'Carol', email: 'carol@example.test' }
  await post('register', '', account, 201)
  const c = store.byEmail(account.email)
  await post('admin/status', a, { userId: c.id, action: 'approve' })
  return { c, cCookie: (await post('login', '', account)).cookie }
}

test('concurrent redemption takes one seat, closed links reject preview, leaving never reopens a spent link', async (t) => {
  const f = await fixture(t)
  const { store, admin, request, bCookie, b } = f
  const { c, cCookie } = await thirdMember(f)
  const p = { id: id(), folder: 'One seat' }
  const key = id()
  const url = '/invite/' + store.newLink(admin.id, 'project', p, 'One seat', [], 1, 2, key)
  const accept = (cookie) => request(url + '/accept', { cookie, form: true, body: {} })
  const replies = await Promise.all([accept(bCookie), accept(cCookie)])
  assert.deepEqual(replies.map((r) => r.status).sort(), [303, 410])
  const winner = replies[0].status === 303 ? b : c
  assert.equal(store.mounts(winner.id).length, 1)
  for (const cookie of ['', bCookie, cCookie]) assert.equal((await request(url, { cookie })).status, 410)
  assert.deepEqual(store.detachProject(winner.id, p.id), [winner.id])
  assert.equal(store.mounts(winner.id).length, 0)
  assert.equal((await request(url)).status, 410)
  const expired = '/invite/' + store.newLink(admin.id, 'project', p, 'Expired', [], 1, -1, id())
  for (const cookie of ['', bCookie]) assert.equal((await request(expired, { cookie })).status, 410)
  assert.equal(
    (await request(expired + '/accept', { cookie: bCookie, form: true, body: {} })).status,
    410,
  )
})

test(
  'parallel workspace opens, isolated reads and recovery after an unexpected exit',
  liveTest,
  async (t) => {
    const f = await fixture(t, true)
    const { pool, request, enter, admin, a, b, bCookie, post } = f
    const { c, cCookie } = await thirdMember(f)
    const tabs = await Promise.all([a, bCookie, cCookie, bCookie, bCookie].map(enter))
    const users = [admin, b, c, b, b]
    assert.equal(pool.running.size, 3)
    const before = users.slice(0, 3).map((u) => pool.get(u.id).cid)
    assert.equal(new Set(before).size, 3)
    const check = async () => {
      const replies = await Promise.all(
        Array.from({ length: 30 }, (_, i) =>
          request(i % 2 ? '/api/me' : '/api/health', tabs[i % tabs.length]),
        ),
      )
      for (const [i, reply] of replies.entries()) {
        assert.equal(reply.status, 200, reply.text.slice(0, 130))
        if (i % 2) assert.equal(reply.data.userId, users[i % users.length].id)
      }
    }
    await check()
    const marker = id()
    await docker(['exec', before[1], 'sh', '-ec', 'echo ' + marker + ' > "$HOME/recovery-marker"'])
    await docker(['kill', before[1]])
    // A write with an unknown outcome must never be replayed automatically.
    const pendingId = id()
    const failedWrite = await request('/api/projects', {
      ...tabs[1],
      body: { id: pendingId, name: 'Do not replay' },
    })
    assert.equal(failedWrite.status, 502)
    const reads = await Promise.all(tabs.map((tab) => request('/api/health', tab)))
    assert.deepEqual(
      reads.map((r) => r.status),
      [200, 200, 200, 200, 200],
    )
    assert.notEqual(pool.get(b.id).cid, before[1])
    assert.ok(!(await request('/api/projects', tabs[1])).data.projects.some((p) => p.id === pendingId))
    assert.equal(pool.get(admin.id).cid, before[0])
    assert.equal(pool.get(c.id).cid, before[2])
    assert.equal(
      await docker(['exec', pool.get(b.id).cid, 'cat', '/home/node/state/recovery-marker']),
      marker,
    )
    await check()
    await post('workspace/stop', bCookie)
    assert.equal((await request('/api/health', tabs[1])).status, 409)
    assert.equal(pool.get(b.id), null)
  },
)

test(
  'missing and restored shares, member departure and owner deletion survive rescans and reopening',
  liveTest,
  async (t) => {
    const f = await fixture(t, true)
    const { pool, request, enter, admin, a, b, bCookie, post, store } = f
    const { c, cCookie } = await thirdMember(f)
    const left = await enter(a)
    const projects = async (tab) => {
      const response = await request('/api/projects', tab)
      assert.equal(response.status, 200, response.text.slice(0, 100))
      return response.data.projects
    }
    const create = async (name) => {
      const projectId = id()
      const response = await request('/api/projects', {
        ...left,
        body: { id: projectId, name, metadata: { kind: 'prototype' } },
      })
      assert.ok([200, 201].includes(response.status), response.text.slice(0, 150))
      const projectPath = (await projects(left)).find((p) => p.id === projectId).overview.projectDir
      const link = await request('/api/projects/invites', { ...left, body: { projectPath, maxUses: 2 } })
      assert.equal(link.status, 201)
      const url = new URL(link.data.inviteUrl).pathname
      return { projectId, projectPath, url }
    }
    const accept = async (p, cookie) =>
      assert.equal((await request(p.url + '/accept', { cookie, form: true, body: {} })).status, 303)
    const p = await create('Leave and recover')
    const other = await create('Unaffected')
    const has = async (tab, proj) => (await projects(tab)).some((item) => item.id === proj.projectId)
    const run = (uid, ...args) => docker(['exec', pool.get(uid).cid, ...args])
    const del = (tab, proj) => request('/api/projects/' + proj.projectId, { ...tab, method: 'DELETE' })
    await Promise.all([accept(p, bCookie), accept(p, cCookie)])
    await accept(other, bCookie)
    const list = await request(
      '/api/projects/invites?projectPath=' + encodeURIComponent(p.projectPath),
      left,
    )
    assert.equal(list.data.invites[0].active, false)
    assert.equal(list.data.invites[0].usedCount, 2)
    const marker = p.projectPath + '/saved.txt'
    await run(admin.id, 'touch', marker)
    await run(admin.id, 'mv', p.projectPath, p.projectPath + '-moved')
    const missing = await enter(bCookie)
    assert.deepEqual((await request('/api/me', missing)).data.unavailableSharedProjects, [p.projectId])
    assert.equal(await has(missing, p), false)
    assert.equal(await has(missing, other), true)
    await run(admin.id, 'mv', p.projectPath + '-moved', p.projectPath)
    await post('workspace/stop', a)
    const [right, third] = await Promise.all([enter(bCookie), enter(cCookie)])
    for (const tab of [right, third]) assert.equal(await has(tab, p), true)
    assert.equal(pool.get(admin.id), null)
    await enter(a)
    await run(c.id, 'test', '-f', '/srv/projects/' + p.projectId + '/saved.txt')
    const leave = await del(right, p)
    assert.equal(leave.status, 200, leave.text.slice(0, 200))
    await new Promise((resolve) => setTimeout(resolve, 2300))
    assert.equal(await has(right, p), false)
    assert.equal(await has(await enter(bCookie), p), false)
    assert.equal(await has(right, other), true)
    assert.equal(await has(third, p), true)
    assert.equal(await has(left, p), true)
    assert.equal((await request(p.url, { cookie: bCookie })).status, 410)
    const removed = await del(left, p)
    assert.equal(removed.status, 200, removed.text.slice(0, 180))
    assert.equal((await request(p.url, { cookie: cCookie })).status, 404)
    assert.equal(store.mounts(c.id).length, 0)
    assert.equal(await has(left, p), false)
    assert.equal((await request('/api/projects', third)).status, 409)
    assert.equal(await has(await enter(cCookie), p), false)
    await run(c.id, 'test', '!', '-e', '/srv/projects/' + p.projectId)
    await run(admin.id, 'test', '-f', marker)
    assert.equal(await has(right, other), true)
  },
)

async function assetVolumes(pool) {
  const names = await docker(['volume', 'ls', '-q', '--filter', 'name=' + pool.prefix + '-asset-'])
  return names.split('\n').filter(Boolean).sort()
}

test(
  'duplicate asset creation, failed database writes and busy snapshots leave no orphaned volumes',
  liveTest,
  async (t) => {
    const { pool, request, a, store } = await fixture(t, true)
    const body = { kind: 'asset', name: 'Alloy', files: fixtureFiles() }
    const uploads = await Promise.all(
      Array.from({ length: 5 }, () => request('/api/resources', { cookie: a, body })),
    )
    assert.deepEqual(uploads.map((r) => r.status).sort(), [201, 409, 409, 409, 409])
    const keep = pool.name('asset', uploads.find((r) => r.status === 201).data.id)
    assert.deepEqual(await assetVolumes(pool), [keep])
    const bad = { kind: 'asset', id: id() }
    await assert.rejects(
      pool.writeVolume(bad, prepareFiles(bad, fixtureFiles()), async () => {
        await pool.sweepSnapshots()
        assert.ok((await assetVolumes(pool)).includes(pool.name('asset', bad.id)))
        throw Error('database failure')
      }),
      /database failure/,
    )
    assert.deepEqual(await assetVolumes(pool), [keep])
    const unused = pool.name('asset', id())
    const other = pool.name('asset', id())
    const personal = pool.name('home', id())
    const label = 'matos.team=' + store.instance
    await docker(['volume', 'create', '--label', label, unused])
    await docker(['volume', 'create', '--label', label, personal])
    await docker(['volume', 'create', '--label', 'matos.team=unrelated', other])
    const holder = await docker([
      'create',
      '--network=none',
      '--mount',
      'type=volume,source=' + unused + ',target=/snapshot,readonly',
      '--entrypoint',
      'node',
      pool.image,
      '-v',
    ])
    try {
      assert.deepEqual(await pool.sweepSnapshots(), { removed: 0, deferred: 1 })
      assert.deepEqual(await assetVolumes(pool), [keep, unused, other].sort())
    } finally {
      await docker(['rm', holder])
    }
    assert.deepEqual(await pool.sweepSnapshots(), { removed: 1, deferred: 0 })
    assert.deepEqual(await assetVolumes(pool), [keep, other].sort())
    assert.equal(await docker(['volume', 'inspect', '--format', '{{.Name}}', personal]), personal)
  },
)

test(
  'gateway process restarts preserve sessions and project data, clean stale containers and orphaned snapshots',
  liveTest,
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'matos-restart-'))
    const db = await AccountStore.open(join(dir, 'gateway'))
    const admin = await db.register(address, true)
    const instance = db.instance
    const prefix = 'matos-team-' + instance
    db.db.close()
    const probe = http.createServer()
    probe.listen(0, '127.0.0.1')
    await once(probe, 'listening')
    const port = probe.address().port
    await new Promise((resolve) => probe.close(resolve))
    const site = 'http://localhost:' + port
    const { post, enter, request } = client(port, site)
    const env = {
      ...process.env,
      MATOS_TEAM_DIR: dir,
      MATOS_TEAM_IMAGE: process.env.MATOS_TEAM_TEST_IMAGE,
      MATOS_TEAM_PORT: String(port),
      MATOS_TEAM_ORIGIN: site,
      MATOS_TEAM_CPUS: '2',
      MATOS_TEAM_MEMORY: '4g',
    }
    const containers = () => docker(['ps', '-aq', '--filter', 'label=matos.team=' + instance])
    let child
    const stop = async (signal) => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return
      const end = once(child, 'exit')
      child.kill(signal)
      const [code, killed] = await end
      if (signal === 'SIGTERM') assert.equal(code, 0)
      else assert.equal(killed, signal)
    }
    t.after(async () => {
      await stop('SIGTERM')
      for (const cid of (await containers()).split('\n').filter(Boolean)) await docker(['rm', '-f', cid])
      await cleanupDeployment(prefix)
      await rm(dir, { recursive: true, force: true })
    })
    async function start() {
      child = spawn(
        'bash',
        [fileURLToPath(new URL('../../deploy.sh', import.meta.url)), '--multi-user', 'serve'],
        {
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      )
      let logs = ''
      child.stderr.on('data', (s) => (logs += s))
      await new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', () => reject(Error('gateway exited before ready ' + logs.slice(-300))))
        child.stdout.on('data', (s) => {
          if (s.toString().includes('MatOS team ready')) resolve()
        })
      })
    }
    await start()
    const a = (await post('login', '', address)).cookie
    const asset = (
      await post('resources', a, { kind: 'asset', name: 'Alloy', files: fixtureFiles() }, 201)
    ).data.id
    const tab = await enter(a)
    const projectId = id()
    const created = await request('/api/projects', {
      ...tab,
      body: { id: projectId, name: 'Persistent', metadata: { kind: 'prototype' } },
    })
    assert.ok([200, 201].includes(created.status))
    const project = async () =>
      (await request('/api/projects', tab)).data.projects.find((p) => p.id === projectId)
    const path = (await project()).overview.projectDir + '/marker'
    const marker = id()
    await docker(['exec', await containers(), 'sh', '-ec', 'echo "$1" > "$2"', 'sh', marker, path])
    for (const signal of ['SIGTERM', 'SIGKILL']) {
      const cid = await containers()
      assert.match(cid, /^[a-f0-9]{12}$/)
      await stop(signal)
      assert.equal(await containers(), signal === 'SIGKILL' ? cid : '')
      const orphan = prefix + '-asset-' + id()
      await docker(['volume', 'create', '--label', 'matos.team=' + instance, orphan])
      await start()
      assert.equal(await containers(), '')
      assert.deepEqual(await assetVolumes({ prefix }), [prefix + '-asset-' + asset])
      assert.equal((await request('/api/team', { cookie: a })).data.user.id, admin.id)
      assert.equal((await request('/api/projects', tab)).status, 409)
      await enter(a)
      assert.notEqual(await containers(), cid)
      assert.equal((await project()).id, projectId)
      assert.equal(await docker(['exec', await containers(), 'cat', path]), marker)
      assert.match((await request('/api/matos/assets?refresh=1', tab)).text, /alloy-notes/)
    }
  },
)

test('direct project members can leave independently, owner deletion cancels invitations and accepted access', async (t) => {
  const f = await fixture(t)
  const { store, post, admin, b, a, bCookie } = f
  const { c, cCookie } = await thirdMember(f)
  const resourceId = (await post('resources', a, { kind: 'project', name: 'Direct project' }, 201)).data
    .id
  for (const [email, cookie] of [
    [peer.email, bCookie],
    [c.email, cCookie],
  ]) {
    await post('invite', a, { resourceId, email })
    await post('accept', cookie, { resourceId })
  }
  assert.deepEqual(store.detachProject(b.id, resourceId), [b.id])
  assert.equal(store.mounts(c.id).length, 1)
  assert.equal(store.mounts(admin.id).length, 1)
  assert.equal(store.mounts(b.id).length, 0)
  await post('invite', a, { resourceId, email: peer.email })
  assert.deepEqual(new Set(store.detachProject(admin.id, resourceId)), new Set([c.id, admin.id]))
  assert.equal(store.mounts(c.id).length, 0)
  assert.equal(store.accessible(b.id, true).length, 0)
  assert.equal(store.members(resourceId).length, 0)
})
