/**
 * Production CORS guard. '*' (or an unset value) allows every origin,
 * which is dangerous in production. The API logs a loud warning so
 * operators set explicit origins instead.
 */
export function wildcardCorsWarning(env: { NODE_ENV?: string; CORS_ORIGINS?: string }): string | null {
  if (env.NODE_ENV === 'production' && (env.CORS_ORIGINS === '*' || !env.CORS_ORIGINS)) {
    return 'CORS_ORIGINS is "*" or unset in production: all origins will be allowed. Set explicit origins (comma-separated) for production.';
  }
  return null;
}
