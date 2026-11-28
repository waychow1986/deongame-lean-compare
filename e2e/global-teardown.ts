import { createPool } from '../server/db.js';

/** 删除本次运行的 schema（e2e_<运行号>） */
export default async function globalTeardown(): Promise<void> {
  const schema = process.env.E2E_SCHEMA;
  if (!schema || !/^e2e_[a-z0-9]+$/.test(schema)) return;
  const pool = createPool({ ...process.env, DB_SCHEMA: 'public' });
  try {
    await pool.query(`drop schema if exists ${schema} cascade`);
  } finally {
    await pool.end();
  }
}
