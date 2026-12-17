import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'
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
async function fixture(t, live = false) {
  const dir = await mkdtemp(join(tmpdir(), 'matos-test-'))
  const store = await AccountStore.open(dir)
  const admin = await store.register(address, true)
  const pool = live
    ? new DockerWorkspaces(store, { image: process.env.MATOS_TEAM_TEST_IMAGE })
    : {
        get: () => null,
        invalidate: async () => {},
        prepare: async () => {},
        close: async () => {},
      }
  const server = createTeamServer({ store, pool, origin })
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    await pool.close()
    if (live) {
      const names = await docker([
        'volume',
        'ls',
        '--format',
        '{{.Name}}',
        '--filter',
        'name=' + pool.prefix,
      ])
      for (const name of names.split('\n'))
        if (name.startsWith(pool.prefix + '-')) await docker(['volume', 'rm', name])
      await docker(['network', 'rm', pool.prefix]).catch(() => {})
    }
    store.db.close()
    await rm(dir, { recursive: true, force: true })
  })
  if (live) await pool.initialize()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  function request(
    path,
    { cookie = '', body, host = 'localhost:17474', from = origin, form = false } = {},
  ) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: server.address().port,
          path,
          method: body ? 'POST' : 'GET',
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
  const a = (await post('login', '', address)).cookie
  await post('register', '', { ...peer, role: 'admin' }, 201)
  const b = store.byEmail(peer.email)
  assert.equal(b.role, 'member')
  await post('login', '', peer, 403)
  await post('admin/status', a, { userId: b.id, action: 'approve' })
  const bCookie = (await post('login', '', peer)).cookie
  async function enter(cookie) {
    const { data } = await post('workspace/open', cookie)
    const host = new URL(data.action).host
    const enter = { host, form: true, body: { ticket: data.ticket } }
    const session = await request('/__team/enter', enter)
    assert.equal(session.status, 303, session.text.slice(0, 120))
    assert.equal((await request('/__team/enter', enter)).status, 403)
    return { host, from: 'http://' + host, cookie: session.cookie }
  }
  return { store, admin, pool, request, post, a, b, bCookie, enter }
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
    assert.equal(
      (await request(assetUrl + '/accept', { cookie: bCookie, body: {}, form: true })).status,
      303,
    )
    const imported = await enter(bCookie)
    assert.match((await request('/api/matos/assets?refresh=1', imported)).text, /alloy-notes/)
    await run(b.id, 'test ! -e ' + sharedDir)
    assert.equal(
      (await request('/api/assets/invites/' + dataLink.data.invite.id + '/revoke', { ...left, body: {} }))
        .status,
      200,
    )
    assert.equal(store.mounts(b.id).length, 0)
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
