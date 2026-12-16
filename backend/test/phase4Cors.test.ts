import { describe, expect, it } from 'vitest';
import { wildcardCorsWarning } from '../src/lib/cors';

describe('Phase 4 — CORS production warning', () => {
  it('warns loudly when CORS_ORIGINS is "*" in production', () => {
    const warning = wildcardCorsWarning({ NODE_ENV: 'production', CORS_ORIGINS: '*' });
    expect(warning).not.toBeNull();
    expect(warning).toContain('Set explicit origins');
  });

  it('warns loudly when CORS_ORIGINS is unset in production', () => {
    const warning = wildcardCorsWarning({ NODE_ENV: 'production' });
    expect(warning).not.toBeNull();
  });

  it('does not warn in development even with wildcard CORS', () => {
    expect(wildcardCorsWarning({ NODE_ENV: 'development', CORS_ORIGINS: '*' })).toBeNull();
  });

  it('does not warn in production when origins are explicit', () => {
    expect(wildcardCorsWarning({ NODE_ENV: 'production', CORS_ORIGINS: 'https://app.example.com' })).toBeNull();
  });
});
