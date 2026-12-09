/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The proof of a DPP Manifest, judged by the dpp-manifest
 * package and answered in the shape every other
 * whole-document signature here takes (SignatureResult), so
 * the verdict gates, the identity tier and the proof modal
 * read it as they read the rest.
 *
 * The package decides each proof: the ecdsa-jcs-2019 check,
 * the key from the signer's did:web document (read through
 * did-web.ts, cached with the other key documents), and the
 * binding of every DID key to the manifest's signer. The
 * build's pinned platform keys apply to every signer, as on
 * any other artefact. Two further readings stay here:
 *
 *   - a proof the pins rule out is judged again without
 *     them, so the modal can say it verified under a key
 *     other than the pinned one, as the pinned gate expects;
 *   - a key or signature failure is judged again on key
 *     documents read past every cache, where a copy from
 *     before a key rotation would otherwise fail it.
 */

import {
  verifyManifest, type DppManifest as Document, type ProofFailure,
  type ProofResult, type VerifyResult
} from 'dpp-manifest'
import {
  readDidDocument, resolveMultikey, warnKeyChangedPastCaches
} from '@/crypto/did-web'
import {
  setAnswer, type ProofEntryResult, type SignatureResult
} from '@/crypto/verify'

interface Proof {
  readonly cryptosuite?: string
  readonly verificationMethod?: string
  readonly proofValue?: string
}

// The failures a read past the caches could overturn.
const REREAD: ReadonlyArray<ProofFailure> = ['key', 'signature']

const SUITE = 'ecdsa-jcs-2019'

// Null for an unsigned manifest, as for any unsigned
// document.
export async function verifyDppManifestProof(
  doc: Document, pins: ReadonlyArray<string> = []
): Promise<SignatureResult | null> {
  if (doc.proof === undefined) return null
  const proofs = [doc.proof].flat() as ReadonlyArray<Proof>
  const answer = await judgedPastCaches(doc, pins, proofs)
  const unpinned = answer.some((r) => r.status === 'not-pinned')
    ? await judgedPastCaches(doc, [], proofs)
    : []
  const results = await Promise.all(answer.map((result, index) =>
    entryOf(result.status === 'not-pinned' ? unpinned[index] : result,
      proofs[index], index, doc, pins)))
  const checked = results.filter((r): r is ProofEntryResult => !!r)
  if (checked.length === 0) return unchecked()
  return { ...setAnswer(checked), proofs: checked }
}

// The package's answer, taken again on documents read past
// the caches where a proof failed on its key or signature.
async function judgedPastCaches(
  doc: Document, pins: ReadonlyArray<string>, proofs: ReadonlyArray<Proof>
): Promise<ReadonlyArray<ProofResult>> {
  const first = proofsOf(await judged(doc, pins, false))
  const stale = first.some((r) => r.status === 'invalid'
    && REREAD.includes(r.reason))
  if (!stale) return first
  const fresh = proofsOf(await judged(doc, pins, true))
  fresh.forEach((r, index) => {
    if (r.status === first[index].status) return
    warnKeyChangedPastCaches(proofs[index].verificationMethod ?? '')
  })
  return fresh
}

function judged(
  doc: Document, pins: ReadonlyArray<string>, bypassCache: boolean
): Promise<VerifyResult> {
  return verifyManifest(doc, {
    pins: pins.length ? [...pins] : undefined,
    resolver: (did) => readDidDocument(did, bypassCache)
  })
}

// A document that breaks a rule was refused when it was read,
// so an answer without proofs is a fault of this build.
function proofsOf(result: VerifyResult): ReadonlyArray<ProofResult> {
  if ('errors' in result) {
    throw new Error(`manifest breaks the rules: ${result.errors.join(', ')}`)
  }
  return result.proofs
}

// One proof's entry; undefined for a proof in a suite the
// package does not check, which counts neither way.
async function entryOf(
  result: ProofResult, proof: Proof, index: number, doc: Document,
  pins: ReadonlyArray<string>
): Promise<ProofEntryResult | undefined> {
  if (result.status === 'not-checked') return undefined
  const base = {
    index,
    verificationMethod: proof.verificationMethod ?? '',
    cryptosuite: proof.cryptosuite,
    proofValue: proof.proofValue ?? '',
    issuerPinned: false
  }
  if (result.status === 'verified') {
    const pinned = result.binding === 'pinned'
    const keyMultibase = pinned
      ? await pinOf(doc, index, pins)
      : await keyOf(base.verificationMethod)
    return { ...base, status: 'verified', pinned, keyMultibase }
  }
  if (result.status === 'invalid') {
    const reason = reasonOf(result.reason, base.verificationMethod, doc)
    return { ...base, status: 'invalid', pinned: false, reason }
  }
  return { ...base, status: 'unreachable', pinned: false }
}

// The key a proof verified under, for the curve the proof
// modal names. The document is already cached by then.
async function keyOf(method: string): Promise<string | undefined> {
  if (!method.startsWith('did:web:')) return undefined
  return resolveMultikey(method)
    .then((key) => key.multibase)
    .catch(() => undefined)
}

// The pin a proof verified under: the one pin, or the first
// of several that the proof holds under alone.
async function pinOf(
  doc: Document, index: number, pins: ReadonlyArray<string>
): Promise<string | undefined> {
  if (pins.length === 1) return pins[0]
  for (const pin of pins) {
    const answer = proofsOf(await judged(doc, [pin], false))[index]
    if (answer?.status === 'verified') return pin
  }
  return undefined
}

function reasonOf(
  failure: ProofFailure, method: string, doc: Document
): string {
  if (failure === 'signer-binding') {
    const did = method.split('#')[0]
    const signer = doc.signer?.id ?? 'DID'
    return `signed under ${did}, outside the signer's ${signer}`
  }
  return REASONS[failure]
}

const REASONS: Readonly<Record<ProofFailure, string>> = {
  'proof-context': 'proof @context differs from the manifest\'s',
  'proof-purpose': 'proof purpose is not assertionMethod',
  'created': 'proof was created before the manifest\'s asOf',
  'key': 'key is no usable assertion key of the signer',
  'key-curve': `key is on no curve ${SUITE} signs with`,
  'signature-length': 'signature has the wrong length',
  'signature': 'signature does not verify',
  'signer-binding': 'signed under another DID than the signer'
}

function unchecked(): SignatureResult {
  return {
    index: 0,
    verificationMethod: '',
    status: 'invalid',
    proofValue: '',
    pinned: false,
    issuerPinned: false,
    reason: `signature carries no ${SUITE} proof`,
    proofs: []
  }
}
