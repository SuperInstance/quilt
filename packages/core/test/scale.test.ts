/** Sheets of thousands of cells: right answers, no stack overflow, no work that grows with the square. */
import { describe, expect, it, vi } from 'vitest';
import { QuiltEngine } from '../src/index.js';
import { IdIndex, rewriteIds } from '../src/expression.js';
import type { CellDef } from '../src/types.js';

const chain = (n: number, first = 'x0 + 1'): CellDef[] => [
  { id: 'x0', kind: 'value', value: 1 },
  ...Array.from({ length: n }, (_, i): CellDef => ({ id: `x${i + 1}`, kind: 'formula', expr: i ? `x${i} + 1` : first })),
];

describe('a long chain of formulas', () => {
  const n = 20_000;

  it.each([['plain', 'x0 + 1'], ['aware of its caller', 'x0 + (caller.row ? 1 : 1)']])('%s: first read, change, read again', async (_, first) => {
    const engine = new QuiltEngine('chain');
    engine.loadSheet({ id: 'chain', cells: chain(n, first) });
    expect((await engine.get(`x${n}`)).data).toBe(n + 1);
    await engine.set('x0', 5);
    expect((await engine.get(`x${n}`)).data).toBe(n + 5);
  });

  it('carries a change to the far end when eager', async () => {
    const engine = new QuiltEngine('eager', { eager: true });
    engine.loadSheet({ id: 'eager', cells: chain(n) });
    await engine.get(`x${n}`);
    const seen = vi.fn();
    engine.subscribe(`x${n}`, (value) => { seen(value.data); });
    await engine.set('x0', 7);
    expect(seen.mock.calls).toEqual([[n + 7]]);
  });

  it('still names a loop', async () => {
    const engine = new QuiltEngine('loop');
    engine.loadSheet({ id: 'loop', cells: [
      { id: 'a', kind: 'formula', expr: 'b + 1' },
      { id: 'b', kind: 'formula', expr: 'c + 1' },
      { id: 'c', kind: 'formula', expr: 'b + 1' },
    ] });
    expect((await engine.get('a')).error?.message).toBe('circular reference: b -> c -> b');
  });
});

describe('what a formula costs', () => {
  it('reads the cells it names and no others', async () => {
    const engine = new QuiltEngine('reads');
    engine.loadSheet({ id: 'reads', cells: [
      { id: 'a', kind: 'value', value: 1 },
      { id: 'b', kind: 'value', value: 2 },
      { id: 'sum', kind: 'formula', expr: 'a + 1' },
      { id: 'all', kind: 'formula', expr: 'Object.keys(cells).length + a' },
    ] });
    const read = vi.fn(() => ({ data: 2, status: 'ready' }));
    Object.defineProperty(engine.getCell('b')!, 'value', { get: read });
    expect((await engine.get('sum')).data).toBe(2);
    expect(read).not.toHaveBeenCalled();
    expect((await engine.get('all')).data).toBe(5); // it says `cells`, so it gets them all
    expect(read).toHaveBeenCalled();
  });

  it('stops telling a subscriber that left, and keeps the order of the rest', async () => {
    const engine = new QuiltEngine('subs');
    engine.loadSheet({ id: 'subs', cells: [{ id: 'a', kind: 'value', value: 1 }] });
    const told: string[] = [];
    engine.subscribe('a', () => { told.push('one'); });
    const two = engine.subscribe('a', () => { told.push('two'); });
    engine.subscribe('a', () => { told.push('three'); });
    engine.unsubscribe(two);
    engine.unsubscribe('no such subscription');
    await engine.set('a', 2);
    expect(told).toEqual(['one', 'three']);
  });
});

describe('IdIndex', () => {
  /** What the index replaces: one pattern that lists every id, longest first. */
  const byPattern = (ids: string[], text: string, at: number): string | undefined => {
    const any = [...ids].sort((a, b) => b.length - a.length).map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const pattern = new RegExp(`(?<![A-Za-z0-9_])(?:${any.join('|')})(?![A-Za-z0-9_])`, 'y');
    pattern.lastIndex = at;
    return pattern.exec(text)?.[0] || undefined;
  };

  it('finds what a pattern of every id finds', () => {
    const ids = ['a', 'ab', 'a.b', 'a.b.c', 'x1', 'x10', 'x-1', '$p', 'é', 'a b', '.d', 'd.', 'n+1', 'A_1'];
    const parts = [...ids, ' ', '+', '.', '1', '_', 'b', '(', '"'];
    let seed = 1;
    const next = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 3000; round++) {
      const some = ids.filter(() => next(2) === 0);
      const text = Array.from({ length: 1 + next(7) }, () => parts[next(parts.length)]).join('');
      const index = new IdIndex(some);
      for (let at = 0; at < text.length; at++) {
        expect(index.match(text, at), `${text} at ${at}`).toBe(byPattern(some, text, at));
      }
    }
  });

  it('falls back to a shorter id when the longer one runs into a word', () => {
    expect(rewriteIds('a.b.cd + a.b', ['a', 'a.b', 'a.b.c'])).toBe('cells["a.b"].cd + cells["a.b"]');
  });
});
