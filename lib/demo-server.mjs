import { createPublicKey, randomUUID, verify } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { replyToMessage } from "./agent.mjs";
import { actionMessage, connectMessage, roles } from "./demo-protocol.mjs";
import { applyAction, createInitialState, FIXTURE_SPEC, LedgerError } from "./ledger.mjs";
import { getMarketPrice } from "./market-price.mjs";

const allowedCardTypes = {
  seller: ["request_intake", "report_shipped", "accept_loan_offer", "set_mandate", "repay_for_order"],
  buyer: ["fund_order", "confirm_receipt", "cancel_order"],
};
const timestampWindow = 60_000;
const base58Alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
let database;

export class DemoError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function db() {
  if (database) return database;
  const location = resolve(process.env.OLAF_DB_PATH || ".olaf/demo.sqlite");
  mkdirSync(dirname(location), { recursive: true });
  database = new DatabaseSync(location);
  database.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS ledger (key INTEGER PRIMARY KEY, json TEXT NOT NULL, run TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS wallets (role TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL, address TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, role TEXT, key TEXT, expires INTEGER);
    CREATE TABLE IF NOT EXISTS nonces (id TEXT PRIMARY KEY, expires INTEGER);
    CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL, json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS quotes (
      id TEXT PRIMARY KEY, key TEXT NOT NULL, json TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chain_pending (
      id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chain_results (
      id TEXT PRIMARY KEY, key TEXT NOT NULL, signature TEXT NOT NULL
    );
  `);
  database.prepare("INSERT OR IGNORE INTO ledger(key, json, run) VALUES (1, ?, ?)")
    .run(JSON.stringify(createInitialState()), randomUUID());
  return database;
}

function atomically(callback) {
  const store = db();
  store.exec("BEGIN IMMEDIATE");
  try {
    const result = callback(store);
    store.exec("COMMIT");
    return result;
  } catch (error) {
    store.exec("ROLLBACK");
    throw error;
  }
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
  const bytes = decode(key, 32, "지갑 주소");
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

function readLedger(store = db()) {
  const row = store.prepare("SELECT json, run FROM ledger WHERE key = 1").get();
  const state = JSON.parse(row.json);
  state.wallets = Object.fromEntries(roles.map((role) => [role, null]));
  for (const wallet of store.prepare("SELECT role, address FROM wallets").all()) {
    state.wallets[wallet.role] = wallet.address;
  }
  return { state, run: row.run };
}

function history(role, store = db()) {
  return store.prepare("SELECT json FROM messages WHERE role = ? ORDER BY seq DESC LIMIT 70")
    .all(role).reverse().map(({ json }) => JSON.parse(json));
}

function projection(state, role) {
  if (role === "admin") return state;
  if (role === "seller") {
    return { ...state, balances: { seller: state.balances.seller }, wallets: { seller: state.wallets.seller } };
  }
  return {
    revision: state.revision,
    balances: { buyer: state.balances.buyer },
    wallets: { buyer: state.wallets.buyer },
    lot: state.lot && {
      id: state.lot.id, status: state.lot.status, spec: state.lot.spec, available: state.lot.available,
    },
    slots: state.slots,
    orders: state.orders.map((order) => {
      const { id, quantity, unitPrice, total, slotId, status, escrow, settlementSignature } = order;
      return { id, quantity, unitPrice, total, slotId, status, escrow, settlementSignature };
    }),
    activity: [],
  };
}

function responseFor(role, overrideMode, store = db()) {
  const messages = history(role, store);
  const lastMode = messages.findLast((message) => message.mode)?.mode;
  const { state } = readLedger(store);
  const view = projection(state, role);
  view.chainEnabled = Boolean(process.env.OLAF_CHAIN_RPC);
  return { state: view, messages, mode: overrideMode ?? lastMode ?? "rules" };
}

function registerWallet(body) {
  const { role, key, challenge, signature } = body;
  if (typeof challenge !== "string" || challenge.length > 80) throw new DemoError("연결 요청이 만료됐어요.");
  checkSignature(key, signature, connectMessage(role, key, challenge));
  return atomically((store) => {
    const issued = store.prepare("SELECT * FROM challenges WHERE id = ?").get(challenge);
    if (!issued || issued.role !== role || issued.key !== key || issued.expires <= Date.now()) {
      throw new DemoError("연결 요청이 만료됐어요. 다시 연결해 주세요.", 409);
    }
    const existing = store.prepare("SELECT role, key FROM wallets WHERE role = ? OR key = ?").all(role, key);
    if (existing.some((entry) => entry.role !== role || entry.key !== key)) {
      throw new DemoError("이 역할은 이미 다른 데모 지갑에 연결되어 있어요.", 409);
    }
    const address = addressFor(key);
    store.prepare("INSERT OR IGNORE INTO wallets(role, key, address) VALUES (?, ?, ?)").run(role, key, address);
    store.prepare("DELETE FROM challenges WHERE id = ?").run(challenge);
    return { address };
  });
}

function verifyRequest(body) {
  const { role, key, type, payload, signature, nonce, timestamp } = body;
  if (typeof type !== "string" || !/^[a-z_]{1,40}$/.test(type) || !payload ||
      typeof payload !== "object" || Array.isArray(payload) || typeof nonce !== "string" ||
      !/^[a-f0-9-]{36}$/i.test(nonce) || !Number.isSafeInteger(timestamp) ||
      Math.abs(Date.now() - timestamp) > timestampWindow) {
    throw new DemoError("요청이 만료되었거나 형식이 올바르지 않습니다.");
  }
  if (!db().prepare("SELECT 1 FROM wallets WHERE role = ? AND key = ?").get(role, key)) {
    throw new DemoError("이 역할의 데모 지갑을 먼저 연결해 주세요.", 403);
  }
  checkSignature(key, signature, actionMessage(body));
  if (type !== "state") {
    atomically((store) => {
      store.prepare("DELETE FROM nonces WHERE expires < ?").run(Date.now());
      const change = store.prepare("INSERT OR IGNORE INTO nonces(id, expires) VALUES (?, ?)").run(nonce, timestamp + timestampWindow);
      if (!change.changes) throw new DemoError("이미 제출한 요청입니다. 현재 상태를 다시 확인해 주세요.", 409);
    });
  }
}

async function chat({ role, key, payload }) {
  if (role === "admin") throw new DemoError("관리자는 승인 화면을 이용해 주세요.", 403);
  const text = typeof payload.text === "string" ? payload.text.trim() : "";
  if (!text || text.length > 500) throw new DemoError("메시지를 1~500자로 입력해 주세요.");
  const snapshot = readLedger();
  const result = await replyToMessage({ role, text, state: snapshot.state, history: history(role).slice(-8) });
  return atomically((store) => {
    if (readLedger(store).run !== snapshot.run) throw new DemoError("새 데모가 시작됐어요. 다시 메시지를 보내 주세요.", 409);
    const mode = result.mode === "llm" ? "llm" : "rules";
    const assistant = { id: randomUUID(), from: "assistant", text: result.text, mode };
    const action = result.card?.action;
    if (allowedCardTypes[role].includes(action?.type)) {
      if (action.type === "fund_order") {
        const quote = action.payload?.quote;
        if (!quote?.id || !Number.isSafeInteger(quote.expiresAt) || quote.expiresAt <= Date.now()) {
          throw new DemoError("견적 유효기간이 끝났어요. 다시 검색해 주세요.", 409);
        }
        store.prepare("DELETE FROM quotes WHERE expires < ?").run(Date.now());
        store.prepare("INSERT INTO quotes(id, key, json, expires) VALUES (?, ?, ?, ?)")
          .run(quote.id, key, JSON.stringify(quote), quote.expiresAt);
      }
      assistant.card = result.card;
    }
    const insert = store.prepare("INSERT INTO messages(role, json) VALUES (?, ?)");
    insert.run(role, JSON.stringify({ id: randomUUID(), from: "user", text }));
    insert.run(role, JSON.stringify(assistant));
    return responseFor(role, mode, store);
  });
}

function actionPayload(store, type, key, payload) {
  if (type !== "fund_order") return payload;
  const id = payload.quote?.id;
  if (typeof id !== "string") throw new DemoError("구매자 채팅에서 견적을 받아 주세요.", 409);
  const quote = store.prepare("SELECT json FROM quotes WHERE id = ? AND key = ? AND expires > ?").get(id, key, Date.now());
  if (!quote) throw new DemoError("유효한 견적이 없어요. 구매자 채팅에서 다시 견적을 요청해 주세요.", 409);
  const valid = JSON.parse(quote.json);
  if (Object.keys(valid).some((field) => payload.quote[field] !== valid[field])) {
    throw new DemoError("확인한 견적과 결제 조건이 달라요. 다시 견적을 받아 주세요.", 409);
  }
  return { quote: valid };
}

function ledgerError(error) {
  if (error instanceof LedgerError) throw new DemoError(error.message, error.status);
  throw error;
}

function command({ role, key, type, payload }) {
  try {
    return atomically((store) => {
      if (readPending(store)) throw new DemoError("진행 중인 Solana 거래를 먼저 확인해 주세요.", 409);
      if (type === "reset_demo") {
        if (role !== "admin") throw new DemoError("관리자 데모 지갑에서만 초기화할 수 있어요.", 403);
        if (process.env.OLAF_CHAIN_RPC) throw new DemoError("Solana 모드에서 새 데모를 시작하려면 새 로컬 검증망을 준비해 주세요.", 409);
        store.prepare("UPDATE ledger SET json = ?, run = ? WHERE key = 1")
          .run(JSON.stringify(createInitialState()), randomUUID());
        store.exec("DELETE FROM messages; DELETE FROM quotes;");
        return responseFor(role, null, store);
      }
      const state = applyAction(readLedger(store).state, role, type, actionPayload(store, type, key, payload));
      store.prepare("UPDATE ledger SET json = ? WHERE key = 1").run(JSON.stringify(state));
      return responseFor(role, null, store);
    });
  } catch (error) {
    ledgerError(error);
  }
}

function readPending(store) {
  const row = store.prepare("SELECT json FROM chain_pending WHERE id = 1").get();
  return row ? JSON.parse(row.json) : null;
}

function writePending(store, value) {
  store.prepare("INSERT OR REPLACE INTO chain_pending(id, json) VALUES (1, ?)").run(JSON.stringify(value));
}

function removePending(store) {
  store.prepare("DELETE FROM chain_pending WHERE id = 1").run();
}

function preparedResponse(pending, role, store = db()) {
  return { ...responseFor(role, null, store), transaction: { id: pending.id, message: pending.tx.message } };
}

async function prepareOnchain({ role, key, type, payload }) {
  const adapter = await import("./chain-local.mjs");
  let reservation;
  try {
    reservation = atomically((store) => {
      const current = readPending(store);
      if (current && (current.signature || Date.now() - current.created < 120_000)) {
        if (current.tx && !current.signature && current.key === key && current.type === type &&
            current.request === JSON.stringify(payload)) return current;
        throw new DemoError("진행 중인 Solana 거래가 있어요. 먼저 기존 거래의 결과를 확인해 주세요.", 409);
      }
      const { state: before, run } = readLedger(store);
      const safePayload = actionPayload(store, type, key, payload);
      const after = applyAction(before, role, type, safePayload);
      if (!Object.values(before.wallets).every(Boolean)) {
        throw new DemoError("Solana 모드에서는 도매상, 관리자, 구매자의 테스트 지갑을 먼저 모두 연결해 주세요.", 409);
      }
      const next = {
        id: randomUUID(), role, key, type, request: JSON.stringify(payload), payload: safePayload,
        before, after, run, created: Date.now(),
      };
      writePending(store, next);
      return next;
    });
    if (reservation.tx) return preparedResponse(reservation, role);
    await adapter.bootstrapChain(reservation.before.wallets);
    const tx = await adapter.prepareChainTransaction(reservation);
    if (!tx?.message) throw new DemoError("이 행동은 로컬 Solana 프로그램에 연결되지 않았어요.", 409);
    return atomically((store) => {
      if (readPending(store)?.id !== reservation.id) throw new DemoError("거래 준비 요청이 만료됐어요.", 409);
      writePending(store, { ...reservation, tx });
      return preparedResponse({ ...reservation, tx }, role, store);
    });
  } catch (error) {
    if (reservation) {
      atomically((store) => {
        if (readPending(store)?.id === reservation.id && !readPending(store).signature) removePending(store);
      });
    }
    if (error instanceof DemoError || error instanceof LedgerError) return ledgerError(error);
    console.error("Local Solana prepare failed", error);
    throw new DemoError("Solana 거래를 준비할 수 없어요. 로컬 검증망과 모의 자금을 확인해 주세요.", 503);
  }
}

async function commitOnchain({ role, key, payload }) {
  const { id, signature } = payload;
  decode(signature, 64, "Solana 서명");
  const onchain = atomically((store) => {
    const result = typeof id === "string"
      ? store.prepare("SELECT signature FROM chain_results WHERE id = ? AND key = ?").get(id, key)
      : null;
    if (result) return result;
    const pending = readPending(store);
    if (!pending?.tx || pending.id !== id || pending.key !== key || pending.role !== role) {
      throw new DemoError("해당 지갑의 서명 대기 거래를 찾을 수 없어요.", 404);
    }
    if (pending.signature && pending.signature !== signature) {
      throw new DemoError("이미 처리 중인 거래의 서명과 일치하지 않습니다.", 409);
    }
    checkSignature(key, signature, Buffer.from(pending.tx.message, "base64"));
    writePending(store, { ...pending, signature });
    return { pending };
  });
  if (!onchain.pending) return responseFor(role);
  const { pending } = onchain;
  let confirmed;
  try {
    const adapter = await import("./chain-local.mjs");
    confirmed = await adapter.submitChainTransaction({ ...pending.tx, signature }, addressFor(key));
  } catch (error) {
    if (error.code === "CHAIN_EXPIRED" || error.code === "CHAIN_REJECTED") {
      atomically((store) => {
        if (readPending(store)?.id === id) removePending(store);
      });
      throw new DemoError("Solana에서 거래가 만료되었거나 거절됐어요. 다시 확인하고 서명해 주세요.", 409);
    }
    console.error("Local Solana confirmation pending", error);
    throw new DemoError("Solana 거래 결과를 확인 중이에요. 같은 화면에서 다시 확인해 주세요.", 503);
  }
  const confirmedSignature = typeof confirmed === "string" ? confirmed : confirmed.signature;
  return atomically((store) => {
    if (readPending(store)?.id === id) {
      const { state, run } = readLedger(store);
      if (run !== pending.run || state.revision !== pending.before.revision) {
        throw new DemoError("정산 화면과 Solana 상태를 다시 맞춰야 합니다.", 503);
      }
      const after = pending.after;
      if (pending.tx.details?.receipt && after.lot) after.lot.nftId = pending.tx.details.receipt;
      after.chainProof = { ...pending.tx.details, signature: confirmedSignature };
      if (pending.type === "confirm_receipt") {
        const order = after.orders.find((item) => item.id === pending.payload.orderId);
        if (order) order.settlementSignature = confirmedSignature;
      }
      if (after.activity.length) {
        const latest = after.activity.find((item) => !state.activity.some((old) => old.id === item.id));
        if (latest) latest.signature = confirmedSignature;
      }
      store.prepare("UPDATE ledger SET json = ? WHERE key = 1").run(JSON.stringify(after));
      store.prepare("INSERT INTO chain_results(id, key, signature) VALUES (?, ?, ?)").run(id, key, confirmedSignature);
      removePending(store);
    }
    return responseFor(role, null, store);
  });
}

export async function handleDemoRequest(body) {
  if (!body || !roles.includes(body.role)) throw new DemoError("데모 역할을 선택해 주세요.");
  if (body.kind === "challenge") {
    decode(body.key, 32, "지갑 주소");
    const challenge = randomUUID();
    atomically((store) => {
      store.prepare("DELETE FROM challenges WHERE expires <= ?").run(Date.now());
      store.prepare("INSERT INTO challenges(id, role, key, expires) VALUES (?, ?, ?, ?)")
        .run(challenge, body.role, body.key, Date.now() + timestampWindow);
    });
    return { challenge };
  }
  if (body.kind === "connect") return registerWallet(body);
  if (body.kind !== "action") throw new DemoError("요청 형식을 확인해 주세요.");
  verifyRequest(body);
  if (body.type === "state") return responseFor(body.role);
  if (body.type === "chat") return chat(body);
  if (body.type === "market_price") {
    if (body.role !== "admin") throw new DemoError("시세 조회는 관리자 화면에서 이용해 주세요.", 403);
    const price = await getMarketPrice({ spec: readLedger().state.lot?.spec ?? FIXTURE_SPEC });
    return {
      ...responseFor(body.role),
      marketPrice: {
        ...price,
        status: price.status === "fresh" ? "available" : price.status,
        unit: price.unitKg ? `${price.unitKg}kg` : price.unit,
        message: price.note,
      },
    };
  }
  if (body.type === "commit_chain") return commitOnchain(body);
  if (process.env.OLAF_CHAIN_RPC && !["request_intake", "report_shipped", "reset_demo"].includes(body.type)) {
    return prepareOnchain(body);
  }
  return command(body);
}
