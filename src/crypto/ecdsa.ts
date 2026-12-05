/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * ECDSA verification on P-256 (secp256r1) and P-384
 * (secp384r1) for the ecdsa-sd-2023 cryptosuite, over the
 * platform WebCrypto.
 *
 * Two shapes of key arrive in an ecdsa-sd proof, both as
 * compressed points:
 *   - the issuer key, resolved from the verificationMethod
 *     as a Multikey (multicodec prefix || compressed point);
 *   - the proof-scoped ephemeral key, carried in the
 *     proofValue as the same Multikey bytes.
 * WebCrypto's importKey('raw', ...) is only sure to accept
 * the uncompressed encoding, so we decompress the point
 * ourselves (both field primes are 3 mod 4, so the square
 * root is a single modular exponentiation). Unlike Ed25519,
 * ECDSA on both curves is universally available in
 * crypto.subtle, so there is no vendored curve fallback.
 *
 * Signatures are the raw r || s form (64 bytes on P-256,
 * 96 on P-384), with no DER wrapping. The key's curve
 * picks the hash and the signature length.
 */

import { asBuffer } from './buffer'
import { MULTIKEY_TYPES, isCurveMultikey, type KeyCurve } from './did-web'

type EcdsaCurve = Exclude<KeyCurve, 'Ed25519'>

// A big-endian hex constant, written in parts that fit a
// line.
const hex = (...parts: string[]): bigint => BigInt(`0x${parts.join('')}`)

// Field prime p, coefficient b and coordinate size in
// bytes, from SEC 2; the coefficient a is p - 3 on both.
const CURVES: Readonly<Record<EcdsaCurve, {
  readonly p: bigint
  readonly b: bigint
  readonly size: number
}>> = {
  'P-256': {
    p: 2n ** 256n - 2n ** 224n + 2n ** 192n + 2n ** 96n - 1n,
    b: hex('5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b'),
    size: 32
  },
  'P-384': {
    p: 2n ** 384n - 2n ** 128n - 2n ** 96n + 2n ** 32n - 1n,
    b: hex(
      'b3312fa7e23ee7e4988e056be3f82d19181d9c6efe814112',
      '0314088f5013875ac656398d8a2ed19d2a85c8edd3ec2aef'
    ),
    size: 48
  }
}

// Import an ECDSA public key for verification. The length
// names the curve and the encoding: the uncompressed point
// (65 or 97 bytes), the compressed point (33 or 49) or the
// Multikey (35 or 51), whose prefix must name the same
// curve. The compressed forms are decompressed first.
export async function importEcdsaPublicKey(
  key: Uint8Array
): Promise<CryptoKey> {
  // Decoding rejects malformed keys synchronously; inside
  // an async function those throws become a rejected
  // promise, so every failure path is a rejection the
  // caller handles uniformly.
  const curve = curveOf(key)
  const point = toUncompressed(key, curve)
  return crypto.subtle.importKey(
    'raw', asBuffer(point), { name: 'ECDSA', namedCurve: curve }, false,
    ['verify']
  )
}

// Verify a raw r || s signature under the hash and the
// signature length of the key's own curve.
export function verifyEcdsa(
  key: CryptoKey, signature: Uint8Array, message: Uint8Array
): Promise<boolean> {
  const curve = (key.algorithm as Partial<EcKeyAlgorithm>).namedCurve
  if (!isEcdsaCurve(curve)) return Promise.resolve(false)

  const { hash, signatureLength } = MULTIKEY_TYPES[curve]
  if (signature.length !== signatureLength) return Promise.resolve(false)
  return crypto.subtle.verify(
    { name: 'ECDSA', hash }, key, asBuffer(signature), asBuffer(message)
  )
}

function isEcdsaCurve(name: unknown): name is EcdsaCurve {
  return typeof name === 'string' && Object.hasOwn(CURVES, name)
}

// The curve one of whose three encodings has the key's
// length.
function curveOf(key: Uint8Array): EcdsaCurve {
  for (const curve of Object.keys(CURVES) as EcdsaCurve[]) {
    const { size } = CURVES[curve]
    const lengths = [1 + size, 1 + 2 * size, MULTIKEY_TYPES[curve].length]
    if (lengths.includes(key.length)) return curve
  }
  throw new Error(`unexpected ECDSA key length ${key.length}`)
}

function toUncompressed(key: Uint8Array, curve: EcdsaCurve): Uint8Array {
  const { size } = CURVES[curve]
  if (key.length === 1 + size) return decompressPoint(key, curve)
  if (key.length === 1 + 2 * size) {
    if (key[0] === 0x04) return key
    throw new Error(`malformed uncompressed ${curve} point`)
  }
  if (!isCurveMultikey(key, curve)) {
    throw new Error(`not a ${curve} Multikey`)
  }
  return decompressPoint(key.subarray(2), curve)
}

// Recover the full point from a compressed encoding
// (0x02/0x03 parity byte || X). Rejects a byte that is not
// a valid parity prefix, an X outside the field, and an X
// for which no square root exists (the point is not on the
// curve).
function decompressPoint(
  compressed: Uint8Array, curve: EcdsaCurve
): Uint8Array {
  const { p, b, size } = CURVES[curve]
  const prefix = compressed[0]
  if (prefix !== 0x02 && prefix !== 0x03) {
    throw new Error(`malformed compressed ${curve} point`)
  }
  const x = bytesToBigInt(compressed.subarray(1))
  if (x >= p) throw new Error(`compressed ${curve} X out of field range`)

  // y^2 = x^3 + ax + b, and with p = 3 mod 4 a root is
  // rhs^((p + 1) / 4).
  const rhs = (x * x * x + (p - 3n) * x + b) % p
  let y = modPow(rhs, (p + 1n) / 4n, p)
  if ((y * y) % p !== rhs) {
    throw new Error(`compressed ${curve} point is not on the curve`)
  }

  // Pick the root whose parity matches the prefix (0x03 is
  // odd), flipping to p - y when it does not.
  const wantOdd = prefix === 0x03
  if ((y & 1n) === 1n !== wantOdd) y = p - y

  const out = new Uint8Array(1 + 2 * size)
  out[0] = 0x04
  out.set(bigIntToBytes(x, size), 1)
  out.set(bigIntToBytes(y, size), 1 + size)
  return out
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n
  let b = base % mod
  let e = exp
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod
    b = (b * b) % mod
    e >>= 1n
  }
  return result
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let v = 0n
  for (const byte of bytes) v = (v << 8n) | BigInt(byte)
  return v
}

function bigIntToBytes(value: bigint, length: number): Uint8Array {
  const out = new Uint8Array(length)
  let v = value
  for (let i = length - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn)
    v >>= 8n
  }
  return out
}
