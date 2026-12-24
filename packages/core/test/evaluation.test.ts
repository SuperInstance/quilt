/**
 * Evaluation bugs found while reading the engine: each of these failed
 * before the fix that came with it.
 */
import { describe, it, expect } from 'vitest';
import { QuiltEngine, contextKey, emptyContext, type CallerContext, type Cell, type CellDef } from '../src/index.js';

function sheet(cells: CellDef[], options?: { eager: boolean }): QuiltEngine {
  const engine = new QuiltEngine('t', options);
  engine.loadSheet({ id: 't', cells });
  return engine;
}
const value = (id: string, v: unknown): CellDef => ({ id, kind: 'value', value: v });
const formula = (id: string, expr: string): CellDef => ({ id, kind: 'formula', expr });
const program = (id: string, code: string): CellDef => ({ id, kind: 'program', code });
const as = (id: string): CallerContext => ({ ...emptyContext(), identity: { id } });

describe('circular formulas', () => {
  it('come back as an error value that names the loop', async () => {
    const engine = sheet([formula('a', 'b + 1'), formula('b', 'a + 1'), formula('c', 'a * 2')]);
    expect(await engine.get('a')).toMatchObject({
      status: 'error', error: { message: 'circular reference: a -> b -> a' },
    });
    expect((await engine.get('c')).status).toBe('error');
  });

  it('do not break set() in eager mode', async () => {
    const engine = sheet([value('x', 1), formula('a', 'b + x'), formula('b', 'a + x')], { eager: true });
    await engine.set('x', 2);
    expect((await engine.get('a')).status).toBe('error');
  });

  it('are not confused with a diamond', async () => {
    const engine = sheet([
      value('x', 1), formula('l', 'x + 1'), formula('r', 'x + 2'), formula('sum', 'l + r'),
    ]);
    expect((await engine.get('sum')).data).toBe(5);
  });
});

describe('cell ids inside a formula', () => {
  const evaluate = async (cells: CellDef[], expr: string, ctx?: CallerContext): Promise<unknown> => {
    const result = await sheet([...cells, formula('out', expr)]).get('out', ctx);
    expect(result.error).toBeUndefined();
    return result.data;
  };

  it('may be the start of another id', async () => {
    expect(await evaluate([value('pump', 1), value('pump.on', 2)], 'pump.on * 10 + pump')).toBe(21);
  });

  it('are left alone inside quotes', async () => {
    const cells = [value('status', 'ok'), value('it', 'x')];
    expect(await evaluate(cells, `'status: ' + status + " it's status"`)).toBe("status: ok it's status");
  });

  it('are replaced in a template only inside ${}', async () => {
    expect(await evaluate([value('n', 3)], '`n is ${n > 2 ? `n:${n}` : "n"}`')).toBe('n is n:3');
  });

  it('are left alone as a property name', async () => {
    expect(await evaluate([value('row', 1)], 'caller.row + row', { ...emptyContext(), row: 7 })).toBe(8);
  });

  it('still work after a spread', async () => {
    expect(await evaluate([value('xs', [1, 5])], 'max(...xs)')).toBe(5);
  });

  it('may hold characters that mean something to String.replace', async () => {
    expect(await evaluate([value('$&', 3)], '$& + 1')).toBe(4);
  });

  it('are tracked as dependencies when they are not ASCII', async () => {
    const engine = sheet([value('été', 20), formula('f', 'été + 1')]);
    expect((await engine.get('f')).data).toBe(21);
    await engine.set('été', 30);
    expect((await engine.get('f')).data).toBe(31);
  });
});

describe('concurrent evaluation', () => {
  it('gives each input its own answer', async () => {
    const engine = sheet([program('double', 'await null; return input * 2')]);
    const results = await Promise.all([1, 2, 3].map((n) => engine.call('double', n)));
    expect(results.map((r) => r.data)).toEqual([2, 4, 6]);
  });

  it('gives each caller its own answer', async () => {
    const engine = sheet([program('who', 'await null; return caller.identity.id')]);
    const results = await Promise.all(['alice', 'bob'].map((id) => engine.get('who', as(id))));
    expect(results.map((r) => r.data)).toEqual(['alice', 'bob']);
  });

  it('still runs once for identical requests', async () => {
    const engine = sheet([value('n', 0), program('p',
      'const n = (await runtime.get("n")).data + 1; await runtime.set("n", n); return n')]);
    const results = await Promise.all([engine.get('p'), engine.get('p')]);
    expect(results.map((r) => r.data)).toEqual([1, 1]);
  });

  it('remembers what a program read when another one finishes first', async () => {
    const engine = sheet([
      value('x', 1),
      program('fast', 'await new Promise(r => setTimeout(r, 5)); return 0'),
      program('slow', 'await new Promise(r => setTimeout(r, 20)); return (await runtime.get("x")).data'),
    ]);
    await Promise.all([engine.get('fast'), engine.get('slow')]);
    await engine.set('x', 2);
    expect((await engine.get('slow')).data).toBe(2);
  });

  it('lets a listener action write the cell it watches', async () => {
    const engine = sheet([
      value('n', 0),
      { id: 'l', kind: 'listener', watch: ['n'], condition: 'caller.metadata.current < 5', action: 'inc' },
      program('inc', 'await runtime.set("n", input.value + 1); return true'),
    ]);
    await engine.set('n', 1);
    expect((await engine.get('n')).data).toBe(5);
  });
});

describe('formulas that depend on a caller-aware formula', () => {
  it('are evaluated for the caller who asks', async () => {
    const engine = sheet([
      formula('who', 'caller.identity.id'), formula('hi', '"hi " + who'), formula('loud', 'hi + "!"'),
    ]);
    expect((await engine.get('loud', as('alice'))).data).toBe('hi alice!');
    expect((await engine.get('loud', as('bob'))).data).toBe('hi bob!');
    const both = await Promise.all(['carol', 'dave'].map((id) => engine.get('loud', as(id))));
    expect(both.map((r) => r.data)).toEqual(['hi carol!', 'hi dave!']);
  });

  it('are refreshed once each, however many paths lead to them', async () => {
    // 40 rungs, two paths per rung: 2^40 visits if each path were walked.
    const cells = [formula('l0', 'caller.row'), formula('r0', 'caller.row')];
    for (let i = 1; i <= 40; i++) {
      cells.push(formula(`l${i}`, `l${i - 1} + r${i - 1}`), formula(`r${i}`, `l${i - 1} + r${i - 1}`));
    }
    const engine = sheet(cells);
    expect((await engine.get('l40', { ...emptyContext(), row: 1 })).data).toBe(2 ** 40);
    expect((await engine.get('l40', { ...emptyContext(), row: 2 })).data).toBe(2 ** 41);
  });
});

describe('one caller never gets another caller\'s answer', () => {
  const ask = (ctx: Partial<CallerContext>) => ({ ...emptyContext(), ...ctx });
  const who = (id: string, ...tags: string[]) => ask({ identity: { id, type: 'human', tags } });

  it('when only their metadata or sheet differs', async () => {
    const engine = sheet([formula('t', 'caller.metadata.tenant'), formula('s', 'caller.sheet'), program('p', 'return caller.metadata.tenant')]);
    for (const tenant of ['a', 'b', 'a']) {
      expect((await engine.get('t', ask({ metadata: { tenant } }))).data).toBe(tenant);
      expect((await engine.get('p', ask({ metadata: { tenant } }))).data).toBe(tenant);
      expect((await engine.get('s', ask({ sheet: tenant }))).data).toBe(tenant);
    }
  });

  it('when one is named to look like the other', () => {
    expect(contextKey(who('x', 'y'))).not.toBe(contextKey(who('x|t:y')));
    expect(contextKey(who('x', 'a,b'))).not.toBe(contextKey(who('x', 'a', 'b')));
    expect(contextKey(ask({ row: 1 }))).not.toBe(contextKey(ask({ row: '1' })));
  });

  it('when their metadata cannot be compared', async () => {
    const engine = sheet([formula('t', 'caller.metadata.name')]);
    for (const name of ['a', 'b']) {
      const metadata: Record<string, unknown> = { name };
      metadata.self = metadata;
      expect((await engine.get('t', ask({ metadata }))).data).toBe(name);
    }
  });

  it('and the caller\'s own tags are left in their order', () => {
    const ctx = who('x', 'b', 'a');
    expect(contextKey(ctx)).toBe(contextKey(who('x', 'a', 'b')));
    expect(ctx.identity!.tags).toEqual(['b', 'a']);
  });

  it('and a cell does not keep every answer it ever gave', async () => {
    const engine = sheet([formula('t', 'caller.metadata.n')]);
    for (let n = 0; n < 1500; n++) await engine.get('t', ask({ metadata: { n } }));
    const { contextCache } = (engine as unknown as { cells: Map<string, Cell> }).cells.get('t')!;
    expect(contextCache.size).toBe(1000);
  });
});

describe('without a process global (browsers)', () => {
  it('a failing formula still returns an error value', async () => {
    const saved = globalThis.process;
    try {
      // @ts-expect-error -- browsers have no process
      delete globalThis.process;
      expect((await sheet([formula('f', 'nope.x')]).get('f')).status).toBe('error');
    } finally {
      globalThis.process = saved;
    }
  });
});
