import { describe, expect, it } from 'vitest';
import { createAdminCache } from '../src/lib/adminCache';
import type { AdminRow } from '../src/lib/adminCache';

const admin: AdminRow = { id: 'a1', username: 'admin', isActive: true, tokenVersion: 3 };

function countingLoader(rows: Record<string, AdminRow | null>) {
  const calls: string[] = [];
  const load = async (id: string): Promise<AdminRow | null> => {
    calls.push(id);
    return rows[id] ?? null;
  };
  return { calls, load };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('admin cache', () => {
  it('serves repeated reads from the cache (loader called once)', async () => {
    const { calls, load } = countingLoader({ a1: admin });
    const cache = createAdminCache(load);

    const first = await cache.get('a1');
    const second = await cache.get('a1');

    expect(first).toEqual(admin);
    expect(second).toEqual(admin);
    expect(calls).toEqual(['a1']);
  });

  it('reload after invalidate(id) so tokenVersion bumps are instant', async () => {
    const { calls, load } = countingLoader({ a1: admin });
    const cache = createAdminCache(load);

    await cache.get('a1');
    cache.invalidate('a1');
    await cache.get('a1');

    expect(calls).toEqual(['a1', 'a1']);
  });

  it('invalidate() with no id clears every entry', async () => {
    const { calls, load } = countingLoader({ a1: admin, a2: admin });
    const cache = createAdminCache(load);

    await cache.get('a1');
    await cache.get('a2');
    cache.invalidate();
    await cache.get('a1');
    await cache.get('a2');

    expect(calls).toEqual(['a1', 'a2', 'a1', 'a2']);
  });

  it('expires entries after the TTL', async () => {
    const { calls, load } = countingLoader({ a1: admin });
    const cache = createAdminCache(load, 20);

    await cache.get('a1');
    await sleep(30);
    await cache.get('a1');

    expect(calls).toEqual(['a1', 'a1']);
  });

  it('never negatively caches a missing admin', async () => {
    const { calls, load } = countingLoader({});
    const cache = createAdminCache(load);

    expect(await cache.get('ghost')).toBeNull();
    expect(await cache.get('ghost')).toBeNull();
    expect(calls).toEqual(['ghost', 'ghost']);
  });
});
