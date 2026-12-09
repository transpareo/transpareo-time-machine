/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The proof of a DPP Manifest, on the verify vectors the
 * dpp-manifest package ships. The package judges each proof;
 * the renderer's answer must say the same of every one, with
 * the key documents read through its own did:web resolver.
 *
 * Two readings are the renderer's own. Its pinned platform
 * keys hold for any signer, so a proof the pins rule out is
 * judged again without them and reads as verified under
 * another key. A manifest whose proofs are all in forms the
 * package does not check is refused, as a signature without
 * a proof this build checks is refused everywhere else.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { didWebUrl, type DppManifest, type ProofResult } from 'dpp-manifest'
import { verifyDppManifestProof } from '@/crypto/manifest-proof'
import { forgetKeyDocuments } from '@/crypto/did-web'

const PACKAGE = join(
  dirname(createRequire(import.meta.url).resolve('dpp-manifest')), '../..'
)

interface VerifyCase {
  readonly id: string
  readonly op: string
  readonly file: string
  readonly didDocuments: ReadonlyArray<string>
  readonly archivedDidDocuments?: ReadonlyArray<string>
  readonly pins?: Readonly<Record<string, ReadonlyArray<string>>>
  readonly expected: {
    readonly status?: string
    readonly proofs?: ReadonlyArray<ProofResult>
  }
}

const CASES = (JSON.parse(
  readFileSync(join(PACKAGE, 'vectors/cases.json'), 'utf8')
) as { cases: VerifyCase[] }).cases.filter((c) => c.op === 'verify')

function read(file: string): unknown {
  return JSON.parse(readFileSync(join(PACKAGE, file), 'utf8'))
}

// Serves each DID document at its did:web address; any
// other read fails, which the package reads as unreachable.
function serve(files: ReadonlyArray<string>): string[] {
  const reads: string[] = []
  const byUrl = new Map(files.map((file) => {
    const doc = read(file) as { id: string }
    return [didWebUrl(doc.id) ?? doc.id, doc] as const
  }))
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = String(input).split('?')[0]
    reads.push(url)
    const doc = byUrl.get(url)
    if (!doc) return new Response('not found', { status: 404 })
    return new Response(JSON.stringify(doc), { status: 200 })
  })
  return reads
}

// What the renderer answers for one package result, before
// any re-reading of its own.
function entryStatus(result: ProofResult): string | undefined {
  if (result.status === 'not-checked') return undefined
  return result.status
}

beforeEach(() => {
  forgetKeyDocuments()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the proof of a DPP Manifest, on the package vectors', () => {
  // The renderer has no archived key documents to offer, and
  // reads key documents only for did:web.
  const unpinned = CASES.filter((c) => c.expected.status && !c.pins
    && !c.archivedDidDocuments && !c.id.startsWith('proof/https-key'))

  it.each(unpinned.map((c) => [c.id, c] as const))('%s', async (_id, c) => {
    serve(c.didDocuments)
    const doc = read(c.file) as DppManifest

    const answer = await verifyDppManifestProof(doc)

    const expected = (c.expected.proofs ?? []).map(entryStatus)
      .filter((s) => s !== undefined)
    if (c.expected.status === 'unsigned') {
      expect(answer).toBeNull()
      return
    }
    if (expected.length === 0) {
      expect(answer).toMatchObject({ status: 'invalid', proofs: [] })
      return
    }
    expect(answer?.proofs?.map((p) => p.status)).toEqual(expected)
    expect(answer?.status).toBe(
      expected.includes('invalid') ? 'invalid' : answer?.proofs?.[0].status
    )
  })

  it('names the curve of the key a proof verified under', async () => {
    const c = CASES.find((v) => v.id === 'proof/valid-p384')!
    serve(c.didDocuments)

    const answer = await verifyDppManifestProof(read(c.file) as DppManifest)

    expect(answer).toMatchObject({ status: 'verified', pinned: false })
    expect(answer?.keyMultibase).toMatch(/^z82/)
  })

  it('says whose DID a foreign key lives under', async () => {
    const c = CASES.find((v) => v.id === 'proof/wrong-signer-binding')!
    serve(c.didDocuments)

    const answer = await verifyDppManifestProof(read(c.file) as DppManifest)

    expect(answer?.reason).toBe('signed under did:web:backup.example.net, '
      + 'outside the signer\'s did:web:dpp.example.com')
  })
})

describe('the proof of a DPP Manifest, under pinned platform keys', () => {
  function pinsOf(c: VerifyCase): string[] {
    return Object.values(c.pins ?? {}).flat()
  }

  async function answerFor(id: string) {
    const c = CASES.find((v) => v.id === id)!
    serve(c.didDocuments)
    return verifyDppManifestProof(read(c.file) as DppManifest, pinsOf(c))
  }

  it('verifies a proof under a pinned key, as pinned', async () => {
    expect(await answerFor('proof/pinned')).
      toMatchObject({ status: 'verified', pinned: true })
  })

  it('names the pin among several that the proof holds under', async () => {
    const c = CASES.find((v) => v.id === 'proof/pinned-among-others')!
    const answer = await answerFor(c.id)

    expect(answer).toMatchObject({ status: 'verified', pinned: true })
    expect(pinsOf(c)).toContain(answer?.keyMultibase)
  })

  it('reads a proof under another key as verified, unpinned', async () => {
    expect(await answerFor('proof/pin-does-not-fit')).
      toMatchObject({ status: 'verified', pinned: false })
  })

  it('fails a pinned key named under another DID than the signer', async () => {
    expect(await answerFor('proof/pinned-method-of-another-signer')).
      toMatchObject({ status: 'invalid', pinned: false })
  })
})

describe('a key document a cache kept from before a rotation', () => {
  it('is read again past the caches before a proof fails on it', async () => {
    const c = CASES.find((v) => v.id === 'proof/valid-p384')!
    const live = read(c.didDocuments[0]) as Record<string, unknown>
    const stale = { ...live, verificationMethod: [], assertionMethod: [] }
    const reads: string[] = []
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = String(input)
      reads.push(url)
      const fresh = url.includes('tm-fresh=')
      return new Response(JSON.stringify(fresh ? live : stale))
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const answer = await verifyDppManifestProof(read(c.file) as DppManifest)

    expect(answer).toMatchObject({ status: 'verified' })
    expect(reads.some((u) => u.includes('tm-fresh='))).toBe(true)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})
