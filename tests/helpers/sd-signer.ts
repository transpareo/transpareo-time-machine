/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Test-only ecdsa-sd-2023 issuer: the specs mint their own
 * derived proofs here with WebCrypto on P-256 or P-384 and an
 * inline CBOR encoder, then verify them through the
 * production path. Shared by the ecdsa-sd and dispatch specs
 * so the signing construction lives in one place.
 */

import { canonicalize } from '../../src/crypto/rdfc';
import { asBuffer } from '../../src/crypto/buffer';
import { encodeBase64url } from '../../src/crypto/base64url';
import { ECDSA_SD_2023 } from '../../src/crypto/ecdsa-sd';

export type Curve = 'P-256' | 'P-384';
export type Hash = 'SHA-256' | 'SHA-384';

// Each curve's multicodec prefix, coordinate size and hash,
// written out here apart from the verifier's table, so a
// wrong entry there cannot sign and verify in agreement.
const CURVES: Record<Curve, { prefix: number[]; size: number; hash: Hash }> = {
  'P-256': { prefix: [0x80, 0x24], size: 32, hash: 'SHA-256' },
  'P-384': { prefix: [0x81, 0x24], size: 48, hash: 'SHA-384' },
};

export interface Key {
  readonly priv: CryptoKey;
  readonly multikey: Uint8Array;
  readonly curve: Curve;
}

export type Corruption = 'base-sig' | 'statement-sig';

// A fresh key plus its Multikey (multicodec prefix +
// compressed point): 35 bytes on P-256, 51 on P-384.
export async function generateKey(curve: Curve = 'P-256'): Promise<Key> {
  const { prefix, size } = CURVES[curve];
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: curve }, true, ['sign', 'verify'],
  );
  const raw = new Uint8Array(
    await crypto.subtle.exportKey('raw', pair.publicKey),
  );
  const multikey = new Uint8Array(3 + size);
  multikey.set(prefix, 0);
  multikey[2] = (raw[2 * size] & 1) === 1 ? 0x03 : 0x02;
  multikey.set(raw.subarray(1, 1 + size), 3);
  return { priv: pair.privateKey, multikey, curve };
}

// ES256 on P-256, ES384 on P-384: raw r || s.
async function sign(key: Key, message: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign(
    { name: 'ECDSA', hash: CURVES[key.curve].hash }, key.priv,
    asBuffer(message),
  ));
}

async function digest(hash: Hash, bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest(hash, asBuffer(bytes)));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const joinBytes = (lines: string[]): Uint8Array => utf8(lines.join(''));

// --- inline CBOR encoder (test-only) ------------------

function head(major: number, len: number): number[] {
  const mt = major << 5;
  if (len < 24) return [mt | len];
  if (len < 0x100) return [mt | 24, len];
  if (len < 0x10000) return [mt | 25, len >> 8, len & 0xff];
  throw new Error('length too large for the test CBOR encoder');
}
const cborBytes = (b: Uint8Array): number[] => [...head(2, b.length), ...b];
const cborUint = (n: number): number[] => head(0, n);
const cborArr = (items: number[][]): number[] =>
  [...head(4, items.length), ...items.flat()];
const cborMap = (entries: Array<[number, Uint8Array]>): number[] =>
  [...head(5, entries.length),
    ...entries.flatMap(([k, v]) => [...cborUint(k), ...cborBytes(v)])];
const cborTag2 = (tag: number, inner: number[]): number[] =>
  [0xd9, (tag >> 8) & 0xff, tag & 0xff, ...inner];

export interface DerivedComponents {
  readonly baseSignature: Uint8Array;
  readonly publicKey: Uint8Array;
  readonly signatures: readonly Uint8Array[];
  readonly labelMap: ReadonlyArray<[number, Uint8Array]>;
  readonly mandatoryIndexes: readonly number[];
}

export function encodeDerivedProofValue(c: DerivedComponents): string {
  const inner = cborArr([
    cborBytes(c.baseSignature),
    cborBytes(c.publicKey),
    cborArr(c.signatures.map(cborBytes)),
    cborMap([...c.labelMap]),
    cborArr(c.mandatoryIndexes.map(cborUint)),
  ]);
  return 'u' + encodeBase64url(Uint8Array.from(cborTag2(0x5d01, inner)));
}

// The issuer's blank-node labels, as the base proof makes
// them: each canonical label HMAC'd under the issuer's
// hash, keyed by its number in the compressed form.
async function hmacLabels(
  nquads: string[], hmacKey: CryptoKey,
): Promise<Array<[number, Uint8Array]>> {
  const ids = new Set(
    [...nquads.join('').matchAll(/_:c14n(\d+)/g)].map((m) => Number(m[1])),
  );
  return Promise.all([...ids].map(async (k): Promise<[number, Uint8Array]> =>
    [k, new Uint8Array(
      await crypto.subtle.sign('HMAC', hmacKey, asBuffer(utf8(`c14n${k}`))),
    )]));
}

const restated = (labels: ReadonlyArray<[number, Uint8Array]>) =>
  new Map(labels.map(([k, v]) => [`c14n${k}`, 'u' + encodeBase64url(v)]));

export interface BuildDerivedArgs {
  readonly doc: Record<string, unknown>;
  readonly mandatoryNQuads: ReadonlySet<string>;
  readonly issuer: Key;
  readonly proofScoped: Key;
  readonly hash: Hash;
  readonly hmacKey: CryptoKey;
  readonly proofBlock: Record<string, unknown>;
  readonly corrupt?: Corruption;
}

// Assemble a signed derived-proof document from a revealed
// document. The proof hash and the mandatory hash take the
// given hash; the base signature is the issuer's, each
// non-mandatory statement the proof-scoped key's.
export async function buildDerivedDoc(
  args: BuildDerivedArgs,
): Promise<Record<string, unknown>> {
  const labelMap = await hmacLabels(await canonicalize(args.doc), args.hmacKey);
  const nquads = await canonicalize(args.doc, { labelMap: restated(labelMap) });
  const mandatoryIndexes: number[] = [];
  const mandatory: string[] = [];
  const nonMandatory: string[] = [];
  nquads.forEach((nq, i) => {
    if (args.mandatoryNQuads.has(nq)) {
      mandatoryIndexes.push(i);
      mandatory.push(nq);
    } else nonMandatory.push(nq);
  });

  const options = { '@context': args.doc['@context'], ...args.proofBlock };
  const config = await canonicalize(options);
  const proofHash = await digest(args.hash, joinBytes(config));
  const mandatoryHash = await digest(args.hash, joinBytes(mandatory));
  const baseData = concat(proofHash, args.proofScoped.multikey, mandatoryHash);
  const baseSignature = await sign(args.issuer, baseData);
  if (args.corrupt === 'base-sig') baseSignature[0] ^= 0xff;

  const signatures: Uint8Array[] = [];
  for (const nq of nonMandatory) {
    signatures.push(await sign(args.proofScoped, utf8(nq)));
  }
  if (args.corrupt === 'statement-sig' && signatures.length > 0) {
    signatures[0][0] ^= 0xff;
  }

  const proofValue = encodeDerivedProofValue({
    baseSignature,
    publicKey: args.proofScoped.multikey,
    signatures,
    labelMap,
    mandatoryIndexes,
  });
  return { ...args.doc, proof: { ...args.proofBlock, proofValue } };
}

// One credential carrying the proof of every view, all
// derived from one document: an issuer's and a platform's,
// as a published credential carries them.
export function credentialOf(
  ...views: Record<string, unknown>[]
): Record<string, unknown> {
  return { ...views[0], proof: views.map((v) => v.proof) };
}

// --- a ready-made sample issuer + vocabulary -----------

// A small battery-DPP vocabulary with explicit @ids and the
// Data Integrity proof terms the proof-options
// canonicalization needs. One disclosable field holds a node
// without an @id, the one blank node a view can carry.
export const SAMPLE_CONTEXT = {
  xsd: 'http://www.w3.org/2001/XMLSchema#',
  sec: 'https://w3id.org/security#',
  ex: 'https://ex.dpp/vocab#',
  DigitalProductPassport: 'ex:DigitalProductPassport',
  DataIntegrityProof: 'sec:DataIntegrityProof',
  name: 'ex:name',
  capacity: 'ex:capacity',
  recycled: 'ex:recycled',
  hazard: 'ex:hazard',
  component: 'ex:component',
  type: '@type',
  cryptosuite: 'sec:cryptosuite',
  created: {
    '@id': 'http://purl.org/dc/terms/created', '@type': 'xsd:dateTime',
  },
  verificationMethod: { '@id': 'sec:verificationMethod', '@type': '@id' },
  proofPurpose: { '@id': 'sec:proofPurpose', '@type': '@vocab' },
  proofValue: 'sec:proofValue',
  assertionMethod: 'sec:assertionMethod',
};

export const SAMPLE_PASSPORT_ID = 'https://ex.dpp/passport/1';
export const SAMPLE_ISSUER_METHOD = 'https://ex.dpp/issuer#key-1';
export const SAMPLE_MANDATORY: Record<string, string> = {
  name: 'Pulse 2000', capacity: '2.0 kWh',
};
export const SAMPLE_DISCLOSABLE: Record<string, unknown> = {
  recycled: '78%', hazard: '2 entries', component: { name: 'cell' },
};
export const SAMPLE_PROOF_BLOCK: Record<string, unknown> = {
  type: 'DataIntegrityProof',
  cryptosuite: ECDSA_SD_2023,
  created: '2026-07-18T00:00:00Z',
  verificationMethod: SAMPLE_ISSUER_METHOD,
  proofPurpose: 'assertionMethod',
};

export interface SignerOptions {
  // The issuer key's curve; P-256 unless set.
  readonly curve?: Curve;

  // The proof-scoped key's curve; the issuer's unless set.
  readonly scopedCurve?: Curve;

  // The proof and mandatory hash; the issuer curve's unless
  // set.
  readonly hash?: Hash;

  // The verificationMethod the proof names.
  readonly method?: string;
}

export interface SampleSigner {
  readonly issuer: Key;
  makeDerived(
    reveal: string[], corrupt?: Corruption,
  ): Promise<Record<string, unknown>>;
}

// One call sets up an issuer over the sample vocabulary and
// returns a maker: pass the disclosable fields to reveal
// (mandatory ones are always present) and an optional
// corruption to exercise the failure paths.
export async function createSampleSigner(
  options: SignerOptions = {},
): Promise<SampleSigner> {
  const curve = options.curve ?? 'P-256';
  const hash = options.hash ?? CURVES[curve].hash;
  const issuer = await generateKey(curve);
  const proofScoped = await generateKey(options.scopedCurve ?? curve);

  // The HMAC key is as long as its hash's digest: 32 bytes
  // under SHA-256, 48 under SHA-384.
  const hmacKey = await crypto.subtle.importKey(
    'raw', crypto.getRandomValues(new Uint8Array(CURVES[curve].size)),
    { name: 'HMAC', hash }, false, ['sign'],
  );
  const proofBlock = {
    ...SAMPLE_PROOF_BLOCK,
    verificationMethod: options.method ?? SAMPLE_ISSUER_METHOD,
  };
  const mandatoryNQuads = new Set(await canonicalize({
    '@context': SAMPLE_CONTEXT, '@id': SAMPLE_PASSPORT_ID,
    type: 'DigitalProductPassport', ...SAMPLE_MANDATORY,
  }));

  function makeDerived(
    reveal: string[], corrupt?: Corruption,
  ): Promise<Record<string, unknown>> {
    const doc: Record<string, unknown> = {
      '@context': SAMPLE_CONTEXT, '@id': SAMPLE_PASSPORT_ID,
      type: 'DigitalProductPassport', ...SAMPLE_MANDATORY,
    };
    for (const field of reveal) doc[field] = SAMPLE_DISCLOSABLE[field];
    return buildDerivedDoc({
      doc, mandatoryNQuads, issuer, proofScoped, hash, hmacKey, proofBlock,
      corrupt,
    });
  }

  return { issuer, makeDerived };
}
