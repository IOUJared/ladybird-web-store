# Ladybird Web Store agent guide

## What this is

A WebExtension for the Ladybird browser that turns addons.mozilla.org (AMO) into a store for Ladybird: an
"Add to Ladybird" button on AMO pages that installs the Firefox add-on into Ladybird, plus a compatibility
analyzer and opt-in conversion layer for Firefox add-ons. A companion patch for upstream Ladybird adds
`browser.management.install` so installs take one click. See `docs/PLAN.md`.

## Stack and entry points

- Language and runtime: plain JavaScript (no bundler) for the extension; Node 26 for tests and scripts.
- Framework: none. WebExtension MV2 (`browser.*`) as implemented by Ladybird.
- Main entry point: `extension/manifest.json`.
- Key directories: `extension/` (the add-on), `test/` (node --test), `scripts/` (build, e2e), `ladybird-patch/`
  (upstream Ladybird patch; local only and gitignored until it goes upstream as a Ladybird PR), `docs/research/` (facts the code relies on).

## Commands

| Task | Command |
| --- | --- |
| Install | `npm ci` |
| Test | `npm test` |
| Lint | `npm run lint` |
| Build | `npm run build` (writes `dist/ladybird-web-store.xpi`) |
| E2E | `npm run e2e` (headless `ladybird --load-extension`, live AMO; `-- --patched <binary>` for the patched path) |
| Sync bundles | `npm run sync-source` (regenerates committed `*.bundle.js`; `npm run check-source` fails on drift) |

## Architecture and boundaries

- `extension/src/lib/` holds pure logic (AMO URL/API parsing, zip reading, manifest analysis, conversion). It must
  run unchanged in Node tests and in the extension, so it has no DOM or `browser.*` access.
- The content script only reads/rewrites AMO DOM and messages the background; network, downloads and installs
  happen in the background script.
- Install path is feature-detected: `browser.management.install` (patched Ladybird) or download + guided
  `about:extensions` install (stock Ladybird).

## Conventions and gotchas

- Never spoof the User-Agent; AMO's "Download Firefox" UI is rewritten client-side instead.
- The original Mozilla-signed XPI is always the default install; converted packages are unsigned and opt-in.
- `--load-extension` is ignored when a Ladybird for the same profile already runs; e2e uses `--temporary-profile`.
- Do not edit the user's Ladybird checkout at `~/code/ladybird`; the patch work uses `.build/ladybird`.

## Verification before completion

1. `npm test`, `npm run lint`, `npm run build` pass.
2. `npm run e2e` shows "Add to Ladybird" on an AMO add-on page in headless Ladybird.

## Domain glossary

| Term | Meaning |
| --- | --- |
| AMO | addons.mozilla.org, Mozilla's add-on site and API (v5) |
| XPI | A zipped, Mozilla-signed Firefox add-on package |
| Stock path | Install via download + about:extensions "Install from file" |
| Patched path | Install via `browser.management.install` from `ladybird-patch/` |

## Decisions

- 2026-12-20: Grill skipped — user said "Go" and is away (goal mode); lead defaulted the design in `docs/PLAN.md`.
- 2026-12-20: Ladybird already runs MV2 extensions and verifies AMO signatures, so the "conversion layer" is a
  compatibility analyzer plus opt-in unsigned repackaging, not a runtime rewrite.
- 2026-12-20: Workers use `meta/muse-ember-1.1` variant `xhigh`, as the user asked.
- 2026-12-20: Shipped tree = gauntlet run `lws` round-6 builder-2 (judge 97, QA 0 material). Its history and
  evidence are in `docs/GAUNTLET-NOTES.md`; GUI install evidence is in `docs/verification/README.md`.
- 2026-12-20: Edit ESM sources in `extension/src/`, then `npm run sync-source`; the committed classic bundles let
  `extension/` load as-is, and lint/tests fail if they drift.
- 2026-12-20: Analysis runs automatically only for packages ≤ 15 MB (decimal); scans stop at 100 MB of JS and are
  then reported as "not fully analyzed", never "works".
