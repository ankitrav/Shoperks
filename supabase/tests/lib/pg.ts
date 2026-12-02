// Test helpers: local Postgres connection, DB rebuild (v1 prod schema + all migrations), and an Rpc
// that behaves like supabase-js rpc() (scalar functions return the value, table functions an array).

import pg from "pg";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Rpc } from "../../functions/_shared/db.ts";

const here = dirname(fileURLToPath(import.meta.url));
export const SUPABASE_DIR = join(here, "..", "..");
export const MIGRATIONS_DIR = join(SUPABASE_DIR, "migrations");

export const PG_CONFIG = {
  host: process.env.PGHOST ?? "127.0.0.1",
  port: Number(process.env.PGPORT ?? 5437),
  user: process.env.PGUSER ?? "postgres",
  database: process.env.PGDATABASE ?? "shoperks_test",
};

export function newPool(max = 10, extra: Partial<pg.PoolConfig> = {}): pg.Pool {
  return new pg.Pool({ ...PG_CONFIG, max, ...extra });
}

export const U2_DRAFT_DIR = join(SUPABASE_DIR, "migrations_v2_draft_u2");

/** Sequence number of a migration file name: "20261128000017_u2_claim_consent.sql" -> 17. */
export function migrationSeq(f: string): number {
  const m = /(?:^|\/)\d{8}(\d{6})_/.exec(f);
  return m ? Number(m[1]) : NaN;
}
const slug = (f: string) => f.replace(/^.*\//, "").replace(/^\d{14}_/, "");

/**
 * Final migrations in order, plus (WP18/19, Update 2 parallel work) any U2 DRAFT migration that has no final
 * file yet and sorts below the newest final one. Example: 017 and 018 are final while 014 to 016 are still
 * drafts owned by other work packages, so the drafts are applied in their place. A draft drops out as soon
 * as a final file with the same sequence number or the same name exists. Drafts come back as paths relative
 * to MIGRATIONS_DIR ("../migrations_v2_draft_u2/<file>"), so join(MIGRATIONS_DIR, f) works for every entry.
 */
export function migrationFiles(): string[] {
  const finals = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  const maxFinal = Math.max(0, ...finals.map(migrationSeq).filter((n) => Number.isFinite(n)));
  const finalSeqs = new Set(finals.map(migrationSeq));
  const finalSlugs = new Set(finals.map(slug));
  let drafts: string[] = [];
  try {
    drafts = readdirSync(U2_DRAFT_DIR).filter((f) => f.endsWith(".sql"))
      .filter((f) => migrationSeq(f) < maxFinal && !finalSeqs.has(migrationSeq(f)) && !finalSlugs.has(slug(f)))
      .map((f) => `../migrations_v2_draft_u2/${f}`);
  } catch { /* no draft folder */ }
  return [...finals, ...drafts].sort((a, b) => migrationSeq(a) - migrationSeq(b) || a.localeCompare(b));
}

/** Only the files in supabase/migrations/ (what a deploy would apply). */
export function finalMigrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
}

async function runFile(client: pg.PoolClient | pg.Client, path: string) {
  await client.query(readFileSync(path, "utf8"));
}

/** Rebuilds the test DB: wipe, Supabase emulation, v1 prod schema + seed, then migrations (optionally up to N). */
export async function resetDb(opts: { migrations?: number; seed?: boolean } = {}): Promise<void> {
  const client = new pg.Client(PG_CONFIG);
  await client.connect();
  try {
    await client.query("set client_min_messages = warning");
    for (const f of ["reset.sql", "00_supabase_env.sql", "01_v1_schema.sql"]) {
      await runFile(client, join(here, "..", "sql", f));
    }
    if (opts.seed !== false) await runFile(client, join(here, "..", "sql", "02_v1_seed.sql"));
    const files = migrationFiles().slice(0, opts.migrations ?? undefined);
    for (const f of files) await runFile(client, join(MIGRATIONS_DIR, f));
  } finally {
    await client.end();
  }
}

/** supabase-js-like rpc over node-postgres, executed as service_role (like the edge functions). */
export function pgRpc(pool: pg.Pool): Rpc {
  return async (fn, args) => {
    const names = Object.keys(args);
    const params = names.map((n) => {
      const v = args[n];
      // Plain arrays of scalars go as Postgres arrays (bigint[], text[]) like PostgREST does; objects as JSON.
      if (Array.isArray(v) && v.every((x) => x === null || typeof x !== "object")) return v;
      return v !== null && typeof v === "object" && !(v instanceof Date) ? JSON.stringify(v) : v;
    });
    const call = `public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")})`;
    const client = await pool.connect();
    try {
      await client.query("set role service_role");
      const res = await client.query(`select * from ${call}`, params);
      if (res.fields.length === 1 && res.fields[0].name === fn) return res.rows[0]?.[fn] ?? null;
      return res.rows;
    } finally {
      await client.query("reset role").catch(() => {});
      client.release();
    }
  };
}

export async function q<T = Record<string, unknown>>(pool: pg.Pool, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await pool.query(sql, params)).rows as T[];
}
