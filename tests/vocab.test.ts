import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DICTIONARY_ENDPOINT, lookupDefinition, parseDictionaryResponse } from '../src/background/dictionary';
import { countByStatus, dateGroupLabel, filterWords, groupByDate, sortWords, splitForHighlight, videoSources, formatTime, type Filters } from '../src/dashboard/model';
import { dbGet, DB_NAME, openDb, resetDbConnection, STORES } from '../src/shared/db';
import {
  buildExport, contextUrl, deleteWords, getAllWords, getStatusMap, getWord, importWords, MAX_CONTEXTS, mergeWord, parseImport,
  recordEncounters, recordLookup, sanitizeWord, saveWord, setStatus, toCsv, updateTranslation, type VocabWord,
} from '../src/shared/vocab';

beforeEach(() => {
  (globalThis as any).indexedDB = new IDBFactory();
  resetDbConnection();
});

const ctx = (sentence: string, videoId = 'vid00000001', timeSec = 12.4) => ({ sentence, videoId, videoTitle: `Video ${videoId}`, timeSec });

describe('database migration', () => {
  it('upgrades a version-1 database without losing translations or the API key', async () => {
    // Build a v1 database exactly as Phase 2 created it.
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('translations');
        db.createObjectStore('secrets');
        db.createObjectStore('usage');
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['translations', 'secrets'], 'readwrite');
        tx.objectStore('translations').put('مرحبا', 'en|ar|hello');
        tx.objectStore('secrets').put('AIza-old-key', 'googleApiKey');
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
    const db = await openDb();
    expect(db.version).toBe(3);
    expect([...db.objectStoreNames].sort()).toEqual(["definitions", "reviews", "secrets", "translations", "usage", "words"]);
    expect(await dbGet(STORES.translations, 'en|ar|hello')).toBe('مرحبا');
    expect(await dbGet(STORES.secrets, 'googleApiKey')).toBe('AIza-old-key');
    await saveWord({ word: 'hello', translation: 'مرحبا', status: 'learning' });
    expect((await getWord('hello'))?.translation).toBe('مرحبا');
  });
});

describe('vocabulary store', () => {
  it('saves a word with its context', async () => {
    const w = await saveWord({ word: 'Learning', translation: 'تعلم', status: 'learning', context: ctx('We are learning English.') }, 1000);
    expect(w).toMatchObject({ id: 'learning', word: 'Learning', translation: 'تعلم', status: 'learning', addedAt: 1000, encounters: 0 });
    expect(w.contexts).toEqual([{ ...ctx('We are learning English.'), addedAt: 1000 }]);
    expect(await getAllWords()).toHaveLength(1);
  });

  it('never duplicates: saving again updates status and adds the new context', async () => {
    await saveWord({ word: 'learning', translation: 'تعلم', status: 'learning', context: ctx('First sentence learning.') }, 1000);
    const w = await saveWord({ word: 'Learning', translation: 'other', status: 'known', context: ctx('Second learning sentence.', 'vid00000002') }, 2000);
    expect(await getAllWords()).toHaveLength(1);
    expect(w.status).toBe('known');
    expect(w.translation).toBe('تعلم'); // the existing translation (possibly edited by you) is kept
    expect(w.addedAt).toBe(1000);
    expect(w.updatedAt).toBe(2000);
    expect(w.contexts.map((c) => c.videoId)).toEqual(['vid00000002', 'vid00000001']);
  });

  it('does not repeat the same context and keeps at most MAX_CONTEXTS', async () => {
    for (let i = 0; i < 3; i++) await saveWord({ word: 'x', translation: '', status: 'learning', context: ctx('Same x sentence.') });
    expect((await getWord('x'))!.contexts).toHaveLength(1);
    for (let i = 0; i < MAX_CONTEXTS + 5; i++) await saveWord({ word: 'x', translation: '', status: 'learning', context: ctx(`Sentence ${i} x.`) });
    expect((await getWord('x'))!.contexts).toHaveLength(MAX_CONTEXTS);
    expect((await getWord('x'))!.contexts[0].sentence).toBe(`Sentence ${MAX_CONTEXTS + 4} x.`);
  });

  it('normalizes curly apostrophes and case into one record', async () => {
    await saveWord({ word: 'Don’t', translation: 'لا', status: 'learning' });
    await saveWord({ word: "don't", translation: 'لا', status: 'known' });
    expect((await getAllWords()).map((w) => w.id)).toEqual(["don't"]);
  });

  it('changes statuses in bulk and reports the status map', async () => {
    for (const w of ['a1', 'b1', 'c1']) await saveWord({ word: w, translation: '', status: 'learning' });
    expect(await setStatus(['a1', 'b1', 'missing'], 'known')).toBe(2);
    expect(await setStatus(['a1'], 'known')).toBe(0); // unchanged
    expect(await getStatusMap()).toEqual({ a1: 'known', b1: 'known', c1: 'learning' });
  });

  it('counts encounters (with repeats) and lookups, ignoring unsaved words', async () => {
    await saveWord({ word: 'cat', translation: 'قطة', status: 'learning' });
    await recordEncounters(['cat', 'cat', 'dog', 'Cat'], 5000);
    const w = await getWord('cat');
    expect(w!.encounters).toBe(3);
    expect(w!.lastSeenAt).toBe(5000);
    expect(await getWord('dog')).toBeUndefined();
    expect((await recordLookup('cat'))!.lookups).toBe(1);
    expect(await recordLookup('dog')).toBeUndefined();
  });

  it('edits the translation and deletes words', async () => {
    await saveWord({ word: 'cat', translation: 'قط', status: 'learning' });
    await updateTranslation('cat', ' قطة ');
    expect((await getWord('cat'))!.translation).toBe('قطة');
    await deleteWords(['cat']);
    expect(await getAllWords()).toEqual([]);
  });

  it('notifies other pages through chrome.storage when the vocabulary changes', async () => {
    const set = vi.fn(async () => {});
    (globalThis as any).chrome = { storage: { local: { set } } };
    try {
      await saveWord({ word: 'cat', translation: '', status: 'learning' });
      await recordEncounters(['cat']); // statistics only: no notification
      expect(set).toHaveBeenCalledTimes(1);
      expect(Object.keys((set.mock.calls[0] as any[])[0])).toEqual(['vocabVersion']);
    } finally {
      delete (globalThis as any).chrome;
    }
  });

  it('builds timestamped YouTube links', () => {
    expect(contextUrl({ videoId: 'abc_DEF-123', timeSec: 75.9 })).toBe('https://www.youtube.com/watch?v=abc_DEF-123&t=75s');
  });
});

describe('backup: export / import', () => {
  it('round-trips everything through a JSON backup', async () => {
    await saveWord({ word: 'cat', translation: 'قطة', status: 'learning', context: ctx('The cat sat.') }, 1000);
    await saveWord({ word: 'dog', translation: 'كلب', status: 'known' }, 2000);
    await recordEncounters(['cat', 'cat']);
    const backup = JSON.stringify(buildExport(await getAllWords()));

    (globalThis as any).indexedDB = new IDBFactory(); // "new computer"
    resetDbConnection();
    const parsed = parseImport(backup);
    expect(await importWords(parsed.words)).toEqual({ added: 2, merged: 0 });
    const restored = await getAllWords();
    expect(restored.map((w) => [w.id, w.status, w.translation, w.encounters])).toEqual([['cat', 'learning', 'قطة', 2], ['dog', 'known', 'كلب', 0]]);
    expect(restored[0].contexts[0].sentence).toBe('The cat sat.');
  });

  it('merges into existing words without losing anything', async () => {
    await saveWord({ word: 'cat', translation: 'قطة', status: 'learning', context: ctx('Local cat sentence.') }, 1000);
    const incoming = sanitizeWord({
      id: 'cat', word: 'cat', translation: 'هر', status: 'known', addedAt: 500, updatedAt: 3000, encounters: 9, lookups: 1,
      contexts: [{ sentence: 'Backup cat sentence.', videoId: 'vid00000009', videoTitle: 'B', timeSec: 3, addedAt: 400 }],
    })!;
    expect(await importWords([incoming])).toEqual({ added: 0, merged: 1 });
    const w = (await getWord('cat'))!;
    expect(w.status).toBe('known'); // newer change wins
    expect(w.addedAt).toBe(500);
    expect(w.encounters).toBe(9);
    expect(w.contexts.map((c) => c.sentence).sort()).toEqual(['Backup cat sentence.', 'Local cat sentence.']);
  });

  it('rejects files that are not Kalima backups', () => {
    expect(() => parseImport('not json')).toThrow(/not valid JSON/);
    expect(() => parseImport('{"words": []}')).toThrow(/not a Kalima vocabulary backup/);
  });

  it('sanitizes imported records (drops bad entries and unsafe fields)', () => {
    const words = parseImport(JSON.stringify({
      format: 'kalima-vocabulary', version: 1,
      words: [
        { word: 'Good', status: 'weird', translation: 5, evil: '<script>', contexts: [{ sentence: 'ok', videoId: 'bad id!' }, { sentence: 'Good one', videoId: 'abc' }] },
        { word: '' }, null, 'string',
      ],
    })).words;
    expect(words).toHaveLength(1);
    expect(words[0]).toMatchObject({ id: 'good', word: 'Good', status: 'learning', translation: '' });
    expect(words[0].contexts.map((c) => c.videoId)).toEqual(['abc']);
    expect('evil' in words[0]).toBe(false);
  });

  it('mergeWord keeps the earliest add date and the larger counters', () => {
    const base: VocabWord = { id: 'a', word: 'a', translation: 'x', status: 'learning', contexts: [], addedAt: 10, updatedAt: 20, encounters: 1, lookups: 5, lastSeenAt: null };
    const m = mergeWord(base, { ...base, addedAt: 5, updatedAt: 15, encounters: 3, lookups: 2, status: 'known' });
    expect(m).toMatchObject({ addedAt: 5, updatedAt: 20, encounters: 3, lookups: 5, status: 'learning' });
  });

  it('exports CSV with a BOM, escaping and formula protection', () => {
    const csv = toCsv([{ id: 'a', word: '=cmd', translation: 'قطة, كبيرة', status: 'known', contexts: [{ ...ctx('He said "hi"'), addedAt: 0 }], addedAt: 0, updatedAt: 0, encounters: 2, lookups: 0, lastSeenAt: null }]);
    expect(csv.startsWith('﻿word,translation,status')).toBe(true);
    const line = csv.split('\r\n')[1];
    expect(line).toContain("'=cmd");
    expect(line).toContain('"قطة, كبيرة"');
    expect(line).toContain('"He said ""hi"""');
    expect(line).toContain('Known');
  });
});

describe('dictionary', () => {
  const sample = [
    {
      word: 'run', phonetic: '/ɹʌn/',
      phonetics: [{ text: '/ɹʌn/', audio: 'https://api.dictionaryapi.dev/media/pronunciations/en/run-uk.mp3' }, { audio: 'https://api.dictionaryapi.dev/media/pronunciations/en/run-us.mp3' }],
      meanings: [
        { partOfSpeech: 'verb', definitions: [{ definition: 'To move swiftly.', example: 'I run every day.' }, { definition: 'To flow.' }], synonyms: ['sprint'] },
        { partOfSpeech: 'noun', definitions: [{ definition: 'An act of running.' }], synonyms: [] },
      ],
    },
    { word: 'run', meanings: [{ partOfSpeech: 'verb', definitions: [{ definition: 'To manage.' }] }] },
  ];

  it('parses and merges entries, preferring US audio', () => {
    const e = parseDictionaryResponse('run', sample)!;
    expect(e.phonetic).toBe('/ɹʌn/');
    expect(e.audioUrl).toMatch(/run-us\.mp3$/);
    expect(e.meanings.map((m) => m.partOfSpeech)).toEqual(['verb', 'noun']);
    expect(e.meanings[0].definitions.map((d) => d.definition)).toEqual(['To move swiftly.', 'To flow.', 'To manage.']);
    expect(e.meanings[0].definitions[0].example).toBe('I run every day.');
    expect(e.meanings[0].synonyms).toEqual(['sprint']);
  });

  it('returns null for empty or malformed data', () => {
    expect(parseDictionaryResponse('x', { title: 'No Definitions Found' })).toBeNull();
    expect(parseDictionaryResponse('x', [])).toBeNull();
    expect(parseDictionaryResponse('x', [{ meanings: [{ partOfSpeech: 'noun', definitions: [] }] }])).toBeNull();
  });

  it('fetches once and caches; caches "not found"; does not cache errors', async () => {
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.endsWith('/run')) return new Response(JSON.stringify(sample), { status: 200 });
      if (u.endsWith('/zzzq')) return new Response('{}', { status: 404 });
      return new Response('', { status: 500 });
    }) as unknown as typeof fetch;

    const a = await lookupDefinition('Run', fetchImpl);
    expect(a.ok && a.entry?.meanings.length).toBe(2);
    expect((fetchImpl as any).mock.calls[0][0]).toBe(`${DICTIONARY_ENDPOINT}run`);
    await lookupDefinition('run', fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    expect(await lookupDefinition('zzzq', fetchImpl)).toEqual({ ok: true, entry: null });
    await lookupDefinition('zzzq', fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    const err = await lookupDefinition('broken', fetchImpl);
    expect(err.ok).toBe(false);
    await lookupDefinition('broken', fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('never sends non-words (numbers, URLs) to the dictionary', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    expect(await lookupDefinition('2024', fetchImpl)).toEqual({ ok: true, entry: null });
    expect(await lookupDefinition('a/b?c', fetchImpl)).toEqual({ ok: true, entry: null });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reports network failures as a message', async () => {
    const r = await lookupDefinition('cat', (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch);
    expect(r).toEqual({ ok: false, message: expect.stringMatching(/Could not reach the dictionary/) });
  });
});

describe('dashboard model', () => {
  const mk = (id: string, over: Partial<VocabWord> = {}): VocabWord => ({
    id, word: id, translation: `ar-${id}`, status: 'learning', contexts: [], addedAt: 0, updatedAt: 0, encounters: 0, lookups: 0, lastSeenAt: null, ...over,
  });
  const words = [
    mk('apple', { addedAt: 3, encounters: 1, contexts: [{ ...ctx('I like apple pie', 'v1'), addedAt: 0 }] }),
    mk('banana', { addedAt: 1, encounters: 9, status: 'known', contexts: [{ ...ctx('A banana', 'v2'), addedAt: 0 }] }),
    mk('cherry', { addedAt: 2, lookups: 4, status: 'ignored', contexts: [{ ...ctx('cherry', 'v1'), addedAt: 0 }, { ...ctx('cherry 2', 'v2'), addedAt: 0 }] }),
  ];
  const F: Filters = { query: '', status: 'all', videoId: 'all', sort: 'newest' };

  it('filters by status, video and search text (English, Arabic, sentence)', () => {
    expect(filterWords(words, { ...F, status: 'known' }).map((w) => w.id)).toEqual(['banana']);
    expect(filterWords(words, { ...F, videoId: 'v1' }).map((w) => w.id)).toEqual(['apple', 'cherry']);
    expect(filterWords(words, { ...F, query: 'PIE' }).map((w) => w.id)).toEqual(['apple']);
    expect(filterWords(words, { ...F, query: 'ar-ban' }).map((w) => w.id)).toEqual(['banana']);
  });

  it('sorts by date, frequency and alphabet', () => {
    expect(sortWords(words, 'newest').map((w) => w.id)).toEqual(['apple', 'cherry', 'banana']);
    expect(sortWords(words, 'oldest').map((w) => w.id)).toEqual(['banana', 'cherry', 'apple']);
    expect(sortWords(words, 'frequent').map((w) => w.id)).toEqual(['banana', 'cherry', 'apple']);
    expect(sortWords([...words].reverse(), 'alpha').map((w) => w.id)).toEqual(['apple', 'banana', 'cherry']);
  });

  it('counts statuses and lists videos', () => {
    expect(countByStatus(words)).toEqual({ all: 3, learning: 1, known: 1, ignored: 1 });
    expect(videoSources(words)).toEqual([{ videoId: 'v1', title: 'Video v1', count: 2 }, { videoId: 'v2', title: 'Video v2', count: 2 }]);
  });

  it('groups by date added', () => {
    const now = new Date(2026, 11, 13, 15).getTime();
    const day = 86_400_000;
    expect(dateGroupLabel(now - 3600_000, now)).toBe('Today');
    expect(dateGroupLabel(now - day, now)).toBe('Yesterday');
    expect(dateGroupLabel(new Date(2026, 0, 2).getTime(), now)).toBe('2 January 2026');
    const g = groupByDate([mk('a', { addedAt: now }), mk('b', { addedAt: now - 1000 }), mk('c', { addedAt: now - day })], now);
    expect(g.map((x) => [x.label, x.words.length])).toEqual([['Today', 2], ['Yesterday', 1]]);
  });

  it('highlights whole words only, including curly apostrophes', () => {
    expect(splitForHighlight('Learn, then learning. LEARN!', 'learn')).toEqual([
      { text: 'Learn', hit: true }, { text: ', then learning. ', hit: false }, { text: 'LEARN', hit: true }, { text: '!', hit: false },
    ]);
    expect(splitForHighlight('I don’t know', "don't").filter((p) => p.hit).map((p) => p.text)).toEqual(['don’t']);
  });

  it('formats video times', () => {
    expect(formatTime(75.9)).toBe('1:15');
    expect(formatTime(3725)).toBe('1:02:05');
  });
});

describe('remove and undo', () => {
  it('restoreWord puts a removed word back unchanged; invalid records are refused', async () => {
    const { saveWord, getWord, deleteWords, restoreWord } = await import('../src/shared/vocab');
    await saveWord({ word: 'Undoable', translation: 'قابل للتراجع', status: 'known' });
    const before = await getWord('undoable');
    await deleteWords(['undoable']);
    expect(await getWord('undoable')).toBeUndefined();
    expect(await restoreWord(before)).toEqual(before);
    expect(await getWord('undoable')).toEqual(before);
    expect(await restoreWord({ nonsense: true })).toBeNull();
  });
});
