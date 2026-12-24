# Canonical JSON and the ledger chain

One rule turns data into bytes, so that a hash made in one language can be
checked in another. The rule belongs to
[quilt-rust](https://github.com/SuperInstance/quilt-rust), in
[`docs/cell-ledger.md` §4](https://github.com/SuperInstance/quilt-rust/blob/main/docs/cell-ledger.md);
this page is about the TypeScript port in `@superinstance/quilt-core`. It is
newer than npm 0.3.3.

## The form

- Compact JSON, no whitespace.
- Object keys sorted by UTF-8 byte order.
- Integers as integers. Floats as the shortest decimal that reads back the
  same, always marked: `40.0`, `2.5`, `0.00001`, `1e-6`, `1e+16`. Plain
  decimals from `1e-5` up to (not including) `1e16`, exponents outside that.
- Standard JSON string escapes; other characters as they are.
- The hash is SHA-256 of the UTF-8 bytes, in lowercase hex.

## JavaScript has one kind of number

`40` and `40.0` are different values here and hash differently, but
`JSON.parse('40.0')` is just `40`. So:

```ts
import { canonicalHash, canonicalJson, float, parseLossless } from '@superinstance/quilt-core';

canonicalJson([40, float(40)]);              // '[40,40.0]'  you say which you mean
canonicalJson(parseLossless('[40,40.0]'));   // '[40,40.0]'  JSON text keeps the difference
canonicalJson(9007199254740993n);            // bigint for integers past 2^53
canonicalHash(parseLossless('{"cm":40.0}')); // the SHA-256
```

Where JavaScript cannot carry a value faithfully, or the tiers do not agree on
it, you get a `CanonicalJsonError` and not a different hash:

- whole numbers past 2^53 that are not `bigint` or `float()`;
- integers below -2^63 or above 2^64 - 1 (Rust reads them as floats, Python
  as integers);
- `NaN` and the infinities (Rust and Python write `null`; pass `null` if you
  mean it);
- strings with a lone surrogate;
- `undefined`, holes in arrays, class instances such as `Date`, and objects
  that contain themselves.

One known disagreement remains between the other tiers: the JSON text `-0` is
a float to Rust and the integer `0` to Python. This port follows Rust.

## This is not RFC 8785

[RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) (JCS) is the usual answer
to "canonical JSON". A JCS library will give **different hashes** from Quilt:

| | RFC 8785 | Quilt |
|---|---|---|
| Key order | UTF-16 code units: `🧵` before `Ａ` | UTF-8 bytes: `Ａ` before `🧵` |
| `40.0` | `40` | `40.0` |
| `-0.0` | `0` | `-0.0` |
| `1e16` | `10000000000000000` | `1e+16` |
| `0.000001` | `0.000001` | `1e-6` |
| Integers past 2^53 | not carried; use strings | exact, from -2^63 to 2^64 - 1 |

Each row is a test in `packages/core/test/canonical.test.ts`.

## Checking a ledger

The Rust and Python tiers can keep a hash-chained ledger of what a cell was
asked and what it answered. This engine does not write one, but it can check
one:

```ts
import { verifyLedger } from '@superinstance/quilt-core';

const audit = verifyLedger(ledgerJsonText); // the text, not a parsed object
// { intact: true, verified: 3, firstBreak: null, head: '4a7ad648…' }
```

`intact` means the entries agree with each other. It does not say who wrote
them: compare `head` with one you already trust. The rest of the audit (open
inputs, continuity, surprise) stays with `reconcile()` in the other tiers.

## How it is tested

- The 43 shared vectors (and 8 texts) and the golden chain, as unchanged copies from
  quilt-rust. The test pins their SHA-256 and names the source commit.
- Random documents against quilt-rust's Python port, with a new seed on every
  CI run. By hand:

```bash
npm ci && npm run build
git clone https://github.com/SuperInstance/quilt-rust.git ../quilt-rust
node scripts/fuzz-canonical.mjs ../quilt-rust 1 50000
```
