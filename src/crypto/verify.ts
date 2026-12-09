/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * In-browser verification of the W3C JCS Data Integrity
 * proofs: eddsa-jcs-2022 on Ed25519 and ecdsa-jcs-2019 on
 * P-256 and P-384. Two callers share one path per proof:
 * the multi-authority proof set of a legacy snapshot
 * (verifySnapshot), and the platform signature over a whole
 * document, the manifest, the dynamic data or the events
 * document (verifyManifestSignature).
 *
 * Per-entry algorithm (see ./eddsa-jcs for the shared
 * construction):
 *   1. Read the suite from `cryptosuite`; it names the
 *      curves a key may be on. Any other suite is refused.
 *   2. Decode `proofValue` (multibase base58 "z" prefix +
 *      the raw signature: 64 bytes on Ed25519 and P-256, 96
 *      on P-384).
 *   3. Find the public key: each key the caller pins on one
 *      of the suite's curves is tried first; only when none
 *      verifies is `verificationMethod` resolved: a did:web
 *      method maps to its did.json and the key is selected
 *      from the verificationMethod array by fragment,
 *      refused when it carries `revoked` or is missing from
 *      `assertionMethod`; an http(s) or relative URL is
 *      fetched and its publicKeyMultibase read directly.
 *   4. Hash with the key's hash (SHA-256 on Ed25519 and
 *      P-256, SHA-384 on P-384): the proof configuration,
 *      the entry's options minus proofValue carrying the
 *      document's `@context`, and the document with its
 *      wrapper removed, each JCS-canonicalized;
 *      hashData = proofConfigHash || documentHash.
 *   5. Verify the signature over hashData on the key's
 *      curve. A key on a curve the suite does not name, or
 *      a signature of another length than its curve's,
 *      fails.
 *
 * Because the proof config binds each entry's own
 * verificationMethod, every entry carries an independent
 * signature (unlike the older reduced profile, where the
 * aliases of one authority shared a single signature).
 *
 * The platform issues ecdsa-sd-2023 snapshots now (see
 * ./dispatch); this path verifies a snapshot whose proof set
 * is in a JCS suite, as the eddsa-jcs-2022 snapshots signed
 * before carry it. The latest of those carry one
 * entry per authority, each naming its key's did:web
 * entry; earlier ones carry several aliases per key: the
 * issuer key under its HTTPS host, did:web and, on the
 * earliest, an HTTPS CDN fallback; the platform key under
 * its HTTPS host and did:web.
 *
 * Aggregate rules:
 *   - Default (any-issuer-and-any-Transpareo): a snapshot
 *     is authentic when entries verifying under at least
 *     two distinct keys are present (one issuer key, one
 *     platform key). Aliases that fail to resolve (offline
 *     did host, dead CDN) are tolerated as long as one per
 *     authority verifies.
 *   - Strict: the default rule, and every entry must
 *     verify. Opt-in via { mode: 'strict' } for verifier
 *     surfaces that also fail a snapshot when the key host
 *     of one alias is offline. The <dpp-verifier> widget
 *     runs it.
 *
 * Authorities are counted by resolved public key, so the
 * verdict survives both renaming of resolution hosts and
 * the per-entry signatures of the standard suite.
 */

import { decodeMultibaseBase58 } from './multibase'
import {
  proofConfig, joinHashes, unsecuredDocument, jcsDigest, jcsSuiteCurves,
  EDDSA_JCS_2022, ECDSA_JCS_2019
} from './eddsa-jcs'
import {
  resolveMultikey, warnKeyChangedPastCaches,
  keyDocumentError, isKeyDocumentError, isKeyRefusedError,
  multikeyType, pinnedMultikeys, MULTIKEY_TYPES,
  type KeyCurve, type MultikeyType, type ResolvedMultikey
} from './did-web'
import { importEcdsaPublicKey, verifyEcdsa } from './ecdsa'
import { asBuffer } from './buffer'
import type { ManifestSignature } from '@/archive'
import { describeError } from '@/errors'

// The version-chain content hashes live in their own module so
// the seed and the verifier share one implementation; re-export
// the snapshot-facing surface here where callers expect it.
export { hexHashOfSnapshotBody, hexChainHashOfSnapshot } from './chain-hash'

export type ProofEntryStatus =
  | 'pending'
  | 'verified'
  | 'unreachable'
  | 'invalid'

export interface ProofEntryResult {
  readonly index: number
  readonly verificationMethod: string
  readonly status: ProofEntryStatus

  // The suite the entry was judged under, as its proof
  // names it.
  readonly cryptosuite?: string

  // The entry's signature value, kept on the result for
  // display. Each entry is signed independently now, so it
  // no longer identifies an authority; grouping is by the
  // resolved key (`keyMultibase`), or by the
  // verificationMethod base URL for entries that didn't
  // resolve.
  readonly proofValue: string
  // The resolved public key (multibase z58 Multikey) when
  // the entry verified, absent otherwise. Authorities are
  // counted by this: distinct verified keys are distinct
  // authorities.
  readonly keyMultibase?: string
  // True iff verification succeeded AND the resolved
  // public key matches one of the caller-supplied
  // pinnedPlatformKeys. When the option is unset, this
  // is always false (no pinning policy is in effect).
  readonly pinned: boolean
  // Same flag for the pinnedIssuerKeys set: verification
  // succeeded under one of the issuer's declared keys
  // (BYOK or platform-managed alike). False when the
  // option is unset.
  readonly issuerPinned: boolean
  // Short reason for failures, shown next to the entry
  // row in the proof modal. Absent on pending/verified.
  readonly reason?: string
}

export type AggregateVerdict =
  | 'pending'
  | 'authentic'
  | 'unauthenticated'

export interface VerificationResult {
  readonly entries: ReadonlyArray<ProofEntryResult>
  readonly verdict: AggregateVerdict
  // Number of distinct public keys that at least one
  // entry verified under. The default rule is authentic
  // <=> this is >= 2 (one issuer key + one platform key);
  // strict mode also requires every entry to verify.
  readonly verifiedAuthorityCount: number
  // Total entries the snapshot carried, vs how many of
  // them verified. Surfaced so a verdict can say how many
  // entries verified, fewer than all when a key host is
  // offline.
  readonly totalEntryCount: number
  readonly verifiedEntryCount: number
  // The mode this result was computed under. The default
  // rule requires verifiedAuthorityCount >= 2; strict
  // mode requires that and totalEntryCount ===
  // verifiedEntryCount.
  readonly mode: VerificationMode

  // Set by the dispatcher: the proofs in a suite this build
  // does not verify. They count neither for nor against the
  // document.
  readonly unchecked?: ReadonlyArray<UncheckedProof>

  // Set by the dispatcher when the document's proof names
  // a cryptosuite this build does not ship: no entry was
  // judged either way, so a consumer should present "this
  // proof format is not supported" rather than a failed
  // verification.
  readonly unsupportedSuite?: string
}

// A proof in a suite this build does not verify, named so a
// reader can see it was not checked.
export interface UncheckedProof {
  readonly cryptosuite: string
  readonly verificationMethod: string
}

// The answer for a whole-document signature: the one result
// that stands for its set of proofs, and each checked
// proof's own, `index` its place in the signature.
export interface SignatureResult extends ProofEntryResult {
  readonly proofs?: ReadonlyArray<ProofEntryResult>
}

export type VerificationMode = 'default' | 'strict'

export interface VerifyOptions {
  // 'default' (any-issuer-and-any-Transpareo): authentic
  // when the verified entries come from at least two
  // distinct keys. 'strict': that, and every entry
  // verifies.
  readonly mode?: VerificationMode
  // Optional pinned platform key set (multibase z58
  // Multikeys of any curve in the table, the same encoding
  // used in publicKeyMultibase). Several keys because rotation
  // retires-but-keeps platform keys: snapshots signed
  // under an older version must still count as pinned.
  // When set, entries whose resolved public key matches
  // any pin are flagged pinned=true on their
  // ProofEntryResult; the caller can then enforce a
  // "must include a pinned key" policy on top of the
  // aggregate verdict (see the <dpp-verifier> element).
  // Both pin sets are also where every entry looks for its
  // key first; the verificationMethod is fetched only when
  // no pin verifies the entry.
  // Unpinned: every entry is verified against whatever
  // key its verificationMethod URL returns, so any
  // keypair the manifest references is accepted.
  readonly pinnedPlatformKeys?: ReadonlyArray<string>
  // Optional pinned issuer key set (same encoding). The
  // issuer's declared signing keys; under BYOK these are
  // the customer's own registered public keys. Entries
  // verifying under one are flagged issuerPinned=true so
  // a host page can require the issuer proof to come from
  // the declared keys, not just any key the snapshot
  // references.
  readonly pinnedIssuerKeys?: ReadonlyArray<string>
}

export interface ProofCarrier {
  readonly proof?: ReadonlyArray<ManifestSignature>
}

export async function verifySnapshot(
  snapshot: ProofCarrier,
  opts: VerifyOptions = {},
): Promise<VerificationResult> {
  const mode = opts.mode ?? 'default'
  const proofs = snapshot.proof ?? []
  if (proofs.length === 0) {
    return {
      entries: [],
      verdict: 'unauthenticated',
      verifiedAuthorityCount: 0,
      totalEntryCount: 0,
      verifiedEntryCount: 0,
      mode,
    }
  }

  const digests = documentDigests(snapshot)
  const context = (snapshot as Record<string, unknown>)['@context']
  const entries = await Promise.all(
    proofs.map((p, i) =>
      verifyEntry(
        p, i, digests, context,
        opts.pinnedPlatformKeys, opts.pinnedIssuerKeys,
      ),
    ),
  )

  // Count authorities by resolved key: each distinct key a
  // verified entry resolved under is one authority, and one
  // verified entry per key is enough for its contribution
  // to the aggregate.
  const verifiedKeys = new Set<string>()
  let verifiedEntryCount = 0
  for (const e of entries) {
    if (e.status === 'verified') {
      if (e.keyMultibase) verifiedKeys.add(e.keyMultibase)
      verifiedEntryCount++
    }
  }

  const verifiedAuthorityCount = verifiedKeys.size
  const totalEntryCount = entries.length
  const verdict: AggregateVerdict = isAuthentic(
    mode, verifiedAuthorityCount, verifiedEntryCount, totalEntryCount,
  )
    ? 'authentic'
    : 'unauthenticated'

  return {
    entries,
    verdict,
    verifiedAuthorityCount,
    totalEntryCount,
    verifiedEntryCount,
    mode,
  }
}

// Strict adds a condition to the default rule, so a strict
// verdict never passes a set the default fails.
function isAuthentic(
  mode: VerificationMode,
  authorities: number,
  verifiedEntries: number,
  totalEntries: number,
): boolean {
  const twoKeys = authorities >= 2
  if (mode === 'strict') return twoKeys && verifiedEntries === totalEntries
  return twoKeys
}

// The hash a JCS proof takes, by the curve of its key.
type JcsHash = MultikeyType['hash']

// H(JCS(unsecured document)) for each hash a key asks for,
// made once: every entry and every key of one document
// shares it.
type DocumentDigests = (hash: JcsHash) => Promise<Uint8Array>

function documentDigests(document: object): DocumentDigests {
  const body = unsecuredDocument(document as Record<string, unknown>)
  const made = new Map<JcsHash, Promise<Uint8Array>>()
  return (hash) => {
    const known = made.get(hash)
    if (known) return known
    const digest = jcsDigest(body, hash)
    made.set(hash, digest)
    return digest
  }
}

// hashData for one entry under one key's hash:
// proofConfigHash || documentHash. The proof config is the
// entry minus proofValue, carrying the document's @context,
// exactly the bytes the signer hashed (see ./eddsa-jcs).
async function entryHashData(
  proof: ManifestSignature,
  digests: DocumentDigests,
  context: unknown,
  hash: JcsHash
): Promise<Uint8Array> {
  const cfg = proofConfig(
    proof as unknown as Record<string, unknown>, context,
  )
  const [proofConfigHash, documentHash] = await Promise.all([
    jcsDigest(cfg, hash), digests(hash)
  ])
  return joinHashes(proofConfigHash, documentHash)
}

// Verify the platform signature over a whole document.
// Unlike a snapshot (which carries a `proof` array), the
// manifest carries its signature under the `signature` key,
// so the hashed body is the manifest minus that field. A
// 'verified' status means the version list itself
// (currentVersion, each version's url/hashValue,
// voidedAt, supersededBy) is authentic independently of any
// publisher database, which the per-snapshot proofs do not
// cover. Returns null when the manifest carries no
// signature at all. When pinnedPlatformKeys is supplied, the
// returned entry's `pinned` flag reports whether the
// manifest was signed under one of the pinned keys, so the
// caller can require it rather than trusting any key the
// manifest points at.
//
// The signature is one proof or an array of them. Each is
// judged by its own suite; a proof in a suite this module
// does not check is left out, so a proof added in a later
// suite changes nothing here. The one answer stands for the
// set (see setAnswer).
//
// `signer` is the DID every DID key of the signature must
// live under: the manifest's platform.did. A proof under a
// key of another DID fails before any key is read, also
// where a pin would verify it. A key named by an HTTPS URL
// carries no DID; the identity tier judges those. Left out
// for a document that declares no signer of its own.
export async function verifyManifestSignature(
  manifest: Record<string, unknown>,
  pinnedPlatformKeys?: ReadonlyArray<string>,
  signer?: string,
): Promise<SignatureResult | null> {
  // The manifest carries `signature`; the EPCIS events
  // document carries `transpareo:signature` (namespaced to
  // pass EPCIS 2.0 schema validation). Same scheme, so
  // accept either key.
  const sig = manifest['transpareo:signature'] ?? manifest.signature
  if (!sig) return null
  const proofs: unknown[] = Array.isArray(sig) ? sig : [sig]
  const digests = documentDigests(manifest)
  const context = manifest['@context']
  const judge = (proof: ManifestSignature, index: number) => {
    const foreign = foreignKey(proof, index, signer)
    if (foreign) return Promise.resolve(foreign)
    return verifyEntry(proof, index, digests, context, pinnedPlatformKeys)
  }
  const checked = proofs.flatMap((proof, index) => isJcsProof(proof)
    ? [judge(proof, index)]
    : [])
  if (checked.length === 0) return UNCHECKED_SIGNATURE
  const results = await Promise.all(checked)
  return { ...setAnswer(results), proofs: results }
}

// The failed entry for a proof whose key lives under another
// DID than the signer's, or nothing when it does not.
function foreignKey(
  proof: ManifestSignature, index: number, signer: string | undefined
): ProofEntryResult | undefined {
  const method = proof.verificationMethod
  if (signer === undefined || !method.startsWith('did:')) return undefined
  const did = method.split('#')[0]
  if (did === signer) return undefined
  return {
    index,
    verificationMethod: method,
    cryptosuite: proof.cryptosuite,
    proofValue: proof.proofValue,
    status: 'invalid',
    pinned: false,
    issuerPinned: false,
    reason: `signed under ${did}, outside the platform's ${signer || 'DID'}`
  }
}

// A proof this module checks: an object naming a JCS suite.
function isJcsProof(proof: unknown): proof is ManifestSignature {
  if (typeof proof !== 'object' || proof === null) return false
  const { cryptosuite } = proof as { cryptosuite?: unknown }
  return jcsSuiteCurves(cryptosuite) !== undefined
}

// A signature needs one verified proof, so one without any
// proof this module checks fails.
const UNCHECKED_SIGNATURE: SignatureResult = {
  index: 0,
  verificationMethod: '',
  status: 'invalid',
  proofValue: '',
  pinned: false,
  issuerPinned: false,
  reason: `signature carries no ${EDDSA_JCS_2022} or ${ECDSA_JCS_2019} proof`,
  proofs: []
}

// The one answer for the checked proofs of a signature: a
// proof that fails fails the set; else the proof verified
// under a pin, else any verified one, else the first, whose
// key host did not answer.
export function setAnswer(
  results: ReadonlyArray<ProofEntryResult>
): ProofEntryResult {
  return results.find((r) => r.status === 'invalid')
    ?? results.find((r) => r.pinned)
    ?? results.find((r) => r.status === 'verified')
    ?? results[0]
}

async function verifyEntry(
  proof: ManifestSignature,
  index: number,
  digests: DocumentDigests,
  context: unknown,
  pinnedPlatformKeys: ReadonlyArray<string> | undefined,
  pinnedIssuerKeys?: ReadonlyArray<string>,
): Promise<ProofEntryResult> {
  const suite = proof.cryptosuite
  const base = {
    index,
    verificationMethod: proof.verificationMethod,
    cryptosuite: suite,
    proofValue: proof.proofValue,
    pinned: false,
    issuerPinned: false,
  }

  const curves = jcsSuiteCurves(suite)
  if (!curves) {
    const reason = `unsupported cryptosuite ${String(suite)}`
    return { ...base, status: 'invalid', reason }
  }

  let signature: Uint8Array
  try {
    signature = decodeMultibaseBase58(proof.proofValue)
  } catch (err) {
    return {
      ...base,
      status: 'invalid',
      reason: `bad signature encoding: ${describeError(err)}`,
    }
  }
  const lengths = signatureLengths(curves)
  if (!lengths.includes(signature.length)) {
    const expected = lengths.join(' or ')
    return {
      ...base,
      status: 'invalid',
      reason: `signature is ${signature.length} bytes, expected ${expected}`,
    }
  }

  // Whether the signature verifies under a key: never when
  // the pair does not fit, else over the hashData of the
  // key's hash. Hashed when first needed: before any key is
  // sought when there are pins to try, after the key
  // document otherwise, so an unpinned page starts every
  // entry's key read at once and aliases share one.
  const fault = (key: ProofKey): string | undefined =>
    pairingFault(suite, curves, key, signature)
  const verifies = async (key: ProofKey): Promise<boolean> => {
    if (fault(key)) return false
    const hashData = await entryHashData(proof, digests, context, key.type.hash)
    return key.verify(signature, hashData)
  }

  // The keys the page pins come first: a signature that
  // verifies under one needs no key document read.
  const pins = pinnedMultikeys(
    [...(pinnedPlatformKeys ?? []), ...(pinnedIssuerKeys ?? [])], ...curves
  )
  const underPin = pins.length > 0
    ? await pinVerifying(pins, curves, verifies)
    : undefined
  if (underPin) {
    return verifiedEntry(base, underPin, pinnedPlatformKeys, pinnedIssuerKeys)
  }

  let resolved: ProofKey
  try {
    resolved = await entryKey(proof.verificationMethod, curves)
  } catch (err) {
    // A key its own document withdraws is invalid. Reported as
    // unreachable, an unpinned page would tolerate it.
    const status = isKeyRefusedError(err) ? 'invalid' : 'unreachable'
    return { ...base, status, reason: describeError(err) }
  }

  let ok: boolean
  try {
    ok = await verifies(resolved)
  } catch (err) {
    return {
      ...base,
      status: 'invalid',
      reason: `verify threw: ${describeError(err)}`,
    }
  }

  // A signature that does not verify is as often a stale key
  // document as a bad signature: a cache anywhere between
  // here and the key host can answer with a copy from before
  // a rotation, and every proof signed under the new key
  // fails against it. Re-resolve past those caches once, and
  // only call it a mismatch when the key the origin serves
  // now fails too.
  if (!ok) {
    const method = proof.verificationMethod
    const fresh = await refetchedKey(method, resolved, curves)
    ok = fresh != null && await verifies(fresh)
    if (fresh && ok) resolved = fresh
    if (!ok) {
      return {
        ...base,
        status: 'invalid',
        reason: fault(fresh ?? resolved) ?? (fresh
          ? 'signature verifies under no key the host publishes'
          : 'signature does not verify under the published key'),
      }
    }
  }
  return verifiedEntry(
    base, resolved.multibase, pinnedPlatformKeys, pinnedIssuerKeys
  )
}

// The signature lengths keys on the curves take.
function signatureLengths(curves: ReadonlyArray<KeyCurve>): number[] {
  const lengths = curves.map((c) => MULTIKEY_TYPES[c].signatureLength)
  return [...new Set(lengths)]
}

// Why a key cannot carry this proof whatever its bytes: the
// suite names another curve, or the signature's length is
// not the key curve's. Nothing when the pair fits.
function pairingFault(
  suite: string,
  curves: ReadonlyArray<KeyCurve>,
  key: ProofKey,
  signature: Uint8Array
): string | undefined {
  const { curve, signatureLength } = key.type
  if (!curves.includes(curve)) return `${suite} takes no ${curve} key`
  if (signature.length === signatureLength) return undefined
  return `signature is ${signature.length} bytes, `
    + `expected ${signatureLength} under ${curve}`
}

// A verified entry under `key`, flagged against both pin
// sets. Only ever called once the signature verified;
// otherwise an attacker could control the URL the verifier
// fetches and trivially flag any entry as "pinned".
function verifiedEntry(
  base: Omit<ProofEntryResult, 'status'>,
  key: string,
  pinnedPlatformKeys: ReadonlyArray<string> | undefined,
  pinnedIssuerKeys: ReadonlyArray<string> | undefined
): ProofEntryResult {
  return {
    ...base,
    status: 'verified',
    keyMultibase: key,
    pinned: (pinnedPlatformKeys ?? []).includes(key),
    issuerPinned: (pinnedIssuerKeys ?? []).includes(key)
  }
}

// The first pinned key the signature verifies under, by its
// Multikey. A pin that cannot be imported, a check that
// throws and hashing that fails all count as no match; the
// document path reports such a failure.
async function pinVerifying(
  pins: ReadonlyArray<ResolvedMultikey>,
  curves: ReadonlyArray<KeyCurve>,
  verifies: (key: ProofKey) => Promise<boolean>
): Promise<string | undefined> {
  for (const pin of pins) {
    const ok = await proofKey(pin, curves).then(verifies).catch(() => false)
    if (ok) return pin.multibase
  }
  return undefined
}

type Verifier =
  (signature: Uint8Array, message: Uint8Array) => Promise<boolean>

// A key a proof is checked under: its Multikey, its row in
// the Multikey table (curve, hash, signature length) and a
// check on its curve.
interface ProofKey {
  readonly multibase: string
  readonly type: MultikeyType
  readonly verify: Verifier
}

// Imported keys by Multikey, for the page's lifetime: every
// entry of every version tries the same few pins, and the
// aliases of one key resolve to the same Multikey. A key is
// kept by its own bytes, so keeping it cannot change which
// key a proof is checked under.
const proofKeys = new Map<string, Promise<ProofKey>>()

// The key a Multikey names. A Multikey of no curve in the
// table names none; that is a key document error, the shape
// a cached copy from before a key change has, and the
// message names the curves the proof's suite takes.
async function proofKey(
  { multibase, bytes }: ResolvedMultikey, curves: ReadonlyArray<KeyCurve>
): Promise<ProofKey> {
  const type = multikeyType(bytes)
  if (!type) {
    const wanted = curves.join(' or ')
    throw keyDocumentError(`publicKeyMultibase holds no ${wanted} multikey`)
  }
  let key = proofKeys.get(multibase)
  if (!key) {
    key = keyVerifier(bytes, type)
      .then((verify) => ({ multibase, type, verify }))
    proofKeys.set(multibase, key)
  }
  return key
}

// The check for a key on its own curve: Ed25519 below,
// P-256 and P-384 through ./ecdsa, which hashes with the
// curve's hash.
async function keyVerifier(
  bytes: Uint8Array, type: MultikeyType
): Promise<Verifier> {
  if (type.curve === 'Ed25519') return ed25519Verifier(bytes.slice(2))
  const key = await importEcdsaPublicKey(bytes)
  return (signature, message) => verifyEcdsa(key, signature, message)
}

// The key a method's document names, read past every cache
// on request (see ./did-web, which keeps one read per
// document for the page).
async function methodKey(
  method: string, curves: ReadonlyArray<KeyCurve>, bypassCache = false
): Promise<ProofKey> {
  return proofKey(await resolveMultikey(method, { bypassCache }), curves)
}

// The key an entry's method resolves to. A document that
// carries no key for this method can be a cache answering
// from before the key was added, so it is worth one look past
// them. A host that did not answer at all is not: the retry
// would only spend a second timeout.
async function entryKey(
  method: string, curves: ReadonlyArray<KeyCurve>
): Promise<ProofKey> {
  try {
    return await methodKey(method, curves)
  } catch (err) {
    if (!isKeyDocumentError(err)) throw err
    const fresh = await freshKey(method, curves)
    if (!fresh) throw err
    return fresh
  }
}

// The key a method resolves to past every cache, or nothing
// when the origin cannot answer either. A key the origin
// withdraws is passed on, since that answer is final.
async function freshKey(
  method: string, curves: ReadonlyArray<KeyCurve>
): Promise<ProofKey | undefined> {
  try {
    const fresh = await methodKey(method, curves, true)
    warnKeyChangedPastCaches(method)
    return fresh
  } catch (err) {
    if (isKeyRefusedError(err)) throw err
    return undefined
  }
}

// Re-resolve a verificationMethod past every cache after a
// proof failed under what the caches served. Answers with
// the fresh key only when it differs from the one already
// tried: an identical key means the caches were honest and
// there is nothing new to verify against.
async function refetchedKey(
  method: string, tried: ProofKey, curves: ReadonlyArray<KeyCurve>
): Promise<ProofKey | undefined> {
  let fresh: ProofKey
  try {
    fresh = await methodKey(method, curves, true)
  } catch {
    return undefined
  }
  if (fresh.multibase === tried.multibase) return undefined
  warnKeyChangedPastCaches(method)
  return fresh
}

// Build a verify function for a raw Ed25519 public key.
// Native WebCrypto when the engine has Ed25519; otherwise a
// vendored pure-JS verifier (noble-ed25519), lazily imported
// so engines with native support never download it. This is
// what lets the chip verify on browsers older than the
// native-Ed25519 floor (Chrome 137 / Firefox 129 / Safari
// 17) instead of silently failing.
async function ed25519Verifier(rawKey: Uint8Array): Promise<Verifier> {
  if (await hasNativeEd25519()) {
    // Import as SPKI, not 'raw': Firefox rejects 'raw' for
    // Ed25519 public keys (accepts only 'spki'/'jwk'), and
    // 'raw' is not a spec-valid format for Ed25519 anyway.
    const key = await crypto.subtle.importKey(
      'spki', asBuffer(rawKeyToSpki(rawKey)), { name: 'Ed25519' },
      false, ['verify'],
    )
    return (sig, msg) => crypto.subtle.verify(
      { name: 'Ed25519' }, key, asBuffer(sig), asBuffer(msg),
    )
  }
  const ed = await import('./ed25519')
  // zip215: false picks the vendored library's strict
  // branch so edge-case signatures (small-order points,
  // non-canonical encodings) verify the same here as on
  // the WebCrypto path, which is strict RFC 8032.
  return (sig, msg) => ed.verifyAsync(sig, msg, rawKey, { zip215: false })
}

// Probe native WebCrypto Ed25519 once, with a known-good
// public key (RFC 8032 test vector) so the result reflects
// algorithm support, not the validity of any resolved key.
let nativeEd25519Probe: Promise<boolean> | null = null
function hasNativeEd25519(): Promise<boolean> {
  if (!nativeEd25519Probe) {
    nativeEd25519Probe = crypto.subtle.importKey(
      'spki', asBuffer(rawKeyToSpki(PROBE_PUBKEY)), { name: 'Ed25519' },
      false, ['verify'],
    ).then(() => true, () => false)
  }
  return nativeEd25519Probe
}

// Fixed 12-byte SubjectPublicKeyInfo DER header for an
// Ed25519 public key (AlgorithmIdentifier OID 1.3.101.112
// + BIT STRING tag), followed by the 32 raw key bytes.
const ED25519_SPKI_PREFIX = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
])
const PROBE_PUBKEY = hexToBytes(
  'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
)

function rawKeyToSpki(raw: Uint8Array): Uint8Array {
  const out = new Uint8Array(ED25519_SPKI_PREFIX.length + raw.length)
  out.set(ED25519_SPKI_PREFIX, 0)
  out.set(raw, ED25519_SPKI_PREFIX.length)
  return out
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}
