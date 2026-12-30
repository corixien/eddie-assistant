/** Echte Seiten liegen als eigene Ansicht über der Oberfläche; hier wird nur ausgemessen, wo sie hingehören. */
import { useCallback, useEffect, useRef } from 'react';

export interface PageRect {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

/**
 * Meldet die Fläche, sobald sich etwas ändert. `covered`: gerade liegt etwas anderes dort, die Seite soll weg.
 * `leave`: die Ansicht ist zu, die Seite darf nicht über der nächsten liegen bleiben.
 */
export function usePageArea(covered: boolean, report: (rect: PageRect) => void, leave: () => void) {
  const area = useRef<HTMLDivElement>(null);
  const last = useRef('');
  const now = useRef({ covered, report, leave });
  now.current = { covered, report, leave };
  const measure = useCallback(() => {
    const el = area.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    // ein Dialog liegt in der Oberfläche: die Seite würde ihn verdecken
    const dialog = !!document.querySelector('dialog[open], .sheet-back');
    const next = { x: r.left, y: r.top, width: r.width, height: r.height, visible: !now.current.covered && !dialog };
    const key = JSON.stringify(next);
    if (key === last.current) return;
    last.current = key;
    now.current.report(next);
  }, []);
  useEffect(() => {
    const resize = new ResizeObserver(measure);
    if (area.current) resize.observe(area.current);
    const changes = new MutationObserver(measure);
    changes.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'], childList: true });
    addEventListener('resize', measure);
    // während die Ansicht noch hereingleitet, liegt die Fläche versetzt
    document.addEventListener('animationend', measure, true);
    return () => {
      resize.disconnect();
      changes.disconnect();
      removeEventListener('resize', measure);
      document.removeEventListener('animationend', measure, true);
      last.current = '';
      now.current.leave();
    };
  }, [measure]);
  useEffect(measure);
  return area;
}
