/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The notes beside the label catalogs: one English sentence
 * per key saying where the label appears and what it tells
 * the reader, read as context by whoever translates the
 * catalogs, and the keys that stay as written in every
 * language, each with its reason. The app never imports the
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

interface LabelNotes {
  notes: Record<string, string>;
  kept: Record<string, string>;
}

const english = load<Catalog>('../src/i18n/data/en.json');
const german = load<Catalog>('../src/i18n/data/de.json');
const { notes, kept } = load<LabelNotes>('../src/i18n/label-notes.json');
const keys = Object.keys(english);

describe('label notes', () => {
  it('note every key of en.json', () => {
    const missing = keys.filter((key) => !(key in notes));
    expect(missing, 'keys without a note').toEqual([]);
  });

  it('name no key en.json lacks', () => {
    const gone = [...Object.keys(notes), ...Object.keys(kept)]
      .filter((key) => !(key in english));
    expect(gone, 'notes for gone keys').toEqual([]);
  });

  it('say something for every key they name', () => {
    const blank = Object.entries({ ...notes, ...kept })
      .filter(([, text]) => text.trim() === '')
      .map(([key]) => key);
    expect(blank, 'blank notes or reasons').toEqual([]);
  });

  // A kept label reads the same to every reader, so the two
  // hand-written catalogs must already agree on it.
  it('keep only labels German and English write alike', () => {
    const differing = Object.keys(kept)
      .filter((key) => german[key] !== english[key]);
    expect(differing, 'kept keys written apart').toEqual([]);
  });
});
