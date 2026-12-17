// Adapted from MatOS main fc797082c, src/matos/gateway/adminLayout.ts.
import { escapeHtml } from './httpUtils.ts'
import { MATOS_PRODUCT_NAME, MATOS_UI_ENTRY_PATH } from './brand.ts'

/** Inline MatOS lattice mark (crystal-cell / agent-graph motif from the app
 * icon) so the gateway pages carry the product brand without external asset
 * dependencies — these pages must render even when OD instances are down. */
export const MATOS_LATTICE_SVG = `<svg viewBox="0 0 512 512" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <g stroke="#EAF8FB" stroke-opacity="0.9" stroke-width="14" stroke-linecap="round">
    <line x1="256" y1="256" x2="256" y2="136"/>
    <line x1="256" y1="256" x2="360" y2="196"/>
    <line x1="256" y1="256" x2="360" y2="316"/>
    <line x1="256" y1="256" x2="256" y2="376"/>
    <line x1="256" y1="256" x2="152" y2="316"/>
    <line x1="256" y1="256" x2="152" y2="196"/>
    <line x1="256" y1="136" x2="360" y2="196" stroke-opacity="0.45" stroke-width="10"/>
    <line x1="360" y1="196" x2="360" y2="316" stroke-opacity="0.45" stroke-width="10"/>
    <line x1="360" y1="316" x2="256" y2="376" stroke-opacity="0.45" stroke-width="10"/>
    <line x1="256" y1="376" x2="152" y2="316" stroke-opacity="0.45" stroke-width="10"/>
    <line x1="152" y1="316" x2="152" y2="196" stroke-opacity="0.45" stroke-width="10"/>
    <line x1="152" y1="196" x2="256" y2="136" stroke-opacity="0.45" stroke-width="10"/>
  </g>
  <g fill="#FFFFFF">
    <circle cx="256" cy="136" r="26"/>
    <circle cx="360" cy="196" r="26"/>
    <circle cx="360" cy="316" r="26"/>
    <circle cx="256" cy="376" r="26"/>
    <circle cx="152" cy="316" r="26"/>
    <circle cx="152" cy="196" r="26"/>
  </g>
  <circle cx="256" cy="256" r="40" fill="#5EEAD4"/>
  <circle cx="256" cy="256" r="40" stroke="#FFFFFF" stroke-width="9" fill="none"/>
</svg>`

export type MatOSAdminSection =
  | 'overview'
  | 'users'
  | 'runtime'
  | 'resources'
  | 'jobs'
  | 'logs'
  | 'crashes'
  | 'evolution'
  | 'distribution'
  | 'provider'

export function fieldValue(value: string | number | boolean | undefined | null): string {
  if (value === undefined || value === null || value === '') {
    return '<span class="muted">none</span>'
  }
  return escapeHtml(String(value))
}

export function statusBadge(status: string): string {
  const safeStatus = escapeHtml(status)
  const tone = /approved|running|ready|ok|active|success|completed/i.test(status)
    ? 'good'
    : /pending|waiting|stale|unknown|warning/i.test(status)
      ? 'warn'
      : /disabled|rejected|failed|error|missing|stopped/i.test(status)
        ? 'bad'
        : 'neutral'
  return `<span class="badge badge-${tone}">${safeStatus}</span>`
}

export function emptyState(message: string): string {
  return `<div class="empty">${escapeHtml(message)}</div>`
}

/** Server-side filter link rendered as a tappable chip (no JS required). */
export function filterChip(input: {
  href: string
  label: string
  active: boolean
  tone?: 'neutral' | 'bad' | 'warn' | 'good'
}): string {
  const tone = input.tone && input.tone !== 'neutral' ? ` chip-${input.tone}` : ''
  return `<a class="chip${input.active ? ' chip-active' : ''}${tone}" href="${escapeHtml(input.href)}">${escapeHtml(input.label)}</a>`
}

/**
 * Column metadata for {@link dataTable}. `kind` drives how the cell reflows
 * inside the phone card:
 *  - `title`: bold card header row (column label hidden on mobile)
 *  - `badge`: status/badge row rendered right after the title
 *  - `actions`: bottom action row (full-width 44px+ buttons, label hidden)
 *  - `wide`: long text/code content that gets the full card width under a
 *    small label instead of the two-column label:value grid
 *  - default: `label: value` two-column small-text row
 */
export type AdminTableColumn = {
  label: string
  kind?: 'title' | 'badge' | 'actions' | 'wide'
}

/**
 * Card-able data table: the single shared renderer behind every admin list.
 *
 * One data source, one DOM tree, two layouts:
 *  - Desktop (>600px): a classic `<table>` inside the bordered scroll wrap —
 *    visually identical to the previous admin tables.
 *  - Phone (≤600px): CSS reflows the same table into a stack of cards. Each
 *    `<tr>` becomes a bordered card; each `<td>` becomes a `label: value`
 *    grid row whose label comes from `data-label` (`td::before`), with
 *    special treatment for title/badge/actions cells.
 *
 * Trade-off note: we deliberately do NOT render a second card DOM for
 * mobile. Duplicating rows would roughly double list HTML (logs/jobs pages
 * ship up to 200-500 rows); the `data-label` attribute adds only ~10-20
 * bytes per cell (<10% body growth) and keeps content/tests single-sourced.
 */
export function dataTable(input: {
  columns: readonly AdminTableColumn[]
  /** Pre-rendered (already escaped) cell HTML, one array per row. */
  rows: ReadonlyArray<readonly string[]>
  /** Rendered instead of the table when there are no rows. */
  emptyMessage: string
}): string {
  if (input.rows.length === 0) {
    return emptyState(input.emptyMessage)
  }
  const head = input.columns.map((column) => `<th>${escapeHtml(column.label)}</th>`).join('')
  const cellClass = (kind: AdminTableColumn['kind']): string => (kind ? ` class="cell-${kind}"` : '')
  const body = input.rows
    .map((row) => {
      const cells = row
        .map((cell, index) => {
          const column = input.columns[index] ?? { label: '' }
          return `<td${cellClass(column.kind)} data-label="${escapeHtml(column.label)}">${cell}</td>`
        })
        .join('\n              ')
      return `<tr>\n              ${cells}\n            </tr>`
    })
    .join('\n            ')
  return `<div class="table-wrap admin-table">
    <table>
      <thead><tr>${head}</tr></thead>
      <tbody>
            ${body}
      </tbody>
    </table>
  </div>`
}

function navItem(
  href: string,
  label: string,
  active: MatOSAdminSection,
  section: MatOSAdminSection,
): string {
  return `<a class="${active === section ? 'active' : ''}" href="${href}">${escapeHtml(label)}</a>`
}

/** Bottom navigation model: 4 primary sections + a "More" sheet holding the
 * rest of the console plus the sidebar-footer links. */
const BOTTOM_NAV_PRIMARY: ReadonlyArray<{
  href: string
  label: string
  section: MatOSAdminSection
  icon: string
}> = [
  {
    href: '/admin',
    label: 'Overview',
    section: 'overview',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/></svg>',
  },
  {
    href: '/admin/users',
    label: 'Users',
    section: 'users',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 19.5c1.6-3 4-4.5 7-4.5s5.4 1.5 7 4.5"/></svg>',
  },
  {
    href: '/admin/logs',
    label: 'Logs',
    section: 'logs',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
  },
  {
    href: '/admin/resources',
    label: 'Resources',
    section: 'resources',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="6" rx="1.5"/><rect x="3.5" y="13.5" width="17" height="6" rx="1.5"/><path d="M7 7.5h.01M7 16.5h.01"/></svg>',
  },
]

const BOTTOM_NAV_MORE: ReadonlyArray<{
  href: string
  label: string
  section: MatOSAdminSection
}> = []

const MORE_ICON =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>'

/** Fixed bottom navigation bar (phone layout only; hidden on desktop). */
function bottomNav(active: MatOSAdminSection): string {
  const primary = BOTTOM_NAV_PRIMARY.map(
    (item) => `<a class="bottom-nav-item${active === item.section ? ' active' : ''}" href="${item.href}">
        ${item.icon}<span>${escapeHtml(item.label)}</span>
      </a>`,
  ).join('\n      ')
  const moreActive = BOTTOM_NAV_MORE.some((item) => item.section === active)
  const moreLinks = BOTTOM_NAV_MORE.map(
    (item) =>
      `<a${active === item.section ? ' class="active"' : ''} href="${item.href}">${escapeHtml(item.label)}</a>`,
  ).join('\n          ')
  return `<nav class="admin-bottom-nav" aria-label="Admin sections">
      ${primary}
      <details class="bottom-nav-more" id="admin-nav-more">
        <summary class="bottom-nav-item${moreActive ? ' active' : ''}">
          ${MORE_ICON}<span>More</span>
        </summary>
        <div class="bottom-nav-sheet">
          ${moreLinks}
          <div class="bottom-nav-sheet-divider"></div>
          <a href="${MATOS_UI_ENTRY_PATH}">Open ${MATOS_PRODUCT_NAME}</a>
          <a href="/password">Change password</a>
          <a href="/logout">Log out</a>
        </div>
      </details>
    </nav>`
}

export function adminPage(input: {
  title: string
  active: MatOSAdminSection
  accountLabel?: string
  body: string
  /** Auto-reload the page every N seconds (meta refresh keeps the current
   * URL, so filter query params survive each reload). */
  refreshSeconds?: number
}): string {
  const refreshSeconds = Math.floor(input.refreshSeconds ?? 0)
  const refreshMeta =
    refreshSeconds > 0 ? `\n  <meta http-equiv="refresh" content="${refreshSeconds}">` : ''
  const refreshPill =
    refreshSeconds > 0
      ? `<span class="refresh-pill" title="This page reloads automatically">auto ${refreshSeconds}s</span>`
      : ''
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">${refreshMeta}
  <title>${escapeHtml(input.title)} · ${MATOS_PRODUCT_NAME} Admin</title>
  <style>
    /* Mirrors the MatOS Studio (Open Design) design tokens so the operator
       surface reads as the same product: warm paper background, serif
       display headings, terracotta accent, soft bordered cards. */
    :root {
      color-scheme: light;
      --bg: #faf9f7;
      --panel: #fdfcfa;
      --panel-strong: #f3f1ec;
      --text: #1a1916;
      --text-strong: #0d0c0a;
      --muted: #74716b;
      --line: #e3e0d8;
      --line-strong: #cfcabf;
      --accent: #c96442;
      --accent-strong: #b45a3b;
      --accent-soft: #f5d8cb;
      --accent-tint: #fbeee5;
      --good: #1f7a3a;
      --good-bg: #e8f7ee;
      --warn: #b26200;
      --warn-bg: #fff3e0;
      --bad: #9c2a25;
      --bad-bg: #fdecea;
      --shadow-xs: 0 1px 0 rgba(28, 27, 26, 0.04);
      --shadow-sm: 0 1px 2px rgba(28, 27, 26, 0.05), 0 1px 3px rgba(28, 27, 26, 0.04);
      --serif: 'Source Serif Pro', 'Source Serif 4', 'Iowan Old Style', 'Apple Garamond', Georgia, 'Times New Roman', serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      line-height: 1.5;
    }
    a { color: var(--accent-strong); text-decoration: none; }
    a:hover { text-decoration: underline; }
    .shell { min-height: 100vh; display: grid; grid-template-columns: 248px minmax(0, 1fr); }
    .sidebar {
      border-right: 1px solid var(--line);
      background: var(--panel);
      padding: 22px 18px;
      position: sticky;
      top: 0;
      height: 100vh;
    }
    .brand {
      display: grid;
      grid-template-columns: 34px minmax(0, 1fr);
      align-items: center;
      column-gap: 10px;
      margin-bottom: 22px;
    }
    .brand-mark {
      grid-row: 1 / span 2;
      width: 34px;
      height: 34px;
      display: grid;
      place-items: center;
      border-radius: 9px;
      background: linear-gradient(135deg, #123b8c, #0b63a8 55%, #0891b2);
      box-shadow: var(--shadow-sm);
    }
    .brand-mark svg { display: block; width: 22px; height: 22px; }
    .brand strong { font-family: var(--serif); font-size: 19px; letter-spacing: 0; color: var(--text-strong); line-height: 1.1; }
    .brand span { color: var(--muted); font-size: 12px; }
    nav.side-nav { display: grid; gap: 3px; }
    nav.side-nav a {
      color: var(--text);
      border-radius: 8px;
      padding: 9px 10px;
      font-size: 14px;
      font-weight: 600;
    }
    nav.side-nav a:hover {
      background: rgba(28, 27, 26, 0.05);
      color: var(--text-strong);
      text-decoration: none;
    }
    nav.side-nav a.active {
      background: var(--accent-tint);
      color: var(--accent-strong);
      text-decoration: none;
    }
    .sidebar-footer {
      position: absolute;
      left: 18px;
      right: 18px;
      bottom: 18px;
      display: grid;
      gap: 6px;
      color: var(--muted);
      font-size: 12px;
      border-top: 1px solid var(--line);
      padding-top: 12px;
    }
    .content { padding: 30px 32px 48px; min-width: 0; }
    .topbar {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 20px;
      margin-bottom: 22px;
    }
    .topbar-meta { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .refresh-pill {
      display: none;
      align-items: center;
      min-height: 24px;
      padding: 2px 10px;
      border-radius: 999px;
      border: 1px solid var(--line);
      background: var(--panel);
      color: var(--muted);
      font-size: 12px;
      font-weight: 650;
      white-space: nowrap;
    }
    h1 { margin: 0; font-family: var(--serif); font-size: 30px; font-weight: 600; line-height: 1.12; color: var(--text-strong); letter-spacing: 0; }
    h2 { margin: 0 0 12px; font-family: var(--serif); font-size: 18px; font-weight: 600; color: var(--text-strong); letter-spacing: 0; }
    h3 { margin: 0 0 8px; font-size: 13px; color: var(--muted); font-weight: 650; text-transform: uppercase; letter-spacing: .05em; }
    .account { color: var(--muted); font-size: 13px; white-space: nowrap; }
    .grid { display: grid; gap: 14px; }
    .grid.metrics { grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); }
    .panel {
      background: var(--panel);
      border: 1px solid var(--line);
      border-radius: 10px;
      box-shadow: var(--shadow-xs);
      padding: 18px;
      min-width: 0;
    }
    .metric { display: grid; gap: 6px; }
    .metric .label { color: var(--muted); font-size: 11.5px; text-transform: uppercase; letter-spacing: .05em; font-weight: 650; }
    .metric .value { font-family: var(--serif); font-size: 30px; font-weight: 600; color: var(--text-strong); letter-spacing: 0; }
    .table-wrap, .table-scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; border: 1px solid var(--line); border-radius: 10px; background: var(--panel); box-shadow: var(--shadow-xs); }
    table { width: 100%; border-collapse: collapse; min-width: 760px; }
    th, td { border-bottom: 1px solid var(--line); padding: 10px 12px; text-align: left; vertical-align: top; font-size: 13px; }
    th { color: var(--muted); font-weight: 650; background: var(--panel-strong); font-size: 12px; text-transform: uppercase; letter-spacing: .04em; }
    tr:last-child td { border-bottom: 0; }
    /* Keeps long-form cells (crash summaries etc.) readable on desktop
       tables; released again inside phone cards. */
    .cell-content-wide { min-width: 280px; }
    code { background: var(--panel-strong); padding: 2px 6px; border-radius: 5px; font-size: 12px; color: var(--text-strong); }
    .muted { color: var(--muted); }
    .actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    form { margin: 0; }
    input, select, button {
      font: inherit;
      border-radius: 8px;
      border: 1px solid var(--line-strong);
      min-height: 34px;
    }
    input, select { background: #ffffff; color: var(--text); padding: 6px 9px; }
    input:focus, select:focus {
      outline: none;
      border-color: var(--accent);
      box-shadow: 0 0 0 3px rgba(201, 100, 66, 0.16);
    }
    button, .button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 34px;
      padding: 6px 12px;
      border: 1px solid transparent;
      border-radius: 8px;
      background: var(--accent);
      color: #ffffff;
      font-weight: 650;
      cursor: pointer;
      text-decoration: none;
      white-space: nowrap;
      transition: background-color 120ms ease-out;
    }
    button:hover, .button:hover { background: var(--accent-strong); text-decoration: none; }
    button.secondary, .button.secondary { background: #ffffff; color: var(--text); border-color: var(--line-strong); }
    button.secondary:hover, .button.secondary:hover { background: var(--panel-strong); }
    button.danger { background: var(--bad); }
    button.danger:hover { background: #86201c; }
    .badge {
      display: inline-flex;
      align-items: center;
      min-height: 24px;
      padding: 2px 9px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 650;
      white-space: nowrap;
    }
    .badge-good { color: var(--good); background: var(--good-bg); }
    .badge-warn { color: var(--warn); background: var(--warn-bg); }
    .badge-bad { color: var(--bad); background: var(--bad-bg); }
    .badge-neutral { color: var(--muted); background: var(--panel-strong); }
    .toolbar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 12px; }
    .toolbar form { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    /* Tappable server-side filter links (level/status/keyword views). */
    .chips { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 12px; }
    .chip {
      display: inline-flex;
      align-items: center;
      min-height: 36px;
      padding: 6px 14px;
      border: 1px solid var(--line-strong);
      border-radius: 999px;
      background: #ffffff;
      color: var(--text);
      font-size: 13px;
      font-weight: 650;
      white-space: nowrap;
    }
    .chip:hover { background: var(--panel-strong); text-decoration: none; }
    .chip-active { background: var(--accent-tint); border-color: var(--accent); color: var(--accent-strong); }
    .chip-bad { color: var(--bad); }
    .chip-bad.chip-active { background: var(--bad-bg); border-color: var(--bad); color: var(--bad); }
    .chip-warn { color: var(--warn); }
    .chip-warn.chip-active { background: var(--warn-bg); border-color: var(--warn); color: var(--warn); }
    .chip-good { color: var(--good); }
    .chip-good.chip-active { background: var(--good-bg); border-color: var(--good); color: var(--good); }
    .empty {
      border: 1px dashed var(--line-strong);
      border-radius: 10px;
      padding: 20px;
      color: var(--muted);
      background: var(--panel);
    }
    .split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(320px, .55fr); gap: 14px; align-items: start; }
    .stack { display: grid; gap: 14px; }
    /* Full-width tappable pagination/"show more" affordance. */
    .load-more { display: inline-flex; align-items: center; }
    /* Bottom navigation exists in the DOM on every page but only renders in
       the phone layout below. */
    .admin-bottom-nav { display: none; }
    @media (max-width: 860px) {
      .shell { grid-template-columns: 1fr; }
      .sidebar { position: static; height: auto; border-right: 0; border-bottom: 1px solid var(--line); }
      .sidebar-footer { position: static; margin-top: 18px; }
      .content { padding: 18px 14px 40px; }
      .topbar { display: grid; gap: 6px; }
      .split { grid-template-columns: 1fr; }
      nav.side-nav { grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); }
      nav.side-nav a { text-align: center; padding: 10px 8px; }
      input, select { font-size: 16px; }
      button, .button { min-height: 40px; }
    }
    /* ---------------------------------------------------------------- */
    /* Phone layout (≤600px): mobile-first single column. The sidebar is
       replaced by a fixed bottom navigation bar (44px+ touch targets and
       safe-area padding); every data table reflows into a stack of cards
       via the .admin-table rules — no horizontal table scrolling. Desktop
       keeps the exact previous layout. */
    @media (max-width: 600px) {
      body { font-size: 14px; }
      .sidebar { display: none; }
      .content {
        padding: 14px 12px calc(88px + env(safe-area-inset-bottom));
      }
      .stack, .grid { gap: 12px; }
      .topbar { display: grid; gap: 4px; margin-bottom: 14px; }
      h1 { font-size: 23px; }
      h2 { font-size: 16px; }
      .refresh-pill { display: inline-flex; }
      .account { white-space: normal; font-size: 12px; overflow-wrap: anywhere; }
      .panel { padding: 14px; border-radius: 12px; }
      .grid.metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
      .metric { gap: 3px; }
      .metric .label { font-size: 11px; letter-spacing: .04em; }
      .metric .value { font-size: 23px; }
      code { font-size: 12px; overflow-wrap: anywhere; }
      .badge { font-size: 12px; }
      /* Filter chips: one sticky horizontally-swipable row while the list
         below scrolls. */
      .chips {
        position: sticky;
        top: 0;
        z-index: 5;
        flex-wrap: nowrap;
        overflow-x: auto;
        -webkit-overflow-scrolling: touch;
        scrollbar-width: none;
        background: var(--panel);
        margin: 0 -14px 10px;
        padding: 8px 14px;
      }
      .chips::-webkit-scrollbar { display: none; }
      .chip { flex: 0 0 auto; min-height: 44px; padding: 8px 16px; }
      /* Forms: full-width stacked controls with finger-sized targets. */
      input, select { min-height: 44px; font-size: 16px; }
      button, .button { min-height: 44px; padding: 10px 14px; }
      .toolbar form { display: grid; gap: 8px; }
      .toolbar form > * { width: 100%; }
      form.actions { display: grid; gap: 8px; }
      form.actions > * { width: 100%; }
      .actions { gap: 8px; }
      .load-more {
        display: flex;
        width: 100%;
        min-height: 44px;
        margin-top: 8px;
        align-items: center;
        justify-content: center;
        border: 1px solid var(--line-strong);
        border-radius: 8px;
        background: #ffffff;
        color: var(--text);
        font-weight: 650;
      }
      /* ---- Card-able tables (single DOM, reflowed) ---- */
      .admin-table { border: 0; border-radius: 0; background: none; box-shadow: none; overflow: visible; }
      .admin-table table { display: block; min-width: 0; width: 100%; }
      .admin-table thead { display: none; }
      .admin-table tbody { display: grid; gap: 12px; }
      .admin-table tr {
        /* Flex column so cards can visually hoist the title/badge cells and
           sink the actions row without changing desktop column order. */
        display: flex;
        flex-direction: column;
        background: var(--panel);
        border: 1px solid var(--line);
        border-radius: 12px;
        box-shadow: var(--shadow-xs);
        padding: 6px 14px;
        min-width: 0;
      }
      .admin-table td {
        display: grid;
        grid-template-columns: 92px minmax(0, 1fr);
        align-items: baseline;
        gap: 4px 10px;
        border-bottom: 0;
        padding: 5px 0;
        font-size: 13px;
        overflow-wrap: anywhere;
        order: 0;
        width: 100%;
      }
      .admin-table td::before {
        content: attr(data-label);
        color: var(--muted);
        font-size: 11px;
        font-weight: 650;
        text-transform: uppercase;
        letter-spacing: .04em;
        white-space: nowrap;
      }
      .admin-table td.cell-title {
        order: -2;
        display: block;
        padding: 10px 0 8px;
        border-bottom: 1px solid var(--line);
        margin-bottom: 4px;
        font-size: 14.5px;
        font-weight: 600;
        color: var(--text-strong);
      }
      .admin-table td.cell-title::before { content: none; }
      .admin-table td.cell-badge { order: -1; align-items: center; }
      .admin-table td.cell-wide { display: block; }
      .admin-table td.cell-wide::before { display: block; margin-bottom: 2px; }
      /* Inline management forms inside wide card cells (e.g. role grant /
         revoke) stack into full-width touch controls. */
      .admin-table td.cell-wide .actions { display: grid; gap: 10px; }
      .admin-table td.cell-wide .actions form { width: 100%; display: grid; gap: 8px; }
      .admin-table td.cell-actions {
        order: 99;
        display: block;
        border-top: 1px solid var(--line);
        margin-top: 6px;
        padding: 10px 0;
      }
      .admin-table td.cell-actions::before { content: none; }
      .admin-table .cell-content-wide { min-width: 0; }
      .admin-table td.cell-actions .actions { display: grid; gap: 8px; }
      .admin-table td.cell-actions form { width: 100%; display: grid; gap: 8px; }
      .admin-table td.cell-actions button,
      .admin-table td.cell-actions .button { width: 100%; min-height: 48px; }
      .admin-table td.cell-actions button.danger { margin-top: 6px; }
      .admin-table pre { max-width: 100%; }
      /* Approval-style card action rows outside tables (pending users etc.). */
      .approval-actions { display: grid; gap: 8px; }
      .approval-actions form { width: 100%; display: grid; }
      .approval-actions button { width: 100%; min-height: 48px; }
      /* Dashboard quick links: two-up grid of full-width buttons. */
      .quick-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
      .quick-actions .button { width: 100%; white-space: normal; text-align: center; }
      /* Long-form pages (distribution export etc.): stacked full-width form. */
      .form-grid { display: grid; gap: 12px; }
      .form-grid label { display: grid; gap: 4px; font-size: 13px; font-weight: 650; color: var(--text-strong); }
      .form-grid input, .form-grid select { width: 100%; min-width: 0 !important; }
      .form-grid button { width: 100%; min-height: 48px; }
      /* ---- Fixed bottom navigation ---- */
      .admin-bottom-nav {
        display: grid;
        grid-template-columns: repeat(5, 1fr);
        gap: 2px;
        position: fixed;
        left: 0;
        right: 0;
        bottom: 0;
        z-index: 40;
        background: var(--panel);
        border-top: 1px solid var(--line);
        box-shadow: 0 -1px 3px rgba(28, 27, 26, 0.06);
        padding: 6px 6px calc(6px + env(safe-area-inset-bottom));
      }
      .bottom-nav-item {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 2px;
        min-height: 48px;
        border-radius: 10px;
        color: var(--muted);
        font-size: 11px;
        font-weight: 650;
        text-decoration: none;
        -webkit-tap-highlight-color: transparent;
      }
      .bottom-nav-item:hover { text-decoration: none; }
      .bottom-nav-item svg { width: 22px; height: 22px; flex: 0 0 auto; }
      .bottom-nav-item.active { color: var(--accent-strong); background: var(--accent-tint); }
      .bottom-nav-more { position: relative; }
      summary.bottom-nav-item { cursor: pointer; list-style: none; width: 100%; }
      summary.bottom-nav-item::-webkit-details-marker { display: none; }
      .bottom-nav-sheet {
        position: absolute;
        right: 2px;
        bottom: calc(100% + 12px);
        min-width: 224px;
        display: grid;
        gap: 2px;
        background: var(--panel);
        border: 1px solid var(--line);
        border-radius: 14px;
        box-shadow: 0 14px 36px rgba(28, 27, 26, 0.22);
        padding: 8px;
      }
      .bottom-nav-sheet a {
        display: flex;
        align-items: center;
        min-height: 44px;
        padding: 4px 12px;
        border-radius: 9px;
        color: var(--text);
        font-size: 14px;
        font-weight: 600;
      }
      .bottom-nav-sheet a:hover { text-decoration: none; background: var(--panel-strong); }
      .bottom-nav-sheet a.active { background: var(--accent-tint); color: var(--accent-strong); }
      .bottom-nav-sheet-divider { border-top: 1px solid var(--line); margin: 6px 4px; }
    }
  </style>
</head>
<body>
  <div class="shell">
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-mark" aria-hidden="true">${MATOS_LATTICE_SVG}</div>
        <strong>${MATOS_PRODUCT_NAME} Admin</strong>
        <span>Gateway operations</span>
      </div>
      <nav class="side-nav">
        ${navItem('/admin', 'Overview', input.active, 'overview')}
        ${navItem('/admin/users', 'Users', input.active, 'users')}
        ${navItem('/admin/resources', 'Resources', input.active, 'resources')}
        ${navItem('/admin/logs', 'Logs', input.active, 'logs')}
      </nav>
      <div class="sidebar-footer">
        <a href="${MATOS_UI_ENTRY_PATH}">Open ${MATOS_PRODUCT_NAME}</a>
        <a href="/password">Change password</a>
        <a href="/logout">Log out</a>
      </div>
    </aside>
    <main class="content">
      <div class="topbar">
        <h1>${escapeHtml(input.title)}</h1>
        <div class="topbar-meta">
          ${refreshPill}
          <div class="account">${input.accountLabel ? escapeHtml(input.accountLabel) : ''}</div>
        </div>
      </div>
      ${input.body}
    </main>
  </div>
  ${bottomNav(input.active)}
  <script>
  (function () {
    var more = document.getElementById('admin-nav-more');
    if (!more) { return; }
    document.addEventListener('click', function (event) {
      if (more.hasAttribute('open') && !more.contains(event.target)) {
        more.removeAttribute('open');
      }
    });
  })();
  </script>
</body>
</html>`
}
