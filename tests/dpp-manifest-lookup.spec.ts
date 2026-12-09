/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Which version applied on a date, under a DPP Manifest. The
 * renderer asks the package's by-date rule, so every lookup
 * vector the package ships holds here too: a version found
 * is shown, an open answer shows its latest candidate, and
 * no answer leaves the choice to the timeline.
 *
 * An event that published nothing shows the version the rule
 * finds at its date, before the timeline's own walk back.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { parseQuery } from 'dpp-manifest'
import { readDppManifest, versionOn } from '@/dpp-manifest-reader'
import * as host from '@/host'
import {
  activeVersionNumber, focusedEventId, timelineFeed, timelineState
} from '@/state'
import type { EpcisDocument } from '@/epcis'

// The package root, above dist/core/index.js.
const PACKAGE = join(
  dirname(createRequire(import.meta.url).resolve('dpp-manifest')), '../..'
)

interface LookupCase {
  readonly id: string
  readonly op: string
  readonly file: string
  readonly query: string
  readonly expected: {
    readonly status?: string
    readonly entry?: string
    readonly candidates?: ReadonlyArray<string>
  }
}

const CASES = (JSON.parse(
  readFileSync(join(PACKAGE, 'vectors/cases.json'), 'utf8')
) as { cases: LookupCase[] }).cases
  .filter((c) => c.op === 'lookup' && c.expected.status)

function bytesOf(file: string): Uint8Array {
  return readFileSync(join(PACKAGE, file))
}

describe('versionOn, on the package lookup vectors', () => {
  it.each(CASES.map((c) => [c.id, c] as const))('%s', (_id, c) => {
    const model = readDppManifest(bytesOf(c.file))
    const ids = model.versions.map((v) => v.id)
    const named = c.expected.entry ?? c.expected.candidates?.at(-1)
    const expected = named === undefined ? undefined : ids.indexOf(named) + 1

    expect(versionOn(model, parseQuery(c.query) as number)).toBe(expected)
  })

  it('answers nothing for a manifest of the older format', () => {
    const model = readDppManifest(bytesOf(CASES[0].file))
    const older = { ...model, document: undefined, format: undefined }

    expect(versionOn(older, Date.parse('2027-05-01T00:00:00Z'))).
      toBeUndefined()
  })
})

describe('the version an event shows, under a DPP Manifest', () => {
  // manifest-a: a1 from 2027-01-10, then a2 and a3 from
  // 2027-03-01, which the rule leaves open between them.
  const FILE = 'vectors/lookup/manifest-a.json'

  function inspection(id: string, at: string): Record<string, unknown> {
    return {
      type: 'ObjectEvent', eventTime: at,
      'transpareo:dppEventId': id, 'transpareo:eventType': 'inspection'
    }
  }

  // A boot loads the reader beside the manifest; this case
  // sets the model directly, so it loads the reader itself.
  beforeEach(async () => {
    await host.loadDppManifestReader()
    const model = readDppManifest(bytesOf(FILE))
    host.manifest.set(model)
    host.currentVersion.set(model.currentVersion)
    timelineFeed.set({
      epcisBody: {
        eventList: [
          inspection('insp-jan', '2027-02-01T00:00:00Z'),
          inspection('insp-before', '2026-12-01T00:00:00Z')
        ]
      }
    } as unknown as EpcisDocument)
    timelineState.set('expanded')
  })

  afterEach(() => {
    host.manifest.set(null)
    focusedEventId.set(null)
  })

  it('shows the version the by-date rule finds at the event', () => {
    focusedEventId.set('insp-jan')

    expect(activeVersionNumber()).toBe(1)
  })

  it('falls back to the latest where no version applied yet', () => {
    focusedEventId.set('insp-before')

    expect(activeVersionNumber()).toBe(host.currentVersion.peek())
  })
})
