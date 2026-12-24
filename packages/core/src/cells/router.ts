/**
 * @file cells/router.ts
 * @module @quilt/core
 *
 * =====================================================================
 *  THE ROUTER CELL — caller-aware policy
 * =====================================================================
 *
 * A router cell doesn't compute anything itself. It delegates the
 * call to another cell based on rules evaluated in the caller's
 * context. This is the "if caller.row > 10 use Model A" primitive.
 *
 * The grid becomes a *policy mesh* because every router cell can
 * read the caller's position and route accordingly. Change one
 * router cell's rules — and every caller that routes through it
 * changes behavior.
 *
 * =====================================================================
 *  ROLE IN THE SYSTEM
 * =====================================================================
 *
 *     types.ts      ◄── RouterRule, CallerContext, CellValue
 *     context.ts    ◄── evalWhen (rule evaluation)
 *        ▲
 *        │ imports
 *        │
 *     router.ts     ◄── THIS FILE: evaluateRouter()
 *        ▲
 *        │ imports
 *        │
 *     engine.ts     (calls evaluateRouter for kind === 'router')
 *
 * =====================================================================
 *  RULE SEMANTICS
 * =====================================================================
 *
 * Rules are evaluated in order. The first one whose `when` evaluates
 * truthy wins. Each rule's `route` can be:
 *
 *   - string: a cell id — delegate to that cell
 *     e.g. { when: "...", route: "models.precise" }
 *
 *   - { cell, with }: delegate to a cell, then merge `with` into the result
 *     e.g. { when: "...", route: { cell: "models.precise", with: { tier: "gold" } } }
 *
 *   - { model }: swap the model for the next call (placeholder)
 *     e.g. { when: "...", route: { model: "gpt-4o" } }
 *
 *   - { value }: return a literal value (no delegation)
 *     e.g. { when: "...", route: { value: "premium" } }
 *
 * If no rule matches, the router returns `undefined` with status
 * 'ready'. The caller can decide what to do (default, error, etc.).
 *
 * =====================================================================
 */

import type { Cell, CellValue, CallerContext, CellId } from '../types.js';
import { evalWhen, explain, type FormulaMode } from '../context.js';
import type { ProgramRuntime } from './program.js';

/**
 * Evaluate a router cell.
 *
 * Steps:
 *   1. Iterate rules in order
 *   2. For each rule, eval the `when` in the caller's context
 *   3. If truthy, dispatch on the route type
 *   4. Return the result of the delegation (or literal)
 *   5. If no rule matches, return undefined
 *
 * @param cell - the cell instance
 * @param ctx - the caller context (used to evaluate rules)
 * @param input - the input to pass to the delegated cell
 * @param runtime - the runtime handle (used to call delegated cells)
 * @returns the delegated CellValue, or undefined if no rule matched
 */
export async function evaluateRouter(
  cell: Cell,
  ctx: CallerContext,
  input: unknown,
  runtime: ProgramRuntime,
  mode: FormulaMode = 'evaluator',
): Promise<CellValue> {
  if (!cell.def.rules?.length) {
    return { data: undefined, status: 'error', error: { message: 'router cell has no rules' } };
  }

  for (const rule of cell.def.rules) {
    let matches: boolean;
    try {
      matches = evalWhen(rule.when, ctx, mode);
    } catch (err) {
      // Nobody knows if this rule matches, so the next one may be wrong.
      return { data: undefined, status: 'error', error: { message: `rule \`${rule.when}\`: ${explain(err)}` } };
    }
    if (matches) {
      // Rule matched — dispatch on route type
      // Pass the caller's context through to the delegated cell.
      // Previously runtime.call dropped it, so every caller shared one
      // per-context cache entry on the delegated cell (tenant isolation
      // and caller-aware downstream routing both collapsed).
      if (typeof rule.route === 'string') {
        return await runtime.call(rule.route as CellId, input, ctx);
      }
      if (typeof rule.route === 'object' && 'cell' in rule.route) {
        const result = await runtime.call(rule.route.cell, input, ctx);
        if (rule.route.with && result.status === 'ready' && result.data && typeof result.data === 'object') {
          return { ...result, data: { ...(result.data as object), ...rule.route.with } };
        }
        return result;
      }
      if (typeof rule.route === 'object' && 'model' in rule.route) {
        // Model swap — would be implemented by a model provider
        return {
          data: { model: rule.route.model, input },
          status: 'ready',
          computedAt: Date.now(),
        };
      }
      if (typeof rule.route === 'object' && 'value' in rule.route) {
        return {
          data: rule.route.value,
          status: 'ready',
          computedAt: Date.now(),
        };
      }
    }
  }

  // No rule matched — return undefined
  return {
    data: undefined,
    status: 'ready',
    computedAt: Date.now(),
  };
}
