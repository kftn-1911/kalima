// Accessibility check of Kalima's own pages with axe-core (WCAG 2.1 A/AA rules).
// Loads dist/ into Chromium with a throw-away profile and sample vocabulary; no network needed.
// Usage: npm run build && node scripts/a11y.mjs [--headed]     (CHROMIUM_PATH as for e2e)
import { chromium } from 'playwright';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const EXT = 'chrome-extension://nfedjngmdjdfgidipjgnfbhojffiianl';
const axeSource = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const profile = await mkdtemp(join(tmpdir(), 'kalima-a11y-'));

const ctx = await chromium.launchPersistentContext(profile, {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: !process.argv.includes('--headed'),
  viewport: { width: 1280, height: 800 },
  ignoreDefaultArgs: ['--disable-extensions'],
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--disable-features=DisableLoadExtensionCommandLineSwitch'],
});
// Offline: answer the dictionary from a fixture, block everything else external.
await ctx.route('https://**/*', (route) => {
  const url = route.request().url();
  if (url.startsWith('https://api.dictionaryapi.dev/')) {
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ word: 'reading', phonetic: '/ˈɹiːdɪŋ/', meanings: [{ partOfSpeech: 'noun', definitions: [{ definition: 'The act of reading.', example: 'Reading is fun.' }], synonyms: [] }] }]) });
  }
  return route.abort();
});

const results = [];
async function audit(name, page, prepare) {
  if (prepare) await prepare(page);
  await page.evaluate(axeSource); // via DevTools: the pages' CSP (rightly) forbids inline scripts
  const r = await page.evaluate(async () => {
    const res = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } });
    return res.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 4).map((n) => n.target.join(' ')) }));
  });
  results.push({ name, violations: r });
  console.log(`\n${r.length ? 'ISSUES' : 'OK    '}  ${name}`);
  for (const v of r) console.log(`   [${v.impact}] ${v.id}: ${v.help}\n      ${v.nodes.join('\n      ')}`);
}

try {
  const DAY = 86_400_000, now = Date.now();
  const w = (word, ar, over = {}) => ({
    id: word, word, translation: ar, status: 'learning', addedAt: now - DAY, updatedAt: now - DAY, encounters: 3, lookups: 1, lastSeenAt: null,
    contexts: [{ sentence: `I keep reading the word ${word} in videos.`, sentenceAr: 'جملة', videoId: 'jNQXAC9IVRw', videoTitle: 'Me at the zoo', timeSec: 5, addedAt: now - DAY }],
    ...over,
  });
  const fixture = {
    format: 'kalima-vocabulary', version: 2, exportedAt: new Date().toISOString(),
    words: [w('reading', 'قراءة'), w('known', 'معروف', { status: 'known' }),
      // A French word translated into Hebrew, so the language switcher and right-to-left translations show up.
      w('pain', 'לחם', { id: 'fr:pain', lang: 'fr', translationLang: 'he' }), w('due', 'مستحق', { srs: { ease: 2.5, interval: 1, reps: 1, lapses: 1, due: now - DAY, lastReviewedAt: now - 2 * DAY } })],
    reviews: [{ wordId: 'due', at: now - 2 * DAY, result: 'forgot', interval: 1, ease: 2.3 }, { wordId: 'due', at: now - DAY / 2, result: 'remembered', interval: 1, ease: 2.3 }],
  };
  const fixturePath = join(profile, 'fixture.json');
  await writeFile(fixturePath, JSON.stringify(fixture));

  const page = await ctx.newPage();
  // Fixed languages, whatever the test browser's own languages are: Arabic interface, English studied.
  await page.goto(`${EXT}/popup.html`);
  await page.evaluate(() => chrome.storage.local.set({ settings: { uiLanguage: 'ar', studyLanguage: 'en', translationLanguage: 'ar' } }));
  await audit('Settings page', page, async (p) => { await p.goto(`${EXT}/options.html`); await p.waitForSelector('main'); });
  await audit('Popup', page, async (p) => { await p.goto(`${EXT}/popup.html`); await p.waitForSelector('main'); });
  await audit('Vocabulary (empty)', page, async (p) => { await p.goto(`${EXT}/dashboard.html`); await p.waitForSelector('.empty'); });
  await audit('Vocabulary (words + dictionary panel)', page, async (p) => {
    await p.setInputFiles('input[type=file]', fixturePath);
    await p.waitForSelector('.row:not(.head)');
    await p.click('.cell-word b:text-is("reading")');
    await p.waitForSelector('.panel .meaning');
  });
  await audit('Review start', page, async (p) => { await p.click('.tabs button:nth-child(2)'); await p.waitForSelector('.hero-number'); });
  await audit('Review card (revealed)', page, async (p) => {
    await p.click('.start-review');
    await p.waitForSelector('.flash-word');
    await p.click('.show-arabic');
    await p.waitForSelector('.flash-ar');
  });
  await audit('Statistics', page, async (p) => {
    await p.keyboard.press('Escape');
    await p.click('.tabs button:nth-child(3)');
    await p.waitForSelector('.tile');
  });
} finally {
  await ctx.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}

const total = results.reduce((n, r) => n + r.violations.length, 0);
console.log(`\n${results.length} pages checked, ${total} rule violation${total === 1 ? '' : 's'}.`);
process.exit(total ? 1 : 0);
