// End-to-end check against live YouTube: loads dist/ into Playwright's Chromium and verifies
// subtitles load, follow playback, survive seek/pause/speed changes and in-page navigation,
// and that clicking a word does not pause the video.
// Usage: npm run build && node scripts/e2e.mjs [videoId ...] [--headed]
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1';
import { chromium } from 'playwright';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
// The browser profile goes in a short temp path: Chrome's storage files fail past Windows' 260-char path limit.
const profile = await mkdtemp(join(tmpdir(), 'kalima-e2e-'));
const shots = join(root, '.e2e-shots');
const headed = process.argv.includes('--headed');
const ids = process.argv.slice(2).filter((a) => !a.startsWith('--'));
// Defaults: a talk with uploaded English captions, and a video that only has auto-generated ones.
const videos = ids.length ? ids : ['arj7oStGLkU', 'jNQXAC9IVRw'];

await rm(shots, { recursive: true, force: true });
await mkdir(shots, { recursive: true });

const launch = (ext = dist) => chromium.launchPersistentContext(profile, {
  // CHROMIUM_PATH: use a specific Chromium build (branded Google Chrome ignores --load-extension).
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: !headed,
  viewport: { width: 1280, height: 800 },
  locale: 'en-US',
  // Recent Chromium ignores --load-extension unless this feature is switched off.
  ignoreDefaultArgs: ['--disable-extensions'],
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--disable-features=DisableLoadExtensionCommandLineSwitch',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});
const ctx = await launch();
let ctx2 = null;
let updatedDir = null;

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); };

const page = ctx.pages()[0] ?? await ctx.newPage();
{
  // Fresh install: languages come from the browser's (this test browser only lists English, so: English
  // interface, studying Spanish translated into English). Then the checks below use the long-standing
  // defaults (English studied, Arabic translation) with an English interface.
  const p0 = await ctx.newPage();
  await p0.goto('chrome-extension://nfedjngmdjdfgidipjgnfbhojffiianl/popup.html');
  await p0.waitForSelector('main');
  let fresh = null;
  for (let i = 0; i < 20 && !fresh?.settings; i++) {
    fresh = await p0.evaluate(async () => ({ settings: (await chrome.storage.local.get('settings')).settings, langs: [chrome.i18n.getUILanguage(), ...await chrome.i18n.getAcceptLanguages()] }));
    if (!fresh.settings) await p0.waitForTimeout(250);
  }
  const fs = fresh?.settings ?? {};
  const englishOnly = (fresh?.langs ?? []).every((l) => /^en\b/i.test(l));
  check('fresh install: languages come from the browser', englishOnly
    ? fs.uiLanguage === 'en' && fs.studyLanguage === 'es' && fs.translationLanguage === 'en'
    : !!fs.translationLanguage, `${fresh?.langs?.join(',')} → ui ${fs.uiLanguage}, ${fs.studyLanguage} → ${fs.translationLanguage}`);
  await p0.reload();
  await p0.waitForSelector('main');
  const shownLangs = await p0.$$eval('select', (els) => els.map((e) => e.value));
  check('fresh install: the popup shows those languages', shownLangs[0] === fs.studyLanguage && shownLangs[1] === fs.translationLanguage, shownLangs.join(' → '));
  await p0.evaluate(() => chrome.storage.local.set({ settings: { uiLanguage: 'en' } }));
  await p0.close();
}
page.on('console', (m) => {
  const loc = m.location()?.url ?? '';
  if (m.text().includes('[Kalima]') || (m.type() === 'error' && loc.startsWith('chrome-extension://'))) console.log(`   page ${m.type()}:`, m.text(), loc);
});
// YouTube serves empty caption bodies to automation-controlled browsers (its bot check rejects the
// player's token), even to its own player. When that happens, the test answers the request with
// synthetic json3 captions so everything after the network (capture, parsing, sync, rendering,
// clicks, navigation) is still exercised for real. Videos where this happened are listed at the end.
const realCaptions = new Set();
const syntheticCaptions = new Set();
// Synthetic lines in other studied languages (used only if YouTube sends an empty caption body).
const FIXTURE_LINES = {
  fr: (i) => `Ligne ${i} : j'apprends le français à l'école.`,
  es: (i) => `Línea ${i}: aprendo español en la escuela.`,
  de: (i) => `Zeile ${i}: ich lerne Deutsch in der Schule.`,
};
function fixtureJson3(asr, lang = 'en') {
  const events = [];
  const other = FIXTURE_LINES[(lang ?? 'en').split('-')[0]];
  for (let i = 0; i < 450; i++) {
    const start = i * 2000;
    if (other) {
      events.push({ tStartMs: start, dDurationMs: 1900, segs: [{ utf8: other(i) }] });
    } else if (asr) {
      const words = ['this', 'is', 'test', 'line', String(i), 'about', 'learning', 'English'];
      events.push({ tStartMs: start, dDurationMs: 1900, wWinId: 1, segs: words.map((w, k) => (k ? { utf8: ` ${w}`, tOffsetMs: k * 200 } : { utf8: w })) });
    } else {
      events.push({ tStartMs: start, dDurationMs: 1900, segs: [{ utf8: `Test line ${i}: learning English with Kalima.` }] });
    }
  }
  return JSON.stringify({ events });
}
await ctx.route('**/api/timedtext**', async (route) => {
  const u = new URL(route.request().url());
  const tag = `${u.searchParams.get('v')} lang=${u.searchParams.get('lang')} kind=${u.searchParams.get('kind')} pot=${u.searchParams.has('pot')} by=${route.request().resourceType()}`;
  let res = null, body = '';
  try { res = await route.fetch(); body = await res.text(); } catch { /* network error */ }
  if (res && res.ok() && body.length > 10) {
    realCaptions.add(u.searchParams.get('v'));
    console.log(`   net timedtext REAL ${body.length} chars  ${tag}`);
    return route.fulfill({ response: res, body });
  }
  syntheticCaptions.add(u.searchParams.get('v'));
  console.log(`   net timedtext EMPTY from YouTube (status ${res?.status() ?? 'error'}) -> synthetic  ${tag}`);
  return route.fulfill({ status: 200, contentType: 'application/json; charset=UTF-8', body: fixtureJson3(u.searchParams.get('kind') === 'asr', u.searchParams.get('lang')) });
});
page.on('pageerror', (e) => { if (String(e.stack).includes('chrome-extension://')) console.log('   page exception:', e.message); });

const overlay = () => page.evaluate(() => {
  const host = document.getElementById('kalima-overlay-host');
  const line = host?.shadowRoot?.querySelector('.line.en');
  const status = host?.shadowRoot?.querySelector('.status');
  return {
    mounted: !!host?.isConnected,
    text: line && !line.hidden ? line.textContent : null,
    words: line ? line.querySelectorAll('.w').length : 0,
    status: status?.textContent ?? null,
    nativeHidden: document.documentElement.classList.contains('kalima-hide-native-captions'),
  };
});
const video = (fn) => page.evaluate(fn);

async function dismissConsent() {
  // EU consent interstitial: decline non-essential cookies.
  if (page.url().includes('consent.')) {
    const btn = page.getByRole('button', { name: /reject all/i }).first();
    if (await btn.isVisible().catch(() => false)) { await btn.click(); await page.waitForLoadState('domcontentloaded'); }
  }
}

async function waitForText(timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const o = await overlay().catch(() => null);
    if (o?.text) return o;
    await page.waitForTimeout(500);
  }
  return overlay();
}

async function testVideo(id, i) {
  console.log(`\n=== Video ${id} ===`);
  if (i === 0) {
    await page.goto(`https://www.youtube.com/watch?v=${id}`, { waitUntil: 'domcontentloaded' });
    await dismissConsent();
  } else {
    // In-page (SPA) navigation, the way a user clicks a recommended video.
    await page.evaluate((vid) => {
      const a = document.createElement('a');
      a.href = `/watch?v=${vid}`;
      document.querySelector('ytd-app')?.appendChild(a);
      a.click();
    }, id);
  }
  await page.waitForSelector('#movie_player video', { timeout: 30000 });
  const diag = await page.evaluate(() => ({
    url: location.href,
    extensionInPage: !!window.__kalimaMainInstalled,
    contentScript: document.documentElement.dataset.kalima ?? 'not started',
    duration: document.querySelector('#movie_player video')?.duration,
    playability: document.getElementById('movie_player')?.getPlayerResponse?.()?.playabilityStatus?.status ?? null,
  }));
  console.log('   diag:', JSON.stringify(diag));
  check(`[${id}] extension scripts injected`, diag.extensionInPage);
  await video(() => { const v = document.querySelector('#movie_player video'); v.muted = true; v.play().catch(() => {}); });
  // Skip past any intro silence.
  await page.waitForTimeout(1500);
  await video(() => { const v = document.querySelector('#movie_player video'); if (!document.querySelector('.ad-showing') && Number.isFinite(v.duration) && v.duration > 40) document.getElementById('movie_player').seekTo(30, true); });

  const o1 = await waitForText();
  if (!o1.text) {
    const dbg = await page.evaluate(() => ({
      log: window.__kalimaDebug ?? null,
      tracks: (document.getElementById('movie_player')?.getPlayerResponse?.()?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [])
        .map((t) => `${t.languageCode}/${t.kind ?? 'manual'}`).join(' '),
    }));
    console.log('   debug:', JSON.stringify(dbg, null, 1));
  }
  check(`[${id}] overlay mounted inside the player`, o1.mounted);
  check(`[${id}] English subtitle shown`, !!o1.text, JSON.stringify(o1.text));
  check(`[${id}] words are clickable spans`, o1.words > 0, `${o1.words} words`);
  check(`[${id}] YouTube's own captions hidden`, o1.nativeHidden);
  await page.screenshot({ path: join(shots, `${id}-playing.png`) }).catch(() => {});

  // Playback advances the subtitle.
  const seen = new Set([o1.text]);
  for (let k = 0; k < 12 && seen.size < 3; k++) { await page.waitForTimeout(1000); seen.add((await overlay()).text); }
  check(`[${id}] subtitle follows playback`, seen.size >= 3, `${seen.size} distinct lines in ~12s`);

  // Seeks and speed changes go through YouTube's player API, as a user's would.
  // Seek: subtitle must match the new position immediately (even while paused).
  await video(() => { const v = document.querySelector('#movie_player video'); v.pause(); });
  const before = (await overlay()).text;
  await video(() => { const v = document.querySelector('#movie_player video'); if (Number.isFinite(v.duration)) document.getElementById('movie_player').seekTo(Math.max(0, Math.min(v.duration - 5, 90)), true); });
  await page.waitForTimeout(800);
  const after = await overlay();
  const t = await video(() => document.querySelector('#movie_player video').currentTime);
  check(`[${id}] seek while paused updates subtitle`, after.text !== before, `t=${t.toFixed(1)}s ${JSON.stringify(after.text)}`);

  // Playback must actually be moving before timing checks (after a seek the video may buffer).
  const curT = () => video(() => document.querySelector('#movie_player video').currentTime);
  const startAt = async (frac = 0.25) => {
    // YouTube can reload the stream after a seek; wait until the duration is known again.
    for (let k = 0; k < 30; k++) {
      if (await video(() => Number.isFinite(document.querySelector('#movie_player video').duration))) break;
      await page.waitForTimeout(500);
    }
    await page.evaluate((frac) => {
      const v = document.querySelector('#movie_player video');
      if (Number.isFinite(v.duration)) document.getElementById('movie_player').seekTo(Math.max(0, Math.min(v.duration * frac, 60)), true); // leave room before the end
      document.getElementById('movie_player').playVideo();
    }, frac);
  };
  const waitPlaying = async () => {
    const t0 = await curT();
    for (let k = 0; k < 30; k++) { await page.waitForTimeout(500); if ((await curT()) > t0 + 0.3) return true; }
    return false;
  };

  // Speed change.
  await video(() => { document.getElementById('movie_player').setPlaybackRate(2); });
  await startAt();
  const moving = await waitPlaying();
  const t2a = await curT();
  const seen2 = new Set();
  for (let k = 0; k < 5; k++) { await page.waitForTimeout(700); seen2.add((await overlay()).text); } // short: the 19 s video must not end
  const t2b = await curT();
  check(`[${id}] works at 2x speed`, moving && seen2.size >= 3, `${seen2.size} lines while video advanced ${(t2b - t2a).toFixed(1)}s in ~5s`);
  await video(() => { document.getElementById('movie_player').setPlaybackRate(1); });

  // Clicking a word must not pause the video. Hover first: moving the mouse over the player shows
  // YouTube's controls and Kalima lifts the subtitles above them, as a real pointer would follow.
  await startAt(0.05); // early: the short test video must not reach its end during this check
  await waitPlaying();
  const lineBox = await page.evaluate(() => {
    const l = document.getElementById('kalima-overlay-host')?.shadowRoot?.querySelector('.line.en');
    const r = l?.getBoundingClientRect();
    return r && r.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
  });
  if (lineBox) { await page.mouse.move(lineBox.x, lineBox.y, { steps: 5 }); await page.waitForTimeout(500); }
  const measureWord = () => page.evaluate(() => {
    const w = document.getElementById('kalima-overlay-host')?.shadowRoot?.querySelector('.w');
    if (!w) return null;
    const r = w.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  // Lines change every ~2 s and each Arabic line has its own height, so the English line moves at every
  // change. Start aiming right after a new line appears (and its Arabic is in), like a person reading it.
  const lineBefore = (await overlay().catch(() => null))?.text;
  await waitFor(async () => { const o = await overlay().catch(() => null); return o?.text && o.text !== lineBefore ? o : null; }, 5000);
  await waitFor(async () => { const l = await lines(); return l.ar && !/pending/.test(l.arClass ?? '') ? l : null; }, 1000);
  // Aim like a person: move onto the word, let the subtitles settle (they lift while YouTube's
  // controls are visible), and re-aim until the word stays put.
  let wordBox = await measureWord();
  for (let k = 0; k < 4 && wordBox; k++) {
    await page.mouse.move(wordBox.x, wordBox.y, { steps: 3 });
    await page.waitForTimeout(250);
    const again = await measureWord();
    if (!again || (Math.abs(again.x - wordBox.x) < 2 && Math.abs(again.y - wordBox.y) < 2)) break;
    wordBox = again;
  }
  if (wordBox) {
    // Record the highlight right after the click handler ran: the selection is (correctly)
    // cleared when the next subtitle line appears, which can happen within milliseconds.
    await page.evaluate(() => {
      window.__kalimaClickSelected = null;
      const root = document.getElementById('kalima-overlay-host').shadowRoot;
      root.addEventListener('pointerdown', (e) => {
        const w = e.target;
        window.__kalimaClickTarget = `${w.tagName}.${w.className}`;
        setTimeout(() => { window.__kalimaClickSelected = !!w.classList?.contains('selected'); }, 0);
      }, { capture: true, once: true });
    });
    await page.mouse.click(wordBox.x, wordBox.y);
    await page.waitForTimeout(100);
    const selected = await page.evaluate(() => window.__kalimaClickSelected === true);
    await page.waitForTimeout(600);
    const paused = await video(() => document.querySelector('#movie_player video').paused);
    check(`[${id}] clicking a word keeps the video playing`, !paused);
    check(`[${id}] clicked word is highlighted`, selected, selected ? '' : `pointerdown target: ${await page.evaluate(() => window.__kalimaClickTarget)}`);
  } else {
    check(`[${id}] clicking a word keeps the video playing`, false, 'no word on screen to click');
  }
  await page.screenshot({ path: join(shots, `${id}-clicked.png`) });
}

// ---- Phase 2: Google Cloud Translation, mocked at the network layer --------------------------
// No real key is used in tests. The mock checks the request shape and answers like Google does.
const TEST_KEY = 'AIzaTEST-not-a-real-key-1234';
const googleCalls = [];
let googleMode = 'ok'; // 'ok' | 'api-disabled'
function arFor(q, tl = 'ar') {
  if (tl && tl !== 'ar') return `[${tl}] ${q}`; // other translation languages: marked with their code
  const m = /^Test line (\d+): learning English with Kalima\.$/.exec(q);
  if (m) return `السطر التجريبي ${m[1]}: تعلّم الإنجليزية مع كلمة.`;
  if (q === 'Good morning! How are you today?') return 'صباح الخير! كيف حالك اليوم؟';
  return `ترجمة: ${q}`;
}
await ctx.route('https://translation.googleapis.com/**', async (route) => {
  const req = route.request();
  const body = JSON.parse(req.postData() ?? '{}');
  googleCalls.push({ url: req.url(), key: req.headers()['x-goog-api-key'], body });
  if (googleMode === 'api-disabled') {
    return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: { code: 403, message: 'Cloud Translation API has not been used in project 123 before or it is disabled.', status: 'PERMISSION_DENIED', details: [{ reason: 'SERVICE_DISABLED' }] } }) });
  }
  if (req.headers()['x-goog-api-key'] !== TEST_KEY) {
    return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] } }) });
  }
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { translations: body.q.map((q) => ({ translatedText: arFor(q, body.target) })) } }) });
});

// Free Google Translate address, mocked the same way (no real requests in tests).
const freeCalls = [];
await ctx.route('https://translate.googleapis.com/**', async (route) => {
  const req = route.request();
  const q = new URLSearchParams(req.postData() ?? '').getAll('q');
  freeCalls.push({ url: req.url(), headers: req.headers(), q });
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(q.map((x) => arFor(x, new URL(req.url()).searchParams.get('tl')))) });
});

const lines = () => page.evaluate(() => {
  const root = document.getElementById('kalima-overlay-host')?.shadowRoot;
  const en = root?.querySelector('.line.en');
  const ar = root?.querySelector('.line.ar');
  return {
    en: en && !en.hidden ? en.textContent : null,
    ar: ar && !ar.hidden ? ar.textContent : null,
    arClass: ar?.className ?? null, arDir: ar?.dir ?? null, arLang: ar?.lang ?? null, arHidden: ar ? ar.hidden : null,
    order: root ? [...root.querySelectorAll('.stack > .line')].map((l) => l.classList[1]) : [],
  };
});
const seek = (t) => page.evaluate((t) => { const p = document.getElementById('movie_player'); p.seekTo(t, true); p.playVideo(); }, t);
async function waitFor(fn, timeout = 15000) {
  const end = Date.now() + timeout;
  for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await page.waitForTimeout(300); }
}

async function testTranslation(id) {
  console.log('\n=== Phase 2: Arabic translation ===');
  // A fresh install uses free Google Translate. The key flow below needs the official API, so choose it first
  // (free mode is checked separately after the key is saved).
  {
    const pre = await ctx.newPage();
    await pre.goto('chrome-extension://nfedjngmdjdfgidipjgnfbhojffiianl/options.html');
    await pre.waitForSelector('.mode.on');
    check('fresh install: free Google Translate is selected', /free/i.test((await pre.textContent('.mode.on:has-text("Google")')) ?? ''));
    // Phase 1 ran in free mode and cached its lines; start the key flow from an empty cache.
    pre.on('dialog', (d) => d.accept());
    const clearBtn = pre.locator('button:has-text("Clear saved translations")');
    if (await clearBtn.isEnabled()) { await clearBtn.click(); await pre.waitForSelector('button:has-text("Clear saved translations"):disabled'); }
    check('Phase 1 subtitles were translated in free mode', freeCalls.length > 0, `${freeCalls.length} free requests`);
    await pre.click('.mode:has-text("Cloud Translation API") input');
    await pre.waitForSelector('.mode.on:has-text("Cloud Translation API")');
    await pre.close();
  }
  await page.goto(`https://www.youtube.com/watch?v=${id}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#movie_player video', { timeout: 30000 });
  await page.evaluate(() => { const v = document.querySelector('#movie_player video'); v.muted = true; v.play().catch(() => {}); });
  await waitForText();
  await seek(20);

  // 1. No key yet: a clear notice instead of a translation, nothing sent to Google.
  const noKey = await waitFor(async () => { const l = await lines(); return l.arClass?.includes('err') ? l : null; });
  check('without a key, the Arabic line explains what to do', !!noKey && /no key is saved/.test(noKey.ar ?? ''), noKey ? JSON.stringify(noKey.ar) : `no error shown; line now: ${JSON.stringify(await lines())}; free calls: ${freeCalls.length}`);
  check('without a key, nothing is sent to Google', googleCalls.length === 0, `${googleCalls.length} calls`);

  // 2. Options page: save & test a key.
  const opts = await ctx.newPage();
  await opts.goto('chrome-extension://nfedjngmdjdfgidipjgnfbhojffiianl/options.html');
  await opts.fill('input[aria-label="Google Cloud API key"]', 'AIzaWRONG');
  await opts.click('button:has-text("Save & test")');
  const wrong = await opts.waitForSelector('.result.err', { timeout: 10000 }).then((e) => e.textContent()).catch(() => null);
  check('a wrong key is rejected and not saved', !!wrong && /rejected|not valid/i.test(wrong), wrong ?? '');
  await opts.fill('input[aria-label="Google Cloud API key"]', TEST_KEY);
  await opts.click('button:has-text("Save & test")');
  const sample = await opts.waitForSelector('.result.ok .sample', { timeout: 10000 }).then((e) => e.textContent()).catch(() => null);
  check('options: Save & test shows an Arabic sample', sample === 'صباح الخير! كيف حالك اليوم؟', sample ?? '');
  const okCall = googleCalls.find((c) => c.key === TEST_KEY);
  check('key is sent in a header, never in the URL', !!okCall && !googleCalls.some((c) => c.url.includes('AIza')), okCall?.url ?? '');
  check('request is English → Arabic, plain text', okCall?.body?.source === 'en' && okCall?.body?.target === 'ar' && okCall?.body?.format === 'text');
  await opts.waitForSelector('.pill.ok');
  check('options shows the saved key hint', (await opts.textContent('.pill.ok'))?.includes('1234'));
  await opts.screenshot({ path: join(shots, 'options.png'), fullPage: true });

  // Free mode: chosen in settings, it is used instead of the Cloud API — no key, no cookies.
  await opts.click('.mode:has-text("free, no key") input');
  await opts.waitForSelector('.mode.on:has-text("free, no key")');
  const cloudBefore = googleCalls.length;
  const freeRes = await opts.evaluate(() => chrome.runtime.sendMessage({ type: 'kalima:translate', texts: ['Free mode check line.'] }));
  const fc = freeCalls.at(-1);
  check('free mode translates through translate.googleapis.com only', freeRes?.ok && freeRes.translations[0] === arFor('Free mode check line.')
    && fc?.url.includes('/translate_a/t?client=gtx&sl=en&tl=ar') && googleCalls.length === cloudBefore, JSON.stringify(freeRes));
  check('free mode sends no key and no cookies', !!fc && !fc.headers['x-goog-api-key'] && !fc.headers.cookie && !JSON.stringify(fc).includes('AIza'));
  await opts.screenshot({ path: join(shots, 'options-free.png'), fullPage: true });
  await opts.click('.mode:has-text("Cloud Translation API") input');
  await opts.waitForSelector('.mode.on:has-text("Cloud Translation API")');

  // 3. The open YouTube tab picks up the new key by itself and shows matching Arabic lines.
  await page.bringToFront();
  const first = await waitFor(async () => { const l = await lines(); return l.ar && !l.arClass.includes('err') && !l.arClass.includes('pending') ? l : null; }, 20000);
  check('Arabic appears after adding the key (no reload)', !!first, JSON.stringify(first?.ar));
  check('Arabic line is RTL, lang="ar", below the English line', first?.arDir === 'rtl' && first?.arLang === 'ar' && first?.order.join(',') === 'en,ar', JSON.stringify(first?.order));
  let matched = 0, samples = 0;
  for (let k = 0; k < 10; k++) {
    const l = await lines();
    if (l.en) {
      samples++;
      if (l.ar === arFor(l.en)) {
        matched++;
      }
    }
    await page.waitForTimeout(700);
  }
  check('Arabic stays in sync with English while playing', samples > 5 && matched >= samples - 1, `${matched}/${samples} samples matched`);

  // Clean screenshot of both lines on the short video (stable stream; wait out any ad).
  await page.goto(`https://www.youtube.com/watch?v=${videos[1]}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#movie_player video', { timeout: 30000 });
  await page.evaluate(() => { const v = document.querySelector('#movie_player video'); v.muted = true; v.play().catch(() => {}); });
  const both = await waitFor(async () => {
    const ad = await page.evaluate(() => !!document.querySelector('.ad-showing'));
    const l = await lines();
    return !ad && l.en && l.ar === arFor(l.en) ? l : null;
  }, 45000);
  if (both) {
    await page.evaluate(() => document.getElementById('movie_player').pauseVideo());
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(shots, 'dual-subtitles.png') });
  }
  check('dual subtitles on a second video', !!both, JSON.stringify(both && { en: both.en, ar: both.ar }));
  await page.goto(`https://www.youtube.com/watch?v=${id}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#movie_player video', { timeout: 30000 });
  await page.evaluate(() => { const v = document.querySelector('#movie_player video'); v.muted = true; v.play().catch(() => {}); });
  await waitForText();

  // 4. No repeated translation: going back is free, and so is a reload (persistent cache).
  const before = googleCalls.length;
  await seek(20);
  await page.waitForTimeout(2500);
  check('seeking back sends nothing new to Google', googleCalls.length === before, `${googleCalls.length - before} new calls`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#movie_player video');
  await page.evaluate(() => { const v = document.querySelector('#movie_player video'); v.muted = true; v.play().catch(() => {}); });
  await waitForText();
  await seek(20);
  const afterReload = await waitFor(async () => { const l = await lines(); return l.en && l.ar === arFor(l.en) ? l : null; }, 20000);
  const sentAgain = googleCalls.slice(before).flatMap((c) => c.body.q ?? []);
  const repeated = sentAgain.filter((q) => googleCalls.slice(0, before).some((c) => (c.body.q ?? []).includes(q)));
  check('after a reload, already-translated lines come from the local cache', !!afterReload && repeated.length === 0, `${repeated.length} lines re-sent`);

  // 5. Popup reports the Arabic status.
  const pop = await ctx.newPage();
  await pop.goto('chrome-extension://nfedjngmdjdfgidipjgnfbhojffiianl/popup.html');
  await pop.waitForSelector('main');
  await pop.screenshot({ path: join(shots, 'popup-phase2.png') });
  await pop.close();

  // 6. Google errors are shown clearly (no silent fallback to another provider).
  googleMode = 'api-disabled';
  await seek(300); // an untranslated region
  const err = await waitFor(async () => { const l = await lines(); return l.arClass?.includes('err') ? l : null; }, 15000);
  check('a Google error is shown on the Arabic line', !!err && /not enabled/i.test(err.ar ?? ''), JSON.stringify(err?.ar));
  googleMode = 'ok';

  // 7. Arabic off: line hidden and nothing more is sent.
  await opts.evaluate(() => chrome.storage.local.get('settings').then(({ settings }) => chrome.storage.local.set({ settings: { uiLanguage: 'en',  ...settings, showArabic: false } })));
  await page.waitForTimeout(500);
  const callsOff = googleCalls.length;
  await seek(500);
  await page.waitForTimeout(3000);
  const off = await lines();
  check('turning Arabic off hides the line and stops requests', off.arHidden === true && googleCalls.length === callsOff, `${googleCalls.length - callsOff} calls`);
  await opts.evaluate(() => chrome.storage.local.get('settings').then(({ settings }) => chrome.storage.local.set({ settings: { uiLanguage: 'en',  ...settings, showArabic: true } })));
  await opts.close();
}

// ---- Phase 3: vocabulary, word card, dictionary, dashboard, backup, persistence ---------------
const EXT = 'chrome-extension://nfedjngmdjdfgidipjgnfbhojffiianl';
const dictCalls = [];
await ctx.route('https://api.dictionaryapi.dev/**', async (route) => {
  const word = decodeURIComponent(route.request().url().split('/').pop());
  dictCalls.push(word);
  if (word !== 'learning') return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ title: 'No Definitions Found' }) });
  return route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify([{ word: 'learning', phonetic: '/ˈlɜːnɪŋ/', phonetics: [{ text: '/ˈlɜːnɪŋ/', audio: '' }],
      meanings: [{ partOfSpeech: 'noun', definitions: [{ definition: 'The acquiring of knowledge or skills.', example: 'Learning a language takes time.' }], synonyms: ['study'] },
        { partOfSpeech: 'verb', definitions: [{ definition: 'Present participle of learn.' }], synonyms: [] }] }]),
  });
});

const card = () => page.evaluate(() => {
  const root = document.getElementById('kalima-overlay-host')?.shadowRoot;
  const c = root?.querySelector('.card');
  if (!c || c.hidden) return null;
  return {
    word: c.querySelector('.card-word')?.textContent, ar: c.querySelector('.card-ar')?.textContent, arDir: c.querySelector('.card-ar')?.dir,
    def: c.querySelector('.card-def')?.textContent, status: c.querySelector('.card-status')?.textContent,
    active: [...c.querySelectorAll('.act.active')].map((b) => b.className),
  };
});
const wordClass = (w) => page.evaluate((w) => {
  const s = document.getElementById('kalima-overlay-host')?.shadowRoot?.querySelector(`.w[data-word="${w}"]`);
  return s ? s.className : null;
}, w);
const paused = () => page.evaluate(() => document.querySelector('#movie_player video').paused);

// ---- Languages: study another language; its words are kept apart from English ----------------
async function testLanguages(id) {
  console.log('\n=== Study languages ===');
  googleMode = 'ok';
  const NAMES = { fr: 'French', es: 'Spanish', de: 'German', it: 'Italian', pt: 'Portuguese', tr: 'Turkish', ru: 'Russian', ja: 'Japanese', ko: 'Korean', zh: 'Chinese' };
  const settingsPage = await ctx.newPage();
  await settingsPage.goto(`${EXT}/popup.html`);
  await settingsPage.waitForSelector('main');
  const setStudy = (l) => settingsPage.evaluate(async (l) => {
    const cur = (await chrome.storage.local.get('settings')).settings ?? {};
    await chrome.storage.local.set({ settings: { ...cur, uiLanguage: 'en', enabled: true, showArabic: true, studyLanguage: l } });
  }, l);
  await setStudy('en');
  await page.bringToFront();
  await page.goto(`https://www.youtube.com/watch?v=${id}`, { waitUntil: 'domcontentloaded' });
  await dismissConsent();
  await waitForText(40000);
  const codes = await page.evaluate(() => (document.getElementById('movie_player')?.getPlayerResponse?.()?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? []).map((t) => t.languageCode));
  console.log('   caption languages of this video:', codes.join(' '));
  const has = (l) => codes.some((c) => c.split('-')[0] === l);
  const L = ['fr', 'es', 'de', 'it', 'pt', 'ru', 'tr', 'ja', 'ko', 'zh'].find(has);
  const M = Object.keys(NAMES).find((l) => !has(l));
  if (!L) { check('the test video has captions in another language', false, codes.join(' ')); return; }

  // 1. Choosing the language loads its subtitles in place of English, translated from that language.
  const freeBefore = freeCalls.length, cloudBefore = googleCalls.length;
  await setStudy(L);
  const shown = await waitFor(async () => {
    const o = await page.evaluate(() => { const l = document.getElementById('kalima-overlay-host')?.shadowRoot?.querySelector('.line.en'); return l && !l.hidden && l.textContent ? { lang: l.lang, text: l.textContent, words: l.querySelectorAll('.w').length } : null; });
    return o?.lang === L && o.words ? o : null;
  }, 40000);
  check(`choosing ${NAMES[L]} shows the video's ${NAMES[L]} subtitles`, !!shown, JSON.stringify(shown));
  const ar = await waitFor(async () => { const l = await lines(); return l.ar && /[\u0600-\u06FF]/.test(l.ar) && !l.ar.endsWith('…') ? l : null; }, 20000);
  const sources = [...freeCalls.slice(freeBefore).map((c) => new URL(c.url).searchParams.get('sl')), ...googleCalls.slice(cloudBefore).map((c) => c.body.source)];
  check(`the ${NAMES[L]} line is translated to Arabic from ${NAMES[L]}`, !!ar && sources.length > 0 && sources.every((x) => x === L), `${ar?.ar} · sent as: ${[...new Set(sources)].join(',')}`);

  // 2. A word card for that language: translation, no English dictionary, saved under the language.
  await page.evaluate(() => document.getElementById('movie_player').pauseVideo());
  await page.waitForTimeout(400);
  const first = page.locator('#kalima-overlay-host .line.en .w').first();
  const plain = await first.getAttribute('data-word');
  await first.hover();
  await first.click();
  const c = await waitFor(async () => { const x = await card(); return x?.ar && x.ar !== '…' && x.def ? x : null; });
  check(`${NAMES[L]} word card: Arabic translation, and says definitions are English-only`, !!c && /[\u0600-\u06FF]|ترجمة/.test(c.ar ?? '') && /English words only/.test(c.def ?? ''), JSON.stringify(c));
  const before = await settingsPage.evaluate(() => chrome.runtime.sendMessage({ type: 'kalima:getWordStatuses' }));
  await page.keyboard.press('s');
  const key = `${L}:${plain}`;
  const statuses = await waitFor(async () => { const s = await settingsPage.evaluate(() => chrome.runtime.sendMessage({ type: 'kalima:getWordStatuses' })); return s[key] ? s : null; });
  check(`S saves it in the ${NAMES[L]} list (${key})`, statuses?.[key] === 'learning', JSON.stringify(statuses));
  const englishBefore = Object.entries(before).filter(([k]) => !k.includes(':'));
  check('English words are untouched', englishBefore.length > 0 && englishBefore.every(([k, v]) => statuses?.[k] === v), `${JSON.stringify(Object.fromEntries(englishBefore))} → ${JSON.stringify(statuses)}`);
  const marked = await waitFor(async () => /s-learning/.test((await wordClass(plain)) ?? ''), 3000);
  check(`the saved ${NAMES[L]} word is colored in the subtitles`, marked);
  await page.keyboard.press('Escape');

  // 3. The vocabulary page keeps the languages apart.
  const dash = await ctx.newPage();
  await dash.goto(`${EXT}/dashboard.html`);
  await dash.waitForSelector('.row:not(.head)');
  const rows = () => dash.$$eval('.row:not(.head) .cell-word b', (bs) => bs.map((b) => b.textContent.toLowerCase()));
  const sel = await dash.$eval('.lang-select', (s) => ({ value: s.value, options: [...s.options].map((o) => o.textContent) })).catch(() => null);
  const langRows = await rows();
  check(`vocabulary page opens on ${NAMES[L]} with a language switcher`, sel?.value === L && sel.options.length >= 2, JSON.stringify(sel));
  check(`the ${NAMES[L]} list holds only ${NAMES[L]} words`, langRows.includes(plain) && !langRows.includes('learning'), langRows.join(', '));
  await dash.selectOption('.lang-select', 'en');
  await dash.waitForTimeout(400);
  const enRows = await rows();
  check(`the English list does not show the ${NAMES[L]} word`, enRows.includes('learning') && !enRows.includes(plain), enRows.join(', '));
  await dash.selectOption('.lang-select', L);
  await dash.click('.tabs button:nth-child(2)');
  const reviewWord = await waitFor(async () => {
    const start = await dash.$('.start-review');
    if (start) { await start.click(); await dash.waitForTimeout(500); }
    return dash.$eval('.flash-word', (e) => ({ text: e.textContent, lang: e.getAttribute('lang') })).catch(() => null);
  }, 8000);
  check(`review of ${NAMES[L]} shows only ${NAMES[L]} words`, reviewWord?.lang === L && reviewWord.text.toLowerCase().includes(plain), JSON.stringify(reviewWord));
  await dash.close();

  // 4. A language the video has no captions in says so.
  if (M) {
    await setStudy(M);
    const msg = await waitFor(async () => { const o = await overlay(); return o.status && o.status.includes(NAMES[M]) ? o.status : null; }, 30000);
    check(`a video without ${NAMES[M]} captions says so`, msg === `No ${NAMES[M]} subtitles for this video`, msg ?? JSON.stringify(await overlay()));
  }

  // 5. Back to English: English subtitles and words as before.
  await setStudy('en');
  const back = await waitFor(async () => { const o = await page.evaluate(() => document.getElementById('kalima-overlay-host')?.shadowRoot?.querySelector('.line.en')?.lang); return o === 'en' ? o : null; }, 40000);
  await page.evaluate(() => document.getElementById('movie_player').playVideo());
  const enText = await waitForText(30000);
  check('switching back to English restores English subtitles', back === 'en' && !!enText.text && enText.words > 0, JSON.stringify(enText));
  await page.screenshot({ path: join(shots, 'study-language-back-to-en.png') });

  // 4. Translation language: English subtitles translated into French, then Hebrew (right to left).
  const setTo = (to) => settingsPage.evaluate(async (to) => {
    const cur = (await chrome.storage.local.get('settings')).settings ?? {};
    await chrome.storage.local.set({ settings: { ...cur, studyLanguage: 'en', translationLanguage: to } });
  }, to);
  for (const [to, google, dir] of [['fr', 'fr', 'ltr'], ['he', 'iw', 'rtl']]) {
    const fb = freeCalls.length, cb = googleCalls.length;
    await setTo(to);
    const tl = await waitFor(async () => { const l = await lines(); return l.ar?.startsWith(`[${google}] `) ? l : null; }, 30000);
    const targets = [...freeCalls.slice(fb).map((c) => new URL(c.url).searchParams.get('tl')), ...googleCalls.slice(cb).map((c) => c.body.target)];
    check(`translation into ${to}: the line is in ${to} (${dir})`, !!tl && tl.arLang === to && tl.arDir === dir && targets.length > 0 && targets.every((x) => x === google),
      `${tl?.ar} · lang=${tl?.arLang} dir=${tl?.arDir} · sent tl=${[...new Set(targets)].join(',')}`);
  }
  await page.screenshot({ path: join(shots, 'translation-language-he.png') });
  // The popup: choosing the studied language as translation language swaps the two.
  await settingsPage.reload();
  await settingsPage.waitForSelector('select[aria-describedby="translate-hint"]');
  await settingsPage.selectOption('select[aria-describedby="translate-hint"]', 'en');
  const swapped = await waitFor(async () => {
    const s = (await settingsPage.evaluate(() => chrome.storage.local.get('settings'))).settings;
    return s.translationLanguage === 'en' ? s : null;
  }, 5000);
  check('popup: translating into the studied language swaps the two', swapped?.studyLanguage === 'he' && swapped?.translationLanguage === 'en', `${swapped?.studyLanguage} → ${swapped?.translationLanguage}`);
  await settingsPage.evaluate(async () => {
    const cur = (await chrome.storage.local.get('settings')).settings ?? {};
    await chrome.storage.local.set({ settings: { ...cur, studyLanguage: 'en', translationLanguage: 'ar' } });
  });
  const restored = await waitFor(async () => { const l = await lines(); return l.ar && /[\u0600-\u06FF]/.test(l.ar) && l.arDir === 'rtl' ? l : null; }, 30000);
  check('back to Arabic translation', !!restored, JSON.stringify(restored));
  // Leave the vocabulary as the later checks expect it (English words only).
  await settingsPage.evaluate((k) => chrome.runtime.sendMessage({ type: 'kalima:removeWord', word: k }), key);
  await settingsPage.close();
}

async function testVocabulary() {
  console.log('\n=== Phase 3: vocabulary ===');
  googleMode = 'ok';
  page.on('dialog', (d) => d.accept());
  await page.bringToFront();
  await seek(30);
  await waitForText();
  await page.evaluate(() => document.getElementById('movie_player').pauseVideo());
  await page.waitForTimeout(500);

  // 1. Click a word: pinned card with Google's Arabic + dictionary definition; video not toggled.
  const learning = page.locator('#kalima-overlay-host .w[data-word="learning"]').first();
  await learning.hover();
  await learning.click();
  const c1 = await waitFor(async () => { const c = await card(); return c?.ar && c.ar !== '…' && c.def ? c : null; });
  check('clicking a word opens the word card', c1?.word === 'learning', JSON.stringify(c1));
  check('word card shows the Arabic translation (RTL)', c1?.ar === 'ترجمة: learning' && c1?.arDir === 'rtl', c1?.ar);
  check('word card shows the dictionary definition', /noun\s+The acquiring of knowledge/.test(c1?.def ?? ''), c1?.def);
  check('word card says the word is not saved yet', /Not in your vocabulary/.test(c1?.status ?? ''));
  check('clicking a word does not play/pause the video', await paused());

  // 2. Keyboard shortcut S saves it.
  await page.keyboard.press('s');
  const c2 = await waitFor(async () => { const c = await card(); return /To Learn/.test(c?.status ?? '') ? c : null; });
  check('S saves the word as "To Learn"', !!c2 && c2.active.some((a) => a.includes('act-learning')), c2?.status);
  const marked = await waitFor(async () => /s-learning/.test((await wordClass('learning')) ?? ''), 3000);
  check('saved word is marked in the subtitles', marked, `${await wordClass('learning')} · ${JSON.stringify(await lines())}`);
  check('pressing S did not affect the video', await paused());
  await page.keyboard.press('Escape');
  check('Esc closes the card', (await card()) === null);

  // 3. Saving again does not duplicate; Known button on another word.
  const english = page.locator('#kalima-overlay-host .w[data-word="english"]').first();
  await english.hover();
  await english.click();
  await waitFor(async () => (await card())?.word === 'English');
  await page.evaluate(() => document.getElementById('kalima-overlay-host').shadowRoot.querySelector('.act-known').click());
  const c3 = await waitFor(async () => { const c = await card(); return /Known/.test(c?.status ?? '') ? c : null; });
  check('Known button saves the word as Known', !!c3, c3?.status);
  await page.mouse.click(5, 5); // click outside the overlay
  await page.waitForTimeout(200);
  check('clicking outside closes the card', (await card()) === null);
  await learning.hover();
  await learning.click();
  const again = await waitFor(async () => { const c = await card(); return /To Learn/.test(c?.status ?? '') ? c : null; });
  check('re-opening a saved word shows its status', !!again, again?.status);
  await page.keyboard.press('Escape');

  // 4. Hover preview (no click).
  await page.mouse.move(5, 5);
  await page.waitForTimeout(400);
  const withWord = page.locator('#kalima-overlay-host .w[data-word="with"]').first();
  await withWord.hover();
  const preview = await waitFor(async () => (await card())?.word === 'with', 3000);
  await page.mouse.move(5, 5);
  await waitFor(async () => (await card()) === null, 3000);
  const afterLeave = await card();
  check('hovering a word shows a preview that closes when the mouse leaves', !!preview && afterLeave === null,
    `preview ${preview ? 'opened' : 'did not open'}; after leaving: ${afterLeave ? `still open (${afterLeave.word})` : 'closed'}`);

  // 5. Encounters: play for a while (each synthetic line contains "learning" and "english").
  await page.evaluate(() => document.getElementById('movie_player').playVideo());
  await page.waitForTimeout(17000);
  await page.evaluate(() => document.getElementById('movie_player').pauseVideo());

  // 6. Dashboard.
  const dash = await ctx.newPage();
  dash.on('dialog', (d) => d.accept());
  dash.on('pageerror', (e) => console.log('   dashboard exception:', e.message));
  await dash.goto(`${EXT}/dashboard.html`);
  await dash.waitForSelector('.row:not(.head)', { timeout: 10000 });
  const stats = await dash.$$eval('.stat', (els) => els.map((e) => e.textContent));
  check('dashboard counts words by status', stats.join('|') === '2Total saved|1To Learn|1Known|0Don’t Learn', stats.join('|'));
  const rows = await dash.$$eval('.row:not(.head)', (els) => els.map((r) => ({
    word: r.querySelector('.cell-word b')?.textContent, ar: r.querySelector('.cell-ar')?.textContent,
    ctx: r.querySelector('.ctx-line')?.textContent, mark: r.querySelector('mark')?.textContent,
    link: r.querySelector('.ctx-video')?.getAttribute('href'), status: r.querySelector('select')?.value, seen: r.querySelector('.num')?.textContent,
  })));
  const lr = rows.find((r) => r.word === 'learning');
  check('dashboard row shows word, Arabic, context sentence and video link', !!lr && lr.ar === 'ترجمة: learning'
    && /^Test line \d+: learning English with Kalima\.$/.test(lr.ctx ?? '') && lr.mark === 'learning'
    && /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]+&t=\d+s$/.test(lr.link ?? ''), JSON.stringify(lr));
  check('words seen again in subtitles are counted', Number(lr?.seen) >= 3, `learning seen/looked up ${lr?.seen}`);
  check('dashboard groups words by date added', (await dash.textContent('.group-label'))?.startsWith('Today'));
  await dash.screenshot({ path: join(shots, 'dashboard.png') });

  // 7. Dictionary panel.
  await dash.click('.row:not(.head) .cell-word b:text-is("learning")');
  await dash.waitForSelector('.panel .meaning', { timeout: 10000 });
  const panel = await dash.evaluate(() => ({
    word: document.querySelector('.panel-word')?.textContent, ar: document.querySelector('.panel-ar')?.textContent,
    pos: [...document.querySelectorAll('.pos-tag')].map((e) => e.textContent), example: document.querySelector('.example')?.textContent,
    phon: document.querySelector('.phonetic')?.textContent, contexts: document.querySelectorAll('.context').length, hash: location.hash,
  }));
  check('dictionary panel: word, Arabic, part of speech, definition, example, context',
    panel.word === 'learning' && panel.ar === 'ترجمة: learning' && panel.pos.join() === 'noun,verb' && /Learning a language/.test(panel.example ?? '')
    && panel.phon === '/ˈlɜːnɪŋ/' && panel.contexts >= 1, JSON.stringify(panel));
  await dash.screenshot({ path: join(shots, 'dictionary-panel.png') });
  check('dictionary results are cached (one request per word)', dictCalls.filter((w) => w === 'learning').length === 1, dictCalls.join(','));

  // 8. Status change in the dashboard reaches the YouTube tab.
  await dash.click('.seg-btn.st-ignored');
  await dash.waitForFunction(() => document.querySelector('.stat.st-ignored .stat-value')?.textContent === '1');
  await page.waitForTimeout(800);
  check('status change in dashboard updates the subtitles live', !/s-learning/.test((await wordClass('learning')) ?? 's-learning'), await wordClass('learning'));

  // 9. Search + filters.
  await dash.fill('.search', 'ترجمة: Engl'); // Arabic search (both words share one context sentence)
  await dash.waitForTimeout(200);
  const found = await dash.$$eval('.row:not(.head) .cell-word b', (els) => els.map((e) => e.textContent));
  check('search filters the list', found.join() === 'English', found.join());
  await dash.fill('.search', '');

  // 10. Backup → delete all → restore.
  const [dl] = await Promise.all([dash.waitForEvent('download'), dash.click('button:has-text("Back up")')]);
  const backupPath = join(shots, 'backup.json');
  await dl.saveAs(backupPath);
  const backup = JSON.parse(await (await import('node:fs/promises')).readFile(backupPath, 'utf8'));
  check('backup exports every word with contexts', backup.format === 'kalima-vocabulary' && backup.words.length === 2 && backup.words.every((w) => w.contexts.length >= 1));
  await dash.click('.row.head input[type=checkbox]');
  await dash.click('.bulk .chip.danger');
  await dash.waitForSelector('.empty', { timeout: 5000 });
  check('bulk delete (with confirmation) removes selected words', true);
  await dash.setInputFiles('input[type=file]', backupPath);
  await dash.waitForSelector('.row:not(.head)', { timeout: 5000 });
  const restored = await dash.$$eval('.row:not(.head)', (els) => els.length);
  check('importing the backup restores all words', restored === 2, (await dash.textContent('.toast').catch(() => '')) ?? '');
  await dash.close();
}

/** Browser restart and extension update: the vocabulary must survive both. */
async function testPersistence() {
  console.log('\n=== Phase 3: persistence ===');
  await ctx.close();
  ctx2 = await launch();
  const d = await ctx2.newPage();
  await d.goto(`${EXT}/dashboard.html`);
  await d.waitForSelector('.row:not(.head)', { timeout: 10000 });
  const words = await d.$$eval('.row:not(.head) .cell-word b', (els) => els.map((e) => e.textContent).sort());
  check('vocabulary survives a browser restart', words.join() === 'English,learning', words.join());

  // Update: restart with a newer version of the extension (same ID, same profile), as Chrome does
  // when an update is installed.
  await ctx2.close();
  const updated = await mkdtemp(join(tmpdir(), 'kalima-v2-'));
  updatedDir = updated; // removed at the very end (the running extension is loaded from it)
  await cp(dist, updated, { recursive: true });
  const mf = JSON.parse(await readFile(join(updated, 'manifest.json'), 'utf8'));
  const newVersion = mf.version.replace(/\d+$/, (n) => String(Number(n) + 1));
  await writeFile(join(updated, 'manifest.json'), JSON.stringify({ ...mf, version: newVersion }));
  ctx2 = await launch(updated);
  const d2 = await ctx2.newPage();
  let after = -1, lastErr = '';
  for (let i = 0; i < 10 && after < 0; i++) {
    try {
      await d2.goto(`${EXT}/dashboard.html`);
      await d2.waitForSelector('.row:not(.head)', { timeout: 3000 });
      after = await d2.$$eval('.row:not(.head)', (els) => els.length);
    } catch (e) { lastErr = String(e).split('\n')[0]; await new Promise((r) => setTimeout(r, 1000)); }
  }
  if (after < 0) console.log('   reload error:', lastErr);
  const runningVersion = await d2.evaluate(() => chrome.runtime.getManifest().version).catch(() => '?');
  check('vocabulary survives an extension update', after === 2 && runningVersion === newVersion, `${after} words after updating to v${runningVersion}`);
}

// ---- Phase 4: review sessions, scheduling, history, statistics -------------------------------
async function testReview() {
  console.log('\n=== Phase 4: review ===');
  const DAY = 86_400_000;
  const now = Date.now();
  const w = (word, ar, over = {}) => ({
    id: word, word, translation: ar, status: 'learning', addedAt: now - 3 * DAY, updatedAt: now - 3 * DAY, encounters: 0, lookups: 0, lastSeenAt: null,
    contexts: [{ sentence: `I am reading about the word ${word} today.`, sentenceAr: `أقرأ عن كلمة ${ar} اليوم.`, videoId: 'jNQXAC9IVRw', videoTitle: 'Me at the zoo', timeSec: 5, addedAt: now - 3 * DAY }],
    ...over,
  });
  const fixture = {
    format: 'kalima-vocabulary', version: 2, exportedAt: new Date().toISOString(),
    words: [
      w('alpha', 'ألفا'),
      w('bravo', 'برافو', { encounters: 5 }),
      w('charlie', 'تشارلي', { srs: { ease: 2.1, interval: 1, reps: 0, lapses: 2, due: now - DAY, lastReviewedAt: now - 2 * DAY } }),
      w('delta', 'دلتا', { srs: { ease: 2.5, interval: 6, reps: 2, lapses: 0, due: now + 5 * DAY, lastReviewedAt: now - DAY } }),
      w('echo', 'صدى', { status: 'known' }),
    ],
    reviews: [{ wordId: 'charlie', at: now - 2 * DAY, result: 'forgot', interval: 1, ease: 2.1 }],
  };
  const fixturePath = join(shots, 'review-fixture.json');
  await writeFile(fixturePath, JSON.stringify(fixture));

  const d = await ctx2.newPage();
  d.on('pageerror', (e) => console.log('   dashboard exception:', e.message));
  await d.goto(`${EXT}/dashboard.html`);
  await d.waitForSelector('.row:not(.head)', { timeout: 10000 });
  await d.setInputFiles('input[type=file]', fixturePath);
  await d.waitForFunction(() => document.querySelectorAll('.row:not(.head)').length === 7, null, { timeout: 5000 });

  // 1. Start screen and popup count: charlie (due, forgotten before), then new words by frequency.
  await d.click('.tabs button:has-text("Review")');
  await d.waitForSelector('.hero-number');
  const hero = await d.textContent('.hero-number');
  const badge = await d.textContent('.tabs .badge').catch(() => null);
  check('review start shows today’s count (due + new, To Learn only)', hero === '3' && badge === '3', `hero ${hero}, tab badge ${badge}`);
  const pop = await ctx2.newPage();
  await pop.goto(`${EXT}/popup.html`);
  const popBtn = await pop.waitForSelector('.review-btn').then((b) => b.textContent());
  check('popup shows the number of words to review', popBtn === 'Review (3)', popBtn);
  await pop.close();

  // 2. Session: English first, Arabic hidden until revealed.
  await d.click('button:has-text("Start review")');
  const card = () => d.evaluate(() => ({
    word: document.querySelector('.flash-word')?.firstChild?.textContent ?? null,
    ar: document.querySelector('.flash-ar')?.textContent ?? null,
    tags: [...document.querySelectorAll('.flash-tags .tag')].map((t) => t.textContent),
    ctx: document.querySelector('.flash-ctx .ctx-en')?.textContent ?? null,
    left: document.querySelector('.review-top .small')?.textContent ?? null,
  }));
  const c1 = await card();
  check('first card is the often-forgotten due word, English only', c1.word === 'charlie' && c1.ar === null && c1.tags.includes('Forgotten 2×') && /word charlie today/.test(c1.ctx ?? ''), JSON.stringify(c1));
  await d.keyboard.press('Space'); await d.waitForTimeout(300);
  const c1r = await card();
  await d.screenshot({ path: join(shots, 'review-card.png') });
  check('Space reveals the Arabic translation', c1r.ar === 'تشارلي', c1r.ar);
  const tAnswer = Date.now();
  await d.keyboard.press('1'); // forgot
  await d.waitForFunction(() => document.querySelector('.flash-word')?.firstChild?.textContent !== 'charlie', null, { timeout: 5000 }).catch(() => {});
  const answerMs = Date.now() - tAnswer;
  console.log(`   answer → next card: ${answerMs} ms`);
  const c2 = await card();
  check('next card follows priority (frequent new word next)', c2.word === 'bravo' && c2.tags.includes('New') && c2.ar === null, JSON.stringify(c2));
  await d.click('button:has-text("Show translation")'); await d.waitForTimeout(300);
  await d.click('button.answer.remembered'); await d.waitForTimeout(300);
  const c3 = await card();
  await d.keyboard.press('Space'); await d.waitForTimeout(300);
  await d.keyboard.press('2'); await d.waitForTimeout(300);
  const c4 = await card();
  check('a forgotten word comes back later in the same session', c3.word === 'alpha' && c4.word === 'charlie', `${c3.word} → ${c4.word}`);
  await d.keyboard.press('Space'); await d.waitForTimeout(300);
  await d.keyboard.press('ArrowRight'); await d.waitForTimeout(300);
  await d.waitForSelector('.hero-label:has-text("Session complete")', { timeout: 5000 });
  const done = await d.textContent('.hero-detail');
  check('session summary counts words and answers', /3 words reviewed · 4 answers · 75% remembered/.test(done ?? ''), done);
  await d.screenshot({ path: join(shots, 'review-done.png') });
  await d.click('button:has-text("Done")');
  await d.waitForFunction(() => document.querySelector('.hero-number')?.textContent === '0', null, { timeout: 5000 });
  check('after the session nothing is left for today', true);

  // 3. Scheduling visible in the word list and the panel history.
  await d.click('.tabs button:has-text("Words")');
  await d.selectOption('select[aria-label="Sort"]', 'due');
  await d.waitForTimeout(200);
  const dueCells = await d.$$eval('.row:not(.head)', (rows) => Object.fromEntries(rows.map((r) => [r.querySelector('.cell-word b')?.textContent, r.querySelector('.due-cell')?.textContent])));
  check('reviewed words are scheduled for tomorrow; others keep their dates',
    dueCells.alpha === 'tomorrow' && dueCells.bravo === 'tomorrow' && dueCells.charlie === 'tomorrow' && dueCells.delta === 'in 5 days' && dueCells.echo === '—',
    JSON.stringify(dueCells));
  await d.click('.row:not(.head) .cell-word b:text-is("charlie")');
  await d.waitForSelector('.history li');
  const hist = await d.$$eval('.history li span:first-child', (els) => els.map((e) => e.textContent));
  const facts = await d.evaluate(() => [...document.querySelectorAll('.panel-section')].find((s) => s.querySelector('h3')?.textContent === 'Review')?.querySelector('.facts')?.textContent ?? null);
  check('dictionary panel shows the review history and schedule', hist.join('|') === '✓ Remembered|✗ Forgot|✗ Forgot' && /Forgotten 3×/.test(facts ?? '') && /tomorrow/.test(facts ?? ''), `${hist.join('|')} · ${facts}`);

  // 4. Statistics.
  await d.click('.tabs button:has-text("Statistics")');
  await d.waitForSelector('.tile');
  const tiles = await d.$$eval('.tile', (els) => els.map((e) => e.textContent));
  check('statistics: answers today with accuracy, streak, due tomorrow',
    tiles[0] === '4Answers today75% remembered' && tiles[1].startsWith('1Day streak') && tiles[3] === '3Due tomorrow', JSON.stringify(tiles));
  const bars = await d.$$('.chart-wrap svg rect[tabindex]');
  const lastBar = bars[bars.length - 1];
  await lastBar.hover();
  const tip = await d.textContent('.tooltip').catch(() => '');
  check('chart tooltip shows today’s remembered / forgot', /Remembered\s*3/.test(tip ?? '') && /Forgot\s*1/.test(tip ?? ''), tip);
  await d.click('.table-view summary');
  const todayRow = await d.$$eval('.table-view tbody tr:first-child td', (tds) => tds.map((t) => t.textContent));
  check('chart has a table view', todayRow[1] === '3' && todayRow[2] === '1', JSON.stringify(todayRow));
  await d.screenshot({ path: join(shots, 'statistics.png') });

  // 5. Backups carry the history.
  await d.click('.tabs button:has-text("Words")');
  const [dl] = await Promise.all([d.waitForEvent('download'), d.click('button:has-text("Back up")')]);
  const p = join(shots, 'backup-v2.json');
  await dl.saveAs(p);
  const b = JSON.parse(await readFile(p, 'utf8'));
  check('backup includes schedules and review history', b.version === 2 && b.reviews.length === 5 && b.words.find((x) => x.id === 'charlie')?.srs?.lapses === 3, `${b.reviews.length} answers`);
  await d.close();
}

// ---- Phase 5: robustness --------------------------------------------------------------------
// ---- Arabic interface ------------------------------------------------------------------------
async function testArabic() {
  console.log('\n=== Arabic interface ===');
  const ext = await ctx.newPage();
  await ext.goto(`${EXT}/options.html`);
  await ext.evaluate(async () => { const d = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...d.settings, uiLanguage: 'ar' } }); });
  await ext.waitForSelector('h1:has-text("إعدادات كلمة")', { timeout: 5000 }).catch(() => {});
  const opt = await ext.evaluate(() => ({ dir: document.documentElement.dir, h1: document.querySelector('h1')?.textContent, title: document.title }));
  check('settings page switches to Arabic live', opt.dir === 'rtl' && opt.h1 === 'إعدادات كلمة', JSON.stringify(opt));
  const bad = await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'kalima:translate', texts: 'not a list' }));
  check('background messages are Arabic too', bad?.error?.message === 'طلب ترجمة غير صالح.', bad?.error?.message);

  // YouTube tab: the overlay rebuilds in Arabic.
  await page.bringToFront();
  const status = await waitFor(() => page.evaluate(() => {
    const el = document.getElementById('kalima-overlay-host')?.shadowRoot?.querySelector('.status.show');
    return el && /[\u0600-\u06FF]/.test(el.textContent ?? '') ? el.textContent : null;
  }), 15000);
  check('player messages are Arabic', !!status, status ?? '');
  await waitForText(30000);
  await page.evaluate(() => document.getElementById('movie_player').pauseVideo());
  // A word already in the vocabulary (any status), so pressing S changes nothing permanently.
  const target = page.locator('#kalima-overlay-host .w.s-learning, #kalima-overlay-host .w.s-known, #kalima-overlay-host .w.s-ignored').first();
  const orig = (await target.count()) ? ((await target.getAttribute('class')) ?? '').match(/s-(learning|known|ignored)/)?.[1] : null;
  if (await target.count()) {
    await target.hover();
    await target.click();
    await waitFor(async () => (await card())?.ar && (await card()).ar !== '…', 8000);
    const c = await page.evaluate(() => {
      const el = document.getElementById('kalima-overlay-host').shadowRoot.querySelector('.card');
      return { dir: el.dir, save: el.querySelector('.act-learning')?.textContent, details: el.querySelector('.link')?.textContent,
        status: el.querySelector('.card-status')?.textContent, wordDir: el.querySelector('.card-word')?.dir, defDir: el.querySelector('.card-def')?.dir };
    });
    check('word card is Arabic and right-to-left (English word and definition stay left-to-right)',
      c.dir === 'rtl' && c.save?.startsWith('★ احفظ للتعلّم') && c.details?.startsWith('التفاصيل') && /مفرداتك/.test(c.status ?? '') && c.wordDir === 'ltr' && c.defDir === 'ltr', JSON.stringify(c));
    // S with an Arabic keyboard layout: the key types "س", but it is the same physical key.
    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'س', code: 'KeyS', bubbles: true })));
    const after = await waitFor(async () => ((await card())?.status?.startsWith('✔') ? (await card()).status : null), 4000);
    check('S works with an Arabic keyboard layout', after === '✔ في مفرداتك · للتعلّم', after ?? '');
    await page.screenshot({ path: join(shots, 'ar-word-card.png') });
    if (orig && orig !== 'learning') {
      await page.locator(`#kalima-overlay-host .card .act-${orig}`).click(); // put the word back as it was
      await waitFor(async () => ((await card())?.active ?? []).some((c) => c.includes(`act-${orig}`)), 4000);
    }
    await page.keyboard.press('Escape');
  } else {
    check('word card is Arabic and right-to-left (English word and definition stay left-to-right)', false, 'no saved word on screen');
  }

  // Popup and vocabulary page.
  await ext.goto(`${EXT}/popup.html`);
  await ext.waitForSelector('main');
  const pop = await ext.evaluate(() => ({ dir: document.documentElement.dir, text: document.body.innerText }));
  check('popup is Arabic', pop.dir === 'rtl' && pop.text.includes('مفرداتي') && pop.text.includes('المظهر') && !/My vocabulary|Appearance|Subtitles/.test(pop.text));
  await ext.goto(`${EXT}/dashboard.html`);
  await ext.waitForSelector('.row:not(.head)');
  const dash = await ext.evaluate(() => ({ dir: document.documentElement.dir, tabs: [...document.querySelectorAll('.tabs button')].map((b) => b.textContent.trim().replace(/\s*\d+$/, '')) }));
  check('vocabulary page is Arabic', dash.dir === 'rtl' && dash.tabs.join('|') === 'الكلمات|المراجعة|الإحصاءات', JSON.stringify(dash));
  await ext.screenshot({ path: join(shots, 'ar-dashboard.png') });

  // Back to English for the remaining (English-text) checks.
  await ext.evaluate(async () => { const d = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...d.settings, uiLanguage: 'en' } }); });
  await ext.close();
  await page.bringToFront();
  await waitForText(30000);
}

async function testRobustness() {
  console.log('\n=== Phase 5: robustness ===');
  await page.bringToFront();
  const spa = (vid) => page.evaluate((v) => {
    const a = document.createElement('a');
    a.href = `/watch?v=${v}`;
    document.querySelector('ytd-app')?.appendChild(a);
    a.click();
  }, vid);
  const statusTexts = new Set();
  for (let k = 0; k < 6; k++) {
    const vid = videos[k % 2 ? 0 : 1];
    await spa(vid);
    await page.waitForFunction((v) => location.href.includes(v), vid, { timeout: 20000 });
    const st = await waitFor(() => page.evaluate(() => {
      const el = document.getElementById('kalima-overlay-host')?.shadowRoot?.querySelector('.status.show');
      return el?.textContent || null;
    }), 8000);
    if (st) statusTexts.add(st);
    await waitForText(30000);
  }
  const hosts = await page.evaluate(() => document.querySelectorAll('#kalima-overlay-host').length);
  check('after 6 in-page video changes there is exactly one overlay', hosts === 1, `${hosts} overlays`);
  const garbled = [...statusTexts].filter((t) => /\u00E2\u20AC|\u00C3/.test(t));
  check('status messages are shown and not garbled', statusTexts.size > 0 && garbled.length === 0, [...statusTexts].join(' | '));

  await page.evaluate(() => document.getElementById('movie_player').pauseVideo());
  const w = page.locator('#kalima-overlay-host .w').first();
  await w.hover();
  await w.click();
  const opened = await waitFor(async () => (await card())?.ar && (await card()).ar !== '…', 8000);
  await page.keyboard.press('Escape');
  check('word card still works after many video changes', !!opened);

  // Shorts: the popup offers the normal player. The popup normally reads the active tab; here it is
  // shown the YouTube tab as if it were a Shorts page.
  const pop = await ctx.newPage();
  await pop.addInitScript(() => {
    const orig = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = async (q) => {
      if (q?.active) {
        const [yt] = await orig({ url: 'https://www.youtube.com/*' });
        return yt ? [{ ...yt, url: 'https://www.youtube.com/shorts/jNQXAC9IVRw' }] : [];
      }
      return orig(q);
    };
  });
  await pop.goto(`${EXT}/popup.html`);
  const btn = await pop.waitForSelector('button:has-text("Open as a normal video")', { timeout: 5000 }).catch(() => null);
  check('popup on a Shorts page offers the normal player', !!btn);
  if (btn) {
    await btn.click().catch(() => {}); // the popup page may close itself
    await page.waitForFunction(() => location.href.includes('/watch?v=jNQXAC9IVRw'), null, { timeout: 15000 }).catch(() => {});
    const ok = await waitForText(30000).catch(() => null);
    check('“Open as a normal video” loads it with subtitles', page.url().includes('/watch?v=jNQXAC9IVRw') && !!ok?.text, page.url());
  }
  await pop.close().catch(() => {});
}

try {
  for (const [i, id] of videos.entries()) {
    try { await testVideo(id, i); } catch (e) { check(`[${id}] run without errors`, false, String(e).split('\n')[0]); }
  }

  // Popup renders and reports status for the YouTube tab.
  const extId = 'nfedjngmdjdfgidipjgnfbhojffiianl'; // pinned by the manifest key
  const popup = await ctx.newPage();
  popup.on('console', (m) => console.log(`   popup ${m.type()}:`, m.text()));
  popup.on('pageerror', (e) => console.log('   popup exception:', e.message));
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  await popup.waitForTimeout(1500);
  console.log('   popup body:', (await popup.evaluate(() => document.body.innerHTML.slice(0, 300))));
  await popup.waitForSelector('main', { timeout: 10000 });
  await popup.screenshot({ path: join(shots, 'popup.png') });
  check('popup renders', await popup.locator('h2').count() >= 2);

  // Settings changes apply live to the overlay.
  await popup.evaluate(() => chrome.storage.local.set({ settings: { uiLanguage: 'en',  enFontSize: 40, enColor: '#fde68a', backgroundOpacity: 0.2, bottomOffset: 20, enabled: true, showEnglish: true, hideNativeCaptions: true } }));
  await page.bringToFront();
  await page.waitForTimeout(500);
  const vars = await page.evaluate(() => {
    const h = document.getElementById('kalima-overlay-host');
    return h ? { size: h.style.getPropertyValue('--en-size'), color: h.style.getPropertyValue('--en-color'), bottom: h.style.getPropertyValue('--bottom') } : null;
  });
  check('settings apply live', vars?.size === '40px' && vars?.color === '#fde68a' && vars?.bottom === '20%', JSON.stringify(vars));
  await page.screenshot({ path: join(shots, 'custom-style.png') });

  await popup.evaluate(() => chrome.storage.local.set({ settings: { uiLanguage: 'en',  enabled: false } }));
  await page.waitForTimeout(500);
  const disabled = await overlay();
  check('master switch removes the overlay', !disabled.mounted && !disabled.nativeHidden);
  await popup.evaluate(() => chrome.storage.local.set({ settings: { uiLanguage: 'en',  enabled: true } }));
  const reenabled = await waitForText(20000);
  check('re-enabling restores subtitles', !!reenabled.text);

  await testTranslation(videos[0]);
  await testVocabulary();
  await testRobustness();
  await testArabic();
  await testLanguages(videos[0]);
  await testPersistence();
  await testReview();
} finally {
  await ctx.close().catch(() => {});
  await ctx2?.close().catch(() => {});
  if (updatedDir) await rm(updatedDir, { recursive: true, force: true }).catch(() => {});
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}

console.log(`\nYouTube served real captions for: ${[...realCaptions].join(', ') || 'none'}`);
if (syntheticCaptions.size) console.log(`Synthetic captions were substituted for: ${[...syntheticCaptions].join(', ')} (YouTube returned empty bodies to the automated browser)`);
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots: ${shots}`);
process.exit(failed.length ? 1 : 0);
