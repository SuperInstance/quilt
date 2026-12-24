/**
 * @file canonical.ts
 * @module @quilt/core
 *
 * =====================================================================
 *  CANONICAL JSON — the bytes every Quilt tier hashes
 * =====================================================================
 *
 * The same data must give the same bytes in every language, or a hash
 * proves nothing. This is the TypeScript port of `canonical_json()` in
 * quilt-rust (`packages/core/src/ledger.rs`, docs/cell-ledger.md §4):
 *
 *   - compact, no whitespace;
 *   - object keys sorted by UTF-8 byte order (which is code point order,
 *     and is NOT the UTF-16 order of a plain `.sort()`);
 *   - integers as integers, floats as the shortest decimal that reads
 *     back the same, always marked as floats: `40` and `40.0` differ;
 *   - standard JSON string escapes, non-ASCII left alone;
 *   - SHA-256 of the UTF-8 bytes, lowercase hex.
 *
 * =====================================================================
 *  THE JAVASCRIPT HAZARD
 * =====================================================================
 *
 * JavaScript has one number type, so `JSON.parse('40.0')` is `40` and the
 * float marker is gone. The rules here:
 *
 *   - a whole `number` is an integer; write `float(40)` to mean `40.0`;
 *   - a `number` with a fraction, and `-0`, can only be floats;
 *   - integers past 2^53 must be `bigint`;
 *   - JSON text goes through `parseLossless`, never `JSON.parse`.
 *
 * Anything that cannot be carried faithfully throws a
 * `CanonicalJsonError`. A refusal is better than a different hash.
 *
 * No dependencies, no Node APIs.
 */

/** Thrown when a value has no canonical form that all tiers agree on. */
export class CanonicalJsonError extends Error {
  constructor(message: string, path = '') {
    super(path ? `${message} (at ${path})` : message);
    this.name = 'CanonicalJsonError';
  }
}

/** A number that is a float even when it is whole: `float(40)` is `40.0`. */
export class JsonFloat {
  constructor(readonly value: number) {
    if (!Number.isFinite(value)) {
      throw new CanonicalJsonError(`${value} has no JSON form; use null if that is what you mean`);
    }
  }
}

/** Mark a number as a float. */
export function float(value: number): JsonFloat {
  return new JsonFloat(value);
}

/** What `canonicalJson` accepts and `parseLossless` returns. */
export type CanonicalValue =
  | null | boolean | string | number | bigint | JsonFloat
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

// The integers every tier holds exactly: i64 below zero, u64 above.
// Past these the Rust tier turns the number into a float and the Python
// tier does not, so there is no shared answer to give.
const MIN_INT = -(2n ** 63n);
const MAX_INT = 2n ** 64n - 1n;

// =====================================================================
//  WRITING
// =====================================================================

/** The canonical JSON text of a value. */
export function canonicalJson(value: CanonicalValue): string {
  return write(value, '$', new Set());
}

function write(v: unknown, path: string, ancestors: Set<object>): string {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'boolean': return v ? 'true' : 'false';
    case 'string': return writeString(v, path);
    case 'number': return writeNumber(v, path);
    case 'bigint': return writeInt(v, path);
    case 'object': break;
    default: throw new CanonicalJsonError(`${typeof v} has no JSON form`, path);
  }
  if (v instanceof JsonFloat) return writeFloat(v.value);

  if (ancestors.has(v)) throw new CanonicalJsonError('value contains itself', path);
  ancestors.add(v);
  let out: string;
  if (Array.isArray(v)) {
    // Array.from visits holes too, so a sparse array is refused.
    out = `[${Array.from(v, (item, i) => write(item, `${path}[${i}]`, ancestors)).join(',')}]`;
  } else {
    const proto: unknown = Object.getPrototypeOf(v);
    // A plain object, including one from another realm (whose own
    // Object.prototype has a null prototype).
    if (proto !== null && Object.getPrototypeOf(proto) !== null) {
      throw new CanonicalJsonError(`${v.constructor?.name ?? 'class instance'} is not plain data`, path);
    }
    if (Object.getOwnPropertySymbols(v).length > 0) {
      throw new CanonicalJsonError('symbol keys have no JSON form', path);
    }
    const obj = v as Record<string, unknown>;
    const members = Object.keys(obj).sort(byCodePoint).map((key) => {
      const at = `${path}.${key}`;
      return `${writeString(key, at)}:${write(obj[key], at, ancestors)}`;
    });
    out = `{${members.join(',')}}`;
  }
  ancestors.delete(v);
  return out;
}

function writeString(s: string, path: string): string {
  if (/\p{Surrogate}/u.test(s)) {
    throw new CanonicalJsonError('string has a lone surrogate, which UTF-8 cannot carry', path);
  }
  return JSON.stringify(s);
}

function writeNumber(n: number, path: string): string {
  if (!Number.isFinite(n)) {
    throw new CanonicalJsonError(`${n} has no JSON form; use null if that is what you mean`, path);
  }
  if (!Number.isInteger(n) || Object.is(n, -0)) return writeFloat(n);
  if (!Number.isSafeInteger(n)) {
    throw new CanonicalJsonError(
      `${n} is past 2^53, so it may already be rounded; pass a bigint, or float(n) for a float`, path);
  }
  return String(n);
}

function writeInt(n: bigint, path: string): string {
  if (n < MIN_INT || n > MAX_INT) {
    throw new CanonicalJsonError(`integer ${n} is outside the 64-bit range the tiers share`, path);
  }
  return String(n);
}

/**
 * Same digits as JavaScript, different spelling: plain decimals when
 * `1e-5 <= |x| < 1e16` (JavaScript: `1e-6` to `1e21`), a `.0` on whole
 * floats, and always a sign on the exponent.
 */
function writeFloat(x: number): string {
  if (x === 0) return Object.is(x, -0) ? '-0.0' : '0.0';
  // With no argument toExponential gives the shortest round-trip digits.
  const [mantissa, exponent] = Math.abs(x).toExponential().split('e') as [string, string];
  const sign = x < 0 ? '-' : '';
  const exp = Number(exponent);
  if (exp < -5 || exp >= 16) return `${sign}${mantissa}e${exponent}`;
  const digits = mantissa.replace('.', '');
  if (exp < 0) return `${sign}0.${'0'.repeat(-exp - 1)}${digits}`;
  const whole = digits.slice(0, exp + 1).padEnd(exp + 1, '0');
  return `${sign}${whole}.${digits.slice(exp + 1) || '0'}`;
}

/** Order two strings by code point, which is their UTF-8 byte order. */
function byCodePoint(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    let x = a.charCodeAt(i);
    let y = b.charCodeAt(i);
    if (x === y) continue;
    // Surrogates stand for code points above every other UTF-16 unit.
    if (x >= 0xd800 && x <= 0xdfff) x += 0x10000;
    if (y >= 0xd800 && y <= 0xdfff) y += 0x10000;
    return x - y;
  }
  return a.length - b.length;
}

// =====================================================================
//  READING
// =====================================================================

/**
 * Parse JSON text without losing what the hash depends on: `40.0` becomes
 * `float(40)`, and integers past 2^53 become `bigint`.
 *
 * Uses the source text that `JSON.parse` gives its reviver (Node 21+ and
 * current browsers); throws where that is missing.
 */
export function parseLossless(text: string): CanonicalValue {
  const reviver = (_key: string, value: unknown, context?: { source?: string }): unknown => {
    if (typeof value !== 'number') return value;
    const source = context?.source;
    if (source === undefined) {
      throw new CanonicalJsonError('this JavaScript engine does not give JSON.parse source text');
    }
    // "-0" is a float to the Rust tier: no integer type has a minus zero.
    if (!/^-?\d+$/.test(source) || source === '-0') return new JsonFloat(value);
    return Number.isSafeInteger(value) ? value : BigInt(source);
  };
  return JSON.parse(text, reviver as (key: string, value: unknown) => unknown) as CanonicalValue;
}

// =====================================================================
//  HASHING
// =====================================================================

/** SHA-256 of a value's canonical JSON, as lowercase hex. */
export function canonicalHash(value: CanonicalValue): string {
  return sha256Hex(canonicalJson(value));
}

// First 32 bits of the fractional parts of the cube roots of the first 64 primes.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * SHA-256 (FIPS 180-4) as lowercase hex. A string is hashed as UTF-8.
 *
 * Written out here, as the Rust tier does, because it has to be
 * synchronous and run in a browser: `node:crypto` is neither there, and
 * `crypto.subtle` is async.
 */
export function sha256Hex(data: string | Uint8Array): string {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const padded = new Uint8Array((((bytes.length + 8) >> 6) + 1) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setBigUint64(padded.length - 8, BigInt(bytes.length) * 8n);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const p = w[i - 15]!;
      const q = w[i - 2]!;
      const s0 = rotr(p, 7) ^ rotr(p, 18) ^ (p >>> 3);
      const s1 = rotr(q, 17) ^ rotr(q, 19) ^ (q >>> 10);
      w[i] = w[i - 16]! + s0 + w[i - 7]! + s1;
    }
    let [a, b, c, d, e, f, g, hh] = h as unknown as
      [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const t1 = (hh + s1 + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) | 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, hh].forEach((x, i) => { h[i]! += x; });
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, '0')).join('');
}
