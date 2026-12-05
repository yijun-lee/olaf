import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction,
  TransactionInstruction, sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID,
  createMint, createMintToInstruction, getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
} from "@solana/spl-token";

const PROGRAM = "GsaTewv1Xbpdkw7RUiz3ffvwYtyLycWmXcBF7Y8Hft6w";
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const LAMPORTS = 1_000_000_000;
const roles = ["admin", "seller", "buyer"];
const localActions = new Set(["request_intake", "report_shipped", "reset_demo"]);
const slotNumbers = { friday: 1, monday: 2 };
let bootstrapQueue = Promise.resolve();

function rejectUnless(condition, message) {
  if (!condition) throw new Error(message);
}

function endpoint() {
  rejectUnless(Boolean(process.env.OLAF_CHAIN_RPC && process.env.OLAF_CHAIN_ADMIN_KEYPAIR),
    "로컬 Solana RPC와 테스트 배포 지갑 경로를 지정해 주세요.");
  const url = new URL(process.env.OLAF_CHAIN_RPC);
  rejectUnless(url.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
    !url.username && !url.password && !url.search && !url.hash,
  "Olaf의 체인 연동은 비밀번호가 없는 로컬 HTTP 검증망에서만 실행합니다.");
  return url.href;
}

export function chainEnabled() {
  if (!process.env.OLAF_CHAIN_RPC || !process.env.OLAF_CHAIN_ADMIN_KEYPAIR) return false;
  endpoint();
  return true;
}

const digest = (text) => createHash("sha256").update(text).digest();
const hash = (values) => digest(JSON.stringify(values));
const keyFor = (name) => Buffer.from(name);
const readonly = (pubkey) => ({ pubkey, isSigner: false, isWritable: false });
const writable = (pubkey) => ({ pubkey, isSigner: false, isWritable: true });
const signer = (pubkey, isWritable = false) => ({ pubkey, isSigner: true, isWritable });
const system = readonly(SystemProgram.programId);
const legacyToken = readonly(TOKEN_PROGRAM_ID);
const receiptToken = readonly(TOKEN_2022_PROGRAM_ID);
const associatedToken = readonly(ASSOCIATED_TOKEN_PROGRAM_ID);
const priceSource = (rule) => hash(["olaf-versioned-demo-price", rule.version, rule.source]);

function u16(value) { const bytes = Buffer.alloc(2); bytes.writeUInt16LE(value); return bytes; }
function u32(value) { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value); return bytes; }
function u64(value) { const bytes = Buffer.alloc(8); bytes.writeBigUInt64LE(BigInt(value)); return bytes; }
function i64(value) { const bytes = Buffer.alloc(8); bytes.writeBigInt64LE(BigInt(value)); return bytes; }

function micro(amount) {
  const cents = Math.round(amount * 100);
  rejectUnless(Number.isSafeInteger(cents) && cents >= 0 &&
    Math.abs(cents - amount * 100) < 1e-6, "모의 USDC 금액을 확인해 주세요.");
  return BigInt(cents) * 10_000n;
}

const seconds = (milliseconds) => Math.floor(milliseconds / 1000);

function decodeHash(value) {
  rejectUnless(typeof value === "string" && /^[\da-f]{64}$/i.test(value), "검수 증빙 해시를 확인해 주세요.");
  return Buffer.from(value, "hex");
}

function pricingMatches(data, offset, offer) {
  return data.readBigUInt64LE(offset) === micro(offer.unitPrice) &&
    data.readUInt16LE(offset + 8) === offer.ltvBps &&
    data.readBigUInt64LE(offset + 10) === micro(offer.releaseUnitPrice) &&
    data.readUInt16LE(offset + 18) === offer.releaseBps;
}

function runtime(wallets) {
  const rpc = endpoint();
  const programId = new PublicKey(process.env.OLAF_CHAIN_PROGRAM_ID || process.env.OLAF_PROGRAM || PROGRAM);
  const addresses = Object.fromEntries(roles.map((role) => {
    rejectUnless(wallets?.[role], "세 역할의 데모 지갑을 모두 연결해 주세요.");
    return [role, new PublicKey(wallets[role])];
  }));
  rejectUnless(new Set(Object.values(addresses).map((address) => address.toBase58())).size === roles.length,
    "세 역할에 서로 다른 데모 지갑을 연결해 주세요.");
  const pda = (name, ...seeds) => PublicKey.findProgramAddressSync([keyFor(name), ...seeds], programId)[0];
  const config = pda("config");
  return {
    rpc, programId, addresses, pda, config, vault: pda("vault", config.toBuffer()),
    connection: new Connection(rpc, "confirmed"),
  };
}

function instruction(programId, name, keys, ...args) {
  return new TransactionInstruction({
    programId, keys, data: Buffer.concat([digest(`global:${name}`).subarray(0, 8), ...args]),
  });
}

function assertProgramAccount(info, programId, name) {
  rejectUnless(info && info.owner.equals(programId) &&
    info.data.subarray(0, 8).equals(digest(`account:${name}`).subarray(0, 8)),
  `Solana에서 Olaf ${name} 계정을 확인할 수 없어요.`);
  return info.data;
}

async function initialized(rt) {
  const info = await rt.connection.getAccountInfo(rt.config);
  if (!info) return null;
  const config = assertProgramAccount(info, rt.programId, "Config");
  rejectUnless(config.length === 73, "지원하지 않는 Olaf 설정 계정입니다.");
  rejectUnless(new PublicKey(config.subarray(8, 40)).equals(rt.addresses.admin),
    "이 검증망은 다른 관리자 지갑에 연결되어 있어요. 새 로컬 검증망을 사용해 주세요.");
  const mint = new PublicKey(config.subarray(40, 72));
  const sellerTokens = getAssociatedTokenAddressSync(mint, rt.addresses.seller);
  const buyerTokens = getAssociatedTokenAddressSync(mint, rt.addresses.buyer);
  const accounts = await rt.connection.getMultipleAccountsInfo([rt.vault, sellerTokens, buyerTokens]);
  rejectUnless(accounts.every((account) => account?.owner.equals(TOKEN_PROGRAM_ID)),
    "로컬 테스트 금고 또는 판매자·구매자 토큰 계정이 없어요. 새 검증망에서 다시 시작해 주세요.");
  return { ...rt, mint, sellerTokens, buyerTokens };
}

function setupWallet() {
  const secret = JSON.parse(readFileSync(process.env.OLAF_CHAIN_ADMIN_KEYPAIR, "utf8"));
  rejectUnless(Array.isArray(secret) && secret.length === 64 &&
    secret.every((value) => Number.isInteger(value) && value >= 0 && value <= 255),
  "테스트 배포 지갑 파일 형식을 확인해 주세요.");
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

async function doBootstrap(wallets) {
  const rt = runtime(wallets);
  const existing = await initialized(rt);
  if (existing) return existing;
  const { connection, addresses, programId, config, vault } = rt;
  const program = await connection.getAccountInfo(programId);
  rejectUnless(program?.executable && program.owner.equals(UPGRADEABLE_LOADER),
    "이 검증망에 Olaf 프로그램이 로드되어 있지 않아요.");
  const payer = setupWallet();
  const programData = PublicKey.findProgramAddressSync([programId.toBuffer()], UPGRADEABLE_LOADER)[0];
  const loadedProgramData = await connection.getAccountInfo(programData);
  rejectUnless(loadedProgramData?.owner.equals(UPGRADEABLE_LOADER) &&
    loadedProgramData.data.length >= 45 && loadedProgramData.data.readUInt32LE(0) === 3 &&
    loadedProgramData.data[12] === 1 &&
    new PublicKey(loadedProgramData.data.subarray(13, 45)).equals(payer.publicKey),
  "로컬 테스트 배포 지갑 파일이 프로그램의 업그레이드 권한과 일치해야 합니다.");

  const payerBalance = await connection.getBalance(payer.publicKey);
  if (payerBalance < 8 * LAMPORTS) {
    const id = await connection.requestAirdrop(payer.publicKey, 8 * LAMPORTS - payerBalance);
    const result = await connection.confirmTransaction({ signature: id, ...(await connection.getLatestBlockhash()) }, "confirmed");
    rejectUnless(!result.value.err, "로컬 테스트 SOL을 준비하지 못했습니다.");
  }

  const seed = new Transaction();
  for (const address of Object.values(addresses)) {
    const balance = await connection.getBalance(address);
    if (balance < LAMPORTS) seed.add(SystemProgram.transfer({
      fromPubkey: payer.publicKey, toPubkey: address, lamports: 2 * LAMPORTS - balance,
    }));
  }
  if (seed.instructions.length) await sendAndConfirmTransaction(connection, seed, [payer]);

  const mint = await createMint(connection, payer, payer.publicKey, null, 6);
  const sellerTokens = (await getOrCreateAssociatedTokenAccount(connection, payer, mint, addresses.seller)).address;
  const buyerTokens = (await getOrCreateAssociatedTokenAccount(connection, payer, mint, addresses.buyer)).address;
  const begin = new Transaction().add(
    instruction(programId, "initialize", [
      signer(payer.publicKey, true), readonly(mint), readonly(programId), readonly(programData),
      writable(config), writable(vault), legacyToken, system,
    ], addresses.admin.toBuffer()),
    createMintToInstruction(mint, vault, payer.publicKey, micro(1_000)),
    createMintToInstruction(mint, buyerTokens, payer.publicKey, micro(200)),
  );
  await sendAndConfirmTransaction(connection, begin, [payer], { commitment: "confirmed" });
  return { ...rt, mint, sellerTokens, buyerTokens };
}

function bootstrapped(wallets) {
  const next = bootstrapQueue.catch(() => undefined).then(() => doBootstrap(wallets));
  bootstrapQueue = next;
  return next;
}

function publicChain(rt) {
  return {
    rpc: rt.rpc, programId: rt.programId.toBase58(), mint: rt.mint.toBase58(),
    config: rt.config.toBase58(), vault: rt.vault.toBase58(),
    sellerTokens: rt.sellerTokens.toBase58(), buyerTokens: rt.buyerTokens.toBase58(),
  };
}

export async function bootstrapChain(wallets) {
  return publicChain(await bootstrapped(wallets));
}

function slotSchedule() {
  const seoulOffset = 9 * 3_600_000;
  const day = 86_400_000;
  const local = new Date(Date.now() + seoulOffset);
  const offset = (5 - local.getUTCDay() + 7) % 7;
  let friday = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 9) +
    offset * day - seoulOffset;
  if (friday < Date.now() + 60 * 60 * 1000) friday += 7 * day;
  return { friday: seconds(friday), monday: seconds(friday + 3 * day) };
}

function publicLot(rt, lot, receipt, offer, order, escrow) {
  return {
    ...publicChain(rt),
    lot: lot.toBase58(),
    receipt: receipt.toBase58(),
    ...(offer ? { offer: offer.toBase58() } : {}),
    ...(order ? { order: order.toBase58(), escrow: escrow.toBase58() } : {}),
  };
}

async function prepareInstructions({ role, type, payload, before, after, run }, rt) {
  const { programId, addresses: { admin, seller, buyer }, config, vault, mint, sellerTokens, buyerTokens, pda } = rt;
  const asset = after.lot ?? before.lot;
  rejectUnless(typeof run === "string" && run && asset, "현재 데모 로트와 입고번호를 확인할 수 없어요.");
  const intakeId = hash(["olaf-browser-intake-v1", run, asset.id]);
  const specification = hash(["olaf-browser-spec-v1", asset.spec.name, asset.spec.origin, asset.spec.size, asset.spec.boxKg]);
  const lot = pda("lot", intakeId);
  const loan = pda("loan", lot.toBuffer());
  const receipt = pda("receipt", lot.toBuffer());
  const rule = pda("price", specification);
  const mandate = pda("mandate", lot.toBuffer());
  const offerData = after.offer ?? before.offer;
  const offer = offerData ? pda("offer", lot.toBuffer(), u32(offerData.version)) : null;
  const make = (name, keys, ...args) => instruction(programId, name, keys, ...args);
  const doOne = (ix) => ({ instructions: [ix], details: publicLot(rt, lot, receipt, offer) });
  const withSlot = (slotId) => {
    rejectUnless(Object.hasOwn(slotNumbers, slotId), "픽업 일정을 확인해 주세요.");
    const number = slotNumbers[slotId];
    return { number, address: pda("slot", lot.toBuffer(), u64(number)) };
  };
  const payAccounts = [
    signer(seller), readonly(config), readonly(lot), writable(loan), readonly(mint),
    writable(vault), writable(sellerTokens), legacyToken,
  ];

  switch (type) {
    case "verify_intake_and_mint": {
      rejectUnless(role === "admin", "관리자와 검수한 로트를 확인해 주세요.");
      const receiptAta = getAssociatedTokenAddressSync(receipt, seller, false, TOKEN_2022_PROGRAM_ID);
      const create = make("verify_intake_and_mint", [
        signer(admin, true), readonly(config), readonly(seller), writable(lot), writable(loan), writable(receipt),
        writable(receiptAta), receiptToken, associatedToken, system,
      ], intakeId, hash(["olaf-warehouse", before.intake.warehouseId]), specification,
      decodeHash(asset.evidenceHash), u32(asset.initial));
      const schedule = slotSchedule();
      const slots = after.slots.map(({ id, capacity }) => {
        const slot = withSlot(id);
        return make("set_pickup_slot", [signer(admin, true), readonly(config), readonly(lot), writable(slot.address), system],
          u64(slot.number), u32(Math.min(capacity, asset.initial)), i64(schedule[id]));
      });
      return { instructions: [create, ...slots], details: publicLot(rt, lot, receipt, offer) };
    }
    case "issue_loan_offer": {
      rejectUnless(role === "admin" && offerData, "관리자의 대출 조건을 확인해 주세요.");
      const pricing = [
        u64(micro(offerData.unitPrice)), u16(offerData.ltvBps),
        u64(micro(offerData.releaseUnitPrice)), u16(offerData.releaseBps),
      ];
      const instructions = [];
      const source = priceSource(before.priceRule);
      const existingRule = await rt.connection.getAccountInfo(rule);
      if (existingRule) {
        const data = assertProgramAccount(existingRule, programId, "PriceRule");
        rejectUnless(data.length === 104 && data.subarray(8, 40).equals(specification) &&
          data.subarray(40, 72).equals(source) && data.readUInt32LE(72) === offerData.priceVersion &&
          pricingMatches(data, 76, offerData), "기존 온체인 단가표가 이 제안의 단가표와 일치하지 않아요.");
      } else {
        instructions.push(make("publish_price_rule", [signer(admin, true), readonly(config), writable(rule), system],
          specification, source, ...pricing, i64(seconds(before.priceRule.expiresAt))));
      }
      instructions.push(make("issue_loan_offer", [
        signer(admin, true), readonly(config), writable(lot), readonly(rule), readonly(loan), writable(offer), system,
      ], u32(offerData.version), u64(micro(offerData.amount)), i64(seconds(offerData.expiresAt))));
      return { instructions, details: publicLot(rt, lot, receipt, offer) };
    }
    case "accept_loan_offer": {
      rejectUnless(role === "seller" && offerData, "판매자와 수락할 대출 조건을 확인해 주세요.");
      const data = assertProgramAccount(await rt.connection.getAccountInfo(offer), programId, "LoanOffer");
      const termKeys = [programId, lot, seller, mint, vault];
      rejectUnless(data.length === 313 &&
        termKeys.every((key, index) => data.subarray(8 + index * 32, 40 + index * 32).equals(key.toBuffer())) &&
        data.subarray(168, 200).equals(decodeHash(asset.evidenceHash)) &&
        data.subarray(200, 232).equals(priceSource(before.priceRule)) &&
        data.readUInt32LE(232) === offerData.version && data.readUInt32LE(236) === offerData.priceVersion &&
        data.readUInt32LE(240) === offerData.quantity && data.readBigUInt64LE(244) === micro(offerData.amount) &&
        pricingMatches(data, 252, offerData) && data.readBigInt64LE(272) === BigInt(seconds(offerData.expiresAt)),
      "화면의 대출 조건과 온체인 조건이 일치하지 않아요.");
      return doOne(make("accept_loan_offer", [signer(seller), readonly(lot), readonly(rule), writable(offer)],
        data.subarray(-33, -1)));
    }
    case "disburse_loan":
      rejectUnless(role === "admin" && offerData, "관리자와 지급할 대출 조건을 확인해 주세요.");
      return doOne(make("disburse_loan", [
        signer(admin), readonly(config), readonly(lot), readonly(rule), readonly(offer), writable(loan),
        readonly(mint), readonly(receipt), writable(vault), writable(sellerTokens), legacyToken,
      ]));
    case "set_mandate": {
      rejectUnless(role === "seller" && after.mandate, "판매자의 위탁 조건을 확인해 주세요.");
      const limit = after.mandate;
      return doOne(make("set_mandate", [signer(seller, true), readonly(lot), writable(mandate), system],
        u32(limit.max), u64(micro(limit.floor)), u64(micro(Math.max(limit.floor, 1.2))),
        u64(micro(Math.max(limit.floor, 1.1))), u32(80), i64(seconds(limit.expiresAt))));
    }
    case "repay_all": {
      rejectUnless(role === "seller" && before.loan, "판매자의 대출 잔액을 확인해 주세요.");
      return doOne(make("repay_all", payAccounts, u64(micro(before.loan.balance))));
    }
  }

  const id = type === "fund_order" ? payload.quote?.id : payload.orderId;
  const currentOrder = (type === "fund_order" ? after : before).orders.find((entry) => entry.id === id);
  rejectUnless(currentOrder, "이 데모에서 확정한 주문을 확인할 수 없어요.");
  const orderId = hash(["olaf-browser-order-v1", run, id]);
  const order = pda("order", lot.toBuffer(), buyer.toBuffer(), orderId);
  const escrow = pda("escrow", order.toBuffer());
  const slot = withSlot(currentOrder.slotId).address;
  let ix;

  switch (type) {
    case "fund_order": {
      rejectUnless(role === "buyer", "구매자의 주문 예치만 준비할 수 있어요.");
      const data = assertProgramAccount(await rt.connection.getAccountInfo(slot), programId, "Slot");
      rejectUnless(data.length === 64, "지원하지 않는 픽업 슬롯 계정입니다.");
      const deadline = Math.min(seconds(payload.quote.expiresAt), seconds(before.mandate.expiresAt));
      ix = make("fund_order", [
        signer(buyer, true), readonly(config), writable(lot), readonly(mandate), writable(slot),
        writable(order), writable(escrow), writable(buyerTokens), readonly(mint), legacyToken, system,
      ], orderId, u32(currentOrder.quantity), u32(currentOrder.mandateVersion),
      u64(micro(currentOrder.unitPrice)), i64(data.readBigInt64LE(56)), i64(deadline));
      break;
    }
    case "repay_for_order":
      rejectUnless(role === "seller", "도매상의 지갑에서만 상환할 수 있어요.");
      ix = make("repay_for_order", [...payAccounts, writable(order)],
        u64(micro(before.balances.seller) - micro(after.balances.seller)));
      break;
    case "approve_release":
      rejectUnless(role === "admin", "관리자만 출고를 승인할 수 있어요.");
      ix = make("approve_release", [signer(admin), readonly(config), writable(lot), writable(loan), writable(order)]);
      break;
    case "record_handover":
      rejectUnless(role === "admin", "관리자만 실물 인도를 기록할 수 있어요.");
      ix = make("record_handover", [
        signer(admin), readonly(config), writable(lot), writable(order), writable(receipt), receiptToken,
      ]);
      break;
    case "confirm_receipt":
      rejectUnless(role === "buyer", "이 주문의 구매자만 인수를 확인할 수 있어요.");
      ix = make("confirm_receipt", [
        signer(buyer), readonly(config), writable(order), readonly(mint), writable(escrow), writable(sellerTokens), legacyToken,
      ]);
      break;
    case "cancel_order":
      rejectUnless(role === "buyer", "이 주문의 구매자만 취소할 수 있어요.");
      ix = make("cancel_before_release", [
        signer(buyer), readonly(config), writable(lot), writable(loan), writable(slot), writable(order),
        readonly(mint), writable(escrow), writable(buyerTokens), legacyToken,
      ]);
      break;
    default:
      throw new Error("이 데모 동작은 Solana 거래에 연결되어 있지 않아요.");
  }
  return { instructions: [ix], details: publicLot(rt, lot, receipt, offer, order, escrow) };
}

async function preflight(rpc, unsigned) {
  const res = await fetch(rpc, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "simulateTransaction",
      params: [unsigned, { encoding: "base64", sigVerify: false, commitment: "confirmed" }],
    }),
    signal: AbortSignal.timeout(10_000),
  });
  rejectUnless(res.ok, "로컬 Solana 거래 사전 실행에 연결하지 못했어요.");
  const result = await res.json();
  if (result.error || result.result?.value?.err || !result.result?.value) {
    const reason = result.result?.value?.logs?.find((line) => line.includes("Error Code:"));
    throw new Error(reason || result.error?.message || "Solana가 거래를 사전 실행에서 거절했어요.");
  }
}

export async function prepareChainTransaction(args) {
  if (localActions.has(args.type)) return null;
  const rt = await bootstrapped(args.before.wallets);
  const actor = rt.addresses[args.role];
  rejectUnless(actor, "거래에 서명할 역할을 확인해 주세요.");
  const { instructions, details } = await prepareInstructions(args, rt);
  const { blockhash, lastValidBlockHeight } = await rt.connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: actor, blockhash, lastValidBlockHeight }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }),
    ...instructions,
  );
  const unsigned = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  await preflight(rt.rpc, unsigned);
  return { unsigned, message: tx.serializeMessage().toString("base64"), blockhash, lastValidBlockHeight, details };
}

export async function submitChainTransaction({ unsigned, signature, blockhash, lastValidBlockHeight }, address) {
  const bytes = Buffer.from(signature, "base64");
  rejectUnless(bytes.length === 64 && bytes.toString("base64") === signature, "Solana 지갑 서명 형식을 확인해 주세요.");
  const tx = Transaction.from(Buffer.from(unsigned, "base64"));
  const actor = new PublicKey(address);
  rejectUnless(tx.feePayer?.equals(actor) && tx.signatures.length === 1 &&
    tx.signatures[0].publicKey.equals(actor) && tx.recentBlockhash === blockhash &&
    Number.isSafeInteger(lastValidBlockHeight) && lastValidBlockHeight > 0,
  "서명한 지갑 또는 거래의 블록이 준비된 요청과 다릅니다.");
  tx.addSignature(actor, bytes);
  rejectUnless(tx.verifySignatures(), "현재 거래에 서명한 지갑을 확인할 수 없습니다.");
  const connection = new Connection(endpoint(), "confirmed");
  const txid = await connection.sendRawTransaction(tx.serialize(), { preflightCommitment: "confirmed", maxRetries: 3 });
  const confirmation = await connection.confirmTransaction({ signature: txid, blockhash, lastValidBlockHeight }, "confirmed");
  rejectUnless(confirmation.value.err === null, "Solana에서 거래가 실패했습니다.");
  return txid;
}
