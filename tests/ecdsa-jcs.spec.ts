/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The W3C ecdsa-jcs-2019 suite beside eddsa-jcs-2022, on
 * every whole-document proof the viewer checks: the manifest,
 * the dynamic data, the events document and the legacy
 * snapshot proof sets.
 *
 * The interop pins are the worked examples of «Data
 * Integrity ECDSA Cryptosuites v1.0»
 * (https://www.w3.org/TR/vc-di-ecdsa/), appendix A.5
 * (Examples 49 to 59, P-256) and A.6 (Examples 60 to 70,
 * P-384): our pipeline lands on the published hashes and the
 * published signatures verify. The rest signs with keys made
 * here (WebCrypto), and its signer hashes with WebCrypto
 * directly, so a wrong hash choice in the module under test
 * cannot pass by agreeing with itself.
 */

import { describe, it, expect, afterEach, vi } from 'vitest'
import { canonicalize } from 'dpp-manifest'
import {
  encodeMultibaseBase58, decodeMultibaseBase58,
} from '../src/crypto/multibase'
import { importEcdsaPublicKey, verifyEcdsa } from '../src/crypto/ecdsa'
import { MULTIKEY_TYPES, type KeyCurve } from '../src/crypto/did-web'
import {
  ECDSA_JCS_2019, EDDSA_JCS_2022, jcsDigest, jcsSuiteCurves,
  proofConfig, unsecuredDocument, joinHashes,
} from '../src/crypto/eddsa-jcs'
import type {
  ProofEntryResult, SignatureResult, VerificationResult,
} from '../src/crypto/verify'
import type { ManifestSignature } from '../src/archive'
import {
  artefactSignatureAcceptable, verdictIdentity,
} from '../src/verifier-verdict'

afterEach(() => {
  vi.unstubAllGlobals()
})

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function fromHex(text: string): Uint8Array {
  return Uint8Array.from(text.match(/../g) ?? [], (b) => parseInt(b, 16))
}

// A fresh verifier module per test: its key and document
// caches live for the module's lifetime.
async function verifier(): Promise<typeof import('../src/crypto/verify')> {
  vi.resetModules()
  return import('../src/crypto/verify')
}

// ─── W3C vectors ─────────────────────────────────────

// Examples 50 and 61: the same credential on both curves.
const CREDENTIAL = {
  '@context': [
    'https://www.w3.org/ns/credentials/v2',
    'https://www.w3.org/ns/credentials/examples/v2'
  ],
  id: 'urn:uuid:58172aac-d8ba-11ed-83dd-0b3aef56cc33',
  type: ['VerifiableCredential', 'AlumniCredential'],
  name: 'Alumni Credential',
  description: 'A minimum viable example of an Alumni Credential.',
  issuer: 'https://vc.example/issuers/5678',
  validFrom: '2023-01-01T00:00:00Z',
  credentialSubject: {
    id: 'did:example:abcdefgh',
    alumniOf: 'The School of Examples'
  }
}

interface Vector {
  readonly appendix: string
  readonly curve: KeyCurve
  readonly key: string
  readonly documentHash: string
  readonly configHash: string
  readonly signature: string
  readonly proofValue: string
}

const VECTORS: ReadonlyArray<Vector> = [
  {
    // Examples 49, 52, 55, 57 and 58.
    appendix: 'A.5',
    curve: 'P-256',
    key: 'zDnaepBuvsQ8cpsWrVKw8fbpGpvPeNSjVPTWoq6cRqaYzBKVP',
    documentHash:
      '59b7cb6251b8991add1ce0bc83107e3db9dbbab5bd2c28f687db1a03abc92f19',
    configHash:
      'fe5799489119c7fe3c528715e72bd39d2ec6b4ab345978df32e9a9312648ec25',
    signature:
      'f15c3b599eb9b3cad05df9d8e8b39a70a86375833b53743c764ac0a88c4457d6'
      + '0707fd7d073e03d906130631d87803f80a9824dc9939632ba92d418181be9d16',
    proofValue:
      'z5ptCet75SaEgzG4v4zJhbJtfNi74Wv7Fq15hhKouJQQjEPQvPZKaYxcMXAMLPQS2'
      + 'FXrkCWokNJkFVkwxNzZfD5oT'
  },
  {
    // Examples 60, 63, 66, 68 and 69.
    appendix: 'A.6',
    curve: 'P-384',
    key: 'z82LkuBieyGShVBhvtE2zoiD6Kma4tJGFtkAhxR5pfkp5QPw4LutoYWhvQCnGjdVn1'
      + '4kujQ',
    documentHash:
      '3e0be671cc1881035d463158c80921973dab3534d4f8dfac'
      + 'f4ff2725a4115eb718e49d66de0e90e7365cd6062abf2259',
    configHash:
      '83e5057817abb0c6872eafeaba1a9e53893c58eeb7414fb6'
      + 'd8aa3fa8c7917f7ad4792890b257c598baa17f4fbe6d183c',
    signature:
      '8b7462ce62db0c8ff19878c4b3561c49eb71b4a743086b6d'
      + '5b0eda70ecf0afc5a03fd88eb207d66b262ed87fd200a4e8'
      + 'e62716e0b329c032b67726b4b0fc737a44c1cefdba2fdccb'
      + '3ece74cc5845aaa93374455a726f6ee4f5f30da9427f608a',
    proofValue:
      'zq3EuTeLiGurmB2JR5oL8oWEsT7u2tba4HT1oZbiMYWc5qzsoW2kLYcBcF4HM5vCp'
      + 'JyTkceULKrVXuJQkXeN5seL4uXrFNFRMm53GWy1Yrto8rTWxZi9DkNeWP7yUPs7E'
      + 'LAm'
  }
]

// Examples 53/64 without the copied @context, and 59/70's
// proof with it and the proofValue.
function vectorOptions(v: Vector) {
  return {
    type: 'DataIntegrityProof',
    cryptosuite: 'ecdsa-jcs-2019',
    created: '2023-02-24T23:36:38Z',
    verificationMethod: `did:key:${v.key}#${v.key}`,
    proofPurpose: 'assertionMethod'
  }
}

function vectorProof(v: Vector): ManifestSignature {
  return {
    ...vectorOptions(v),
    '@context': CREDENTIAL['@context'],
    proofValue: v.proofValue
  } as ManifestSignature
}

describe.each(VECTORS)(
  'ecdsa-jcs-2019, W3C vc-di-ecdsa appendix $appendix ($curve)',
  (v) => {
    const hash = MULTIKEY_TYPES[v.curve].hash

    it('hashes the unsecured credential with the curve\'s hash', async () => {
      const signed = { ...CREDENTIAL, proof: vectorProof(v) }
      const digest = await jcsDigest(unsecuredDocument(signed), hash)
      expect(hex(digest)).toBe(v.documentHash)
    })

    it('hashes the proof configuration with the curve\'s hash', async () => {
      const config = proofConfig(vectorOptions(v), CREDENTIAL['@context'])
      expect(hex(await jcsDigest(config, hash))).toBe(v.configHash)
    })

    it('verifies the published signature over the joined hashes', async () => {
      const hashData = joinHashes(
        fromHex(v.configHash), fromHex(v.documentHash)
      )
      const signature = decodeMultibaseBase58(v.proofValue)
      expect(hex(signature)).toBe(v.signature)

      const key = await importEcdsaPublicKey(decodeMultibaseBase58(v.key))
      expect(await verifyEcdsa(key, signature, hashData)).toBe(true)
    })

    it('verifies the signed credential under the vector key', async () => {
      const reads = serveDid({})
      const { verifyManifestSignature } = await verifier()
      const document = { ...CREDENTIAL, signature: vectorProof(v) }

      const entry = await verifyManifestSignature(document, [v.key])

      expect(reads).toEqual([])
      expect(entry).toMatchObject({
        status: 'verified', pinned: true, keyMultibase: v.key
      })
    })

    it('verifies the credential\'s proof as a proof set entry', async () => {
      serveDid({})
      const { verifySnapshot } = await verifier()
      const document = { ...CREDENTIAL, proof: [vectorProof(v)] }

      const result = await verifySnapshot(document, {
        pinnedIssuerKeys: [v.key]
      })

      expect(result.entries[0]).toMatchObject({
        status: 'verified', issuerPinned: true
      })
    })
  }
)

describe('jcsSuiteCurves', () => {
  it('pairs each JCS suite with the curves it signs on', () => {
    expect(jcsSuiteCurves(EDDSA_JCS_2022)).toEqual(['Ed25519'])
    expect(jcsSuiteCurves(ECDSA_JCS_2019)).toEqual(['P-256', 'P-384'])
  })

  it('knows no other suite', () => {
    expect(jcsSuiteCurves('ecdsa-sd-2023')).toBeUndefined()
    expect(jcsSuiteCurves('constructor')).toBeUndefined()
    expect(jcsSuiteCurves(undefined)).toBeUndefined()
  })
})

// ─── Signing here ────────────────────────────────────

const SUITES: Readonly<Record<KeyCurve, string>> = {
  'Ed25519': EDDSA_JCS_2022,
  'P-256': ECDSA_JCS_2019,
  'P-384': ECDSA_JCS_2019
}

interface Signer {
  readonly curve: KeyCurve
  readonly multibase: string
  sign(message: Uint8Array): Promise<Uint8Array>
}

function asBuffer(u: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(u.byteLength)
  new Uint8Array(out).set(u)
  return out
}

// A key on `curve` and its Multikey: the curve's prefix
// before the raw Ed25519 key or the compressed point.
async function makeSigner(curve: KeyCurve): Promise<Signer> {
  const { prefix, hash } = MULTIKEY_TYPES[curve]
  const algorithm = curve === 'Ed25519'
    ? { name: 'Ed25519' }
    : { name: 'ECDSA', namedCurve: curve }
  const pair = await crypto.subtle.generateKey(
    algorithm, true, ['sign', 'verify']
  ) as CryptoKeyPair
  const raw = new Uint8Array(
    await crypto.subtle.exportKey('raw', pair.publicKey)
  )
  const key = curve === 'Ed25519' ? raw : compress(raw)
  const params = curve === 'Ed25519' ? algorithm : { name: 'ECDSA', hash }
  return {
    curve,
    multibase: encodeMultibaseBase58(Uint8Array.from([...prefix, ...key])),
    sign: async (message) => new Uint8Array(
      await crypto.subtle.sign(params, pair.privateKey, asBuffer(message))
    )
  }
}

// The compressed point: the parity of Y as 0x02 or 0x03,
// then X.
function compress(point: Uint8Array): Uint8Array {
  const size = (point.length - 1) / 2
  const parity = (point[point.length - 1] & 1) === 1 ? 0x03 : 0x02
  return Uint8Array.from([parity, ...point.subarray(1, 1 + size)])
}

async function digest(hash: string, value: unknown): Promise<Uint8Array> {
  const bytes = new TextEncoder().encode(canonicalize(value))
  return new Uint8Array(await crypto.subtle.digest(hash, bytes))
}

// A JCS proof over `body` with the hash of the signer's
// curve. `options` overrides the suite or the method.
async function signProof(
  signer: Signer,
  body: Record<string, unknown>,
  options: Partial<ManifestSignature> = {}
): Promise<ManifestSignature> {
  const proof = {
    type: 'DataIntegrityProof',
    cryptosuite: SUITES[signer.curve],
    created: '2027-01-10T09:00:00Z',
    verificationMethod: OUR_METHOD,
    proofPurpose: 'assertionMethod',
    ...options
  }
  const hash = MULTIKEY_TYPES[signer.curve].hash
  const hashData = joinHashes(
    await digest(hash, proofConfig(proof, body['@context'])),
    await digest(hash, unsecuredDocument(body))
  )
  const proofValue = encodeMultibaseBase58(await signer.sign(hashData))
  return { ...proof, proofValue }
}

// ─── Key documents ───────────────────────────────────

const PLATFORM_DID = 'did:web:platform.example'
const DID_URL = 'https://platform.example/.well-known/did.json'
const OUR_METHOD = `${PLATFORM_DID}#key-5`
const OTHER_METHOD = `${PLATFORM_DID}#key-9`
const MANIFEST_URL = 'https://platform.example/dpp/acme-1/manifest.json'

// Serves the platform's DID document with each key under its
// fragment, every one an assertionMethod; any other URL is
// not found. Returns the URLs read.
function serveDid(keys: Readonly<Record<string, string>>): string[] {
  const reads: string[] = []
  const verificationMethod = Object.entries(keys).map(([fragment, key]) => ({
    id: `${PLATFORM_DID}#${fragment}`,
    type: 'Multikey',
    controller: PLATFORM_DID,
    publicKeyMultibase: key
  }))
  const doc = {
    id: PLATFORM_DID,
    verificationMethod,
    assertionMethod: verificationMethod.map((m) => m.id)
  }
  vi.stubGlobal('fetch', async (input: string | URL): Promise<Response> => {
    const url = String(input)
    reads.push(url)
    if (url.split('?')[0] !== DID_URL) {
      return new Response('not found', { status: 404 })
    }
    return new Response(JSON.stringify(doc), { status: 200 })
  })
  return reads
}

const MANIFEST = {
  '@context': ['https://transpareo.com/vocab/manifest/v1'],
  '@type': 'DppManifest',
  code: 'acme-1',
  platform: { '@type': 'Organization', name: 'Platform', did: PLATFORM_DID },
  currentVersion: 1,
  versions: [{ number: 1, url: 'v/1.json', hashValue: 'aa' }]
}

async function signedManifest(
  signer: Signer, options: Partial<ManifestSignature> = {}
): Promise<Record<string, unknown>> {
  return { ...MANIFEST, signature: await signProof(signer, MANIFEST, options) }
}

// A snapshot verdict whose one entry verified under a key on
// the platform's domain, under one of the page's pins or not.
function snapshotResult(pinned: boolean): VerificationResult {
  const entry: ProofEntryResult = {
    index: 0,
    verificationMethod: OUR_METHOD,
    status: 'verified',
    proofValue: 'z1',
    keyMultibase: 'zSnapshotKey',
    pinned,
    issuerPinned: false
  }
  return {
    entries: [entry],
    verdict: 'authentic',
    verifiedAuthorityCount: 2,
    totalEntryCount: 1,
    verifiedEntryCount: 1,
    mode: 'default'
  }
}

const CURVES: ReadonlyArray<KeyCurve> = ['Ed25519', 'P-256', 'P-384']

// ─── Whole documents ─────────────────────────────────

describe.each(CURVES)('a manifest signed on %s', (curve) => {
  it('verifies under our pinned key without a key read', async () => {
    const ours = await makeSigner(curve)
    const pins = [ours.multibase]
    const reads = serveDid({})
    const { verifyManifestSignature } = await verifier()

    const entry = await verifyManifestSignature(
      await signedManifest(ours), pins
    )

    expect(reads).toEqual([])
    expect(entry).toMatchObject({
      status: 'verified', pinned: true, keyMultibase: ours.multibase
    })
    expect(artefactSignatureAcceptable(entry, pins)).toBe(true)
    expect(verdictIdentity(
      snapshotResult(true), pins, entry, PLATFORM_DID, MANIFEST_URL
    )).toBe('pinned')
  })

  it('verifies through the DID document without pins', async () => {
    const ours = await makeSigner(curve)
    serveDid({ 'key-5': ours.multibase })
    const { verifyManifestSignature } = await verifier()

    const entry = await verifyManifestSignature(await signedManifest(ours))

    expect(entry).toMatchObject({ status: 'verified', pinned: false })
    expect(artefactSignatureAcceptable(entry, undefined)).toBe(true)
  })

  it('refuses a manifest changed after signing', async () => {
    const ours = await makeSigner(curve)
    serveDid({ 'key-5': ours.multibase })
    const { verifyManifestSignature } = await verifier()
    const manifest = { ...await signedManifest(ours), currentVersion: 2 }

    const entry = await verifyManifestSignature(manifest)

    expect(entry?.status).toBe('invalid')
    expect(entry?.reason).toMatch(/does not verify/)
  })

  it('reads the events document signature', async () => {
    const ours = await makeSigner(curve)
    const feed = { type: 'EPCISDocument', epcisBody: { eventList: [] } }
    const proof = await signProof(ours, feed)
    serveDid({})
    const { verifyManifestSignature } = await verifier()

    const entry = await verifyManifestSignature(
      { ...feed, 'transpareo:signature': proof }, [ours.multibase]
    )

    expect(entry).toMatchObject({ status: 'verified', pinned: true })
  })

  // A key the attacker controls verifies its own signature
  // perfectly; only the DID it lives under tells it from the
  // platform's. No key document is read for it, and a pin
  // that would verify it does not rescue it.
  it('fails a manifest whose signature key lives under another DID than platform.did', async () => {
    const other = await makeSigner(curve)
    const reads = serveDid({})
    const { verifyManifestSignature } = await verifier()
    const manifest = await signedManifest(
      other, { verificationMethod: 'did:web:attacker.example#key-1' }
    )

    const entry = await verifyManifestSignature(
      manifest, [other.multibase], PLATFORM_DID
    )

    expect(reads).toEqual([])
    expect(entry).toMatchObject({ status: 'invalid', pinned: false })
    expect(entry?.reason).toMatch(/did:web:attacker\.example/)
    expect(artefactSignatureAcceptable(entry, undefined)).toBe(false)
  })

  it('keeps a manifest whose key lives under platform.did', async () => {
    const ours = await makeSigner(curve)
    serveDid({ 'key-5': ours.multibase })
    const { verifyManifestSignature } = await verifier()

    const entry = await verifyManifestSignature(
      await signedManifest(ours), undefined, PLATFORM_DID
    )

    expect(entry).toMatchObject({ status: 'verified' })
  })

  it('fails a DID key when the manifest names no platform DID', async () => {
    const ours = await makeSigner(curve)
    serveDid({ 'key-5': ours.multibase })
    const { verifyManifestSignature } = await verifier()

    const entry = await verifyManifestSignature(
      await signedManifest(ours), undefined, ''
    )

    expect(entry?.status).toBe('invalid')
  })

  // The identity tier tells our own platform from any other
  // by the manifest signature: 'pinned' needs it verified
  // under a pin, so a key of someone else's earns 'bound' at
  // most, whatever the snapshot shows.
  it('earns bound and never pinned when another key signed it', async () => {
    const ours = await makeSigner('P-384')
    const other = await makeSigner(curve)
    const pins = [ours.multibase]
    serveDid({ 'key-5': ours.multibase, 'key-9': other.multibase })
    const { verifyManifestSignature } = await verifier()

    const entry = await verifyManifestSignature(
      await signedManifest(other, { verificationMethod: OTHER_METHOD }), pins
    )

    expect(entry).toMatchObject({
      status: 'verified', pinned: false, keyMultibase: other.multibase
    })
    expect(artefactSignatureAcceptable(entry, pins)).toBe(false)
    expect(verdictIdentity(
      snapshotResult(true), pins, entry, PLATFORM_DID, MANIFEST_URL
    )).toBe('bound')
  })
})

describe('a legacy snapshot proof set on ecdsa-jcs-2019', () => {
  it('verifies an issuer and a platform proof on either curve', async () => {
    const issuer = await makeSigner('P-384')
    const platform = await makeSigner('P-256')
    const body = { version: 1, publishedAt: '2027-01-10T09:00:00Z' }
    const proof = [
      await signProof(issuer, body, {
        verificationMethod: 'did:web:issuer.example#key-1'
      }),
      await signProof(platform, body)
    ]
    serveDid({ 'key-5': platform.multibase })
    const { verifySnapshot } = await verifier()

    const result = await verifySnapshot({ ...body, proof }, {
      pinnedIssuerKeys: [issuer.multibase]
    })

    expect(result.verdict).toBe('authentic')
    expect(result.entries[0].issuerPinned).toBe(true)
    expect(result.entries[1].keyMultibase).toBe(platform.multibase)
  })
})

// A lone snapshot reaches the proof-set verifier through the
// dispatch, which routes each proof by its own suite.
describe.each(['P-256', 'P-384'] as const)(
  'a lone snapshot signed in ecdsa-jcs-2019 on %s', (curve) => {
    async function signedSnapshot(): Promise<{
      doc: Record<string, unknown>, issuer: Signer
    }> {
      const issuer = await makeSigner(curve)
      const platform = await makeSigner(curve)
      const body = { version: 1, publishedAt: '2027-01-10T09:00:00Z' }
      const proof = [
        await signProof(issuer, body, {
          verificationMethod: 'did:web:issuer.example#key-1'
        }),
        await signProof(platform, body)
      ]
      serveDid({ 'key-5': platform.multibase })
      return { doc: { ...body, proof }, issuer }
    }

    async function dispatch(): Promise<
      typeof import('../src/crypto/dispatch')
    > {
      vi.resetModules()
      return import('../src/crypto/dispatch')
    }

    it('is routed to the proof-set verifier', async () => {
      const { doc, issuer } = await signedSnapshot()
      const { verifyDpp } = await dispatch()

      const v = await verifyDpp(doc, {
        verifyOptions: { pinnedIssuerKeys: [issuer.multibase] }
      })

      expect(v.cryptosuite).toBe(ECDSA_JCS_2019)
      expect(v.unchecked).toEqual([])
    })

    it('verifies both proofs on the flat result', async () => {
      const { doc, issuer } = await signedSnapshot()
      const { verifySnapshotAnySuite } = await dispatch()

      const result = await verifySnapshotAnySuite(doc, {
        pinnedIssuerKeys: [issuer.multibase]
      })

      expect(result.verdict).toBe('authentic')
      expect(result.unsupportedSuite).toBeUndefined()
      expect(result.entries.map((e) => e.status)).
        toEqual(['verified', 'verified'])
      expect(result.entries.map((e) => e.cryptosuite)).
        toEqual([ECDSA_JCS_2019, ECDSA_JCS_2019])
    })
  }
)

// ─── Suite and key ───────────────────────────────────

describe('a proof whose suite and key do not pair', () => {
  it('refuses an eddsa-jcs-2022 proof under a P-384 key', async () => {
    const p384 = await makeSigner('P-384')
    serveDid({ 'key-5': p384.multibase })
    const { verifyManifestSignature } = await verifier()

    const entry = await verifyManifestSignature(
      await signedManifest(p384, { cryptosuite: EDDSA_JCS_2022 }),
      [p384.multibase]
    )

    expect(entry?.status).toBe('invalid')
    expect(entry?.reason).toMatch(/expected 64/)
  })

  // A P-256 signature is 64 bytes like an Ed25519 one and
  // verifies under its key, so only the pairing refuses it.
  it('refuses an eddsa-jcs-2022 proof a P-256 key signed', async () => {
    const p256 = await makeSigner('P-256')
    serveDid({ 'key-5': p256.multibase })
    const { verifyManifestSignature } = await verifier()

    const entry = await verifyManifestSignature(
      await signedManifest(p256, { cryptosuite: EDDSA_JCS_2022 }),
      [p256.multibase]
    )

    expect(entry?.status).toBe('invalid')
    expect(entry?.reason).toBe('eddsa-jcs-2022 takes no P-256 key')
  })

  it('refuses an ecdsa-jcs-2019 proof under an Ed25519 key', async () => {
    const ed25519 = await makeSigner('Ed25519')
    serveDid({ 'key-5': ed25519.multibase })
    const { verifyManifestSignature } = await verifier()

    const entry = await verifyManifestSignature(
      await signedManifest(ed25519, { cryptosuite: ECDSA_JCS_2019 }),
      [ed25519.multibase]
    )

    expect(entry?.status).toBe('invalid')
    expect(entry?.reason).toBe('ecdsa-jcs-2019 takes no Ed25519 key')
  })

  it('refuses 64 signature bytes under a P-384 key', async () => {
    const p256 = await makeSigner('P-256')
    const p384 = await makeSigner('P-384')
    serveDid({ 'key-5': p384.multibase })
    const { verifyManifestSignature } = await verifier()

    const entry = await verifyManifestSignature(
      await signedManifest(p256), [p384.multibase]
    )

    expect(entry?.status).toBe('invalid')
    expect(entry?.reason).toBe('signature is 64 bytes, expected 96 under P-384')
  })

  it('refuses 96 signature bytes under a P-256 key', async () => {
    const p256 = await makeSigner('P-256')
    const p384 = await makeSigner('P-384')
    serveDid({ 'key-5': p256.multibase })
    const { verifyManifestSignature } = await verifier()

    const entry = await verifyManifestSignature(await signedManifest(p384))

    expect(entry?.status).toBe('invalid')
    expect(entry?.reason).toBe('signature is 96 bytes, expected 64 under P-256')
  })

  it('refuses a length neither curve takes', async () => {
    const p384 = await makeSigner('P-384')
    serveDid({ 'key-5': p384.multibase })
    const { verifyManifestSignature } = await verifier()
    const signed = await signedManifest(p384)
    const proof = signed.signature as ManifestSignature
    const short = encodeMultibaseBase58(
      decodeMultibaseBase58(proof.proofValue).subarray(0, 80)
    )

    const entry = await verifyManifestSignature({
      ...signed, signature: { ...proof, proofValue: short }
    })

    expect(entry?.status).toBe('invalid')
    expect(entry?.reason).toMatch(/80 bytes, expected 64 or 96/)
  })

  it('refuses a proof in a suite it does not know', async () => {
    const ours = await makeSigner('P-384')
    const reads = serveDid({ 'key-5': ours.multibase })
    const { verifyManifestSignature } = await verifier()

    const entry = await verifyManifestSignature(
      await signedManifest(ours, { cryptosuite: 'bbs-2023' }),
      [ours.multibase]
    )

    expect(reads).toEqual([])
    expect(entry?.status).toBe('invalid')
    expect(entry?.reason)
      .toBe('signature carries no eddsa-jcs-2022 or ecdsa-jcs-2019 proof')
  })
})

// ─── Signature as a set ──────────────────────────────

describe('a signature given as an array of proofs', () => {
  const UNKNOWN = {
    type: 'DataIntegrityProof',
    cryptosuite: 'mldsa-jcs-2099',
    created: '2027-01-10T09:00:00Z',
    verificationMethod: `${PLATFORM_DID}#key-pq`,
    proofPurpose: 'assertionMethod',
    proofValue: 'zNotChecked'
  }

  async function verifySet(
    proofs: ReadonlyArray<unknown>,
    pins: ReadonlyArray<string> | undefined,
    keys: Readonly<Record<string, string>> = {}
  ): Promise<SignatureResult | null> {
    serveDid(keys)
    const { verifyManifestSignature } = await verifier()
    return verifyManifestSignature({ ...MANIFEST, signature: proofs }, pins)
  }

  it('judges each proof by its own suite', async () => {
    const p384 = await makeSigner('P-384')
    const ed25519 = await makeSigner('Ed25519')
    const proofs = [
      await signProof(p384, MANIFEST),
      await signProof(ed25519, MANIFEST, { verificationMethod: OTHER_METHOD })
    ]
    const keys = { 'key-5': p384.multibase, 'key-9': ed25519.multibase }

    const entry = await verifySet(proofs, [p384.multibase], keys)

    expect(entry).toMatchObject({
      status: 'verified', pinned: true, keyMultibase: p384.multibase
    })
  })

  // The answer stands for the set; the details show each
  // proof under its own suite and key.
  it('keeps each checked proof\'s own result by its place', async () => {
    const p384 = await makeSigner('P-384')
    const ed25519 = await makeSigner('Ed25519')
    const proofs = [
      await signProof(p384, MANIFEST),
      UNKNOWN,
      await signProof(ed25519, MANIFEST, { verificationMethod: OTHER_METHOD })
    ]
    const keys = { 'key-5': p384.multibase, 'key-9': ed25519.multibase }

    const entry = await verifySet(proofs, [p384.multibase], keys)

    expect(entry?.proofs?.map((p) => [p.index, p.cryptosuite, p.keyMultibase]))
      .toEqual([
        [0, ECDSA_JCS_2019, p384.multibase],
        [2, EDDSA_JCS_2022, ed25519.multibase]
      ])
  })

  it('keeps the one proof of an object signature', async () => {
    const ours = await makeSigner('P-384')
    serveDid({})
    const { verifyManifestSignature } = await verifier()

    const entry = await verifyManifestSignature(
      await signedManifest(ours), [ours.multibase]
    )

    expect(entry?.proofs).toHaveLength(1)
    expect(entry?.proofs?.[0]).toMatchObject({
      index: 0, cryptosuite: ECDSA_JCS_2019, keyMultibase: ours.multibase
    })
  })

  it('leaves a proof in an unknown suite unchecked', async () => {
    const ours = await makeSigner('P-384')
    const proof = await signProof(ours, MANIFEST)

    for (const proofs of [[proof, UNKNOWN], [UNKNOWN, proof]]) {
      const entry = await verifySet(proofs, [ours.multibase])
      expect(entry).toMatchObject({ status: 'verified', pinned: true })
      expect(artefactSignatureAcceptable(entry, [ours.multibase])).toBe(true)
    }
  })

  it('needs one proof in a suite it checks', async () => {
    const ours = await makeSigner('P-384')

    for (const proofs of [[UNKNOWN], [], [null, 'z1']]) {
      const entry = await verifySet(proofs, [ours.multibase])
      expect(entry?.status).toBe('invalid')
      expect(artefactSignatureAcceptable(entry, undefined)).toBe(false)
    }
  })

  it('fails when a proof in a suite it checks fails', async () => {
    const ours = await makeSigner('P-384')
    const ed25519 = await makeSigner('Ed25519')
    const mislabelled = await signProof(ed25519, MANIFEST, {
      cryptosuite: ECDSA_JCS_2019, verificationMethod: OTHER_METHOD
    })
    const proofs = [await signProof(ours, MANIFEST), mislabelled]
    const keys = { 'key-9': ed25519.multibase }

    const entry = await verifySet(proofs, [ours.multibase], keys)

    expect(entry?.status).toBe('invalid')
    expect(entry?.index).toBe(1)
  })

  it('answers with the proof under a pin', async () => {
    const ours = await makeSigner('P-384')
    const other = await makeSigner('P-256')
    const proofs = [
      await signProof(other, MANIFEST, { verificationMethod: OTHER_METHOD }),
      await signProof(ours, MANIFEST)
    ]
    const keys = { 'key-9': other.multibase }

    const entry = await verifySet(proofs, [ours.multibase], keys)
    expect(entry).toMatchObject({ pinned: true, index: 1 })

    const alone = await verifySet(proofs.slice(0, 1), [ours.multibase], keys)
    expect(alone).toMatchObject({ status: 'verified', pinned: false })
    expect(artefactSignatureAcceptable(alone, [ours.multibase])).toBe(false)
  })

  it('tolerates an unreachable proof beside a verified one', async () => {
    const ours = await makeSigner('P-384')
    const gone = await makeSigner('P-256')
    const proofs = [
      await signProof(gone, MANIFEST, {
        verificationMethod: 'did:web:gone.example#key-1'
      }),
      await signProof(ours, MANIFEST)
    ]

    const entry = await verifySet(proofs, [ours.multibase])

    expect(entry).toMatchObject({ status: 'verified', pinned: true })
  })
})
