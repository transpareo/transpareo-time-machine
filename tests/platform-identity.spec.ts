// @vitest-environment happy-dom
/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Who a verified passport is from. The manifest signature
 * must come from a key under the manifest's platform.did,
 * and the chip names the platform only where the identity
 * tier earned the name: a pinned key, or keys served from
 * the domain platform.did declares.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@/crypto/dispatch', () => ({
  verifySnapshotAnySuite: vi.fn()
}))

vi.mock('@/crypto/verify', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/crypto/verify')>(),
  verifyManifestSignature: vi.fn()
}))

import { verifySnapshotAnySuite } from '@/crypto/dispatch'
import { verifyManifestSignature } from '@/crypto/verify'
import type {
  ProofEntryResult, SignatureResult, VerificationResult
} from '@/crypto/verify'
import * as host from '@/host'
import '@/components/dpp-verification-chip'
import { ensureVersionLoaded, resetVerifyCaches } from '@/actions'
import {
  manifestProofState, resetBootState, versionStates
} from '@/state'
import { config } from '@/config'
import type { DppSnapshot } from '@/types'

const PLATFORM_DID = 'did:web:transpareo.example'
const MANIFEST_URL = 'https://cdn.test/d/manifest.json'

type MutablePins = { pinnedPlatformKeys?: ReadonlyArray<string> }

function entryUnder(method: string, pinned = false): ProofEntryResult {
  return {
    index: 0, verificationMethod: method, status: 'verified',
    proofValue: 'z1', keyMultibase: 'zKey', pinned, issuerPinned: false
  }
}

function resultOf(...entries: ProofEntryResult[]): VerificationResult {
  return {
    entries, verdict: 'authentic', verifiedAuthorityCount: 2,
    totalEntryCount: entries.length, verifiedEntryCount: entries.length,
    mode: 'default'
  }
}

function stubFetch(manifest: unknown): void {
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = String(input)
    const body = url.endsWith('manifest.json')
      ? manifest
      : { version: 1, publishedAt: '2026-01-01T00:00:00Z', proof: [{}] }
    return new Response(JSON.stringify(body), { status: 200 })
  })
}

function manifestNaming(platform?: unknown): unknown {
  return {
    '@type': 'DppManifest', code: 'acme-1', currentVersion: 1,
    versions: [{ number: 1, url: 'v/1.json', publishedAt: null }],
    ...(platform ? { platform } : {})
  }
}

beforeEach(() => {
  vi.stubGlobal('window', { location: { href: 'https://page.test/' } })
  resetVerifyCaches()
  resetBootState()
  vi.mocked(verifySnapshotAnySuite).mockResolvedValue(resultOf())
  vi.mocked(verifyManifestSignature).mockResolvedValue(null)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.mocked(verifyManifestSignature).mockReset()
  ;(config as MutablePins).pinnedPlatformKeys = undefined
})

describe('the manifest signature of a booted passport', () => {
  async function signerChecked(manifest: unknown): Promise<unknown> {
    stubFetch(manifest)
    await host.bootFrom(MANIFEST_URL)
    ensureVersionLoaded(1)
    await vi.waitFor(() => {
      expect(versionStates.peek()[1]?.status).not.toBe('pending')
    })
    return vi.mocked(verifyManifestSignature).mock.calls[0]?.[2]
  }

  it('must come from a key under the manifest\'s platform.did', async () => {
    const platform = { name: 'Transpareo', did: PLATFORM_DID }

    expect(await signerChecked(manifestNaming(platform))).toBe(PLATFORM_DID)
  })

  it('binds to no DID when the manifest names none', async () => {
    expect(await signerChecked(manifestNaming())).toBe('')
  })
})

describe('the verification chip', () => {
  function chipWith(result: VerificationResult): string {
    host.currentVersion.set(1)
    host.snapshots.set({
      1: {
        status: 'active',
        platform: { name: 'Transpareo', did: PLATFORM_DID },
        proof: [{}, {}]
      } as unknown as DppSnapshot
    })
    versionStates.set({
      1: { status: 'verified', result, chain: { status: 'ok' } }
    })
    const chip = document.createElement('dpp-verification-chip')
    document.body.replaceChildren(chip)
    return chip.querySelector('.label-text')?.textContent ?? ''
  }

  it('names the platform when its keys come from its DID domain', () => {
    const result = resultOf(entryUnder(`${PLATFORM_DID}#key-1`))

    expect(chipWith(result)).toBe('Verified by Transpareo')
  })

  it('stays unnamed when no key comes from the platform\'s domain', () => {
    const result = resultOf(entryUnder('did:web:elsewhere.example#key-1'))

    expect(chipWith(result)).toBe('Verified')
  })

  it('names the platform when a pinned key signed it all', () => {
    ;(config as MutablePins).pinnedPlatformKeys = ['zKey']
    const manifestEntry: SignatureResult = entryUnder('https://k.test', true)
    host.manifest.set(manifestNaming() as never)
    manifestProofState.set(manifestEntry)
    const result = resultOf(entryUnder('https://keys.test/platform', true))

    expect(chipWith(result)).toBe('Verified by Transpareo')
  })
})
