import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { env } from '../config/env';

const gzipAsync = promisify(gzip);
const backupDir = path.resolve(process.cwd(), 'backups');
const FILE_RE = /^membapay-\d{4}-\d{2}-\d{2}T[\d-]+Z\.sql\.gz(\.enc)?$/;

function pgDump(): Promise<string> {
  return new Promise((resolve, reject) => {
    // The URL is passed as a single argument (never logged or echoed).
    execFile('pg_dump', [env.DATABASE_URL], { maxBuffer: 512 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(stderr?.trim() || err.message));
        return;
      }
      resolve(stdout);
    });
  });
}

/** Encrypt compressed bytes with a passphrase (AES-256-GCM). Layout:
 *  salt(16) | iv(12) | authTag(16) | ciphertext. */
export function encryptBackup(compressed: Buffer, passphrase: string): Buffer {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(passphrase, salt, 32);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  return Buffer.concat([salt, iv, cipher.getAuthTag(), encrypted]);
}

/** Reverse of encryptBackup — used by restore.ts. */
export function decryptBackup(payload: Buffer, passphrase: string): Buffer {
  const salt = payload.subarray(0, 16);
  const iv = payload.subarray(16, 28);
  const tag = payload.subarray(28, 44);
  const encrypted = payload.subarray(44);
  const key = crypto.scryptSync(passphrase, salt, 32);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

/** Keep only the newest N backup files (by mtime). Returns removed names. */
export function pruneBackups(keep: number, dir = backupDir): string[] {
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((name) => FILE_RE.test(name))
    .map((name) => ({ name, mtime: fs.statSync(path.join(dir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  const removed: string[] = [];
  for (const file of files.slice(Math.max(0, keep))) {
    fs.unlinkSync(path.join(dir, file.name));
    removed.push(file.name);
  }
  return removed;
}

/** pg_dump → gzip → optional AES-GCM → timestamped file, then retention. */
export async function createBackup(): Promise<string> {
  const sql = await pgDump();
  let payload: Buffer = await gzipAsync(Buffer.from(sql));
  let suffix = '.sql.gz';
  if (env.BACKUP_PASSPHRASE) {
    payload = encryptBackup(payload, env.BACKUP_PASSPHRASE);
    suffix = '.sql.gz.enc';
  }
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outFile = path.join(backupDir, `membapay-${stamp}${suffix}`);
  await fs.promises.writeFile(outFile, new Uint8Array(payload), { mode: 0o600 });
  pruneBackups(env.BACKUP_KEEP);
  return outFile;
}

if (require.main === module) {
  createBackup()
    .then((file) => console.log(`Database backup created: ${file}`))
    .catch((err: unknown) => {
      console.error('Backup failed:', err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
