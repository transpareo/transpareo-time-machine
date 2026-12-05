/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Adversarial coverage for src/crypto/ecdsa-sd.ts: take a
 * valid derived proof and tamper one component of the
 * decoded proofValue at a time, re-encode, and require the
 * verifier to reject. These target the security-critical
 * invariants the happy-path tests do not exercise:
 *   - the proof-scoped public key is bound into the base
 *     signature, so swapping it cannot go unnoticed;
 *   - mandatoryIndexes are range- and duplicate-checked;
 *   - the signature count must match the disclosed
 *     non-mandatory statements;
 *   - each key's curve comes from its own prefix, the pair
 *     of curves must be one the suite allows, and every
 *     signature and label has its curve's length.
 */

import { describe, expect, it, beforeAll } from 'vitest';
import { verifyDerivedProof, parseDerivedProofValue } from '../src/crypto/ecdsa-sd';
import {
  createSampleSigner, encodeDerivedProofValue, type SampleSigner,
} from './helpers/sd-signer';

let signer: SampleSigner;

beforeAll(async () => {
  signer = await createSampleSigner();
});

interface Components {
  baseSignature: Uint8Array;
  publicKey: Uint8Array;
  signatures: Uint8Array[];
  labelMap: Array<[number, Uint8Array]>;
  mandatoryIndexes: number[];
}

// Decode a document's proofValue into mutable components,
// let the caller tamper them, then re-encode and reattach.
function tamper(
  doc: Record<string, unknown>, mutate: (c: Components) => void,
): Record<string, unknown> {
  const proof = doc.proof as Record<string, unknown>;
  const parsed = parseDerivedProofValue(proof.proofValue as string);
  const components: Components = {
    baseSignature: Uint8Array.from(parsed.baseSignature),
    publicKey: Uint8Array.from(parsed.publicKey),
    signatures: parsed.signatures.map((s) => Uint8Array.from(s)),
    labelMap: [...parsed.labelMap.entries()]
      .map(([k, v]) => [k, Uint8Array.from(v)] as [number, Uint8Array]),
    mandatoryIndexes: [...parsed.mandatoryIndexes],
  };
  mutate(components);
  return {
    ...doc,
    proof: { ...proof, proofValue: encodeDerivedProofValue(components) },
  };
}

describe('verifyDerivedProof: proof-scoped key binding', () => {
  it('rejects a swapped proof-scoped public key', async () => {
    // The proof-scoped key is part of the base signature's
    // signed data, so altering it must break the base
    // signature against the issuer key.
    const doc = await signer.makeDerived(['recycled']);
    const tampered = tamper(doc, (c) => { c.publicKey[2] ^= 0xff; });
    const result = await verifyDerivedProof(tampered, signer.issuer.multikey);
    expect(result.verified).toBe(false);
    expect(result.reason).toMatch(/base signature/);
  });
});

describe('verifyDerivedProof: mandatoryIndexes validation', () => {
  it('rejects an out-of-range mandatory index', async () => {
    const doc = await signer.makeDerived(['recycled']);
    const tampered = tamper(doc, (c) => { c.mandatoryIndexes = [999]; });
    const result = await verifyDerivedProof(tampered, signer.issuer.multikey);
    expect(result.verified).toBe(false);
    expect(result.reason).toMatch(/out of range/);
  });

  it('rejects a duplicate mandatory index', async () => {
    const doc = await signer.makeDerived(['recycled']);
    const tampered = tamper(doc, (c) => { c.mandatoryIndexes = [0, 0]; });
    const result = await verifyDerivedProof(tampered, signer.issuer.multikey);
    expect(result.verified).toBe(false);
    expect(result.reason).toMatch(/duplicate mandatory index/);
  });
});

describe('verifyDerivedProof: signature-count validation', () => {
  it('rejects a dropped per-statement signature', async () => {
    const doc = await signer.makeDerived(['recycled']);
    const tampered = tamper(doc, (c) => { c.signatures.pop(); });
    const result = await verifyDerivedProof(tampered, signer.issuer.multikey);
    expect(result.verified).toBe(false);
    expect(result.reason).toMatch(/does not match/);
  });

  it('rejects an extra per-statement signature', async () => {
    const doc = await signer.makeDerived(['recycled']);
    const tampered = tamper(doc, (c) => {
      c.signatures.push(new Uint8Array(64));
    });
    const result = await verifyDerivedProof(tampered, signer.issuer.multikey);
    expect(result.verified).toBe(false);
    expect(result.reason).toMatch(/does not match/);
  });
});

// Each key's own prefix names its curve. The proof-scoped key
// is on the issuer's curve or on P-256, the curve the W3C
// Recommendation fixes for it, so a final text in either
// direction verifies; a P-384 one under a P-256 issuer is
// refused even when no statement is signed under it.
describe('verifyDerivedProof: issuer and proof-scoped curves', () => {
  it.each([
    ['P-256', 'P-256'], ['P-384', 'P-384'], ['P-384', 'P-256'],
  ] as const)('accepts a %s issuer with a %s proof-scoped key',
    async (curve, scopedCurve) => {
      const sd = await createSampleSigner({ curve, scopedCurve });
      for (const reveal of [['recycled'], []]) {
        const doc = await sd.makeDerived(reveal);
        const result = await verifyDerivedProof(doc, sd.issuer.multikey);
        expect(result.reason ?? '').toBe('');
        expect(result.verified).toBe(true);
      }
    });

  it.each([[['recycled']], [[]]])(
    'refuses a P-384 proof-scoped key under a P-256 issuer, revealing %j',
    async (reveal) => {
      const sd = await createSampleSigner({
        curve: 'P-256', scopedCurve: 'P-384',
      });
      const doc = await sd.makeDerived(reveal);
      const result = await verifyDerivedProof(doc, sd.issuer.multikey);
      expect(result.verified).toBe(false);
      expect(result.reason).toMatch(/P-384 proof-scoped key under a P-256/);
    });

  it('refuses a proof-scoped key that is no ECDSA Multikey', async () => {
    const doc = await signer.makeDerived(['recycled']);
    const ed25519 = Uint8Array.from([0xed, 0x01, ...new Uint8Array(32)]);
    const tampered = tamper(doc, (c) => { c.publicKey = ed25519; });
    const result = await verifyDerivedProof(tampered, signer.issuer.multikey);
    expect(result.verified).toBe(false);
    expect(result.reason).toMatch(/proof-scoped key is not a P-256 or P-384/);
  });

  it('refuses an issuer key that is no Multikey', async () => {
    // The bare compressed point: the right key, without the
    // prefix that names its curve.
    const doc = await signer.makeDerived(['recycled']);
    const point = signer.issuer.multikey.subarray(2);
    const result = await verifyDerivedProof(doc, point);
    expect(result.verified).toBe(false);
    expect(result.reason).toMatch(/issuer key is not a P-256 or P-384/);
  });
});

// A signature as long as the other curve signs, or a label
// as long as the other hash digests, never verifies.
describe('verifyDerivedProof: lengths follow the curve', () => {
  let p384: SampleSigner;

  beforeAll(async () => {
    p384 = await createSampleSigner({ curve: 'P-384' });
  });

  const grown = (bytes: Uint8Array, by: number): Uint8Array =>
    Uint8Array.from([...bytes, ...new Uint8Array(by)]);

  it('refuses a 64-byte base signature under a P-384 key', async () => {
    const doc = await p384.makeDerived(['recycled']);
    const tampered = tamper(doc, (c) => {
      c.baseSignature = c.baseSignature.slice(0, 64);
    });
    const result = await verifyDerivedProof(tampered, p384.issuer.multikey);
    expect(result.verified).toBe(false);
    expect(result.reason).toMatch(/base signature/);
  });

  it('refuses a 96-byte base signature under a P-256 key', async () => {
    const doc = await signer.makeDerived(['recycled']);
    const tampered = tamper(doc, (c) => {
      c.baseSignature = grown(c.baseSignature, 32);
    });
    const result = await verifyDerivedProof(tampered, signer.issuer.multikey);
    expect(result.verified).toBe(false);
    expect(result.reason).toMatch(/base signature/);
  });

  it('refuses a 64-byte statement signature under P-384', async () => {
    const doc = await p384.makeDerived(['recycled']);
    const tampered = tamper(doc, (c) => {
      c.signatures[0] = c.signatures[0].slice(0, 64);
    });
    const result = await verifyDerivedProof(tampered, p384.issuer.multikey);
    expect(result.verified).toBe(false);
    expect(result.reason).toMatch(/statement 0 does not verify/);
  });

  it('refuses a 96-byte statement signature under P-256', async () => {
    const doc = await signer.makeDerived(['recycled']);
    const tampered = tamper(doc, (c) => {
      c.signatures[0] = grown(c.signatures[0], 32);
    });
    const result = await verifyDerivedProof(tampered, signer.issuer.multikey);
    expect(result.verified).toBe(false);
    expect(result.reason).toMatch(/statement 0 does not verify/);
  });

  it('refuses 32-byte labels under a P-384 issuer', async () => {
    const doc = await p384.makeDerived(['component']);
    const tampered = tamper(doc, (c) => {
      c.labelMap = c.labelMap.map(([k, v]) => [k, v.slice(0, 32)]);
    });
    const result = await verifyDerivedProof(tampered, p384.issuer.multikey);
    expect(result.verified).toBe(false);
    expect(result.reason).toMatch(/labels must be 48 bytes/);
  });

  it('refuses 48-byte labels under a P-256 issuer', async () => {
    const doc = await signer.makeDerived(['component']);
    const tampered = tamper(doc, (c) => {
      c.labelMap = c.labelMap.map(([k, v]) => [k, grown(v, 16)]);
    });
    const result = await verifyDerivedProof(tampered, signer.issuer.multikey);
    expect(result.verified).toBe(false);
    expect(result.reason).toMatch(/labels must be 32 bytes/);
  });
});
