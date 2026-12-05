// @vitest-environment happy-dom
/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The proof modal names, for every proof, the suite it was
 * judged under and the curve of the key it was checked
 * against: in each whole-document signature section and in
 * each authority row of the version checks. A proof in a
 * suite this build does not check is listed as not checked.
 *
 * The verdict never reads the curve: a passport signed on
 * P-256 earns the same chip as one signed on P-384, and only
 * these details tell the two apart.
 */

import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import * as host from '@/host'
import '@/components/dpp-verification-chip'
import {
  buildChainSection, buildSignatureSection, buildVersionRow,
} from '@/components/dpp-verification-modal'
import { verifyResult, versionStates } from '@/state'
import { verifySnapshotAnySuite } from '@/crypto/dispatch'
import { MULTIKEY_TYPES, type KeyCurve } from '@/crypto/did-web'
import { encodeMultibaseBase58 } from '@/crypto/multibase'
import type {
  ProofEntryResult, SignatureResult, VerificationResult,
} from '@/crypto/verify'
import type {
  DppManifest, ManifestSignature, VersionState,
} from '@/archive'
import type { DppSnapshot } from '@/types'
import {
  createSampleSigner, credentialOf, type Curve, type SampleSigner,
} from './helpers/sd-signer'

const VERSION = 2
const MANIFEST = { code: 'acme-1', currentVersion: VERSION } as
  unknown as DppManifest
const ISSUER_METHOD = 'https://ex.dpp/issuer#key-1'
const PLATFORM_METHOD = 'https://ex.dpp/platform#key-1'

// A Multikey on `curve`: its prefix before a point of the
// curve's length. The display reads the curve off the prefix.
function keyOn(curve: KeyCurve): string {
  const { prefix, length } = MULTIKEY_TYPES[curve]
  const bytes = new Uint8Array(length)
  bytes.set(prefix)
  return encodeMultibaseBase58(bytes)
}

function proofIn(suite: string, method: string): ManifestSignature {
  return {
    type: 'DataIntegrityProof',
    cryptosuite: suite,
    created: '2027-01-10T09:00:00Z',
    verificationMethod: method,
    proofPurpose: 'assertionMethod',
    proofValue: 'z1'
  }
}

function verifiedUnder(
  key: string, index: number, suite: string
): ProofEntryResult {
  return {
    index,
    verificationMethod: PLATFORM_METHOD,
    cryptosuite: suite,
    status: 'verified',
    proofValue: 'z1',
    keyMultibase: key,
    pinned: false,
    issuerPinned: false
  }
}

// The answer a signature of these checked proofs earns.
function answer(...proofs: ProofEntryResult[]): SignatureResult {
  return { ...proofs[0], proofs }
}

// What the Cryptosuite row of each proof in a section shows.
function suiteRows(section: HTMLElement): string[][] {
  return [...section.querySelectorAll('dt')]
    .filter((dt) => dt.textContent === 'Cryptosuite')
    .map((dt) => [...(dt.nextElementSibling?.children ?? [])]
      .map((child) => child.textContent ?? ''))
}

// What each row of the version checks shows after its name.
function rowDetails(section: HTMLElement): string[][] {
  return [...section.querySelectorAll('.proof-authority')]
    .map((row) => [...row.querySelectorAll(':scope > code, .proof-meta')]
      .map((child) => child.textContent ?? ''))
}

describe('a whole-document signature in the proof modal', () => {
  it('names the suite and curve of an Ed25519 proof', () => {
    const ed25519 = keyOn('Ed25519')
    const section = buildSignatureSection(
      proofIn('eddsa-jcs-2022', PLATFORM_METHOD),
      'cryptoProof.eventsSignature',
      answer(verifiedUnder(ed25519, 0, 'eddsa-jcs-2022')),
    )
    expect(suiteRows(section)).toEqual([['eddsa-jcs-2022', 'Ed25519']])
  })

  it('names the suite and curve of a P-384 manifest proof', () => {
    const p384 = keyOn('P-384')
    const section = buildSignatureSection(
      proofIn('ecdsa-jcs-2019', PLATFORM_METHOD),
      'cryptoProof.manifestSignature',
      answer(verifiedUnder(p384, 0, 'ecdsa-jcs-2019')),
    )
    expect(suiteRows(section)).toEqual([['ecdsa-jcs-2019', 'P-384']])
  })

  it('shows every proof of an array, one not checked', () => {
    const p384 = keyOn('P-384')
    const ed25519 = keyOn('Ed25519')
    const signature = [
      proofIn('ecdsa-jcs-2019', PLATFORM_METHOD),
      proofIn('mldsa-jcs-2099', 'https://ex.dpp/platform#key-pq'),
      proofIn('eddsa-jcs-2022', 'https://ex.dpp/platform#key-0'),
    ]
    const section = buildSignatureSection(
      signature, 'cryptoProof.manifestSignature', answer(
        verifiedUnder(p384, 0, 'ecdsa-jcs-2019'),
        verifiedUnder(ed25519, 2, 'eddsa-jcs-2022'),
      ),
    )

    expect(suiteRows(section)).toEqual([
      ['ecdsa-jcs-2019', 'P-384'],
      ['mldsa-jcs-2099', 'not checked'],
      ['eddsa-jcs-2022', 'Ed25519'],
    ])
    const methods = [...section.querySelectorAll('dd > code')]
      .map((c) => c.textContent)
      .filter((text) => text?.startsWith('https://'))
    expect(methods).toEqual(signature.map((p) => p.verificationMethod))
  })

  it('passes over a value in the array that is no proof', () => {
    const p384 = keyOn('P-384')
    const signature = [
      null, proofIn('ecdsa-jcs-2019', PLATFORM_METHOD),
    ] as unknown as ManifestSignature[]
    const section = buildSignatureSection(
      signature, 'cryptoProof.manifestSignature',
      answer(verifiedUnder(p384, 1, 'ecdsa-jcs-2019')),
    )
    expect(suiteRows(section)).toEqual([['ecdsa-jcs-2019', 'P-384']])
  })

  it('names the suite alone while the check is pending', () => {
    const section = buildSignatureSection(
      proofIn('ecdsa-jcs-2019', PLATFORM_METHOD),
      'cryptoProof.manifestSignature', 'pending',
    )
    expect(suiteRows(section)).toEqual([['ecdsa-jcs-2019']])
  })
})

// ─── Snapshot proofs ─────────────────────────────────

interface Signed {
  readonly doc: Record<string, unknown>
  readonly result: VerificationResult
}

const signers: Partial<Record<Curve, [SampleSigner, SampleSigner]>> = {}

beforeAll(async () => {
  for (const curve of ['P-256', 'P-384'] as const) {
    signers[curve] = [
      await createSampleSigner({ curve, method: ISSUER_METHOD }),
      await createSampleSigner({ curve, method: PLATFORM_METHOD }),
    ]
  }
})

// A credential both parties signed on `curve`, run through
// the dispatch the SPA runs, with any extra proofs added.
async function signedOn(
  curve: Curve, ...extra: Array<Record<string, unknown>>
): Promise<Signed> {
  const [issuer, platform] = signers[curve]!
  const signed = credentialOf(
    await issuer.makeDerived(['recycled']),
    await platform.makeDerived(['recycled']),
  )
  const doc = { ...signed, proof: [...signed.proof as unknown[], ...extra] }
  const result = await verifySnapshotAnySuite(doc, {
    resolveIssuerKey: (method) => {
      const key = method === PLATFORM_METHOD ? platform : issuer
      return Promise.resolve({
        multibase: encodeMultibaseBase58(key.issuer.multikey),
        bytes: key.issuer.multikey,
      })
    },
  })
  return { doc, result }
}

function verified(result: VerificationResult): VersionState {
  return { status: 'verified', result, chain: { status: 'ok' } }
}

beforeEach(() => {
  host.currentVersion.set(VERSION)
  host.snapshots.set({
    [VERSION]: {
      issuer: { name: 'Acme', did: 'did:web:ex.dpp' },
      platform: { name: 'Transpareo', did: 'did:web:transpareo.example' },
      proof: [{}, {}],
    } as unknown as DppSnapshot,
  })
  versionStates.set({})
})

describe('the snapshot proofs in the version checks', () => {
  it.each(['P-256', 'P-384'] as const)(
    'names the suite and curve of each credential proof on %s',
    async (curve) => {
      const { result } = await signedOn(curve)
      const section = buildChainSection(verified(result))
      expect(rowDetails(section)).toEqual([
        ['ecdsa-sd-2023', curve], ['ecdsa-sd-2023', curve],
      ])
    },
  )

  it('lists a proof in an unknown suite as not checked', async () => {
    const foreign = {
      type: 'DataIntegrityProof',
      cryptosuite: 'future-suite-2030',
      verificationMethod: 'https://ex.dpp/platform#key-9',
      proofValue: 'z1',
    }
    const { result } = await signedOn('P-384', foreign)
    const section = buildChainSection(verified(result))

    expect(rowDetails(section)).toEqual([
      ['ecdsa-sd-2023', 'P-384'],
      ['ecdsa-sd-2023', 'P-384'],
      ['future-suite-2030', 'not checked'],
    ])
    const last = [...section.querySelectorAll('.proof-authority')].at(-1)
    expect(last?.querySelector('.col-authority-unknown')).not.toBeNull()
    expect(last?.querySelector('a')?.getAttribute('href')).
      toBe('https://ex.dpp/platform#key-9')
  })
})

describe('a P-256 and a P-384 passport', () => {
  // The chip as a visitor sees it once the version's state
  // landed.
  function chipFor(state: VersionState): string {
    versionStates.set({ [VERSION]: state })
    const chip = document.createElement('dpp-verification-chip')
    document.body.replaceChildren(chip)
    const button = chip.querySelector('.chip')
    return `${button?.className} ${button?.textContent?.trim()}`
  }

  it('earn the same chip and verdict, and differ in the curve', async () => {
    const older = verified((await signedOn('P-256')).result)
    const newer = verified((await signedOn('P-384')).result)

    expect(older.status === 'verified' && older.result.verdict).
      toBe('authentic')
    expect(newer.status === 'verified' && newer.result.verdict).
      toBe('authentic')

    const olderChip = chipFor(older)
    expect(verifyResult()).toBe('verified')
    expect(chipFor(newer)).toBe(olderChip)
    expect(verifyResult()).toBe('verified')

    const cells = (s: VersionState): string =>
      buildVersionRow(VERSION, s, MANIFEST).innerHTML
    expect(cells(newer)).toBe(cells(older))

    const chain = (s: VersionState): string => buildChainSection(s)
      .innerHTML.replaceAll('P-384', 'P-256')
    expect(chain(newer)).toBe(chain(older))
    expect(buildChainSection(newer).innerHTML).toContain('P-384')
  })
})
