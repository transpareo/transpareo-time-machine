/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Seed emitter. Reads one validated `Fixture` (the
 * parsed YAML) and writes the four published JSON
 * artefacts the SPA consumes, all under
 * `public/{issuer.handle}/dpp/{code}/`:
 *
 *   - manifest.json: the entry point; lists every
 *     version's URL + hash plus the epcisUrl
 *     pointer, the issuer + platform display
 *     names, and a signature block.
 *   - v/{N}.json: one self-contained snapshot per
 *     version (issuer + product + version-specific
 *     composition/description/images + 5-entry proof
 *     set).
 *   - events.json: events sidecar, snake_case wire
 *     shape; the host module translates to the
 *     renderer's DppEvent type.
 *   - epcis.json: EPCIS 2.0 ObjectEvent projection naming
 *     its passport, plus a document-level platform
 *     signature block.
 *   - dynamic-data.json: the live values, when the fixture
 *     declares any, signed like the manifest.
 *
 * Public-tier artefacts are gitignored; every dev
 * regenerates locally via `npm run seed`. The renderer
 * has zero compile-time knowledge of these files; the
 * `<transpareo-time-machine src="...">` attribute
 * names a manifest URL at runtime and the SPA's fetch
 * flow does the rest.
 */

import {
  mkdir, writeFile, rm, readdir, readFile, stat,
} from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { hexChainHashOfSnapshot } from '../../src/crypto/chain-hash.ts';
import { TRANSPAREO_V2_CONTEXT_URL } from '../../src/crypto/dpp-contexts.ts';
import { DOCUMENT_TYPE_DATATYPE } from '../../src/document-types.ts';
import { onePagePdf } from './pdf.ts';
import type { Fixture } from './schema.ts';

type FixtureSnapshot = Fixture['snapshots'][number];
import type { SnapshotSigner } from './signing.ts';
import type { EcdsaSdIssuer } from './ecdsa-sd-signing.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const FIXTURES_ROOT = join(ROOT, 'fixtures');
const PUBLIC_ROOT = join(ROOT, 'public');
const GENERATED_ROOT = join(ROOT, 'src', 'fixtures', '_generated');

export interface ImageVariants {
  readonly thumbnail: string;
  readonly large: string;
}
export type ImageMap = Readonly<Record<string, ImageVariants>>;

export interface BrandingAssets {
  readonly cssBody: string;
  readonly logoUrl?: string;
  readonly logoWidth?: number;
  readonly faviconUrl?: string;
  readonly icons: ReadonlyArray<{ size: number; url: string }>;
}

export async function emitFixture(
  fixture: Fixture,
  images: ImageMap,
  branding: BrandingAssets | null,
  signer: SnapshotSigner | undefined,
  ecdsaIssuer?: EcdsaSdIssuer,
): Promise<string> {
  const id = fixture.id;
  const code = fixture.code;
  const dir = join(PUBLIC_ROOT, id, 'dpp', code);

  // Build per-version self-contained snapshots first;
  // the manifest reads each version's signed bytes for
  // hashValue + sizeBytes.
  const snapshotDocs = await buildSnapshots(
    fixture, images, signer, ecdsaIssuer,
  );

  const writes: Promise<unknown>[] = [];
  if (fixture.publication === 'single-snapshot') {
    // One frozen version, published as snapshot.json with
    // no manifest and no EPCIS document: the shape a DPP
    // without a version history has, and (with
    // proof_suite: none) the unsigned foreign DPP the
    // renderer presents as unverifiable.
    await mkdir(dir, { recursive: true });
    const [only] = snapshotDocs;
    writes.push(writeFile(
      join(dir, 'snapshot.json'),
      JSON.stringify(only.doc, null, 2) + '\n',
    ));
  } else {
    const versionsDir = join(dir, 'v');
    await mkdir(versionsDir, { recursive: true });
    await Promise.all(
      snapshotDocs.map((s) =>
        writeFile(
          join(versionsDir, `${s.version}.json`),
          JSON.stringify(s.doc, null, 2) + '\n',
        ),
      ),
    );

    // The manifest + EPCIS signatures come from the
    // platform signer, which every manifest fixture has
    // (only proof_suite 'none' goes without, and the
    // schema binds that to single-snapshot publication).
    if (!signer) throw new Error('manifest publication needs a signer');
    const epcisDoc = buildEpcis(fixture, signer);
    const manifestDoc = buildManifest(fixture, snapshotDocs, signer);
    if (fixture.dynamic_data) {
      const current = snapshotDocs[snapshotDocs.length - 1].doc;
      const dynamicDoc = buildDynamicData(fixture, current, signer);
      writes.push(writeFile(
        join(dir, 'dynamic-data.json'),
        JSON.stringify(dynamicDoc, null, 2) + '\n',
      ));
    }
    writes.push(
      writeFile(
        join(dir, 'manifest.json'),
        JSON.stringify(manifestDoc, null, 2) + '\n',
      ),
      writeFile(
        join(dir, 'epcis.json'),
        JSON.stringify(epcisDoc, null, 2) + '\n',
      ),
    );
  }

  // Publisher-level branding stylesheet, referenced
  // from the embedding HTML shell as a static <link>.
  // Written once per issuer (not per DPP); the most
  // recently seeded fixture under a given issuer
  // wins, which matches the production model where
  // every DPP under one issuer shares one branding
  // sheet.
  if (branding?.cssBody) {
    const brandingDir = join(PUBLIC_ROOT, id);
    await mkdir(brandingDir, { recursive: true });
    writes.push(
      writeFile(join(brandingDir, 'branding.css'), branding.cssBody),
    );
  }

  // Publisher-level icon map: the row key -> sprite symbol
  // id table the SPA joins on, served beside branding.css
  // and pointed at by the shell's `icon-map-src`. The
  // signed snapshot carries no icon, so this is the only
  // place the type-to-icon mapping lives; it is per fixture,
  // so each publisher's mapping is independently adjustable.
  const iconMapDir = join(PUBLIC_ROOT, id);
  await mkdir(iconMapDir, { recursive: true });
  writes.push(
    writeFile(
      join(iconMapDir, 'icon-map.json'),
      JSON.stringify(buildIconMap(fixture), null, 2) + '\n',
    ),
  );

  // Component-library JSONs (one tree per slug, each
  // file path-versioned). Authored as fixture content
  // under fixtures/<id>/library/<slug>/v<N>.json, a copy's
  // under its base's id; the seed mirrors the tree into
  // the public bucket at
  // public/<id>/dpp/<code>/component/<slug>/v<N>.json
  // so the snapshot's relative `libraryRef` resolves
  // when the modal fetches it.
  writes.push(emitLibrary(fixture.extends ?? id, dir));

  // The files the snapshots pin, at the addresses their
  // Links name.
  writes.push(emitDocumentFiles(fixture));

  await Promise.all(writes);

  // Older runs may have written bundled TS modules into
  // src/fixtures/_generated/<id>/; remove that tree on
  // every seed so a stale bundle never sneaks into the
  // production import graph.
  await rm(join(GENERATED_ROOT, fixture.id), {
    recursive: true,
    force: true,
  });

  return dir;
}

async function emitLibrary(
  fixtureId: string, dppDir: string,
): Promise<void> {
  // Clear the published tree before checking for a source,
  // not after. Returning early on a missing source left the
  // previous run's entries in the bucket forever: files no
  // fixture defined, that no re-seed could regenerate or
  // correct, serving happily on the machine that had them
  // and absent on every other. A fixture with no library
  // now publishes no components, which is the honest
  // reading of "no library".
  const src = join(FIXTURES_ROOT, fixtureId, 'library');
  const dest = join(dppDir, 'component');
  await rm(dest, { recursive: true, force: true });
  const exists = await stat(src).then(() => true).catch(() => false);
  if (!exists) return;
  await copyTree(src, dest);
}

// Cleared first for the reason emitLibrary clears its tree:
// a document taken out of the fixture must stop being served.
async function emitDocumentFiles(fixture: Fixture): Promise<void> {
  const dir = join(PUBLIC_ROOT, fixture.id, 'files');
  await rm(dir, { recursive: true, force: true });
  const { files } = seedDocuments(fixture);
  if (files.length === 0) return;
  await mkdir(dir, { recursive: true });
  await Promise.all(
    files.map((f) => writeFile(join(PUBLIC_ROOT, f.path), f.bytes)),
  );
}

// Mirror the authored tree, JSON only. A published bucket
// holds entries and nothing else, so notes that live beside
// the fixtures (a README explaining what they deliberately
// omit) stay out of it rather than becoming an artefact no
// publisher would serve.
async function copyTree(src: string, dest: string): Promise<void> {
  await mkdir(dest, { recursive: true });
  for (const entry of await readdir(src, { withFileTypes: true })) {
    const s = join(src, entry.name);
    const d = join(dest, entry.name);
    if (entry.isDirectory()) await copyTree(s, d);
    else if (entry.name.endsWith('.json')) {
      await writeFile(d, await readFile(s));
    }
  }
}

// ─── Snapshots (self-contained) ───────────────────

interface SnapshotRecord {
  readonly version: number;
  readonly publishedAt: string;
  // The full signed snapshot document: a flat eddsa-jcs
  // snapshot, or an ecdsa-sd Verifiable Credential.
  readonly doc: Record<string, unknown>;
  // The version-chain hash the verifier recomputes for this
  // snapshot; stamped into the manifest hashValue and the
  // next version's priorVersionHash.
  readonly chainHash: string;
}

// ─── Contract identity, scalars + derivations ───────
// The snapshot carries the full target wire shape. Values
// that have no fixture source are derived deterministically
// from the DPP code (so re-seeds + the reproducibility
// check produce identical bytes) or set from constants.

const DPP_CONTEXT: ReadonlyArray<unknown> = [
  'https://schema.org',
  'https://w3id.org/security/data-integrity/v2',
  'https://ref.openepcis.io/extensions/common/core/dpp-core-context.jsonld',
  TRANSPAREO_V2_CONTEXT_URL,
  {
    // `name` and `description` ride the EN 18223 expanded
    // language-array form, so they carry their own
    // `@language` per entry and drop the container term.
    // `reason` (void / supersede note) stays a language map.
    reason: { '@container': '@language' },
  },
];

const DPP_SCHEMA_VERSION = '1.0';

// snake_case lifecycle status -> camelCase dppStatus.
const DPP_STATUS: Readonly<Record<string, string>> = {
  draft: 'draft', placed_on_market: 'placedOnMarket', in_use: 'inUse',
  repair: 'repair', refurbished: 'refurbished', collected: 'collected',
  recycled: 'recycled', end_of_life: 'endOfLife', suspended: 'suspended',
};

// Weight unit text -> UN/CEFACT code for the
// QuantitativeValue; unmapped units fall back to unitText.
const WEIGHT_UNIT_CODE: Readonly<Record<string, string>> = {
  g: 'GRM', kg: 'KGM', mg: 'MGM', t: 'TNE',
};

// Country name -> ISO 3166-1 alpha-2 for the manufacturer
// countryCode; unmapped names pass through unchanged.
const COUNTRY_ISO: Readonly<Record<string, string>> = {
  Portugal: 'PT', Germany: 'DE', Italy: 'IT', France: 'FR',
  Spain: 'ES', Poland: 'PL', China: 'CN', 'United States': 'US',
};

// Deterministic, well-formed urn:uuid from a seed (a
// formatted SHA-256 with version/variant nibbles set, not
// a true RFC-4122 v5), so repeated seeds emit identical
// bytes.
function deterministicUuid(seed: string): string {
  const h = createHash('sha256').update(seed).digest('hex');
  return `urn:uuid:${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(12, 15)}`
    + `-a${h.slice(15, 18)}-${h.slice(18, 30)}`;
}

// Granularity is a property of the DPP type: battery
// passports identify a single item, apparel a batch.
const GRANULARITY_BY_REGULATION: Readonly<Record<string, string>> = {
  battery: 'item',
  textile: 'batch',
};

// Derived demo instance id (no real per-unit data in the
// fixtures); stable across re-seeds.
function instanceIdOf(code: string, prefix: string): string {
  const h = createHash('sha256').update(code).digest('hex')
    .slice(0, 6).toUpperCase();
  return `${prefix}${h}`;
}

// Always a URI, at the granularity's resolution: a GS1
// Digital Link with the serial (/21/) for item, the batch
// (/10/) for batch, the GTIN alone for model, else the
// passport's own urn:uuid.
function uniqueProductIdentifierOf(
  gtin: string | undefined,
  dppId: string,
  granularity: string,
  instanceId: string | undefined,
): string {
  if (!gtin) return dppId;
  const base = `https://id.gs1.org/01/${gtin}`;
  if (granularity === 'item' && instanceId) return `${base}/21/${instanceId}`;
  if (granularity === 'batch' && instanceId) return `${base}/10/${instanceId}`;
  return base;
}

// Live resolver URL on the issuer's own host (its did:web).
function resolverUrlOf(did: string, alias: string): string {
  const host = did.startsWith('did:web:')
    ? did.slice('did:web:'.length).split(':')[0]
    : 'example.com';
  return `https://${host}/dpp/${alias}`;
}

function accessRightsOf(
  regulation: string | undefined,
): Record<string, unknown> {
  return {
    '@type': 'dpp:AccessRights',
    publicLicense: 'https://creativecommons.org/licenses/by/4.0/',
    authorisedNote: '',
    restrictedNote: '',
    ...(regulation === 'battery'
      ? { regulatoryContext: 'https://eur-lex.europa.eu/eli/reg/2023/1542' }
      : {}),
  };
}

// Property-level delta between two versions' wire rows,
// keyed by `propertyID`: added / removed by presence,
// modified when the row's value changed. Mirrors the wire
// `dpp:ChangeSet`; undefined when nothing moved,
// so v1 and unchanged versions carry no block.
function diffProperties(
  prior: ReadonlyArray<Record<string, unknown>>,
  current: ReadonlyArray<Record<string, unknown>>,
): Record<string, unknown> | undefined {
  const valueOf = (
    rows: ReadonlyArray<Record<string, unknown>>,
  ): Map<string, string> => new Map(
    rows.map((p) => [String(p.propertyID), JSON.stringify(p.value)]),
  );
  const before = valueOf(prior);
  const after = valueOf(current);
  const added: string[] = [];
  const removed: string[] = [];
  const modified: string[] = [];
  for (const [id, value] of after) {
    if (!before.has(id)) added.push(id);
    else if (before.get(id) !== value) modified.push(id);
  }
  for (const id of before.keys()) if (!after.has(id)) removed.push(id);
  if (!added.length && !removed.length && !modified.length) return undefined;
  return {
    '@type': 'dpp:ChangeSet',
    ...(added.length ? { added: added.sort() } : {}),
    ...(removed.length ? { removed: removed.sort() } : {}),
    ...(modified.length ? { modified: modified.sort() } : {}),
  };
}

export async function buildSnapshots(
  fixture: Fixture,
  images: ImageMap,
  signer: SnapshotSigner | undefined,
  ecdsaIssuer: EcdsaSdIssuer | undefined,
): Promise<SnapshotRecord[]> {
  const baseProduct = buildBaseProduct(fixture);
  const issuer = buildIssuer(fixture);
  const platform = buildPlatform(fixture);
  const ordered = fixture.snapshots
    .slice()
    .sort((a, b) => a.version - b.version);

  // Build sequentially so each snapshot can carry its
  // predecessor's content-addressed hash in
  // priorVersionHash. The chain link is part of the
  // signed body, so tampering with it breaks the proof.
  const out: SnapshotRecord[] = [];
  let priorHash: string | undefined;
  let priorProps: ReadonlyArray<Record<string, unknown>> | undefined;
  for (const s of ordered) {
    const props = buildProperties(fixture, s);
    const changed = priorProps ? diffProperties(priorProps, props) : undefined;
    const body = buildSnapshotBody(
      s, fixture, images, baseProduct, issuer, platform, priorHash, changed,
    );
    // eddsa-jcs appends a proof set to the flat body; ecdsa-sd
    // wraps the body as a Verifiable Credential and signs
    // that; an unsigned fixture (proof_suite: none, no
    // signer) ships the bare body.
    const doc = ecdsaIssuer
      ? await ecdsaIssuer.issue(body)
      : signer
        ? { ...body, proof: signer.signSnapshot(body) }
        : body;
    // The chain hash the verifier will recompute from this
    // snapshot's bytes: RDFC statements for an ecdsa-sd VC, the
    // JCS body for a flat one. Shared with the verifier via
    // hexChainHashOfSnapshot so producer and consumer agree.
    const chainHash = await hexChainHashOfSnapshot(doc);
    out.push({
      version: s.version, publishedAt: s.published_at, doc, chainHash,
    });
    priorHash = chainHash;
    priorProps = props;
  }
  return out;
}

function buildSnapshotBody(
  s: FixtureSnapshot,
  fixture: Fixture,
  images: ImageMap,
  baseProduct: Record<string, unknown>,
  issuer: Record<string, unknown>,
  platform: Record<string, unknown>,
  priorVersionHash: string | undefined,
  changedProperties: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const productForVersion = applyVersionDiff(baseProduct, s, images);
  const properties = buildProperties(fixture, s);
  const dppId = deterministicUuid(fixture.code);
  const gtin = fixture.product.gtin;

  // Granularity follows the DPP type: battery -> item,
  // apparel -> batch. The instance id + the GS1 link
  // resolution match it.
  const granularity = GRANULARITY_BY_REGULATION[fixture.regulation ?? '']
    ?? 'model';
  const serial = granularity === 'item'
    ? instanceIdOf(fixture.code, 'SN-') : undefined;
  const batch = granularity === 'batch'
    ? instanceIdOf(fixture.code, 'LOT-') : undefined;

  // The body the signer hashes is everything except the
  // proof field, in the full target wire shape. The 5-entry
  // proof set is appended after. JCS sorts keys, so the
  // declaration order here is cosmetic.
  const body = {
    '@context': DPP_CONTEXT,
    '@type': 'dpp:DigitalProductPassport',
    digitalProductPassportId: dppId,
    uniqueProductIdentifier: uniqueProductIdentifierOf(
      gtin, dppId, granularity, serial ?? batch,
    ),
    passportAlias: fixture.code,
    '@id': resolverUrlOf(fixture.issuer.did, fixture.code),
    identifiers: {
      code: fixture.code,
      ...(gtin ? { gtin } : {}),
      ...(serial ? { serial } : {}),
      ...(batch ? { batch } : {}),
    },
    version: s.version,
    dppSchemaVersion: DPP_SCHEMA_VERSION,
    ...(s.version > 1 ? { priorVersion: s.version - 1 } : {}),
    ...(priorVersionHash ? { priorVersionHash } : {}),
    ...(changedProperties ? { changedProperties } : {}),
    publishedAt: s.published_at,
    dppStatus: DPP_STATUS[s.status] ?? s.status,
    granularity,
    ...(fixture.regulation ? { regulationCategory: fixture.regulation } : {}),

    // Rating is a top-level snapshot scalar, not a product
    // field.
    ...(fixture.product.rating ? { rating: fixture.product.rating } : {}),
    issuer,
    platform,
    accessRights: accessRightsOf(fixture.regulation),

    // Properties are nested under the product: they are
    // properties of the product, per the wire contract.
    product: { ...productForVersion, properties },
  };
  return body;
}

// Issuer block in the W3C JSON-LD shape. The slug is
// a seed-only path component used to lay out the
// public/ artefacts; it never makes it into the
// signed body.
function buildIssuer(fixture: Fixture): Record<string, unknown> {
  return {
    '@type': 'Organization',
    name: fixture.issuer.name,
    did: fixture.issuer.did,
  };
}

function buildPlatform(fixture: Fixture): Record<string, unknown> {
  return {
    '@type': 'Organization',
    name: fixture.platform.name,
    did: fixture.platform.did,
  };
}

// The product is the regulatory-identity block:
// name, brand, description, category, images,
// manufacturer. Presentation rows (metrics / lists /
// accordions / compositions) live on the flat
// snapshot.properties array; see buildProperties. The
// rating is a top-level snapshot scalar, emitted in
// buildOneSnapshot, not here.
function buildBaseProduct(fixture: Fixture): Record<string, unknown> {
  const p = fixture.product;
  const { links } = seedDocuments(fixture);
  const downloads = p.downloads.map((key) => links[key]);
  return {
    '@type': 'Product',
    name: toWireLocalized(p.name),
    brand: p.brand,
    description: toWireLocalized(p.description),
    ...(p.category ? { category: toWireLocalized(p.category) } : {}),

    // gtin lives in the top-level `identifiers` block, not
    // on the product.
    ...adaptWeight(p.weight, p.weight_unit),
    images: [],
    ...(downloads.length ? { downloads } : {}),
    manufacturer: buildManufacturer(p.manufacturer),
  };
}

// weight (+ unit text) -> the QuantitativeValue the
// contract carries; unitCode from the UN/CEFACT map, the
// raw unit kept as unitText when unmapped.
function adaptWeight(
  weight: number | undefined, unit: string | undefined,
): Record<string, unknown> {
  if (weight == null) return {};
  const qv: Record<string, unknown> = {
    '@type': 'QuantitativeValue', value: weight,
  };
  const code = unit ? WEIGHT_UNIT_CODE[unit] : undefined;
  if (code) qv.unitCode = code;
  else if (unit) qv.unitText = unit;
  return { weight: qv };
}

function buildManufacturer(
  m: Fixture['product']['manufacturer'],
): Record<string, unknown> {
  return {
    '@type': 'Organization',
    name: m.name,
    street: m.street,
    city: m.city,
    countryCode: toCountryCode(m.country),
    ...(m.operator_id ? { operatorId: m.operator_id } : {})
  };
}

// Manufacturer country name -> ISO 3166-1 alpha-2. A
// 2-letter code passes through; an unmapped full name
// fails the seed loudly rather than emitting a non-ISO
// countryCode.
function toCountryCode(country: string): string {
  if (/^[A-Z]{2}$/.test(country)) return country;
  const iso = COUNTRY_ISO[country];
  if (!iso) {
    throw new Error(
      `Unknown manufacturer country "${country}"; add it to COUNTRY_ISO.`,
    );
  }
  return iso;
}

// Apply this version's diff to the product: description
// + images override the base's defaults. Composition
// entries land on the properties array (see
// buildProperties), not here.
function applyVersionDiff(
  base: Record<string, unknown>,
  s: FixtureSnapshot,
  images: ImageMap,
): Record<string, unknown> {
  const versionImages: ImageVariants[] = s.images.map(
    (key: string) => {
      const img = images[key];
      if (!img) {
        throw new Error(
          `Snapshot v${s.version}: unknown image key '${key}'. `
          + `Add it to the top-level images: map.`,
        );
      }
      return { thumbnail: img.thumbnail, large: img.large };
    },
  );

  return {
    ...base,
    ...(s.description ? { description: toWireLocalized(s.description) } : {}),
    images: versionImages,
  };
}

// Flatten the YAML's metrics / lists / accordions /
// compositions blocks into a single PropertyValue[]
// array. Order matches the YAML so a fixture author
// retains control over which tile / badge / accordion /
// donut appears first. The first composition's entries
// are overridden by the version's `composition:` diff;
// the rest pass through unchanged.
function buildProperties(
  fixture: Fixture,
  s: FixtureSnapshot,
): ReadonlyArray<Record<string, unknown>> {
  const p = fixture.product;
  const { links } = seedDocuments(fixture);
  return [
    ...p.metrics
      .filter((m) => !m.private)
      .map((m) => propertyRow(m.key, m.label, metricValue(m, links), m.unit)),
    ...p.lists.map((l) => propertyRow(l.key, l.label, listValue(l))),
    ...p.accordions.map((a) => propertyRow(a.key, a.label, a.body)),

    // First composition takes the version diff; the rest
    // pass through verbatim. Each substance carries its
    // percent as `value`; the property unit is the donut's.
    ...p.compositions.map((block, i) => propertyRow(
      block.key, block.title,
      toSubstances(
        i === 0
          ? enrichVersionEntries(baseEntriesOf(block), s.composition)
          : baseEntriesOf(block),
      ),
      block.unit,
    )),

    // Live properties, with the reading sealed at publish;
    // the current one is in the dynamic-data document.
    ...(fixture.dynamic_data?.values ?? []).map((v) => ({
      '@type': 'PropertyValue',
      propertyID: v.property_id,
      name: toWireLocalized(v.name),
      value: v.published,
      ...(v.unit_code ? { unitCode: v.unit_code } : {}),
      dynamic: true,
    })),
  ];
}

// Collect every row's decorative icon into a publisher-side
// key->icon table, keyed by the same `propertyID` the rows
// carry. The snapshot ships no icon; this table is served
// beside the sprite and the SPA joins on it (see
// src/icons.ts `iconForProperty`). Authored per fixture, so
// two publishers can map the same key to different glyphs.
//
// The library entries' properties share the one table, so a
// key a product row and a library property both use has to
// name the same glyph: the map holds one per key.
export function buildIconMap(fixture: Fixture): Record<string, string> {
  const p = fixture.product;
  const out: Record<string, string> = {};
  const add = (key: string, icon: string | undefined): void => {
    if (icon) out[key] = icon;
  };
  p.metrics.forEach((m) => add(m.key, m.icon));
  p.lists.forEach((l) => add(l.key, l.icon));
  p.accordions.forEach((a) => add(a.key, a.icon));
  p.compositions.forEach((b) => add(b.key, b.icon));
  for (const [key, icon] of Object.entries(fixture.library_icons)) {
    if (Object.hasOwn(out, key) && out[key] !== icon) {
      throw new Error(
        `${fixture.id}: library_icons maps '${key}' to '${icon}', ` +
        `a product row to '${out[key]}'`
      );
    }
    out[key] = icon;
  }
  return out;
}

// A `{ locale: text }` hash: a plain object whose values
// are all strings. The property label and structural values
// (list arrays, substance arrays) are not converted - only a
// localized scalar value. A JSON-LD keyword object (a typed
// literal such as a country code) is all-strings too, so
// keys are checked as well: `@value` is not a locale.
function isLocaleHash(v: unknown): v is Record<string, string> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  return Object.entries(v).every(
    ([locale, text]) => typeof text === 'string' && !locale.startsWith('@'),
  );
}

// Serialize a localized literal in the JSON-LD expanded form
// `[{ '@value', '@language' }, ...]` the wire uses under EN
// 18223 (product / property / substance names and values),
// locale-sorted. Strings, numbers, and structural arrays
// pass through; a locale hash is converted, and so is a
// list of them.
//
// A multi-value localized property (an intended-use list)
// flattens to one tagged entry per value per locale, in
// entry order. JSON-LD reads those as an unordered set, so
// that per-locale order is the only thing pairing one
// locale's second value with another's; emitting entry by
// entry is what keeps the orders aligned.
export function toWireLocalized(v: unknown): unknown {
  if (isLocaleHash(v)) return expandLocaleHash(v);
  if (Array.isArray(v) && v.length > 0 && v.every(isLocaleHash)) {
    return v.flatMap(expandLocaleHash);
  }
  return v;
}

function expandLocaleHash(
  v: Record<string, string>,
): Record<string, string>[] {
  return Object.entries(v)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([lang, text]) => ({ '@value': text, '@language': lang }));
}

// A country-valued metric ships its ISO 3166-1 alpha-2
// code as a JSON-LD typed literal, the same mechanism the
// wire already uses to pin a decimal's datatype. The code
// stays in the signed bytes for a regulator or aggregator
// to act on, and the `@type` is what tells a renderer the
// two-letter string is a country at all. Written absolute:
// a compact IRI would depend on the reader expanding the
// document's context the same way the signer did.
const COUNTRY_DATATYPE =
  'https://transpareo.com/vocab/transpareo/v1#iso3166-1-alpha2';

function countryLiteral(code: string): Record<string, string> {
  return { '@value': code, '@type': COUNTRY_DATATYPE };
}

function metricValue(
  metric: Fixture['product']['metrics'][number],
  links: SeededDocuments['links'],
): unknown {
  if (metric.country_code) return countryLiteral(metric.country_code);
  if (metric.document) return links[metric.document];
  return metric.value;
}

// ─── Documents ──────────────────────────────────────

export interface SeededFile {
  readonly path: string;
  readonly bytes: Buffer;
}

export interface SeededDocuments {
  // Each document's Link as the snapshot signs it, by key.
  readonly links: Readonly<Record<string, Record<string, unknown>>>;

  // Every file's bytes and its path under public/.
  readonly files: ReadonlyArray<SeededFile>;
}

// The platform's shape for a pinned file: a Link naming the
// file for every language, its SHA-256 in the Subresource
// Integrity form, the details the publisher recorded, and
// the language versions in `fileVersions`. The file is served
// under its own digest, as the platform serves a frozen copy,
// so the address changes whenever the bytes do. A pure
// function of the fixture: the PDFs are the same bytes on
// every run, so every caller gets the same Links.
export function seedDocuments(fixture: Fixture): SeededDocuments {
  const links: Record<string, Record<string, unknown>> = {};
  const files: SeededFile[] = [];
  const fileLink = (
    file: Fixture['documents'][string]['files'][number],
  ): Record<string, unknown> => {
    const bytes = onePagePdf(file.text);
    const digest = createHash('sha256').update(bytes).digest();
    const path = `${fixture.id}/files/${digest.toString('hex')}.pdf`;
    files.push({ path, bytes });
    return {
      '@type': 'Link',
      href: `/${path}`,
      mediaType: 'application/pdf',
      fileDigest: `sha256-${digest.toString('base64')}`,
      ...(file.languages ? { fileLanguages: file.languages } : {}),
    };
  };

  for (const [key, doc] of Object.entries(fixture.documents)) {
    const [general, ...versions] = doc.files.map(fileLink);
    links[key] = {
      ...general,
      name: toWireLocalized(doc.name),
      ...(versions.length ? { fileVersions: versions } : {}),
      documentType: { '@value': doc.type, '@type': DOCUMENT_TYPE_DATATYPE },
      ...(doc.issuer ? { documentIssuer: doc.issuer } : {}),
      ...(doc.number ? { documentNumber: doc.number } : {}),
      ...(doc.valid_from ? { documentValidFrom: doc.valid_from } : {}),
      ...(doc.valid_until ? { documentValidUntil: doc.valid_until } : {}),
    };
  }
  return { links, files };
}

// A country-valued list carries one typed literal per code,
// so a badge group of countries reads in the viewer's
// language from the same bytes a single country tile does.
function listValue(list: Fixture['product']['lists'][number]): unknown {
  if (list.country_codes) return list.country_codes.map(countryLiteral);
  return list.values;
}

function propertyRow(
  key: string,
  name: unknown,
  value: unknown,
  unitText?: string,
): Record<string, unknown> {
  return {
    '@type': 'PropertyValue',
    propertyID: key,
    name: toWireLocalized(name),
    value: toWireLocalized(value),
    ...(unitText ? { unitText } : {}),
  };
}

// Map composition entries to the wire substance shape: the
// percent becomes `value` with the UN/CEFACT percent code,
// and segment colour is dropped (presentation, not data).
function toSubstances(
  entries: ReadonlyArray<Record<string, unknown>>,
): Record<string, unknown>[] {
  return entries.map((e) => ({
    '@type': 'Substance',
    name: toWireLocalized(e.name),
    value: e.percent,
    unitCode: 'P1',
    ...(e.countryCode ? { countryCode: e.countryCode } : {}),
    ...(e.rating ? { rating: e.rating } : {}),
    ...(e.libraryRef ? { libraryRef: e.libraryRef } : {}),
  }));
}

function baseEntriesOf(
  block: Fixture['product']['compositions'][number],
): Record<string, unknown>[] {
  return block.entries.map((c) => ({
    name: c.name,
    percent: c.percent,
    ...(c.country_code ? { countryCode: c.country_code } : {}),
    ...(c.library_ref ? { libraryRef: c.library_ref } : {}),
    ...(c.rating ? { rating: c.rating } : {}),
  }));
}

function nameKeyOf(name: unknown): string {
  if (typeof name === 'string') return name;
  if (name && typeof name === 'object') {
    const r = name as Record<string, string>;
    return r.en ?? Object.values(r)[0] ?? '';
  }
  return '';
}

type CompositionEntry = FixtureSnapshot['composition'][number];

function enrichVersionEntries(
  baseEntries: ReadonlyArray<Record<string, unknown>>,
  versionEntries: FixtureSnapshot['composition'],
): Record<string, unknown>[] {
  return versionEntries.map((v: CompositionEntry) => {
    const vk = nameKeyOf(v.name);
    const base = baseEntries.find((b) => nameKeyOf(b.name) === vk);
    const versionLibraryRef = v.library_ref ?? base?.libraryRef;
    const versionRating = v.rating ?? base?.rating;
    return base
      ? {
          name: base.name,
          percent: v.percent,
          ...(v.country_code ? { countryCode: v.country_code } : {}),
          ...(versionLibraryRef ? { libraryRef: versionLibraryRef } : {}),
          ...(versionRating ? { rating: versionRating } : {}),
        }
      : {
          name: v.name,
          percent: v.percent,
          ...(v.country_code ? { countryCode: v.country_code } : {}),
          ...(versionLibraryRef ? { libraryRef: versionLibraryRef } : {}),
          ...(versionRating ? { rating: versionRating } : {}),
        };
  });
}

// ─── Manifest ───────────────────────────────────────

function buildManifest(
  fixture: Fixture,
  snapshots: ReadonlyArray<SnapshotRecord>,
  signer: SnapshotSigner,
): Record<string, unknown> {
  // A fixture with any private row makes every version expose
  // the authorised-viewer endpoint the SPA offers a sign-in
  // for; the seed points it at the dev-server mock (401 in the
  // demo). Production emits its own resolver URL here.
  const hasPrivate = fixture.product.metrics.some((m) => m.private);
  const versions = snapshots.map((s) => {
    const serialised = JSON.stringify(s.doc);
    return {
      number: s.version,
      publishedAt: s.publishedAt,
      reason: 'fixture',
      hashValue: s.chainHash,
      url: `v/${s.version}.json`,
      sizeBytes: serialised.length,
      ...(hasPrivate
        ? {
            privateProperties: {
              url: `/api/authority/${fixture.code}/private/v${s.version}.json`,
            },
          }
        : {}),
    };
  });
  const current = versions[versions.length - 1];

  // The body is everything the manifest signature covers;
  // signManifest hashes it (minus the signature it returns)
  // with the platform key, matching the published
  // manifest signature so the SPA verifies the version list.
  const body = {
    '@context': [
      'https://www.w3.org/ns/credentials/v2',
      'https://transpareo.com/contexts/dpp/v1',
    ],
    '@type': 'DppManifest',
    code: fixture.code,
    issuer: buildIssuer(fixture),
    platform: buildPlatform(fixture),
    availableLocales: fixture.available_locales,
    currentVersion: current.number,
    versions,
    epcisUrl: 'epcis.json',
    ...(fixture.dynamic_data ? { dynamicDataUrl: 'dynamic-data.json' } : {}),
    signedAt: current.publishedAt,

    // A withdrawn passport states it here, inside the
    // signed body, exactly as the publisher does.
    ...(fixture.voided
      ? {
          voidedAt: fixture.voided.at,
          voidedReason: fixture.voided.reason,
        }
      : {}),
    ...(fixture.superseded_by
      ? { supersededBy: fixture.superseded_by }
      : {}),
  };
  return { ...body, signature: signer.signManifest(body) };
}

// ─── Dynamic data (the live values) ─────────────────
//
// The publisher rewrites this document on every telemetry
// write and signs it with the platform key in the manifest's
// single-signature scheme, so the seed reuses signManifest.
// The published document carries no `@context`, and the
// seed matches it. `@id` and `issuer` are copied from the
// current snapshot as stored, at the credential subject for
// an ecdsa-sd snapshot.
function buildDynamicData(
  fixture: Fixture, current: Record<string, unknown>,
  signer: SnapshotSigner,
): Record<string, unknown> {
  const dynamic = fixture.dynamic_data;
  if (!dynamic) throw new Error('fixture declares no dynamic data');
  const subject = current.credentialSubject as
    Record<string, unknown> | undefined;
  const passport = subject ?? current;
  const body = {
    '@type': 'DppDynamicData',
    '@id': passport['@id'],
    code: fixture.code,
    issuer: passport.issuer,
    updatedAt: dynamic.updated_at,
    values: dynamic.values
      .filter((v) => v.value !== undefined)
      .map((v) => ({
        propertyID: v.property_id,
        value: v.value,
        ...(v.unit_code ? { unitCode: v.unit_code } : {}),
      })),
  };
  return { ...body, signature: signer.signManifest(body) };
}

// ─── EPCIS (the public events sidecar) ──────────────
//
// Production emits this as the only events feed; the
// renderer-specific fields ride along as `transpareo:*`
// extensions on each ObjectEvent (eventType,
// versionNumber as a string of digits, statusFrom/To),
// and the brand's note rides `schema:description` as
// schema.org texts in their languages. Each event carries
// its own platform signature under `transpareo:signature`.
// The file names no actor, so actorLabel stays out. The
// fixtures emit the same shape so dev mirrors production.

export function buildEpcis(
  fixture: Fixture, signer: SnapshotSigner,
): Record<string, unknown> {
  // An EPCIS events document is grounded in the EPCIS 2.0
  // context (which defines ObjectEvent, eventTime, and the
  // `@type: @vocab` bizStep/disposition terms whose scoped map
  // turns a bare token like `shipping` into its CBV IRI) plus
  // inline prefixes for the `transpareo:` event extensions and
  // the `schema:` note. The prefixes are inline so an EPCIS
  // JSON-to-XML converter can read the namespace and emit
  // `xmlns:transpareo` per event; from a remote context the
  // prefix stays unresolved and the conversion drops the
  // extension fields. The DPP-core and regulation contexts
  // describe product data and belong on the snapshot: EPCIS
  // marks its terms `@protected`, so a later context redefining
  // one makes JSON-LD expansion throw and empties the eventList.
  const context: Array<string | Record<string, string>> = [
    'https://ref.gs1.org/standards/epcis/2.0.0/epcis-context.jsonld',
    {
      schema: 'https://schema.org/',
      transpareo: 'https://transpareo.com/vocab/transpareo/v1#',
    },
  ];

  const eventsById = new Map(
    fixture.events.map((e) => [e.id, e]),
  );

  // The body the document signature covers: the whole EPCIS
  // file minus its (about-to-be-added) `transpareo:signature`.
  // The key is namespaced so the events file still validates
  // against the EPCIS 2.0 schema, whose document propertyNames
  // reject a bare `signature`. The publishing side signs the
  // sidecar with the same platform-key single-signature scheme
  // as the manifest, so the seed reuses signManifest and the
  // SPA verifies it with verifyManifestSignature. Each event
  // is signed first, in the same scheme under the same key,
  // so a system that takes one event out can check it alone;
  // the document signature then covers the events and their
  // signatures, and the SPA checks only the document's.
  //
  // The feed names its passport by the manifest's `code`,
  // under `transpareo:code` beside `epcisBody` and inside the
  // signed body, where the publisher writes it. The SPA
  // shows no event from a feed naming another passport.
  const body = {
    '@context': context,
    type: 'EPCISDocument',
    schemaVersion: '2.0',
    creationDate: fixture.published_at,
    'transpareo:code': fixture.code,
    epcisBody: {
      eventList: fixture.epcis
        .filter((e) => !eventsById.get(e.dpp_event_id)?.private)
        .map((e) => {
          const rendererEvent = eventsById.get(e.dpp_event_id);
          const event = {
            type: e.type,
            eventID: e.event_id,
            eventTime: e.event_time,
            eventTimeZoneOffset: e.event_time_zone_offset,
            recordTime: e.record_time,
            action: e.action,
            ...(e.biz_step ? { bizStep: e.biz_step } : {}),
            ...(e.disposition ? { disposition: e.disposition } : {}),
            epcList: e.epc_list,
            readPoint: e.read_point,
            bizLocation: e.biz_location,
            ...(e.extensions ?? {}),
            'transpareo:dppEventId': e.dpp_event_id,
            ...rendererExtensionsFor(rendererEvent),
          };
          const signature = signer.signManifest(event);
          return { ...event, 'transpareo:signature': signature };
        }),
    },
  };
  return { ...body, 'transpareo:signature': signer.signManifest(body) };
}

// Build the extensions the SPA reads off each ObjectEvent,
// in the published projection's shape: the `transpareo:*`
// fields and the note under `schema:description`. The
// actor stays out, as in production.
function rendererExtensionsFor(
  rendererEvent: Fixture['events'][number] | undefined,
): Record<string, unknown> {
  if (!rendererEvent) return {};
  const out: Record<string, unknown> = {
    'transpareo:eventType': rendererEvent.event_type,
  };
  if (rendererEvent.version != null) {
    out['transpareo:versionNumber'] = String(rendererEvent.version);
  }
  if (rendererEvent.status_from) {
    out['transpareo:statusFrom'] = rendererEvent.status_from;
  }
  if (rendererEvent.status_to) {
    out['transpareo:statusTo'] = rendererEvent.status_to;
  }
  if (rendererEvent.description) {
    out['schema:description'] = wireNote(rendererEvent.description);
  }
  return out;
}

// The note as the publisher writes it: one schema.org text
// per language, sorted by language code, without the
// `@type` the EPCIS converter cannot carry. A note in no
// language stays a plain string.
function wireNote(note: string | Record<string, string>): unknown {
  if (typeof note === 'string') return note;
  return Object.entries(note)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([lang, text]) => ({
      'schema:inLanguage': lang, 'schema:text': text
    }));
}
