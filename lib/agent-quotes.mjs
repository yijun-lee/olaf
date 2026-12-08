import { randomUUID } from "node:crypto";
import { saleUnitPrice } from "./ledger.mjs";

export const QUOTE_LIFETIME_MS = 60 * 60 * 1000;

function cents(amount) {
  if (typeof amount !== "number" || !Number.isFinite(amount)) return null;
  const rounded = Math.round(amount * 100);
  return Number.isSafeInteger(rounded) && Math.abs(amount * 100 - rounded) < 1e-6 ? rounded : null;
}

const positiveInteger = (amount) => Number.isSafeInteger(amount) && amount > 0;
const textId = (value) => typeof value === "string" && value.trim() !== "" ? value : null;
const normalize = (value) => String(value ?? "").normalize("NFKC").replace(/[\s~–—∼〜]/g, "").toLowerCase();

function specKey(spec) {
  if (!spec || typeof spec !== "object" || !textId(spec.name) || !textId(spec.origin)
      || !textId(spec.size) || !positiveInteger(spec.boxKg)) return null;
  const normalizeRange = (value) => String(value).normalize("NFKC").replace(/[~–—∼〜-]/g, ":").replace(/\s/g, "").toLowerCase();
  return JSON.stringify([
    normalize(spec.name), normalize(spec.origin).replace(/산$/, ""), normalizeRange(spec.size),
    spec.boxKg, normalize(spec.form), normalize(spec.storage),
  ]);
}

export function quoteCatalogFromState(state) {
  if (Array.isArray(state.catalog)) return state.catalog;
  if (!state.lot || !state.mandate) return [];
  const orders = (state.orders ?? []).filter((order) => !order.lotId || order.lotId === state.lot.id);
  const committed = orders.filter((order) => ["funded", "approved"].includes(order.status))
    .reduce((sum, order) => sum + order.quantity, 0);
  const soldOrCommitted = orders.filter((order) => order.status !== "cancelled")
    .reduce((sum, order) => sum + order.quantity, 0);
  return [{
    lot: {
      ...state.lot,
      available: state.lot.available ?? state.lot.remaining - committed,
      warehouseId: state.lot.warehouseId ?? state.intake?.warehouseId ?? state.warehouse?.id,
    },
    mandate: { ...state.mandate, available: state.mandate.available ?? state.mandate.max - soldOrCommitted },
    slots: state.slots ?? [],
    seller: state.wallets?.seller,
  }];
}

function snapshotFor(entry, slot, now, defaultWarehouseId) {
  const { lot, mandate } = entry;
  if (!textId(lot?.id) || !lot?.spec || lot.status === "used"
      || !positiveInteger(mandate?.version) || !positiveInteger(mandate?.expiresAt)
      || mandate.expiresAt <= now || !textId(slot?.id)) return null;
  const pickupAt = slot.pickupAt == null ? null : slot.pickupAt;
  if (pickupAt !== null && (!positiveInteger(pickupAt) || pickupAt <= now)) return null;
  const capacity = Math.min(
    lot.available ?? lot.remaining, mandate.available ?? mandate.max, slot.available,
  );
  if (!positiveInteger(capacity)) return null;
  const warehouseId = textId(lot.warehouseId ?? entry.warehouseId ?? defaultWarehouseId);
  const specification = specKey(lot.spec);
  const seller = textId(entry.seller);
  return {
    lot, mandate, slot, seller, capacity, pickupAt, warehouseId,
    group: specification && warehouseId && seller && pickupAt !== null
      ? JSON.stringify([specification, warehouseId, pickupAt])
      : null,
    validThrough: Math.min(mandate.expiresAt, pickupAt ?? Infinity),
  };
}

function totalCents(legs) {
  const value = legs.reduce((sum, { unitPrice, quantity }) => sum + cents(unitPrice) * quantity, 0);
  return Number.isSafeInteger(value) ? value : null;
}

function unitPrice(candidate, quantity) {
  const price = saleUnitPrice(candidate.mandate, quantity);
  const floor = cents(candidate.mandate.floor);
  const amount = cents(price);
  return floor > 0 && amount >= floor ? price : null;
}

function priceBands(candidate, ceiling) {
  const bulk = candidate.mandate.bulkMinQty ?? 80;
  if (!positiveInteger(bulk)) return [];
  return [[1, Math.min(candidate.capacity, bulk - 1)], [bulk, candidate.capacity]]
    .map(([min, max]) => ({ min, max, price: unitPrice(candidate, min) }))
    .filter(({ min, max, price }) => min <= max && price !== null && (ceiling === null || cents(price) <= ceiling));
}

export function quoteCandidates(catalog, { now, priceCeiling = null, warehouseId, matchesSpec = () => true }) {
  const seenLotIds = new Set();
  const duplicateLotIds = new Set();
  for (const item of catalog) {
    if (seenLotIds.has(item.lot?.id)) duplicateLotIds.add(item.lot?.id);
    seenLotIds.add(item.lot?.id);
  }
  return catalog.flatMap((entry) => {
    if (duplicateLotIds.has(entry.lot?.id) || !entry.lot?.spec || !matchesSpec(entry.lot.spec)) return [];
    return (entry.slots ?? []).flatMap((slot) => {
      const matches = (entry.slots ?? []).filter((item) => item.id === slot.id);
      if (matches.length !== 1) return [];
      const snapshot = snapshotFor(entry, slot, now, warehouseId);
      if (!snapshot) return [];
      const bands = priceBands(snapshot, priceCeiling);
      return bands.length ? [{ ...snapshot, bands }] : [];
    });
  });
}

export function chooseAllocation(candidates, quantity) {
  let best = null;
  const evaluate = (legs) => {
    const boxes = legs.reduce((sum, leg) => sum + leg.quantity, 0);
    const total = totalCents(legs);
    if (total === null) return;
    const rank = [boxes, -total, -legs.length, -(legs[0].candidate.pickupAt ?? Infinity)];
    if (!best || rank.some((value, index) => value > best.rank[index] && rank.slice(0, index).every((v, i) => v === best.rank[i]))) {
      best = { legs, quantity: boxes, total: total / 100, rank };
    }
  };
  const groups = new Map();
  for (const candidate of candidates) {
    for (const { min, max, price } of candidate.bands) {
      const amount = Math.min(max, quantity);
      if (amount >= min) evaluate([{ candidate, quantity: amount, unitPrice: price }]);
    }
    if (candidate.group) {
      if (!groups.has(candidate.group)) groups.set(candidate.group, []);
      groups.get(candidate.group).push(candidate);
    }
  }
  for (const group of groups.values()) {
    for (const [index, first] of group.entries()) {
      for (const second of group.slice(index + 1)) {
        if (first.lot.id === second.lot.id) continue;
        for (const a of first.bands) {
          for (const b of second.bands) {
            const amount = Math.min(quantity, a.max + b.max);
            if (amount < a.min + b.min) continue;
            // Prices can jump at the bulk boundary. Within a pair of price
            // bands, assigning more boxes to the cheaper leg minimizes cost.
            const firstAmount = a.price <= b.price
              ? Math.min(a.max, amount - b.min)
              : Math.max(a.min, amount - b.max);
            evaluate([
              { candidate: first, quantity: firstAmount, unitPrice: a.price },
              { candidate: second, quantity: amount - firstAmount, unitPrice: b.price },
            ]);
          }
        }
      }
    }
  }
  return best;
}

export function buildQuote(result, now) {
  const slots = result.legs.map(({ candidate, quantity, unitPrice }) => ({
    lotId: candidate.lot.id,
    slotId: candidate.slot.id,
    mandateVersion: candidate.mandate.version,
    quantity,
    unitPrice,
    ...(candidate.pickupAt === null ? {} : { pickupAt: candidate.pickupAt }),
    ...(candidate.seller ? { seller: candidate.seller } : {}),
  }));
  const id = randomUUID();
  const expiresAt = Math.min(now + QUOTE_LIFETIME_MS, ...result.legs.map(({ candidate }) => candidate.validThrough));
  if (slots.length === 1) return { id, ...slots[0], expiresAt };
  return { id, expiresAt, allocations: slots, total: result.total, quantity: result.quantity };
}

function requireQuote(condition, code, message) {
  if (condition) return;
  throw Object.assign(new Error(message), { code });
}

function validateHeader(quote, now) {
  requireQuote(quote && typeof quote === "object" && textId(quote.id) && positiveInteger(quote.expiresAt),
    "INVALID_QUOTE", "견적 내용이 올바르지 않아요.");
  requireQuote(quote.expiresAt > now && quote.expiresAt <= now + QUOTE_LIFETIME_MS,
    "STALE_QUOTE", "견적이 만료됐거나 유효기간이 바뀌었어요.");
}

function validateLeg(leg, { catalog, now, warehouseId, expiresAt, bundled }) {
  requireQuote(leg && textId(leg.lotId) && textId(leg.slotId) && positiveInteger(leg.quantity)
    && positiveInteger(leg.mandateVersion) && cents(leg.unitPrice) > 0,
  "INVALID_QUOTE", "견적의 창고 수량 또는 단가를 확인할 수 없어요.");
  const entries = catalog.filter((entry) => entry.lot?.id === leg.lotId);
  const slots = entries[0]?.slots?.filter((slot) => slot.id === leg.slotId);
  requireQuote(entries.length === 1 && slots?.length === 1, "STALE_QUOTE", "해당 재고와 픽업 일정을 확인할 수 없어요.");
  const current = snapshotFor(entries[0], slots[0], now, warehouseId);
  requireQuote(current && current.capacity >= leg.quantity && current.mandate.version === leg.mandateVersion
      && expiresAt <= current.validThrough && leg.unitPrice === unitPrice(current, leg.quantity)
      && (leg.pickupAt ?? null) === current.pickupAt
      && (leg.seller == null ? !bundled : leg.seller === current.seller),
  "STALE_QUOTE", "재고, 픽업 일정 또는 위탁 단가가 바뀌었어요. 다시 견적을 받아 주세요.");
  return current;
}

export function validateBundleQuote({ quote, catalog, now = Date.now(), warehouseId }) {
  validateHeader(quote, now);
  requireQuote(Array.isArray(quote.allocations) && quote.allocations.length === 2,
    "INVALID_QUOTE", "묶음 견적에는 두 개의 입고분이 필요해요.");
  const [first, second] = quote.allocations.map((allocation) => validateLeg(allocation, {
    catalog, now, warehouseId, expiresAt: quote.expiresAt, bundled: true,
  }));
  requireQuote(first.lot.id !== second.lot.id && first.group !== null && first.group === second.group,
    "INVALID_QUOTE", "서로 다른 입고분의 규격, 창고와 픽업 시간이 일치해야 묶음 결제를 할 수 있어요.");
  requireQuote(quote.quantity === quote.allocations.reduce((sum, leg) => sum + leg.quantity, 0)
      && totalCents(quote.allocations) === cents(quote.total),
  "INVALID_QUOTE", "묶음 견적의 결제 총액 또는 수량이 일치하지 않아요.");
  return quote;
}

export function validateSingleQuote({ quote, catalog, now = Date.now(), warehouseId }) {
  validateHeader(quote, now);
  validateLeg(quote, { catalog, now, warehouseId, expiresAt: quote.expiresAt, bundled: false });
  return quote;
}
