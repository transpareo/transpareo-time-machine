/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The Transpareo extension of a DPP Manifest: the fields the
 * renderer needs beyond the format's own, under one extension
 * key on the manifest and on each entry. This module is the
 * only place that names them; the reader asks it and nothing
 * else.
 *
 * Every value is read from signed but foreign data, so each
 * is taken only when it has the shape named here, and left
 * out otherwise.
 *
 * The platform names each entry by its version number, the
 * number the snapshots, their chain and the events use; the
 * entries stand in the order the versions applied, which a
 * version published out of turn leaves apart from that
 * number. The operator preview, unsigned, names the draft
 * beside them.
 */

import type { DppManifest, VersionEntry } from 'dpp-manifest'
import type { Organization } from '@/archive'

export const TRANSPAREO_EXTENSION =
  'https://transpareo.com/vocab/dpp-manifest/v1'

// What the manifest's extension says about the passport.
export interface PassportFields {
  readonly code?: string
  readonly issuer?: Organization
  readonly availableLocales?: ReadonlyArray<string>
  readonly epcisUrl?: string
  readonly dynamicDataUrl?: string
  readonly supersededBy?: Successor
}

export interface Successor {
  readonly code: string
  readonly uuid?: string
  readonly url?: string
}

// The unpublished draft an operator preview names: the
// number it would publish as, and where its snapshot is.
export interface Draft {
  readonly number: number
  readonly url: string
}

// What an entry's extension says about its version.
export interface EntryFields {
  readonly reason?: string
  readonly privateProperties?: { readonly url: string }
}

const DECIMAL = /^[1-9][0-9]*$/

type Bag = Record<string, unknown>

export function passportFields(doc: DppManifest): PassportFields {
  const ext = extensionOf(doc.extensions)
  const successor = bagOf(ext.supersededBy)
  const successorCode = stringOf(successor.code)
  return {
    code: stringOf(ext.code),
    issuer: organizationOf(ext.issuer),
    availableLocales: stringsOf(ext.availableLocales),
    epcisUrl: stringOf(ext.epcisUrl),
    dynamicDataUrl: stringOf(ext.dynamicDataUrl),
    supersededBy: successorCode
      ? {
          code: successorCode,
          uuid: stringOf(successor.uuid),
          url: stringOf(successor.url)
        }
      : undefined
  }
}

// The number of each entry, in the order they stand: the id
// where every id is a version number, as the platform writes
// them, else the entry's place.
export function entryNumbers(doc: DppManifest): ReadonlyArray<number> {
  const ids = doc.versions.map((entry) => entry.id)
  const numbered = ids.every((id) => DECIMAL.test(id))
  return ids.map((id, index) => (numbered ? Number(id) : index + 1))
}

// The draft an unsigned manifest names; a signed manifest
// names none, so a published history never shows a draft.
export function draftOf(doc: DppManifest): Draft | undefined {
  if (doc.proof !== undefined) return undefined
  const draft = bagOf(extensionOf(doc.extensions).preview)
  const url = stringOf(draft.url)
  const number = draft.number
  const counts = Number.isSafeInteger(number) && (number as number) > 0
  return url && counts ? { number: number as number, url } : undefined
}

export function entryFields(entry: VersionEntry): EntryFields {
  const ext = extensionOf(entry.extensions)
  const url = stringOf(bagOf(ext.privateProperties).url)
  return {
    reason: stringOf(ext.reason),
    privateProperties: url ? { url } : undefined
  }
}

function extensionOf(extensions: unknown): Bag {
  return bagOf(bagOf(extensions)[TRANSPAREO_EXTENSION])
}

function organizationOf(value: unknown): Organization | undefined {
  const bag = bagOf(value)
  const name = stringOf(bag.name)
  if (!name) return undefined
  return { '@type': 'Organization', name, did: stringOf(bag.did) ?? '' }
}

function bagOf(value: unknown): Bag {
  const bag = value !== null && typeof value === 'object'
    && !Array.isArray(value)
  return bag ? value as Bag : {}
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function stringsOf(value: unknown): ReadonlyArray<string> | undefined {
  if (!Array.isArray(value)) return undefined
  return value.filter((v): v is string => typeof v === 'string')
}
