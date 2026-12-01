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

/** Admin password policy — deliberately strict because there is one admin. */
export function checkPasswordPolicy(password: string): PasswordPolicyResult {
  const errors: string[] = [];
  if (password.length < 10) errors.push('Password must be at least 10 characters long');
  if (!/[a-z]/.test(password)) errors.push('Password must contain a lowercase letter');
  if (!/[A-Z]/.test(password)) errors.push('Password must contain an uppercase letter');
  if (!/\d/.test(password)) errors.push('Password must contain a digit');
  if (!/[^A-Za-z0-9]/.test(password)) errors.push('Password must contain a symbol');
  const common = ['password', '12345678', 'qwerty', 'letmein', 'admin123', 'membapay'];
  if (common.some((c) => password.toLowerCase().includes(c))) {
    errors.push('Password contains a commonly used word');
  }
  return { ok: errors.length === 0, errors };
}

/** Opaque token hashing for refresh tokens (never store raw tokens). */
export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes = 48): string {
  return crypto.randomBytes(bytes).toString('base64url');
}
