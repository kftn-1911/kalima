# Kalima (كلمة) — Learn languages on YouTube

A Chrome extension (Manifest V3) for learning a language from YouTube videos: subtitles in the language you study
with clickable words, a translation into your own language (Google Translate — free, or the official Cloud API with
your key), a private vocabulary collection stored on your own computer, and spaced-repetition review. 35 languages,
on both sides. It started as a tool for Arabic speakers learning English, which is still the default.

**[اقرأ بالعربية](README.md)** · English version

Kalima is free and open source ([MIT license](LICENSE)). The interface is in Arabic or English (*Interface language*
in the popup or settings); a new install starts in Arabic when it translates into Arabic, in English otherwise.

**Install a release (no tools needed):** download `kalima-v<version>.zip` from
[Releases](../../releases/latest), unzip it, open `chrome://extensions`, turn on **Developer mode**, click
**Load unpacked** and pick the `kalima` folder. Translation works immediately through free Google Translate;
an official Google Cloud key is optional ([docs/GOOGLE_CLOUD_SETUP.md](docs/GOOGLE_CLOUD_SETUP.md)).

**Make a release:** `npm install`, then `npm run package` builds the extension and writes
`release/kalima-v<version>.zip` (the version comes from `package.json`). Attach that zip to a GitHub Release.

## Install (development build)

Requirements: Google Chrome 116+ (or any Chromium browser), Node.js 20+.

```powershell
npm install
npm run build
```

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and choose the `dist` folder.
3. Kalima's settings page opens on first install, with the language you study and the language you translate into at
   the top. The translation line works right away with **free Google
   Translate** (no key). Optionally switch to the official Google Cloud Translation API with your own key
   for a reliable, contracted service ([docs/GOOGLE_CLOUD_SETUP.md](docs/GOOGLE_CLOUD_SETUP.md)).
4. Pin Kalima from the puzzle-piece menu, open a YouTube video, and click the Kalima icon for subtitle settings.

After pulling new code: `npm run build`, then press the reload button on Kalima's card in `chrome://extensions`.
YouTube tabs that were already open need a reload (the popup offers a button for that).

### Your data survives updates
The manifest contains a fixed public `key`, so the extension ID is always
`nfedjngmdjdfgidipjgnfbhojffiianl`, no matter where the folder lives. Chrome keys stored data by extension ID, so
rebuilding, reloading, moving the folder or updating the code keeps your settings, cached translations and
vocabulary (the automated test checks this by restarting the browser and installing a newer version). Only
**Remove** in `chrome://extensions` deletes the data — make a backup first (**Back up** in the vocabulary page).

## Using it

- Open any `youtube.com/watch` video that has captions in the language you study (uploaded or auto-generated).
  Kalima picks the best track in that language (uploaded beats auto-generated) and shows it over the video.
  (The examples below use the default, English translated into Arabic.)
- YouTube's own caption box is hidden while Kalima is showing subtitles (switch this off in the popup).
  You don't need to turn on YouTube's CC button.
- **Word card.** Rest the mouse on a word for a moment to preview it; click it to keep the card open.
  The card shows the word's translation (Google Translate), its first English definition and
  part of speech, a 🔊 pronunciation button, and **★ Save to learn**, **✓ Known**, **⊘ Don't learn** and
  **Details & dictionary →**; for a saved word also **🗑 Remove** (with **Undo**). Clicking never pauses or plays the video.
  - Keyboard while a card is open: **S** saves the word as *To Learn*, **Esc** closes the card. (Kalima doesn't
    use **K**: that is YouTube's play/pause key.)
  - Saving a word that is already saved updates it (status, and the new sentence is added to its contexts) —
    there are never duplicates. The card shows the current status of saved words.
  - Each saved word keeps the sentence you met it in, its translation, the video title and the exact
    second in the video (up to 10 contexts per word).
  - Saved words are colored in the subtitles by status: To Learn orange (and underlined), Known teal, Don't Learn
    grey. Colors can be changed or switched off in the popup (*Saved words*). Every time a saved word appears in a subtitle you
    watch, its *seen* counter goes up (frequency).
- **Vocabulary page** (popup → **My vocabulary**, or *Details* in a word card):
  - Totals for To Learn / Known / Don't Learn (click one to filter), search across words, Arabic, sentences and
    video titles, filter by video, sort by newest, oldest, most frequent or A→Z, grouped by the day you added them.
  - Each row: word with 🔊, Arabic, the context sentence with the word highlighted and a link that opens the video
    at that moment, status (change it right there), times seen, time added.
  - Tick rows to change status or delete in bulk (deleting asks first).
  - Click a row for the **dictionary panel**: word, phonetics, 🔊 device voice and ▶ recorded pronunciation
    (when the dictionary has one), Arabic (editable), status, parts of speech with definitions and examples,
    similar words, and every sentence you met it in (English + Arabic, linked to the video).
  - **Back up** downloads everything as a JSON file — words, review progress and review history; **Import**
    restores or merges one (words you already have are merged, nothing is lost; older backups still import);
    **Export CSV** gives a spreadsheet of the words shown (opens correctly in Excel with Arabic).
  - Sort by **Due for review** to see what comes up next; the *Review* column says `new`, `today`, `tomorrow`,
    `in 6 days` or `overdue 2 d`.
- **Review** (popup → **Review (N)**, or the Review tab; N = words waiting today):
  - Each card shows the English word (pronounced aloud, can be switched off) and the sentence you met it in,
    linked to the video moment. Try to recall the meaning, then **Show Arabic** (<kbd>Space</kbd>) reveals the
    translation and the sentence's Arabic. Answer **✗ Forgot** (<kbd>1</kbd> / <kbd>←</kbd>) or
    **✓ Remembered** (<kbd>2</kbd> / <kbd>→</kbd>). <kbd>Esc</kbd> ends the session.
  - Scheduling is SM-2: a remembered word comes back after 1 day, then 6 days, then at intervals that grow by
    the word's ease factor (×2.5 to start). A forgotten word comes back later in the same session and again
    tomorrow, and its ease drops a little, so it is shown more often from then on.
  - Order: due words you have forgotten most often first, then words you meet most often in videos, then the
    longest overdue; then new words (most frequent first), up to **New words per day** (default 20, adjustable on
    the Review tab).
  - Only *To Learn* words are reviewed. "I know this well" and "Don't Learn" on a card take the word out of review.
  - The word's dictionary panel shows its next review date, interval, ease, times forgotten and every answer.
- **Statistics** tab: answers today and % remembered, day streak, words due today and tomorrow, words saved today,
  well-learned words (interval ≥ 21 days), and a 14-day chart of remembered / forgotten answers (hover for the
  numbers, or open it as a table).
- **Translation line** (below the original one, in its own direction): lines near the playhead are translated in batches
  just before they are needed; seeking translates around the new position. Each distinct line is sent to
  Google once and then served from the local cache, including after reloads and in other tabs.
- Popup: master on/off switch, the language you study and the language you translate into, both lines on/off, size and color for each line, background
  opacity, position. Changes apply instantly. Font sizes scale with the player, so they stay proportional in
  fullscreen. The popup also shows the Arabic status (lines translated, or the exact problem and a button to
  fix it).
- Settings page: interface language, translation service (free Google Translate or the official Cloud API), API key (save & test, remove), characters sent to Google this month, cache size and
  clearing, and the list of everything Kalima contacts.
- Auto-generated captions arrive word by word; Kalima regroups them into readable phrases using
  pauses and punctuation.

## Development

| Command | What it does |
|---|---|
| `npm run build` | Production build into `dist/` |
| `npm run watch` | Rebuild on change (then reload the extension) |
| `npm run typecheck` | TypeScript strict check |
| `npm test` | Unit tests (captions, sync, tokenizer, settings, translation client, cache, look-ahead, vocabulary store, DB migrations, backup/import, dictionary client, dashboard filters, SM-2 scheduling, review queue, review history, statistics) |
| `npm run e2e` | Loads `dist/` into Playwright's Chromium and tests live YouTube videos (all phases, ~7 min) |
| `npm run a11y` | Accessibility audit (axe-core, WCAG 2.1 A/AA) of the popup, settings, vocabulary, review and statistics pages |
| `npm run check` | typecheck + tests + build |
| `npm run package` | build + `release/kalima-v<version>.zip` for a GitHub Release |

The unit tests also include scale tests (10,000 words, 50,000 review answers, a 4-hour auto-captioned video — each
with a time budget) and repository hygiene checks (every file valid UTF-8, no hard-coded Google API keys).

`npm run e2e` needs `npx playwright install chromium` once. Set `CHROMIUM_PATH` to use another Chromium build.
Branded Google Chrome no longer accepts `--load-extension`, which is why the test uses Chromium.

**Limits of the automated test.** YouTube detects automation-controlled browsers: it returns *empty* caption
files even to its own player, and stops the video stream after about a minute. When that happens the test
answers the caption request with synthetic captions (reported at the end of the run), so capture, parsing, sync,
rendering, clicks, navigation and settings are still tested live on YouTube. Google Cloud Translation and the
dictionary are also answered by the test itself (no real key is ever used in tests); it checks the request
Kalima sends, the key handling, caching, error display and the Arabic line's sync and direction, then saving
words from the card and the S key, the dashboard, the dictionary panel, backup/delete/restore, that the
vocabulary survives a browser restart and an extension update, and a complete review session (order, keyboard,
re-showing forgotten words, scheduling, history, statistics, popup count) — but the final link, YouTube
serving real captions, can only be confirmed in a normal Chrome window. If subtitles don't appear there, open
DevTools on the YouTube tab and run `window.__kalimaDebug` in the console: it lists what Kalima asked for and
what YouTube returned.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how it works and why.

## Privacy

- No account, no registration, no analytics, no browsing history.
- Settings, cached translations, your API key and your **vocabulary** live only in this Chrome profile (Kalima's
  private database; the key is unreadable by web pages and content scripts). Vocabulary is never uploaded; backups
  are files you download yourself.
- Network requests: YouTube's caption endpoint for the video you watch; Google Translate with the subtitle
  lines (while the translation line is on) or the single word of a word card you open — `translate.googleapis.com`
  (free mode: no key, no cookies) or `translation.googleapis.com` (official API, your key), whichever you chose; and
  `api.dictionaryapi.dev` with the single English word whose card or dictionary panel you open (no key, no
  identifiers; results are cached). Nothing else. Full list in
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#network-requests).

## Roadmap

| Phase | Scope | Status |
|---|---|---|
| 1 Foundation | MV3 setup, YouTube detection, English caption capture & display, sync, customization popup | **Done** |
| 2 Dual subtitles | Google Cloud Translation (EN→AR) via the service worker, API-key setup page, translation cache, Arabic RTL line + its own styling | **Done** |
| 3 Vocabulary | Word card (word translation, definition, pronunciation, save, Known / Don't Learn), S shortcut, IndexedDB vocabulary, saved-word highlighting & frequency, dashboard, dictionary panel, backup/import, CSV | **Done** |
| 4 Learning | SM-2 review (English first → reveal Arabic → remembered / forgot), review history, due-date sorting, daily statistics | **Done** |
| 5 Polish | Shorts / live / missing-caption handling, clear error messages, scale tests and a cheaper status lookup, accessibility audit and fixes, encoding & credential guards, manual test checklist | **Done** |
| After release | Arabic interface (RTL, default), free Google Translate mode, status colors, remove with undo, release zip (`npm run package`) | **Done** |
| Languages | Study French, Spanish, German, Italian, Portuguese, Turkish, Russian, Japanese, Korean or Chinese as well as English; a separate vocabulary, review queue and statistics per language | **Done** |
| For everyone | 35 languages to study and to translate into, right-to-left on both sides, first-install defaults from the browser's languages, language choice on the settings page | **Done** |

## The language you study and your own language

The popup (and the top of the settings page) has two menus, *Language I'm learning* and *Translate into*, each with
English, Arabic, French, Spanish, German, Italian, Portuguese, Turkish, Russian, Japanese, Korean, Chinese, Dutch, Polish, Swedish, Danish, Norwegian, Finnish, Czech, Greek, Ukrainian, Romanian, Hungarian, Hebrew, Persian, Urdu, Hindi, Bengali, Tamil, Indonesian, Malay, Vietnamese, Thai, Filipino and Swahili.

- Kalima shows the video's captions in the language you study (when the video has them) and translates them into
  your language with Google Translate.
- Defaults: settings saved before this choice existed keep English → Arabic. A new install picks the translation
  language from the browser's languages: the first one that is not English (so an English-language browser with
  Arabic among its preferred languages still gets Arabic) and studies English; with only English, it studies
  Spanish translated into English. See `defaultsForBrowser` in `src/shared/languages.ts`.
- Choosing the same language in both menus swaps them.
- Right-to-left languages (Arabic, Hebrew, Persian, Urdu) are shown right to left, on either side.
- Each saved word records the language its translation is in (`translationLang`, absent = Arabic), so changing the
  translation language never mislabels older words. CSV exports have `language` and `translation_language` columns.
- **Each language has its own vocabulary.** Saved words are stored under their language, so French *pain* (bread)
  and English *pain* are different words. The vocabulary page has a language selector; the list, review and
  statistics follow it. A full backup contains every language; CSV exports have a `language` column.
- Words are split with the browser's own word segmentation (`Intl.Segmenter`), which also handles Japanese and
  Chinese (no spaces). French and Italian elisions are split off (*l'école* → *école*).
- Pronunciation uses a browser voice of the word's language.
- Dictionary definitions are English-only (dictionaryapi.dev); for other languages the card shows the
  translation and says so.
- Storage: English word ids are unchanged since v0.1, so existing vocabularies need no migration. Words of other
  languages are stored as `<code>:<word>` (`fr:pain`) with a `lang` field. See `src/shared/languages.ts`.

## Interface language

Kalima's own interface is in **Arabic** (right-to-left) or **English**: popup, settings, vocabulary, review,
statistics, the word card and every message. Switch under *Interface language* in the popup or settings.
Learning content stays in the language you study: subtitles and saved words; dictionary definitions are English (parts of speech
also get an Arabic label). Shortcuts use physical keys, so **S** and **1 / 2** work with an Arabic keyboard layout;
in review, ← / → point at the button on that side. All texts live in `src/shared/i18n.ts`; a unit test checks
that Arabic and English offer exactly the same texts.

## Which YouTube pages work

| Page | Kalima |
|---|---|
| `youtube.com/watch?v=…` (incl. playlists, theater, fullscreen, autoplay to the next video) | ✔ |
| `youtube.com/live/…` **replays** of past streams | ✔ (normal captions once the stream has ended) |
| A broadcast that is **live right now**, or a premiere that hasn't started | ✘ — the player shows why. YouTube publishes the full subtitle file only after the stream ends |
| **Shorts** (`youtube.com/shorts/…`) | ✘ in the Shorts player — the popup offers **Open as a normal video**, where it works |
| Videos with no captions in the language you study (uploaded or auto-generated) | ✘ — shown as “No … subtitles for this video”; Kalima has no speech recognition |
| Ads | Subtitles are hidden while an ad plays |
| Miniplayer (after leaving the watch page) | Subtitles stop; they come back when you return to the video |
| YouTube embedded in other sites, `m.youtube.com`, YouTube Music, youtube-nocookie.com | ✘ — not part of this extension's permissions |

## License

[MIT](LICENSE) — free to use, change and share.
