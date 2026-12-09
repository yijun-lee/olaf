import { createHash, createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as agent from "./agent.mjs";
import { actionMessage, connectMessage, DEVNET_USDC_MINT, roles } from "./demo-protocol.mjs";
import { applyAction, createInitialState, DEMO_INTAKE_ID, FIXTURE_SPEC, intakeConsignment, LedgerError } from "./ledger.mjs";
import { getMarketPrice } from "./market-price.mjs";
import {
  appendWalletMessage, deleteDemoLots, getDemoLot, getDemoTransaction, listDemoLots,
  listDemoTransactions, readWalletMessages, withStore, writeDemoLot, writeDemoTransaction,
} from "./demo-store.mjs";

const allowedCardTypes = {
  seller: ["request_intake", "report_shipped", "accept_loan_offer", "set_mandate", "repay_for_order"],
  buyer: ["fund_order", "fund_bundle", "confirm_receipt", "cancel_order", "report_issue"],
};
const timestampWindow = 60_000;
const base58Alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const walletSessionTtl = 8 * 60 * 60 * 1000;
const readOnly = new Set(["state", "market_price"]);
let ledgerInit;
let vaultBalanceRequest;

export class DemoError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function runtimeConfig() {
  const phantom = process.env.VERCEL === "1" || process.env.OLAF_WALLET_MODE === "phantom";
  return {
    walletMode: phantom ? "phantom" : "local",
    network: phantom ? "devnet" : process.env.OLAF_CHAIN_RPC ? "local-validator" : "simulation",
  };
}

function usesDevnetUsdc() {
  return runtimeConfig().network === "devnet" && process.env.OLAF_CHAIN_MINT === DEVNET_USDC_MINT;
}

function paymentLabel() {
  return usesDevnetUsdc() ? "Devnet USDC" : "모의 USDC";
}

function initialDemoState(options) {
  return createInitialState({ ...options, devnetUsdc: usesDevnetUsdc() });
}

async function devnetVaultBalance(allowCached = false) {
  if (allowCached && vaultBalanceRequest?.expires > Date.now()) return vaultBalanceRequest.result;
  const { readDevnetVaultBalance } = await import("./chain-local.mjs");
  const request = { expires: Date.now() + 8_000 };
  request.result = readDevnetVaultBalance().catch((error) => {
    if (vaultBalanceRequest === request) vaultBalanceRequest = undefined;
    throw error;
  });
  vaultBalanceRequest = request;
  return request.result;
}

function atomically(callback) {
  return withStore({ write: true }, callback);
}

function ensureLedger() {
  if (!ledgerInit) {
    ledgerInit = atomically(async (store) => {
      await store.run("INSERT INTO ledger(key, json, run) VALUES (1, ?, ?) ON CONFLICT(key) DO NOTHING",
        JSON.stringify(initialDemoState()), randomUUID());
      await migrateLedger(store);
    }).catch((error) => {
      ledgerInit = undefined;
      throw error;
    });
  }
  return ledgerInit;
}

function configuredWallets() {
  const sellerSetting = process.env.OLAF_SELLER_WALLETS?.trim() || process.env.OLAF_SELLER_WALLET?.trim();
  const sellers = sellerSetting ? sellerSetting.split(",").map((value) => value.trim()) : [];
  const buyer = process.env.OLAF_BUYER_WALLET?.trim();
  return { sellers, seller: sellers[0], admin: process.env.OLAF_ADMIN_WALLET?.trim(), buyer,
    open: !sellerSetting && !buyer };
}

function checkHostedWallet(role, key) {
  const wallets = configuredWallets();
  const values = wallets.open ? [wallets.admin] : [wallets.admin, wallets.buyer, ...wallets.sellers];
  if (process.env.OLAF_SOLANA_CLUSTER !== "devnet" || !process.env.OLAF_CHAIN_RPC ||
      !process.env.OLAF_CHAIN_PROGRAM_ID || !process.env.OLAF_CHAIN_MINT ||
      (!wallets.open && !wallets.sellers.length) ||
      values.some((address) => !address || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) || new Set(values).size !== values.length) {
    throw new DemoError("Devnet 프로그램, 모의 결제 토큰과 관리자 지갑을 먼저 설정해 주세요.", 503);
  }
  const address = addressFor(key);
  if (wallets.open && role !== "admin" && address !== wallets.admin) return;
  const registered = role === "seller" ? wallets.sellers : [wallets[role]];
  if (!registered.includes(address)) throw new DemoError("이 역할의 데모에 등록된 Phantom 지갑을 연결해 주세요.", 403);
}

function walletSessionHash(token) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) {
    throw new DemoError("Phantom 지갑을 다시 연결해 주세요.", 401);
  }
  return createHash("sha256").update(token).digest("hex");
}

function decode(value, length, label) {
  if (typeof value !== "string" || value.length > 100) throw new DemoError(`${label} 형식을 확인해 주세요.`);
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== length || bytes.toString("base64") !== value) {
    throw new DemoError(`${label} 형식을 확인해 주세요.`);
  }
  return bytes;
}

function addressFor(key) {
  return toBase58(decode(key, 32, "지갑 주소"));
}

function toBase58(bytes) {
  let number = BigInt(`0x${bytes.toString("hex")}`);
  let encoded = "";
  while (number > 0n) {
    encoded = base58Alphabet[Number(number % 58n)] + encoded;
    number /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    encoded = "1" + encoded;
  }
  return encoded;
}

function checkSignature(key, signature, text) {
  const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), decode(key, 32, "지갑 주소")]);
  const publicKey = createPublicKey({ key: der, format: "der", type: "spki" });
  if (!verify(null, Buffer.from(text), publicKey, decode(signature, 64, "서명"))) {
    throw new DemoError("지갑 서명을 확인할 수 없습니다.", 403);
  }
}

async function readLedger(store) {
  const row = await store.get("SELECT json, run FROM ledger WHERE key = 1");
  const state = JSON.parse(row.json);
  return { state, run: row.run };
}

async function walletRoster(store) {
  if (runtimeConfig().walletMode === "phantom") return configuredWallets();
  const rows = await store.all("SELECT role, address FROM wallets ORDER BY role");
  const sellers = rows.filter(({ role }) => role === "seller" || role.startsWith("seller:")).map(({ address }) => address);
  return {
    sellers, seller: sellers[0] ?? null,
    admin: rows.find(({ role }) => role === "admin")?.address ?? null,
    buyer: rows.find(({ role }) => role === "buyer")?.address ?? null,
  };
}

async function migrateLedger(store) {
  const { state, run } = await readLedger(store);
  if (state.multiLotVersion === 1) return;
  const roster = await walletRoster(store);
  const recorded = (address) => typeof address === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address);
  const seller = recorded(state.wallets?.seller) ? state.wallets.seller : roster.seller;
  const buyer = recorded(state.wallets?.buyer) ? state.wallets.buyer : roster.buyer;
  if (state.intake && !seller) throw new DemoError("기존 입고의 판매자 지갑을 확인해 주세요.", 503);
  if (state.intake) {
    const row = { id: state.intake.id, seller, state: { ...state, buyerAddress: buyer } };
    await writeDemoLot(store, run, row);
    const saved = await getDemoLot(store, run, row.id);
    const legacy = await store.get("SELECT json FROM chain_pending WHERE id = 1");
    if (legacy) {
      const old = JSON.parse(legacy.json);
      if (old.run === run && old.tx && old.signature) {
        await writeDemoTransaction(store, {
          ...old, status: "signed", updated: Date.now(), locks: [saved.id],
          effects: [{ row: saved, before: old.before, after: { ...old.after, buyerAddress: buyer }, type: old.type, payload: old.payload }],
        });
      }
    }
  }
  const baseline = initialDemoState();
  if (state.priceRule) baseline.priceRule = state.priceRule;
  await store.run("UPDATE ledger SET json = ? WHERE key = 1", JSON.stringify({ ...baseline, multiLotVersion: 1 }));
}

function chatIdentity({ role, key }) {
  const { network } = runtimeConfig();
  const scope = network === "simulation" ? "local" : process.env.OLAF_CHAIN_PROGRAM_ID || process.env.OLAF_PROGRAM || "local";
  return { role, key, network, scope };
}

async function readInventory(row, run) {
  const { state } = row;
  if (runtimeConfig().network === "simulation") {
    const timezone = 9 * 60 * 60 * 1000;
    const day = 24 * 60 * 60 * 1000;
    const korea = new Date(state.priceRule.effectiveAt + timezone);
    let friday = Date.UTC(korea.getUTCFullYear(), korea.getUTCMonth(), korea.getUTCDate() + (5 - korea.getUTCDay() + 7) % 7);
    if (friday < state.priceRule.effectiveAt + 60 * 60 * 1000) friday += 7 * day;
    const slots = state.slots.map((slot) => {
      const pickupAt = friday + (slot.id === "monday" ? 3 * day : 0);
      return { ...slot, pickupAt, date: new Date(pickupAt + timezone).toISOString().slice(0, 10),
        available: pickupAt > Date.now() ? slot.available : 0 };
    });
    return { source: "simulation", lot: state.lot, mandate: state.mandate, slots };
  }
  const empty = { lot: null, mandate: null, slots: [] };
  if (state.intake?.status !== "verified") return { ...empty, source: "solana" };
  try {
    const { readChainInventory } = await import("./chain-inventory.mjs");
    const inventory = await readChainInventory({
      run, lotId: row.id, legacySpec: state.receiptLegacySpec ?? state.lot?.spec,
    });
    if (inventory.lot?.seller === row.seller) return { ...inventory, source: "solana" };
  } catch (error) {
    console.error("Olaf inventory lookup failed", error?.name, error?.code);
  }
  return { ...empty, source: "unavailable" };
}

function withInventory(state, { source, lot, mandate, slots }) {
  const { receiptLegacySpec, ...workflow } = state;
  const pickupCapacity = slots.reduce((total, slot) => total + slot.available, 0);
  const sellable = lot?.spec && mandate?.expiresAt > Date.now()
    ? Math.min(lot.available, mandate.available, pickupCapacity)
    : 0;
  return {
    ...workflow,
    lot: lot && { ...lot, warehouseId: state.intake.warehouseId, collateral: state.loan?.balance > 0 ? lot.remaining - lot.releasePending : 0 },
    mandate, slots, sellable, inventorySource: source,
  };
}

function addFunds(value, delta) {
  return Math.round((value + delta) * 100) / 100;
}

function balancesFor(snapshot, seller, buyer = snapshot.roster.buyer) {
  const balances = { ...snapshot.baseline.balances };
  if (snapshot.roster.open) balances.buyer = 0;
  for (const row of snapshot.rows) {
    if (row.seller === seller) balances.seller = addFunds(balances.seller, row.state.balances.seller);
    if (!snapshot.roster.open && (!row.state.buyerAddress || row.state.buyerAddress === buyer)) {
      balances.buyer = addFunds(balances.buyer, row.state.balances.buyer - snapshot.baseline.balances.buyer);
    }
    balances.treasury = addFunds(balances.treasury, row.state.balances.treasury - snapshot.baseline.balances.treasury);
  }
  if (snapshot.vaultBalance !== undefined) balances.treasury = snapshot.vaultBalance;
  return balances;
}

function lotWorkflow(snapshot, row, orderId) {
  const state = row.view ?? row.state;
  const buyer = state.orders.find((order) => order.id === orderId)?.buyer ?? row.state.buyerAddress ?? snapshot.roster.buyer;
  return { ...state, balances: balancesFor(snapshot, row.seller, buyer),
    wallets: { seller: row.seller, admin: snapshot.roster.admin, buyer } };
}

async function readSnapshot(store, wallet, mode) {
  const { state: baseline, run } = await readLedger(store);
  const messages = await readWalletMessages(store, chatIdentity(wallet));
  const lastMode = messages.findLast((message) => message.mode)?.mode;
  const roster = await walletRoster(store);
  const rows = await listDemoLots(store, run);
  const pending = await listDemoTransactions(store, { run, key: wallet.key, role: wallet.role, active: true });
  return { baseline, run, roster, rows, messages, mode: mode ?? lastMode ?? "rules",
    pendingTransactions: pending.filter((item) => item.status === "signed")
      .map(({ id, status, type, updated }) => ({ id, status, type, updated })) };
}

async function responseFor(wallet, mode, store) {
  return store ? readSnapshot(store, wallet, mode) : withStore({}, (read) => readSnapshot(read, wallet, mode));
}

async function observeInventory(snapshot) {
  if (snapshot.observed) return snapshot;
  const requests = snapshot.rows.map(async (row) => {
    const inventory = await readInventory(row, snapshot.run);
    return { ...row, view: withInventory(row.state, inventory) };
  });
  return { ...snapshot, rows: await Promise.all(requests), observed: true };
}

function composeView(snapshot, wallet, lotId) {
  const address = addressFor(wallet.key);
  const rows = wallet.role === "seller"
    ? snapshot.rows.filter((row) => row.seller === address)
    : snapshot.rows;
  const allLots = rows.map((row) => {
    const state = lotWorkflow(snapshot, row);
    const consignmentAvailable = intakeConsignment(state);
    return {
      ...state, lotId: row.id, seller: row.seller,
      ...(consignmentAvailable && { intake: { ...state.intake, consignmentAvailable } }),
    };
  });
  const catalog = allLots.filter((entry) => (wallet.role !== "buyer" || entry.seller !== address) &&
    (entry.lot || entry.inventorySource === "unavailable")).map((entry) => ({
    lot: entry.lot, slots: entry.slots, mandate: entry.mandate, seller: entry.seller, sellable: entry.sellable,
    inventorySource: entry.inventorySource,
  }));
  const selected = lotId ? allLots.find((lot) => lot.lotId === lotId) : null;
  const awaitingInspection = wallet.role === "admin" ? allLots.find((lot) => lot.intake?.status === "shipped") : null;
  const leader = selected ?? awaitingInspection ?? allLots[0] ?? snapshot.baseline;
  const balances = balancesFor(snapshot, wallet.role === "seller" ? address : leader.seller, wallet.role === "buyer" ? address : undefined);
  if (snapshot.roster.open && wallet.role === "buyer") balances.buyer = null;
  const orders = rows.flatMap((row) => row.state.orders
    .filter((order) => wallet.role !== "buyer" || (order.buyer ?? row.state.buyerAddress ?? snapshot.roster.buyer) === address)
    .map((order) => ({ ...order, lotId: row.id, seller: row.seller })));
  const sellable = catalog.reduce((sum, item) => sum + item.sellable, 0);
  const inventorySource = catalog.some((item) => item.inventorySource === "unavailable") && !catalog.some((item) => item.lot)
    ? "unavailable" : runtimeConfig().network === "simulation" ? "simulation" : "solana";
  return {
    ...leader, catalog, lots: allLots, balances, orders, inventorySource, sellable, paymentLabel: paymentLabel(),
    revision: rows.reduce((sum, row) => sum + row.revision, 0),
    activity: rows.flatMap(({ state }) => state.activity).sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 25),
    wallets: { seller: wallet.role === "seller" ? address : leader.seller ?? snapshot.roster.seller,
      buyer: wallet.role === "buyer" ? address : snapshot.roster.buyer, admin: snapshot.roster.admin },
  };
}

function publicLotFields(lot) {
  if (!lot) return lot ?? null;
  const { id, status, spec, available, remaining, nftId, warehouseId } = lot;
  return { id, status, spec, available, remaining, nftId, warehouseId };
}

function projectState(state, role) {
  if (role === "admin") {
    const { multiLotVersion, ...view } = state;
    return view;
  }
  if (role === "seller") {
    const { multiLotVersion, ...view } = state;
    const privateView = (item) => ({ ...item, balances: { seller: item.balances.seller }, wallets: { seller: item.wallets.seller } });
    return { ...privateView(view), lots: state.lots.map(privateView) };
  }
  return {
    revision: state.revision,
    balances: { buyer: state.balances.buyer },
    wallets: { buyer: state.wallets.buyer },
    inventorySource: state.inventorySource,
    sellable: state.sellable,
    lot: publicLotFields(state.lot),
    slots: state.slots,
    catalog: state.catalog.map(({ lot, seller, slots, sellable, inventorySource }) => ({
      lot: publicLotFields(lot), seller, slots, sellable, inventorySource,
    })),
    orders: state.orders.map((order) => {
      const { id, lotId, bundleId, seller, quantity, unitPrice, total, slotId, status, escrow, settlementSignature, fundingSignature, issue, releaseDeadline } = order;
      return { id, lotId, bundleId, seller, quantity, unitPrice, total, slotId, status, escrow, settlementSignature, fundingSignature, issue, releaseDeadline };
    }),
    activity: [],
  };
}

async function publicResponse(response, wallet) {
  const snapshot = await observeInventory(response);
  const view = projectState(composeView(snapshot, wallet), wallet.role);
  view.chainEnabled = Boolean(process.env.OLAF_CHAIN_RPC);
  view.network = runtimeConfig().network;
  view.paymentLabel = paymentLabel();
  if (wallet.role === "admin" && usesDevnetUsdc()) {
    view.balances.treasury = await devnetVaultBalance(true).catch(() => null);
  }
  view.pendingTransactions = snapshot.pendingTransactions;
  const { mode, transaction, marketPrice } = snapshot;
  const messages = wallet.role === "admin" ? snapshot.messages : [
    ...snapshot.messages, ...transactionMessages(snapshot, wallet),
  ].sort((left, right) => (left.timestamp ?? 0) - (right.timestamp ?? 0)
    || Number(right.from === "system") - Number(left.from === "system")).slice(-120);
  return { state: view, messages, mode, ...(transaction && { transaction }), ...(marketPrice && { marketPrice }) };
}

const lotActivityCopy = {
  request_intake: "입고 의뢰가 접수됐어요.",
  report_shipped: "발송 신고가 접수됐어요. 관리자 검수를 기다리고 있어요.",
  verify_intake_and_mint: "입고 검수 완료 · 보관증이 발행됐어요.",
  issue_loan_offer: "대출 약정서가 도착했어요.",
  accept_loan_offer: "대출 약정에 서명했어요.",
  accept_and_disburse_loan: "대출 실행 완료 · 판매자 지갑으로 대출금이 지급됐어요.",
  disburse_loan: "대출 실행 완료 · 판매자 지갑으로 대출금이 지급됐어요.",
  set_mandate: "위탁판매 등록 완료 · 구매 요청에 재고를 제안할 수 있어요.",
  repay_all: "대출금을 전액 상환했어요.",
};

const orderActivityCopy = {
  fund_order: ["구매대금이 예치됐어요. 출고 준비를 확인해 주세요.", "구매대금 예치 완료 · 입고 재고가 예약됐어요."],
  repay_for_order: ["출고 전 상환이 완료됐어요.", null],
  approve_release: ["출고 승인이 완료됐어요.", "출고 승인이 완료됐어요. 인도 안내를 기다려 주세요."],
  record_handover: ["실물 인도가 기록됐어요. 구매자의 인수 확인을 기다려요.", "인도가 기록됐어요. 실물을 받은 뒤 인수를 확인해 주세요."],
  confirm_receipt: ["판매대금 정산 완료 · 판매자 지갑으로 지급됐어요.", "인수 확인 완료 · 판매대금이 지급됐어요."],
  cancel_order: ["주문이 취소되고 구매자에게 예치금이 환급됐어요.", "주문 취소 완료 · 예치금이 환급됐어요."],
  report_issue: ["구매자가 인수 문제를 접수했어요.", "인수 문제를 접수했어요. 확인이 끝날 때까지 예치금이 보관돼요."],
  resolve_issue: ["관리자가 인수 문제 처리를 완료했어요.", "관리자가 인수 문제를 확인했어요. 실물과 주문 상태를 다시 확인해 주세요."],
};

function transactionMessages(snapshot, wallet) {
  const address = addressFor(wallet.key);
  const seller = wallet.role === "seller";
  const messages = [];
  for (const row of snapshot.rows) {
    if (seller && row.seller !== address) continue;
    for (const entry of row.state.activity.slice().reverse()) {
      const { type, orderId, at, signature } = entry;
      const viewerOrder = orderId !== undefined
        ? row.state.orders.find((order) => order.id === orderId)
        : row.state.orders.length === 1 ? row.state.orders[0] : null;
      const ownsOrder = viewerOrder && (viewerOrder.buyer ?? row.state.buyerAddress ?? snapshot.roster.buyer) === address;
      const copy = seller
        ? lotActivityCopy[type] ?? orderActivityCopy[type]?.[0]
        : ownsOrder ? orderActivityCopy[type]?.[1] : null;
      if (!copy) continue;
      const context = viewerOrder && orderActivityCopy[type] ? ` · 주문 ${viewerOrder.id.slice(0, 8)}` : "";
      const consignment = entry.includedConsignment ? " 위탁판매도 함께 등록됐어요." : "";
      const quantity = type === "verify_intake_and_mint" ? row.state.intake?.verifiedQuantity
        : orderActivityCopy[type] ? viewerOrder?.quantity : undefined;
      const payout = type === "accept_and_disburse_loan" || type === "disburse_loan" ? row.state.loan?.principal
        : seller && type === "confirm_receipt" ? viewerOrder?.total : undefined;
      const details = [quantity > 0 ? `${quantity}박스` : null, payout > 0 ? `${payout} ${paymentLabel()}` : null].filter(Boolean);
      messages.push({ id: `event:${row.id}:${entry.id}`, from: "system", timestamp: at,
        lotId: row.id, event: type, text: `${row.id}${context}${details.length ? ` · ${details.join(" · ")}` : ""} · ${copy}${consignment}`,
        ...(signature && { signature }) });
    }
  }
  return messages;
}

function hostedConnectMessage(context, role, key, challenge) {
  if (!context.origin) throw new DemoError("데모 주소에서 Phantom을 연결해 주세요.", 403);
  return `Olaf 데모 지갑 연결\n사이트: ${context.origin}\n역할: ${role}\n지갑: ${addressFor(key)}\n일회용 코드: ${challenge}\nSolana Devnet 데모 로그인용입니다.\n`;
}

function registerWallet(body, context) {
  const { role, key, challenge, signature } = body;
  if (typeof challenge !== "string" || challenge.length > 80) throw new DemoError("연결 요청이 만료됐어요.");
  const phantom = runtimeConfig().walletMode === "phantom";
  if (phantom) checkHostedWallet(role, key);
  const message = phantom ? hostedConnectMessage(context, role, key, challenge) : connectMessage(role, key, challenge);
  checkSignature(key, signature, message);
  return atomically(async (store) => {
    const issued = await store.get("SELECT * FROM challenges WHERE id = ?", challenge);
    if (!issued || issued.role !== role || issued.key !== key || issued.expires <= Date.now()) {
      throw new DemoError("연결 요청이 만료됐어요. 다시 연결해 주세요.", 409);
    }
    await store.run("DELETE FROM challenges WHERE id = ?", challenge);
    const address = addressFor(key);
    if (phantom) {
      const walletToken = randomBytes(32).toString("hex");
      await store.run("DELETE FROM wallet_sessions WHERE expires < ? OR (role = ? AND key = ?)", Date.now(), role, key);
      await store.run("INSERT INTO wallet_sessions(token_hash, role, key, expires) VALUES (?, ?, ?, ?)",
        walletSessionHash(walletToken), role, key, Date.now() + walletSessionTtl);
      return { address, walletCookie: { token: walletToken, maxAge: walletSessionTtl / 1000 } };
    }
    const storedRole = role === "seller" ? `seller:${address}` : role;
    const existing = await store.all("SELECT role, key FROM wallets WHERE role = ? OR key = ?", storedRole, key);
    if (existing.some((entry) => (entry.role !== storedRole && !(entry.role === "seller" && role === "seller")) || entry.key !== key)) {
      throw new DemoError("이 역할은 이미 다른 데모 지갑에 연결되어 있어요.", 409);
    }
    await store.run("INSERT INTO wallets(role, key, address) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", storedRole, key, address);
    return { address };
  });
}

async function verifyRequest(body, context) {
  const { role, key, type, payload, signature, nonce, timestamp } = body;
  const phantom = runtimeConfig().walletMode === "phantom";
  const modeKind = phantom ? "session_action" : "action";
  if (typeof type !== "string" || !/^[a-z_]{1,40}$/.test(type) || !payload ||
      typeof payload !== "object" || Array.isArray(payload) || typeof nonce !== "string" ||
      !/^[a-f0-9-]{36}$/i.test(nonce) || body.kind !== modeKind ||
      (!phantom && (!Number.isSafeInteger(timestamp) || Math.abs(Date.now() - timestamp) > timestampWindow))) {
    throw new DemoError("요청이 만료되었거나 형식이 올바르지 않습니다.");
  }
  if (phantom) checkHostedWallet(role, key);
  else checkSignature(key, signature, actionMessage(body));
  const write = !readOnly.has(type);
  await withStore({ write }, async (store) => {
    if (phantom) {
      const tokenHash = walletSessionHash(context.walletToken);
      if (!await store.get("SELECT 1 FROM wallet_sessions WHERE token_hash = ? AND role = ? AND key = ? AND expires > ?",
        tokenHash, role, key, Date.now())) throw new DemoError("Phantom 연결이 만료됐어요. 다시 연결해 주세요.", 401);
    } else if (!await store.get("SELECT 1 FROM wallets WHERE key = ? AND (role = ? OR role = ?)", key, role,
      role === "seller" ? `seller:${addressFor(key)}` : role)) {
      throw new DemoError("이 역할의 데모 지갑을 먼저 연결해 주세요.", 403);
    }
    if (write) {
      await store.run("DELETE FROM nonces WHERE expires < ?", Date.now());
      const expires = (phantom ? Date.now() : timestamp) + timestampWindow;
      const change = await store.run("INSERT INTO nonces(id, expires) VALUES (?, ?) ON CONFLICT(id) DO NOTHING", nonce, expires);
      if (!change.changes) throw new DemoError("이미 제출한 요청입니다. 현재 상태를 다시 확인해 주세요.", 409);
    }
  });
}

async function chat(wallet) {
  const { role, key, payload } = wallet;
  if (role === "admin") throw new DemoError("관리자는 승인 화면을 이용해 주세요.", 403);
  const text = typeof payload.text === "string" ? payload.text.trim() : "";
  if (!text || text.length > 500) throw new DemoError("메시지를 1~500자로 입력해 주세요.");
  const identity = chatIdentity(wallet);
  const snapshot = await observeInventory(await responseFor(wallet));
  const view = composeView(snapshot, wallet, payload.lotId);
  if (payload.lotId && !view.lots.some((lot) => lot.lotId === payload.lotId)) {
    throw new DemoError("이 지갑에서 조회할 수 있는 입고가 아니에요.", 404);
  }
  const scope = role === "seller" ? payload.newIntake ? "new-intake" : payload.lotId ?? view.intake?.id ?? "new-intake" : "purchase";
  const history = snapshot.messages.filter((message) => !message.scope || message.scope === scope).slice(-8);
  const result = await agent.replyToMessage({
    role, text, state: payload.newIntake && role === "seller" ? { ...view, intake: null, lot: null } : view, history,
  });
  return atomically(async (store) => {
    if ((await readLedger(store)).run !== snapshot.run) throw new DemoError("새 데모가 시작됐어요. 다시 보내 주세요.", 409);
    const mode = result.mode === "llm" ? "llm" : "rules";
    const timestamp = Date.now();
    const assistant = { id: randomUUID(), from: "assistant", text: result.text, mode, scope, timestamp };
    const action = result.card?.action;
    if (allowedCardTypes[role].includes(action?.type)) {
      if (["fund_order", "fund_bundle"].includes(action.type)) {
        const quote = action.payload.quote;
        if (quote.expiresAt <= Date.now()) throw new DemoError("견적이 만료됐어요. 새 견적을 요청해 주세요.", 409);
        await store.run("DELETE FROM quotes WHERE expires < ?", Date.now());
        await store.run("INSERT INTO quotes(id, key, json, expires) VALUES (?, ?, ?, ?)",
          quote.id, key, JSON.stringify(quote), quote.expiresAt);
      }
      const lotId = role === "seller" && action.type !== "request_intake" ? view.intake?.id : undefined;
      const scopeFields = action.type === "request_intake" ? { intakeRequestId: assistant.id } : lotId ? { lotId } : {};
      assistant.card = { ...result.card, action: { ...action, payload: { ...action.payload, ...scopeFields } } };
    }
    await appendWalletMessage(store, identity, { id: randomUUID(), from: "user", text, scope, timestamp });
    await appendWalletMessage(store, identity, assistant);
    return responseFor(wallet, mode, store);
  });
}

const orderActionTypes = new Set(["repay_for_order", "approve_release", "record_handover", "confirm_receipt", "cancel_order",
  "report_issue", "resolve_issue"]);
const fundingTypes = new Set(["fund_order", "fund_bundle"]);
const issueReasons = new Set(["not_received", "quantity_mismatch", "condition", "other"]);
const prepareTimeout = 120_000;

async function paymentQuote(store, body) {
  const quote = body.payload.quote;
  if (body.role !== "buyer" || typeof quote?.id !== "string") {
    throw new DemoError("구매자 채팅에서 견적을 받아 주세요.", body.role !== "buyer" ? 403 : 409);
  }
  const saved = await store.get("SELECT json FROM quotes WHERE id = ? AND key = ? AND expires > ?", quote.id, body.key, Date.now());
  if (!saved) throw new DemoError("유효한 견적이 없어요. 구매자 채팅에서 새 견적을 요청해 주세요.", 409);
  const trusted = JSON.parse(saved.json);
  if (!isDeepStrictEqual(quote, trusted)) throw new DemoError("견적과 결제 조건이 달라졌어요. 다시 견적을 받아 주세요.", 409);
  return trusted;
}

function selectLot(snapshot, body) {
  const orderId = body.payload.orderId;
  const rows = body.role === "seller" ? snapshot.rows.filter((row) => row.seller === addressFor(body.key)) : snapshot.rows;
  const found = orderActionTypes.has(body.type)
    ? rows.find((row) => row.state.orders.some((order) => order.id === orderId))
    : body.payload.lotId ? rows.find((row) => row.id === body.payload.lotId) : rows.length === 1 ? rows[0] : undefined;
  if (!found) throw new DemoError("이 지갑으로 처리할 입고 또는 주문을 선택해 주세요.", 404);
  if (body.payload.lotId && found.id !== body.payload.lotId) throw new DemoError("주문과 입고 번호가 다릅니다.", 409);
  if (body.role === "buyer" && orderActionTypes.has(body.type)) {
    const order = found.state.orders.find((item) => item.id === orderId);
    if ((order.buyer ?? found.state.buyerAddress ?? snapshot.roster.buyer) !== addressFor(body.key)) {
      throw new DemoError("해당 주문의 구매자만 처리할 수 있어요.", 403);
    }
  }
  return found;
}

function transition(snapshot, row, role, type, payload, { buyerBalance, buyerAddress } = {}) {
  const before = lotWorkflow(snapshot, row, payload.orderId);
  if (buyerBalance !== undefined) before.balances.buyer = buyerBalance;
  if (buyerAddress) before.wallets.buyer = buyerAddress;
  const target = before.orders.find((order) => order.id === payload.orderId);
  if (target?.releaseDeadline && ["repay_for_order", "approve_release"].includes(type) && Date.now() >= target.releaseDeadline) {
    throw new DemoError("출고 승인 기한이 끝났어요. 주문과 환불 상태를 확인해 주세요.", 409);
  }
  if (type === "confirm_receipt" && target?.issue?.status === "open") {
    throw new DemoError("관리자가 인수 이견을 확인할 때까지 대금 지급을 보류합니다.", 409);
  }
  let after;
  if (type === "report_issue" || type === "resolve_issue") {
    const report = type === "report_issue";
    if (role !== (report ? "buyer" : "admin")) throw new DemoError("인수 이견을 처리할 권한이 없어요.", 403);
    if (target.status !== "handedOver" || (report ? !issueReasons.has(payload.reason) : target.issue?.status !== "open")) {
      throw new DemoError("현재 주문에는 이견 처리를 할 수 없어요.", 409);
    }
    if (report && target.issue?.status === "open") throw new DemoError("이미 인수 문제를 접수했어요.", 409);
    const revision = before.revision + 1;
    const at = Date.now();
    after = { ...before, revision, orders: before.orders.map((order) => {
      if (order.id !== target.id) return order;
      return { ...order, issue: report
        ? { reason: payload.reason, status: "open", reportedAt: at }
        : { ...order.issue, status: "resolved", resolvedAt: at } };
    }), activity: [{ id: `local-${String(revision).padStart(4, "0")}`, role, type,
      title: report ? "인수 문제 접수" : "인수 문제 확인", at, orderId: target.id }, ...before.activity] };
  } else {
    if (row.view?.inventorySource === "unavailable" && !["request_intake", "report_shipped"].includes(type)) {
      throw new DemoError("Solana에서 이 입고의 재고 상태를 확인하지 못했어요.", 503);
    }
    if (type === "verify_intake_and_mint" && !before.lot) before.slots = createInitialState().slots;
    const now = Date.now();
    const action = type === "accept_loan_offer" ? "accept_and_disburse_loan" : type;
    after = applyAction(before, role, action, payload, now);
    if (type === "verify_intake_and_mint" && after.intake.services?.loan) {
      try {
        after = applyAction(after, role, "issue_loan_offer", {}, now);
      } catch (error) {
        if (!(error instanceof LedgerError) || !["NO_PRICE", "PRICE_EXPIRED"].includes(error.code)) throw error;
        after.intake.loanReviewStatus = error.code === "NO_PRICE" ? "unavailable" : "expired";
      }
    }
  }
  return { row, before, after, type, payload, trackBuyerBalance: !snapshot.roster.open };
}

function newIntake(snapshot, wallet, payload) {
  const index = snapshot.rows.length + 1;
  const id = index === 1 ? DEMO_INTAKE_ID : "OL-" + String(index).padStart(3, "0");
  const seller = addressFor(wallet.key);
  const intakeRequestId = payload.intakeRequestId;
  if (intakeRequestId !== undefined && (typeof intakeRequestId !== "string" || !/^[\da-f-]{36}$/.test(intakeRequestId))) {
    throw new DemoError("입고 접수 번호를 확인해 주세요.");
  }
  if (intakeRequestId && snapshot.rows.some((row) => row.seller === seller && row.state.intake?.intakeRequestId === intakeRequestId)) {
    throw new DemoError("이미 접수한 입고 의뢰입니다. 입고 목록에서 진행 상태를 확인해 주세요.", 409);
  }
  const initial = initialDemoState({ now: snapshot.baseline.priceRule.effectiveAt });
  const effect = transition(snapshot, { id, seller, state: initial, revision: null },
    wallet.role, "request_intake", { ...payload, intakeId: id });
  if (intakeRequestId) effect.after.intake.intakeRequestId = intakeRequestId;
  return effect;
}

function fundingEffects(snapshot, body, quote, buyerBalance) {
  const catalog = composeView(snapshot, body).catalog;
  try {
    if (body.type === "fund_bundle") agent.validateBundleQuote({ quote, catalog, warehouseId: snapshot.baseline.warehouse.id });
    else agent.validateSingleQuote({ quote, catalog, warehouseId: snapshot.baseline.warehouse.id });
  } catch (error) {
    if (["STALE_QUOTE", "INVALID_QUOTE"].includes(error.code)) throw new DemoError(error.message, 409);
    throw error;
  }
  const allocations = body.type === "fund_bundle" ? quote.allocations : [quote];
  const buyer = addressFor(body.key);
  let balance = buyerBalance ?? balancesFor(snapshot, null, buyer).buyer;
  return allocations.map((allocation) => {
    const row = snapshot.rows.find((lot) => lot.id === allocation.lotId);
    if (!row || row.seller === buyer) throw new DemoError("이 지갑으로 구매할 수 없는 입고입니다.", 403);
    if (!snapshot.roster.open && row.state.buyerAddress && row.state.buyerAddress !== buyer) {
      throw new DemoError("이 입고의 주문에 등록된 구매자 지갑이 다릅니다.", 409);
    }
    const id = body.type === "fund_bundle"
      ? createHash("sha256").update(JSON.stringify([quote.id, buyer, row.id, allocation.slotId])).digest("hex")
      : quote.id;
    const effect = transition(snapshot, row, body.role, "fund_order", { quote: {
      ...allocation, id, expiresAt: quote.expiresAt,
    } }, { buyerAddress: buyer, buyerBalance: balance });
    balance = effect.after.balances.buyer;
    const order = effect.after.orders.find((item) => item.id === id);
    order.buyer = buyer;
    order.pickupAt = allocation.pickupAt ?? effect.before.slots.find((slot) => slot.id === allocation.slotId)?.pickupAt;
    if (order.pickupAt) order.releaseDeadline = order.pickupAt + 2 * 60 * 60 * 1000;
    if (body.type === "fund_bundle") order.bundleId = quote.id;
    if (!snapshot.roster.open) effect.after.buyerAddress = buyer;
    return effect;
  });
}

async function saveEffect(store, run, effect, proof, signature) {
  const { row, before, after, type, payload } = effect;
  const state = { ...after };
  state.balances = Object.fromEntries(Object.entries(row.state.balances).map(([key, value]) => [
    key, key === "buyer" && effect.trackBuyerBalance === false
      ? value : addFunds(value, after.balances[key] - before.balances[key]),
  ]));
  if (signature) {
    for (const field of ["lot", "mandate", "slots", "sellable", "inventorySource"]) delete state[field];
    const legacySpec = row.state.receiptLegacySpec ?? row.state.lot?.spec ??
      (before.inventorySource === undefined ? after.lot?.spec : undefined);
    if (legacySpec) state.receiptLegacySpec = legacySpec;
    state.chainProof = { ...proof, signature };
    const id = type === "fund_order" ? payload.quote.id : payload.orderId;
    const order = state.orders.find((item) => item.id === id);
    if (order && type === "fund_order") {
      order.fundingSignature = signature;
      order.releaseDeadline = proof.releaseDeadline ?? order.releaseDeadline;
    }
    if (order && type === "confirm_receipt") order.settlementSignature = signature;
    const previous = new Set(row.state.activity.map((item) => item.id));
    for (const entry of state.activity) {
      if (!previous.has(entry.id)) entry.signature = signature;
    }
  }
  if (!await writeDemoLot(store, run, { id: row.id, seller: row.seller, state }, row.revision)) {
    throw new DemoError("입고 상태가 바뀌었어요. 새로고침 후 다시 확인해 주세요.", 409);
  }
}

async function checkLotRevisions(store, snapshot, effects) {
  if ((await readLedger(store)).run !== snapshot.run) throw new DemoError("다른 데모가 시작됐어요.", 409);
  for (const { row } of effects) {
    const current = await getDemoLot(store, snapshot.run, row.id);
    if ((current?.revision ?? null) !== row.revision) throw new DemoError("입고 상태가 바뀌었어요. 다시 시도해 주세요.", 409);
  }
}

function transactionLocks(effects) {
  const locks = effects.map(({ row }) => row.id);
  for (const { type, before, after } of effects) {
    if (type === "issue_loan_offer" || type === "verify_intake_and_mint" && after.offer?.version !== before.offer?.version) {
      const { name, origin, size, boxKg } = after.lot.spec;
      locks.push("price:" + JSON.stringify([name, origin, size, boxKg]));
    }
  }
  return locks;
}

async function checkLocks(store, run, effects, body) {
  const requested = transactionLocks(effects);
  for (const pending of await listDemoTransactions(store, { run, active: true })) {
    if (pending.status === "prepared" && Date.now() - pending.updated >= prepareTimeout) {
      await writeDemoTransaction(store, { ...pending, status: "failed", updated: Date.now() });
      continue;
    }
    if (!pending.locks.some((id) => requested.includes(id))) continue;
    if (pending.status === "prepared" && pending.tx && pending.key === body.key &&
        pending.type === body.type && isDeepStrictEqual(pending.request, body.payload)) return pending;
    throw new DemoError("이 입고에 처리 중인 Solana 거래가 있어요. 기존 거래 결과를 먼저 확인해 주세요.", 409);
  }
  return null;
}

function legacyProof(record, index) {
  return record.tx.details?.legs?.[index] ?? record.tx.details;
}

function transactionDetails(record, walletMode) {
  const { id, tx } = record;
  return { id, message: tx.message, ...(walletMode === "phantom" && { unsigned: tx.unsigned }) };
}

async function executeAction(body, network) {
  const isFunding = fundingTypes.has(body.type);
  const offchain = ["request_intake", "report_shipped", "report_issue", "resolve_issue"].includes(body.type);
  const prepare = network !== "simulation" && !offchain;
  let pending;
  try {
    const result = await atomically(async (store) => {
      const snapshot = await readSnapshot(store, body);
      if (body.type === "reset_demo") {
        if (body.role !== "admin") throw new DemoError("관리자 데모 지갑에서만 초기화할 수 있어요.", 403);
        if (network !== "simulation") throw new DemoError("Solana에 기록된 거래는 앱에서 초기화할 수 없어요.", 409);
        await deleteDemoLots(store, snapshot.run);
        await store.run("UPDATE ledger SET json = ?, run = ? WHERE key = 1",
          JSON.stringify({ ...createInitialState(), multiLotVersion: 1 }), randomUUID());
        await store.run("DELETE FROM wallet_messages WHERE network = ? AND scope = ?", "simulation", "local");
        await store.run("DELETE FROM quotes");
        return { response: await responseFor(body, null, store) };
      }
      const quote = isFunding ? await paymentQuote(store, body) : null;
      if (!prepare) {
        const ready = isFunding ? await observeInventory(snapshot) : snapshot;
        const effects = body.type === "request_intake" ? [newIntake(ready, body, body.payload)]
          : isFunding ? fundingEffects(ready, body, quote)
            : [transition(ready, selectLot(ready, body), body.role, body.type, body.payload)];
        await checkLocks(store, snapshot.run, effects, body);
        for (const effect of effects) await saveEffect(store, snapshot.run, effect);
        return { response: await responseFor(body, null, store) };
      }
      return { snapshot, quote };
    });
    if (result.response) return result.response;
    const snapshot = await observeInventory(result.snapshot);
    let buyerBalance;
    if (isFunding && (snapshot.roster.open || usesDevnetUsdc())) {
      try {
        const { readDevnetPaymentBalance } = await import("./chain-local.mjs");
        buyerBalance = await readDevnetPaymentBalance(addressFor(body.key));
      } catch (error) {
        console.error("Olaf buyer balance lookup failed", error?.name, error?.code);
        throw new DemoError(`구매 지갑의 ${paymentLabel()} 잔액을 읽지 못했어요. 잠시 후 다시 시도해 주세요.`, 503);
      }
    }
    if (usesDevnetUsdc() && ["accept_loan_offer", "repay_for_order", "repay_all"].includes(body.type)) {
      try {
        snapshot.vaultBalance = await devnetVaultBalance();
      } catch {
        throw new DemoError("Devnet USDC 금고 잔액을 확인할 수 없어요. 잠시 후 다시 시도해 주세요.", 503);
      }
    }
    const effects = isFunding ? fundingEffects(snapshot, body, result.quote, buyerBalance)
      : [transition(snapshot, selectLot(snapshot, body), body.role, body.type, body.payload)];
    if (!snapshot.roster.open && effects.some(({ before }) => !Object.values(before.wallets).every(Boolean))) {
      throw new DemoError("관리자, 판매자, 구매자 지갑을 연결한 뒤 거래를 준비해 주세요.", 409);
    }
    pending = await atomically(async (store) => {
      const existing = await checkLocks(store, snapshot.run, effects, body);
      if (existing) return existing;
      await checkLotRevisions(store, snapshot, effects);
      const record = {
        id: randomUUID(), run: snapshot.run, key: body.key, role: body.role, type: body.type,
        request: body.payload, status: "prepared", updated: Date.now(),
        locks: transactionLocks(effects), effects,
      };
      await writeDemoTransaction(store, record);
      return record;
    });
    if (!pending.tx) {
      const { prepareChainTransaction } = await import("./chain-local.mjs");
      const legs = effects.map(({ type, payload, before, after }) => ({ role: body.role, type, payload, before, after, run: snapshot.run }));
      const tx = await prepareChainTransaction({
        ...legs[0], ...(legs.length > 1 && { legs }),
      });
      if (!tx?.message) throw new DemoError("이 동작은 Solana 거래에 연결되지 않았어요.", 409);
      pending = await atomically(async (store) => {
        const current = await getDemoTransaction(store, pending.id);
        if (current?.status !== "prepared") throw new DemoError("거래 준비가 만료됐어요. 다시 시도해 주세요.", 409);
        const record = { ...current, tx, updated: Date.now() };
        await writeDemoTransaction(store, record);
        return record;
      });
    }
    return { ...await responseFor(body), transaction: transactionDetails(pending, runtimeConfig().walletMode) };
  } catch (error) {
    if (pending && !pending.tx) await atomically(async (store) => {
      const current = await getDemoTransaction(store, pending.id);
      if (current?.status === "prepared") await writeDemoTransaction(store, { ...current, status: "failed", updated: Date.now() });
    });
    if (error instanceof DemoError) throw error;
    if (error instanceof LedgerError) throw new DemoError(error.message.replaceAll("모의 USDC", paymentLabel()), error.status);
    if (error.code === "CHAIN_QUOTE_EXPIRED" || error.code === "CHAIN_PREFLIGHT_REJECTED" &&
      ["Stale", "InvalidQuantity", "ChangedAmount"].includes(error.anchorCode)) {
      throw new DemoError("Solana에서 견적 기한이나 구매 가능 조건이 바뀌었어요. 새로 조회해 주세요.", 409);
    }
    console.error("Olaf transaction preparation failed", error?.name, error?.code);
    throw new DemoError("거래를 준비할 수 없어요. 잠시 후 새로고침해 주세요.", 503);
  }
}

async function reconcile(record) {
  const { submitChainTransaction, fundingAlreadyApplied } = await import("./chain-local.mjs");
  let signature;
  try {
    const confirmed = await submitChainTransaction({ ...record.tx, signature: record.signature }, addressFor(record.key));
    signature = typeof confirmed === "string" ? confirmed : confirmed.signature;
  } catch (error) {
    if (error.code !== "CHAIN_EXPIRED" && error.code !== "CHAIN_REJECTED") throw error;
    const legs = record.effects.map(({ type, payload, before, after }) => ({ type, payload, before, after, run: record.run }));
    if (error.code === "CHAIN_EXPIRED" && fundingTypes.has(record.type) &&
        await fundingAlreadyApplied(legs.length === 1 ? legs[0] : { legs })) {
      signature = toBase58(decode(record.signature, 64, "Solana 서명"));
    } else {
      await atomically(async (store) => {
        const current = await getDemoTransaction(store, record.id);
        if (current?.status === "signed") await writeDemoTransaction(store, { ...current, status: "failed", updated: Date.now() });
      });
      throw new DemoError("Solana 거래가 만료되었거나 거절됐어요. 조건을 확인한 뒤 다시 서명해 주세요.", 409);
    }
  }

  await atomically(async (store) => {
    const current = await getDemoTransaction(store, record.id);
    if (current?.status === "confirmed") return;
    if (current?.status !== "signed") throw new DemoError("현재 거래 결과를 다시 확인해 주세요.", 409);
    await checkLotRevisions(store, record, record.effects);
    for (const [index, effect] of record.effects.entries()) {
      await saveEffect(store, record.run, effect, legacyProof(record, index), signature);
    }
    await writeDemoTransaction(store, { ...current, status: "confirmed", confirmedSignature: signature, updated: Date.now() });
  });
}

async function commitOnchain(body) {
  const { id, signature } = body.payload;
  decode(signature, 64, "Solana 서명");
  if (typeof id !== "string") throw new DemoError("거래 번호를 확인해 주세요.");
  const record = await atomically(async (store) => {
    const current = await getDemoTransaction(store, id);
    if (!current) {
      if (await store.get("SELECT 1 FROM chain_results WHERE id = ? AND key = ?", id, body.key)) return null;
      throw new DemoError("서명 대기 중인 거래를 찾을 수 없어요.", 404);
    }
    if (current.key !== body.key || current.role !== body.role || current.run !== (await readLedger(store)).run || !current.tx) {
      throw new DemoError("이 지갑의 서명 대기 거래가 아닙니다.", 404);
    }
    if (current.status === "failed" || (current.signature && current.signature !== signature)) {
      throw new DemoError("거래 상태가 바뀌었어요. 다시 확인해 주세요.", 409);
    }
    if (current.status === "confirmed") return null;
    checkSignature(body.key, signature, Buffer.from(current.tx.message, "base64"));
    const signed = { ...current, signature, status: "signed", updated: Date.now() };
    await writeDemoTransaction(store, signed);
    return signed;
  });
  if (record) {
    try {
      await reconcile(record);
    } catch (error) {
      if (error instanceof DemoError) throw error;
      console.error("Olaf confirmation pending", error?.name, error?.code);
      throw new DemoError("Solana 거래를 확인 중이에요. 지갑으로 다시 접속해도 확인을 이어갑니다.", 503);
    }
  }
  return responseFor(body);
}

const recoveryChecks = new Map();

async function recoverWallet(body) {
  const snapshot = await responseFor(body);
  if (!snapshot.pendingTransactions.length) return snapshot;
  const pending = await withStore({}, (store) => listDemoTransactions(store, {
    run: snapshot.run, key: body.key, role: body.role, active: true,
  }));
  await Promise.all(pending.filter((record) => record.status === "signed").map(async (record) => {
    if (!recoveryChecks.has(record.id)) {
      const operation = reconcile(record).catch(() => {}).finally(() => recoveryChecks.delete(record.id));
      recoveryChecks.set(record.id, operation);
    }
    await recoveryChecks.get(record.id);
  }));
  return responseFor(body);
}

async function handleAction(body, network) {
  if (body.type === "state" || body.type === "check_chain") return recoverWallet(body);
  if (body.type === "chat") return chat(body);
  if (body.type === "abandon_chain" && network !== "simulation") {
    return atomically(async (store) => {
      const pending = typeof body.payload.id === "string" && await getDemoTransaction(store, body.payload.id);
      if (pending?.key === body.key && pending.role === body.role && pending.status === "prepared") {
        await writeDemoTransaction(store, { ...pending, status: "failed", updated: Date.now() });
      }
      return responseFor(body, null, store);
    });
  }
  if (body.type === "market_price") {
    if (body.role !== "admin") throw new DemoError("시세 조회는 관리자 화면에서 이용해 주세요.", 403);
    const response = await observeInventory(await responseFor(body));
    const spec = composeView(response, body, body.payload.lotId).lot?.spec ?? FIXTURE_SPEC;
    const price = await getMarketPrice({ spec });
    return { ...response, marketPrice: {
      ...price, status: price.status === "fresh" ? "available" : price.status,
      unit: price.unitKg ? `${price.unitKg}kg` : price.unit, message: price.note,
    } };
  }
  if (body.type === "commit_chain") return commitOnchain(body);
  if (["issue_loan_offer", "disburse_loan"].includes(body.type)) {
    throw new DemoError("약정서는 검수 때 자동으로 발행되고, 판매자가 서명하면 대출금이 지급돼요.", 403);
  }
  return executeAction(body, network);
}

export async function handleDemoRequest(body, context = {}) {
  if (!body || !roles.includes(body.role)) throw new DemoError("데모 역할을 선택해 주세요.");
  const { network, walletMode } = runtimeConfig();
  const phantom = walletMode === "phantom";
  if (body.kind === "challenge") {
    decode(body.key, 32, "지갑 주소");
    if (phantom) checkHostedWallet(body.role, body.key);
    const challenge = randomUUID();
    const message = phantom ? hostedConnectMessage(context, body.role, body.key, challenge) : null;
    await atomically(async (store) => {
      await store.run("DELETE FROM challenges WHERE expires <= ?", Date.now());
      await store.run("INSERT INTO challenges(id, role, key, expires) VALUES (?, ?, ?, ?)", challenge, body.role, body.key, Date.now() + timestampWindow);
    });
    return phantom ? { challenge, message } : { challenge };
  }
  if (body.kind === "connect") return registerWallet(body, context);
  await verifyRequest(body, context);
  if (body.type === "disconnect_wallet" && phantom) {
    await atomically((store) => store.run("DELETE FROM wallet_sessions WHERE token_hash = ?", walletSessionHash(context.walletToken)));
    return { disconnected: true, walletCookie: { token: "", maxAge: 0 } };
  }
  await ensureLedger();
  return publicResponse(await handleAction(body, network), body);
}
