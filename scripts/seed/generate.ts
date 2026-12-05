/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * `npm run seed` entry point. Glob every fixture YAML
 * in `fixtures/` (a file naming `extends:` takes its
 * base's fields, see fixtureSource), validate it against
 * the zod schema, download any images it references into
 * `public/fixtures/<id>/`, then write the signed artefacts
 * under `public/<id>/`.
 *
 * Idempotent, cached images stay, artefacts are
 * overwritten. Validation failure exits non-zero with
 * a precise location ("at `snapshots[2].images[1]`:
 * unknown image key 'lifestyle-c'").
 *
 * Run via `npm run seed`, which wraps this script in
 * `scripts/seed.sh` and invokes it through `tsx`.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { FixtureSchema, fixtureSource, type Fixture } from './schema.ts';
import { copyAsset, downloadImage } from './download-images.ts';
import {
  emitFixture,
  type BrandingAssets,
  type ImageMap,
} from './emit-artefacts.ts';
import { buildSnapshotSigner } from './signing.ts';
import { buildEcdsaSdIssuer } from './ecdsa-sd-signing.ts';

type AssetSource = { url: string } | { file: string };

const ROOT = join(import.meta.dirname, '..', '..');
const FIXTURES_DIR = join(ROOT, 'fixtures');
const PUBLIC_DIR = join(ROOT, 'public');

async function main(): Promise<void> {
  const entries = await readdir(FIXTURES_DIR).catch(() => [] as string[]);
  const yamlFiles = entries.filter((f) => /\.ya?ml$/.test(f));

  if (yamlFiles.length === 0) {
    console.log('No fixtures/*.yml found, nothing to seed.');
    return;
  }

  for (const file of yamlFiles) {
    console.log(`seeding ${file}`);
    const fixture = load(file);
    const images = await fetchImages(fixture);
    const branding = await fetchBranding(fixture);

    // An unsigned fixture gets no signer at all, so no
    // keys/ documents land next to its artefacts either. A
    // P-384 fixture signs its whole documents on P-384 under
    // ecdsa-jcs-2019; every other on Ed25519 under
    // eddsa-jcs-2022.
    const signer = fixture.proof_suite === 'none'
      ? undefined
      : await buildSnapshotSigner(
          PUBLIC_DIR,
          fixture.id,
          fixture.code,
          fixture.published_at,
          fixture.curve === 'P-384' ? 'P-384' : 'Ed25519',
        );
    // Only ecdsa-sd fixtures also get an issuer on their
    // curve that wraps each snapshot as a Verifiable
    // Credential.
    const ecdsaIssuer = fixture.proof_suite === 'ecdsa-sd-2023'
      ? await buildEcdsaSdIssuer(
          PUBLIC_DIR, fixture.id, fixture.code,
          fixture.published_at, fixture.issuer.did, fixture.platform.did,
          fixture.curve,
        )
      : undefined;
    const out = await emitFixture(
      fixture, images, branding, signer, ecdsaIssuer,
    );
    console.log(`  emitted ${relative(out)}`);
  }
}

function load(file: string): Fixture {
  try {
    return FixtureSchema.parse(fixtureSource(FIXTURES_DIR, file));
  } catch (err) {
    if (err instanceof z.ZodError) {
      const issues = err.issues.map((i) =>
        `  at \`${i.path.join('.')}\`: ${i.message}`).join('\n');
      console.error(`${file}: schema validation failed:\n${issues}`);
      process.exit(1);
    }
    throw err;
  }
}

async function fetchBranding(
  fixture: Fixture,
): Promise<BrandingAssets | null> {
  const b = fixture.branding;
  if (!b) return null;

  // CSS body: inline string is used verbatim; an object
  // with a `url:` triggers a fetch; an object with a
  // `file:` reads from disk. Result is what the SPA
  // injects as a <style> tag when the hosted stylesheet
  // isn't reachable.
  const cssBody = typeof b.css === 'string'
    ? b.css
    : 'url' in b.css
      ? await fetchText(b.css.url)
      : await readFile(join(ROOT, b.css.file), 'utf8');

  const icons: Array<{ size: number; url: string }> = [];

  let logoUrl: string | undefined;
  if (b.logo) {
    const r = await seedAsset(fixture.id, 'logo', b.logo, 'svg');
    logoUrl = r.path;
  }

  let faviconUrl: string | undefined;
  if (b.favicon) {
    const r = await seedAsset(fixture.id, 'favicon', b.favicon, 'ico');
    faviconUrl = r.path;
  }

  for (const icon of b.icons ?? []) {
    const r = await seedAsset(
      fixture.id, `icon-${icon.size}`, icon, 'png',
    );
    icons.push({ size: icon.size, url: r.path });
  }

  return {
    cssBody,
    ...(logoUrl ? { logoUrl } : {}),
    ...(b.logo?.width ? { logoWidth: b.logo.width } : {}),
    ...(faviconUrl ? { faviconUrl } : {}),
    icons,
  };
}

async function seedAsset(
  fixtureId: string,
  key: string,
  source: AssetSource,
  defaultExt: string,
): Promise<{ path: string }> {
  const r = 'file' in source
    ? await copyAsset({
        fixtureId, key, source: source.file, subdir: 'branding',
      })
    : await downloadImage({
        fixtureId, key, url: source.url, subdir: 'branding', defaultExt,
      });
  console.log(`  ${r.cached ? 'cached ' : 'seeded '} ${r.path}`);
  return { path: r.path };
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(
      `Failed to fetch branding CSS ${url}: ${res.status} ${res.statusText}`,
    );
  }
  return res.text();
}

async function fetchImages(fixture: Fixture): Promise<ImageMap> {
  const out: Record<string, { thumbnail: string; large: string }> = {};
  for (const [key, img] of Object.entries(fixture.images)) {
    const thumb = await downloadImage({
      fixtureId: fixture.id,
      key: `${key}-thumbnail`,
      url: img.thumbnail,
    });
    console.log(`  ${thumb.cached ? 'cached ' : 'fetched'} ${thumb.path}`);
    const large = await downloadImage({
      fixtureId: fixture.id,
      key: `${key}-large`,
      url: img.large,
    });
    console.log(`  ${large.cached ? 'cached ' : 'fetched'} ${large.path}`);
    out[key] = { thumbnail: thumb.path, large: large.path };
  }
  return out;
}

function relative(absPath: string): string {
  return absPath.startsWith(ROOT)
    ? absPath.slice(ROOT.length + 1)
    : absPath;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
