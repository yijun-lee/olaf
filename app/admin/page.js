import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { Workspace } from '../../components/workspace'
import { adminAuthRequired, adminCookieAttributes, adminCookieAuthorized } from '../../lib/admin-auth.mjs'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export default async function AdminPage() {
  const loginRequired = adminAuthRequired()
  if (loginRequired) {
    const jar = await cookies()
    const { name } = adminCookieAttributes()
    const values = jar.getAll(name)
    if (values.length !== 1 || !adminCookieAuthorized(values[0].value)) redirect('/admin/login')
  }
  const phantomMode = process.env.OLAF_WALLET_MODE === 'phantom' || process.env.VERCEL === '1'
  const adminSessionControl = loginRequired ? (
    <form action="/api/admin/logout" method="post">
      <button type="submit" className="button quiet">로그아웃</button>
    </form>
  ) : null

  return (
    <Workspace
      role="admin"
      initialWalletMode={phantomMode ? 'phantom' : 'local'}
      adminSessionControl={adminSessionControl}
    />
  )
}
