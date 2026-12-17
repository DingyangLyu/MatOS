// The full-edition gateway supplies the HTML, typography and navigation.
import { loginPage, registerPage, authPage, gatewayLoginRedirect } from './main/authRoutes.ts'
import { adminUsersPage, auditSection } from './main/adminUsersRoutes.ts'
import { adminPage, dataTable, fieldValue, statusBadge } from './main/adminLayout.ts'
import { metric } from './main/adminDashboardRoutes.ts'
import { invitePage } from './main/projectInviteRoutes.ts'
import { html, escapeHtml as esc } from './main/httpUtils.ts'
import { MATOS_PRODUCT_NAME } from './main/brand.ts'

export { loginPage, registerPage, gatewayLoginRedirect }
export function redirect(res, location) {
  res.writeHead(303, { Location: location })
  res.end()
}
export function accountPage(res, title, content, status = 200) {
  html(
    res,
    status,
    authPage({
      title: MATOS_PRODUCT_NAME,
      eyebrow: 'Secure ' + MATOS_PRODUCT_NAME + ' access',
      heading: 'Welcome to ' + MATOS_PRODUCT_NAME,
      subheading: 'Sign in to enter your personal agentic science workspace.',
      panelTitle: title,
      panelBody: content,
    }),
  )
}
export function accountAction(res, password) {
  const inputs = password
    ? '<label><span>Current password</span><input autocomplete="current-password" type="password" name="current" required></label>' +
      '<label><span>New password</span><input autocomplete="new-password" type="password" name="password" minlength="12" required></label>'
    : ''
  const title = password ? 'Change password' : 'Log out'
  accountPage(
    res,
    title,
    '<form class="auth-form" method="post">' +
      inputs +
      '<button type="submit">' +
      title +
      '</button></form><p class="auth-footnote"><a href="/matos">Back to MatOS</a></p>' +
      (password ? '' : '<p class="auth-footnote"><a href="/password">Change password</a></p>'),
  )
}
export function handoff(res, { action, ticket }) {
  accountPage(
    res,
    'Opening ' + MATOS_PRODUCT_NAME,
    '<form class="auth-form" action="' +
      esc(action) +
      '" method="post"><input type="hidden" name="ticket" value="' +
      esc(ticket) +
      '">' +
      '<button type="submit">Enter workspace</button></form><script>document.forms[0].submit()</script>',
  )
}
export function inviteLanding(res, link, action) {
  const project = link.kind === 'project'
  const title = project ? 'Import shared project' : 'Import shared assets'
  const summary = project
    ? 'Read/write access to project files and conversations.'
    : 'Read-only access to the selected asset snapshot. No project access.'
  invitePage({
    res,
    title,
    body:
      '<h1>' +
      title +
      '</h1><div class="card"><div class="project-meta"><strong>' +
      esc(link.label) +
      '</strong><span class="muted">Shared by ' +
      esc(link.email) +
      '</span><span class="muted">' +
      summary +
      '</span><span class="muted">Only accept trusted content. Import restarts your workspace. Save your work first.</span></div>' +
      '<form method="post" action="' +
      esc(action) +
      '"><div class="actions"><button type="submit">' +
      (project ? 'Import project' : 'Import assets') +
      '</button><a class="button secondary" href="/matos">Cancel</a></div></form></div>',
  })
}
export function admin(res, path, view) {
  const users = view.accounts.map((u) => ({
    ...u,
    displayName: u.name,
    scopeRef: 'user:' + u.id,
    isAdmin: u.role === 'admin',
    status: { active: 'approved', pending: 'pending_admin' }[u.status] || u.status,
    createdAt: new Date(u.created_at).toISOString(),
  }))
  const auditEvents = view.events.map((e) => ({
    actorEmail: e.actor,
    targetEmail: e.target,
    type: e.action,
    createdAt: new Date(e.at).toISOString(),
  }))
  if (path === '/admin/users')
    return adminUsersPage({ res, users, roles: [], account: view.user, auditEvents })
  const resources = path === '/admin/resources'
  const logs = path === '/admin/logs'
  const body = logs
    ? auditSection(auditEvents)
    : resources
      ? '<section class="panel"><h2>Workspace usage</h2>' +
        dataTable({
          columns: [
            { label: 'Account', kind: 'title' },
            { label: 'Status', kind: 'badge' },
            { label: 'Tokens' },
            { label: 'Sessions' },
            { label: 'Messages' },
            { label: 'Tool calls' },
            { label: 'Updated (UTC)' },
            { label: 'Actions', kind: 'actions' },
          ],
          rows: users
            .filter((u) => u.status === 'approved')
            .map((u) => [
              fieldValue(u.email),
              statusBadge(u.running ? 'running' : 'stopped'),
              fieldValue(u.tokens),
              fieldValue(u.sessions),
              fieldValue(u.messages),
              fieldValue(u.tools),
              fieldValue(
                u.refreshed ? new Date(u.refreshed).toISOString().slice(0, 19).replace('T', ' ') : null,
              ),
              u.running
                ? '<form method="post" action="/admin/resources/refresh"><input type="hidden" name="userId" value="' +
                  u.id +
                  '"><button class="secondary">Refresh</button></form>'
                : '—',
            ]),
          emptyMessage: 'No active users.',
        }) +
        '<p class="muted">Recorded activity since the first session. Stopped workspaces show the last available snapshot.</p></section>'
      : '<section class="grid metrics">' +
        metric('Pending approval', users.filter((u) => u.status === 'pending_admin').length) +
        metric('Approved users', users.filter((u) => u.status === 'approved').length) +
        metric('Running workspaces', users.filter((u) => u.running).length) +
        metric(
          'Recorded tokens',
          users.reduce((sum, u) => sum + (u.tokens || 0), 0).toLocaleString('en-US'),
        ) +
        '</section><section class="panel"><h2>Quick Checks</h2><div class="actions quick-actions">' +
        '<a class="button secondary" href="/admin/users">Review pending approvals</a>' +
        '<a class="button secondary" href="/admin/resources">Workspace usage</a>' +
        '<a class="button secondary" href="/admin/logs">Account audit</a></div></section>' +
        auditSection(auditEvents)
  html(
    res,
    200,
    adminPage({
      title: logs ? 'Logs' : resources ? 'Resources' : 'Overview',
      active: logs ? 'logs' : resources ? 'resources' : 'overview',
      accountLabel: view.user.email,
      body: '<div class="stack">' + body + '</div>',
    }),
  )
}
