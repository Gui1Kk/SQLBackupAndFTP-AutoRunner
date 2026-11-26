import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../../services/shared/src/db.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrations = path.resolve(here, '../postgres/init');
const client = await pool.connect();

try {
  await client.query('SELECT pg_advisory_lock(82130, 0)');
  const applied = new Set<string>();
  const reg = await client.query(`SELECT to_regclass('public.ar_schema_migrations') AS tbl`);
  if (reg.rows[0]?.tbl) {
    const existing = await client.query(`SELECT version FROM ar_schema_migrations`);
    for (const row of existing.rows) applied.add(row.version);
  }

  const files = (await fs.readdir(migrations))
    .filter((file) => /^\d+_.*\.sql$/.test(file))
    .sort();

  for (const file of files) {
    const version = path.basename(file, '.sql');
    if (applied.has(version)) {
      console.log(JSON.stringify({ ok: true, migration: version, skipped: true }));
      continue;
    }
    const sql = await fs.readFile(path.join(migrations, file), 'utf8');
    await client.query(sql);
    await client.query(
      `INSERT INTO ar_schema_migrations(version) VALUES($1) ON CONFLICT DO NOTHING`,
      [version],
    );
    applied.add(version);
    console.log(JSON.stringify({ ok: true, migration: version, skipped: false }));
  }
} finally {
  await client.query('SELECT pg_advisory_unlock(82130, 0)').catch(() => {});
  client.release();
  await pool.end();
}
