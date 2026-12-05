/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The fixture schema's publication rules: single-snapshot
 * fixtures carry exactly one snapshot and no events, and
 * an unsigned fixture (proof_suite: none) exists only in
 * that shape - an unsigned manifest set is not a
 * supported publication. A credential fixture names the
 * curve it signs on, and a fixture may copy another one
 * under its own id.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stringify } from 'yaml'
import { FixtureSchema, fixtureSource } from '../scripts/seed/schema.ts'

function snap(version: number): Record<string, unknown> {
  return {
    version,
    published_at: '2026-01-01T00:00:00Z',
    status: 'in_use',
    composition: [{ name: 'Clay', percent: 100, color: '#B4653F' }]
  }
}

function base(): Record<string, unknown> {
  return {
    schema_version: 1,
    id: 'demo-fixture',
    code: 'demo-1',
    status: 'in_use',
    published_at: '2026-01-01T00:00:00Z',
    verified: false,
    issuer: { name: 'A', did: 'did:web:a.example' },
    platform: { name: 'P', did: 'did:web:p.example' },
    available_locales: ['en'],
    product: {
      name: 'Demo',
      brand: 'A',
      description: 'D',
      compositions: [{
        key: 'material',
        title: 'Material',
        entries: [{ name: 'Clay', percent: 100, color: '#B4653F' }]
      }],
      metrics: [],
      lists: [],
      accordions: [],
      manufacturer: {
        name: 'A', street: 'S 1', city: 'C', country: 'Portugal'
      }
    },
    snapshots: [snap(1)],
    events: []
  }
}

function issuesOf(doc: Record<string, unknown>): string[] {
  const r = FixtureSchema.safeParse(doc)
  if (r.success) return []
  return r.error.issues.map((i) => i.path.join('.'))
}

describe('fixture schema: publication shapes', () => {
  it('accepts the default signed manifest fixture', () => {
    expect(issuesOf(base())).toEqual([])
  })

  it('accepts an unsigned single-snapshot fixture', () => {
    const doc = {
      ...base(), publication: 'single-snapshot', proof_suite: 'none'
    }
    expect(issuesOf(doc)).toEqual([])
  })

  it('rejects a single-snapshot fixture with two snapshots', () => {
    const doc = {
      ...base(),
      publication: 'single-snapshot',
      snapshots: [snap(1), snap(2)]
    }
    expect(issuesOf(doc)).toContain('snapshots')
  })

  it('rejects a single-snapshot fixture with events', () => {
    const doc = {
      ...base(),
      publication: 'single-snapshot',
      events: [{
        id: 'e1',
        event_type: 'published',
        occurred_at: '2026-01-01T00:00:00Z',
        actor_label: 'A'
      }]
    }
    expect(issuesOf(doc)).toContain('events')
  })

  it('rejects an unsigned manifest publication', () => {
    const doc = { ...base(), proof_suite: 'none' }
    expect(issuesOf(doc)).toContain('proof_suite')
  })
})

describe('fixture schema: the curve a fixture signs on', () => {
  it('keeps P-256 unless the fixture names a curve', () => {
    const doc = { ...base(), proof_suite: 'ecdsa-sd-2023' }
    expect(FixtureSchema.parse(doc).curve).toBe('P-256')
  })

  it('accepts P-384 on a credential fixture', () => {
    const doc = { ...base(), proof_suite: 'ecdsa-sd-2023', curve: 'P-384' }
    expect(FixtureSchema.parse(doc).curve).toBe('P-384')
  })

  it('rejects P-384 on an eddsa-jcs proof set', () => {
    expect(issuesOf({ ...base(), curve: 'P-384' })).toContain('curve')
  })

  it('rejects a curve the seed does not sign on', () => {
    const doc = { ...base(), proof_suite: 'ecdsa-sd-2023', curve: 'P-521' }
    expect(issuesOf(doc)).toContain('curve')
  })
})

describe('fixtureSource: a fixture copying another', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-fixtures-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  function write(name: string, doc: Record<string, unknown>): string {
    writeFileSync(join(dir, `${name}.yml`), stringify(doc))
    return `${name}.yml`
  }

  it('takes every field of the base and overrides its own', () => {
    write('demo-fixture', base())
    const file = write('demo-copy', {
      extends: 'demo-fixture', id: 'demo-copy', code: 'demo-2',
    })

    const fixture = FixtureSchema.parse(fixtureSource(dir, file))

    expect(fixture.id).toBe('demo-copy')
    expect(fixture.code).toBe('demo-2')
    expect(fixture.extends).toBe('demo-fixture')
    expect(fixture.product.name).toBe('Demo')
  })

  it('reads a fixture without a base as it is', () => {
    const file = write('demo-fixture', base())
    expect(fixtureSource(dir, file)).toEqual(base())
  })

  it('refuses a base that copies another itself', () => {
    write('demo-fixture', base())
    write('demo-copy', { extends: 'demo-fixture', id: 'demo-copy' })
    const file = write('demo-copy-2', {
      extends: 'demo-copy', id: 'demo-copy-2',
    })
    expect(() => fixtureSource(dir, file)).toThrow(/demo-copy/)
  })

  it('refuses a base id that is no fixture id', () => {
    const file = write('demo-up', { extends: '../demo', id: 'demo-up' })
    expect(() => fixtureSource(dir, file)).toThrow(/\.\.\/demo/)
  })
})
