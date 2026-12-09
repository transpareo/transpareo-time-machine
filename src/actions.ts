/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Mutations on the shared signal store. Components
 * call into these instead of writing signals directly,
 * so the intent ("navigate to event N", "dismiss the
 * banner") is named and grep-able.
 *
 * Pure derivations live in `state.ts`; gesture input
 * lives in `gestures.ts`; one-shot lifecycle lives in
 * `bootstrap.ts`.
 */
import {
  versionStates,
  focusedEventId, hoveredEventId,
  sortedEvents, focusIndex,
  timelineState,
  dragProgress, dragActive, isResidualNav,
  outStartDrag, lastNavDir,
  NAV_VISUAL_CAP, RELEASE_ANIM_MS,
} from '@/state'
import * as host from '@/host'
import type {
  DppDynamicData, DppManifest, SignedSnapshot, VersionState,
} from '@/archive'
import { snapshotBody } from '@/artefact-detect'
import {
  verifyManifestSignature, hexChainHashOfSnapshot,
} from '@/crypto/verify'
import type {
  ProofEntryResult, SignatureResult, VerificationResult,
} from '@/crypto/verify'
import { verifySnapshotAnySuite } from '@/crypto/dispatch'
import {
  manifestProofState, eventsProofState, dynamicDataProofState, timelineFeed,
  type SignatureProofState,
} from '@/state'
import type { EpcisDocument } from '@/epcis'
import { config } from '@/config'
import {
  artefactSignatureAcceptable, type ArtefactSignatureState,
} from '@/verifier-verdict'
import { revocationStatus, type RevocationStatus } from '@/revoked-roots'
import { effect } from '@/reactive/signals'
import { describeError } from '@/errors'

// Verify the manifest's single platform signature once and
// share the result across every version's verdict. The
// manifest signature authenticates the version list itself
// (currentVersion, each version's url/hashValue, voidedAt),
// which the per-snapshot proofs do not cover. The verdict is
// cached until a reboot (one manifest per boot) or a
// re-verify retry, which drops it so a transient key-host
// failure does not outlive the click meant to clear it.
let manifestVerifyPromise: Promise<ArtefactSignatureState> | null = null
function verifyManifest(): Promise<ArtefactSignatureState> {
  if (manifestVerifyPromise) return manifestVerifyPromise
  const m = host.manifest.peek()

  // 'absent' (manifest present but unsigned) is kept apart
  // from null (no manifest at all, the single-snapshot boot):
  // a pinned build must reject the former (a stripped
  // signature) while the latter has no version list to gate.
  manifestVerifyPromise = (
    m
      ? manifestSignature(m).then((res) => res ?? ('absent' as const))
      : Promise.resolve(null)
  )
    .then((res) => {
      manifestProofState.set(res ?? 'absent')
      return res
    })
    .catch((err) => {
      // A throw here is a real failure (canonicalization or
      // hashing blew up), not a tolerable missing signature.
      // Fail closed: surface an invalid entry so the verdict
      // gate rejects the version instead of treating it as
      // unsigned.
      console.warn('[manifest] signature verify threw:', err)
      const errored: ProofEntryResult = {
        index: 0,
        verificationMethod: '',
        status: 'invalid',
        proofValue: '',
        pinned: false,
        issuerPinned: false,
        reason: `manifest signature verify threw: ${describeError(err)}`,
      }
      manifestProofState.set(errored)
      return errored
    })
  return manifestVerifyPromise
}

// A DPP Manifest's proof is judged on the document as read,
// by the package that defines it, loaded as a chunk of its
// own with the reader. On the manifest published
// before it, every DID key of the signature must live under
// the manifest's platform.did; one that names none binds to
// no DID at all.
function manifestSignature(m: DppManifest): Promise<SignatureResult | null> {
  const document = m.document
  if (document) {
    return import('@/crypto/manifest-proof').then(
      (proof) => proof.verifyDppManifestProof(
        document, config.pinnedPlatformKeys,
      ),
    )
  }
  return verifyManifestSignature(
    m as unknown as Record<string, unknown>,
    config.pinnedPlatformKeys,
    m.platform?.did ?? '',
  )
}

// Verify the events sidecar's document-level platform
// signature once and cache the verdict for the page's
// lifetime. The EPCIS file the timeline is built from
// carries one document signature under
// `transpareo:signature` (a bare `signature` in older
// files), the manifest's scheme, so the same verifier
// checks it: JCS-canonical body minus that key, under the
// suite the proof names and the curve of the platform key
// (Ed25519, P-256 or P-384). Each event's own
// signature, there for a consumer that takes one event out,
// is not re-checked here; it rides inside the signed body,
// so the document signature already covers it. Idempotent:
// the first call kicks the verify off and later calls are
// no-ops.
//
// The feed must name this passport before its signature
// counts for anything, as the dynamic-data document must.
// The proof modal's events badge shows the verdict either
// way; the timeline is handed the feed only when the
// verdict clears signatureIsAcceptable, the policy the live
// values clear. A genuinely unsigned feed resolves to
// 'absent', which an unpinned build tolerates.
//
// The boot no longer waits for the feed, so this can be
// called before it lands. A verdict must not be latched
// then: judging an absent document as 'absent' and
// memoising it would leave a feed that arrives a moment
// later reading as unsigned for the rest of the visit.
// While a feed is still coming, the state stays 'pending'
// and bootstrap.ts calls this again on arrival.
let eventsVerifyPromise: Promise<void> | null = null
export function ensureEventsVerified(): void {
  if (eventsVerifyPromise) return
  const doc = host.epcisDocument.peek()
  if (!doc && host.eventsPending.peek()) return
  const epoch = host.currentBootEpoch()
  eventsVerifyPromise = judgeFeed(doc).then((state) => {
    if (epoch !== host.currentBootEpoch()) return

    // The feed goes in before the verdict: whatever waits
    // on the verdict finds the events there when it lands.
    if (doc && signatureIsAcceptable(state)) timelineFeed.set(doc)
    eventsProofState.set(state)
  })
}

// The feed's verdict: 'absent' when no feed came, invalid
// when it names another passport, else its signature's.
function judgeFeed(
  doc: EpcisDocument | null
): Promise<ProofEntryResult | 'absent'> {
  if (!doc) return Promise.resolve('absent')
  const code = host.manifest.peek()?.code
  const foreign = foreignFeed(doc, code)
  if (foreign) return Promise.resolve(invalidEntry(foreign))
  return judgeSidecar(doc, 'events')
}

// Why the feed belongs to another passport, or null when it
// names this one. Feeds name it under `transpareo:code`;
// those signed before that key was namespaced carry a bare
// `code`, as they carry a bare `signature`. A feed naming
// neither is held to its signature alone, as a dynamic-data
// document without `@id` or `issuer` is held to its code.
function foreignFeed(
  doc: EpcisDocument, code: string | undefined
): string | null {
  const named = doc['transpareo:code'] ?? doc.code
  if (named === undefined || named === code) return null
  return `events feed names passport ${named}, not ${code}`
}

// Verify the dynamic-data document once it lands, and keep
// the verdict for the page's lifetime. The document must
// name this passport before its signature counts for
// anything: a signed document of another passport verifies
// perfectly and says nothing about this one. It is checked
// against the current version's snapshot, so until both are
// there the state stays 'pending'; bootstrap.ts calls this
// again as they arrive.
let dynamicVerifyPromise: Promise<void> | null = null
export function ensureDynamicDataVerified(): void {
  if (dynamicVerifyPromise) return
  const doc = host.dynamicData.peek()
  const snapshot = host.rawSnapshots.peek()[host.currentVersion.peek()]
  if (!doc || !snapshot) return
  const epoch = host.currentBootEpoch()
  const body = snapshotBody(snapshot as unknown as Record<string, unknown>)
  const foreign = foreignPassport(doc, host.manifest.peek()?.code, body)
  const judged = foreign
    ? Promise.resolve(invalidEntry(foreign))
    : judgeSidecar(doc, 'dynamic data')
  dynamicVerifyPromise = judged.then((state) => {
    if (epoch === host.currentBootEpoch()) dynamicDataProofState.set(state)
  })
}

// Why the document belongs to another passport, or null
// when it names this one. The code must match the
// manifest's. `@id` and `issuer` are checked against the
// current snapshot when the document carries them, the
// issuer by its DID; older documents carry neither.
function foreignPassport(
  doc: DppDynamicData, code: string | undefined,
  snapshot: Record<string, unknown>,
): string | null {
  if (doc.code !== code) {
    return `dynamic data names passport ${doc.code}, not ${code}`
  }
  const page = snapshot['@id']
  if (doc['@id'] !== undefined && doc['@id'] !== page) {
    return `dynamic data names page ${doc['@id']}, not ${String(page)}`
  }
  if (doc.issuer === undefined) return null
  const issuer = didOf(doc.issuer)
  const expected = didOf(snapshot.issuer)
  if (issuer && issuer === expected) return null
  return `dynamic data names issuer ${issuer}, not ${expected}`
}

// An issuer's DID, whether it is written bare or as an
// organization carrying one.
export function didOf(issuer: unknown): string | undefined {
  if (typeof issuer === 'string') return issuer
  if (!issuer || typeof issuer !== 'object') return undefined
  const did = (issuer as { did?: unknown }).did
  return typeof did === 'string' ? did : undefined
}

// Whether the live values may paint: once their document's
// verdict is in and clears signatureIsAcceptable, the policy
// the events feed clears before the timeline shows it.
export function liveDataIsShowable(state: SignatureProofState): boolean {
  return state !== 'pending' && signatureIsAcceptable(state)
}

// The platform signature of a document fetched beside the
// manifest in its single-signature scheme. A throw means
// canonicalisation or hashing blew up, which is a real
// failure: it fails closed as an invalid entry, and the
// proof modal shows it as one.
function judgeSidecar(
  doc: object, name: string,
): Promise<ProofEntryResult | 'absent'> {
  return verifyManifestSignature(
    doc as Record<string, unknown>, config.pinnedPlatformKeys,
  )
    .then((res) => res ?? ('absent' as const))
    .catch((err: unknown) => {
      const reason = `${name} signature verify threw: ${describeError(err)}`
      console.warn(`[${name}] signature verify threw:`, err)
      return invalidEntry(reason)
    })
}

function invalidEntry(reason: string): ProofEntryResult {
  return {
    index: 0,
    verificationMethod: '',
    status: 'invalid',
    proofValue: '',
    pinned: false,
    issuerPinned: false,
    reason,
  }
}

// Forget the per-boot verify latches and stop any
// in-flight release animation, so a reboot onto a new
// `src` re-verifies the new artefacts instead of reusing
// the previous DPP's cached verdicts. The revocation
// guard is pin-scoped, not boot-scoped, and stays armed.
export function resetVerifyCaches(): void {
  manifestVerifyPromise = null
  eventsVerifyPromise = null
  dynamicVerifyPromise = null
  freshlyRead.clear()
  freshReads.clear()
  cachedReads.clear()
  cancelReleaseAnim()
}

const REVOKED_REASON =
  'the platform key pinned by this build is revoked'
const REVOCATION_UNREACHABLE_REASON =
  'the revocation list for the pinned platform key is unreachable'

// On pinned builds both 'revoked' and 'unreachable' fail
// the verdict: the network attacker the pin defends against
// could otherwise keep a revoked key trusted by blocking
// the well-known revocation fetch. 'unreachable' only
// occurs with a pin configured (unpinned boots skip the
// check entirely and read 'unpinned').
export function revocationGateBlocks(status: RevocationStatus): boolean {
  return status === 'revoked' || status === 'unreachable'
}

export function revocationReason(status: RevocationStatus): string {
  return status === 'revoked'
    ? REVOKED_REASON
    : REVOCATION_UNREACHABLE_REASON
}

// Acceptance policy for a single platform signature bound to
// a whole artefact: the manifest version list (currentVersion,
// each version's url/hashValue, the chain anchor) or the
// events sidecar. The rule itself lives in verifier-verdict
// (artefactSignatureAcceptable, shared with the standalone
// widget so the two surfaces can't drift); this binds it to
// the SPA's pinned-key config.
export function signatureIsAcceptable(
  entry: ArtefactSignatureState,
): boolean {
  return artefactSignatureAcceptable(entry, config.pinnedPlatformKeys)
}

// The per-version pin gates, judged against the config's
// pin sets. Platform: when the host page pins platform
// keys, the verified entries must include one signed under
// a pinned key. Issuer: same rule for the issuer's declared
// keys (under BYOK, the customer's own registered keys).
// An absent or empty set leaves its gate open; that side
// falls back to the signature-grouping rule in verify.ts.
export function pinGatesOk(
  entries: ReadonlyArray<ProofEntryResult>,
): { pinOk: boolean; issuerPinOk: boolean } {
  const platformPins = config.pinnedPlatformKeys ?? []
  const issuerPins = config.pinnedIssuerKeys ?? []
  return {
    pinOk: platformPins.length === 0
      || entries.some((e) => e.pinned),
    issuerPinOk: issuerPins.length === 0
      || entries.some((e) => e.issuerPinned),
  }
}

// Force every already-stored 'verified' verdict to 'failed'
// the instant the revoked-roots check trips ('revoked' or,
// on pinned builds, 'unreachable').
// ensureVersionLoaded reads revocationStatus() once, when a
// snapshot verify resolves, so a version verified before the
// async revocation fetch settles would otherwise keep a
// stale green chip. This reactive guard closes that race;
// versions verified after the check settles are caught
// inline by the revocation gate. Armed once, from the
// element's setup().
let revocationGuardArmed = false
export function armRevocationGuard(): void {
  if (revocationGuardArmed) return
  revocationGuardArmed = true
  effect(() => {
    const status = revocationStatus()
    if (!revocationGateBlocks(status)) return
    versionStates.update((states) => {
      let changed = false
      const next: Record<number, VersionState> = { ...states }
      for (const key of Object.keys(next)) {
        const n = Number(key)
        const s = next[n]
        if (s.status !== 'verified') continue
        next[n] = {
          status: 'failed',
          result: s.result,
          chain: s.chain,
          reason: revocationReason(status),
        }
        changed = true
      }
      return changed ? next : states
    })
  })
}

// ─── Lazy version verify ─────────────────────────────

// Verifies a snapshot's proofs in the browser, each under the
// cryptosuite it names (see crypto/dispatch): a JCS proof set
// (eddsa-jcs-2022, ecdsa-jcs-2019) or the ecdsa-sd-2023
// derived proofs; a proof in a suite this build does not ship
// is listed as not checked and counts neither way. The
// verdict drives the verification chip: a JCS proof set is
// authentic when its verified entries come from at least two
// distinct keys, an ecdsa-sd credential when every checked
// proof verifies, and the pin gates below require a verified
// proof from each party the page pins. The per-entry results
// power the proof modal's chain rendering. Async so the chip
// flips through "Verifying" to its outcome without blocking
// the first paint.
//
// Snapshots not yet in the host cache get fetched
// lazily via host.fetchSnapshot. The host module
// resolves each version's URL relative to the manifest
// the element was booted from.
//
// A publisher may republish a version URL - the demo
// publisher is rebuilt hourly under a new signing key -
// which leaves a returning visitor's HTTP cache holding the previous
// publish. Those bytes render but no longer match the
// revalidated manifest, so a verdict that rejects them is
// re-taken on bytes refetched past the cache: a failed chip
// always describes what the origin serves now.
export function ensureVersionLoaded(n: number): void {
  if (versionStates.peek()[n]) return
  versionStates.update((m) => ({ ...m, [n]: { status: 'pending' } }))

  // A reboot onto a new `src` clears versionStates; a
  // verify that was still in flight for the previous DPP
  // must not write its verdict into the fresh map (version
  // numbers collide across DPPs).
  const epoch = host.currentBootEpoch()

  judgeVersion(n, false)
    .then((verdict) => (
      verdict.bytesRejected && refetchable() ? judgeVersion(n, true) : verdict
    ))
    .then((verdict) => {
      if (epoch !== host.currentBootEpoch()) return
      versionStates.update((m) => ({ ...m, [n]: verdict.state }))
    })
    .catch((err: unknown) => {
      if (epoch !== host.currentBootEpoch()) return
      console.warn(`Version ${n} verify threw:`, err)
      versionStates.update((m) => ({
        ...m,
        [n]: {
          status: 'failed',
          result: {
            entries: [],
            verdict: 'unauthenticated',
            verifiedAuthorityCount: 0,
            totalEntryCount: 0,
            verifiedEntryCount: 0,
            mode: 'default',
          },
          chain: { status: 'unknown' },
          reason: String(err),
        },
      }))
    })
}

// One version's verdict, plus whether the failure is one
// that other bytes could fix. The artefact gates (the
// manifest's hash claim for this version, the snapshot
// proof, the chain link) all judge snapshot bytes, so
// re-reading those can overturn the verdict; the revocation,
// pin and manifest-signature gates judge the build's policy
// and the version list, neither of which a snapshot refetch
// touches.
interface VersionVerdict {
  readonly state: VersionState
  readonly bytesRejected: boolean
}

// Judge one version end to end. `fresh` re-reads the snapshot
// (and, through the chain walk, its priors) past the HTTP
// cache first, so the verdict describes what the origin
// serves rather than a publish the browser kept.
async function judgeVersion(
  n: number, fresh: boolean,
): Promise<VersionVerdict> {
  // Verify the raw signed bytes, not the adapted render
  // model: the proof and the priorVersionHash chain hash
  // the snapshot exactly as it was published.
  const raw = await readRawSnapshot(n, fresh)
  if (!raw) throw new Error(`No snapshot available for version ${n}`)

  // The chain walk below needs every prior, one link at a
  // time. Start them all now so each link finds its prior
  // in the cache instead of paying a round trip of its own,
  // behind the requests the first paint is waiting on.
  for (let prior = n - 1; prior >= 1; prior--) {
    readRawSnapshot(prior, fresh, true).catch(() => undefined)
  }

  const bodyOk = await bodyMatchesManifest(n, raw)
  const result = await verifySnapshotAnySuite(
    raw as unknown as Record<string, unknown>, {
      pinnedPlatformKeys: config.pinnedPlatformKeys,
      pinnedIssuerKeys: config.pinnedIssuerKeys,
    },
  )
  const chain = await verifyChainLink(n, raw, fresh)
  const manifestEntry = await verifyManifest()

  const proofOk = result.verdict === 'authentic'
  const chainOk = chain.status !== 'broken'

  // When the host page pins platform and/or issuer keys, the
  // chip requires a verified entry under each pinned set.
  // Without pins (forks, offline kiosks), fall back to the
  // signature-grouping rule from verify.ts.
  const { pinOk, issuerPinOk } = pinGatesOk(result.entries)

  // Manifest version-list signature gate (see
  // signatureIsAcceptable): unpinned builds tolerate a
  // missing signature or an unreachable key host and fail
  // closed on a present-but-invalid one; a build that pins
  // a platform key requires the manifest to have verified
  // under that pinned key.
  const manifestOk = signatureIsAcceptable(manifestEntry)

  // Pinned root revoked, or its revocation list unreachable?
  // The well-known fetch in revoked-roots.ts sets this flag
  // at boot; once tripped, every snapshot is forced
  // unauthenticated regardless of its proof.
  const revocation = revocationStatus()
  const revocationOk = !revocationGateBlocks(revocation)

  const ok = proofOk && chainOk && pinOk && issuerPinOk
    && revocationOk && manifestOk && bodyOk
  if (ok) {
    return {
      state: { status: 'verified', result, chain },
      bytesRejected: false,
    }
  }
  const reason = failureReason({
    version: n, revocation, manifestOk, manifestEntry, bodyOk,
    pinOk, issuerPinOk, chain, result,
  })

  // Zero judged entries means the dispatcher had nothing to
  // check (no proof, or an unshipped cryptosuite): mark the
  // state unverifiable so the UI shows a question mark
  // rather than a failure.
  const state: VersionState = result.totalEntryCount === 0
    ? { status: 'failed', result, chain, reason, unverifiable: true }
    : { status: 'failed', result, chain, reason }
  return {
    state,
    bytesRejected: !bodyOk || !proofOk || !chainOk,
  }
}

// Versions whose host cache holds bytes read from the origin
// past the browser's HTTP cache. One honest read per version
// serves every walk of a judging pass: after it the cache
// holds what the origin serves, so a later fresh walk over
// the same version would re-download for nothing. A version
// is marked only once its read lands (a read that fails
// leaves it eligible for another) and unmarked again by
// retryFailedVersions when a failed verdict is retried.
const freshlyRead = new Set<number>()

// Fresh reads in flight, shared between concurrent walkers:
// a version judging itself while another version's chain
// walk is re-reading it must wait for the origin's bytes
// rather than judge the copy that read is about to replace.
const freshReads =
  new Map<number, Promise<SignedSnapshot | undefined>>()

// Cached reads in flight, the default path's counterpart:
// judging a version starts every prior at once, and the
// chain walk then joins those reads instead of repeating
// them.
const cachedReads =
  new Map<number, Promise<SignedSnapshot | undefined>>()

// The proof modal's re-verify. A failed verdict may be
// transient (key host briefly unreachable) or describe bytes
// the origin has since replaced, so the retry forgets what
// the failed pass concluded from - the fresh-read marks, the
// memoized manifest signature verdict and the failed states
// themselves - and judges every version again.
export function retryFailedVersions(): void {
  freshlyRead.clear()
  manifestVerifyPromise = null
  versionStates.update((states) => {
    let changed = false
    const next: Record<number, VersionState> = { ...states }
    for (const key of Object.keys(next)) {
      const n = Number(key)
      if (next[n].status !== 'failed') continue
      delete next[n]
      changed = true
    }
    return changed ? next : states
  })
  const m = host.manifest.peek()
  if (!m) return
  for (const v of m.versions) ensureVersionLoaded(v.number)
}

// One version's raw bytes, from the host cache or the CDN.
// `fresh` reads past the browser's HTTP cache even when a
// copy is already cached, which is how a version stored at
// boot gets a second, honest reading.
async function readRawSnapshot(
  n: number, fresh: boolean, background = false,
): Promise<SignedSnapshot | undefined> {
  if (fresh && !freshlyRead.has(n)) return freshRawSnapshot(n, background)
  const cached = host.rawSnapshots.peek()[n]
  if (cached) return cached

  // One fetch per version while it is in flight: the chain
  // walk asks for a prior the prefetch already started.
  const inFlight = cachedReads.get(n)
  if (inFlight) return inFlight
  const read = host.fetchSnapshot(n, { background })
    .then(() => host.rawSnapshots.peek()[n])
    .finally(() => cachedReads.delete(n))
  cachedReads.set(n, read)
  return read
}

// The origin read behind readRawSnapshot's fresh path.
function freshRawSnapshot(
  n: number, background = false,
): Promise<SignedSnapshot | undefined> {
  const inFlight = freshReads.get(n)
  if (inFlight) return inFlight
  const read = host.fetchSnapshot(n, { reload: true, background })
    .then((snapshot) => {
      // A null snapshot is a reboot that landed mid-flight;
      // its bytes were discarded, so the version has not had
      // its honest read yet.
      if (snapshot) freshlyRead.add(n)
      return host.rawSnapshots.peek()[n]
    })
    .finally(() => freshReads.delete(n))
  freshReads.set(n, read)
  return read
}

// Do these bytes still hash to what the manifest claims for
// this version? The manifest is revalidated on every boot, so
// its hashValue is the current claim about the version; bytes
// that miss it are a different publish of the same URL (or
// were tampered with) and must not paint under a green chip.
// A version the manifest makes no claim about - the
// single-snapshot boot, an entry without a hash - has nothing
// to check against. A DPP Manifest entry pins its bytes by
// digest, which the host checks before it decodes them: the
// bytes here passed it.
async function bodyMatchesManifest(
  n: number, raw: SignedSnapshot,
): Promise<boolean> {
  const entry = host.manifest.peek()?.versions.find((v) => v.number === n)
  if (entry?.digestSRI || !entry?.hashValue) return true
  const computed = await hexChainHashOfSnapshot(raw)
  return computed === entry.hashValue
}

// Only manifest mode can re-read a version: a lone snapshot
// has no version list to resolve a URL from, and its boot
// fetch already revalidated it.
function refetchable(): boolean {
  return host.manifest.peek() !== null
}

// First failing gate, in priority order, as a human-readable
// reason for the proof modal. The order mirrors the
// conjunction in judgeVersion, so the message names the
// strongest failure when several gates fail at once.
function failureReason(gates: {
  version: number
  revocation: RevocationStatus
  manifestOk: boolean
  manifestEntry: ArtefactSignatureState
  bodyOk: boolean
  pinOk: boolean
  issuerPinOk: boolean
  chain: ChainStatusResult
  result: VerificationResult
}): string {
  const {
    version, revocation, manifestOk, manifestEntry, bodyOk,
    pinOk, issuerPinOk, chain, result,
  } = gates
  if (revocationGateBlocks(revocation)) {
    return revocationReason(revocation)
  }
  if (!manifestOk) {
    return `${manifestGateReason(manifestEntry)}; `
      + 'the version list is unauthenticated'
  }
  if (!bodyOk) {
    return `v${version} body does not hash to the manifest claim`
  }
  if (chain.status === 'broken') {
    return chain.reason ?? 'priorVersionHash does not match manifest'
  }
  if (!pinOk) {
    return 'no pinned platform key is among the verified entries'
  }
  if (!issuerPinOk) {
    return 'no declared issuer key is among the verified entries'
  }
  if (result.entries.length === 0) {
    return 'snapshot carries no proof entries'
  }

  // A strict verdict also fails on an entry that did not
  // verify; with every entry verified, only the key count
  // the default rule checks can have failed it.
  const entryFailed = result.verifiedEntryCount < result.totalEntryCount
  if (result.mode === 'strict' && entryFailed) {
    return `${result.verifiedEntryCount} of `
      + `${result.totalEntryCount} entries verified`
  }
  return `${result.verifiedAuthorityCount} of 2 authorities verified`
}

// Names what the manifest gate actually rejected. The
// absent/unreachable wordings only occur on pinned builds;
// an unpinned build tolerates both states.
function manifestGateReason(entry: ArtefactSignatureState): string {
  if (entry === 'absent') {
    return 'manifest is unsigned but this build pins a platform key'
  }
  if (entry !== null && entry.status === 'unreachable') {
    return 'manifest signature key is unreachable '
      + 'but this build pins a platform key'
  }
  if (entry !== null && entry.status === 'verified') {
    return 'manifest is signed by a key other than '
      + 'the pinned platform key'
  }
  return 'manifest signature does not verify'
}

// ─── priorVersionHash chain link check ───────────────

// Walks the snapshot chain backwards from `versionNumber`
// down to v1. For each step we recompute the prior
// snapshot's chain hash from its bytes - per that prior's
// own format (JCS body hash for a flat eddsa-jcs snapshot,
// SHA-256 over the RDFC canonical statements for an
// ecdsa-sd credential; a chain can cross the cryptosuite
// boundary mid-history) - and cross-check it against TWO
// independent claims:
//
//   - the manifest's `versions[N-1].hashValue` entry, and
//   - the next snapshot's `priorVersionHash` field.
//
// A claim-vs-claim comparison alone (which is what the
// renderer did originally) doesn't catch the case where
// both the manifest and the new snapshot have been
// re-emitted with matching forged hashes; recomputing
// from bytes does, because the prior snapshot's content
// is what gets signed. v1 has no priorVersionHash so the
// recursion bottoms out at 'not-applicable'.
//
// The walker fetches missing prior snapshots through the
// same host cache as ensureVersionLoaded; subsequent
// scrubs hit the cache instead of refetching. `fresh`
// re-reads every prior past the browser's HTTP cache, which
// is what the verdict layer's retry pass sets. If the
// manifest itself is unavailable (no entry to compare
// against) the link is reported as 'unknown' so the
// chip can render a "verification pending" state rather
// than a false 'broken'.
// Read a raw snapshot's priorVersionHash field. An ecdsa-sd
// snapshot is a Verifiable Credential, so the field lives
// under credentialSubject; a flat eddsa-jcs snapshot carries
// it at the top level.
function priorHashOf(snap: SignedSnapshot): string | undefined {
  const r = snap as Record<string, unknown>
  const subject = r.credentialSubject
  const scope = (subject && typeof subject === 'object')
    ? subject as Record<string, unknown> : r
  const v = scope.priorVersionHash
  return typeof v === 'string' ? v : undefined
}

export async function verifyChainLink(
  versionNumber: number,
  snapshot: SignedSnapshot,
  fresh = false,
): Promise<ChainStatusResult> {
  if (versionNumber === 1) return { status: 'not-applicable' }

  const priorVersionHash = priorHashOf(snapshot)
  const m = host.manifest.peek()
  if (!m) return { status: 'unknown' }

  const priorEntry = m.versions.find(
    (v) => v.number === versionNumber - 1,
  )
  if (!priorEntry) {
    return {
      status: 'broken',
      reason: `manifest has no entry for v${versionNumber - 1}`,
    }
  }

  // A DPP Manifest entry pins the prior's bytes by digest,
  // checked as they are read, so it names no chain hash to
  // hold the claim against, and a snapshot that makes none
  // leaves the link to the manifest's order.
  const claim = priorEntry.digestSRI ? undefined : priorEntry.hashValue
  if (!priorVersionHash) {
    if (priorEntry.digestSRI) return { status: 'not-applicable' }
    return {
      status: 'broken',
      reason: 'snapshot has no priorVersionHash field',
    }
  }
  if (!priorEntry.digestSRI && priorVersionHash !== claim) {
    return {
      status: 'broken',
      reason: 'priorVersionHash does not match the manifest',
    }
  }

  // Recompute the prior body's hash and compare to both
  // claims. fetchSnapshot populates both caches; read the
  // raw bytes here so the hash matches the signed body. On a
  // fresh walk the prior is re-read past the HTTP cache too:
  // a link breaks on a republished prior just as readily as
  // on a republished head.
  const priorVersion = versionNumber - 1
  const prior = await readRawSnapshot(priorVersion, fresh)
  if (!prior) {
    return {
      status: 'unknown',
      reason: `prior snapshot v${priorVersion} not retrievable`,
    }
  }
  const computed = await hexChainHashOfSnapshot(prior)
  if (!priorEntry.digestSRI && computed !== claim) {
    return {
      status: 'broken',
      reason: `v${priorVersion} body does not hash to the manifest claim`,
    }
  }
  if (computed !== priorVersionHash) {
    return {
      status: 'broken',
      reason: `v${priorVersion} body does not hash to v${versionNumber}'s `
        + 'priorVersionHash claim',
    }
  }

  // Recurse so the entire chain is validated, not just
  // this one step. Each prior link's status surfaces
  // through its own ensureVersionLoaded call when the
  // visitor scrubs; the inline recursion here is what
  // satisfies the audit's "walk backwards" contract
  // even when the user only ever views the head.
  // 'unknown' propagates too: a chain whose tail could
  // not be checked (prior snapshot unretrievable) must
  // not surface as a green "fully walked" tick.
  if (priorVersion === 1) return { status: 'ok' }
  const deeper = await verifyChainLink(priorVersion, prior, fresh)
  if (deeper.status === 'ok' || deeper.status === 'not-applicable') {
    return { status: 'ok' }
  }
  return deeper
}

export type ChainStatus = 'ok' | 'broken' | 'not-applicable' | 'unknown'

export interface ChainStatusResult {
  readonly status: ChainStatus
  readonly reason?: string
}

// ─── Drag animation primitive ────────────────────────

let releaseRaf: number | null = null

export function cancelReleaseAnim(): void {
  if (releaseRaf != null) {
    cancelAnimationFrame(releaseRaf)
    releaseRaf = null
  }
}

// Tween dragProgress to a target over duration. Used by
// click-jump (navByEventId) and gesture-release
// (gestures.ts -> commitNavByDelta). Cubic ease-out.
export function animateDragTo(target: number, durationMs: number): void {
  cancelReleaseAnim()
  const start = dragProgress.peek()
  if (Math.abs(start - target) < 0.0005) {
    dragProgress.set(target)
    releaseRaf = requestAnimationFrame(() => {
      releaseRaf = null
      dragActive.set(false)
      isResidualNav.set(false)
    })
    return
  }
  const startTime = performance.now()
  const step = (now: number): void => {
    const tt = Math.min(1, (now - startTime) / durationMs)
    const eased = 1 - Math.pow(1 - tt, 3)
    dragProgress.set(start + (target - start) * eased)
    if (tt < 1) {
      releaseRaf = requestAnimationFrame(step)
    } else {
      releaseRaf = null
      dragProgress.set(target)
      dragActive.set(false)
      isResidualNav.set(false)
    }
  }
  releaseRaf = requestAnimationFrame(step)
}

// ─── Navigation ──────────────────────────────────────

// Animated jump to a target event index. dragProgress
// kicks to -visualShift then eases to 0, the deck
// "shuffles" the slot delta even on a far click.
export function navByEventId(id: string | null): void {
  hoveredEventId.set(null)

  const list = sortedEvents()
  let targetIdx: number
  if (!id) {
    targetIdx = list.length - 1
  } else {
    targetIdx = list.findIndex((e) => e.id === id)
    if (targetIdx < 0) return
  }

  const currentIdx = focusIndex()
  if (targetIdx === currentIdx) {
    // No slot change (re-selecting the current version, a
    // boundary prev/next, or back/forward onto the focused
    // event). Sync focus, then ease any in-flight release
    // tween home rather than cancelling it: a bare cancel
    // freezes the live card at a partial blur/opacity.
    focusedEventId.set(id)
    if (dragActive.peek() || dragProgress.peek() !== 0) {
      animateDragTo(0, RELEASE_ANIM_MS)
    }
    return
  }

  cancelReleaseAnim()
  const steps = targetIdx - currentIdx
  const dirSign = steps > 0 ? 1 : -1
  const absSteps = Math.abs(steps)
  const visualShift = dirSign * Math.min(absSteps, NAV_VISUAL_CAP)

  isResidualNav.set(true)
  outStartDrag.set(0)
  lastNavDir.set(dirSign < 0 ? 'l' : 'r')
  dragActive.set(true)
  focusedEventId.set(id)
  dragProgress.set(-visualShift)

  const duration = Math.min(
    640,
    RELEASE_ANIM_MS + 70 * (Math.abs(visualShift) - 1),
  )
  animateDragTo(0, duration)
}

// ─── Hover ───────────────────────────────────────────

let hoverClearTimer: number | null = null

export function setHoverEvent(id: string | null): void {
  if (id == null) {
    if (hoverClearTimer != null) clearTimeout(hoverClearTimer)
    hoverClearTimer = window.setTimeout(() => {
      hoveredEventId.set(null)
      hoverClearTimer = null
    }, 80)
    return
  }
  if (hoverClearTimer != null) {
    clearTimeout(hoverClearTimer)
    hoverClearTimer = null
  }
  hoveredEventId.set(id)
}

// ─── Timeline state machine ─────────────────────────

export function revealTimeline(): void {
  if (timelineState.peek() === 'hidden') {
    timelineState.set('expanded')
  }
}

export function hideTimeline(): void {
  // `focusedEventId` is left intact, re-opening the
  // history brings back the version the user was on.
  // `activeSnapshot` shelves it while `timelineState`
  // is hidden so the page reads as "live" in the
  // meantime.
  hoveredEventId.set(null)
  timelineState.set('hidden')
}

export function clickDot(id: string): void {
  navByEventId(id)
  timelineState.set('expanded')
}

export function closeDetails(): void {
  if (timelineState.peek() === 'expanded') hideTimeline()
}

export function openFullTimeline(): void {
  timelineState.set('full')
}

export function closeFullTimeline(): void {
  if (timelineState.peek() === 'full') {
    timelineState.set('expanded')
  }
}
