// Adapted from MatOS main fc797082c, src/matos/gateway/adminDashboardRoutes.ts.
import { escapeHtml } from './httpUtils.ts'
export function metric(label: string, value: string | number, detail?: string): string {
  return `<div class="panel metric">
    <span class="label">${escapeHtml(label)}</span>
    <span class="value">${escapeHtml(String(value))}</span>
    ${detail ? `<span class="muted">${escapeHtml(detail)}</span>` : ''}
  </div>`
}
