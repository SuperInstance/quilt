/**
 * @file engine.ts
 * @module @quilt/core
 *
 * =====================================================================
 *  THE QUILT ENGINE — the reactive runtime
 * =====================================================================
 *
 * This is the heart of Quilt. It holds the cell graph, tracks
 * dependencies, propagates changes, and exposes the universal API:
 * `get`, `set`, `call`, `push`, `subscribe`.
 *
 * Everything else (CLI, MCP, TUI, Web) is a view onto this engine.
 * If you understand this file, you understand the system.
 *
 * =====================================================================
 *  ROLE IN THE SYSTEM
 * =====================================================================
 *
 *     types.ts       ◄── Cell, CellDef, CellId, CellValue, CallerContext
 *     context.ts     ◄── extendContext, contextKey
 *     cells/*.ts     ◄── evaluateValue, evaluateFormula, evaluateApi,
 *                       evaluateProgram, evaluateRouter, fireListener,
 *                       makeSensorValue, makeIoValue
 *        ▲
 *        │ imports
 *        │
 *     engine.ts      ◄── THIS FILE: QuiltEngine (the runtime)
 *        ▲
 *        │ imports
 *        │
 *     parser.ts      (uses engine.loadSheet to install parsed cells)
 *     mcp/server.ts  (calls engine.get/call/subscribe for MCP tools)
 *     cli/index.ts   (calls engine.get/set/loadSheet for commands)
 *
 * The engine implements `ProgramRuntime` so that program cells can
 * call back into the runtime (read, write, call other cells). This
 * is the "user code can compose with the runtime" hook.
 *
 * =====================================================================
 *  THE LIFECYCLE OF A CELL
 * =====================================================================
 *
 *   1. loadSheet(sheet) — define cells, build dependency graph
 *      For each CellDef, create a Cell with empty value.
 *      For formulas, scan the expression and add dep edges.
 *      For others, use the declared `deps` field.
 *
 *   2. get(id, ctx) — pull a cell's value, computing if needed
 *      Pure cells (value, formula): recompute on demand.
 *      Effectful cells (api, program, router): de-duped, cached.
 *      Push-based cells (sensor, io, listener): return current.
 *
 *   3. set(id, value, ctx) — write a value, propagate changes
 *      Update the cell, mark dependents as stale,
 *      notify subscribers, fire listeners.
 *
 *   4. call(id, input, ctx) — invoke a cell as a capability
 *      Same as get for pure cells. For effectful, pass input.
 *
 *   5. push(id, data) — push a value into a sensor or IO cell
 *      External adapters call this. Triggers downstream.
 *
 * =====================================================================
 *  PROPAGATION ALGORITHM
 * =====================================================================
 *
 * When a cell's value changes (via set or push), the engine:
 *
 *   1. Walks everything downstream, depth-first, marks each formula as
 *      'stale' and clears its cache
 *   2. Works out the formulas that somebody listens to: a subscriber, or
 *      a listener cell. (With `eager`, all of them.)
 *   3. Tells them, in the order of the walk
 *
 * Nothing is worked out before everything is marked, so a formula that a
 * change reaches in two ways never mixes a new value with an old one.
 *
 * Other formulas recompute lazily on the next get(). Effectful cells are
 * NEVER auto-recomputed by upstream changes — they must be called
 * explicitly. A formula uses the last answer they gave to its caller.
 *
 * =====================================================================
 *  CACHING STRATEGY
 * =====================================================================
 *
 * Per-context memoization: same cell + same caller context (by
 * row/column/identity/tags) → same cached value.
 *
 *   - value cells: no cache needed (always O(1))
 *   - formula cells: cache the result by contextKey
 *   - api/program/router cells: cache the result by contextKey
 *   - sensor/io/listener cells: not cached (push-based)
 *
 * Cache is invalidated:
 *   - On set (to the same cell)
 *   - On propagation (to formula dependents)
 *   - For formulas over effectful cells: when one of those gives an answer
 *   - Never on context change (we cache per context, not per cell)
 *
 * =====================================================================
 */

import type {
  Cell, CellDef, CellId, CellRef, CellKind, CallerContext, CellValue,
  SheetDef, Subscription, EvaluationTrace,
} from './types.js';
import {
  answerFor, askerKey, callKey, contextKey, debugEnabled, emptyContext, extendContext, recordAnswer, remember, runsOnRequest,
  type FormulaMode,
} from './context.js';
import { evaluateValue } from './cells/value.js';
import { evaluateFormula } from './cells/formula.js';
import { IdIndex, referencedIds } from './expression.js';
import { evaluateApi } from './cells/api.js';
import { evaluateProgram } from './cells/program.js';
import { evaluateRouter } from './cells/router.js';
import { fireListener } from './cells/listener.js';
import { makeSensorValue } from './cells/sensor.js';
import { makeIoValue } from './cells/io.js';
import { evaluateAI, type AIEngineLike } from './cells/ai.js';
import type { ProgramRuntime } from './cells/program.js';

/**
 * Engine options.
 *
 *   - maxConcurrency: max simultaneous effectful evaluations
 *     (not yet enforced in MVP — kept for future scheduler)
 *   - tracing: whether to record evaluation traces
 */
export interface EngineOptions {
  maxConcurrency?: number;
  tracing?: boolean;
  /** Optional AI engine for `kind: 'ai'` cells. If null, AI cells will error. */
  ai?: AIEngineLike;
  /**
   * Eager reactive mode (opt-in). When true, set/push recomputes every
   * formula downstream, and not only those that a listener or a subscriber
   * watches. Those are told the new value either way. Default false: the
   * other formulas wait for the next get.
   */
  eager?: boolean;
  /**
   * How formulas, router rules and listener conditions run (docs/formulas.md).
   *
   *   - 'evaluator' (default): the engine works them out itself. They reach
   *     cells, the caller and a list of globals, also where code from text is
   *     not allowed.
   *   - 'javascript': they are compiled to JavaScript and run with the host's
   *     permissions. For sheets you trust that use more of the language.
   *
   * Program cells are JavaScript either way.
   */
  formulas?: FormulaMode;
}

const defaultOptions: Required<Omit<EngineOptions, 'ai'>> = {
  maxConcurrency: 16,
  tracing: false,
  eager: false,
  formulas: 'evaluator',
};

/**
 * The Quilt reactive runtime. One instance per "session" or "agent"
 * or "deployment". Holds the cell graph and provides the universal
 * API.
 */
export class QuiltEngine implements ProgramRuntime {
  readonly id: string;
  private cells = new Map<CellId, Cell>();
  /** The ids of `cells`, for finding them in formulas. */
  private ids = new IdIndex();
  private subscriptions = new Map<string, Subscription>();
  /** The same subscriptions by the cell they watch, in the order they were made. */
  private watchers = new Map<CellId, Set<Subscription>>();
  /** Evaluations in progress, by cell AND cache key: only identical requests share one. */
  private inflight = new Map<string, Promise<CellValue>>();
  private traces: EvaluationTrace[] = [];

  /**
   * PLAY-TEST PATCH 12 (welded): per-cell state versions. Bumped
   * whenever a cell's served value may change (set/push, effectful
   * re-evaluation, formula recompute, stale marking). Program-cell
   * cache hits compare the versions recorded at evaluation time.
   */
  private cellVersions = new Map<CellId, number>();

  /**
   * Read-recorder stack: while a program cell evaluates, every cell
   * read through get()/call() is recorded. Frames union into their
   * parents so a delegate program invalidates when ITS reads change.
   */
  private readStack: ReadFrame[] = [];

  /** What isCallerAware() found; forgotten whenever the graph changes. */
  private callerAware: Set<CellId> | undefined;

  /** What readsEverything() found; forgotten whenever the graph changes. */
  private everything: Set<CellId> | undefined;

  /** What isOverAnswers() found; forgotten whenever the graph changes. */
  private overAnswers: Set<CellId> | undefined;

  /** Grows whenever a cell that runs on request has a new answer for someone. */
  private answersGiven = 0;

  /** What `answersGiven` was when a formula over such cells began its cache. */
  private cachedAt = new WeakMap<Cell, number>();

  /** What was read for each value a program cell produced. */
  private readsOf = new WeakMap<CellValue, ReadFrame>();

  /** The answers that each snapshot of a program's reads relies on. */
  private answersBehind = new WeakMap<Map<CellId, number>, Array<Answer & { value: CellValue | undefined }>>();

  /**
   * News about formulas that has yet to be told. When another change overtakes
   * it, the two become one: from the oldest value to the newest.
   */
  private untold = { subscribers: new Map<CellId, News>(), listeners: new Map<CellId, News>() };

  private bump(id: CellId): void {
    this.cellVersions.set(id, (this.cellVersions.get(id) ?? 0) + 1);
  }

  /** Record a read when inside a program evaluation. */
  private recordRead(id: CellId): void {
    if (this.readStack.length === 0) return;
    for (const frame of this.readStack) frame.reads.add(id);
  }

  /**
   * PATCH 12 freshness check: is the cached verdict for `key` still
   * backed by an unchanged read-set? A snapshotless entry is legacy
   * behavior (fresh) — only program cells carry snapshots.
   */
  private readSetFresh(cell: Cell, key: string): boolean {
    const snap = cell.readVersionCache?.get(key);
    if (!snap) return true;
    for (const [id, v] of snap) {
      if (this.readsEverything(id)) return false;
      if ((this.cellVersions.get(id) ?? 0) !== v) return false;
    }
    return (this.answersBehind.get(snap) ?? []).every((a) => answerFor(a.cell, a.asker) === a.value);
  }

  /**
   * A cached answer served to a reader that is recording (a program or a
   * router evaluating) stands for everything that answer read. Record those
   * reads too, or the reader's own snapshot misses them.
   */
  private passOnReads(cell: Cell, key: string): void {
    if (this.readStack.length === 0) return;
    for (const id of cell.readVersionCache?.get(key)?.keys() ?? []) this.recordRead(id);
  }

    /** Snapshot the current versions of the recorded read-set. */
  private snapshotReads({ reads, answers }: ReadFrame): Map<CellId, number> {
    const snap = new Map<CellId, number>();
    for (const id of reads) snap.set(id, this.cellVersions.get(id) ?? 0);
    if (answers.size > 0) {
      this.answersBehind.set(snap, [...answers.values()].map((a) => ({ ...a, value: answerFor(a.cell, a.asker) })));
    }
    return snap;
  }

  /**
   * Keep what a cell that runs on request answered, for the formulas this
   * caller asks. An answer from its cache counts: it is the last one given.
   */
  private answered(cell: Cell, ctx: CallerContext, value: CellValue): void {
    if (recordAnswer(cell, askerKey(ctx), value)) this.answersGiven++;
  }
  private options: Required<Omit<EngineOptions, 'ai'>> & { ai?: AIEngineLike };
  private subscriptionCounter = 0;

  constructor(id: string = 'default', options: EngineOptions = {}) {
    this.id = id;
    const { ai, ...rest } = options;
    this.options = { ...defaultOptions, ...rest, ai };
  }

  // ===========================================================================
  // SHEET LIFECYCLE
  // ===========================================================================

  /**
   * Load a sheet definition into the engine. Resets all cell state.
   *
   * Steps:
   *   1. Clear existing cells, in-flight evaluations, traces
   *   2. For each CellDef, create a Cell instance
   *   3. Build dependency edges (auto-detect for formulas, declared for others)
   *   4. Index dependents (reverse lookup)
   *
   * After loadSheet, the engine is ready to answer get/set/call.
   * No values are computed until something asks for them (pull-based).
   */
  loadSheet(sheet: SheetDef): void {
    this.cells.clear();
    this.ids.clear();
    this.inflight.clear();
    this.untold.subscribers.clear();
    this.untold.listeners.clear();
    this.traces = [];

    for (const def of sheet.cells) {
      this.defineCell(def);
    }

    // Build dependency edges. For formulas, auto-detect by scanning
    // the expression. For everything else, use the declared `deps`.
    for (const cell of this.cells.values()) {
      if (cell.def.kind === 'formula' || cell.def.kind === 'ai') {
        this.autoDetectDeps(cell);
      }
      // Wire listener `watch` lists into the graph. Without this edge,
      // propagate() never reaches listener cells and fireListener is
      // dead code for sheets authored per the documented schema
      // (watch/condition/action with no deps).
      if (cell.def.kind === 'listener') {
        for (const w of cell.def.watch ?? []) {
          this.addDep(cell.id, w);
        }
        // Loud-failure warning: a listener that can never do anything
        // used to fail silently. Surface it at load time instead.
        if (!cell.def.action || this.cells.get(cell.def.action)?.def.kind === 'sensor') {
          console.warn(`[quilt] listener "${cell.id}" ${!cell.def.action ? 'has no action and will never fire one' : `routes to sensor cell "${cell.def.action}", and sensors are only written by the world outside`}`);
        }
      }
      // The same for a rule that names a cell: rules see the caller only, so
      // it would be false for ever.
      for (const rule of cell.def.kind === 'router' ? cell.def.rules ?? [] : []) {
        for (const id of referencedIds(rule.when, this.ids)) {
          if (id !== 'caller') console.warn(`[quilt] router "${cell.id}" has a rule that names the cell "${id}", but rules see only the caller. Use a formula or a program cell for: ${rule.when}`);
        }
      }
      for (const dep of cell.def.deps ?? []) {
        this.addDep(cell.id, dep);
      }
    }
  }

  /**
   * Define a single cell. Adds it to the graph.
   *
   * Throws if a cell with the same id already exists. Use this for
   * static sheets (via loadSheet) or for one-off cells in tests.
   * For dynamic registration (e.g. agents defining cells at runtime),
   * use `register()`.
   */
  defineCell(def: CellDef): Cell {
    if (this.cells.has(def.id)) {
      throw new Error(`cell already defined: ${def.id}`);
    }
    // Seed the cell with its initial value. Value cells use
    // `def.value`; sensor cells use `def.default` (if any) so
    // demo sheets work without an adapter wired up.
    let initial: CellValue = { data: undefined, status: 'idle' };
    if (def.value !== undefined) {
      initial = { data: def.value, status: 'ready', computedAt: Date.now() };
    } else if (def.kind === 'sensor' && def.default !== undefined) {
      initial = { data: def.default, status: 'ready', computedAt: Date.now() };
    }
    const cell: Cell = {
      id: def.id,
      def,
      value: initial,
      dependencies: new Set(),
      dependents: new Set(),
      contextCache: new Map(),
    };
    this.cells.set(def.id, cell);
    this.ids.add(def.id);
    this.graphChanged();
    return cell;
  }

  /**
   * Register a new cell definition after load. Used for dynamic
   * registration (e.g. sensors connecting, agents defining new tools).
   *
   * Unlike defineCell, this also builds dependency edges from the
   * declared deps. (Formulas registered dynamically don't get
   * auto-detected deps — declare them explicitly.)
   */
  register(def: CellDef): Cell {
    const cell = this.defineCell(def);
    if (def.kind === 'listener') {
      for (const w of def.watch ?? []) {
        this.addDep(def.id, w);
      }
    }
    for (const dep of def.deps ?? []) {
      this.addDep(def.id, dep);
    }
    return cell;
  }

  // ===========================================================================
  // THE UNIVERSAL API: get, set, call
  // ===========================================================================

  /**
   * Get a cell's value. Evaluates if needed.
   *
   * Dispatch by cell kind:
   *   - value:   return the static value (no computation)
   *   - formula: refresh deps, then evaluate
   *   - api/program/router: de-dupe concurrent calls, evaluate
   *   - sensor/io/listener: return the current pushed value
   *
   * Per-context memoization: same cell + same context → cached.
   *
   * @param id - the cell id
   * @param ctx - the caller context (for routing and cache key)
   * @returns the cell's value, or an error CellValue
   */
  async get(id: CellId, ctx: CallerContext = emptyContext()): Promise<CellValue> {
    const cell = this.cells.get(id);
    if (!cell) {
      return { data: undefined, status: 'error', error: { message: `no such cell: ${id}` } };
    }
    this.recordRead(id);

    const fullCtx = extendContext(ctx, id);

    switch (cell.def.kind) {
      case 'value':
        // Return the LIVE cell value (seeded from def.value at load,
        // updated by set()). Reading cell.def.value here made set()
        // on a value cell invisible to get() — downstream formulas saw
        // the new value while a direct read returned the old one.
        return cell.value.status === 'idle' ? evaluateValue(cell, fullCtx) : cell.value;

      case 'formula': {
        return this.evaluateFresh(cell, fullCtx, undefined, this.readStack.length > 0);
      }

      case 'api':
      case 'program':
      case 'router':
      case 'ai': {
        const key = contextKey(fullCtx);
        const cached = cell.contextCache.get(key);
        if (cached && cached.status === 'ready') {
          // PATCH 12: program verdicts are only as fresh as the
          // state they read. Other effectful kinds keep their
          // existing invalidation contract.
          if (!carriesReads(cell) || this.readSetFresh(cell, key)) {
            this.passOnReads(cell, key);
            this.answered(cell, fullCtx, cached);
            return cached;
          }
          cell.contextCache.delete(key);
          cell.readVersionCache?.delete(key);
        }
        const flight = inflightKey(id, key);
        const running = this.inflight.get(flight);
        if (running) return running;
        const promise = this.evaluateEffectful(cell, fullCtx, undefined);
        this.inflight.set(flight, promise);
        try {
          const value = await promise;
          remember(cell, key, value);
          if (carriesReads(cell)) {
            const reads = this.readsOf.get(value);
            if (reads) {
              (cell.readVersionCache ??= new Map()).set(key, this.snapshotReads(reads));
            }
          }
          return value;
        } finally {
          this.inflight.delete(flight);
        }
      }

      case 'sensor':
      case 'io':
      case 'listener':
        return cell.value;

      default:
        return { data: undefined, status: 'error', error: { message: `unknown kind: ${cell.def.kind as string}` } };
    }
  }

  /**
   * Set a cell's value. Triggers downstream recomputation.
   *
   * Steps:
   *   1. Update the cell's value and invalidate its caller-aware cache
   *   2. Notify external subscribers
   *   3. Propagate to dependents (mark stale, fire listeners)
   *
   * Note: set only changes ONE cell. To update a transaction, you
   * make multiple set calls. They're not atomic, but they are
   * ordered — set is synchronous from the caller's perspective.
   */
  async set(id: CellId, value: unknown, ctx: CallerContext = emptyContext()): Promise<void> {
    const cell = this.cells.get(id);
    if (!cell) {
      throw new Error(`no such cell: ${id}`);
    }

    const fullCtx = extendContext(ctx, id);
    const prev = cell.value;
    const newValue: CellValue = {
      data: value,
      status: 'ready',
      computedAt: Date.now(),
    };
    cell.value = newValue;
    cell.contextCache.clear();
    cell.readVersionCache?.clear();
    if (runsOnRequest(cell)) {
      cell.answers = { to: new Map(), all: newValue };
      this.answersGiven++;
    }
    this.bump(id);

    await this.notify(id, newValue, prev);
    await this.propagate(id, fullCtx, prev);
  }

  /**
   * Call a cell as a capability. Same as get for pure cells, but
   * allows passing an `input` argument for effectful cells.
   *
   * USAGE:
   *   const v = await engine.call('model.router', userInput, { row: 'boat-1' });
   *   // The router receives userInput and routes based on the caller context.
   */
  async call(id: CellId, input?: unknown, ctx: CallerContext = emptyContext()): Promise<CellValue> {
    const cell = this.cells.get(id);
    if (!cell) {
      return { data: undefined, status: 'error', error: { message: `no such cell: ${id}` } };
    }

    const ring = cell.def.kind === 'router' ? this.routerRing(id, ctx) : undefined;
    if (ring) {
      return { data: undefined, status: 'error', error: { message: `circular route: ${ring.join(' -> ')}` } };
    }

    const fullCtx = extendContext(ctx, id);
    this.recordRead(id);

    if (cell.def.kind === 'value' || cell.def.kind === 'formula') {
      return this.get(id, ctx);
    }

    if (cell.def.kind === 'sensor' || cell.def.kind === 'io' || cell.def.kind === 'listener') {
      return cell.value;
    }

    // PLAY-TEST PATCH 10: include the call's input in the memo key.
    const key = callKey(fullCtx, input);
    const cached = cell.contextCache.get(key);
    if (cached && cached.status === 'ready') {
      // PATCH 12: a program's verdict is a function of its arguments
      // AND of the cells it read (z's hold'em fish-reset freeze:
      // same caller+input, mutated undeclared state, stale verdict
      // served forever). Serve cache only while the read-set versions
      // are unchanged.
      if (!carriesReads(cell) || this.readSetFresh(cell, key)) {
        this.passOnReads(cell, key);
        this.answered(cell, fullCtx, cached);
        return cached;
      }
      cell.contextCache.delete(key);
      cell.readVersionCache?.delete(key);
    }
    const flight = inflightKey(id, key);
    const running = this.inflight.get(flight);
    if (running) return running;
    const promise = this.evaluateEffectful(cell, fullCtx, input);
    this.inflight.set(flight, promise);
    try {
      const value = await promise;
      remember(cell, key, value);
      if (carriesReads(cell)) {
        const reads = this.readsOf.get(value);
        if (reads) {
          (cell.readVersionCache ??= new Map()).set(key, this.snapshotReads(reads));
        }
      }
      return value;
    } finally {
      this.inflight.delete(flight);
    }
  }

  /**
   * Push a value into a sensor or IO cell. Triggers downstream.
   *
   * Called by external adapters (MQTT, Modbus, GPIO, MCP tools) when
   * they have a new reading/event for the cell.
   *
   * Throws if the cell isn't a sensor or IO. Use set for value/formula.
   */
  async push(id: CellId, data: unknown, ctx: CallerContext = emptyContext()): Promise<void> {
    const cell = this.cells.get(id);
    if (!cell) throw new Error(`no such cell: ${id}`);

    if (cell.def.kind !== 'sensor' && cell.def.kind !== 'io') {
      throw new Error(`cannot push to ${cell.def.kind} cell: ${id}`);
    }

    const newValue: CellValue = cell.def.kind === 'sensor' ? makeSensorValue(data) : makeIoValue(data);
    const prev = cell.value;
    cell.value = newValue;
    this.bump(id);

    await this.notify(id, newValue, prev);
    await this.propagate(id, extendContext(ctx, id), prev);
  }

  // ===========================================================================
  // SUBSCRIPTIONS
  // ===========================================================================

  /**
   * Subscribe to a cell's value changes. The callback fires every
   * time the cell's value changes (and the optional filter returns
   * true, if provided).
   *
   * Returns a subscription id. Pass it to `unsubscribe` to stop.
   */
  subscribe(
    cellId: CellId,
    callback: (value: CellValue, prev: CellValue) => void | Promise<void>,
    filter?: (value: CellValue, prev: CellValue) => boolean,
  ): string {
    const id = `sub-${++this.subscriptionCounter}`;
    const subscription = { id, cellId, callback, filter };
    this.subscriptions.set(id, subscription);
    const watchers = this.watchers.get(cellId);
    if (watchers) watchers.add(subscription);
    else this.watchers.set(cellId, new Set([subscription]));
    return id;
  }

  /**
   * Stop a subscription. The callback will no longer fire.
   */
  unsubscribe(subscriptionId: string): void {
    const subscription = this.subscriptions.get(subscriptionId);
    if (!subscription) return;
    this.subscriptions.delete(subscriptionId);
    const watchers = this.watchers.get(subscription.cellId);
    watchers?.delete(subscription);
    if (watchers?.size === 0) this.watchers.delete(subscription.cellId);
  }

  // ===========================================================================
  // INTROSPECTION
  // ===========================================================================

  /**
   * Get a cell instance by id. Returns undefined if no such cell.
   * Use this to inspect a cell's dependencies, dependents, current value.
   */
  getCell(id: CellId): Cell | undefined {
    return this.cells.get(id);
  }

  /**
   * List all cells, optionally filtered by kind.
   */
  listCells(kind?: CellKind): Cell[] {
    const all = Array.from(this.cells.values());
    return kind ? all.filter(c => c.def.kind === kind) : all;
  }

  /**
   * Get recent evaluation traces (for debugging, time-travel).
   */
  getTraces(limit: number = 100): EvaluationTrace[] {
    return this.traces.slice(-limit);
  }

  /**
   * Export all cell definitions as an array of CellDef. Used by
   * `save` to serialize a runtime state back to YAML.
   */
  exportDefs(): CellDef[] {
    return Array.from(this.cells.values()).map(c => c.def);
  }

  // ===========================================================================
  // INTERNAL: evaluation, propagation, dependencies
  // ===========================================================================

  /**
   * Evaluate an effectful cell (api, program, router). Caches the
   * result by context, notifies subscribers, and traces if enabled.
   */
  private async evaluateEffectful(cell: Cell, ctx: CallerContext, input: unknown): Promise<CellValue> {
    const startedAt = Date.now();
    let result: CellValue;

    if (cell.def.kind === 'api') {
      result = await evaluateApi(cell, ctx, input);
    } else if (cell.def.kind === 'program') {
      // PLAY-TEST PATCH 11: programs receive a context-bound runtime.
      // Previously they got the raw engine, whose get/set/call default to
      // emptyContext() — so a nested runtime.call from inside a program
      // silently DROPPED the caller identity (tenant tier, tags, metadata).
      // Same bug family as the router-delegation fix: per-tenant
      // memoization collapsed to a single shared answer. Explicit contexts
      // still win.
      const boundRuntime: ProgramRuntime = {
        get: (id: CellId) => this.get(id, ctx),
        set: (id: CellId, value: unknown) => this.set(id, value, ctx),
        call: (id: CellId, i?: unknown, c?: CallerContext) => this.call(id, i, c ?? ctx),
      };
      // PLAY-TEST PATCH 12 (welded): record the read-set. Every cell the
      // program touches through the bound runtime is logged; on cache hit
      // the verdict is only served while all read cells' state versions
      // are unchanged. This is the deps-version term in the effectful
      // cache key — it catches reads the sheet author did NOT declare as
      // deps (the hold'em fish-reset freeze) without re-running programs
      // whose read-set is untouched (fan-out cost profile preserved).
      const frame: ReadFrame = { reads: new Set(), answers: new Map() };
      this.readStack.push(frame);
      try {
        result = await evaluateProgram(cell, ctx, input, boundRuntime);
      } finally {
        // Remove THIS frame, which is not the last one when programs
        // overlap. recordRead() already added every read to the parents.
        this.readStack.splice(this.readStack.indexOf(frame), 1);
      }
      this.readsOf.set(result, frame);
    } else if (cell.def.kind === 'router') {
      // A router's answer is whatever the cell it delegates to answered, so
      // it is only as fresh as that cell's reads. Record them the same way.
      const frame: ReadFrame = { reads: new Set(), answers: new Map() };
      this.readStack.push(frame);
      try {
        result = await evaluateRouter(cell, ctx, input, this, this.options.formulas);
      } finally {
        this.readStack.splice(this.readStack.indexOf(frame), 1);
      }
      // The delegate's value object may be shared with its own cache entry;
      // give the router its own, so each keeps its own read-set.
      result = { ...result };
      this.readsOf.set(result, frame);
    } else if (cell.def.kind === 'ai') {
      if (!this.options.ai) {
        result = { data: null, status: 'error', error: { message: 'AI cell evaluated but no AI engine configured. Pass an `ai` engine to the QuiltEngine constructor.' } };
      } else {
        // Recursively resolve upstream cell values for {{id}} substitution
        const resolved = new Set<string>();
        const resolver = (id: string): unknown => {
          if (resolved.has(id)) return null;
          resolved.add(id);
          const c = this.cells.get(id);
          if (!c) return null;
          if (c.value.status === 'ready') return c.value.data;
          if (c.value.status === 'computing') {
            // Upstream not yet evaluated — for value cells, evaluate sync
            if (c.def.kind === 'value') {
              c.value = evaluateValue(c, ctx);
              return c.value.data;
            }
            return null;
          }
          if (c.value.status === 'error') return null;
          return c.value.data;
        };
        const aiResult = await evaluateAI(cell.def as unknown as Parameters<typeof evaluateAI>[0], ctx, this.options.ai, resolver);
        result = {
          data: aiResult.value,
          status: aiResult.error ? 'error' : 'ready',
          error: aiResult.error ? { message: aiResult.error } : undefined,
          effects: [{ kind: 'model', provider: (cell.def as { provider?: string }).provider || 'unknown' }],
          computedAt: Date.now(),
        };
      }
    } else {
      result = { data: undefined, status: 'error', error: { message: `not effectful: ${cell.def.kind}` } };
    }

    if (this.options.tracing) {
      this.traces.push({
        cellId: cell.id,
        startedAt,
        completedAt: Date.now(),
        durationMs: Date.now() - startedAt,
        context: ctx,
        effects: result.effects,
        error: result.error,
      });
    }

    const prev = cell.value;
    this.answered(cell, ctx, result);
    cell.value = result;
    this.bump(cell.id);
    await this.notify(cell.id, result, prev);
    return result;
  }

  /**
   * The way back to this router, when it was reached from itself through
   * routers only. They hand on the same caller and input, so going round
   * again could only do the same. (A program in between may change either.)
   */
  private routerRing(id: CellId, ctx: CallerContext): CellId[] | undefined {
    const path = [id];
    for (const from of [ctx.caller, ...[...(ctx.trace ?? [])].reverse()]) {
      if (from === undefined || this.cells.get(from)?.def.kind !== 'router') return undefined;
      path.unshift(from);
      if (from === id) return path;
    }
    return undefined;
  }

  /**
   * Refresh a formula's dependencies, then evaluate it. Synchronous on
   * purpose: dependency values live on the cells, so nothing may run
   * between refreshing them for one caller and reading them.
   *
   * @param done - formulas that are fresh for this caller already
   * @param recording - whether programs that run now are reading this
   */
  private evaluateFresh(cell: Cell, ctx: CallerContext, done?: Set<CellId>, recording = false): CellValue {
    const loop = this.refreshDeps(cell, ctx, done, recording);
    if (loop) {
      const message = `circular reference: ${loop.join(' -> ')}`;
      return { data: undefined, status: 'error', error: { message } };
    }
    this.dropOldAnswers(cell);
    return evaluateFormula(cell, ctx, this.cells, this.options.formulas, this.ids);
  }

  /** Clear the cache of a formula when something changed that does not mark it stale. */
  private dropOldAnswers(cell: Cell): void {
    if (this.readsEverything(cell.id)) {
      cell.contextCache.clear();
    } else if (this.isOverAnswers(cell.id) && this.cachedAt.get(cell) !== this.answersGiven) {
      cell.contextCache.clear();
      this.cachedAt.set(cell, this.answersGiven);
    }
  }

  /**
   * Refresh formula/value dependencies before computing a formula. This
   * is the "pull" model: we walk down the dep graph and ensure all values
   * are computed. Each formula is visited once, and the walk keeps its own
   * stack, so a long chain of cells cannot overflow JavaScript's.
   *
   * A formula that looks at the caller is refreshed even when it is
   * ready, because the value it holds may be another caller's. So is one
   * over a program, whose answer is one caller's too, and one that looks at
   * `cells`, because any cell may have changed since.
   *
   * @returns the loop, if the dependencies form one
   */
  private refreshDeps(root: Cell, ctx: CallerContext, done = new Set<CellId>(), recording = false): CellId[] | undefined {
    const onPath = new Set<CellId>([root.id]);
    const path = [{ cell: root, deps: root.dependencies.values(), ready: true }];
    let key: string | undefined;

    while (path.length > 0) {
      const top = path[path.length - 1]!;
      const next = top.deps.next();
      if (next.done) {
        path.pop();
        onPath.delete(top.cell.id);
        if (path.length === 0) break;
        this.dropOldAnswers(top.cell);
        top.cell.value = evaluateFormula(top.cell, ctx, this.cells, this.options.formulas, this.ids);
        if (!top.ready) this.bump(top.cell.id);
        remember(top.cell, key ??= contextKey(ctx), top.cell.value);
        done.add(top.cell.id);
        continue;
      }
      const depId = next.value;
      const dep = this.cells.get(depId);
      if (!dep || done.has(depId)) continue;
      if (recording && runsOnRequest(dep)) {
        const asker = askerKey(ctx);
        for (const frame of this.readStack) frame.answers.set(inflightKey(depId, asker), { cell: dep, asker });
        done.add(depId);
      }
      const ready = dep.value.status === 'ready';
      if (dep.def.kind === 'value' && !ready) {
        dep.value = evaluateValue(dep, ctx);
      } else if (dep.def.kind === 'formula' && (!ready || this.isCallerAware(dep) || this.isOverAnswers(depId) || this.readsEverything(depId))) {
        if (onPath.has(depId)) {
          const ids = path.map((step) => step.cell.id);
          return [...ids.slice(ids.indexOf(depId)), depId];
        }
        onPath.add(depId);
        path.push({ cell: dep, deps: dep.dependencies.values(), ready });
      }
    }
    return undefined;
  }

  /**
   * Does this formula, or a formula it depends on, mention `caller`?
   * Found for the whole sheet at once, by following the formulas that do
   * mention it to the formulas that use them.
   */
  private isCallerAware(cell: Cell): boolean {
    this.callerAware ??= this.formulasOver((c) => /\bcaller\b/.test(c.def.expr ?? ''));
    return this.callerAware.has(cell.id);
  }

  /**
   * Does this formula, or a formula it depends on, look at `cells` itself?
   * It names no dependency, so no change marks it stale: it is worked out
   * each time instead.
   */
  private readsEverything(id: CellId): boolean {
    this.everything ??= this.formulasOver((c) => /\bcells\b/.test(c.def.expr ?? ''));
    return this.everything.has(id);
  }

  /**
   * Does this formula, or a formula it depends on, use a cell that runs on
   * request? Such a cell has an answer for each caller, and gives a new one
   * without marking anything stale.
   */
  private isOverAnswers(id: CellId): boolean {
    this.overAnswers ??= this.formulasOver((c) =>
      [...c.dependencies].some((depId) => runsOnRequest(this.cells.get(depId)!)));
    return this.overAnswers.has(id);
  }

  /** The formulas that match, and every formula that depends on one of them. */
  private formulasOver(matches: (cell: Cell) => boolean): Set<CellId> {
    const found = new Set<CellId>();
    for (const c of this.cells.values()) {
      if (c.def.kind === 'formula' && matches(c)) found.add(c.id);
    }
    // A Set yields what is added while we go through it.
    for (const id of found) {
      for (const depId of this.cells.get(id)!.dependents) {
        if (this.cells.get(depId)?.def.kind === 'formula') found.add(depId);
      }
    }
    return found;
  }

  /**
   * Propagate a change to all dependents, in three steps:
   *
   *   1. mark everything downstream stale and drop its cache
   *   2. work out the formulas that somebody listens to (all, when `eager`)
   *   3. tell subscribers and fire listeners, with the value before and after
   *
   * The first two run without a pause, so what is told is worked out from one
   * state of the sheet. The third runs code of others, which may change the
   * sheet again: see `untold`.
   *
   * `changedPrev` is the changed cell's previous value.
   */
  private async propagate(changedId: CellId, ctx: CallerContext, changedPrev?: CellValue): Promise<void> {
    const changed = this.cells.get(changedId);
    if (!changed) return;

    const wanted = new Map<Cell, CellValue>(); // with what they held before
    const tell: Array<{ cell: Cell; to: 'subscribers' | 'listeners'; news?: News }> = [];
    const arrive = (cell: Cell, prev = cell.value) => {
      const derived = cell !== changed && cell.def.kind === 'formula';
      const step = { cell, derived, now: cell.value, prev, heard: false, dependents: cell.dependents.values() };
      if (derived && (this.options.eager || this.watchers.has(cell.id))) {
        wanted.set(cell, prev);
        tell.push({ cell, to: 'subscribers' });
      }
      return step;
    };

    // Each cell is visited once, so a cycle ends. The walk keeps its own
    // stack, so a long chain of cells cannot overflow JavaScript's.
    const seen = new Set<CellId>([changedId]);
    const path = [arrive(changed, changedPrev)];
    while (path.length > 0) {
      const top = path[path.length - 1]!;
      const next = top.dependents.next();
      if (next.done) {
        path.pop();
        if (!top.heard) continue;
        if (top.derived) wanted.set(top.cell, top.prev);
        tell.push({ cell: top.cell, to: 'listeners', news: top.derived ? undefined : { prev: top.prev, now: top.now } });
        continue;
      }
      const depId = next.value;
      const dep = this.cells.get(depId);
      if (!dep) continue;
      if (dep.def.kind === 'listener') top.heard = true;
      if (seen.has(depId)) continue;
      // Formula/value/ai/program/router caches all invalidate when an
      // upstream changes. Previously program and router were omitted:
      // a program that declared deps on an upstream cell kept serving
      // its FIRST result forever (e.g. an LLM workflow that never saw
      // new input).
      if (dep.def.kind === 'formula' || dep.def.kind === 'value' || dep.def.kind === 'ai' ||
          dep.def.kind === 'program' || dep.def.kind === 'router') {
        dep.value = { ...dep.value, status: 'stale' };
        dep.contextCache.clear();
        dep.readVersionCache?.clear();
        // PATCH 12: a stale mark means the served value is about to
        // change — bump so read-set snapshots taken by program cells
        // treat this cell as changed.
        this.bump(depId);
      }
      seen.add(depId);
      path.push(arrive(dep));
    }

    // They are all for one caller, so what one of them refreshed is fresh for
    // the next. A loop has no answer to share.
    const done = new Set<CellId>();
    for (const cell of wanted.keys()) {
      if (done.has(cell.id)) continue;
      cell.value = this.evaluateFresh(cell, ctx, done);
      this.bump(cell.id);
      if (cell.value.status === 'ready') done.add(cell.id);
    }
    for (const { cell, to, news } of tell) {
      if (news) continue;
      const untold = this.untold[to];
      untold.set(cell.id, { prev: untold.get(cell.id)?.prev ?? wanted.get(cell)!, now: cell.value });
    }

    for (const { cell, to, news: direct } of tell) {
      const news = direct ?? this.untold[to].get(cell.id);
      if (!news) continue; // a change made on the way has told it, with a newer value
      if (!direct) this.untold[to].delete(cell.id);
      if (to === 'subscribers') {
        await this.notify(cell.id, news.now, news.prev);
        continue;
      }
      for (const depId of cell.dependents) {
        const dep = this.cells.get(depId);
        if (!dep || dep.def.kind !== 'listener') continue;
        await fireListener(dep, cell.id, news.now, news.prev, this, this.options.formulas, this.portFor(dep, ctx));
      }
    }
  }

  /**
   * How a listener writes to its action when that is an io cell. The write
   * carries the trail of listeners behind it, so one that would set itself
   * off again through io cells is stopped, and says so.
   */
  private portFor(listener: Cell, ctx: CallerContext): ((data: unknown) => Promise<void>) | undefined {
    const action = listener.def.action;
    if (!action || this.cells.get(action)?.def.kind !== 'io') return undefined;
    return async (data) => {
      if (ctx.trace?.includes(listener.id) || ctx.caller === listener.id) {
        console.warn(`[quilt] listener "${listener.id}" stopped: it was set off by its own write to "${action}"`);
        return;
      }
      await this.push(action, data, extendContext(ctx, listener.id));
    };
  }

  /**
   * Notify all subscribers of a cell change. Subscriptions can have
   * an optional filter that decides whether to fire.
   */
  private async notify(id: CellId, value: CellValue, prev: CellValue): Promise<void> {
    for (const sub of this.watchers.get(id) ?? []) {
      if (sub.filter && !sub.filter(value, prev)) continue;
      try {
        await sub.callback(value, prev);
      } catch (err) {
        if (debugEnabled()) {
          console.error(`[quilt] subscription error for ${id}:`, err);
        }
      }
    }
  }

  /**
   * Add a dependency edge: `from` depends on `to`. Updates both
   * the forward index (from.dependencies) and the reverse index
   * (to.dependents).
   */
  private addDep(from: CellId, to: CellRef): void {
    const fromCell = this.cells.get(from);
    const toCell = this.cells.get(to);
    if (!fromCell || !toCell) return;
    fromCell.dependencies.add(to);
    toCell.dependents.add(from);
    this.graphChanged();
  }

  private graphChanged(): void {
    this.callerAware = undefined;
    this.everything = undefined;
    this.overAnswers = undefined;
  }

  /**
   * Auto-detect dependencies. For a formula: the ids that the formula
   * evaluator itself resolves to cells, so the two cannot disagree.
   *
   * For AI cells, we scan the prompt, input, and image fields for
   * {{cell.id}} references.
   */
  private autoDetectDeps(cell: Cell): void {
    const fields: string[] = [];
    if (cell.def.expr) fields.push(cell.def.expr);
    if (cell.def.kind === 'ai') {
      const ai = cell.def as { prompt?: string; input?: string; image?: string };
      if (ai.prompt) fields.push(ai.prompt);
      if (ai.input) fields.push(ai.input);
      if (ai.image) fields.push(ai.image);
    }
    if (fields.length === 0) return;
    const text = fields.join(' ');
    if (cell.def.kind === 'formula') {
      for (const id of referencedIds(text, this.ids)) {
        if (id !== cell.id) this.addDep(cell.id, id);
      }
      return;
    }
    for (const id of this.cells.keys()) {
      if (id === cell.id || !text.includes(id)) continue;
      // Match either {{id}} (template) or \bid\b (raw token)
      const reTemplate = new RegExp(`\\{\\{\\s*${escapeRegex(id)}\\s*\\}\\}`);
      const reToken = new RegExp(`\\b${escapeRegex(id)}\\b`);
      if (reTemplate.test(text) || reToken.test(text)) {
        this.addDep(cell.id, id);
      }
    }
  }
}

/** What a caller was answered by a cell that runs on request. */
interface Answer { cell: Cell; asker: string }

/** The cells a program read, and the answers that the formulas among them used. */
interface ReadFrame { reads: Set<CellId>; answers: Map<string, Answer> }

/** What a formula was, and what it has become. */
interface News { prev: CellValue; now: CellValue }

/** Key for the in-flight map: the cell plus its cache key. */
function inflightKey(id: CellId, key: string): string {
  return JSON.stringify([id, key]);
}

/**
 * Escape a string for safe use inside a RegExp.
 * Used by `autoDetectDeps` when building patterns to match cell ids.
 */
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Cells whose cached answers are checked against what they read (PATCH 12). */
function carriesReads(cell: Cell): boolean {
  return cell.def.kind === 'program' || cell.def.kind === 'router';
}
