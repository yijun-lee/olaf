'use client'

import { useState } from 'react'
import styles from './login.module.css'

export function LoginForm({ initialError }) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(initialError)

  async function login(event) {
    event.preventDefault()
    if (pending) return
    const input = new FormData(event.currentTarget)
    setPending(true)
    setError('')
    try {
      const response = await fetch('/api/admin/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: input.get('username'), password: input.get('password') }),
      })
      if (response.ok) {
        window.location.assign('/admin')
        return
      }
      const result = await response.json().catch(() => ({}))
      setError(result.error || '지금은 관리자 로그인을 처리할 수 없습니다.')
    } catch {
      setError('연결을 확인한 뒤 다시 시도해 주세요.')
    } finally {
      setPending(false)
    }
  }

  return (
    <form className={styles.form} action="/api/admin/login" method="post" onSubmit={login}>
      <label htmlFor="admin-username">아이디</label>
      <input id="admin-username" name="username" autoComplete="username" maxLength={96} required />
      <label htmlFor="admin-password">비밀번호</label>
      <input id="admin-password" name="password" type="password" autoComplete="current-password" maxLength={512} required />
      {error && <p className={styles.error} role="alert">{error}</p>}
      <button type="submit" className="button primary" disabled={pending}>{pending ? '확인 중…' : '로그인'}</button>
    </form>
  )
}
