import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { env } from '../config/env';

const backupDir = path.resolve(process.cwd(), 'backups');
fs.mkdirSync(backupDir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outFile = path.join(backupDir, `membapay-${stamp}.sql`);

execFile('pg_dump', [env.DATABASE_URL, '-f', outFile], (err, _stdout, stderr) => {
  if (err) {
    console.error('Backup failed:', stderr || err.message);
    process.exit(1);
  }
  console.log(`Database backup created: ${outFile}`);
});

