/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Seed-side ecdsa-sd-2023 issuer. Wraps a snapshot body as
 * a W3C Verifiable Credential (every node gets a stable
 * @id, so it canonicalizes with no blank nodes) and issues
 * TWO selective-disclosure derived proofs over it, one per
 * demo key on the fixture's curve: the issuer's, then the
 * platform's counter-signature, matching production. On
 * P-384 every hash is SHA-384 and the proof-scoped key is on
 * P-384 too, as the platform writes it. The demo discloses
 * every field, so each derived view is all-mandatory (no
 * withheld tiers yet); the renderer verifies each proof
 * against the key its verificationMethod resolves to.
 *
 * ECDSA signing draws a random k, so unlike the eddsa-jcs
 * seed this output is not byte-identical across runs; the
 * fixed key keeps every run verifiable.
 *
 * Out of scope, as with the eddsa-jcs signer: real key
 * custody and any issuer HTTPS host machinery.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { webcrypto } from 'node:crypto';
import { canonicalize } from '../../src/crypto/rdfc.ts';
import { encodeBase64url } from '../../src/crypto/base64url.ts';
import { encodeMultibaseBase58 } from '../../src/crypto/multibase.ts';
import { p384Jwk } from './signing.ts';

// The renderer's own context copies, so the seed and the
// renderer canonicalize identically. A credential names the
// edition a passport published today names.
import {
  DPP_CONTEXTS, TRANSPAREO_V2_CONTEXT_URL, VC_CONTEXT_URL,
} from '../../src/crypto/dpp-contexts.ts';

const { subtle } = webcrypto;
type CryptoKey = webcrypto.CryptoKey;

// Demo-only issuer key. NOT a production key; it exists so
// `npm run seed` can issue a self-verifying ecdsa-sd fixture
// offline. P-256 (prime256v1) private JWK.
const ISSUER_JWK: webcrypto.JsonWebKey = {
  kty: 'EC', crv: 'P-256',
  d: 'WTfk1X1sIB-W4zsMUTCDVqP1RS840aMiX6_vP-Mbh_E',
  x: 'wS-TJvv6HJt9ZkPQN6B9tNc7hPhnLM_lzFznBdsfdBU',
  y: 'ldEw1SvUmaj9Hlgc3_dEJiHxb3cXFoKVISaJPmbSB0w',
};

// Demo-only platform key for the counter-signature; same
// caveat as ISSUER_JWK, not a production key.
const PLATFORM_JWK: webcrypto.JsonWebKey = {
  kty: 'EC', crv: 'P-256',
  d: 'febjdWsx991Xpsia3nO2sdzeyFmMPUsITxtzTiEiRJE',
  x: '5Wo2HnORp4UhQyHmLWYQ6V-ca6EuJjjFYyxGDygMP0U',
  y: '8sPwLZZKmyuP2RY0bufb2laLwlcFKMlLj-S_AjDdEVM',
};

export type SdCurve = 'P-256' | 'P-384';

// Per curve: the Multikey prefix, the coordinate size, the
// hash every step of the suite takes, the key file suffix
// and the demo keys (issuer, platform). The P-256 keys are
// the fixed ones above; the P-384 ones derive from the
// seed's fixed namespace (see signing.ts).
interface SdCurveFacts {
  readonly prefix: readonly [number, number];
  readonly size: number;
  readonly hash: 'SHA-256' | 'SHA-384';
  readonly file: string;
  keys(handle: string): [webcrypto.JsonWebKey, webcrypto.JsonWebKey];
}

const CURVES: Readonly<Record<SdCurve, SdCurveFacts>> = {
  'P-256': {
    prefix: [0x80, 0x24], size: 32, hash: 'SHA-256', file: 'p256',
    keys: () => [ISSUER_JWK, PLATFORM_JWK],
  },
  'P-384': {
    prefix: [0x81, 0x24], size: 48, hash: 'SHA-384', file: 'p384',
    keys: (handle) => [
      p384Jwk(`${handle}:issuer`), p384Jwk('transpareo:platform'),
    ],
  },
};

export interface EcdsaSdIssuer {
  // The proof-carrying credential for one snapshot body.
  issue(body: Record<string, unknown>): Promise<Record<string, unknown>>;
}

// Mirrors the eddsa-jcs signer: writes each authority's key
// resolution doc under keys/, and every proof points at its
// own with a relative verificationMethod the SPA fetches
// from the fixture tree (no did:web needed for the demo).
export async function buildEcdsaSdIssuer(
  publicDir: string,
  issuerHandle: string,
  code: string,
  createdAt: string,
  issuerDid: string,
  platformDid: string,
  curve: SdCurve = 'P-256',
): Promise<EcdsaSdIssuer> {
  const { file, keys } = CURVES[curve];
  const [issuerJwk, platformJwk] = keys(issuerHandle);
  const authorities = [
    await setupAuthority(
      issuerJwk, curve, publicDir, issuerHandle, code,
      `issuer-${file}.json`, issuerDid,
    ),
    await setupAuthority(
      platformJwk, curve, publicDir, issuerHandle, code,
      `platform-${file}.json`, platformDid,
    ),
  ];

  return {
    async issue(
      body: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
      const vc = buildCredential(body, issuerDid);
      // Two derived proofs over the same all-mandatory view,
      // one per authority key: issuer, then platform.
      const proof = await Promise.all(
        authorities.map((a) => deriveAllMandatory(
          vc, a.key, curve, a.verificationMethod, createdAt,
        )),
      );
      return { ...vc, proof };
    },
  };
}

interface Authority {
  readonly key: CryptoKey;
  readonly verificationMethod: string;
}

// Import an authority's key, write its Multikey resolution
// doc under keys/, and return the signing key + the
// relative verificationMethod its proofs point at.
async function setupAuthority(
  jwk: webcrypto.JsonWebKey,
  curve: SdCurve,
  publicDir: string,
  issuerHandle: string,
  code: string,
  fileName: string,
  controllerDid: string,
): Promise<Authority> {
  const algorithm = { name: 'ECDSA', namedCurve: curve };
  const key = await subtle.importKey('jwk', jwk, algorithm, true, ['sign']);
  const pub = await subtle.importKey(
    'jwk', { kty: 'EC', crv: curve, x: jwk.x, y: jwk.y },
    algorithm, true, ['verify'],
  );
  const multikey = multikeyOf(
    new Uint8Array(await subtle.exportKey('raw', pub)), curve,
  );
  const verificationMethod = `/${issuerHandle}/dpp/${code}/keys/${fileName}`;
  const dir = join(publicDir, issuerHandle, 'dpp', code, 'keys');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, fileName),
    JSON.stringify({
      id: verificationMethod,
      type: 'Multikey',
      controller: controllerDid,
      publicKeyMultibase: encodeMultibaseBase58(multikey),
    }, null, 2) + '\n',
  );
  return { key, verificationMethod };
}

// ─── VC envelope + stable @ids ──────────────────────

function buildCredential(
  body: Record<string, unknown>,
  issuerDid: string,
): Record<string, unknown> {
  const { '@context': _ctx, '@id': subjectId, ...rest } = body;
  const subjectIri = typeof subjectId === 'string'
    ? subjectId : `urn:transpareo:dpp:${String(body.passportAlias ?? '')}`;
  // RDF canonicalization has no unambiguous lexical form for
  // a bare non-integer JSON number, so the credential carries
  // decimals as strings (integers like `version` stay
  // numbers). This matches the hosted issuer's serialization.
  const subject = stringifyDecimals(
    { '@id': subjectIri, ...rest },
  ) as Record<string, unknown>;
  assignIds(subject, subjectIri, undefined);
  return {
    // Two context URLs and nothing inline: every datatype a
    // signed value carries is written absolute, so there is
    // nothing here for one processor to expand and another
    // to leave alone.
    '@context': [VC_CONTEXT_URL, TRANSPAREO_V2_CONTEXT_URL],
    '@id': `${subjectIri}#credential`,
    type: ['VerifiableCredential', 'dpp:DigitalProductPassport'],
    issuer: issuerDid,
    credentialSubject: subject,
  };
}

// Give every node a deterministic @id: an elementId, or for a
// list member its propertyID (stable across reordering), else
// the path from the nearest identified ancestor. List members
// that land on one fragment take their position as a suffix,
// so no two members of a list share an @id; the platform's
// VcBuilder names nodes the same way. Value objects
// ({ @value, ... }) are literals and are skipped.
function assignIds(
  node: Record<string, unknown>, subjectIri: string, frag: string | undefined,
): void {
  if ('@value' in node) return;
  if (node['@id'] === undefined) {
    node['@id'] = frag ? `${subjectIri}#${frag}` : subjectIri;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key.startsWith('@')) continue;
    descend(value, subjectIri, frag, key);
  }
}

function descend(
  value: unknown, subjectIri: string,
  parentFrag: string | undefined, key: string,
): void {
  if (Array.isArray(value)) {
    const frags = memberFragments(value, parentFrag, key);
    value.forEach((item, index) => {
      if (isPlainNode(item)) assignIds(item, subjectIri, frags[index]);
    });
  } else if (isPlainNode(value)) {
    assignIds(value, subjectIri, fragmentFor(value, parentFrag, key, null));
  }
}

// One fragment per list member. The rows of a multi-valued
// property share a propertyID, and two propertyIDs can slug
// alike (`carbon_footprint`, `carbon-footprint`), so a
// fragment several members land on takes each member's
// position. A shared fragment would merge them into one RDF
// node.
function memberFragments(
  items: unknown[], parentFrag: string | undefined, key: string,
): Array<string | undefined> {
  const frags = items.map((item, index) => (isPlainNode(item)
    ? fragmentFor(item, parentFrag, key, index) : undefined));
  const counts = new Map<string, number>();
  for (const frag of frags) {
    if (frag !== undefined) counts.set(frag, (counts.get(frag) ?? 0) + 1);
  }
  return frags.map((frag, index) => (
    frag !== undefined && (counts.get(frag) ?? 0) > 1
      ? `${frag}/${index}` : frag
  ));
}

function isPlainNode(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    && !('@value' in (v as Record<string, unknown>));
}

// A block outside a list keeps its place even when it names a
// propertyID, so it never shares a fragment with a row of the
// same term.
function fragmentFor(
  node: Record<string, unknown>, parentFrag: string | undefined,
  key: string, index: number | null,
): string {
  const eid = node.elementId;
  if (typeof eid === 'string' && eid) {
    return eid.replace(/[^A-Za-z0-9._/-]/g, '-');
  }
  const pid = node.propertyID;
  if (index !== null && typeof pid === 'string' && pid) {
    return `property/${slug(pid)}`;
  }
  const seg = index === null ? key : `${key}/${index}`;
  return parentFrag ? `${parentFrag}/${seg}` : seg;
}

function slug(value: string): string {
  return value.trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// Deep-copy, rewriting every non-integer number to its
// string form so the credential canonicalizes to RDF.
function stringifyDecimals(value: unknown): unknown {
  if (typeof value === 'number') {
    return Number.isInteger(value) ? value : String(value);
  }
  if (Array.isArray(value)) return value.map(stringifyDecimals);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = stringifyDecimals(v);
    return out;
  }
  return value;
}

// ─── ecdsa-sd derived proof (all-mandatory) ─────────

const DERIVED_TAG = [0xd9, 0x5d, 0x01];

async function deriveAllMandatory(
  vc: Record<string, unknown>, issuerKey: CryptoKey, curve: SdCurve,
  verificationMethod: string, createdAt: string,
): Promise<Record<string, unknown>> {
  const { hash } = CURVES[curve];
  const contexts = { contexts: DPP_CONTEXTS };
  const options = {
    type: 'DataIntegrityProof',
    cryptosuite: 'ecdsa-sd-2023',
    created: createdAt,
    verificationMethod,
    proofPurpose: 'assertionMethod',
  };
  const proofConfig = { '@context': vc['@context'], ...options };
  const proofHash = await digest(hash, utf8(
    (await canonicalize(proofConfig, contexts)).join(''),
  ));

  const nquads = await canonicalize(vc, contexts);
  const mandatoryHash = await digest(hash, utf8(nquads.join('')));

  // A proof-scoped key still binds the base signature even
  // when nothing is selectively disclosed.
  const scoped = await subtle.generateKey(
    { name: 'ECDSA', namedCurve: curve }, true, ['sign', 'verify'],
  );
  const scopedMultikey = multikeyOf(
    new Uint8Array(await subtle.exportKey('raw', scoped.publicKey)), curve,
  );
  const baseSignature = await sign(
    issuerKey, hash, concat(proofHash, scopedMultikey, mandatoryHash),
  );
  const mandatoryIndexes = nquads.map((_, i) => i);
  const proofValue = encodeDerived(
    baseSignature, scopedMultikey, mandatoryIndexes,
  );
  return { ...options, proofValue };
}

function encodeDerived(
  baseSignature: Uint8Array, publicKey: Uint8Array, mandatoryIndexes: number[],
): string {
  // tag(0xd95d01) [ baseSignature, publicKey, [], {}, indexes ]
  const inner = cborArray([
    cborBytes(baseSignature), cborBytes(publicKey),
    cborArray([]), cborMapEmpty(), cborArray(mandatoryIndexes.map(cborUint)),
  ]);
  return 'u' + encodeBase64url(Uint8Array.from([...DERIVED_TAG, ...inner]));
}

// ─── minimal CBOR encoder ───────────────────────────

function head(major: number, len: number): number[] {
  const mt = major << 5;
  if (len < 24) return [mt | len];
  if (len < 0x100) return [mt | 24, len];
  if (len < 0x10000) return [mt | 25, len >> 8, len & 0xff];
  return [mt | 26, (len >>> 24) & 0xff, (len >> 16) & 0xff,
    (len >> 8) & 0xff, len & 0xff];
}
const cborBytes = (b: Uint8Array): number[] => [...head(2, b.length), ...b];
const cborUint = (n: number): number[] => head(0, n);
const cborArray = (items: number[][]): number[] =>
  [...head(4, items.length), ...items.flat()];
const cborMapEmpty = (): number[] => head(5, 0);

// ─── crypto helpers ─────────────────────────────────

// The curve's prefix, then the compressed point: the parity
// of Y as 0x02 or 0x03, then X.
function multikeyOf(uncompressed: Uint8Array, curve: SdCurve): Uint8Array {
  const { prefix, size } = CURVES[curve];
  const parity = (uncompressed[2 * size] & 1) === 1 ? 0x03 : 0x02;
  return Uint8Array.from([
    ...prefix, parity, ...uncompressed.subarray(1, 1 + size),
  ]);
}

async function sign(
  key: CryptoKey, hash: string, message: Uint8Array,
): Promise<Uint8Array> {
  return new Uint8Array(await subtle.sign(
    { name: 'ECDSA', hash }, key, message,
  ));
}

async function digest(hash: string, bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle.digest(hash, bytes));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
