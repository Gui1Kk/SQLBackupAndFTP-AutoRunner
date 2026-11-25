import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../../services/shared/src/db.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrations = path.resolve(here, '../postgres/init');
try {
  for (const file of (await fs.readdir(migrations)).filter((file) => /^\d+_.*\.sql$/.test(file)).sort()) {
    await pool.query(await fs.readFile(path.join(migrations, file), 'utf8'));
    console.log(JSON.stringify({ ok: true, migration: path.basename(file, '.sql') }));
  }
} finally {
  await pool.end();
}
