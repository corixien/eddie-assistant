/**
 * „Fragen“ in der Randleiste und in der großen App: eine schmale Leiste, darunter claude.ai. Die Seite selbst legt der
 * Hauptprozess über die frei gehaltene Fläche; solange dort nichts zu sehen ist, steht hier, warum.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { app, useApprovals, useEvent } from './api.ts';
import { Approvals, Icon, IconButton } from './ui.tsx';
import type { QuickState } from '../main/quick.ts';

/** Misst, wo die Seite hingehört, und sagt es dem Hauptprozess, sobald sich etwas ändert. */
function usePageArea(shown: boolean) {
  const area = useRef<HTMLDivElement>(null);
  const last = useRef('');
  const wanted = useRef(shown);
  wanted.current = shown;
  const report = useCallback(() => {
    const el = area.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    // ein Dialog des Fensters läge unter der Seite
    const next = { x: r.left, y: r.top, width: r.width, height: r.height, visible: wanted.current && !document.querySelector('dialog[open]') };
    const key = JSON.stringify(next);
    if (key === last.current) return;
    last.current = key;
    void app('quick.place', next);
  }, []);
  useEffect(() => {
    const resize = new ResizeObserver(report);
    if (area.current) resize.observe(area.current);
    const changes = new MutationObserver(report);
    changes.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'], childList: true });
    addEventListener('resize', report);
    // die Ansicht schiebt sich beim Erscheinen noch ein Stück: danach noch einmal messen
    addEventListener('animationend', report);
    return () => {
      resize.disconnect();
      changes.disconnect();
      removeEventListener('resize', report);
      removeEventListener('animationend', report);
      last.current = '';
      void app('quick.leave');
    };
  }, [report]);
  useEffect(report);
  return area;
}

export function QuickPane({ shown }: { shown: boolean }) {
  const [state, setState] = useState<QuickState | null>(null);
  const [slow, setSlow] = useState(false);
  const approvals = useApprovals();
  const area = usePageArea(shown);
  useEffect(() => void app<QuickState>('quick.state').then(setState), []);
  useEvent('quick.state', setState);
  // „lädt“ erst nach einem Augenblick, damit nichts aufblitzt
  useEffect(() => {
    setSlow(false);
    if (!state?.loading) return;
    const timer = setTimeout(() => setSlow(true), 400);
    return () => clearTimeout(timer);
  }, [state?.loading]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key.toLowerCase() === 'n') (e.preventDefault(), void app('quick.new'));
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="fragen">
      <div className="local-bar">
        <span className={state?.hint ? 'fragen-title hint' : 'fragen-title'} aria-live="polite">
          {state?.hint || 'claude.ai'}
        </span>
        <span className="grow" />
        <IconButton icon="plus" label="Neue Frage (Strg+N)" onClick={() => void app('quick.new')} />
        <IconButton icon="crop" label="Bildschirmausschnitt kopieren" onClick={() => void app('snip.start', { quick: true })} />
        <IconButton icon="external" label="In der Claude-App öffnen" onClick={() => void app('quick.app')} />
      </div>
      <Approvals list={approvals} />
      <div className="fragen-frame">
        <div className="fragen-page" ref={area}>
          {state?.failed ? (
            <div className="empty">
              <h3>claude.ai ist nicht erreichbar</h3>
              <p className="ob-muted">Prüfe deine Internetverbindung.</p>
              <div className="examples">
                <button className="ob-btn" data-variant="primary" onClick={() => void app('quick.retry')}>
                  Nochmal versuchen
                </button>
                <button className="ob-btn" onClick={() => void app('quick.app')}>
                  In der Claude-App öffnen
                </button>
              </div>
            </div>
          ) : slow ? (
            <span className="activity">
              <Icon name="ask" />
              <span className="ob-shimmer">claude.ai lädt</span>
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
