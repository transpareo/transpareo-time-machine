/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The notes beside the label catalogs: one English sentence
 * per key saying where the label appears and what it tells
 * the reader, read as context by whoever translates the
 * catalogs, the keys that stay as written in every language,
 * each with its reason, and the keys DeepL is asked from the
 * English in place of the German. The app never imports the
 * file.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function load<T>(path: string): T {
  const file = fileURLToPath(new URL(path, import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

type Catalog = Record<string, string>;

interface LabelSet {
  keys: string[];
  note: string;
}

interface LabelNotes {
  notes: Record<string, string>;
  kept: Record<string, string>;
  fromEnglish: string[];
  sets: Record<string, LabelSet>;
}

const english = load<Catalog>('../src/i18n/data/en.json');
const german = load<Catalog>('../src/i18n/data/de.json');
const { notes, kept, fromEnglish, sets } =
  load<LabelNotes>('../src/i18n/label-notes.json');
const keys = Object.keys(english);
const setKeys = Object.values(sets).flatMap((set) => set.keys);

describe('label notes', () => {
  it('note every key of en.json', () => {
    const missing = keys.filter((key) => !(key in notes));
    expect(missing, 'keys without a note').toEqual([]);
  });

  it('name no key en.json lacks', () => {
    const named = [
      ...Object.keys(notes),
      ...Object.keys(kept),
      ...fromEnglish,
      ...setKeys
    ];
    const gone = named.filter((key) => !(key in english));
    expect(gone, 'notes for gone keys').toEqual([]);
  });

  it('ask each key from the English once at most', () => {
    const twice = fromEnglish
      .filter((key, index) => fromEnglish.indexOf(key) !== index);
    expect(twice, 'keys asked from the English twice').toEqual([]);
  });

  // A kept label goes to no request, so it is asked from
  // no language.
  it('ask no kept key from the English', () => {
    const both = fromEnglish.filter((key) => key in kept);
    expect(both, 'kept keys asked from the English').toEqual([]);
  });

  it('say something for every key they name', () => {
    const blank = Object.entries({ ...notes, ...kept })
      .filter(([, text]) => text.trim() === '')
      .map(([key]) => key);
    expect(blank, 'blank notes or reasons').toEqual([]);
  });

  // The labels of a set go to DeepL each with the set's note
  // and every label of the set, so the set reads alike.
  it('set the rating words as one set, in scale order', () => {
    const rating = ['veryBad', 'bad', 'neutral', 'good', 'veryGood']
      .map((step) => `rating.${step}`);
    expect(sets.rating?.keys).toEqual(rating);
  });

  it('say something for every set', () => {
    const blank = Object.entries(sets)
      .filter(([, set]) => set.note.trim() === '')
      .map(([name]) => name);
    expect(blank, 'sets without a note').toEqual([]);
  });

  it('set each key once at most', () => {
    const twice = setKeys
      .filter((key, index) => setKeys.indexOf(key) !== index);
    expect(twice, 'keys in two sets').toEqual([]);
  });

  it('set no kept key', () => {
    const both = setKeys.filter((key) => key in kept);
    expect(both, 'kept keys in a set').toEqual([]);
  });

  // A set travels from one language, so its siblings read
  // in the language its context names them.
  it('ask every key of a set from the same language', () => {
    const split = Object.entries(sets)
      .filter(([, set]) => {
        const sources = set.keys.map((key) => fromEnglish.includes(key));
        return new Set(sources).size > 1;
      })
      .map(([name]) => name);
    expect(split, 'sets asked from two languages').toEqual([]);
  });

  // A kept label reads the same to every reader, so the two
  // hand-written catalogs must already agree on it.
  it('keep only labels German and English write alike', () => {
    const differing = Object.keys(kept)
      .filter((key) => german[key] !== english[key]);
    expect(differing, 'kept keys written apart').toEqual([]);
  });
});
