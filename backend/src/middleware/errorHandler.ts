import type { NextFunction, Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { AppError, errors } from '../lib/errors';
import { logger } from '../lib/logger';
import { isProd, isTest } from '../config/env';
import { toJson } from '../lib/serialize';
import { captureException } from '../lib/errorTracking';

interface ApiErrorBody {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId: string;
  };
}

function mapPrismaError(err: Prisma.PrismaClientKnownRequestError): AppError | null {
  switch (err.code) {
    case 'P2002':
      return errors.duplicate('A record with the same unique value already exists', {
        target: (err.meta as { target?: unknown })?.target,
      });
    case 'P2025':
      return errors.notFound('The requested record does not exist');
    case 'P2003':
      return errors.conflict(
        'This record is referenced by other data and cannot be modified or deleted',
        { field: (err.meta as { field?: unknown })?.field },
      );
    case 'P2023':
      return errors.validation('Malformed identifier');
    default:
      return null;
  }
}

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    success: false,
    error: {
      code: 'NOT_FOUND',
      message: `Route ${req.method} ${req.path} not found`,
      requestId: req.requestId ?? 'unknown',
    },
  } satisfies ApiErrorBody);
}

export function errorHandler(err: unknown, req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  let appError: AppError;
  if (err instanceof AppError) {
    appError = err;
  } else if (err instanceof Prisma.PrismaClientKnownRequestError) {
    appError = mapPrismaError(err) ?? errors.internal();
  } else if (err instanceof Prisma.PrismaClientValidationError) {
    appError = errors.validation('Invalid data supplied');
  } else if (err instanceof SyntaxError && 'body' in err) {
    appError = errors.validation('Malformed JSON body');
  } else {
    appError = errors.internal();
  }

  const logPayload = {
    requestId: req.requestId,
    method: req.method,
    path: req.path,
    status: appError.status,
    code: appError.code,
    adminId: req.adminId,
    err: err instanceof Error ? { message: err.message, stack: isProd ? undefined : err.stack } : err,
  };
  if (appError.status >= 500) {
    logger.error(logPayload, 'request failed');
    captureException(err, {
      requestId: req.requestId,
      method: req.method,
      path: req.path,
      status: appError.status,
      adminId: req.adminId,
      error: err instanceof Error ? err.message : String(err),
    });
  } else logger.warn(logPayload, 'request rejected');

  const body: ApiErrorBody = {
    success: false,
    error: {
      code: appError.code,
      message: appError.message,
      requestId: req.requestId ?? 'unknown',
      ...(appError.details !== undefined ? { details: appError.details } : {}),
    },
  };
  res.status(appError.status).json(body);
}

/** Wraps async route handlers so rejections reach errorHandler. */
export function asyncHandler<
  T extends (req: Request, res: Response, next: NextFunction) => Promise<unknown> | unknown,
>(fn: T) {
  return (req: Request, res: Response, next: NextFunction): void => {
    void Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function ok<T>(res: Response, data: T, status = 200, meta?: Record<string, unknown>): Response {
  const safeData = toJson(data);
  const safeMeta = meta ? toJson(meta) : undefined;
  return res.status(status).json(safeMeta ? { success: true, data: safeData, meta: safeMeta } : { success: true, data: safeData });
}
