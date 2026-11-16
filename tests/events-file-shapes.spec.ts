/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Every shape of the events file the platform has signed
 * keeps reading. Sealed files stay published for good, and an
 * archive copies its file byte for byte.
 *
 * The specimen is a file the platform signed in the shape
 * production writes today, kept byte for byte: keys sorted,
 * each version number a JSON number, each event's own
 * signature in a `proof` array, each note a JSON-LD language
 * array. The shape the publisher writes next puts the header
 * keys first, writes each version number as a string of
 * digits, signs each event under `transpareo:signature` and
 * writes each note as schema.org texts in their languages.
 * The same events read the same in both.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as host from '@/host'
import {
  activeVersionNumber, events, eventsProofState, focusedEventId,
  resetBootState, timelineFeed, timelineState
} from '@/state'
import { ensureEventsVerified, resetVerifyCaches } from '@/actions'
import { forgetKeyDocuments } from '@/crypto/did-web'
import type { DppManifest } from '@/archive'
import type { EpcisDocument } from '@/epcis'

type Json = Record<string, unknown>

const SPECIMEN = readFileSync(
  new URL('./fixtures/events-prod-specimen.json', import.meta.url), 'utf8'
)

const CODE = 'demo-2026-t001'
const HEADER = ['@context', 'type', 'schemaVersion', 'creationDate']

// The platform key that signed the specimen, as the
// platform's DID document lists it.
const DID_URL = 'https://transpareo.dev/.well-known/did.json'
const DID_DOCUMENT = {
  id: 'did:web:transpareo.dev',
  verificationMethod: [{
    id: 'did:web:transpareo.dev#key-5',
    type: 'Ed25519VerificationKey2020',
    controller: 'did:web:transpareo.dev',
    publicKeyMultibase: 'z6MkvpG6VLEoMUY7Exk8VQUaH4CEFC4aqaPMXRnZHfKis4nD'
  }],
  assertionMethod: ['did:web:transpareo.dev#key-5']
}

// Each event of the specimen by its id, with the version it
// published.
const VERSIONS = [
  ['6afa12826f40fb1eea184d86', 1],
  ['6afa12826f40fb1eea184d87', 2],
  ['6afa12836f40fb1eea184d8a', 3],
  ['6afa12846f40fb1eea184d90', 4],
  ['6afa12846f40fb1eea184d91', 5]
]

function specimen(): EpcisDocument {
  return JSON.parse(SPECIMEN) as EpcisDocument
}

function eventsOf(doc: EpcisDocument): Json[] {
  return doc.epcisBody.eventList as unknown as Json[]
}

// The specimen in the shape the publisher writes next. The
// signatures no longer match the bytes, so it is read and
// never judged.
function reshaped(doc: EpcisDocument): EpcisDocument {
  const raw = doc as unknown as Json
  const { 'transpareo:signature': signature, ...rest } = raw
  const head = Object.fromEntries(HEADER.map((key) => [key, raw[key]]))
  const eventList = eventsOf(doc).map(reshapedEvent)
  return {
    ...head, ...rest, epcisBody: { eventList },
    'transpareo:signature': signature
  } as unknown as EpcisDocument
}

function reshapedEvent(ev: Json): Json {
  const { proof, 'schema:description': note, ...rest } = ev
  const out: Json = {
    ...rest,
    'transpareo:versionNumber': String(rest['transpareo:versionNumber']),
    'transpareo:signature': (proof as Json[])[0]
  }
  if (!note) return out
  const texts = (note as Json[]).map((e) => ({
    'schema:inLanguage': e['@language'], 'schema:text': e['@value']
  }))
  return { ...out, 'schema:description': texts }
}

function serveDidDocument(input: RequestInfo | URL): Promise<Response> {
  if (String(input) !== DID_URL) {
    return Promise.resolve(new Response('', { status: 404 }))
  }
  const headers = { 'content-type': 'application/json' }
  const body = JSON.stringify(DID_DOCUMENT)
  return Promise.resolve(new Response(body, { status: 200, headers }))
}

afterEach(() => {
  resetVerifyCaches()
  resetBootState()
  forgetKeyDocuments()
  host.manifest.set(null)
  host.epcisDocument.set(null)
  vi.unstubAllGlobals()
})

describe('the specimen', () => {
  // What the cases below rely on: the bytes are the shape
  // production signs today.
  it('is in the shape production signs today', () => {
    const doc = specimen()
    const keys = Object.keys(doc)
    expect(keys).toEqual([...keys].sort())
    for (const ev of eventsOf(doc)) {
      expect(typeof ev['transpareo:versionNumber']).toBe('number')
      expect(ev.proof).toEqual([expect.any(Object)])
      expect(ev).not.toHaveProperty('transpareo:signature')
    }
    const notes = eventsOf(doc).map((ev) => ev['schema:description'])
    expect(notes).toContainEqual(expect.arrayContaining([
      expect.objectContaining({ '@language': 'de' })
    ]))
  })

  it('verifies under the platform key that signed it', async () => {
    vi.stubGlobal('fetch', serveDidDocument)
    host.manifest.set({ code: CODE } as DppManifest)
    host.epcisDocument.set(specimen())
    host.eventsPending.set(false)
    ensureEventsVerified()
    await vi.waitFor(() => {
      expect(eventsProofState.peek()).not.toBe('pending')
    })
    expect(eventsProofState.peek()).toMatchObject({ status: 'verified' })
    expect(events()).toHaveLength(5)
  })

  it('reads each event with the version it published', () => {
    timelineFeed.set(specimen())
    expect(events().map((e) => [e.id, e.versionNumber])).toEqual(VERSIONS)
  })

  it('reads each note in its languages', () => {
    timelineFeed.set(specimen())
    expect(events()[1].description).toEqual({
      de: 'Erste Charge an die Handelspartner in der EU ausgeliefert.',
      en: 'First batch released to retail partners across the EU.',
      zh: '首批产品已向欧盟各地的零售合作伙伴发货。'
    })
  })
})

describe('the shape the publisher writes next', () => {
  it('reads to the same events', () => {
    timelineFeed.set(specimen())
    const today = events()
    timelineFeed.set(reshaped(specimen()))
    expect(events()).toEqual(today)
  })

  // An event that published a version opens that version.
  it('scrubs to the version an event names', () => {
    host.currentVersion.set(5)
    timelineFeed.set(reshaped(specimen()))
    focusedEventId.set('6afa12836f40fb1eea184d8a')
    timelineState.set('expanded')
    expect(activeVersionNumber()).toBe(3)
  })
})
