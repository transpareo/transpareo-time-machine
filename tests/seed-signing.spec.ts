/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The demo authority keys are derived from a fixed seed, not
 * generated randomly, so the seed output is byte-identical
 * across builds. If that regresses, a redeploy rotates the
 * keys while clients still hold cached snapshots, and every
 * signature fails verification (the chain, internally
 * consistent, stays green) until the cache expires.
 *
 * These tests pin the guarantee: two independent signer runs
 * produce identical keys and signatures, and the renderer's
 * own verifier accepts a freshly signed snapshot as authentic
 * under both derived authorities. On P-384 the keys are
 * derived the same way; ECDSA draws a random nonce, so there
 * the signatures differ per run and still verify.
 */

import {
  describe, it, expect, afterEach, afterAll, beforeEach,
} from 'vitest';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildSnapshotSigner, type DocumentCurve,
} from '../scripts/seed/signing.ts';
import {
  verifySnapshot, verifyManifestSignature,
} from '../src/crypto/verify';
import { verifySnapshotAnySuite } from '../src/crypto/dispatch';
import { decodeMultibaseBase58 } from '../src/crypto/multibase';
import { forgetKeyDocuments } from '../src/crypto/did-web';

const HANDLE = 'acme';
const CODE = 'demo-1';
const CREATED = '2026-01-02T03:04:05.000Z';

const SNAPSHOT = {
  '@context': ['https://www.w3.org/ns/credentials/v2'],
  code: CODE,
  number: 1,
  name: 'Demo product',
};

const dirs: string[] = [];

async function freshSigner(curve?: DocumentCurve) {
  const dir = await mkdtemp(join(tmpdir(), 'tm-seed-'));
  dirs.push(dir);
  const signer = await buildSnapshotSigner(dir, HANDLE, CODE, CREATED, curve);
  return { dir, signer };
}

// Serve the signer's key docs the way the verifier fetches
// a verificationMethod URL (fragment stripped).
function serveKeys(dir: string): void {
  globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
    const rel = String(input).split('#')[0].replace(/^\//, '');
    const body = await readFile(join(dir, rel), 'utf8');
    return new Response(body, {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }) as typeof globalThis.fetch;
}

function keyDoc(dir: string, file: string): Promise<string> {
  return readFile(join(dir, HANDLE, 'dpp', CODE, 'keys', file), 'utf8');
}

function manifest() {
  return {
    '@context': ['https://www.w3.org/ns/credentials/v2'],
    code: CODE,
    currentVersion: 1,
    versions: [{ number: 1, url: `/${HANDLE}/dpp/${CODE}/v/1.json` }],
  };
}

afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe('buildSnapshotSigner determinism', () => {
  it('derives identical keys across independent runs', async () => {
    const a = await freshSigner();
    const b = await freshSigner();
    expect(await keyDoc(a.dir, 'platform.json'))
      .toBe(await keyDoc(b.dir, 'platform.json'));
    expect(await keyDoc(a.dir, 'issuer.json'))
      .toBe(await keyDoc(b.dir, 'issuer.json'));
  });

  it('produces identical signatures across independent runs', async () => {
    const a = await freshSigner();
    const b = await freshSigner();
    expect(a.signer.signSnapshot({ ...SNAPSHOT }))
      .toEqual(b.signer.signSnapshot({ ...SNAPSHOT }));
    expect(a.signer.signManifest(manifest()))
      .toEqual(b.signer.signManifest(manifest()));
  });
});

describe('buildSnapshotSigner output verifies in the renderer', () => {
  let realFetch: typeof globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  it('verifies as authentic under two distinct authorities', async () => {
    const { dir, signer } = await freshSigner();
    const proof = signer.signSnapshot({ ...SNAPSHOT });

    // The verifier resolves each `verificationMethod` URL by
    // fetch; serve the signer's written key docs from the
    // signer's own output dir (fragment stripped).
    realFetch = globalThis.fetch;
    serveKeys(dir);

    const result = await verifySnapshot({ ...SNAPSHOT, proof });
    expect(result.verdict).toBe('authentic');
    expect(result.verifiedEntryCount).toBe(5);
    // Three issuer aliases + two platform aliases resolve to
    // exactly two distinct keys; the 2-of-2 verdict needs both.
    expect(result.verifiedAuthorityCount).toBe(2);
  });
});

describe('buildSnapshotSigner on P-384', () => {
  let realFetch: typeof globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  // The key documents sit at the URLs the Ed25519 run
  // served, and the verifier keeps one read per URL.
  beforeEach(() => { forgetKeyDocuments(); });

  async function platformKey(dir: string): Promise<string> {
    const doc = JSON.parse(await keyDoc(dir, 'platform.json'));
    return doc.publicKeyMultibase as string;
  }

  it('derives identical P-384 keys across independent runs', async () => {
    const a = await freshSigner('P-384');
    const b = await freshSigner('P-384');
    expect(await keyDoc(a.dir, 'issuer.json'))
      .toBe(await keyDoc(b.dir, 'issuer.json'));
    expect(await platformKey(a.dir)).toBe(await platformKey(b.dir));
    expect(await platformKey(a.dir)).toMatch(/^z82L/);
  });

  it('signs a whole document in ecdsa-jcs-2019', async () => {
    const { dir, signer } = await freshSigner('P-384');
    const proof = signer.signManifest(manifest());
    const pins = [await platformKey(dir)];

    const entry = await verifyManifestSignature(
      { ...manifest(), signature: proof }, pins,
    );

    expect(proof.cryptosuite).toBe('ecdsa-jcs-2019');
    expect(decodeMultibaseBase58(proof.proofValue)).toHaveLength(96);
    expect(entry).toMatchObject({ status: 'verified', pinned: true });
  });

  it('signs a snapshot proof set the dispatch verifies', async () => {
    const { dir, signer } = await freshSigner('P-384');
    const proof = signer.signSnapshot({ ...SNAPSHOT });
    realFetch = globalThis.fetch;
    serveKeys(dir);

    const result = await verifySnapshotAnySuite({ ...SNAPSHOT, proof });

    expect(result.verdict).toBe('authentic');
    expect(result.verifiedEntryCount).toBe(5);
    expect(new Set(result.entries.map((e) => e.cryptosuite)))
      .toEqual(new Set(['ecdsa-jcs-2019']));
  });
});
