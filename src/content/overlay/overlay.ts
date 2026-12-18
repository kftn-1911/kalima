/**
 * The subtitle overlay drawn on top of the YouTube player.
 * Lives in a shadow root inside #movie_player so it follows theater mode and fullscreen.
 * Subtitle text is always inserted with textContent (never innerHTML).
 */
import type { Settings } from '../../shared/settings';
import type { WordStatus } from '../../shared/vocab';
import { tokenize } from '../tokenize';
import { dirOf, type LangCode, type StudyLang } from '../../shared/languages';
import { OVERLAY_CSS } from './styles';
import { WordCard, type CardActions } from './word-card';
import { dir, getLang, t } from '../../shared/i18n';

const HOST_ID = 'kalima-overlay-host';
const BASE_PLAYER_HEIGHT = 720;

/** Events YouTube listens for on the player (click = play/pause, dblclick = fullscreen). */
const SHIELDED_EVENTS = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'contextmenu', 'wheel'];

export type ArabicView =
  | { kind: 'text'; text: string }
  | { kind: 'pending' }
  | { kind: 'error'; message: string }
  | null;

const HOVER_OPEN_MS = 350;
const HOVER_CLOSE_MS = 300;

export interface OverlayOptions {
  card: CardActions;
  onErrorClick?: () => void;
}

const isEditable = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

export class SubtitleOverlay {
  private host: HTMLDivElement;
  private root: ShadowRoot;
  private stack: HTMLDivElement;
  private enLine: HTMLDivElement;
  private arLine: HTMLDivElement;
  private arState = '';
  private status: HTMLDivElement;
  private statusTimer = 0;
  private resizeObs: ResizeObserver;
  private currentText: string | null = null;
  private selected: HTMLElement | null = null;
  private statuses: Record<string, WordStatus> = {};
  /** Language of the top (original) subtitle line. */
  private lang: StudyLang = 'en';
  private to: LangCode = 'ar';
  private card: WordCard;
  private hoverTimer = 0;
  private closeTimer = 0;
  private onErrorClick?: () => void;

  constructor(opts: OverlayOptions) {
    this.onErrorClick = opts.onErrorClick;
    this.host = document.createElement('div');
    this.host.id = HOST_ID;
    this.root = this.host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = OVERLAY_CSS;
    this.stack = el('div', 'stack');
    this.enLine = el('div', 'line en');
    this.enLine.lang = 'en';
    this.enLine.dir = 'ltr';
    this.arLine = el('div', 'line ar');
    this.stack.append(this.enLine, this.arLine);
    this.status = el('div', 'status');
    this.status.setAttribute('role', 'status');
    this.card = new WordCard(opts.card, () => this.clearSelection());
    // The card lives in the subtitle stack, anchored to its top, so it moves with the subtitles
    // when they are lifted above YouTube's controls (and can never end up covering them).
    this.stack.append(this.card.el);
    this.root.append(style, this.stack, this.status);

    // Keep YouTube from treating clicks on subtitles / the card as clicks on the video.
    for (const target of [this.stack, this.card.el]) {
      for (const type of SHIELDED_EVENTS) {
        target.addEventListener(type, (e) => e.stopPropagation(), { passive: type.startsWith('touch') || type === 'wheel' });
      }
    }
    this.stack.addEventListener('pointerover', this.handlePointerOver);
    this.stack.addEventListener('pointerout', this.handlePointerOut);
    this.card.el.addEventListener('pointerenter', () => clearTimeout(this.closeTimer));
    this.card.el.addEventListener('pointerleave', () => this.scheduleClose());
    document.addEventListener('pointerdown', this.handleDocPointerDown, true);
    window.addEventListener('keydown', this.handleKeyDown, true);
    // Words are selected on pointerdown, not click: if the subtitle line changes between press and
    // release (lines change every few seconds), a click event would no longer reach the word.
    this.stack.addEventListener('pointerdown', this.handlePointerDown);
    this.stack.addEventListener('click', this.handleClick);
    this.resizeObs = new ResizeObserver(([entry]) => {
      const h = entry.contentRect.height;
      if (h > 0) this.host.style.setProperty('--scale', String(h / BASE_PLAYER_HEIGHT));
    });
  }

  /** Attach to the player (idempotent; re-attaches if YouTube rebuilt the player). */
  mount(player: HTMLElement) {
    if (this.host.parentElement === player) return;
    player.appendChild(this.host);
    this.resizeObs.disconnect();
    this.resizeObs.observe(player);
  }

  get isMounted() { return this.host.isConnected; }

  applySettings(s: Settings) {
    const st = this.host.style;
    st.setProperty('--bottom', `${s.bottomOffset}%`);
    st.setProperty('--bg', String(s.backgroundOpacity));
    st.setProperty('--en-size', `${s.enFontSize}px`);
    st.setProperty('--en-color', s.enColor);
    st.setProperty('--ar-size', `${s.arFontSize}px`);
    st.setProperty('--ar-color', s.arColor);
    st.setProperty('--c-learning', s.learningColor);
    st.setProperty('--c-known', s.knownColor);
    st.setProperty('--c-ignored', s.ignoredColor);
    this.host.classList.toggle('status-colors', s.statusColors);
    this.enLine.hidden = !s.showEnglish;
    this.arLine.hidden = !s.showArabic;
    this.host.style.display = s.enabled ? '' : 'none';
  }

  /** Saved-word statuses, used to color words in subtitles (To Learn words are also underlined). */
  setWordStatuses(map: Record<string, WordStatus>) {
    this.statuses = map;
    for (const span of this.enLine.querySelectorAll<HTMLElement>('.w')) this.applyStatus(span);
  }

  private applyStatus(span: HTMLElement) {
    const st = this.statuses[span.dataset.word ?? ''];
    span.classList.remove('s-learning', 's-known', 's-ignored');
    if (st) span.classList.add(`s-${st}`);
  }

  /**
   * Language of the original subtitles (how lines are split into words; the line's lang and direction)
   * and the language they are translated into (the translation line's lang and direction).
   */
  setLanguage(lang: StudyLang, to: LangCode = this.to) {
    this.to = to;
    this.card.setLanguage(lang, to);
    if (lang === this.lang) return;
    this.lang = lang;
    this.enLine.lang = lang;
    this.enLine.dir = dirOf(lang);
    const text = this.currentText;
    this.currentText = null;
    this.setEnglish(text);
  }

  setEnglish(text: string | null) {
    if (text === this.currentText) return;
    this.currentText = text;
    this.selected = null;
    clearTimeout(this.hoverTimer);
    // A preview belongs to the line it came from; a pinned card stays open.
    if (this.card.isOpen && !this.card.isPinned) this.card.close();
    const frag = document.createDocumentFragment();
    if (text) {
      for (const t of tokenize(text, this.lang)) {
        if (t.word) {
          const span = el('span', 'w');
          span.textContent = t.text;
          span.dataset.word = t.word;
          this.applyStatus(span);
          frag.append(span);
        } else {
          frag.append(document.createTextNode(t.text));
        }
      }
    }
    this.enLine.replaceChildren(frag);
  }

  /** Translation line: translated text, a quiet placeholder while loading, or an error notice. */
  setArabic(view: ArabicView) {
    const state = JSON.stringify(view);
    if (state === this.arState) return;
    this.arState = state;
    const line = this.arLine;
    line.classList.remove('pending', 'err');
    line.removeAttribute('title');
    if (!view) { line.textContent = ''; return; }
    if (view.kind === 'text') {
      line.lang = this.to;
      line.dir = dirOf(this.to);
      line.textContent = view.text;
    } else if (view.kind === 'pending') {
      line.lang = this.to;
      line.dir = dirOf(this.to);
      line.classList.add('pending');
      line.textContent = '…';
    } else {
      line.lang = getLang();
      line.dir = dir();
      line.classList.add('err');
      line.title = t().overlay.openSettings;
      line.textContent = view.message;
    }
  }

  showStatus(message: string, durationMs = 4000) {
    clearTimeout(this.statusTimer);
    const b = el('b', '');
    b.textContent = t().brand;
    this.status.dir = dir();
    this.status.replaceChildren(b, document.createTextNode(message));
    this.status.classList.add('show');
    if (durationMs > 0) this.statusTimer = window.setTimeout(() => this.status.classList.remove('show'), durationMs);
  }

  hideStatus() {
    clearTimeout(this.statusTimer);
    this.status.classList.remove('show');
  }

  private handleClick = (e: Event) => {
    const target = e.target as HTMLElement | null;
    if (target === this.arLine && this.arLine.classList.contains('err')) this.onErrorClick?.();
  };

  private handlePointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (!target?.classList.contains('w')) return;
    clearTimeout(this.hoverTimer);
    clearTimeout(this.closeTimer);
    this.selected?.classList.remove('selected');
    this.selected = target;
    target.classList.add('selected');
    this.openCard(target, true);
  };

  private handlePointerOver = (e: PointerEvent) => {
    const target = e.target as HTMLElement | null;
    if (!target?.classList.contains('w') || e.pointerType === 'touch') return;
    clearTimeout(this.closeTimer);
    if (this.card.isPinned) return;
    clearTimeout(this.hoverTimer);
    this.hoverTimer = window.setTimeout(() => { if (target.isConnected) this.openCard(target, false); }, HOVER_OPEN_MS);
  };

  private handlePointerOut = (e: PointerEvent) => {
    if (!(e.target as HTMLElement | null)?.classList.contains('w')) return;
    clearTimeout(this.hoverTimer);
    this.scheduleClose();
  };

  private scheduleClose() {
    if (!this.card.isOpen || this.card.isPinned) return;
    clearTimeout(this.closeTimer);
    this.closeTimer = window.setTimeout(() => { if (!this.card.isPinned) this.card.close(); }, HOVER_CLOSE_MS);
  }

  private openCard(span: HTMLElement, pinned: boolean) {
    this.card.open({ id: span.dataset.word ?? '', text: span.textContent ?? '', sentence: this.currentText ?? '' }, pinned);
    const place = () => {
      if (!this.card.isOpen) return;
      this.card.position(span.getBoundingClientRect(), this.stack.getBoundingClientRect());
    };
    place();
    requestAnimationFrame(place); // again once the card has its final size
  }

  private clearSelection() {
    this.selected?.classList.remove('selected');
    this.selected = null;
  }

  /** A pinned card closes when you click anywhere outside Kalima's overlay. */
  private handleDocPointerDown = (e: PointerEvent) => {
    if (this.card.isOpen && !e.composedPath().includes(this.host)) this.card.close();
  };

  /** S = save the word in the open card ("To Learn"), Esc = close. Only while a card is open. */
  private handleKeyDown = (e: KeyboardEvent) => {
    if (!this.card.isOpen || e.ctrlKey || e.metaKey || e.altKey || isEditable(e.target)) return;
    if (e.code === 'KeyS' || e.key === 's' || e.key === 'S') {
      e.preventDefault();
      e.stopPropagation();
      void this.card.choose('learning');
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.card.close();
    }
  };

  destroy() {
    clearTimeout(this.statusTimer);
    clearTimeout(this.hoverTimer);
    clearTimeout(this.closeTimer);
    document.removeEventListener('pointerdown', this.handleDocPointerDown, true);
    window.removeEventListener('keydown', this.handleKeyDown, true);
    this.resizeObs.disconnect();
    this.host.remove();
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  return e;
}
