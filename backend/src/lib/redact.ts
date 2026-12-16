/**
 * Shared scrubbing for anything leaving the process (error tracking,
 * dead-letter job details). Never logs or emits secret values.
 */
export function scrubSensitive(input: string): string {
  return input
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[MASKED]')
    .replace(/(authorization["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi, '$1[MASKED]')
    .replace(/(token["']?\s*[=:]\s*["']?)[^\s&"',;}]+/gi, '$1[MASKED]')
    .replace(/(password|secret|setup_token)["']?\s*[=:]\s*["']?[^\s&"',;}]+/gi, '$1=[MASKED]')
    .replace(/(?<!\d)(?:\+?251|0)9\d{8}\b/g, '[PHONE]');
}

/** JSON-stringify then scrub — handy for Sentry extra/context payloads. */
export function scrubToJson(value: unknown): string {
  try {
    return scrubSensitive(JSON.stringify(value));
  } catch {
    return '[UNSERIALIZABLE]';
  }
}
