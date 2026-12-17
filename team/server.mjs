import * as pages from './ui.mjs'
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { createGatewaySession, verifyGatewaySession } from './auth.ts'
import { id, secret, digest, Problem, requireThat } from './accountStore.mjs'
import { relayAgent, readWorkspace, workspaceRequest } from './workspaces.mjs'

const ttl = 12 * 60 * 60 * 1000
function fail(status, message) {
  throw new Problem(status, message)
}
function json(res, body, status = 200) {
  const data = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
  })
  res.end(data)
}
function cookie(req, name) {
  const found = (req.headers.cookie || '')
    .split(';')
    .map((k) => k.trim())
    .filter((k) => k.startsWith(name + '='))
  return found.length === 1 ? found[0].slice(name.length + 1) : ''
}
async function readBody(req, type = 'application/json', max = 16384) {
  requireThat(req.headers['content-type']?.split(';')[0].trim() === type, 415, '请求类型不正确')
  let size = 0
  const chunks = []
  for await (const part of req) {
    size += part.length
    requireThat(size <= max, 413, '请求过大')
    chunks.push(part)
  }
  const raw = Buffer.concat(chunks).toString()
  if (type !== 'application/json') return new URLSearchParams(raw)
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    fail(400, '无效 JSON')
  }
  requireThat(data && typeof data === 'object' && !Array.isArray(data), 400, '请求格式不正确')
  return data
}
function safeHeaders(headers, upstream) {
  const blocked = new Set([
    'cookie',
    'set-cookie',
    'authorization',
    'proxy-authorization',
    'proxy-authenticate',
    'connection',
    'transfer-encoding',
    'upgrade',
    'keep-alive',
    'te',
    'trailer',
    'forwarded',
    'host',
    'referer',
    'origin',
    'clear-site-data',
    'access-control-allow-origin',
    'access-control-allow-credentials',
    'service-worker-allowed',
  ])
  for (const key of String(headers.connection || '')
    .toLowerCase()
    .split(','))
    blocked.add(key.trim())
  const result = Object.fromEntries(
    Object.entries(headers).filter(
      ([key]) =>
        !blocked.has(key) && !/^x-(forwarded|real-ip|matos|od-|original|authenticated)/.test(key),
    ),
  )
  if (upstream) {
    result.host = '127.0.0.1:17463'
    if (headers.origin) result.origin = 'http://127.0.0.1:17463'
  }
  return result
}

export function createTeamServer({ store, pool, origin, allowRegistration = true, clock = Date.now }) {
  const site = new URL(origin)
  if (
    origin !== site.origin ||
    (site.protocol !== 'https:' && !(site.protocol === 'http:' && site.hostname === 'localhost')) ||
    !/^[a-z0-9.-]+$/.test(site.hostname)
  )
    throw Error('Use http://localhost:PORT or an HTTPS origin with wildcard subdomains')
  const secure = site.protocol === 'https:'
  const controlName = (secure ? '__Host-' : '') + 'matos_control'
  const workName = (secure ? '__Host-' : '') + 'matos_workspace'
  const workOrigin = (uid) => site.protocol + '//w-' + uid + '.' + site.host
  const setCookie = (res, name, value, ms = ttl) => {
    res.setHeader(
      'Set-Cookie',
      name +
        '=' +
        value +
        '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' +
        Math.max(0, Math.floor(ms / 1000)) +
        (secure ? '; Secure' : ''),
    )
  }
  const tickets = new Map()
  const open = new Map()
  const attempts = new Map()
  // Serialize project deletion, grant creation and acceptance for the same
  // account. Do not hold a database transaction across a container operation.
  const changes = new Map()
  function change(uid, fn) {
    const previous = changes.get(uid) ?? Promise.resolve()
    const next = previous
      .catch(() => {})
      .then(fn)
      .finally(() => {
        if (changes.get(uid) === next) changes.delete(uid)
      })
    changes.set(uid, next)
    return next
  }
  function limit(key, n) {
    const current = clock()
    const entry = attempts.get(key)
    if (!entry || entry.until <= current) attempts.set(key, { count: 1, until: current + 60000 })
    else requireThat(++entry.count <= n, 429, '请求过于频繁，请稍后再试')
  }
  function closeStreams(uid, sid) {
    for (const [client, actor] of open) {
      if (actor.id === uid && (!sid || actor.sid === sid)) client.destroy()
    }
  }
  const recovering = new Map()
  // Share one recovery between tabs, including requests arriving while
  // docker run is starting. A deliberate stop cancels that recovery.
  function recover(uid, target) {
    const pending = recovering.get(uid)
    if (pending?.target === target) return pending.promise
    if (pool.get(uid) !== target) return Promise.resolve(null)
    const recovery = { target }
    recovering.set(uid, recovery)
    recovery.promise = (async () => {
      if (!(await pool.exited(target)) || recovering.get(uid) !== recovery || pool.get(uid) !== target)
        return null
      return pool.ensure(uid)
    })()
      .catch(() => null)
      .finally(() => {
        if (recovering.get(uid) === recovery) recovering.delete(uid)
      })
    return recovery.promise
  }
  const refresh = async (uid) => {
    recovering.delete(uid)
    closeStreams(uid)
    await pool.invalidate(uid)
  }
  const cleanup = setInterval(() => {
    for (const [key, value] of tickets) if (value.until <= clock()) tickets.delete(key)
    for (const [key, value] of attempts) if (value.until <= clock()) attempts.delete(key)
    for (const [stream, actor] of open) if (actor.expires <= clock()) stream.destroy()
  }, 10000)
  cleanup.unref()
  function identity(req) {
    const token = cookie(req, controlName)
    const session = verifyGatewaySession(token, store.signingKey)
    const user = session && store.session(session.key)
    if (
      user &&
      user.id === session.username &&
      user.version === session.sessionVersion &&
      user.id === session.scopeRef
    )
      return user
  }
  async function usage(uid) {
    const target = pool.get(uid)
    requireThat(target, 409, '请先启动工作区')
    const stats = await readWorkspace(target, '/api/matos/user-stats')
    if (pool.get(uid) === target) store.saveUsage(uid, stats)
  }
  function proxy(req, res, target, user, retried = false) {
    const upstream = http.request(
      {
        method: req.method,
        hostname: '127.0.0.1',
        port: 17463,
        path: req.url,
        headers: safeHeaders(req.headers, true),
        agent: relayAgent(target),
      },
      (source) => {
        const headers = safeHeaders(source.headers, false)
        headers['cache-control'] = 'private, no-store'
        if (headers.location)
          headers.location = String(headers.location).replace(
            /^http:\/\/127\.0\.0\.1:17463(?=\/)/,
            workOrigin(user.id),
          )
        res.writeHead(source.statusCode || 502, headers)
        source.once('error', () => res.destroy())
        source.pipe(res)
      },
    )
    open.set(res, user)
    res.once('close', () => {
      open.delete(res)
      upstream.destroy()
    })
    upstream.once('error', async () => {
      if (res.headersSent || res.destroyed) return res.destroy()
      // A crashed container may have disappeared under an existing browser
      // session. Never replay a write or restart an explicitly stopped session.
      if (!retried && ['GET', 'HEAD'].includes(req.method)) {
        try {
          const valid = () => store.session(cookie(req, workName), true)?.sid === user.sid
          if (valid()) {
            const replacement = await recover(user.id, target)
            if (replacement && valid() && !res.destroyed && pool.get(user.id) === replacement)
              return proxy(req, res, replacement, user, true)
          }
        } catch {
          /* The user can always explicitly reopen from the gateway. */
        }
      }
      if (!res.headersSent && !res.destroyed)
        json(res, { error: '工作区已停止，请从团队主页重新进入' }, 502)
    })
    if (retried) upstream.end()
    else req.pipe(upstream)
  }
  async function issueTicket(req, user) {
    await pool.ensure(user.id)
    requireThat(identity(req)?.sid === user.sid && pool.get(user.id), 401, '会话已失效，请重新登录')
    const ticket = secret()
    tickets.set(digest(ticket), {
      uid: user.id,
      sid: user.sid,
      until: clock() + 60000,
      expires: user.expires,
    })
    store.log(user.id, 'workspace.open', user.id)
    usage(user.id).catch(() => {})
    return { action: workOrigin(user.id) + '/__team/enter', ticket }
  }
  function view(user) {
    const data = store.overview(user)
    data.running = !!pool.get(user.id)
    if (data.accounts) for (const other of data.accounts) other.running = !!pool.get(other.id)
    return data
  }
  function linkView(l) {
    return {
      id: l.id,
      active: !l.revoked && l.expires > clock() && l.uses < l.limit_uses,
      label: l.label,
      projectLabel: l.label,
      createdAt: new Date(l.created).toISOString(),
      expiresAt: new Date(l.expires).toISOString(),
      assetRefs: JSON.parse(l.asset_refs),
      maxUses: l.limit_uses,
      usedCount: l.uses,
    }
  }
  async function workspaceLinks(req, res, url, user, target, match) {
    const kind = match[1] === 'projects' ? 'project' : 'asset'
    if (match[2] && req.method === 'POST') {
      const recipients = store.revokeLink(user.id, kind, match[2])
      await Promise.all(recipients.map(refresh))
      if (kind === 'asset') await pool.sweepSnapshots()
      return json(res, { invite: { id: match[2], revokedAt: new Date().toISOString(), active: false } })
    }
    if (req.method === 'GET') {
      const folder = url.searchParams.get('projectPath')
      return json(res, {
        invites: store
          .links(user.id, kind)
          .filter((l) => !folder || folder === '/home/node/state/projects/' + l.folder)
          .map(linkView),
      })
    }
    requireThat(req.method === 'POST', 405, 'Method not allowed')
    limit('invite:' + user.id, 20)
    const body = await readBody(req)
    const path = body.projectPath
    const prefix = '/home/node/state/projects/'
    requireThat(
      typeof path === 'string' &&
        path.startsWith(prefix) &&
        /^[^.,/\\\x00-\x1f"][^,/\\\x00-\x1f"]{0,240}$/.test(path.slice(prefix.length)),
      400,
      '仅能分享自己的工作区项目，请使用项目目录中的项目',
    )
    const { projects } = await readWorkspace(target, '/api/projects')
    const project = projects.find(
      (p) => p.overview?.projectDir === path && p.metadata?.projectLocationId === 'workspace',
    )
    requireThat(
      project && /^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,127}$/.test(project.id),
      403,
      '当前项目不在个人工作区',
    )
    const uses = body.maxUses ?? 8,
      hours = body.expiresInHours ?? 168
    requireThat(
      Number.isInteger(uses) &&
        uses >= 1 &&
        uses <= 100 &&
        Number.isInteger(hours) &&
        hours >= 1 &&
        hours <= 720,
      400,
      '邀请次数或有效期超出范围',
    )
    const refs = kind === 'asset' ? body.assetRefs : []
    const key = id()
    if (kind === 'asset') {
      requireThat(
        Array.isArray(refs) &&
          refs.length &&
          refs.length <= 64 &&
          refs.every(
            (v) =>
              typeof v === 'string' && /^[a-z][a-z0-9-]*:[a-zA-Z0-9][a-zA-Z0-9._/@+-]{0,240}$/.test(v),
          ),
        400,
        '请选择有效的资产',
      )
    }
    const commit = () => {
      requireThat(
        store.session(cookie(req, workName), true)?.sid === user.sid && pool.get(user.id) === target,
        403,
        '工作区已更新，请重试',
      )
      return store.newLink(
        user.id,
        kind,
        { id: project.id, folder: path.slice(prefix.length) },
        String(project.name).slice(0, 150),
        refs,
        uses,
        hours,
        key,
      )
    }
    const token = kind === 'asset' ? await pool.snapshot(target, path, refs, key, commit) : commit()
    const invite = store.links(user.id, kind).find((l) => l.id === key)
    const link = (kind === 'asset' ? '/asset-invite/' : '/invite/') + token
    return json(res, { invite: linkView(invite), inviteUrl: origin + link }, 201)
  }
  async function deleteProject(req, res, user, projectId) {
    const uid = user.id
    const current = pool.get(uid)
    requireThat(
      current && store.session(cookie(req, workName), true)?.sid === user.sid,
      409,
      '请重新进入工作区',
    )
    // Fail closed: invalidate grants before removing the owner's catalog entry.
    // A failed daemon operation must never leave a live grant with no owner UI.
    const targets = store.detachProject(uid, projectId)
    const self = targets.includes(uid)
    await Promise.all(targets.filter((id) => id !== uid).map(refresh))
    try {
      const deleted = await workspaceRequest(
        current,
        'DELETE',
        '/api/projects/' + encodeURIComponent(projectId),
      )
      requireThat(deleted.ok === true, 502, '项目删除失败')
    } finally {
      if (self) await refresh(uid)
      await pool.sweepSnapshots()
    }
    if (self) await pool.ensure(uid)
    return json(res, { ok: true })
  }
  async function workspace(req, res, url) {
    if (
      req.method === 'GET' &&
      (/^\/(?:asset-)?invite\/[a-f0-9]{64}$/.test(url.pathname) ||
        ['/login', '/logout', '/admin', '/password'].includes(url.pathname))
    ) {
      return pages.redirect(res, origin + url.pathname)
    }
    if (url.pathname === '/__team/enter' && req.method === 'POST') {
      requireThat(req.headers.origin === origin, 403, '入口来源无效')
      const key = digest(
        (await readBody(req, 'application/x-www-form-urlencoded', 2048)).get('ticket') || '',
      )
      const ticket = tickets.get(key)
      tickets.delete(key)
      requireThat(
        ticket && ticket.until > clock() && workOrigin(ticket.uid) === url.origin,
        403,
        '入口已失效',
      )
      const token = store.workspaceSession(ticket.sid)
      setCookie(res, workName, token, ticket.expires - clock())
      res.writeHead(303, { Location: '/' })
      return res.end()
    }
    if (url.pathname === '/__team') {
      res.writeHead(303, { Location: origin + '/' })
      return res.end()
    }
    const user = store.session(cookie(req, workName), true)
    if (!user || workOrigin(user.id) !== url.origin) {
      if (req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate')
        return pages.redirect(res, origin + '/matos')
      fail(401, '请从登录页进入工作区')
    }
    const deletion = req.method === 'DELETE' && /^\/api\/projects\/([^/]+)\/?$/i.exec(url.pathname)
    if (deletion) {
      requireThat(req.headers.origin === url.origin, 403, '请求来源无效')
      let projectId
      try {
        projectId = decodeURIComponent(deletion[1])
      } catch {
        fail(400, '无效的项目 ID')
      }
      requireThat(
        /^[a-zA-Z0-9._-]{1,128}$/.test(projectId) && !/^\.+$/.test(projectId),
        400,
        '无效的项目 ID',
      )
      return change(user.id, () => deleteProject(req, res, user, projectId))
    }
    if (recovering.has(user.id) && ['GET', 'HEAD'].includes(req.method)) {
      await recovering.get(user.id).promise
      requireThat(store.session(cookie(req, workName), true)?.sid === user.sid, 401, '请重新登录')
    }
    const target = pool.get(user.id)
    if (!target && req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate')
      return pages.redirect(res, origin + '/matos')
    requireThat(target, 409, '工作区授权已更新，请重新进入')
    if (req.headers.origin || !['GET', 'HEAD'].includes(req.method)) {
      requireThat(req.headers.origin === url.origin, 403, '请求来源无效')
    }
    // Only local, origin-form paths may be forwarded to the isolated sidecar.
    if (url.pathname === '/api/me')
      return json(res, {
        email: user.email,
        displayName: user.name,
        username: user.name,
        isAdmin: user.role === 'admin',
        userId: user.id,
        scopeRef: 'user:' + user.email,
        unavailableSharedProjects: target.unavailable ?? [],
      })
    const match = url.pathname.match(/^\/api\/(projects|assets)\/invites(?:\/([a-f0-9]{32})\/revoke)?$/)
    if (match) return change(user.id, () => workspaceLinks(req, res, url, user, target, match))
    return proxy(req, res, target, user)
  }
  async function handle(req, res) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
    const host = req.headers.host?.toLowerCase()
    requireThat(host && /^[a-z0-9.:-]+$/.test(host) && /^\/(?![\\/])/.test(req.url), 400, '请求地址无效')
    const url = new URL(req.url, site.protocol + '//' + host)
    if (
      site.hostname === 'localhost' &&
      host === site.host.replace('localhost', '127.0.0.1') &&
      req.method === 'GET'
    ) {
      return pages.redirect(res, origin + url.pathname + url.search)
    }
    if (host !== site.host) {
      requireThat(/^w-[a-f0-9]{32}\./.test(host) && host.slice(35) === site.host, 403, '无效的工作区域名')
      return workspace(req, res, url)
    }
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' " +
        site.protocol +
        '//*.' +
        site.host,
    )
    const route = url.pathname
    if (route === '/favicon.ico' && req.method === 'GET') {
      res.setHeader('Content-Type', 'image/svg+xml')
      return res.end(
        await readFile(new URL('../ui/open-design/apps/web/public/app-icon.svg', import.meta.url)),
      )
    }
    const user = identity(req)
    const get = req.method === 'GET'
    const link = route.match(/^\/(asset-invite|invite)\/([a-f0-9]{64})(\/accept)?$/)
    const registrationEnabled = allowRegistration
    if (get && link && !link[3] && !user) store.preview(link[2], clock())
    if (get && route === '/api/team')
      return json(res, user ? view(user) : { user: null, allowRegistration })
    if (get && route === '/register' && allowRegistration) return pages.registerPage(res)
    if (
      get &&
      (route === '/login' ||
        (!user &&
          (link ||
            ['/', '/matos', '/logout', '/password'].includes(route) ||
            route.startsWith('/admin'))))
    ) {
      if (user) return pages.redirect(res, '/matos')
      return pages.loginPage(res, {
        registrationEnabled,
        redirect: link ? url.pathname : url.searchParams.get('redirect'),
      })
    }
    if (get && user && ['/', '/matos'].includes(route)) {
      if (route === '/' && user.role === 'admin') return pages.redirect(res, '/admin')
      return pages.handoff(res, await issueTicket(req, user))
    }
    if (get && user && ['/password', '/logout'].includes(route))
      return pages.accountAction(res, route === '/password')
    if (get && user && ['/admin', '/admin/users', '/admin/resources', '/admin/logs'].includes(route)) {
      store.admin(user.id)
      return pages.admin(res, route, view(user))
    }
    if (get && link && user && !link[3]) {
      const preview = store.preview(link[2], clock())
      requireThat(preview.kind === (link[1] === 'invite' ? 'project' : 'asset'), 404, '邀请类型无效')
      return pages.inviteLanding(res, preview, route + '/accept')
    }
    requireThat(req.method === 'POST', 404, '未找到接口')
    requireThat(req.headers.origin === origin, 403, '请求来源无效')
    const form = !route.startsWith('/api/')
    if (!user && !['/api/register', '/api/login', '/login', '/register'].includes(route))
      fail(401, '请登录')
    const endpoint = form ? '/api' + route : route
    if (endpoint === '/api/register' || endpoint === '/api/login')
      limit('ip:' + req.socket.remoteAddress, 60)
    const body = form
      ? Object.fromEntries(await readBody(req, 'application/x-www-form-urlencoded'))
      : await readBody(
          req,
          'application/json',
          user && route === '/api/resources' ? 15 * 1024 * 1024 : 16384,
        )
    if (endpoint === '/api/register') {
      requireThat(allowRegistration, 403, '注册已关闭')
      if (form) {
        requireThat(body.password === body.confirmPassword, 400, '两次输入的密码不一致')
        body.name = body.displayName
      }
      await store.register(body)
      if (form)
        return pages.accountPage(
          res,
          'Request submitted',
          '<p class="auth-footnote">Your account is pending approval. <a href="/login">Back to login</a></p>',
        )
      return json(res, { pending: true }, 201)
    }
    if (endpoint === '/api/login') {
      limit('login:' + String(body.email).trim().toLowerCase(), 12)
      const account = await store.authenticate(body.email, body.password)
      if (user) {
        store.logout(user)
        closeStreams(user.id, user.sid)
      }
      const { key, expires } = store.startSession(account, ttl)
      setCookie(
        res,
        controlName,
        createGatewaySession(
          {
            username: account.id,
            scopeRef: account.id,
            expiresAt: new Date(expires).toISOString(),
            sessionVersion: account.version,
            key,
          },
          store.signingKey,
        ),
      )
      if (form)
        return pages.redirect(
          res,
          pages.gatewayLoginRedirect(body.redirect) || (account.role === 'admin' ? '/admin' : '/matos'),
        )
      return json(res, { ok: true })
    }
    if (link?.[3]) {
      await change(user.id, async () => {
        if (store.redeem(user.id, link[1] === 'invite' ? 'project' : 'asset', link[2], clock()))
          await refresh(user.id)
      })
      return pages.redirect(res, '/matos')
    }
    const action = route.match(/^\/admin\/users\/(approve|reject|disable|enable|reopen)$/)
    if (action) {
      store.admin(user.id)
      const account = store.byEmail(body.email)
      requireThat(account, 404, '账户不存在')
      const targets = [account.id, ...store.affected(account.id)]
      store.setStatus(user.id, account.id, action[1])
      if (['disable', 'enable'].includes(action[1])) await Promise.all(targets.map(refresh))
      return pages.redirect(res, '/admin/users')
    }
    if (route === '/admin/resources/refresh') {
      store.admin(user.id)
      await usage(body.userId)
      return pages.redirect(res, '/admin/resources')
    }
    if (form) requireThat(['/logout', '/password'].includes(route), 404, '未找到接口')
    const uid = user.id
    const targetId = String(body.userId || '')
    const rid = String(body.resourceId || '')
    switch (endpoint) {
      case '/api/logout':
        store.logout(user)
        closeStreams(uid, user.sid)
        setCookie(res, controlName, '', 0)
        break
      case '/api/password':
        await store.changePassword(uid, body.current, body.password)
        closeStreams(uid)
        setCookie(res, controlName, '', 0)
        break
      case '/api/admin/status': {
        store.admin(uid)
        const users = [targetId, ...store.affected(targetId)]
        store.setStatus(uid, targetId, body.action)
        if (['disable', 'enable'].includes(body.action)) await Promise.all(users.map(refresh))
        break
      }
      case '/api/workspace/open':
        return json(res, await issueTicket(req, user))
      case '/api/workspace/stop':
        if (targetId && targetId !== uid) store.admin(uid)
        await refresh(targetId || uid)
        store.log(uid, 'workspace.stop', targetId || uid)
        break
      case '/api/resources': {
        const name = String(body.name || '').trim()
        requireThat(name && name.length <= 100 && !/[\x00-\x1f]/.test(name), 400, '请输入资源名称')
        const resource = { id: id(), kind: body.kind, name }
        requireThat(['asset', 'project'].includes(resource.kind), 400, '请选择资源类型')
        limit('create:' + uid, 15)
        await change(uid, async () => {
          await pool.prepare(resource, body.files, uid)
          await refresh(uid)
        })
        return json(res, { id: resource.id }, 201)
      }
      case '/api/invite':
        store.invite(uid, rid, body.email)
        break
      case '/api/accept':
      case '/api/decline':
        store.respond(uid, rid, route === '/api/accept')
        if (route === '/api/accept') await refresh(uid)
        break
      case '/api/revoke':
        store.revoke(uid, rid, targetId)
        await refresh(targetId)
        break
      case '/api/usage':
        if (targetId && targetId !== uid) store.admin(uid)
        await usage(targetId || uid)
        break
      default:
        fail(404, '未找到接口')
    }
    if (form) return pages.redirect(res, '/login')
    json(res, { ok: true })
  }
  const server = http.createServer((req, res) =>
    handle(req, res).catch((err) => {
      if (res.headersSent) return res.destroy()
      if (!(err instanceof Problem)) console.error('Team request failed:', err.message.slice(0, 240))
      if (req.headers.accept?.includes('text/html') && req.headers.host === site.host) {
        const text = err instanceof Problem ? err.message : '工作区暂时无法启动，请检查网关日志'
        return pages.accountPage(
          res,
          'MatOS',
          '<p class="auth-footnote">' +
            text.replace(/[<>&]/g, '') +
            '</p><p class="auth-footnote"><a href="/">Return to MatOS</a></p>',
          err.status || 500,
        )
      }
      json(
        res,
        { error: err instanceof Problem ? err.message : '服务操作失败，请检查网关日志' },
        err instanceof Problem ? err.status : 500,
      )
    }),
  )
  // One sampler at a time. Never start an inactive workspace for accounting.
  let sampling = false
  const timer = setInterval(async () => {
    if (sampling) return
    sampling = true
    try {
      await pool.sweepSnapshots?.()
      for (const uid of pool.running?.keys() ?? []) {
        if (!server.listening) break
        await usage(uid).catch(() => {})
      }
    } finally {
      sampling = false
    }
  }, 300000)
  timer.unref()
  server.on('close', () => {
    clearInterval(cleanup)
    clearInterval(timer)
  })
  return server
}
