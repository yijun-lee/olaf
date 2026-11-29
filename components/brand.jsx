import Link from 'next/link'

export const ROLES = {
  seller: { label: '도매상', slug: 'seller', icon: 'stock', description: '입고를 의뢰하고, 재고와 담보대출을 관리합니다.' },
  admin: { label: 'Olaf 관리자', slug: 'admin', icon: 'approve', description: '실물 검수부터 대출 실행, 출고와 인도까지 확인합니다.' },
  buyer: { label: '구매자', slug: 'buyer', icon: 'chat', description: '채팅으로 물량을 찾고, 주문과 결제를 진행합니다.' },
}

export function Icon({ name, className = '' }) {
  const glyph = { arrow: '↗', right: '→', chevron: '›', send: '↑', check: '✓', close: '×', sparkle: '✦', wallet: '▣', calendar: '◫', info: 'i', filter: '⤓', link: '↗', refresh: '↻', snow: '✱' }[name]
  return <span className={`icon icon-${name} ${className}`} aria-hidden="true">{glyph || <i />}</span>
}

export function Logo() {
  return <Link href="/" className="brand" aria-label="Olaf 홈"><span className="brand-mark" aria-hidden="true"><i /><i /><i /></span><span>Olaf<span className="brand-period">.</span></span></Link>
}

export function Topbar({ role, wallet, onConnect, connecting, chainEnabled }) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <Logo />
        <nav className="role-nav" aria-label="역할 이동">
          {Object.values(ROLES).map(item => (
            <Link key={item.slug} href={`/${item.slug}`} className={role === item.slug ? 'selected' : ''} aria-current={role === item.slug ? 'page' : undefined}>{item.label}</Link>
          ))}
        </nav>
        <div className="topbar-actions">
          <span className={`environment ${chainEnabled ? 'environment-onchain' : ''}`}><i />{chainEnabled ? 'Solana 로컬 검증망' : '로컬 모의 장부'}</span>
          {role && (
            <button className={`wallet-button ${wallet ? 'connected' : ''}`} type="button" onClick={onConnect} disabled={connecting} title={wallet || '역할별 테스트 지갑 연결'}>
              <Icon name="wallet" />
              <span>{connecting ? '연결 중…' : wallet ? (wallet.length > 14 ? `${wallet.slice(0, 5)}…${wallet.slice(-4)}` : wallet) : '데모 지갑 연결'}</span>
            </button>
          )}
        </div>
      </div>
    </header>
  )
}
