import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { NextResponse } from 'next/server.js'
import {
  adminAuthConfigured, adminBrowserOriginAuthorized, adminCookieAttributes, adminLoginError,
  createAdminSession, requestIsHttps, verifyAdminCredentials,
} from '../../../../lib/admin-auth.mjs'
import { withStore } from '../../../../lib/demo-store.mjs'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const maxBodyBytes = 2048
const localLimit = { count: 8, interval: 10 * 60_000 }
const totalLimit = { count: 50, interval: 60_000 }
const formType = 'application/x-www-form-urlencoded'
const cache = { 'Cache-Control': 'no-store' }

function error(code, status, fromForm, extraHeaders = {}) {
  if (fromForm) {
    return new NextResponse(null, { status: 303, headers: { ...cache, Location: `/admin/login?error=${code}` } })
  }
  return NextResponse.json({ error: adminLoginError(code) }, { status, headers: { ...cache, ...extraHeaders } })
}

function requestScope(request) {
  // Vercel sanitizes this header. Loopback development shares a single source key.
  const forwarded = process.env.VERCEL === '1'
    ? request.headers.get('x-vercel-forwarded-for')?.trim()
    : null
  return 'source:' + createHash('sha256').update(isIP(forwarded || '') ? forwarded : 'unknown').digest('hex')
}

async function reserveAttempt(scope, now) {
  return withStore({ write: true }, async (store) => {
    await store.run('DELETE FROM admin_login_limits WHERE expires <= ?', now)
    const limits = [
      { scope, ...localLimit },
      { scope: 'endpoint:admin-login', ...totalLimit },
    ]
    const counters = []
    let retrySeconds = 0
    for (const limit of limits) {
      const row = await store.get('SELECT failures, expires FROM admin_login_limits WHERE scope = ?', limit.scope)
      const failures = Number(row?.failures ?? 0)
      const expires = Number(row?.expires ?? now + limit.interval)
      counters.push({ ...limit, failures, expires })
      if (failures >= limit.count) retrySeconds = Math.max(retrySeconds, Math.max(1, Math.ceil((expires - now) / 1000)))
    }
    if (retrySeconds) return retrySeconds
    for (const counter of counters) {
      await store.run(
        'INSERT INTO admin_login_limits (scope, failures, expires) VALUES (?, ?, ?) ON CONFLICT (scope) DO UPDATE SET failures = excluded.failures, expires = excluded.expires',
        counter.scope, counter.failures + 1, counter.expires,
      )
    }
    return 0
  })
}

async function credentialsFrom(request, type) {
  if (!['application/json', formType].includes(type) || Number(request.headers.get('content-length')) > maxBodyBytes || !request.body) return null
  const chunks = []
  let bytes = 0
  const reader = request.body.getReader()
  try {
    for (;;) {
      const result = await reader.read()
      if (result.done) break
      bytes += result.value.byteLength
      if (bytes > maxBodyBytes) {
        await reader.cancel()
        return null
      }
      chunks.push(result.value)
    }
  } finally {
    reader.releaseLock()
  }
  try {
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    if (type === formType) {
      const fields = new URLSearchParams(raw)
      const usernames = fields.getAll('username')
      const passwords = fields.getAll('password')
      return usernames.length === 1 && passwords.length === 1 ? { username: usernames[0], password: passwords[0] } : null
    }
    const payload = JSON.parse(raw)
    if (payload && typeof payload.username === 'string' && typeof payload.password === 'string') {
      return { username: payload.username, password: payload.password }
    }
  } catch {
    // Format errors use the same public response.
  }
  return null
}

export async function POST(request) {
  const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  const fromForm = type === formType
  if (!adminBrowserOriginAuthorized(request)) return error('origin', 403, false)
  if (!adminAuthConfigured()) return error('unconfigured', 503, fromForm)

  const credentials = await credentialsFrom(request, type).catch(() => null)
  if (!credentials) return error('format', 400, fromForm)
  try {
    const scope = requestScope(request)
    const retry = await reserveAttempt(scope, Date.now())
    if (retry) return error('limited', 429, fromForm, { 'Retry-After': String(retry) })
    if (!await verifyAdminCredentials(credentials.username.trim(), credentials.password)) {
      return error('invalid', 401, fromForm)
    }
    const response = fromForm
      ? new NextResponse(null, { status: 303, headers: { ...cache, Location: '/admin' } })
      : NextResponse.json({ ok: true }, { headers: cache })
    const { name, options } = adminCookieAttributes(process.env, requestIsHttps(request))
    response.cookies.set(name, createAdminSession(), options)
    return response
  } catch {
    return error('unavailable', 503, fromForm)
  }
}
