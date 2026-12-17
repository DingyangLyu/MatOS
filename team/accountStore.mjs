// Public team subset of the MatOS gateway. Access is checked against SQLite,
// never against a role or workspace id supplied by a browser.
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { mkdir, chmod } from 'node:fs/promises'
import { join } from 'node:path'
import { hashGatewayPassword, verifyGatewayPassword, burnGatewayPasswordVerification } from './auth.ts'
import { openGatewaySqliteDatabase } from './sqlite.ts'

export const id = () => randomBytes(16).toString('hex')
export const secret = () => randomBytes(32).toString('hex')
export const digest = (s) => createHash('sha256').update(s).digest('hex')
export class Problem extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}
export function requireThat(ok, status, message) {
  if (!ok) throw new Problem(status, message)
}
function emailOf(value) {
  const email = String(value ?? '')
    .trim()
    .toLowerCase()
  requireThat(
    email.length <= 254 && /^[^@\s]+@[^@\s.]+(?:\.[^@\s.]+)+$/.test(email),
    400,
    '请填写有效邮箱',
  )
  return email
}
function checkPassword(s) {
  requireThat(
    typeof s === 'string' && s.length >= 12 && s.length <= 256,
    400,
    '密码长度为 12 至 256 个字符',
  )
}
const linkUses =
  '(SELECT COUNT(*) FROM redemptions WHERE link_id=l.id)+COALESCE((SELECT total FROM departures WHERE link_id=l.id),0)'
const userFields = 'id,email,name,role,status,created_at,version'
export class AccountStore {
  static async open(dir) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await chmod(dir, 0o700)
    const path = join(dir, 'accounts.sqlite')
    const db = await openGatewaySqliteDatabase(path)
    await chmod(path, 0o600)
    return new AccountStore(db)
  }
  constructor(db) {
    this.db = db
    db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;')
    db.exec(
      [
        'CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY,value TEXT NOT NULL)',
        "CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,name TEXT NOT NULL,password_hash TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('member','admin')),status TEXT NOT NULL CHECK(status IN ('pending','active','disabled','rejected')),version INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL)",
        'CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL,workspace_key TEXT UNIQUE)',
        "CREATE TABLE IF NOT EXISTS resources (id TEXT PRIMARY KEY,kind TEXT CHECK(kind IN ('project','asset')),owner TEXT NOT NULL REFERENCES users(id),name TEXT NOT NULL,asset_ref TEXT,created_at INTEGER NOT NULL)",
        "CREATE TABLE IF NOT EXISTS members (resource_id TEXT REFERENCES resources(id) ON DELETE CASCADE,user_id TEXT REFERENCES users(id),status TEXT CHECK(status IN ('invited','accepted')),PRIMARY KEY(resource_id,user_id))",
        'CREATE INDEX IF NOT EXISTS user_memberships ON members(user_id)',
        "CREATE TABLE IF NOT EXISTS links (id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id),kind TEXT NOT NULL CHECK(kind IN ('project','asset')),project TEXT NOT NULL,folder TEXT NOT NULL,label TEXT NOT NULL,asset_refs TEXT NOT NULL,token TEXT NOT NULL UNIQUE,limit_uses INTEGER NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,revoked INTEGER)",
        'CREATE TABLE IF NOT EXISTS redemptions (link_id TEXT REFERENCES links(id),user_id TEXT REFERENCES users(id),created INTEGER NOT NULL,PRIMARY KEY(link_id,user_id))',
        'CREATE TABLE IF NOT EXISTS departures (link_id TEXT PRIMARY KEY REFERENCES links(id),total INTEGER NOT NULL)',
        'CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY,at INTEGER NOT NULL,actor TEXT,action TEXT NOT NULL,target TEXT,resource TEXT)',
        'CREATE TABLE IF NOT EXISTS usage (user_id TEXT PRIMARY KEY REFERENCES users(id),tokens INTEGER NOT NULL,sessions INTEGER NOT NULL,messages INTEGER NOT NULL,tools INTEGER NOT NULL,day_from TEXT,day_to TEXT,refreshed INTEGER NOT NULL)',
      ].join(';\n'),
    )
    for (const k of ['instance', 'signing_key'])
      this.run('INSERT OR IGNORE INTO settings VALUES (?,?)', k, secret())
    this.instance = this.one("SELECT value FROM settings WHERE name='instance'").value.slice(0, 16)
    this.signingKey = this.one("SELECT value FROM settings WHERE name='signing_key'").value
  }
  one(sql, ...params) {
    return this.db.query(sql).get(...params)
  }
  all(sql, ...params) {
    return this.db.query(sql).all(...params)
  }
  run(sql, ...params) {
    return this.db.query(sql).run(...params)
  }
  log(actor, action, target = null, resource = null) {
    this.run(
      'INSERT INTO audit(at,actor,action,target,resource) VALUES(?,?,?,?,?)',
      Date.now(),
      actor,
      action,
      target,
      resource,
    )
  }
  byId(uid) {
    return this.one('SELECT ' + userFields + ' FROM users WHERE id=?', uid)
  }
  byEmail(email) {
    return this.one('SELECT ' + userFields + ' FROM users WHERE email=?', emailOf(email))
  }
  active(uid) {
    const user = this.byId(uid)
    requireThat(user?.status === 'active', 401, '登录已失效')
    return user
  }
  admin(uid) {
    const user = this.active(uid)
    requireThat(user.role === 'admin', 403, '仅管理员可操作')
    return user
  }
  hasAdmin() {
    return !!this.one("SELECT 1 FROM users WHERE role='admin' AND status='active'")
  }
  async register({ email, password, name }, bootstrap = false) {
    email = emailOf(email)
    name = String(name || email.split('@')[0]).trim()
    requireThat(name && name.length <= 80, 400, '请填写 1 至 80 字的姓名')
    checkPassword(password)
    const hash = await hashGatewayPassword(password)
    return this.db.transaction(() => {
      requireThat(!bootstrap || !this.hasAdmin(), 409, '管理员已存在')
      requireThat(!this.byEmail(email), 409, '该邮箱已注册')
      const uid = id()
      this.run(
        'INSERT INTO users(id,email,name,password_hash,role,status,created_at) VALUES(?,?,?,?,?,?,?)',
        uid,
        email,
        name,
        hash,
        bootstrap ? 'admin' : 'member',
        bootstrap ? 'active' : 'pending',
        Date.now(),
      )
      this.log(uid, bootstrap ? 'admin.init' : 'register', uid)
      return this.byId(uid)
    })
  }
  async authenticate(email, password) {
    email = emailOf(email)
    requireThat(typeof password === 'string' && password.length <= 256, 400, '请检查密码')
    const record = this.one('SELECT * FROM users WHERE email=?', email)
    if (!record) await burnGatewayPasswordVerification(password)
    requireThat(
      record && (await verifyGatewayPassword(password, record.password_hash)),
      401,
      '账号或密码不正确',
    )
    const user = this.byId(record.id)
    requireThat(
      user.version === record.version && user.status === 'active',
      403,
      user.status === 'pending' ? '账户正等待管理员审批' : '账户未启用',
    )
    return user
  }
  async changePassword(uid, current, password) {
    checkPassword(password)
    const user = await this.authenticate(this.active(uid).email, current)
    const hash = await hashGatewayPassword(password)
    this.db.transaction(() => {
      requireThat(this.active(uid).version === user.version, 409, '账户已更新，请重新登录')
      this.run('UPDATE users SET password_hash=?,version=version+1 WHERE id=?', hash, uid)
      this.run('DELETE FROM sessions WHERE user_id=?', uid)
      this.log(uid, 'password.change', uid)
    })
  }
  setStatus(actor, uid, action) {
    const transitions = {
      approve: ['pending', 'active'],
      reject: ['pending', 'rejected'],
      disable: ['active', 'disabled'],
      enable: ['disabled', 'active'],
      reopen: ['rejected', 'pending'],
    }
    return this.db.transaction(() => {
      this.admin(actor)
      const user = this.byId(uid)
      requireThat(
        user && user.role !== 'admin' && Object.hasOwn(transitions, action),
        400,
        '无法进行此操作',
      )
      const [from, to] = transitions[action]
      requireThat(user.status === from, 409, '账户状态已变化')
      this.run('UPDATE users SET status=?,version=version+1 WHERE id=?', to, uid)
      this.run('DELETE FROM sessions WHERE user_id=?', uid)
      this.log(actor, 'account.' + action, uid)
      return this.byId(uid)
    })
  }
  startSession(user, ttl) {
    const key = secret()
    const expires = Date.now() + ttl
    this.run('DELETE FROM sessions WHERE expires<=?', Date.now())
    this.run('INSERT INTO sessions(id,user_id,expires) VALUES(?,?,?)', digest(key), user.id, expires)
    this.log(user.id, 'login')
    return { key, expires }
  }
  session(key, workspace = false) {
    if (!key || !/^[0-9a-f]{64}$/.test(key)) return
    return this.one(
      "SELECT u.id,u.email,u.name,u.role,u.version,s.id AS sid,s.expires FROM users u JOIN sessions s ON u.id=s.user_id WHERE u.status='active' AND s.expires>? AND s." +
        (workspace ? 'workspace_key' : 'id') +
        '=?',
      Date.now(),
      digest(key),
    )
  }
  workspaceSession(sid) {
    // Several tabs may open the same login concurrently. A new handoff must
    // not silently invalidate a sibling tab's workspace cookie.
    const key = createHmac('sha256', this.signingKey)
      .update('workspace-session:' + sid)
      .digest('hex')
    this.run('UPDATE sessions SET workspace_key=? WHERE id=?', digest(key), sid)
    requireThat(this.session(key, true), 401, '请重新登录')
    return key
  }
  logout(session) {
    this.run('DELETE FROM sessions WHERE id=?', session.sid)
    this.log(session.id, 'logout')
  }
  assertResourceAvailable(uid, resource) {
    this.active(uid)
    if (resource.kind !== 'asset') return
    const exists = this.mounts(uid).some(
      (row) =>
        row.asset_ref === resource.assetRef ||
        row.refs?.some((ref) => ref.split('@')[0] === resource.assetRef),
    )
    requireThat(!exists, 409, '已有相同标识的资产')
  }
  createResource(uid, resource) {
    const { id: rid, name, kind, assetRef } = resource
    this.db.transaction(() => {
      this.assertResourceAvailable(uid, resource)
      this.run(
        'INSERT INTO resources VALUES (?,?,?,?,?,?)',
        rid,
        kind,
        uid,
        name,
        assetRef || null,
        Date.now(),
      )
      this.log(uid, kind + '.create', null, rid)
    })
  }
  owned(uid, rid) {
    this.active(uid)
    const resource = this.one('SELECT * FROM resources WHERE id=? AND owner=?', rid, uid)
    requireThat(resource, 403, '仅所有者可管理这项资源')
    return resource
  }
  accessible(uid, includePending = false) {
    this.active(uid)
    return this.all(
      "SELECT r.*,u.name AS owner_name,u.email AS owner_email,CASE WHEN r.owner=? THEN 'owner' ELSE m.status END AS access FROM resources r JOIN users u ON r.owner=u.id LEFT JOIN members m ON m.user_id=? AND m.resource_id=r.id WHERE u.status='active' AND (r.owner=? OR m.status='accepted' OR (m.status='invited' AND ?=1)) ORDER BY r.id",
      uid,
      uid,
      uid,
      Number(includePending),
    )
  }
  members(rid) {
    return this.all(
      'SELECT u.id,u.name,u.email,m.status FROM members m JOIN users u ON u.id=m.user_id WHERE m.resource_id=? ORDER BY u.name',
      rid,
    )
  }
  invite(uid, rid, email) {
    return this.db.transaction(() => {
      const resource = this.owned(uid, rid)
      const user = this.byEmail(email)
      requireThat(user?.status === 'active' && user.id !== uid, 400, '请输入另一位已启用成员的邮箱')
      requireThat(
        !this.one('SELECT 1 FROM members WHERE resource_id=? AND user_id=?', rid, user.id),
        409,
        '已邀请或已加入',
      )
      this.run("INSERT INTO members VALUES(?,?,'invited')", rid, user.id)
      this.log(uid, resource.kind + '.invite', user.id, rid)
      return user.id
    })
  }
  respond(uid, rid, accept) {
    this.db.transaction(() => {
      const item = this.accessible(uid, true).find((r) => r.id === rid && r.access === 'invited')
      requireThat(item, 403, '邀请无效或已撤销')
      if (accept) {
        this.assertResourceAvailable(uid, { kind: item.kind, assetRef: item.asset_ref })
        this.run("UPDATE members SET status='accepted' WHERE resource_id=? AND user_id=?", rid, uid)
      } else this.run('DELETE FROM members WHERE resource_id=? AND user_id=?', rid, uid)
      this.log(uid, item.kind + (accept ? '.accept' : '.decline'), uid, rid)
    })
  }
  revoke(actor, rid, uid) {
    this.db.transaction(() => {
      this.active(actor)
      if (actor !== uid) this.owned(actor, rid)
      requireThat(
        this.one('SELECT 1 FROM members WHERE resource_id=? AND user_id=?', rid, uid),
        404,
        '未找到该成员',
      )
      this.run('DELETE FROM members WHERE resource_id=? AND user_id=?', rid, uid)
      this.log(actor, 'access.revoke', uid, rid)
    })
  }
  newLink(owner, kind, source, label, refs, uses, hours, linkId) {
    const token = secret()
    this.db.transaction(() => {
      this.active(owner)
      const now = Date.now()
      this.run(
        'INSERT INTO links VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL)',
        linkId,
        owner,
        kind,
        source.id,
        source.folder,
        label,
        JSON.stringify(refs),
        digest(token),
        uses,
        now,
        now + hours * 3600000,
      )
      this.log(owner, kind + '.link', null, linkId)
    })
    return token
  }
  links(uid, kind) {
    return this.all(
      'SELECT l.*, ' +
        linkUses +
        ' AS uses FROM links l WHERE owner=? AND kind=? AND revoked IS NULL ORDER BY created DESC',
      uid,
      kind,
    )
  }
  preview(token, now = Date.now()) {
    const link = this.one(
      'SELECT l.*,u.email,' +
        linkUses +
        " AS uses FROM links l JOIN users u ON u.id=l.owner WHERE token=? AND l.revoked IS NULL AND u.status='active'",
      digest(token),
    )
    requireThat(link, 404, '邀请无效或已撤销')
    if (now !== null) this.assertJoinable(link, now)
    return link
  }
  assertJoinable(link, now) {
    requireThat(link.expires > now, 410, '邀请已过期')
    requireThat(link.uses < link.limit_uses, 410, '邀请使用次数已满')
  }
  redeem(uid, kind, token, now = Date.now()) {
    return this.db.transaction(() => {
      this.active(uid)
      const link = this.preview(token, null)
      requireThat(link.kind === kind && link.owner !== uid, 403, '无法接受这份邀请')
      if (this.one('SELECT 1 FROM redemptions WHERE user_id=? AND link_id=?', uid, link.id)) return false
      this.assertJoinable(link, now)
      if (kind === 'project')
        requireThat(
          !this.mounts(uid).some((r) => r.mountId === link.project || r.id === link.project),
          409,
          '已加入同名项目',
        )
      else {
        const existing = new Set(
          this.mounts(uid)
            .flatMap((row) => row.refs ?? (row.asset_ref ? [row.asset_ref] : []))
            .map((ref) => ref.split('@')[0]),
        )
        requireThat(
          !JSON.parse(link.asset_refs).some((ref) => existing.has(ref.split('@')[0])),
          409,
          '已有相同资产授权',
        )
      }
      this.run('INSERT INTO redemptions VALUES (?,?,?)', link.id, uid, Date.now())
      this.log(uid, kind + '.redeem', link.owner, link.id)
      return true
    })
  }
  revokeLink(uid, kind, linkId) {
    return this.db.transaction(() => {
      this.active(uid)
      const link = this.links(uid, kind).find((x) => x.id === linkId)
      requireThat(link, 403, '仅所有者可以撤销邀请')
      const targets = this.all('SELECT user_id FROM redemptions WHERE link_id=?', linkId).map(
        (r) => r.user_id,
      )
      this.run('UPDATE links SET revoked=? WHERE id=?', Date.now(), linkId)
      this.log(uid, kind + '.revoke', null, linkId)
      return targets
    })
  }
  // The owner can revoke every link originating in a project. A recipient
  // can only release their own memberships, never another user's directory.
  detachProject(uid, projectId) {
    return this.db.transaction(() => {
      this.active(uid)
      const targets = new Set()
      const issued = this.all(
        'SELECT id FROM links WHERE owner=? AND project=? AND revoked IS NULL',
        uid,
        projectId,
      )
      for (const { id } of issued) {
        for (const member of this.all('SELECT user_id FROM redemptions WHERE link_id=?', id))
          targets.add(member.user_id)
        this.run('UPDATE links SET revoked=? WHERE id=?', Date.now(), id)
      }
      const incoming = this.all(
        "SELECT l.id FROM redemptions r JOIN links l ON l.id=r.link_id WHERE r.user_id=? AND l.project=? AND l.kind='project' AND l.revoked IS NULL",
        uid,
        projectId,
      )
      for (const { id } of incoming) {
        // Releasing a mount must not reactivate a single-use invitation.
        this.run(
          'INSERT INTO departures VALUES (?,1) ON CONFLICT(link_id) DO UPDATE SET total=total+1',
          id,
        )
        this.run('DELETE FROM redemptions WHERE link_id=? AND user_id=?', id, uid)
      }
      const direct = this.one("SELECT owner FROM resources WHERE kind='project' AND id=?", projectId)
      if (direct?.owner === uid) {
        for (const m of this.members(projectId)) if (m.status === 'accepted') targets.add(m.id)
        // Keep the source volume for the administrator to recover, as with
        // native projects backed by directories outside the daemon catalog.
        this.run('DELETE FROM resources WHERE id=?', projectId)
      } else if (direct) {
        const membership = this.one(
          'SELECT status FROM members WHERE resource_id=? AND user_id=?',
          projectId,
          uid,
        )
        if (membership) {
          this.run('DELETE FROM members WHERE resource_id=? AND user_id=?', projectId, uid)
          if (membership.status === 'accepted') targets.add(uid)
        }
      }
      if (incoming.length || direct?.owner === uid) targets.add(uid)
      if (issued.length || targets.size)
        this.log(
          uid,
          targets.has(uid) && direct?.owner !== uid ? 'project.leave' : 'project.unshare',
          null,
          projectId,
        )
      return [...targets]
    })
  }
  retainAsset(id, now = Date.now()) {
    // Expiration only closes new admissions. Never discard a snapshot in use,
    // even if a member or owner has temporarily been disabled.
    return !!this.one(
      "SELECT 1 FROM resources WHERE kind='asset' AND id=? UNION ALL " +
        "SELECT 1 FROM links l WHERE l.kind='asset' AND l.id=? AND l.revoked IS NULL AND " +
        '(l.expires>? OR EXISTS(SELECT 1 FROM redemptions r WHERE r.link_id=l.id)) LIMIT 1',
      id,
      id,
      now,
    )
  }
  mounts(uid) {
    const direct = this.accessible(uid)
    const incoming = this.all(
      "SELECT l.* FROM redemptions m JOIN links l ON l.id=m.link_id JOIN users u ON u.id=l.owner WHERE m.user_id=? AND l.revoked IS NULL AND u.status='active' ORDER BY l.id",
      uid,
    )
    return [
      ...direct,
      ...incoming.map((r) => ({
        kind: r.kind,
        id: r.id,
        mountId: r.kind === 'project' ? r.project : r.id,
        sourceOwner: r.owner,
        folder: r.folder,
        refs: JSON.parse(r.asset_refs),
      })),
    ]
  }
  affected(owner) {
    return this.all(
      "SELECT DISTINCT user_id FROM members JOIN resources ON members.resource_id=resources.id WHERE owner=? AND status='accepted' UNION SELECT user_id FROM redemptions m JOIN links l ON m.link_id=l.id WHERE l.owner=? AND l.revoked IS NULL",
      owner,
      owner,
    ).map((row) => row.user_id)
  }
  saveUsage(uid, s) {
    this.active(uid)
    const values = [s.totalTokens, s.sessionCount, s.userMessageCount, s.toolCallCount]
    requireThat(
      s.schemaVersion === 1 &&
        values.every((v) => Number.isSafeInteger(v) && v >= 0) &&
        [s.from, s.to].every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
      502,
      '工作区统计暂不可用',
    )
    this.run(
      'INSERT OR REPLACE INTO usage VALUES (?,?,?,?,?,?,?,?)',
      uid,
      ...values,
      s.from,
      s.to,
      Date.now(),
    )
  }
  overview(user) {
    this.active(user.id)
    const body = {
      user: { id: user.id, name: user.name, email: user.email, role: user.role },
      resources: this.accessible(user.id, true).map((r) => ({
        ...r,
        ...(r.access === 'owner' ? { members: this.members(r.id) } : {}),
      })),
      usage: this.one('SELECT * FROM usage WHERE user_id=?', user.id) || null,
    }
    if (user.role === 'admin') {
      this.admin(user.id)
      body.accounts = this.all(
        'SELECT u.id,u.name,u.email,u.role,u.status,u.created_at,s.tokens,s.sessions,s.messages,s.tools,s.refreshed,s.day_from,s.day_to FROM users u LEFT JOIN usage s ON s.user_id=u.id ORDER BY u.created_at',
      )
      body.events = this.all(
        'SELECT a.at,u.email AS actor,a.action,t.email AS target,r.name AS resource FROM audit a LEFT JOIN users u ON a.actor=u.id LEFT JOIN users t ON a.target=t.id LEFT JOIN resources r ON a.resource=r.id ORDER BY a.id DESC LIMIT 80',
      )
    }
    return body
  }
}
