/**
 * Storage on Neon Postgres (serverless HTTP driver).
 *  - runs(id, created_at, data jsonb): one JSON document per run
 *  - locks(key, expires_at): SET-NX-EX style locks / rate limits
 *  - seen_msgs(id): inbox message ids already looked at
 * Without DATABASE_URL (local dev / tests only) an in-memory store is used.
 */
import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import type { Run } from "./types";
import { installDnsFallback } from "./dns-fallback";

installDnsFallback(); // local dev only: retries DNS through public resolvers when the network refuses lookups

export class StoreError extends Error {}

const MAX_LOG = 1500;

const dbUrl = () => process.env.DATABASE_URL || process.env.POSTGRES_URL || "";

// ---------- in-memory fallback (never used on Vercel) ----------
interface Mem { runs: Map<string, { created: number; json: string }>; locks: Map<string, number>; seen: Set<string> }
const gx = globalThis as unknown as { __bbMem?: Mem; __bbSchema?: Promise<void> };
function mem(): Mem {
  if (!gx.__bbMem) gx.__bbMem = { runs: new Map(), locks: new Map(), seen: new Set() };
  return gx.__bbMem;
}

let sqlFn: NeonQueryFunction<false, false> | null = null;
function sql(): NeonQueryFunction<false, false> | null {
  const url = dbUrl();
  if (!url) {
    if (process.env.VERCEL) throw new StoreError("Database is not configured (DATABASE_URL missing).");
    return null;
  }
  if (!sqlFn) sqlFn = neon(url);
  return sqlFn;
}

async function db(): Promise<NeonQueryFunction<false, false> | null> {
  const s = sql();
  if (!s) return null;
  if (!gx.__bbSchema) {
    gx.__bbSchema = (async () => {
      await s`CREATE TABLE IF NOT EXISTS runs (id text PRIMARY KEY, created_at timestamptz NOT NULL, data jsonb NOT NULL)`;
      await s`CREATE INDEX IF NOT EXISTS runs_created_idx ON runs (created_at DESC)`;
      await s`CREATE TABLE IF NOT EXISTS locks (key text PRIMARY KEY, expires_at timestamptz NOT NULL)`;
      await s`CREATE TABLE IF NOT EXISTS seen_msgs (id text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())`;
      await s`CREATE TABLE IF NOT EXISTS meta (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`;
    })().catch((e) => {
      gx.__bbSchema = undefined;
      throw e;
    });
  }
  await gx.__bbSchema;
  return s;
}

async function wrap<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof StoreError) throw e;
    throw new StoreError(`Database error: ${(e as Error).message}`);
  }
}

export const usingMemory = () => !dbUrl() && !process.env.VERCEL;

export async function ping(): Promise<boolean> {
  return wrap(async () => {
    const s = await db();
    if (!s) return true;
    const r = await s`SELECT 1 AS ok`;
    return r[0]?.ok === 1;
  });
}

export async function getRun(id: string): Promise<Run | null> {
  return wrap(async () => {
    const s = await db();
    if (!s) {
      const r = mem().runs.get(id);
      return r ? (JSON.parse(r.json) as Run) : null;
    }
    const rows = await s`SELECT data FROM runs WHERE id = ${id}`;
    return rows.length ? (rows[0].data as Run) : null;
  });
}

export async function saveRun(run: Run): Promise<void> {
  if (run.log.length > MAX_LOG) run.log = run.log.slice(-MAX_LOG);
  if (run.processedIds.length > 2000) run.processedIds = run.processedIds.slice(-2000);
  const json = JSON.stringify(run);
  await wrap(async () => {
    const s = await db();
    if (!s) {
      mem().runs.set(run.id, { created: Date.parse(run.createdAt), json });
      return;
    }
    await s`INSERT INTO runs (id, created_at, data) VALUES (${run.id}, ${run.createdAt}, ${json}::jsonb)
            ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`;
  });
}

/** Runs, newest first. */
export async function listRuns(limit = 50): Promise<Run[]> {
  return wrap(async () => {
    const s = await db();
    if (!s) {
      return [...mem().runs.values()]
        .sort((a, b) => b.created - a.created)
        .slice(0, limit)
        .map((r) => JSON.parse(r.json) as Run);
    }
    const rows = await s`SELECT data FROM runs ORDER BY created_at DESC LIMIT ${limit}`;
    return rows.map((r) => r.data as Run);
  });
}

/** Like Redis SET key NX EX ttl. Returns true when acquired. */
export async function setNx(key: string, ttlSec: number): Promise<boolean> {
  return wrap(async () => {
    const s = await db();
    if (!s) {
      const exp = mem().locks.get(key);
      if (exp && exp > Date.now()) return false;
      mem().locks.set(key, Date.now() + ttlSec * 1000);
      return true;
    }
    const rows = await s`INSERT INTO locks (key, expires_at) VALUES (${key}, now() + make_interval(secs => ${ttlSec}))
      ON CONFLICT (key) DO UPDATE SET expires_at = EXCLUDED.expires_at WHERE locks.expires_at < now()
      RETURNING key`;
    return rows.length === 1;
  });
}

export async function del(key: string): Promise<void> {
  await wrap(async () => {
    const s = await db();
    if (!s) {
      mem().locks.delete(key);
      return;
    }
    await s`DELETE FROM locks WHERE key = ${key}`;
  });
}

export const lockRun = (id: string) => setNx(`lock:${id}`, 60); // >= function maxDuration, so a lock never expires mid-tick
export const unlockRun = (id: string) => del(`lock:${id}`);

/** Acquire the run lock, waiting up to `waitMs`. */
export async function lockRunWait(id: string, waitMs = 12000): Promise<boolean> {
  const end = Date.now() + waitMs;
  while (true) {
    if (await lockRun(id)) return true;
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 400));
  }
}

/** Returns the ids not yet looked at. */
export async function seenFilter(ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  return wrap(async () => {
    const s = await db();
    if (!s) return ids.filter((i) => !mem().seen.has(i));
    const rows = await s`SELECT id FROM seen_msgs WHERE id = ANY(${ids})`;
    const seen = new Set(rows.map((r) => r.id as string));
    return ids.filter((i) => !seen.has(i));
  });
}

export async function markSeen(ids: string[]): Promise<void> {
  if (!ids.length) return;
  await wrap(async () => {
    const s = await db();
    if (!s) {
      ids.forEach((i) => mem().seen.add(i));
      return;
    }
    await s`INSERT INTO seen_msgs (id) SELECT unnest(${ids}::text[]) ON CONFLICT DO NOTHING`;
  });
}

// ---------- small key/value metadata (e.g. last tick, for monitoring) ----------
const memMeta = new Map<string, unknown>();

export async function setMeta(key: string, value: unknown): Promise<void> {
  await wrap(async () => {
    const s = await db();
    if (!s) {
      memMeta.set(key, value);
      return;
    }
    await s`INSERT INTO meta (key, value, updated_at) VALUES (${key}, ${JSON.stringify(value)}::jsonb, now())
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
  });
}

export async function getMeta<T>(key: string): Promise<T | null> {
  return wrap(async () => {
    const s = await db();
    if (!s) return (memMeta.get(key) as T) ?? null;
    const rows = await s`SELECT value FROM meta WHERE key = ${key}`;
    return rows.length ? (rows[0].value as T) : null;
  });
}
