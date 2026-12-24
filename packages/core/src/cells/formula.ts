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
 * The expression language is a tiny safe DSL — just enough to write
 * useful formulas without being Turing-complete. It supports:
 *
 *   - Cell references by id:   =a + b, =compass.heading
 *   - Math:                     =max(a, b), =clamp(x, 0, 100)
 *   - Caller context:           =caller.row > 10
 *   - String operations:        =name + ' — ' + status
 *   - Ternary:                  =x > 0 ? "positive" : "negative"
 *
 * Implementation note: we use `new Function(...)` to compile the
 * expression, then a `with (cells)` block so cell ids are directly
 * in scope. This is a tiny sandbox, NOT a security boundary.
 *
 * =====================================================================
 *  ROLE IN THE SYSTEM
 * =====================================================================
 *
 *     types.ts  ◄── types
 *     context.ts ◄── contextKey (for per-context caching)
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
 *  WHY THE EXPRESSION TRANSFORMATION MATTERS
 * =====================================================================
 *
 * Cell ids can contain dots (e.g. "compass.heading"). JavaScript's
 * `with (cells) { ... }` cannot resolve `compass.heading` as a
 * single lookup — it tries `cells.compass` (undefined), then falls
 * back to global scope (ReferenceError).
 *
 * So we PRE-PROCESS the expression: replace each known cell id with
 * `cells["the.id"]` (bracket access). This way any id works,
 * including ids with dots, dashes, or special characters.
 *
 * Replacement rules:
 *   - Sort ids longest-first to avoid partial matches
 *   - Use lookbehind/lookahead to ensure we match whole tokens
 *     (not parts of longer identifiers)
 *   - Leave quoted text and property names (`caller.row`) alone
 *
 * Example:
 *   Input:  =compass.heading - desired.heading
 *   Output: =cells["compass.heading"] - cells["desired.heading"]
 *
 * =====================================================================
 */

import type { Cell, CellValue, CallerContext, CellId } from '../types.js';
import { contextKey, debugEnabled, remember } from '../context.js';

/**
 * The signature of a compiled formula. Takes the cell values proxy
 * plus helpers, returns the computed value.
 *
 * Why positional args and not a single object? Because `new Function`
 * with named parameters gives us better stack traces and lets the
 * formula reference them directly.
 */
type CompiledFormula = (
  cells: Record<string, unknown>,
  abs: (n: number) => number,
  min: (...n: number[]) => number,
  max: (...n: number[]) => number,
  clamp: (n: number, lo: number, hi: number) => number,
  caller: CallerContext,
) => unknown;

/**
 * The pattern for "one of these cell ids, as a whole token": not part of a
 * longer identifier. `\b` would not do, because an id may begin or end with
 * a character that is not a word character. Longest first, so that
 * `compass.heading` wins over `compass`.
 */
function idPattern(ids: Iterable<string>, flags: string): RegExp {
  const alternatives = Array.from(ids)
    .sort((a, b) => b.length - a.length)
    .map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`(?<![A-Za-z0-9_])(?:${alternatives.join('|')})(?![A-Za-z0-9_])`, flags);
}

/**
 * Replace each known cell id in the expression with `cells["the.id"]`.
 *
 * One pass over the text, so a replacement is never itself rewritten.
 * Text inside quotes is left alone, and so is a property name after a
 * dot: with a cell called `row`, `caller.row` still means the caller's.
 */
function rewriteIds(expr: string, knownIds: Iterable<string>, onId?: (id: CellId) => void): string {
  const id = idPattern(knownIds, 'y');
  const quoted = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/ys;
  let out = '';
  let i = 0;
  // Open braces and templates around the current position. Inside a
  // template we copy text until `${`, then we are back in code.
  const open: Array<'{' | '`'> = [];

  const take = (re: RegExp): string | undefined => {
    re.lastIndex = i;
    return re.exec(expr)?.[0];
  };

  while (i < expr.length) {
    const ch = expr[i]!;
    let text = ch;
    let replacement: string | undefined;
    if (open.at(-1) === '`') {
      if (ch === '\\') text = expr.slice(i, i + 2);
      else if (ch === '`') open.pop();
      else if (expr.startsWith('${', i)) {
        text = '${';
        open.push('{');
      }
    } else if (ch === '`') open.push('`');
    else if (ch === '{') open.push('{');
    else if (ch === '}') open.pop();
    else if (ch === "'" || ch === '"') text = take(quoted) ?? ch;
    else if (!/(?<!\.\.)\.\s*$/.test(out)) {
      const found = take(id);
      if (found) {
        text = found;
        replacement = `cells[${JSON.stringify(found)}]`;
        onId?.(found);
      }
    }
    out += replacement ?? text;
    i += text.length;
  }
  return out;
}

/** The known cell ids that a formula reads. */
export function referencedIds(expr: string, knownIds: Iterable<string>): Set<CellId> {
  const found = new Set<CellId>();
  rewriteIds(expr, knownIds, (id) => found.add(id));
  return found;
}

/**
 * Compile a formula expression to a JavaScript function. The returned
 * function takes positional args: cells, abs, min, max, clamp, caller.
 *
 * KNOWN IDS are passed in so we can rewrite them to bracket access.
 * The function body uses `with (cells)` to make cell ids visible
 * inside the expression (after rewriting).
 *
 * Why not "use strict"? Because `with` is not allowed in strict mode.
 * The function is a tiny sandbox, not a security boundary — for
 * untrusted expressions, use a proper expression parser.
 */
function compile(expr: string, knownIds: Iterable<string>): CompiledFormula {
  const body = rewriteIds(expr.startsWith('=') ? expr.slice(1) : expr, knownIds);

  // eslint-disable-next-line no-new-func
  return new Function(
    'cells',
    'abs', 'min', 'max', 'clamp', 'caller',
    `with (cells) { return (${body}); }`,
  ) as unknown as CompiledFormula;
}

// Helper functions exposed to formula bodies. Defined as constants so
// the compiler can reference them in the function call.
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
 *   3. Compile the expression (with id rewriting)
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
 * @returns the computed value, or an error CellValue if the formula threw
 */
export function evaluateFormula(cell: Cell, ctx: CallerContext, allCells: Map<CellId, Cell>): CellValue {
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
    // Build a Record of all cell values for the formula to access.
    // We use a Proxy so any property access returns the value if it
    // exists, otherwise undefined (no thrown errors for missing cells).
    const cellValues: Record<string, unknown> = {};
    for (const [id, other] of allCells) {
      cellValues[id] = other.value.data;
    }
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

    const fn = compile(cell.def.expr, allCells.keys());
    const result = fn(
      cellProxy as unknown as Record<CellId, unknown>,
      helperAbs,
      helperMin,
      helperMax,
      helperClamp,
      ctx,
    );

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
    const message = err instanceof Error ? err.message : String(err);
    if (debugEnabled()) {
      console.error(`[quilt] formula ${cell.id} failed:`, err);
    }
    return { data: undefined, status: 'error', error: { message } };
  }
}
