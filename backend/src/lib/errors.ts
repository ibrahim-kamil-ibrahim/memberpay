export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'DUPLICATE_RESOURCE'
  | 'RATE_LIMITED'
  | 'ACCOUNT_LOCKED'
  | 'INVALID_CREDENTIALS'
  | 'PAYMENT_INVALID'
  | 'FINANCIAL_RULE_VIOLATION'
  | 'SMS_NOT_CONFIGURED'
  | 'INTERNAL_ERROR';

export class AppError extends Error {
  public readonly status: number;
  public readonly code: ErrorCode;
  public readonly details?: unknown;

  constructor(code: ErrorCode, message: string, status = 400, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const errors = {
  validation: (message = 'Invalid request payload', details?: unknown) =>
    new AppError('VALIDATION_ERROR', message, 422, details),
  unauthorized: (message = 'Authentication required') => new AppError('UNAUTHORIZED', message, 401),
  forbidden: (message = 'You do not have permission to perform this action') =>
    new AppError('FORBIDDEN', message, 403),
  notFound: (message = 'Resource not found') => new AppError('NOT_FOUND', message, 404),
  conflict: (message: string, details?: unknown) => new AppError('CONFLICT', message, 409, details),
  duplicate: (message: string, details?: unknown) => new AppError('DUPLICATE_RESOURCE', message, 409, details),
  invalidCredentials: (message = 'Invalid username or password') =>
    new AppError('INVALID_CREDENTIALS', message, 401),
  locked: (message = 'Account temporarily locked due to repeated failed logins') =>
    new AppError('ACCOUNT_LOCKED', message, 423),
  rateLimited: (message = 'Too many requests, please try again later') =>
    new AppError('RATE_LIMITED', message, 429),
  paymentInvalid: (message: string, details?: unknown) => new AppError('PAYMENT_INVALID', message, 422, details),
  financial: (message: string, details?: unknown) =>
    new AppError('FINANCIAL_RULE_VIOLATION', message, 409, details),
  smsNotConfigured: (message = 'SMS provider is not configured') =>
    new AppError('SMS_NOT_CONFIGURED', message, 503),
  internal: (message = 'Something went wrong') => new AppError('INTERNAL_ERROR', message, 500),
};
