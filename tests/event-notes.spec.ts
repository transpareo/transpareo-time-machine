// @vitest-environment happy-dom
/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The brand's note on an event. The public events file
 * carries it under `schema:description`, one schema.org text
 * per language the note was written or translated in; files
 * signed before carry a JSON-LD language array, and stay
 * published. The renderer folds either to the reader's
 * language with the usual fallback; the timeline card keeps
 * the event's summary line and shows the note below it, and
 * the event modal shows it under its own heading.
 */

import { describe, it, expect, afterEach } from 'vitest'
import { events, focusedEventId, timelineFeed, timelineState } from '@/state'
import { locale } from '@/i18n'
import { eventModalEventId } from '@/components/dpp-event-modal'
import '@/components/timeline'
import type { EpcisDocument } from '@/epcis'

const DE = 'Erste Kundenaktivierung erfasst.'
const EN = 'First customer activation recorded.'

const NOTE = [
  { 'schema:inLanguage': 'de', 'schema:text': DE },
  { 'schema:inLanguage': 'en', 'schema:text': EN }
]

const LANGUAGE_ARRAY = [
  { '@value': DE, '@language': 'de' },
  { '@value': EN, '@language': 'en' }
]

function feedWith(extensions: Record<string, unknown>): EpcisDocument {
  return {
    type: 'EPCISDocument',
    epcisBody: {
      eventList: [{
        type: 'ObjectEvent',
        eventID: 'urn:uuid:e1',
        eventTime: '2026-09-21T08:00:00Z',
        eventTimeZoneOffset: '+00:00',
        action: 'OBSERVE',
        epcList: [],
        'transpareo:dppEventId': 'e1',
        'transpareo:eventType': 'lifecycle_transition',
        'transpareo:statusFrom': 'placed_on_market',
        'transpareo:statusTo': 'in_use',
        'transpareo:versionNumber': '3',
        ...extensions
      }]
    }
  } as unknown as EpcisDocument
}

function parsed(extensions: Record<string, unknown>): unknown {
  timelineFeed.set(feedWith(extensions))
  return events()[0]?.description
}

function mount(
  state: 'expanded' | 'full',
  extensions: Record<string, unknown>,
): HTMLElement {
  document.body.replaceChildren()
  timelineFeed.set(feedWith(extensions))
  focusedEventId.set('e1')
  timelineState.set(state)
  const timeline = document.createElement('dpp-timeline')
  document.body.append(timeline)
  return timeline
}

// The note as the event modal shows it to a reader in the
// locale given.
function modalNote(reader: string, note: unknown): Element | null {
  locale.set(reader)
  timelineFeed.set(feedWith({ 'schema:description': note }))
  document.body.append(document.createElement('dpp-event-modal'))
  eventModalEventId.set('e1')
  return document.querySelector('.event-modal-description')
}

afterEach(() => {
  document.body.replaceChildren()
  eventModalEventId.set(null)
  focusedEventId.set(null)
  timelineState.set('hidden')
  timelineFeed.set(null)
  locale.set('en')
})

describe('the note on the wire', () => {
  const MAP = { de: DE, en: EN }

  it('folds the texts in their languages to a locale map', () => {
    expect(parsed({ 'schema:description': NOTE })).toEqual(MAP)
  })

  it('folds the language array of files signed before', () => {
    expect(parsed({ 'schema:description': LANGUAGE_ARRAY })).toEqual(MAP)
  })

  it('keeps the languages in the order the file gives', () => {
    const note = parsed({ 'schema:description': NOTE })
    expect(Object.keys(note as object)).toEqual(['de', 'en'])
  })

  it('reads a note without a language as it stands', () => {
    expect(parsed({ 'schema:description': 'Batch released.' }))
      .toBe('Batch released.')
  })

  // The v1 term names a passport's own text; the platform
  // never writes it on an event.
  it('reads no note from the passport term', () => {
    expect(parsed({ 'transpareo:description': 'Old note' })).toBeUndefined()
  })

  it.each([
    ['a number', 3],
    ['an empty text', ''],
    ['an empty list', []],
    ['a locale map', { de: 'Erste Charge' }],
    ['a text with no language', [{ '@value': 'x' }]],
    ['a schema.org text with no language', [{ 'schema:text': 'x' }]],
    ['a language with no text', [{ 'schema:inLanguage': 'de' }]],
    ['one bad entry among good ones', [NOTE[0], { 'schema:text': 'x' }]]
  ])('drops %s', (_name, note) => {
    expect(parsed({ 'schema:description': note })).toBeUndefined()
  })
})

describe.each(['expanded', 'full'] as const)('the %s card', (state) => {
  const body = (root: HTMLElement): string[] => [
    ...root.querySelectorAll('.event-summary, .event-note')
  ].map((p) => `${p.className}: ${p.textContent}`)

  it('shows the summary, then the note', () => {
    const lines = body(mount(state, { 'schema:description': NOTE }))
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatch(/event-summary: .*new lifecycle stage: in use/)
    expect(lines[1]).toMatch(/event-note: First customer activation/)
  })

  it('shows a note of a file signed before', () => {
    const lines = body(mount(state, { 'schema:description': LANGUAGE_ARRAY }))
    expect(lines[1]).toMatch(/event-note: First customer activation/)
  })

  it('sets the new stage in bold', () => {
    const summary = mount(state, {}).querySelector('.event-summary')
    expect(summary?.querySelector('strong')?.textContent).toBe('in use')
    expect(summary?.textContent)
      .toBe('The product moved to a new lifecycle stage: in use')
  })

  it('names the language of a note it fell back to', () => {
    const de = [NOTE[0]]
    const note = mount(state, { 'schema:description': de })
      .querySelector('.event-note')
    expect(note?.getAttribute('lang')).toBe('de')
  })

  it('shows the summary alone without a note', () => {
    const lines = body(mount(state, {}))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^.*event-summary: /)
  })

  it('shows the note alone when the stage has no summary', () => {
    const timeline = mount(state, {
      'transpareo:statusTo': 'retired',
      'schema:description': NOTE
    })
    expect(body(timeline)).toEqual([
      expect.stringMatching(/event-note: First customer activation/)
    ])
  })
})

describe('the event modal', () => {
  it('shows the note in the reader language', () => {
    const note = modalNote('en', NOTE)
    expect(note?.textContent).toBe(EN)
    expect(note?.hasAttribute('lang')).toBe(false)
  })

  it('shows English to a reader in a missing language', () => {
    const note = modalNote('fr', NOTE)
    expect(note?.textContent).toBe(EN)
    expect(note?.getAttribute('lang')).toBe('en')
  })

  it('shows the first language when English is missing too', () => {
    const italian = { 'schema:inLanguage': 'it', 'schema:text': 'Prima.' }
    const note = modalNote('fr', [NOTE[0], italian])
    expect(note?.textContent).toBe(DE)
    expect(note?.getAttribute('lang')).toBe('de')
  })
})
