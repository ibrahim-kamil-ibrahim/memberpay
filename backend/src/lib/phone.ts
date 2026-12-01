/**
 * Phone number normalisation for Ethiopian SMS delivery.
 *
 * Accepts local forms (0911..., 09..., +2519..., 2519...) and normalises to
 * the international form without symbols: 2519XXXXXXXX
 * Also provides an E.164 form for gateways that require it.
 */

const ETH_MOBILE = /^251(9\d{8}|7\d{8})$/; // 9xx (Ethio Telecom mobile) and 7xx (Safaricom Ethiopia)
const ETH_LOCAL = /^0(9\d{8}|7\d{8})$/;

export type PhoneNormalisation =
  | { ok: true; e164: string; gateway: string; national: string }
  | { ok: false; reason: string };

export function normalisePhone(raw: string | null | undefined): PhoneNormalisation {
  if (!raw) return { ok: false, reason: 'Phone number is required' };
  const cleaned = raw.replace(/[^\d+]/g, '');
  if (cleaned.length < 9) return { ok: false, reason: 'Phone number is too short' };
  if (cleaned.length > 16) return { ok: false, reason: 'Phone number is too long' };

  let candidate = cleaned;
  if (candidate.startsWith('+')) candidate = candidate.slice(1);
  if (candidate.startsWith('00')) candidate = candidate.slice(2);

  let national: string;
  if (candidate.startsWith('251')) {
    national = candidate.slice(3);
  } else if (ETH_LOCAL.test(candidate)) {
    national = candidate.slice(1);
  } else {
    return { ok: false, reason: 'Unsupported phone number format (expected Ethiopian number)' };
  }

  const e164 = `251${national}`;
  if (!ETH_MOBILE.test(e164)) {
    return { ok: false, reason: 'Unsupported Ethiopian phone number (expected 09xx or 07xx)' };
  }

  return {
    ok: true,
    e164,
    gateway: `+${e164}`,
    national: `0${national}`,
  };
}

export function isValidPhone(raw: string | null | undefined): boolean {
  return normalisePhone(raw).ok;
}

export function maskPhone(raw: string | null | undefined): string {
  if (!raw) return '';
  const n = raw.replace(/\D/g, '');
  if (n.length < 6) return n;
  return `${n.slice(0, 5)}****${n.slice(-3)}`;
}
