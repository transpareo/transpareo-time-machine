/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { DppManifest as DppManifestDocument } from 'dpp-manifest'

// Per-DPP signed manifest. Emitted by the publishing
// side and the only artefact the SPA needs to know
// about at boot time: it names every
// other artefact (each version's snapshot at
// `versions[].url`, the EPCIS events sidecar at
// `epcisUrl`) so the renderer doesn't have to assume
// any specific path layout in the issuer's bucket.
//
// Issuer + platform are JSON-LD Organization blocks
// carried on the manifest so a catalogue or verifier
// widget can render attribution before any snapshot
// fetch. Both are part of the signed body and cannot
// be tampered with after publishing.
export interface ManifestVersion {
  readonly number: number

  // When the issuer flipped this version live. Timeline
  // dots anchor on this.
  readonly publishedAt: string | null

  // Optional registry round-trip timestamp; may stay
  // null indefinitely (registry API not live yet, or
  // publisher opted out). Nothing in the renderer reads it
  // or `registrationProof` (SECURITY.md, "No freshness
  // binding").
  readonly registeredAt?: string | null
  readonly reason?: string
  readonly hashValue?: string
  readonly hashAlgorithm?: string
  readonly hashCanonicalForm?: string
  readonly url: string
  readonly sizeBytes?: number
  readonly registrationProof?: string

  // Read from a DPP Manifest entry: its identity, the label
  // it is shown under, and the SRI digest and media type of
  // the representation the renderer reads (`url`). The
  // number above is the entry's place in validity order.
  readonly id?: string
  readonly label?: string
  readonly digestSRI?: string
  readonly mediaType?: string

  // Publisher-hosted endpoint that returns the category-3
  // (private) property rows the current user is
  // authorised to read for this version. Emitted when
  // the version has at least one private row and the
  // publisher is active;
  // absent on versions without private rows and on every
  // version after the publisher has been cancelled. The SPA
  // fetches the URL unconditionally when present and
  // branches on the response status (200 merges rows,
  // 204 means authenticated-but-no-access, 401 surfaces
  // a login button). The nested-object shape leaves
  // room for additional metadata fields later without a
  // manifest-schema migration.
  readonly privateProperties?: {
    readonly url: string
  }
}

// One Data Integrity proof over a whole document, in a JCS
// suite: eddsa-jcs-2022 under an Ed25519 key, or
// ecdsa-jcs-2019 under a P-256 or P-384 key.
export interface ManifestSignature {
  readonly type: string
  readonly cryptosuite: string
  readonly created: string
  readonly verificationMethod: string
  readonly proofPurpose: string
  readonly proofValue: string
}

// A whole document's `signature`: one proof, or a set of
// them, each judged by its own suite.
export type DocumentSignature =
  | ManifestSignature
  | ReadonlyArray<ManifestSignature>

export interface DppManifest {
  readonly '@context'?: ReadonlyArray<string>
  readonly '@type': 'DppManifest'

  // Absent on the manifest the platform published before the
  // DPP Manifest; 'dpp-manifest' on one read from that
  // format, which then also carries the document as parsed.
  // Its proof is judged on the document itself.
  readonly format?: 'dpp-manifest'
  readonly document?: DppManifestDocument
  readonly code: string
  readonly issuer: Organization
  readonly platform: Organization

  // Locale codes available for this DPP. Drives the
  // footer's language picker. DPP-level concern, not
  // an issuer-wide one (different DPPs from the same
  // issuer may localise differently).
  readonly availableLocales: ReadonlyArray<string>
  readonly currentVersion: number
  readonly versions: ReadonlyArray<ManifestVersion>

  // CDN URL of the gzipped EPCIS document carrying the
  // public events feed for this DPP. The SPA derives
  // its timeline from this single artefact; no separate
  // events sidecar is published.
  readonly epcisUrl: string

  // Where the passport's dynamic-data document lives: the
  // live values (state of charge, cycle count) that change
  // without a new version. Absent when the passport carries
  // none. See `DppDynamicData`.
  readonly dynamicDataUrl?: string
  readonly signedAt: string
  readonly signature: DocumentSignature

  // Withdrawal state of the carrier, absent while the
  // passport stands. The snapshots cannot carry it: they
  // are signed once and frozen, so a passport voided after
  // its last publish still has `passportStatus: Active`
  // inside every one of them. The manifest is re-signed on
  // every change, which makes it the only artefact that
  // can say what is true today, and the signature covers
  // these fields like any other.
  //
  // `voidedReason` is a token from the project's void
  // vocabulary rather than a translated phrase; see
  // `canonicalVoidReason`.
  readonly voidedAt?: string
  readonly voidedReason?: string

  // The passport that replaces this one: `code` names it
  // the way the publisher's URLs do, and `url` is the
  // successor's public passport page (never its manifest).
  // The address is optional because manifests published
  // before it existed carry none and nothing rewrites them
  // until their passport is republished; the band prints
  // the code either way and links it when the address is
  // there and its scheme clears the link guard.
  readonly supersededBy?: {
    readonly code: string
    readonly uuid?: string
    readonly url?: string
  }
}

// The live values of one passport. The publisher rewrites
// this document under one URL on every telemetry write and
// signs it each time with the platform key, in the
// manifest's single-signature scheme. The manifest is not
// re-signed on those writes, so it vouches for the address
// and nothing else: `code` ties the document to its
// passport, and `updatedAt` is the only statement of its
// age.
//
// `@id` (the passport page) and `issuer` are copied from the
// current version's snapshot, at the credential subject for
// an ecdsa-sd snapshot. Documents published before the
// publisher added them carry neither.
//
// Rows carry only public-tier properties and no name. Each
// is labelled by the snapshot row marked `dynamic` with the
// same propertyID (see composeLiveRows in host.ts).
export interface DppDynamicData {
  readonly '@type': 'DppDynamicData'
  readonly '@id'?: string
  readonly code: string
  readonly issuer?: string | Readonly<Record<string, unknown>>
  readonly updatedAt: string
  readonly values: ReadonlyArray<DynamicDataValue>
  readonly signature?: DocumentSignature
}

export interface DynamicDataValue {
  readonly propertyID: string
  readonly value?: unknown
  readonly unitCode?: string
  readonly unitText?: string
}

// schema.org-style Organization block, used wherever
// the manifest or a snapshot names a party (issuer,
// platform). `did` is the Decentralized Identifier
// for the entity (e.g. did:web:transpareo.com). When a
// workspace that published passports is cancelled, its
// hosts, `{handle}.{base}` among them, serve a static
// archive of its passports until the retention date, DID
// document included, so the issuer's did:web keeps
// resolving for that long.
// Reading `issuer.did` / `platform.did` literally is the
// only correct way to match the chip identity against the
// proof blocks.
export interface Organization {
  readonly '@type': 'Organization'
  readonly name: string
  readonly did: string
}

// A signed JSON-LD snapshot blob. The serializer is
// minimal on purpose, the trust payload is identity +
// version + the embedded Data Integrity proofs. Rendered
// product data lives in the SPA's own data layer.
//
// `proof` is a set of independent Data Integrity proofs by
// two authorities, the issuer and the platform, each judged
// by the cryptosuite it names (crypto/dispatch); a proof in
// a suite this build does not ship is listed as not checked
// and counts neither way:
//   - ecdsa-sd-2023, which the platform issues: one derived
//     proof per authority, on P-256 or P-384. Authentic when
//     every proof verifies.
//   - eddsa-jcs-2022 (Ed25519), which older snapshots carry,
//     or ecdsa-jcs-2019 (P-256, P-384): one entry per
//     authority, or on earlier ones several aliases each
//     (HTTPS host, did:web, on the earliest an HTTPS CDN
//     copy) resolving to its one key. Authentic when the
//     verified entries come from at least two distinct keys
//     (crypto/verify `isAuthentic`).
export interface SignedSnapshot {
  readonly '@context'?:
    | string
    | ReadonlyArray<string | Record<string, unknown>>
  readonly '@type'?: string
  readonly code?: string
  readonly version: number
  readonly publishedAt: string
  readonly gtin?: string
  readonly proof?: ReadonlyArray<ManifestSignature>
  readonly [key: string]: unknown
}

// Per-version verification state. Versions verify
// lazily: the active version on first paint, others as
// the user scrubs to them. Once `verifySnapshot`
// resolves the state moves to verified or failed; the
// full `VerificationResult` is carried on both branches
// so the proof modal can render the per-entry chain
// regardless of the aggregate outcome.
//
// `chain` is the content-continuity check
// (priorVersionHash vs manifest.versions[N-1].hashValue),
// independent of the per-snapshot signature. A version
// is verified only when both pass.
export type VersionState =
  | { status: 'pending' }
  | {
      status: 'verified'
      result: VerificationResult
      chain: ChainStatusResult
    }
  | {
      status: 'failed'
      result: VerificationResult
      chain: ChainStatusResult
      reason: string

      // The verify judged nothing either way: the snapshot
      // carries no proof, or its proof names a cryptosuite
      // this build does not ship. The UI shows a question
      // mark instead of a failure for these (a thrown
      // verify never sets this, its failure is real).
      unverifiable?: true
    }

// Re-export so callers can grab the result types from
// the archive layer without reaching into src/crypto/
// or src/actions.
export type { VerificationResult } from '@/crypto/verify'
export type { ChainStatusResult } from '@/actions'
import type { VerificationResult } from '@/crypto/verify'
import type { ChainStatusResult } from '@/actions'
