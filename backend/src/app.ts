import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env';
import { prisma } from './db/prisma';
import { requestContext } from './middleware/requestContext';
import { requireAuth } from './middleware/auth';
import { apiLimiter } from './middleware/rateLimit';
import { getProviderHealth } from './sms/providerHealth';
import { logger } from './lib/logger';
import { wildcardCorsWarning } from './lib/cors';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { openApiSpec } from './docs/openapi';

import authRoutes from './routes/auth';
import dashboardRoutes from './routes/dashboard';
import memberRoutes from './routes/members';
import scheduleRoutes from './routes/schedules';
import paymentRoutes from './routes/payments';
import penaltyRoutes from './routes/penalties';
import smsRoutes from './routes/sms';
import reportRoutes from './routes/reports';
import settingsRoutes from './routes/settings';
import adminRoutes from './routes/admin';

export function createApp(): express.Express {
  const app = express();

  if (env.TRUST_PROXY === 'true') {
    app.set('trust proxy', 1);
  }

  app.use(helmet());
  const corsWarning = wildcardCorsWarning(env);
  if (corsWarning) {
    logger.warn(corsWarning);
  }
  const origins = env.CORS_ORIGINS === '*' ? '*' : env.CORS_ORIGINS.split(',').map((s) => s.trim());
  app.use(cors({ origin: origins, credentials: true }));
  app.use(compression());
  app.use(express.json({ limit: '5mb' }));
  app.use(requestContext);
  app.use('/api/', apiLimiter);

  app.get('/api/v1/healthz', async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      const providerHealth = await getProviderHealth();
      res.json({
        success: true,
        data: {
          ok: true,
          db: 'up',
          environment: env.NODE_ENV,
          timezone: env.APP_TIMEZONE,
          // Summary only — never include provider errors or tokens.
          smsProvider: {
            consecutiveFailures: providerHealth.consecutiveFailures,
            threshold: env.SMS_FAILURE_THRESHOLD,
          },
        },
      });
    } catch {
      res.status(503).json({
        success: false,
        error: { code: 'DB_UNAVAILABLE', message: 'Database health check failed' },
      });
    }
  });

  // Debug: reveal this server's outbound public IP (needed for provider IP
  // whitelists such as GeezSMS) and verify the configured GeezSMS token via
  // the balance endpoint. Admin-only (requireAuth).
  app.get('/api/v1/debug/outbound-ip', requireAuth, async (_req, res) => {
    let ip: string | null = null;
    try {
      const r = await fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(8000) });
      const data = (await r.json()) as { ip?: string };
      ip = data.ip ?? null;
    } catch {
      ip = null;
    }
    let geezsms: Record<string, unknown> = { configured: !!process.env.GEEZSMS_TOKEN };
    try {
      const b = await fetch(`https://api.geezsms.com/api/v1/balance?token=${encodeURIComponent(process.env.GEEZSMS_TOKEN ?? '')}`, {
        signal: AbortSignal.timeout(8000),
      });
      geezsms = { ...geezsms, balanceStatus: b.status, balance: await b.text() };
    } catch (e) {
      geezsms = { ...geezsms, balanceError: String(e) };
    }
    res.json({ success: true, data: { ip, geezsms } });
  });

  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));
  app.get('/api/docs.json', (_req, res) => res.json(openApiSpec));

  app.use('/api/v1/auth', authRoutes);
  app.use('/api/v1/dashboard', dashboardRoutes);
  app.use('/api/v1/members', memberRoutes);
  app.use('/api/v1/schedules', scheduleRoutes);
  app.use('/api/v1/payments', paymentRoutes);
  app.use('/api/v1/penalties', penaltyRoutes);
  app.use('/api/v1/sms', smsRoutes);
  app.use('/api/v1/reports', reportRoutes);
  app.use('/api/v1/settings', settingsRoutes);
  app.use('/api/v1/admin', adminRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

