import { createHash } from "node:crypto";

const BPS = 10_000;
const DAY_MS = 86_400_000;
const ROLES = ["seller", "admin", "buyer"];
export const UNIT = 100;
export const DEMO_INTAKE_ID = "OL-001";
export const FIXTURE_SPEC = Object.freeze({
  name: "냉동 통고등어",
  origin: "노르웨이",
  size: "400–600g",
  boxKg: 20,
});

export const WAREHOUSE = Object.freeze({
  id: "cold-storage-demo",
  name: "데모 제1냉동창고",
  address: "테스트 물류단지 A동 2번 입고장",
  hours: "화요일 09:00–11:00",
});

const PRICE_TABLE = Object.freeze({
  "400-600": 100,
  "300-500": 80,
});

const DEFAULT_WALLETS = Object.freeze({
  seller: "demo-seller-olaf",
  admin: "demo-admin-olaf",
  buyer: "demo-buyer-olaf",
});

export function saleUnitPrice(mandate, quantity) {
  return quantity >= (mandate.bulkMinQty ?? 80)
    ? mandate.bulkUnit ?? Math.max(1.10, mandate.floor)
    : mandate.regularUnit ?? Math.max(1.20, mandate.floor);
}

const ACTIONS = Object.freeze({
  request_intake: ["seller", "입고 의뢰 접수"],
  report_shipped: ["seller", "판매자 발송 신고"],
  verify_intake_and_mint: ["admin", "입고 검수 확정 · 보관증 발행"],
  issue_loan_offer: ["admin", "대출 조건서 발행"],
  accept_loan_offer: ["seller", "도매상 대출 조건 확인"],
  accept_and_disburse_loan: ["seller", "대출 약정 확정 · 대출금 지급"],
  disburse_loan: ["admin", "대출 실행 · 보관증 담보 등록"],
  set_mandate: ["seller", "판매 위탁 조건 등록"],
  fund_order: ["buyer", "구매대금 전액 예치 · 재고 예약"],
  repay_for_order: ["seller", "도매상 출고 전 직접 상환"],
  approve_release: ["admin", "주문 수량 출고 승인"],
  record_handover: ["admin", "실물 인도 확인 · 보관증 잔량 갱신"],
  confirm_receipt: ["buyer", "구매자 인수 확인 · 판매대금 전액 지급"],
  cancel_order: ["buyer", "주문 취소 · 구매대금 전액 환불"],
  repay_all: ["seller", "도매상 직접 완납"],
});

export class LedgerError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.name = "LedgerError";
    this.code = code;
    this.status = status;
  }
}

function requireThat(condition, code, message, status) {
  if (!condition) {
    throw new LedgerError(code, message, status);
  }
}

function integer(value, label, min = 0, max = Number.MAX_SAFE_INTEGER) {
  requireThat(Number.isSafeInteger(value) && value >= min && value <= max,
    "INVALID_INPUT", `${label} 값이 유효하지 않습니다.`, 400);
  return value;
}

function idText(value, label) {
  requireThat(typeof value === "string" && /^[\w-]{1,80}$/.test(value),
    "INVALID_INPUT", `${label} 형식이 유효하지 않습니다.`, 400);
  return value;
}

function fingerprint(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function scaleByBps(amount, ratio, roundUp = false) {
  const scaled = BigInt(amount) * BigInt(ratio);
  const denominator = BigInt(BPS);
  return integer(Number((scaled + (roundUp ? denominator - 1n : 0n)) / denominator), "금액");
}

function notFound(message) {
  throw new LedgerError("NOT_FOUND", message, 404);
}

function visualSize(value) {
  return value.replace(/\s/g, "").replace(/[–—~〜]/g, "-").replace(/g$/i, "");
}

function approvedUnitPrice(spec) {
  const matchesProduct = ["냉동 통고등어", "냉동 고등어", "고등어"].includes(spec.name);
  const size = visualSize(spec.size);
  requireThat(matchesProduct && spec.origin === "노르웨이" && spec.boxKg === 20 &&
    Object.hasOwn(PRICE_TABLE, size), "NO_PRICE", "이 검수 규격과 일치하는 단가표가 없습니다.");
  return PRICE_TABLE[size];
}

function boundedText(value, label, limit = 100) {
  requireThat(typeof value === "string" && value.trim().length > 0 && value.length <= limit,
    "INVALID_INPUT", `${label} 값이 유효하지 않습니다.`, 400);
  return value.trim();
}

function cents(value, label, min = 0) {
  requireThat(typeof value === "number" && Number.isFinite(value),
    "INVALID_AMOUNT", `${label} 금액 형식이 유효하지 않습니다.`, 400);
  const amount = Math.round(value * UNIT);
  requireThat(Math.abs(value * UNIT - amount) < 1e-6,
    "INVALID_AMOUNT", `${label}는 소수점 둘째 자리까지 입력할 수 있습니다.`, 400);
  return integer(amount, label, min, 100_000_000);
}

function normalizeSpec(input) {
  if (typeof input === "string") {
    const text = boundedText(input, "규격", 300);
    const match = text.match(/(\d{2,4})\s*[-–—~〜]\s*(\d{2,4})\s*g/i);
    const weight = text.match(/(\d{1,3})\s*kg/i);
    return {
      name: /필렛|필레/.test(text) ? "냉동 고등어 필렛" : text.includes("고등어") ? "냉동 통고등어" : text,
      origin: text.includes("노르웨이") ? "노르웨이" : text.includes("국산") ? "국산" : "미확인",
      size: match ? `${match[1]}–${match[2]}g` : "미확인",
      boxKg: weight ? integer(Number(weight[1]), "박스 순중량", 1, 100) : 0,
    };
  }
  requireThat(input && typeof input === "object" && !Array.isArray(input),
    "INVALID_INPUT", "품목, 원산지와 규격을 확인해 주세요.", 400);
  const size = boundedText(input.size, "마리당 규격", 40);
  const sizeMatch = visualSize(size).match(/^(\d{2,4})-(\d{2,4})$/);
  requireThat(sizeMatch && Number(sizeMatch[1]) <= Number(sizeMatch[2]),
    "INVALID_INPUT", "마리당 중량 범위를 확인해 주세요.", 400);
  return {
    name: boundedText(input.name, "품목", 100),
    origin: boundedText(input.origin, "원산지", 40).replace(/산$/, "") === "노르웨이" ? "노르웨이" : input.origin.trim(),
    size: `${sizeMatch[1]}–${sizeMatch[2]}g`,
    boxKg: integer(input.boxKg, "박스 순중량", 1, 100),
  };
}

function recordSpec(input) {
  // Keep the short form useful for the demo while leaving unsupported
  // descriptions without a rule instead of inventing a valuation.
  if (typeof input === "string" && /^\s*(?:냉동\s*)?(?:통\s*)?고등어\s*$/.test(input)) {
    return { ...FIXTURE_SPEC };
  }
  return normalizeSpec(input);
}

function intakeServices(input, quantity) {
  requireThat(input && typeof input === "object" && !Array.isArray(input) && typeof input.loan === "boolean",
    "INVALID_SERVICES", "대출 희망 여부를 확인해 주세요.", 400);
  const services = { loan: input.loan };
  if (input.consignment != null) {
    services.consignment = {
      floor: cents(input.consignment.floor, "위탁 최저가", 1) / UNIT,
      max: integer(input.consignment.max, "위탁 수량", 1, quantity),
    };
  }
  return services;
}

export function intakeConsignment(state) {
  const requested = state.intake?.services?.consignment;
  if (!requested || !state.lot?.initial) return null;
  return { floor: requested.floor, max: Math.min(requested.max, state.lot.initial) };
}

function activeLoan(state) {
  return state.loan && state.loan.balance > 0 ? state.loan : null;
}

function committedQuantity(state) {
  return state.orders.reduce((sum, order) => sum + (order.status === "cancelled" ? 0 : order.quantity), 0);
}

function calculateRepayment(state, order) {
  const loan = activeLoan(state);
  if (!loan || order.status !== "funded") {
    return { credit: 0, cash: 0 };
  }

  const outstanding = cents(loan.balance, "대출 잔액");
  const unpaidForOrder = Math.max(0, cents(order.repaymentRequired, "출고 필요액") - cents(order.repaid, "기존 상환액"));
  const eligibleAfterRelease = Math.max(0, state.lot.collateral - order.quantity);
  const remainingLimit = scaleByBps(eligibleAfterRelease * cents(loan.unitPrice, "평가 단가"), loan.ltvBps);
  const minByCollateral = Math.max(0, outstanding - remainingLimit);
  const credit = Math.min(cents(loan.credit, "미배정 선상환액"), unpaidForOrder);
  const cash = Math.min(outstanding, Math.max(unpaidForOrder - credit, minByCollateral));
  return { credit, cash };
}

function syncDerived(state) {
  let reserved = 0;
  let releasePending = 0;
  const usedBySlot = new Map();
  for (const order of state.orders) {
    if (order.status === "funded") reserved += order.quantity;
    if (order.status === "approved") releasePending += order.quantity;
    if (order.status !== "cancelled") {
      usedBySlot.set(order.slotId, (usedBySlot.get(order.slotId) ?? 0) + order.quantity);
    }
  }
  if (state.lot) {
    state.lot.available = state.lot.remaining - reserved - releasePending;
    state.lot.collateral = activeLoan(state) ? state.lot.remaining - releasePending : 0;
    state.lot.reserved = reserved;
    state.lot.releasePending = releasePending;
  }
  if (state.mandate) {
    state.mandate.available = Math.max(0, state.mandate.max - committedQuantity(state));
  }
  for (const slot of state.slots) {
    slot.available = slot.capacity - (usedBySlot.get(slot.id) ?? 0);
  }
  for (const order of state.orders) {
    order.repaymentDue = calculateRepayment(state, order).cash / UNIT;
  }
}

function transfer(state, source, target, amount) {
  const from = cents(state.balances[source], "지갑 잔액");
  const to = cents(state.balances[target], "지갑 잔액");
  requireThat(from >= amount, "INSUFFICIENT_BALANCE", "이체할 지갑의 모의 USDC 잔액이 부족합니다.");
  state.balances[source] = (from - amount) / UNIT;
  state.balances[target] = (to + amount) / UNIT;
}

function deposit(state, order, amount) {
  const buyerBalance = cents(state.balances.buyer, "구매자 잔액");
  requireThat(buyerBalance >= amount, "INSUFFICIENT_BALANCE", "구매자 지갑의 모의 USDC 잔액이 부족합니다.");
  state.balances.buyer = (buyerBalance - amount) / UNIT;
  order.escrow = amount / UNIT;
}

function distributeEscrow(state, order, receiver) {
  const amount = cents(order.escrow, "예치금");
  requireThat(amount > 0 && amount === cents(order.total, "주문 총액"),
    "ESCROW_MISMATCH", "주문서와 예치금이 일치하지 않습니다.");
  state.balances[receiver] = (cents(state.balances[receiver], "수취 잔액") + amount) / UNIT;
  order.escrow = 0;
}

function getOrder(state, id) {
  const orderId = idText(id, "주문 번호");
  return state.orders.find((order) => order.id === orderId) ?? notFound("해당 주문을 찾을 수 없습니다.");
}

function requireStatus(order, expected, message) {
  requireThat(order.status === expected, "INVALID_STATE", message);
}

export function createInitialState(options = {}) {
  const now = options.now ?? Date.now();
  const wallets = { ...DEFAULT_WALLETS, ...options.wallets };
  requireThat(ROLES.every((role) => typeof wallets[role] === "string" && wallets[role].length > 0) &&
    new Set(ROLES.map((role) => wallets[role])).size === ROLES.length,
  "INVALID_WALLETS", "세 역할에 서로 다른 지갑을 지정해야 합니다.", 400);
  return {
    revision: 0,
    balances: { seller: 0, buyer: 200, treasury: 1_000 },
    wallets: Object.fromEntries(ROLES.map((role) => [role, wallets[role]])),
    intake: null,
    lot: null,
    offer: null,
    loan: null,
    mandate: null,
    warehouse: { ...WAREHOUSE },
    priceRule: {
      version: 1,
      source: options.devnetUsdc ? "Olaf Devnet 시연 단가표" : "Olaf 모의 단가표",
      effectiveAt: now, expiresAt: now + 7 * DAY_MS,
      ...(options.devnetUsdc && { valuationDivisor: 10, standardSale: 0.12, bulkSale: 0.11 }),
    },
    slots: [
      { id: "friday", label: "금요일 오전", available: 20, capacity: 20 },
      { id: "monday", label: "월요일 오전", available: 80, capacity: 80 },
    ],
    orders: [],
    activity: [],
  };
}

const handlers = {
  request_intake(state, payload) {
    requireThat(!state.intake, "INTAKE_EXISTS", "이미 접수한 입고 건이 있습니다.");
    const quantity = integer(payload.quantity, "의뢰 수량", 1, 10_000);
    state.intake = {
      id: payload.intakeId === undefined ? DEMO_INTAKE_ID : idText(payload.intakeId, "입고 번호"),
      status: "requested",
      quantity,
      spec: recordSpec(payload.spec ?? FIXTURE_SPEC),
      warehouseId: state.warehouse.id,
      ...(payload.services !== undefined && { services: intakeServices(payload.services, quantity) }),
    };
  },

  report_shipped(state, payload) {
    requireThat(state.intake?.status === "requested", "INVALID_STATE", "발송 신고를 할 수 있는 입고 의뢰가 없습니다.");
    state.intake.status = "shipped";
    if (payload.tracking) {
      state.intake.tracking = boundedText(payload.tracking, "운송 참조", 80);
    }
  },

  verify_intake_and_mint(state, payload) {
    requireThat(state.intake?.status === "shipped" && !state.lot,
      "INVALID_STATE", "발송 신고가 있는 입고만 검수·발행할 수 있습니다.");
    const quantity = integer(payload.quantity ?? state.intake.quantity, "검수 적격 수량", 1, 10_000);
    const spec = recordSpec(payload.spec ?? state.intake.spec);
    const evidence = typeof payload.evidence === "string" && payload.evidence.trim()
      ? boundedText(payload.evidence, "검수 근거", 1000)
      : "Olaf 운영자 데모 검수 기록";
    state.intake.status = "verified";
    state.intake.verifiedQuantity = quantity;
    if (quantity <= 50) {
      for (const slot of state.slots) slot.capacity = quantity;
    }
    state.lot = {
      id: state.intake.id,
      initial: quantity, remaining: quantity, collateral: 0, status: "active",
      nftId: `demo-receipt-${state.intake.id}`,
      spec,
      evidenceHash: fingerprint([state.intake.id, quantity, spec, evidence]),
      remaining_boxes: quantity,
      receipt_status: "Active",
    };
  },

  issue_loan_offer(state, payload, now) {
    requireThat(state.lot?.status === "active" && !state.loan && state.lot.available === state.lot.remaining,
      "INVALID_STATE", "예약·인도 대기 없는 유효한 보관증이 필요합니다.");
    requireThat(state.priceRule.expiresAt > now, "PRICE_EXPIRED", "단가표가 만료되었습니다.");
    const unitPrice = approvedUnitPrice(state.lot.spec) / (state.priceRule.valuationDivisor ?? 1);
    const ltvBps = 5_000;
    const limit = scaleByBps(state.lot.remaining * unitPrice, ltvBps);
    const amount = payload.amount === undefined ? limit : cents(payload.amount, "신청 원금", 1);
    requireThat(amount <= limit, "LOAN_LIMIT", "검수 수량 기준의 대출 한도를 초과했습니다.");
    state.offer = {
      amount: amount / UNIT, limit: limit / UNIT, status: "issued",
      version: (state.offer?.version ?? 0) + 1,
      priceVersion: state.priceRule.version,
      priceSource: state.priceRule.source,
      expiresAt: Math.min(now + DAY_MS, state.priceRule.expiresAt),
      unitPrice: unitPrice / UNIT, releaseUnitPrice: unitPrice / UNIT,
      ltvBps, releaseBps: 5_000, quantity: state.lot.remaining, lotId: state.lot.id,
      interest: 0, fee: 0,
    };
    state.offer.termsHash = fingerprint(state.offer);
  },

  accept_loan_offer(state, payload, now) {
    requireThat(state.offer?.status === "issued", "INVALID_STATE", "검토할 대출 조건서가 없습니다.");
    validateOffer(state, payload, now);
    state.offer.status = "accepted";
  },

  disburse_loan(state, payload, now) {
    requireThat(state.offer?.status === "accepted" && !state.loan,
      "INVALID_STATE", "도매상이 현재 대출 조건서에 서명해야 합니다.");
    validateOffer(state, { version: payload.version ?? state.offer.version }, now);
    executeLoan(state);
  },

  accept_and_disburse_loan(state, payload, now) {
    requireThat(["issued", "accepted"].includes(state.offer?.status) && !state.loan,
      "INVALID_STATE", "신청할 대출 조건서를 확인해 주세요.");
    validateOffer(state, payload, now);
    const consignment = state.intake?.services?.loan === true && !state.mandate && intakeConsignment(state);
    requireThat(!consignment || payload.applyConsignment === true,
      "REVIEW_CONSIGNMENT", "대출과 함께 적용할 위탁판매 조건도 확인해 주세요.");
    executeLoan(state);
    if (consignment) handlers.set_mandate(state, consignment, now);
  },

  set_mandate(state, payload, now) {
    requireThat(state.lot?.status === "active", "INVALID_STATE", "검수된 재고가 필요합니다.");
    const floor = cents(payload.floor, "최저 판매 단가", 1);
    const max = integer(payload.max, "위탁 한도", 1, state.lot.initial);
    requireThat(max >= committedQuantity(state), "MANDATE_LIMIT", "이미 확정된 주문보다 위탁 한도를 작게 정할 수 없습니다.");
    state.mandate = {
      floor: floor / UNIT, max, version: (state.mandate?.version ?? 0) + 1, expiresAt: now + 7 * DAY_MS,
    };
    if (state.priceRule.standardSale !== undefined) {
      state.mandate.regularUnit = Math.max(state.mandate.floor, state.priceRule.standardSale);
      state.mandate.bulkUnit = Math.max(state.mandate.floor, state.priceRule.bulkSale);
    }
  },

  fund_order(state, payload, now) {
    const q = payload.quote;
    requireThat(q && typeof q === "object" && !Array.isArray(q), "INVALID_INPUT", "확인할 견적이 없습니다.", 400);
    const id = idText(q.id, "견적 번호");
    requireThat(!state.orders.some((order) => order.id === id), "ORDER_EXISTS", "이미 처리한 주문입니다.");
    requireThat(state.lot?.status === "active" && q.lotId === state.lot.id && state.mandate,
      "STALE_QUOTE", "현재 재고에 발행된 유효한 견적이 아닙니다.");
    const mandate = state.mandate;
    requireThat(Number.isSafeInteger(q.expiresAt) && q.expiresAt > now &&
      q.mandateVersion === mandate.version && mandate.expiresAt > now,
    "STALE_QUOTE", "위탁 조건이 바뀌었거나 견적이 만료되었습니다. 다시 견적을 받아주세요.");
    const quantity = integer(q.quantity, "주문 수량", 1, state.lot.initial);
    const slot = state.slots.find((entry) => entry.id === q.slotId);
    requireThat(slot && quantity <= slot.available && quantity <= state.lot.available &&
      quantity <= mandate.available, "QUANTITY_UNAVAILABLE", "선택한 재고 또는 픽업 슬롯 수량이 부족합니다.");
    const price = cents(q.unitPrice, "판매 단가", 1);
    const expected = cents(saleUnitPrice(mandate, quantity), "위탁 판매 단가", 1);
    requireThat(price === expected, "PRICE_CHANGED", "위임한 판매가와 견적 단가가 일치하지 않습니다.");
    const total = price * quantity;
    const loan = activeLoan(state);
    const requirement = loan
      ? Math.min(cents(loan.balance, "대출 잔액"), scaleByBps(cents(loan.releaseUnitPrice, "출고 기준단가") * quantity, loan.releaseBps, true))
      : 0;
    const order = {
      id, quantity, unitPrice: price / UNIT, total: total / UNIT, slotId: slot.id,
      lotId: q.lotId, mandateVersion: q.mandateVersion, status: "funded",
      repaymentRequired: requirement / UNIT, repaid: 0, escrow: 0,
      escrowedAt: now,
    };
    deposit(state, order, total);
    state.orders.push(order);
  },

  repay_for_order(state, payload) {
    const order = getOrder(state, payload.orderId);
    requireStatus(order, "funded", "예치가 확인된 출고 대기 주문에만 상환할 수 있습니다.");
    const { cash, credit } = calculateRepayment(state, order);
    requireThat(cash > 0, "NO_REPAYMENT_DUE", "이 주문에는 추가 상환할 금액이 없습니다.");
    transfer(state, "seller", "treasury", cash);
    applyRepayment(state.loan, cash, credit);
    order.repaid = (cents(order.repaid, "주문 상환") + cash + credit) / UNIT;
  },

  approve_release(state, payload) {
    const order = getOrder(state, payload.orderId);
    requireStatus(order, "funded", "예치 상태의 주문에만 출고를 승인할 수 있습니다.");
    const { cash, credit } = calculateRepayment(state, order);
    requireThat(cash === 0, "REPAYMENT_REQUIRED", "도매상 선상환이 아직 충족되지 않았습니다.");
    if (credit > 0) {
      applyRepayment(state.loan, 0, credit);
      order.repaid = (cents(order.repaid, "주문 상환") + credit) / UNIT;
    }
    order.status = "approved";
  },

  record_handover(state, payload) {
    const order = getOrder(state, payload.orderId);
    requireStatus(order, "approved", "출고 승인 후에만 실물 인도를 기록할 수 있습니다.");
    requireThat(state.lot.remaining >= order.quantity, "QUANTITY_UNAVAILABLE", "해당 주문의 인도 수량이 보관 수량을 넘습니다.");
    state.lot.remaining -= order.quantity;
    state.lot.remaining_boxes = state.lot.remaining;
    if (state.lot.remaining === 0) {
      state.lot.status = "used";
      state.lot.receipt_status = "Used";
    }
    order.status = "handedOver";
  },

  confirm_receipt(state, payload) {
    const order = getOrder(state, payload.orderId);
    requireStatus(order, "handedOver", "관리자의 실제 인도 기록이 있어야 인수할 수 있습니다.");
    distributeEscrow(state, order, "seller");
    order.status = "settled";
  },

  cancel_order(state, payload) {
    const order = getOrder(state, payload.orderId);
    requireStatus(order, "funded", "출고 승인 전 주문만 구매자가 취소할 수 있습니다.");
    const loan = activeLoan(state);
    if (loan) {
      loan.credit = (cents(loan.credit, "미배정 선상환액") + cents(order.repaid, "기존 상환액")) / UNIT;
    }
    distributeEscrow(state, order, "buyer");
    order.status = "cancelled";
  },

  repay_all(state) {
    const loan = activeLoan(state);
    requireThat(loan, "NO_ACTIVE_LOAN", "갚을 대출 잔액이 없습니다.");
    const cash = cents(loan.balance, "대출 잔액");
    transfer(state, "seller", "treasury", cash);
    applyRepayment(loan, cash, 0);
  },
};

function validateOffer(state, payload, now) {
  const offer = state.offer;
  requireThat(payload.version === offer.version && offer.expiresAt > now &&
    offer.priceVersion === state.priceRule.version && state.priceRule.expiresAt > now &&
    (payload.termsHash === undefined || payload.termsHash === offer.termsHash) &&
    state.lot?.id === offer.lotId && state.lot.status === "active" &&
    state.lot.remaining === offer.quantity && state.lot.available === offer.quantity,
  "STALE_OFFER", "대출 조건서가 만료되었거나 수량·단가표가 바뀌었습니다.");
}

function executeLoan(state) {
  const offer = state.offer;
  const outstanding = cents(offer.amount, "대출금", 1);
  transfer(state, "treasury", "seller", outstanding);
  state.loan = {
    principal: offer.amount, balance: offer.amount, status: "active", credit: 0,
    unitPrice: offer.unitPrice, releaseUnitPrice: offer.releaseUnitPrice,
    ltvBps: offer.ltvBps, releaseBps: offer.releaseBps, offerVersion: offer.version,
  };
  offer.status = "executed";
}

function applyRepayment(loan, cash, credit) {
  loan.credit = (cents(loan.credit, "미배정 선상환액") - credit) / UNIT;
  loan.balance = (cents(loan.balance, "대출 잔액") - cash) / UNIT;
  if (loan.balance === 0) {
    loan.status = "closed";
    loan.credit = 0;
  }
}

export function applyAction(state, role, type, payload = {}, now = Date.now()) {
  const action = Object.hasOwn(ACTIONS, type) ? ACTIONS[type] : null;
  requireThat(action, "UNKNOWN_ACTION", "지원하지 않는 거래입니다.", 400);
  requireThat(action[0] === role, "FORBIDDEN", "이 지갑의 역할에는 해당 거래 권한이 없습니다.", 403);
  requireThat(payload && typeof payload === "object" && !Array.isArray(payload),
    "INVALID_INPUT", "거래 인수 형식을 확인해 주세요.", 400);
  const next = structuredClone(state);
  handlers[type](next, payload, now);
  syncDerived(next);
  next.revision += 1;
  next.activity.unshift({
    id: `local-${String(next.revision).padStart(4, "0")}`,
    role, type, title: action[1], at: now,
    ...(payload.orderId || payload.quote?.id ? { orderId: payload.orderId ?? payload.quote.id } : {}),
    ...(type === "accept_and_disburse_loan" && !state.mandate && next.mandate && { includedConsignment: true }),
  });
  return next;
}
