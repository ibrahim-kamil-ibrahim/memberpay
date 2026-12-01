/**
 * Exact money arithmetic.
 *
 * EVERY monetary value in MembaPay is an integer number of minor units
 * (1/100 of a Birr). Floating point is never used for money — not in the
 * database, not in the API and not in the UI.
 *
 *   1250  =>  12.50 ETB
 */

export type Minor = bigint;

const MINOR_PER_MAJOR = 100n;

export function toMinor(amount: number | string): Minor {
  if (typeof amount === 'number') {
    if (!Number.isFinite(amount)) throw new Error('Invalid monetary amount');
    // Reject more than 2 decimal places instead of silently rounding money.
    if (!Number.isInteger(Math.round(amount * 100)) || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-9) {
      throw new Error(`Monetary amount ${amount} has more than 2 decimal places`);
    }
    return BigInt(Math.round(amount * 100));
  }
  const m = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(amount.trim());
  if (!m) throw new Error(`Invalid monetary amount: ${amount}`);
  const sign = m[1] ? -1n : 1n;
  const frac = (m[3] ?? '').padEnd(2, '0');
  return sign * (BigInt(m[2]) * MINOR_PER_MAJOR + BigInt(frac));
}

export function formatMinor(amount: Minor, fractionDigits = 2): string {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const major = abs / MINOR_PER_MAJOR;
  const minor = abs % MINOR_PER_MAJOR;
  const majorStr = major.toString();
  if (fractionDigits <= 0) return `${negative ? '-' : ''}${majorStr}`;
  return `${negative ? '-' : ''}${majorStr}.${minor.toString().padStart(2, '0')}`;
}

export function parseFormatted(value: string): Minor {
  return toMinor(value.replace(/[\s,]/g, ''));
}

export function addMinor(...values: Minor[]): Minor {
  return values.reduce((acc, v) => acc + v, 0n);
}

export function subMinor(a: Minor, b: Minor): Minor {
  return a - b;
}

export function sumMinor(values: Minor[]): Minor {
  return values.reduce((acc, v) => acc + v, 0n);
}

export function clampNonNegative(value: Minor): Minor {
  return value < 0n ? 0n : value;
}

/** JSON-safe representation (string, because JSON has no bigint). */
export function minorToString(value: Minor): string {
  return value.toString();
}

export function percentOfMinor(amount: Minor, percent: number): Minor {
  if (!Number.isFinite(percent)) throw new Error('Invalid percentage');
  // (amount * percent) / 100 using integer math only.
  const scaled = amount * BigInt(Math.round(percent * 100));
  return scaled / 10000n;
}

export function minMinor(a: Minor, b: Minor): Minor {
  return a < b ? a : b;
}

export function maxMinor(a: Minor, b: Minor): Minor {
  return a > b ? a : b;
}

export function isZero(value: Minor): boolean {
  return value === 0n;
}

/** Guard used when accepting user input. */
export function assertValidMinor(value: unknown, label = 'amount'): asserts value is Minor {
  if (typeof value !== 'bigint') throw new Error(`${label} must be an integer number of minor units`);
  if (value < 0n) throw new Error(`${label} cannot be negative`);
}
