import type { NextFunction, Request, Response } from 'express';
import { ZodError, ZodType, ZodTypeDef } from 'zod';
import { errors } from '../lib/errors';

function formatZodError(err: ZodError): Record<string, string>[] {
  return err.issues.map((i) => ({ field: i.path.join('.') || '(root)', message: i.message }));
}

export function validateBody<T>(schema: ZodType<T, ZodTypeDef, unknown>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      req.body = schema.parse(req.body ?? {});
      next();
    } catch (err) {
      if (err instanceof ZodError) {
        next(errors.validation('Validation failed', formatZodError(err)));
        return;
      }
      next(err);
    }
  };
}

export function validateQuery<T>(schema: ZodType<T, ZodTypeDef, unknown>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      const parsed = schema.parse(req.query);
      (req as Request & { validatedQuery: T }).validatedQuery = parsed;
      next();
    } catch (err) {
      if (err instanceof ZodError) {
        next(errors.validation('Invalid query parameters', formatZodError(err)));
        return;
      }
      next(err);
    }
  };
}

export function getValidatedQuery<T>(req: Request): T {
  return (req as Request & { validatedQuery: T }).validatedQuery;
}
