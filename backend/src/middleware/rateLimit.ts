import rateLimit, { RateLimitRequestHandler } from 'express-rate-limit';
import { env, isTest } from '../config/env';

function handler(): void {
  // handled by the JSON limiter below
}

function skipInTest(): boolean {
  return isTest && process.env.ENABLE_RATE_LIMIT_TESTS !== 'true';
}

function jsonLimiter(message: string, windowMs: number, max: number): RateLimitRequestHandler {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    skip: skipInTest,
    handler: (_req, res) => {
      res.status(429).json({
        success: false,
        error: { code: 'RATE_LIMITED', message },
      });
    },
  });
}

export const apiLimiter: RateLimitRequestHandler = jsonLimiter(
  'Too many requests from this client, please try again shortly.',
  env.RATE_LIMIT_WINDOW_MS,
  env.RATE_LIMIT_MAX,
);

export const authLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: env.AUTH_RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
  handler: (_req, res) => {
    res.status(429).json({
      success: false,
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many authentication attempts. Please wait 15 minutes before trying again.',
      },
    });
  },
});

export const smsLimiter: RateLimitRequestHandler = jsonLimiter(
  'SMS sending rate limit exceeded.',
  env.SMS_RATE_LIMIT_WINDOW_MS,
  env.SMS_RATE_LIMIT_MAX,
);

export const exportLimiter: RateLimitRequestHandler = jsonLimiter(
  'Report export rate limit exceeded.',
  env.EXPORT_RATE_LIMIT_WINDOW_MS,
  env.EXPORT_RATE_LIMIT_MAX,
);

export const recoveryLimiter: RateLimitRequestHandler = jsonLimiter(
  'Too many recovery requests. Please wait before trying again.',
  env.RECOVERY_RATE_LIMIT_WINDOW_MS,
  env.RECOVERY_RATE_LIMIT_MAX,
);

export const penaltyScanLimiter: RateLimitRequestHandler = jsonLimiter(
  'Penalty scan rate limit exceeded.',
  env.PENALTY_SCAN_RATE_LIMIT_WINDOW_MS,
  env.PENALTY_SCAN_RATE_LIMIT_MAX,
);

export { handler as noopRateLimitHandler };
