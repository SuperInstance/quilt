/**
 * @file cells/listener.ts
 * @module @quilt/core
 *
 * =====================================================================
 *  THE LISTENER CELL — delta-triggered execution
 * =====================================================================
 *
 * A listener cell watches other cells. When a watched cell's value
 * changes AND the optional `condition` is true, the listener fires
 * its `action` (typically a program cell that does something — send
 * an alert, write to a database, call an API, etc.).
 *
 * Listeners are how reactive systems take action on change. They're
 * the "if X happens, do Y" primitive.
 *
 * =====================================================================
 *  ROLE IN THE SYSTEM
 * =====================================================================
 *
 *     types.ts    ◄── types
 *     context.ts  ◄── evalWhen, emptyContext
 *        ▲
 *        │ imports
 *        │
 *     listener.ts  ◄── THIS FILE: fireListener()
 *        ▲
 *        │ imports
 *        │
 *     engine.ts  (calls fireListener from propagate())
 *
 * The listener doesn't have an "evaluate" function like other cells.
 * It's triggered by the engine's reactive propagation — when a
 * dependency changes, the engine calls `fireListener` for each
 * dependent listener cell.
 *
 * =====================================================================
 *  HOW THE TRIGGER WORKS
 * =====================================================================
 *
 *   [value cell: temperature]
 *          │
 *          │ changes from 20 to 25
 *          ▼
 *   engine.propagate('temperature')
 *          │
 *          │ for each dependent:
 *          ▼
 *   if (cell.kind === 'listener') engine.fireListener(cell, 'temperature', new, old)
 *          │
 *          │ eval condition in context { changed, prev, current }
 *          ▼
 *   if (condition met) runtime.call(action, { changed, value })
 *
 * The `action` is typically a program cell id, but it could be any
 * callable cell. When it is an io cell, `{ changed, value }` is pushed
 * into it. Listeners are how the grid can act on change.
 *
 * =====================================================================
 */

import type { Cell, CellValue, CellId } from '../types.js';
import type { ProgramRuntime } from './program.js';
import { evalWhen, emptyContext, eventContext, explain, type FormulaMode } from '../context.js';

/** `watch` lists as sets: one that names thousands of cells is looked at for each of them. */
const watchSets = new WeakMap<CellId[], Set<CellId>>();
function watchSet(watch: CellId[]): Set<CellId> {
  let set = watchSets.get(watch);
  if (!set) watchSets.set(watch, set = new Set(watch));
  return set;
}

/** Monotonic counter for unique event-context keys. */
let evtCounter = 0;

/**
 * Fire a listener cell if its condition is met.
 *
 * Steps:
 *   1. Check that the changed cell is in the listener's `watch` list
 *   2. Build a context with `{ changed, prev, current }` metadata
 *   3. Evaluate the optional `condition` in that context
 *   4. If the condition is met, call the `action` cell with the new value
 *
 * @param cell - the listener cell to fire
 * @param changedCellId - the cell that changed
 * @param newValue - the cell's new value
 * @param prevValue - the cell's previous value
 * @param runtime - the runtime handle (used to call the action)
 * @returns true if the listener fired, false otherwise
 */
export async function fireListener(
  cell: Cell,
  changedCellId: CellId,
  newValue: CellValue,
  prevValue: CellValue,
  runtime: ProgramRuntime,
  mode: FormulaMode = 'evaluator',
  /** Writes to the action, when that is an io cell and not one to call. */
  write?: (data: unknown) => Promise<void>,
): Promise<boolean> {
  if (!cell.def.watch || !watchSet(cell.def.watch).has(changedCellId)) return false;

  const ctx = emptyContext();
  ctx.caller = cell.id;
  ctx.metadata = { changed: changedCellId, prev: prevValue.data, current: newValue.data };

  try {
    if (cell.def.condition && !evalWhen(cell.def.condition, ctx, mode)) return false;
  } catch (err) {
    console.warn(`[quilt] listener "${cell.id}" did not fire. Condition \`${cell.def.condition}\`: ${explain(err)}`);
    return false;
  }

  const event = { changed: changedCellId, value: newValue.data };
  if (write) {
    await write(event);
    return true;
  }

  // Fire the action. The action is treated as a program call (or
  // any callable cell). Future: also support webhooks and MCP tools
  // as actions.
  //
  // The action is invoked with a FRESH event context on every fire.
  // Previously runtime.call used a default empty context, which meant
  // (a) the per-context memoization cache served the FIRST fire's
  // result forever (listener-driven state machines ran exactly once),
  // and (b) the action could not see changed/prev/current via
  // caller.metadata. The event context carries a unique `row` key per
  // fire, which both busts the cache and exposes the event payload.
  if (cell.def.action) {
    evtCounter += 1;
    const evtCtx = eventContext(cell.id, `evt-${Date.now()}-${evtCounter}`,
      { changed: changedCellId, prev: prevValue.data, current: newValue.data });
    await runtime.call(cell.def.action, event, evtCtx);
  }

  return true;
}
