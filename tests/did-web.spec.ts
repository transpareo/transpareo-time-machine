/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Coverage for src/crypto/did-web.ts: the verificationMethod
 * splitter's fail-closed scheme rules, and resolveMultikey's
 * fetch behaviour (a timeout signal is attached; aborting it
 * rejects rather than hanging forever), and the cache bypass
 * a failed proof re-resolves with, which has to reach the
 * origin past a CDN rather than only past the browser. And
 * pinnedMultikeys, which turns a page's pins into the keys
 * both suites try before any document is read, and the
 * Multikey table that tells a key's curve from its prefix.
 */

import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  splitVerificationMethod, resolveMultikey, forgetKeyDocuments,
  pinnedMultikeys, isKeyRefusedError, isCurveMultikey, multikeyType,
} from '../src/crypto/did-web';
import {
  encodeMultibaseBase58, decodeMultibaseBase58,
} from '../src/crypto/multibase';

afterEach(() => {
  vi.unstubAllGlobals();
  forgetKeyDocuments();
});

// Any well-formed Ed25519 Multikey; these cases read the
// fetch, not the key.
const KEY = 'z6MkkXFYBvMjeXkh4xBubXGz3n8ByWLZmVu9me6zXqZJSZF4';

// A P-384 Multikey: multicodec 0x1201 as the varint 0x81
// 0x24, then a 49-byte compressed point.
const P384 = encodeMultibaseBase58(
  Uint8Array.from([0x81, 0x24, 0x03, ...new Array(48).fill(6)]),
);

// A Multikey-shaped byte string: the prefix, then `size`
// filler bytes in place of the key.
function bytes(prefix: number[], size: number): Uint8Array {
  return Uint8Array.from([...prefix, ...new Array(size).fill(2)]);
}

describe('multikeyType', () => {
  it.each([
    ['Ed25519', [0xed, 0x01], 32, 'SHA-256', 64],
    ['P-256', [0x80, 0x24], 33, 'SHA-256', 64],
    ['P-384', [0x81, 0x24], 49, 'SHA-384', 96],
  ])('reads %s from its prefix', (curve, prefix, size, hash, sigLength) => {
    expect(multikeyType(bytes(prefix, size))).toEqual({
      curve, prefix, length: prefix.length + size, hash,
      signatureLength: sigLength,
    });
  });

  it('writes a P-384 Multikey as z82L', () => {
    expect(P384.startsWith('z82L')).toBe(true);
    expect(multikeyType(decodeMultibaseBase58(P384))?.curve).toBe('P-384');
  });

  it('refuses an unknown prefix', () => {
    // p521-pub (0x1202) and secp256k1-pub (0xe7): no suite
    // here signs with either.
    expect(multikeyType(bytes([0x82, 0x24], 67))).toBeUndefined();
    expect(multikeyType(bytes([0xe7, 0x01], 33))).toBeUndefined();
  });

  it('refuses a known prefix at another length', () => {
    expect(multikeyType(bytes([0x81, 0x24], 33))).toBeUndefined();
    expect(multikeyType(bytes([0x80, 0x24], 49))).toBeUndefined();
  });

  it('backs isCurveMultikey, which tells P-384 from P-256', () => {
    const p384 = decodeMultibaseBase58(P384);
    expect(isCurveMultikey(p384, 'P-384')).toBe(true);
    expect(isCurveMultikey(p384, 'P-256')).toBe(false);
  });
});

describe('pinnedMultikeys', () => {
  const P256 = encodeMultibaseBase58(
    Uint8Array.from([0x80, 0x24, 0x02, ...new Array(32).fill(5)]),
  );

  it('keeps the pins of the asked curve, in order', () => {
    expect(pinnedMultikeys([P256, KEY], 'Ed25519').map((k) => k.multibase))
      .toEqual([KEY]);
    expect(pinnedMultikeys([KEY, P256], 'P-256').map((k) => k.multibase))
      .toEqual([P256]);
  });

  it('keeps the pins of every asked curve, in order', () => {
    const pins = [P384, KEY, P256];
    expect(pinnedMultikeys(pins, 'P-256', 'P-384').map((k) => k.multibase))
      .toEqual([P384, P256]);
    expect(pinnedMultikeys(pins, 'P-384').map((k) => k.multibase))
      .toEqual([P384]);
  });

  it('keeps no pin when no curve is asked for', () => {
    expect(pinnedMultikeys([P384, KEY, P256])).toEqual([]);
  });

  it('decodes each pin once, however often it is listed', () => {
    expect(pinnedMultikeys([KEY, KEY], 'Ed25519')).toHaveLength(1);
  });

  it('skips a pin that does not decode', () => {
    expect(pinnedMultikeys(['z0OIl', KEY], 'Ed25519')).toHaveLength(1);
  });
});

describe('splitVerificationMethod', () => {
  it('maps a did:web method to its well-known did.json', () => {
    const { url, fragment } = splitVerificationMethod('did:web:example.com#key-1');
    expect(url).toBe('https://example.com/.well-known/did.json');
    expect(fragment).toBe('key-1');
  });

  it('passes an absolute https URL through unchanged', () => {
    const { url } = splitVerificationMethod('https://example.com/keys/v1.pub#key-1');
    expect(url).toBe('https://example.com/keys/v1.pub#key-1');
  });

  it('passes a schemeless relative path through unchanged (the demo signer relies on this)', () => {
    const { url } = splitVerificationMethod('/keys/v1.pub#key-1');
    expect(url).toBe('/keys/v1.pub#key-1');
  });

  it('refuses an http: verificationMethod', () => {
    expect(() => splitVerificationMethod('http://example.com/keys/v1.pub')).toThrow(
      /refusing to resolve a http:/,
    );
  });

  it('refuses a data: verificationMethod', () => {
    expect(() => splitVerificationMethod('data:text/plain,x')).toThrow(
      /refusing to resolve a data:/,
    );
  });
});

describe('resolveMultikey', () => {
  it('attaches a real abort signal to the fetch call, wired to reject on abort', async () => {
    let capturedSignal: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => {
      capturedSignal = init.signal ?? undefined;
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }));

    const pending = resolveMultikey('https://example.com/keys/v1.pub');
    expect(capturedSignal).toBeInstanceOf(AbortSignal);

    // A hung key host would otherwise leave `pending` settled
    // never: prove aborting the exact signal resolveMultikey
    // handed to fetch is what unblocks it, not a coincidental
    // rejection from elsewhere.
    (capturedSignal as unknown as { dispatchEvent: (e: Event) => void })
      .dispatchEvent(new Event('abort'));
    await expect(pending).rejects.toThrow('aborted');
  });
  it('revalidates the browser cache on an ordinary resolution', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ publicKeyMultibase: KEY }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    await resolveMultikey('https://example.com/keys/v1.pub');

    const [url, init] = fetchMock.mock.calls[0] as unknown as
      [string, RequestInit];
    expect(url).toBe('https://example.com/keys/v1.pub');
    expect(init.cache).toBe('no-cache');
  });

  it('reaches past a CDN when the bypass is asked for', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ publicKeyMultibase: KEY }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    await resolveMultikey('https://example.com/keys/v1.pub', {
      bypassCache: true,
    });
    await resolveMultikey('https://example.com/keys/v1.pub', {
      bypassCache: true,
    });

    const first = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const second = fetchMock.mock.calls[1] as unknown as [string, RequestInit];

    // A request header is advisory to a CDN and most ignore
    // it, so the query is what actually reaches the origin,
    // and it differs per call so no cache can answer twice.
    expect(first[0]).toMatch(/\?tm-fresh=/);
    expect(first[1].cache).toBe('no-store');
    expect(second[0]).not.toBe(first[0]);
  });

  it('reads a document once for every method that names it', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({
        verificationMethod: [
          { id: 'https://example.com/keys.json#a', publicKeyMultibase: KEY },
          { id: 'https://example.com/keys.json#b', publicKeyMultibase: KEY },
        ],
        assertionMethod: ['#a', '#b'],
        id: 'https://example.com/keys.json',
      }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    // Two methods, one file, asked for at the same moment as
    // a snapshot's proofs are: the second joins the first.
    await Promise.all([
      resolveMultikey('https://example.com/keys.json#a'),
      resolveMultikey('https://example.com/keys.json#b'),
    ]);
    await resolveMultikey('https://example.com/keys.json#a');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // A bypass reaches the origin again and replaces what
    // the next ordinary resolution reads.
    await resolveMultikey('https://example.com/keys.json#a', {
      bypassCache: true,
    });
    await resolveMultikey('https://example.com/keys.json#b');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('asks again after a read that failed', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ publicKeyMultibase: KEY }),
      });
    vi.stubGlobal('fetch', fetchMock);

    await expect(resolveMultikey('https://example.com/keys.json')).
      rejects.toThrow('HTTP 503');
    await resolveMultikey('https://example.com/keys.json');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps a relative key path relative, fragment last', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ publicKeyMultibase: KEY }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    // The demo signer names its keys by path, which URL()
    // cannot parse without a base.
    await resolveMultikey('/keys/v1.pub#key-1', { bypassCache: true });

    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toMatch(/^\/keys\/v1\.pub\?tm-fresh=[^#]+#key-1$/);
  });
});

// The DID document the backend publishes: a compromised key
// carries `revoked` and leaves `assertionMethod`, a retired one
// carries `expires` and stays in it.
describe('resolveMultikey: verification method status', () => {
  const DID = 'did:web:example.com';

  function serve(doc: object): void {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ id: DID, ...doc }),
    })));
  }

  function method(n: number, extra: object = {}): object {
    return { id: `${DID}#key-${n}`, publicKeyMultibase: KEY, ...extra };
  }

  it('refuses a revoked key', async () => {
    const revoked = { revoked: '2026-10-01T00:00:00Z' };
    serve({
      verificationMethod: [method(1, revoked)],
      assertionMethod: [`${DID}#key-1`],
    });

    const pending = resolveMultikey(`${DID}#key-1`);
    await expect(pending).rejects.toThrow(/is revoked/);
    await expect(pending.catch(isKeyRefusedError)).resolves.toBe(true);
  });

  it('refuses a key absent from assertionMethod', async () => {
    serve({
      verificationMethod: [method(1), method(2)],
      assertionMethod: [`${DID}#key-2`],
    });

    await expect(resolveMultikey(`${DID}#key-1`)).
      rejects.toThrow(/not an assertionMethod/);
  });

  it('refuses every key of a document without assertionMethod', async () => {
    serve({ verificationMethod: [method(1)] });

    await expect(resolveMultikey(`${DID}#key-1`)).
      rejects.toThrow(/not an assertionMethod/);
  });

  it('accepts a retired key that stays in assertionMethod', async () => {
    const retired = { expires: '2026-10-01T00:00:00Z' };
    serve({
      verificationMethod: [method(1, retired), method(2)],
      assertionMethod: [`${DID}#key-1`, `${DID}#key-2`],
    });

    const key = await resolveMultikey(`${DID}#key-1`);
    expect(key.multibase).toBe(KEY);
  });

  it('reads relative and embedded assertionMethod entries', async () => {
    serve({
      verificationMethod: [method(1), method(2)],
      assertionMethod: ['#key-1', { id: `${DID}#key-2` }],
    });

    await expect(resolveMultikey(`${DID}#key-1`)).resolves.toBeDefined();
    await expect(resolveMultikey(`${DID}#key-2`)).resolves.toBeDefined();
  });

  it('reads a P-384 Multikey beside a revoked P-256 one', async () => {
    const p256 = { type: 'Multikey', revoked: '2027-02-01T00:00:00Z' };
    serve({
      verificationMethod: [
        method(2, p256),
        { id: `${DID}#key-3`, type: 'Multikey', publicKeyMultibase: P384 },
      ],
      assertionMethod: [`${DID}#key-3`],
    });

    const key = await resolveMultikey(`${DID}#key-3`);
    expect(key.multibase).toBe(P384);
    expect(multikeyType(key.bytes)?.curve).toBe('P-384');
    await expect(resolveMultikey(`${DID}#key-2`)).
      rejects.toThrow(/is revoked/);
  });

  it('leaves a bare Multikey document as it was', async () => {
    serve({ publicKeyMultibase: KEY, revoked: '2026-10-01T00:00:00Z' });

    const key = await resolveMultikey('https://example.com/keys/v1.pub');
    expect(key.multibase).toBe(KEY);
  });
});
