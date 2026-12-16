import 'dotenv/config';
import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().optional(),
  QUEUE_BACKEND: z.enum(['postgres', 'bullmq']).default('postgres'),
  WORKER_ENABLED: z.enum(['true', 'false']).default('true'),

  SMS_ENABLED: z.string().default('true'),
  SMS_PROVIDER: z.string().optional(),
  GEEZSMS_TOKEN: z.string().optional(),
  GEEZSMS_SENDER: z.string().optional(),
  GEEZSMS_SHORTCODE_ID: z.string().optional(),
  SMS_FAILURE_THRESHOLD: z.coerce.number().int().positive().default(5),

  JWT_ACCESS_SECRET: z.string().min(16),
  JWT_REFRESH_SECRET: z.string().min(16),
  JWT_ACCESS_TTL: z.string().default('30m'),
  JWT_REFRESH_TTL: z.string().default('30d'),

  CORS_ORIGINS: z.string().default('*'),
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
  LOG_LEVEL: z.string().default('info'),

  APP_TIMEZONE: z.string().default('Africa/Addis_Ababa'),
  CURRENCY: z.string().default('ETB'),
  CURRENCY_SYMBOL: z.string().default('Birr'),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().default(300),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().default(8),
  SMS_RATE_LIMIT_MAX: z.coerce.number().default(30),
  SMS_RATE_LIMIT_WINDOW_MS: z.coerce.number().default(60_000),
  EXPORT_RATE_LIMIT_MAX: z.coerce.number().default(5),
  EXPORT_RATE_LIMIT_WINDOW_MS: z.coerce.number().default(60_000),
  RECOVERY_RATE_LIMIT_MAX: z.coerce.number().default(3),
  RECOVERY_RATE_LIMIT_WINDOW_MS: z.coerce.number().default(3_600_000),
  PENALTY_SCAN_RATE_LIMIT_MAX: z.coerce.number().default(5),
  PENALTY_SCAN_RATE_LIMIT_WINDOW_MS: z.coerce.number().default(60_000),
  MAX_LOGIN_ATTEMPTS: z.coerce.number().default(5),
  LOGIN_LOCK_MINUTES: z.coerce.number().default(15),

  BASE_URL: z.string().default('http://localhost:4000'),
  SETUP_TOKEN: z.string().optional(),
  SENTRY_DSN: z.string().optional(),
  BACKUP_KEEP: z.coerce.number().default(14),
  BACKUP_PASSPHRASE: z.string().optional(),
});

export type Env = z.infer<typeof EnvSchema>;

function load(): Env {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n  ');
    throw new Error(`Invalid environment configuration:\n  ${issues}`);
  }
  return parsed.data;
}

export const env: Env = load();

export const isProd = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
