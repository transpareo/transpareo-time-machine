/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * t()'s fallback chain (active catalog -> English -> the
 * key itself) and placeholder substitution, which drops a
 * sentence period the value already ends in, plus
 * detectLocale's pick order (a stored pick made under this
 * same host `lang` -> an embedder's `lang` naming an
 * available locale -> that pick made in another context ->
 * browser preference with region stripping -> first
 * available), and the stamp pickLocale leaves for it.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  t, englishLabels, bundledLocales, loadLabels, type Labels,
  type LabelKey,
} from '../src/i18n/labels';
import {
  detectLocale, setHostLocale, pickLocale, nativeName, nativeNameOrNull,
  localizedName, formatLongDate, NATIVE_NAMES, UI_LOCALES,
} from '../src/i18n';

describe('t', () => {
  it('reads the active catalog first', () => {
    const labels = { 'gallery.close': 'Schließen' } as unknown as Labels;
    expect(t(labels, 'gallery.close')).toBe('Schließen');
  });

  it('falls back to English for a missing key', () => {
    const labels = {} as Labels;
    expect(t(labels, 'gallery.close'))
      .toBe(englishLabels['gallery.close']);
  });

  it('falls back to the key itself when English misses too', () => {
    const labels = {} as Labels;
    expect(t(labels, 'no.such.key' as never)).toBe('no.such.key');
  });

  it('substitutes {placeholders} from vars', () => {
    const labels = {
      'cryptoProof.versionOf': 'Version {current} von {total}',
    } as unknown as Labels;
    expect(t(labels, 'cryptoProof.versionOf', { current: 2, total: 6 }))
      .toBe('Version 2 von 6');
  });

  it('leaves an unknown placeholder literal', () => {
    const labels = {
      'verifier.httpStatus': 'Antwort: {status}',
    } as unknown as Labels;
    expect(t(labels, 'verifier.httpStatus', {}))
      .toBe('Antwort: {status}');
  });
});

describe('t at the end of a sentence', () => {
  // One label key carries every case; only the text matters.
  const key = 'verifier.httpStatus';
  const label = (text: string) => ({ [key]: text }) as unknown as Labels;

  it('drops a period the value already ends in', () => {
    const labels = label('{issuer} аннулировал его паспорт {date}.');
    const vars = { issuer: 'Acme', date: '5 декабря 2026 г.' };
    expect(t(labels, key, vars))
      .toBe('Acme аннулировал его паспорт 5 декабря 2026 г.');
  });

  it('drops it before the next sentence too', () => {
    const labels = label('{issuer}. Withdrawn on {date}. Gone.');
    const vars = { issuer: 'Acme Inc.', date: '5. prosinca 2026.' };
    expect(t(labels, key, vars))
      .toBe('Acme Inc. Withdrawn on 5. prosinca 2026. Gone.');
  });

  it('keeps the period after a value that ends otherwise', () => {
    expect(t(label('HTTP {status}.'), key, { status: 404 }))
      .toBe('HTTP 404.');
  });

  it('keeps it after a closing bracket', () => {
    const labels = label('Issued by {issuer}.');
    expect(t(labels, key, { issuer: 'Acme (Pty Ltd.)' }))
      .toBe('Issued by Acme (Pty Ltd.).');
  });

  it('keeps an ordinal period after a number', () => {
    const labels = label('Aláírt {current}. verzió az {total}-ből');
    expect(t(labels, key, { current: 2, total: 6 }))
      .toBe('Aláírt 2. verzió az 6-ből');
  });

  it('keeps the period of an unknown placeholder', () => {
    expect(t(label('Antwort: {status}.'), key, {}))
      .toBe('Antwort: {status}.');
  });

  it('leaves an ellipsis after the placeholder whole', () => {
    expect(t(label('{issuer}...'), key, { issuer: 'Acme Inc.' }))
      .toBe('Acme Inc....');
  });

  it('keeps a period that a letter or digit follows', () => {
    // A version number or a host name, where the period
    // belongs to the label and ends no sentence.
    const labels = label('{major}.0 {host}.com');
    expect(t(labels, key, { major: 'v2.', host: 'shop.' }))
      .toBe('v2..0 shop..com');
  });

  it('prints one period after a long date in every catalog', async () => {
    // The long date ends in a period in bg, bs, hr, hu, lt,
    // mk, ru, sr and uk, wherever the sentence puts it.
    const keys = (Object.keys(englishLabels) as LabelKey[])
      .filter((k) => englishLabels[k].includes('{date}'));
    const doubled: string[] = [];
    for (const locale of bundledLocales) {
      const labels = await loadLabels(locale);
      const date = formatLongDate('2026-12-05', locale);
      for (const k of keys) {
        const text = t(labels, k, { issuer: 'Acme', date });
        if (text.includes('..')) doubled.push(`${locale} ${k}: ${text}`);
      }
    }
    expect(keys.length).toBeGreaterThan(0);
    expect(doubled).toEqual([]);

  // It imports every bundled catalog: half a second alone,
  // past the 5 s default beside the full parallel suite.
  }, 20_000);
});

describe('nativeName', () => {
  it('renders the picker label in the locale itself', () => {
    expect(nativeName('vi')).toBe('Tiếng Việt');
  });

  it('falls back to the uppercased code for an unnamed locale', () => {
    expect(nativeName('xx')).toBe('XX');
  });

  it('names every shipped locale bundle', () => {
    const unnamed = bundledLocales.filter((c) => !NATIVE_NAMES[c]);
    expect(unnamed).toEqual([]);
  });

  it('does not answer with a key inherited from Object', () => {
    // Locale codes ride in the manifest, and a plain object
    // hands back a function for "toString", which every
    // caller here goes on to treat as a string.
    expect(nativeNameOrNull('toString')).toBeNull();
    expect(nativeNameOrNull('constructor')).toBeNull();
    expect(nativeName('toString')).toBe('TOSTRING');
    expect(nativeNameOrNull('de')).toBe('Deutsch');
  });
});

describe('localizedName', () => {
  it('names the language in the viewer locale', () => {
    expect(localizedName('de', 'en')).toBe('German');
    expect(localizedName('en', 'de')).toBe('Englisch');
  });

  it('drops the hint when it echoes the native name', () => {
    expect(localizedName('de', 'de')).toBeNull();
  });

  it('compares the echo case-insensitively', () => {
    // French calls itself lowercase "français"; that is
    // still an echo of native "Français", not a hint.
    expect(localizedName('fr', 'fr')).toBeNull();
  });

  it('returns null for a code the platform cannot name', () => {
    expect(localizedName('xx', 'en')).toBeNull();
  });

  it('returns null for an invalid viewer locale', () => {
    expect(localizedName('de', 'not a tag!')).toBeNull();
  });

  it('capitalizes a name the locale writes lowercase', () => {
    // Italian, French and Spanish lowercase language names
    // in a sentence ("parlo rumeno"), which is the only form
    // Intl.DisplayNames offers. A menu row takes the
    // stand-alone form instead.
    expect(localizedName('ro', 'it')).toBe('Rumeno');
    expect(localizedName('de', 'fr')).toBe('Allemand');
    expect(localizedName('de', 'es')).toBe('Alemán');
    expect(localizedName('bg', 'ru')).toBe('Болгарский');
  });

  it('capitalizes the first word only', () => {
    expect(localizedName('en-GB', 'it')).toBe('Inglese britannico');
  });

  it('leaves a caseless script untouched', () => {
    expect(localizedName('ro', 'zh')).toBe('罗马尼亚语');
    expect(localizedName('ro', 'ja')).toBe('ルーマニア語');
    expect(localizedName('ro', 'hi')).toBe('रोमानियाई');
  });

  it('leaves a name the locale already capitalized alone', () => {
    // Dutch writes the IJ digraph as two capitals, which a
    // lowercase-then-capitalize round trip would flatten to
    // "Ijslands"; Turkish carries its dotted capital.
    expect(localizedName('is', 'nl')).toBe('IJslands');
    expect(localizedName('en', 'tr')).toBe('İngilizce');
  });

  it('starts every shipped locale pair with a capital', () => {
    // 26 of the 40 bundled locales lowercase language names
    // in a sentence, so this is the whole picker, not a
    // handful of rows.
    const lowercase: string[] = [];
    let checked = 0;
    for (const viewer of UI_LOCALES) {
      for (const code of UI_LOCALES) {
        const name = localizedName(code, viewer);
        if (!name) continue;
        checked++;
        const [first] = name;
        if (first !== first.toLocaleUpperCase(viewer)) {
          lowercase.push(`${viewer}/${code}: ${name}`);
        }
      }
    }
    expect(lowercase).toEqual([]);

    // Rows where the hint is dropped as an echo return null
    // and are skipped above, so assert the sweep still saw
    // most of the grid: a regression that made localizedName
    // return null everywhere would otherwise pass silently.
    expect(checked).toBeGreaterThan(UI_LOCALES.length ** 2 * 0.9);
  });

  it('refuses a name answered in some other language', () => {
    // A locale the platform has no data for does not throw:
    // it resolves to a fallback and answers confidently in
    // that language. Here 'zz' resolves to en-US and would
    // hand back "German" for a viewer who is not reading
    // English, which is worse than no hint at all.
    expect(localizedName('de', 'zz')).toBeNull();
  });

  it('accepts a regional answer to a language request', () => {
    // pt-BR answering a pt-BR request is the right language;
    // only the subtag has to match.
    expect(localizedName('de', 'pt-BR')).toBe('Alemão');
  });

  it('capitalizes the native name every row falls back to', () => {
    // A row whose hint is dropped leads with nativeName
    // instead, so that table has to satisfy the same rule.
    const lowercase = Object.entries(NATIVE_NAMES).filter(
      ([code, name]) => {
        const [first] = name;
        return first !== first.toLocaleUpperCase(code);
      },
    );
    expect(lowercase).toEqual([]);
  });
});

// A keyed localStorage: the pick and the host `lang` it was
// made under live under separate keys, so a stub that
// answered every getItem the same way would compare the pick
// against itself. Returns the store so a test can read back
// what pickLocale wrote.
function stubBrowser(
  languages: string[], stored: string | null = null,
  storedHost: string | null = null,
): Record<string, string> {
  const store: Record<string, string> = {};
  if (stored) store['tm.locale'] = stored;
  if (storedHost) store['tm.locale.host'] = storedHost;
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => { store[k] = v },
      removeItem: (k: string) => { delete store[k] },
    },
  });
  vi.stubGlobal('navigator', { languages, language: languages[0] });
  return store;
}

describe('detectLocale', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setHostLocale(null);
  });

  it('returns en when no locales are available', () => {
    expect(detectLocale(undefined)).toBe('en');
    expect(detectLocale([])).toBe('en');
  });

  it('prefers the stored prior pick', () => {
    stubBrowser(['fr-FR'], 'de');
    expect(detectLocale(['en', 'de', 'fr'])).toBe('de');
  });

  it('keeps the stored pick on a page that sets no lang', () => {
    // The passport renderer sets no `lang`, so this is where
    // "remember my language" has to keep working.
    stubBrowser(['fr-FR'], 'hi');
    setHostLocale(null);
    expect(detectLocale(['en', 'hi', 'fr'])).toBe('hi');
  });

  it('ignores a stored pick that is not available', () => {
    stubBrowser(['fr-FR'], 'ja');
    expect(detectLocale(['en', 'fr'])).toBe('fr');
  });

  it('matches browser preference with the region stripped', () => {
    stubBrowser(['de-AT', 'en-US']);
    expect(detectLocale(['en', 'de'])).toBe('de');
  });

  it('falls back to the first available locale', () => {
    stubBrowser(['ja-JP']);
    expect(detectLocale(['de', 'en'])).toBe('de');
  });

  it('prefers the host lang over the browser preference', () => {
    stubBrowser(['fr-FR']);
    setHostLocale('de');
    expect(detectLocale(['en', 'de', 'fr'])).toBe('de');
  });

  it('lets the host lang win over a pick made elsewhere', () => {
    // An embedder that pins `lang` is telling the widget to
    // match its page chrome, and its own language picker
    // reloads the page with a new `lang`. A pick the visitor
    // once made in another widget must not shadow that.
    stubBrowser(['fr-FR'], 'hi');
    setHostLocale('en');
    expect(detectLocale(['en', 'hi', 'fr'])).toBe('en');
  });

  it('keeps a pick made on a page carrying this same lang', () => {
    // The in-page picker (the passport footer's, on a page
    // that pins `lang`) promises to remember the choice, so
    // the visitor's own override outranks the page chrome.
    stubBrowser(['fr-FR'], 'hi', 'en');
    setHostLocale('en');
    expect(detectLocale(['en', 'hi', 'fr'])).toBe('hi');
  });

  it('drops a pick made under a different lang', () => {
    // The embedder switched its page to English; a choice
    // made while it served German says nothing about now.
    stubBrowser(['fr-FR'], 'hi', 'de');
    setHostLocale('en');
    expect(detectLocale(['en', 'hi', 'fr'])).toBe('en');
  });

  it('ignores a host lang the data does not offer', () => {
    stubBrowser(['en-US']);
    setHostLocale('xx');
    expect(detectLocale(['en', 'de'])).toBe('en');
  });

  it('falls back to the stored pick when the host lang misses', () => {
    stubBrowser(['fr-FR'], 'de');
    setHostLocale('xx');
    expect(detectLocale(['en', 'de', 'fr'])).toBe('de');
  });

  it('strips the region from the host lang', () => {
    stubBrowser(['fr-FR']);
    setHostLocale('de-AT');
    expect(detectLocale(['en', 'de'])).toBe('de');
  });
});

describe('pickLocale', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setHostLocale(null);
  });

  it('stamps the pick with the lang it was made under', () => {
    const store = stubBrowser(['en-US']);
    setHostLocale('de');
    pickLocale('fr');
    expect(store['tm.locale']).toBe('fr');
    expect(store['tm.locale.host']).toBe('de');
  });

  it('leaves no stamp on a page that sets no lang', () => {
    // And clears a stamp an earlier pick left, so the choice
    // does not stay bound to a page the visitor has left.
    const store = stubBrowser(['en-US'], 'hi', 'de');
    setHostLocale(null);
    pickLocale('fr');
    expect(store['tm.locale']).toBe('fr');
    expect(store['tm.locale.host']).toBeUndefined();
  });
});
