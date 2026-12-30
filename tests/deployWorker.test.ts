import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain JS build script without type declarations
import { release } from '../scripts/deploy-worker.mjs';

function runner(...statuses: number[]) {
  const calls: string[] = [];
  const run = vi.fn((name: string) => {
    calls.push(name);
    return statuses.shift() ?? 0;
  });
  return { calls, run, wait: vi.fn(async () => {}) };
}

describe('deploy-worker release', () => {
  it('applies migrations before deploying', async () => {
    const r = runner(0, 0);
    expect(await release('inbox', r)).toBe(0);
    expect(r.calls).toEqual(['db:migrate:remote', 'inbox:deploy']);
  });

  it('never deploys when the migration keeps failing', async () => {
    const r = runner(1, 1);
    expect(await release('inbox', r)).toBe(1);
    expect(r.calls).toEqual(['db:migrate:remote', 'db:migrate:remote']);
  });

  it('deploys when a retry succeeds after losing a migration race', async () => {
    const r = runner(1, 0, 0);
    expect(await release('alerts', r)).toBe(0);
    expect(r.wait).toHaveBeenCalledOnce();
    expect(r.calls).toEqual(['db:migrate:remote', 'db:migrate:remote', 'alerts:deploy']);
  });

  it('reports a failed deploy', async () => {
    expect(await release('alerts', runner(0, 3))).toBe(3);
  });

  it('rejects an unknown worker without running anything', async () => {
    const r = runner();
    expect(await release('nope', r)).toBe(1);
    expect(r.calls).toEqual([]);
  });
});
