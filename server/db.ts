import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { logger } from './log.js';

export type Db = pg.Pool;

const SCHEMA_RE = /^[a-z_][a-z0-9_]{0,62}$/;

/** 只从平台注入的 AIDH_DEP_GAME_DB_* 读取连接信息（TD-010） */
export function dbConfigFromEnv(env: NodeJS.ProcessEnv = process.env): pg.PoolConfig {
  const mode = env.AIDH_DEP_GAME_DB_AUTH_MODE || 'credential';
  if (mode !== 'credential') throw new Error(`unsupported game-db auth mode: ${mode}`);
  const address = env.AIDH_DEP_GAME_DB_ADDRESS;
  if (!address) throw new Error('AIDH_DEP_GAME_DB_ADDRESS is not set');
  const idx = address.lastIndexOf(':');
  const host = idx > 0 ? address.slice(0, idx) : address;
  const port = idx > 0 ? Number(address.slice(idx + 1)) : 5432;
  const schema = dbSchema(env);
  return {
    host,
    port,
    database: env.AIDH_DEP_GAME_DB_DATABASE,
    user: env.AIDH_DEP_GAME_DB_USERNAME,
    password: env.AIDH_DEP_GAME_DB_PASSWORD,
    max: 10,
    options: `-c search_path=${schema}`,
  };
}

export function dbSchema(env: NodeJS.ProcessEnv = process.env): string {
  const schema = env.DB_SCHEMA || 'public';
  if (!SCHEMA_RE.test(schema)) throw new Error('invalid DB_SCHEMA');
  return schema;
}

export function createPool(env: NodeJS.ProcessEnv = process.env): Db {
  const pool = new pg.Pool(dbConfigFromEnv(env));
  pool.on('error', (err) => logger.error({ err }, 'database pool error'));
  return pool;
}

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

/** 启动时执行未执行过的迁移（TD-009），执行期间持有 advisory lock */
export async function migrate(pool: Db, schema: string): Promise<void> {
  const client = await pool.connect();
  const lockKey = `deongame-migrate-${schema}`;
  try {
    await client.query('select pg_advisory_lock(hashtext($1))', [lockKey]);
    if (schema !== 'public') await client.query(`create schema if not exists ${schema}`);
    await client.query(
      'create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())',
    );
    const done = new Set((await client.query('select name from schema_migrations')).rows.map((r) => r.name as string));
    const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      if (done.has(f)) continue;
      await client.query('begin');
      try {
        await client.query(readFileSync(join(migrationsDir, f), 'utf8'));
        await client.query('insert into schema_migrations(name) values ($1)', [f]);
        await client.query('commit');
        logger.info({ migration: f }, 'migration applied');
      } catch (err) {
        await client.query('rollback');
        throw err;
      }
    }
  } finally {
    await client.query('select pg_advisory_unlock(hashtext($1))', [lockKey]).catch(() => undefined);
    client.release();
  }
}

export async function waitForDb(pool: Db, timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  for (;;) {
    try {
      await pool.query('select 1');
      return;
    } catch (err) {
      if (Date.now() - start > timeoutMs) throw err;
      logger.warn('database not reachable yet, retrying');
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}
