'use client'

import Image from 'next/image'
import { useCallback, useEffect, useRef, useState } from 'react'
import { connectDemoWallet, demoRequest, demoWallet } from '../lib/demo-client.mjs'
import { Icon, Topbar } from './brand'

const COPY = {
  seller: {
    title: '재고와 대출', subtitle: '입고 의뢰부터 위탁판매와 정산까지 확인하세요.',
    chat: '판매자 채팅', hello: '어떤 재고를 맡기시겠어요?',
    hint: '보관할 수산물의 규격과 수량을 알려주세요. Olaf가 입고부터 대출과 판매까지 안내할게요.',
    placeholder: '예: 냉동 고등어 100박스를 맡기고 싶어요',
    suggestions: [
      ['입고 의뢰', '노르웨이산 냉동 통고등어 100박스를 맡기고 싶어요. 마리당 400~600g, 박스당 20kg입니다.'],
      ['발송 신고', '고등어 100박스를 지정 창고로 보냈어요.'],
      ['판매 맡기기', '박스당 1.10 이상에 100박스 위탁판매를 맡길게요.'],
    ],
  },
  buyer: {
    title: '구매자 채팅', subtitle: '필요한 규격·수량·픽업 시간을 말씀해 주세요.',
    chat: '구매 문의와 주문', hello: '어떤 물량이 필요하세요?',
    hint: '조건에 맞는 재고와 픽업 일정을 찾아드릴게요. 견적 확인부터 인수까지 채팅에서 진행합니다.',
    placeholder: '예: 금요일 오전까지 냉동 고등어 30박스 필요해요',
    suggestions: [
      ['금요일 물량 문의', '금요일 오전까지 냉동 통고등어 30박스가 필요해요. 박스당 1.20까지 가능해요.'],
      ['월요일 물량 문의', '월요일에 냉동 고등어 80박스 주문하고 싶어요. 박스당 1.10까지 가능합니다.'],
      ['주문 상태 조회', '내 주문 상태를 알려주세요.'],
    ],
  },
  admin: { title: '거래 운영', subtitle: '입고 검수와 금융·출고 승인을 확인합니다.' },
}

const ACTIONS = {
  request_intake: ['입고 의뢰', '품목과 예정 수량을 확인해 입고번호를 발급합니다.'],
  report_shipped: ['발송 신고', '판매자의 발송 사실을 기록하고 관리자 검수를 기다립니다.'],
  verify_intake_and_mint: ['검수 승인 및 보관증 발행', '관리자가 확인한 적격 물량으로 보관증을 발행합니다.'],
  issue_loan_offer: ['대출 조건서 발행', '검수된 로트의 평가단가와 담보인정비율로 조건서를 발행합니다.'],
  accept_loan_offer: ['대출 약정 서명', '나에게 제시된 현재 조건서 버전을 확인합니다.'],
  disburse_loan: ['담보대출 실행', '서명된 조건으로 담보를 등록하고 Olaf 금고에서 도매상에게 대출금을 지급합니다.'],
  set_mandate: ['위탁판매 조건 서명', '정한 가격 하한과 수량 범위 안에서 Olaf에 판매를 위임합니다.'],
  fund_order: ['구매대금 예치', '구매자 지갑에서 해당 주문 에스크로로 판매대금을 보냅니다.'],
  repay_for_order: ['출고 전 부분 상환', '도매상 지갑에서 Olaf 금고로 약정 원금을 보냅니다. 구매자 예치금은 그대로 보관됩니다.'],
  approve_release: ['출고 승인', '해당 주문의 구매대금 예치와 도매상 선상환을 확인한 뒤 출고를 승인합니다.'],
  record_handover: ['실물 인도 기록', '인도된 박스만 실제 보관 수량에서 차감합니다.'],
  confirm_receipt: ['인수 확인 및 대금 지급', '구매자 인수를 확정하고 에스크로 판매대금 전액을 도매상에게 지급합니다.'],
  cancel_order: ['주문 취소 및 환불', '출고 승인 이전 주문을 취소하고 구매자에게 예치금을 돌려줍니다.'],
  repay_all: ['남은 원금 완납', '도매상 지갑에서 대출 잔액을 상환합니다.'],
  reset_demo: ['로컬 데모 초기화', '세 역할의 로컬 시연 거래와 채팅을 초기화합니다.'],
}

const INTAKE_STATUSES = {
  requested: '발송 대기', shipped: '도착·검수 대기', verified: '검수 확정',
}
const OFFER_STATUSES = { issued: '도매상 서명 대기', accepted: '실행 승인 대기', executed: '지급 완료' }
const ORDER_STATUSES = {
  funded: '예치 완료', approved: '출고 승인', handedOver: '인수 대기', settled: '정산 완료', cancelled: '취소',
}
const FORMAT = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 6 })

function value(amount, suffix = '') {
  return Number.isFinite(Number(amount)) && amount !== null && amount !== undefined
    ? `${FORMAT.format(Number(amount))}${suffix}`
    : '—'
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

function expiryLabel(expiresAt) {
  if (!Number.isFinite(expiresAt)) return '—'
  return new Intl.DateTimeFormat('ko-KR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Seoul' }).format(expiresAt)
}

function Signature({ signature }) {
  if (!signature) return null
  return (
    <details className="signature-proof">
      <summary title={signature}>Solana 거래 · {shortId(signature)}</summary>
      <code>{signature}</code>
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
  return <span className={`status-pill dot-pill ${tone}`}>{children}</span>
}

function Panel({ title, subtitle, icon, status, children }) {
  return (
    <section className="panel">
      <header className="panel-heading">
        <div className="panel-heading-label">
          {icon && <Icon name={icon} />}
          <div><h2>{title}</h2>{subtitle && <small>{subtitle}</small>}</div>
        </div>
        {status}
      </header>
      <div className="panel-body">{children}</div>
    </section>
  )
}

function Empty({ icon, title, description }) {
  return <div className="empty"><Icon name={icon} /><strong>{title}</strong><span>{description}</span></div>
}

function DataList({ rows }) {
  return <dl className="data-list">{rows.map(([label, contents, highlight]) => (
    <div key={label} className={highlight ? 'key-value' : undefined}><dt>{label}</dt><dd>{contents}</dd></div>
  ))}</dl>
}

function InlineCard({ title, icon = 'approve', children }) {
  return <section className="inline-card"><header><Icon name={icon} />{title}</header><div>{children}</div></section>
}

function orderAction(type, order, label) {
  return { type, payload: { orderId: order.id }, label }
}

function QuoteFlow({ card, disabled, onAction, state }) {
  const [phase, setPhase] = useState('quote')
  const baseAction = card.action
  const quotes = Array.isArray(card.options) ? card.options : [baseAction.payload?.quote || {}]
  const [chosen, setChosen] = useState(null)
  const quote = chosen || quotes[0]
  const hasAlreadyOrdered = Boolean(quote?.id && state?.orders?.some(order => order.quoteId === quote.id || order.id === quote.id))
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
      <InlineCard title={card.title || '구매 견적'} icon="calendar">
        {card.detail && <p className="card-note">{card.detail}</p>}
        {quotes.map((option, index) => (
          <div key={option.id || index} className="option-row">
            <div><strong>{option.label || option.slotLabel || state?.slots?.find(slot => slot.id === option.slotId)?.label || '픽업 주문'}{option.quantity && ` · ${value(option.quantity, '박스')}`}</strong><small>{option.unitPrice && `박스당 ${value(option.unitPrice)} · 총 ${value(option.total || option.quantity * option.unitPrice)} 모의 USDC`}</small></div>
            <button className="button primary" type="button" onClick={() => select(option)} disabled={disabled}>견적 선택</button>
          </div>
        ))}
      </InlineCard>
    )
  }

  return (
    <InlineCard title={phase === 'order' ? '주문서' : '결제 요청서'}>
      <DataList rows={[
        ['상품', specName(state?.lot?.spec)],
        ['픽업 일정', state?.slots?.find(slot => slot.id === quote?.slotId)?.label || '선택한 일정'],
        ['수량', value(quote?.quantity, '박스')],
        ['판매 단가', value(quote?.unitPrice, ' 모의 USDC')],
        ['예치할 금액', value(quote?.total || quote?.quantity * quote?.unitPrice, ' 모의 USDC')],
      ]} />
      {phase === 'order' ? (
        <button type="button" className="button primary" onClick={() => setPhase('payment')} disabled={disabled}>주문서 확인</button>
      ) : (
        <>
          <p className="card-note">구매자 지갑에서 주문 에스크로로 예치합니다.</p>
          <button type="button" className="button primary" disabled={disabled} onClick={() => onAction({ ...baseAction, payload: { ...baseAction.payload, quote } })}>구매대금 예치</button>
        </>
      )}
    </InlineCard>
  )
}

function AgentCard({ card, disabled, onAction, state }) {
  if (!card) return null
  if (card.action?.type === 'fund_order') return <QuoteFlow card={card} disabled={disabled} onAction={onAction} state={state} />
  const action = card.action
  const targetOrder = state?.orders?.find(order => order.id === action?.payload?.orderId)
  const isCompleted = (action?.type === 'request_intake' && state?.intake) ||
    (action?.type === 'report_shipped' && state?.intake?.status !== 'requested') ||
    (action?.type === 'accept_loan_offer' && (state?.offer?.status !== 'issued' || state?.offer?.version !== action.payload.version)) ||
    (action?.type === 'confirm_receipt' && targetOrder?.status !== 'handedOver') ||
    (action?.type === 'cancel_order' && targetOrder?.status !== 'funded') ||
    (action?.type === 'repay_for_order' && (targetOrder?.status !== 'funded' || targetOrder.repaymentDue <= 0))
  const shipment = action?.type === 'report_shipped' ? '발송했어요' : null
  return (
    <InlineCard title={card.title || 'Olaf 안내'}>
      {card.detail && <p className="card-note">{card.detail}</p>}
      {action && !isCompleted && <button type="button" className="button primary" disabled={disabled} onClick={() => onAction(action)}>{shipment || action.label || ACTIONS[action.type]?.[0]}</button>}
      {isCompleted && <Status tone="good">처리됨</Status>}
    </InlineCard>
  )
}

function SellerLiveCards({ state, disabled, onAction }) {
  const offer = state?.offer
  const intake = state?.intake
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
          ]} />
          <button type="button" className="button primary" disabled={disabled || !state?.warehouse?.address} onClick={() => onAction({ type: 'report_shipped', payload: {} })}>발송했어요</button>
        </InlineCard>
      )}
      {offer?.status === 'issued' && (
        <InlineCard title="대출 조건서">
          <DataList rows={[
            ['보관증', shortId(state?.lot?.id)],
            ['평가 대상', `${value(offer.quantity ?? state?.lot?.initial, '박스')} · ${specLine(state?.lot?.spec)}`],
            ['단가 근거', `${offer.priceSource || 'Olaf 모의 단가표'} v${offer.priceVersion ?? 1}`],
            ['평가 단가', value(offer.unitPrice, ' USDC/박스')],
            ['담보인정비율', value(offer.ltvBps / 100, '%')],
            ['대출 한도', value(offer.limit, ' 모의 USDC')],
            ['약정 원금', value(offer.amount, ' 모의 USDC')],
            ['출고 기준', `${value(offer.releaseUnitPrice, ' USDC/박스')} × ${value(offer.releaseBps / 100, '%')}`],
            ['이자 · 수수료', '0'],
            ['서명 기한', expiryLabel(offer.expiresAt)],
          ]} />
          <button type="button" className="button primary" disabled={disabled || offer.expiresAt <= Date.now()} onClick={() => onAction({ type: 'accept_loan_offer', payload: { version: offer.version, termsHash: offer.termsHash } })}>대출 약정 서명</button>
        </InlineCard>
      )}
      {order.map(item => (
        <InlineCard key={item.id} title="출고 전 상환">
          <DataList rows={[['주문', shortId(item.id)], ['출고 물량', value(item.quantity, '박스')], ['내 지갑 → Olaf 금고', value(item.repaymentDue ?? item.repaymentRequired - item.repaid, ' 모의 USDC')]]} />
          <button type="button" className="button primary" disabled={disabled} onClick={() => onAction(orderAction('repay_for_order', item))}>내 지갑에서 상환</button>
        </InlineCard>
      ))}
    </>
  )
}

function BuyerLiveCards({ state, disabled, onAction }) {
  return (state?.orders || []).slice(-4).map(order => (
    <InlineCard key={order.id} title={order.status === 'settled' ? '정산 영수증' : '내 주문 상태'}>
      <DataList rows={[['주문', shortId(order.id)], ['수량', value(order.quantity, '박스')], ['결제 금액', value(order.total, ' 모의 USDC')]]} />
      <div style={{ marginTop: 8 }}><Status tone={order.status === 'settled' ? 'good' : 'info'}>{ORDER_STATUSES[order.status] || order.status}</Status></div>
      {order.status === 'handedOver' && <button type="button" className="button primary" disabled={disabled} onClick={() => onAction(orderAction('confirm_receipt', order))}>인수 확인</button>}
      {order.status === 'funded' && <button type="button" className="button quiet" disabled={disabled} onClick={() => onAction(orderAction('cancel_order', order))}>주문 취소</button>}
      {order.status === 'settled' && <p className="card-note">인수 확인 후 판매자에게 판매대금 전액이 지급됐습니다.</p>}
    </InlineCard>
  ))
}

function Chat({ role, state, messages, wallet, onConnect, wait, onSend, onAction, pending, mode }) {
  const [draft, setDraft] = useState('')
  const windowRef = useRef(null)
  const liveVersion = state?.revision

  useEffect(() => {
    if (messages.length && windowRef.current) windowRef.current.scrollTop = windowRef.current.scrollHeight
  }, [messages.length, pending, liveVersion])

  const copy = COPY[role]
  const disabled = !wallet || wait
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
          <div><h2>Olaf AI</h2><small>{copy.chat} · {mode === 'llm' ? 'AI 연결' : '규칙 기반 시연'}</small></div>
        </div>
        <Status tone={wallet ? 'good' : 'info'}>{wallet ? '테스트 연결됨' : '지갑 연결 대기'}</Status>
      </header>
      <div className="chat-main" ref={windowRef}>
        <div className="chat-history" aria-live="polite">
          {!messages.length && (
            <div className="chat-welcome">
              <Avatar />
              <h3>{copy.hello}</h3>
              <p>{copy.hint}</p>
              <div className="chat-suggestions">
                {copy.suggestions.map(([label, message]) => (
                  <button type="button" key={label} disabled={wait} onClick={() => wallet ? onSend(message) : (setDraft(message), onConnect())}>{label} <Icon name="arrow" /></button>
                ))}
              </div>
            </div>
          )}
          {messages.map((message, index) => (
            <article key={message.id || index} className={`message ${message.from === 'user' ? 'user' : 'assistant'}`}>
              {message.from !== 'user' && <Avatar small />}
              <div className="message-body">
                {message.from !== 'user' && <small className="message-label">Olaf</small>}
                {message.text && <p className="message-bubble">{message.text}</p>}
                <AgentCard card={message.card} disabled={disabled} onAction={onAction} state={state} />
              </div>
            </article>
          ))}
          {pending && <div className="message typing"><Avatar small /><div className="message-body"><p className="message-bubble">Olaf가 확인하고 있어요…</p></div></div>}
          {wallet && state && (
            <div className="chat-live" aria-label="현재 거래 카드" data-revision={liveVersion}>
              {role === 'seller' ? <SellerLiveCards state={state} disabled={disabled} onAction={onAction} /> : <BuyerLiveCards state={state} disabled={disabled} onAction={onAction} />}
            </div>
          )}
        </div>
      </div>
      <div className="composer-wrap">
        {wallet && messages.length > 0 && actions.length > 0 && <div className="chat-suggestions composer-suggestions">{actions.map(([label, message]) => <button key={label} type="button" disabled={disabled} onClick={() => onSend(message)}>{label} <Icon name="arrow" /></button>)}</div>}
        <form className="composer" onSubmit={send}>
          <input aria-label="Olaf에게 보낼 메시지" value={draft} placeholder={copy.placeholder} onChange={event => setDraft(event.target.value)} maxLength={500} autoComplete="off" />
          {wallet ? <button className="send-button" type="submit" aria-label="메시지 보내기" disabled={disabled || !draft.trim()}><Icon name="send" /></button> : <button type="button" className="button quiet" onClick={onConnect} disabled={wait}>연결하고 채팅</button>}
        </form>
        <span className="compose-note">{wallet ? '예치와 상환은 서명 화면에서 금액을 확인한 뒤 진행합니다.' : '역할의 데모 지갑을 연결하면 채팅을 시작할 수 있어요.'}</span>
      </div>
    </section>
  )
}

function SellerSidebar({ state, onAction, disabled }) {
  const lot = state?.lot
  const intake = state?.intake
  const loan = state?.loan
  return (
    <aside className="sidebar">
      <Panel title="내 지갑" icon="wallet" status={<Status>모의 USDC</Status>}>
        <DataList rows={[['사용 가능 잔액', <>{value(state?.balances?.seller)} <span>USDC</span></>, true]]} />
      </Panel>
      <Panel title="보관 재고" icon="stock" status={lot ? <Status tone={lot.status === 'used' ? 'info' : 'good'}>{lot.status === 'used' ? '사용 완료' : '보관 중'}</Status> : null}>
        {lot ? (
          <>
            <div className="data-title"><strong>{specName(lot.spec)}</strong><small>{specLine(lot.spec)}</small></div>
            <DataList rows={[
              ['실물 잔량', <>{value(lot.remaining)} <span>박스</span></>, true],
              ['담보 수량', value(lot.collateral, '박스')],
              ['보관증', shortId(lot.nftId)],
              ['로트', shortId(lot.id)],
            ]} />
            {state?.mandate && <><div className="divider" /><DataList rows={[['위탁 가격 하한', value(state.mandate.floor, ' USDC')], ['위탁 한도', value(state.mandate.max, '박스')]]} /></>}
          </>
        ) : intake ? (
          <DataList rows={[['입고번호', shortId(intake.id)], ['예정 수량', value(intake.quantity, '박스')], ['진행 상태', INTAKE_STATUSES[intake.status] || intake.status]]} />
        ) : <Empty icon="stock" title="등록된 재고가 없어요" description="Olaf 채팅에서 입고를 의뢰하세요." />}
      </Panel>
      <Panel title="담보대출" icon="approve" status={loan ? <Status tone={loan.balance === 0 ? 'good' : 'info'}>{loan.balance === 0 ? '완납' : '상환 중'}</Status> : state?.offer ? <Status tone="wait">{OFFER_STATUSES[state.offer.status]}</Status> : null}>
        {loan ? (
          <>
            <DataList rows={[['남은 원금', <>{value(loan.balance)} <span>USDC</span></>, true], ['최초 원금', value(loan.principal, ' USDC')]]} />
            {loan.balance > 0 && <button type="button" className="button quiet sidebar-action" disabled={disabled} onClick={() => onAction({ type: 'repay_all', payload: {} })}>잔액 전액 상환</button>}
          </>
        ) : state?.offer ? (
          <DataList rows={[['제안 원금', <>{value(state.offer.amount)} <span>USDC</span></>, true], ['조건 버전', shortId(state.offer.version)]]} />
        ) : <Empty icon="approve" title="활성 대출이 없어요" description="검수가 확정되면 대출 조건을 확인할 수 있어요." />}
      </Panel>
      {state?.chainEnabled && (
        <Panel title="Solana 거래 이력" icon="approve">
          <ChainSummary proof={state.chainProof} />
          <TransactionHistory activity={state.activity} limit={6} signaturesOnly />
        </Panel>
      )}
    </aside>
  )
}

function AdminActionCard({ title, note, status, tone, children }) {
  return <div className="action-card"><div className="action-card-head"><strong>{title}</strong>{status && <Status tone={tone}>{status}</Status>}</div>{note && <p>{note}</p>}{children}</div>
}

function IntakeApproval({ intake, disabled, onAction }) {
  const [quantity, setQuantity] = useState('')
  const [size, setSize] = useState('')
  const [evidence, setEvidence] = useState('데모 검수표 #001')
  const evaluated = quantity === '' ? intake.quantity : Number(quantity)
  const actualSize = size || intake.spec?.size || '400–600g'
  const spec = {
    name: specName(intake.spec),
    origin: intake.spec?.origin || '노르웨이',
    boxKg: intake.spec?.boxKg || 20,
    size: actualSize,
  }
  const valid = Number.isSafeInteger(evaluated) && evaluated > 0 && evaluated <= intake.quantity && evidence.trim()
  return (
    <AdminActionCard title={`${specName(intake.spec)} · ${shortId(intake.id)}`} note={`${specLine(intake.spec)} · 신고 ${value(intake.quantity, '박스')}`} status="검수 대기" tone="wait">
      <div className="inspection-fields">
        <label className="field-line">적격 수량 <input aria-label="적격 수량" type="number" min="1" max={intake.quantity} value={quantity === '' ? intake.quantity : quantity} onChange={event => setQuantity(event.target.value)} /> 박스</label>
        <label className="field-line">규격 <select aria-label="검수 규격" value={actualSize.replace('~','–').replace('-','–')} onChange={event => setSize(event.target.value)}><option value="400–600g">400~600g</option><option value="300–500g">300~500g</option></select></label>
        <label className="field-line evidence-field">검수 근거 <input aria-label="검수 근거" value={evidence} onChange={event => setEvidence(event.target.value)} maxLength={100} /></label>
      </div>
      <button type="button" className="button primary" disabled={disabled || !valid} onClick={() => onAction({ type: 'verify_intake_and_mint', payload: { quantity: evaluated, spec, evidence: evidence.trim() } })}>검수 승인 및 보관증 발행</button>
    </AdminActionCard>
  )
}

function TransactionHistory({ activity, limit = 12, signaturesOnly = false }) {
  const entries = (activity || []).filter(item => !signaturesOnly || item.signature).slice().reverse().slice(0, limit)
  if (!entries.length) return <Empty icon="approve" title="표시할 확정 거래가 없어요" description="거래가 확정되면 최신순으로 나타납니다." />
  return (
    <ol className="timeline">
      {entries.map(item => (
        <li key={item.id}>
          <strong>{item.title || ACTIONS[item.type]?.[0] || item.type}</strong>
          {item.signature ? <Signature signature={item.signature} /> : <small>{shortId(item.id)}</small>}
        </li>
      ))}
    </ol>
  )
}

function MarketPricePanel({ wallet }) {
  const [price, setPrice] = useState(null)
  const [pending, setPending] = useState(false)
  const labels = { available: '기준일 확인', stale: '이전 시세', unavailable: '조회 실패', unconfigured: '데이터 연결 대기' }

  async function reload() {
    if (!wallet || pending) return
    setPending(true)
    try {
      const result = await demoRequest('admin', 'market_price')
      setPrice(result.marketPrice || { status: 'unavailable', message: '시세 조회 결과가 없어요.' })
    } catch (failure) {
      setPrice({ status: 'unavailable', message: failure.message })
    } finally {
      setPending(false)
    }
  }

  const hasAmount = price?.amountKrw !== null && price?.amountKrw !== undefined && Number.isFinite(Number(price.amountKrw))
  return (
    <Panel title="냉동 고등어 참고 시세" subtitle="원화 시세 · 대출 약정에는 모의 USDC 단가표 적용" icon="stock" status={price && <Status tone={price.status === 'available' ? 'good' : 'wait'}>{labels[price.status] || '출처 확인'}</Status>}>
      {hasAmount && <DataList rows={[
        ['참고 가격', <>{value(price.amountKrw)} <span>원</span></>, true],
        ['규격 · 단위', price.unit || '—'],
        ['원산지', price.origin || '—'],
        ['기준일', price.asOf || '—'],
        ['출처', typeof price.source === 'string' ? price.source : price.source?.name || '—'],
      ]} />}
      <div className="market-price-action">
        <p aria-live="polite">{price?.message || (hasAmount ? '표시된 기준일의 참고 가격입니다.' : '출처와 기준일이 확인된 가격을 조회합니다.')}</p>
        <button type="button" className="button quiet" disabled={!wallet || pending} onClick={reload}><Icon name="refresh" />{pending ? '조회 중…' : '시세 조회'}</button>
      </div>
    </Panel>
  )
}

function AdminDashboard({ state, disabled, onAction, wallet }) {
  const intake = state?.intake
  const lot = state?.lot
  const offer = state?.offer
  const orders = state?.orders || []
  const pending = orders.filter(order => order.status === 'funded' || order.status === 'approved' || order.status === 'handedOver')
  return (
    <>
      <div className="stats-grid">
        {[
          ['Olaf 테스트 금고', state?.balances?.treasury, 'USDC', 'wallet'],
          ['실물 보관 수량', lot?.remaining || 0, '박스', 'stock'],
          ['대출 잔액', state?.loan?.balance || 0, 'USDC', 'approve'],
          ['진행 중인 주문', pending.length, '건', 'calendar'],
        ].map(([key, amount, unit, icon]) => <div className="stat-cell" key={key}><span><Icon name={icon} />{key}</span><strong>{value(amount)}<small>{unit}</small></strong></div>)}
      </div>
      <div className="admin-grid">
        <div className="admin-column">
          <Panel title="입고 검수" subtitle="관리자가 확인한 물량으로 보관증을 발행합니다." icon="stock" status={<Status tone={intake?.status === 'shipped' ? 'wait' : 'info'}>{intake?.status === 'shipped' ? '확인 필요' : '입고'}</Status>}>
            {intake?.status === 'shipped' ? <IntakeApproval key={intake.id} intake={intake} disabled={disabled} onAction={onAction} /> :
              intake ? <AdminActionCard title={`${specName(intake.spec)} · ${shortId(intake.id)}`} note={`${specLine(intake.spec)} · ${value(lot?.initial ?? intake.quantity, '박스')}`} status={INTAKE_STATUSES[intake.status] || intake.status} tone={lot ? 'good' : 'wait'} /> :
                <Empty icon="stock" title="등록된 입고 의뢰가 없어요" description="도매상 화면에서 입고를 의뢰하면 이곳에 표시됩니다." />}
          </Panel>
          <Panel title="대출 심사와 실행" subtitle="검수 수량, 등급 단가, 담보인정비율 50%" icon="approve">
            {!lot ? <Empty icon="approve" title="검수 확정 후 조건서를 발행합니다" description="등록된 보관증의 적격 수량이 필요합니다." /> :
              <AdminActionCard title={`${specName(lot.spec)} 대출`} note={`적격 ${value(lot.initial, '박스')} · ${specLine(lot.spec)}`} status={offer ? OFFER_STATUSES[offer.status] || offer.status : '견적 준비'} tone={offer?.status === 'executed' ? 'good' : 'wait'}>
                {(!offer || offer.status === 'expired' || offer.expiresAt <= Date.now() && offer.status !== 'executed') && <button type="button" className="button primary" disabled={disabled} onClick={() => onAction({ type: 'issue_loan_offer', payload: {} })}>대출 조건서 발행</button>}
                {offer?.status === 'issued' && <p>평가단가 {value(offer.unitPrice)} · 제안 원금 {value(offer.amount, ' 모의 USDC')} · 도매상 서명 대기</p>}
                {offer?.status === 'accepted' && offer.expiresAt > Date.now() && <button type="button" className="button primary" disabled={disabled} onClick={() => onAction({ type: 'disburse_loan', payload: { version: offer.version } })}>담보대출 실행</button>}
                {offer?.status === 'executed' && <p>대출 원금 {value(state.loan?.principal, ' 모의 USDC')}</p>}
              </AdminActionCard>}
          </Panel>
          <Panel title="출고와 인도" subtitle="구매자 예치와 도매상 선상환을 별도로 확인합니다." icon="calendar">
            {!orders.length && <Empty icon="calendar" title="출고할 주문이 없어요" description="구매자가 에스크로에 예치하면 주문이 표시됩니다." />}
            {orders.slice().reverse().map(order => {
              const due = order.repaymentDue ?? Math.max(0, (order.repaymentRequired || 0) - (order.repaid || 0))
              return (
                <AdminActionCard key={order.id} title={`${shortId(order.id)} · ${value(order.quantity, '박스')}`}
                  note={`구매대금 ${value(order.total)} · 도매상 상환 ${value(order.repaid || 0)} / ${value(order.repaymentRequired || 0)} USDC`}
                  status={order.status === 'funded' && due > 0 ? '상환 대기' : ORDER_STATUSES[order.status] || order.status}
                  tone={order.status === 'settled' ? 'good' : order.status === 'funded' && due > 0 ? 'wait' : 'info'}>
                  {order.status === 'funded' && (
                    <button type="button" className={`button ${due ? 'quiet' : 'primary'}`} disabled={disabled} onClick={() => onAction(orderAction('approve_release', order, due ? '출고 조건 확인' : '출고 승인'))}>
                      {due ? '출고 조건 확인' : '출고 승인'}
                    </button>
                  )}
                  {order.status === 'approved' && <button type="button" className="button primary" disabled={disabled} onClick={() => onAction(orderAction('record_handover', order))}>실물 인도 기록</button>}
                  {order.status === 'handedOver' && <p>구매자가 인수하면 에스크로 전액이 도매상에게 지급됩니다.</p>}
                </AdminActionCard>
              )
            })}
          </Panel>
        </div>
        <div className="admin-column">
          <MarketPricePanel wallet={wallet} />
          <Panel title="거래 이력" icon="approve" status={<Status>{state?.chainEnabled ? 'Solana 서명' : '모의 장부'}</Status>}>
            {state?.chainEnabled && <ChainSummary proof={state.chainProof} />}
            <TransactionHistory activity={state?.activity} />
          </Panel>
          {state && !state.chainEnabled && <Panel title="시연 세션" icon="refresh"><button className="button danger" type="button" onClick={() => onAction({ type: 'reset_demo', payload: {} })} disabled={disabled}>데모 초기화</button></Panel>}
        </div>
      </div>
    </>
  )
}

function ReviewDialog({ action, state, inProgress, wallet, onCancel, onConfirm }) {
  const ref = useRef(null)
  const copy = ACTIONS[action.type] || [action.label, '현재 거래 조건과 연결된 지갑을 확인합니다.']
  const order = state?.orders?.find(item => item.id === action.payload?.orderId)
  const quote = action.payload?.quote
  const due = order?.repaymentDue ?? Math.max(0, (order?.repaymentRequired || 0) - (order?.repaid || 0))
  const amounts = {
    disburse_loan: state?.offer?.amount,
    accept_loan_offer: state?.offer?.amount,
    fund_order: quote?.total ?? Number(quote?.quantity) * Number(quote?.unitPrice),
    repay_for_order: due,
    confirm_receipt: order?.total,
    cancel_order: order?.total,
    repay_all: state?.loan?.balance,
  }
  const amount = amounts[action.type]
  const flow = {
    disburse_loan: 'Olaf 금고 → 도매상',
    fund_order: '구매자 → 주문 에스크로',
    repay_for_order: '도매상 → Olaf 금고',
    repay_all: '도매상 → Olaf 금고',
    confirm_receipt: '주문 에스크로 → 도매상',
    cancel_order: '주문 에스크로 → 구매자',
  }[action.type]

  useEffect(() => {
    const dialog = ref.current
    if (dialog && !dialog.open) dialog.showModal()
    return () => { if (dialog?.open) dialog.close() }
  }, [])

  return (
    <dialog ref={ref} className="review-dialog" onCancel={event => { event.preventDefault(); if (!inProgress) onCancel() }}>
      <header className="review-heading"><div><div className="eyebrow"><Icon name="wallet" />데모 지갑 · 거래 내용</div><h2>{copy[0]}</h2></div><button type="button" className="review-close" onClick={onCancel} disabled={inProgress} aria-label="거래 닫기">×</button></header>
      <p>{copy[1]}</p>
      <DataList rows={[
        ['서명 지갑', shortId(wallet.address)],
        ...(flow ? [['이체 경로', flow]] : []),
        ...(order ? [['주문', shortId(order.id)], ['주문 수량', value(order.quantity, '박스')]] : []),
        ...(Number.isFinite(amount) ? [['금액', value(amount, ' 모의 USDC'), true]] : []),
        ...(action.type === 'verify_intake_and_mint' ? [['적격 수량', value(action.payload?.quantity, '박스')]] : []),
        ...(action.type === 'set_mandate' ? [['최저 판매가', value(action.payload?.floor, ' USDC')], ['위탁 한도', value(action.payload?.max, '박스')]] : []),
      ]} />
      <footer><button type="button" className="button" onClick={onCancel} disabled={inProgress}>취소</button><button type="button" className="button primary" onClick={onConfirm} disabled={inProgress}>{inProgress ? '거래 처리 중…' : '데모 지갑으로 서명'}</button></footer>
    </dialog>
  )
}

export function Workspace({ role, initialChainEnabled = false }) {
  const [wallet, setWallet] = useState(null)
  const [state, setState] = useState(null)
  const [messages, setMessages] = useState([])
  const [wait, setWait] = useState(false)
  const [chatPending, setChatPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [review, setReview] = useState(null)
  const [mode, setMode] = useState('rules')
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

  useEffect(() => {
    setWallet(demoWallet(role))
  }, [role])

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
        if (active && !inFlight.current && sequence >= latestResponse.current) setError(failure.message)
      }
    }
    refresh()
    const timer = setInterval(refresh, 2100)
    return () => { active = false; clearInterval(timer) }
  }, [wallet, role, applyResult])

  async function connect() {
    if (inFlight.current) return
    inFlight.current = true
    setWait(true)
    setError('')
    try {
      setWallet(await connectDemoWallet(role))
      const sequence = ++requestSequence.current
      applyResult(await demoRequest(role, 'state'), sequence)
    } catch (failure) {
      setError(failure.message)
    } finally {
      inFlight.current = false
      setWait(false)
    }
  }

  async function sendChat(text) {
    if (!wallet || inFlight.current) return
    inFlight.current = true
    setWait(true)
    setError('')
    setNotice('')
    setChatPending(true)
    try {
      const sequence = ++requestSequence.current
      applyResult(await demoRequest(role, 'chat', { text }), sequence)
    } catch (failure) {
      setError(failure.message)
    } finally {
      inFlight.current = false
      setWait(false)
      setChatPending(false)
    }
  }

  async function runAction() {
    if (!wallet || !review || inFlight.current) return
    inFlight.current = true
    setWait(true)
    setError('')
    setNotice('')
    try {
      const sequence = ++requestSequence.current
      const result = await demoRequest(role, review.type, review.payload || {})
      applyResult(result, sequence)
      setNotice(review.type === 'reset_demo' ? '초기화했습니다.' : `${ACTIONS[review.type]?.[0] || '요청'} · 처리 완료`)
    } catch (failure) {
      setError(failure.message)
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
    if (action.type === 'accept_loan_offer') {
      if (!state?.offer || action.payload?.version !== state.offer.version || state.offer.expiresAt <= Date.now()) {
        setError('대출 조건이 바뀌었거나 만료됐어요. 현재 대출 조건서를 확인해 주세요.')
        return
      }
      setReview({ ...action, payload: { ...action.payload, termsHash: state.offer.termsHash } })
    } else {
      setReview(action)
    }
  }

  const copy = COPY[role]
  const chainEnabled = state?.chainEnabled ?? initialChainEnabled
  const disabled = !wallet || wait

  return (
    <>
      <Topbar role={role} wallet={wallet?.address} onConnect={connect} connecting={wait && !wallet} chainEnabled={chainEnabled} />
      <main className={`workspace page-wrap ${role === 'buyer' ? 'buyer-wrap' : ''}`}>
        <header className="workspace-heading">
          <div><span className="eyebrow"><Icon name={role === 'admin' ? 'approve' : role === 'buyer' ? 'chat' : 'stock'} />{role === 'admin' ? '관리자' : role === 'buyer' ? '식자재 유통 구매 담당자' : '도매상'}</span><h1>{copy.title}</h1><p>{copy.subtitle}</p></div>
          {wallet && <div className="workspace-meta"><span>연결된 데모 지갑</span><strong title={wallet.address}>{shortId(wallet.address)}</strong></div>}
        </header>
        {error && <div className="notice error" role="alert"><Icon name="info" />{error}<button type="button" className="review-close" aria-label="안내 닫기" onClick={() => setError('')}>×</button></div>}
        {!error && notice && <div className="notice" role="status"><Icon name="check" />{notice}<button type="button" className="review-close" aria-label="안내 닫기" onClick={() => setNotice('')}>×</button></div>}
        {role === 'admin' ? <AdminDashboard state={state} disabled={disabled} onAction={onAction} wallet={wallet} /> : (
          <div className={role === 'seller' ? 'seller-grid' : undefined}>
            <Chat role={role} state={state} messages={messages} wallet={wallet} onConnect={connect} wait={wait} onSend={sendChat} onAction={onAction} pending={chatPending} mode={mode} />
            {role === 'seller' && <SellerSidebar state={state} onAction={onAction} disabled={disabled} />}
          </div>
        )}
        <footer className="workspace-footer"><span>{chainEnabled ? 'Solana 로컬 검증망' : '로컬 모의 장부'} · 모의 USDC</span></footer>
      </main>
      {review && wallet && <ReviewDialog action={review} state={state} wallet={wallet} inProgress={wait} onCancel={() => setReview(null)} onConfirm={runAction} />}
    </>
  )
}
