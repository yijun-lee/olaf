import { actionMessage, connectMessage } from "./demo-protocol.mjs";

const endpoint = "/api/demo";
const keyName = (role, mode) => `olaf-${mode}-wallet-v1:${role}`;
const recoveryKey = (role, wallet) => `olaf-${wallet.mode}-pending-v1:${role}:${wallet.address}`;
let configRequest;

function remember(role, wallet) {
  window.localStorage.setItem(keyName(role, wallet.mode), JSON.stringify(wallet));
}

function forget(role, mode) {
  window.localStorage.removeItem(keyName(role, mode));
}

function storedWallet(role, mode) {
  if (typeof window === "undefined") return null;
  try {
    const wallet = JSON.parse(window.localStorage.getItem(keyName(role, mode)));
    if (!wallet?.address || typeof wallet.key !== "string") return null;
    if (mode === "phantom") {
      return wallet.mode === "phantom" ? { address: wallet.address, key: wallet.key, mode } : null;
    }
    return wallet.privateJwk ? { ...wallet, mode: "local" } : null;
  } catch {
    return null;
  }
}

function base64(buffer) {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)));
}

function fromBase64(value) {
  if (typeof value !== "string") throw new Error("준비된 Solana 거래를 확인할 수 없어요.");
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

function subtle() {
  if (!globalThis.crypto?.subtle) {
    throw new Error("데모 지갑을 연결하려면 localhost의 최신 브라우저로 열어주세요.");
  }
  return globalThis.crypto.subtle;
}

async function responseJson(response) {
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || "요청을 처리할 수 없어요.");
    error.status = response.status;
    throw error;
  }
  return result;
}

function deployment() {
  configRequest ??= fetch(endpoint, { cache: "no-store", credentials: "same-origin" })
    .then(responseJson)
    .then((config) => {
      if (!["local", "phantom"].includes(config.walletMode) ||
          (config.walletMode === "phantom" && config.network !== "devnet")) {
        throw new Error("Olaf 지갑 환경을 확인할 수 없어요.");
      }
      return config;
    })
    .catch((error) => {
      configRequest = undefined;
      throw error;
    });
  return configRequest;
}

async function post(body) {
  return responseJson(await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    credentials: "same-origin",
  }));
}

async function sign(privateJwk, message) {
  return signBytes(privateJwk, new TextEncoder().encode(message));
}

async function signBytes(privateJwk, message) {
  const signer = await subtle().importKey("jwk", privateJwk, "Ed25519", false, ["sign"]);
  return base64(await subtle().sign("Ed25519", signer, message));
}

function phantom() {
  const provider = typeof window !== "undefined" && window.phantom?.solana;
  return provider?.isPhantom ? provider : null;
}

function walletMismatch() {
  return Object.assign(new Error("선택된 Phantom 계정이 바뀌었어요. 이 역할의 지갑을 다시 연결해 주세요."), {
    walletDisconnected: true,
  });
}

function assertActiveAccount(provider, address) {
  if (provider?.publicKey?.toBase58() !== address) throw walletMismatch();
}

function friendlyPhantomError(error) {
  if (error?.code === 4001) return new Error("Phantom에서 연결 또는 서명을 취소했어요.");
  if (error?.code === -32002) return new Error("Phantom에 대기 중인 요청이 있어요. 지갑에서 먼저 확인해 주세요.");
  return error;
}

export async function resumeDemoWallet(role, mode) {
  const wallet = storedWallet(role, mode);
  if (!wallet) return null;
  if (mode === "phantom") {
    const provider = phantom();
    try {
      if (!provider) throw walletMismatch();
      if (!provider.publicKey) await provider.connect({ onlyIfTrusted: true });
      assertActiveAccount(provider, wallet.address);
    } catch {
      forget(role, mode);
      return null;
    }
  }
  return { address: wallet.address, mode };
}

// Phantom broadcasts account changes to all connected pages on this origin.
export function observeDemoWallet(role, onInvalidated) {
  const provider = phantom();
  if (!provider?.on) return () => {};
  const check = (publicKey) => {
    const wallet = storedWallet(role, "phantom");
    if (wallet && publicKey?.toBase58() !== wallet.address) {
      forget(role, "phantom");
      onInvalidated(walletMismatch());
    }
  };
  const disconnected = () => check(null);
  provider.on("accountChanged", check);
  provider.on("disconnect", disconnected);
  check(provider.publicKey);
  return () => {
    provider.removeListener?.("accountChanged", check);
    provider.removeListener?.("disconnect", disconnected);
  };
}

async function connectLocal(role) {
  let wallet = storedWallet(role, "local");
  if (!wallet) {
    const pair = await subtle().generateKey("Ed25519", true, ["sign", "verify"]);
    wallet = {
      mode: "local",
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
  remember(role, { ...wallet, address });
  return { address, mode: "local" };
}

async function connectPhantom(role) {
  const provider = phantom();
  if (!provider) {
    throw new Error("Phantom을 설치한 브라우저 또는 Phantom 모바일 앱의 브라우저에서 열어주세요.");
  }
  try {
    const { publicKey } = await provider.connect();
    const address = publicKey.toBase58();
    const key = base64(publicKey.toBytes());
    const { challenge, message } = await post({ kind: "challenge", role, key });
    assertActiveAccount(provider, address);
    const signed = await provider.signMessage(new TextEncoder().encode(message ?? connectMessage(role, key, challenge)), "utf8");
    assertActiveAccount(provider, address);
    if (signed.publicKey && signed.publicKey.toBase58() !== address) throw walletMismatch();
    const response = await post({ kind: "connect", role, key, challenge, signature: base64(signed.signature) });
    if (response.address !== address) throw walletMismatch();
    assertActiveAccount(provider, address);
    remember(role, { address, key, mode: "phantom" });
    return { address, mode: "phantom" };
  } catch (error) {
    throw friendlyPhantomError(error);
  }
}

export async function connectDemoWallet(role) {
  const { walletMode } = await deployment();
  return walletMode === "phantom" ? connectPhantom(role) : connectLocal(role);
}

async function signedRequest(wallet, role, type, payload) {
  const request = {
    role,
    key: wallet.key,
    type,
    payload,
    nonce: globalThis.crypto.randomUUID(),
  };
  if (wallet.mode === "phantom") return post({ ...request, kind: "session_action" });
  request.timestamp = Date.now();
  return post({
    ...request,
    kind: "action",
    signature: await sign(wallet.privateJwk, actionMessage(request)),
  });
}

export async function disconnectDemoWallet(role) {
  const wallet = storedWallet(role, "phantom");
  forget(role, "phantom");
  try {
    if (wallet) await signedRequest(wallet, role, "disconnect_wallet", {});
  } finally {
    await phantom()?.disconnect?.();
  }
}

export async function signPhantomTransaction(provider, transaction, address) {
  assertActiveAccount(provider, address);
  const { Transaction } = await import("@solana/web3.js");
  const prepared = Transaction.from(fromBase64(transaction.unsigned));
  const sameTerms = (candidate) => candidate.feePayer?.toBase58() === address &&
    base64(candidate.serializeMessage()) === transaction.message;
  if (!sameTerms(prepared)) throw new Error("확인한 요청과 준비된 Solana 거래가 일치하지 않아요.");
  assertActiveAccount(provider, address);
  let signed;
  try {
    signed = await provider.signTransaction(prepared);
  } catch (error) {
    throw friendlyPhantomError(error);
  }
  assertActiveAccount(provider, address);
  if (!sameTerms(signed)) throw new Error("Phantom 서명 뒤 거래 내용이 바뀌어서 제출을 중단했어요.");
  const entry = signed.signatures.find(({ publicKey }) => publicKey.toBase58() === address);
  if (entry?.signature?.length !== 64 || !signed.verifySignatures()) {
    throw new Error("Phantom에서 유효한 Solana 거래 서명을 받지 못했어요.");
  }
  return base64(entry.signature);
}

async function settlePending(wallet, role, pending) {
  const storageKey = recoveryKey(role, wallet);
  try {
    const result = await signedRequest(wallet, role, "commit_chain", pending);
    window.localStorage.removeItem(storageKey);
    return result;
  } catch (error) {
    // Timeouts and RPC outages retain the exact same signed transaction for retry.
    if (error.status === 404 || error.status === 409) window.localStorage.removeItem(storageKey);
    throw error;
  }
}

function storedPending(role, wallet) {
  const storage = window.localStorage;
  const currentKey = recoveryKey(role, wallet);
  const current = storage.getItem(currentKey);
  if (current || wallet.mode !== "local") return current;
  // Older local clients kept just one pending signature per role.
  const legacyKey = `olaf-local-pending-v1:${role}`;
  const legacy = storage.getItem(legacyKey);
  if (legacy) {
    storage.setItem(currentKey, legacy);
    storage.removeItem(legacyKey);
  }
  return legacy;
}

export async function demoRequest(role, type = "state", payload = {}) {
  const { walletMode } = await deployment();
  const wallet = storedWallet(role, walletMode);
  if (!wallet) {
    throw new Error(walletMode === "phantom" ? "이 역할의 Phantom 지갑을 먼저 연결해 주세요." : "이 역할의 데모 지갑을 먼저 연결해 주세요.");
  }
  const provider = wallet.mode === "phantom" ? phantom() : null;
  if (wallet.mode === "phantom") assertActiveAccount(provider, wallet.address);
  const saved = storedPending(role, wallet);
  let result;
  if (saved && (type === "state" || type === "check_chain")) {
    result = await settlePending(wallet, role, JSON.parse(saved));
  } else {
    result = await signedRequest(wallet, role, type, payload);
  }
  if (wallet.mode === "phantom") assertActiveAccount(provider, wallet.address);
  if (!result.transaction) return result;
  if (["state", "chat", "market_price", "check_chain"].includes(type)) {
    throw new Error("조회 응답에 예상치 못한 거래가 포함됐어요.");
  }

  const { id, message } = result.transaction;
  let signature;
  try {
    signature = wallet.mode === "phantom"
      ? await signPhantomTransaction(provider, result.transaction, wallet.address)
      : await signBytes(wallet.privateJwk, fromBase64(message));
  } catch (error) {
    if (wallet.mode === "phantom" && !error.walletDisconnected) {
      await signedRequest(wallet, role, "abandon_chain", { id }).catch(() => {});
    }
    throw error;
  }
  const pending = { id, signature };
  window.localStorage.setItem(recoveryKey(role, wallet), JSON.stringify(pending));
  const settled = await settlePending(wallet, role, pending);
  if (wallet.mode === "phantom") assertActiveAccount(provider, wallet.address);
  return settled;
}
