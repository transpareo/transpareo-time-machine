/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * EPCIS 2.0 JSON-LD type definitions for the public
 * events file the manifest names in `epcisUrl`; the
 * platform writes it to
 *   {publisher_slug}/dpp/{code}/events.json
 *
 * The file is an EPCISDocument carrying ObjectEvents for
 * the publishable subset of DppEvents. Only fields the
 * renderer reads are typed here; arbitrary extension
 * properties are accepted via the index signature on
 * EpcisObjectEvent so OpenEPCIS / EU-Core / transpareo:
 * namespaced fields pass through untyped.
 *
 * Field documentation cross-references EPCIS 2.0
 * (ISO/IEC 19987) and the CBV 2.0 vocabulary. See
 * docs/dpp-platform-architecture.md -> "EPCIS projection".
 */

import type { DocumentSignature } from '@/archive'
import type { SnapshotLocalizedText } from '@/types'

export type EpcisAction = 'OBSERVE' | 'ADD' | 'DELETE'

// EPCIS 2.0 emits bizStep and disposition as the bare CBV
// local term (`shipping`, `in_progress`). A disposition may
// instead carry a namespaced extension value
// (`transpareo:Disp-unchanged`) rather than a CBV term. Both
// pass through as opaque strings; `cbvLabel()` renders the
// human-readable name.
export type CbvBizStep = string
export type CbvDisposition = string

// GLN (Global Location Number) resolved to a GS1 Digital
// Link URI: `https://id.gs1.org/414/<13-digit GLN>`.
export interface EpcisLocation {
  readonly id: string
}

export interface EpcisObjectEvent {
  readonly type: 'ObjectEvent'
  readonly eventID: string
  readonly eventTime: string
  readonly eventTimeZoneOffset: string
  readonly recordTime?: string
  readonly action: EpcisAction
  readonly bizStep?: CbvBizStep
  readonly disposition?: CbvDisposition
  readonly epcList: ReadonlyArray<string>
  readonly readPoint?: EpcisLocation
  readonly bizLocation?: EpcisLocation

  // OpenEPCIS DPP-core + transpareo: extensions are
  // pass-through. Notable keys we read:
  //   transpareo:dppEventId    join key back to DppEvent.id
  //   transpareo:scope         sub-categorisation of coarse
  //                            bizStep (e.g. repair)
  //   transpareo:versionNumber the version the event
  //                            published, a string of digits
  //                            (a JSON number in files signed
  //                            before); see eventVersion
  //   schema:description       the brand's note, schema.org
  //                            texts in their languages (a
  //                            JSON-LD language array in files
  //                            signed before); see eventNote
  // Each event also carries its own platform signature,
  // under `transpareo:signature` (a `proof` array in files
  // signed before), for a consumer that takes one event out
  // of the file. The renderer reads the whole document, whose
  // signature covers it, and shows it only in the raw record.
  readonly [extension: string]: unknown
}

export interface EpcisBody {
  readonly eventList: ReadonlyArray<EpcisObjectEvent>
}

export interface EpcisDocument {
  readonly '@context': ReadonlyArray<string | Record<string, unknown>>
  readonly type: 'EPCISDocument'
  readonly schemaVersion: '2.0'
  readonly creationDate: string
  readonly epcisBody: EpcisBody

  // The passport the feed belongs to, by the manifest's
  // `code`. Feeds signed before the key was namespaced carry
  // it as a bare `code`.
  readonly 'transpareo:code'?: string
  readonly code?: string

  // Document-level platform signature over the whole events
  // file: a JCS proof over the canonical body (this object
  // with the signature removed), signed by the Transpareo
  // platform key on its curve. The key is namespaced
  // (`transpareo:signature`) so the file validates against the
  // EPCIS 2.0 schema, whose document propertyNames reject a
  // bare `signature`. It uses the manifest's scheme, so the
  // SPA verifies it with verifyManifestSignature. Each
  // event's own signature sits inside the signed body, so
  // this one covers it. Absent on unsigned feeds, which the
  // verifier tolerates.
  readonly 'transpareo:signature'?: DocumentSignature

  // Older feeds carried the signature under the bare
  // `signature` key; still read for backward compatibility.
  readonly signature?: DocumentSignature
}

// Parse an event timestamp for ordering and positioning.
// A malformed `occurredAt` parses to NaN, which makes a
// sort comparator's result NaN (order then becomes
// implementation-defined) and poisons timeline
// x-positions; pin malformed values to epoch 0 so a broken
// feed renders deterministically (oldest position) instead
// of randomly.
export function eventTime(occurredAt: string): number {
  const t = new Date(occurredAt).getTime()
  return Number.isNaN(t) ? 0 : t
}

// The version an event published, as the file writes it: a
// string of digits, or a JSON number in files signed before.
// Anything else names no version, and the event shows the
// latest publication at or before it.
export function eventVersion(value: unknown): number | undefined {
  if (typeof value === 'number') return value
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value)
  return undefined
}

// The two shapes a note's text in one language has been
// signed in: a schema.org TextObject, written without its
// `@type` (the EPCIS converter cannot carry a key starting
// with `@`), and a JSON-LD language literal in files signed
// before.
const NOTE_TEXT_KEYS = [
  ['schema:inLanguage', 'schema:text'],
  ['@language', '@value']
] as const

// The brand's note on an event, folded to the locale map
// snapshot texts use, so every surface resolves it with
// txLang. The map keeps the file's order, which is by
// language code, so a reader whose language is missing, and
// English too, gets the first. A plain string is a note in
// no language; a list with any entry in neither shape is no
// note at all.
export function eventNote(value: unknown): SnapshotLocalizedText | undefined {
  if (typeof value === 'string') return value === '' ? undefined : value
  if (!Array.isArray(value) || value.length === 0) return undefined
  const texts: Array<[string, string]> = []
  for (const entry of value) {
    const text = noteText(entry)
    if (!text) return undefined
    texts.push(text)
  }
  return Object.fromEntries(texts)
}

function noteText(entry: unknown): [lang: string, text: string] | null {
  if (!entry || typeof entry !== 'object') return null
  const fields = entry as Record<string, unknown>
  for (const [langKey, textKey] of NOTE_TEXT_KEYS) {
    const lang = fields[langKey]
    const text = fields[textKey]
    if (typeof lang === 'string' && typeof text === 'string') {
      return [lang, text]
    }
  }
  return null
}

// `shipping` -> `shipping`. `in_progress` -> `in progress`.
// The feed emits the bare CBV local term; this spaces its
// underscores out and keeps the vocabulary's own lower-case
// (no title-casing a user-facing value; a stylesheet can
// capitalize it). A namespaced extension value such as
// `transpareo:Disp-unchanged` carries no underscores and
// passes through unchanged.
export function cbvLabel(term: string | undefined): string {
  if (!term) return ''
  return term.replace(/_/g, ' ')
}

// `https://id.gs1.org/414/5012345100111` -> `5012345100111`.
// Returns the original URI when it isn't in GS1 Digital
// Link 414 form.
export function glnFromUri(uri: string | undefined): string {
  if (!uri) return ''
  const m = uri.match(/\/414\/(\d{13})(?:$|[/?])/)
  return m ? m[1] : uri
}

// Pull the trailing identifier off a GS1 Digital Link
// for compact display. Keeps the full URI when no
// `/10/<lot>/21/<serial>` or `/00/<sscc>` is present.
export function epcShortLabel(uri: string): string {
  const sn = uri.match(/\/21\/([^/?]+)/)
  if (sn) return sn[1]
  const lot = uri.match(/\/10\/([^/?]+)/)
  if (lot) return lot[1]
  const sscc = uri.match(/\/00\/([^/?]+)/)
  if (sscc) return sscc[1]
  return uri
}
