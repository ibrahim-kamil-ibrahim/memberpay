import rateLimit, { RateLimitRequestHandler } from 'express-rate-limit';
import { env, isTest } from '../config/env';
import { errors } from '../lib/errors';

function handler(): void {
  // handled by the JSON limiter below
}

const jsonLimiter = (message: string): RateLimitRequestHandler =>
  rateLimit({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    max: env.RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => isTest && process.env.ENABLE_RATE_LIMIT_TESTS !== 'true',
    handler: (_req, res) => {
      res.status(429).json({
        success: false,
        error: { code: 'RATE_LIMITED', message },
      });
    },
  });

export const apiLimiter: RateLimitRequestHandler = jsonLimiter(
  'Too many requests from this client, please try again shortly.',
);

export const authLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: env.AUTH_RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isTest && process.env.ENABLE_RATE_LIMIT_TESTS !== 'true',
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

export const smsLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isTest && process.env.ENABLE_RATE_LIMIT_TESTS !== 'true',
  handler: (_req, res) => {
    res.status(429).json({
      success: false,
      error: { code: 'RATE_LIMITED', message: 'SMS sending rate limit exceeded.' },
    });
  },
});

export { handler as noopRateLimitHandler };
