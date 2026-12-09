/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The shared signal store. Every component reads from
 * here; mutations live in `actions.ts`, gesture input
 * lives in `gestures.ts`, one-shot lifecycle in
 * `bootstrap.ts`. This file is *just* signals + the
 * computed derivations that fan out from them.
 *
 * The actual fetch flow lives in `src/host.ts`. State
 * here is a thin layer of derivations on top of the
 * host signals (manifest, snapshots, events, EPCIS).
 * Components that read the derivations expect data to
 * be loaded; the root `<transpareo-time-machine>`
 * element gates mounting on `host.loadState === 'ready'`
 * so consumers never see a null underneath.
 */
import { signal, computed } from '@/reactive/signals'
import { config } from '@/config'
import { canonicalStatus } from '@/types'
import type {
  DppEvent, DppProduct, DppSnapshot, EventType, PropertyValue,
} from '@/types'
import { withdrawalOf, type Withdrawal } from '@/withdrawal'
import { snapshotBody } from '@/artefact-detect'
import * as host from '@/host'
import type { VersionState } from '@/archive'
import {
  eventNote, eventTime, eventVersion,
  type EpcisDocument, type EpcisObjectEvent
} from '@/epcis'
import type { SignatureResult } from '@/crypto/verify'
import { verdictIdentity } from '@/verifier-verdict'

// ---- Active archive (manifest is the entry-point
// artefact; events sidecar and EPCIS document are
// fetched alongside the current snapshot).
export const manifest = host.manifest
export const epcisDocument = host.epcisDocument
export const versionStates =
  signal<Record<number, VersionState>>({})

// Verdict of a single platform signature bound to a whole
// artefact: the manifest's version list, the events
// sidecar, or the dynamic-data document. 'pending' until
// the check resolves; 'absent' when the artefact carries
// no signature; otherwise the resolved signature result.
export type SignatureProofState = SignatureResult | 'absent' | 'pending'

// Manifest version-list signature (shared across versions).
export const manifestProofState = signal<SignatureProofState>('pending')

// Events sidecar (EPCIS document) signature, judged once
// the feed lands. The proof modal shows it beside the
// manifest signature; the timeline shows the feed only
// once it clears (see timelineFeed).
export const eventsProofState = signal<SignatureProofState>('pending')

// The events feed the timeline is built from: the document
// once it names this passport and its signature clears the
// policy the live values clear (see
// actions.ensureEventsVerified). Null while the feed is in
// flight or being judged, and it stays null when the feed
// fails.
export const timelineFeed = signal<EpcisDocument | null>(null)

// True while the timeline cannot yet tell whether it has
// events: the feed is in flight, or it has landed and its
// verdict is still out. The boot waits for neither (see
// host.ts), so the timeline holds its strip's space on this
// from the first paint, and the card stays put when the
// events appear.
export const eventsPending = computed(
  () => host.eventsPending()
    || (epcisDocument() != null && eventsProofState() === 'pending')
)

// Dynamic-data document signature, judged when the
// document lands. The version verdict never reads it; the
// live values paint only once it clears (see
// actions.liveDataIsShowable).
export const dynamicDataProofState = signal<SignatureProofState>('pending')

// Lookup table keyed by `transpareo:dppEventId` so a
// DppEvent row can resolve its matching EPCIS event in
// O(1) without re-scanning the eventList on every read.
export const epcisByEventId = computed<
  Record<string, EpcisObjectEvent>
>(() => {
  const out: Record<string, EpcisObjectEvent> = {}
  const doc = timelineFeed()
  if (!doc) return out
  for (const ev of doc.epcisBody.eventList) {
    const id = ev['transpareo:dppEventId']
    if (typeof id === 'string') out[id] = ev
  }
  return out
})

// ---- Event list, derived from the EPCIS document once
// it has cleared its checks (timelineFeed).
// A publisher serves a single events sidecar (the
// EPCIS file, served at `manifest.epcisUrl`), with the
// renderer-specific fields carried as `transpareo:*`
// extensions on each ObjectEvent. The brand's note on an
// event rides `schema:description`; it and the version
// number are read in every shape a file has been signed in
// (see eventNote, eventVersion). The file names no actor,
// so `actorLabel` stays absent.
//
// Filter on `private` is defensive against an issuer
// mis-publishing a regulator-only event into the
// public feed.
export const events = computed<ReadonlyArray<DppEvent>>(() => {
  const doc = timelineFeed()
  if (!doc) return []
  const out: DppEvent[] = []
  for (const ev of doc.epcisBody.eventList) {
    const event = epcisToDppEvent(ev)
    if (event && !event.private) out.push(event)
  }
  return out
})

function epcisToDppEvent(ev: EpcisObjectEvent): DppEvent | null {
  const id = ev['transpareo:dppEventId']
  const eventType = ev['transpareo:eventType']
  if (typeof id !== 'string' || typeof eventType !== 'string') {
    return null
  }
  const versionNumber = eventVersion(ev['transpareo:versionNumber'])
  const statusFrom = ev['transpareo:statusFrom']
  const statusTo = ev['transpareo:statusTo']
  const actorLabel = ev['transpareo:actorLabel']
  const description = eventNote(ev['schema:description'])
  return {
    id,
    eventType: eventType as EventType,
    occurredAt: ev.eventTime,
    ...(typeof actorLabel === 'string' ? { actorLabel } : {}),
    ...(typeof statusFrom === 'string'
      ? { statusFrom: canonicalStatus(statusFrom) } : {}),
    ...(typeof statusTo === 'string'
      ? { statusTo: canonicalStatus(statusTo) } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(versionNumber !== undefined ? { versionNumber } : {})
  }
}

export const sortedEvents = computed<ReadonlyArray<DppEvent>>(
  () => [...events()].sort(
    (a, b) => eventTime(a.occurredAt) - eventTime(b.occurredAt),
  ),
)

// ---- Focus & hover.
export const focusedEventId = signal<string | null>(null)
export const hoveredEventId = signal<string | null>(null)

export const focusedEvent = computed(() => {
  const id = focusedEventId()
  return id
    ? events().find((e) => e.id === id) ?? null
    : null
})

export const focusIndex = computed(() => {
  const id = focusedEventId()
  const list = sortedEvents()
  if (!id) return list.length - 1
  const idx = list.findIndex((e) => e.id === id)
  return idx >= 0 ? idx : list.length - 1
})

// The event the timeline is settled on. The focused id
// arrives from the URL fragment before the feed does, so
// nothing guarantees it names an event that exists: a link
// made against an older feed, or one a copy-paste appended
// a query string to, names nothing. Such an id resolves to
// the newest event, so an open history always has exactly
// one event picked, with a details panel and working nav
// arrows. The strip's active dot, the nav arrows and the
// panel all read this one answer.
export const activeEvent = computed<DppEvent | null>(
  () => sortedEvents()[focusIndex()] ?? null
)

// Visitor is "on current" whenever the displayed
// snapshot matches the live one. True while the
// timeline is hidden, since the page reads as live
// again, and also true when the focused event
// resolves to the latest publication: e.g. clicking
// the most recent inspection chip resolves to the
// latest version because nothing was published in
// between, so the page shows current content and the
// "historical view" badge would be misleading.
export const isOnCurrent = computed(
  () => activeVersionNumber() === latestVersion()
)

// ---- Active version (drives chip + lazy verify). In
// manifest mode this mirrors the manifest's currentVersion;
// in single-snapshot mode it is the lone snapshot's version.
// `host.currentVersion` carries both.
export const latestVersion = computed(() => host.currentVersion())

// The publication an event shows. Its own version when it
// triggered a publish; otherwise, for an inspection,
// ownership transfer or other non-publishing event, walk
// back through the timeline to the most recent publication
// AT or before the event's timestamp. That's the DPP state
// as it stood when the inspection happened, not whatever
// the newest publication happens to be today. A DPP
// Manifest dates its versions itself, so under one the
// package's by-date rule answers first and the walk back
// only where it finds no version.
//
// One rule behind every reading of "which version is on
// screen": the rendered snapshot, the chip's verdict, the
// lazily verified version and the identity the element
// reports all resolve through here, so they cannot drift
// apart on an event that published nothing.
function versionForEvent(ev: DppEvent | null): number {
  if (!ev) return latestVersion()
  if (ev.versionNumber != null) return ev.versionNumber

  const at = eventTime(ev.occurredAt)
  const dated = host.versionOnDate(at)
  if (dated !== undefined) return dated

  const list = sortedEvents()
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i]
    if (
      e.versionNumber != null
      && eventTime(e.occurredAt) <= at
    ) {
      return e.versionNumber
    }
  }
  return latestVersion()
}

export const activeVersionNumber = computed<number>(() => {
  // Hiding the timeline shelves the focused event and the
  // card goes back to the live snapshot, so the version
  // goes back with it.
  if (timelineState() === 'hidden') return latestVersion()
  return versionForEvent(focusedEvent())
})

// ---- Snapshot resolution + rendered product.
// activeSnapshot is the single source of truth for the
// rendered page: each per-version artefact is self-
// contained (issuer + product + composition + events-
// scoped fields + proof) so renderedProduct collapses
// to a pass-through of activeSnapshot.product.
//
// These derivations are non-null because the root
// `<transpareo-time-machine>` element gates mounting
// of the inner tree on `host.loadState === 'ready'`.
// Calling any of them before data is loaded throws,
// and components only subscribe to them after the
// element has connected them to the DOM, so the
// invariant holds at runtime.
const currentSnapshot = computed<DppSnapshot>(
  () => requireSnapshot(host.snapshots()[latestVersion()], 'current'),
)

export function snapshotForVersion(v: number | undefined): DppSnapshot | null {
  if (v == null) return null
  return host.snapshots()[v] ?? null
}

export const activeSnapshot = computed<DppSnapshot>(() => {
  if (timelineState() === 'hidden') return currentSnapshot()

  // Mobile swipe preview: setupOverlay in dpp-deck sets
  // previewEventId to the swipe target so the live
  // .card (behind the overlay clone) renders that
  // version's content while the gesture is still open.
  // focusedEventId stays put; only a completed commit
  // moves the actual focus.
  const previewId = previewEventId()
  const preview = previewId
    ? events().find((e) => e.id === previewId) ?? null
    : null
  if (preview) {
    const snap = snapshotForVersion(versionForEvent(preview))
    if (snap) return snap
  }

  return snapshotForVersion(activeVersionNumber()) ?? currentSnapshot()
})

export const renderedProduct = computed<DppProduct>(
  () => activeSnapshot().product,
)

// Flat data rows the renderer reads off the active
// snapshot. Each row's `value.type` chooses the
// presentation surface; `namespace` + `onDemand`
// carry access-gating. On the current version the rows
// marked dynamic leave the static surfaces: they show in
// the live block, with today's reading where one exists.
export const renderedPresentation = computed<ReadonlyArray<PropertyValue>>(
  () => {
    const rows = activeSnapshot().properties
    return isOnCurrent() ? rows.filter((p) => !p.dynamic) : rows
  },
)

// Convenience: the issuer carried on the active
// snapshot. Read by the brandbar, footer, and
// verification modal.
export const activeIssuer = computed(
  () => activeSnapshot().issuer,
)

// The platform's display name read off the active
// snapshot. The verification modal labels the platform
// authority with this so the proof chain stays in sync
// with whatever the issuer signed against, no hardcoded
// brand fallback.
export const activePlatform = computed(
  () => activeSnapshot().platform,
)

// The passport being out of circulation: voided, or
// superseded, or both. Null while it stands, which is
// every passport that never reached either state.
//
// The manifest answers whenever there is one, and no
// snapshot is consulted then: an archived version says
// what it said on the day it was signed, and a withdrawal
// is a fact about the carrier rather than a correction of
// the record. So the band does not move as the visitor
// scrubs the timeline. A DPP served as a lone document has
// no manifest beside it and states the withdrawal on
// itself, so that document answers instead.
export const withdrawal = computed<Withdrawal | null>(() => {
  const m = manifest()
  if (m) return withdrawalOf(m)
  return withdrawalOf(loneDocumentBody())
})

// The wire bytes of a lone document boot, unwrapped from
// the credential envelope when it came in one. Read from
// the raw side rather than the adapted snapshot: these
// keys are the carrier's, not the product's, and the
// render model has no business carrying them.
function loneDocumentBody(): Record<string, unknown> | null {
  const raw = host.rawSnapshots()[host.currentVersion()]
  if (!raw) return null
  return snapshotBody(raw as unknown as Record<string, unknown>)
}

// Whether the verification chip renders at all. An
// explicit show-verification-mark attribute wins both
// ways; without one, a lone snapshot that never claimed
// verifiability (no manifest, no proof) renders with no
// verification chrome, so an unsigned foreign DPP is not
// badged for lacking what it never promised. A manifest
// DPP always shows the chip: there an unverifiable
// snapshot is a signed publication missing its proof,
// which the question mark must surface. A plain function
// rather than a computed: `config` is not a signal, and
// the one caller (the brandbar) reads this once at mount.
export function verificationMarkVisible(): boolean {
  if (config.showVerificationMark === false) return false
  if (config.showVerificationMark === true) return true
  return manifest() != null || activeSnapshot().proof.length > 0
}

// The verification verdict for the active version, as the
// chip reads it. A preview of a not-yet-published passport is
// a draft AND unsigned (no proof set), so it has nothing to
// verify: it resolves to 'draft' rather than spinning on
// 'pending' forever or tripping the proof gate into a
// misleading 'failed'.
//
// Both conditions are required. A signed snapshot that
// names the draft stage still shows its real verdict, and
// an unsigned one that names another stage, or none this
// build knows, reads as unverifiable below.
export const verifyResult = computed<
  'pending' | 'verified' | 'failed' | 'draft' | 'unverifiable'
>(() => {
  const snap = activeSnapshot()
  if (snap.status === 'draft' && snap.proof.length === 0) return 'draft'

  // Published without a proof: nothing to verify, and no
  // outcome of the verify machinery can change that, so
  // the state derives straight from the data (no pending
  // phase). The chip shows a question mark and the proof
  // modal explains that no verification is possible.
  if (snap.proof.length === 0) return 'unverifiable'

  // A verify that judged nothing (an unshipped
  // cryptosuite) reads the same way; the flag is never set
  // by a thrown verify, whose failure is real.
  const state = versionStates()[activeVersionNumber()]
  if (state?.status === 'failed' && state.unverifiable) {
    return 'unverifiable'
  }
  return state?.status ?? 'pending'
})

// Whether the verified active version may carry the
// platform's name: its identity tier (verifier-verdict) is
// 'pinned' or 'bound'. A name the snapshot merely claims
// earns nothing. The manifest signature counts while one is
// judged; a passport without a manifest has none to judge.
export const platformNamed = computed<boolean>(() => {
  const state = versionStates()[activeVersionNumber()]
  if (state?.status !== 'verified') return false
  const proof = manifestProofState()
  const judged = proof === 'pending' ? 'absent' : proof
  const signature = manifest() == null ? null : judged
  const tier = verdictIdentity(
    state.result, config.pinnedPlatformKeys, signature,
    activePlatform().did, host.getManifestUrl() ?? ''
  )
  return tier !== 'unconfirmed'
})

// ---- Available locales for the language picker. In
// manifest mode the publisher declares them; in single-
// snapshot mode (no manifest) derive them from the locale
// keys present in the snapshot's localized strings (name /
// description / category / property names). Also covers a
// manifest that omits the list.
export const availableLocales = computed<ReadonlyArray<string>>(() => {
  const declared = manifest()?.availableLocales
  if (declared && declared.length) return declared
  return localesFromSnapshot(activeSnapshot())
})

function localesFromSnapshot(
  snap: DppSnapshot,
): ReadonlyArray<string> {
  const set = new Set<string>()
  const collect = (text: unknown): void => {
    if (text && typeof text === 'object' && !Array.isArray(text)) {
      for (const key of Object.keys(text)) set.add(key)
    }
  }
  collect(snap.product.name)
  collect(snap.product.description)
  collect(snap.product.category)
  for (const row of snap.properties) collect(row.name)
  return [...set].sort()
}

function requireSnapshot(
  s: DppSnapshot | undefined, which: string,
): DppSnapshot {
  if (!s) {
    throw new Error(`state.${which}Snapshot read before data loaded`)
  }
  return s
}

// ---- Timeline visual state machine.
// hidden   -> live card only. Centred "See N versions"
//             button above the card. Deck shadows are
//             not rendered (saves compute).
// expanded -> strip + year labels + dots, with the
//             event-details panel below. The deck
//             shadow stack animates into view.
// full     -> all event cards in a two-row layout
//             below the strip, no details panel.
export type TimelineState = 'hidden' | 'expanded' | 'full'

export const timelineState =
  signal<TimelineState>('hidden')

// Display surface for the event-details panel.
// Hover takes precedence over focus, which beats the
// implicit "latest" so the panel always has content
// while the timeline is expanded. An id that names no
// event falls through instead of blanking the panel.
export const displayedEvent = computed<DppEvent | null>(() => {
  const list = sortedEvents()
  const hover = hoveredEventId()
  const hovered = hover ? list.find((e) => e.id === hover) : undefined
  return hovered ?? activeEvent()
})

// ---- Viewport-driven layout switch.
// Single source of truth for the responsive cut-over to
// the mobile presentation: full-bleed live card, no
// shadow stack, horizontal-only drag with a peek
// behind. Threshold matches the .card breakpoint in
// transpareo-time-machine.scss.
const MOBILE_BREAKPOINT_PX = 830
export const isMobile = signal<boolean>(
  typeof window !== 'undefined'
    && window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT_PX}px)`).matches,
)
if (typeof window !== 'undefined') {
  const mql = window.matchMedia(
    `(max-width: ${MOBILE_BREAKPOINT_PX}px)`,
  )
  mql.addEventListener('change', (e) => isMobile.set(e.matches))
}

// Preview of the version the live card should render
// during a mobile swipe. Decoupled from focusedEventId
// so the timeline dot doesn't flash to the target until
// the swipe actually commits. `activeSnapshot` reads
// this; everything else (focusIndex, displayedEvent,
// verifyResult) stays tied to focusedEventId.
export const previewEventId = signal<string | null>(null)

// ---- Deck drag / multi-step animation state.
//
// `dragProgress in [-N, N]`: negative pulls the deck
// toward the next/newer slot; positive toward older.
// During a gesture the value tracks input; on release
// the residual eases back to 0 (commit or abort) via
// `actions.animateDragTo`.
export const SHADOW_DEPTH_CAP = 5
export const NAV_VISUAL_CAP = 12
export const RELEASE_ANIM_MS = 200

export const dragProgress = signal(0)
export const dragActive = signal(false)
export const isResidualNav = signal(false)
export const outStartDrag = signal(0)
export const lastNavDir = signal<'l' | 'r'>('l')

// ---- Boot reset.
// Returns every per-boot signal to its initial value.
// Called by the root element when a later `src` attribute
// reboots it (host.bootFrom clears the host caches; this
// clears the derivation layer's own state so DPP A's
// verdicts, focus, and gesture state don't leak into
// DPP B). Viewport state (isMobile) is boot-independent.
export function resetBootState(): void {
  versionStates.set({})
  manifestProofState.set('pending')
  eventsProofState.set('pending')
  timelineFeed.set(null)
  dynamicDataProofState.set('pending')
  focusedEventId.set(null)
  hoveredEventId.set(null)
  previewEventId.set(null)
  timelineState.set('hidden')
  dragProgress.set(0)
  dragActive.set(false)
  isResidualNav.set(false)
  outStartDrag.set(0)
}

// ---- Re-export the version state types so child
// components can import them without reaching into
// `archive`.
export type { VersionState }
