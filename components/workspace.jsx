'use client'

import Image from 'next/image'
import { useCallback, useEffect, useRef, useState } from 'react'
import { connectDemoWallet, demoRequest, disconnectDemoWallet, observeDemoWallet, resumeDemoWallet } from '../lib/demo-client.mjs'
import { Icon, Topbar } from './brand'

const COPY = {
  seller: {
    title: '판매자 · 재고와 대출',
    assistantLabel: 'Olaf 판매자 도우미',
    hello: '어떤 재고를 맡기시겠어요?',
    hint: '수산물의 품목, 규격, 박스 수를 알려주세요.',
    placeholder: '예: 냉동 고등어 40박스를 맡기고 싶어요',
    suggestions: [
      ['입고 의뢰', '노르웨이산 냉동 통고등어 40박스를 맡기고 싶어요. 마리당 400~600g, 박스당 20kg입니다.'],
      ['발송 신고', '고등어 40박스를 지정 창고로 보냈어요.'],
      ['판매 맡기기', '박스당 0.12 이상에 40박스 위탁판매를 맡길게요.'],
    ],
  },
  buyer: {
    title: '구매자 · 구매 문의',
    assistantLabel: 'Olaf 구매 도우미',
    hello: '어떤 물량이 필요하세요?',
    hint: '품목, 수량, 원하는 픽업 일정을 알려주세요.',
    placeholder: '예: 금요일 오전까지 냉동 고등어 20박스 필요해요',
    suggestions: [
      ['금요일 물량 문의', '금요일 오전까지 냉동 통고등어 20박스가 필요해요. 박스당 0.12까지 가능해요.'],
      ['월요일 물량 문의', '월요일에 냉동 고등어 20박스 주문하고 싶어요. 박스당 0.12까지 가능합니다.'],
      ['주문 상태 조회', '내 주문 상태를 알려주세요.'],
    ],
  },
  admin: { title: '관리자 · 거래 운영' },
}

const ACTIONS = {
  request_intake: ['입고 의뢰', '품목과 예정 수량을 확인해 입고번호를 발급합니다.'],
  report_shipped: ['발송 신고', '발송 정보를 Olaf에 접수합니다. 관리자가 검수를 승인하는 단계에서 보관증이 Solana에 발행됩니다.'],
  verify_intake_and_mint: ['검수 승인 및 보관증 발행', '관리자가 확인한 적격 물량으로 보관증을 발행합니다.'],
  accept_loan_offer: ['대출 약정 서명', '약정 조건을 확인하고 서명하면, 확인된 거래에 따라 대출금이 판매자 지갑으로 지급됩니다.'],
  set_mandate: ['위탁판매 조건 서명', '정한 가격 하한과 수량 범위 안에서 Olaf에 판매를 위임합니다.'],
  fund_order: ['구매대금 예치', '구매자 지갑에서 해당 주문 에스크로로 판매대금을 보냅니다.'],
  fund_bundle: ['묶음 주문 구매대금 예치', '구매자 지갑에서 각 주문의 에스크로로 한 번에 예치합니다. 모든 물량을 확보할 수 있을 때만 결제됩니다.'],
  repay_for_order: ['출고 전 부분 상환', '판매자 지갑에서 Olaf 금고로 약정 원금을 보냅니다. 구매자 예치금은 그대로 보관됩니다.'],
  approve_release: ['출고 승인', '해당 주문의 구매대금 예치와 판매자 선상환을 확인한 뒤 출고를 승인합니다.'],
  record_handover: ['실물 인도 기록', '인도된 박스만 실제 보관 수량에서 차감합니다.'],
  confirm_receipt: ['인수 확인 및 대금 지급', '구매자 인수를 확정하고 에스크로 판매대금 전액을 판매자에게 지급합니다.'],
  report_issue: ['인수 문제 접수', '이 주문의 인수 확인을 보류하고 관리자에게 검토를 요청합니다.'],
  resolve_issue: ['인수 문제 처리 완료', '문제가 해결되었는지 확인해 주세요. 구매자가 다시 인수 여부를 결정할 수 있습니다.'],
  cancel_order: ['주문 취소 및 환불', '출고 승인 이전 주문을 취소하고 구매자에게 예치금을 돌려줍니다.'],
  repay_all: ['남은 원금 완납', '판매자 지갑에서 대출 잔액을 상환합니다.'],
  reset_demo: ['로컬 데모 초기화', '세 역할의 로컬 시연 거래와 채팅을 초기화합니다.'],
}

const INTAKE_STATUSES = {
  requested: '발송 대기', shipped: '도착·검수 대기', verified: '검수 확정',
}
const OFFER_STATUSES = { issued: '판매자 서명 대기', accepted: '약정 서명 완료 · 지급 대기', executed: '지급 완료' }
const ORDER_STATUSES = {
  funded: '예치 완료', approved: '출고 승인', handedOver: '인수 대기', settled: '정산 완료', cancelled: '취소',
}
const ISSUE_REASONS = {
  not_received: '미수령', quantity_mismatch: '수량 불일치', condition: '상품 상태', other: '기타 인수 문제',
}
const NEW_INTAKE = '__new_intake'
const FORMAT = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 6 })

function value(amount, suffix = '') {
  return Number.isFinite(Number(amount)) && amount !== null && amount !== undefined
    ? `${FORMAT.format(Number(amount))}${suffix}`
    : '—'
}

function tokenAmount(amount, state) {
  return value(amount, ` ${paymentLabel(state)}`)
}

function paymentLabel(state) {
  if (typeof state?.paymentLabel === 'string' && state.paymentLabel.trim()) return state.paymentLabel.trim()
  return state?.chainEnabled ? '테스트 USDC' : '모의 USDC'
}

function paymentPerBoxLabel(state) {
  return `${paymentLabel(state)}/박스`
}

function treasuryLabel(state) {
  return paymentLabel(state) === 'Devnet USDC' ? 'Olaf Devnet USDC 금고' : 'Olaf 모의 금고'
}

function samplePrice(state, walletMode) {
  return paymentLabel(state) === 'Devnet USDC' || walletMode === 'phantom' ? '0.12' : '1.10'
}

function roleCopy(role, state, walletMode) {
  const copy = COPY[role]
  if (!copy) return copy
  const price = samplePrice(state, walletMode)
  if (role === 'seller') {
    return {
      ...copy,
      suggestions: [
        copy.suggestions[0],
        copy.suggestions[1],
        ['판매 맡기기', `박스당 ${price} 이상에 40박스 위탁판매를 맡길게요.`],
      ],
    }
  }
  if (role === 'buyer') {
    return {
      ...copy,
      suggestions: [
        ['금요일 물량 문의', `금요일 오전까지 냉동 통고등어 20박스가 필요해요. 박스당 ${price}까지 가능해요.`],
        ['월요일 물량 문의', `월요일에 냉동 고등어 20박스 주문하고 싶어요. 박스당 ${price}까지 가능합니다.`],
        copy.suggestions[2],
      ],
    }
  }
  return copy
}

function specName(spec) {
  if (!spec) return '냉동 통고등어'
  if (typeof spec === 'string') return spec
  return spec.name || spec.product || '냉동 통고등어'
}

function specLine(spec) {
  if (!spec || typeof spec === 'string') return '입고 묶음'
  return [spec.origin, spec.size, spec.boxKg ? `${spec.boxKg}kg/박스` : null].filter(Boolean).join(' · ')
}

function shortId(id) {
  if (!id) return '—'
  const text = String(id)
  return text.length > 23 ? `${text.slice(0, 12)}…${text.slice(-5)}` : text
}

function lotIdOf(view) {
  return view?.lotId ?? view?.lot?.id ?? view?.intake?.id
}

function lotSpec(view) {
  return view?.lot?.spec ?? view?.intake?.spec
}

function confirmedConsignment(state) {
  const intake = state?.intake
  const terms = intake?.consignmentAvailable ?? intake?.services?.consignment
  if (intake?.status !== 'verified' || !terms || !Number.isFinite(terms.floor) || terms.floor <= 0) return null
  const max = Math.min(terms.max, state.lot?.initial ?? intake.verifiedQuantity ?? intake.quantity)
  return Number.isSafeInteger(max) && max > 0 ? { floor: terms.floor, max } : null
}

function loanTermsRows(offer, state) {
  return [
    ['보관증', shortId(state?.lot?.id)],
    ['평가 대상', `${value(offer.quantity ?? state?.lot?.initial, '박스')} · ${specLine(state?.lot?.spec)}`],
    ['단가 근거', `${offer.priceSource || 'Olaf 기준 단가표'} v${offer.priceVersion ?? 1}`],
    ['평가 단가', value(offer.unitPrice, ` ${paymentPerBoxLabel(state)}`)],
    ['담보인정비율', value(offer.ltvBps / 100, '%')],
    ['대출 한도', tokenAmount(offer.limit, state)],
    ['약정 원금', tokenAmount(offer.amount, state)],
    ['출고 기준', `${value(offer.releaseUnitPrice, ` ${paymentPerBoxLabel(state)}`)} × ${value(offer.releaseBps / 100, '%')}`],
    ['이자 · 수수료', '0'],
    ['서명 기한', expiryLabel(offer.expiresAt)],
  ]
}

function consignmentRows(terms, state) {
  return [
    ['위탁 최저가', `${tokenAmount(terms.floor, state)}/박스`],
    ['위탁 최대 수량', value(terms.max, '박스')],
  ]
}

function requestedServiceLabel(services) {
  if (services?.loan) return services.consignment ? '담보대출 및 위탁판매' : '담보대출'
  if (services?.consignment) return '위탁판매'
  return services ? '보관만 신청' : '기존 입고'
}

function hasOpenIssue(order) {
  return order?.issue?.status === 'open'
}

function releaseExpired(order) {
  const deadline = order?.releaseDeadline ?? order?.expiresAt
  return order?.status === 'funded' && Number.isFinite(deadline) && deadline <= Date.now()
}

function lotWithWalletState(state, view) {
  if (!view) return state
  return {
    ...state, ...view,
    balances: state.balances ?? view.balances,
    orders: view.orders ?? state.orders?.filter(order => order.lotId === lotIdOf(view)),
  }
}

function ordersByCheckout(orders) {
  const groups = new Map()
  for (const order of orders || []) {
    const key = order.bundleId ?? order.id
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(order)
  }
  return Array.from(groups.entries())
}

function CheckoutProgress({ orders }) {
  const quantity = orders.reduce((sum, order) => sum + order.quantity, 0)
  const received = orders.reduce((sum, order) => sum + (order.status === 'settled' ? order.quantity : 0), 0)
  const refunded = orders.reduce((sum, order) => sum + (order.status === 'cancelled' ? order.quantity : 0), 0)
  return <p className="bundle-progress"><strong>{value(quantity, '박스')} 중 {value(received, '박스')} 인수</strong>{refunded > 0 && ` · ${value(refunded, '박스')} 환불`}</p>
}

function expiryLabel(expiresAt) {
  if (!Number.isFinite(expiresAt)) return '—'
  return new Intl.DateTimeFormat('ko-KR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Seoul' }).format(expiresAt)
}

function Signature({ signature, network }) {
  if (!signature) return null
  return (
    <details className="signature-proof">
      <summary title={signature}>Solana 거래 · {shortId(signature)}</summary>
      <code>{signature}</code>
      {network === 'devnet' && <a href={`https://explorer.solana.com/tx/${encodeURIComponent(signature)}?cluster=devnet`} target="_blank" rel="noreferrer">Solana Explorer에서 보기 <Icon name="link" /></a>}
    </details>
  )
}

function ChainSummary({ proof }) {
  if (!proof?.programId) return null
  return (
    <div className="chain-identifiers">
      <DataList rows={[
        ['프로그램 주소', <code title={proof.programId}>{shortId(proof.programId)}</code>],
        ['결제 민트', <code title={proof.mint}>{shortId(proof.mint)}</code>],
        ...(proof.receipt ? [['보관증 민트', <code title={proof.receipt}>{shortId(proof.receipt)}</code>]] : []),
      ]} />
    </div>
  )
}

function Avatar({ small = false }) {
  return (
    <span className={`avatar ${small ? 'small' : ''}`} aria-hidden="true">
      <Image src="/assets/olaf-avatar.webp" alt="" fill sizes={small ? '29px' : '65px'} />
    </span>
  )
}

function Status({ children, tone = 'info' }) {
  return <span className={`status-pill ${tone}`}>{children}</span>
}

function InventorySource({ source }) {
  if (source === 'solana') return <Status tone="good">Solana 재고</Status>
  if (source === 'simulation') return <Status>모의 재고</Status>
  if (source === 'unavailable') return <Status tone="wait">검증망 조회 실패</Status>
  return null
}

function pickupDate(date) {
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) return date
  const time = typeof date === 'number' ? (date < 10_000_000_000 ? date * 1_000 : date) : Date.parse(date)
  if (!Number.isFinite(time)) return null
  return new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeZone: 'Asia/Seoul' }).format(time)
}

function BuyerInventory({ state }) {
  const source = state.inventorySource
  if (!source) return null
  const available = state.catalog?.filter(entry => entry.lot && entry.sellable > 0) || []
  if (available.length > 1) {
    return (
      <details className="chat-inventory">
        <summary className="catalog-summary">
          <strong>구매 가능한 재고 {available.length}건</strong>
          <InventorySource source={source} />
        </summary>
        <ul className="catalog-availability">
          {available.map(entry => (
            <li key={entry.lot.id}>
              <strong>{specName(entry.lot.spec)}</strong>
              <small>{specLine(entry.lot.spec)} · {entry.seller ? shortId(entry.seller) : shortId(entry.lot.id)}</small>
              <span>판매 가능 {value(entry.sellable, '박스')}</span>
            </li>
          ))}
        </ul>
      </details>
    )
  }
  const { lot, slots, sellable } = available[0] ?? state
  const pickupSlots = (slots || []).filter(slot => !slot.expired && slot.available > 0)
  return (
    <section className="chat-inventory" aria-label="구매 가능 재고" aria-live="polite">
      <div className="chat-inventory-heading"><strong>{lot?.spec ? specName(lot.spec) : '구매 가능 재고'}</strong><InventorySource source={source} /></div>
      {source === 'unavailable' ? <p>현재 검증망의 재고를 확인할 수 없습니다. 잠시 후 다시 문의해 주세요.</p> :
        !lot ? <p>등록된 판매 재고가 없습니다.</p> : (
          <>
            {lot.spec && <small>{specLine(lot.spec)}</small>}
            <p>판매 가능 <strong>{value(sellable, '박스')}</strong></p>
            {sellable > 0 && pickupSlots.length > 0 && (
              <ul aria-label="픽업 일정별 최대 수량">
                {pickupSlots.map(slot => <li key={slot.id}>{[pickupDate(slot.date), slot.label].filter(Boolean).join(' ') || '픽업 일정'} · 최대 {value(Math.min(slot.available, sellable), '박스')}</li>)}
              </ul>
            )}
          </>
        )}
    </section>
  )
}

function Panel({ title, subtitle, status, children }) {
  return (
    <section className="panel">
      <header className="panel-heading">
        <div className="panel-heading-label">
          <div><h2>{title}</h2>{subtitle && <small>{subtitle}</small>}</div>
        </div>
        {status}
      </header>
      <div className="panel-body">{children}</div>
    </section>
  )
}

function Empty({ title, description }) {
  return <div className="empty"><strong>{title}</strong>{description && <span>{description}</span>}</div>
}

function DataList({ rows }) {
  return <dl className="data-list">{rows.map(([label, contents, highlight]) => (
    <div key={label} className={highlight ? 'key-value' : undefined}><dt>{label}</dt><dd>{contents}</dd></div>
  ))}</dl>
}

function InlineCard({ title, children }) {
  return <section className="inline-card"><header>{title}</header><div>{children}</div></section>
}

function orderAction(type, order, label) {
  return { type, payload: { orderId: order.id, ...(order.lotId ? { lotId: order.lotId } : {}) }, label }
}

function quoteTotal(quote) {
  return quote?.total ?? Number(quote?.quantity) * Number(quote?.unitPrice)
}

function quoteSlot(quote, state) {
  const first = quote?.allocations?.[0] ?? quote
  const entry = state?.catalog?.find(item => item.lot?.id === first?.lotId)
  const slot = (entry?.slots ?? state?.slots)?.find(item => item.id === first?.slotId)
  return slot?.label || (first?.pickupAt ? expiryLabel(first.pickupAt) : null) || '선택한 일정'
}

function QuoteAllocationList({ quote, state }) {
  if (!quote.allocations?.length) return null
  return (
    <ul className="checkout-allocations" aria-label="판매자별 구매 내역">
      {quote.allocations.map(leg => (
        <li key={leg.lotId}>
          <div>
            <strong title={leg.seller || undefined}>{leg.seller ? shortId(leg.seller) : '판매자'}</strong>
            <small>로트 {shortId(leg.lotId)} · 박스당 {tokenAmount(leg.unitPrice, state)}</small>
          </div>
          <div><strong>{value(leg.quantity, '박스')}</strong><small>{tokenAmount(quoteTotal(leg), state)}</small></div>
        </li>
      ))}
    </ul>
  )
}

function QuoteFlow({ card, disabled, onAction, state }) {
  const [phase, setPhase] = useState('quote')
  const baseAction = card.action
  const quotes = Array.isArray(card.options) ? card.options : [baseAction.payload?.quote || {}]
  const [chosen, setChosen] = useState(null)
  const quote = chosen || quotes[0]
  const hasAlreadyOrdered = Boolean(quote?.id && state?.orders?.some(order => order.bundleId === quote.id || order.quoteId === quote.id || order.id === quote.id))
  const expiry = typeof quote?.expiresAt === 'number' ? quote.expiresAt : Date.parse(quote?.expiresAt)
  const expired = Number.isFinite(expiry) && expiry <= Date.now()

  function select(option) {
    setChosen(option)
    setPhase('order')
  }

  if (hasAlreadyOrdered || expired) {
    return <InlineCard title={card.title || '견적'}><p className="card-note">{expired ? '견적 기간이 지났습니다. 현재 조건으로 다시 요청해 주세요.' : '이 견적을 바탕으로 주문을 진행했습니다.'}</p></InlineCard>
  }

  if (phase === 'quote') {
    return (
      <InlineCard title={card.title || '구매 견적'}>
        {card.detail && <p className="card-note">{card.detail}</p>}
        {quotes.map((option, index) => {
          const quoteExpiry = typeof option.expiresAt === 'number' ? option.expiresAt : Date.parse(option.expiresAt)
          return (
            <div key={option.id || index}>
              <div className="option-row">
                <div>
                  <strong>{option.label || option.slotLabel || quoteSlot(option, state)}{option.quantity && ` · ${value(option.quantity, '박스')}`}</strong>
                  <small>{option.unitPrice ? `박스당 ${value(option.unitPrice)} · ` : ''}총 {tokenAmount(quoteTotal(option), state)}</small>
                </div>
                <button className="button primary" type="button" onClick={() => select(option)} disabled={disabled || quoteExpiry <= Date.now()}>견적 선택</button>
              </div>
              <QuoteAllocationList quote={option} state={state} />
              {Number.isFinite(quoteExpiry) && <p className="card-note">결제 마감 {expiryLabel(quoteExpiry)}</p>}
            </div>
          )
        })}
      </InlineCard>
    )
  }

  return (
    <InlineCard title={phase === 'order' ? '주문서' : '결제 요청서'}>
      <DataList rows={[
        ['상품', specName(state?.catalog?.find(entry => entry.lot?.id === (quote?.lotId ?? quote?.allocations?.[0]?.lotId))?.lot?.spec ?? state?.lot?.spec)],
        ['픽업 일정', quoteSlot(quote, state)],
        ['수량', value(quote?.quantity, '박스')],
        ...(!quote.allocations?.length ? [['판매 단가', tokenAmount(quote?.unitPrice, state)]] : []),
        ['예치할 금액', tokenAmount(quoteTotal(quote), state)],
        ['결제 마감', expiryLabel(expiry)],
      ]} />
      <QuoteAllocationList quote={quote} state={state} />
      {phase === 'order' ? (
        <button type="button" className="button primary" onClick={() => setPhase('payment')} disabled={disabled}>주문서 확인</button>
      ) : (
        <>
          <p className="card-note">{quote.allocations?.length > 1 ? '모든 물량을 확보할 수 있을 때 구매자 지갑에서 각 주문 에스크로로 한 번에 예치합니다.' : '구매자 지갑에서 주문 에스크로로 예치합니다.'}</p>
          <button type="button" className="button primary" disabled={disabled} onClick={() => onAction({ ...baseAction, payload: { ...baseAction.payload, quote } })}>구매대금 예치</button>
        </>
      )}
    </InlineCard>
  )
}

function AgentCard({ card, disabled, onAction, state, pendingIssue }) {
  if (!card) return null
  if (['fund_order', 'fund_bundle'].includes(card.action?.type)) {
    return <QuoteFlow card={card} disabled={disabled || state?.inventorySource === 'unavailable'} onAction={onAction} state={state} />
  }
  const action = card.action
  const actionLotId = action?.payload?.lotId
  const targetLot = actionLotId ? state?.lots?.find(view => lotIdOf(view) === actionLotId) : null
  const targetState = targetLot ?? state
  const orderId = action?.payload?.orderId
  const targetOrder = state?.orders?.find(order => order.id === orderId)
    ?? state?.lots?.flatMap(view => view.orders || []).find(order => order.id === orderId)
  const openIssue = hasOpenIssue(targetOrder) || pendingIssue === orderId
  const intakeRequestId = action?.payload?.intakeRequestId
  const matchingIntake = intakeRequestId && state?.lots?.some(({ intake }) => intake?.intakeRequestId === intakeRequestId)
  const isCompleted = (action?.type === 'request_intake' && (intakeRequestId ? matchingIntake : targetState?.intake)) ||
    (action?.type === 'report_shipped' && targetState?.intake?.status !== 'requested') ||
    (action?.type === 'accept_loan_offer' && (!['issued', 'accepted'].includes(targetState?.offer?.status) ||
      targetState?.offer?.version !== action.payload.version || !(targetState.offer.expiresAt > Date.now()))) ||
    (action?.type === 'confirm_receipt' && targetOrder?.status !== 'handedOver') ||
    (action?.type === 'report_issue' && (!targetOrder || hasOpenIssue(targetOrder) || targetOrder.status !== 'handedOver')) ||
    (action?.type === 'cancel_order' && targetOrder?.status !== 'funded') ||
    (action?.type === 'repay_for_order' && (targetOrder?.status !== 'funded' || targetOrder.repaymentDue <= 0 || releaseExpired(targetOrder)))
  const blocked = action?.type === 'confirm_receipt' && openIssue
  const shipment = action?.type === 'report_shipped' ? '발송했어요' : null
  const acceptedLoan = action?.type === 'accept_loan_offer' && targetState?.offer?.status === 'accepted'
  return (
    <InlineCard title={card.title || 'Olaf 안내'}>
      {card.detail && <p className="card-note">{card.detail}</p>}
      {action && !isCompleted && !blocked && <button type="button" className="button primary" disabled={disabled} onClick={() => onAction(action)}>{shipment || (acceptedLoan ? '대출 받기' : action.label || ACTIONS[action.type]?.[0])}</button>}
      {blocked ? <Status tone="wait">인수 확인 보류</Status> : isCompleted && <Status tone="good">처리됨</Status>}
    </InlineCard>
  )
}

function SellerLiveCards({ state, disabled, onAction }) {
  const offer = state?.offer
  const intake = state?.intake
  const services = intake?.services
  const consignment = confirmedConsignment(state)
  const combined = services?.loan && consignment && !state?.mandate
  const offerExpired = offer?.status !== 'executed' && offer?.expiresAt <= Date.now()
  const canSignOffer = offer?.expiresAt > Date.now() && ['issued', 'accepted'].includes(offer.status)
  const order = state?.orders?.filter(item => item.status === 'funded' && (item.repaymentDue ?? item.repaymentRequired - item.repaid) > 0) || []
  return (
    <>
      {intake?.status === 'requested' && (
        <InlineCard title="발송 안내">
          <DataList rows={[
            ['입고번호', shortId(intake.id)],
            ['창고', state?.warehouse?.name || '등록 정보 확인 필요'],
            ['주소', state?.warehouse?.address || '등록 주소 확인 필요'],
            ['반입 시간', state?.warehouse?.hours || '반입 시간 확인 필요'],
            ['예정 물량', value(intake.quantity, '박스')],
            ['신청 서비스', requestedServiceLabel(services)],
          ]} />
          <button type="button" className="button primary" disabled={disabled || !state?.warehouse?.address} onClick={() => onAction({ type: 'report_shipped', payload: {} })}>발송했어요</button>
        </InlineCard>
      )}
      {intake?.status === 'shipped' && (
        <InlineCard title="발송 신고 완료">
          <Status tone="wait">관리자 검수 대기</Status>
          <p className="card-note">관리자가 검수를 승인하면 보관증이 Solana에 발행됩니다.</p>
        </InlineCard>
      )}
      {intake?.status === 'verified' && (
        <InlineCard title="입고 검수 완료">
          <Status tone="good">검수 확정</Status>
          <DataList rows={[
            ['입고번호', shortId(intake.id)],
            ['적격 수량', value(state?.lot?.initial ?? intake.verifiedQuantity, '박스')],
            ['신청 서비스', requestedServiceLabel(services)],
            ...(state?.lot?.nftId ? [['보관증', shortId(state.lot.nftId)]] : []),
          ]} />
          {!offer && services?.loan && <p className="card-note">
            {intake.loanReviewStatus === 'expired' ? '평가 기준이 만료되어 현재 조건서를 제공할 수 없어요.'
              : intake.loanReviewStatus === 'unavailable' ? '이 검수 규격에 적용할 대출 기준이 없어요.'
                : '자동 심사를 거친 대출 조건서는 이 대화에 표시됩니다.'}
          </p>}
        </InlineCard>
      )}
      {offer && (
        <InlineCard title={offer.status === 'executed' ? '승인된 대출 약정서' : '대출 조건서'}>
          <Status tone={offer.status === 'executed' ? 'good' : 'wait'}>{offerExpired ? '조건서 만료' : OFFER_STATUSES[offer.status] || '조건서 확인'}</Status>
          <DataList rows={loanTermsRows(offer, state)} />
          {combined && canSignOffer && <DataList rows={consignmentRows(consignment, state)} />}
          {canSignOffer && <button type="button" className="button primary" disabled={disabled} onClick={() => onAction({
            type: 'accept_loan_offer', payload: { version: offer.version, termsHash: offer.termsHash },
          })}>{combined ? '대출 약정 및 판매 위임 서명' : offer.status === 'accepted' ? '대출 받기' : '대출 약정 서명'}</button>}
        </InlineCard>
      )}
      {consignment && !combined && (
        <InlineCard title="위탁판매 조건">
          {state?.mandate && <Status tone="good">판매 위임 등록 완료</Status>}
          <DataList rows={consignmentRows(state?.mandate || consignment, state)} />
          {!state?.mandate && <button type="button" className="button primary" disabled={disabled} onClick={() => onAction({ type: 'set_mandate', payload: consignment })}>위탁판매 조건 서명</button>}
        </InlineCard>
      )}
      {order.map(item => (
        <InlineCard key={item.id} title="출고 전 상환">
          <DataList rows={[['주문', shortId(item.id)], ['출고 물량', value(item.quantity, '박스')], ['내 지갑 → Olaf 금고', tokenAmount(item.repaymentDue ?? item.repaymentRequired - item.repaid, state)]]} />
          {releaseExpired(item)
            ? <Status tone="wait">출고 승인 기한 경과</Status>
            : <button type="button" className="button primary" disabled={disabled} onClick={() => onAction(orderAction('repay_for_order', item))}>내 지갑에서 상환</button>}
        </InlineCard>
      ))}
    </>
  )
}

function BuyerOrderLeg({ order, state, disabled, onAction, pendingIssue }) {
  const openIssue = hasOpenIssue(order) || pendingIssue === order.id
  const releaseDeadline = order.releaseDeadline ?? order.expiresAt
  return (
    <div className="buyer-order-leg">
      <DataList rows={[
        ...(order.seller ? [['판매자', shortId(order.seller)]] : []),
        ['주문', shortId(order.id)],
        ['수량', value(order.quantity, '박스')],
        ['결제 금액', tokenAmount(order.total, state)],
        ...(order.status === 'funded' && Number.isFinite(releaseDeadline) ? [['출고 승인 마감', expiryLabel(releaseDeadline)]] : []),
      ]} />
      <div className="order-status-row"><Status tone={openIssue || releaseExpired(order) ? 'wait' : order.status === 'settled' ? 'good' : 'info'}>{openIssue ? '인수 문제 확인 중' : releaseExpired(order) ? '출고 승인 기한 경과' : ORDER_STATUSES[order.status] || order.status}</Status></div>
      {order.status === 'handedOver' && !openIssue && <button type="button" className="button primary" disabled={disabled} onClick={() => onAction(orderAction('confirm_receipt', order))}>인수 확인</button>}
      {order.status === 'funded' && <button type="button" className="button quiet" disabled={disabled} onClick={() => onAction(orderAction('cancel_order', order))}>주문 취소</button>}
      {order.status === 'settled' && <><p className="card-note">인수 확인 후 판매자에게 판매대금 전액이 지급됐습니다.</p><Signature signature={order.settlementSignature} network={state?.network} /></>}
    </div>
  )
}

function BuyerLiveCards({ state, disabled, onAction, pendingIssue }) {
  return ordersByCheckout(state?.orders).slice(-4).map(([id, orders]) => {
    if (!orders[0].bundleId) {
      const order = orders[0]
      return (
        <InlineCard key={id} title={order.status === 'settled' ? '정산 영수증' : '내 주문 상태'}>
          <BuyerOrderLeg order={order} state={state} disabled={disabled} onAction={onAction} pendingIssue={pendingIssue} />
          {order.status !== 'settled' && <Signature signature={order.fundingSignature} network={state?.network} />}
        </InlineCard>
      )
    }
    return (
      <InlineCard key={id} title={`묶음 주문 · ${shortId(id)}`}>
        <CheckoutProgress orders={orders} />
        <Signature signature={orders[0].fundingSignature} network={state?.network} />
        {orders.map(order => <BuyerOrderLeg key={order.id} order={order} state={state} disabled={disabled} onAction={onAction} pendingIssue={pendingIssue} />)}
      </InlineCard>
    )
  })
}

function WalletGate({ role, mode, wait, onConnect }) {
  const task = role === 'admin' ? '관리자 화면을 이용하려면' : role === 'seller' ? '판매자 화면을 이용하려면' : '구매자 화면을 이용하려면'
  const guidance = mode === 'phantom'
    ? '등록된 Phantom 지갑에서 Solana Devnet을 선택하고 Devnet SOL과 Circle Devnet USDC를 준비한 뒤 연결해 주세요.'
    : '로컬 데모 지갑을 연결해 주세요. 이 모드는 모의 USDC로만 진행됩니다.'
  return (
    <section className="panel wallet-gate" aria-labelledby="wallet-gate-title">
      {role === 'admin' ? <Icon name="wallet" /> : <Avatar />}
      <h2 id="wallet-gate-title">지갑을 먼저 연결해 주세요</h2>
      <p>{task} {guidance}</p>
      <button type="button" className="button primary" onClick={onConnect} disabled={wait}>{wait ? '연결 중…' : '지갑 연결하기'}</button>
    </section>
  )
}

function SystemMessage({ message, state, disabled, onAction, pendingIssue }) {
  return (
    <article className="chat-event">
      <div className="chat-event-heading">
        <Status tone={message.signature ? 'good' : 'info'}>{message.signature ? 'Solana 확정' : '진행 알림'}</Status>
        {message.lotId && <small>입고 {shortId(message.lotId)}</small>}
        {Number.isFinite(message.timestamp) && <time dateTime={new Date(message.timestamp).toISOString()}>{expiryLabel(message.timestamp)}</time>}
      </div>
      {message.text && <p>{message.text}</p>}
      <Signature signature={message.signature} network={state?.network} />
      <AgentCard card={message.card} state={state} disabled={disabled} onAction={onAction} pendingIssue={pendingIssue} />
    </article>
  )
}

function Chat({ role, state, walletMode, messages, wait, onSend, onAction, pending }) {
  const [draft, setDraft] = useState('')
  const windowRef = useRef(null)
  const liveVersion = state?.revision

  useEffect(() => {
    if (messages.length && windowRef.current) windowRef.current.scrollTop = windowRef.current.scrollHeight
  }, [messages.length, pending, liveVersion])

  const copy = roleCopy(role, state, walletMode)
  const disabled = wait
  const latestAction = messages.findLast(message => message.from === 'assistant')?.card?.action
  const issueOrder = latestAction?.type === 'report_issue' ? state?.orders?.find(order => order.id === latestAction.payload?.orderId) : null
  const pendingIssue = issueOrder && !issueOrder.issue ? issueOrder.id : null
  const actions = role === 'seller'
    ? state?.loan && !state?.mandate ? [copy.suggestions[2]] : []
    : state?.orders?.some(order => order.status === 'settled') && state?.slots?.some(slot => slot.id === 'monday' && slot.available > 0) ? [copy.suggestions[1]] : []

  function send(event) {
    event.preventDefault()
    if (!draft.trim() || disabled) return
    onSend(draft.trim())
    setDraft('')
  }

  return (
    <section className="panel chat-panel">
      <header className="panel-heading">
        <div className="panel-heading-label">
          <Avatar />
          <h2>{copy.assistantLabel}</h2>
        </div>
      </header>
      {role === 'buyer' && state && <BuyerInventory state={state} />}
      <div className="chat-main" ref={windowRef}>
        <div className="chat-history" aria-live="polite">
          {!messages.length && (
            <div className="chat-welcome">
              <h3>{copy.hello}</h3>
              <p>{copy.hint}</p>
              <div className="chat-suggestions">
                {copy.suggestions.map(([label, message]) => (
                  <button type="button" key={label} disabled={disabled} onClick={() => onSend(message)}>{label}</button>
                ))}
              </div>
            </div>
          )}
          {messages.map((message, index) => message.from === 'system' ? (
            <SystemMessage key={message.id || index} message={message} state={state} disabled={disabled} onAction={onAction} pendingIssue={pendingIssue} />
          ) : (
            <article key={message.id || index} className={`message ${message.from === 'user' ? 'user' : 'assistant'}`}>
              {message.from !== 'user' && <Avatar small />}
              <div className="message-body">
                {message.from !== 'user' && <small className="message-label">{copy.assistantLabel}</small>}
                {message.text && <p className="message-bubble">{message.text}</p>}
                <AgentCard card={message.card} disabled={disabled} onAction={onAction} state={state} pendingIssue={pendingIssue} />
              </div>
            </article>
          ))}
          {pending && <div className="message typing"><span className="thinking-avatar" aria-hidden="true"><Avatar small /><span className="thinking-eye first"><i className="thinking-pupil" /></span><span className="thinking-eye second"><i className="thinking-pupil" /></span></span><div className="message-body"><p className="message-bubble">{copy.assistantLabel}가 확인하고 있어요…</p></div></div>}
          {state && (
            <div className="chat-live" aria-label="현재 거래 카드" data-revision={liveVersion}>
              {role === 'seller' ? <SellerLiveCards state={state} disabled={disabled} onAction={onAction} /> : <BuyerLiveCards state={state} disabled={disabled} onAction={onAction} pendingIssue={pendingIssue} />}
            </div>
          )}
        </div>
      </div>
      <div className="composer-wrap">
        {messages.length > 0 && actions.length > 0 && <div className="chat-suggestions composer-suggestions">{actions.map(([label, message]) => <button key={label} type="button" disabled={disabled} onClick={() => onSend(message)}>{label}</button>)}</div>}
        <form className="composer" onSubmit={send}>
          <input aria-label={`${copy.assistantLabel}에게 보낼 메시지`} value={draft} placeholder={copy.placeholder} onChange={event => setDraft(event.target.value)} maxLength={500} autoComplete="off" />
          <button className="send-button" type="submit" aria-label="메시지 보내기" disabled={disabled || !draft.trim()}><Icon name="send" /></button>
        </form>
      </div>
    </section>
  )
}

function SellerSidebar({ state, lots, selectedId, onSelect, onNew, onAction, disabled }) {
  const lot = state?.lot
  const intake = state?.intake
  const loan = state?.loan
  const unavailable = state?.inventorySource === 'unavailable'
  return (
    <aside className="sidebar">
      <Panel title="내 지갑">
        <DataList rows={[['사용 가능 잔액', tokenAmount(state?.balances?.seller, state), true]]} />
      </Panel>
      {lots && <Panel title="내 입고 목록">
        {!!lots.length && <label className="seller-lot-select">선택한 로트
          <select aria-label="선택한 로트" value={selectedId} disabled={disabled} onChange={event => onSelect(event.target.value)}>
            {lots.map(view => <option key={lotIdOf(view)} value={lotIdOf(view)}>{shortId(lotIdOf(view))} · {specName(lotSpec(view))}</option>)}
            <option value={NEW_INTAKE}>새 입고 준비</option>
          </select>
        </label>}
        <button type="button" className="button quiet" disabled={disabled} onClick={onNew}>새 입고 의뢰</button>
      </Panel>}
      <Panel title="보관 재고" status={!unavailable && lot?.status === 'used' ? <Status tone="good">사용 완료</Status> : <InventorySource source={state?.inventorySource} />}>
        {unavailable ? <Empty title="현재 재고를 조회할 수 없어요" description="검증망의 응답을 기다린 뒤 다시 확인하세요." /> : lot ? (
          <>
            <div className="data-title"><strong>{lot.spec ? specName(lot.spec) : '보관 로트'}</strong><small>{specLine(lot.spec)}</small></div>
            <DataList rows={[
              ['실물 잔량', <>{value(lot.remaining)} <span>박스</span></>, true],
              ...(state?.inventorySource ? [['예약 수량', value(lot.reserved, '박스')], ['판매 가능 수량', value(state.sellable, '박스')]] : []),
              ['담보 수량', value(lot.collateral, '박스')],
              ['보관증', shortId(lot.nftId)],
              ['로트', shortId(lot.id)],
            ]} />
            {state?.mandate && <><div className="divider" /><DataList rows={[['위탁 가격 하한', value(state.mandate.floor, ` ${paymentLabel(state)}`)], ['위탁 한도', value(state.mandate.max, '박스')]]} /></>}
          </>
        ) : intake ? (
          <DataList rows={[['입고번호', shortId(intake.id)], ['예정 수량', value(intake.quantity, '박스')], ['진행 상태', INTAKE_STATUSES[intake.status] || intake.status]]} />
        ) : <Empty title="등록된 재고가 없어요" description="Olaf 채팅에서 입고를 의뢰하세요." />}
      </Panel>
      <Panel title="담보대출" status={loan ? <Status tone={loan.balance === 0 ? 'good' : 'info'}>{loan.balance === 0 ? '완납' : '상환 중'}</Status> : state?.offer ? <Status tone="wait">{OFFER_STATUSES[state.offer.status]}</Status> : null}>
        {loan ? (
          <>
            <DataList rows={[['남은 원금', <>{value(loan.balance)} <span>{paymentLabel(state)}</span></>, true], ['최초 원금', value(loan.principal, ` ${paymentLabel(state)}`)]]} />
            {loan.balance > 0 && <button type="button" className="button quiet sidebar-action" disabled={disabled} onClick={() => onAction({ type: 'repay_all', payload: {} })}>잔액 전액 상환</button>}
          </>
        ) : state?.offer ? (
          <DataList rows={[['제안 원금', <>{value(state.offer.amount)} <span>{paymentLabel(state)}</span></>, true], ['조건 버전', shortId(state.offer.version)]]} />
        ) : <Empty title="활성 대출이 없어요" />}
      </Panel>
      {state?.chainEnabled && (
        <Panel title="Solana 거래 이력">
          <ChainSummary proof={state.chainProof} />
          <TransactionHistory activity={state.activity} network={state.network} limit={6} signaturesOnly />
        </Panel>
      )}
    </aside>
  )
}

function AdminActionCard({ title, note, status, tone, children }) {
  return <div className="action-card"><div className="action-card-head"><strong>{title}</strong>{status && <Status tone={tone}>{status}</Status>}</div>{note && <p>{note}</p>}{children}</div>
}

function AdminLotList({ lots, selectedId, onSelect, disabled }) {
  const [seller, setSeller] = useState('')
  const [query, setQuery] = useState('')
  const sellers = [...new Set(lots.map(entry => entry.seller).filter(Boolean))]
  const awaitingInspection = lots.filter(entry => entry.intake?.status === 'shipped').length
  const search = query.trim().toLocaleLowerCase('ko-KR')
  const filtered = lots.filter(entry => {
    const spec = lotSpec(entry)
    const searchable = [lotIdOf(entry), specName(spec), specLine(spec)].join(' ').toLocaleLowerCase('ko-KR')
    return (!seller || entry.seller === seller) && (!search || searchable.includes(search))
  })
  return (
    <Panel title="판매자·상품 목록" subtitle={`${sellers.length}개 판매자 지갑 · ${lots.length}개 로트`}
      status={awaitingInspection > 0 && <Status tone="wait">검수 대기 {awaitingInspection}건</Status>}>
      <div className="lot-filters">
        <label>판매자
          <select value={seller} onChange={event => setSeller(event.target.value)}>
            <option value="">전체 판매자</option>
            {sellers.map(address => <option key={address} value={address}>{shortId(address)}</option>)}
          </select>
        </label>
        <label>상품 또는 로트 검색 <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="품명, 규격, 로트 번호" /></label>
      </div>
      {!filtered.length ? <Empty title="조건에 맞는 로트가 없어요" /> : (
        <ul className="admin-lot-list">
          {filtered.map(entry => {
            const id = lotIdOf(entry)
            const available = entry.inventorySource === 'unavailable' ? '검증망 조회 실패' : `판매 가능 ${value(entry.sellable ?? 0, '박스')}`
            return (
              <li key={id}>
                <button type="button" aria-pressed={id === selectedId} disabled={disabled} onClick={() => onSelect(id)}>
                  <span><strong>{specName(lotSpec(entry))}</strong><small>{shortId(id)} · {specLine(lotSpec(entry))}</small></span>
                  <span><strong title={entry.seller || undefined}>{entry.seller ? shortId(entry.seller) : '판매자'}</strong><small>{INTAKE_STATUSES[entry.intake?.status] || '입고 처리'} · {available}</small></span>
                  {entry.lot && <span className="admin-lot-values">
                    <small>보관 {value(entry.lot.remaining, '박스')}</small>
                    <small>예약 {value(entry.lot.reserved, '박스')}</small>
                    <small>출고 대기 {value(entry.lot.releasePending, '박스')}</small>
                    {entry.loan?.balance != null && <small>대출 잔액 {tokenAmount(entry.loan.balance, entry)}</small>}
                  </span>}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </Panel>
  )
}

function IntakeApproval({ intake, disabled, onAction }) {
  const [quantity, setQuantity] = useState('')
  const [size, setSize] = useState('')
  const [evidence, setEvidence] = useState('데모 검수표 #001')
  const evaluated = quantity === '' ? intake.quantity : Number(quantity)
  const actualSize = size || intake.spec?.size?.replace(/[~-]/g, '–') || '400–600g'
  const sizeOptions = [...new Set([actualSize, '400–600g', '300–500g'])]
  const spec = {
    name: specName(intake.spec),
    origin: intake.spec?.origin || '노르웨이',
    boxKg: intake.spec?.boxKg || 20,
    size: actualSize,
  }
  const valid = Number.isSafeInteger(evaluated) && evaluated > 0 && evaluated <= intake.quantity && evidence.trim()
  return (
    <AdminActionCard title={`${specName(intake.spec)} · ${shortId(intake.id)}`} note={`${specLine(intake.spec)} · 신고 ${value(intake.quantity, '박스')}`} status="검수 대기" tone="wait">
      <p>신청 서비스 · {requestedServiceLabel(intake.services)}</p>
      {intake.services?.loan && <p>검수한 적격 수량과 정책 단가로 대출 조건을 자동 산정합니다. 판매자 서명이 필요한 조건서는 채팅에 표시됩니다.</p>}
      {!intake.services?.loan && intake.services?.consignment && <p>검수 후 판매자가 확정된 위탁 조건에 서명하면 판매가 시작됩니다.</p>}
      <div className="inspection-fields">
        <label className="field-line">적격 수량 <input aria-label="적격 수량" type="number" min="1" max={intake.quantity} value={quantity === '' ? intake.quantity : quantity} onChange={event => setQuantity(event.target.value)} /> 박스</label>
        <label className="field-line">규격 <select aria-label="검수 규격" value={actualSize} onChange={event => setSize(event.target.value)}>{sizeOptions.map(option => <option key={option} value={option}>{option.replace('–', '~')}</option>)}</select></label>
        <label className="field-line evidence-field">검수 근거 <input aria-label="검수 근거" value={evidence} onChange={event => setEvidence(event.target.value)} maxLength={100} /></label>
      </div>
      <button type="button" className="button primary" disabled={disabled || !valid} onClick={() => onAction({ type: 'verify_intake_and_mint', payload: { quantity: evaluated, spec, evidence: evidence.trim() } })}>검수 승인 및 보관증 발행</button>
    </AdminActionCard>
  )
}

function TransactionHistory({ activity, network, limit = 12, signaturesOnly = false }) {
  const entries = (activity || []).filter(item => !signaturesOnly || item.signature).slice(0, limit)
  if (!entries.length) return <Empty title="확정된 거래가 없어요" />
  return (
    <ol className="timeline">
      {entries.map(item => (
        <li key={item.id}>
          <strong>{item.title || ACTIONS[item.type]?.[0] || item.type}</strong>
          {item.signature ? <Signature signature={item.signature} network={network} /> : <small>{shortId(item.id)}</small>}
        </li>
      ))}
    </ol>
  )
}

function MarketPricePanel({ wallet, lotId }) {
  const [price, setPrice] = useState(null)
  const [pending, setPending] = useState(false)
  const labels = { available: '기준일 확인', stale: '이전 시세', unavailable: '조회 실패', unconfigured: '데이터 연결 대기' }

  async function reload() {
    if (!wallet || pending) return
    setPending(true)
    try {
      const result = await demoRequest('admin', 'market_price', lotId ? { lotId } : {})
      setPrice(result.marketPrice || { status: 'unavailable', message: '시세 조회 결과가 없어요.' })
    } catch (failure) {
      setPrice({ status: 'unavailable', message: failure.message })
    } finally {
      setPending(false)
    }
  }

  const hasAmount = price?.amountKrw !== null && price?.amountKrw !== undefined && Number.isFinite(Number(price.amountKrw))
  const sourceName = typeof price?.source === 'string' ? price.source : price?.source?.name || '—'
  const source = typeof price?.sourceUrl === 'string' && price.sourceUrl.startsWith('https://www.kamis.or.kr/')
    ? <a className="market-price-source" href={price.sourceUrl} target="_blank" rel="noreferrer">{sourceName} <Icon name="link" /></a>
    : sourceName
  return (
    <Panel title="냉동 고등어 참고 시세" subtitle="대출 약정에는 데모 단가표 적용" status={price && <Status tone={price.status === 'available' ? 'good' : 'wait'}>{labels[price.status] || '출처 확인'}</Status>}>
      {hasAmount && <DataList rows={[
        ['참고 가격', <>{value(price.amountKrw)} <span>원</span></>, true],
        ['규격 · 단위', price.unit || [price.grade, price.unitKg ? `${price.unitKg}kg` : null].filter(Boolean).join(' · ') || '—'],
        ['원산지', price.origin || '—'],
        ['기준', price.periodLabel || price.asOf || '—'],
        ['출처', source],
      ]} />}
      <div className="market-price-action">
        <p aria-live="polite">{price?.note || price?.message || (hasAmount ? '표시된 기준일의 참고 가격입니다.' : '출처와 기준일이 확인된 가격을 조회합니다.')}</p>
        <button type="button" className="button quiet" disabled={!wallet || pending} onClick={reload}><Icon name="refresh" />{pending ? '조회 중…' : '시세 조회'}</button>
      </div>
    </Panel>
  )
}

function AdminOrderLeg({ order, paymentToken, onAction, disabled }) {
  const due = order.repaymentDue ?? Math.max(0, (order.repaymentRequired || 0) - (order.repaid || 0))
  const openIssue = hasOpenIssue(order)
  const releaseDeadline = order.releaseDeadline ?? order.expiresAt
  const expired = releaseExpired(order)
  const status = openIssue ? '인수 문제 확인 중' : expired ? '출고 승인 기한 경과' : order.status === 'funded' && due > 0 ? '상환 대기' : ORDER_STATUSES[order.status] || order.status
  return (
    <AdminActionCard title={`${shortId(order.id)} · ${value(order.quantity, '박스')}`}
      note={`구매대금 ${value(order.total)} ${paymentToken} · 판매자 상환 ${value(order.repaid || 0)} / ${value(order.repaymentRequired || 0)} ${paymentToken}`}
      status={status} tone={openIssue || due > 0 || expired ? 'wait' : order.status === 'settled' ? 'good' : 'info'}>
      {(order.lotId || order.seller) && <p>{[order.lotId && `로트 ${shortId(order.lotId)}`, order.seller && `판매자 ${shortId(order.seller)}`].filter(Boolean).join(' · ')}</p>}
      {order.status === 'funded' && (
        <>
          {Number.isFinite(releaseDeadline) && <p>출고 승인 마감 {expiryLabel(releaseDeadline)}</p>}
          <button type="button" className={`button ${due ? 'quiet' : 'primary'}`} disabled={disabled || expired} onClick={() => onAction(orderAction('approve_release', order, due ? '출고 조건 확인' : '출고 승인'))}>
            {due ? '출고 조건 확인' : '출고 승인'}
          </button>
        </>
      )}
      {order.status === 'approved' && <button type="button" className="button primary" disabled={disabled} onClick={() => onAction(orderAction('record_handover', order))}>실물 인도 기록</button>}
      {openIssue ? (
        <>
          <p>{ISSUE_REASONS[order.issue.reason] || ISSUE_REASONS.other} · 구매대금 예치 중</p>
          <button type="button" className="button quiet" disabled={disabled} onClick={() => onAction(orderAction('resolve_issue', order))}>문제 처리 완료</button>
        </>
      ) : order.status === 'handedOver' && <p>구매자가 인수하면 에스크로 전액이 판매자에게 지급됩니다.</p>}
    </AdminActionCard>
  )
}

function AdminDashboard({ state, selectedId, onSelect, disabled, onAction, wallet }) {
  const lots = state?.lots
  const lotView = lots?.find(entry => lotIdOf(entry) === selectedId)
  const selected = lots ? lotView : state
  const intake = selected?.intake
  const lot = selected?.lot
  const offer = selected?.offer
  const orders = state?.orders || []
  const pending = orders.filter(order => order.status === 'funded' || order.status === 'approved' || order.status === 'handedOver')
  const unavailable = selected?.inventorySource === 'unavailable'
  const summaryUnavailable = lots ? lots.some(entry => entry.inventorySource === 'unavailable') : unavailable
  const physical = lots ? lots.reduce((sum, entry) => sum + (entry.lot?.remaining || 0), 0) : lot?.remaining ?? 0
  const loanBalance = lots ? lots.reduce((sum, entry) => sum + (entry.loan?.balance || 0), 0) : state?.loan?.balance || 0
  const onLotAction = (action) => onAction({
    ...action, payload: { ...action.payload, ...(lotIdOf(selected) ? { lotId: lotIdOf(selected) } : {}) },
  })
  return (
    <>
      <div className="stats-grid">
        {[
          [treasuryLabel(state), state?.balances?.treasury, paymentLabel(state)],
          ['실물 보관 수량', !state || summaryUnavailable ? null : physical, '박스'],
          ['대출 잔액', loanBalance, paymentLabel(state)],
          ['진행 중인 주문', pending.length, '건'],
        ].map(([key, amount, unit]) => <div className="stat-cell" key={key}><span>{key}</span><strong>{value(amount)}<small>{unit}</small></strong></div>)}
      </div>
      <div className="admin-grid">
        <div className="admin-column">
          {lots?.length > 0 && <AdminLotList lots={lots} selectedId={selectedId} onSelect={onSelect} disabled={disabled} />}
          {selected?.inventorySource && <Panel title="재고 현황" subtitle={lots ? shortId(selectedId) : undefined} status={<InventorySource source={selected.inventorySource} />}>
            {unavailable ? <p className="inventory-warning">검증망의 수량을 확인하지 못했습니다. 다시 조회될 때까지 재고 수량을 표시하지 않습니다.</p> : <DataList rows={[
              ...(lots ? [['실물 보관 수량', value(lot?.remaining ?? 0, '박스')]] : []),
              ['예약 수량', value(lot?.reserved ?? (lot ? null : 0), '박스')],
              ['출고 대기 수량', value(lot?.releasePending ?? (lot ? null : 0), '박스')],
              ['판매 가능 수량', value(selected.sellable, '박스'), true],
            ]} />}
          </Panel>}
          <Panel title="입고 검수">
            {intake?.status === 'shipped' ? <IntakeApproval key={intake.id} intake={intake} disabled={disabled} onAction={onLotAction} /> :
              intake ? (
                <AdminActionCard title={`${specName(intake.spec)} · ${shortId(intake.id)}`}
                  note={`${specLine(intake.spec)} · ${value(lot?.initial ?? intake.verifiedQuantity ?? intake.quantity, '박스')}`}
                  status={INTAKE_STATUSES[intake.status] || intake.status} tone={lot ? 'good' : 'wait'}>
                  <p>신청 서비스 · {requestedServiceLabel(intake.services)}</p>
                  {intake.status === 'verified' && offer && <p>담보대출 · {offer.status !== 'executed' && offer.expiresAt <= Date.now()
                    ? '조건서 만료' : OFFER_STATUSES[offer.status] || '조건서 확인'} · {tokenAmount(offer.amount, state)}</p>}
                  {intake.status === 'verified' && !offer && intake.services?.loan && <p>담보대출 · {intake.loanReviewStatus === 'expired'
                    ? '평가 기준 만료' : intake.loanReviewStatus === 'unavailable' ? '해당 규격의 대출 기준 없음' : '검수 결과로 자동 산정'}</p>}
                </AdminActionCard>
              ) :
                <Empty title="등록된 입고 의뢰가 없어요" />}
          </Panel>
          <Panel title="출고와 인도">
            {!orders.length && <Empty title="출고할 주문이 없어요" />}
            {ordersByCheckout(orders).reverse().map(([id, legs]) => legs[0].bundleId ? (
              <section className="admin-checkout" key={id}>
                <h3>묶음 주문 · {shortId(id)}</h3>
                <CheckoutProgress orders={legs} />
                {legs.map(order => <AdminOrderLeg key={order.id} order={order} paymentToken={paymentLabel(state)} onAction={onAction} disabled={disabled} />)}
              </section>
            ) : <AdminOrderLeg key={id} order={legs[0]} paymentToken={paymentLabel(state)} onAction={onAction} disabled={disabled} />)}
          </Panel>
        </div>
        <div className="admin-column">
          <MarketPricePanel key={selectedId ?? 'price'} wallet={wallet} lotId={selectedId} />
          <Panel title="거래 이력">
            {state?.chainEnabled && <ChainSummary proof={selected?.chainProof ?? state.chainProof} />}
            <TransactionHistory activity={state?.activity} network={state?.network} />
          </Panel>
          {state && !state.chainEnabled && <Panel title="모의 장부"><button className="button danger" type="button" onClick={() => onAction({ type: 'reset_demo', payload: {} })} disabled={disabled}>데모 초기화</button></Panel>}
        </div>
      </div>
    </>
  )
}

function ReviewDialog({ action, state, inProgress, wallet, onCancel, onConfirm }) {
  const ref = useRef(null)
  const isIntake = action.type === 'request_intake'
  const intakeQuantity = action.payload?.quantity
  const requestedServices = action.payload?.services
  const [loanRequested, setLoanRequested] = useState(requestedServices?.loan === true)
  const [consignmentRequested, setConsignmentRequested] = useState(Boolean(requestedServices?.consignment))
  const [consignmentFloor, setConsignmentFloor] = useState(String(requestedServices?.consignment?.floor ?? ''))
  const [consignmentMax, setConsignmentMax] = useState(String(requestedServices?.consignment?.max ?? intakeQuantity ?? ''))
  const floor = Number(consignmentFloor)
  const max = Number(consignmentMax)
  const floorValid = /^\d+(?:\.\d{1,2})?$/.test(consignmentFloor.trim()) && floor > 0 && Number.isSafeInteger(Math.round(floor * 100))
  const maxValid = /^\d+$/.test(consignmentMax.trim()) && Number.isSafeInteger(max) && max > 0 && max <= intakeQuantity
  const invalidConsignment = isIntake && consignmentRequested && (!floorValid || !maxValid)
  const agreement = action.agreement
  const outdatedAgreement = agreement && (!['issued', 'accepted'].includes(state?.offer?.status) ||
    state.offer.expiresAt <= Date.now() || state.offer.version !== agreement.offer.version ||
    state.offer.termsHash !== agreement.offer.termsHash || (agreement.consignment && state.mandate))
  const copy = ACTIONS[action.type] || [action.label, '현재 거래 조건과 연결된 지갑을 확인합니다.']
  const usesPhantom = wallet.mode === 'phantom'
  const offchain = ['report_issue', 'resolve_issue'].includes(action.type)
  const requiresSignature = !offchain && (!usesPhantom || !['request_intake', 'report_shipped'].includes(action.type))
  const confirmLabel = !requiresSignature ? '확인' : usesPhantom ? 'Phantom으로 서명' : '데모 지갑으로 서명'
  const order = state?.orders?.find(item => item.id === action.payload?.orderId)
  const quote = action.payload?.quote
  const due = order?.repaymentDue ?? Math.max(0, (order?.repaymentRequired || 0) - (order?.repaid || 0))
  const amounts = {
    fund_order: quoteTotal(quote),
    fund_bundle: quoteTotal(quote),
    repay_for_order: due,
    confirm_receipt: order?.total,
    cancel_order: order?.total,
    repay_all: state?.loan?.balance,
  }
  const amount = amounts[action.type]
  const flow = {
    accept_loan_offer: 'Olaf 금고 → 판매자',
    fund_order: '구매자 → 주문 에스크로',
    fund_bundle: '구매자 → 판매자별 주문 에스크로',
    repay_for_order: '판매자 → Olaf 금고',
    repay_all: '판매자 → Olaf 금고',
    confirm_receipt: '주문 에스크로 → 판매자',
    cancel_order: '주문 에스크로 → 구매자',
  }[action.type]

  useEffect(() => {
    const dialog = ref.current
    if (dialog && !dialog.open) dialog.showModal()
    return () => { if (dialog?.open) dialog.close() }
  }, [])

  function confirm() {
    if (inProgress || invalidConsignment || outdatedAgreement) return
    if (!isIntake) {
      onConfirm()
      return
    }
    const services = { loan: loanRequested, ...(consignmentRequested && { consignment: { floor, max } }) }
    onConfirm({ ...action.payload, services })
  }

  return (
    <dialog ref={ref} className="review-dialog" aria-labelledby="transaction-title" onCancel={event => { event.preventDefault(); if (!inProgress) onCancel() }}>
      <header className="review-heading"><h2 id="transaction-title">{agreement?.consignment ? '대출 및 판매 위임 약정' : copy[0]}</h2><button type="button" className="review-close" onClick={onCancel} disabled={inProgress} aria-label="거래 닫기">×</button></header>
      <p>{copy[1]}</p>
      <DataList rows={[
        [requiresSignature ? '서명 지갑' : '연결 지갑', shortId(wallet.address)],
        ...(isIntake ? [['품목', specName(action.payload?.spec)], ['입고 예정 수량', value(intakeQuantity, '박스')]] : []),
        ...(flow ? [['이체 경로', flow]] : []),
        ...(order ? [['주문', shortId(order.id)], ['주문 수량', value(order.quantity, '박스')]] : []),
        ...(offchain ? [['신고 내용', ISSUE_REASONS[action.payload?.reason ?? order?.issue?.reason] || ISSUE_REASONS.other]] : []),
        ...(quote?.allocations?.length ? [['전체 수량', value(quote.quantity, '박스')]] : []),
        ...(Number.isFinite(amount) ? [['금액', tokenAmount(amount, state), true]] : []),
        ...(action.type === 'verify_intake_and_mint' ? [['적격 수량', value(action.payload?.quantity, '박스')]] : []),
        ...(action.type === 'set_mandate' ? [['최저 판매가', value(action.payload?.floor, ` ${paymentLabel(state)}`)], ['위탁 한도', value(action.payload?.max, '박스')]] : []),
      ]} />
      {isIntake && (
        <fieldset className="intake-service-fields" disabled={inProgress}>
          <legend>입고와 함께 신청할 서비스</legend>
          <label className="intake-service-choice"><input type="checkbox" checked={loanRequested} onChange={event => setLoanRequested(event.target.checked)} /> 담보대출 신청</label>
          <label className="intake-service-choice"><input type="checkbox" checked={consignmentRequested} onChange={event => setConsignmentRequested(event.target.checked)} /> 위탁판매 신청</label>
          {!loanRequested && !consignmentRequested && <p>보관만 신청합니다.</p>}
          {consignmentRequested && (
            <>
              <div className="intake-consignment-inputs">
                <label>{`박스당 최저 판매가 (${paymentLabel(state)})`}
                  <input inputMode="decimal" value={consignmentFloor} aria-invalid={Boolean(consignmentFloor && !floorValid)}
                    onChange={event => setConsignmentFloor(event.target.value)} maxLength={16} />
                </label>
                <label>최대 판매 수량 (박스)
                  <input inputMode="numeric" value={consignmentMax} aria-invalid={Boolean(consignmentMax && !maxValid)}
                    onChange={event => setConsignmentMax(event.target.value)} maxLength={7} />
                </label>
              </div>
              <p>{invalidConsignment ? `최저가는 0보다 크고 소수점 둘째 자리까지, 수량은 1~${value(intakeQuantity)}박스로 입력해 주세요.` : '판매 수량은 검수한 적격 물량을 기준으로 확정됩니다.'}</p>
            </>
          )}
        </fieldset>
      )}
      {agreement && (
        <>
          <DataList rows={loanTermsRows(agreement.offer, state)} />
          {agreement.consignment && <>
            <p>대출 약정과 아래 위탁판매 조건을 한 번에 확인합니다.</p>
            <DataList rows={consignmentRows(agreement.consignment, state)} />
          </>}
          {outdatedAgreement && <p role="alert">현재 조건이 바뀌었어요. 대출 조건서에서 다시 확인해 주세요.</p>}
        </>
      )}
      {quote?.allocations?.length > 0 && <QuoteAllocationList quote={quote} state={state} />}
      <footer><button type="button" className="button" onClick={onCancel} disabled={inProgress}>취소</button><button type="button" className="button primary" onClick={confirm} disabled={inProgress || invalidConsignment || outdatedAgreement}>{inProgress ? '처리 중…' : confirmLabel}</button></footer>
    </dialog>
  )
}

export function Workspace({ role, initialWalletMode = 'local', adminSessionControl = null }) {
  const [wallet, setWallet] = useState(null)
  const [state, setState] = useState(null)
  const [messages, setMessages] = useState([])
  const [wait, setWait] = useState(false)
  const [chatPending, setChatPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [review, setReview] = useState(null)
  const [mode, setMode] = useState('rules')
  const [chosenLotId, selectLot] = useState(null)
  const inFlight = useRef(false)
  const requestSequence = useRef(0)
  const latestResponse = useRef(0)

  const applyResult = useCallback((result, sequence) => {
    if (sequence < latestResponse.current) return
    latestResponse.current = sequence
    if (result?.state) setState(result.state)
    if (Array.isArray(result?.messages)) setMessages(result.messages)
    if (result?.mode) setMode(result.mode)
  }, [])

  const invalidateWallet = useCallback((failure) => {
    latestResponse.current = ++requestSequence.current
    setWallet(null)
    setState(null)
    setMessages([])
    setReview(null)
    selectLot(null)
    setNotice('')
    setError(failure?.message || '')
  }, [])

  const applyFailure = useCallback((failure, sequence) => {
    if (sequence < latestResponse.current) return
    if (failure.walletDisconnected || (initialWalletMode === 'phantom' && failure.status === 401)) {
      invalidateWallet(failure)
    } else {
      setError(failure.message)
    }
  }, [initialWalletMode, invalidateWallet])

  useEffect(() => {
    let active = true
    const sequence = requestSequence.current
    resumeDemoWallet(role, initialWalletMode).then(restored => {
      if (active && restored && sequence === requestSequence.current) setWallet(restored)
    })
    return () => { active = false }
  }, [role, initialWalletMode])

  useEffect(() => {
    if (wallet?.mode === 'phantom') return observeDemoWallet(role, invalidateWallet)
  }, [role, wallet, invalidateWallet])

  useEffect(() => {
    if (!wallet) return
    let active = true
    async function refresh() {
      if (inFlight.current) return
      const sequence = ++requestSequence.current
      try {
        const result = await demoRequest(role, 'state')
        if (active && !inFlight.current) applyResult(result, sequence)
      } catch (failure) {
        if (active && !inFlight.current) applyFailure(failure, sequence)
      }
    }
    refresh()
    const timer = setInterval(refresh, 2100)
    return () => { active = false; clearInterval(timer) }
  }, [wallet, role, applyResult, applyFailure])

  const lots = state?.lots
  const firstShipped = role === 'admin' ? lots?.find(view => view.intake?.status === 'shipped') : null
  const activeLot = lots?.find(view => lotIdOf(view) === chosenLotId) ?? firstShipped ?? lots?.[0]
  const newIntake = role === 'seller' && (chosenLotId === NEW_INTAKE || (!activeLot && !state?.intake))
  const selectedLotId = newIntake ? NEW_INTAKE : lotIdOf(activeLot)
  const activeState = newIntake && lots
    ? { ...state, lotId: null, lot: null, intake: null, loan: null, offer: null, mandate: null, orders: [] }
    : lotWithWalletState(state, activeLot)

  function sellerChatScope(selectedId = selectedLotId) {
    if (role !== 'seller') return {}
    return selectedId === NEW_INTAKE ? { newIntake: true } : selectedId ? { lotId: selectedId } : {}
  }

  async function connect() {
    if (inFlight.current) return
    inFlight.current = true
    setWait(true)
    setError('')
    const sequence = ++requestSequence.current
    try {
      const connected = await connectDemoWallet(role)
      if (sequence < latestResponse.current) return
      setWallet(connected)
      applyResult(await demoRequest(role, 'state'), sequence)
    } catch (failure) {
      applyFailure(failure, sequence)
    } finally {
      inFlight.current = false
      setWait(false)
    }
  }

  async function disconnect() {
    if (inFlight.current) return
    inFlight.current = true
    setWait(true)
    invalidateWallet()
    try {
      await disconnectDemoWallet(role)
    } catch (failure) {
      setError(failure.message)
    } finally {
      inFlight.current = false
      setWait(false)
    }
  }

  async function sendChat(text, selectedId) {
    if (!wallet || inFlight.current) return
    inFlight.current = true
    setWait(true)
    setError('')
    setNotice('')
    setChatPending(true)
    const sequence = ++requestSequence.current
    try {
      applyResult(await demoRequest(role, 'chat', { text, ...sellerChatScope(selectedId) }), sequence)
    } catch (failure) {
      applyFailure(failure, sequence)
    } finally {
      inFlight.current = false
      setWait(false)
      setChatPending(false)
    }
  }

  async function runAction(payloadOverride) {
    if (!wallet || !review || inFlight.current) return
    inFlight.current = true
    setWait(true)
    setError('')
    setNotice('')
    const sequence = ++requestSequence.current
    try {
      const result = await demoRequest(role, review.type, payloadOverride ?? review.payload ?? {})
      if (sequence < latestResponse.current) return
      applyResult(result, sequence)
      if (review.type === 'request_intake' && result.state?.lots) {
        const known = new Set((lots ?? []).map(lotIdOf))
        const created = result.state.lots.find(view => !known.has(lotIdOf(view)))
        if (created) selectLot(lotIdOf(created))
      }
      const actionNotice = ACTIONS[review.type]?.[0] || '요청'
      setNotice(review.type === 'reset_demo' ? '초기화했습니다.' : review.type === 'report_shipped'
        ? '발송 신고 완료 · 관리자 검수 대기'
        : `${actionNotice} · 처리 완료`)
    } catch (failure) {
      applyFailure(failure, sequence)
    } finally {
      setReview(null)
      inFlight.current = false
      setWait(false)
    }
  }

  function onAction(action) {
    if (!wallet || !Object.hasOwn(ACTIONS, action?.type) || inFlight.current) return
    setError('')
    setNotice('')
    let payload = action.payload ?? {}
    const contextual = ['report_shipped', 'verify_intake_and_mint', 'accept_loan_offer', 'set_mandate', 'repay_all']
    if (!payload.lotId && selectedLotId !== NEW_INTAKE && selectedLotId && contextual.includes(action.type)) {
      payload = { ...payload, lotId: selectedLotId }
    }
    const selected = payload.lotId ? lots?.find(view => lotIdOf(view) === payload.lotId) : null
    if (action.type === 'accept_loan_offer') {
      const agreementState = payload.lotId && lots ? selected : activeState
      const offer = agreementState?.offer
      if (!offer || !['issued', 'accepted'].includes(offer.status) || payload.version !== offer.version || offer.expiresAt <= Date.now()) {
        setError('대출 조건이 바뀌었거나 만료됐어요. 현재 대출 조건서를 확인해 주세요.')
        return
      }
      const consignment = agreementState?.intake?.services?.loan && !agreementState?.mandate ? confirmedConsignment(agreementState) : null
      setReview({
        ...action,
        agreement: { offer, consignment },
        payload: {
          version: offer.version, termsHash: offer.termsHash,
          ...(payload.lotId && { lotId: payload.lotId }),
          ...(consignment && { applyConsignment: true }),
        },
      })
    } else {
      setReview({ ...action, payload })
    }
  }

  function startIntake() {
    selectLot(NEW_INTAKE)
    sendChat('새로 입고 의뢰할게요.', NEW_INTAKE)
  }

  async function refreshState(type) {
    if (!wallet || inFlight.current) return
    inFlight.current = true
    setWait(true)
    setError('')
    const sequence = ++requestSequence.current
    try {
      applyResult(await demoRequest(role, type), sequence)
    } catch (failure) {
      applyFailure(failure, sequence)
    } finally {
      inFlight.current = false
      setWait(false)
    }
  }

  const walletMode = wallet?.mode ?? initialWalletMode
  const disabled = !wallet || wait
  const displayState = role === 'seller' ? activeState : state
  const copy = roleCopy(role, displayState, walletMode)
  const signedTransactions = state?.pendingTransactions?.filter(transaction => transaction.status === 'signed') || []
  const reviewState = lotWithWalletState(state, lots?.find(view => lotIdOf(view) === review?.payload?.lotId))

  return (
    <>
      <Topbar role={role} wallet={wallet?.address} onConnect={connect} onDisconnect={disconnect} connecting={wait && !wallet} busy={wait} walletMode={walletMode} adminSessionControl={adminSessionControl} />
      <main className={`workspace page-wrap ${role === 'buyer' ? 'buyer-wrap' : ''}`}>
        <header className="workspace-heading">
          <h1>{copy.title}</h1>
        </header>
        {error && <div className="notice error" role="alert"><Icon name="info" />{error}<button type="button" className="review-close" aria-label="안내 닫기" onClick={() => setError('')}>×</button></div>}
        {!error && notice && <div className="notice" role="status"><Icon name="check" />{notice}<button type="button" className="review-close" aria-label="안내 닫기" onClick={() => setNotice('')}>×</button></div>}
        {signedTransactions.length > 0 && <div className="notice recovery-notice">
          <span role="status">{signedTransactions.length}건의 서명된 거래를 확인 중입니다.</span>
          <button type="button" className="button quiet" disabled={disabled} onClick={() => refreshState('check_chain')}>결과 다시 확인</button>
        </div>}
        {!wallet ? <WalletGate role={role} mode={walletMode} wait={wait} onConnect={connect} /> : role === 'admin' ? (
          state ? <AdminDashboard key={wallet.address} state={state} selectedId={selectedLotId} onSelect={selectLot} disabled={disabled} onAction={onAction} wallet={wallet} />
            : <Panel title="입고·출고 현황">
              <div role="status"><Empty title={error ? '거래 현황을 불러오지 못했어요' : '거래 현황을 불러오는 중이에요…'} /></div>
              {error && <button type="button" className="button quiet" disabled={wait} onClick={() => refreshState('state')}>다시 조회</button>}
            </Panel>
        ) : (
          <div className={role === 'seller' ? 'seller-grid' : undefined}>
            <Chat key={`${role}:${wallet.address}`} role={role} state={role === 'seller' ? activeState : state} walletMode={walletMode} messages={messages} wait={wait} onSend={sendChat} onAction={onAction} pending={chatPending} />
            {role === 'seller' && <SellerSidebar state={activeState} lots={lots} selectedId={selectedLotId} onSelect={selectLot} onNew={startIntake} onAction={onAction} disabled={disabled} />}
          </div>
        )}
        {wallet && role !== 'admin' && mode === 'rules' && <footer className="workspace-footer"><span>{`규칙 기반 채팅 · 결제 단위 ${paymentLabel(displayState)}`}</span></footer>}
      </main>
      {review && wallet && <ReviewDialog action={review} state={reviewState} wallet={wallet} inProgress={wait} onCancel={() => setReview(null)} onConfirm={runAction} />}
    </>
  )
}
