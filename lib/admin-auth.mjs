import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(scrypt);
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const keyLength = 32;
const lifetimeSeconds = 2 * 60 * 60;
const tokenVersion = "olaf-admin-v1";
const secureCookie = "__Host-olaf_admin";
const localCookie = "olaf_admin";

const loginErrors = {
  origin: "같은 사이트에서 로그인해 주세요.",
  format: "아이디와 비밀번호를 확인해 주세요.",
  invalid: "아이디 또는 비밀번호가 일치하지 않습니다.",
  limited: "로그인 시도가 많습니다. 잠시 후 다시 시도해 주세요.",
  unconfigured: "관리자 로그인이 아직 설정되지 않았습니다.",
  unavailable: "지금은 관리자 로그인을 처리할 수 없습니다.",
};

export function adminLoginError(code) {
  return typeof code === "string" && Object.hasOwn(loginErrors, code) ? loginErrors[code] : "";
}

function configured(env) {
  return Boolean(env.OLAF_ADMIN_USERNAME || env.OLAF_ADMIN_PASSWORD_HASH || env.OLAF_ADMIN_SESSION_SECRET);
}

export function adminAuthRequired(env = process.env) {
  return env.VERCEL === "1" || env.OLAF_WALLET_MODE === "phantom" || configured(env);
}

function safeBytes(value, min, max) {
  if (typeof value !== "string" || value.length > max * 2 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const bytes = Buffer.from(value, "base64url");
  return bytes.length >= min && bytes.length <= max && bytes.toString("base64url") === value ? bytes : null;
}

function parsePasswordHash(value) {
  if (typeof value !== "string" || value.length > 160) return null;
  const [version, salt, hash, trailing] = value.split(".");
  if (version !== "scrypt-v1" || trailing !== undefined) return null;
  const saltBytes = safeBytes(salt, 16, 32);
  const digest = safeBytes(hash, keyLength, keyLength);
  return saltBytes && digest ? { salt: saltBytes, digest, encoded: value } : null;
}

function sessionSecret(value) {
  if (typeof value !== "string" || value.length > 128) return null;
  if (/^[a-f0-9]{64}$/i.test(value)) return Buffer.from(value, "hex");
  const unpadded = value.replace(/={1,2}$/, "");
  if (!/^[A-Za-z0-9+/_-]+$/.test(unpadded)) return null;
  const bytes = Buffer.from(unpadded, "base64url");
  return bytes.length >= 32 && bytes.length <= 64 ? bytes : null;
}

function configuration(env) {
  const username = env.OLAF_ADMIN_USERNAME;
  const password = parsePasswordHash(env.OLAF_ADMIN_PASSWORD_HASH);
  const secret = sessionSecret(env.OLAF_ADMIN_SESSION_SECRET);
  if (typeof username !== "string" || username !== username.trim() || !bounded(username, 96) || !password || !secret) {
    return null;
  }
  // Bind sessions to the credential version. Rotating any credential invalidates old cookies.
  const signerKey = createHmac("sha256", secret)
    .update(JSON.stringify([tokenVersion, username, password.encoded]))
    .digest();
  return { username, password, signerKey };
}

export function adminAuthConfigured(env = process.env) {
  return Boolean(configuration(env));
}

function bounded(value, max) {
  return typeof value === "string" && value.length > 0 && value.length <= max && Buffer.byteLength(value, "utf8") <= max;
}

export async function hashAdminPassword(password) {
  if (!bounded(password, 512) || password.length < 12) {
    throw new Error("관리자 비밀번호는 12자 이상, UTF-8 512바이트 이하여야 합니다.");
  }
  const salt = randomBytes(16);
  const digest = await derive(password, salt, keyLength, scryptOptions);
  return `scrypt-v1.${salt.toString("base64url")}.${digest.toString("base64url")}`;
}

function sameText(left, right) {
  const hash = (text) => createHash("sha256").update(text).digest();
  return timingSafeEqual(hash(left), hash(right));
}

export async function verifyAdminCredentials(username, password, env = process.env) {
  const config = configuration(env);
  if (!config || !bounded(username, 96) || !bounded(password, 512)) return false;
  const attempted = await derive(password, config.password.salt, keyLength, scryptOptions);
  const matchingPassword = timingSafeEqual(attempted, config.password.digest);
  return sameText(username, config.username) && matchingPassword;
}

function signature(key, payload) {
  return createHmac("sha256", key).update(payload).digest();
}

export function createAdminSession(now = Date.now(), env = process.env) {
  const config = configuration(env);
  if (!config) throw new Error("Olaf 관리자 인증 설정을 확인해 주세요.");
  const issued = Math.floor(now / 1000);
  const payload = Buffer.from(JSON.stringify({
    scope: tokenVersion,
    issued,
    expires: issued + lifetimeSeconds,
    nonce: randomBytes(16).toString("base64url"),
  })).toString("base64url");
  return `${payload}.${signature(config.signerKey, payload).toString("base64url")}`;
}

export function adminCookieAuthorized(value, now = Date.now(), env = process.env) {
  if (!adminAuthRequired(env)) return true;
  const config = configuration(env);
  if (!config || typeof value !== "string" || value.length > 512) return false;
  const [payload, mac, trailing] = value.split(".");
  if (trailing !== undefined) return false;
  const decoded = safeBytes(payload, 15, 256);
  const attempted = safeBytes(mac, keyLength, keyLength);
  if (!decoded || !attempted || !timingSafeEqual(signature(config.signerKey, payload), attempted)) return false;
  try {
    const record = JSON.parse(decoded.toString("utf8"));
    const time = Math.floor(now / 1000);
    return record?.scope === tokenVersion
      && Number.isSafeInteger(record.issued)
      && Number.isSafeInteger(record.expires)
      && record.issued <= time
      && record.expires > time
      && record.expires - record.issued === lifetimeSeconds
      && safeBytes(record.nonce, 16, 16) !== null;
  } catch {
    return false;
  }
}

export function adminCookieAttributes(env = process.env, https = false) {
  // Only the local HTTP development page uses a cookie without Secure.
  const secure = env.VERCEL === "1" || https || env.NODE_ENV === "production";
  return {
    name: secure ? secureCookie : localCookie,
    options: { httpOnly: true, secure, sameSite: "strict", path: "/", maxAge: lifetimeSeconds },
  };
}

export function adminRequestAuthorized(request, env = process.env) {
  if (!adminAuthRequired(env)) return true;
  const name = adminCookieAttributes(env, requestIsHttps(request, env)).name;
  const values = (request.headers.get("cookie") || "").split(";").map((cookie) => cookie.trim())
    .filter((cookie) => cookie.startsWith(`${name}=`));
  return values.length === 1 && adminCookieAuthorized(values[0].slice(name.length + 1), Date.now(), env);
}

export function requestIsHttps(request, env = process.env) {
  return env.VERCEL === "1" || new URL(request.url).protocol === "https:";
}

export function adminBrowserOriginAuthorized(request, env = process.env) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host || !/^(?:[a-z0-9.-]+|\[[0-9a-f:]+\])(?::\d{1,5})?$/i.test(host)) return false;
  const protocol = requestIsHttps(request, env) ? "https:" : "http:";
  return origin === `${protocol}//${host}`;
}
