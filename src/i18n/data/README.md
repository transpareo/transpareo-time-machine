# UI labels

One JSON file per locale. The keys are stable, and
`en.json` is the source of truth: every key is added
there first.

English and German are written by hand. The other 38
locales come from DeepL through the backend task
`time_machine:translate_labels`, which sends each label
with its note from `../label-notes.json` as context;
every answer is read and accepted one by one before it
is written here. A label goes from the German, with the
platform glossary; the keys listed under `fromEnglish`
in the notes file, where the English word is the clearer
one, go from the English, without the glossary.

`labels.ts` lazy-loads each locale through Vite's
`import.meta.glob`, so only the active locale's bundle
ships to the user. English is bundled synchronously
as the fallback for missing keys / failed loads.

## Translation status

Ambiguous single-word labels (event types, statuses)
carry the domain sense - e.g. "Recall" as a product
recall and "Actor" as the acting party, not a performer.

Every non-English file mirrors the full key set in
`en.json`; there are no keys silently falling back to
English at runtime.

## Known caveats

### `byActor` style differs by locale

The English template renders `by Anna Schmidt`,
preposition + name. The European Latin-script
translations all chose preposition equivalents
(`von`, `par`, `por`, `di`, `door`, `av`, `af`, …) so
the output reads naturally:

- de: `von Anna Schmidt`
- fr: `par Anna Schmidt`

The translations for `ja`, `ko`, `zh`, `ru`, `uk`, and
`tr` chose label-style with a colon (`担当: …` /
`автор: …` / `ekleyen: …`) rather than a preposition.
Output:

- ja: `担当: Anna Schmidt`
- ru: `автор: Anna Schmidt`

Functional but stylistically inconsistent; refine if a
different idiom reads better.

### Counts

A label that carries a count sets the number where no
word agrees with it: after a colon
(`Verified versions: {count}`) or in parentheses
(`Verify all versions ({count})`). One wording then
reads right for every number in every language, so no
key splits into a one and a many form; the catalog spec
fails a key ending in `Plural` or `.one`.

### Brand name

The catalogs name no brand. The platform's name reaches
a label through a placeholder: `verifiedByPlatform` reads
`Verified by {name}`, and `{name}` is the passport's
`platform.name`, printed as published. Translators keep
`{name}` as written; the placeholder-parity spec fails a
catalog that drops or renames it.

### Regulatory enums

The `eventType.*` and `status.*` keys map to EU DPP
regulatory states. Where official translations exist
(German Rückruf, French rappel, etc.), the file uses
those.

## Adding a new key

1. Add the key + English value to `en.json`.
2. Update `Labels` consumers in `src/components/` to
   use `t(i18n.labels, key)`.
3. Add the German value to `de.json` and a note to
   `../label-notes.json` saying where the label shows and
   what each placeholder holds. The other 38 values come
   from `time_machine:translate_labels`. The test suite
   enforces key and placeholder parity across all
   locales, so a missing or mistyped entry fails
   `npm test`.
4. Run `npm run check` to type-check the updated consumers.

## Adding a new locale

1. Drop a new `<code>.json` mirroring `en.json`'s
   key set.
2. Add the native name to `NATIVE_NAMES` in
   `src/i18n/index.ts`.
3. The picker shows it automatically when the DPP's
   `availableLocales` lists the code.
