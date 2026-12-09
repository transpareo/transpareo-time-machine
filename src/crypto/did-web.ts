/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * verificationMethod resolution shared by both proof
 * paths: the eddsa-jcs-2022 verifier (Ed25519 Multikeys)
 * and the ecdsa-sd-2023 verifier (P-256 Multikeys). The
 * curve-specific handling lives in each caller; the
 * fetch, the scheme-refusal safety check, the did:web
 * mapping, the key selection and the Multikey table (curve,
 * hash and signature length by prefix, for Ed25519, P-256
 * and P-384) are one implementation here so they cannot
 * drift apart.
 */

import { decodeMultibaseBase58 } from './multibase'

// A resolution document is either a single Multikey
// (publicKeyMultibase at the top) or a DID document whose
// verificationMethod array is selected by fragment.
interface MultikeyEntry {
  readonly id?: string
  readonly publicKeyMultibase?: string
  readonly revoked?: unknown
}
type MethodReference = string | { readonly id?: string }
interface ResolutionDoc {
  readonly id?: string
  readonly publicKeyMultibase?: string
  readonly verificationMethod?: ReadonlyArray<MultikeyEntry>
  readonly assertionMethod?: ReadonlyArray<MethodReference>
}

export interface ResolvedMultikey {
  // The multibase z58 Multikey string, kept for pin
  // comparison; the bytes are its base58 decoding.
  readonly multibase: string
  readonly bytes: Uint8Array
}

// The curves a key here is on, told apart by the Multikey's
// multicodec prefix.
export type KeyCurve = 'Ed25519' | 'P-256' | 'P-384'

// What a Multikey's prefix says about its key: the curve,
// the Multikey's length with the prefix, the hash every
// suite here takes with that key, and the length of a raw
// signature under it.
export interface MultikeyType {
  readonly curve: KeyCurve
  readonly prefix: readonly [number, number]
  readonly length: number
  readonly hash: 'SHA-256' | 'SHA-384'
  readonly signatureLength: number
}

// Ed25519 is 0xed01, P-256 (0x1200) and P-384 (0x1201) are
// varints in front of a compressed point.
export const MULTIKEY_TYPES: Readonly<Record<KeyCurve, MultikeyType>> = {
  'Ed25519': {
    curve: 'Ed25519', prefix: [0xed, 0x01], length: 34,
    hash: 'SHA-256', signatureLength: 64
  },
  'P-256': {
    curve: 'P-256', prefix: [0x80, 0x24], length: 35,
    hash: 'SHA-256', signatureLength: 64
  },
  'P-384': {
    curve: 'P-384', prefix: [0x81, 0x24], length: 51,
    hash: 'SHA-384', signatureLength: 96
  }
}

// The type whose prefix and length the bytes carry; none
// for an unknown prefix or a length that does not fit it.
export function multikeyType(bytes: Uint8Array): MultikeyType | undefined {
  return Object.values(MULTIKEY_TYPES).find(({ prefix, length }) =>
    bytes.length === length
      && bytes[0] === prefix[0] && bytes[1] === prefix[1])
}

export function isCurveMultikey(bytes: Uint8Array, curve: KeyCurve): boolean {
  return multikeyType(bytes)?.curve === curve
}

// The pinned keys a proof on one of `curves` may verify
// under, in the order the page lists them and without
// repeats. A pin that does not decode, or names another
// curve, is left out: the page's pins are where every suite
// takes its keys first, and a document is read only when
// none of them verifies.
export function pinnedMultikeys(
  pins: ReadonlyArray<string>, ...curves: KeyCurve[]
): ResolvedMultikey[] {
  const keys: ResolvedMultikey[] = []
  for (const multibase of new Set(pins)) {
    let bytes: Uint8Array
    try {
      bytes = decodeMultibaseBase58(multibase)
    } catch {
      continue
    }
    const curve = multikeyType(bytes)?.curve
    if (curve && curves.includes(curve)) keys.push({ multibase, bytes })
  }
  return keys
}

// A key host that accepts a connection but never answers
// must not stall verification forever - matches the
// FETCH_TIMEOUT_MS budget host.ts gives every other fetch
// on the verify path.
const KEY_FETCH_TIMEOUT_MS = 15_000

export interface ResolveOptions {
  // Fetch the key document past every cache between here
  // and the origin, not just the browser's own. A key
  // document is the one verifier input that cannot be
  // sanity-checked against anything else: a cache holding a
  // copy from before a key rotation fails every proof
  // signed under the new key, and the failure reads as a
  // bad signature rather than as a stale key. Callers turn
  // this on to re-resolve a key a proof just failed under.
  readonly bypassCache?: boolean
}

// Distinguishes one page's bypass fetches from the next's,
// so a cache that keyed an entry off a previous load's
// query cannot answer this one either.
const CACHE_BUSTER = Math.floor(Math.random() * 1e9).toString(36)
let bypassCounter = 0

// Key documents read on this page load, by URL. A snapshot's
// proofs name one document under several verification
// methods (the fragments differ, the file does not), and
// every version of a chain names it again, so one read
// serves them all. A bypass read replaces the entry.
const documents = new Map<string, Promise<ResolutionDoc>>()

// Drops the documents read so far. The renderer never needs
// this; specs that serve different documents from one URL do.
export function forgetKeyDocuments(): void {
  documents.clear()
}

// Fetch the verificationMethod's key document and return
// the selected Multikey (string + decoded bytes). The
// caller checks the multicodec prefix for its curve.
export async function resolveMultikey(
  method: string, options: ResolveOptions = {}
): Promise<ResolvedMultikey> {
  const { url, fragment } = splitVerificationMethod(method)
  const doc = await readDocument(url, options.bypassCache === true)
  const multibase = selectMultibase(doc, fragment)
  return { multibase, bytes: decodeMultibaseBase58(multibase) }
}

// The DID document of a did:web DID, read and cached as the
// documents resolveMultikey reads. `bypassCache` reads it past
// every cache, as there.
export function readDidDocument(
  did: string, bypassCache = false,
): Promise<unknown> {
  return readDocument(didWebToUrl(did), bypassCache)
}

function readDocument(
  url: string, bypassCache: boolean,
): Promise<ResolutionDoc> {
  // An https method keeps its fragment in the URL; the wire
  // never sees it, so neither does the key.
  const key = url.split('#')[0]
  const known = documents.get(key)
  if (known && !bypassCache) return known

  // 'no-cache' revalidates against the browser's own store,
  // which is all a first resolution needs; a rotated or
  // fixed key takes effect on the next page load. It says
  // nothing to a CDN, which answers such a request from its
  // own copy, so the bypass adds a query no intermediary
  // holds an entry for and refuses its store outright.
  const read = fetch(bypassUrl(url, bypassCache), {
    credentials: 'omit',
    cache: bypassCache ? 'no-store' : 'no-cache',
    signal: AbortSignal.timeout(KEY_FETCH_TIMEOUT_MS)
  }).then((res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`)
    return res.json() as Promise<ResolutionDoc>
  })

  // A read that fails is not kept: the next resolution
  // asks again rather than inheriting the failure.
  documents.set(key, read)
  read.catch(() => {
    if (documents.get(key) === read) documents.delete(key)
  })
  return read
}

// A resolution that reached a document but could not take a
// key out of it: the fragment names no entry, the entry
// carries no Multikey, or the key is not the curve the
// caller needs. Told apart from a fetch that failed because
// only this shape can be a cache answering with a document
// from before a key was added or rotated - a query string
// cannot fix a host that is down, and retrying one costs a
// second timeout for nothing. Carried on the name so the
// check survives a module re-instantiation.
export function keyDocumentError(message: string): Error {
  const err = new Error(message)
  err.name = 'KeyDocumentError'
  return err
}

export function isKeyDocumentError(err: unknown): boolean {
  return err instanceof Error && err.name === 'KeyDocumentError'
}

// A DID document that names the key and withdraws it: the
// method carries `revoked`, or `assertionMethod` leaves it
// out. A proof under it is invalid, and a read past the
// caches cannot change that: a withdrawn key never returns.
function keyRefusedError(message: string): Error {
  const err = new Error(message)
  err.name = 'KeyRefusedError'
  return err
}

export function isKeyRefusedError(err: unknown): boolean {
  return err instanceof Error && err.name === 'KeyRefusedError'
}

// Both proof paths retry past the caches and both report the
// same event, so the wording lives here rather than drifting
// between them.
export function warnKeyChangedPastCaches(method: string): void {
  console.warn(
    `[verify] ${method} answers differently past the caches; `
    + 'one of them holds a copy from before a key rotation'
  )
}

// The URL to fetch a key document from. A bypass adds a
// query no cache between here and the origin holds an entry
// for, which is what actually reaches the origin: request
// cache-control headers are advisory to a CDN and most
// ignore them.
function bypassUrl(url: string, bypass: boolean | undefined): string {
  if (!bypass) return url

  // Appended textually rather than through URL, which needs a
  // base for the relative key paths a method may carry. The
  // fragment stays last, where it is not sent over the wire.
  const hash = url.indexOf('#')
  const address = hash < 0 ? url : url.slice(0, hash)
  const fragment = hash < 0 ? '' : url.slice(hash)
  const separator = address.includes('?') ? '&' : '?'
  const param = `tm-fresh=${CACHE_BUSTER}${bypassCounter++}`
  return `${address}${separator}${param}${fragment}`
}

// Matches a URL scheme prefix (RFC 3986 alpha + alnum/+-.).
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i

// Split a verificationMethod into a fetchable URL + an
// optional fragment. Only three shapes resolve: a did:web
// method (mapped to its did.json), an absolute https: URL,
// and a schemeless relative path (resolved by the platform
// fetch API against the embedding page's origin - the demo
// signer's snapshots and key documents are served from that
// same origin, so this is intentional there). Anything else
// carrying a scheme (http:, data:, blob:, file:, other did
// methods) is refused before any fetch happens, so a proof
// entry can't point key resolution at a plaintext host or a
// self-supplied inline document.
export function splitVerificationMethod(
  method: string,
): { url: string, fragment: string | undefined } {
  const hash = method.indexOf('#')
  const fragment = hash >= 0 ? method.slice(hash + 1) : undefined
  if (method.startsWith('did:web:')) {
    const base = hash >= 0 ? method.slice(0, hash) : method
    return { url: didWebToUrl(base), fragment }
  }
  const scheme = SCHEME_RE.exec(method)?.[0].toLowerCase()
  if (scheme && scheme !== 'https:') {
    throw new Error(`refusing to resolve a ${scheme} verificationMethod`)
  }
  // The fragment is not sent over the wire, so keeping it
  // in the URL is harmless and leaves it unchanged.
  return { url: method, fragment }
}

// did:web:example.com     -> https://example.com/.well-known/did.json
// did:web:example.com:a:b -> https://example.com/a/b/did.json
// Path segments are percent-encoded in the method, so
// each is decoded before it is joined into the URL.
function didWebToUrl(did: string): string {
  const parts = did.slice('did:web:'.length).split(':')
    .map((p) => decodeURIComponent(p))
  const host = parts[0]
  if (parts.length <= 1) return `https://${host}/.well-known/did.json`
  return `https://${host}/${parts.slice(1).join('/')}/did.json`
}

// Pick the public key from a resolution document. A DID
// document's verificationMethod array is selected by
// fragment (or the first entry when none is given), and its
// key is taken only while the document still lets it sign:
// no `revoked`, and listed under `assertionMethod`, the
// relationship every proof here names. A retired key keeps
// its place there and keeps verifying. A single-key document
// exposes publicKeyMultibase at the top, carries no status,
// and the fragment is decorative.
function selectMultibase(
  doc: ResolutionDoc, fragment: string | undefined,
): string {
  if (Array.isArray(doc.verificationMethod)) {
    const entry = fragment
      ? doc.verificationMethod.find((m) => fragmentMatches(m.id, fragment))
      : doc.verificationMethod[0]
    const mb = entry?.publicKeyMultibase
    if (!entry || !mb || !mb.startsWith('z')) {
      throw keyDocumentError('DID document has no matching verificationMethod')
    }
    if (entry.revoked != null) {
      throw keyRefusedError(`${entry.id} is revoked`)
    }
    if (!assertsWith(doc, entry)) {
      throw keyRefusedError(`${entry.id} is not an assertionMethod`)
    }
    return mb
  }
  if (doc.publicKeyMultibase && doc.publicKeyMultibase.startsWith('z')) {
    return doc.publicKeyMultibase
  }
  throw keyDocumentError('resolution doc missing publicKeyMultibase')
}

// An `assertionMethod` entry names a method by reference,
// absolute or relative to the document, or embeds one by id.
function assertsWith(doc: ResolutionDoc, entry: MultikeyEntry): boolean {
  if (!entry.id || !Array.isArray(doc.assertionMethod)) return false
  const target = absoluteId(doc, entry.id)
  return doc.assertionMethod.some((ref) => {
    const id = typeof ref === 'string' ? ref : ref?.id
    return !!id && absoluteId(doc, id) === target
  })
}

function absoluteId(doc: ResolutionDoc, id: string): string {
  return id.startsWith('#') ? `${doc.id ?? ''}${id}` : id
}

function fragmentMatches(
  id: string | undefined, fragment: string,
): boolean {
  if (!id) return false
  return id === `#${fragment}` || id.endsWith(`#${fragment}`)
}
