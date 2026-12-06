/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Guard rails over the letters of the catalogs written in
 * Cyrillic and Greek:
 *
 *   - One script a word: a Latin letter inside a Cyrillic or
 *     Greek word looks the same on screen and is a different
 *     character, so search, screen readers and hyphenation
 *     stumble over it. A word wholly in Latin letters (DPP,
 *     EPCIS, a placeholder) stays allowed.
 *   - Own alphabet: a Cyrillic catalog writes the letters of
 *     its own language, so the Russian «й» in a Serbian word
 *     fails here.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA_DIR = fileURLToPath(
  new URL('../src/i18n/data', import.meta.url),
);

type Catalog = Record<string, string>;

function load(locale: string): Catalog {
  return JSON.parse(
    readFileSync(join(DATA_DIR, `${locale}.json`), 'utf8'),
  ) as Catalog;
}

// The script of each catalog written in Cyrillic or Greek.
const SCRIPTS: Record<string, RegExp> = {
  bg: /\p{Script=Cyrillic}/u,
  el: /\p{Script=Greek}/u,
  mk: /\p{Script=Cyrillic}/u,
  ru: /\p{Script=Cyrillic}/u,
  sr: /\p{Script=Cyrillic}/u,
  uk: /\p{Script=Cyrillic}/u,
};

// The lower-case letters of each Cyrillic alphabet, with
// the accented ѐ and ѝ Bulgarian and Macedonian write to
// tell two words apart («сѐ», «ѝ»).
const ALPHABETS: Record<string, string> = {
  bg: 'абвгдежзийклмнопрстуфхцчшщъьюяѝ',
  mk: 'абвгдѓежзѕијклљмнњопрстќуфхцчџшѐѝ',
  ru: 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя',
  sr: 'абвгдђежзијклљмнњопрстћуфхцчџш',
  uk: 'абвгґдеєжзиіїйклмнопрстуфхцчшщьюя',
};

const WORD = /\p{L}[\p{L}\p{M}]*/gu;
const LATIN = /\p{Script=Latin}/u;
const CYRILLIC = /\p{Script=Cyrillic}/gu;

// Each word of the catalog `test` finds fault with, as
// "key: word".
function faults(
  catalog: Catalog, test: (word: string) => boolean,
): string[] {
  return Object.entries(catalog).flatMap(([key, value]) => {
    const words = value.match(WORD) ?? [];
    return words.filter(test).map((word) => `${key}: ${word}`);
  });
}

const scripted = Object.keys(SCRIPTS);
const cyrillic = Object.keys(ALPHABETS);

describe('catalog scripts', () => {
  it.each(scripted)('%s writes each word in one script', (locale) => {
    const script = SCRIPTS[locale];
    const mixed = faults(
      load(locale), (word) => LATIN.test(word) && script.test(word),
    );
    expect(mixed, `${locale} words in two scripts`).toEqual([]);
  });

  it.each(cyrillic)('%s writes its own letters', (locale) => {
    const alphabet = ALPHABETS[locale];
    const foreign = faults(load(locale), (word) => {
      const letters = word.toLowerCase().match(CYRILLIC) ?? [];
      return letters.some((letter) => !alphabet.includes(letter));
    });
    expect(foreign, `${locale} letters of another alphabet`).toEqual([]);
  });
});
