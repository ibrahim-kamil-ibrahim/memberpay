/**
 * Calendar-date utilities.
 *
 * A "CalendarDate" is the ISO string 'YYYY-MM-DD'. It is stored in PostgreSQL
 * as DATE and always refers to a calendar day in the configured timezone
 * (default Africa/Addis_Ababa — UTC+3, no DST).
 *
 * Money and dates are the two places where floating point would be fatal;
 * both are handled with integer/string arithmetic only.
 */
import { env } from '../config/env';

export type CalendarDate = string; // YYYY-MM-DD

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

export const APP_TIMEZONE = () => env.APP_TIMEZONE;

export function isCalendarDate(value: unknown): value is CalendarDate {
  if (typeof value !== 'string' || !ISO_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function assertCalendarDate(value: unknown, label = 'date'): CalendarDate {
  if (!isCalendarDate(value)) throw new Error(`${label} must be a valid date in YYYY-MM-DD format`);
  return value;
}

/** Today's calendar date in the application timezone. */
export function todayIn(tz: string = APP_TIMEZONE()): CalendarDate {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/**
 * Current hour of day (0-23) in the application timezone.
 *
 * Render runs in UTC, so `new Date().getHours()` is the UTC hour and does
 * not match the local date used in idempotency keys. Every "which hour is
 * it locally?" question must go through this helper.
 */
export function hourIn(tz: string = APP_TIMEZONE()): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  // Some ICU versions render midnight as '24' with hour12:false.
  return Number.isFinite(hour) ? hour % 24 : 0;
}

/** Current instant in the application timezone as { date, time }. */
export function nowIn(tz: string = APP_TIMEZONE()): { date: CalendarDate; time: string; weekday: number } {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hour12: false,
  });
  const parts = fmt.formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const map: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}:${get('second')}`,
    weekday: map[get('weekday')] ?? 0,
  };
}

/** CalendarDate -> Date stored in the DB (UTC midnight, DATE column). */
export function dateOnly(cd: CalendarDate): Date {
  assertCalendarDate(cd);
  return new Date(`${cd}T00:00:00.000Z`);
}

/** Date column value -> CalendarDate. */
export function toCalendarDate(value: Date | string): CalendarDate {
  if (typeof value === 'string') return assertCalendarDate(value.slice(0, 10));
  return value.toISOString().slice(0, 10);
}

export function addDays(cd: CalendarDate, days: number): CalendarDate {
  const [y, m, d] = cd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function addMonths(cd: CalendarDate, months: number): CalendarDate {
  const [y, m, d] = cd.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  const day = Math.min(d, lastDay); // clamp 31 Jan -> 28/29 Feb
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Number of calendar days from a to b (positive when b is later). */
export function diffDays(a: CalendarDate, b: CalendarDate): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

export function compareDates(a: CalendarDate, b: CalendarDate): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

export function minDate(a: CalendarDate, b: CalendarDate): CalendarDate {
  return a <= b ? a : b;
}

export function maxDate(a: CalendarDate, b: CalendarDate): CalendarDate {
  return a >= b ? a : b;
}

/** 0 = Sunday … 6 = Saturday (UTC-based, valid because TZ has no DST). */
export function weekdayOf(cd: CalendarDate): number {
  const [y, m, d] = cd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function dayOfMonth(cd: CalendarDate): number {
  return Number(cd.slice(8, 10));
}

export function monthKey(cd: CalendarDate): string {
  return cd.slice(0, 7); // YYYY-MM
}

export function startOfMonth(cd: CalendarDate): CalendarDate {
  return `${cd.slice(0, 7)}-01`;
}

export function endOfMonth(cd: CalendarDate): CalendarDate {
  const [y, m] = cd.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${cd.slice(0, 7)}-${String(last).padStart(2, '0')}`;
}

export function startOfWeek(cd: CalendarDate, weekStartsOn: 0 | 1 = 1): CalendarDate {
  const wd = weekdayOf(cd);
  const back = (wd - weekStartsOn + 7) % 7;
  return addDays(cd, -back);
}

export function endOfWeek(cd: CalendarDate, weekStartsOn: 0 | 1 = 1): CalendarDate {
  return addDays(startOfWeek(cd, weekStartsOn), 6);
}

export function startOfYear(cd: CalendarDate): CalendarDate {
  return `${cd.slice(0, 4)}-01-01`;
}

export function endOfYear(cd: CalendarDate): CalendarDate {
  return `${cd.slice(0, 4)}-12-31`;
}

const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatDate(cd: CalendarDate, locale: 'en' | 'om' | 'en-GB' = 'en'): string {
  const [y, m, d] = cd.split('-').map(Number);
  if (locale === 'en') return `${String(d).padStart(2, '0')} ${MONTHS_EN[m - 1]} ${y}`;
  try {
    return new Intl.DateTimeFormat(locale === 'om' ? 'en-GB' : locale, {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(y, m - 1, d)));
  } catch {
    return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
  }
}

export function formatDateLong(cd: CalendarDate, locale: 'en' | 'om' = 'en'): string {
  const [y, m, d] = cd.split('-').map(Number);
  try {
    return new Intl.DateTimeFormat(locale === 'om' ? 'en-GB' : 'en-GB', {
      weekday: 'long',
      day: '2-digit',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(y, m - 1, d)));
  } catch {
    return formatDate(cd, 'en');
  }
}

export function nowTimestamp(): Date {
  return new Date();
}

/** Offset of the application timezone from UTC, in hours (e.g. 3 for Addis Ababa). */
export function timezoneOffsetHours(instant: Date = new Date(), tz: string = APP_TIMEZONE()): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(instant);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? '0');
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  return Math.round((asUtc - instant.getTime()) / 3_600_000);
}

/** Converts a wall-clock time in the application timezone to a UTC instant. */
export function localWallTimeToUtc(cd: CalendarDate, hour: number, minute = 0): Date {
  const [y, m, d] = cd.split('-').map(Number);
  const naive = Date.UTC(y, m - 1, d, hour, minute, 0);
  const offset = timezoneOffsetHours(new Date(naive));
  return new Date(naive - offset * 3_600_000);
}

