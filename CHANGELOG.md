# Changelog

All notable changes to this project are documented in
this file.

The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.32.0] - 2026-12-09

### Added

- The renderer reads DPP Manifests
  (https://w3id.org/dpp-manifest/v1) through the
  `dpp-manifest` package, pinned at 0.10.0: strict I-JSON,
  the specification's rules, each version's bytes checked
  against its SHA-384 digest before they are decoded, the
  current version and the version on an event's date by the
  package's lookup, and the `ecdsa-jcs-2019` proof bound to
  its signer. A manifest of another edition fails the boot
  with a message naming it. Versions are numbered by their
  ids where those are version numbers, as the platform
  writes them, and the operator preview's unsigned draft
  opens as the current version. Transpareo's own fields
  come from the extension
  `https://transpareo.com/vocab/dpp-manifest/v1`.
  The reader loads as a chunk of
  its own beside the boot fetch. The manifest the platform
  published before keeps reading as it does. The
  `<dpp-verifier>` widget names a DPP Manifest as a format
  it does not check yet.

### Changed

- JCS canonicalization (RFC 8785) comes from the
  `dpp-manifest` package. It refuses a member set to
  undefined and a string with a lone surrogate.

### Security

- The manifest signature must come from a key under the
  manifest's `platform.did`. A proof whose
  `verificationMethod` names another DID fails before any
  key document is read, also where a pinned key would
  verify it, in the renderer and in the `<dpp-verifier>`
  widget.
- The verification chip reads "Verified by {platform}" only
  where the identity tier earned the name: a pinned key, or
  signing keys served from the domain the platform's
  `did:web` declares. Otherwise it reads "Verified".

## [2.31.0] - 2026-12-07

### Added

- The renderer and the `<dpp-verifier>` widget verify
  passports signed on P-384 beside P-256: `ecdsa-sd-2023`
  credentials on either curve, and whole-document proofs
  (the manifest, the events document, the live data, a
  snapshot proof set) in `ecdsa-jcs-2019` on either curve
  beside `eddsa-jcs-2022` on Ed25519. Curve and hash come
  from the key a proof is checked against. Each proof is
  judged by its own suite: every proof in a suite the build
  ships must verify, and a proof in any other suite is
  listed as not checked and counts neither way, so a proof
  added later in a new suite leaves the verdict as it was.
  A whole-document `signature` may hold an array of proofs.
  A passport on P-256 or Ed25519 shows the same green
  result as one on P-384. The proof modal names the suite
  and the curve of each proof's key, shows every proof of a
  signature, and marks a proof in an unknown suite as not
  checked. `npm run seed` also signs the Volturra passport
  on P-384 (`SEED=volturra-pulse-2000-p384`).

### Changed

- The renderer reads the events file in the shape the
  platform writes next, and keeps reading every shape
  already signed. An event's note comes as schema.org
  texts in their languages (`schema:inLanguage`,
  `schema:text`) or as the JSON-LD language array of
  earlier files, and shows in the reader's language, else
  English, else the first language given. An event's
  version number comes as a string of digits or a JSON
  number, and either opens the version the event
  published. Each event's own signature, under
  `transpareo:signature` or in an earlier file's `proof`
  array, stays in the raw record; the document's
  signature covers it. The seeded feeds are written in the
  new shape.
- Labels that carry a count read one wording for every
  number, in all 40 languages: the proof modal's headline
  (`Verified versions: 3`), its version line
  (`Signed version 3 of 5`), the key count under the
  version checks, the verify-all button
  (`Verify all versions (24)`) and the verifier's partial
  verdict set the number where no word agrees with it. The
  catalogs drop `cryptoProof.snapshotsVerifiedPlural` and
  `cryptoProof.versionsCheck.summary.one`.
- The key count under the version checks names the
  platform as it names the issuer, by its role with the
  name in brackets: `Keys of the platform (Transpareo): 2.`
  (was `Keys of Transpareo: 2.`). No translation then hangs
  an ending on the name.

### Fixed

- A sentence prints one period where the value set into it
  ends in one already. The withdrawal sentence of a voided
  passport in Bulgarian, Macedonian, Russian and Ukrainian
  printed two after the date (`5 декабря 2026 г..`). A date
  shown on its own keeps its period.

## [2.30.0] - 2026-11-15

### Changed

- The staff bar takes its wording from the back office. The
  record under `transpareo:passport-admin` is now JSON:
  `url`, the back office page with `{code}` where the
  passport's code goes, and `label`, the link text in the
  operator's language. The renderer ships no wording for
  the bar. A back office that still stores a bare address
  draws no bar until it writes the record; see "The staff
  bar" in the README.

## [2.29.0] - 2026-11-15

### Added

- The timeline shows the brand's note on an event. The
  events file carries it under `schema:description` as a
  JSON-LD language array, and the renderer picks the
  reader's language with the same fallback as product
  texts. The card keeps the event's summary line, so a
  lifecycle event still names its new stage, and the note
  follows it on its own line, a little apart, in the
  smaller muted type of the product's meta line; where the
  card has no actor line, the text takes that line too,
  and a longer note ends in an ellipsis. The event dialog
  shows the note whole under its own heading.
- `npm run seed` writes each fixture event's note into the
  events file the same way.

### Changed

- A lifecycle event's summary line sets the new stage in
  bold: "The product moved to a new lifecycle stage:
  **in use**".

### Removed

- The renderer reads no event note from
  `transpareo:description`. That v1 term names a
  passport's own text, and the platform writes no event
  note under it.

## [2.28.1] - 2026-11-15

### Changed

- The heading over an event's JSON in the event modal is
  now "EPCIS document" (was "Raw data"), in every locale.
  It names what the block, copy and download hold: a
  standalone EPCIS 2.0 document.

## [2.28.0] - 2026-11-14

### Changed

- A voided or superseded passport marks that event on the
  timeline in the withdrawal band's ink: the dot and the
  event pill take the timeline's text colour (the card's
  `--font-color` unless `--timeline-card-text` is set), and
  the pill text takes its ground. Voided events used the
  verification red, which reads as a failed proof beside a
  passport that verifies.

## [2.27.1] - 2026-11-14

### Fixed

- 2.27.0 was tagged and never published: its release run
  stopped because the browser suite collected a unit spec
  whose file name ended in a browser spec's name. The
  browser suite now matches whole file names, and this
  release carries the 2.27.0 changes.
- `npm run release` seeds and runs the browser suite on
  Chromium before it bumps the version, and stops while a
  server holds the suite's ports (5173, 5175), since a dev
  server started before the seed serves stale fixtures.

## [2.27.0] - 2026-11-14

### Added

- The component drawer shows a property's icon before its
  label, looked up by the property's `key` in the
  publisher's `icon-map-src` table like a passport row's.
  A key the map does not name shows no icon, as before.

## [2.26.0] - 2026-11-12

### Changed

- A passport's files sit at its end in one card, titled
  Documents in every language (Dokumente in German), since its
  rows are documents that open in a new tab. Each property
  naming files gets a group there, headed by its name, in the
  order of the passport's properties, listing its files and
  web addresses in the publisher's order; the passport's own
  documents follow last. Such a property leaves the tiles and
  the property list, and the download icon that scrolled to
  its file is gone.
- A file's row sets its title a size smaller, keeps a title
  running over several lines and its details clear of the page
  beside it, and labels the details in italic. On a narrow
  card the type tag moves under the title.
- The page beside a file names its extension in the link
  colour, centred on the page. The common four-letter types
  read in their three-letter form (XLSX as XLS, JPEG as JPG);
  any other longer one stacks in two rows.
- Accordion headers show their icons in the text colour.

### Added

- A property's value may list several Links. One naming web
  addresses alone keeps its place in the property list, its
  addresses beside its name.

### Removed

- The Expired tag beside a document's validity date; the date
  shows alone.

## [2.25.1] - 2026-11-12

### Fixed

- Turning the fullscreen viewer's pictures with the arrow
  keys leaves its close button without a focus ring: the
  viewer takes focus itself as it opens. Tab still reaches
  the close button, ringed as before.
- 2.25.0 was tagged but never published: its release build
  ran past the bundle-size budget. The budget now makes room
  for the Downloads rework, and this release carries the
  changes listed under 2.25.0.

## [2.25.0] - 2026-11-12

### Changed

- Every file a passport pins is listed under Downloads,
  including those a property points at. Such a property keeps
  its place on the card, as a tile naming the file's type, or
  as a row when it carries a namespace or comes with the
  login-gated rows, with a small download icon before its name
  that scrolls to the file.
- Each file under Downloads leads with a page showing its
  extension, such as PDF or XLSX. The download arrow moves to
  the section's heading.
- A document's type shows as a filled tag opposite its link,
  and the issuer, number and validity sit close beneath the
  link.
- The component drawer turns a small spinner beside its
  loading message while the component's library data is on
  its way.

### Fixed

- A link in a signed-in reader's login-gated rows whose
  address is a root path, the way a publisher names a
  restricted document (`/api/dpps/<code>/files/<digest>.pdf`),
  opens on the host those rows came from, the publisher's
  own, where the reader's session lives. The browser read
  such a path against the page embedding the passport, which
  may sit on another host, so the document did not open.
  Absolute addresses and public documents open as before.

## [2.24.4] - 2026-11-08

### Fixed

- A passport that asserts one statement twice verifies: a
  repeated value or type, `type` beside `@type` with the
  same value, one node `@id` written in two places, or one
  value written two ways. RDF holds a set and the issuer
  signs each statement once, while the canonicalizer counted
  every occurrence, so such a passport failed verification.
  A derived view that restates a signature for a repeated
  statement now fails, as it does in the issuer's verifier.
- The Volturra demo passport keeps its two carbon footprint
  rows apart. The seed named a row by its propertyID with
  punctuation folded, so `carbon_footprint` (the total) and
  `carbon-footprint` (the per-stage breakdown) shared one
  `@id`, a JSON-LD reader took them as one property with two
  names and every value, and the platform's issuer refuses
  such a credential. Rows of one list that land on one `@id`
  take their position as a suffix, as in the platform's
  credentials.

## [2.24.3] - 2026-11-07

### Fixed

- The `<dpp-verifier>` widget holds the current version's
  snapshot to the manifest's `hashValue` for it, as the
  verification chip does. A manifest whose snapshot URL
  served another validly signed passport, or another
  publish of the same version, read authentic in the widget
  and failed on the chip; the widget now answers "Version
  history chain is broken".
- The `<dpp-verifier>` widget fails an `eddsa-jcs-2022`
  snapshot whose proofs all verify under one key, as the
  verification chip does. It passed any set whose every
  proof verified, so a snapshot carrying the issuer's proof
  alone, or the platform's alone, read authentic in the
  widget and failed on the chip; the widget now answers
  "Signed by only one of the two parties". A set with any
  proof that does not verify still fails, and an
  `ecdsa-sd-2023` credential is judged as before: authentic
  when every proof it carries verifies.
- A passport whose `@context` names a context the renderer
  does not bundle, or carries a `@context` on a node inside
  the document, fails verification. The canonicalizer read
  either as absent, so such a passport verified while a
  JSON-LD processor took terms from the extra context. The
  bundle holds the five contexts the platform signs under,
  and passports naming those verify as before.
- A passport whose `@context` holds a map using a JSON-LD
  feature the canonicalizer does not implement fails
  verification: a map keyword such as `@base`, `@import`,
  `@language` or `@propagate`, a term entry such as
  `@reverse` or `@prefix`, a value under a term with a
  list, graph, index or map container or of type `@json`,
  a change to a term an earlier context protects, or a
  term naming a prefix defined further down its own map.
  The canonicalizer skipped each of these, so such a
  passport verified while a JSON-LD processor read other
  statements from the same bytes. `@vocab: null` now
  clears the vocabulary and a term's datatype is fixed
  where the term is defined, as JSON-LD reads both.
  Passports signed under the five bundled contexts verify
  as before. The verifier entry's size budget goes from 34
  to 35 KB for these checks.
- A passport holding a value the canonicalizer read
  differently from the issuer's JSON-LD processor fails
  verification: a value object with neither or both of
  `@type` and `@language`, another key, or `@type: @json`;
  a JSON number with a fraction, of magnitude 2^53 or more,
  or typed `xsd:double`; a relative or blank-node IRI, or
  one holding a space, `>` or another character N-Quads
  escapes; a malformed language tag; a context term written
  as an IRI that maps to another. The canonicalizer gave a
  bare value object its term's datatype, wrote `2.5` where
  the issuer writes `2.5E0`, and wrote IRIs and language
  tags into its statements as they stood, so an `@id` could
  spell out a further statement and a hash over the joined
  statements could not tell the two documents apart.
  Passports signed under the five bundled contexts verify
  as before.
- A `__proto__` key in a passport reads as a term, as a
  JSON-LD processor reads it. The canonicalizer dropped the
  key and its value from its statements, so a passport
  carrying one its signature left out verified.
- A passport with a backspace, a form feed, another control
  character, DEL, U+FFFE or U+FFFF in a text value verifies.
  The issuer writes these escaped in its canonical
  statements (`\b`, `\f`, `\u0001`) and the canonicalizer
  wrote them as they stood, so such a passport failed
  verification. A lone surrogate is written escaped too: the
  canonicalizer read it as U+FFFD, so it could stand in for
  a signed U+FFFD.
- A passport node holding `@id` twice, as the keyword and
  through an alias such as `id`, fails verification, as a
  JSON-LD processor aborts on it. A node holding `@type`
  both ways reads the types of both, and their type-scoped
  contexts apply in the issuer's order. The canonicalizer
  read only the later of the two keys, so an `@id` or
  `@type` placed before the signed alias stood outside the
  signature while the passport verified. Passports signed
  under the five bundled contexts verify as before. The
  renderer entry's size budget goes from 74 to 75 KB for
  these checks.
- A passport with two statements that first differ at a
  character above U+FFFF, such as an emoji, against one from
  U+E000 to U+FFFF, such as a fullwidth form, verifies.
  RDFC-1.0 and the issuer sort statements by Unicode code
  point, and the canonicalizer sorted by UTF-16 code unit,
  which orders the two the other way round, so such a
  passport failed verification. The lines a blank node is
  hashed over and the type names whose contexts apply sort
  the same way now.
- Login-gated rows render only from a credential naming the
  passport on the page: its page (`@id`), its issuer by DID
  and its version must match the version's public snapshot.
  The credential also clears the snapshot's own gates: on a
  build that pins keys, a verified proof under each pinned
  set, and no rows while the pinned platform key is revoked
  or its revocation list unreachable. An endpoint on the
  passport's site that answered with another passport's
  credential, or with one signed under any key a did:web
  document named, merged its rows into the page. A failing
  credential shows the retry affordance, as a failed proof
  does. The request waits for the version's snapshot and the
  revocation check.
- A passport page pasted into the `<dpp-verifier>` widget
  is read from where its renderer reads it: a root-path
  `src` on the embedded `<transpareo-time-machine>`
  resolves against the element's `asset-host`, as the
  element does at boot. The widget resolved it against the
  page, so a page served from a host that does not also
  serve the passport files (a white-label domain, a
  publisher's own site) reported no signed data while the
  page rendered.
- A manifest without `epcisUrl`, or with one that does not
  resolve, renders the passport without its events, as a
  feed that will not load already did. The boot failed on
  it and the page showed only the load error.
- One `<transpareo-time-machine>` shows a passport per page.
  A second element connected while the first is on the page
  renders nothing and logs a console error saying why. It
  rebooted the shared state, so both elements showed its
  passport under its attributes. An element that replaces a
  removed one, or reconnects after its `src` changed, starts
  from cleared verdicts; it showed the verdicts of the
  passport before.
- An element that replaces a removed one reads only its own
  attributes, and one it omits takes its default. It kept
  the earlier element's `asset-host`, `sign-in-url`, pinned
  keys, `verifier` mode and every other attribute it did not
  set. The revocation check runs on its own pinned keys,
  where only the page's first element ran it: a pinned
  element that replaced an unpinned one was never checked.
  Its rows take their icons from its own `icon-map-src`
  alone, and its passport opens in the language its own
  `locale` or `lang` asks for, once those labels are in; it
  stayed in the earlier element's language.
- An element without `src`, or in verifier mode, that
  replaces a removed one starts from an empty page. The
  passport the element before it booted stayed: a boot of
  it still in flight landed and opened in the new element,
  a load error it ended in showed there, and a verifier
  element's `state` reported that passport.
- Removing `src` from the element that shows the passport,
  or setting it to `""`, empties the page, as an element
  without `src` starts, and a `src` set later boots again.
  The passport stayed on the page, and a boot of it still
  in flight landed. A verifier element, and a second
  element that holds no page, still ignore `src`.
- A revocation list of another shape reads as unreachable,
  so a build that pins a platform key fails its verdicts as
  it does for a list that will not load: `null`, a
  top-level array, a `revokedRoots` that is not an array,
  an entry that is not an object, or a fingerprint that is
  not a string. Most of these threw, so the check never
  settled: the chip verified without the list, login-gated
  rows were never asked for, and the console logged an
  unhandled rejection. A `revokedRoots` string or a
  top-level array read as a list revoking nothing.
- A revocation check replaced by the next element's, and a
  login-gated read still in flight when the passport
  reboots, are dropped without a console warning. Each
  logged what it found about the passport before, a revoked
  platform key among it, and a login-gated answer arriving
  after the reboot was judged against the new passport's
  snapshot; it is no longer read.
- A login-gated read still in flight when the passport
  reboots onto a new `src` writes nothing. Its answer landed
  on the new passport's version of the same number: a 401
  dropped that passport's rows and showed the sign-in, a
  credential showed the retry affordance, and one whose
  proofs were still being checked showed the previous
  passport's rows.
- A `src` no URL can be built from (`http://[`), or a
  root-path `src` under an `asset-host` no path resolves
  against (`data:x`), shows the load error. The boot threw
  before its error handling and the element stayed on its
  loading shell.
- A lifecycle stage this build does not know shows as no
  stage, and the console names its token once. The renderer
  read any such token as "draft": the timeline card and the
  event modal named the draft stage for a transition to it,
  and an unsigned passport naming one read "Not yet
  published" on the verification chip. The card now
  carries no summary line for it, the modal leaves it out,
  and the chip reads "Not verifiable". A transition naming
  no stage at all printed the summary's `{status}`
  placeholder and now carries no summary line either.
- The timeline shows a passport's events once the events
  feed clears the check the live values clear: its
  signature verifies, or, on a build that pins no platform
  key, the feed is unsigned or its key host does not
  answer. The feed must also name this passport: a
  `transpareo:code` (or, on older feeds, a bare `code`)
  other than the manifest's fails it. A feed whose
  signature failed drove the timeline, and only the proof
  dialog's events badge said so; the dialog still reports
  the feed's verdict. A link into one event waits for that
  verdict and opens on the event.
- A page that pins a platform key and sets no
  `revoked-roots-src`, under an `asset-host` no path
  resolves against (`data:x`), boots and fails every
  verdict, as it does when the revocation list cannot be
  read; the console says why. The revocation check threw
  before the boot started and the element showed nothing.
- A signed-in reader sees the on-demand rows a version's
  login-gated read returns at once, under "Additional
  product data" beside the legitimate-interest rows, with
  no `?show=` token. The renderer kept only the
  legitimate-interest rows, and the public part of a
  credential leaves on-demand rows out, so those rows
  showed to no one, and a version whose login-gated rows
  were all on demand showed a signed-in reader nothing. An
  on-demand row the public part carries as well shows once,
  under that heading; `?show=` still unlocks it for a
  reader who has not signed in.
- A manufacturer named behind an access tier shows in the
  address strip once a signed-in reader's login-gated read
  returns it. The public part leaves such a manufacturer
  out, and the strip read the public part alone, so it
  stayed hidden for every reader.
- A long text a signed-in reader's login-gated read
  returns, such as a restricted product description, shows
  as a fold-out panel after the public ones, with the same
  look. "Additional product data" lists short values and
  links alone, and the panels read the public part alone,
  so such a text showed to no one.
- On a version whose public part carries on-demand rows,
  an on-demand long text, list or composition shows only
  once a `?show=` token unlocks its namespace, as a row
  under "Additional product data" does. The fold-out
  panels, the boxed lists and the composition cards showed
  such rows to every reader. A signed-in reader whose
  login-gated read returns the row sees it at once, after
  the public ones.
- A list or composition a signed-in reader's login-gated
  read returns shows after the public ones, with the same
  look. The boxed lists and the composition cards read the
  public part alone, so such a row showed to no one.
- An on-demand row the public part carries and a signed-in
  reader's login-gated read returns as well shows once
  under `?show=`, as a fold-out panel where either side
  sorts it as a long text (a short value between two long
  texts reads as one). It showed both under "Additional
  product data" and as a panel.
- On a version whose public part carries on-demand rows,
  an on-demand live value shows under "Current state" only
  once a `?show=` token unlocks its namespace, as on the
  other surfaces. The box showed its reading sealed at
  publish to every reader. A reading the live document
  holds for it waits for the token too. A signed-in reader
  whose login-gated read returns the row as well sees it
  once, under "Additional product data"; with the token it
  showed there and in the box.

## [2.24.2] - 2026-10-31

No user-facing changes of its own. It is the first release
on npm since 2.20.4: the versions from 2.21.0 to 2.24.1
never reached it, so the changes listed under them ship
with this one.

## [2.24.1] - 2026-10-31

### Fixed

- A dialog takes keyboard focus as soon as it opens; a busy
  page could hold focus on the control that opened it for a
  frame. When a dialog redraws its content as data lands,
  focus stays on the same control in the new content, or
  moves to its first control, where it fell back to the
  page.

## [2.24.0] - 2026-10-30

### Added

- Passports whose `@context` starts with the W3C credentials
  context (`https://www.w3.org/ns/credentials/v2`), followed
  by `https://transpareo.com/vocab/vc/v2` and transpareo v2,
  verify. The bundle carries the W3C document byte for byte,
  and the canonicalizer reads the `@context` of a type
  (VerifiableCredential, DataIntegrityProof) for that node's
  properties and the `@context` of a property for its scalar
  values (proofPurpose), so the envelope and the proof
  configuration take the IRIs and datatypes the publisher
  signed. Passports naming vc/v1 keep verifying. The verifier
  entry's size budget goes from 33 to 34 KB for the copy.
- Passports naming the second edition of the Transpareo
  vocabulary (`https://transpareo.com/vocab/transpareo/v2`)
  verify. It carries every v1 term at its v1 IRI but
  `description`, which the W3C credentials context defines,
  plus the terms of a passport's downloads: `downloads`,
  `fileDigest`, `fileVersions`, `fileLanguages`,
  `documentType`, `documentIssuer`, `documentNumber`,
  `documentValidFrom`, `documentValidUntil` and the
  `document-type` datatype, and `operatorId`, the identifier
  of an organization. The bundle composes it from the v1
  copy, so the v1 terms ship once. Passports signed under v1
  keep verifying. The demo seed signs its ecdsa-sd passport
  under v2.
- The passport closes with its manufacturer: name, address
  and the manufacturer's LEI, GLN or DID
  (`manufacturer.operatorId`), the identifier kept out of
  page translation. The Nordic Wear demo carries a GLN.
- A Downloads section after the accordions lists the files a
  passport pinned (`product.downloads`). Each row opens the
  file in the reader's language where the publisher holds a
  version in it, else the file for every language, and shows
  the document's type in the reader's language, its issuer,
  number and validity, with an "Expired" mark once the last
  valid day has passed by the reader's clock. A property
  pointing at a file (a Link carrying `fileDigest`) draws the
  same row under the property's name. The six type names and
  the section's labels ship in all 40 locales. A passport
  without files renders as before.

### Changed

- The Nordic Wear demo shows its care instructions as chips
  where it listed available sizes: a garment size is a
  product with a passport of its own. The care accordion,
  which said the same in a sentence, is gone.
- The Nordic Wear demo pins three files: a REACH test report
  its property points at, a care guide with a German and a
  French version, and a certificate whose validity ran out.
  The seed renders each as a one-page PDF served under its
  SHA-256, the way the platform serves a frozen copy, and the
  demo's snapshots name the v2 vocabulary.
- The lib bundle loads the `<dpp-verifier>` widget only when
  an element mounts in verifier mode. No passport page mounts
  it, and the platform's verifier page loads the standalone
  `dpp-verifier` entry, so passport visitors no longer
  download it: 4.3 KB gzipped off the main bundle. The embed
  bundle keeps it inline and stays one file.

### Fixed

- A document link's root path (`/media/...`) resolves against
  the asset host like an image's, where it resolved against
  the page.
- The bundle-size gate follows a minified static import
  (`from"./x.js"`); it counted only the entry file of a build
  that split one off.
- Accessibility, checked against WCAG 2.2 AA. The collapsed
  timeline no longer takes keyboard focus on dots nobody can
  see. Every control draws a focus ring: the language picker,
  its rows, the event modal's download button and the icon
  rows of the proof modal showed a faint tint or nothing.
  Focus stays put when the picture pager redraws (it fell out
  of the lightbox's dialog), when Escape closes the language
  menu, and when a picked language re-renders the passport.
  The arrow keys inside an open dialog no longer also step
  the version behind it.
- What a screen reader hears: each timeline dot names its
  event and date and marks the version shown, the details
  card names the event it shows, the verification verdict
  and the "Copied" confirmation are announced, a modal opened
  through `openModal` is named by its title, the language
  menu is a proper listbox with each native name tagged with
  its own language, and the event's raw JSON can be scrolled
  from the keyboard.
- The renderer's own colours, used where a publisher sets
  none, reach 4.5:1 for text and 3:1 for the timeline dots:
  the footer grey is the Style Editor's default `#5F5E5D`,
  and the timeline's muted labels, dates and unselected dots
  are less faded. A long word such as a German compound
  heading wraps inside the card at 320px.
- Text a publisher left untranslated declares its language.
  A reader whose language the passport offers but a row
  lacks gets that row in English or the first language it
  carries, and a screen reader spoke it with the reader's
  pronunciation. Product name, category and description,
  property names and values, body texts, lists, composition
  names, the component dialog, the full-size picture, event
  descriptions and the names in a change set carry `lang`
  when they fall back; text in the reader's language
  carries none. The component dialog is named by its title,
  and a component name opening it keeps "View component
  details" as its description.

## [2.23.0] - 2026-10-28

### Added

- `sign-in-url`: where a reader signs in for the rows a
  version's `privateProperties.url` serves. Set, the sign-in
  button shows without a request, and the renderer asks for
  those rows only while the page's origin marks a session:
  the `transpareo_passport_reader` cookie a reader sign-in
  sets, or the staff link a signed-in operator's back office
  stores. A visitor who never signed in no longer logs a 401.
  Absent, the renderer asks as before and reads the sign-in
  from the 401's `X-Auth-Url`.
- From 2.22.0, which was tagged but never published: a staff
  bar under the brand bar that opens the passport in the
  publisher's back office while one of its staff is signed
  in there; the lot date as a tile among the other facts,
  labelled "Manufactured on"; document links as rows of the
  property list; a key glyph on the staff bar and on the
  sign-in button; `openModal` in the chrome of the
  renderer's own modals.

### Changed

- From 2.22.0: "Version checks" and "Technical details"
  are plain sections of their modals, always shown; one 401
  per visit instead of one per version.

### Fixed

- 2.22.0 stopped on the bundle-size gate (74.21 KB gzipped
  over 74 KB). The `<dpp-verifier>` stylesheet carried every
  rule of the passport page, which the full bundle then
  shipped twice; it now carries the widget's own rules and
  the icon rules alone, about 1.5 KB less gzipped in each
  bundle.
- A document row in the property list read in the browser's
  default link style: blue, underlined, smaller than the
  rows around it, with an external-link icon. It now reads
  at the row's size in the publisher's link colour,
  underlined on hover and keyboard focus, and a link in a
  section's text takes the same colour.

## [2.22.0] - 2026-10-27

2.22.0 was tagged but never published: its release run
stopped on the bundle-size gate. Its changes are listed
under 2.23.0.

## [2.21.1] - 2026-10-26

### Fixed

- 2.21.0 was tagged but never published: its release run
  stopped on a browser check that expected the pattern
  layer's `mask-size` as `24px auto`, while the Chromium the
  release runs on writes the same value as `24px`. The check
  accepts both forms. 2.21.1 was never tagged, and the
  background pattern first reached npm in 2.24.2.

## [2.21.0] - 2026-10-26

### Added

- The workspace's background pattern. A branding stylesheet
  that names a tile in `--background-pattern` gets it drawn
  over the body background behind the passport, filled with
  `--pattern-color` at `--pattern-opacity` and tiled at
  `--pattern-size`. The card, the timeline band and the
  modals cover it, the language picker fills with the body
  colour, and print leaves it out. Unset or `none`, the
  page renders as before.

## [2.20.4] - 2026-10-26

### Fixed

- The brand bar blurs the page behind it in Chromium once
  it sticks. The bundle had kept only the prefixed
  `-webkit-backdrop-filter`, which Chromium ignores; the
  stylesheet now writes the standard form last, and
  `npm run check:prefixes` fails a build that drops the
  standard form of any prefixed pair.

## [2.20.3] - 2026-10-15

No user-facing changes of its own. 2.20.2 was tagged but
never published: its release run stopped on a browser test.
The CN code first reached npm with this release.

## [2.20.2] - 2026-10-15

### Added

- The CN code. A passport carrying `cnCode`, the 8-digit
  code of the EU Combined Nomenclature, verifies under
  `ecdsa-sd-2023`: the term is defined in the bundled
  `transpareo/v1` context, which has to ship before a
  publisher emits it. `hsCode` stays undefined there, so
  every credential issued so far keeps verifying.

## [2.20.1] - 2026-10-10

### Fixed

- A key read from a DID document is refused when its
  verification method carries `revoked` or is missing from
  the document's `assertionMethod`, under both cryptosuites:
  the proof under it is invalid. A retired key keeps its
  place in `assertionMethod` and keeps verifying, a key the
  page pins verifies before any document is read, and a
  single-key document, which carries no status, reads as
  before.
- On a page loading `embed.js`, a back or forward step that
  changed `?show=` left the on-demand rows as they were:
  the listener that re-reads the parameter was armed by a
  boot module only the lib entry loads. It now starts from
  the element's own setup, in either delivery.
- `THIRD-PARTY-LICENSES.md` gives the Entypo pictograms as
  CC BY-SA 3.0, the license the Fontello Entypo set states,
  where it named 4.0.

## [2.20.0] - 2026-10-09

### Added

- An asset host. The `asset-host` attribute names the
  origin every root path the renderer meets resolves
  against: a root-path `src`, the manifest's version,
  events and live-data paths, a snapshot's image paths and
  its composition entries' `libraryRef`. `asset-host="/"`
  names the page's own origin, which is what a static
  archive copy sets, so the copied folder works on any web
  root. Without the attribute the origin of `src` serves
  the files.
  An absolute URL in a passport file stands as written,
  and a path relative to its document still resolves
  against that document, so older manifests read as
  before.

### Changed

- Pinned keys first. A proof is tried under the keys the
  page pins (`pinned-platform-key`, `pinned-issuer-key`)
  before anything is fetched, under both cryptosuites, and
  the document its `verificationMethod` names is read only
  when no pin verifies it: a key minted after the page was
  cached, or a page without pins. A pinned page verifies
  without a single key request, a copy behind a firewall
  waits on no key host, and a proof that verifies under a
  pin is flagged pinned exactly as before. The manifest,
  events and live-data signatures, the login-gated rows
  and `<dpp-verifier>` all take their keys this way. In
  the widget's strict count, an entry verified under a pin
  no longer reports whether its method's host answers.
- A page that sets `asset-host` and no `revoked-roots-src`
  reads the revocation list for its pinned platform keys
  from `/.well-known/dpp-revoked-roots.json` on that host,
  so an archive copy under `asset-host="/"` checks the
  list it carries. Without `asset-host` the list is read
  from `transpareo.com` as before.
- Under `archived-at`, login-gated rows are never
  requested: a copy has no signed-in reader, and the
  address the manifest names belongs to the app the copy
  was made from.

### Fixed

- The single-file embed never checked the revocation list:
  the check and the guard that re-judges earlier verdicts
  were started by a boot module only the lib entry loads,
  so a pinned page on `embed.js` verified under a revoked
  key without knowing it. Both now start from the
  element's own setup, once its pins are read, in either
  delivery.

## [2.19.0] - 2026-10-09

### Added

- The archive day. An `archived-at` attribute on the
  element (a calendar date, `2026-10-08`), which the shell
  of a static archive sets, leads the withdrawal band
  with "Archived on 8 October 2026" in the reader's
  language and date format, on every version. A
  withdrawn passport in an archive reads its withdrawal
  under that line. Without the attribute, or with a value
  that is not a real calendar date, nothing changes.
- The passport's live values. A manifest that advertises
  `dynamicDataUrl` has its dynamic-data document fetched
  beside the snapshot, and its readings (state of charge,
  remaining capacity) show under "Current state" with the
  time they were written, on the current version only.
  Each is labelled by the snapshot row marked `dynamic`
  for that property, and without a verified reading shows
  that row's reading, noted as taken at publish. On a
  past version the marked rows render as static rows with
  the same note. The document is
  checked against the platform key and must name the
  passport it is served for: its code, and, where it
  carries them, its page and its issuer, which must match
  the current version's snapshot. The proof modal shows
  its signature in a section of its own. A failing one
  counts against the "all signatures valid" headline,
  like the events document, and leaves every version
  verdict alone.
- Model and lot passports. A passport that covers a
  model or a lot says its units carry passports of their
  own, at the level it names. A link to a unit answered
  in place with its lot or model passport gets a band
  naming both: "No item passport exists for SN-7. This
  lot passport covers it." The lot a passport was frozen
  from shows its manufacture date. The four vocabulary
  terms are defined in the bundled context, which has to
  ship before a publisher emits them.
- Battery units read as symbols. Rows carrying the
  UN/CEFACT codes for watt-hours, watts, volts, amperes,
  ampere-hours, ohms, degrees Celsius, minutes and tonnes
  showed the bare code (`AMH`); they now show `Ah`.

### Fixed

- Rebooting the element onto another passport while the
  events signature was being checked could land the
  previous passport's verdict on the new one. The verdict
  is now dropped when the passport changed under it.
- The Albanian label for the events signature read
  "characteristic event"; it now says what the section is.
- A calendar date names the day it was written. Dates
  without a time of day were read as UTC midnight, so a
  reader west of UTC saw the day before.

## [2.18.1] - 2026-09-21

### Fixed

- A preloaded artefact is fetched the way the preload can
  be handed over. A `<link rel="preload">` states its
  credentials mode through `crossorigin`, which has no word
  for `omit`, so artefacts fetched with `omit` never matched
  the shell's preload and were downloaded a second time.
  Cross-origin, `same-origin` attaches no credentials
  either, so the boot now asks that way and collects the
  preload. A passport on the page's own origin keeps
  `omit`: there the modes differ for real, and the visitor's
  cookies stay off a passport fetch.
- An open history always has one event picked. The URL
  fragment is read before the events feed arrives, so a
  fragment naming no event - a link made against an older
  feed, or one a copy-paste appended a query string to -
  left the details panel empty, no dot marked, and both
  nav arrows greyed out, with no way back but a reload.
  Such a fragment now resolves to the newest event, which
  is the answer the version deck already gave.
- Two events minutes apart keep two dots. The strip put
  every dot at its literal time, so events close together
  drew on the same pixel and the timeline showed one dot
  where two events sat. Dot centres now stay at least
  18px apart, pulled apart inside the span the strip
  already spends, so the timeline keeps its width and the
  cluster keeps its place in time.
- The lifecycle stage `manufactured` reads as a word. It
  is one of the ten stages a passport can stand in, and
  the renderer knew nine of them, so an event moving a
  unit into it showed the bare key `status.manufactured`.
  The stage now carries a label in every locale, and the
  catalog guard checks the whole list so the next stage
  cannot go missing.
- A lifecycle token on the wire is normalised before it
  is looked up. Events took `statusFrom` and `statusTo`
  straight off the feed, so the camelCase spellings the
  snapshot elsewhere uses (`inUse`, `placedOnMarket`)
  reached the label lookup unmapped.

## [2.18.0] - 2026-09-17

### Fixed

- A page turn in the image gallery shows that it
  registered before the picture arrives. The browser
  keeps painting the picture a reader is leaving until
  the new bytes decode, so on a slow link a click on a
  page number moved the number and nothing else, and
  the picture sat there unchanged for as long as the
  request took.

  The picture being left now steps back the moment
  another is asked for, and a ring turns over it once
  the wait passes 160ms. Both the card's gallery and
  the fullscreen viewer answer this way, in their own
  colours. A picture already decoded still arrives in
  the same frame as the click, with no step-back and no
  ring, which is the usual turn: the gallery fetches the
  neighbours of the one on screen while the reader looks
  at it.

## [2.17.1] - 2026-09-16

### Fixed

- A section left open holds still while the reader moves
  through versions. Rebuilding the card for another
  version replayed the expand animation on every open
  section, so their bodies collapsed and grew back under
  a swipe that had nothing to do with them. The entrance
  motion now belongs to the header that was clicked, and
  a list rebuilt for another version or locale paints its
  open sections at rest.

## [2.17.0] - 2026-09-16

### Changed

- Body-text sections stay open once opened. Care,
  disposal and repair answer separate questions, and a
  reader holding two of them side by side lost the first
  the moment the second opened. Each section now opens
  and closes on its own header.

  A toggle rebuilds the section it was clicked on and
  leaves the rest of the list where it stands, so a body
  that is already open holds still while another opens
  beside it. The header a reader activates from the
  keyboard keeps the focus through that rebuild.

## [2.16.1] - 2026-09-13

### Fixed

- Every error the renderer shows is in the reader's
  language. Both surfaces spliced a raw `Error.message`
  into localised copy, so a German visitor whose fetch
  failed read "Prüfung fehlgeschlagen: Failed to fetch",
  and one whose passport would not load read the same
  half-English sentence. The messages a browser writes are
  in the browser's English, about byte offsets and network
  stacks, and none of them are addressed to a visitor.

  The verifier now says which of three things happened, in
  40 languages: the page could not be read from here (the
  host is unreachable, or it does not allow other origins
  to read it, which no script can tell apart), the address
  answered with an HTTP status, or the address returned
  something that is not a passport. The renderer's boot
  shell says one sentence and no longer splices anything.

  The technical text is not lost: it goes to the console,
  with the original error attached as `cause`.

- The withdrawal band lines up with the card again. A glyph
  sat in front of its text and carried the whole block 40px
  to the right of the column the logo, the picture and the
  product name all start on, so the band's sentences lined
  up with nothing else on the page. The glyph is gone: an
  inverted slab under the logo needs no help being noticed,
  and the title already says which state the passport is in.

- The band's sentence no longer drops the date onto a line
  of its own. It is set to a paragraph measure rather than
  the card's full width.

## [2.16.0] - 2026-09-13

### Changed

- The passport no longer waits for its own history. The
  events feed is fetched beside the current snapshot
  rather than before the first paint: it feeds the
  timeline, which sits below the card and opens closed, so
  the card a visitor scanned the code for was held behind
  bytes nothing on screen was asking for. On a cold load of
  a real passport page that request was most of a second.

  The timeline holds its collapsed strip's space from the
  first paint, so the card does not move when the feed
  lands. The one visit that still waits is a link into a
  single event: that is a request for the timeline itself,
  and rendering the current version first would jump to the
  linked one as the events resolved.

  A feed that will not load now costs the history rather
  than the passport. It used to fail the whole boot, which
  answered a broken events file with a page the visitor
  could not read at all.

  The feed's signature is judged when the document lands
  rather than at mount, since mounting is no longer the
  moment it is there. Until then the events badge reads as
  checking, not as unsigned.

### Added

- A passport that is out of circulation says so on its
  own card. A manifest carrying `voidedAt` (the unit it
  described is gone) or `supersededBy` (another passport
  carries the unit now) renders a band across the top of
  the card, under the brandbar: what happened, which of
  the four void reasons it was, who withdrew it and on
  what day, and the code of the replacement passport when
  there is one. Until now the renderer read none of those
  fields, so a voided passport presented itself as a live
  one.

  In a versioned publication only the manifest can carry
  this. A snapshot is signed once and frozen, so the
  version on screen was written while the passport still
  stood and still calls itself active; the manifest is
  re-signed on every change. The band therefore does not
  move as the visitor scrubs the timeline, and the
  manifest signature covers the fields it reads. A DPP
  served as a lone document states it on the document
  itself, and the band reads it there instead.

  The band wears the card's own ink with the card's
  background as its text, in whichever direction the
  publisher's theme runs. Not the verification red: a
  voided passport's proofs usually verify perfectly, and
  red in this renderer means a proof that did not check
  out.

  The standalone verifier says it too, under the verdict.
  A withdrawn passport's signatures are intact, so the
  widget used to answer a voided passport with a green
  orb and nothing else, which reads as "good to use".

  A `supersededBy` that carries a `url` (the successor's
  public passport page) turns the code into a link, on
  both surfaces. Without one the code stays plain text:
  it still answers "which passport replaced this one",
  and the renderer does not guess an address from a code.
  The URL passes the same scheme guard as every other
  link built from publisher data.

### Fixed

- A voided passport whose reason is `recalled` no longer
  reads as a recall notice. Voiding is for a unit that no
  longer exists, including one scrapped after a recall; a
  recall of units still in the field keeps the passport
  live and scannable, which is how the person holding one
  learns of it. The sentence now says the product was
  taken out of circulation rather than leaving a reader to
  infer they are holding a recalled item.

- The timeline labels the passport-record events. A feed
  carrying a `voided`, `superseded`, `reissued` or
  `corrected` event drew its card from keys no catalog
  held, so the pill read `eventType.voided` and the body
  read `eventSummary.voided`, in every language. All four
  now carry a pill, a summary line and a colour of their
  own in all 40 locales, and the suite checks every type
  the renderer knows against the catalogs so the next one
  added cannot reach a card as its own key.

## [2.15.0] - 2026-09-11

### Added

- The hero image offers every rendition the publisher
  holds. An image entry in a snapshot may now carry a
  `variants` array, each rendition with its intrinsic
  width, and the renderer hands the browser a `srcset`
  plus a `sizes` describing the box the hero fills, so a
  phone spends phone-sized bytes on the largest paint
  instead of taking a rendition cut for a desktop card. A
  snapshot naming no variants renders from `thumbnail`
  alone, as before, and the README shows the preload a
  host page needs once an image has more than one.

- The picture travels from the host page's first frame into
  the card. A host paints something before the renderer has
  data, usually the product picture it already knows, laid
  out wherever its author wanted it; the card then painted
  the same picture somewhere else and it jumped. The
  renderer now measures where the host's picture is at the
  moment of mount and where its own lands, and animates the
  difference away. The two layouts share no measurement, so
  a host is free to compose its first frame however it
  likes and still gets the travel, and neither side can
  drift from the other. A transform is excluded from layout
  shift and does not move the paint, so it costs nothing on
  either metric. Skipped under `prefers-reduced-motion`,
  and for a distance too small to read as motion.

### Fixed

- Turning a gallery page no longer waits for the network.
  Swapping the image meant the frame sat empty until the
  new bytes arrived, so on a slow link a page turn looked
  like the click had not registered, though the pagination
  had already moved. The neighbouring pictures are now
  fetched while the visitor looks at the one they are on,
  at low priority, so the usual turn paints in the same
  frame as the click. Only the immediate neighbours, and
  none at all for a visitor whose browser reports
  Save-Data: warming a whole gallery spends data on
  pictures most visitors never open. A turn that does have
  to wait says so, and stops saying it the moment the
  picture is there.

- A host page's first frame keeps the position it was
  authored at. The loading shell centred whatever the host
  had painted and inset it 24px, so a first frame laid out
  to line up with the card stepped inward when the element
  upgraded and outward again when the card mounted, which
  no host could correct from its own stylesheet. The error
  and retired shells still centre their own text, since
  they have nothing to line up with.

## [2.14.2] - 2026-09-11

### Fixed

- Product images load from where the passport lives. A
  snapshot states its image references relatively, and the
  renderer resolved them against the surrounding page
  rather than against the snapshot that declared them. A
  publisher serving passports from a CDN and pages from
  their own domain fetched every image a second time from
  a host that holds none of them, ignoring the copy the
  page had already preloaded and pushing the largest paint
  seconds late on a phone. Both sizes now resolve against
  the URL the snapshot itself was read from, which is
  where its media sits.
- An event that published nothing shows the passport as it
  stood when it happened. Focusing an inspection, a repair
  or a lifecycle step that carried no new version rendered
  today's snapshot under a "historical view" badge, while
  the verification chip judged the older version that was
  not on screen. The rendered snapshot, the chip's verdict,
  the version that gets verified and the identity the
  element reports now resolve through one rule.
- Hiding the history reports the live version again. The
  card went back to the current snapshot, but the `state`
  property and the `transpareo-time-machine:state` event
  kept naming the version the visitor had scrubbed to, and
  no event announced the return, so an integration gating a
  call to action on `version === currentVersion` stayed
  closed until the next scrub.
- The first paint is in the visitor's language. The renderer
  used to mount with the English labels and swap the picked
  locale in once its chunk arrived, a visible flash for every
  non-English visitor. The label chunk for the likely locale
  (the host pin, the stored pick, the browser preference) now
  starts alongside the manifest fetch, and the shell holds
  its first mount until the labels for the locale it settled
  on are in.
- English no longer costs a round trip. The fallback labels
  were split into their own chunk behind a dynamic import
  that the browser could only request after the main bundle
  had parsed. They ship inside the main bundle now.
- The chain walk runs in one round trip. Judging a version
  walked back to v1 one prior at a time, each fetch waiting
  for the previous link, which on a mobile link put the
  verified chip seconds behind the page. Every prior is now
  requested the moment judging starts and the walk joins
  those reads, at low fetch priority so they queue behind
  the hero image and the key documents.
- The `transpareo-time-machine:state` event and the `state`
  property answer only once the passport is on screen. With
  the first paint now waiting for the labels, the event
  would otherwise have fired while the boot shell was still
  up, and a listener querying the DOM on it would have found
  no passport.
- Key documents are read once per page load. A snapshot's
  proofs name the same document under several verification
  methods that differ only by fragment, and each was fetched
  on its own. The reads now share one request per document,
  and a cache bypass still reaches the origin.
- The hero image asks for high fetch priority, so it is not
  queued behind the key and locale requests that start at
  the same moment. It remains the page's largest paint and
  can only be discovered once the snapshot is in; the README
  shows the preload a host page can add to start it earlier.
- Small text clears the WCAG AA 4.5:1 contrast floor. Search
  Console flagged the verified chip, the footer copyright and
  the locale switch. The verification accents, the six
  timeline event colours and the muted-text mix were all too
  light: the muted mix now takes 78% of the font colour
  instead of 60%, and the accents moved to darker shades so
  their labels and the white pill text read on the tints
  they sit on. The footer takes the publisher's
  `--footer-text-color`, the token tuned for the body
  background it sits on, instead of the card-surface muted
  colour. The Nordic Wear fixture darkens that token to
  match.
- The `<dpp-verifier>` widget fills the box the embedding
  page gives it, instead of stopping at a 640px measure of
  its own. A host that sized its own container wider got a
  form row and result card that ended short of the copy
  around them, and the cap sat inside the shadow root where
  the page's stylesheet could neither see nor override it.
  Mounted in the renderer's verifier mode, where there is
  no host container to speak of, the shell hands it the
  measure the passport card uses and centres it the same
  way.

### Changed

- The embed bundles are self-contained. The SPA embed and the
  standalone verifier widget used to share a chunk that a
  host page could only discover after the entry had parsed,
  one more round trip before anything else could start. Each
  entry now builds on its own with its own copy of the shared
  code; a host that loads both downloads that code twice.
- The embed bundles are minified in full. Vite keeps the
  whitespace in an ES library build so a consuming bundler
  can read it, which the script-tag delivery never has; the
  embed build now runs through terser, a new dev dependency.

## [2.14.1] - 2026-08-20

### Fixed

- The renderer declares the language it settled on, so a
  screen reader reads the passport with the right phonemes
  where the surrounding document says otherwise. The two
  can legitimately disagree: a host resolves its `lang`
  against the languages its site publishes, the renderer
  resolves against the ones the passport publishes, and a
  pick the visitor made earlier is visible only to the
  renderer. The declaration sits inside the widget's own
  tree, never on the element or on the document. A host
  page owns its document, and relabelling it would retag
  content the widget did not render; the element itself is
  read back as a host instruction, so writing there would
  feed the renderer's own answer in as if the page had
  asked for it. It follows an in-page language switch, and
  the standalone verifier widget declares its language the
  same way.

## [2.14.0] - 2026-08-20

### Added

- The brandbar logo can carry a link. A host that sets
  `logo-href` on the element renders the publisher's logo
  as an anchor to that address, typically the publisher's
  own home page; without the attribute the logo stays
  plain artwork, as it was. The link only appears where
  there is a logo to click, so a theme that names no
  `--logo-url` keeps its chip-only bar untouched and gains
  no invisible click target. The URL passes the same
  scheme guard the footer links use: a `javascript:` value
  leaves the logo unlinked instead of arming it. Because
  the artwork carries no text, the anchor gets a localized
  accessible name ("Home page", translated across all 40
  locales) rather than announcing its own URL.

- A list of short values renders as inline badges rather
  than one line per entry. Sizes took four stacked lines
  for four characters; where every entry fits in twelve
  characters the card now flows them inline. Longer lists,
  certifications or an intended-use phrase, keep one entry
  per line as before. The longest entry decides for the
  whole card, so a phrase among tokens never leaves one
  wide badge beside several narrow ones, and the
  measurement runs across every locale the value carries,
  so a German reader and an English one see the same card
  rather than lines against badges. A list of country
  codes never takes the shape: the reader sees a country
  name resolved in their own language, and those run long.

### Fixed

- A property carrying several localized values renders
  every one of them. The wire tags each value in every
  locale it ships, and the renderer folded that into a
  single locale hash where each language's last value
  overwrote the ones before it, so a four-value list
  showed one item and the rest were gone. Values now group
  by locale and pair by the order the served document
  lists them in, so every entry survives and each row
  still follows a locale switch.

  A locale carrying fewer values than the longest one is
  left out of the pairing rather than landing a value on
  the wrong row. Nothing in the data says which entries it
  skipped, and a wrong pair is unreportable because it
  looks like ordinary content: one row reading "Ski alpin"
  in German and "Snowboarding" in English. The row falls
  back to a locale that is there, which is visibly a
  fallback.

- Closing a modal no longer reloads the page on a host
  that drives navigation itself. The modal took the Back
  gesture by pushing a history entry and traversing back
  off it on close, and on a host with its own router that
  traversal is a popstate the host reads as a navigation,
  so the page re-rendered under the reader. The gesture is
  now taken only where the entry carries no foreign state;
  elsewhere Back means what the host means by Back.

## [2.13.0] - 2026-08-19

### Added

- Country values render as country names. A property whose
  value is an ISO 3166-1 alpha-2 code carries the datatype
  `https://transpareo.com/vocab/transpareo/v1#iso3166-1-alpha2`
  on its typed literal, and the renderer resolves the code
  to what the viewer's locale calls that country, in all 40
  locales, at no payload cost. The code stays the signed
  value, so a regulator or an aggregator still gets the
  thing they act on. Resolution happens at render time, so
  the name follows a locale switch, and it covers every
  surface a value reaches: tiles, the detail table, badge
  lists. A code the platform cannot name, and the ISO
  "unknown" placeholder ZZ, fall back to the code itself
  rather than to a blank or to "Unknown Region".

  The datatype is absolute, never a compact IRI: a compact
  one resolves through the document's context, JSON-LD is
  strict about when a term may act as a prefix, and two
  processors that read it differently produce different
  signed statements. That breaks the signature rather than
  the render, and an absolute IRI leaves nothing to expand.

  The literal's `@type` is the only country signal the
  renderer reads. A row's `valueDataType` stays an XSD type
  per EN 18223 Table 7, and a `dictionaryReference` points
  at a code list for the data points that have one; both are
  metadata for a consumer, not inputs to rendering, so a
  publisher-defined country property renders the same as a
  standardised one.

### Fixed

- The manufacturer address strip printed a country code.
  The wire carries the manufacturer country as
  `countryCode` and the strip rendered it verbatim, so the
  address ended in "PT" instead of "Portugal". It resolves
  through the same path as a country-valued property now,
  and re-renders on a locale switch.

- The footer's language filter carries an id. A control with
  neither id nor name draws a console warning in Blink and is
  a field the browser offers to autofill from unrelated
  history. The id is scoped to the shadow root, so a host
  page keeps its own, and the input declines autofill
  outright: a filter box has nothing to fill in.

## [2.12.2] - 2026-08-19

### Fixed

- A cached key document that carries no key for the method
  at all gets the same second look as one carrying the wrong
  key. The retry ran only where a signature verified false,
  so a copy from before a key was added, where the fragment
  matches no entry, failed at resolution and was never
  re-read past the caches. A resolution that reached a
  document but could take no key out of it now retries; one
  that never reached a document does not, since a query
  string cannot revive a host that is down and the retry
  would only spend a second timeout.

## [2.12.1] - 2026-08-19

### Fixed

- A key document served from a cache no longer fails every
  proof under it. `no-cache` revalidates the browser's own
  store and says nothing to a CDN, which answers such a
  request from its own copy: an edge holding a key document
  from before a rotation failed every signature made with
  the new key, and the chip read "Verification failed" for
  an artefact that was correctly signed and correctly
  published. A proof that fails now re-resolves its key past
  every cache, on both the eddsa-jcs and the ecdsa-sd path,
  and is judged on the key the origin serves.
- A signature that fails names what it failed against.
  "signature does not verify" covered a bad signature and a
  stale key document alike, which sent a real incident to
  the signer rather than to the cache in front of the key
  host. An entry now reads "signature does not verify under
  the published key" when cache and origin agree on the key,
  and "signature verifies under no key the host publishes"
  when they disagree and neither key verifies; a resolution
  that changes past the caches is logged with the method it
  came from.

## [2.12.0] - 2026-08-19

### Fixed

- Every control in the renderer reads in the publisher's
  typeface. A form control takes its font from the browser's
  own stylesheet rather than from the page around it, so the
  verification chip, the accordion headers, the timeline's
  event cards and its arrows all rendered in the browser's
  default face while the text beside them followed the
  theme. The components that noticed said so one at a time;
  the renderer now says it once, for all of them.
- The verification chip's label sits on the orb's axis in
  Blink too. The flex centring aligned a line box carrying
  the typeface's ascent and descent, which Blink and Gecko
  read off different tables, so the label hung about a pixel
  high in Blink at 1x where Gecko placed it correctly. The
  line box is now trimmed to the cap band, which is what the
  eye reads; an engine without `text-box` keeps the previous
  centring.

## [2.11.0] - 2026-08-18

### Changed

- The time axis under the strip reads in month names. A
  DPP whose events fall inside a single season used to
  get a mark every week with the date written on it
  ("Sep 18", "Sep 25", "Oct 2"); the axis now names the
  months, each at the position its month begins, and
  leaves the day to the dot and the card it opens.

### Fixed

- The page numbers in the gallery and lightbox pagination
  sit on their circle's axis. Each button carried a line
  box 2px taller than its content area as an optical
  correction, which hung the digit half a pixel low in
  Blink and a full pixel low in Gecko, visible as a whole
  pixel once a screen renders it at 2x. The flex centring
  the chevrons already used now holds every button, so a
  digit and a chevron land on the same axis unaided.
- The pagination's skipped-pages marker sits on that axis
  too. Its dots were an ellipsis character, which sits on
  the baseline and so hung some five pixels under the
  circles' centre line, drifting further with a larger
  publisher type size. They are drawn now, at a fixed size
  beside the fixed-size circles.
- The time axis resolves against the width it is given.
  The step came from the span alone, so a strip 1270px
  wide and one 380px wide both got the same eight marks,
  and on the narrow one they landed 29px apart and
  printed over each other. The step now falls to
  quarters, then years, until the marks clear their
  labels, and it re-resolves on a resize or a rotation
  without a reload.
- The last axis label stays with the stretch it names.
  Its slot was only as wide as the label itself, so
  scrolling to the end of a strip slid it out of the
  pane: on a phone, where the history opens scrolled to
  the newest version, the axis arrived carrying no label
  at all.

## [2.10.0] - 2026-08-18

### Added

- A third seed fixture, `atelier-barro-vase`: an unsigned
  single-snapshot DPP (a foreign artisan passport with no
  manifest, no version history, and no proof), published
  as one `snapshot.json`. The fixture schema grew the two
  knobs behind it, `publication: single-snapshot` (exactly
  one snapshot, no events, no manifest or EPCIS emitted)
  and `proof_suite: none` (no signer, no keys emitted;
  bound to single-snapshot publication). The new
  `unsigned.html` dev shell renders it, showing the
  question-mark verification chip live.
- The verifier accepts a lone signed snapshot. A DPP
  published without a manifest (the renderer's
  single-snapshot mode) was rejected as "not a DPP
  manifest"; the widget now classifies the fetched
  artefact with the same shared rule the renderer boots
  by, judges a lone snapshot on its own proof set, and
  says so on the card: no version history was checked,
  and without a manifest to bind an identity the verdict
  stays at "signatures valid, signer identity
  unconfirmed" unless a pinned key matches.

### Changed

- The verification chip reads a snapshot nothing could
  judge as its own state: a published snapshot without a
  signature, or one whose proof names a cryptosuite this
  build does not ship, shows a muted question mark ("Not
  verifiable") instead of the red failure, and skips the
  verifying phase entirely when the missing signature is
  visible in the data alone. The proof modal explains it
  ("This version carries no signature, so no verification
  is possible", or naming the unsupported format), the
  per-version table gives such versions question-mark
  cells without the failure tint, and the summary counts
  them as neither valid nor mismatched. In single-snapshot
  mode the chip's modal now opens at all, rendering the
  lone snapshot's proof chain or that explanation, where
  clicking used to do nothing.
- A lone snapshot with no proof hides the verification
  chip entirely by default: the DPP never claimed
  verifiability, so it is not badged for lacking it,
  which lets the renderer serve as a neutral viewer for
  unsigned passports. `show-verification-mark="true"`
  forces the question-mark chip back, `false` still
  always hides it, and under a manifest the question
  mark always renders, since there a missing proof means
  a signed publication was stripped. With neither a
  themed logo nor a chip to show, the brandbar now
  renders nothing at all instead of an empty sticky
  header, and the card content keeps a padded top edge
  (1.5x its vertical padding) in its place.
- A pasted page that exposes nothing signed renders a
  neutral notice, "This page exposes no signed data to
  verify", in place of the red failure card: that is a
  statement about the DPP, not a failed verification.
  JSON that is no DPP artefact reads the same way, and
  both messages are localized where the shape errors
  were hardcoded English before. A snapshot whose proof
  names a cryptosuite this build does not ship also gets
  the notice, naming the format, and so does a manifest
  whose snapshot carries no proof at all; both used to
  render a red card reading "Only 0 of 0 entries
  verified", which can no longer appear.
- The verifier's input label reads "DPP link or manifest
  URL" in every locale, naming the passport page link by
  the artefact the visitor is verifying rather than by the
  passport wording.
- The standalone verifier widget renders on the publisher's
  branding tokens. Embedded on a page that loads nothing else
  of the renderer, the widget read an internal token layer
  only the SPA stylesheet declares, so it fell back to a stock
  typeface and a blue of its own instead of the theme
  surrounding it. Each token it reads now takes the branding
  token first, the renderer's internal token second, and its
  own default last; the accent's default is now the blue
  the SPA itself defaults to. Wherever the renderer hosts
  the widget every internal token is declared, so it
  resolves there exactly as before. The submit button
  carries the publisher's button gradient and label
  colour, painting the accent flat where a theme names no
  button pair, and its label follows the branding
  typeface: a shadow root inherits neither that nor the
  focus ring from the host page's own button rules, so
  the widget states both itself.
- The standalone verifier widget paints its own surface.
  Left transparent, a dark host page that declares no
  theme tokens put the widget's near-black default text
  on the page's own dark ground; the widget now states
  the theme's background colour behind itself, white
  where no theme names one.
- The type scale carries its own sizes. Every size the
  renderer's stylesheets name is a token the SPA stylesheet
  declares, so a shadow root that stylesheet never reaches
  had no size at all to apply and its text took whatever the
  surrounding page inherited down: in the standalone verifier
  widget the form and the proof rows all rendered at the host
  page's body size. Each step now falls back to the value the
  SPA sets it to, and to the publisher's own token first
  where the SPA derives one, so the scale holds wherever the
  stylesheets land.
- The canonical branding-token list in embed-example.html
  now covers every branding token the renderer reads: the
  typeface (`--font-family`), the brandbar surface and
  logo tint, the five timeline surface tokens, and the
  per-event-type colours, the derived-when-unset ones
  annotated as such.
- Modals shorter than the viewport now centre vertically
  instead of hanging from the top; a dialog taller than
  the viewport still starts at the top gap and scrolls,
  with the sticky header pinning as before.

### Fixed

- A property section heading's muted colour resolved to
  nothing: it read `--color-text-muted`, a token no
  stylesheet declares, with no fallback, so the heading
  silently inherited the body colour. It reads the derived
  `--color-muted` token now.
- A republished version URL no longer renders from the
  browser's HTTP cache under a verification failure. A
  publisher may re-emit a version under the URL it already
  used, so a returning visitor's browser can replay the
  previous publish: those bytes render, but they no longer
  hash to the revalidated manifest's claim for that version
  and no longer verify if the signing key changed with them.
  The renderer now checks a version's bytes against the
  manifest's `hashValue` before it accepts them, and re-reads
  a rejected version - and the priors its chain walk needs -
  past the HTTP cache before taking a second, final verdict.
  A failed badge therefore always describes what the origin
  serves now, never something the browser kept. A judging
  pass re-reads each version at most once; the proof modal's
  re-verify button asks the origin again and re-runs the
  manifest signature check, so a transient key-host failure
  clears on the click instead of outliving it.
- The events sidecar is revalidated on boot like the manifest
  it is named from. It is one mutable document under a stable
  URL that grows with every event a publisher records, so a
  replayed copy left the timeline showing an earlier state of
  the passport's history.
- The standalone verifier widget revalidates every artefact it
  reads. It answers what the origin serves right now, so a
  verdict taken from a copy the browser kept could describe an
  earlier publish while naming the current URL.
- A card at rest declares no filter. The live card passed a
  zero-length blur through `filter` whenever it wasn't being
  scrubbed, in the historical view on top of the desaturation
  and on the current version on its own. That changes no
  pixels, but it puts a card that isn't moving on the filter
  path for nothing; the blur now enters the chain only while
  a scrub is in flight, and leaves it again when the card
  settles.
- The verification chip's label sits on the orb's axis. It
  carried a 2px downward nudge as an optical correction,
  which overshot: the flex centring already lands the cap
  band on the axis, so the label read visibly low.

## [2.9.0] - 2026-08-12

### Added

- `locale` on either element states which language to render
  in, without overloading the standard `lang` attribute a
  shell may template everywhere for assistive tech and search
  engines. A tag pins (`locale="de"`, region stripped),
  `inherit` follows the language surrounding the element, and
  `auto` detects from the visitor's browser, which is what an
  absent attribute has always meant. Both keywords match in
  any casing. `locale` outranks `lang`,
  which is still read where no `locale` is given, so
  `locale="auto"` is how a page that sets `lang` everywhere
  keeps detection for this one element. In verifier mode the
  renderer hands the mounted widget an already-resolved
  locale, since `inherit` asks about the page around the
  element and the widget cannot see out of its shadow root.

### Fixed

- The sign-in hand-off tells the authorising system which
  language to answer in. The button behind a 401 on the
  private-properties endpoint sent only a return target, so a
  visitor reading a German passport could land on an English
  login page. It now carries the active locale as `locale`,
  the name this platform uses for it elsewhere. A login URL
  that already names a locale is left untouched, whichever
  spelling it uses, which is how an issuer opts out.

## [2.8.1] - 2026-08-12

### Fixed

- An `ecdsa-sd-2023` passport now reaches an authentic
  verdict on a host page that pins keys. The derived-proof
  path threw away the Multikey each proof's
  `verificationMethod` resolved to, so no ecdsa-sd entry
  could ever match `pinned-platform-key` /
  `pinned-issuer-key`. Both pin gates failed and every
  version was stored as failed - the chip read "Verification
  failed" and the proof modal "Signature mismatch" - while
  the proofs themselves, the manifest signature and the
  whole version chain had verified. The resolved key now
  rides on each proof result, is matched against both pin
  sets (only for a proof that actually verified), and counts
  authorities the way the `eddsa-jcs-2022` path does.
- The Issuer and platform columns of the per-version
  verdicts table fill in for `ecdsa-sd-2023` versions, and
  the proof rows are named and ordered issuer-first.
  Authority grouping matched key-path URLs only, which is
  how an eddsa-jcs proof set names its keys; an ecdsa-sd
  credential names a `did:web` method per authority. Those
  are now matched against the DIDs the snapshot declares,
  and where that leaves one of two groups unnamed - an
  issuer whose signing key lives under a `did:web` host of
  its own, which the passport does not declare - the group
  opposite an identified authority takes the remaining
  party, since a DPP is signed by exactly two. Three or
  more groups, or none identified, stay unattributed rather
  than guessed.
- The per-version verdicts table tells "not checked yet"
  apart from "does not apply". A version whose check has not
  run reads as the pending ellipsis in all three columns
  instead of borrowing the dash that v1's chain cell
  legitimately carries, and a check that ran and failed
  always renders the red X. That includes a failed version
  with nothing attributable in it - a verify that threw, a
  snapshot carrying no proof, a cryptosuite this build
  cannot read, proofs under keys nothing identifies - where
  both authority columns used to show the dash that reads as
  "nothing to check here". The dash stays where it belongs:
  a credential that carries one authority's proof only.
- A proof group neither rule can attribute keeps a name in
  the proof modal ("Authority", as the widget already showed)
  instead of rendering a nameless row.
- The standalone `<dpp-verifier>` widget verifies
  `ecdsa-sd-2023` passports. It called the `eddsa-jcs-2022`
  verifier directly, with no cryptosuite dispatch, so every
  derived proof failed on "bad signature encoding: not a
  z-prefixed multibase string" (an ecdsa-sd `proofValue` is
  base64url CBOR, not base58) and a valid passport read as
  "Only 0 of 2 entries verified". Both surfaces now go
  through one entry point that takes its pin sets as
  arguments, so the widget's own `pinned-platform-key` set
  applies where it previously would have inherited the
  renderer's element config.
- The widget's verdict orbs show their glyph again. It
  renders into its own shadow root, which a `<use href="#…">`
  cannot escape, and only the SPA host installed the bundled
  functional sprite - so the orbs came out as empty circles,
  standalone and nested alike. The widget installs the sprite
  into its own root now.
- Both surfaces attribute proofs to the issuer and the
  platform by one shared rule, weighing a matching pin, a
  key-path URL, a declared DID and the two-party structure
  in that order. The widget had a second rule for a pinning
  host page: every entry that matched no pin was the
  issuer's, which put a foreign passport's platform proofs,
  and a failed platform proof of its own, on the issuer's
  card. A pin now only strengthens the attribution, never
  replaces it.
- An embedding page's `lang` decides the widget's language.
  A locale the visitor had once picked in the passport
  widget is kept in `localStorage`, and that outranked
  `lang`, so a page rendering `<dpp-verifier lang="en">` came
  up in whatever language that visitor last chose and stayed
  there. The host `lang` now wins over a pick made anywhere
  else, whenever it names an available locale.
  A pick is stamped with the `lang` it was made under, so the
  one case it does not outrank is a choice the visitor made
  right there, on a page carrying this same `lang`: an
  in-page language picker still remembers, and an embedder
  that switches its own `lang` still overrides a choice from
  the version it served before. On a page that sets no
  `lang` the stored pick decides as it always did.
- `lang` reaches the widget in verifier mode. The renderer
  mounts a `<dpp-verifier>` in its own shadow root there, and
  the widget reads `lang` off its own element, so a
  `<transpareo-time-machine lang="de" verifier>` came up in
  the browser's language: the nested element found no `lang`
  of its own and cleared the one the renderer had set. The
  attribute now travels with the mounted widget, like the
  pinned platform keys already did.
- Language names in the footer picker start with a capital
  in every locale. The leading name comes from
  `Intl.DisplayNames`, which answers in the form a sentence
  would use, and 26 of the 40 bundled locales write language
  names lowercase there - Italian "rumeno", French
  "allemand", Russian "болгарский" - so those rows read as
  mid-sentence fragments beside their own native name
  ("rumeno" next to "Română"). CLDR keeps a separate rule for
  a list or menu (titlecase-firstword) that the Intl API has
  no parameter for; the picker applies it now, to the first
  word only and through the viewer's locale. Chinese,
  Japanese, Korean, Hindi and Bengali rows are unchanged,
  their scripts having no case. Sorting and the type-ahead
  filter are unaffected: both already ignore case.
- A locale code or property key that names an `Object`
  method no longer reaches the UI as a function. Both lookup
  tables the renderer keys by untrusted data - the native
  locale names and the publisher's icon map - are plain
  objects, so `"toString"` resolved off the prototype: the
  language picker threw where it called a string method on
  the result, taking the footer down with it, and the icon
  map would have spliced a function's source into a
  `<use href>`. Both read own properties only now.
- A picker row's right-hand hint is a real native name or
  nothing. It fell back to the uppercased locale code, so a
  DPP declaring a locale outside the 40 we ship names for
  rendered "PT-BR" next to "Brazilian Portuguese", which
  reads as data leaking into the UI rather than as a
  language.
- Language names the platform answers in the wrong language
  are ignored. `Intl.DisplayNames` does not fail for a locale
  an engine carries no data for: it resolves to a fallback
  and answers confidently in that instead, so a viewer whose
  language the browser lacks would have read English names
  beside correct native ones, with nothing downstream able to
  tell. The resolved locale is compared against the requested
  one now, and a mismatch leaves the row with the native name
  this project ships itself.

## [2.8.0] - 2026-08-09

### Fixed

- The page numbers in the gallery and lightbox pagination
  circles sit 1px lower, optically centred instead of
  geometrically centred a touch high.

### Added

- Every artefact fetch sends
  `Accept: application/ld+json, application/json`, so `src`
  can be the passport URL itself on a publisher that serves
  the HTML page and the JSON dataset from one URL via HTTP
  content negotiation (the EN 18216 baseline). The dataset
  such a URL returns is a single snapshot, rendered in the
  existing single-snapshot mode. The README now opens with
  that standards-mandated URL, explains that the full
  timeline needs the manifest (the version index the
  standardised APIs do not provide), and documents the
  manifest structure field by field.

## [2.7.0] - 2026-08-08

### Added

- The footer language picker now leads each row with what the
  viewer's current locale calls the language ("German" while
  browsing in English) and keeps the native name ("Deutsch")
  as a muted italic hint on the row's right edge; where both
  names coincide the native name stands alone. Rows sort by
  the leading name and re-sort on every language switch, and
  the type-ahead filter matches either name, so "deutsch"
  still finds German while browsing in English.

## [2.6.0] - 2026-07-31

### Added

- `<transpareo-time-machine>` exposes a read-only `state`
  property carrying the same detail as the
  `transpareo-time-machine:state` event, or `null` before the
  manifest has loaded. The event has no replay, so an
  integration script that attached its listener after the
  first dispatch previously stayed blind until the visitor
  scrubbed or switched locale. It is a live read, so it also
  answers "is the visitor on the current version right now"
  outside a listener.

### Fixed

- Modal overlays are now the scroll container: on wide and
  tablet viewports a swipe or wheel anywhere over the
  overlay, the gutters beside the dialog included, scrolls
  the dialog instead of dead-ending, and
  `overscroll-behavior: contain` keeps the locked page
  behind from moving. The dialog no longer caps at 90vh
  with an inner scrolling body; it grows with its content
  while the header stays sticky at the top, resting with
  the overlay gap and pinning flush once content scrolls
  under it. Applies to the proof, event, and library
  modals and to integration modals opened via
  `tm.openModal(...)`. While a modal is open, the page
  hands its reserved scrollbar slot to the overlay, so a
  single scrollbar shows at the window edge and the page
  behind keeps its width.
- The integration-hook docs describe the `additional` slot
  and the `:state` event accurately for more than one
  integration. Multiple slotted children are supported and
  project in source order; the event re-dispatches on every
  timeline step rather than only on a version change; and
  the example dedupes on a marker the integration owns
  instead of on the slot name, which two integrations would
  have raced on. No code change.

## [2.5.2] - 2026-07-25

### Fixed

- Dismissing a modal no longer closes the DPP history behind
  it. An open modal keeps one extra history entry so the
  platform Back gesture closes the dialog; popping that entry
  on Escape / X / Back landed on the same URL, which the hash
  sync read as a navigation to "no event focused" and
  collapsed the timeline. Same-hash history events are now
  ignored.

## [2.5.1] - 2026-07-24

### Changed

- The version-checks subtitle breaks the key count down per
  authority and names the issuer: "verified against 5 keys in
  your browser, 3 from the issuer (Nordic Wear) and 2 from
  Transpareo." The chain block (cryptosuite line and authority
  rows) no longer double-indents; it aligns with the subtitle.

### Fixed

- The ecdsa-sd version chain no longer reports every version as
  broken. The seed stamped each manifest `hashValue` and
  `priorVersionHash` with the flat JCS body hash, but the
  verifier recomputes an ecdsa-sd snapshot's chain hash over
  its RDFC canonical statements, so the two never matched on a
  selective-disclosure passport. The chain hash now lives in
  one module (`src/crypto/chain-hash.ts`) shared by the seed,
  the SPA chain walk, and the standalone verifier widget, so
  producer and consumer cannot drift apart. The widget also now
  reads `priorVersionHash` from `credentialSubject` for
  VC-shaped snapshots.

## [2.5.0] - 2026-07-24

### Added

- ecdsa-sd-2023 selective-disclosure verification. The SPA now
  verifies W3C ecdsa-sd-2023 selective-disclosure proofs
  (per-statement P-256) alongside the existing whole-document
  eddsa-jcs-2022 Ed25519 path, chosen by the proof's
  cryptosuite. An ecdsa-sd snapshot carries two proofs, the
  issuer's and the platform's counter-signature, each verified
  against the key its own `verificationMethod` resolves to, and
  the snapshot is authentic only when every proof verifies. The
  proof modal shows one authority row and key chip per proof
  plus the active snapshot's cryptosuite. The new path adds no
  dependencies (multibase base64url, a verify-only CBOR decoder,
  P-256 over WebCrypto, and a scoped RDFC-1.0 canonicalizer) and
  resolves the VC and transpareo JSON-LD contexts offline. A
  history that spans both cryptosuites verifies its version
  chain end to end, hashing each link in the prior version's
  own format.
- Login-gated private properties. A passport version can carry
  private rows withheld from the public snapshot and gated
  behind its `privateProperties` endpoint. The "Sign in for
  additional product data" affordance hands off to the
  authorising system's own login through a full-page redirect,
  the eIDAS / SSO / wallet flows the SPA cannot render itself,
  and merges the rows on the authenticated reload without ever
  touching credentials. The endpoint's derived credential is
  cryptographically verified, failing closed, before any
  private row renders.
- The browser Back button (and the mobile swipe-back gesture)
  now closes an open modal instead of navigating the host page
  away. While a dialog is open it keeps one extra history entry
  as a dismissal breakpoint; Escape, click-outside, and the
  close button pop that entry back off so the history stack
  stays balanced. Applies to every modal (proof, event,
  library, lightbox, and the public `openModal` API) and layers
  cleanly over the timeline's own hash navigation.

### Changed

- Numeric scalars, substance shares, and the weight quantity
  are read from the signed `{@value, @type}` typed-literal form
  and rendered by their explicit lexical value, no longer
  relying on hash-key order.
- The EPCIS events document's `@context` is now the EPCIS 2.0
  context and the transpareo vocab only, with the transpareo
  prefix declared inline. JSON-LD expansion and EPCIS XML
  conversion no longer depend on fetching a remote context or
  trip over the DPP contexts' redefined `@protected` terms, and
  the demo fixtures use valid 14-digit GS1 Digital Link GTINs.
- The proof modal labels the issuer generically as "Issuer", in
  both the per-version verdicts table header and the
  version-checks authority rows, instead of the economic
  operator's own name, which can run long; the full name is
  spelled out once in the version-checks intro. When a snapshot
  carries one issuer key and one platform key (the ecdsa-sd
  two-proof shape) that intro names both owners. New label key
  `cryptoProof.versionsCheck.summary.twoAuthorities` across all
  40 locales.

### Removed

- The in-SPA credential form is gone (the auth modal, its
  `X-Auth-Fields` challenge, and token handling); the
  private-properties redirect hand-off replaces it.

### Fixed

- The proof modal no longer overflows horizontally on narrow
  phones: the per-version verdicts table scrolls inside its own
  strip when it outgrows the viewport, and modal bodies clip
  sideways overflow instead of growing a second scrollbar.
- did:web key resolution shares the 15s fetch timeout of every
  other verify-path fetch, so a hung key host fails the check
  instead of spinning the verification chip forever.
- The verification chip's label sits on the orb's optical
  centre line.

## [2.4.0] - 2026-07-02

### Changed

- The EPCIS events document's platform signature is read from
  `transpareo:signature`; namespacing the key lets the events
  file validate against the EPCIS 2.0 schema, whose document
  `propertyNames` reject a bare `signature`. The old bare
  `signature` key is still accepted for older feeds.
- An event's raw view, Copy, and Download emit a full EPCIS
  2.0 `EPCISDocument` (the event wrapped in the served file's
  envelope) instead of a bare `ObjectEvent`, so the output
  drops straight into EPCIS tooling.

## [2.3.0] - 2026-07-02

### Changed

- The EPCIS event-details view renders `bizStep` and
  `disposition` as the bare CBV local term (`shipping`,
  `in_progress`) emitted by the events feed, spacing
  underscores for display.

## [2.2.0] - 2026-06-28

### Added

- Vietnamese (`vi`) UI label bundle, bringing the shipped
  locale count to 40. The picker lists it as "Tiếng Việt"
  whenever a DPP's `availableLocales` includes `vi`, and the
  standalone verifier honors `lang="vi"`.

### Fixed

- The language picker now renders native names for `bs`, `is`,
  `mk`, `sq`, and `sr` instead of an uppercased locale code.

## [2.1.0] - 2026-06-25

### Added

- Both `<transpareo-time-machine>` and `<dpp-verifier>` now
  honor the standard HTML `lang` attribute (e.g. `lang="de"`,
  region stripped) to pin the UI locale. It outranks the
  browser preference but not the user's stored pick, and only
  applies for locales that have a shipped label bundle. The
  standalone verifier benefits most: with no DPP
  `availableLocales` to detect from, it previously stayed on
  English regardless of the embedding page.

## [2.0.1] - 2026-06-23

### Fixed

- A draft preview (an unsigned, not-yet-published snapshot) no
  longer leaves the verification chip spinning on "Verifying"
  forever. A draft has nothing to verify, so the chip now
  reads a quiet "Not yet published" instead of a perpetual
  spinner or a misleading failure.
- Material composition rows whose substances carry no
  percentage no longer render a column of "0%" and an empty
  donut: with no quantities the breakdown shows the substance
  names (and ratings) alone, omitting the numbers and the
  ring.

## [2.0.0] - 2026-06-20

### Changed

- **BREAKING:** proof verification migrated to the standard
  W3C **eddsa-jcs-2022** Data Integrity cryptosuite, replacing
  the reduced `eddsa-jcs-sha256` profile. Each proof is now
  signed independently over `SHA-256(JCS(proofConfig)) ||
  SHA-256(JCS(document))` (proof config first), so any
  conformant Data Integrity verifier interoperates. The
  "Verified" verdict counts authorities by resolved key
  rather than by shared signature. Lockstep with the
  issuing side: a renderer on this version rejects
  snapshots still signed with the old profile, so a publisher
  must emit eddsa-jcs-2022 proofs together with this release.
- **BREAKING:** `SnapshotProof.type`, `cryptosuite`,
  `created`, and `proofPurpose` are now required (the suite
  signs them, so every entry carries them).

### Fixed

- The page stays legible when a publisher's `branding.css` is
  absent: neutral theme-token defaults live in a low-priority
  cascade layer that a host's `branding.css` still overrides.
- Full-state timeline connector lines no longer cross; the
  near-strip rails are ordered by span so a longer run sits
  above the shorter runs it spans.
