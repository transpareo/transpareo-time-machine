# Dependencies

`package.json` declares no `dependencies` block: an embedder
installing this package installs nothing else. Everything the
Transpareo Time Machine needs at runtime is written in this
repo, provided by the platform (WebCrypto, the DOM, `fetch`),
or bundled into the built files by the build.

Two pieces of third-party code reach end users (see below):
noble-ed25519, vendored in-tree, and the dpp-manifest
package, installed from npm at an exact version and bundled,
which is why it is listed under `devDependencies` with the
build tools. The icon sprite additionally carries
third-party artwork (font-glyph conversions; per-set
attribution in THIRD-PARTY-LICENSES.md). Every other package
is a build- or test-time tool.

Each entry below states why the dependency exists and what
removing it would cost. If a dependency cannot answer "what
breaks if this is gone", it should not be here.

## Vendored runtime code (ships to users)

### noble-ed25519 (`src/crypto/ed25519.ts`)

- **What:** noble-ed25519 v3.1.0, copied verbatim from the
  npm package (paulmillr/noble-ed25519). Kept byte-for-byte
  so it stays auditable against upstream.
- **License:** MIT, *not* GPL-3.0 like the rest of this
  repo. The file header keeps the `/*! ... */` banner, the
  build re-applies it to the emitted chunk, and the full
  license text ships in THIRD-PARTY-LICENSES.md.
- **Why vendored, not installed:** it is the pure-JS Ed25519
  verify fallback for browsers without native WebCrypto
  Ed25519. It is lazily imported, so engines with native
  support never download it. Vendoring keeps the supply chain
  inert (no install-time fetch of crypto code) and the audit
  surface fixed to one reviewed version.
- **Cost of removal:** signature verification would fail on
  browsers lacking native Ed25519, silently downgrading the
  passport's authenticity guarantees.

## Bundled runtime code (ships to users)

### dpp-manifest

- **What:** the reference implementation of the DPP Manifest
  format (https://w3id.org/dpp-manifest/v1), pinned at
  exactly 0.10.0. Transpareo AG publishes it, open source.
- **License:** Apache-2.0; its license text and NOTICE ship
  in THIRD-PARTY-LICENSES.md.
- **Used by:** `src/dpp-manifest-reader.ts` (strict I-JSON
  parsing, validation, the current version and the by-date
  lookup), `src/host.ts` (each version's SHA-384 digest,
  checked before its bytes are decoded),
  `src/crypto/manifest-proof.ts` (the ecdsa-jcs-2019 proof
  and its binding to the signer) and the JCS proof suites
  (`canonicalize`, RFC 8785). The reader and the proof check
  load as chunks of their own, so the `<dpp-verifier>`
  widget never downloads them.
- **Why installed from npm:** it is the format's own
  implementation, run against the format's own test vectors
  (`tests/dpp-manifest-*.spec.ts`, `tests/jcs.spec.ts`), so
  the renderer reads a manifest exactly as the specification
  and every other reader do. The exact pin and the lockfile
  integrity hash fix the audited version.
- **Cost of removal:** no DPP Manifest could be read, and the
  JCS suites would need a canonicalizer of their own again.

## Specifications implemented in-house

One piece of the proof flow implements a public
specification in this repo:

- `src/crypto/multibase.ts` implements multibase base58btc
  (the `z`-prefix variant of the IETF multiformats draft,
  Bitcoin alphabet, no checksum), used for Multikey public
  keys and `proofValue` strings.

## Build & bundling

### vite

- **What:** dev server and production bundler.
- **Used by:** `npm run dev`, `npm run build`,
  `npm run build:embed`, `npm run preview`.
- **Cost of removal:** no bundle output; the lib, verifier,
  and embed entry points could not be produced.

### terser

- **What:** the minifier the embed build runs its output
  through (`vite.embed.config.ts`, `build.minify`).
- **Why:** Vite's built-in esbuild minifier leaves the
  whitespace in an ES library build on purpose, so a
  consuming bundler can still read the output. The embed
  files have no bundler downstream: a script tag hands them
  to the visitor as they are, and the whitespace was a fifth
  of the main file. Terser takes the lib-mode rule out of
  the picture.
- **Cost of removal:** the embed bundles grow by roughly
  9 KiB before compression; nothing breaks.

### sass

- **What:** Dart Sass compiler for the SCSS in `src/styles/`.
- **Used by:** Vite's SCSS pipeline at build time.
- **Cost of removal:** component styles would not compile.

### typescript

- **What:** the compiler behind `npm run check` (three
  `tsc` project configs) and the type layer the bundle is
  authored in.
- **Cost of removal:** no type-check gate; build authored in
  untyped JS.

### tsx

- **What:** TypeScript script runner used outside the Vite
  build.
- **Used by:** the seed pipeline (`scripts/seed/*`), fixture
  validation (`check:fixtures`), SRI emission (`emit:sri`),
  and the bundle-size gate (`check:bundle-size`).
- **Cost of removal:** the build/CI helper scripts could not
  run without a separate transpile step.

## Fixtures & data

### zod

- **What:** schema validation for `fixtures/*.yml`.
- **Used by:** `scripts/seed/schema.ts`,
  `scripts/seed/validate.ts`, `scripts/seed/generate.ts`
  (the `check:fixtures` gate).
- **Cost of removal:** fixture schema regressions would only
  surface as downstream build or runtime failures, not at the
  validation gate.

### yaml

- **What:** parses the human-authored `fixtures/*.yml` into
  the objects the seed pipeline validates and emits.
- **Used by:** `scripts/seed/validate.ts`,
  `scripts/seed/generate.ts`.
- **Cost of removal:** fixtures could not be read; the seed
  step would not run.

## Linting

### eslint, @eslint/js, typescript-eslint

- **What:** the lint stack behind `npm run lint` (`eslint .`).
  `@eslint/js` and `typescript-eslint` provide the JS and
  TypeScript rule sets and the flat-config presets.
- **Cost of removal:** no lint gate; style and correctness
  rules would go unenforced in CI.

## Testing

### vitest

- **What:** the unit/integration test runner.
- **Used by:** `npm test` and `npm run test:watch`; covers
  everything under `tests/` except `a11y.spec.ts`.
- **Cost of removal:** the bulk of the suite (crypto, verify,
  signals, parsing, URL safety) would not run.

### happy-dom

- **What:** a lightweight DOM implementation for tests.
- **Used by:** DOM-dependent unit specs that opt in per
  file via `// @vitest-environment happy-dom` (the
  `html\`\`` template-engine spec); everything else keeps
  the plain `node` environment.
- **Cost of removal:** the reactive template engine, the
  core of every declarative component, would only be
  exercised indirectly through Playwright.

### @playwright/test

- **What:** the browser-driving test framework.
- **Used by:** the WCAG gate `tests/a11y.spec.ts` via
  `npm run browser` (release-only; see `ci.yml` for why it is
  kept out of per-PR CI).
- **Cost of removal:** no rendered Transpareo Time Machine
  test harness.

### @axe-core/playwright

- **What:** axe-core bound to the Playwright page, used to
  assert no WCAG 2.2 AA violations on the rendered demo.
- **Used by:** `tests/a11y.spec.ts`.
- **Cost of removal:** the accessibility gate would lose its
  automated check.

## Types

### @types/node

- **What:** Node type definitions for the build/seed scripts
  and config files that run under Node, not the browser.
- **Cost of removal:** `tsc -p tsconfig.node.json` would not
  type-check the script and config layer.
