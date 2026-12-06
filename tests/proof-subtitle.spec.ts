// @vitest-environment happy-dom
/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The count sentences of the proof modal. The version-checks
 * subtitle picks between three: the pending notice, the
 * plain key count, and the two-authorities wording that
 * counts the issuer's keys and the platform's apart and names
 * both, each in brackets after its role. The naming wording
 * fires when the keys split into exactly one issuer group and
 * one platform group, aliases folded into their group;
 * anything else keeps the plain count. Every count reads one
 * wording for one and for many, in the subtitle as in the
 * headline, the version line and the verify-all button.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as host from '../src/host';
import { versionStates } from '../src/state';
import { labelSet } from '../src/i18n';
import { englishLabels, type Labels } from '../src/i18n/labels';
import deLabels from '../src/i18n/data/de.json';
import {
  buildChecksSubtitle, buildChainSection, proofModalOpen,
} from '../src/components/dpp-verification-modal';
import type { DppSnapshot } from '../src/types';
import type { DppManifest, VersionState } from '../src/archive';
import type { ProofEntryResult } from '../src/crypto/verify';

const ISSUER = 'Volturra Energia';
const PLATFORM = 'Transpareo';
const ISS_URL = 'https://cdn.example/p/keys/issuer.json';
const PLAT_URL = 'https://cdn.example/p/keys/platform.json';

// Grouping is by resolved key: aliases passed the same
// `key` collapse into one authority group, distinct keys
// stay separate.
function entry(method: string, key: string): ProofEntryResult {
  return {
    index: 0,
    verificationMethod: method,
    status: 'verified',
    proofValue: 'z1',
    keyMultibase: key,
  } as ProofEntryResult;
}

function verified(entries: ProofEntryResult[]): VersionState {
  return {
    status: 'verified',
    result: { entries },
    chain: { status: 'ok' },
  } as unknown as VersionState;
}

beforeEach(() => {
  host.currentVersion.set(4);
  host.snapshots.set({
    4: {
      issuer: { name: ISSUER },
      platform: { name: PLATFORM },
    } as unknown as DppSnapshot,
  });
});

describe('buildChecksSubtitle', () => {
  afterEach(() => {
    labelSet.set(englishLabels);
  });

  it('renders the pending notice without a state', () => {
    expect(buildChecksSubtitle(4, undefined).textContent).
      toBe('Verifying snapshot proofs in your browser...');
  });

  it('renders the pending notice while verifying', () => {
    expect(buildChecksSubtitle(4, { status: 'pending' }).textContent).
      toBe('Verifying snapshot proofs in your browser...');
  });

  it('breaks the count down per authority for one key each', () => {
    const state = verified([
      entry(ISS_URL, 'zIssuer'),
      entry(PLAT_URL, 'zPlatform'),
    ]);
    expect(buildChecksSubtitle(4, state).textContent).toBe(
      'Version v4 verified in your browser. '
      + 'Keys of the issuer (Volturra Energia): 1. '
      + 'Keys of the platform (Transpareo): 1.'
    );
  });

  // The German goes to DeepL for the other languages, so it
  // sets both names in brackets after their role word, where
  // a translation hangs no ending on them.
  it('brackets both names after their role in German', () => {
    labelSet.set(deLabels as unknown as Labels);
    const state = verified([
      entry(ISS_URL, 'zIssuer'),
      entry(PLAT_URL, 'zPlatform')
    ]);
    expect(buildChecksSubtitle(4, state).textContent).toBe(
      'Version v4 in Ihrem Browser geprüft. '
      + 'Schlüssel des Ausstellers (Volturra Energia): 1. '
      + 'Schlüssel der Plattform (Transpareo): 1.'
    );
  });

  it('folds aliases into the per-authority counts', () => {
    const state = verified([
      entry(`${ISS_URL}#did-web`, 'zIss'),
      entry(`${ISS_URL}#cdn`, 'zIss'),
      entry(ISS_URL, 'zIss'),
      entry(`${PLAT_URL}#did-web`, 'zPlat'),
      entry(PLAT_URL, 'zPlat'),
    ]);
    expect(buildChecksSubtitle(6, state).textContent).toBe(
      'Version v6 verified in your browser. '
      + 'Keys of the issuer (Volturra Energia): 3. '
      + 'Keys of the platform (Transpareo): 2.'
    );
  });

  it('words one key with the sentence many keys take', () => {
    const state = verified([entry(ISS_URL, 'zIss')]);
    expect(buildChecksSubtitle(1, state).textContent).
      toBe('Version v1 verified in your browser. Keys: 1');
  });

  it('falls back to the plain count without a platform group', () => {
    // Two distinct issuer keys and no platform: two groups, but
    // both are the issuer, so the per-authority wording (which
    // needs one issuer and one platform) does not apply.
    const state = verified([
      entry(ISS_URL, 'zIssA'),
      entry(`${ISS_URL}#did-web`, 'zIssB'),
    ]);
    expect(buildChecksSubtitle(2, state).textContent).
      toBe('Version v2 verified in your browser. Keys: 2');
  });

  it('keeps the same sentence on a failed verdict', () => {
    // "verified" reads as "checked": the subtitle describes
    // the check that ran, the rows below carry the
    // per-authority verdicts.
    const state = {
      status: 'failed',
      result: {
        entries: [entry(ISS_URL, 'zIss'), entry(PLAT_URL, 'zPlat')],
      },
      chain: { status: 'broken' },
      reason: 'signature mismatch',
    } as unknown as VersionState;
    expect(buildChecksSubtitle(4, state).textContent).toBe(
      'Version v4 verified in your browser. '
      + 'Keys of the issuer (Volturra Energia): 1. '
      + 'Keys of the platform (Transpareo): 1.'
    );
  });
});

describe('buildChainSection', () => {
  function names(section: HTMLElement): (string | null)[] {
    return [...section.querySelectorAll('.proof-authority-name')].
      map((n) => n.textContent);
  }

  it('labels the issuer row generically, platform by name', () => {
    const section = buildChainSection(verified([
      entry(PLAT_URL, 'zPlat'),
      entry(ISS_URL, 'zIss'),
    ]));
    // Issuer ordered first, shown as the generic "Issuer"
    // rather than "Volturra Energia"; platform keeps its
    // short brand name.
    expect(names(section)).toEqual(['Issuer', 'Transpareo']);
  });

  it('labels a group it cannot attribute generically', () => {
    // Neither a keys/issuer.json nor a keys/platform.json
    // path, and the snapshot declares no DID to match: the
    // row still needs a name, not an empty label.
    const section = buildChainSection(verified([
      entry('https://cdn.example/p/keys/backup.json', 'zBackup'),
    ]));
    expect(names(section)).toEqual(['Authority']);
  });

  it('renders the pending notice while verifying', () => {
    const section = buildChainSection({ status: 'pending' });
    expect(names(section)).toEqual([]);
    expect(section.textContent).
      toBe('Verifying snapshot proofs in your browser...');
  });
});

describe('the proof summary', () => {
  // One version more than the modal checks on opening, so it
  // shows the verify-all button and starts no checks.
  const VERSIONS = 21;

  beforeEach(() => {
    host.currentVersion.set(VERSIONS);
    host.snapshots.set({
      [VERSIONS]: {
        issuer: { name: ISSUER },
        platform: { name: PLATFORM }
      } as unknown as DppSnapshot
    });
    host.manifest.set({
      code: 'demo-2026-t001',
      currentVersion: VERSIONS,
      versions: Array.from({ length: VERSIONS }, (_, i) => ({ number: i + 1 }))
    } as unknown as DppManifest);
  });

  afterEach(() => {
    proofModalOpen.set(false);
    document.body.replaceChildren();
    host.manifest.set(null);
    versionStates.set({});
  });

  // Opens the modal with the given versions verified.
  function open(numbers: number[]): HTMLElement {
    const state = verified([entry(ISS_URL, 'zIss')]);
    versionStates.set(Object.fromEntries(numbers.map((n) => [n, state])));
    const modal = document.createElement('dpp-verification-modal');
    document.body.appendChild(modal);
    proofModalOpen.set(true);
    return modal;
  }

  const text = (modal: HTMLElement, selector: string): string | undefined =>
    modal.querySelector(selector)?.textContent?.trim();

  it('heads one verified version with the count label', () => {
    expect(text(open([21]), '.proof-status')).toBe('Verified versions: 1');
  });

  it('heads several verified versions with the same label', () => {
    expect(text(open([20, 21]), '.proof-status')).
      toBe('Verified versions: 2');
  });

  it('counts the signed versions in the line and the button', () => {
    const modal = open([21]);
    expect(text(modal, '.proof-summary .proof-meta')).
      toBe('Signed version 21 of 21');
    expect(text(modal, '.proof-verify-all')).
      toBe('Verify all versions (21)');
  });
});
