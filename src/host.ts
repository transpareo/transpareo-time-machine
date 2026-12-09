/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Host-injection data layer. The custom element's `src`
 * attribute points at a DPP manifest URL or a single
 * signed snapshot URL; this module fetches it, detects
 * which it is, and in manifest mode also fetches the
 * sibling artefacts (the current snapshot and the EPCIS
 * document, which carries the public events feed), then
 * exposes everything as signals the rest of the SPA reads.
 * A lone snapshot has no version list and no EPCIS, so the
 * timeline + events stay empty and `manifest` stays null.
 *
 * Fetch flow:
 *
 *   1. fetch(src) -> manifest: a DPP Manifest, read as
 *      strict I-JSON by dpp-manifest-reader, or the manifest
 *      the platform published before it
 *   2. fetch(resolve(manifest.versions[current].url, src))
 *      -> current snapshot
 *   3. fetch(resolve(manifest.epcisUrl, src))
 *      -> EPCIS document, when named (single artefact; the
 *      renderer derives DppEvent[] from its transpareo:*
 *      event extensions in state.ts)
 *   4. fetch(resolve(manifest.dynamicDataUrl, src))
 *      -> dynamic-data document, when advertised (the
 *      passport's live values)
 *
 * Older versions are loaded lazily: ensureVersionLoaded
 * in actions.ts pulls a target version on demand, and
 * bootstrapVerify in bootstrap.ts pre-warms the next
 * few versions on either side of the active one so a
 * single-step scrub renders without a CDN round-trip.
 * Each fetched snapshot is verified via the
 * crypto/verify module and cached.
 *
 * References inside the manifest and the snapshots go
 * through resolveReference: a root path (`/acme/dpp/...`)
 * resolves against the asset host (the `asset-host`
 * attribute, else the origin of `src`), any other relative
 * reference against the document it was read from, and an
 * absolute URL stands. The renderer makes no assumption
 * about the issuer's bucket layout: forks, CDNs, and CNAME
 * publishers can use whatever path scheme they like as
 * long as the manifest is well-formed.
 */

import { signal } from '@/reactive/signals'
import {
  inflated, jsonOfBytes, readBytesResponse, readJsonResponse
} from '@/fetch-json'
import { detectArtefact, snapshotBody } from '@/artefact-detect'
import type {
  DppDynamicData, DppManifest, DynamicDataValue, ManifestVersion,
  Organization, SignedSnapshot,
} from '@/archive'
import type {
  DppSnapshot, DppProduct, DppManufacturer, SnapshotImage, ImageVariant,
  PropertyValue, PropertyValueKind, SnapshotLocalizedText, SnapshotProof,
  ChangeSet, LiveRow, DppDocument,
} from '@/types'
import {
  canonicalRating, canonicalStatus, foldLocale, propertyIsKind,
  regionLiteral,
} from '@/types'
import {
  classifyWireValue, bridgeLongTextGroups, numericWireValue, documentOf,
  literalString,
} from '@/property-classify'
import type { EpcisDocument } from '@/epcis'
import { levelOf } from '@/passport-level'
import { config } from '@/config'

export type LoadState = 'idle' | 'loading' | 'ready' | 'error' | 'retired'

export const loadState = signal<LoadState>('idle')
export const loadError = signal<string | null>(null)

export const manifest = signal<DppManifest | null>(null)

// True while the events feed is in flight. The boot does
// not wait for it, so the timeline reads this to hold its
// strip's space from the first paint rather than appearing
// under the card later and pushing it down.
export const eventsPending = signal(false)

// Active "current" version number. In manifest mode it
// mirrors `manifest.currentVersion`; in single-snapshot
// mode (no manifest) it is the lone snapshot's `version`,
// so the state layer can resolve the current snapshot
// without a version list.
export const currentVersion = signal<number>(0)

// Adapted render models, keyed by version: what the
// rendering derivations in state.ts read.
export const snapshots = signal<Record<number, DppSnapshot>>({})

// Signed snapshots as fetched, keyed by version. The proof
// verification and the priorVersionHash chain check
// canonicalize them as published: an eddsa-jcs snapshot by
// JCS over its body without `proof`, an ecdsa-sd credential
// by RDFC. So they stay unadapted and are kept separate from
// the adapted render models above.
export const rawSnapshots = signal<Record<number, SignedSnapshot>>({})
export const epcisDocument = signal<EpcisDocument | null>(null)

// The passport's live values, once their document lands.
// Null while in flight, when the manifest advertises none,
// and when the fetch failed.
export const dynamicData = signal<DppDynamicData | null>(null)

// True while that document is in flight, so the live block
// can wait for it instead of showing the readings at
// publish and then swapping them.
export const dynamicDataPending = signal(false)

// The DPP Manifest reader, with the package code under it,
// is a chunk of its own: the <dpp-verifier> widget shares
// this module's chunk and never reads one. Every boot starts
// loading it beside the boot fetch, so a DPP Manifest is read
// the moment its bytes land; null until it has loaded.
type Reader = typeof import('@/dpp-manifest-reader')
let reader: Reader | null = null
let readerLoad: Promise<Reader> | null = null

export function loadDppManifestReader(): Promise<Reader> {
  readerLoad ??= import('@/dpp-manifest-reader').then(
    (loaded) => (reader = loaded),
    (err: unknown) => {
      readerLoad = null
      throw err
    },
  )
  return readerLoad
}

// The version a DPP Manifest dates to `instant` (epoch
// milliseconds), by the package's by-date rule. Undefined
// under the manifest published before it, with no manifest,
// and when no version applied then.
export function versionOnDate(instant: number): number | undefined {
  return reader?.versionOn(manifest(), instant)
}

// URL of the manifest the SPA was booted from. Stored
// so ensureVersionLoaded can resolve relative version
// URLs against it later.
let manifestUrl: string | null = null

export function getManifestUrl(): string | null {
  return manifestUrl
}

// Monotonic boot counter. Every bootFrom bumps it: a later
// `src` attribute, an element taking over the page, and one
// without `src`. Async work started under a previous boot
// compares its captured epoch against this and drops its
// result instead of writing a different DPP's data into the
// fresh caches. The verdict layer
// (actions.ensureVersionLoaded) reads it for the same
// reason.
let bootEpoch = 0

export function currentBootEpoch(): number {
  return bootEpoch
}

// Boot the passport at `src`. Without one the page rests
// `idle`, as it loads: nothing of the passport booted
// before stays, and no boot of it still in flight lands.
export async function bootFrom(src: string | null): Promise<void> {
  const epoch = ++bootEpoch
  loadState.set(src ? 'loading' : 'idle')
  loadError.set(null)

  // A reboot must not leave the previous DPP's artefacts
  // readable while the new ones load (or after the new
  // boot fails). On the first boot these are empty anyway.
  manifest.set(null)
  currentVersion.set(0)
  snapshots.set({})
  rawSnapshots.set({})
  epcisDocument.set(null)
  eventsPending.set(false)
  dynamicData.set(null)
  dynamicDataPending.set(false)
  manifestUrl = null
  if (!src) return

  try {
    // Normalize to an absolute URL so URL resolution
    // against the manifest's sibling URLs works whether
    // the host passed an absolute or relative src. A root
    // path names a file on the asset host when the page
    // names one; the previous boot's src must not decide.
    // A `src` or asset host no URL can be built from fails
    // the boot like a fetch that fails.
    const page = window.location.href
    const srcBase = isRootPath(src) ? namedAssetHost(page) ?? page : page
    const url = new URL(src, srcBase).toString()
    manifestUrl = url

    loadDppManifestReader().catch(() => undefined)
    const bytes = await fetchSource(url)
    if (epoch !== bootEpoch) return
    const data = jsonOfBytes<unknown>(bytes)
    const kind = detectArtefact(data)
    if (kind === 'dpp-manifest') {
      const { readDppManifest } = await loadDppManifestReader()
      if (epoch !== bootEpoch) return
      await bootFromManifest(readDppManifest(bytes), url, epoch)
    } else if (kind === 'manifest') {
      await bootFromManifest(data as DppManifest, url, epoch)
    } else {
      bootFromSnapshot(data as SignedSnapshot, url)
    }
    if (epoch === bootEpoch) loadState.set('ready')
  } catch (err) {
    if (epoch !== bootEpoch) return
    const message = err instanceof Error ? err.message : String(err)
    console.warn('[host] boot failed:', message)
    loadError.set(message)
    loadState.set(err instanceof ManifestGoneError ? 'retired' : 'error')
  }
}

async function bootFromManifest(
  m: DppManifest, base: string, epoch: number,
): Promise<void> {
  manifest.set(m)
  currentVersion.set(m.currentVersion)

  const entry = m.versions.find((v) => v.number === m.currentVersion)
  const currentVersionUrl = resolveReference(entry?.url, base)
  if (!entry || !currentVersionUrl) {
    throw new Error('manifest is missing the current version URL')
  }

  // Both requests start here; only the snapshot is waited
  // on. The feed is what the timeline reads, and the
  // timeline is below the card and closed when the page
  // opens, so waiting for it held the whole first paint
  // behind bytes the visitor has asked nothing of yet. On
  // the live demo that was most of a second.
  const feed = fetchEventsFeed(resolveReference(m.epcisUrl, base), epoch)
  const dynamicUrl = resolveReference(m.dynamicDataUrl, base)
  if (dynamicUrl) fetchDynamicData(dynamicUrl, epoch)
  const current = await readVersion(entry, currentVersionUrl, 'default')
  if (epoch !== bootEpoch) return
  storeSnapshot(current, currentVersionUrl, entry.number)

  // A link into one event is a request for the timeline
  // itself. Mounting before the feed lands would render the
  // current version and then jump to the linked one as the
  // events resolve, so those visits keep waiting.
  if (deepLinkedToEvent()) await feed
}

// The events feed, fetched beside the snapshot and stored
// when it lands. It is one mutable document under a stable
// URL, like the manifest: it grows with every event the
// publisher records, so it is revalidated rather than
// replayed from the HTTP cache.
//
// A feed that will not load costs the timeline, not the
// passport. The card renders from the snapshot, which is
// what the visitor scanned the code for; failing the whole
// boot over the history would be the renderer deciding
// that a passport nobody can read is better than one
// without its events. A manifest that names no feed, or one
// that does not resolve, is read the same way.
function fetchEventsFeed(
  url: string | null, epoch: number
): Promise<void> {
  if (!url) {
    console.warn('[host] manifest names no events feed (epcisUrl)')
    return Promise.resolve()
  }
  eventsPending.set(true)
  return fetchJson<EpcisDocument>(url, 'no-cache')
    .then((doc) => {
      if (epoch === bootEpoch) epcisDocument.set(doc)
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err)
      console.warn('[host] events feed did not load:', message)
    })
    .finally(() => {
      if (epoch === bootEpoch) eventsPending.set(false)
    })
}

// The live values, fetched beside the snapshot like the
// events feed and for the same reasons: the publisher
// rewrites the document under one URL, so it is
// revalidated, and when it will not load the live block
// stays out while the passport renders as usual.
function fetchDynamicData(url: string, epoch: number): void {
  dynamicDataPending.set(true)
  fetchJson<DppDynamicData>(url, 'no-cache')
    .then((doc) => {
      if (epoch === bootEpoch) dynamicData.set(doc)
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err)
      console.warn('[host] dynamic data did not load:', message)
    })
    .finally(() => {
      if (epoch === bootEpoch) dynamicDataPending.set(false)
    })
}

// Whether the URL names an event. The hash is the SPA's
// own deep link into the timeline (see bootstrap.ts), and
// it is read here rather than passed in because the boot
// already resolves `src` against window.location.
function deepLinkedToEvent(): boolean {
  if (typeof window === 'undefined') return false

  // Read through, rather than off, `location`: a boot can
  // run under a window double that carries only what the
  // fetch flow needs.
  const hash = window.location?.hash ?? ''
  return hash.length > 1
}

// Single-snapshot mode: render one frozen version. No
// manifest (so no version list and no chain anchor) and no
// EPCIS sidecar (so no event timeline). The snapshot's own
// proofs still verify via actions.ensureVersionLoaded: an
// eddsa-jcs snapshot is authentic once proofs under two
// distinct keys verify, an ecdsa-sd one when every proof it
// carries does.
function bootFromSnapshot(snap: SignedSnapshot, url: string): void {
  currentVersion.set(snap.version)
  storeSnapshot(snap, url)
}

// Thrown by fetchManifest when the manifest endpoint
// returns 404 or 410. The boot caller maps it to the
// 'retired' load state so the host element renders a
// "this passport has been retired" placeholder instead
// of the generic "could not load" message. The two
// status codes are treated identically: 410 is the
// explicit "intentionally gone" signal, 404 is what
// some authority deployments return for cancelled
// publishers today, and from the SPA's standpoint they
// both mean the same thing - the manifest is no longer
// served.
class ManifestGoneError extends Error {
  readonly status: number
  constructor(status: number, url: string) {
    super(`HTTP ${status} fetching ${url}`)
    this.name = 'ManifestGoneError'
    this.status = status
  }
}

// Cap every boot fetch so a stalled socket (captive
// portal, flaky mobile) rejects into the normal error
// path instead of leaving the boot spinner up forever.
const FETCH_TIMEOUT_MS = 15_000

// Sent on every artefact fetch. The `src` may be the
// passport's own URL, where a publisher implementing
// EN 18216 content negotiation serves either the HTML
// page or the JSON dataset from one URL; asking for
// JSON explicitly keeps that case deterministic.
// Static hosts serving fixed JSON files ignore it.
const ACCEPT_JSON = 'application/ld+json, application/json'

// Fetch the boot source, either a DPP manifest or a single
// signed snapshot, as bytes. 404/410 means the resource is
// gone (the boot caller maps it to the 'retired' load state)
// for both shapes; the shape is then detected by
// `detectArtefact`, and a DPP Manifest is read from the bytes
// themselves.
async function fetchSource(url: string): Promise<Uint8Array> {
  // 'no-cache' revalidates the boot artefact instead of
  // trusting a stale HTTP-cache copy: the manifest is the
  // trust anchor for the whole version list, and a lingering
  // cached one widens the rollback window for free. Version
  // snapshots fetched later keep default caching; their bytes
  // are pinned by the manifest's hashValue, and the verdict
  // layer refetches them past the cache when they miss it.
  const res = await fetch(url, {
    credentials: credentialsFor(url),
    cache: 'no-cache',
    headers: { accept: ACCEPT_JSON },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (res.status === 404 || res.status === 410) {
    throw new ManifestGoneError(res.status, url)
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`)
  }
  return readBytesResponse(res)
}

export interface SnapshotFetchOptions {
  // Read the bytes from the origin instead of the browser's
  // HTTP cache. A publisher that republishes a version URL
  // leaves the visitor holding the previous publish, which
  // renders but no longer matches the manifest; the verdict
  // layer sets this to re-read those bytes before it judges
  // them.
  readonly reload?: boolean

  // The read serves the chain walk, not the paint: ask the
  // browser to schedule it behind the hero image and the
  // key documents that start at the same moment.
  readonly background?: boolean
}

// Pull a version's snapshot bytes from the CDN and
// cache it. Called from actions.ensureVersionLoaded as
// the visitor scrubs to a previously-unloaded version.
export async function fetchSnapshot(
  versionNumber: number,
  options: SnapshotFetchOptions = {},
): Promise<DppSnapshot | null> {
  const epoch = bootEpoch
  const m = manifest.peek()
  if (!m || !manifestUrl) return null
  const entry = m.versions.find((v) => v.number === versionNumber)
  if (!entry) return null
  const url = resolveReference(entry.url, manifestUrl)
  if (!url) return null

  const mode = options.reload ? 'reload' : 'default'
  const priority = options.background ? 'low' : 'auto'
  const raw = await readVersion(entry, url, mode, priority)

  // A reboot landed while this fetch was in flight: the
  // bytes belong to the previous DPP and must not enter
  // the fresh caches (version numbers collide across DPPs).
  if (epoch !== bootEpoch) return null

  // A cache-busting read landed while this default read was
  // in flight. Its bytes came from the origin; these came
  // from the browser's HTTP cache and must not replace them.
  if (!options.reload && rawSnapshots.peek()[versionNumber]) {
    return snapshots.peek()[versionNumber] ?? null
  }
  return storeSnapshot(raw, url, versionNumber)
}

// One version's snapshot. An entry that carries a digest has
// its bytes checked against it before they are decoded; a
// read from the HTTP cache that misses is read again from
// the origin, and bytes the origin serves that miss too fail
// the read. Header-less gzip passes when either the bytes as
// served or what they inflate to carry the digest.
async function readVersion(
  entry: ManifestVersion, url: string, cache: RequestCache,
  priority: RequestPriority = 'auto',
): Promise<SignedSnapshot> {
  const sri = entry.digestSRI
  if (!sri) return fetchJson<SignedSnapshot>(url, cache, priority)
  const first = await fetchDigested(url, sri, cache, priority)
  const bytes = first ?? (cache === 'reload'
    ? undefined
    : await fetchDigested(url, sri, 'reload', priority))
  if (!bytes) {
    throw new Error(
      `v${entry.label ?? entry.number} bytes do not match the manifest`
    )
  }
  return jsonOfBytes<SignedSnapshot>(bytes)
}

// The bytes at `url` when they carry `sri`, inflated when
// they came as gzip; undefined when they do not.
async function fetchDigested(
  url: string, sri: string, cache: RequestCache, priority: RequestPriority,
): Promise<Uint8Array | undefined> {
  const { checkDigest } = await loadDppManifestReader()
  const res = await fetchArtefact(url, cache, priority)
  const served = new Uint8Array(await res.arrayBuffer())
  if (await checkDigest(served, sri)) return inflated(served)
  const bytes = await inflated(served)
  if (bytes !== served && await checkDigest(bytes, sri)) return bytes
  return undefined
}

// Cache one fetched snapshot in both representations: the
// raw bytes for verification + chain hashing, and the
// adapted render model the rendering layer reads. `url` is
// where the snapshot was read from: the base its own
// relative references resolve against.
//
// Under a manifest both caches are keyed by the entry the
// snapshot was read for, whatever the bytes say of
// themselves. A lone snapshot is keyed by the model version:
// a VC snapshot carries its version under credentialSubject,
// so raw.version is absent and only the adapted model has it
// resolved.
function storeSnapshot(
  raw: SignedSnapshot, url: string, entry?: number,
): DppSnapshot {
  const model = toRenderModel(raw, url)
  const key = entry ?? model.version
  rawSnapshots.update((cache) => ({ ...cache, [key]: raw }))
  snapshots.update((cache) => ({ ...cache, [key]: model }))
  return model
}

// Wire shape of the signed snapshot the adapter reads.
// Only the fields the render model needs are declared;
// the raw bytes (full @context, identifiers, regulatory
// scalars, proof) are kept verbatim in rawSnapshots for
// verification.
interface WireSnapshot {
  readonly version: number
  readonly publishedAt: string
  readonly passportAlias?: string
  readonly code?: string

  // The wire ships the GTIN inside the identifiers block;
  // a top-level field is accepted as a fallback (the
  // archive type declares one).
  readonly gtin?: string
  readonly identifiers?: {
    readonly code?: string
    readonly gtin?: string
  }
  readonly dppStatus?: string
  readonly status?: string

  // The product rating sits at the top level per the
  // contract; `product.rating` is accepted as a fallback.
  readonly rating?: unknown
  readonly issuer: Organization
  readonly platform: Organization
  readonly product: WireProduct

  // Properties are nested under product per the contract;
  // a top-level array is accepted as a fallback.
  readonly properties?: ReadonlyArray<WireProperty>
  readonly priorVersion?: number
  readonly priorVersionHash?: string
  readonly changedProperties?: unknown
  readonly proof?: ReadonlyArray<SnapshotProof>
  readonly passportLevel?: unknown
  readonly unitPassportLevel?: unknown
  readonly lotManufacturedOn?: unknown
}

interface WireProduct {
  readonly name?: SnapshotLocalizedText
  readonly brand?: string
  readonly description?: SnapshotLocalizedText
  readonly category?: SnapshotLocalizedText
  readonly weight?:
    | number
    | { readonly value?: unknown; readonly unitCode?: string }
  readonly weightUnit?: string
  readonly images?: ReadonlyArray<SnapshotImage | string>
  readonly downloads?: unknown
  readonly manufacturer?: WireManufacturer
  readonly properties?: ReadonlyArray<WireProperty>
  readonly rating?: unknown
}

// A manufacturer behind an access tier names its row's
// propertyID and tier, as a property row does.
export interface WireManufacturer {
  readonly name?: string
  readonly street?: string
  readonly city?: string
  readonly country?: string
  readonly countryCode?: string
  readonly operatorId?: string
  readonly propertyID?: string
  readonly access?: WireProperty['access']
}

export interface WireProperty {
  readonly propertyID?: string
  readonly key?: string
  readonly name?: SnapshotLocalizedText
  readonly value?: unknown
  readonly unitText?: string
  readonly unitCode?: string
  readonly access?: 'onDemand' | 'legitimateInterest' | 'authorities'
  readonly dynamic?: unknown
}

// UN/CEFACT unit codes mapped to a display unit: every
// code the publisher emits whose symbol reads the same in
// every language. An unmapped code falls through to itself;
// the free-text `unitText` is preferred when the wire
// carries one.
const UNIT_BY_CODE: Readonly<Record<string, string>> = {
  KGM: 'kg', GRM: 'g', MGM: 'mg', TNE: 't', LTR: 'L', MLT: 'ml',
  MTR: 'm', CMT: 'cm', MMT: 'mm', P1: '%',
  WHR: 'Wh', KWH: 'kWh', MWH: 'MWh', WTT: 'W', KWT: 'kW',
  VLT: 'V', AMP: 'A', AMH: 'Ah', OHM: 'Ω', CEL: '°C', MIN: 'min',
}

function unitCodeToText(code: string | undefined): string | undefined {
  if (!code) return undefined
  return UNIT_BY_CODE[code] ?? code
}

// Map the raw signed snapshot to the render model the
// rendering layer reads. Field names align to the SPA's
// internal model: dppStatus -> status, passportAlias /
// identifiers.code -> code, the weight QuantitativeValue
// -> weight + weightUnit, and each property's typed value
// is derived from its shape by classifyWireValue.
// Normalize the wire `changedProperties` block to a
// ChangeSet with always-present string arrays. Returns
// undefined when the block is absent or carries no entries,
// so an empty delta renders nothing rather than an empty
// section. Non-string array members are dropped.
function adaptChangeSet(raw: unknown): ChangeSet | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const o = raw as Record<string, unknown>
  const ids = (v: unknown): ReadonlyArray<string> =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  const set = { added: ids(o.added), removed: ids(o.removed), modified: ids(o.modified) }
  if (!set.added.length && !set.removed.length && !set.modified.length) {
    return undefined
  }
  return set
}

// An ecdsa-sd snapshot is a Verifiable Credential; the
// shared snapshotBody unwraps it to the same flat shape
// the eddsa-jcs snapshot already has, so one adapter
// serves both. The credentialSubject uses the same EN
// 18223 wire fields (language arrays, PropertyValue
// rows), so no per-field translation is needed here.
function unwrapCredential(raw: SignedSnapshot): WireSnapshot {
  return snapshotBody(
    raw as unknown as Record<string, unknown>,
  ) as unknown as WireSnapshot
}

export function toRenderModel(
  raw: SignedSnapshot, base?: string
): DppSnapshot {
  const w = unwrapCredential(raw)
  const changed = adaptChangeSet(w.changedProperties)
  const level = levelOf(w.passportLevel)
  const unitLevel = levelOf(w.unitPassportLevel)
  const lotDate = literalString(w.lotManufacturedOn)
  const absolute = resolverFor(base)
  const rows = w.product?.properties ?? w.properties ?? []
  return {
    version: w.version,
    publishedAt: w.publishedAt,
    code: w.passportAlias ?? w.identifiers?.code ?? w.code ?? '',
    status: canonicalStatus(w.dppStatus ?? w.status),
    issuer: w.issuer,
    platform: w.platform,
    product: adaptProduct(
      w.product, w.rating, w.identifiers?.gtin ?? w.gtin, absolute
    ),
    properties: adaptProperties(rows, absolute),
    ...(typeof w.priorVersion === 'number' ? { priorVersion: w.priorVersion } : {}),
    ...(w.priorVersionHash ? { priorVersionHash: w.priorVersionHash } : {}),
    ...(changed ? { changedProperties: changed } : {}),
    ...(level ? { level } : {}),
    ...(unitLevel ? { unitLevel } : {}),
    ...(lotDate ? { lotManufacturedOn: lotDate } : {}),
    proof: w.proof ?? [],
  }
}

function adaptProduct(
  p: WireProduct | undefined, topRating: unknown, gtin: string | undefined,
  absolute: Resolver
): DppProduct {
  // Rating is top-level in the contract; fall back to
  // product.rating for snapshots that carry it there.
  const rating = canonicalRating(topRating ?? p?.rating)
  const downloads = adaptDownloads(p?.downloads, absolute)
  return {
    name: foldLocale(p?.name),
    brand: p?.brand ?? '',
    description: foldLocale(p?.description),
    ...(p?.category != null ? { category: foldLocale(p.category) } : {}),
    ...(gtin ? { gtin } : {}),
    ...adaptWeight(p),
    images: normalizeImages(p?.images, absolute),
    manufacturer: adaptManufacturer(p?.manufacturer),
    ...(downloads.length ? { downloads } : {}),
    ...(rating ? { rating } : {}),
  }
}

// One document per Link that names a file. Anything else on
// the list is left out, since it would draw as a dead row.
function adaptDownloads(
  raw: unknown, absolute: Resolver
): ReadonlyArray<DppDocument> {
  if (!Array.isArray(raw)) return []
  return raw
    .map((entry) => documentOf(entry, absolute))
    .filter((d): d is DppDocument => !!d)
}

// Read the product weight from either a QuantitativeValue
// object (`{ value, unitCode }`, its value a bare number or
// a decimal typed literal) or a bare number + weightUnit,
// yielding the internal weight + weightUnit pair. Empty
// when there is no usable value.
function adaptWeight(
  p: WireProduct | undefined,
): { weight?: number; weightUnit?: string } {
  const w = p?.weight
  if (typeof w === 'number') {
    return { weight: w, ...(p?.weightUnit ? { weightUnit: p.weightUnit } : {}) }
  }
  if (w && typeof w === 'object') {
    const numeric = numericWireValue(w.value)
    if (numeric != null) {
      const unit = unitCodeToText(w.unitCode)
      return { weight: numeric, ...(unit ? { weightUnit: unit } : {}) }
    }
  }
  return {}
}

function adaptManufacturer(
  m: WireManufacturer | undefined,
): DppManufacturer {
  return {
    name: m?.name ?? '',
    street: m?.street ?? '',
    city: m?.city ?? '',
    country: m?.country ?? regionLiteral(m?.countryCode) ?? '',
    identifier: m?.operatorId ?? ''
  }
}

// Map the wire property rows to the render model. The
// access tier drives the gating fields: an `onDemand` row
// carries its propertyID as the `namespace` the ?show=
// filter matches and stays hidden until unlocked; the
// non-public tiers (`legitimateInterest`, `authorities`)
// are dropped here so they never paint from the public
// bytes (the post-auth fetch supplies the rows a signed-in
// reader may see). The value surface is classified by
// shape, then a grouping pass keeps accordion runs
// coherent.
function adaptProperties(
  rows: ReadonlyArray<WireProperty>, absolute: Resolver,
): ReadonlyArray<PropertyValue> {
  const isPublic = (r: WireProperty): boolean =>
    r.access !== 'legitimateInterest' && r.access !== 'authorities'
  return buildRows(rows.filter(isPublic), buildPublicRow, absolute)
}

// Adapt the rows of a signed-in reader's view for the
// additional-data section. The view holds the public rows
// beside the restricted rows this reader may see: the
// `legitimateInterest` rows, which no public view carries,
// and the `onDemand` rows, which a credential's public view
// withholds. Rows of both tiers are surfaced with a
// namespace, which lands them in the detail table, and
// without the `onDemand` flag: they show with no `?show=`
// token. The public rows already paint from the snapshot
// and are left out; an `onDemand` row the public bytes
// carry as well paints once, with these (dpp-properties).
//
// `readUrl` is the absolute URL the view was read from, on
// the publisher's own host, where the reader's session
// lives. A root path in the view (a restricted document,
// `/api/dpps/<code>/files/<digest>.pdf`) names a file on
// that host and resolves there; the asset host holds the
// public copies alone.
export function adaptPrivateRows(
  rows: ReadonlyArray<WireProperty>, readUrl?: string
): ReadonlyArray<PropertyValue> {
  const served = rows.filter((r) => isReaderTier(r.access))
  const absolute = resolverFor(readUrl, readUrl)
  return buildRows(served, buildPrivateRow, absolute)
}

// The manufacturer a signed-in reader's view names behind a
// tier, for the address strip. Undefined for a public one,
// which paints from the snapshot.
export function adaptPrivateManufacturer(
  m: WireManufacturer | undefined
): DppManufacturer | undefined {
  return isReaderTier(m?.access) ? adaptManufacturer(m) : undefined
}

// The tiers the private-properties endpoint serves a reader.
// `authorities` rows go out through the authority API alone,
// so one arriving here is dropped.
function isReaderTier(access: WireProperty['access']): boolean {
  return access === 'legitimateInterest' || access === 'onDemand'
}

// The rows of the live block. Each row the snapshot marks
// dynamic shows the document's reading for its propertyID,
// or else its own reading at publish; then come readings
// the snapshot marks no row for, labelled by their term.
// `readings` is null when no verified document is there. A
// reading without a value, or one that is not a scalar,
// counts as none.
export function composeLiveRows(
  snapshotRows: ReadonlyArray<PropertyValue>,
  readings: ReadonlyArray<DynamicDataValue> | null,
): ReadonlyArray<LiveRow> {
  const byKey = new Map<string, LiveRow['value']>()
  for (const r of readings ?? []) {
    if (r.value == null) continue
    const unit = r.unitText ?? unitCodeToText(r.unitCode)
    const kind = classifyWireValue(r.value, unit)
    if (kind.type === 'scalar') byKey.set(r.propertyID, kind)
  }
  const marked = snapshotRows
    .filter(propertyIsKind('scalar'))
    .filter((p) => p.dynamic)
  const keys = new Set(marked.map((p) => p.key))
  const unmarked = [...byKey]
    .filter(([key]) => !keys.has(key))
    .map(([key, value]) => ({ key, name: key, value, live: true }))
  return [
    ...marked.map((p) => {
      const reading = byKey.get(p.key)
      const value = reading ?? p.value
      return { key: p.key, name: p.name, value, live: reading != null }
    }),
    ...unmarked,
  ]
}

function buildRows(
  rows: ReadonlyArray<WireProperty>,
  build: (r: WireProperty, value: PropertyValueKind) => PropertyValue,
  absolute?: Resolver,
): ReadonlyArray<PropertyValue> {
  const kinds = bridgeLongTextGroups(
    rows.map((r) => {
      const unit = r.unitText ?? unitCodeToText(r.unitCode)
      return classifyWireValue(r.value, unit, absolute)
    }),
  )
  return rows.map((r, i) => build(r, kinds[i]))
}

function buildPublicRow(
  r: WireProperty, value: PropertyValueKind,
): PropertyValue {
  const key = r.propertyID ?? r.key ?? ''
  const gated = r.access === 'onDemand'
  return {
    key,
    name: foldLocale(r.name),
    value,
    ...(gated ? { namespace: key, onDemand: true } : {}),
    ...(r.dynamic === true ? { dynamic: true } : {}),
  }
}

function buildPrivateRow(
  r: WireProperty, value: PropertyValueKind,
): PropertyValue {
  const key = r.propertyID ?? r.key ?? ''
  return {
    key,
    name: foldLocale(r.name),
    value,
    namespace: key,
    ...(r.dynamic === true ? { dynamic: true } : {}),
  }
}

type Resolver = (ref: string) => string

// Media references ship as root paths so a passport stays
// portable across mirrors: they land on `root`, the asset
// host unless the caller names another, and any other
// relative reference on `base`, the URL the document was
// read from. Resolving them against the surrounding page
// instead points them at a host that may hold none of the
// media, and misses the preload the page issued against the
// real one. With no base (a bare adapter call outside a
// fetch) the references stand as they are, for the browser
// to resolve against the document.
function resolverFor(
  base: string | undefined, root?: string
): Resolver {
  return (ref) => base ? resolveReference(ref, base, root) ?? ref : ref
}

// Coerce a flat-string image entry to the {thumbnail,
// large} pair the gallery reads, and resolve both
// references.
function normalizeImages(
  images: ReadonlyArray<SnapshotImage | string> | undefined,
  absolute: Resolver
): ReadonlyArray<SnapshotImage> {
  if (!images || images.length === 0) return []

  const after: SnapshotImage[] = []
  for (const entry of images) {
    const pair = typeof entry === 'string'
      ? { thumbnail: entry, large: entry }
      : entry
    const variants = normalizeVariants(pair.variants, absolute)

    // One candidate says no more than `src` already
    // does, so it is dropped rather than rendered as a
    // srcset the browser has no choice within.
    after.push({
      thumbnail: absolute(pair.thumbnail),
      large: absolute(pair.large),
      ...(variants.length > 1 ? { variants } : {})
    })
  }
  return after
}

// Keep the renditions that name both a URL and a usable
// intrinsic width, narrowest first. A width the publisher
// left out, set to zero or wrote as something other than a
// number would make the browser's pick meaningless, so that
// rendition drops out and the rest still stand.
function normalizeVariants(
  variants: ReadonlyArray<ImageVariant> | undefined,
  absolute: (url: string) => string
): ReadonlyArray<ImageVariant> {
  if (!variants || variants.length === 0) return []
  return variants
    .filter((v) => v?.url && Number.isFinite(v.width) && v.width > 0)
    .map((v) => ({ url: absolute(v.url), width: Math.round(v.width) }))
    .sort((a, b) => a.width - b.width)
}

// Which credentials mode an artefact fetch asks for. The
// shell preloads what the boot needs, and the browser hands
// a preload over only when the fetch asks for it the same
// way, credentials mode included. A link states that mode
// through its `crossorigin` attribute, which spells
// 'same-origin' or 'include' and has no word for 'omit', so
// an artefact fetched with 'omit' can never match one and
// is downloaded a second time.
//
// Cross-origin, 'same-origin' attaches no credentials, so
// asking that way costs nothing and collects the preload.
// On the page's own origin the two modes differ for real:
// 'same-origin' would send the visitor's cookies along with
// a passport fetch, so there the renderer keeps 'omit' and
// pays for the second download.
function credentialsFor(url: string): RequestCredentials {
  return isCrossOrigin(url) ? 'same-origin' : 'omit'
}

function isCrossOrigin(url: string): boolean {
  // A boot can run under a window double that carries only
  // what the fetch flow needs, so read through `location`.
  const here = window?.location?.href
  if (!here) return false
  try {
    return new URL(url, here).origin !== new URL(here).origin
  } catch {
    return false
  }
}

// The base a root path resolves against: the `asset-host`
// attribute, else the `src` the element booted from, both
// read against the page, else the page itself. Undefined
// outside a browser before any boot.
export function assetBase(): string | undefined {
  const page = pageHref()
  return namedAssetHost(page) ?? manifestUrl ?? page
}

// Resolve a reference a passport file carries. A root path
// names a file on the asset host; any other relative
// reference belongs to the document it was read from; an
// absolute one stands as written. `base` is the asset host,
// a parameter so a caller holding its own reading of it can
// pass that in.
export function resolveReference(
  ref: string | undefined, documentUrl: string,
  base: string | undefined = assetBase()
): string | null {
  if (!ref) return null
  const against = isRootPath(ref) ? base ?? documentUrl : documentUrl
  return absoluteUrl(ref, against) ?? null
}

// One leading slash: `//host/x` is a scheme-relative URL,
// which belongs to its document like any other reference.
function isRootPath(ref: string): boolean {
  return ref.startsWith('/') && !ref.startsWith('//')
}

function namedAssetHost(page: string | undefined): string | undefined {
  return config.assetHost ? absoluteUrl(config.assetHost, page) : undefined
}

function pageHref(): string | undefined {
  return typeof window === 'undefined' ? undefined : window.location?.href
}

function absoluteUrl(
  ref: string, base: string | undefined
): string | undefined {
  try {
    return new URL(ref, base).toString()
  } catch {
    return undefined
  }
}

async function fetchJson<T>(
  url: string, cache: RequestCache = 'default',
  priority: RequestPriority = 'auto',
): Promise<T> {
  return readJsonResponse<T>(await fetchArtefact(url, cache, priority))
}

async function fetchArtefact(
  url: string, cache: RequestCache, priority: RequestPriority,
): Promise<Response> {
  const res = await fetch(url, {
    credentials: credentialsFor(url),
    cache,
    priority,
    headers: { accept: ACCEPT_JSON },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`)
  }
  return res
}
