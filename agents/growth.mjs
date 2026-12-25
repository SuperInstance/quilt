#!/usr/bin/env node
/**
 * Does the engine slow down in step with the size of a sheet, or with its square?
 *
 *   node agents/growth.mjs [path to another build of quilt-core's dist]
 *
 * Times each job at one size and at double, and lets growth.sheet.yaml judge.
 * Exits 1 when something is too steep.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseSheet, QuiltEngine } from '@superinstance/quilt-core';

const other = process.argv[2];
const Engine = other ? (await import(pathToFileURL(resolve(other, 'index.js')).href)).QuiltEngine : QuiltEngine;
const SIZE = 2000;

const formulas = (n, expr) => ({ id: 'timed', cells: [
  { id: 'x0', kind: 'value', value: 1 },
  ...Array.from({ length: n }, (_, i) => ({ id: `x${i + 1}`, kind: 'formula', expr: expr(i) })),
] });
const chain = (n) => formulas(n, (i) => `x${i} + 1`);
const wide = (n) => formulas(n, (i) => `x0 + ${i}`);
const loaded = (sheet) => {
  const engine = new Engine('timed');
  engine.loadSheet(sheet);
  return engine;
};

/** Each job prepares, and returns the part to time. */
const JOBS = {
  'load.wide': (n) => { const sheet = wide(n); return () => loaded(sheet); },
  'load.chain': (n) => { const sheet = chain(n); return () => loaded(sheet); },
  'read.chain': (n) => { const engine = loaded(chain(n)); return () => engine.get(`x${n}`); },
  'update.chain': async (n) => {
    const engine = loaded(chain(n));
    await engine.get(`x${n}`);
    return async () => { await engine.set('x0', 2); await engine.get(`x${n}`); };
  },
  // The number of sets grows with the watchers, so in step means double. They
  // watch a cell that does not change: telling all of them each time is n * n.
  notify: (n) => {
    const engine = loaded({ id: 'timed', cells: [{ id: 'x0', kind: 'value', value: 1 }, { id: 'x1', kind: 'value', value: 1 }] });
    for (let i = 0; i < n * 4; i++) engine.subscribe('x1', () => {});
    return async () => { for (let i = 0; i < n; i++) await engine.set('x0', i); };
  },
  // Every formula of a chain has a listener, and an answer for each caller.
  'hear.chain': (n) => {
    const engine = loaded(formulas(n, (i) => i ? `x${i} + 1` : 'x0 + (caller.row ? 1 : 1)'));
    for (let i = 1; i <= n; i++) engine.subscribe(`x${i}`, () => {});
    return () => engine.set('x0', 2);
  },
  'hear.wide': (n) => {
    const sheet = wide(n);
    sheet.cells.push({ id: 'port', kind: 'io' }, { id: 'all', kind: 'listener', watch: sheet.cells.slice(1).map((c) => c.id), action: 'port', condition: 'false' });
    const engine = loaded(sheet);
    return () => engine.set('x0', 2);
  },
  // A program answers anew, and the end of a chain over it follows.
  'program.chain': async (n) => {
    const sheet = chain(n);
    sheet.cells[0] = { id: 'x0', kind: 'program', code: 'return input;' };
    const engine = loaded(sheet);
    await engine.call('x0', 1);
    await engine.get(`x${n}`);
    return async () => { await engine.call('x0', 2); await engine.get(`x${n}`); };
  },
};

/** The best of several runs: noise only ever adds. */
async function time(job, n, runs) {
  let best = Infinity;
  for (let i = 0; i < runs; i++) {
    const timed = await job(n);
    const start = performance.now();
    await timed();
    best = Math.min(best, performance.now() - start);
  }
  return Number(best.toFixed(2));
}

const judge = new QuiltEngine('growth');
judge.loadSheet(parseSheet(readFileSync(new URL('./growth.sheet.yaml', import.meta.url), 'utf8')));
for (const [cell, job] of Object.entries(JOBS)) {
  await time(job, SIZE, 2); // warm up
  await judge.push(cell, { single: await time(job, SIZE, 5), double: await time(job, SIZE * 2, 5) });
}
const answer = async (cell) => {
  const { data, error } = await judge.get(cell);
  if (error) throw new Error(`${cell}: ${error.message}`);
  return data;
};
console.table(await answer('report'));
const verdict = await answer('verdict');
console.log(verdict);
process.exitCode = verdict === 'steady' ? 0 : 1;
