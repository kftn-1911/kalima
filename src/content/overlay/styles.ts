/** Styles inside the overlay's shadow root. YouTube's CSS cannot reach in, ours cannot leak out. */
export const OVERLAY_CSS = /* css */ `
:host {
  all: initial;
  position: absolute;
  inset: 0;
  z-index: 45;              /* above the video and YouTube's caption box, below its menus (59+) */
  pointer-events: none;
  --scale: 1;
  --bottom: 8%;
  --bg: 0.7;
  --en-size: 26px;
  --en-color: #fff;
  --ar-size: 26px;
  --ar-color: #fcd34d;
  --lift: 0px;
}
/* Lift the subtitles above the control bar while it is visible. */
:host-context(.html5-video-player:not(.ytp-autohide)) { --lift: calc(54px * var(--scale)); }
/* Never draw over ads: the video element's time belongs to the ad then. */
:host-context(.ad-showing) .stack { display: none; }

.stack {
  position: absolute;
  left: 0; right: 0;
  bottom: calc(var(--bottom) + var(--lift));
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: calc(6px * var(--scale));
  transition: bottom 160ms ease;
  font-family: "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
}
.line {
  pointer-events: auto;
  max-width: 88%;
  box-sizing: border-box;
  padding: calc(3px * var(--scale)) calc(12px * var(--scale));
  border-radius: calc(8px * var(--scale));
  background: rgba(8, 10, 14, var(--bg));
  text-align: center;
  line-height: 1.35;
  text-shadow: 0 1px 2px rgba(0,0,0,.9), 0 0 6px rgba(0,0,0,.4);
  user-select: text;
  cursor: default;
  -webkit-box-decoration-break: clone;
}
.line[hidden], .line:empty { display: none; }
.en {
  color: var(--en-color);
  font-size: calc(var(--en-size) * var(--scale));
  font-weight: 500;
  letter-spacing: 0.005em;
}
.ar {
  color: var(--ar-color);
  font-size: calc(var(--ar-size) * var(--scale));
  font-family: "Segoe UI", "Noto Naskh Arabic", "Noto Sans Arabic", Tahoma, "Arabic Typesetting", sans-serif;
  font-weight: 500;
  line-height: 1.6;
  unicode-bidi: isolate;   /* direction comes from the dir attribute (the translation language's) */
}
.ar.pending { opacity: 0.45; min-width: 2em; }
.ar.err {
  font-size: calc(13px * var(--scale) + 2px);
  font-family: "Segoe UI", Roboto, Arial, sans-serif;
  color: #fecaca;
  cursor: pointer;
  border: 1px solid rgba(248, 113, 113, 0.5);
}
.ar.err:hover { background: rgba(60, 12, 12, 0.85); }
.w {
  border-radius: 4px;
  padding: 0 1px;
  cursor: pointer;
  transition: background-color 90ms ease, color 90ms ease;
}
.w:hover { background: rgba(20, 184, 166, 0.35); }
.w.selected { background: rgba(20, 184, 166, 0.85); color: #fff; }

/* Saved words in subtitles: each status has its own color (settings → popup). To Learn is also underlined,
   so it stays recognizable without color (color blindness, or colors switched off). */
.w.s-learning { text-decoration: underline 2px; text-underline-offset: 0.18em; }
:host(.status-colors) .w.s-learning { color: var(--c-learning); }
:host(.status-colors) .w.s-known { color: var(--c-known); }
:host(.status-colors) .w.s-ignored { color: var(--c-ignored); }
:host(.status-colors) .w.selected { color: #fff; }

/* ---- Word card ---- */
.card {
  position: absolute;
  bottom: calc(100% + 10px);   /* just above the subtitle lines, follows the lift */
  z-index: 2;
  pointer-events: auto;
  width: min(390px, calc(100% - 16px));
  box-sizing: border-box;
  padding: 12px 14px 10px;
  border-radius: 14px;
  background: rgba(20, 23, 30, 0.97);
  border: 1px solid rgba(255, 255, 255, 0.09);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
  color: #e7e9ee;
  font: 13px/1.45 "Segoe UI", Roboto, Arial, sans-serif;
  display: flex;
  flex-direction: column;
  gap: 8px;
  animation: card-in 120ms ease;
}
.card[hidden] { display: none; }
@keyframes card-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
.card-head { display: flex; align-items: baseline; gap: 8px; }
.card-word { font-size: 20px; font-weight: 700; color: #fff; }
.card-phon { color: #9aa3b2; font-size: 13px; flex: 1; }
.card button { font: inherit; cursor: pointer; }
.icon { background: none; border: 0; color: #c9ced8; font-size: 16px; padding: 2px 4px; border-radius: 6px; line-height: 1; }
.icon:hover { background: rgba(255,255,255,0.08); color: #fff; }
.icon.close { font-size: 20px; }
.card-ar {
  font-family: "Segoe UI", "Noto Naskh Arabic", "Noto Sans Arabic", Tahoma, sans-serif;
  font-size: 22px; line-height: 1.5; color: #fcd34d; font-weight: 600;
}
.card-ar.pending { opacity: .5; }
.card-ar.err { font-size: 12.5px; color: #fecaca; font-weight: 400; font-family: "Segoe UI", Roboto, Arial, sans-serif; }
.card-def { color: #c3c9d4; font-size: 12.5px; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.card-def:empty { display: none; }
.pos { color: #2dd4bf; font-style: italic; margin-inline-end: 2px; }
.pos-ar { color: #2dd4bf; margin-inline-end: 6px; font-family: "Segoe UI", Tahoma, "Noto Sans Arabic", sans-serif; }
.pos-ar::after { content: ' ·'; }
.card-status { font-size: 11.5px; color: #9aa3b2; }
.card-status.saved { color: #2dd4bf; font-weight: 600; }
.card-status.err { color: #fecaca; }
.card-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.act {
  flex: 1 1 auto; border-radius: 9px; padding: 6px 7px; font-size: 12.5px; font-weight: 600;
  background: #1f242e; color: #e7e9ee; border: 1px solid #323846; white-space: nowrap;
}
.act:hover { background: #283040; }
.act-learning.active { background: #b45309; border-color: #f59e0b; color: #fff; }
.act-known.active { background: #0f766e; border-color: #14b8a6; color: #fff; }
.act-ignored.active { background: #3f3f46; border-color: #71717a; color: #fff; }
.kbd { margin-inline-start: 6px; font-size: 10.5px; padding: 0 5px; border-radius: 4px; border: 1px solid rgba(255,255,255,.25); opacity: .8; }
.link { align-self: flex-end; background: none; border: 0; color: #2dd4bf; font-size: 12.5px; padding: 0; }
.link:hover { text-decoration: underline; }
.card-foot { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
.card-foot .link { align-self: auto; }
.link.danger { color: #fca5a5; }
.link.inline { font-size: inherit; font-weight: 600; }

.status {
  position: absolute;
  top: calc(14px * var(--scale));
  left: calc(14px * var(--scale));
  max-width: 60%;
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(8, 10, 14, 0.82);
  color: #e6f4f1;
  font: 500 13px/1.3 "Segoe UI", Roboto, Arial, sans-serif;
  border: 1px solid rgba(20, 184, 166, 0.55);
  opacity: 0;
  transform: translateY(-4px);
  transition: opacity 200ms ease, transform 200ms ease;
}
.status.show { opacity: 1; transform: none; }
.status b { color: #2dd4bf; font-weight: 700; margin-inline-end: 6px; }
`;
