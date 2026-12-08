import Link from 'next/link'

export const ROLES = {
  seller: { label: '판매하기', slug: 'seller', action: '재고 맡기기', title: '입고부터 판매까지', description: '입고를 신청하고 보관증을 받은 뒤, 대출이나 위탁판매를 신청할 수 있습니다.' },
  buyer: { label: '구매하기', slug: 'buyer', action: '수산물 구매하기', title: '견적부터 인수까지', description: '필요한 수량과 픽업 일정을 알려주면 견적을 받고 주문할 수 있습니다.' },
}

export function Icon({ name, className = '' }) {
  const glyph = { arrow: '↗', right: '→', chevron: '›', send: '↑', check: '✓', close: '×', sparkle: '✦', wallet: '▣', calendar: '◫', info: 'i', filter: '⤓', link: '↗', refresh: '↻', snow: '✱' }[name]
  return <span className={`icon icon-${name} ${className}`} aria-hidden="true">{glyph || <i />}</span>
}

export function Logo() {
  return <Link href="/" className="brand" aria-label="Olaf 홈"><span className="brand-mark" aria-hidden="true"><i /><i /><i /></span><span>Olaf</span></Link>
}

export function Topbar({ role, wallet, onConnect, onDisconnect, connecting, busy, walletMode = 'local', adminSessionControl }) {
  const usesPhantom = walletMode === 'phantom'
  const walletAction = usesPhantom ? 'Phantom 지갑 연결' : '데모 지갑 연결'
  const canDisconnect = usesPhantom && wallet && onDisconnect
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <Logo />
        <nav className="role-nav" aria-label="거래 메뉴">
          {Object.values(ROLES).map(item => (
            <Link key={item.slug} href={`/${item.slug}`} className={role === item.slug ? 'selected' : ''} aria-current={role === item.slug ? 'page' : undefined}>{item.label}</Link>
          ))}
        </nav>
        <div className="topbar-actions">
          <Link href="/admin" className="button quiet admin-link" aria-current={role === 'admin' ? 'page' : undefined}>Admin</Link>
          {role && (
            <button className={`wallet-button ${wallet ? 'connected' : ''}`} type="button" onClick={canDisconnect ? onDisconnect : onConnect} disabled={connecting || busy} aria-label={canDisconnect ? 'Phantom 지갑 연결 해제' : undefined} title={canDisconnect ? `연결 해제 · ${wallet}` : wallet || walletAction}>
              <Icon name="wallet" />
              <span>{connecting ? '연결 중…' : wallet ? (wallet.length > 14 ? `${wallet.slice(0, 5)}…${wallet.slice(-4)}` : wallet) : walletAction}</span>
            </button>
          )}
          {adminSessionControl}
        </div>
      </div>
    </header>
  )
}
