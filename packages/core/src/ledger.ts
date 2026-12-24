/**
 * @file ledger.ts
 * @module @quilt/core
 *
 * =====================================================================
 *  LEDGER VERIFICATION — check a cell's hash chain
 * =====================================================================
 *
 * The Rust and Python tiers can keep a `CellLedger`: an append-only,
 * hash-chained record of what a cell was asked and what it answered
 * (quilt-rust, docs/cell-ledger.md). This engine does not write ledgers.
 * It can check one that another tier wrote:
 *
 *   genesis = sha256(canonical({ kind, cell_id, genesis, genesis_ts }))
 *   hash(e) = sha256(canonical(e without its `hash` field))
 *   e.prev_hash = the previous entry's hash, or `genesis` for the first
 *
 * It checks the chain only. It does not audit the books (open inputs,
 * before/after continuity, surprise totals): that is `reconcile()` in
 * the tiers that keep them. And an intact chain shows the entries agree
 * with each other, not who wrote them: compare `head` with one you
 * already trust.
 */

import { CanonicalJsonError, canonicalHash, parseLossless, type CanonicalValue } from './canonical.js';

const GENESIS_KIND = 'quilt-cell-ledger/1';

/** The result of `verifyLedger`. */
export interface LedgerAudit {
  /** True when every seal and every link checks out. */
  intact: boolean;
  /** How many entries checked out before the first break. */
  verified: number;
  /** 1-based position of the first entry that failed, or null. */
  firstBreak: number | null;
  /** Hash of the last entry as recorded (the genesis hash when empty). */
  head: string;
}

/**
 * Verify the hash chain of a serialized `CellLedger`.
 *
 * Takes the JSON *text*. A ledger that has been through `JSON.parse` has
 * lost the difference between `85.0` and `85`, and would look tampered
 * with when it is not.
 *
 * @throws if the text is not JSON or does not have the shape of a ledger
 */
export function verifyLedger(text: string): LedgerAudit {
  const ledger = asObject(parseLossless(text), 'ledger');
  if (typeof ledger.cell_id !== 'string') throw new CanonicalJsonError('ledger has no cell_id');
  if (!Array.isArray(ledger.entries)) throw new CanonicalJsonError('ledger has no entries array');

  let head = canonicalHash({
    kind: GENESIS_KIND,
    cell_id: ledger.cell_id,
    genesis: ledger.genesis ?? null,
    genesis_ts: ledger.genesis_ts ?? null,
  });

  let verified = 0;
  let intact = true;
  for (const [i, raw] of (ledger.entries as CanonicalValue[]).entries()) {
    const { hash, ...body } = asObject(raw, `entry ${i + 1}`);
    if (typeof hash !== 'string') throw new CanonicalJsonError(`entry ${i + 1} has no hash`);
    intact &&= body.prev_hash === head && canonicalHash(body) === hash;
    if (intact) verified++;
    head = hash;
  }
  return { intact, verified, firstBreak: intact ? null : verified + 1, head };
}

function asObject(v: CanonicalValue, what: string): Record<string, CanonicalValue> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) {
    throw new CanonicalJsonError(`${what} is not an object`);
  }
  return v as Record<string, CanonicalValue>;
}
