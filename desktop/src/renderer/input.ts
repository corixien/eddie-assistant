/**
 * Was Browser und Remote Control gemeinsam brauchen: eine Tastatur, die auch auf Handytastaturen richtig
 * mitschreibt, Vergrößern mit zwei Fingern, Nachgleiten und Vollbild.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { app, onPhone, useEvent } from './api.ts';

export const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

/** Füllzeichen im unsichtbaren Feld: nur so meldet eine Handytastatur auch das Löschen. */
const PAD = '_'.repeat(40);

export interface Typing {
  /** so viele Zeichen löschen, dann diesen Text schreiben */
  edit(remove: number, text: string, pasted: boolean): void;
  key(name: string): void;
  /** Name der Taste, wenn sie als Taste (nicht als Text) weitergehen soll */
  named(event: React.KeyboardEvent): string | null;
}

/**
 * Ein unsichtbares Feld, dessen Änderungen weitergereicht werden. Verglichen wird immer mit dem Stand davor:
 * so kommen auch Autokorrektur, Wischeingabe und Vorschläge richtig an.
 */
export function useKeyboard(typing: Typing) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const last = useRef(PAD);
  const [open, setOpen] = useState(false);
  const handlers = useRef(typing);
  handlers.current = typing;

  const reset = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.value = PAD;
    last.current = PAD;
    el.setSelectionRange(PAD.length, PAD.length);
  }, []);

  const show = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    if (document.activeElement !== el) el.focus({ preventScroll: true });
    // am Handy öffnet die Tastatur sonst nur direkt aus einer Berührung
    if (onPhone()) void app('native.keyboard', { show: true });
  }, []);

  const hide = useCallback(() => {
    ref.current?.blur();
    if (onPhone()) void app('native.keyboard', { show: false });
  }, []);

  const props = {
    ref,
    className: 'keys',
    autoComplete: 'off',
    autoCapitalize: 'off',
    autoCorrect: 'off',
    spellCheck: false,
    defaultValue: PAD,
    onFocus: () => {
      reset();
      setOpen(true);
    },
    onBlur: () => setOpen(false),
    onInput: (e: React.FormEvent<HTMLTextAreaElement>) => {
      const value = e.currentTarget.value;
      const before = last.current;
      let same = 0;
      while (same < before.length && same < value.length && before[same] === value[same]) same++;
      last.current = value;
      const lines = value.slice(same).split('\n');
      lines.forEach((line, i) => {
        if (i) handlers.current.key('Enter');
        const remove = i ? 0 : before.length - same;
        if (remove || line) handlers.current.edit(remove, line, false);
      });
      // neu anfangen, aber nie mitten in einem Wort, das die Tastatur noch zusammensetzt
      if (!(e.nativeEvent as InputEvent).isComposing && (value.length < 10 || value.length > 300 || lines.length > 1)) reset();
    },
    onPaste: (e: React.ClipboardEvent) => {
      e.preventDefault();
      const text = e.clipboardData.getData('text');
      if (text) handlers.current.edit(0, text, true);
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      const name = handlers.current.named(e);
      if (!name) return;
      e.preventDefault();
      handlers.current.key(name);
      reset();
    },
  };

  return { props, open, show, hide };
}

export interface Zoom {
  k: number;
  x: number;
  y: number;
}

export const NO_ZOOM: Zoom = { k: 1, x: 0, y: 0 };

/** Vergrößert so, dass der Punkt unter den Fingern unter den Fingern bleibt; das Bild verlässt die Fläche nicht. */
export function pinched(start: Zoom, from: { x: number; y: number }, to: { x: number; y: number }, ratio: number, box: DOMRect, max = 5): Zoom {
  const k = clamp(start.k * ratio, 1, max);
  const px = (from.x - box.left - start.x) / start.k;
  const py = (from.y - box.top - start.y) / start.k;
  return bounded({ k, x: to.x - box.left - px * k, y: to.y - box.top - py * k }, box.width, box.height);
}

export function bounded(zoom: Zoom, width: number, height: number): Zoom {
  return { k: zoom.k, x: clamp(zoom.x, width * (1 - zoom.k), 0), y: clamp(zoom.y, height * (1 - zoom.k), 0) };
}

/** Nachgleiten nach dem Loslassen: `step` bekommt, wie weit es in diesem Bild noch weitergeht. */
export function glide(vx: number, vy: number, step: (dx: number, dy: number) => void): () => void {
  let frame = 0;
  let last = performance.now();
  const tick = (now: number) => {
    const dt = Math.min(now - last, 40);
    last = now;
    const slow = Math.exp(-dt / 260);
    vx *= slow;
    vy *= slow;
    if (Math.hypot(vx, vy) < 0.05) return;
    step(vx * dt, vy * dt);
    frame = requestAnimationFrame(tick);
  };
  if (Math.hypot(vx, vy) > 0.25) frame = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(frame);
}

/** Geschwindigkeit der letzten Bewegungen, in Pixeln je Millisekunde. */
export function velocity(trail: { x: number; y: number; t: number }[]): { vx: number; vy: number } {
  const now = performance.now();
  const recent = trail.filter((p) => now - p.t < 100);
  const first = recent[0];
  const end = recent.at(-1);
  if (!first || !end || end.t - first.t < 12) return { vx: 0, vy: 0 };
  return { vx: (end.x - first.x) / (end.t - first.t), vy: (end.y - first.y) / (end.t - first.t) };
}

export function useSize(ref: RefObject<HTMLElement | null>, active: unknown) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => el.clientWidth > 0 && setSize({ width: el.clientWidth, height: el.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, [ref, active]);
  return size;
}

/** Vollbild: am PC das des Fensters, am Handy ohne Leisten der App, auf Wunsch quer. */
export function useFullscreen(ref: RefObject<HTMLElement | null>) {
  const [full, setFull] = useState(false);
  const [landscape, setLandscape] = useState(false);
  const set = useCallback(
    (on: boolean, across = false) => {
      if (onPhone()) {
        setFull(on);
        setLandscape(on && across);
        void app('native.fullscreen', { on, landscape: on && across });
      } else if (on) void ref.current?.requestFullscreen();
      else if (document.fullscreenElement) void document.exitFullscreen();
    },
    [ref],
  );
  useEffect(() => {
    if (onPhone()) return () => void app('native.fullscreen', { on: false, landscape: false });
    const change = () => setFull(document.fullscreenElement === ref.current);
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, [ref]);
  // die Zurück-Taste des Handys verlässt zuerst das Vollbild
  useEvent('exit-fullscreen', () => set(false));
  return { full, landscape, set };
}
