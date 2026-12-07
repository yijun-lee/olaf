import { NextResponse } from 'next/server.js'
import { adminBrowserOriginAuthorized, adminCookieAttributes, requestIsHttps } from '../../../../lib/admin-auth.mjs'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request) {
  if (!adminBrowserOriginAuthorized(request)) {
    return NextResponse.json({ error: '같은 사이트에서 로그아웃해 주세요.' }, {
      status: 403, headers: { 'Cache-Control': 'no-store' },
    })
  }
  const cache = { 'Cache-Control': 'no-store' }
  const response = request.headers.get('accept')?.includes('application/json')
    ? NextResponse.json({ ok: true }, { headers: cache })
    : new NextResponse(null, { status: 303, headers: { ...cache, Location: '/admin/login' } })
  const { name, options } = adminCookieAttributes(process.env, requestIsHttps(request))
  response.cookies.set(name, '', { ...options, maxAge: 0 })
  return response
}
