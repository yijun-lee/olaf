import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const defaultSchema = "olaf_demo";
const maximumWalletMessages = 70;
const walletMessageIdentitySql = "network = ? AND scope = ? AND role = ? AND key = ?";
const databases = new Map();
const pools = new Map();
const initializations = new Map();

export class StoreError extends Error {
  constructor(message = "Olaf 거래 장부에 잠시 연결할 수 없어요.") {
    super(message);
    this.name = "StoreError";
    this.status = 503;
  }
}

function schemaSql(postgres) {
  const epoch = postgres ? "BIGINT" : "INTEGER";
  const sequence = postgres ? "BIGSERIAL PRIMARY KEY" : "INTEGER PRIMARY KEY AUTOINCREMENT";
  return `
    CREATE TABLE IF NOT EXISTS ledger (key INTEGER PRIMARY KEY, json TEXT NOT NULL, run TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS wallets (role TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL, address TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, role TEXT, key TEXT, expires ${epoch});
    CREATE TABLE IF NOT EXISTS nonces (id TEXT PRIMARY KEY, expires ${epoch});
    -- Legacy transcripts contain roles without authenticated wallet identities.
    CREATE TABLE IF NOT EXISTS messages (seq ${sequence}, role TEXT NOT NULL, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS wallet_messages (
      seq ${sequence}, network TEXT NOT NULL, scope TEXT NOT NULL,
      role TEXT NOT NULL, key TEXT NOT NULL, json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS wallet_messages_identity_seq
      ON wallet_messages(network, scope, role, key, seq DESC);
    CREATE TABLE IF NOT EXISTS quotes (id TEXT PRIMARY KEY, key TEXT NOT NULL, json TEXT NOT NULL, expires ${epoch} NOT NULL);
    CREATE TABLE IF NOT EXISTS chain_pending (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chain_results (id TEXT PRIMARY KEY, key TEXT NOT NULL, signature TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS demo_lots (
      run TEXT NOT NULL, id TEXT NOT NULL, seller TEXT NOT NULL, state TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0), PRIMARY KEY (run, id)
    );
    CREATE TABLE IF NOT EXISTS demo_transactions (
      id TEXT PRIMARY KEY NOT NULL, run TEXT NOT NULL, key TEXT NOT NULL, role TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('prepared', 'signed', 'confirmed', 'failed')),
      json TEXT NOT NULL, updated ${epoch} NOT NULL
    );
    CREATE INDEX IF NOT EXISTS demo_transactions_wallet_history
      ON demo_transactions(run, key, role, updated DESC, id);
    CREATE INDEX IF NOT EXISTS demo_transactions_active
      ON demo_transactions(run, updated DESC, id) WHERE status IN ('prepared', 'signed');
    CREATE TABLE IF NOT EXISTS wallet_sessions (
      token_hash TEXT PRIMARY KEY, role TEXT NOT NULL, key TEXT NOT NULL, expires ${epoch} NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_login_limits (
      scope TEXT PRIMARY KEY, failures INTEGER NOT NULL, expires ${epoch} NOT NULL
    );
  `;
}

function postgresSettings() {
  const direct = process.env.OLAF_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();
  if (!direct) {
    if (process.env.VERCEL === "1") {
      throw new StoreError("Vercel에서 거래 장부를 쓰려면 OLAF_DATABASE_URL을 설정해 주세요.");
    }
    return null;
  }
  let url;
  try {
    url = new URL(direct);
  } catch {
    throw new StoreError("거래 장부의 PostgreSQL 연결 설정을 확인해 주세요.");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new StoreError("거래 장부에는 PostgreSQL 연결 주소가 필요합니다.");
  }
  if (process.env.VERCEL === "1") {
    const sslmode = url.searchParams.get("sslmode");
    if (sslmode && !["require", "verify-ca", "verify-full"].includes(sslmode)) {
      throw new StoreError("Vercel의 PostgreSQL 연결에는 TLS가 필요합니다.");
    }
    url.searchParams.set("sslmode", "verify-full");
  }
  const schema = process.env.OLAF_DB_SCHEMA?.trim() || defaultSchema;
  if (!/^[a-z][a-z0-9_]{0,47}$/.test(schema) || schema.startsWith("pg_") ||
      ["public", "information_schema"].includes(schema)) {
    throw new StoreError("Olaf 전용 PostgreSQL 스키마 이름을 설정해 주세요.");
  }
  const lock = createHash("sha256").update(`olaf-demo-store:${schema}`).digest().readBigInt64BE().toString();
  return { url: url.toString(), schema, lock };
}

function sqliteAt(location) {
  if (!databases.has(location)) {
    try {
      mkdirSync(dirname(location), { recursive: true });
      const db = new DatabaseSync(location);
      db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
      db.exec(schemaSql(false));
      databases.set(location, { db, queue: Promise.resolve() });
    } catch {
      throw new StoreError();
    }
  }
  return databases.get(location);
}

function sqliteCall(fn) {
  try {
    return fn();
  } catch {
    throw new StoreError();
  }
}

async function withSqlite(write, callback) {
  const location = resolve(process.env.OLAF_DB_PATH || ".olaf/demo.sqlite");
  const entry = sqliteAt(location);
  // One SQLite connection cannot safely interleave transactions over asynchronous callbacks.
  const previous = entry.queue;
  let release;
  entry.queue = new Promise((done) => { release = done; });
  await previous;
  const { db } = entry;
  const store = {
    async get(sql, ...args) {
      return sqliteCall(() => db.prepare(sql).get(...args));
    },
    async all(sql, ...args) {
      return sqliteCall(() => db.prepare(sql).all(...args));
    },
    async run(sql, ...args) {
      return sqliteCall(() => ({ changes: db.prepare(sql).run(...args).changes }));
    },
    async exec(sql) {
      sqliteCall(() => db.exec(sql));
    },
  };
  try {
    sqliteCall(() => db.exec(write ? "PRAGMA query_only = OFF; BEGIN IMMEDIATE;" : "PRAGMA query_only = ON; BEGIN;"));
    try {
      const value = await callback(store);
      sqliteCall(() => db.exec("COMMIT"));
      return value;
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* An aborted transaction may already have rolled back. */ }
      throw error;
    }
  } finally {
    release();
  }
}

async function pgPool(url) {
  if (!pools.has(url)) {
    const pending = import("pg").then(({ default: pg }) => {
      const pool = new pg.Pool({
        connectionString: url,
        connectionTimeoutMillis: 5000,
        idleTimeoutMillis: 10_000,
        allowExitOnIdle: true,
        max: 4,
      });
      // A dropped idle connection is replaced on demand and must not crash the function.
      pool.on("error", () => {});
      return pool;
    }).catch(() => {
      pools.delete(url);
      throw new StoreError("PostgreSQL 연결 모듈을 불러올 수 없어요.");
    });
    pools.set(url, pending);
  }
  return pools.get(url);
}

async function query(client, sql, args = []) {
  try {
    return await client.query(sql, args);
  } catch {
    throw new StoreError();
  }
}

function pgSql(sql) {
  let parameter = 0;
  return sql.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|\?/g,
    (token) => token === "?" ? `$${++parameter}` : token);
}

async function pgTransaction(pool, config, write, callback, initialize = false) {
  let client;
  try {
    client = await pool.connect();
  } catch {
    throw new StoreError();
  }
  try {
    await query(client, write ? "BEGIN" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    if (write) {
      // A stale deployment must not run lock acquisition indefinitely.
      await query(client, "SET LOCAL lock_timeout = '5s'");
      await query(client, "SELECT pg_advisory_xact_lock($1::bigint)", [config.lock]);
    }
    if (initialize) await query(client, `CREATE SCHEMA IF NOT EXISTS "${config.schema}"`);
    // Transaction scope also works through PgBouncer transaction pooling.
    await query(client, `SET LOCAL search_path = "${config.schema}", pg_catalog, pg_temp`);
    const result = await callback(client);
    await query(client, "COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      client.release(true);
      client = null;
    }
    throw error;
  } finally {
    client?.release();
  }
}

async function withPostgres(config, write, callback) {
  const pool = await pgPool(config.url);
  const key = JSON.stringify([config.url, config.schema]);
  if (!initializations.has(key)) {
    const pending = pgTransaction(pool, config, true, (client) => query(client, schemaSql(true)), true)
      .catch((error) => {
        initializations.delete(key);
        throw error;
      });
    initializations.set(key, pending);
  }
  await initializations.get(key);

  return pgTransaction(pool, config, write, async (client) => callback({
    async get(sql, ...args) {
      return (await query(client, pgSql(sql), args)).rows[0];
    },
    async all(sql, ...args) {
      return (await query(client, pgSql(sql), args)).rows;
    },
    async run(sql, ...args) {
      return { changes: (await query(client, pgSql(sql), args)).rowCount };
    },
    async exec(sql) {
      await query(client, sql);
    },
  }));
}

/** Run database operations on one coherent transaction. Await each store call. */
export async function withStore({ write = false } = {}, callback) {
  const config = postgresSettings();
  return config ? withPostgres(config, write, callback) : withSqlite(write, callback);
}

export async function readWalletMessages(store, { role, key, network, scope }) {
  const rows = await store.all(`
    SELECT json FROM wallet_messages WHERE ${walletMessageIdentitySql}
    ORDER BY seq DESC LIMIT ${maximumWalletMessages}
  `, network, scope, role, key);
  return rows.reverse().map(({ json }) => JSON.parse(json));
}

export async function appendWalletMessage(store, { role, key, network, scope }, message) {
  const identity = [network, scope, role, key];
  await store.run("INSERT INTO wallet_messages(network, scope, role, key, json) VALUES (?, ?, ?, ?, ?)",
    ...identity, JSON.stringify(message));
  await store.run(`
    DELETE FROM wallet_messages WHERE ${walletMessageIdentitySql} AND seq < (
      SELECT seq FROM wallet_messages WHERE ${walletMessageIdentitySql}
      ORDER BY seq DESC LIMIT 1 OFFSET ${maximumWalletMessages - 1}
    )
  `, ...identity, ...identity);
}

function parseDemoLot({ id, seller, state, revision }) {
  return { id, seller, state: JSON.parse(state), revision: Number(revision) };
}

export async function listDemoLots(store, run) {
  const rows = await store.all("SELECT id, seller, state, revision FROM demo_lots WHERE run = ? ORDER BY id", run);
  return rows.map(parseDemoLot);
}

export async function getDemoLot(store, run, id) {
  const row = await store.get("SELECT id, seller, state, revision FROM demo_lots WHERE run = ? AND id = ?", run, id);
  return row && parseDemoLot(row);
}

export async function writeDemoLot(store, run, { id, seller, state }, expectedRevision = null) {
  const json = JSON.stringify(state);
  if (expectedRevision === null) {
    const result = await store.run(`
      INSERT INTO demo_lots(run, id, seller, state, revision) VALUES (?, ?, ?, ?, 1)
      ON CONFLICT (run, id) DO NOTHING
    `, run, id, seller, json);
    return result.changes === 1;
  }
  const result = await store.run(`
    UPDATE demo_lots SET state = ?, revision = revision + 1
    WHERE run = ? AND id = ? AND seller = ? AND revision = ?
  `, json, run, id, seller, expectedRevision);
  return result.changes === 1;
}

export async function deleteDemoLots(store, run) {
  return (await store.run("DELETE FROM demo_lots WHERE run = ?", run)).changes;
}

function parseDemoTransaction({ id, run, key, role, status, json, updated }) {
  return { ...JSON.parse(json), id, run, key, role, status, updated: Number(updated) };
}

export async function getDemoTransaction(store, id) {
  const row = await store.get("SELECT id, run, key, role, status, json, updated FROM demo_transactions WHERE id = ?", id);
  return row && parseDemoTransaction(row);
}

export async function listDemoTransactions(store, { run, key, role, active }) {
  const filters = ["run = ?"];
  const values = [run];
  if (key !== undefined) {
    filters.push("key = ?");
    values.push(key);
  }
  if (role !== undefined) {
    filters.push("role = ?");
    values.push(role);
  }
  if (active === true) filters.push("status IN ('prepared', 'signed')");
  if (active === false) filters.push("status IN ('confirmed', 'failed')");
  const rows = await store.all(`
    SELECT id, run, key, role, status, json, updated FROM demo_transactions
    WHERE ${filters.join(" AND ")} ORDER BY updated DESC, id
  `, ...values);
  return rows.map(parseDemoTransaction);
}

export async function writeDemoTransaction(store, { id, run, key, role, status, updated, ...details }) {
  const result = await store.run(`
    INSERT INTO demo_transactions(id, run, key, role, status, json, updated) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET status = excluded.status, json = excluded.json, updated = excluded.updated
    WHERE demo_transactions.run = excluded.run AND demo_transactions.key = excluded.key
      AND demo_transactions.role = excluded.role
  `, id, run, key, role, status, JSON.stringify(details), updated);
  return result.changes === 1;
}
