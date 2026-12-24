#!/usr/bin/env node
/**
 * Differential fuzz: the TypeScript canonical JSON against quilt-rust's
 * Python port, on random documents instead of the fixed vectors.
 *
 *   npm run build
 *   node scripts/fuzz-canonical.mjs <path to a quilt-rust checkout> [seed] [count]
 *
 * Needs python3. A failure prints the seed and the document.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { canonicalHash, canonicalJson, parseLossless } from '../packages/core/dist/index.js';

const [quiltRust, seed = '1', count = '20000'] = process.argv.slice(2);
if (!quiltRust) {
  console.error('usage: node scripts/fuzz-canonical.mjs <path to quilt-rust> [seed] [count]');
  process.exit(2);
}

const generator = fileURLToPath(new URL('./fuzz-canonical.py', import.meta.url));
const lines = execFileSync('python3', [generator, quiltRust, seed, count], {
  encoding: 'utf8', maxBuffer: 2 ** 30,
}).trimEnd().split('\n');
if (lines.length !== Number(count)) throw new Error(`expected ${count} documents, got ${lines.length}`);

for (const line of lines) {
  const [text, expected] = line.split('\t');
  const value = parseLossless(text);
  if (canonicalHash(value) !== expected) {
    console.error(`MISMATCH (seed ${seed})\n  document:   ${text}\n  TypeScript: ${canonicalJson(value)}`);
    process.exit(1);
  }
}
console.log(`${lines.length} random documents, seed ${seed}: TypeScript and Python hashes agree`);
