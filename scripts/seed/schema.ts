/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * YAML schema for `fixtures/*.yml`. Mirrors the runtime
 * types declared in `src/types.ts` + `src/archive.ts` so
 * the codegen can emit TS that imports those types
 * directly. The schema is enforced by zod; any deviation
 * aborts the generator with a precise "at `...`:" path.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { DOCUMENT_TYPES } from '../../src/document-types.ts';

// Translatable string, single literal for one-locale
// or a record keyed by locale code. Mirrors
// `LocalizedText` in src/types.ts.
const LocalizedText = z.union([
  z.string(),
  z.record(z.string(), z.string()),
]);

const Iso8601 = z.string().regex(
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/,
  { message: 'must be an ISO 8601 UTC timestamp (e.g. 2024-01-15T10:00:00Z)' },
);

// Fixture image declaration: two source URLs the seed
// downloads, one per render variant. The snapshot wire
// shape uses the same `{ thumbnail, large }` keys; the
// seed copies the downloaded bytes into the public tree
// and rewrites both keys to the served paths.
const ImageSrc = z.object({
  thumbnail: z.url(),
  large: z.url(),
});

const LifecycleStatus = z.enum([
  'draft', 'placed_on_market', 'in_use', 'repair',
  'refurbished', 'collected', 'recycled', 'end_of_life',
  'suspended',
]);

const EventType = z.enum([
  'published', 'lifecycle_transition', 'recalled',
  'rolled_back', 'registered_with_eu', 'repair',
  'refurbished', 'collected', 'recycled', 'inspection',
  'voided', 'superseded', 'reissued', 'corrected',
]);

const Rating = z.enum([
  'veryBad', 'bad', 'neutral', 'good', 'veryGood',
]);

const CompositionEntry = z.object({
  name: LocalizedText,
  percent: z.number().nonnegative(),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  country_code: z.string().length(2).optional(),
  // Optional reference to a versioned library object on
  // the public bucket, e.g. `component/organic-cotton/v3.json`.
  // The renderer resolves it against the manifest URL and
  // opens the result in the library modal on click.
  library_ref: z.string().optional(),
  // Optional five-step sustainability rating. Drives the
  // row chip and the library modal lead.
  rating: Rating.optional(),
});

const DppMetric = z.object({
  key: z.string(),
  label: LocalizedText,
  // A bare number renders locale-aware (87.3 -> "87,3" in
  // de-DE) with `unit` shown beside it; a string / locale
  // hash passes through verbatim.
  value: z.union([LocalizedText, z.number()]).optional(),
  // A country-valued metric, authored as an ISO 3166-1
  // alpha-2 code instead of a `value`. The code is what
  // ships in the signed bytes; the renderer names the
  // country in the viewer's language.
  country_code: z.string().regex(/^[A-Z]{2}$/).optional(),
  // A property pointing at a file, authored as the key of an
  // entry in the top-level `documents:` map instead of a
  // `value`. Its value ships as the file's signed Link.
  document: z.string().optional(),
  unit: z.string().optional(),
  icon: z.string().optional(),
  // A private row is dropped from the public snapshot and
  // reachable only through the version's privateProperties
  // endpoint (authorised viewers). Its presence is what makes
  // the manifest carry that endpoint URL.
  private: z.boolean().optional(),
}).refine(
  (m) => [m.value, m.country_code, m.document]
    .filter((v) => v !== undefined).length === 1,
  { message: 'metric needs exactly one of value / country_code / document' }
);

const DppList = z.object({
  key: z.string(),
  label: LocalizedText,
  values: z.array(LocalizedText).optional(),
  // A country-valued list, authored as ISO 3166-1 alpha-2
  // codes instead of `values`. Each code ships as a typed
  // literal, so the renderer names every entry in the
  // viewer's language off one set of signed bytes.
  country_codes: z.array(z.string().regex(/^[A-Z]{2}$/)).optional(),
  icon: z.string().optional(),
}).refine(
  (l) => (l.values === undefined) !== (l.country_codes === undefined),
  { message: 'list needs exactly one of values / country_codes' }
);

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, {
  message: 'must be an ISO 8601 calendar date (e.g. 2028-12-31)',
});

// One file of a document. The seed renders `text` as a
// one-page PDF in Helvetica, whose bare font reads one byte
// per character, hence Latin-1. `languages` marks a language
// version; the file without it is the one for every language.
const DocumentFile = z.object({
  text: z.string().regex(/^[\x20-\xff]+$/, {
    message: 'must be Latin-1 text',
  }),
  languages: z.array(z.string()).min(1).optional(),
});

// A file the passport pins, with the details the platform
// records on it. Its type is a code the renderer names in the
// reader's language; issuer and number ship as typed.
const Document = z.object({
  name: LocalizedText,
  type: z.enum(DOCUMENT_TYPES),
  issuer: z.string().optional(),
  number: z.string().optional(),
  valid_from: IsoDate.optional(),
  valid_until: IsoDate.optional(),
  files: z.array(DocumentFile).min(1),
});

const DppAccordion = z.object({
  key: z.string(),
  label: LocalizedText,
  body: LocalizedText,
  icon: z.string().optional(),
});

// `operator_id` is the manufacturer's LEI, GLN or DID.
const Manufacturer = z.object({
  name: z.string(),
  street: z.string(),
  city: z.string(),
  country: z.string(),
  operator_id: z.string().optional()
});

// Issuer block (the party publishing the DPP), in the
// W3C JSON-LD shape the production pipeline emits.
// The seeder uses `fixture.id` (already required and
// kebab-case-validated) as the path component when
// laying out the artefacts under /public/<id>/dpp/...;
// no separate handle field is needed.
const Issuer = z.object({
  name: z.string(),
  did: z.string().min(1),
});

// The renderer / archive operator. Defaults are
// hardcoded for the Transpareo deployment; OSS forks
// override per-fixture.
const Platform = z.object({
  name: z.string(),
  did: z.string().min(1),
});

// Named composition block. `unit` (if set) drives the
// per-entry value cell and the donut centre label;
// without it the renderer falls back to "%". The donut
// always normalises against the sum of entries so it
// fills 100% of the ring.
const CompositionBlock = z.object({
  key: z.string(),
  title: LocalizedText,
  icon: z.string().optional(),
  unit: z.string().optional(),
  entries: z.array(CompositionEntry).min(1),
});

const Product = z.object({
  name: LocalizedText,
  brand: z.string(),
  description: LocalizedText,
  category: LocalizedText.optional(),
  gtin: z.string().optional(),
  weight: z.number().positive().optional(),
  weight_unit: z.string().optional(),
  // One or more named composition blocks. The first
  // block is treated as the canonical "material"
  // composition and is the one snapshot diffs are
  // applied to.
  compositions: z.array(CompositionBlock).min(1),
  metrics: z.array(DppMetric),
  lists: z.array(DppList),
  accordions: z.array(DppAccordion),
  // Keys of the top-level `documents:` map the passport lists
  // under Downloads: every pinned file no property points at.
  downloads: z.array(z.string()).default([]),
  manufacturer: Manufacturer,
  // Optional rolled-up sustainability rating.
  rating: Rating.optional(),
});

const Snapshot = z.object({
  version: z.number().int().positive(),
  published_at: Iso8601,
  status: LifecycleStatus,
  composition: z.array(CompositionEntry),
  description: LocalizedText.optional(),
  // List of image keys declared in the top-level
  // `images:` map. The seeder downloads each key once
  // into `public/fixtures/<id>/<key>.jpg`; snapshots
  // reference them by key.
  images: z.array(z.string()).default([]),
});

const Event = z.object({
  id: z.string(),
  event_type: EventType,
  occurred_at: Iso8601,
  actor_label: z.string(),
  status_from: LifecycleStatus.optional(),
  status_to: LifecycleStatus.optional(),
  description: LocalizedText.optional(),
  // When set, the event triggered a new snapshot,
  // links to a version in the `snapshots:` block.
  version: z.number().int().positive().optional(),
  // Regulator-only events sidecar (default public).
  private: z.boolean().optional(),
});

// EPCIS ObjectEvent, verbatim shape (snake_case in
// YAML, camelCase on emit). The bag-of-extension-
// properties (`transpareo:...`) is preserved as-is.
const EpcisLocation = z.object({
  id: z.url(),
});

const EpcisEvent = z.object({
  dpp_event_id: z.string(),
  type: z.literal('ObjectEvent').default('ObjectEvent'),
  event_id: z.string(),
  event_time: Iso8601,
  event_time_zone_offset: z.string(),
  record_time: Iso8601,
  action: z.enum(['ADD', 'OBSERVE', 'DELETE']),
  biz_step: z.string().optional(),
  disposition: z.string().optional(),
  epc_list: z.array(z.string()).min(1),
  read_point: EpcisLocation,
  biz_location: EpcisLocation,
  extensions: z.record(z.string(), z.unknown()).optional(),
});

// Per-fixture branding assets, CSS body + logo +
// favicons. Each asset declares its source as either
// `url:` (the seeder downloads) or `file:` (the seeder
// copies a path inside the repo). Both land at the
// same `public/fixtures/<id>/branding/<key>.<ext>` so
// the generated TS path the SPA serves is identical.
const AssetSource = z.union([
  z.object({ url: z.url() }),
  z.object({ file: z.string() }),
]);

const BrandingIcon = z.intersection(
  z.object({ size: z.number().int().positive() }),
  AssetSource,
);

const Branding = z.object({
  // Either inline CSS (preferred for the demo seed,
  // committed to the repo) or a remote URL the seeder
  // downloads. The string-vs-object discriminator is
  // resolved by the codegen.
  css: z.union([
    z.string(),
    z.object({ url: z.url() }),
    z.object({ file: z.string() }),
  ]),
  logo: z.intersection(
    z.object({ width: z.number().positive().optional() }),
    AssetSource,
  ).optional(),
  favicon: AssetSource.optional(),
  icons: z.array(BrandingIcon).optional(),
});

// Regulation-specific OpenEPCIS extension to chain into
// the EPCIS document `@context` (after dpp-core, before
// transpareo). The codegen picks the matching
// `ref.openepcis.io/extensions/eu/<name>/<name>-context.jsonld`
// URL so downstream tooling resolves the right terms:
// `battery:` exposes `PortableBattery`, `PrismaticCell`,
// `CFClassB`, `lithiumRecycledShare`; `textile:` exposes
// its own vocabulary; and so on.
const Regulation = z.enum([
  'battery', 'textile', 'electronics', 'eudr',
  'detergent', 'ppwr', 'cpr',
]);

// Top-level fixture document.
// A fixture id: kebab-case, so it is safe in a path.
const FIXTURE_ID = /^[a-z0-9-]+$/;

export const FixtureSchema = z.object({
  schema_version: z.literal(1),
  id: z.string().regex(FIXTURE_ID, {
    message: 'id must be kebab-case (a-z, 0-9, -)',
  }),
  // The fixture this one copies (see fixtureSource), kept so
  // the seed reads the base's component library.
  extends: z.string().regex(FIXTURE_ID).optional(),
  // Interpolated into filesystem paths (public/<id>/dpp/<code>/
  // and the keys/ dir), so constrain it to a safe charset:
  // no path separators and no `.` means `..` can't escape.
  code: z.string().regex(/^[A-Za-z0-9_-]+$/, {
    message: 'code must be alphanumeric with - or _ (no path separators)',
  }),
  status: LifecycleStatus,
  published_at: Iso8601,
  verified: z.boolean(),
  // Which proof the snapshots carry. eddsa-jcs-2022 (the
  // default) is the whole-document Ed25519 proof set;
  // ecdsa-sd-2023 wraps each snapshot as a selective-
  // disclosure Verifiable Credential signed with P-256.
  // 'none' emits the snapshot without any proof, the
  // unsigned foreign DPP the renderer and the verifier
  // present as unverifiable; it requires
  // `publication: single-snapshot`.
  proof_suite: z.enum(['eddsa-jcs-2022', 'ecdsa-sd-2023', 'none'])
    .default('eddsa-jcs-2022'),
  // The curve an ecdsa-sd-2023 fixture signs on. P-256 (the
  // default) signs the credentials on P-256 and the whole
  // documents (manifest, events, live data) on Ed25519 under
  // eddsa-jcs-2022, as passports published before P-384
  // carry them; P-384 signs both on P-384, the whole
  // documents under ecdsa-jcs-2019.
  curve: z.enum(['P-256', 'P-384']).default('P-256'),
  // How the DPP is published. 'manifest' (the default)
  // emits the full artefact set (manifest, per-version
  // snapshots, EPCIS); 'single-snapshot' emits one frozen
  // `snapshot.json` and nothing else, the shape a DPP
  // published without a version history has.
  publication: z.enum(['manifest', 'single-snapshot'])
    .default('manifest'),
  // Optional. Omit for fixtures that aren't regulated
  // under one of the listed EU schemes. When set, the
  // codegen appends the matching ref.openepcis.io
  // extension context to the EPCIS document.
  regulation: Regulation.optional(),
  // Optional. A passport out of circulation: voided (the
  // unit it describes is gone) or superseded by another
  // passport, or both. Emitted onto the manifest, which is
  // where the renderer reads the withdrawal band from; the
  // snapshots are signed once and cannot carry it.
  voided: z.object({
    at: Iso8601,
    reason: z.enum([
      'destroyed', 'recalled', 'never_shipped', 'other',
    ]),
  }).optional(),
  superseded_by: z.object({
    code: z.string(),
    uuid: z.string().optional(),

    // The successor's public passport page, which the band
    // links the code to. Optional: a manifest published
    // before the publisher emitted one carries no address.
    url: z.url().optional(),
  }).optional(),

  // Optional. The passport's live properties. Each goes into
  // every snapshot as a row marked `dynamic` carrying its
  // `published` reading, and its current `value`, when it
  // has one, into the separately signed dynamic-data
  // document the manifest advertises at `dynamicDataUrl`.
  dynamic_data: z.object({
    updated_at: Iso8601,
    values: z.array(z.object({
      property_id: z.string(),
      name: LocalizedText,
      published: z.number(),
      value: z.number().optional(),
      unit_code: z.string().optional(),
    })).min(1),
  }).optional(),
  issuer: Issuer,
  platform: Platform,
  available_locales: z.array(z.string()).min(1),
  product: Product,
  branding: Branding.optional(),

  // Optional. Icons for the properties of the publisher's
  // component-library entries, by the property's `key`. They
  // join the product rows' icons in the published icon map,
  // which the renderer reads for both; the entries name
  // none.
  library_icons: z.record(z.string(), z.string()).default({}),

  // Image-map keys become on-disk filenames, so constrain
  // them to a safe charset (no path separators, no `..`).
  images: z.record(
    z.string().regex(/^[A-Za-z0-9_-]+$/, {
      message: 'image key must be alphanumeric with - or _',
    }),
    ImageSrc,
  ).default({}),
  // The files the passport pins, keyed like the images. Named
  // by `product.downloads` and by a metric's `document`.
  documents: z.record(
    z.string().regex(/^[A-Za-z0-9_-]+$/, {
      message: 'document key must be alphanumeric with - or _',
    }),
    Document,
  ).default({}),
  snapshots: z.array(Snapshot).min(1),
  events: z.array(Event),
  epcis: z.array(EpcisEvent).default([]),
}).superRefine((f, ctx) => {
  const unknownDocument = (key: string | undefined): boolean =>
    key !== undefined && !Object.hasOwn(f.documents, key);
  f.product.downloads.forEach((key, i) => {
    if (!unknownDocument(key)) return;
    ctx.addIssue({
      code: 'custom',
      path: ['product', 'downloads', i],
      message: `no document '${key}' in the documents: map`,
    });
  });
  f.product.metrics.forEach((m, i) => {
    if (!unknownDocument(m.document)) return;
    ctx.addIssue({
      code: 'custom',
      path: ['product', 'metrics', i, 'document'],
      message: `no document '${m.document}' in the documents: map`,
    });
  });
  if (f.publication === 'single-snapshot') {
    if (f.snapshots.length !== 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['snapshots'],
        message: 'single-snapshot publication carries exactly one snapshot',
      });
    }
    if (f.dynamic_data) {
      ctx.addIssue({
        code: 'custom',
        path: ['dynamic_data'],
        message: 'single-snapshot publication carries no dynamic data '
          + '(there is no manifest to advertise it)',
      });
    }
    if (f.events.length > 0 || f.epcis.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['events'],
        message: 'single-snapshot publication carries no events '
          + '(there is no manifest to hang a timeline on)',
      });
    }
  }
  if (f.proof_suite === 'none' && f.publication !== 'single-snapshot') {
    ctx.addIssue({
      code: 'custom',
      path: ['proof_suite'],
      message: "proof_suite 'none' requires publication: single-snapshot "
        + '(an unsigned manifest set is not a supported shape)',
    });
  }
  if (f.curve === 'P-384' && f.proof_suite !== 'ecdsa-sd-2023') {
    ctx.addIssue({
      code: 'custom',
      path: ['curve'],
      message: 'curve P-384 requires proof_suite: ecdsa-sd-2023',
    });
  }
});

export type Fixture = z.infer<typeof FixtureSchema>;

// A fixture file's YAML as the schema reads it. A file that
// names `extends: <id>` takes every top-level field of
// `<id>.yml` in the same directory and overrides the ones it
// sets itself, so a sample signed another way needs only its
// own id, code and curve. One level: a base never extends.
export function fixtureSource(dir: string, file: string): unknown {
  const own = readYaml(dir, file);
  const base = own.extends;
  if (base === undefined) return own;
  if (typeof base !== 'string' || !FIXTURE_ID.test(base)) {
    throw new Error(`${file}: extends '${String(base)}' is no fixture id`);
  }
  const inherited = readYaml(dir, `${base}.yml`);
  if (inherited.extends !== undefined) {
    throw new Error(`${file}: base '${base}' extends a fixture itself`);
  }
  return { ...inherited, ...own };
}

function readYaml(dir: string, file: string): Record<string, unknown> {
  return parseYaml(readFileSync(join(dir, file), 'utf8'));
}
