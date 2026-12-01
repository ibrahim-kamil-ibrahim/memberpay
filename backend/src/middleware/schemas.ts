import { z } from 'zod';
import { toMinor } from '../lib/money';
import { isCalendarDate } from '../lib/dates';

/** Accepts money as a minor-unit string/number (preferred) or a major-unit decimal. */
export const minorAmount = z
  .union([z.string(), z.number()])
  .transform((value, ctx) => {
    try {
      if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new Error('not finite');
        return toMinor(value);
      }
      const trimmed = value.trim();
      if (/^-?\d+$/.test(trimmed)) return BigInt(trimmed); // already minor units
      return toMinor(trimmed); // decimal string like "125.50"
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid monetary amount' });
      return z.NEVER;
    }
  })
  .refine((v) => v > 0n, { message: 'Amount must be greater than zero' });

export const optionalMinorAmount = z
  .union([z.string(), z.number()])
  .transform((value, ctx) => {
    try {
      if (typeof value === 'number') return toMinor(value);
      const trimmed = value.trim();
      if (/^-?\d+$/.test(trimmed)) return BigInt(trimmed);
      return toMinor(trimmed);
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid monetary amount' });
      return z.NEVER;
    }
  });

export const calendarDate = z.string().refine(isCalendarDate, 'Date must be YYYY-MM-DD');

export const pagination = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(25),
});

export const uuid = z.string().uuid('Invalid identifier');

export const phone = z.string().min(6).max(20);

export const passwordPolicy = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(200)
  .regex(/[a-z]/, 'Must contain a lowercase letter')
  .regex(/[A-Z]/, 'Must contain an uppercase letter')
  .regex(/\d/, 'Must contain a digit')
  .regex(/[^A-Za-z0-9]/, 'Must contain a symbol');

export function toIsoDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}
