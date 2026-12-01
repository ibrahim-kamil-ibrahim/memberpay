import pino from 'pino';
import { env, isTest } from '../config/env';

export const logger = pino({
  level: process.env.LOG_LEVEL ?? (isTest ? 'silent' : env.LOG_LEVEL),
  transport:
    !isTest && process.env.NODE_ENV !== 'production'
      ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } }
      : undefined,
  redact: {
    paths: [
      'req.headers.authorization',
      'password',
      'newPassword',
      'currentPassword',
      'apiKey',
      'apiSecret',
      'token',
      '*.apiKey',
      '*.apiSecret',
      'passwordHash',
      'tokenHash',
    ],
    censor: '[REDACTED]',
  },
});

export type Logger = typeof logger;
