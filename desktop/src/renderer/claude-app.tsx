/** „Eddie in der Claude-App“: ein Schalter, der Stand und, falls nötig, der eine Befehl zum Einrichten. */
import { useEffect, useState } from 'react';
import { app, call, errorText, onPhone, useServer } from './api.ts';
import { Toggle } from './devices.tsx';
import { Icon } from './ui.tsx';
import type { ClaudeAppStatus } from '../../../server/src/claude-app.ts';

const LABEL = { off: '', starting: 'Wird gestartet …', running: 'Läuft. In der Claude-App: Code, dann diesen Rechner wählen.', setup: 'Einmal einrichten', error: 'Startet nicht' } as const;

export function ClaudeApp({ enabled, local, onChange }: { enabled: boolean; local: boolean; onChange(on: boolean): void }) {
  const status = useServer<ClaudeAppStatus>('claudeApp.status', undefined, ['settings']);
  const [note, setNote] = useState<string | null>(null);
  const state = status.data?.state ?? 'off';
  // der Stand ändert sich von selbst: nachsehen, solange es eingeschaltet ist
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => void status.reload(), state === 'starting' ? 2000 : 8000);
    return () => clearInterval(timer);
  }, [enabled, state, status.reload]);

  const retry = () => void call('claudeApp.retry').then(() => status.reload(), (e) => setNote(errorText(e)));
  return (
    <section className="ob-card form">
      <h3>Claude-App</h3>
      <Toggle
        label="Eddie in der Claude-App"
        hint="Schreib in der Claude-App oder auf claude.ai mit Eddie, auf jedem Gerät. Er hat dort sein Gedächtnis; Dateien und Befehle sind gesperrt."
        checked={enabled}
        onChange={onChange}
      />
      {enabled && state !== 'off' && (
        <p className={`small ${state === 'error' ? 'danger-text' : 'ob-muted'}`} role="status">
          {LABEL[state]}
          {status.data?.detail && ` · ${status.data.detail}`}
        </p>
      )}
      {enabled && state === 'setup' && (
        <>
          <p className="small ob-muted">
            Melde dich in einem Terminal mit deinem Claude-Konto an, bestätige den Ordner und „Remote Control“, dann mit Strg+C beenden und hier erneut versuchen.
          </p>
          <pre className="command">{status.data?.command}</pre>
          <div className="row">
            {local && !onPhone() && (
              <button className="ob-btn" data-size="sm" data-variant="primary" onClick={() => void app('claudeApp.setup').catch((e) => setNote(errorText(e)))}>
                Terminal öffnen
              </button>
            )}
            <button className="ob-btn" data-size="sm" onClick={() => void navigator.clipboard.writeText(status.data?.command ?? '').then(() => setNote('Kopiert.'))}>
              <Icon name="copy" />
              Befehl kopieren
            </button>
            <button className="ob-btn" data-size="sm" onClick={retry}>
              Erneut versuchen
            </button>
          </div>
        </>
      )}
      {enabled && state === 'error' && (
        <div className="row">
          <button className="ob-btn" data-size="sm" onClick={retry}>
            Erneut versuchen
          </button>
        </div>
      )}
      {(note || status.error) && <p className="small ob-muted">{note ?? status.error}</p>}
    </section>
  );
}
