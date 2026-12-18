import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyGoogleError, GOOGLE_ENDPOINT, googleTranslate, makeBatches, TranslationError } from '../src/background/google';
import { cachedCount, charsThisMonth, clearCache, getApiKey, getMode, removeApiKey, saveApiKey, setMode, translateTexts } from '../src/background/translator';
import { FREE_ENDPOINT, FREE_MAX_SEGMENTS, freeTranslate } from '../src/background/google-free';
import { AHEAD, BATCH, CueTranslator, RETRY_MS } from '../src/content/cue-translator';
import { findCurrentOrNextIndex } from '../src/content/sync';
import { resetDbConnection } from '../src/shared/db';
import type { TranslateResult } from '../src/shared/translation-types';
import type { Cue } from '../src/shared/types';

/** A fake Google endpoint: "translates" by prefixing, records every request. */
function fakeGoogle(opts: { status?: number; body?: unknown } = {}) {
  const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
  const impl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    calls.push({ url: String(url), headers: init?.headers as Record<string, string>, body });
    if (opts.status && opts.status !== 200) return new Response(JSON.stringify(opts.body ?? {}), { status: opts.status });
    return new Response(JSON.stringify({ data: { translations: body.q.map((q: string) => ({ translatedText: `AR(${q})` })) } }), { status: 200 });
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

beforeEach(() => {
  // Fresh, empty database for every test.
  (globalThis as any).indexedDB = new IDBFactory();
  resetDbConnection();
});

describe('makeBatches', () => {
  it('respects the segment limit and keeps order', () => {
    const texts = Array.from({ length: 250 }, (_, i) => `t${i}`);
    const batches = makeBatches(texts);
    expect(batches.map((b) => b.length)).toEqual([100, 100, 50]);
    expect(batches.flat()).toEqual(texts);
  });
  it('respects the character limit', () => {
    const batches = makeBatches(['a'.repeat(3000), 'b'.repeat(3000), 'c'.repeat(10)]);
    expect(batches.map((b) => b.length)).toEqual([1, 2]);
  });
});

describe('Google errors', () => {
  const cases: [number, unknown, string][] = [
    [400, { error: { message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] } }, 'invalid-key'],
    [403, { error: { message: 'Cloud Translation API has not been used in project 1 before or it is disabled.', details: [{ reason: 'SERVICE_DISABLED' }] } }, 'api-disabled'],
    [403, { error: { message: 'This API method requires billing to be enabled.', details: [{ reason: 'BILLING_DISABLED' }] } }, 'billing'],
    [403, { error: { message: 'Requests from referer <empty> are blocked.', details: [{ reason: 'API_KEY_HTTP_REFERRER_BLOCKED' }] } }, 'key-restricted'],
    [429, { error: { message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' } }, 'quota'],
    [500, null, 'unknown'],
  ];
  it.each(cases)('HTTP %i → %#', (status, body, code) => {
    expect(classifyGoogleError(status, body).code).toBe(code);
  });
  it('marks quota and server errors as retryable', () => {
    expect(classifyGoogleError(429, null).retryable).toBe(true);
    expect(classifyGoogleError(400, { error: { message: 'API key not valid' } }).retryable).toBe(false);
  });
});

describe('googleTranslate', () => {
  it('sends the key in a header (never the URL) and asks for EN→AR plain text', async () => {
    const g = fakeGoogle();
    await googleTranslate('AIzaSECRET', ['Hello'], 'ar', 'en', g.impl);
    expect(g.calls[0].url).toBe(GOOGLE_ENDPOINT);
    expect(g.calls[0].url).not.toContain('AIza');
    expect(g.calls[0].headers['X-Goog-Api-Key']).toBe('AIzaSECRET');
    expect(g.calls[0].body).toEqual({ q: ['Hello'], source: 'en', target: 'ar', format: 'text' });
  });
  it('decodes HTML entities in results', async () => {
    const impl = (async () => new Response(JSON.stringify({ data: { translations: [{ translatedText: 'هذا &quot;رائع&quot; &amp; جميل' }] } }))) as unknown as typeof fetch;
    expect(await googleTranslate('k', ['x'], 'ar', 'en', impl)).toEqual(['هذا "رائع" & جميل']);
  });
  it('reports network failures', async () => {
    const impl = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    await expect(googleTranslate('k', ['x'], 'ar', 'en', impl)).rejects.toMatchObject({ code: 'network' });
  });
  it('rejects responses with the wrong number of translations', async () => {
    const impl = (async () => new Response(JSON.stringify({ data: { translations: [] } }))) as unknown as typeof fetch;
    await expect(googleTranslate('k', ['x'], 'ar', 'en', impl)).rejects.toBeInstanceOf(TranslationError);
  });
});

describe('translateTexts (cache + key storage)', () => {
  it('fails with no-key when the official API is chosen without a key, and sends nothing', async () => {
    await setMode('cloud');
    const g = fakeGoogle();
    await expect(translateTexts(['Hello'], g.impl)).rejects.toMatchObject({ code: 'no-key' });
    expect(g.calls).toHaveLength(0);
  });

  it('translates once, then serves repeats from the local cache', async () => {
    await saveApiKey('  AIzaKEY  ');
    expect(await getApiKey()).toBe('AIzaKEY');
    const g = fakeGoogle();
    expect(await translateTexts(['Hello  world', 'Bye'], g.impl)).toEqual(['AR(Hello world)', 'AR(Bye)']);
    expect(await translateTexts(['Hello world', 'Bye', 'New'], g.impl)).toEqual(['AR(Hello world)', 'AR(Bye)', 'AR(New)']);
    expect(g.calls).toHaveLength(2);
    expect(g.calls[1].body.q).toEqual(['New']); // only the new line was sent
    expect(await cachedCount()).toBe(3);
  });

  it('sends duplicate lines in one request only once and counts characters', async () => {
    await saveApiKey('k');
    const g = fakeGoogle();
    const out = await translateTexts(['Yes', 'Yes', '', 'No'], g.impl);
    expect(out).toEqual(['AR(Yes)', 'AR(Yes)', '', 'AR(No)']);
    expect(g.calls[0].body.q).toEqual(['Yes', 'No']);
    expect(await charsThisMonth()).toBe(5);
  });

  it('shares one Google request between concurrent identical requests', async () => {
    await saveApiKey('k');
    const g = fakeGoogle();
    const [a, b] = await Promise.all([translateTexts(['Same line'], g.impl), translateTexts(['Same line'], g.impl)]);
    expect(a).toEqual(b);
    expect(g.calls.length).toBe(1);
  });

  it('does not cache failures', async () => {
    await saveApiKey('k');
    const bad = fakeGoogle({ status: 429, body: { error: { message: 'Quota exceeded' } } });
    await expect(translateTexts(['Hi'], bad.impl)).rejects.toMatchObject({ code: 'quota' });
    expect(await cachedCount()).toBe(0);
    const good = fakeGoogle();
    expect(await translateTexts(['Hi'], good.impl)).toEqual(['AR(Hi)']);
  });

  it('clears the cache and removes the key', async () => {
    await saveApiKey('k');
    await translateTexts(['One'], fakeGoogle().impl);
    await clearCache();
    expect(await cachedCount()).toBe(0);
    await removeApiKey();
    expect(await getApiKey()).toBeNull();
  });
});

describe('CueTranslator (look-ahead)', () => {
  const cues: Cue[] = Array.from({ length: 100 }, (_, i) => ({ start: i * 1000, end: i * 1000 + 900, text: `line ${i}` }));
  const okSend = () => {
    const calls: string[][] = [];
    const send = vi.fn(async (texts: string[]): Promise<TranslateResult> => {
      calls.push(texts);
      return { ok: true, translations: texts.map((t) => `ar ${t}`) };
    });
    return { send, calls };
  };
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('translates a batch from just behind the playhead and does not repeat requests', async () => {
    const { send, calls } = okSend();
    const onUpdate = vi.fn();
    const t = new CueTranslator(cues, send, onUpdate);
    t.request(10);
    t.request(10); // pending: no duplicate request
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe('line 8');
    expect(calls[0]).toHaveLength(BATCH);
    expect(t.get(10)).toBe('ar line 10');
    expect(onUpdate).toHaveBeenCalled();
    // Still enough translated ahead: no new request.
    t.request(15);
    await flush();
    expect(calls).toHaveLength(1);
    // Close to the end of the translated range: next batch.
    t.request(8 + BATCH - AHEAD + 1);
    await flush();
    expect(calls).toHaveLength(2);
  });

  it('after a seek, translates around the new position', async () => {
    const { send, calls } = okSend();
    const t = new CueTranslator(cues, send, () => {});
    t.request(70);
    await flush();
    expect(calls[0][0]).toBe('line 68');
    expect(t.get(5)).toBeUndefined();
  });

  it('stops on a configuration error until resetError(), retries temporary errors later', async () => {
    let now = 0;
    let result: TranslateResult = { ok: false, error: { code: 'invalid-key', message: 'bad key' } };
    const send = vi.fn(async () => result);
    const t = new CueTranslator(cues, send, () => {}, () => now);
    t.request(0); await flush();
    expect(t.lastError?.code).toBe('invalid-key');
    now += RETRY_MS * 10;
    t.request(0); await flush();
    expect(send).toHaveBeenCalledTimes(1); // config errors wait for a new key
    result = { ok: false, error: { code: 'quota', message: 'quota' } };
    t.resetError();
    t.request(0); await flush();
    expect(send).toHaveBeenCalledTimes(2);
    t.request(0); await flush();
    expect(send).toHaveBeenCalledTimes(2); // too soon to retry
    now += RETRY_MS + 1;
    result = { ok: true, translations: Array.from({ length: BATCH }, () => 'ok') };
    t.request(0); await flush();
    expect(send).toHaveBeenCalledTimes(3);
    expect(t.lastError).toBeNull();
    expect(t.get(0)).toBe('ok');
  });

  it('treats a thrown messaging error as a network error', async () => {
    const t = new CueTranslator(cues, async () => { throw new Error('Could not establish connection'); }, () => {});
    t.request(0); await flush();
    expect(t.lastError?.code).toBe('network');
  });
});

describe('findCurrentOrNextIndex', () => {
  const cues: Cue[] = [{ start: 1000, end: 2000, text: 'a' }, { start: 5000, end: 6000, text: 'b' }];
  it.each([[0, 0], [1500, 0], [2000, 1], [5500, 1], [6000, -1]])('%i ms → %i', (ms, i) => {
    expect(findCurrentOrNextIndex(cues, ms)).toBe(i);
  });
});

describe('fromExtensionPage (who may manage the API key)', async () => {
  (globalThis as any).chrome = { runtime: { id: 'ext', onMessage: { addListener() {} }, onInstalled: { addListener() {} } } };
  const { fromExtensionPage } = await import('../src/background/index');
  it('allows the options page, even when it is open in a tab', () => {
    expect(fromExtensionPage({ id: 'ext', url: 'chrome-extension://ext/options.html', origin: 'chrome-extension://ext' }, 'ext')).toBe(true);
  });
  it('rejects content scripts on YouTube', () => {
    expect(fromExtensionPage({ id: 'ext', url: 'https://www.youtube.com/watch?v=x', origin: 'https://www.youtube.com' }, 'ext')).toBe(false);
  });
  it('rejects other extensions', () => {
    expect(fromExtensionPage({ id: 'other', url: 'chrome-extension://other/x.html', origin: 'chrome-extension://other' }, 'ext')).toBe(false);
  });
});


/** A fake free endpoint: form-encoded q=…&q=…, answers with a JSON array of strings. */
function fakeFree(opts: { status?: number; body?: unknown } = {}) {
  const calls: { url: string; q: string[]; init: RequestInit }[] = [];
  const impl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const q = new URLSearchParams(String(init?.body)).getAll('q');
    calls.push({ url: String(url), q, init: init! });
    if (opts.status && opts.status !== 200) return new Response('', { status: opts.status });
    return new Response(JSON.stringify(opts.body ?? q.map((t) => `FREE(${t})`)), { status: 200 });
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

describe('free Google Translate', () => {
  it('posts the lines as form fields, without key or cookies', async () => {
    const f = fakeFree();
    expect(await freeTranslate(['Hello', 'Tom & Jerry'], 'ar', 'en', f.impl)).toEqual(['FREE(Hello)', 'FREE(Tom & Jerry)']);
    expect(f.calls[0].url).toBe(`${FREE_ENDPOINT}?client=gtx&sl=en&tl=ar`);
    expect(f.calls[0].q).toEqual(['Hello', 'Tom & Jerry']);
    expect(f.calls[0].init.credentials).toBe('omit');
    expect(JSON.stringify(f.calls[0].init.headers)).not.toMatch(/key/i);
  });
  it('accepts [text, language] pairs and decodes entities', async () => {
    const f = fakeFree({ body: [['مرحبا &amp; أهلا', 'en']] });
    expect(await freeTranslate(['x'], 'ar', 'en', f.impl)).toEqual(['مرحبا & أهلا']);
  });
  it('reports refusals and format changes as free-blocked (retryable)', async () => {
    await expect(freeTranslate(['x'], 'ar', 'en', fakeFree({ status: 429 }).impl)).rejects.toMatchObject({ code: 'free-blocked', retryable: true });
    await expect(freeTranslate(['x', 'y'], 'ar', 'en', fakeFree({ body: ['only one'] }).impl)).rejects.toMatchObject({ code: 'free-blocked' });
    await expect(freeTranslate(['x'], 'ar', 'en', fakeFree({ body: { error: 1 } }).impl)).rejects.toMatchObject({ code: 'free-blocked' });
  });
  it('reports network failures', async () => {
    const impl = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    await expect(freeTranslate(['x'], 'ar', 'en', impl)).rejects.toMatchObject({ code: 'network' });
  });
});

describe('translation mode', () => {
  it('defaults to free without a key and to the official API when a key exists', async () => {
    expect(await getMode()).toBe('free');
    await saveApiKey('k');
    expect(await getMode()).toBe('cloud');
    await setMode('free');
    expect(await getMode()).toBe('free'); // an explicit choice wins over the saved key
  });

  it('free mode needs no key, caches results, batches politely and is not counted as billed', async () => {
    const f = fakeFree();
    const lines = Array.from({ length: FREE_MAX_SEGMENTS + 5 }, (_, i) => `Line ${i}`);
    const out = await translateTexts(lines, f.impl);
    expect(out[0]).toBe('FREE(Line 0)');
    expect(f.calls).toHaveLength(2);
    expect(f.calls[0].q).toHaveLength(FREE_MAX_SEGMENTS);
    await translateTexts(['Line 0'], f.impl);
    expect(f.calls).toHaveLength(2); // served from the cache
    expect(await charsThisMonth()).toBe(0);
  });

  it('uses only the chosen service', async () => {
    await saveApiKey('k');
    await setMode('free');
    const f = fakeFree();
    await translateTexts(['Hi'], f.impl);
    expect(f.calls[0].url).toContain('translate.googleapis.com/translate_a/t');
    await setMode('cloud');
    const g = fakeGoogle();
    await translateTexts(['Other'], g.impl);
    expect(g.calls[0].url).toBe(GOOGLE_ENDPOINT);
  });
});
