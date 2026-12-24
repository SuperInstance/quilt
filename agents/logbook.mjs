#!/usr/bin/env node
/**
 * The logbook: one JSON object to a line, each with the hash of the line before.
 *
 *   node agents/logbook.mjs tail [n]
 *   node agents/logbook.mjs verify
 *   node agents/logbook.mjs add --who X --did X --evidence X [--evidence X] [--left X]
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { canonicalHash } from '@superinstance/quilt-core';

const FILE = fileURLToPath(new URL('./logbook.jsonl', import.meta.url));

/** Read a logbook, or throw with the first line that does not hold. */
export function readLogbook(text) {
  const entries = [];
  let before = null;
  for (const [i, line] of text.split('\n').entries()) {
    if (!line.trim()) continue;
    const where = `line ${i + 1}`;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      throw new Error(`${where} is not JSON`);
    }
    const { hash, ...rest } = entry;
    if (rest.before !== before) throw new Error(`${where} does not follow the line before it: one was changed, removed or added in between`);
    if (canonicalHash(rest) !== hash) throw new Error(`${where} was changed after it was signed`);
    entries.push(entry);
    before = hash;
  }
  return entries;
}

/** The next line for a logbook that ends with `last`. */
export function sign(last, { who, did, evidence, left }, at = new Date().toISOString()) {
  const entry = { at, who, did, evidence, ...(left ? { left } : {}), before: last?.hash ?? null };
  return { ...entry, hash: canonicalHash(entry) };
}

function main([command, ...args]) {
  const entries = readLogbook(readFileSync(FILE, 'utf8'));
  if (command === 'verify') {
    console.log(`${entries.length} entries, each following the one before`);
  } else if (command === 'tail') {
    for (const e of entries.slice(-(Number(args[0]) || 3))) {
      console.log(`${e.at.slice(0, 10)}  ${e.who}\n  ${e.did}`);
      for (const line of e.evidence) console.log(`  shown by: ${line}`);
      if (e.left) console.log(`  left: ${e.left}`);
      console.log();
    }
  } else if (command === 'add') {
    const text = { type: 'string' };
    const { values } = parseArgs({ args, options: { who: text, did: text, left: text, evidence: { ...text, multiple: true } } });
    if (!values.who || !values.did || !values.evidence) throw new Error('add needs --who, --did and at least one --evidence');
    const entry = sign(entries.at(-1), values);
    appendFileSync(FILE, `${JSON.stringify(entry)}\n`);
    console.log(`signed, entry ${entries.length + 1}`);
  } else {
    throw new Error('use tail, verify or add');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`logbook: ${err.message}`);
    process.exitCode = 1;
  }
}
