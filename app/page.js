import Image from 'next/image'
import Link from 'next/link'
import { Icon, ROLES, Topbar } from '../components/brand'

export const dynamic = 'force-dynamic'

export default function HomePage() {
  return (
    <>
      <Topbar />
      <main className="landing page-wrap">
        <section className="landing-hero" aria-labelledby="hero-title">
          <div className="hero-copy">
            <h1 id="hero-title">부산 냉동수산물 거래,<br />입고부터 인수까지</h1>
            <p>판매자는 보관증으로 운전자금을 빌리고 판매를 맡길 수 있습니다. 구매자는 원하는 수량과 픽업 일정으로 견적을 받고, 공개 Devnet 시연에서는 Circle Solana Devnet USDC로 결제를 진행합니다.</p>
            <p>기본 공개 시연은 판매자 1명이 40박스를 맡기고 구매자가 20박스를 주문하는 흐름입니다. 로컬 시뮬레이션은 모의 USDC로 같은 절차를 구분해 확인할 수 있습니다.</p>
            <div className="hero-actions">
              {Object.values(ROLES).map(item => (
                <Link key={item.slug} className="button hero-button" href={`/${item.slug}`}>{item.action} <Icon name="right" /></Link>
              ))}
            </div>
          </div>
          <div className="hero-visual" aria-hidden="true">
            <Image src="/assets/olaf-cutout.webp" alt="" width={645} height={785} priority sizes="(max-width: 720px) 50vw, 310px" className="hero-mascot" />
          </div>
        </section>
        <section className="landing-roles" aria-labelledby="roles-title">
          <h2 id="roles-title">거래 흐름</h2>
          <div className="role-list">
            {Object.values(ROLES).map((item) => (
              <Link key={item.slug} href={`/${item.slug}`} className="role-link">
                <strong>{item.title}</strong>
                <span>{item.description}</span>
                <span className="role-arrow"><Icon name="right" /></span>
              </Link>
            ))}
          </div>
        </section>
      </main>
    </>
  )
}
