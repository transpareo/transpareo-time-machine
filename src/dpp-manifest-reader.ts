/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Reads a DPP Manifest (https://w3id.org/dpp-manifest/v1)
 * into the manifest model the renderer runs on. The bytes
 * are read as strict I-JSON, the context must name this
 * edition, and the document must keep every rule of the
 * specification; any of the three failing fails the boot.
 *
 * Versions keep the order they applied in; each is numbered
 * as the extension adapter says (the platform's version
 * number), which is what the version caches, the chain walk
 * and the events key on. The current version is the one the
 * package's lookup finds at the manifest's own asOf, or the
 * draft an operator preview names. Transpareo's own fields
 * come from the extension adapter.
 *
 * The host loads this module as a chunk of its own; nothing
 * else imports it statically, which keeps the package code
 * out of the chunk the <dpp-verifier> widget shares.
 */

import {
  CONTEXT, currentVersion, parseManifest, validateManifest, versionAt,
  type DppManifest as Document, type LookupResult, type Representation,
  type VersionEntry
} from 'dpp-manifest'
import type {
  DocumentSignature, DppManifest, ManifestVersion, Organization
} from '@/archive'

// The host checks each version's bytes with the package's
// digest check, and loads it with this module.
export { checkDigest } from 'dpp-manifest'
import {
  draftOf, entryFields, entryNumbers, passportFields
} from '@/transpareo-extension'

// The media types a version is rendered from, the first one
// a public representation carries winning.
const READABLE = ['application/ld+json', 'application/json']

const NOBODY: Organization = { '@type': 'Organization', name: '', did: '' }

export function readDppManifest(bytes: Uint8Array): DppManifest {
  const parsed = parseManifest(bytes)
  if (!parsed.ok) {
    throw new Error(
      `manifest is no I-JSON: ${parsed.reason} at byte ${parsed.at}`
    )
  }
  const context = contextOf(parsed.value)
  if (context !== CONTEXT) {
    throw new Error(`manifest context ${context ?? '(none)'} is not ${CONTEXT}`)
  }
  const report = validateManifest(parsed.value)
  if (!report.valid) {
    throw new Error(`manifest breaks the rules: ${report.errors.join(', ')}`)
  }
  return modelOf(parsed.value as Document)
}

// The number of the version that applied at `instant` (epoch
// milliseconds), by the package's by-date rule; undefined
// for a manifest read from another format, or when no
// version applied.
export function versionOn(
  m: DppManifest | null, instant: number
): number | undefined {
  if (!m?.document) return undefined
  return numberOf(m.versions, entryOf(versionAt(m.document, instant)))
}

function modelOf(doc: Document): DppManifest {
  const fields = passportFields(doc)
  const numbers = entryNumbers(doc)
  const published = doc.versions.map(
    (entry, index) => versionOf(entry, numbers[index])
  )
  const draft = draftEntry(doc, published)
  const { signer, withdrawn } = doc
  const platform: Organization = signer
    ? { '@type': 'Organization', name: signer.name ?? '', did: signer.id }
    : NOBODY
  return {
    '@context': doc['@context'],
    '@type': 'DppManifest',
    format: 'dpp-manifest',
    document: doc,
    code: fields.code ?? doc.digitalProductPassportId,
    issuer: fields.issuer ?? NOBODY,
    platform,
    availableLocales: fields.availableLocales ?? [],
    currentVersion: draft?.number ?? currentOf(doc, published),
    versions: draft ? [...published, draft] : published,
    epcisUrl: fields.epcisUrl ?? '',
    dynamicDataUrl: fields.dynamicDataUrl,
    signedAt: doc.asOf,
    signature: (doc.proof ?? []) as unknown as DocumentSignature,
    voidedAt: withdrawn?.at,
    voidedReason: withdrawn?.reason,
    supersededBy: fields.supersededBy ?? successorOf(doc.replacedBy)
  }
}

function versionOf(entry: VersionEntry, number: number): ManifestVersion {
  const shown = readableOf(entry.representations)
  const fields = entryFields(entry)
  return {
    number,
    id: entry.id,
    label: entry.label ?? entry.id,
    publishedAt: entry.validFrom,
    url: shown?.url ?? '',
    digestSRI: shown?.digestSRI,
    mediaType: shown?.mediaType,
    sizeBytes: shown?.size,
    reason: fields.reason,
    privateProperties: fields.privateProperties
  }
}

// The draft of an operator preview, after the published
// versions: no entry of the document, so it carries no id
// and no digest, and its snapshot is read as it is served.
// A number a published version holds names no draft.
function draftEntry(
  doc: Document, published: ReadonlyArray<ManifestVersion>
): ManifestVersion | undefined {
  const draft = draftOf(doc)
  if (!draft || published.some((v) => v.number === draft.number)) {
    return undefined
  }
  return {
    number: draft.number,
    label: String(draft.number),
    publishedAt: null,
    url: draft.url
  }
}

function readableOf(
  representations: ReadonlyArray<Representation>
): Representation | undefined {
  const open = representations.filter((r) => r.access !== 'restricted')
  for (const type of READABLE) {
    const found = open.find((r) => r.mediaType === type)
    if (found) return found
  }
  return undefined
}

// The version in force at asOf. Where none is (every entry
// withdrawn, or all dated later), the passport still shows
// its last entry, as a voided passport shows its last
// publish.
function currentOf(
  doc: Document, published: ReadonlyArray<ManifestVersion>
): number {
  const found = numberOf(published, entryOf(currentVersion(doc)))
  if (found !== undefined) return found
  console.warn('[manifest] no version in force at asOf; showing the last')
  return published.at(-1)?.number ?? 0
}

// The entry a lookup names: the one found, or the latest
// candidate where the manifest leaves the answer open.
function entryOf(answer: LookupResult): string | undefined {
  if (!('status' in answer)) return undefined
  if (answer.status === 'found') return answer.entry
  if (answer.status === 'ambiguous') return answer.candidates.at(-1)
  return undefined
}

function numberOf(
  versions: ReadonlyArray<ManifestVersion>, id: string | undefined
): number | undefined {
  if (id === undefined) return undefined
  return versions.find((v) => v.id === id)?.number
}

// A replacing passport is named by its identifier, which is
// also where its page lives.
function successorOf(
  replacedBy: ReadonlyArray<string> | undefined
): DppManifest['supersededBy'] {
  const id = replacedBy?.[0]
  return id ? { code: id, url: id } : undefined
}

function contextOf(doc: unknown): unknown {
  const context = (doc as { '@context'?: unknown } | null)?.['@context']
  return Array.isArray(context) ? context[0] : undefined
}
