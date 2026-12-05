import { actionMessage, connectMessage } from "./demo-protocol.mjs";

const endpoint = "/api/demo";
const keyName = (role) => `olaf-local-wallet-v1:${role}`;
const recoveryKey = (role) => `olaf-local-pending-v1:${role}`;

function storedWallet(role) {
  if (typeof window === "undefined") return null;
  try {
    return JSON.parse(window.localStorage.getItem(keyName(role)));
  } catch {
    return null;
  }
}

function base64(buffer) {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)));
}

function subtle() {
  if (!globalThis.crypto?.subtle) {
    throw new Error("데모 지갑을 연결하려면 localhost의 최신 브라우저로 열어주세요.");
  }
  return globalThis.crypto.subtle;
}

async function post(body) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || "요청을 처리할 수 없어요.");
    error.status = response.status;
    throw error;
  }
  return result;
}

async function sign(privateJwk, message) {
  return signBytes(privateJwk, new TextEncoder().encode(message));
}

async function signBytes(privateJwk, message) {
  const signer = await subtle().importKey("jwk", privateJwk, "Ed25519", false, ["sign"]);
  return base64(await subtle().sign("Ed25519", signer, message));
}

export function demoWallet(role) {
  const wallet = storedWallet(role);
  return wallet?.address ? { address: wallet.address } : null;
}

export async function connectDemoWallet(role) {
  let wallet = storedWallet(role);
  if (!wallet) {
    const pair = await subtle().generateKey("Ed25519", true, ["sign", "verify"]);
    wallet = {
      key: base64(await subtle().exportKey("raw", pair.publicKey)),
      privateJwk: await subtle().exportKey("jwk", pair.privateKey),
    };
  }
  const { challenge } = await post({ kind: "challenge", role, key: wallet.key });
  const { address } = await post({
    kind: "connect",
    role,
    key: wallet.key,
    challenge,
    signature: await sign(wallet.privateJwk, connectMessage(role, wallet.key, challenge)),
  });
  window.localStorage.setItem(keyName(role), JSON.stringify({ ...wallet, address }));
  return { address };
}

async function signedRequest(wallet, role, type, payload) {
  const request = {
    role,
    key: wallet.key,
    type,
    payload,
    nonce: globalThis.crypto.randomUUID(),
    timestamp: Date.now(),
  };
  return post({
    ...request,
    kind: "action",
    signature: await sign(wallet.privateJwk, actionMessage(request)),
  });
}

async function settlePending(wallet, role, pending) {
  try {
    const result = await signedRequest(wallet, role, "commit_chain", pending);
    window.localStorage.removeItem(recoveryKey(role));
    return result;
  } catch (error) {
    // Timeouts and RPC outages retain the exact same signed transaction for retry.
    if (error.status === 404 || error.status === 409) window.localStorage.removeItem(recoveryKey(role));
    throw error;
  }
}

export async function demoRequest(role, type = "state", payload = {}) {
  const wallet = storedWallet(role);
  if (!wallet) throw new Error("이 역할의 데모 지갑을 먼저 연결해 주세요.");
  const saved = window.localStorage.getItem(recoveryKey(role));
  if (saved && (type === "state" || type === "check_chain")) {
    return settlePending(wallet, role, JSON.parse(saved));
  }
  const result = await signedRequest(wallet, role, type, payload);
  if (!result.transaction) return result;
  const { id, message } = result.transaction;
  const bytes = Uint8Array.from(atob(message), (character) => character.charCodeAt(0));
  const pending = { id, signature: await signBytes(wallet.privateJwk, bytes) };
  window.localStorage.setItem(recoveryKey(role), JSON.stringify(pending));
  return settlePending(wallet, role, pending);
}
