/** Things that used to give a normal-looking wrong answer, or no answer and no reason. */
import { describe, expect, it, vi } from 'vitest';
import { QuiltEngine } from '../src/index.js';
import type { CellDef } from '../src/types.js';

const engineOf = (cells: CellDef[], options = {}): QuiltEngine => {
  const engine = new QuiltEngine('t', options);
  engine.loadSheet({ id: 't', cells });
  return engine;
};
const read = async (engine: QuiltEngine, id: string): Promise<unknown> => {
  const { data, error } = await engine.get(id);
  return error ? error.message : data;
};

describe('a formula over a cell that runs only when asked', () => {
  const cells = (expr: string): CellDef[] => [
    { id: 'p', kind: 'program', code: 'return 4;' },
    { id: 'double', kind: 'formula', expr },
    { id: 'more', kind: 'formula', expr: 'double + 1' },
  ];

  it.each(['evaluator', 'javascript'])('is an error that names it, until it has run (%s)', async (formulas) => {
    const engine = engineOf(cells('p * 2'), { formulas });
    expect(await read(engine, 'double')).toMatch(/reads the program cell "p", which has not run yet/);
    expect(await read(engine, 'more')).toMatch(/reads the program cell "p", which has not run yet/);
    await engine.get('p');
    expect(await read(engine, 'double')).toBe(8);
    expect(await read(engine, 'more')).toBe(9);
  });

  it('uses what the formula says to use until then', async () => {
    const engine = engineOf(cells('(p ?? 10) * 2'));
    expect(await read(engine, 'double')).toBe(20);
  });
});

describe('a formula that looks at `cells`', () => {
  const cells: CellDef[] = [
    { id: 'a', kind: 'value', value: 1 },
    { id: 'b', kind: 'value', value: 2 },
    { id: 'sum', kind: 'formula', expr: 'cells["a"] + Object.entries(cells).filter(([k]) => k == "b").map(([k, v]) => v)[0]' },
    { id: 'above', kind: 'formula', expr: 'sum * 10' },
    { id: 'report', kind: 'program', code: 'return "total " + (await runtime.get("above")).data;' },
  ];

  it('follows every change, and so does what is built on it', async () => {
    const engine = engineOf(cells);
    expect([await read(engine, 'sum'), await read(engine, 'above'), await read(engine, 'report')]).toEqual([3, 30, 'total 30']);
    await engine.set('b', 7);
    expect(await read(engine, 'report')).toBe('total 80');
    expect([await read(engine, 'above'), await read(engine, 'sum')]).toEqual([80, 8]);
  });

  it('sees a cell that is registered later', async () => {
    const engine = engineOf([{ id: 'a', kind: 'value', value: 1 }, { id: 'count', kind: 'formula', expr: 'Object.keys(cells).length' }]);
    expect(await read(engine, 'count')).toBe(2);
    engine.register({ id: 'c', kind: 'value', value: 1 });
    expect(await read(engine, 'count')).toBe(3);
  });
});

describe('routers that route in a ring', () => {
  const to = (id: string, cell: string): CellDef => ({ id, kind: 'router', rules: [{ when: 'true', route: { cell } }] });

  it('say so, and name the ring', async () => {
    const engine = engineOf([to('a', 'b'), to('b', 'c'), to('c', 'b'), to('self', 'self')]);
    expect(await read(engine, 'a')).toBe('circular route: b -> c -> b');
    expect(await read(engine, 'self')).toBe('circular route: self -> self');
  });

  it('still allow two ways to the same router, and a program in between', async () => {
    const engine = engineOf([
      { id: 'end', kind: 'value', value: 'here' },
      to('inner', 'end'), to('outer', 'inner'),
      { id: 'both', kind: 'program', code: 'return [(await runtime.call("outer")).data, (await runtime.call("inner")).data];' },
      { id: 'steps', kind: 'program', code: 'return input > 0 ? (await runtime.call("again", input - 1)).data : "done";' },
      to('again', 'steps'),
    ]);
    expect(await read(engine, 'both')).toEqual(['here', 'here']);
    expect((await engine.call('again', 3)).data).toBe('done');
  });
});

describe('a listener whose action is an io cell', () => {
  it('writes to it, and what watches the io cell hears of it', async () => {
    const engine = engineOf([
      { id: 'level', kind: 'sensor' },
      { id: 'pump', kind: 'io', direction: 'out' },
      { id: 'on.high', kind: 'listener', watch: ['level'], condition: 'caller.metadata.current > 5', action: 'pump' },
    ]);
    const told: unknown[] = [];
    engine.subscribe('pump', (value) => { told.push(value.data); });
    await engine.push('level', 3);
    expect(told).toEqual([]);
    await engine.push('level', 9);
    expect(told).toEqual([{ changed: 'level', value: 9 }]);
    expect(await read(engine, 'pump')).toEqual({ changed: 'level', value: 9 });
  });

  it('is stopped when it sets itself off, alone or in a ring', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const engine = engineOf([
        { id: 'one', kind: 'io' }, { id: 'two', kind: 'io' }, { id: 'alone', kind: 'io' },
        { id: 'l1', kind: 'listener', watch: ['one'], action: 'two' },
        { id: 'l2', kind: 'listener', watch: ['two'], action: 'one' },
        { id: 'l3', kind: 'listener', watch: ['alone'], action: 'alone' },
      ]);
      await engine.push('one', 1);
      await engine.push('alone', 1);
      expect(warn.mock.calls.map(([line]) => String(line).slice(0, 30))).toEqual(['[quilt] listener "l1" stopped: ', '[quilt] listener "l3" stopped: '].map((s) => s.slice(0, 30)));
      warn.mockClear();
      await engine.push('one', 2); // and it works again next time
      expect(await read(engine, 'two')).toEqual({ changed: 'one', value: 2 });
    } finally {
      warn.mockRestore();
    }
  });
});
