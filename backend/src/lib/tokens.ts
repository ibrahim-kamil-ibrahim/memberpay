import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { errors } from './errors';

export interface AccessPayload {
  sub: string; // admin id
  tv: number; // token version — invalidates all sessions on password change
  uname: string;
  type: 'access';
}

export function signAccessToken(payload: Omit<AccessPayload, 'type'>): string {
  return jwt.sign({ ...payload, type: 'access' }, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_TTL as jwt.SignOptions['expiresIn'],
    issuer: 'membapay',
    audience: 'membapay-admin',
  });
}

export function verifyAccessToken(token: string): AccessPayload {
  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      issuer: 'membapay',
      audience: 'membapay-admin',
    }) as AccessPayload;
    if (decoded.type !== 'access') throw errors.unauthorized('Invalid token type');
    return decoded;
  } catch (err) {
    if (err instanceof Error && err.name === 'TokenExpiredError') {
      throw errors.unauthorized('Session expired, please sign in again');
    }
    throw errors.unauthorized('Invalid or expired session');
  }
}
