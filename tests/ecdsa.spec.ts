/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * ECDSA verify + point-decompression coverage for
 * src/crypto/ecdsa.ts, on P-256 and P-384. The signer here
 * is WebCrypto itself: generate a key, sign, then verify
 * through the compressed and Multikey import paths. A
 * decompression bug (wrong square root or wrong parity)
 * recovers a different point, so verification would fail;
 * a passing verify is therefore evidence the point was
 * recovered exactly.
 */

import { describe, expect, it, beforeAll } from 'vitest';
import { importEcdsaPublicKey, verifyEcdsa } from '../src/crypto/ecdsa';
import {
  encodeMultibaseBase58, decodeMultibaseBase58,
} from '../src/crypto/multibase';

const MESSAGE = new TextEncoder().encode('ecdsa-sd statement');

const P256_PREFIX = [0x80, 0x24];
const P384_PREFIX = [0x81, 0x24];

interface Encoded {
  readonly uncompressed: Uint8Array;
  readonly compressed: Uint8Array;
  readonly multikey: Uint8Array;
}

interface Signer extends Encoded {
  readonly privateKey: CryptoKey;
  readonly signature: Uint8Array;
}

let uncompressed: Uint8Array;
let compressed: Uint8Array;
let multikey: Uint8Array;
let signature: Uint8Array;
let p256: Signer;
let p384: Signer;

// Derive the compressed encoding from an uncompressed
// point: parity byte (0x02 even, 0x03 odd) taken from the
// last byte of Y, then X.
function compress(point: Uint8Array): Uint8Array {
  const size = (point.length - 1) / 2;
  const out = new Uint8Array(1 + size);
  out[0] = (point[point.length - 1] & 1) === 1 ? 0x03 : 0x02;
  out.set(point.subarray(1, 1 + size), 1);
  return out;
}

function generate(namedCurve: string): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve }, true, ['sign', 'verify'],
  );
}

async function sign(
  privateKey: CryptoKey, hash: string,
): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash }, privateKey, MESSAGE),
  );
}

// The three encodings of a public key: the raw uncompressed
// point, its compressed form, and the Multikey with the
// curve's multicodec prefix.
async function encode(
  publicKey: CryptoKey, prefix: number[],
): Promise<Encoded> {
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', publicKey));
  const point = compress(raw);
  return {
    uncompressed: raw,
    compressed: point,
    multikey: Uint8Array.from([...prefix, ...point]),
  };
}

async function signer(
  namedCurve: string, hash: string, prefix: number[],
): Promise<Signer> {
  const pair = await generate(namedCurve);
  return {
    ...await encode(pair.publicKey, prefix),
    privateKey: pair.privateKey,
    signature: await sign(pair.privateKey, hash),
  };
}

beforeAll(async () => {
  p256 = await signer('P-256', 'SHA-256', P256_PREFIX);
  p384 = await signer('P-384', 'SHA-384', P384_PREFIX);
  ({ uncompressed, compressed, multikey, signature } = p256);
});

describe('importEcdsaPublicKey: accepts each key encoding', () => {
  it('verifies through the uncompressed (65-byte) form', async () => {
    const key = await importEcdsaPublicKey(uncompressed);
    expect(await verifyEcdsa(key, signature, MESSAGE)).toBe(true);
  });

  it('verifies through the compressed (33-byte) form', async () => {
    const key = await importEcdsaPublicKey(compressed);
    expect(await verifyEcdsa(key, signature, MESSAGE)).toBe(true);
  });

  it('verifies through the P-256 Multikey (35-byte, 0x8024) form', async () => {
    const key = await importEcdsaPublicKey(multikey);
    expect(await verifyEcdsa(key, signature, MESSAGE)).toBe(true);
  });
});

describe('verifyEcdsa: rejects bad inputs', () => {
  it('rejects a tampered signature', async () => {
    const key = await importEcdsaPublicKey(compressed);
    const bad = Uint8Array.from(signature);
    bad[0] ^= 0xff;
    expect(await verifyEcdsa(key, bad, MESSAGE)).toBe(false);
  });

  it('rejects a tampered message', async () => {
    const key = await importEcdsaPublicKey(compressed);
    const other = new TextEncoder().encode('ecdsa-sd statemenT');
    expect(await verifyEcdsa(key, signature, other)).toBe(false);
  });

  it('rejects a signature of the wrong length (not 64 bytes)', async () => {
    const key = await importEcdsaPublicKey(compressed);
    expect(await verifyEcdsa(key, signature.subarray(0, 63), MESSAGE))
      .toBe(false);
  });
});

describe('importEcdsaPublicKey: rejects malformed keys', () => {
  it('rejects an unknown length', async () => {
    await expect(importEcdsaPublicKey(new Uint8Array(34)))
      .rejects.toThrow(/unexpected ECDSA key length/);
  });

  it('rejects a compressed point with a bad parity prefix', async () => {
    const bad = Uint8Array.from(compressed);
    bad[0] = 0x05;
    await expect(importEcdsaPublicKey(bad))
      .rejects.toThrow(/malformed compressed P-256 point/);
  });

  it('rejects a 35-byte key without the 0x8024 Multikey prefix', async () => {
    const bad = Uint8Array.from(multikey);
    bad[1] = 0x00;
    await expect(importEcdsaPublicKey(bad))
      .rejects.toThrow(/not a P-256 Multikey/);
  });

  it('rejects an uncompressed point without the 0x04 prefix', async () => {
    const bad = Uint8Array.from(uncompressed);
    bad[0] = 0x00;
    await expect(importEcdsaPublicKey(bad))
      .rejects.toThrow(/malformed uncompressed P-256 point/);
  });

  it('rejects an X coordinate at or beyond the field prime', async () => {
    // 0x02 || 0xff*32: X = 2^256 - 1 > P, out of range.
    const bad = new Uint8Array(33);
    bad[0] = 0x02;
    bad.fill(0xff, 1);
    await expect(importEcdsaPublicKey(bad))
      .rejects.toThrow(/out of field range/);
  });
});

describe('importEcdsaPublicKey: P-384', () => {
  it('reads a z82L Multikey (0x8124 and a 49-byte point)', async () => {
    const multibase = encodeMultibaseBase58(p384.multikey);
    expect(multibase.startsWith('z82L')).toBe(true);
    expect(p384.multikey).toHaveLength(51);

    const key = await importEcdsaPublicKey(decodeMultibaseBase58(multibase));
    expect(await verifyEcdsa(key, p384.signature, MESSAGE)).toBe(true);
  });

  it('verifies through the compressed (49-byte) form', async () => {
    const key = await importEcdsaPublicKey(p384.compressed);
    expect(await verifyEcdsa(key, p384.signature, MESSAGE)).toBe(true);
  });

  it('verifies through the uncompressed (97-byte) form', async () => {
    const key = await importEcdsaPublicKey(p384.uncompressed);
    expect(await verifyEcdsa(key, p384.signature, MESSAGE)).toBe(true);
  });

  it('recovers the point for either parity', async () => {
    const seen = new Set<number>();
    for (let i = 0; i < 64 && seen.size < 2; i++) {
      const key = await signer('P-384', 'SHA-384', P384_PREFIX);
      const imported = await importEcdsaPublicKey(key.multikey);
      expect(await verifyEcdsa(imported, key.signature, MESSAGE)).toBe(true);
      seen.add(key.compressed[0]);
    }
    expect(seen).toEqual(new Set([0x02, 0x03]));
  });

  it('recovers a different point from the other parity', async () => {
    const flipped = Uint8Array.from(p384.compressed);
    flipped[0] ^= 0x01;
    const key = await importEcdsaPublicKey(flipped);
    expect(await verifyEcdsa(key, p384.signature, MESSAGE)).toBe(false);
  });

  it('rejects a 51-byte key with the P-256 prefix', async () => {
    const bad = Uint8Array.from(p384.multikey);
    bad[0] = 0x80;
    await expect(importEcdsaPublicKey(bad))
      .rejects.toThrow(/not a P-384 Multikey/);
  });

  it('rejects an X coordinate at or beyond the field prime', async () => {
    // 0x02 || 0xff*48: X = 2^384 - 1 > P, out of range.
    const bad = new Uint8Array(49);
    bad[0] = 0x02;
    bad.fill(0xff, 1);
    await expect(importEcdsaPublicKey(bad))
      .rejects.toThrow(/compressed P-384 X out of field range/);
  });
});

describe('importEcdsaPublicKey: points off the curve', () => {
  // About half of all X values have no point on the curve,
  // so among the first sixteen small ones there is one.
  it.each([
    ['P-256', 32],
    ['P-384', 48],
  ])('rejects an X with no %s point', async (curve, size) => {
    const reasons: string[] = [];
    for (let x = 1; x <= 16; x++) {
      const bad = new Uint8Array(1 + size);
      bad[0] = 0x02;
      bad[size] = x;
      reasons.push(await importEcdsaPublicKey(bad).then(
        () => '', (err: Error) => err.message,
      ));
    }
    expect(reasons).toContain(`compressed ${curve} point is not on the curve`);
  });
});

describe('importEcdsaPublicKey: other key types', () => {
  it('rejects an Ed25519 Multikey', async () => {
    const ed25519 = Uint8Array.from([0xed, 0x01, ...new Array(32).fill(7)]);
    await expect(importEcdsaPublicKey(ed25519))
      .rejects.toThrow(/unexpected ECDSA key length 34/);
  });

  it('rejects a P-521 point', async () => {
    const pair = await generate('P-521');
    const raw = new Uint8Array(
      await crypto.subtle.exportKey('raw', pair.publicKey),
    );
    await expect(importEcdsaPublicKey(raw))
      .rejects.toThrow(/unexpected ECDSA key length 133/);
  });
});

describe('verifyEcdsa: curve and hash come from the key', () => {
  it('rejects a P-384 signature over SHA-256', async () => {
    const key = await importEcdsaPublicKey(p384.multikey);
    const sha256 = await sign(p384.privateKey, 'SHA-256');
    expect(sha256).toHaveLength(96);
    expect(await verifyEcdsa(key, sha256, MESSAGE)).toBe(false);
  });

  it('rejects a P-256 signature over SHA-384', async () => {
    const key = await importEcdsaPublicKey(p256.multikey);
    const sha384 = await sign(p256.privateKey, 'SHA-384');
    expect(await verifyEcdsa(key, sha384, MESSAGE)).toBe(false);
  });

  it('rejects 64 signature bytes under a P-384 key', async () => {
    const key = await importEcdsaPublicKey(p384.multikey);
    expect(await verifyEcdsa(key, p384.signature.subarray(0, 64), MESSAGE))
      .toBe(false);
  });

  it('rejects 96 signature bytes under a P-256 key', async () => {
    const key = await importEcdsaPublicKey(p256.multikey);
    const padded = new Uint8Array(96);
    padded.set(p256.signature);
    expect(await verifyEcdsa(key, padded, MESSAGE)).toBe(false);
  });

  it('rejects a key on a curve outside the table', async () => {
    const pair = await generate('P-521');
    const sig = await sign(pair.privateKey, 'SHA-512');
    expect(await verifyEcdsa(pair.publicKey, sig, MESSAGE)).toBe(false);
  });
});
