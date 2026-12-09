/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Bundle-size gate. Reads the lib + embed build outputs
 * and asserts each is under its gzipped budget. Fails
 * the process (exit 1) if any output exceeds, or if any
 * expected output is missing (so a forgotten build step
 * trips CI instead of silently passing).
 *
 * Budgets are quoted as gzipped because that's what
 * actually crosses the wire; the raw byte count is
 * mostly a curiosity. CI invokes this after both
 * `npm run build` and `npm run build:embed`.
 */
import { readFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { dirname, join, resolve } from 'node:path'

interface Budget {
  readonly file: string
  readonly maxGzipBytes: number

  // Build output directory the file lives in. The lib
  // build emits to dist/, the embed build to
  // dist-embed/; both feed the same budget gate so a
  // forgotten build step trips a missing-file failure
  // instead of a silently-skipped check.
  readonly dir: 'dist' | 'dist-embed'
}

// The lib + embed floors include the bundled inline
// functional icon sprite, the element-config parser, and
// the two-cryptosuite verifier (eddsa-jcs + the ecdsa-sd
// selective-disclosure path with its cached JSON-LD
// contexts); the embed entry also inlines app.css. The gate
// catches a bundle that grows by a chunk nobody meant to
// ship. Raise it when a deliberate feature earns the bytes,
// and say so.
const BUDGETS: ReadonlyArray<Budget> = [
  // 79 KB since the renderer reads DPP Manifests: each
  // version's bytes checked against its digest before they
  // are decoded, the caches keyed by entry, the boot that
  // loads the reader beside the manifest, the chip naming
  // the platform only where the identity tier earned it, and
  // the manifest signature bound to platform.did. The reader
  // and the package code under it (validation, the by-date
  // rule, the proof check) load as chunks of their own and
  // stay out of this count. 77 KB came when the
  // selective-disclosure credential verified on P-384 beside
  // P-256: hashes, labels and the key pairing by curve, and
  // the dispatch that judges each proof by its own suite and
  // lists an unknown one as not checked, with room for the
  // ecdsa-jcs-2019 suite. 76 KB came
  // when every pinned file listed under Downloads: the
  // row visibility the property list and Downloads share,
  // the file tiles with their jump to the file, and the page
  // glyph naming each file's extension. 75 KB came when the
  // canonicalizer read a node keyword beside its alias as
  // the issuer does: a second @id throws, a second @type adds
  // its types and their scoped contexts.
  // 74 KB came with the asset host and pinned keys: the
  // root-path resolver, the revocation default and the key
  // selection both cryptosuites share. It went to 73 KB for
  // model and lot passports: the walk-up band, the
  // unit-passport line, their labels and four context terms.
  { file: 'transpareo-time-machine.js', maxGzipBytes: 79 * 1024, dir: 'dist' },
  // 38 KB since the same DPP Manifest boot and checks, which
  // the widget's shared chunk carries, and the canonicalizer
  // that refuses a lone surrogate. 36 KB came with the same
  // P-384 credential path and per-proof dispatch, with the
  // same room for ecdsa-jcs-2019. 35 KB
  // came when the canonicalizer read every key of a context
  // map as JSON-LD does or rejected it: protected terms,
  // containers, the order inside one map. 34 KB came
  // when passports led with the W3C credentials context: its
  // full copy, which the verifier needs to read the envelope
  // and proof terms the way the publisher signed them. 33 KB
  // came when a DID document could withdraw a key:
  // the `revoked` and `assertionMethod` checks. 32 KB came with
  // the key selection above (the bundled English catalog and
  // the Transpareo context ride every entry whole), 31 KB
  // with the withdrawal sentences.
  { file: 'dpp-verifier.js', maxGzipBytes: 38 * 1024, dir: 'dist' },
  // 77 KB since the same DPP Manifest boot and checks. 75 KB
  // came with the P-384 credential path and the per-proof
  // dispatch, which the embed entry carries as well, with the
  // same room for ecdsa-jcs-2019. 74 KB came when the
  // timeline showed the brand's event note: its read and the
  // card body clamping summary and note together. 73 KB came
  // with the same Downloads rework, whose stylesheet the embed
  // entry inlines as well.
  { file: 'embed.js', maxGzipBytes: 77 * 1024, dir: 'dist-embed' },
]

// Vite's lib mode emits entry + chunks; when two entry
// points share modules, the entry file degenerates into
// a re-export stub and the real code lives in a sibling
// chunk under locales/. The budget is what the embedder
// actually downloads, so we resolve the entry + every
// chunk it pulls in transitively and measure the
// concatenated gzipped bytes.
async function bytesForEntry(entryPath: string): Promise<Buffer> {
  const seen = new Set<string>()
  const parts: Buffer[] = []
  await walk(entryPath)
  return Buffer.concat(parts)

  async function walk(p: string): Promise<void> {
    const abs = resolve(p)
    if (seen.has(abs)) return
    seen.add(abs)
    const bytes = await readFile(abs)
    parts.push(bytes)
    const text = bytes.toString('utf8')

    // Matches `from "x"` and the static `import "x"` form,
    // with or without the space a minifier drops (the embed
    // build writes `from"./x.js"`). Dynamic `import("x")` is
    // intentionally NOT followed: those chunks (the
    // per-locale label files) load on demand, and a visitor
    // fetches the entry plus a single locale, not all of
    // them. Counting every locale here would inflate the
    // budget far past what is downloaded.
    const re = /\b(?:from|import)\s*["']([^"']+)["']/g
    let m
    while ((m = re.exec(text)) != null) {
      const spec = m[1]
      if (!spec.startsWith('.') && !spec.startsWith('/')) continue
      await walk(join(dirname(abs), spec))
    }
  }
}

async function main(): Promise<void> {
  let failed = false
  for (const b of BUDGETS) {
    const path = join(process.cwd(), b.dir, b.file)
    let bytes: Buffer
    try {
      bytes = await bytesForEntry(path)
    } catch (err) {
      console.error(`[budget] ${b.file}: missing in ${b.dir}/ (${err})`)
      failed = true
      continue
    }
    const gz = gzipSync(bytes).byteLength
    const pad = (n: number): string => (n / 1024).toFixed(2).padStart(7)
    const status = gz <= b.maxGzipBytes ? 'ok ' : 'FAIL'
    console.log(
      `[budget] ${status} ${b.file.padEnd(32)}`
      + ` gzip ${pad(gz)} KB / ${pad(b.maxGzipBytes)} KB`,
    )
    if (gz > b.maxGzipBytes) failed = true
  }
  if (failed) process.exit(1)
}

void main()
