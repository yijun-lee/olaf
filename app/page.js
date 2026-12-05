import Image from 'next/image'
import Link from 'next/link'
import { Icon, ROLES, Topbar } from '../components/brand'

export default function HomePage() {
  return (
    <>
      <Topbar chainEnabled={Boolean(process.env.OLAF_CHAIN_RPC)} />
      <main className="landing page-wrap">
        <section className="landing-hero" aria-labelledby="hero-title">
          <div className="hero-copy">
            <div className="hero-kicker"><span /><span>냉동수산물 재고 금융</span></div>
            <h1 id="hero-title">창고의 재고가<br />움직이는 <em>자금</em>이 되도록<span>.</span></h1>
            <p>Olaf와 대화하며 재고를 맡기고, 보관증을 담보로 대출받고, 판매와 정산까지 이어가세요.</p>
            <Link className="button primary hero-button" href="/seller">도매상으로 시작 <Icon name="right" /></Link>
          </div>
          <div className="hero-visual" aria-hidden="true">
            <div className="hero-glow" />
            <div className="hero-art"><Image src="/assets/olaf-hero.webp" alt="" fill priority sizes="(max-width: 700px) 75vw, 390px" className="hero-mascot" /></div>
          </div>
        </section>
        <section className="landing-roles" aria-labelledby="roles-title">
          <div className="section-title"><h2 id="roles-title">역할별 작업 공간</h2><p>같은 거래를 세 역할에서 확인하세요.</p></div>
          <div className="role-grid">
            {Object.values(ROLES).map((item) => (
              <Link key={item.slug} href={`/${item.slug}`} className={`role-card role-${item.slug}`}>
                <span className="role-icon"><Icon name={item.icon} /></span>
                <span className="role-card-copy"><strong>{item.label}</strong><small>{item.description}</small></span>
                <span className="role-arrow"><Icon name="arrow" /></span>
              </Link>
            ))}
          </div>
        </section>
      </main>
      <footer className="page-wrap landing-footer"><span>Olaf</span><span>부산 블록체인 해커톤 데모</span></footer>
    </>
  )
}
