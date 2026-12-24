#!/usr/bin/env node
/**
 * Run two builds of quilt-core side by side on random sheets.
 *
 *   node agents/compare-engines.mjs <other build's dist> [--sheets 2000] [--seed 1] [--plain]
 *
 * Each sheet gets the same steps in both: get, call, set, push, subscribe,
 * unsubscribe, register, reload. After them, every answer, every notice to a
 * subscriber and the state of every cell must agree. The first sheet that does
 * not is printed, and the exit code is 1.
 *
 * --plain leaves out what the builds before and after 2026-12-24 disagree about
 * on purpose: formulas that look at `cells` or read a router or a program,
 * whoever listens to a formula, and `eager`.
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { sheets: { type: 'string', default: '2000' }, seed: { type: 'string', default: '1' }, plain: { type: 'boolean', default: false } },
});
if (!positionals[0]) {
  console.error('usage: node agents/compare-engines.mjs <other build\'s dist> [--sheets N] [--seed N] [--plain]');
  process.exit(2);
}
const { QuiltEngine: This } = await import('@superinstance/quilt-core');
const { QuiltEngine: Other } = await import(pathToFileURL(resolve(positionals[0], 'index.js')).href);

let state = Number(values.seed) >>> 0;
const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const below = (n) => Math.floor(random() * n);
const pick = (list) => list[below(list.length)];
const chance = (p) => random() < p;

/** Ids that have caused trouble, or look as if they would. */
const ODD = ['a', 'b', 'ab', 'a.b', 'a.b.c', 'row', 'x1', 'x10', 'x-1', '$p', 'é', 'a b', 'min', 'A_1', 'toString', 'n+1', 'constructor'];

function randomSheet() {
  const spare = [...ODD];
  const ids = Array.from({ length: 2 + below(14) }, (_, i) =>
    chance(0.35) && spare.length ? spare.splice(below(spare.length), 1)[0] : `c${i}`);
  const loops = chance(0.15);
  const onRequest = new Set(); // routers and programs
  const formulas = new Set();
  const cells = ids.map((id, i) => {
    const other = () => {
      const found = loops ? pick(ids) : ids[below(Math.max(i, 1))];
      return values.plain && onRequest.has(found) ? ids[0] : found;
    };
    const heard = () => {
      const found = other();
      return values.plain && formulas.has(found) ? ids[0] : found;
    };
    // A loop may reach any cell further down, so a plain sheet has loops or these.
    const kind = random() * (values.plain && loops ? 0.8 : 1);
    if (i === 0 || kind < 0.25) return { id, kind: 'value', value: pick([1, 2, -3, 0, 's', true, null, [1, 2]]) };
    if (kind < 0.32) return { id, kind: 'sensor', default: 5 };
    if (kind < 0.8) {
      formulas.add(id);
      return { id, kind: 'formula', expr: pick([
        () => `${other()} + ${other()}`,
        () => `max(${other()}, ${other()})`,
        () => `caller.row ? ${other()} : ${other()}`,
        ...(values.plain ? [] : [
          () => `cells["${other()}"]`,
          () => `Object.keys(cells).length + ${other()}`,
        ]),
        () => `${other()} > 1 ? "${other()}" : ${other()}`,
        () => `nothing + ${other()}`,
        () => `\`v\${${other()}}\``,
        () => `${other()}.${other()}`,
      ])() };
    }
    if (kind < 0.88) {
      return { id, kind: 'listener', watch: [heard(), heard()], action: pick(ids),
        condition: pick([undefined, 'caller.metadata.current > 1', 'caller.metadata.prev != caller.metadata.current']) };
    }
    onRequest.add(id);
    if (kind < 0.94) {
      // It reads a cell above it, and only sometimes says so.
      const from = ids[below(i)];
      return { id, kind: 'program', deps: chance(0.5) ? [from] : undefined,
        code: `return [caller.row, (await runtime.get(${JSON.stringify(from)})).data];` };
    }
    // Only to cells above it: a ring of routers has no answer to compare.
    return { id, kind: 'router', rules: [
      { when: 'caller.row == "r1"', route: { cell: ids[below(i)] } }, { when: 'true', route: { value: 'otherwise' } },
    ] };
  });
  return { id: 'random', cells };
}

function randomSteps(cells) {
  const ids = cells.map((c) => c.id);
  const heard = values.plain ? cells.filter((c) => c.kind !== 'formula').map((c) => c.id) : ids;
  return Array.from({ length: 14 }, (_, i) => {
    const id = pick(ids);
    return pick([
      ...Array(5).fill({ do: 'get', id, row: pick([undefined, 'r1', 'r2']) }),
      ...Array(3).fill({ do: 'set', id, value: pick([1, 5, -2, 't', null, 3.5]) }),
      { do: 'call', id, row: pick(['r1', 'r2']) },
      { do: 'push', id, value: below(9) },
      { do: 'subscribe', id: pick(heard) },
      { do: 'unsubscribe' },
      { do: 'register', id: `new${i}`, on: id },
      ...(chance(0.3) ? [{ do: 'reload' }] : []),
    ]);
  });
}

/** Text to compare by: no clock times, and nothing lost that JSON would lose. */
const show = (value) => JSON.stringify(value, (key, v) => {
  if (key === 'computedAt' || key === 'ms') return undefined;
  if (v === undefined) return '(undefined)';
  if (typeof v === 'number' && !Number.isFinite(v)) return `(${v})`;
  return typeof v === 'function' ? '(function)' : v;
})?.replace(/evt-\d+-\d+/g, 'evt');

async function run(Engine, sheet, steps, options) {
  const engine = new Engine('compared', options);
  const log = [];
  const subscriptions = [];
  const act = {
    get: (s) => engine.get(s.id, { row: s.row, trace: [], timestamp: 0 }),
    call: (s) => engine.call(s.id, undefined, { row: s.row, trace: [], timestamp: 0 }),
    set: (s) => engine.set(s.id, s.value),
    push: (s) => engine.push(s.id, s.value),
    subscribe: (s) => { subscriptions.push(engine.subscribe(s.id, (now, before) => { log.push(`told ${s.id} ${show([now, before])}`); })); },
    unsubscribe: () => { if (subscriptions.length) engine.unsubscribe(subscriptions.shift()); },
    register: (s) => { engine.register({ id: s.id, kind: 'formula', expr: `${s.on} + 1`, deps: [s.on] }); },
    reload: () => engine.loadSheet(structuredClone(sheet)),
  };
  try {
    engine.loadSheet(structuredClone(sheet));
  } catch (err) {
    return [`load failed: ${err.message}`];
  }
  for (const step of steps) {
    try {
      log.push(`${show(step)} -> ${show(await act[step.do](step))}`);
    } catch (err) {
      log.push(`${show(step)} threw ${err.message}`);
    }
  }
  for (const cell of engine.listCells()) {
    log.push(`${cell.id} ${show([cell.value, [...cell.dependencies], [...cell.dependents]])}`);
  }
  return log;
}

console.warn = () => {}; // the odd sheets earn many warnings
const count = Number(values.sheets);
for (let i = 1; i <= count; i++) {
  const seed = state;
  const sheet = randomSheet();
  const steps = randomSteps(sheet.cells);
  const options = { eager: chance(0.4) && !values.plain, formulas: chance(0.2) ? 'javascript' : 'evaluator' };
  const [mine, theirs] = [await run(This, sheet, steps, options), await run(Other, sheet, steps, options)];
  const at = mine.findIndex((line, n) => line !== theirs[n]);
  if (at >= 0 || mine.length !== theirs.length) {
    console.log(`sheet ${i} disagrees (--seed ${seed} --sheets 1 shows it alone)\n${show(options)}\n${JSON.stringify(sheet, null, 1)}`);
    console.log(`\nup to there:\n${mine.slice(Math.max(0, at - 3), at).join('\n')}\n\nthis build:  ${mine[at]}\nother build: ${theirs[at]}`);
    process.exit(1);
  }
}
console.log(`${count} random sheets, ${count * 14} steps: the two builds agree`);
