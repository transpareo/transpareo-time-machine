/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cryptosuite dispatch coverage for src/crypto/dispatch.ts.
 * The concern here is routing: each proof reaches the right
 * verifier by its own `cryptosuite`, the issuer key resolver
 * is invoked with the verificationMethod, a single proof
 * object and a one-entry proof array are handled alike,
 * a proof in an unknown suite is listed as not checked and
 * a document without proofs is reported as such.
 * And the verdict: every known proof verifies, and a page
 * that pins a party's keys needs a verified proof under one
 * of them. The suite-specific crypto is covered by
 * ecdsa-sd.spec.ts and verify.spec.ts.
 */

import {
  describe, expect, it, beforeAll, beforeEach, afterEach, vi
} from 'vitest';
import {
  verifyDpp, dppIsAuthentic, verifySnapshotAnySuite,
} from '../src/crypto/dispatch';
import { pinGatesOk } from '../src/actions';
import { config } from '../src/config';
import {
  keyDocumentError, forgetKeyDocuments, type ResolvedMultikey
} from '../src/crypto/did-web';
import { encodeMultibaseBase58 } from '../src/crypto/multibase';
import {
  createSampleSigner, credentialOf, generateKey, type SampleSigner
} from './helpers/sd-signer';

const ISSUER_MULTIBASE = 'zDnaeSampleIssuerP256Key';
const PLATFORM_MULTIBASE = 'z82LSamplePlatformP384Key';
const ISSUER_METHOD = 'https://ex.dpp/issuer#key-1';
const PLATFORM_METHOD = 'https://ex.dpp/platform#key-1';

// A proof in a suite this build does not ship, as a later
// post-quantum proof beside ours would read.
const FOREIGN_PROOF = {
  type: 'DataIntegrityProof',
  cryptosuite: 'future-suite-2030',
  verificationMethod: 'https://ex.dpp/platform#key-9',
  proofValue: 'z1',
};
const FOREIGN_UNCHECKED = {
  cryptosuite: 'future-suite-2030',
  verificationMethod: 'https://ex.dpp/platform#key-9',
};

// The issuer signs on P-256, the platform on P-384: the two
// curves a credential carries while keys move between them.
let signer: SampleSigner;
let platform: SampleSigner;

beforeAll(async () => {
  signer = await createSampleSigner();
  platform = await createSampleSigner({
    curve: 'P-384', method: PLATFORM_METHOD,
  });
});

// Each party's method resolves to its own key.
function resolveBoth(method: string): Promise<ResolvedMultikey> {
  return Promise.resolve(method === PLATFORM_METHOD
    ? { multibase: PLATFORM_MULTIBASE, bytes: platform.issuer.multikey }
    : { multibase: ISSUER_MULTIBASE, bytes: signer.issuer.multikey });
}

// A credential as the publisher issues it, the issuer's proof
// and the platform's over one view, plus any extra proofs.
async function credential(
  ...extra: Array<Record<string, unknown>>
): Promise<Record<string, unknown>> {
  const doc = credentialOf(
    await signer.makeDerived(['recycled']),
    await platform.makeDerived(['recycled']),
  );
  return { ...doc, proof: [...(doc.proof as unknown[]), ...extra] };
}

function proofsOf(doc: Record<string, unknown>): Record<string, unknown>[] {
  return doc.proof as Record<string, unknown>[];
}

afterEach(() => {
  vi.unstubAllGlobals();
  forgetKeyDocuments();
});

// Resolver that records the method it was asked for and
// returns the sample issuer's key.
function stubResolver(): {
  resolve: (m: string) => Promise<ResolvedMultikey>
  calls: string[]
} {
  const calls: string[] = [];
  return {
    calls,
    resolve: (method: string) => {
      calls.push(method);
      return Promise.resolve({
        multibase: ISSUER_MULTIBASE, bytes: signer.issuer.multikey
      });
    },
  };
}

describe('verifyDpp: routes ecdsa-sd-2023', () => {
  it('resolves the issuer key and verifies a derived proof', async () => {
    const doc = await signer.makeDerived(['recycled']);
    const resolver = stubResolver();
    const v = await verifyDpp(doc, { resolveIssuerKey: resolver.resolve });
    expect(v.cryptosuite).toBe('ecdsa-sd-2023');
    expect(dppIsAuthentic(v)).toBe(true);
    expect(resolver.calls).toEqual(['https://ex.dpp/issuer#key-1']);
  });

  it('carries the resolved Multikey on the proof result', async () => {
    // The renderer compares this against the host page's
    // pinned key sets, so a result that drops it can never
    // satisfy a pin gate.
    const doc = await signer.makeDerived(['recycled']);
    const resolver = stubResolver();
    const v = await verifyDpp(doc, { resolveIssuerKey: resolver.resolve });
    if (v.cryptosuite !== 'ecdsa-sd-2023') {
      throw new Error('expected ecdsa-sd routing');
    }
    expect(v.results[0]?.keyMultibase).toBe(ISSUER_MULTIBASE);
  });

  it('leaves the resolved key off a proof that never resolved', async () => {
    const doc = await signer.makeDerived(['recycled']);
    const v = await verifyDpp(doc, {
      resolveIssuerKey: () => Promise.reject(new Error('offline')),
    });
    if (v.cryptosuite !== 'ecdsa-sd-2023') {
      throw new Error('expected ecdsa-sd routing');
    }
    expect(v.results[0]?.keyMultibase).toBeUndefined();
  });

  it('normalizes a one-entry proof array to a single proof', async () => {
    const doc = await signer.makeDerived(['recycled']);
    doc.proof = [doc.proof];
    const resolver = stubResolver();
    const v = await verifyDpp(doc, { resolveIssuerKey: resolver.resolve });
    expect(v.cryptosuite).toBe('ecdsa-sd-2023');
    expect(dppIsAuthentic(v)).toBe(true);
  });

  it('reports a resolver failure without throwing', async () => {
    const doc = await signer.makeDerived(['recycled']);
    const v = await verifyDpp(doc, {
      resolveIssuerKey: () => Promise.reject(new Error('offline')),
    });
    expect(dppIsAuthentic(v)).toBe(false);
    if (v.cryptosuite === 'ecdsa-sd-2023') {
      expect(v.results[0]?.result.reason).toMatch(/issuer key resolution failed: offline/);
    } else throw new Error('expected ecdsa-sd routing');
  });

  it('refuses a revoked key without a second read', async () => {
    const doc = await signer.makeDerived(['recycled']);
    const fetchMock = vi.fn(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({
        id: 'https://ex.dpp/issuer',
        verificationMethod: [{
          id: '#key-1',
          publicKeyMultibase: encodeMultibaseBase58(signer.issuer.multikey),
          revoked: '2026-10-01T00:00:00Z'
        }],
        assertionMethod: []
      })
    }));
    vi.stubGlobal('fetch', fetchMock);

    const v = await verifyDpp(doc);
    expect(dppIsAuthentic(v)).toBe(false);
    if (v.cryptosuite !== 'ecdsa-sd-2023') {
      throw new Error('expected ecdsa-sd routing');
    }
    expect(v.results[0]?.result.reason).toMatch(/is revoked/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('names the refusal the origin answers past a stale cache', async () => {
    const doc = await signer.makeDerived(['recycled']);
    const method = {
      id: '#key-1',
      publicKeyMultibase: encodeMultibaseBase58(signer.issuer.multikey),
      revoked: '2026-10-01T00:00:00Z'
    };

    // The cached copy lacks the key; the origin's marks it.
    vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve({
      ok: true,
      json: () => Promise.resolve(url.includes('tm-fresh')
        ? { verificationMethod: [method], assertionMethod: [] }
        : { verificationMethod: [] })
    })));

    const v = await verifyDpp(doc);
    if (v.cryptosuite !== 'ecdsa-sd-2023') {
      throw new Error('expected ecdsa-sd routing');
    }
    expect(v.results[0]?.result.reason).toMatch(/is revoked/);
  });

  it('reports a proof with no verificationMethod', async () => {
    const doc = await signer.makeDerived(['recycled']);
    delete (doc.proof as Record<string, unknown>).verificationMethod;
    const v = await verifyDpp(doc, {
      resolveIssuerKey: () => Promise.resolve({
        multibase: ISSUER_MULTIBASE, bytes: signer.issuer.multikey,
      }),
    });
    expect(dppIsAuthentic(v)).toBe(false);
    if (v.cryptosuite === 'ecdsa-sd-2023') {
      expect(v.results[0]?.result.reason).toMatch(/no verificationMethod/);
    } else throw new Error('expected ecdsa-sd routing');
  });
});

describe('verifyDpp: routes eddsa-jcs-2022', () => {
  it('sends an eddsa-jcs proof to the whole-document path', async () => {
    // A malformed proofValue keeps the entry from ever
    // fetching a key, so the routing is exercised offline.
    const doc = {
      '@context': ['https://transpareo.com/dpp/v1'],
      proof: [{
        type: 'DataIntegrityProof',
        cryptosuite: 'eddsa-jcs-2022',
        verificationMethod: 'did:web:example.com#key-1',
        proofValue: 'z!!!',
      }],
    };
    const v = await verifyDpp(doc);
    expect(v.cryptosuite).toBe('eddsa-jcs-2022');
    expect(dppIsAuthentic(v)).toBe(false);
    if (v.cryptosuite === 'eddsa-jcs-2022') {
      expect(v.result.verdict).toBe('unauthenticated');
    } else throw new Error('expected eddsa-jcs routing');
  });
});

describe('verifyDpp: unhandled inputs', () => {
  it('reports an unknown cryptosuite', async () => {
    const doc = {
      '@context': [], proof: { type: 'DataIntegrityProof', cryptosuite: 'bbs-2023' },
    };
    const v = await verifyDpp(doc);
    expect(v.cryptosuite).toBe('unknown');
    expect(dppIsAuthentic(v)).toBe(false);
    if (v.cryptosuite === 'unknown') {
      expect(v.reason).toMatch(/unsupported cryptosuite bbs-2023/);
      expect(v.suite).toBe('bbs-2023');
    }
  });

  it('stamps the unsupported suite on the flat result', async () => {
    // Consumers must be able to say "this proof format is
    // not supported" instead of presenting the empty result
    // as a failed verification.
    const doc = {
      '@context': [],
      proof: { type: 'DataIntegrityProof', cryptosuite: 'bbs-2023' },
    };
    const r = await verifySnapshotAnySuite(doc);
    expect(r.verdict).toBe('unauthenticated');
    expect(r.unsupportedSuite).toBe('bbs-2023');
  });

  it('reports a document with no proof', async () => {
    const v = await verifyDpp({ '@context': [] });
    expect(v.cryptosuite).toBe('unknown');
    if (v.cryptosuite === 'unknown') {
      expect(v.reason).toMatch(/no proof/);
    }
  });
});

// The ecdsa-sd counterpart of the eddsa-jcs rule in
// verify.spec.ts: a pinned page tries its P-256 and P-384
// pins first and resolves the verificationMethod only when
// none of them verifies the proof.
describe('verifyDpp: pins first', () => {
  it('verifies under a pin without resolving the method', async () => {
    const doc = await signer.makeDerived(['recycled']);
    const resolver = stubResolver();
    const pin = encodeMultibaseBase58(signer.issuer.multikey);

    const v = await verifyDpp(doc, {
      verifyOptions: { pinnedIssuerKeys: [pin] },
      resolveIssuerKey: resolver.resolve,
    });

    expect(resolver.calls).toEqual([]);
    expect(dppIsAuthentic(v)).toBe(true);
    if (v.cryptosuite !== 'ecdsa-sd-2023') {
      throw new Error('expected ecdsa-sd routing');
    }
    expect(v.results[0]?.keyMultibase).toBe(pin);
  });

  // The standalone widget's path: its own platform pins, the
  // flat result, the pin flag set on the proof it verified.
  it('flags the proof pinned on the flat result', async () => {
    const doc = await signer.makeDerived(['recycled']);
    const resolver = stubResolver();
    const pin = encodeMultibaseBase58(signer.issuer.multikey);

    const r = await verifySnapshotAnySuite(doc, {
      mode: 'strict',
      pinnedPlatformKeys: [pin],
      resolveIssuerKey: resolver.resolve,
    });

    expect(resolver.calls).toEqual([]);
    expect(r.verdict).toBe('authentic');
    expect(r.entries[0]?.pinned).toBe(true);
  });

  // A key minted after the page was cached: no pin verifies,
  // so the method resolves, as before pinning.
  it('resolves the method when no pin verifies', async () => {
    const doc = await signer.makeDerived(['recycled']);
    const resolver = stubResolver();
    const stranger = await generateKey();
    const pin = encodeMultibaseBase58(stranger.multikey);

    const r = await verifySnapshotAnySuite(doc, {
      pinnedIssuerKeys: [pin],
      resolveIssuerKey: resolver.resolve,
    });

    expect(resolver.calls).toEqual(['https://ex.dpp/issuer#key-1']);
    expect(r.verdict).toBe('authentic');
    expect(r.entries[0]?.keyMultibase).toBe(ISSUER_MULTIBASE);
    expect(r.entries[0]?.issuerPinned).toBe(false);
  });

  it('fails a tampered proof under the pins and the method alike', async () => {
    const doc = await signer.makeDerived(['recycled'], 'base-sig');
    const resolver = stubResolver();
    const pin = encodeMultibaseBase58(signer.issuer.multikey);

    const v = await verifyDpp(doc, {
      verifyOptions: { pinnedIssuerKeys: [pin] },
      resolveIssuerKey: resolver.resolve,
    });

    expect(dppIsAuthentic(v)).toBe(false);
    if (v.cryptosuite !== 'ecdsa-sd-2023') {
      throw new Error('expected ecdsa-sd routing');
    }
    expect(v.results[0]?.result.reason).toMatch(/base signature/);
  });
});

describe('verifyDpp: a key document served from a cache', () => {
  it('verifies against the origin key when a cache answers stale',
    async () => {
      const doc = await signer.makeDerived(['recycled']);
      const calls: Array<boolean> = [];

      // The plain resolution answers with a key from before a
      // rotation, as a CDN holding an old copy does; the
      // bypass reaches the origin and answers with the key
      // that signed.
      const resolve = (m: string, options?: { bypassCache?: boolean }) => {
        calls.push(options?.bypassCache === true);
        return Promise.resolve(options?.bypassCache
          ? { multibase: ISSUER_MULTIBASE, bytes: signer.issuer.multikey }
          : { multibase: 'zDnaeStaleKey', bytes: new Uint8Array(35) });
      };

      const v = await verifyDpp(doc, { resolveIssuerKey: resolve });

      expect(dppIsAuthentic(v)).toBe(true);
      expect(calls).toEqual([false, true]);
      if (v.cryptosuite !== 'ecdsa-sd-2023') {
        throw new Error('expected ecdsa-sd routing');
      }
      expect(v.results[0]?.keyMultibase).toBe(ISSUER_MULTIBASE);
    });

  it('retries once and stops when the origin key is the same',
    async () => {
      const doc = await signer.makeDerived(['recycled']);
      const calls: Array<boolean> = [];

      // Cache and origin agree on a key that did not sign, so
      // there is nothing to heal and no third attempt.
      const resolve = (m: string, options?: { bypassCache?: boolean }) => {
        calls.push(options?.bypassCache === true);
        return Promise.resolve({
          multibase: 'zDnaeWrongKey', bytes: new Uint8Array(35),
        });
      };

      const v = await verifyDpp(doc, { resolveIssuerKey: resolve });

      expect(dppIsAuthentic(v)).toBe(false);
      expect(calls).toEqual([false, true]);
    });
});

describe('verifyDpp: a key document with no key for the method', () => {
  it('re-resolves past the caches and verifies', async () => {
    const doc = await signer.makeDerived(['recycled']);
    const calls: Array<boolean> = [];

    // The cached copy predates the key being added, so the
    // plain resolution reaches a document and finds nothing.
    const resolve = (m: string, options?: { bypassCache?: boolean }) => {
      calls.push(options?.bypassCache === true);
      if (!options?.bypassCache) {
        return Promise.reject(
          keyDocumentError('DID document has no matching verificationMethod')
        );
      }
      return Promise.resolve({
        multibase: ISSUER_MULTIBASE, bytes: signer.issuer.multikey,
      });
    };

    const v = await verifyDpp(doc, { resolveIssuerKey: resolve });

    expect(dppIsAuthentic(v)).toBe(true);
    expect(calls).toEqual([false, true]);
  });

  it('does not retry a host that never answered', async () => {
    const doc = await signer.makeDerived(['recycled']);
    const calls: Array<boolean> = [];

    const resolve = (m: string, options?: { bypassCache?: boolean }) => {
      calls.push(options?.bypassCache === true);
      return Promise.reject(new TypeError('Failed to fetch'));
    };

    const v = await verifyDpp(doc, { resolveIssuerKey: resolve });

    expect(dppIsAuthentic(v)).toBe(false);
    expect(calls).toEqual([false]);
  });
});

// The verdict: every proof in a suite this build ships
// verifies, and there is at least one. A reader without pins
// takes a lone verified proof, as a passport from another
// platform may carry one.
describe('verifyDpp: the verdict', () => {
  it('passes a credential both parties signed', async () => {
    const v = await verifyDpp(await credential(), {
      resolveIssuerKey: resolveBoth,
    });
    expect(dppIsAuthentic(v)).toBe(true);
  });

  it('passes a lone proof where no page pins a party', async () => {
    const doc = credentialOf(await signer.makeDerived(['recycled']));
    const r = await verifySnapshotAnySuite(doc, {
      resolveIssuerKey: resolveBoth,
    });
    expect(r.verdict).toBe('authentic');
    expect(pinGatesOk(r.entries)).toEqual({ pinOk: true, issuerPinOk: true });
  });

  it('fails while a third proof does not verify', async () => {
    const broken = await signer.makeDerived(['recycled'], 'base-sig');
    const doc = await credential(broken.proof as Record<string, unknown>);
    const v = await verifyDpp(doc, { resolveIssuerKey: resolveBoth });
    expect(dppIsAuthentic(v)).toBe(false);
  });

  it('carries the verdict onto the flat result', async () => {
    const r = await verifySnapshotAnySuite(await credential(), {
      resolveIssuerKey: resolveBoth,
    });
    expect(r.verdict).toBe('authentic');
    expect(r.verifiedAuthorityCount).toBe(2);
  });
});

// A Transpareo page pins both parties' keys, and each party
// it pins needs a verified proof under its pinned key. Its
// gates (pinGatesOk) read the pins off the element config.
describe('verifyDpp: the parties a page pins', () => {
  const mutableConfig = config as {
    pinnedPlatformKeys?: ReadonlyArray<string>
    pinnedIssuerKeys?: ReadonlyArray<string>
  };
  let pins: { pinnedPlatformKeys: string[]; pinnedIssuerKeys: string[] };

  beforeEach(() => {
    pins = {
      pinnedPlatformKeys: [encodeMultibaseBase58(platform.issuer.multikey)],
      pinnedIssuerKeys: [encodeMultibaseBase58(signer.issuer.multikey)],
    };
    Object.assign(mutableConfig, pins);
  });

  afterEach(() => {
    delete mutableConfig.pinnedPlatformKeys;
    delete mutableConfig.pinnedIssuerKeys;
  });

  // The proof verdict and the pin gates, as the page judges a
  // version.
  async function onPinnedPage(doc: Record<string, unknown>) {
    const r = await verifySnapshotAnySuite(doc, {
      ...pins, resolveIssuerKey: resolveBoth,
    });
    return { verdict: r.verdict, gates: pinGatesOk(r.entries) };
  }

  const proofs = async (...pick: number[]) => {
    const doc = await credential(FOREIGN_PROOF);
    return { ...doc, proof: pick.map((i) => proofsOf(doc)[i]) };
  };

  it('passes both parties under their pins', async () => {
    expect(await onPinnedPage(await credential())).toEqual({
      verdict: 'authentic', gates: { pinOk: true, issuerPinOk: true },
    });
  });

  it('keeps both gates with an unknown proof added', async () => {
    expect(await onPinnedPage(await credential(FOREIGN_PROOF))).toEqual({
      verdict: 'authentic', gates: { pinOk: true, issuerPinOk: true },
    });
  });

  it('fails a credential stripped of the platform proof', async () => {
    const page = await onPinnedPage(await proofs(0));
    expect(page.gates).toEqual({ pinOk: false, issuerPinOk: true });
  });

  it('fails a credential stripped of the issuer proof', async () => {
    const page = await onPinnedPage(await proofs(1));
    expect(page.gates).toEqual({ pinOk: true, issuerPinOk: false });
  });

  it('takes no unknown proof in place of the platform', async () => {
    const page = await onPinnedPage(await proofs(0, 2));
    expect(page.gates).toEqual({ pinOk: false, issuerPinOk: true });
  });

  it('fails a platform proof under a key the page does not pin',
    async () => {
      // The key the platform's own document serves verifies the
      // proof; the page vouches only for its pins.
      const stranger = await generateKey('P-384');
      pins.pinnedPlatformKeys = [encodeMultibaseBase58(stranger.multikey)];
      Object.assign(mutableConfig, pins);
      const page = await onPinnedPage(await credential());
      expect(page.verdict).toBe('authentic');
      expect(page.gates).toEqual({ pinOk: false, issuerPinOk: true });
    });
});

// A later suite, a post-quantum proof beside ours, must not
// turn a deployed reader red; nor may it stand in for ours.
describe('verifyDpp: a proof in an unknown suite', () => {
  it('lists it as not checked and changes nothing', async () => {
    const v = await verifyDpp(await credential(FOREIGN_PROOF), {
      resolveIssuerKey: resolveBoth,
    });
    expect(dppIsAuthentic(v)).toBe(true);
    expect(v.unchecked).toEqual([FOREIGN_UNCHECKED]);
    if (v.cryptosuite !== 'ecdsa-sd-2023') {
      throw new Error('expected ecdsa-sd routing');
    }
    expect(v.results).toHaveLength(2);
  });

  it('reads past it when it comes first', async () => {
    const doc = await credential();
    const proof = [FOREIGN_PROOF, ...proofsOf(doc)];
    const v = await verifyDpp({ ...doc, proof }, {
      resolveIssuerKey: resolveBoth,
    });
    expect(v.cryptosuite).toBe('ecdsa-sd-2023');
    expect(dppIsAuthentic(v)).toBe(true);
  });

  it('cannot stand in for both parties', async () => {
    const doc = await credential();
    const v = await verifyDpp({ ...doc, proof: [FOREIGN_PROOF] }, {
      resolveIssuerKey: resolveBoth,
    });
    expect(v.cryptosuite).toBe('unknown');
    expect(dppIsAuthentic(v)).toBe(false);
    expect(v.unchecked).toEqual([FOREIGN_UNCHECKED]);
  });

  it('names it on the flat result', async () => {
    const r = await verifySnapshotAnySuite(await credential(FOREIGN_PROOF), {
      resolveIssuerKey: resolveBoth,
    });
    expect(r.verdict).toBe('authentic');
    expect(r.totalEntryCount).toBe(2);
    expect(r.unchecked).toEqual([FOREIGN_UNCHECKED]);
  });

  it('leaves it out of an eddsa-jcs proof set', async () => {
    // The malformed proofValue keeps the entry offline.
    const doc = {
      '@context': ['https://transpareo.com/dpp/v1'],
      proof: [{
        type: 'DataIntegrityProof',
        cryptosuite: 'eddsa-jcs-2022',
        verificationMethod: 'did:web:example.com#key-1',
        proofValue: 'z!!!',
      }, FOREIGN_PROOF],
    };
    const v = await verifyDpp(doc);
    if (v.cryptosuite !== 'eddsa-jcs-2022') {
      throw new Error('expected eddsa-jcs routing');
    }
    expect(v.result.totalEntryCount).toBe(1);
    expect(v.unchecked).toEqual([FOREIGN_UNCHECKED]);
  });

  // A suite this build ships is judged wherever it appears:
  // an eddsa-jcs proof inside a credential fails it.
  it('fails an eddsa-jcs proof beside the ecdsa-sd proofs', async () => {
    const eddsa = {
      type: 'DataIntegrityProof',
      cryptosuite: 'eddsa-jcs-2022',
      verificationMethod: ISSUER_METHOD,
      proofValue: 'z1',
    };
    const v = await verifyDpp(await credential(eddsa), {
      resolveIssuerKey: resolveBoth,
    });
    expect(dppIsAuthentic(v)).toBe(false);
    expect(v.unchecked).toEqual([]);
  });
});

describe('verifyDpp: keys on P-256 and P-384', () => {
  it('verifies each party under its pin without resolving', async () => {
    const resolver = stubResolver();
    const r = await verifySnapshotAnySuite(await credential(), {
      pinnedIssuerKeys: [encodeMultibaseBase58(signer.issuer.multikey)],
      pinnedPlatformKeys: [encodeMultibaseBase58(platform.issuer.multikey)],
      resolveIssuerKey: resolver.resolve,
    });
    expect(resolver.calls).toEqual([]);
    expect(r.verdict).toBe('authentic');
    expect(r.entries.map((e) => [e.issuerPinned, e.pinned])).
      toEqual([[true, false], [false, true]]);
  });

  // Each party's key document, keyed by the method's host
  // path.
  function stubKeyDocuments(platformKey: Uint8Array): void {
    const documentFor = (id: string, key: Uint8Array) => ({
      id,
      verificationMethod: [{
        id: '#key-1', publicKeyMultibase: encodeMultibaseBase58(key),
      }],
      assertionMethod: ['#key-1'],
    });
    vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve({
      ok: true,
      json: () => Promise.resolve(url.startsWith('https://ex.dpp/platform')
        ? documentFor('https://ex.dpp/platform', platformKey)
        : documentFor('https://ex.dpp/issuer', signer.issuer.multikey)),
    })));
  }

  it('resolves a key on either curve', async () => {
    stubKeyDocuments(platform.issuer.multikey);
    const v = await verifyDpp(await credential());
    expect(dppIsAuthentic(v)).toBe(true);
  });

  it('refuses a resolved key on a curve the suite has not', async () => {
    stubKeyDocuments(Uint8Array.from([0xed, 0x01, ...new Uint8Array(32)]));
    const v = await verifyDpp(await credential());
    expect(dppIsAuthentic(v)).toBe(false);
    if (v.cryptosuite !== 'ecdsa-sd-2023') {
      throw new Error('expected ecdsa-sd routing');
    }
    expect(v.results[1]?.result.reason).
      toMatch(/not a P-256 or P-384 Multikey/);
  });
});
