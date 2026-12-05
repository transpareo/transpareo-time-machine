/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * ecdsa-sd-2023 derived-proof verification (W3C Data
 * Integrity ECDSA Cryptosuites) on P-256 and P-384. A
 * derived proof reveals the mandatory statements plus
 * whichever selectively-disclosable statements a reader is
 * entitled to; this confirms every revealed statement was
 * signed by the issuer, without the withheld ones being
 * present.
 *
 * Algorithm (spec section "Verify Derived Proof"):
 *   1. proofValue: multibase 'u' base64url -> CBOR
 *      tag(0xd95d01) -> [ baseSignature, publicKey,
 *      signatures, labelMap, mandatoryIndexes ].
 *   2. Canonicalize the proof options, and the document
 *      with the label map restated, giving ordered N-Quads;
 *      split the document's into mandatory / non-mandatory
 *      by mandatoryIndexes.
 *   3. proofHash and mandatoryHash: the canonical proof
 *      options and the mandatory N-Quads, hashed with the
 *      issuer key's hash (SHA-256 on P-256, SHA-384 on
 *      P-384).
 *   4. Verify baseSignature over
 *      proofHash || publicKey || mandatoryHash against the
 *      issuer key; verify each non-mandatory N-Quad's
 *      signature against the proof-scoped publicKey.
 *
 * Each key's own Multikey prefix names its curve, and the
 * curve its hash and signature length. The proof-scoped key
 * is on the issuer's curve or on P-256, the curve the W3C
 * Recommendation fixes for it. The labels are HMAC digests
 * under the issuer's hash, as long as the proof hash.
 *
 * The issuer key is found by the caller (among the page's
 * pins, else from the proof's verificationMethod) and
 * passed in, so this module stays free of network and DID
 * plumbing. Steps 1 and 2 do not depend on that key, so a
 * caller trying several keys prepares the proof once
 * (prepareDerivedProof) and checks it per key
 * (verifyPreparedProof).
 */

import { decodeMultibaseBase64url, encodeBase64url } from './base64url'
import { decodeCbor, type CborValue } from './cbor'
import { importEcdsaPublicKey, verifyEcdsa } from './ecdsa'
import { multikeyType, type KeyCurve, type MultikeyType } from './did-web'
import { canonicalize, hashNQuads } from './rdfc'
import { DPP_CONTEXTS } from './dpp-contexts'
import { describeError } from '@/errors'

export const ECDSA_SD_2023 = 'ecdsa-sd-2023'

// The curves the suite signs on, with the issuer key and the
// proof-scoped key alike.
export const ECDSA_SD_CURVES: ReadonlyArray<KeyCurve> = ['P-256', 'P-384']

// CBOR tag prefix bytes 0xd9 0x5d 0x01 mark a derived
// proof value (0x5d01 is the tag number the decoder reads).
const DERIVED_TAG = 0x5d01

export interface DerivedProof {
  readonly baseSignature: Uint8Array
  readonly publicKey: Uint8Array
  readonly signatures: readonly Uint8Array[]
  readonly labelMap: ReadonlyMap<number, Uint8Array>
  readonly mandatoryIndexes: readonly number[]
}

export interface DerivedVerifyResult {
  readonly verified: boolean
  readonly reason?: string
  // The document with its proof block removed: exactly the
  // statements this derived view disclosed, all verified.
  readonly revealedDocument?: Record<string, unknown>
  readonly mandatoryCount: number
  readonly nonMandatoryCount: number
}

// Everything in a derived proof that does not depend on the
// issuer key: the parsed proof value and the canonical
// statements, split. The hashes follow the issuer key's
// curve, so a proof tried under several keys pays two
// digests and one signature check per key.
export interface PreparedDerivedProof {
  readonly derived: DerivedProof
  readonly proofConfig: readonly string[]
  readonly mandatory: readonly string[]
  readonly nonMandatory: readonly string[]
  readonly unsecured: Record<string, unknown>
}

// The type of a Multikey the suite signs with, read off the
// key's own prefix; none for any other key.
export function sdKeyType(bytes: Uint8Array): MultikeyType | undefined {
  const type = multikeyType(bytes)
  return type && ECDSA_SD_CURVES.includes(type.curve) ? type : undefined
}

export async function verifyDerivedProof(
  document: Record<string, unknown>,
  issuerPublicKey: Uint8Array,
): Promise<DerivedVerifyResult> {
  let prepared: PreparedDerivedProof
  try {
    prepared = await prepareDerivedProof(document)
  } catch (err) {
    return fail(describeError(err), 0, 0)
  }
  return verifyPreparedProof(prepared, issuerPublicKey)
}

// Throws on a document whose proof cannot be read or
// canonicalised; verifyDerivedProof turns that into a
// failed result.
export async function prepareDerivedProof(
  document: Record<string, unknown>
): Promise<PreparedDerivedProof> {
  const proof = requireProof(document)
  const derived = parseDerivedProofValue(requireString(proof.proofValue))
  const proofConfig = await canonicalize(
    proofOptions(proof, document), { contexts: DPP_CONTEXTS },
  )

  const unsecured = { ...document }
  delete unsecured.proof
  const nquads = await canonicalize(unsecured, {
    labelMap: restateLabelMap(derived.labelMap), contexts: DPP_CONTEXTS,
  })
  return {
    derived,
    proofConfig,
    ...split(nquads, derived.mandatoryIndexes),
    unsecured
  }
}

// Check a prepared proof under one issuer key. Never throws:
// a key that will not import fails like a wrong one.
export async function verifyPreparedProof(
  prepared: PreparedDerivedProof,
  issuerPublicKey: Uint8Array
): Promise<DerivedVerifyResult> {
  try {
    return await runVerify(prepared, issuerPublicKey)
  } catch (err) {
    const { mandatory, nonMandatory } = prepared
    return fail(describeError(err), mandatory.length, nonMandatory.length)
  }
}

async function runVerify(
  prepared: PreparedDerivedProof,
  issuerPublicKey: Uint8Array
): Promise<DerivedVerifyResult> {
  const { derived, mandatory, nonMandatory } = prepared
  const refuse = (reason: string): DerivedVerifyResult =>
    fail(reason, mandatory.length, nonMandatory.length)
  if (derived.signatures.length !== nonMandatory.length) {
    return refuse(
      `signature count ${derived.signatures.length} `
      + `does not match ${nonMandatory.length} disclosed statements`
    )
  }

  const issuer = requireKeyType(issuerPublicKey, 'issuer key')
  const scoped = requireKeyType(derived.publicKey, 'proof-scoped key')
  if (scoped.curve !== issuer.curve && scoped.curve !== 'P-256') {
    return refuse(
      `a ${scoped.curve} proof-scoped key under a ${issuer.curve} issuer key`
    )
  }

  // The HMAC behind each label takes the issuer's hash too,
  // so a label is as long as the proof hash.
  const proofHash = await hashNQuads(prepared.proofConfig, issuer.hash)
  const labels = [...derived.labelMap.values()]
  if (labels.some((label) => label.length !== proofHash.length)) {
    return refuse(
      `labels must be ${proofHash.length} bytes, a ${issuer.hash} digest`
    )
  }

  const mandatoryHash = await hashNQuads(mandatory, issuer.hash)
  const baseData = concat(proofHash, derived.publicKey, mandatoryHash)
  const issuerKey = await importEcdsaPublicKey(issuerPublicKey)
  if (!await verifyEcdsa(issuerKey, derived.baseSignature, baseData)) {
    return refuse('base signature does not verify against the issuer key')
  }

  const failed = await firstUnverified(derived, nonMandatory)
  if (failed >= 0) {
    return refuse(`disclosed statement ${failed} does not verify`)
  }
  return {
    verified: true,
    revealedDocument: prepared.unsecured,
    mandatoryCount: mandatory.length,
    nonMandatoryCount: nonMandatory.length,
  }
}

// The index of the first disclosed statement whose signature
// does not verify under the proof-scoped key, or -1.
async function firstUnverified(
  derived: DerivedProof, statements: readonly string[]
): Promise<number> {
  const key = await importEcdsaPublicKey(derived.publicKey)
  for (let i = 0; i < statements.length; i++) {
    const message = new TextEncoder().encode(statements[i])
    if (!await verifyEcdsa(key, derived.signatures[i], message)) return i
  }
  return -1
}

function requireKeyType(bytes: Uint8Array, name: string): MultikeyType {
  const type = sdKeyType(bytes)
  if (!type) throw new Error(`${name} is not a P-256 or P-384 Multikey`)
  return type
}

// Decode and structurally validate a derived proofValue. The
// lengths of signatures and labels depend on the keys'
// curves, so they are checked where the keys are known.
export function parseDerivedProofValue(proofValue: string): DerivedProof {
  const decoded = decodeCbor(decodeMultibaseBase64url(proofValue))
  const tag = asTag(decoded)
  if (tag.tag !== DERIVED_TAG) {
    throw new Error(`not a derived proof (tag 0x${tag.tag.toString(16)})`)
  }
  const parts = asArray(tag.value)
  if (parts.length !== 5) {
    throw new Error(`derived proof has ${parts.length} components, expected 5`)
  }
  return {
    baseSignature: asBytes(parts[0]),
    publicKey: asBytes(parts[1]),
    signatures: asArray(parts[2]).map(asBytes),
    labelMap: asIntByteMap(parts[3]),
    mandatoryIndexes: asArray(parts[4]).map(asIndex),
  }
}

// The proof options the proofHash is taken over: the proof
// block without its value, carrying the document context
// so the canonical form binds the same vocabulary.
function proofOptions(
  proof: Record<string, unknown>,
  document: Record<string, unknown>,
): Record<string, unknown> {
  const { proofValue: _drop, ...options } = proof
  return { '@context': document['@context'], ...options }
}

// Restate the compressed integer->bytes label map as the
// c14n-label -> HMAC-label map the canonicalizer applies:
// key 'c14n{k}', value 'u{base64url(v)}' (the exact label
// text the issuer canonicalized over).
function restateLabelMap(
  compressed: ReadonlyMap<number, Uint8Array>,
): Map<string, string> {
  const out = new Map<string, string>()
  for (const [k, v] of compressed) {
    out.set(`c14n${k}`, 'u' + encodeBase64url(v))
  }
  return out
}

function split(
  nquads: readonly string[], mandatoryIndexes: readonly number[],
): { mandatory: string[], nonMandatory: string[] } {
  const wanted = new Set<number>()
  for (const i of mandatoryIndexes) {
    if (i >= nquads.length) {
      throw new Error(`mandatory index ${i} out of range`)
    }
    if (wanted.has(i)) throw new Error(`duplicate mandatory index ${i}`)
    wanted.add(i)
  }
  const mandatory: string[] = []
  const nonMandatory: string[] = []
  for (let i = 0; i < nquads.length; i++) {
    (wanted.has(i) ? mandatory : nonMandatory).push(nquads[i])
  }
  return { mandatory, nonMandatory }
}

function requireProof(
  document: Record<string, unknown>,
): Record<string, unknown> {
  const proof = document.proof
  if (proof === null || typeof proof !== 'object' || Array.isArray(proof)) {
    throw new Error('document has no single proof block')
  }
  const p = proof as Record<string, unknown>
  if (p.type !== 'DataIntegrityProof') {
    throw new Error(`unexpected proof type ${String(p.type)}`)
  }
  if (p.cryptosuite !== ECDSA_SD_2023) {
    throw new Error(`unexpected cryptosuite ${String(p.cryptosuite)}`)
  }
  return p
}

function fail(
  reason: string, mandatoryCount: number, nonMandatoryCount: number,
): DerivedVerifyResult {
  return { verified: false, reason, mandatoryCount, nonMandatoryCount }
}

function concat(...parts: Uint8Array[]): Uint8Array {
  let total = 0
  for (const p of parts) total += p.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}

function asTag(value: CborValue): { tag: number, value: CborValue } {
  if (value !== null && typeof value === 'object' && 'tag' in value) {
    return value as { tag: number, value: CborValue }
  }
  throw new Error('proof value is not a CBOR tag')
}

function asArray(value: CborValue): readonly CborValue[] {
  if (Array.isArray(value)) return value
  throw new Error('expected a CBOR array')
}

function asBytes(value: CborValue): Uint8Array {
  if (value instanceof Uint8Array) return value
  throw new Error('expected a CBOR byte string')
}

function asIntByteMap(value: CborValue): Map<number, Uint8Array> {
  if (!(value instanceof Map)) throw new Error('expected a CBOR map')
  const out = new Map<number, Uint8Array>()
  for (const [k, v] of value) out.set(asIndex(k), asBytes(v))
  return out
}

function asIndex(value: CborValue): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error('expected a non-negative integer')
  }
  return value
}

function requireString(value: unknown): string {
  if (typeof value !== 'string') throw new Error('proofValue is not a string')
  return value
}
