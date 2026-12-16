import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { env } from '../config/env';
import { scrubSensitive } from '../lib/redact';
import { decryptBackup } from './backup';

export interface RestoreArgs {
  dbName?: string;
  file?: string;
  confirm: boolean;
}

export function parseArgs(argv: string[]): RestoreArgs {
  const out: RestoreArgs = { confirm: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--db') out.dbName = argv[++i];
    else if (arg === '--file') out.file = argv[++i];
    else if (arg === '--confirm') out.confirm = true;
    else if (!arg.startsWith('--')) out.file = arg;
  }
  return out;
}

/**
 * Safety gate. RESTORE REFUSES unless BOTH an explicit target database name
 * AND --confirm are given. DATABASE_URL is never used as an implicit target.
 */
export function validateRestoreArgs(args: RestoreArgs): string | null {
  if (!args.dbName) return 'Refusing: --db <database-name> is required (never defaults to DATABASE_URL)';
  if (!/^[A-Za-z0-9_-]+$/.test(args.dbName)) return 'Refusing: invalid database name';
  if (!args.confirm) return 'Refusing: --confirm is required';
  if (!args.file) return 'Refusing: --file <backup-file> is required';
  if (!fs.existsSync(args.file)) return 'Refusing: backup file not found';
  return null;
}

/** Derive credentials/host from DATABASE_URL but ALWAYS use the explicit name. */
export function buildTargetUrl(dbName: string): string {
  const url = new URL(env.DATABASE_URL);
  url.pathname = `/${dbName}`;
  return url.toString();
}

export async function runRestore(argv: string[] = process.argv.slice(2)): Promise<void> {
  const args = parseArgs(argv);
  const problem = validateRestoreArgs(args);
  if (problem) {
    console.error(problem);
    process.exitCode = 2;
    return;
  }
  const dbName = args.dbName!;
  const target = buildTargetUrl(dbName);
  const host = new URL(target).hostname;
  console.log(`Restoring backup ${args.file} into ${host}/${dbName}`);

  let payload: Buffer = fs.readFileSync(args.file!);
  if (args.file!.endsWith('.enc')) {
    if (!env.BACKUP_PASSPHRASE) {
      console.error('Refusing: BACKUP_PASSPHRASE is required for an encrypted backup');
      process.exitCode = 2;
      return;
    }
    payload = decryptBackup(payload, env.BACKUP_PASSPHRASE);
  }
  const sql = gunzipSync(payload);

  const result = spawnSync('psql', [target, '-v', 'ON_ERROR_STOP=1'], {
    input: sql.toString('utf8'),
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    console.error(`Restore failed: ${scrubSensitive((result.stderr || 'psql exited non-zero').slice(0, 500))}`);
    process.exitCode = 1;
    return;
  }
  console.log('Restore complete');
}

if (require.main === module) {
  void runRestore();
}
