/**
 * PATCH 12 follow-up: a cached answer is only as fresh as what it read, and
 * that must hold through a router and through a delegate that was already cached.
 *
 * Before the fix, cases A and B served the answer computed before set('x', 2).
 */
import { describe, expect, it } from 'vitest';
import { QuiltEngine } from '../src/index.js';
import type { CellDef } from '../src/types.js';

const engineOf = (cells: CellDef[]): QuiltEngine => {
  const engine = new QuiltEngine('t');
  engine.loadSheet({ id: 't', cells });
  return engine;
};
const x: CellDef = { id: 'x', kind: 'value', value: 1 };
const readsX = (id: string, extra = ''): CellDef => ({ id, kind: 'program', code: `return (await runtime.get("x")).data * 10${extra};` });
const inner: CellDef = { id: 'q', kind: 'program', code: 'return (await runtime.get("x")).data;' };
const outer: CellDef = { id: 'p', kind: 'program', code: 'return (await runtime.call("q")).data * 10;' };
const routerTo = (id: string, to: string): CellDef => ({ id, kind: 'router', rules: [{ when: 'true', route: { cell: to } }] });

type Case = [name: string, cells: CellDef[], warm: (e: QuiltEngine) => Promise<unknown>, read: (e: QuiltEngine) => Promise<unknown>, before: unknown, after: unknown];

const cases: Case[] = [
  ['control: a program that reads x', [x, readsX('p')], async () => {}, async (e) => (await e.get('p')).data, 10, 20],
  ['control: a program that calls a program (cold)', [x, inner, outer], async () => {}, async (e) => (await e.get('p')).data, 10, 20],
  ['A: a router in front of a program, get', [x, readsX('p'), routerTo('r', 'p')], async () => {}, async (e) => (await e.get('r')).data, 10, 20],
  ['A: a router in front of a program, call with input', [x, readsX('p', ' + (input ?? 0)'), routerTo('r', 'p')], async () => {}, async (e) => (await e.call('r', 5)).data, 15, 25],
  ['A: a formula over that router', [x, readsX('p'), routerTo('r', 'p'), { id: 'f', kind: 'formula', expr: '(r ?? 0) + 1' }], async (e) => e.get('r'), async (e) => { await e.get('r'); return (await e.get('f')).data; }, 11, 21],
  ['B: a router whose program was already cached', [x, readsX('p'), routerTo('r', 'p')], async (e) => e.get('p'), async (e) => (await e.get('r')).data, 10, 20],
  ['B: a program whose inner program was already cached', [x, inner, outer], async (e) => e.call('q'), async (e) => (await e.get('p')).data, 10, 20],
];

describe('cached answers follow what they read', () => {
  it.each(cases)('%s', async (_name, cells, warm, read, before, after) => {
    const engine = engineOf(cells);
    await warm(engine);
    expect(await read(engine)).toBe(before);
    await engine.set('x', 2);
    expect(await read(engine)).toBe(after);
  });

  it('a router still answers from its cache when nothing it read has changed', async () => {
    const runs = { n: 0 };
    (globalThis as { __readSetRuns?: { n: number } }).__readSetRuns = runs;
    const engine = engineOf([
      x,
      { id: 'y', kind: 'value', value: 1 },
      { id: 'p', kind: 'program', code: 'globalThis.__readSetRuns.n++; return (await runtime.get("x")).data;' },
      routerTo('r', 'p'),
    ]);
    await engine.get('r');
    await engine.get('r');
    await engine.set('y', 9);
    expect((await engine.get('r')).data).toBe(1);
    expect(runs.n).toBe(1);
  });
});
