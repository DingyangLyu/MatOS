// Adapted from MatOS main fc797082c, src/matos/gateway/adminUsersRoutes.ts.
import type { ServerResponse } from 'node:http'
import { escapeHtml, html } from './httpUtils.ts'
import { adminPage, dataTable, emptyState, fieldValue, statusBadge } from './adminLayout.ts'

type Entry = {
  email: string
  displayName: string
  status: string
  scopeRef: string
  isAdmin: boolean
  createdAt: string
}
type GatewayUsers = Entry[]
type GatewayRoles = unknown[]
type GatewayAuditEvents = { createdAt: string; type: string; actorEmail?: string; targetEmail?: string }[]
type RuntimeGatewayAccount = { email: string; username: string }

function userActionsCell(user: Entry): string {
  if (user.isAdmin) return '—'
  const [action, label] =
    user.status === 'approved'
      ? ['disable', 'Disable']
      : user.status === 'disabled'
        ? ['enable', 'Enable']
        : ['reopen', 'Review again']
  return `<div class="actions"><form method="post" action="/admin/users/${action}">
    <input type="hidden" name="email" value="${escapeHtml(user.email)}">
    <button class="${action === 'disable' ? 'danger' : 'secondary'}" type="submit">${label}</button>
  </form></div>`
}

function usersSection(title: string, users: GatewayUsers, roles: GatewayRoles): string {
  return `<section class="panel">
    <h2>${escapeHtml(title)}</h2>
    ${dataTable({
      columns: [
        { label: 'Account', kind: 'title' },
        { label: 'Status', kind: 'badge' },
        { label: 'Scope' },
        { label: 'Admin' },
        { label: 'Actions', kind: 'actions' },
      ],
      rows: users.map((user) => [
        `<strong>${escapeHtml(user.email)}</strong><br><span class="muted">${escapeHtml(user.displayName)}</span>`,
        statusBadge(user.status),
        fieldValue(user.scopeRef),
        user.isAdmin ? statusBadge('admin') : '<span class="muted">user</span>',
        userActionsCell(user),
      ]),
      emptyMessage: `No ${title.toLowerCase()} users.`,
    })}
  </section>`
}

/**
 * Approval-first card list for pending registrations. Unlike the wide tables,
 * cards keep the Approve/Reject actions visible without horizontal scrolling,
 * which is what makes account approval workable on a phone.
 */
function pendingUsersSection(users: GatewayUsers): string {
  if (users.length === 0) {
    return `<section class="panel">
      <h2>Pending approval</h2>
      ${emptyState('No pending approval users.')}
    </section>`
  }
  const cards = users
    .map(
      (user) => `<div class="panel" style="display: grid; gap: 10px;">
        <div>
          <strong style="word-break: break-all;">${escapeHtml(user.email)}</strong><br>
          <span class="muted">${escapeHtml(user.displayName)}</span>
        </div>
        <div class="muted" style="font-size: 12.5px;">Requested ${escapeHtml(user.createdAt.replace('T', ' ').slice(0, 19))}</div>
        <div class="actions approval-actions">
          <form method="post" action="/admin/users/approve">
            <input type="hidden" name="email" value="${escapeHtml(user.email)}">
            <button type="submit">Approve</button>
          </form>
          <form method="post" action="/admin/users/reject">
            <input type="hidden" name="email" value="${escapeHtml(user.email)}">
            <button class="secondary" type="submit">Reject</button>
          </form>
        </div>
      </div>`,
    )
    .join('\n')
  return `<section class="panel" style="background: var(--accent-tint); border-color: var(--accent-soft);">
    <h2>Pending approval</h2>
    <div style="display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));">
      ${cards}
    </div>
  </section>`
}

export function auditSection(events: GatewayAuditEvents): string {
  return `<section class="panel">
    <h2>Recent Account Audit</h2>
    ${dataTable({
      columns: [
        { label: 'Time' },
        { label: 'Event', kind: 'title' },
        { label: 'Actor' },
        { label: 'Target' },
      ],
      rows: events
        .slice(0, 10)
        .map((event) => [
          fieldValue(event.createdAt),
          fieldValue(event.type),
          fieldValue(event.actorEmail),
          fieldValue(event.targetEmail),
        ]),
      emptyMessage: 'No account audit events recorded yet.',
    })}
  </section>`
}

export function adminUsersPage(input: {
  res: ServerResponse
  users: GatewayUsers
  roles: GatewayRoles
  auditEvents: GatewayAuditEvents
  account: RuntimeGatewayAccount
}): void {
  const { res, users, roles, auditEvents, account } = input
  const pending = users.filter((user) => user.status === 'pending_admin')
  const approved = users.filter((user) => user.status === 'approved')
  const rejected = users.filter((user) => user.status === 'rejected')
  const disabled = users.filter((user) => user.status === 'disabled')
  html(
    res,
    200,
    adminPage({
      title: 'Users',
      active: 'users',
      accountLabel: account.email ?? account.username,
      body: `<div class="stack">
        <section class="grid metrics">
          <div class="panel metric"><span class="label">Pending approval</span><span class="value">${pending.length}</span></div>
          <div class="panel metric"><span class="label">Approved</span><span class="value">${approved.length}</span></div>
          <div class="panel metric"><span class="label">Rejected</span><span class="value">${rejected.length}</span></div>
          <div class="panel metric"><span class="label">Disabled</span><span class="value">${disabled.length}</span></div>
        </section>
        ${pendingUsersSection(pending)}
        ${usersSection('Approved', approved, roles)}
        ${usersSection('Rejected', rejected, roles)}
        ${usersSection('Disabled', disabled, roles)}
        ${auditSection(auditEvents)}
      </div>`,
    }),
  )
}
