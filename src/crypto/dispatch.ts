/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cryptosuite dispatch for a DPP proof set. Each Data
 * Integrity proof names its `cryptosuite` and is judged by
 * its own:
 *   - eddsa-jcs-2022, ecdsa-jcs-2019 -> the whole-document
 *     proof set (multi-authority) on Ed25519, or on P-256
 *     and P-384;
 *   - ecdsa-sd-2023   -> the selective-disclosure path on
 *     P-256 and P-384, verifying every derived proof the
 *     snapshot carries (issuer + platform counter-signature)
 *     against the key each one's verificationMethod resolves
 *     to;
 *   - any other suite -> listed as not checked and left out
 *     of the verdict, so a later proof beside ours (a
 *     post-quantum one) leaves a deployed reader's verdict
 *     as it was.
 * A DPP viewer should verify any proof it is handed, ours
 * or a third party's, and dispatch also eases migration
 * while several suites are in the wild.
 */

import {
  verifySnapshot, type VerificationResult, type VerifyOptions,
  type ProofCarrier, type ProofEntryResult, type UncheckedProof
} from './verify'
import {
  prepareDerivedProof, verifyPreparedProof, sdKeyType,
  ECDSA_SD_2023, ECDSA_SD_CURVES,
  type DerivedVerifyResult, type PreparedDerivedProof
} from './ecdsa-sd'
import { ECDSA_JCS_2019, EDDSA_JCS_2022, jcsSuiteCurves } from './eddsa-jcs'
import {
  resolveMultikey, warnKeyChangedPastCaches,
  keyDocumentError, isKeyDocumentError, isKeyRefusedError,
  pinnedMultikeys, type ResolvedMultikey, type ResolveOptions
} from './did-web'
import { describeError } from '@/errors'

// Resolves a proof's verificationMethod to the issuer's
// P-256 or P-384 Multikey (the string for pin comparison,
// the bytes for the signature check). Injectable so the
// dispatch is testable without a network fetch. The options
// carry the cache bypass a failed proof retries with.
export type IssuerKeyResolver = (
  method: string, options?: ResolveOptions
) => Promise<ResolvedMultikey>

// One ecdsa-sd derived proof's outcome: the verify result plus
// the key it named, kept so the renderer can show one row per
// proof (issuer + the platform counter-signature).
export interface EcdsaProofResult {
  readonly verificationMethod: string
  readonly proofValue: string
  // The Multikey the verificationMethod resolved to, kept so
  // the renderer can match the proof against the host page's
  // pinned key sets. Absent when resolution failed.
  readonly keyMultibase?: string
  readonly result: DerivedVerifyResult
}

// The JCS suites a whole-document proof set is judged under.
type JcsSuite = typeof EDDSA_JCS_2022 | typeof ECDSA_JCS_2019

export type DppVerification = (
  | {
      // The suite of the first judged proof; each entry of
      // the result names its own.
      readonly cryptosuite: JcsSuite
      readonly result: VerificationResult
    }
  | {
      readonly cryptosuite: typeof ECDSA_SD_2023
      readonly results: ReadonlyArray<EcdsaProofResult>
    }
  | {
      readonly cryptosuite: 'unknown'
      readonly reason: string

      // The suite name the first proof declared, when there
      // is one; absent for a document with no proof at all.
      readonly suite?: string
    }
) & {
  // The proofs in a suite this build does not verify. They
  // count neither for nor against the document.
  readonly unchecked: ReadonlyArray<UncheckedProof>
}

export interface DispatchOptions {
  readonly verifyOptions?: VerifyOptions
  readonly resolveIssuerKey?: IssuerKeyResolver
}

// A proof in a suite a snapshot is judged under: ecdsa-sd
// or one of the JCS suites.
function isKnown(proof: Record<string, unknown>): boolean {
  return proof.cryptosuite === ECDSA_SD_2023
    || jcsSuiteCurves(proof.cryptosuite) !== undefined
}

export async function verifyDpp(
  document: Record<string, unknown>,
  opts: DispatchOptions = {},
): Promise<DppVerification> {
  const proofs = proofList(document.proof)
  const known = proofs.filter(isKnown)
  if (known.length === 0) return unsupported(proofs)
  const unchecked = proofs.filter((p) => !known.includes(p)).map(uncheckedOf)

  // One ecdsa-sd proof makes the document a credential, and
  // every known proof is then judged as one, so a proof in
  // a JCS suite fails there.
  if (known.some((p) => p.cryptosuite === ECDSA_SD_2023)) {
    const results = await verifyEcdsaSd(document, known, opts)
    return { cryptosuite: ECDSA_SD_2023, results, unchecked }
  }

  // The proof set hashes the document without its `proof`, so
  // leaving the unchecked proofs out changes no hashed byte.
  const judged: Record<string, unknown> = { ...document, proof: known }
  const result = await verifySnapshot(
    judged as ProofCarrier, opts.verifyOptions,
  )
  const cryptosuite = known[0].cryptosuite as JcsSuite
  return { cryptosuite, result, unchecked }
}

// A document with no proof this build can judge: none at all,
// or none in a suite it ships, named after the first proof.
function unsupported(
  proofs: ReadonlyArray<Record<string, unknown>>
): DppVerification {
  const unchecked = proofs.map(uncheckedOf)
  if (proofs.length === 0) {
    const reason = 'document has no proof'
    return { cryptosuite: 'unknown', reason, unchecked }
  }
  const suite = String(proofs[0].cryptosuite)
  const reason = `unsupported cryptosuite ${suite}`
  return { cryptosuite: 'unknown', reason, suite, unchecked }
}

function uncheckedOf(proof: Record<string, unknown>): UncheckedProof {
  return {
    cryptosuite: String(proof.cryptosuite),
    verificationMethod: textOf(proof.verificationMethod)
  }
}

export interface SnapshotVerifyOptions extends VerifyOptions {
  // Same injectable key resolution DispatchOptions offers,
  // so a caller can verify an ecdsa-sd credential without a
  // network fetch.
  readonly resolveIssuerKey?: IssuerKeyResolver
}

// Verify a snapshot under whichever cryptosuites its proofs
// declare, and answer in the single VerificationResult
// shape both verification surfaces read, the proofs no
// suite here checked listed on it: the SPA's
// verification chip and proof modal, and the standalone
// <dpp-verifier> widget. Each keeps its own pin sets (the
// SPA's come off the host element's attributes, the widget's
// off its own), so they are arguments here rather than a
// module-global read - a surface that verifies foreign DPPs
// must not silently inherit another one's pins.
export async function verifySnapshotAnySuite(
  document: Record<string, unknown>,
  opts: SnapshotVerifyOptions = {},
): Promise<VerificationResult> {
  const v = await verifyDpp(document, {
    verifyOptions: opts,
    resolveIssuerKey: opts.resolveIssuerKey,
  })
  const { unchecked } = v
  if (v.cryptosuite === ECDSA_SD_2023) {
    return { ...ecdsaVerificationResult(v.results, opts), unchecked }
  }
  if (v.cryptosuite !== 'unknown') {
    return { ...v.result, cryptosuite: v.cryptosuite, unchecked }
  }
  return {
    entries: [],
    verdict: 'unauthenticated',
    verifiedAuthorityCount: 0,
    totalEntryCount: 0,
    verifiedEntryCount: 0,
    mode: opts.mode ?? 'default',
    unsupportedSuite: v.suite,
    unchecked,
  }
}

// Fold the ecdsa-sd derived proofs into the same result the
// eddsa-jcs path returns. Each proof (the issuer's, then the
// platform counter-signature) becomes one entry keyed on the
// Multikey its verificationMethod resolved to, so a
// renderer draws one authority row + key chip per proof and
// the caller's pin sets have a key to match against.
//
// A pin is only honoured on a proof that verified, mirroring
// verify.ts: the key an unverified entry resolved to says
// nothing about who signed the snapshot.
//
// The verdict: every proof in a suite this build ships
// verifies, and there is at least one. Each party a page
// vouches for by a pin needs a verified proof under its
// pinned key, which the page's pin gates require
// (pinGatesOk in actions.ts); a reader without pins takes a
// lone verified proof as it comes. The caller's mode rides
// along for a surface that words a failure by it.
export function ecdsaVerificationResult(
  results: ReadonlyArray<EcdsaProofResult>,
  opts: VerifyOptions,
): VerificationResult {
  const platformPins = opts.pinnedPlatformKeys ?? []
  const issuerPins = opts.pinnedIssuerKeys ?? []
  const entries = results.map((r, index): ProofEntryResult => {
    const ok = r.result.verified
    const key = r.keyMultibase
    const reason = ok ? undefined : r.result.reason
    return {
      index,
      verificationMethod: r.verificationMethod,
      cryptosuite: ECDSA_SD_2023,
      status: ok ? 'verified' : 'invalid',
      proofValue: r.proofValue,
      pinned: ok && key != null && platformPins.includes(key),
      issuerPinned: ok && key != null && issuerPins.includes(key),
      ...(key != null ? { keyMultibase: key } : {}),
      ...(reason ? { reason } : {}),
    }
  })

  // Authorities are counted by resolved key, as in verify.ts:
  // two proofs under one key are one authority.
  const verifiedKeys = new Set<string>()
  let verifiedEntryCount = 0
  for (const e of entries) {
    if (e.status !== 'verified') continue
    if (e.keyMultibase) verifiedKeys.add(e.keyMultibase)
    verifiedEntryCount++
  }

  const authentic = entries.length > 0
    && verifiedEntryCount === entries.length
  return {
    entries,
    verdict: authentic ? 'authentic' : 'unauthenticated',
    verifiedAuthorityCount: verifiedKeys.size,
    totalEntryCount: entries.length,
    verifiedEntryCount,
    mode: opts.mode ?? 'default',
    cryptosuite: ECDSA_SD_2023,
  }
}

// True when the document is authentic under whichever
// suite verified it: the aggregate 'authentic' verdict for
// a JCS proof set, or the derived-proof pass for ecdsa-sd.
export function dppIsAuthentic(v: DppVerification): boolean {
  if (v.cryptosuite === ECDSA_SD_2023) {
    return ecdsaVerificationResult(v.results, {}).verdict === 'authentic'
  }
  if (v.cryptosuite === 'unknown') return false
  return v.result.verdict === 'authentic'
}

// Verify each ecdsa-sd derived proof among the known ones. A
// snapshot is signed twice (issuer + platform counter-
// signature) and a derived view keeps both proofs; each
// verifies under one of the page's P-256 or P-384 pins, else
// against the key its own verificationMethod resolves to.
// Mirrors the eddsa-jcs proof-set loop in verify.ts.
async function verifyEcdsaSd(
  document: Record<string, unknown>,
  proofs: ReadonlyArray<Record<string, unknown>>,
  opts: DispatchOptions
): Promise<EcdsaProofResult[]> {
  const resolve = opts.resolveIssuerKey ?? resolveIssuerEcdsaKey
  const { pinnedPlatformKeys = [], pinnedIssuerKeys = [] } =
    opts.verifyOptions ?? {}
  const pins = pinnedMultikeys(
    [...pinnedPlatformKeys, ...pinnedIssuerKeys], ...ECDSA_SD_CURVES
  )
  return Promise.all(proofs.map(
    (proof) => verifyOneProof(document, proof, resolve, pins),
  ))
}

async function verifyOneProof(
  document: Record<string, unknown>,
  proof: Record<string, unknown>,
  resolve: IssuerKeyResolver,
  pins: ReadonlyArray<ResolvedMultikey>
): Promise<EcdsaProofResult> {
  const method = textOf(proof.verificationMethod)
  const proofValue = textOf(proof.proofValue)
  const named = { verificationMethod: method, proofValue }
  if (!method) {
    return { ...named, result: failResult('proof has no verificationMethod') }
  }

  // Canonicalised once for every key tried below.
  let prepared: PreparedDerivedProof
  try {
    prepared = await prepareDerivedProof({ ...document, proof })
  } catch (err) {
    return { ...named, result: failResult(describeError(err)) }
  }

  // The keys the page pins come first: a proof that verifies
  // under one needs no key document read.
  for (const pin of pins) {
    const result = await verifyPreparedProof(prepared, pin.bytes)
    if (result.verified) {
      return { ...named, keyMultibase: pin.multibase, result }
    }
  }

  let key: ResolvedMultikey
  try {
    key = await issuerKey(method, resolve)
  } catch (err) {
    const reason = `issuer key resolution failed: ${describeError(err)}`
    return { ...named, result: failResult(reason) }
  }

  let result = await verifyPreparedProof(prepared, key.bytes)

  // A proof that fails is as often a stale key document as a
  // bad signature, so re-resolve past every cache once and
  // judge on what the origin serves now. Mirrors the retry
  // the eddsa-jcs path makes in verify.ts.
  if (!result.verified) {
    const fresh = await refetchedKey(method, key, resolve)
    if (fresh) {
      key = fresh
      result = await verifyPreparedProof(prepared, fresh.bytes)
    }
  }
  return { ...named, keyMultibase: key.multibase, result }
}

// The issuer key a method resolves to. Same reasoning as the
// eddsa path: a document carrying no key for this method is
// worth one look past the caches, a host that never answered
// is not.
async function issuerKey(
  method: string, resolve: IssuerKeyResolver
): Promise<ResolvedMultikey> {
  try {
    return await resolve(method)
  } catch (err) {
    if (!isKeyDocumentError(err)) throw err
    const fresh = await freshKey(method, resolve)
    if (!fresh) throw err
    return fresh
  }
}

// The key a method resolves to past every cache, or nothing
// when the origin cannot answer either. A key the origin
// withdraws is passed on, since that answer is final.
async function freshKey(
  method: string, resolve: IssuerKeyResolver
): Promise<ResolvedMultikey | undefined> {
  try {
    const fresh = await resolve(method, { bypassCache: true })
    warnKeyChangedPastCaches(method)
    return fresh
  } catch (err) {
    if (isKeyRefusedError(err)) throw err
    return undefined
  }
}

// The key a verificationMethod resolves to past every cache,
// when that differs from the one a proof just failed under.
// An identical key means the caches were honest and there is
// nothing new to verify against.
async function refetchedKey(
  method: string, tried: ResolvedMultikey, resolve: IssuerKeyResolver
): Promise<ResolvedMultikey | undefined> {
  let fresh: ResolvedMultikey
  try {
    fresh = await resolve(method, { bypassCache: true })
  } catch {
    return undefined
  }
  if (fresh.multibase === tried.multibase) return undefined
  warnKeyChangedPastCaches(method)
  return fresh
}

// The proofs a document carries: the whole `proof` array (a
// snapshot carries the issuer's and the platform's), or the
// lone object form.
function proofList(
  proof: unknown,
): ReadonlyArray<Record<string, unknown>> {
  if (Array.isArray(proof)) return proof.filter(isObject)
  return isObject(proof) ? [proof] : []
}

async function resolveIssuerEcdsaKey(
  method: string, options?: ResolveOptions
): Promise<ResolvedMultikey> {
  const resolved = await resolveMultikey(method, options)
  if (sdKeyType(resolved.bytes)) return resolved
  throw keyDocumentError(
    'verificationMethod is not a P-256 or P-384 Multikey'
  )
}

function failResult(reason: string): DerivedVerifyResult {
  return { verified: false, reason, mandatoryCount: 0, nonMandatoryCount: 0 }
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
