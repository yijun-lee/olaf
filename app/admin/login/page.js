import Link from 'next/link'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { adminAuthConfigured, adminAuthRequired, adminCookieAttributes, adminCookieAuthorized, adminLoginError } from '../../../lib/admin-auth.mjs'
import { LoginForm } from './login-form'
import styles from './login.module.css'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const metadata = { title: '관리자 로그인 — Olaf' }

export default async function AdminLoginPage({ searchParams }) {
  if (!adminAuthRequired()) redirect('/admin')
  const jar = await cookies()
  const values = jar.getAll(adminCookieAttributes().name)
  if (values.length === 1 && adminCookieAuthorized(values[0].value)) redirect('/admin')
  const { error } = await searchParams

  return (
    <main className={styles.page}>
      <Link href="/" className={styles.brand}>Olaf</Link>
      <section className={styles.panel} aria-labelledby="login-title">
        <h1 id="login-title">관리자 로그인</h1>
        {adminAuthConfigured()
          ? <LoginForm initialError={adminLoginError(error)} />
          : <p className={styles.unavailable}>{adminLoginError('unconfigured')}</p>}
      </section>
    </main>
  )
}
