/** What follows a change, and for whom: formulas over program cells, and those who listen to a formula. */
import { describe, expect, it, vi } from 'vitest';
import { QuiltEngine, type CallerContext, type CellDef, type EngineOptions } from '../src/index.js';

const engineOf = (cells: CellDef[], options: EngineOptions = {}): QuiltEngine => {
  const engine = new QuiltEngine('t', options);
  engine.loadSheet({ id: 't', cells });
  return engine;
};
const value = (id: string, v: unknown): CellDef => ({ id, kind: 'value', value: v });
const formula = (id: string, expr: string): CellDef => ({ id, kind: 'formula', expr });
const program = (id: string, code: string, deps?: string[]): CellDef => ({ id, kind: 'program', code, deps });
const listener = (id: string, watch: string[], action: string, condition?: string): CellDef => ({ id, kind: 'listener', watch, action, condition });
const as = (row: string): CallerContext => ({ row, trace: [], timestamp: 0 });
const read = async (engine: QuiltEngine, id: string, ctx?: CallerContext): Promise<unknown> => {
  const { data, error } = await engine.get(id, ctx);
  return error ? error.message : data;
};
const NOT_YET = /reads the program cell "p", which has not run yet/;

describe('a formula over a program cell', () => {
  const TIMES_TEN = 'return (await runtime.get("v")).data * 10;';

  it.each([
    ['declares what it reads', ['v']], ['does not', undefined],
  ])('follows the program when it gives a new answer (the program %s)', async (_, deps) => {
    const engine = engineOf([value('v', 1), program('p', TIMES_TEN, deps), formula('f', 'p + 1'), formula('g', 'f * 2')]);
    expect(await read(engine, 'p')).toBe(10);
    expect([await read(engine, 'f'), await read(engine, 'g')]).toEqual([11, 22]);
    await engine.set('v', 2);
    expect(await read(engine, 'f')).toBe(11); // a formula does not run a program
    expect(await read(engine, 'p')).toBe(20);
    expect([await read(engine, 'g'), await read(engine, 'f')]).toEqual([42, 21]);
  });

  const MINE = [value('v', 1), program('p', 'return caller.row + (await runtime.get("v")).data;'), formula('f', 'p + "!"'), formula('g', 'f + "?"')];

  it.each(['evaluator', 'javascript'] as const)('uses the answer to the caller who asks (%s)', async (formulas) => {
    const engine = engineOf(MINE, { formulas });
    await engine.get('p', as('ann'));
    expect(await read(engine, 'g', as('ann'))).toBe('ann1!?');
    await engine.get('p', as('bob'));
    expect(await read(engine, 'g', as('bob'))).toBe('bob1!?');
    expect(await read(engine, 'g', as('ann'))).toBe('ann1!?');

    await engine.set('v', 2);
    await engine.get('p', as('ann'));
    expect(await read(engine, 'g', as('ann'))).toBe('ann2!?');
    expect(await read(engine, 'g', as('bob'))).toBe('bob1!?'); // bob has not asked again
    await engine.get('p', as('bob'));
    expect(await read(engine, 'g', as('bob'))).toBe('bob2!?');
  });

  it('never gives one caller the answer of another', async () => {
    const engine = engineOf([...MINE, formula('or', 'p ?? "nothing"'), formula('looks', 'cells["p"] ?? "nothing"')]);
    await engine.get('p', as('ann'));
    expect(await read(engine, 'g', as('bob'))).toMatch(NOT_YET);
    expect(await read(engine, 'f', as('bob'))).toContain('for this caller');
    expect(await read(engine, 'f')).toMatch(NOT_YET);
    expect(await read(engine, 'or', as('bob'))).toBe('nothing');
    expect(await read(engine, 'looks', as('bob'))).toBe('nothing');
    expect(await read(engine, 'looks', as('ann'))).toBe('ann1');
  });

  it('uses the last answer, also when the program had it ready', async () => {
    const engine = engineOf([program('p', 'return input;'), formula('f', 'p')]);
    for (const input of [1, 2, 1]) {
      await engine.call('p', input);
      expect(await read(engine, 'f')).toBe(input);
    }
  });

  it('is not fooled when a change marks a program that has not run', async () => {
    const engine = engineOf([value('v', 1), program('p', TIMES_TEN, ['v']), formula('f', 'p + 1')]);
    await engine.set('v', 2);
    expect(await read(engine, 'f')).toMatch(NOT_YET);
  });

  it('sees what is set in the place of the program, for everyone', async () => {
    const engine = engineOf(MINE);
    await engine.get('p', as('ann'));
    await engine.set('p', 'set');
    expect([await read(engine, 'f', as('ann')), await read(engine, 'f', as('bob'))]).toEqual(['set!', 'set!']);
  });

  it('sees what a listener had the program do, when it has no caller', async () => {
    const engine = engineOf([value('v', 1), program('p', 'return input.value * 10;'), listener('l', ['v'], 'p'), formula('f', 'p + 1')]);
    await engine.set('v', 2);
    await engine.set('v', 3);
    expect(await read(engine, 'f')).toBe(31);
    expect(await read(engine, 'f', as('ann'))).toMatch(NOT_YET);
  });

  it('is seen anew by a program above it, and only by the caller it changed for', async () => {
    const engine = engineOf([...MINE, program('top', 'globalThis.topRuns++; return (await runtime.get("g")).data;')]);
    Object.assign(globalThis, { topRuns: 0 });
    const runs = (): number => (globalThis as unknown as { topRuns: number }).topRuns;
    for (const row of ['ann', 'bob']) {
      await engine.get('p', as(row));
      expect(await read(engine, 'top', as(row))).toBe(`${row}1!?`);
    }
    expect([await read(engine, 'top', as('ann')), runs()]).toEqual(['ann1!?', 2]);
    await engine.set('v', 2);
    await engine.get('p', as('ann'));
    expect([await read(engine, 'top', as('ann')), runs()]).toEqual(['ann2!?', 3]);
    expect([await read(engine, 'top', as('bob')), runs()]).toEqual(['bob1!?', 3]);
  });

  it('is worked out once for each answer, and not for each read', async () => {
    const engine = engineOf([program('p', 'return [3, 1, 2];'), formula('f', 'p.map(x => x * 2)')]);
    await engine.get('p');
    expect((await engine.get('f')).data).toBe((await engine.get('f')).data); // the same list
  });
});

describe.each([{ eager: false }, { eager: true }])('who listens to a formula, with %o', (options) => {
  const watched = [value('v', 1), formula('d', 'v * 2'), value('log', []), listener('l', ['d'], 'write'),
    program('write', 'await runtime.set("log", [...(await runtime.get("log")).data, [caller.metadata.prev, input.value, (await runtime.get("d")).data]]);')];

  it('hears the new value', async () => {
    const engine = engineOf(watched, options);
    const told: unknown[] = [];
    engine.subscribe('d', (now, before) => { told.push([before.data, now.data, now.status]); });
    await engine.set('v', 5);
    await engine.set('v', 6);
    expect(told).toEqual([[undefined, 10, 'ready'], [10, 12, 'ready']]);
    expect(await read(engine, 'log')).toEqual([[undefined, 10, 10], [10, 12, 12]]);
  });

  it('hears a crossing once', async () => {
    const engine = engineOf([value('c', 20), formula('f', 'c * 9 / 5 + 32'), listener('hot', ['f'], 'port', 'caller.metadata.current > 100 && caller.metadata.prev <= 100'), { id: 'port', kind: 'io' }], options);
    await engine.get('f');
    const told: unknown[] = [];
    engine.subscribe('port', (now) => { told.push(now.data); });
    for (const c of [30, 40, 45, 10, 50]) await engine.set('c', c);
    expect(told).toEqual([{ changed: 'f', value: 104 }, { changed: 'f', value: 122 }]);
  });

  it('hears one value when two ways lead to the formula, and it is the right one', async () => {
    const engine = engineOf([value('v', 1), formula('a', 'v + 1'), formula('b', 'v * 10'), formula('d', 'a + b'), formula('e', 'd + 0')], options);
    await engine.get('e');
    const told: unknown[] = [];
    for (const id of ['d', 'e']) engine.subscribe(id, (now, before) => { told.push([id, before.data, now.data]); });
    await engine.set('v', 2);
    expect(told).toEqual([['d', 12, 23], ['e', 12, 23]]);
    expect(engine.getCell('e')?.value.data).toBe(23);
  });

  it('hears the latest last, when a subscriber makes another change on the way', async () => {
    const engine = engineOf([value('v', 1), value('w', 0), formula('a', 'v + 0'), formula('d', 'a + w')], options);
    await engine.get('d');
    const told: unknown[] = [];
    engine.subscribe('a', async (now) => { if (now.data === 2) await engine.set('w', 100); });
    engine.subscribe('d', (now, before) => { told.push([before.data, now.data]); });
    await engine.set('v', 2);
    expect(told).toEqual([[1, 102]]);
  });

  it('hears that the formula has become an error', async () => {
    const engine = engineOf([value('v', { x: 1 }), formula('d', 'v.x.toFixed(1)')], options);
    await engine.get('d');
    const told: unknown[] = [];
    engine.subscribe('d', (now) => { told.push(now.status); });
    await engine.set('v', {});
    await engine.set('v', { x: 2 });
    expect(told).toEqual(['error', 'ready']);
  });

  it('hears of a loop, and so does who listens above it', async () => {
    const engine = engineOf([value('v', 1), formula('a', 'b + v'), formula('b', 'a + v'), formula('c', 'a * 2')], options);
    const told: unknown[] = [];
    for (const id of ['a', 'c']) engine.subscribe(id, (now) => { told.push(now.error?.message); });
    await engine.set('v', 2);
    expect(told.sort()).toEqual(['circular reference: a -> b -> a', 'circular reference: a -> b -> a']);
  });

  it('is told for a long chain without a deep call, each formula worked out once', async () => {
    const n = 10_000;
    const engine = engineOf([value('x0', 1), ...Array.from({ length: n }, (_, i) => formula(`x${i + 1}`, i ? `x${i} + 1` : 'x0 + (caller.row ? 1 : 1)'))], options);
    await engine.get(`x${n}`);
    const seen = vi.fn();
    for (let i = 1; i <= n; i++) engine.subscribe(`x${i}`, (now) => { seen(now.data); });
    const start = performance.now();
    await engine.set('x0', 7);
    expect(seen).toHaveBeenCalledTimes(n);
    expect(seen).toHaveBeenLastCalledWith(n + 7);
    expect(performance.now() - start).toBeLessThan(5000); // the square of the chain takes minutes
  });
});

it('a formula that nobody listens to still waits until it is asked for', async () => {
  const engine = engineOf([value('v', 1), formula('a', 'v + 1'), formula('b', 'v + 2')]);
  engine.subscribe('b', () => {});
  await Promise.all([engine.get('a'), engine.get('b')]);
  await engine.set('v', 2);
  expect(engine.getCell('a')?.value).toMatchObject({ data: 2, status: 'stale' });
  expect(engine.getCell('b')?.value).toMatchObject({ data: 4, status: 'ready' });
});

describe('random sheets with programs and several callers', () => {
  let seed = 7;
  const below = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
  const pick = <T>(list: readonly T[]): T => list[below(list.length)]!;
  const text = (v: CellDef | unknown): string => JSON.stringify(v, (_, x) => x === undefined ? '(undefined)' : Number.isNaN(x) ? '(NaN)' : x)
    .replace(' for this caller', '').replace(', as the same caller', ''); // a new engine has not met the others

  const randomCells = (): CellDef[] => {
    const cells: CellDef[] = [value('c0', 1), value('c1', 2)];
    for (let i = 2; i < 4 + below(9); i++) {
      const other = (): string => `c${below(i)}`;
      const from = other();
      cells.push(below(4) === 0
        ? program(`c${i}`, `return caller.row + ":" + (await runtime.get("${from}")).data;`, below(2) ? [from] : undefined)
        : formula(`c${i}`, pick([`${other()} + ${other()}`, `caller.row + ${other()}`, `${other()} ?? "none"`, `[${other()}, ${other()}].join("/")`])));
    }
    return cells;
  };

  /** A new engine that has never held anything else: programs are values, what they last answered this caller. */
  const fresh = (cells: CellDef[], values: Map<string, unknown>, answers: Map<string, unknown>, row: string): QuiltEngine =>
    engineOf(cells.map((c): CellDef => {
      if (c.kind === 'value') return value(c.id, values.get(c.id));
      if (c.kind === 'formula') return c;
      const key = `${c.id} ${row}`;
      return answers.has(key) ? value(c.id, answers.get(key)) : program(c.id, 'never run');
    }));

  it('answer and tell what a new engine would', async () => {
    for (let sheet = 0; sheet < 400; sheet++) {
      const cells = randomCells();
      const engine = engineOf(cells, { eager: below(2) === 0 });
      const values = new Map<string, unknown>([['c0', 1], ['c1', 2]]);
      const answers = new Map<string, unknown>();
      const told = new Map<string, unknown>();
      for (const c of cells) {
        if (c.kind === 'formula' && below(2)) engine.subscribe(c.id, (now) => { told.set(c.id, now.error?.message ?? now.data); });
      }
      for (let step = 0; step < 25; step++) {
        const { id, kind } = pick(cells);
        const row = pick(['ann', 'bob', 'cy']);
        if (kind === 'value') {
          values.set(id, step);
          told.clear();
          await engine.set(id, step, as(row));
        } else if (kind === 'program') {
          answers.set(`${id} ${row}`, (await engine.get(id, as(row))).data);
          // It may have read other programs, and so run them for this caller.
          for (const c of cells) {
            const answer = engine.getCell(c.id)?.answers?.to.get(JSON.stringify({ row }));
            if (answer) answers.set(`${c.id} ${row}`, answer.data);
          }
        }
        const expected = fresh(cells, values, answers, row);
        const what = `sheet ${sheet}, step ${step}: ${text(cells)}`;
        if (kind === 'formula') expect(text(await read(engine, id, as(row))), what).toBe(text(await read(expected, id, as(row))));
        if (kind === 'value') for (const [heard, now] of told) expect(text(now), what).toBe(text(await read(expected, heard, as(row))));
      }
    }
  });
});
