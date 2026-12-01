/**
 * JSON helpers — Prisma represents money as `bigint`, which JSON.stringify
 * cannot serialise. Every API response goes through toJson(), which converts
 * bigints to strings so no money value is ever coerced to a JS number.
 */
import type { Prisma } from '@prisma/client';

export type Json = Record<string, unknown> | unknown[];

export function toJson<T>(value: T): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(toJson);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = toJson(v);
    }
    return out;
  }
  return value;
}

/** Prisma Decimal (if ever used) also needs conversion. */
export function isPrismaDecimal(v: unknown): v is Prisma.Decimal {
  return typeof v === 'object' && v !== null && 'toFixed' in (v as object) && typeof (v as { toFixed?: unknown }).toFixed === 'function';
}

export function parseJsonField<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
}
