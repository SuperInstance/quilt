/**
 * Formulas give what JavaScript gives. The expressions in
 * expression-table.txt, and random ones, are worked out twice, by the
 * evaluator and by `new Function`. The two must agree on the value, or on
 * the type of error.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import {
  QuiltEngine, compileExpression, emptyContext, evalWhen, parseSheet, FORMULA_HELPERS, UnsupportedFormulaError,
  type CallerContext, type CellDef, type EngineOptions,
} from '../src/index.js';
import { rewriteIds } from '../src/expression.js';
import { generate, randomFrom } from './expression-generator.js';

const helpers = {
  abs: (n: number) => Math.abs(n),
  min: (...n: number[]) => Math.min(...n),
  max: (...n: number[]) => Math.max(...n),
  clamp: (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi),
};
/** Fresh each time, because `sort` and `reverse` change their array. */
const data = () => ({
  a: 7, b: -2.5, s: 'Hello, World', n: null, u: undefined, t: true,
  o: { x: 1, y: { z: [1, 2, { q: 'k' }] } }, xs: [5, 3, 9, 1], ws: ['b', 'a', 'C'],
  cells: { 'a.b': 2, xs: [3, 1, 2], prototype: 9 },
  caller: { row: 3, identity: { tags: ['premium', 'a'] }, metadata: { current: 5, prev: null } },
});

const evaluate = (expr: string, scope: object = data()): unknown =>
  compileExpression(expr)({ ...FORMULA_HELPERS, ...scope });
function javaScript(expr: string): unknown {
  const scope = { ...helpers, ...data() };
  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(scope), `return (${expr});`)(...Object.values(scope));
}
function outcome(run: () => unknown): unknown {
  try {
    const value = run();
    return { value: typeof value === 'function' ? 'a function' : value };
  } catch (err) {
    if (err instanceof UnsupportedFormulaError) throw err;
    return { error: (err as Error).name };
  }
}
const expectSame = (expr: string): void =>
  expect(outcome(() => evaluate(expr)), expr).toStrictEqual(outcome(() => javaScript(expr)));

describe('an expression gives what JavaScript gives', () => {
  const table = readFileSync(new URL('./expression-table.txt', import.meta.url), 'utf8').trim().split('\n');
  it.each(table)('%s', expectSame);

  it('over several lines, with comments', () => {
    expect(evaluate('a > 5 /* big */\n  ? "yes"\n  : "no"')).toBe('yes');
    expectSame('`a\r\nb`');
    expectSame("'a\\\nb'");
  });

  // FORMULA_FUZZ=1000000 for a longer run; the message of a failure is the expression.
  it('for random expressions', () => {
    const random = randomFrom(Number(process.env.FORMULA_SEED ?? 1));
    let values = 0;
    const count = Number(process.env.FORMULA_FUZZ ?? 20_000);
    for (let i = 0; i < count; i++) {
      const expr = generate(random, 2 + (i % 4));
      const expected = outcome(() => javaScript(expr));
      expect(outcome(() => evaluate(expr)), expr).toStrictEqual(expected);
      if ('value' in (expected as object)) values++;
    }
    // Most of them must be about values, or the comparison says little.
    expect(values / count).toBeGreaterThan(0.8);
  }, 600_000);
});

describe('what a formula cannot use', () => {
  it.each([
    ['a = 1', 'assignment (`=`)'],
    ['a++', 'assignment (`++`)'],
    ['xs.map(x => { return x })', 'an arrow function with a `{ }` body'],
    ['function () {}', '`function`'],
    ['async () => 1', '`async`'],
    ['this', '`this`'],
    ['a, b', 'the comma operator'],
    ['1n', 'a BigInt'],
    ['a`b`', 'a tagged template'],
    ['[1, , 2]', 'an array with an empty place'],
    ['new Promise(a)', '`new Promise`'],
    ['process', 'the name `process`'],
    ['typeof fetch', 'the name `fetch`'],
    ['o.constructor', 'the property `constructor`'],
    ['o["proto" + "type"]', 'the property `prototype`'],
    ['xs.push(1)', 'the method `.push()`'],
    ['xs.map', 'the method `.map` without calling it'],
    ['String(x => x)', 'a function as a text or a number'],
    ['/(\\w+ )*x/.test(s)', 'a regular expression that repeats a part which itself varies: /(\\w+ )*x/'],
  ])('%s', (expr, what) => {
    expect(() => evaluate(expr)).toThrow(new UnsupportedFormulaError(what));
  });

  it('is not the same as what is wrong in JavaScript too', () => {
    for (const expr of ['a +', '(a', 'a b', '"a', '-a ** 2', 'a ?? b || t', 'if (a) b', '(a, a) => 1', 'a;', '']) {
      expect(() => evaluate(expr), expr).toThrow(SyntaxError);
      expect(() => javaScript(expr), expr).toThrow(SyntaxError);
    }
    expect(() => evaluate('nothing + 1')).toThrow(new ReferenceError('nothing is not defined'));
  });

  it('includes the members of a class, which stay with the program that made it', () => {
    class Boat {
      name = 'Ada';
      sink(): void {}
    }
    expect(evaluate('boat.name', { boat: new Boat() })).toBe('Ada');
    expect(() => evaluate('boat.sink()', { boat: new Boat() })).toThrow('the method `.sink()`');
  });
});

describe('a formula ends', () => {
  it.each([
    'Array.from({ length: 1e9 }).length',
    '"x".repeat(1e9)',
    'Array.from({ length: 5000 }).map(() => Array.from({ length: 5000 })).length',
    '(f => f(f))(f => f(f))',
    '/a+b/.test("a".repeat(100000))',
    '('.repeat(300) + '1' + ')'.repeat(300),
  ])('%s', (expr) => {
    const start = performance.now();
    expect(() => evaluate(expr)).toThrow(UnsupportedFormulaError);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it('and one that was too long leaves nothing behind for the next', () => {
    expect(() => evaluate('Array.from({ length: 1e9 })')).toThrow('steps of work');
    expect(evaluate('Array.from({ length: 1e6 }).length')).toBe(1e6);
  });
});

function sheet(cells: CellDef[], options?: EngineOptions): QuiltEngine {
  const engine = new QuiltEngine('t', options);
  engine.loadSheet({ id: 't', cells });
  return engine;
}
const value = (id: string, v: unknown): CellDef => ({ id, kind: 'value', value: v });
const formula = (id: string, expr: string): CellDef => ({ id, kind: 'formula', expr });

describe('in the engine', () => {
  afterEach(() => vi.restoreAllMocks());

  it('formulas and conditions need no code from text', async () => {
    const real = globalThis.Function;
    // As on Cloudflare Workers.
    globalThis.Function = function () { throw new EvalError('Code generation from strings disallowed'); } as unknown as FunctionConstructor;
    try {
      const engine = sheet([
        value('boat.speed', 6), formula('fast', '=boat.speed > 5 ? "fast" : "slow"'),
        { id: 'r', kind: 'router', rules: [{ when: 'caller.identity.tags contains "crew"', route: 'fast' }] },
      ]);
      const crew: CallerContext = { ...emptyContext(), identity: { id: 'x', type: 'human', tags: ['crew'] } };
      expect((await engine.get('r', crew)).data).toBe('fast');
    } finally {
      globalThis.Function = real;
    }
  });

  it('an unsupported formula says so, and the option runs it as JavaScript', async () => {
    const cells = [value('xs', [1, 2]), formula('f', 'xs.map(x => { const y = x * 2; return y })')];
    expect(await sheet(cells).get('f')).toMatchObject({
      status: 'error',
      error: { message: "a formula cannot use an arrow function with a `{ }` body. If you trust this sheet, the engine option { formulas: 'javascript' } runs its formulas as JavaScript" },
    });
    expect((await sheet(cells, { formulas: 'javascript' }).get('f')).data).toEqual([2, 4]);
  });

  it('an unsupported rule is an error, not a rule that does not match', async () => {
    const cells: CellDef[] = [
      value('yes', 1), value('no', 0),
      { id: 'r', kind: 'router', rules: [{ when: '(() => { return true })()', route: 'yes' }, { when: 'true', route: 'no' }] },
    ];
    const result = await sheet(cells).get('r');
    expect(result.status).toBe('error');
    expect(result.error!.message).toMatch(/^rule `\(\(\) => .*formulas: 'javascript'/);
    expect((await sheet(cells, { formulas: 'javascript' }).get('r')).data).toBe(1);
  });

  it('a listener with an unsupported condition does not fire, and says why', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cells: CellDef[] = [
      value('n', 0), { id: 'hit', kind: 'program', code: 'await runtime.set("log", input.value)' }, value('log', null),
      { id: 'l', kind: 'listener', watch: ['n'], condition: '(() => { return true })()', action: 'hit' },
    ];
    const engine = sheet(cells);
    await engine.set('n', 1);
    expect((await engine.get('log')).data).toBe(null);
    expect(warn.mock.calls[0]![0]).toMatch(/listener "l" did not fire.*formulas: 'javascript'/);

    const trusting = sheet(cells, { formulas: 'javascript' });
    await trusting.set('n', 1);
    expect((await trusting.get('log')).data).toBe(1);
  });

  it('a condition with a mistake in it is still false, with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(evalWhen('caller.row >', emptyContext())).toBe(false);
    expect(evalWhen('not.a.name > 1', emptyContext())).toBe(false);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('a formula may make a function for other formulas', async () => {
    const engine = sheet([formula('rad', 'deg => deg * Math.PI / 180'), formula('x', 'rad(180)')]);
    expect((await engine.get('x')).data).toBe(Math.PI);
  });

  it('sees a cell that is registered later', async () => {
    const engine = sheet([formula('f', 'typeof late.cell')]);
    engine.register(value('late.cell', 1));
    engine.getCell('f')!.contextCache.clear();
    expect((await engine.get('f')).data).toBe('number');
  });

  it('leaves ids alone in regular expressions and comments', () => {
    const ids = ['left', 'a', 'b'];
    expect(rewriteIds('/turn left/.test(left) /* left */', ids)).toBe('/turn left/.test(cells["left"]) /* left */');
    expect(rewriteIds('a / b / left', ids)).toBe('cells["a"] / cells["b"] / cells["left"]');
  });
});

describe('the example sheets give the same values both ways', () => {
  const root = new URL('../../../', import.meta.url);
  const files = [
    ...readdirSync(new URL('examples', root)).map((name) => `examples/${name}/sheet.yaml`),
    'templates/edge-anomaly-detection.yaml', 'templates/predictive-maintenance.yaml',
  ].filter((file) => existsSync(new URL(file, root)));

  it('and there are sheets to compare', () => expect(files.length).toBeGreaterThan(10));

  it.each(files)('%s', async (file) => {
    const read = async (formulas: 'evaluator' | 'javascript'): Promise<unknown> => {
      const engine = new QuiltEngine('t', { formulas });
      engine.loadSheet(parseSheet(readFileSync(new URL(file, root), 'utf8')));
      const ids = engine.listCells('formula').map((cell) => cell.id);
      expect(ids.length + engine.listCells('router').length).toBeGreaterThan(0);
      return Promise.all(ids.map(async (id) => {
        const { data: result, status, error } = await engine.get(id);
        return { id, result, status, error };
      }));
    };
    expect(await read('evaluator')).toStrictEqual(await read('javascript'));
  });
});
