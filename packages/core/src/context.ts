/**
 * @file context.ts
 * @module @quilt/core
 *
 * =====================================================================
 *  CALLER CONTEXT PROPAGATION
 * =====================================================================
 *
 * This file is the heart of "caller-aware" — the primitive that no
 * other tool has. Every cell call carries a `CallerContext` (row,
 * column, identity, trace). As the call descends into the dependency
 * graph, the context extends: the trace accumulates, the caller
 * pointer shifts.
 *
 * A cell can read the context and route on it. `if caller.row > 10
 * then use Model A` is the canonical example. This is what makes
 * the grid a *policy mesh* — position is metadata.
 *
 * =====================================================================
 *  ROLE IN THE SYSTEM
 * =====================================================================
 *
 *     types.ts  ◄── CallerContext, CellId (just types)
 *        ▲
 *        │ imports
 *        │
 *     context.ts  ◄── THIS FILE: build, extend, hash, eval-on-context
 *        ▲
 *        │ imports
 *        │
 *     engine.ts        (extends context on every call, caches by key)
 *     cells/router.ts  (uses evalWhen to pick rules)
 *     cells/program.ts (passes context as a parameter)
 *     cells/api.ts     (uses context for URL substitution)
 *
 * =====================================================================
 *  KEY DESIGN DECISIONS
 * =====================================================================
 *
 * 1. CONTEXT IS IMMUTABLE PER CALL
 *    The engine extends the context as it descends, but never mutates
 *    an existing context. Each cell receives a fresh, complete
 *    snapshot of who called and from where.
 *
 * 2. CACHE KEY = HASH OF RELEVANT FIELDS
 *    Same cell + same context → same cached value. The key is built
 *    from everything a cell can read about its caller, except the
 *    trace and the time. The engine uses this for per-context
 *    memoization.
 *
 * 3. evalWhen SPEAKS THE SAME LANGUAGE AS FORMULAS
 *    The `when` expression in router rules and listener conditions
 *    is one expression, read by expression.ts. It sees the caller and
 *    the globals that a formula sees, but no cells.
 *
 * =====================================================================
 */

import type { CallerContext, Cell, CellId, CellKind, CellValue } from './types.js';
import { compileExpression, UnsupportedFormulaError } from './expression.js';

/**
 * How formulas and conditions run: by the evaluator in expression.ts, or
 * compiled to JavaScript with the host's permissions.
 */
export type FormulaMode = 'evaluator' | 'javascript';

/** The message for a failed formula. It says what to do when JavaScript could have run it. */
export function explain(err: unknown): string {
  if (!(err instanceof UnsupportedFormulaError)) return err instanceof Error ? err.message : String(err);
  return `${err.message}. If you trust this sheet, the engine option { formulas: 'javascript' } runs its formulas as JavaScript`;
}

/**
 * Build a default empty context. The engine fills in `trace` and
 * `timestamp`. Callers add `row`, `column`, `identity`, etc.
 */
export function emptyContext(): CallerContext {
  return {
    trace: [],
    timestamp: Date.now(),
  };
}

/**
 * Extend a context as we descend into a dependency. The trace is
 * preserved (ancestors), the caller becomes the previous cell, and
 * we can attach row/column if the dep is in a specific position.
 *
 * USAGE:
 *   When the engine evaluates cell B which depends on A, it calls
 *   `extendContext(parentCtx, 'A', { row: B.row, column: B.col })`.
 *   A then sees B as its caller, and B's row/column as its position.
 *
 * @param parent - the context from the calling cell
 * @param childId - the id of the cell being entered
 * @param extra - optional overrides (row, column, identity, etc.)
 * @returns a fresh CallerContext for the child cell
 */
export function extendContext(
  parent: CallerContext,
  childId: CellId,
  extra?: Partial<CallerContext>,
): CallerContext {
  return {
    ...parent,
    ...extra,
    caller: childId,
    trace: [...(parent.trace ?? []), parent.caller ?? '<root>'],
    timestamp: Date.now(),
  };
}

/**
 * A stable cache key for caller-aware memoization. Same cell, same
 * context → same cached value.
 *
 * Everything a formula or a program can read about its caller is in it,
 * because one caller's answer must never reach another. Only `trace` and
 * `timestamp` are left out: they differ on every call.
 *
 * Metadata that cannot be written down (it contains itself, or a bigint)
 * gives a key that nothing else will ever match, so the answer is not shared.
 *
 * The `<default>` sentinel is used when no field is set, so that "no
 * context" calls still cache.
 */
export function contextKey(ctx: CallerContext): string {
  const { row, column, sheet, caller, identity, metadata } = ctx;
  const tags = identity?.tags && [...identity.tags].sort();
  const parts = Object.entries({ row, column, sheet, caller, identity: identity && { ...identity, tags }, metadata })
    .filter(([, v]) => v !== undefined);
  if (parts.length === 0) return '<default>';
  try {
    return stableJson(Object.fromEntries(parts));
  } catch {
    return `<unshared ${++unshared}>`;
  }
}
let unshared = 0;

/** How many callers' answers a cell keeps. The oldest goes first. */
const MAX_CONTEXTS = 1000;

/** Keep a cell's answer for the callers that `key` stands for. */
export function remember(cell: Cell, key: string, value: CellValue): void {
  cell.contextCache.set(key, value);
  if (cell.contextCache.size > MAX_CONTEXTS) {
    const oldest = cell.contextCache.keys().next().value!;
    cell.contextCache.delete(oldest);
    cell.readVersionCache?.delete(oldest);
  }
}

/** Cells that run only when they are asked, and have an answer for each caller. */
const ON_REQUEST: ReadonlySet<CellKind> = new Set<CellKind>(['program', 'api', 'router', 'ai']);

export function runsOnRequest(cell: Cell): boolean {
  return ON_REQUEST.has(cell.def.kind);
}

/** Marks the context of an event, with the parts that only make it unique. */
const EVENT = Symbol('event');
type MaybeEvent = CallerContext & { [EVENT]?: Pick<CallerContext, 'row' | 'metadata'> };

/** The context a listener's action runs in. No two are alike, so none is answered from memory. */
export function eventContext(listener: CellId, row: string, metadata: Record<string, unknown>): CallerContext {
  const ctx: MaybeEvent = { ...emptyContext(), caller: listener, row, metadata, [EVENT]: { row, metadata } };
  return ctx;
}

/**
 * Who is asking, whichever cell they ask. Two contexts with the same key are
 * the same caller to a formula that uses what a program answered. An event is
 * nobody in particular, like a call without a context.
 */
export function askerKey(ctx: CallerContext): string {
  const event = (ctx as MaybeEvent)[EVENT];
  return contextKey({
    ...ctx,
    caller: undefined,
    row: event && event.row === ctx.row ? undefined : ctx.row,
    metadata: event && event.metadata === ctx.metadata ? undefined : ctx.metadata,
  });
}

/** What the cell held before it answered anyone: a value from the sheet, or nothing. */
function heldByAll(cell: Cell): CellValue | undefined {
  const { status, computedAt } = cell.value;
  return status === 'idle' || (status === 'stale' && computedAt === undefined) ? undefined : cell.value;
}

/** The last answer that a cell which runs on request gave to this caller. */
export function answerFor(cell: Cell, asker: string): CellValue | undefined {
  return cell.answers ? cell.answers.to.get(asker) ?? cell.answers.all : heldByAll(cell);
}

/** Keep what a cell answered. Call it before the cell holds the answer. True if that is news. */
export function recordAnswer(cell: Cell, asker: string, value: CellValue): boolean {
  cell.answers ??= { to: new Map(), all: heldByAll(cell) };
  const { to } = cell.answers;
  const news = to.get(asker) !== value;
  to.delete(asker); // so that the first in the map is who asked longest ago
  to.set(asker, value);
  if (to.size > MAX_CONTEXTS) to.delete(to.keys().next().value!);
  return news;
}

/**
 * Evaluate a small router expression in a context. Supports a tiny DSL:
 *
 *   caller.row > 10
 *   caller.column == "J"
 *   caller.identity.tags contains "premium"
 *   caller.row > 10 && caller.column != "A"
 *
 * How it works:
 *   1. The `caller` object is built from the relevant CallerContext fields.
 *   2. Special syntax `X contains "Y"` is rewritten to `Array.isArray(X) && X.includes("Y")`.
 *   3. The expression is evaluated, or compiled with `new Function` when
 *      `mode` is 'javascript'.
 *
 * @param when - the expression to evaluate
 * @param ctx - the caller context
 * @param mode - how to run the expression
 * @returns true if the expression evaluates truthy, false otherwise
 * @throws UnsupportedFormulaError if only JavaScript could tell: a false
 *   here would send the caller down the wrong route without a word
 */
export function evalWhen(when: string, ctx: CallerContext, mode: FormulaMode = 'evaluator'): boolean {
  try {
    // Build a safe-ish scope from the context. We expose only the
    // routing-relevant fields so authors can't accidentally (or
    // intentionally) read metadata.
    const caller = {
      row: ctx.row,
      column: ctx.column,
      sheet: ctx.sheet,
      identity: ctx.identity,
      metadata: ctx.metadata,
    };
    // Replace 'contains' with a method call. This is a syntactic
    // convenience — "tags contains 'premium'" reads better than
    // "tags.includes('premium')".
    //
    // The left side may be a dotted path (caller.identity.tags). The
    // previous rewrite captured only the trailing \w+ segment and
    // emitted a bare `tags` reference, which is out of scope inside
    // the compiled function — a silent ReferenceError, rule never
    // matches. Capture the full dotted path and rewrite it in place.
    const expr = when.replace(
      /([\w.]+)\s+contains\s+"([^"]+)"/g,
      'Array.isArray($1) && $1.includes("$2")',
    );
    if (mode === 'evaluator') return Boolean(compileExpression(expr)({ caller }));
    // eslint-disable-next-line no-new-func
    const fn = new Function('caller', `return (${expr});`);
    return Boolean(fn(caller));
  } catch (err) {
    if (err instanceof UnsupportedFormulaError) throw err;
    // Be LOUD about rule typos. Previously this only logged behind
    // QUILT_DEBUG, so a syntactically invalid condition silently
    // evaluated to false — the rule just never matched and nobody
    // knew why. Log it unconditionally; do NOT change the truth
    // semantics (unparseable = false, matching how an undefined
    // left-hand side behaves).
    console.warn(`[quilt] evalWhen failed: ${when}`, err);
    return false;
  }
}

/**
 * PLAY-TEST PATCH 10: stable cache key for effectful calls that take input.
 * contextKey() alone ignores `input`, so runtime.call(id, a) and
 * runtime.call(id, b) collided on the same context and the second call was
 * served the first call's memoized result. A program is a function of its
 * arguments; the cache key must be too.
 */
export function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  const keys = Object.keys(v as Record<string, unknown>).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
}

export function callKey(ctx: CallerContext, input: unknown): string {
  const base = contextKey(ctx);
  if (input === undefined) return base;
  return `${base}|in:${stableJson(input)}`;
}

/** Is QUILT_DEBUG set? False in a browser, where there is no `process`. */
export function debugEnabled(): boolean {
  return Boolean(globalThis.process?.env?.QUILT_DEBUG);
}
