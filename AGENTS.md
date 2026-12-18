# AGENTS.md

## What this repo is
- MV3 browser extension (TypeScript + React + esbuild) for Arabic speakers learning English on YouTube: dual subtitles, vocab, SRS review. Targets desktop Chrome + Firefox.
- `src/manifest.json` is the manifest template; `scripts/build.mjs` stamps `version` from `package.json` and emits target-specific manifest/build output (`--target=chrome|firefox`, `--out=...`).
- Chrome build keeps keyed extension ID via `manifest.json` `key` and `minimum_chrome_version` 116. Firefox build removes Chrome-only keys and adds `browser_specific_settings.gecko` + MV3 `background.scripts` (event page).

## Commands (verified)
- Install: `npm install`
- Build Chrome: `npm run build` / `npm run build:chrome` (outputs `dist/`)
- Build Firefox: `npm run build:firefox` (outputs `dist-firefox/`)
- Watch (default target): `npm run watch`
- Typecheck: `npm run typecheck` (`tsc --noEmit`, strict; `chrome-types` included)
- Unit tests: `npm test` (`vitest run`; no `vitest.config.*`, tests use `fake-indexeddb/auto`)
- Single test file: `npx vitest run tests/translation.test.ts` (or any `tests/*.test.ts`)
- Full check: `npm run check` = `typecheck` -> `test` -> `build` (chrome) -> `build:firefox`
- E2E (live YouTube, Playwright Chromium): `npm run build && node scripts/e2e.mjs [videoId ...] [--headed]` (needs `npx playwright install chromium` once). Uses a temp profile; may synthesize timedtext when YouTube returns empty captions to automation.
- A11y (axe-core WCAG 2.1 A/AA on extension pages): `npm run a11y`
- Package: `npm run package:chrome` / `npm run package:firefox` (each builds target, verifies manifest version, writes `release/kalima-*-v<version>.zip` containing `kalima/` + `LICENSE`).

## Architecture / entrypoints (read these before changing behavior)
- Build entrypoints (`scripts/build.mjs`): `src/content/index.ts` -> `content.js`, `src/content/main-world.ts` -> `main-world.js`, `src/background/index.ts` -> `background.js`, popup/options/dashboard TSX -> matching bundles. All bundled as IIFE (`chrome116` / `firefox128` by target); content scripts must stay classic scripts.
- Content runtime split:
  - `src/content/main-world.ts` runs in YouTube MAIN world (`manifest` content_scripts `world: "MAIN"`, `document_start`): observes `fetch`/XHR for `/api/timedtext`, reads player caption tracks, asks player to load a track; posts data via `window.postMessage` using protocol in `src/content/bridge-protocol.ts`.
  - `src/content/index.ts` (isolated world) drives overlay/sync/word-card; `src/content/bridge.ts` is the message bridge; `src/content/captions/loader.ts` gets cues via captured timedtext -> direct fetch -> player-load capture fallback.
- Background/service worker: `src/background/index.ts` handles `kalima:*` messages (translation, vocab ops, dictionary, open options/dashboard). It is the only place reading the API key / calling Google. `translator.ts` does cache+dedupe+mode (`free` unofficial endpoint vs `cloud` official key) over IndexedDB.
- Storage: `src/shared/db.ts` (IndexedDB `kalima`, append-only migrations; v3 stores translations/secrets/usage/words/definitions/reviews) and `src/shared/settings.ts` (`chrome.storage.local` key `settings`, sanitized/merged with defaults). `shared/vocab.ts` / `shared/reviews.ts` bump storage version keys to notify other pages.
- UI pages: `src/popup/*`, `src/options/*`, `src/dashboard/*` (React). All UI strings live in `src/shared/i18n.ts` (AR default + EN; tests assert key parity). Learning content stays English by design.
- Message contract/types: `src/shared/translation-types.ts`, `src/shared/types.ts`. Keep `kalima:*` names/payload shapes consistent across content/background/pages.

## Repo-specific gotchas
- YouTube SPA navigation matters: content controller listens to `yt-navigate-finish` / `yt-page-data-updated` / `popstate`; don’t rely on full page loads only.
- `timedtext` is token/origin-sensitive on YouTube; caption capture in MAIN world is the core mechanism. Do not "simplify" to only direct caption fetches.
- Firefox target uses MV3 `background.scripts` and `world: "MAIN"` content script (requires modern Firefox, min set to 128). Verify MAIN-world capture on Firefox when changing caption bridge/manifest.
- Options-page-only privileged actions: `fromExtensionPage()` in `background/index.ts` intentionally blocks key management from content scripts; it accepts the real extension origin (`chrome-extension://` / `moz-extension://`) via `runtime.getURL`.
- Use `src/shared/extension-api.ts` (`ext` + `extensionOrigin`) for extension APIs; do not add new raw `chrome.*` usage in `src/`.
- `npm run package:*` builds the selected target and validates built manifest version == `package.json` version. Firefox zip is AMO-ready (manifest at root + `data_collection_permissions`); Chrome zip keeps a top-level `kalima/` folder for Load Unpacked docs.
- `tests/` cover pure/shared logic (translation batching/errors/cache, cue sync/translator, vocab/reviews, i18n parity, captions parsing, hygiene/perf). No real browser extension APIs in unit tests except minimal stubs.
- `docs/ARCHITECTURE.md` and `docs/MANUAL_TEST.md` are the manual/reference sources; keep README/docs aligned when support/commands change.
- `.gitignore` excludes `dist/`, `dist-firefox/`, `node_modules/`, `release/`, `.e2e-*` artifacts. No CI workflow files in repo.
