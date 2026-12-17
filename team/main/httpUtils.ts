// Adapted from MatOS main fc797082c, src/matos/gateway/httpUtils.ts.
import type { ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'

export function html(res: ServerResponse, status: number, source: string) {
  const nonce = randomBytes(20).toString('base64')
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
  const target = res.getHeader('Content-Security-Policy')?.toString().split('form-action ')[1] ?? "'self'"
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'nonce-" +
      nonce +
      "'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action " +
      target,
  )
  res.statusCode = status
  res.end(source.replaceAll('<script>', '<script nonce="' + nonce + '">'))
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
