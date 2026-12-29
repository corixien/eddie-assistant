/** Die Kopfzeile von „Fragen“; darunter liegt claude.ai. Solange dort nichts zu sehen ist, steht hier, warum. */
import { useEffect, useState } from 'react';
import { app, useEvent } from './api.ts';
import { Icon, IconButton } from './ui.tsx';
import type { QuickState } from '../main/quick.ts';

export function Quick() {
  const [state, setState] = useState<QuickState | null>(null);
  const [slow, setSlow] = useState(false);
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
      const key = e.key.toLowerCase();
      if (key === 'escape' || (e.ctrlKey && key === 'w')) (e.preventDefault(), void app('quick.hide'));
      else if (e.ctrlKey && key === 'n') (e.preventDefault(), void app('quick.new'));
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="quick">
      <header className="quick-head drag">
        <span className="quick-mark">
          <Icon name="ask" />
        </span>
        <strong className={state?.hint ? 'quick-title hint' : 'quick-title'} aria-live="polite">
          {state?.hint || 'Fragen'}
        </strong>
        <span className="grow" />
        <IconButton icon="plus" label="Neue Frage (Strg+N)" onClick={() => void app('quick.new')} />
        <IconButton icon="crop" label="Bildschirmausschnitt kopieren" onClick={() => void app('snip.start')} />
        <IconButton icon="external" label="In der Claude-App öffnen" onClick={() => void app('quick.app')} />
        <IconButton icon="pin" label={state?.pinned ? 'Nicht mehr im Vordergrund halten' : 'Im Vordergrund halten'} pressed={!!state?.pinned} onClick={() => void app('quick.pin')} />
        <IconButton icon="close" label="Schließen (Strg+W)" onClick={() => void app('quick.hide')} />
      </header>
      <div className="quick-body">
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
  );
}
