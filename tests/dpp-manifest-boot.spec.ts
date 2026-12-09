/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Booting from a DPP Manifest (https://w3id.org/dpp-manifest/v1).
 * The fixture is written with the package's own writer: each
 * version's digest is computed from the bytes served for it,
 * and the manifest is signed with ecdsa-jcs-2019 under a key
 * of the signer's did:web document.
 *
 * Every version's bytes are checked against the manifest's
 * digest before they are decoded. A version is cached under
 * the entry the manifest lists it at, whatever the bytes
 * claim about themselves.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'

vi.mock('@/crypto/dispatch', () => ({
  verifySnapshotAnySuite: vi.fn()
}))

import {
  buildManifest, didDocument, generateKey, publicMultikey, signManifest,
  type NewEntry, type SigningKey
} from 'dpp-manifest/sign'
import { digestOf, type DppManifest as Document } from 'dpp-manifest'
import { verifySnapshotAnySuite } from '@/crypto/dispatch'
import { hexChainHashOfSnapshot } from '@/crypto/chain-hash'
import { forgetKeyDocuments } from '@/crypto/did-web'
import type { VerificationResult } from '@/crypto/verify'
import type { SignedSnapshot } from '@/archive'
import * as host from '@/host'
import { ensureVersionLoaded, resetVerifyCaches } from '@/actions'
import { manifestProofState, versionStates } from '@/state'
import { TRANSPAREO_EXTENSION } from '@/transpareo-extension'

const PLATFORM_DID = 'did:web:platform.example'
const METHOD = `${PLATFORM_DID}#key-1`
const ORIGIN = 'https://cdn.example/acme/dpp/acme-1'
const MANIFEST_URL = `${ORIGIN}/dpp-manifest.json`
const DID_URL = 'https://platform.example/.well-known/did.json'

const AUTHENTIC: VerificationResult = {
  entries: [], verdict: 'authentic', verifiedAuthorityCount: 2,
  totalEntryCount: 2, verifiedEntryCount: 2, mode: 'default'
}

const encoder = new TextEncoder()

let key: SigningKey
let didDoc: object
let bodies: Uint8Array[]

// Three versions, each naming its prior's chain hash as the
// platform writes them.
async function snapshots(): Promise<Uint8Array[]> {
  const out: Uint8Array[] = []
  let prior: string | undefined
  for (const version of [1, 2, 3]) {
    const body: Record<string, unknown> = {
      version,
      publishedAt: `2027-0${version}-01T00:00:00Z`,
      passportAlias: `acme-1-v${version}`,
      issuer: { name: 'Acme', did: 'did:web:acme.example' },
      platform: { name: 'Transpareo', did: PLATFORM_DID },
      product: { name: { en: `Pulse v${version}` } },
      ...(prior ? { priorVersionHash: prior } : {}),
      proof: [{ type: 'DataIntegrityProof' }]
    }
    prior = await hexChainHashOfSnapshot(body as unknown as SignedSnapshot)
    out.push(encoder.encode(JSON.stringify(body)))
  }
  return out
}

function entryFor(version: number): NewEntry {
  return {
    id: String(version),
    validFrom: `2027-0${version}-01T00:00:00Z`,
    representations: [{
      url: `v/${version}.json`,
      mediaType: 'application/ld+json',
      bytes: bodies[version - 1]
    }]
  }
}

async function manifestDoc(
  extra: Partial<Document> = {}
): Promise<Document> {
  const doc = await buildManifest({
    digitalProductPassportId: 'https://acme.example/dpp/acme-1',
    uniqueProductIdentifier: 'https://id.example/01/09521234543213',
    asOf: '2027-04-01T00:00:00Z',
    coverage: { complete: true },
    versions: [1, 2, 3].map(entryFor),
    signer: { id: PLATFORM_DID, name: 'Transpareo' },
    extensions: {
      [TRANSPAREO_EXTENSION]: {
        code: 'acme-1',
        issuer: { name: 'Acme', did: 'did:web:acme.example' },
        availableLocales: ['en', 'de']
      }
    },
    ...extra
  })
  return signManifest(doc, {
    key, verificationMethod: METHOD, created: '2027-04-01T00:00:05Z'
  })
}

interface Served {
  manifest: unknown
  versions?: Record<number, Uint8Array>
  stale?: Record<number, Uint8Array>
}

interface Call {
  readonly url: string
  readonly cache?: RequestCache
}

// The origin, plus an HTTP cache that answers a default read
// of a version from `stale` when it holds one.
function serve(served: Served): Call[] {
  const calls: Call[] = []
  vi.stubGlobal('fetch', async (
    input: string | URL, init?: RequestInit
  ): Promise<Response> => {
    const url = String(input)
    calls.push({ url, cache: init?.cache })
    if (url === MANIFEST_URL) return bytesOf(served.manifest)
    if (url.startsWith(DID_URL)) return bytesOf(didDoc)
    const version = Number(/\/v\/(\d+)(?:-[0-9a-f]+)?\.json$/.exec(url)?.[1])
    const stale = init?.cache === 'reload' ? undefined : served.stale?.[version]
    const body = stale ?? (served.versions ?? {})[version]
      ?? bodies[version - 1]
    if (!body) return new Response('not found', { status: 404 })
    return new Response(body as BodyInit, { status: 200 })
  })
  return calls
}

function bytesOf(value: unknown): Response {
  const body = value instanceof Uint8Array
    ? value
    : encoder.encode(JSON.stringify(value))
  return new Response(body as BodyInit, { status: 200 })
}

async function settled(version: number): Promise<{
  status: string
  reason?: string
}> {
  ensureVersionLoaded(version)
  await vi.waitFor(() => {
    expect(versionStates.peek()[version]?.status).not.toBe('pending')
  })
  return versionStates.peek()[version] as { status: string, reason?: string }
}

beforeAll(async () => {
  key = await generateKey('P-384')
  didDoc = didDocument({
    did: PLATFORM_DID,
    keys: [{ id: METHOD, publicKeyMultibase: await publicMultikey(key) }]
  })
  bodies = await snapshots()
})

beforeEach(() => {
  vi.stubGlobal('window', { location: { href: 'https://page.example/' } })
  forgetKeyDocuments()
  resetVerifyCaches()
  versionStates.set({})
  vi.mocked(verifySnapshotAnySuite).mockResolvedValue(AUTHENTIC)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.mocked(verifySnapshotAnySuite).mockReset()
})

describe('a passport published as a DPP Manifest', () => {
  it('boots from a DPP Manifest fixture and verifies every version by digest', async () => {
    serve({ manifest: await manifestDoc() })

    await host.bootFrom(MANIFEST_URL)

    expect(host.loadError.peek()).toBeNull()
    expect(host.loadState.peek()).toBe('ready')
    expect(host.currentVersion.peek()).toBe(3)
    for (const version of [1, 2, 3]) {
      expect(await settled(version)).toMatchObject({ status: 'verified' })
    }
    expect(manifestProofState.peek()).toMatchObject({ status: 'verified' })
  })

  it('reads the passport fields the manifest and its extension carry', async () => {
    serve({ manifest: await manifestDoc() })

    await host.bootFrom(MANIFEST_URL)

    const m = host.manifest.peek()
    expect(m).toMatchObject({
      format: 'dpp-manifest',
      code: 'acme-1',
      currentVersion: 3,
      availableLocales: ['en', 'de'],
      issuer: { name: 'Acme', did: 'did:web:acme.example' },
      platform: { name: 'Transpareo', did: PLATFORM_DID }
    })
    expect(m?.versions.map((v) => [v.number, v.id, v.url])).toEqual([
      [1, '1', 'v/1.json'], [2, '2', 'v/2.json'], [3, '3', 'v/3.json']
    ])
  })

  it('fails a version whose bytes miss the digest, past the cache too', async () => {
    const forged = encoder.encode(
      new TextDecoder().decode(bodies[1]).replace('Pulse v2', 'Pulse v9')
    )
    serve({ manifest: await manifestDoc(), versions: { 2: forged } })
    await host.bootFrom(MANIFEST_URL)

    const state = await settled(2)

    expect(state.status).toBe('failed')
    expect(state.reason).toMatch(/v2 bytes do not match the manifest/)
  })

  it('reads a version past the HTTP cache when the cached bytes miss', async () => {
    const old = encoder.encode(
      new TextDecoder().decode(bodies[1]).replace('Pulse v2', 'Pulse old')
    )
    const calls = serve({ manifest: await manifestDoc(), stale: { 2: old } })
    await host.bootFrom(MANIFEST_URL)

    expect(await settled(2)).toMatchObject({ status: 'verified' })
    expect(calls.filter((c) => c.url.endsWith('/v/2.json'))
      .map((c) => c.cache)).toEqual(['default', 'reload'])
  })

  it('fails the boot when the current version misses its digest', async () => {
    const forged = encoder.encode(
      new TextDecoder().decode(bodies[2]).replace('Pulse v3', 'Pulse v9')
    )
    serve({ manifest: await manifestDoc(), versions: { 3: forged } })

    await host.bootFrom(MANIFEST_URL)

    expect(host.loadState.peek()).toBe('error')
    expect(host.loadError.peek()).toMatch(/v3 bytes do not match/)
  })

  it('keeps a version under its entry, whatever its bytes say', async () => {
    const body = JSON.parse(new TextDecoder().decode(bodies[0]))
    bodies[0] = encoder.encode(JSON.stringify({ ...body, version: 7 }))
    try {
      serve({ manifest: await manifestDoc() })
      await host.bootFrom(MANIFEST_URL)

      await settled(1)

      expect(Object.keys(host.rawSnapshots.peek())).toContain('1')
      expect(Object.keys(host.rawSnapshots.peek())).not.toContain('7')
    } finally {
      bodies = await snapshots()
    }
  })

  it('fails every version when the manifest proof does not hold', async () => {
    const doc = await manifestDoc()
    const tampered = { ...doc, asOf: '2027-04-02T00:00:00Z' }
    serve({ manifest: tampered })
    await host.bootFrom(MANIFEST_URL)

    const state = await settled(3)

    expect(state.status).toBe('failed')
    expect(manifestProofState.peek()).toMatchObject({ status: 'invalid' })
  })

  it('refuses a manifest of another major edition', async () => {
    const doc = await manifestDoc()
    const next = {
      ...doc, '@context': ['https://w3id.org/dpp-manifest/v2']
    }
    serve({ manifest: next })

    await host.bootFrom(MANIFEST_URL)

    expect(host.loadState.peek()).toBe('error')
    expect(host.loadError.peek()).
      toContain('https://w3id.org/dpp-manifest/v2')
  })

  it('refuses a manifest the specification rules out', async () => {
    const doc = await manifestDoc()
    const versions = [...doc.versions].reverse()
    serve({ manifest: { ...doc, versions } })

    await host.bootFrom(MANIFEST_URL)

    expect(host.loadState.peek()).toBe('error')
    expect(host.loadError.peek()).toContain('order')
  })

  it('refuses a manifest that is no strict I-JSON', async () => {
    const text = JSON.stringify(await manifestDoc())
    const twice = text.replace('{', '{"asOf":"2027-01-01T00:00:00Z",')
    serve({ manifest: encoder.encode(twice) })

    await host.bootFrom(MANIFEST_URL)

    expect(host.loadState.peek()).toBe('error')
    expect(host.loadError.peek()).toContain('duplicate-member')
  })
})

// The document the platform's builder writes: entries in the
// order their versions applied (here 1, 3, 2), named by
// number, each with a root path, the digest of the gunzipped
// bytes and their size; the platform as signer; Transpareo's
// own members in its extension.
async function platformDoc(
  extra: Record<string, unknown> = {}
): Promise<Document> {
  const order = [1, 3, 2]
  const versions = await Promise.all(order.map(async (n, place) => ({
    id: String(n),
    label: String(n),
    validFrom: `2027-0${place + 1}-01T00:00:00Z`,
    representations: [{
      url: `/acme/dpp/acme-1/v/${n}-a1b2.json`,
      mediaType: 'application/ld+json',
      digestSRI: await digestOf(bodies[n - 1]),
      size: bodies[n - 1].length
    }],
    extensions: {
      [TRANSPAREO_EXTENSION]: {
        reason: 'initial', vaultHash: 'abc', registeredAt: null
      }
    }
  })))
  const doc = {
    '@context': ['https://w3id.org/dpp-manifest/v1'],
    type: 'DppManifest',
    digitalProductPassportId: 'urn:uuid:7d1f0c2e-0000-4000-8000-000000000001',
    uniqueProductIdentifier: 'https://id.example/01/2',
    granularity: 'item',
    asOf: '2027-04-01T00:00:00Z',
    coverage: { complete: true },
    versions,
    signer: {
      id: PLATFORM_DID, name: 'Transpareo', role: 'main-service-provider'
    },
    extensions: {
      [TRANSPAREO_EXTENSION]: {
        code: 'acme-1',
        issuer: { name: 'Acme', did: 'did:web:acme.example' },
        availableLocales: ['en', 'de'],
        epcisUrl: '/acme/dpp/acme-1/events.json',
        lastUpdate: '2027-03-01T00:00:00Z',
        registryIdentifier: 'EU-REG-42'
      }
    },
    ...extra
  } as unknown as Document
  return signManifest(doc, {
    key, verificationMethod: METHOD, created: '2027-04-01T00:00:05Z'
  })
}

describe('the DPP Manifest the platform publishes', () => {
  it('boots it and numbers each version by its id', async () => {
    serve({ manifest: await platformDoc() })

    await host.bootFrom(MANIFEST_URL)

    expect(host.loadError.peek()).toBeNull()
    const m = host.manifest.peek()
    expect(m?.versions.map((v) => v.number)).toEqual([1, 3, 2])
    expect(m?.code).toBe('acme-1')
    expect(m?.epcisUrl).toBe('/acme/dpp/acme-1/events.json')
    expect(host.currentVersion.peek()).toBe(2)
    for (const version of [1, 2, 3]) {
      expect(await settled(version)).toMatchObject({ status: 'verified' })
    }
    expect(manifestProofState.peek()).toMatchObject({ status: 'verified' })
  })

  it('reads the withdrawal and the successor', async () => {
    const successor = { code: 'acme-2', uuid: 'u-2', url: 'https://acme.example/p/2' }
    const doc = await platformDoc({
      withdrawn: { at: '2027-03-15T00:00:00Z', reason: 'recalled' },
      replacedBy: ['urn:uuid:u-2'],
      extensions: {
        [TRANSPAREO_EXTENSION]: { code: 'acme-1', supersededBy: successor }
      }
    })
    serve({ manifest: doc })

    await host.bootFrom(MANIFEST_URL)

    expect(host.manifest.peek()).toMatchObject({
      voidedAt: '2027-03-15T00:00:00Z',
      voidedReason: 'recalled',
      supersededBy: successor
    })
  })

  it('still boots a static archive that names manifest.json', async () => {
    const legacy = {
      '@type': 'DppManifest', code: 'acme-1', currentVersion: 1,
      versions: [{ number: 1, url: 'v/1.json', publishedAt: null }]
    }
    const archived = `${ORIGIN}/manifest.json`
    vi.stubGlobal('fetch', async (input: string | URL) => String(input)
      === archived ? bytesOf(legacy) : bytesOf(JSON.parse(
      new TextDecoder().decode(bodies[0]))))

    await host.bootFrom(archived)

    expect(host.loadError.peek()).toBeNull()
    expect(host.manifest.peek()?.format).toBeUndefined()
    expect(host.currentVersion.peek()).toBe(1)
  })
})

describe('the operator preview of a draft', () => {
  const DRAFT_URL = 'https://app.example/dpp/acme-1/preview/snapshot.json'

  // The preview is unsigned and names the draft in the
  // extension; its snapshot comes live, with no digest.
  function previewDoc(
    versions: unknown[], preview?: unknown
  ): Record<string, unknown> {
    return {
      '@context': ['https://w3id.org/dpp-manifest/v1'],
      type: 'DppManifest',
      digitalProductPassportId: 'urn:uuid:7d1f0c2e-0000-4000-8000-000000000001',
      uniqueProductIdentifier: 'https://id.example/01/2',
      asOf: '2027-04-01T00:00:00Z',
      coverage: { complete: true },
      versions,
      signer: {
        id: PLATFORM_DID, name: 'Transpareo', role: 'main-service-provider'
      },
      extensions: {
        [TRANSPAREO_EXTENSION]: { code: 'acme-1', ...(preview ? { preview } : {}) }
      }
    }
  }

  function serveDraft(manifest: unknown): void {
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = String(input)
      if (url === MANIFEST_URL) return bytesOf(manifest)
      if (url === DRAFT_URL) return bytesOf({ version: 2, proof: [] })
      return new Response(bodies[0] as BodyInit, { status: 200 })
    })
  }

  it('shows the draft of a passport never published', async () => {
    serveDraft(previewDoc([], { number: 1, url: DRAFT_URL }))

    await host.bootFrom(MANIFEST_URL)

    expect(host.loadError.peek()).toBeNull()
    expect(host.currentVersion.peek()).toBe(1)
    expect(host.manifest.peek()?.versions.map((v) => v.url)).
      toEqual([DRAFT_URL])
  })

  it('shows the draft after the published versions', async () => {
    const published = (await platformDoc()).versions.slice(0, 1)
    serveDraft(previewDoc(published, { number: 2, url: DRAFT_URL }))

    await host.bootFrom(MANIFEST_URL)

    expect(host.currentVersion.peek()).toBe(2)
    expect(host.manifest.peek()?.versions.map((v) => v.number)).
      toEqual([1, 2])
  })

  it('ignores a draft named in a signed manifest', async () => {
    const signed = await platformDoc({
      extensions: {
        [TRANSPAREO_EXTENSION]: {
          code: 'acme-1', preview: { number: 9, url: DRAFT_URL }
        }
      }
    })
    serve({ manifest: signed })

    await host.bootFrom(MANIFEST_URL)

    expect(host.currentVersion.peek()).toBe(2)
    expect(host.manifest.peek()?.versions.map((v) => v.number)).
      toEqual([1, 3, 2])
  })
})
