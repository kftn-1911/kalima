# Architecture

## Overview

```
 YouTube tab (www.youtube.com)                               Kalima's own pages & worker (chrome-extension://…)
┌────────────────────────────────────────────────────────┐   ┌──────────────────────────────────────────────┐
│ MAIN world: main-world.js (document_start)             │   │ background.js (service worker, event-driven) │
│  · observes the player's /api/timedtext responses      │   │  · Google Cloud Translation v2 client        │
│  · reads the caption track list from #movie_player     │   │  · cache-first, de-duplicated, batched       │
│  · can ask the player to load a caption track          │   │  · only reader of the API key                │
│        ▲ window.postMessage (kalima-main/-content)     │   ├──────────────────────────────────────────────┤
│        ▼                                               │   │ options.html (React): key, usage, cache      │
│ Isolated world: content.js                             │◄─►│ popup.html (React): status, styling, # due   │
│  · Controller: navigation → captions → sync            │   │ dashboard.html (React): words · review · stats│
│  · CueTranslator: look-ahead translation batches       │   ├──────────────────────────────────────────────┤
│  · SubtitleSync: <video> events + rAF while playing    │   │ IndexedDB "kalima": translations, secrets,   │
│  · SubtitleOverlay + WordCard: shadow DOM in player    │   │ usage, words, definitions, reviews           │
│  · saved-word marks, encounter counting                │   └──────────────────────────────────────────────┘
└────────────────────────────────────────────────────────┘     chrome.runtime messages between the two sides
        chrome.storage.local: settings + key-change and vocabulary-change signals (storage.onChanged)
```

| Path | Role |
|---|---|
| `src/manifest.json` | MV3 manifest (version is injected from `package.json` at build time) |
| `src/content/main-world.ts` | Runs in the page's JS world; caption capture and player access |
| `src/content/bridge*.ts` | Typed postMessage protocol between the two worlds |
| `src/content/index.ts` | Controller: navigation, loading, state, popup status |
| `src/content/captions/tracks.ts` | Choosing the English track, video id / caption URL helpers |
| `src/content/captions/loader.ts` | Three-step caption retrieval (below) |
| `src/content/captions/parse.ts` | json3 / srv3 / legacy XML → clean cues; auto-caption phrase grouping |
| `src/content/sync.ts` | Cue lookup (binary search) and playback synchronization |
| `src/content/overlay/` | Shadow-DOM subtitle renderer, the word card (`word-card.ts`) and their CSS |
| `src/content/tokenize.ts` | Splits a subtitle into clickable words |
| `src/shared/settings.ts` | Typed settings with defaults, validation and change events |
| `src/content/cue-translator.ts` | Look-ahead translation of subtitle lines (batches, retries) |
| `src/background/index.ts` | Service worker: message router, sender checks |
| `src/background/google.ts` | Cloud Translation v2 client, batching, error classification |
| `src/background/translator.ts` | Cache-first translation, in-flight de-duplication, usage counter, key storage |
| `src/shared/db.ts` | IndexedDB schema with append-only migrations, transactional read-modify-write |
| `src/shared/vocab.ts` | Vocabulary model: save/merge without duplicates, statuses, encounters, backup format, import validation, CSV |
| `src/shared/speech.ts` | Pronunciation with the browser's speech synthesis |
| `src/background/dictionary.ts` | Free Dictionary API client (definitions only) with local cache |
| `src/dashboard/` | Vocabulary page (React): word list (`dashboard.tsx`), review session (`review.tsx`), statistics and chart (`stats.tsx`), pure filter/sort/group helpers (`model.ts`) |
| `src/shared/srs.ts` | SM-2 scheduler, due logic and review-queue ordering (pure) |
| `src/shared/reviews.ts` | Review history store, atomic answer recording, daily statistics, review preferences |
| `src/shared/translation-types.ts` | Message types and user-facing error texts |
| `src/popup/` | Popup UI |
| `src/options/` | Settings page (API key, usage, cache, privacy) |
| `scripts/build.mjs` | esbuild bundling + static assets + generated icons |
| `scripts/e2e.mjs` | Live YouTube end-to-end test in Chromium |

### Technology choices
- **TypeScript (strict)** everywhere; **React** only for extension pages (popup, later the dashboard).
- **The overlay on YouTube is plain TypeScript + DOM**, not React: it runs on every YouTube page, so it
  stays small (≈17 KB) and only touches the DOM when the visible line changes.
- **esbuild** instead of a framework bundler: content scripts must be classic (non-module) scripts, and
  esbuild builds all entries as IIFE in well under a second.
- **Vitest** for unit tests, **Playwright + Chromium** for live end-to-end tests.

## How captions are obtained

YouTube lists caption tracks in the player response (`captions.playerCaptionsTracklistRenderer.captionTracks`).
Since 2025 YouTube often requires a proof-of-origin token on caption requests, so fetching a track URL directly
can return an empty body. Kalima therefore tries, in order:

1. **Captured response** — the MAIN-world script wraps `fetch`/`XMLHttpRequest` and keeps copies of
   `/api/timedtext` responses the player itself received (read-only; requests are not modified).
2. **Direct fetch** of the track URL with `fmt=json3` (works when no token is needed).
3. **Ask the player** to load the English track (`setOption('captions','track', …)`), then capture that
   response. If captions were off, they are switched back off once the data arrives, so YouTube's own
   caption preference is left as it was. YouTube's caption box is hidden by CSS while Kalima is active.

This is why Kalima works whether or not YouTube's CC button is on.

**Track choice:** uploaded English (`en`, `en-US`, `en-GB` preferred) beats auto-generated English.
Auto-generated (ASR) tracks arrive as word fragments in a rolling window; `groupWords` rebuilds readable
phrases, breaking on sentence punctuation, pauses over 1.2 s, 14 words / 80 characters, or 7 s.

## Synchronization

- Cues are sorted and made non-overlapping, so the active cue is a binary search on `video.currentTime`.
- While the video plays, one `requestAnimationFrame` loop runs per tab; it stops when paused. `seeking`,
  `seeked`, `ratechange`, `pause` and `timeupdate` trigger a single update, so seeking while paused and
  speed changes are reflected immediately.
- The DOM is updated only when the active cue index changes.
- In-page navigation (`yt-navigate-finish`, `popstate`) aborts the previous load (AbortController) and
  starts again; stale player data for the previous video is ignored by comparing video ids.
- During ads (`.ad-showing`) subtitles are hidden because the `<video>` time belongs to the ad.

## Overlay

- A host element inside `#movie_player` with a **shadow root**: it follows theater mode and fullscreen,
  YouTube's CSS can't change it, and ours can't affect YouTube.
- Text is inserted with `textContent` only (caption text is never treated as HTML).
- Font size is defined for a 720 px-tall player and scaled with a `ResizeObserver`.
- Subtitles lift automatically above the control bar while it is visible (`:host-context(:not(.ytp-autohide))`).
- `click`, `dblclick`, `mousedown`, `pointerdown`, … are stopped at the subtitle block, so clicking a word
  never pauses the video or toggles fullscreen.

## Storage and persistence

- Settings: `chrome.storage.local` (validated on read; unknown keys dropped, ranges clamped; if storage is
  unavailable Kalima runs on defaults instead of failing).
- IndexedDB database `kalima` in the extension's origin (`src/shared/db.ts`), with the `unlimitedStorage`
  permission so Chrome won't evict it under disk pressure. Stores: `translations` (cache), `secrets`
  (API key), `usage` (characters per month) — version 1; `words` (vocabulary, keyPath `id`, indexes
  `status`/`addedAt`) and `definitions` (dictionary cache) — version 2; `reviews` (one record per answer,
  auto-increment key, indexes `at`/`wordId`) — version 3. Migrations are `if (oldVersion < n)` steps that only
  ever add stores, so updates never drop data (unit-tested by upgrading populated v1 and v2 databases).
  Spaced-repetition state lives on the word record (`srs`, absent until the first review), so it needed no
  migration.
- Vocabulary writes go through one IndexedDB read-modify-write transaction (`dbUpdateRecords`), so the service
  worker (saving from YouTube) and the dashboard (editing) can never overwrite each other's changes.
  After each change `vocabVersion` in `chrome.storage.local` is bumped: open YouTube tabs refresh their word
  marks and an open dashboard reloads its list.
- One record per normalized word (`id` = lower case, straight apostrophe): saving again updates the record
  (status, newest context first, max 10 contexts) instead of creating a duplicate. A word record holds the word,
  translation (and its language), status (`learning` = To Learn, `known`, `ignored` = Don't Learn), contexts (sentence, its translation, video
  id/title, second), dates, `encounters` (appearances in watched subtitles) and `lookups` (card clicks).
- Backups: `{ format: "kalima-vocabulary", version: 2, exportedAt, count, words, reviews }` (version 1 files,
  without reviews, still import; files from a newer Kalima are refused with a message). Import validates every
  record (unknown fields dropped, video ids checked, lengths and ranges capped) and merges with existing words:
  earliest add date, newest status/translation, union of contexts, largest counters, and the review schedule of
  whichever copy was reviewed most recently. Review answers are de-duplicated by word + time.
- `translationKeyVersion` in `chrome.storage.local` changes whenever the key is saved/removed, so open
  YouTube tabs resume translating immediately.
- The fixed manifest `key` pins the extension ID, which keeps the storage origin stable across rebuilds,
  updates and folder moves. Removing the extension deletes its data (Chrome behavior).

## Translation: two Google services, the user chooses

Settings → *Translation service* offers exactly two options, both Google Translate. The worker uses only the
chosen one; there is no fallback from one to the other.

| Mode | Endpoint | Notes |
|---|---|---|
| **free** (default without a key) | `POST translate.googleapis.com/translate_a/t?client=gtx` (form fields `q=…`) | The address Google's own translate widgets use. No key, `credentials: 'omit'` (no Google cookies). Not an official API: refusals (429/403) or a changed response format surface as `free-blocked` on the translation line and are retried after 20 s. Batches of ≤ 40 lines / 3,500 characters. Added at the user's request, as the no-cost option. |
| **cloud** (default when a key is saved) | `POST translation.googleapis.com/language/translate/v2` | Official API with the user's key, design below. Only these characters are counted as billed. |

The choice is stored in IndexedDB (`secrets` store, `translationMode`); changing it makes open YouTube tabs
retry immediately. Both modes share the translation cache, so switching costs nothing for lines already seen.

### Official Cloud API design

The original requirement was "official Google Cloud Translation API, no hard-coded credentials".
For a personal, locally installed extension the safest practical design is:

- You create an **API key** in your own Google Cloud project, restricted to the *Cloud Translation API*
  only, with a daily quota cap ([setup guide](GOOGLE_CLOUD_SETUP.md)). You paste it into Kalima's options page.
- The **Basic (v2)** endpoint is used because it is the edition that accepts API keys; v3 needs OAuth or a
  service-account private key, which cannot be kept secret in an extension.
- The key is stored in the extension's IndexedDB (never in source code, never in git) and used **only by the
  service worker**. Content scripts and YouTube's page cannot read it. Saving, testing and removing the key
  is only accepted from Kalima's own pages (checked by sender origin), not from content scripts.
- The key travels in the `X-Goog-Api-Key` header, so it never appears in a URL.
- Requests go from the service worker straight to `translation.googleapis.com`; no third-party server
  sees your key, text or vocabulary.
- A backend proxy would only add protection if the extension were distributed to other people (the key
  would then live on the server). For a single user it adds a server to run and a new party that sees
  your data, so it is not used. If you ever publish the extension, put a proxy in front of the key.
- Translations are cached (IndexedDB, keyed by whitespace-normalized text) so a line is sent once.
  Concurrent requests for the same line (two tabs, overlapping batches) share one Google request.
- Batches follow Google's limits (≤100 segments and ≤4,500 characters per request).
- There is no silent fallback: if the key is missing or a request fails, the translation line shows the
  error (classified: invalid key, API disabled, billing, key restrictions, quota, network) instead of
  using another provider. Quota/network/server errors are retried after 20 s; configuration errors
  wait until the key changes.

### Look-ahead translation (content script)
`CueTranslator` keeps the next 12 lines translated. When one of them is missing it requests a batch of
30 lines starting just behind the playhead. Seeking moves the window. Results stay in memory for the
video; the service-worker cache makes reloads and other tabs free. Only lines you reach are ever sent.
Auto-generated captions are translated phrase by phrase (as displayed), so their translation can read less
naturally than uploaded captions, which are written as full sentences.

## Word card and vocabulary flow

1. Pointer rests on a word for 350 ms → preview card; click (pointerdown) → pinned card. The card lives in the
   subtitle stack (anchored above it), so it moves with the subtitles when they lift above YouTube's controls.
2. The card asks the service worker for `kalima:lookupWord` (the saved record, or the word's translation from the
   translation cache / Google) and `kalima:define` (dictionary, cached) in parallel.
3. Save / Known / Don't Learn (or **S**) → `kalima:saveWord` with the sentence, its translation (if already
   translated), video id, title and second. The tab marks the word immediately; other tabs and the dashboard
   follow via `vocabVersion`.
4. Saved words seen in displayed subtitle lines are queued and sent as `kalima:recordEncounters` every 15 s
   (and when the page is hidden). These are statistics only and don't trigger refreshes.
5. Keyboard: a capture-phase listener handles only **S** and **Esc**, only while a card is open and focus is not in
   a text field, and stops them from reaching YouTube. No other keys are touched.
6. Pronunciation uses the browser's speech synthesis (offline, nothing sent by Kalima). The dashboard can
   also play the dictionary's recorded audio file when one exists.

### Why dictionaryapi.dev
Google Cloud Translation gives translations, not definitions, examples or parts of speech. The Free Dictionary
API (https://dictionaryapi.dev) is free, keyless and English-only, so it is used **only** for English
definitions, phonetics and audio links — never as a translator. It is called with the single word you open,
results (including "not found", rechecked after a week) are cached in the `definitions` store, and failures are
shown as a message in the card/panel. Inflected forms (e.g. "learned") and names may have no entry.

## Review system (Phase 4)

**Scheduler** (`srs.ts`, SM-2 with two answers):

| Answer | Repetitions | Interval | Ease | Lapses |
|---|---|---|---|---|
| Remembered (SM-2 quality 4) | +1 | 1 d → 6 d → round(interval × ease), max 365 d | unchanged | — |
| Forgot | reset to 0 | 1 d | −0.20 (min 1.3) | +1 (not for a never-reviewed word) |

New words start at ease 2.5. Classic SM-2 lowers ease by 0.54 on each failure; the smaller step keeps forgotten
words from getting stuck at very short intervals. The next due time is the *start* of the target day, and a
word counts as due until the end of its due day, so one sitting a day covers everything.

**Queue** (`buildQueue`): only To Learn words. First, due words that have been reviewed before, ordered by
lapses (most forgotten first), then frequency (`encounters + lookups`, i.e. how often you meet the word in
videos), then due time. Then never-reviewed words, most frequent first, then oldest saved, limited to
*New words per day* minus the new words already started today (derived from the history: words whose first
answer is today). A word forgotten during a session is re-inserted three cards later and stays in the session
until remembered.

**Recording** (`recordReview`): one IndexedDB transaction over `words` and `reviews` updates the word's `srs`
and appends `{ wordId, at, result, interval, ease }`, so schedule and history can never disagree. Then
`vocabVersion` is bumped, so the popup, other dashboards and YouTube tabs stay current.

**Statistics** (`summarize`, `dailyStats`, pure functions over the history and words): answers and accuracy today,
streak (consecutive days with answers, still counting yesterday's streak before today's first review), due
today / tomorrow, new waiting, words saved today, mature words (interval ≥ 21 d), and per-day remembered /
forgot / saved counts for the chart. The chart is a stacked bar chart drawn in SVG at its real pixel width,
with hover tooltips, keyboard-focusable days and a table view; its two colours were checked for colour-vision
deficiency and contrast against the dark background.

**Preferences**: `reviewPrefs` in `chrome.storage.local` (new words per day, pronounce on show).

## Network requests

| When | Destination | What is sent |
|---|---|---|
| Watching a video | `www.youtube.com/api/timedtext` | The caption request YouTube itself makes for that video |
| Translation line on, line not yet cached — free mode | `translate.googleapis.com/translate_a/t` | Subtitle lines to translate; no key, no cookies |
| Translation line on, line not yet cached — official mode | `translation.googleapis.com/language/translate/v2` | Subtitle lines to translate; API key in a header |
| You open a word card for a word not yet translated | the chosen one of the two above | That single word |
| You open a word card / dictionary panel for a word not yet cached | `api.dictionaryapi.dev/api/v2/entries/en/<word>` | That single English word (no key, no identifiers) |
| You press ▶ (recorded pronunciation) in the dictionary panel | the audio URL given by the dictionary (`api.dictionaryapi.dev/media/…`) | Nothing but the request for the audio file |

Nothing else. No analytics, no telemetry, no vocabulary upload.

## Error handling

Every failure ends in a visible, specific message; nothing fails silently and nothing falls back to another provider.

| Where | What you see |
|---|---|
| Captions | Status in the player and the popup: no captions in the studied language / live broadcast / not started / could not load (with Retry) |
| Translation | The translation line shows the classified Google error (no key, invalid key, API disabled, billing, restrictions, quota, network); quota and network errors retry after 20 s |
| Word card | Translation or dictionary errors inside the card; a failed save shows “Not saved: …” |
| Database (worker) | Vocabulary/history errors are returned as readable messages (e.g. disk full), not as translation errors |
| Dashboard | Any failed database action shows a message at the bottom of the page |
| Extension updated under an open tab | “Kalima was updated — reload this YouTube tab.” (popup offers Reload) |

## Performance

- The content script does no work while the video is paused (rAF only while playing; binary search for the
  current line). Translation is look-ahead and cached; dictionary results are cached.
- YouTube tabs get word statuses from the `status` index keys only (no word records are read), so a save stays
  cheap with tens of thousands of words.
- The dashboard renders 200 rows at a time; filtering/sorting 10,000 words takes ~0.1 s in total over all sort
  orders, a search keystroke ~10 ms (measured in `tests/performance.test.ts`, which also covers 50,000 review
  answers and a 4-hour auto-captioned track).

## Accessibility

`npm run a11y` audits all of Kalima's pages with axe-core (WCAG 2.1 A/AA + best practices); it reports 0
violations. Pages use real headings, labelled controls, table semantics for the word list, visible focus rings,
keyboard shortcuts for review (Space, 1/2, arrows, Esc) and respect *reduce motion*. The chart has keyboard-
focusable days, tooltips and a table view. Translations and studied text carry their own `lang` and `dir` (right to left for Arabic, Hebrew, Persian, Urdu).
Subtitle words inside the YouTube player are mouse/touch targets (YouTube owns keyboard focus there).

## Known limits
- Videos with no captions in the studied language at all (neither uploaded nor auto-generated) can't be subtitled:
  Kalima has no speech recognition.
- Live broadcasts (while live), Shorts in the Shorts player, embedded players on other sites, `m.youtube.com`
  and YouTube Music are not supported (see the table in the README).
- The translation cache is never pruned automatically (a year of daily viewing is in the tens of MB); it can be
  cleared on the settings page at any time without losing vocabulary.
- Inflected forms (“learned”, “cats”) are saved as written; the dictionary may have no entry for them.
- YouTube changes its internals from time to time. The parts that depend on them are isolated in
  `main-world.ts`, `tracks.ts` and the `#movie_player` / `.ytp-*` selectors, and every failure is shown as
  a status in the player and the popup instead of failing silently.
