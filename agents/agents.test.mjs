/** The desk is in order: node --test agents/ */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseSheet, QuiltEngine } from '@superinstance/quilt-core';
import { readLogbook, sign } from './logbook.mjs';

const text = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

function open(name) {
  const sheet = parseSheet(text(name));
  const engine = new QuiltEngine(sheet.id);
  engine.loadSheet(sheet);
  const data = async (id) => {
    const { data: value, error } = await engine.get(id);
    assert.equal(error, undefined, `${id}: ${error?.message}`);
    return value;
  };
  return { sheet, engine, data };
}

for (const name of readdirSync(new URL('.', import.meta.url)).filter((n) => n.endsWith('.sheet.yaml') && n !== 'growth.sheet.yaml')) {
  test(`${name}: every cell works`, async () => {
    const { sheet, data } = open(name);
    for (const cell of sheet.cells) assert.notEqual(await data(cell.id), undefined, cell.id);
  });
}

test('the board: every task is listed, complete and sensible', async () => {
  const { sheet, data } = open('board.sheet.yaml');
  const written = sheet.cells.filter((c) => c.id.startsWith('task.'));
  const listed = await data('tasks');
  assert.deepEqual(listed.map((t) => t.id).sort(), written.map((c) => c.id.slice('task.'.length)).sort());
  const ids = new Set(listed.map((t) => t.id));
  for (const t of listed) {
    for (const field of ['what', 'why', 'proof', 'checked']) assert.ok(t[field], `${t.id} has no ${field}`);
    assert.ok(['agent', 'owner'].includes(t.who), `${t.id}: who is ${t.who}`);
    assert.ok(['open', 'done'].includes(t.state), `${t.id}: state is ${t.state}`);
    for (const need of t.needs) assert.ok(ids.has(need), `${t.id} needs ${need}, which is not a task`);
  }
  const [agents, owner, blocked, finished] = await Promise.all(['open.agents', 'open.owner', 'blocked', 'finished'].map(data));
  assert.equal(agents.length + owner.length + blocked.length + finished.length, listed.length, 'each task is in exactly one place');
});

test('the board: finishing a task frees what waited for it', async () => {
  const { engine, data } = open('board.sheet.yaml');
  const tasks = await data('tasks');
  const waiting = tasks.find((t) => t.state === 'open' && t.needs.some((n) => tasks.find((o) => o.id === n).state === 'open'));
  if (!waiting) return;
  assert.ok((await data('blocked')).some((line) => line.startsWith(`${waiting.id} `)));
  for (const need of waiting.needs) await engine.set(`task.${need}`, { ...tasks.find((t) => t.id === need), state: 'done' });
  assert.ok(!(await data('blocked')).some((line) => line.startsWith(`${waiting.id} `)));
});

test('growth: the formulas tell steady from steep', async () => {
  const { sheet, engine, data } = open('growth.sheet.yaml');
  const sensors = sheet.cells.filter((c) => c.kind === 'sensor').map((c) => c.id);
  for (const id of sensors) await engine.push(id, { single: 10, double: 21 });
  assert.equal(await data('verdict'), 'steady');
  await engine.push('load.chain', { single: 10, double: 40 });
  assert.equal(await data('verdict'), 'too steep: load, chain');
});

test('the logbook: nothing was changed, taken out or put in between', () => {
  assert.ok(readLogbook(text('logbook.jsonl')).length > 0);
});

test('the logbook notices', () => {
  const one = sign(undefined, { who: 'a', did: 'x', evidence: ['e'] });
  const two = sign(one, { who: 'b', did: 'y', evidence: ['f'], left: 'z' });
  const three = sign(two, { who: 'c', did: 'é "quoted"', evidence: ['g'] });
  const book = (...entries) => entries.map((e) => JSON.stringify(e)).join('\n');
  assert.equal(readLogbook(book(one, two, three)).length, 3);
  assert.throws(() => readLogbook(book(one, { ...two, did: 'something else' }, three)), /line 2 was changed/);
  assert.throws(() => readLogbook(book(one, three)), /line 2 does not follow/);
  assert.throws(() => readLogbook(book(two)), /line 1 does not follow/);
  assert.throws(() => readLogbook('{'), /line 1 is not JSON/);
});
