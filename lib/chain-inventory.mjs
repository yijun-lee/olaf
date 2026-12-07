import { createHash } from "node:crypto";
import {
  ExtensionType, TOKEN_2022_PROGRAM_ID, getExtensionData,
  getMetadataPointerState, getTokenMetadata, unpackMint,
} from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { assertDevnetGenesis, chainConfig, chainConnection, chainProgramAccounts } from "./chain-local.mjs";

const slotNumbers = [["friday", 1n], ["monday", 2n]];
const accountLengths = { Lot: 221, Mandate: 84, Slot: 64 };
const emptyInventory = () => ({ lot: null, mandate: null, slots: [] });
const devnetGenesisChecks = new Map();
const koreaDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
});
const koreaSlot = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", month: "long", day: "numeric", weekday: "long",
  hour: "numeric", minute: "2-digit", hour12: true,
});

function digest(text) {
  return createHash("sha256").update(text).digest();
}

function requireInventory(condition, reason) {
  if (!condition) throw new Error(reason);
}

function verifyInventoryRpc(rpc, connection) {
  if (!devnetGenesisChecks.has(rpc)) {
    devnetGenesisChecks.set(rpc, assertDevnetGenesis(connection).catch((error) => {
      devnetGenesisChecks.delete(rpc);
      throw error;
    }));
  }
  return devnetGenesisChecks.get(rpc);
}

function accountData(info, expectedOwner, kind) {
  requireInventory(info?.owner.equals(expectedOwner) && !info.executable &&
    Buffer.isBuffer(info.data) && info.data.length === accountLengths[kind] &&
    info.data.subarray(0, 8).equals(digest(`account:${kind}`).subarray(0, 8)),
  `온체인 ${kind} 계정을 확인할 수 없어요.`);
  return info.data;
}

const accountKey = (data, offset) => new PublicKey(data.subarray(offset, offset + 32));
const containsBytes = (data) => data.some((value) => value !== 0);

function milliseconds(timestamp) {
  const value = Number(timestamp * 1_000n);
  requireInventory(Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime()),
    "온체인 일정의 유효한 기준시각을 확인할 수 없어요.");
  return value;
}

function usdc(micro) {
  const units = Number(micro);
  const amount = units / 1_000_000;
  requireInventory(Number.isSafeInteger(units) && units > 0 && micro % 10_000n === 0n &&
    BigInt(Math.round(amount * 1_000_000)) === micro,
  "온체인 위탁 단가를 정확하게 읽을 수 없어요.");
  return amount;
}

function specificationMatches(spec, expectedHash) {
  const { name, origin, size, boxKg } = spec ?? {};
  const validText = [name, origin, size].every(
    (text) => typeof text === "string" && text.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(text),
  );
  return validText && Number.isSafeInteger(boxKg) && boxKg > 0 &&
    expectedHash.equals(digest(JSON.stringify(["olaf-browser-spec-v1", name, origin, size, boxKg])));
}

function receiptSpec(fields, legacySpec, expectedHash) {
  const keys = ["product_name", "origin", "size", "box_kg"];
  if (!keys.some((key) => fields.has(key))) {
    if (!specificationMatches(legacySpec, expectedHash)) return null;
    const { name, origin, size, boxKg } = legacySpec;
    return { name, origin, size, boxKg };
  }

  const weight = fields.get("box_kg");
  const spec = {
    name: fields.get("product_name"),
    origin: fields.get("origin"),
    size: fields.get("size"),
    boxKg: /^[1-9]\d*$/.test(weight ?? "") ? Number(weight) : NaN,
  };
  requireInventory(specificationMatches(spec, expectedHash),
    "보관증에 기록된 품목 규격이 온체인 검수 규격과 일치하지 않아요.");
  return spec;
}

async function readReceipt(info, address, lot, expected) {
  requireInventory(info && !info.executable, "온체인 보관증을 확인할 수 없어요.");
  const mint = unpackMint(address, info, TOKEN_2022_PROGRAM_ID);
  const pointer = getMetadataPointerState(mint);
  requireInventory(mint.isInitialized && mint.decimals === 0 && mint.supply === 1n &&
    mint.mintAuthority === null && mint.freezeAuthority?.equals(lot) &&
    pointer?.authority === null && pointer.metadataAddress?.equals(address) &&
    getExtensionData(ExtensionType.NonTransferable, mint.tlvData) !== null,
  "해당 민트를 Olaf 보관증으로 확인할 수 없어요.");

  // Reuse the already fetched mint with the SDK's metadata decoder.
  const metadata = await getTokenMetadata({ getAccountInfo: async () => info }, address);
  requireInventory(metadata?.mint.equals(address) && metadata.updateAuthority?.equals(lot),
    "온체인 보관증의 갱신 권한이 입고 로트와 일치하지 않아요.");
  const fields = new Map(metadata.additionalMetadata);
  requireInventory(fields.size === metadata.additionalMetadata.length &&
    fields.get("lot_id") === expected.intakeId.toString("hex") &&
    fields.get("evidence_hash") === expected.evidenceHash &&
    fields.get("initial_boxes") === String(expected.initial) &&
    fields.get("remaining_boxes") === String(expected.remaining) &&
    fields.get("receipt_status") === (expected.remaining === 0 ? "Used" : "Active"),
  "온체인 보관증 수량 또는 검수 증빙이 입고 계정과 일치하지 않아요.");
  return fields;
}

function readLot(info, program, address, receipt, intakeId) {
  const data = accountData(info, program, "Lot");
  const [, bump] = PublicKey.findProgramAddressSync([Buffer.from("lot"), intakeId], program);
  requireInventory(data[220] === bump && accountKey(data, 40).equals(receipt) &&
    data.subarray(72, 104).equals(intakeId) && !accountKey(data, 8).equals(PublicKey.default) &&
    [104, 136, 168].every((offset) => containsBytes(data.subarray(offset, offset + 32))),
  "온체인 입고 계정이 해당 보관증 또는 입고번호와 일치하지 않아요.");
  const initial = data.readUInt32LE(200);
  const remaining = data.readUInt32LE(204);
  const reserved = data.readUInt32LE(208);
  const releasePending = data.readUInt32LE(212);
  requireInventory(initial > 0 && remaining <= initial && reserved + releasePending <= remaining,
    "온체인 재고 수량을 검증할 수 없어요.");

  return {
    address: address.toBase58(),
    seller: accountKey(data, 8).toBase58(),
    nftId: receipt.toBase58(),
    initial, remaining, reserved, releasePending,
    available: remaining - reserved - releasePending,
    status: remaining === 0 ? "used" : "active",
    evidenceHash: data.subarray(168, 200).toString("hex"),
    specification: data.subarray(136, 168),
  };
}

function readMandate(info, program, lot, initial, available, now) {
  if (!info) return null;
  const data = accountData(info, program, "Mandate");
  const version = data.readUInt32LE(40);
  const floor = usdc(data.readBigUInt64LE(44));
  const regularUnit = usdc(data.readBigUInt64LE(52));
  const bulkUnit = usdc(data.readBigUInt64LE(60));
  const bulkMinQty = data.readUInt32LE(68);
  const max = data.readUInt32LE(72);
  const expiresAt = milliseconds(data.readBigInt64LE(76));
  const allocated = initial - available;
  requireInventory(accountKey(data, 8).equals(lot) && version > 0 &&
    regularUnit >= floor && bulkUnit >= floor && bulkMinQty > 0 && allocated <= max && max <= initial,
  "온체인 판매 조건이 해당 입고의 위탁 수량 또는 단가와 일치하지 않아요.");
  return {
    floor, max, version, expiresAt,
    available: expiresAt <= now ? 0 : max - allocated,
    regularUnit, bulkUnit, bulkMinQty,
  };
}

function slotDate(time) {
  const { year, month, day } = Object.fromEntries(
    koreaDate.formatToParts(time).map(({ type, value }) => [type, value]),
  );
  return `${year}-${month}-${day}`;
}

function readSlot(info, program, lot, initial, id, number, now) {
  if (!info) return null;
  const data = accountData(info, program, "Slot");
  const capacity = data.readUInt32LE(48);
  const occupied = data.readUInt32LE(52);
  const pickupAt = milliseconds(data.readBigInt64LE(56));
  requireInventory(accountKey(data, 8).equals(lot) && data.readBigUInt64LE(40) === number &&
    capacity > 0 && capacity <= initial && occupied <= capacity,
  "온체인 픽업 일정의 입고 묶음 또는 예약 수량이 일치하지 않아요.");
  return {
    id, label: koreaSlot.format(pickupAt), capacity,
    available: pickupAt <= now ? 0 : capacity - occupied,
    pickupAt, date: slotDate(pickupAt),
  };
}

export async function readChainInventory({ run, lotId, legacySpec, now = Date.now() }) {
  if (lotId == null) return emptyInventory();
  requireInventory(typeof run === "string" && run.trim().length > 0 &&
    typeof lotId === "string" && lotId.trim().length > 0 && Number.isSafeInteger(now),
  "온체인 입고 묶음을 확인할 식별자가 필요해요.");
  const config = chainConfig();
  requireInventory(config, "Solana 재고 조회에 필요한 연결 설정이 없어요.");
  const { cluster, rpc, programId } = config;
  const { pda } = chainProgramAccounts(programId);
  const intakeId = digest(JSON.stringify(["olaf-browser-intake-v1", run, lotId]));
  const address = pda("lot", intakeId);
  const lotBytes = address.toBuffer();
  const receipt = pda("receipt", lotBytes);
  const mandateAddress = pda("mandate", lotBytes);
  const slotAddresses = slotNumbers.map(([, number]) => {
    const seed = Buffer.alloc(8);
    seed.writeBigUInt64LE(number);
    return pda("slot", lotBytes, seed);
  });
  const connection = chainConnection(rpc);
  if (cluster === "devnet") await verifyInventoryRpc(rpc, connection);
  const addresses = [address, receipt, mandateAddress, ...slotAddresses];
  const accounts = await connection.getMultipleAccountsInfo(addresses);
  requireInventory(accounts.length === addresses.length, "온체인 재고 계정 응답을 확인할 수 없어요.");
  const [lotInfo, receiptInfo, mandateInfo, ...slotInfos] = accounts;
  if (!lotInfo) return emptyInventory();

  const { specification, ...lot } = readLot(lotInfo, programId, address, receipt, intakeId);
  const fields = await readReceipt(receiptInfo, receipt, address, { ...lot, intakeId });
  return {
    lot: {
      id: lotId, ...lot,
      spec: receiptSpec(fields, legacySpec, specification),
      remaining_boxes: lot.remaining,
      receipt_status: fields.get("receipt_status"),
    },
    mandate: readMandate(mandateInfo, programId, address, lot.initial, lot.available, now),
    slots: slotNumbers.map(([id, number], index) =>
      readSlot(slotInfos[index], programId, address, lot.initial, id, number, now)).filter(Boolean),
  };
}
