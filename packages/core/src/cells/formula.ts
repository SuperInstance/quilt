/**
 * @file cells/formula.ts
 * @module @quilt/core
 *
 * =====================================================================
 *  THE FORMULA CELL — pure reactive computation
 * =====================================================================
 *
 * A formula cell evaluates a small expression that references other
 * cells by their stable ids. The runtime auto-tracks dependencies
 * (by scanning the expression for known cell ids) and recomputes
 * when any of them change.
 *
 * Pure: no effects, same input → same output (modulo caller context).
 *
 * The language is one JavaScript expression, or rather the part of it that
 * formulas need (docs/formulas.md):
 *
 *   - Cell references by id:   =a + b, =compass.heading
 *   - Math:                     =max(a, b), =clamp(x, 0, 100)
 *   - Caller context:           =caller.row > 10
 *   - String operations:        =name + ' — ' + status
 *   - Ternary:                  =x > 0 ? "positive" : "negative"
 *   - Lists:                    =scores.filter(s => s > 5).length
 *
 * =====================================================================
 *  ROLE IN THE SYSTEM
 * =====================================================================
 *
 *     types.ts      ◄── types
 *     context.ts    ◄── contextKey (for per-context caching)
 *     expression.ts ◄── the language: compileExpression, rewriteIds
 *        ▲
 *        │ imports
 *        │
 *     formula.ts  ◄── THIS FILE: evaluateFormula()
 *        ▲
 *        │ imports
 *        │
 *     engine.ts  (calls evaluateFormula for kind === 'formula')
 *
 * =====================================================================
 *  TWO WAYS TO RUN A FORMULA
 * =====================================================================
 *
 * Cell ids can contain dots (e.g. "compass.heading"), so each known id is
 * first replaced with `cells["the.id"]`. Then:
 *
 *   'evaluator'  — the default. expression.ts works the expression out. It
 *                  reaches the cells, the caller, the helpers and a list of
 *                  globals, and nothing else.
 *   'javascript' — the engine option `formulas: 'javascript'`. The text is
 *                  compiled with `new Function` and runs with the host's
 *                  permissions, for sheets you trust that need more.
 *
 * =====================================================================
 */

import type { Cell, CellValue, CallerContext, CellId } from '../types.js';
import { answerFor, askerKey, contextKey, debugEnabled, explain, remember, runsOnRequest, type FormulaMode } from '../context.js';
import { compileExpression, FORMULA_HELPERS, IdIndex, rewriteIds } from '../expression.js';

/** A formula, ready to run. */
type CompiledFormula = (cells: Record<string, unknown>, caller: CallerContext) => unknown;

/** A formula with the cells it reads, or `undefined` when it may read any of them. */
interface Prepared {
  run: CompiledFormula;
  reads: readonly CellId[] | undefined;
  /** The cells it names, whatever else it may read. */
  names: readonly CellId[];
}

/** Formulas are compiled once, until they or the cells around them change. */
const compiled = new WeakMap<Cell, Prepared & { expr: string; mode: FormulaMode; cells: object; count: number }>();

function compile(cell: Cell, allCells: Map<CellId, Cell>, mode: FormulaMode, ids?: IdIndex): Prepared {
  const expr = cell.def.expr!;
  const known = compiled.get(cell);
  if (known && known.expr === expr && known.mode === mode && known.cells === allCells && known.count === allCells.size) {
    return known;
  }
  const source = expr.startsWith('=') ? expr.slice(1) : expr;
  const found = new Set<CellId>();
  const body = rewriteIds(source, ids ?? allCells.keys(), (id) => found.add(id));
  const run = mode === 'javascript' ? compileJavaScript(body) : compileBody(body);
  // A formula that says `cells` can look at any cell, and JavaScript can
  // reach a name in ways we do not see (as can an escape). Those get them all.
  const reads = mode === 'javascript' || /cells|\\/.test(source) ? undefined : [...found];
  const prepared = { expr, mode, cells: allCells, count: allCells.size, run, reads, names: [...found] };
  compiled.set(cell, prepared);
  return prepared;
}

/**
 * What each cell holds for this caller. A cell that runs on request holds the
 * last answer of all, which may be another caller's: this caller's own is kept
 * beside it.
 */
function valuesFor(ctx: CallerContext): (cell: Cell) => CellValue | undefined {
  let asker: string | undefined;
  return (cell) => runsOnRequest(cell) ? answerFor(cell, asker ??= askerKey(ctx)) : cell.value;
}

/** The error of a formula that needs an answer nobody asked for yet. */
class NotAnswered extends Error {}

/** Results that are such an error, for the formulas above to pass on. */
const unanswered = new WeakMap<CellValue, NotAnswered>();

/**
 * Refuse a formula that names a cell which only runs when it is asked for, and
 * has not answered this caller. Its value would be `undefined`, and the answer a
 * normal-looking wrong one. The same for a formula that names one so refused.
 * A formula with `??` has said what it wants instead.
 */
function needAnswers(expr: string, names: readonly CellId[], allCells: Map<CellId, Cell>, held: ReturnType<typeof valuesFor>): void {
  if (expr.includes('??')) return;
  let id: CellId | undefined;
  for (const name of names) {
    const value = held(allCells.get(name)!);
    const below = value && unanswered.get(value);
    if (below) throw below;
    if (!value) id ??= name;
  }
  if (id === undefined) return;
  const cell = allCells.get(id)!;
  const others = cell.answers?.to.size;
  throw new NotAnswered(`reads the ${cell.def.kind} cell "${id}", which has not run yet${others ? ' for this caller' : ''}. Ask for "${id}" first${others ? ', as the same caller' : ''}, or say what to use until then: ${id} ?? 0`);
}

function compileBody(body: string): CompiledFormula {
  const run = compileExpression(body);
  return (cells, caller) => run({ ...FORMULA_HELPERS, cells, caller });
}

/** `with (cells)` makes cell ids visible, so this function is not strict. */
function compileJavaScript(body: string): CompiledFormula {
  // eslint-disable-next-line no-new-func
  const fn = new Function(
    'cells',
    'abs', 'min', 'max', 'clamp', 'caller',
    `with (cells) { return (${body}); }`,
  );
  return (cells, caller) => fn(cells, helperAbs, helperMin, helperMax, helperClamp, caller);
}

// The same helpers for formulas that run as JavaScript.
const helperAbs = (n: number) => Math.abs(n);
const helperMin = (...n: number[]) => Math.min(...n);
const helperMax = (...n: number[]) => Math.max(...n);
const helperClamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);

/**
 * Evaluate a formula cell.
 *
 * Steps:
 *   1. Check per-context cache (same context → return cached value)
 *   2. Build a cells proxy from all known cells
 *   3. Compile the expression, if this is the first time
 *   4. Call the compiled function with the proxy + helpers
 *   5. Cache the result and return
 *
 * Per-context caching means: if the same cell is called with the
 * same row/column/identity, the cached value is returned without
 * recomputation. This is the "caller-aware memoization" that makes
 * routing cheap.
 *
 * @param cell - the cell instance
 * @param ctx - the caller context (used for cache key)
 * @param allCells - the full cell map (for expression evaluation)
 * @param mode - how to run the expression, see the top of this file
 * @returns the computed value, or an error CellValue if the formula threw
 */
export function evaluateFormula(
  cell: Cell, ctx: CallerContext, allCells: Map<CellId, Cell>, mode: FormulaMode = 'evaluator',
  ids?: IdIndex,
): CellValue {
  if (!cell.def.expr) {
    return { data: undefined, status: 'error', error: { message: 'formula cell has no expr' } };
  }

  // Per-context cache check
  const key = contextKey(ctx);
  const cached = cell.contextCache.get(key);
  if (cached && cached.status === 'ready' && !cell.value.error) {
    return cached;
  }

  try {
    const { run, reads, names } = compile(cell, allCells, mode, ids);
    const held = valuesFor(ctx);
    needAnswers(cell.def.expr, names, allCells, held);
    // Build a Record of the values of the cells it reads.
    // We use a Proxy so any property access returns the value if it
    // exists, otherwise undefined (no thrown errors for missing cells).
    const cellValues: Record<string, unknown> = {};
    if (reads) for (const id of reads) cellValues[id] = held(allCells.get(id)!)?.data;
    else for (const [id, other] of allCells) cellValues[id] = held(other)?.data;
    const cellProxy = new Proxy(cellValues, {
      get(target, prop) {
        if (typeof prop === 'string' && prop in target) {
          return target[prop];
        }
        return undefined;
      },
      has(target, prop) {
        if (typeof prop === 'string') return prop in target;
        return false;
      },
    });

    const result = run(cellProxy, ctx);

    const value: CellValue = {
      data: result,
      status: 'ready',
      computedAt: Date.now(),
    };
    remember(cell, key, value);
    // Persist the computed value on the cell itself. A pull seeds the
    // graph: propagation events (listener prev/current, subscriber
    // notifications) read cell.value, and without this store they saw
    // undefined — listeners missed the first real crossing of any
    // threshold (z.ai patch-9 symptom statement).
    cell.value = value;
    return value;
  } catch (err) {
    const message = explain(err);
    if (debugEnabled()) {
      console.error(`[quilt] formula ${cell.id} failed:`, err);
    }
    const value: CellValue = { data: undefined, status: 'error', error: { message } };
    if (err instanceof NotAnswered) unanswered.set(value, err);
    return value;
  }
}
