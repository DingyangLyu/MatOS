// Adapted from MatOS main fc797082c, src/matos/gateway/projectInviteRoutes.ts.
import type { ServerResponse } from 'node:http'
import { escapeHtml, html } from './httpUtils.ts'
import { MATOS_UI_ENTRY_PATH } from './brand.ts'
export function invitePage(input: {
  title: string
  body: string
  status?: number
  res: ServerResponse
}): void {
  html(
    input.res,
    input.status ?? 200,
    `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
  <title>${escapeHtml(input.title)}</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 640px; margin: 48px auto; padding: 0 24px; line-height: 1.6; color: #111827; }
    h1 { font-size: 22px; }
    .card { border: 1px solid #e5e7eb; border-radius: 10px; padding: 20px 24px; margin-top: 16px; }
    .muted { color: #6b7280; font-size: 14px; }
    button, a.button { border: 1px solid #1f2937; border-radius: 6px; padding: 9px 16px; background: #111827; color: white; text-decoration: none; cursor: pointer; font-size: 15px; }
    a.secondary { background: white; color: #111827; }
    code { background: #f3f4f6; padding: 2px 6px; border-radius: 4px; }
    .actions { display: flex; gap: 12px; margin-top: 20px; }
    .project-meta { display: grid; gap: 8px; margin: 14px 0 0; }
    .project-meta strong { overflow-wrap: anywhere; }
    .progress { display: none; gap: 9px; margin-top: 18px; padding: 12px 14px; border-radius: 8px; background: #f3f4f6; color: #4b5563; font-size: 14px; }
    .progress.active { display: flex; align-items: center; }
    .spinner { width: 16px; height: 16px; flex: none; border: 2px solid #d1d5db; border-top-color: #111827; border-radius: 50%; animation: spin .8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    form { margin: 0; }
  </style>
</head>
<body>
${input.body}
</body>
</html>`,
  )
}
