/**
 * The canonical JSON form, against the vectors every Quilt tier shares.
 *
 * test/vectors/ holds unchanged copies from SuperInstance/quilt-rust at
 * commit 030ab21cf7a9b6ca91462643090c65be2945c542 (compat/). To update,
 * copy the files again and change the commit and digests here.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  canonicalHash, canonicalJson, CanonicalJsonError, float, parseLossless, sha256Hex,
  verifyLedger, type CanonicalValue, type JsonFloat,
} from '../src/index.js';

const read = (name: string): string =>
  readFileSync(new URL(`./vectors/${name}`, import.meta.url), 'utf8');
const nodeSha = (s: string | Uint8Array): string => createHash('sha256').update(s).digest('hex');
const canon = (text: string): string => canonicalJson(parseLossless(text));

const VECTORS = read('canonical-vectors.json');
const GOLDEN = read('golden.json');

interface Vector { name: string; value: CanonicalValue; canonical: string; sha256: string }
interface TextVector { name: string; text: string; canonical: string | null; sha256: string | null }
interface VectorFile { spec: string; case_count: number; cases: Vector[]; text_cases: TextVector[] }
// parseLossless, so that the `value` fields keep their float markers.
const vectors = parseLossless(VECTORS) as unknown as VectorFile;

describe('shared canonical vectors', () => {
  it('are the unchanged upstream files', () => {
    expect(nodeSha(VECTORS)).toBe('f7238ce08237099fd80d8bce89e41ee6404cca9ea6f0e155c99b52a220029b27');
    expect(nodeSha(GOLDEN)).toBe('2083212b48927a4fba6cc9f7db8ac10eba391696a451646be36cc00cebeb2877');
    expect(vectors.spec).toBe('quilt-canonical-vectors/1');
    expect(vectors.cases).toHaveLength(vectors.case_count);
  });

  it.each(vectors.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(canonicalJson(c.value)).toBe(c.canonical);
    expect(canonicalHash(c.value)).toBe(c.sha256);
  });

  // JSON text, for what a parsed value can no longer show. A null means every port refuses it.
  it.each(vectors.text_cases.map((c) => [c.name, c] as const))('text: %s', (_name, c) => {
    if (c.canonical === null) {
      expect(() => canon(c.text)).toThrow();
    } else {
      expect(canon(c.text)).toBe(c.canonical);
      expect(canonicalHash(parseLossless(c.text))).toBe(c.sha256);
    }
  });
});

describe('numbers', () => {
  it('writes a whole number as an integer and float() as a float', () => {
    expect(canonicalJson([40, float(40), 40n])).toBe('[40,40.0,40]');
  });

  it('keeps the marker that JSON.parse drops', () => {
    expect(canon('[40,40.0,4e1]')).toBe('[40,40.0,40.0]');
  });

  it('treats minus zero as a float, however it arrives', () => {
    expect(canonicalJson(-0)).toBe('-0.0');
    expect(canon('[-0,-0.0,0]')).toBe('[-0.0,-0.0,0]');
  });

  it('spells floats the reference way on both sides of each boundary', () => {
    expect(canon('[1e-5,9.99e-6,123456.75,9999999999999998.0,1e16,1.5e21,-2.5e-7]'))
      .toBe('[0.00001,9.99e-6,123456.75,9999999999999998.0,1e+16,1.5e+21,-2.5e-7]');
  });

  it('refuses a number that may already have been rounded', () => {
    expect(() => canonicalJson({ a: [2 ** 53] })).toThrow(/past 2\^53.*\$\.a\[0\]/);
    expect(canonicalJson([2n ** 53n, float(2 ** 53)])).toBe('[9007199254740992,9007199254740992.0]');
  });

  it('refuses integers the tiers do not agree on', () => {
    expect(canon('[18446744073709551615,-9223372036854775808]'))
      .toBe('[18446744073709551615,-9223372036854775808]');
    expect(() => canon('18446744073709551616')).toThrow(CanonicalJsonError);
    expect(() => canon('-9223372036854775809')).toThrow(CanonicalJsonError);
  });

  it('refuses NaN and the infinities', () => {
    for (const n of [NaN, Infinity, -Infinity]) {
      expect(() => canonicalJson(n)).toThrow(CanonicalJsonError);
      expect(() => float(n)).toThrow(CanonicalJsonError);
    }
    expect(() => parseLossless('1e400')).toThrow(CanonicalJsonError);
  });
});

describe('strings and keys', () => {
  it('sorts keys by code point, where a plain sort() would not', () => {
    const value = { '\u{10000}': 1, '\uffff': 2, '\ue000': 3, z: 4, zz: 5 };
    expect(Object.keys(value).sort()[2]).toBe('\u{10000}');
    expect(canonicalJson(value)).toBe('{"z":4,"zz":5,"\ue000":3,"\uffff":2,"\u{10000}":1}');
  });

  it('escapes control characters and nothing else', () => {
    expect(canonicalJson('\b\f\n\r\t\u0001\u001f"\\/\u007f\u2028é'))
      .toBe('"\\b\\f\\n\\r\\t\\u0001\\u001f\\"\\\\/\u007f\u2028é"');
  });

  it('refuses lone surrogates in values and in keys', () => {
    expect(() => canonicalJson('\ud800')).toThrow(/lone surrogate/);
    expect(() => canonicalJson({ '\udc00': 1 })).toThrow(/lone surrogate/);
    expect(canonicalJson('\u{1f9f5}')).toBe('"\u{1f9f5}"');
  });

  it('keeps a __proto__ key as data', () => {
    expect(canon('{"b":1,"__proto__":{"x":2.0}}')).toBe('{"__proto__":{"x":2.0},"b":1}');
  });
});

// RFC 8785 writes numbers and strings as JSON.stringify does, and sorts
// keys as sort() does, so those stand in for it here.
describe('this is not RFC 8785 (JCS)', () => {
  it.each([
    ['40.0', '40.0', '40'],
    ['-0.0', '-0.0', '0'],
    ['1e16', '1e+16', '10000000000000000'],
    ['0.000001', '1e-6', '0.000001'],
    ['9007199254740993', '9007199254740993', '9007199254740992'],
  ])('writes %s as %s, not %s', (text, ours, jcs) => {
    expect(canon(text)).toBe(ours);
    expect(JSON.stringify(JSON.parse(text))).toBe(jcs);
  });

  it('sorts keys by UTF-8 bytes, not UTF-16 units', () => {
    const keys = ['\u{1f9f5}', '\uff21'];
    expect(keys.toSorted()).toEqual(['\u{1f9f5}', '\uff21']);
    expect(canonicalJson({ '\u{1f9f5}': 1, '\uff21': 2 })).toBe('{"\uff21":2,"\u{1f9f5}":1}');
  });
});

describe('things that are not JSON', () => {
  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['an undefined member', { a: undefined }],
    ['a function', () => 1],
    ['a symbol key', { [Symbol('s')]: 1 }],
    ['a sparse array', new Array(2)],
    ['a Date', new Date(0)],
    ['a Map', new Map()],
    ['a boxed number', Object(1)],
  ])('refuses %s', (_name, value) => {
    expect(() => canonicalJson(value as CanonicalValue)).toThrow(CanonicalJsonError);
  });

  it('refuses a value that contains itself, but not one used twice', () => {
    const loop: Record<string, CanonicalValue> = {};
    loop.self = loop;
    expect(() => canonicalJson(loop)).toThrow(/contains itself/);
    const shared = [1];
    expect(canonicalJson([shared, shared])).toBe('[[1],[1]]');
  });
});

describe('sha256Hex', () => {
  it('agrees with node:crypto across the padding boundaries', () => {
    for (let n = 0; n <= 200; n++) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 255);
      expect(sha256Hex(bytes)).toBe(nodeSha(bytes));
    }
    expect(sha256Hex('café 中文 🧵')).toBe(nodeSha('café 中文 🧵'));
  });
});

// ---------------------------------------------------------------------
//  The ledger chain
// ---------------------------------------------------------------------

interface GoldenChain {
  transcript: {
    cell: string; genesis: JsonFloat; genesis_ts: JsonFloat;
    records: { input: JsonFloat; output: JsonFloat; ts: JsonFloat }[];
  };
  entries: { seq: number; prev_hash: string; hash: string }[];
  chain_hash: string;
}

/**
 * The ledger the golden transcript describes, as the Rust tier would
 * serialize it, carrying golden.json's own hashes. Every value in this
 * transcript is a scalar scored against the persistence prior.
 */
function goldenLedgerText(): string {
  const golden = parseLossless(GOLDEN) as unknown as { op_e_chain: GoldenChain };
  const { transcript, entries } = golden.op_e_chain;
  let before = transcript.genesis;
  return canonicalJson({
    cell_id: transcript.cell,
    genesis: transcript.genesis,
    genesis_ts: transcript.genesis_ts.value, // u64 milliseconds in the ledger
    entries: transcript.records.map((r, i) => {
      const ts = r.ts.value;
      const magnitude = float(Math.abs(r.output.value - before.value));
      const entry = {
        ...entries[i]!,
        ts,
        input: { side: 'input', value: r.input, ts },
        output: { side: 'output', value: r.output, ts },
        provenance: { origin: 'system' },
        delta: { before, after: r.output, changed: before.value !== r.output.value, magnitude },
        expected: before,
        imbalance: magnitude,
      };
      before = r.output;
      return entry;
    }),
  });
}

describe('verifyLedger', () => {
  const text = goldenLedgerText();
  const head = '4a7ad64830d5c2a843bf7b6f4d7253d43f2603753611fe58f0bb7c4d87ea62b8';

  it('verifies the golden chain', () => {
    expect(verifyLedger(text)).toEqual({ intact: true, verified: 3, firstBreak: null, head });
  });

  const nullPriors = (parseLossless(GOLDEN) as unknown as {
    op_e_null_prior: { transcripts: { name: string; ledger: { entries: CanonicalValue[] } & CanonicalValue }[] };
  }).op_e_null_prior.transcripts;
  it.each(nullPriors.map((t) => [t.name, t.ledger] as const))('null is a state: %s', (_name, ledger) => {
    expect(verifyLedger(canonicalJson(ledger)))
      .toMatchObject({ intact: true, verified: ledger.entries.length, firstBreak: null });
  });

  it('finds an edited entry, cell id or genesis', () => {
    const edit = (from: string, to: string): string => {
      expect(text).toContain(from);
      return text.replace(from, to);
    };
    expect(verifyLedger(edit('"imbalance":2.5', '"imbalance":0.5')))
      .toMatchObject({ intact: false, verified: 1, firstBreak: 2 });
    expect(verifyLedger(edit('"cell_id":"bilge.level"', '"cell_id":"bilge.other"')))
      .toMatchObject({ intact: false, verified: 0, firstBreak: 1 });
    expect(verifyLedger(edit('"genesis":40.0', '"genesis":40')).firstBreak).toBe(1);
  });

  it('finds a removed entry', () => {
    const ledger = parseLossless(text) as { entries: CanonicalValue[] };
    ledger.entries.splice(1, 1);
    expect(verifyLedger(canonicalJson(ledger))).toMatchObject({ intact: false, firstBreak: 2 });
  });

  it('gives the genesis hash for an empty ledger', () => {
    const golden = JSON.parse(GOLDEN) as { op_e_chain: GoldenChain };
    expect(verifyLedger('{"cell_id":"bilge.level","genesis":40.0,"genesis_ts":1000,"entries":[]}'))
      .toEqual({ intact: true, verified: 0, firstBreak: null, head: golden.op_e_chain.entries[0]!.prev_hash });
  });

  it('throws on something that is not a ledger', () => {
    for (const bad of ['[]', '{}', '{"cell_id":"a"}', '{"cell_id":"a","entries":[1]}', 'nope']) {
      expect(() => verifyLedger(bad)).toThrow();
    }
  });
});
