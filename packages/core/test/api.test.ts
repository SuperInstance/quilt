import { describe, it, expect } from 'vitest';
import { evaluateApi } from '../src/cells/api.js';
import type { Cell, CallerContext } from '../src/types.js';

function apiCell(endpoint: string): Cell {
  return {
    id: 'x',
    def: { id: 'x', kind: 'api', endpoint },
    value: { data: undefined, status: 'idle' },
    dependencies: new Set(),
    dependents: new Set(),
    contextCache: new Map(),
  };
}

function ctx(): CallerContext {
  return { row: 'boat-1', column: 'A', caller: 'req', timestamp: 0 };
}

function capture() {
  const seen: string[] = [];
  return {
    seen,
    executor: {
      fetch: async (u: string) => {
        seen.push(String(u));
        return new Response('ok', { status: 200 });
      },
    },
  };
}

describe('api.ts URL template substitution', () => {
  it('{{caller.row}} works as documented (regression)', async () => {
    const { seen, executor } = capture();
    await evaluateApi(apiCell('https://x/tenants/{{caller.row}}/status'), ctx(), undefined, executor as never);
    expect(seen[0]).toBe('https://x/tenants/boat-1/status');
  });

  it('{{row}} also works (already did)', async () => {
    const { seen, executor } = capture();
    await evaluateApi(apiCell('https://x/tenants/{{row}}/status'), ctx(), undefined, executor as never);
    expect(seen[0]).toBe('https://x/tenants/boat-1/status');
  });

  it('a bare {{caller}} is the calling cell id', async () => {
    const { seen, executor } = capture();
    await evaluateApi(apiCell('https://x/{{caller}}/status'), ctx(), undefined, executor as never);
    expect(seen[0]).toBe('https://x/req/status');
  });
});