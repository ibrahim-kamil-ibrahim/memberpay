import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { env } from '../config/env';

const BCRYPT_ROUNDS = env.NODE_ENV === 'production' ? 12 : 10;

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, BCRYPT_ROUNDS);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  try {
    return await bcrypt.compare(plain, hash);
  } catch {
    return false;
  }
}

export interface PasswordPolicyResult {
  ok: boolean;
  errors: string[];
}

/** Admin password policy: 4 to 10 characters. */
export function checkPasswordPolicy(password: string): PasswordPolicyResult {
  const errors: string[] = [];
  if (password.length < 4) errors.push('Password must be at least 4 characters long');
  if (password.length > 10) errors.push('Password must be at most 10 characters long');
  return { ok: errors.length === 0, errors };
}

/** Opaque token hashing for refresh tokens (never store raw tokens). */
export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes = 48): string {
  return crypto.randomBytes(bytes).toString('base64url');
}
