/**
 * The word card shown above a subtitle word: its translation, a short English definition (English only),
 * pronunciation, and Save / Known / Don't Learn / Details.
 * Hovering shows it as a preview; clicking pins it. All text is set with textContent.
 */
import type { DefineResult } from '../../background/dictionary';
import type { LookupResult } from '../../shared/translation-types';
import { statusLabel, type VocabWord, type WordStatus } from '../../shared/vocab';
import { dir, getLang, posLabel, t } from '../../shared/i18n';
import { dirOf, type LangCode, type StudyLang } from '../../shared/languages';

export interface CardTarget {
  /** Normalized word id (lower case). */
  id: string;
  /** The word as written in the subtitle. */
  text: string;
  sentence: string;
}

export interface CardActions {
  lookup(word: string, count: boolean): Promise<LookupResult>;
  define(word: string): Promise<DefineResult>;
  /** Resolves with the saved word; rejects with a user-readable message. */
  setStatus(target: CardTarget, status: WordStatus, translation: string): Promise<VocabWord>;
  /** Removes the word from the vocabulary; resolves with the removed record (null if it was not saved). */
  remove(id: string): Promise<VocabWord | null>;
  /** Puts a removed word back (undo). */
  restore(word: VocabWord): Promise<VocabWord>;
  openDetails(id: string): void;
  speak(word: string): void;
}

const ACTIONS: { status: WordStatus; label: () => string; hint?: string }[] = [
  { status: 'learning', label: () => t().card.save, hint: 'S' },
  { status: 'known', label: () => t().card.known },
  { status: 'ignored', label: () => t().card.ignore },
];

export class WordCard {
  readonly el: HTMLDivElement;
  private target: CardTarget | null = null;
  private saved: VocabWord | null = null;
  private translation: string | null = null;
  private pinned = false;
  private seq = 0;

  private wordEl: HTMLSpanElement;
  private phonEl: HTMLSpanElement;
  private arEl: HTMLDivElement;
  private defEl: HTMLDivElement;
  private statusEl: HTMLDivElement;
  private buttons = new Map<WordStatus, HTMLButtonElement>();
  private removeBtn: HTMLButtonElement;
  /** The record just removed, while "Undo" is offered. */
  private undoable: VocabWord | null = null;
  private busy = false;
  private lang: StudyLang = 'en';
  private to: LangCode = 'ar';

  constructor(private actions: CardActions, private onClose: () => void) {
    this.el = div('card');
    this.el.hidden = true;
    this.el.setAttribute('role', 'dialog');
    this.el.dir = dir();
    this.el.lang = getLang();

    const head = div('card-head');
    this.wordEl = span('card-word');
    this.wordEl.dir = 'ltr';
    this.wordEl.lang = 'en';
    this.phonEl = span('card-phon');
    this.phonEl.dir = 'ltr';
    const speak = button('icon', '🔊', t().card.pronounce);
    speak.addEventListener('click', () => this.target && this.actions.speak(this.target.text));
    const close = button('icon close', '×', t().card.close);
    close.addEventListener('click', () => this.close());
    head.append(this.wordEl, this.phonEl, speak, close);

    this.arEl = div('card-ar');
    this.arEl.lang = 'ar';
    this.arEl.dir = 'rtl';
    this.defEl = div('card-def');
    this.defEl.dir = 'ltr'; // English definition
    this.defEl.lang = 'en';
    this.statusEl = div('card-status');

    const actionsRow = div('card-actions');
    for (const a of ACTIONS) {
      const label = a.label();
      const b = button(`act act-${a.status}`, label, a.hint ? `${label} (${a.hint})` : label);
      if (a.hint) { const k = span('kbd'); k.textContent = a.hint; b.append(k); }
      b.addEventListener('click', () => void this.choose(a.status));
      this.buttons.set(a.status, b);
      actionsRow.append(b);
    }
    const details = button('link', t().card.details, t().card.detailsTitle);
    details.addEventListener('click', () => this.target && this.actions.openDetails(this.target.id));
    this.removeBtn = button('link danger', t().card.remove, t().card.removeTitle);
    this.removeBtn.addEventListener('click', () => void this.remove());
    const foot = div('card-foot');
    foot.append(details, this.removeBtn);

    this.el.append(head, this.arEl, this.defEl, this.statusEl, actionsRow, foot);
  }

  get isOpen() { return !this.el.hidden; }
  get isPinned() { return this.pinned && this.isOpen; }
  get currentId() { return this.target?.id ?? null; }

  /** Opens (or re-targets) the card. Pinned = opened by a click; stays until closed. */
  open(target: CardTarget, pinned: boolean) {
    const same = this.isOpen && this.target?.id === target.id;
    this.pinned = pinned || (same && this.pinned);
    if (same) { if (pinned) this.target = target; return; }
    this.target = target;
    this.saved = null;
    this.undoable = null;
    this.translation = null;
    const seq = ++this.seq;
    this.el.hidden = false;
    this.wordEl.textContent = target.text;
    this.el.setAttribute('aria-label', t().card.label(target.text));
    this.phonEl.textContent = '';
    this.setArabic({ kind: 'pending' });
    this.defEl.textContent = '';
    this.renderStatus();

    this.actions.lookup(target.text, pinned).then((r) => {
      if (seq !== this.seq) return;
      this.saved = r.saved;
      this.translation = r.translation;
      if (r.translation) this.setArabic({ kind: 'text', text: r.translation });
      else this.setArabic({ kind: 'error', text: r.error?.message ?? t().card.noTranslation });
      this.renderStatus();
    }, (e) => seq === this.seq && this.setArabic({ kind: 'error', text: e instanceof Error ? e.message : t().card.unreachable }));

    this.actions.define(target.id).then((d) => {
      if (seq !== this.seq) return;
      this.defEl.dir = 'ltr';
      this.defEl.lang = this.lang;
      if (d.ok && d.unsupported) {
        // No dictionary for this language: say so instead of leaving an empty space.
        this.defEl.dir = dir();
        this.defEl.lang = getLang();
        this.defEl.textContent = t().card.noDictionary;
      } else if (d.ok && d.entry) {
        this.phonEl.textContent = d.entry.phonetic ?? '';
        const m = d.entry.meanings[0];
        const pos = span('pos');
        pos.textContent = m.partOfSpeech;
        const posAr = getLang() === 'ar' ? span('pos-ar') : null;
        if (posAr) { posAr.textContent = posLabel(m.partOfSpeech); posAr.lang = 'ar'; }
        this.defEl.replaceChildren(...(posAr ? [posAr] : []), pos, document.createTextNode(` ${m.definitions[0].definition}`));
      } else {
        this.defEl.textContent = d.ok ? '' : d.message;
      }
    }, () => {});
  }

  /** Language of the words shown in the card (the studied language). */
  setLanguage(lang: StudyLang, to: LangCode = this.to) {
    this.lang = lang;
    this.to = to;
    this.wordEl.lang = lang;
    this.wordEl.dir = dirOf(lang);
  }

  pin() { if (this.isOpen) this.pinned = true; }

  close() {
    if (!this.isOpen) return;
    this.el.hidden = true;
    this.pinned = false;
    this.target = null;
    this.seq++;
    this.onClose();
  }

  /** Keyboard shortcut / button: set the status (saving the word if needed). */
  async choose(status: WordStatus) {
    if (!this.target || this.busy) return;
    this.busy = true;
    this.pinned = true; // acting on a preview pins it so the result stays visible
    const seq = this.seq;
    try {
      const saved = await this.actions.setStatus(this.target, status, this.translation ?? '');
      if (seq === this.seq) { this.saved = saved; this.renderStatus(true); }
    } catch (e) {
      if (seq === this.seq) this.showError(t().card.notSaved(e instanceof Error ? e.message : String(e)));
    } finally {
      this.busy = false;
    }
  }

  /** Removes the word from the vocabulary (its color in the subtitles goes away), with Undo. */
  async remove() {
    if (!this.target || !this.saved || this.busy) return;
    this.busy = true;
    this.pinned = true;
    const seq = this.seq;
    try {
      const removed = await this.actions.remove(this.target.id);
      if (seq !== this.seq) return;
      this.saved = null;
      this.undoable = removed;
      this.renderStatus();
    } catch (e) {
      if (seq === this.seq) this.showError(t().card.notSaved(e instanceof Error ? e.message : String(e)));
    } finally {
      this.busy = false;
    }
  }

  private async undo() {
    if (!this.undoable || this.busy) return;
    this.busy = true;
    const seq = this.seq;
    try {
      const word = await this.actions.restore(this.undoable);
      if (seq !== this.seq) return;
      this.undoable = null;
      this.saved = word;
      this.renderStatus(true);
    } catch (e) {
      if (seq === this.seq) this.showError(t().card.notSaved(e instanceof Error ? e.message : String(e)));
    } finally {
      this.busy = false;
    }
  }

  /** Horizontally centers the card on `anchor`, kept inside `container` (the subtitle stack). */
  position(anchor: DOMRect, container: DOMRect) {
    const w = this.el.offsetWidth;
    const center = anchor.left + anchor.width / 2 - container.left;
    this.el.style.left = `${Math.max(8, Math.min(container.width - w - 8, center - w / 2))}px`;
  }

  private setArabic(v: { kind: 'pending' } | { kind: 'text' | 'error'; text: string }) {
    this.arEl.classList.toggle('pending', v.kind === 'pending');
    this.arEl.classList.toggle('err', v.kind === 'error');
    // Error messages are in the interface language; translations in the translation language.
    this.arEl.dir = v.kind === 'error' ? dir() : dirOf(this.to);
    this.arEl.lang = v.kind === 'error' ? getLang() : this.to;
    this.arEl.textContent = v.kind === 'pending' ? '…' : v.text;
  }

  private showError(text: string) {
    this.statusEl.textContent = text;
    this.statusEl.classList.remove('saved');
    this.statusEl.classList.add('err');
  }

  private renderStatus(justChanged = false) {
    this.statusEl.classList.remove('err');
    const st = this.saved?.status ?? null;
    for (const [status, b] of this.buttons) b.classList.toggle('active', status === st);
    this.removeBtn.hidden = !st;
    if (!st && this.undoable) {
      const undo = button('link inline', t().card.undo, t().card.undo);
      undo.addEventListener('click', () => void this.undo());
      this.statusEl.replaceChildren(document.createTextNode(`${t().card.removed} `), undo);
      this.statusEl.classList.remove('saved');
      return;
    }
    this.statusEl.textContent = st
      ? `${justChanged ? '✔ ' : ''}${t().card.inVocab(statusLabel(st))}`
      : t().card.notInVocab;
    this.statusEl.classList.toggle('saved', !!st);
  }
}

function div(cls: string) { const e = document.createElement('div'); e.className = cls; return e; }
function span(cls: string) { const e = document.createElement('span'); e.className = cls; return e; }
function button(cls: string, text: string, title: string) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = text;
  b.title = title;
  b.setAttribute('aria-label', title);
  return b;
}
