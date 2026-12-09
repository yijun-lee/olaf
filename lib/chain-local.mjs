import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, SystemProgram, Transaction,
  TransactionInstruction, sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createMint, createMintToInstruction, getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount, unpackAccount, unpackMint,
} from "@solana/spl-token";
import { DEVNET_USDC_MINT } from "./demo-protocol.mjs";

export { DEVNET_USDC_MINT };

const PROGRAM = "GsaTewv1Xbpdkw7RUiz3ffvwYtyLycWmXcBF7Y8Hft6w";
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const SYSVAR_OWNER = new PublicKey("Sysvar1111111111111111111111111111111111111");
const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const LAMPORTS = 1_000_000_000;
const QUOTE_HORIZON_SECONDS = 60 * 60;
const RELEASE_GRACE = 2 * 60 * 60 * 1000;
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const roles = ["admin", "seller", "buyer"];
const localActions = new Set(["request_intake", "report_shipped", "reset_demo"]);
const slotNumbers = { friday: 1, monday: 2 };
let bootstrapQueue = Promise.resolve();

function rejectUnless(condition, message) {
  if (!condition) throw new Error(message);
}

export function chainRpcUrl(value, cluster) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("OLAF_CHAIN_RPC에 올바른 Solana RPC 주소를 지정해 주세요.");
  }
  rejectUnless(!url.username && !url.password && !url.hash, "RPC 주소의 사용자 정보와 프래그먼트를 제거해 주세요.");
  if (cluster === "devnet") {
    rejectUnless(url.protocol === "https:", "Solana Devnet은 HTTPS RPC 주소를 사용해야 합니다.");
  } else {
    rejectUnless(url.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && !url.search,
    "로컬 검증망은 127.0.0.1, localhost 또는 [::1]의 HTTP RPC 주소를 사용해야 합니다.");
  }
  return url.href;
}

export function chainPublicKey(value, label) {
  let key;
  try {
    key = new PublicKey(value);
  } catch {
    throw new Error(`${label}에 유효한 Solana 공개 주소를 지정해 주세요.`);
  }
  rejectUnless(typeof value === "string" && value === key.toBase58() && !key.equals(PublicKey.default),
    `${label}에 유효한 Solana 공개 주소를 지정해 주세요.`);
  return key;
}

function signingWallet(value, label) {
  const address = chainPublicKey(value, label);
  rejectUnless(PublicKey.isOnCurve(address.toBytes()), `${label}에 서명 가능한 지갑 주소를 지정해 주세요.`);
  return address;
}

function optionalSigningWallet(value, label) {
  return typeof value === "string" && value.trim() ? signingWallet(value.trim(), label) : null;
}

function distinctWallets(addresses, message) {
  const present = Object.values(addresses).filter(Boolean);
  rejectUnless(new Set(present.map((address) => address.toBase58())).size === present.length, message);
  return addresses;
}

export function chainWallets(wallets, { optional = [] } = {}) {
  const maybeMissing = new Set(optional);
  const addresses = Object.fromEntries(roles.map((role) =>
    [role, maybeMissing.has(role)
      ? optionalSigningWallet(wallets?.[role], `OLAF_${role.toUpperCase()}_WALLET`)
      : signingWallet(wallets?.[role], `OLAF_${role.toUpperCase()}_WALLET`)]));
  return distinctWallets(addresses, "세 역할에 서로 다른 데모 지갑을 연결해 주세요.");
}

export function chainConfig(env = process.env) {
  const phantom = env.VERCEL === "1" || env.OLAF_WALLET_MODE === "phantom";
  if (!env.OLAF_SOLANA_CLUSTER && !env.OLAF_CHAIN_RPC && !env.OLAF_CHAIN_ADMIN_KEYPAIR && !phantom) return null;
  const cluster = env.OLAF_SOLANA_CLUSTER || "local-validator";
  rejectUnless(cluster === "local-validator" || cluster === "devnet",
    "OLAF_SOLANA_CLUSTER는 devnet 또는 local-validator여야 합니다.");
  rejectUnless(!phantom || cluster === "devnet",
    "배포 환경과 Phantom 지갑 모드에는 OLAF_SOLANA_CLUSTER=devnet이 필요합니다.");
  const rpc = chainRpcUrl(env.OLAF_CHAIN_RPC, cluster);
  if (cluster === "devnet") {
    const programId = chainPublicKey(env.OLAF_CHAIN_PROGRAM_ID, "OLAF_CHAIN_PROGRAM_ID");
    const mint = chainPublicKey(env.OLAF_CHAIN_MINT, "OLAF_CHAIN_MINT");
    const admin = signingWallet(env.OLAF_ADMIN_WALLET, "OLAF_ADMIN_WALLET");
    const sellerSetting = env.OLAF_SELLER_WALLETS?.trim() || env.OLAF_SELLER_WALLET?.trim();
    const sellerWallets = sellerSetting
      ? sellerSetting.split(",").map((address) => signingWallet(address.trim(), env.OLAF_SELLER_WALLETS ? "OLAF_SELLER_WALLETS" : "OLAF_SELLER_WALLET").toBase58())
      : [];
    const buyer = optionalSigningWallet(env.OLAF_BUYER_WALLET, "OLAF_BUYER_WALLET");
    const openHosted = !sellerSetting && !buyer;
    rejectUnless(openHosted || (sellerWallets.length > 0 && buyer),
      "판매자·구매자 지갑을 함께 지정하거나 둘 다 비워 호스티드 Devnet 모드를 사용해 주세요.");
    const wallets = { admin: admin.toBase58(), seller: sellerWallets[0] ?? null, buyer: buyer?.toBase58() ?? null };
    rejectUnless(new Set([wallets.admin, wallets.buyer, ...sellerWallets].filter(Boolean)).size ===
      sellerWallets.length + 1 + Number(Boolean(wallets.buyer)),
      "판매자 목록과 관리자·구매자에 서로 다른 지갑을 지정해 주세요.");
    return { cluster, rpc, programId, mint, wallets, sellerWallets };
  }
  rejectUnless(env.OLAF_CHAIN_ADMIN_KEYPAIR, "로컬 테스트 배포 지갑 파일 경로를 지정해 주세요.");
  const programId = chainPublicKey(env.OLAF_CHAIN_PROGRAM_ID || env.OLAF_PROGRAM || PROGRAM, "OLAF_CHAIN_PROGRAM_ID");
  return { cluster, rpc, programId, payerPath: env.OLAF_CHAIN_ADMIN_KEYPAIR };
}

export function chainEnabled() {
  return Boolean(chainConfig());
}

export function chainConnection(rpc) {
  return new Connection(rpc, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
    fetch: async (input, init) => {
      const response = await fetch(input, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`Solana RPC 연결 오류 (HTTP ${response.status})`);
      return response;
    },
  });
}

export async function assertDevnetGenesis(connection) {
  let genesis;
  try {
    genesis = await connection.getGenesisHash();
  } catch {
    throw new Error("Solana Devnet RPC에 연결하지 못했어요.");
  }
  rejectUnless(genesis === DEVNET_GENESIS_HASH, "이 Solana RPC는 Devnet에 연결되어 있지 않아요.");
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

function receiptField(value) {
  const bytes = Buffer.from(value, "utf8");
  rejectUnless(value.trim() && bytes.length <= 120, "보관증에 기록할 규격을 확인해 주세요.");
  return Buffer.concat([u32(bytes.length), bytes]);
}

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

export function chainProgramAccounts(programId) {
  const pda = (name, ...seeds) => PublicKey.findProgramAddressSync([keyFor(name), ...seeds], programId)[0];
  const config = pda("config");
  const programData = PublicKey.findProgramAddressSync([programId.toBuffer()], UPGRADEABLE_LOADER)[0];
  return { pda, config, vault: pda("vault", config.toBuffer()), programData };
}

function runtime(wallets) {
  const selected = chainConfig();
  rejectUnless(selected, "Solana RPC를 설정해 주세요.");
  const { cluster, rpc, programId, mint: expectedMint, payerPath } = selected;
  const addresses = chainWallets(wallets, {
    optional: cluster === "devnet"
      ? [...(!selected.sellerWallets.length ? ["seller"] : []), ...(!selected.wallets.buyer ? ["buyer"] : [])]
      : [],
  });
  if (cluster === "devnet") {
    rejectUnless(addresses.admin.toBase58() === selected.wallets.admin &&
      (!selected.wallets.buyer || addresses.buyer?.toBase58() === selected.wallets.buyer) &&
      (!selected.sellerWallets.length || selected.sellerWallets.includes(addresses.seller?.toBase58())),
      "연결한 지갑이 Devnet 데모에 등록된 역할 지갑과 다릅니다.");
  }
  return { cluster, rpc, programId, expectedMint, payerPath, addresses, ...chainProgramAccounts(programId),
    connection: chainConnection(rpc) };
}

function instruction(programId, name, keys, ...args) {
  return new TransactionInstruction({
    programId, keys, data: Buffer.concat([digest(`global:${name}`).subarray(0, 8), ...args]),
  });
}

export function initializeOlafInstruction({ programId, programData, config, vault, addresses }, mint, authority) {
  return instruction(programId, "initialize", [
    signer(authority, true), readonly(mint), readonly(programId), readonly(programData),
    writable(config), writable(vault), legacyToken, system,
  ], addresses.admin.toBuffer());
}

function assertProgramAccount(info, programId, name) {
  rejectUnless(info && info.owner.equals(programId) &&
    info.data.subarray(0, 8).equals(digest(`account:${name}`).subarray(0, 8)),
  `Solana에서 Olaf ${name} 계정을 확인할 수 없어요.`);
  return info.data;
}

async function initialized(rt, { allowMissingSeller = false, allowMissingBuyer = false } = {}) {
  const info = await rt.connection.getAccountInfo(rt.config);
  if (!info) return null;
  const config = assertProgramAccount(info, rt.programId, "Config");
  rejectUnless(config.length === 73, "지원하지 않는 Olaf 설정 계정입니다.");
  rejectUnless(new PublicKey(config.subarray(8, 40)).equals(rt.addresses.admin),
    "온체인 Olaf 설정에 등록된 관리자 지갑과 다릅니다.");
  const mint = new PublicKey(config.subarray(40, 72));
  rejectUnless(!rt.expectedMint || mint.equals(rt.expectedMint), "온체인 Olaf 설정에 등록된 토큰 민트와 다릅니다.");
  rejectUnless(rt.addresses.seller || allowMissingSeller, "판매자 지갑을 먼저 연결해 주세요.");
  rejectUnless(rt.addresses.buyer || allowMissingBuyer, "구매자 지갑을 먼저 연결해 주세요.");
  const sellerTokens = rt.addresses.seller ? getAssociatedTokenAddressSync(mint, rt.addresses.seller) : null;
  const buyerTokens = rt.addresses.buyer ? getAssociatedTokenAddressSync(mint, rt.addresses.buyer) : null;
  const tokenKeys = [mint, rt.vault];
  if (sellerTokens) tokenKeys.push(sellerTokens);
  if (buyerTokens) tokenKeys.push(buyerTokens);
  const infos = await rt.connection.getMultipleAccountsInfo(tokenKeys);
  const mintInfo = infos[0];
  const vaultInfo = infos[1];
  const sellerInfo = sellerTokens ? infos[2] : null;
  const buyerInfo = buyerTokens ? infos[sellerTokens ? 3 : 2] : null;
  validatePaymentMint(mint, mintInfo);
  const tokenAccounts = [[rt.vault, vaultInfo, rt.config]];
  if (buyerTokens && (buyerInfo || !allowMissingBuyer)) tokenAccounts.push([buyerTokens, buyerInfo, rt.addresses.buyer]);
  if (sellerTokens && (sellerInfo || !allowMissingSeller)) tokenAccounts.push([sellerTokens, sellerInfo, rt.addresses.seller]);
  for (const [address, info, owner] of tokenAccounts) {
    rejectUnless(info?.owner.equals(TOKEN_PROGRAM_ID),
      "Olaf 금고 또는 판매자·구매자 토큰 계정을 확인할 수 없어요.");
    const account = unpackAccount(address, info, TOKEN_PROGRAM_ID);
    rejectUnless(account.isInitialized && !account.isFrozen && account.mint.equals(mint) && account.owner.equals(owner),
      "Olaf 데모의 토큰 계정 소유자 또는 민트가 일치하지 않아요.");
  }
  const sellerAccount = sellerInfo?.owner.equals(TOKEN_PROGRAM_ID)
    ? unpackAccount(sellerTokens, sellerInfo, TOKEN_PROGRAM_ID)
    : null;
  const buyerAccount = buyerInfo?.owner.equals(TOKEN_PROGRAM_ID)
    ? unpackAccount(buyerTokens, buyerInfo, TOKEN_PROGRAM_ID)
    : null;
  return {
    ...rt,
    mint,
    sellerTokens: sellerInfo ? sellerTokens : null,
    buyerTokens: buyerInfo ? buyerTokens : null,
    sellerBalance: sellerAccount?.amount ?? 0n,
    buyerBalance: buyerAccount?.amount ?? 0n,
  };
}

export async function readDevnetDeployment(rt, { allowMissingSeller = false, allowMissingBuyer = false } = {}) {
  await assertDevnetGenesis(rt.connection);
  const program = await rt.connection.getAccountInfo(rt.programId);
  rejectUnless(program?.executable && program.owner.equals(UPGRADEABLE_LOADER),
    "Devnet에 지정한 Olaf 프로그램이 배포되어 있지 않아요.");
  return initialized(rt, { allowMissingSeller, allowMissingBuyer });
}

function paymentUnits(amount) {
  const capped = amount > micro(1_000_000) ? micro(1_000_000) : amount;
  return Number(capped / 10_000n) / 100;
}

function validatePaymentMint(address, info) {
  rejectUnless(info?.owner.equals(TOKEN_PROGRAM_ID), "Olaf 데모 민트를 확인할 수 없어요.");
  const mint = unpackMint(address, info, TOKEN_PROGRAM_ID);
  rejectUnless(mint.isInitialized && mint.decimals === 6 &&
    (mint.freezeAuthority === null || address.toBase58() === DEVNET_USDC_MINT),
  "Devnet USDC 또는 동결 권한이 없는 소수점 여섯 자리 SPL 토큰이 필요합니다.");
}

export async function readDevnetVaultBalance() {
  const selected = chainConfig();
  rejectUnless(selected?.cluster === "devnet" && selected.mint.toBase58() === DEVNET_USDC_MINT,
    "Circle Devnet USDC 금고 설정을 확인해 주세요.");
  const connection = chainConnection(selected.rpc);
  await assertDevnetGenesis(connection);
  const { config, vault } = chainProgramAccounts(selected.programId);
  const account = unpackAccount(vault, await connection.getAccountInfo(vault), TOKEN_PROGRAM_ID);
  rejectUnless(account.isInitialized && !account.isFrozen && account.mint.equals(selected.mint) && account.owner.equals(config),
    "Olaf Devnet USDC 금고를 확인할 수 없어요.");
  return paymentUnits(account.amount);
}

export async function readDevnetPaymentBalance(address) {
  const selected = chainConfig();
  rejectUnless(selected?.cluster === "devnet", "Solana Devnet 결제 토큰 설정을 확인해 주세요.");
  const owner = signingWallet(address, "결제 지갑");
  const connection = chainConnection(selected.rpc);
  await assertDevnetGenesis(connection);
  const tokenAddress = getAssociatedTokenAddressSync(selected.mint, owner);
  let mintInfo;
  let tokenInfo;
  try {
    [mintInfo, tokenInfo] = await connection.getMultipleAccountsInfo([selected.mint, tokenAddress]);
  } catch {
    throw Object.assign(new Error("Solana 결제 잔액을 확인하지 못했어요."), { code: "CHAIN_PAYMENT_UNAVAILABLE" });
  }
  validatePaymentMint(selected.mint, mintInfo);
  if (!tokenInfo) return 0;
  rejectUnless(tokenInfo.owner.equals(TOKEN_PROGRAM_ID), "Olaf 데모 결제 토큰 계정을 확인할 수 없어요.");
  const account = unpackAccount(tokenAddress, tokenInfo, TOKEN_PROGRAM_ID);
  rejectUnless(account.isInitialized && !account.isFrozen && account.mint.equals(selected.mint) && account.owner.equals(owner),
    "Olaf 데모 결제 토큰 계정의 소유자 또는 민트가 일치하지 않아요.");
  return paymentUnits(account.amount);
}

export function readChainKeypair(path) {
  let secret;
  try {
    secret = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("테스트 배포 지갑 파일을 읽을 수 없어요.");
  }
  rejectUnless(Array.isArray(secret) && secret.length === 64 &&
    secret.every((value) => Number.isInteger(value) && value >= 0 && value <= 255),
  "테스트 배포 지갑 파일 형식을 확인해 주세요.");
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

export async function verifyDeploymentSigner({ connection, programId, programData }, authority) {
  const [program, data] = await connection.getMultipleAccountsInfo([programId, programData]);
  rejectUnless(program?.executable && program.owner.equals(UPGRADEABLE_LOADER),
    "이 검증망에 Olaf 프로그램이 로드되어 있지 않아요.");
  rejectUnless(data?.owner.equals(UPGRADEABLE_LOADER) && data.data.length >= 45 &&
    data.data.readUInt32LE(0) === 3 && data.data[12] === 1 &&
    new PublicKey(data.data.subarray(13, 45)).equals(authority),
  "테스트 배포 지갑이 프로그램의 업그레이드 권한과 일치해야 합니다.");
}

async function doBootstrap(wallets) {
  const rt = runtime(wallets);
  if (rt.cluster === "devnet") {
    const verified = await readDevnetDeployment(rt, { allowMissingSeller: true, allowMissingBuyer: true });
    rejectUnless(verified, "Devnet에 Olaf 데모 민트와 금고를 먼저 준비해 주세요.");
    return verified;
  }

  const existing = await initialized(rt, { allowMissingSeller: true });
  if (existing?.sellerTokens) return existing;
  const { connection, addresses, vault } = rt;
  const payer = readChainKeypair(rt.payerPath);
  await verifyDeploymentSigner(rt, payer.publicKey);

  const payerBalance = await connection.getBalance(payer.publicKey);
  if (payerBalance < 8 * LAMPORTS) {
    const id = await connection.requestAirdrop(payer.publicKey, 8 * LAMPORTS - payerBalance);
    const result = await connection.confirmTransaction({ signature: id, ...(await connection.getLatestBlockhash()) }, "confirmed");
    rejectUnless(!result.value.err, "로컬 테스트 SOL을 준비하지 못했습니다.");
  }

  const seed = new Transaction();
  for (const address of existing ? [addresses.seller] : Object.values(addresses)) {
    const balance = await connection.getBalance(address);
    if (balance < LAMPORTS) seed.add(SystemProgram.transfer({
      fromPubkey: payer.publicKey, toPubkey: address, lamports: 2 * LAMPORTS - balance,
    }));
  }
  if (seed.instructions.length) await sendAndConfirmTransaction(connection, seed, [payer]);

  const mint = existing?.mint ?? await createMint(connection, payer, payer.publicKey, null, 6);
  const sellerTokens = (await getOrCreateAssociatedTokenAccount(connection, payer, mint, addresses.seller)).address;
  if (existing) return { ...existing, sellerTokens };
  const buyerTokens = (await getOrCreateAssociatedTokenAccount(connection, payer, mint, addresses.buyer)).address;
  const begin = new Transaction().add(
    initializeOlafInstruction(rt, mint, payer.publicKey),
    createMintToInstruction(mint, vault, payer.publicKey, micro(1_000)),
    createMintToInstruction(mint, buyerTokens, payer.publicKey, micro(200)),
  );
  await sendAndConfirmTransaction(connection, begin, [payer], { commitment: "confirmed" });
  return { ...rt, mint, sellerTokens, buyerTokens, sellerBalance: 0n, buyerBalance: micro(200) };
}

function bootstrapped(wallets) {
  const next = bootstrapQueue.catch(() => undefined).then(() => doBootstrap(wallets));
  bootstrapQueue = next;
  return next;
}

function publicChain(rt) {
  return {
    network: rt.cluster, ...(rt.cluster === "local-validator" ? { rpc: rt.rpc } : {}),
    programId: rt.programId.toBase58(), mint: rt.mint.toBase58(),
    config: rt.config.toBase58(), vault: rt.vault.toBase58(),
    sellerTokens: rt.sellerTokens?.toBase58() ?? null, buyerTokens: rt.buyerTokens?.toBase58() ?? null,
  };
}

export async function bootstrapChain(wallets) {
  return publicChain(await bootstrapped(wallets));
}

function slotSchedule(now = Date.now()) {
  const seoulOffset = 9 * 3_600_000;
  const day = 86_400_000;
  const local = new Date(now + seoulOffset);
  const offset = (5 - local.getUTCDay() + 7) % 7;
  let friday = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 9) +
    offset * day - seoulOffset;
  if (friday < now + 60 * 60 * 1000) friday += 7 * day;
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

function lotIdentity(asset, run) {
  rejectUnless(typeof run === "string" && run && asset?.id, "현재 데모 로트와 입고번호를 확인할 수 없어요.");
  return hash(["olaf-browser-intake-v1", run, asset.id]);
}

function orderIdentity(pda, lot, buyer, run, id) {
  const orderId = hash(["olaf-browser-order-v1", run, id]);
  return { orderId, order: pda("order", lot.toBuffer(), buyer.toBuffer(), orderId) };
}

async function prepareInstructions({ role, type, payload, before, after, run }, rt) {
  const { programId, addresses: { admin, seller, buyer }, config, vault, mint, sellerTokens, buyerTokens, pda } = rt;
  const needSeller = () => {
    rejectUnless(seller, "판매자 지갑을 먼저 연결해 주세요.");
    return seller;
  };
  const needBuyer = () => {
    rejectUnless(buyer, "구매자 지갑을 먼저 연결해 주세요.");
    return buyer;
  };
  const ensureSellerTokens = (payer) => {
    const owner = needSeller();
    const address = sellerTokens ?? getAssociatedTokenAddressSync(mint, owner);
    return sellerTokens ? { address, instructions: [] } : {
      address,
      instructions: [createAssociatedTokenAccountIdempotentInstruction(payer, address, owner, mint)],
    };
  };
  const ensureBuyerTokens = (payer) => {
    const owner = needBuyer();
    const address = buyerTokens ?? getAssociatedTokenAddressSync(mint, owner);
    return buyerTokens ? { address, instructions: [] } : {
      address,
      instructions: [createAssociatedTokenAccountIdempotentInstruction(payer, address, owner, mint)],
    };
  };
  const needBuyerTokens = (required = 1n) => {
    const { address } = ensureBuyerTokens(needBuyer());
    rejectUnless(buyerTokens && rt.buyerBalance > 0n, "구매자 지갑에 Olaf 데모 결제 토큰이 필요해요.");
    rejectUnless(rt.buyerBalance >= required, "구매자 지갑의 Olaf 데모 결제 토큰 잔액이 부족해요.");
    return address;
  };
  const asset = after.lot ?? before.lot;
  const intakeId = lotIdentity(asset, run);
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
    signer(needSeller()), readonly(config), readonly(lot), writable(loan), readonly(mint),
    writable(vault), writable(ensureSellerTokens(needSeller()).address), legacyToken,
  ];
  const mandateInstruction = (limit) => make("set_mandate",
    [signer(needSeller(), true), readonly(lot), writable(mandate), system],
    u32(limit.max), u64(micro(limit.floor)), u64(micro(limit.regularUnit ?? Math.max(limit.floor, 1.2))),
    u64(micro(limit.bulkUnit ?? Math.max(limit.floor, 1.1))), u32(limit.bulkMinQty ?? 80), i64(seconds(limit.expiresAt)));
  const issueOfferInstructions = async () => {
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
    return instructions;
  };

  switch (type) {
    case "verify_intake_and_mint": {
      rejectUnless(role === "admin", "관리자와 검수한 로트를 확인해 주세요.");
      const sellerWallet = needSeller();
      const receiptAta = getAssociatedTokenAddressSync(receipt, sellerWallet, false, TOKEN_2022_PROGRAM_ID);
      const create = make("verify_intake_with_metadata", [
        signer(admin, true), readonly(config), readonly(sellerWallet), writable(lot), writable(loan), writable(receipt),
        writable(receiptAta), receiptToken, associatedToken, system,
      ], intakeId, hash(["olaf-warehouse", before.intake.warehouseId]), specification,
      decodeHash(asset.evidenceHash), u32(asset.initial),
      receiptField(asset.spec.name), receiptField(asset.spec.origin), receiptField(asset.spec.size), u32(asset.spec.boxKg));
      const schedule = slotSchedule(before.priceRule?.effectiveAt);
      const slots = after.slots.map(({ id, capacity }) => {
        const slot = withSlot(id);
        return make("set_pickup_slot", [signer(admin, true), readonly(config), readonly(lot), writable(slot.address), system],
          u64(slot.number), u32(Math.min(capacity, asset.initial)), i64(schedule[id]));
      });
      const autoIssue = after.offer?.status === "issued" && after.offer.version !== before.offer?.version;
      const offerInstructions = autoIssue ? await issueOfferInstructions() : [];
      return { instructions: [create, ...slots, ...offerInstructions], details: publicLot(rt, lot, receipt, offer) };
    }
    case "issue_loan_offer":
      return { instructions: await issueOfferInstructions(), details: publicLot(rt, lot, receipt, offer) };
    case "accept_loan_offer": {
      rejectUnless(role === "seller" && offerData, "판매자와 수락할 대출 조건을 확인해 주세요.");
      const sellerWallet = needSeller();
      const data = assertProgramAccount(await rt.connection.getAccountInfo(offer), programId, "LoanOffer");
      const termKeys = [programId, lot, sellerWallet, mint, vault];
      rejectUnless(data.length === 313 &&
        termKeys.every((key, index) => data.subarray(8 + index * 32, 40 + index * 32).equals(key.toBuffer())) &&
        data.subarray(168, 200).equals(decodeHash(asset.evidenceHash)) &&
        data.subarray(200, 232).equals(priceSource(before.priceRule)) &&
        data.readUInt32LE(232) === offerData.version && data.readUInt32LE(236) === offerData.priceVersion &&
        data.readUInt32LE(240) === offerData.quantity && data.readBigUInt64LE(244) === micro(offerData.amount) &&
        pricingMatches(data, 252, offerData) && data.readBigInt64LE(272) === BigInt(seconds(offerData.expiresAt)),
      "화면의 대출 조건과 온체인 조건이 일치하지 않아요.");
      const termsDigest = data.subarray(-33, -1);
      if (!before.loan && after.loan) {
        const sellerAta = ensureSellerTokens(sellerWallet);
        const instructions = [...sellerAta.instructions, make("accept_and_disburse_loan", [
          signer(sellerWallet), readonly(config), readonly(lot), readonly(rule), writable(offer), writable(loan),
          readonly(mint), readonly(receipt), writable(vault), writable(sellerAta.address), legacyToken,
        ], termsDigest)];
        const mandateChanged = after.mandate &&
          ["version", "max", "floor", "regularUnit", "bulkUnit", "bulkMinQty", "expiresAt"]
            .some((field) => after.mandate[field] !== before.mandate?.[field]);
        if (mandateChanged) instructions.push(mandateInstruction(after.mandate));
        return { instructions, details: publicLot(rt, lot, receipt, offer) };
      }
      return doOne(make("accept_loan_offer", [signer(sellerWallet), readonly(lot), readonly(rule), writable(offer)], termsDigest));
    }
    case "disburse_loan":
      rejectUnless(role === "admin" && offerData, "관리자와 지급할 대출 조건을 확인해 주세요.");
      { const sellerAta = ensureSellerTokens(admin);
        return { instructions: [...sellerAta.instructions, make("disburse_loan", [
          signer(admin), readonly(config), readonly(lot), readonly(rule), readonly(offer), writable(loan),
          readonly(mint), readonly(receipt), writable(vault), writable(sellerAta.address), legacyToken,
        ])], details: publicLot(rt, lot, receipt, offer) }; }
    case "set_mandate": {
      rejectUnless(role === "seller" && after.mandate, "판매자의 위탁 조건을 확인해 주세요.");
      return doOne(mandateInstruction(after.mandate));
    }
    case "repay_all": {
      rejectUnless(role === "seller" && before.loan, "판매자의 대출 잔액을 확인해 주세요.");
      return { instructions: [...ensureSellerTokens(needSeller()).instructions,
        make("repay_all", payAccounts, u64(micro(before.loan.balance)))], details: publicLot(rt, lot, receipt, offer) };
    }
  }

  const id = type === "fund_order" ? payload.quote?.id : payload.orderId;
  const currentOrder = (type === "fund_order" ? after : before).orders.find((entry) => entry.id === id);
  rejectUnless(currentOrder, "이 데모에서 확정한 주문을 확인할 수 없어요.");
  const orderBuyer = needBuyer();
  const { orderId, order } = orderIdentity(pda, lot, orderBuyer, run, id);
  const escrow = pda("escrow", order.toBuffer());
  const slot = withSlot(currentOrder.slotId).address;
  const details = publicLot(rt, lot, receipt, offer, order, escrow);
  let ix;

  switch (type) {
    case "fund_order": {
      rejectUnless(role === "buyer", "구매자의 주문 예치만 준비할 수 있어요.");
      const buyerTokenAccount = needBuyerTokens(micro(currentOrder.unitPrice) * BigInt(currentOrder.quantity));
      const [slotInfo, clockInfo] = await rt.connection.getMultipleAccountsInfo([slot, SYSVAR_CLOCK_PUBKEY], "confirmed");
      const data = assertProgramAccount(slotInfo, programId, "Slot");
      rejectUnless(data.length === 64, "지원하지 않는 픽업 슬롯 계정입니다.");
      const pickup = data.readBigInt64LE(56);
      const pickupAt = Number(pickup) * 1000;
      rejectUnless(Number.isSafeInteger(pickupAt + RELEASE_GRACE) &&
        (payload.quote.pickupAt == null || payload.quote.pickupAt === pickupAt),
      "견적과 온체인 픽업 시각이 달라요. 다시 견적을 받아 주세요.");
      const appDeadline = seconds(payload.quote.expiresAt);
      rejectUnless(Number.isSafeInteger(appDeadline) && appDeadline <= seconds(before.mandate.expiresAt) && appDeadline <= Number(pickup),
        "견적 마감이 위임 또는 픽업 시각을 넘습니다. 다시 견적을 받아 주세요.");
      if (!clockInfo?.owner.equals(SYSVAR_OWNER) || clockInfo.data.length !== 40) {
        throw chainFailure("CHAIN_CLOCK_UNAVAILABLE", "Solana의 현재 시각을 확인할 수 없어요.");
      }
      const chainNow = Number(clockInfo.data.readBigInt64LE(32));
      if (chainNow <= 0 || !Number.isSafeInteger(chainNow + QUOTE_HORIZON_SECONDS)) {
        throw chainFailure("CHAIN_CLOCK_UNAVAILABLE", "Solana의 현재 시각을 확인할 수 없어요.");
      }
      const deadline = Math.min(appDeadline, chainNow + QUOTE_HORIZON_SECONDS);
      if (deadline <= chainNow || payload.quote.expiresAt <= Date.now()) {
        throw chainFailure("CHAIN_QUOTE_EXPIRED", "견적 기간이 지났어요. 다시 견적을 받아 주세요.");
      }
      ix = make("fund_order_v2", [
        signer(orderBuyer, true), readonly(config), writable(lot), readonly(mandate), writable(slot),
        writable(order), writable(escrow), writable(buyerTokenAccount), readonly(mint), legacyToken, system,
      ], orderId, u32(currentOrder.quantity), u32(currentOrder.mandateVersion),
      u64(micro(currentOrder.unitPrice)), i64(pickup), i64(deadline));
      details.pickupAt = pickupAt;
      details.releaseDeadline = pickupAt + RELEASE_GRACE;
      details.quoteExpiresAt = deadline * 1000;
      break;
    }
    case "repay_for_order":
      rejectUnless(role === "seller", "도매상의 지갑에서만 상환할 수 있어요.");
      return { instructions: [...ensureSellerTokens(needSeller()).instructions,
        make("repay_for_order", [...payAccounts, writable(order)],
          u64(micro(before.balances.seller) - micro(after.balances.seller)))], details };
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
      { const sellerAta = ensureSellerTokens(orderBuyer);
        return { instructions: [...sellerAta.instructions, make("confirm_receipt", [
          signer(orderBuyer), readonly(config), writable(order), readonly(mint), writable(escrow), writable(sellerAta.address), legacyToken,
        ])], details }; }
    case "cancel_order":
      rejectUnless(role === "buyer", "이 주문의 구매자만 취소할 수 있어요.");
      { const buyerAccount = ensureBuyerTokens(orderBuyer);
        return { instructions: [...buyerAccount.instructions, make("cancel_before_release", [
        signer(orderBuyer), readonly(config), writable(lot), writable(loan), writable(slot), writable(order),
        readonly(mint), writable(escrow), writable(buyerAccount.address), legacyToken,
      ])], details }; }
    default:
      throw new Error("이 데모 동작은 Solana 거래에 연결되어 있지 않아요.");
  }
  return { instructions: [ix], details };
}

async function preflight(rpc, unsigned) {
  let result;
  try {
    const res = await fetch(rpc, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "simulateTransaction",
        params: [unsigned, { encoding: "base64", sigVerify: false, commitment: "confirmed" }],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) result = await res.json();
  } catch {
    throw chainFailure("CHAIN_PREFLIGHT_UNAVAILABLE", "Solana 거래 사전 실행에 연결하지 못했어요.");
  }
  const simulation = result?.result?.value;
  if (simulation?.err === null && !result.error) return;
  const logs = simulation?.logs ?? result?.error?.data?.logs;
  if (Array.isArray(logs)) {
    for (const line of logs) {
      const anchorCode = typeof line === "string" &&
        line.match(/^Program log: AnchorError .+?Error Code: ([A-Za-z][A-Za-z0-9_]{0,63})\. Error Number: \d+\./)?.[1];
      if (anchorCode) {
        const error = chainFailure("CHAIN_PREFLIGHT_REJECTED", `Solana가 거래를 사전 실행에서 거절했어요 (${anchorCode}).`);
        throw Object.assign(error, { anchorCode });
      }
    }
  }
  if (!simulation || typeof simulation !== "object" || !Object.hasOwn(simulation, "err") || result.error) {
    throw chainFailure("CHAIN_PREFLIGHT_UNAVAILABLE", "Solana 거래 사전 실행 응답을 확인할 수 없어요.");
  }
  throw chainFailure("CHAIN_PREFLIGHT_REJECTED", "Solana가 거래를 사전 실행에서 거절했어요.");
}

export async function prepareChainTransaction(args) {
  if (localActions.has(args.type)) return null;
  const legs = args.legs;
  if (legs != null) {
    rejectUnless(args.role === "buyer" && Array.isArray(legs) && legs.length === 2,
      "구매자만 두 로트의 주문을 한 거래로 제출할 수 있어요.");
    const buyer = args.before?.wallets?.buyer ?? legs[0]?.before?.wallets?.buyer;
    rejectUnless(buyer && legs.every((leg) => leg?.role === "buyer" &&
      leg.type === "fund_order" && leg.before?.wallets?.buyer === buyer),
    "묶음 주문의 모든 로트에서 같은 구매자 지갑을 사용해 주세요.");
    if (args.key) {
      rejectUnless(new PublicKey(buyer).toBuffer().equals(Buffer.from(args.key, "base64")),
        "묶음 주문에 로그인한 구매자의 지갑으로 서명해 주세요.");
    }
  }
  const prepared = await Promise.all((legs ?? [args]).map(async (leg) => {
    const rt = await bootstrapped(leg.before.wallets);
    return { rt, ...await prepareInstructions(leg, rt) };
  }));
  const [{ rt, details: firstDetails }] = prepared;
  const actor = rt.addresses[args.role];
  rejectUnless(actor, "거래에 서명할 역할을 확인해 주세요.");
  if (legs) {
    const second = prepared[1].details;
    rejectUnless(second.lot !== firstDetails.lot && second.pickupAt === firstDetails.pickupAt &&
      second.programId === firstDetails.programId && second.mint === firstDetails.mint &&
      second.buyerTokens === firstDetails.buyerTokens,
    "다른 로트와 같은 픽업 시각으로 묶음 주문을 준비해 주세요.");
  }
  const details = legs ? { ...firstDetails, legs: prepared.map((leg) => leg.details) } : firstDetails;
  const { blockhash, lastValidBlockHeight } = await rt.connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: actor, blockhash, lastValidBlockHeight }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }),
    ...prepared.flatMap((leg) => leg.instructions),
  );
  const unsigned = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  await preflight(rt.rpc, unsigned);
  return { unsigned, message: tx.serializeMessage().toString("base64"), blockhash, lastValidBlockHeight, details };
}

export async function fundingAlreadyApplied(pending) {
  const legs = pending.legs ?? [pending];
  if (!legs.length || legs.some((leg) => leg.type !== "fund_order")) return false;
  const selected = chainConfig();
  rejectUnless(selected, "Solana RPC를 설정해 주세요.");
  const { pda } = chainProgramAccounts(selected.programId);
  const expected = legs.map(({ before, after, run, payload }) => {
    const quote = payload.quote;
    const buyer = new PublicKey(before.wallets.buyer);
    const seller = new PublicKey(before.wallets.seller);
    const lot = pda("lot", lotIdentity(after.lot ?? before.lot, run));
    return { lot, buyer, seller, quote, ...orderIdentity(pda, lot, buyer, run, quote.id) };
  });
  const connection = chainConnection(selected.rpc);
  if (selected.cluster === "devnet") await assertDevnetGenesis(connection);
  const accounts = await connection.getMultipleAccountsInfo(expected.map(({ order }) => order), "finalized");
  if (accounts.every((info) => info === null)) return false;
  rejectUnless(accounts.every(Boolean), "묶음 주문의 일부만 체인에서 확인됩니다.");
  for (const [index, info] of accounts.entries()) {
    const { lot, buyer, seller, orderId, quote } = expected[index];
    const order = assertProgramAccount(info, selected.programId, "Order");
    rejectUnless(order.length === 218 && order.subarray(8, 40).equals(lot.toBuffer()) &&
      order.subarray(72, 104).equals(buyer.toBuffer()) && order.subarray(104, 136).equals(seller.toBuffer()) &&
      order.subarray(136, 168).equals(orderId) && order.readUInt32LE(168) === quote.mandateVersion &&
      order.readUInt32LE(172) === quote.quantity && order.readBigUInt64LE(176) === micro(quote.unitPrice) &&
      (quote.pickupAt == null || order.readBigInt64LE(200) === BigInt(seconds(quote.pickupAt))),
    "체인에 기록된 주문이 서명 요청의 조건과 다릅니다.");
  }
  return true;
}

function transactionId(bytes) {
  let number = BigInt(`0x${bytes.toString("hex")}`);
  let id = "";
  while (number > 0n) {
    id = BASE58[Number(number % 58n)] + id;
    number /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    id = "1" + id;
  }
  return id;
}

function chainFailure(code, message) {
  return Object.assign(new Error(message), { code });
}

async function signatureStatus(connection, id) {
  const { value: [status] } = await connection.getSignatureStatuses([id], { searchTransactionHistory: true });
  const commitment = status?.confirmationStatus;
  if (commitment === "confirmed" || commitment === "finalized") {
    if (status.err) throw chainFailure("CHAIN_REJECTED", "Solana에서 거래가 실패했습니다.");
    return "confirmed";
  }
  return commitment;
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
  const selected = chainConfig();
  rejectUnless(selected, "Solana RPC를 설정해 주세요.");
  const connection = chainConnection(selected.rpc);
  if (selected.cluster === "devnet") {
    const address = actor.toBase58();
    const openHosted = !selected.wallets.buyer && selected.sellerWallets.length === 0;
    rejectUnless(openHosted || address === selected.wallets.admin || address === selected.wallets.buyer || selected.sellerWallets.includes(address),
      "Devnet 데모에 등록된 지갑으로 서명해 주세요.");
    await assertDevnetGenesis(connection);
  }
  const id = transactionId(bytes);
  const status = await signatureStatus(connection, id);
  if (status === "confirmed") return id;

  if (!status) {
    if (await connection.getBlockHeight("finalized") > lastValidBlockHeight) {
      if (await signatureStatus(connection, id) === "confirmed") return id;
      throw chainFailure("CHAIN_EXPIRED", "Solana 서명에 사용한 블록이 만료됐어요.");
    }
    try {
      const sent = await connection.sendRawTransaction(tx.serialize(), { preflightCommitment: "confirmed", maxRetries: 3 });
      rejectUnless(sent === id, "RPC가 응답한 거래 ID가 지갑 서명과 다릅니다.");
    } catch (error) {
      if (await signatureStatus(connection, id) === "confirmed") return id;
      throw error;
    }
  }

  const deadline = Date.now() + 12_000;
  do {
    if (await signatureStatus(connection, id) === "confirmed") return id;
    await delay(750);
  } while (Date.now() < deadline);
  throw chainFailure("CHAIN_PENDING", "Solana 거래를 확인 중입니다.");
}
