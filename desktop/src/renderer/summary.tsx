/** Die Zusammenfassung über alle Dienste: Karten auf „Heute“ und die Vorschläge zum Antippen, auch im Chat. */
import { useState } from 'react';
import type { Suggestion, SummaryState } from '../../../shared/services.ts';
import { call, errorText, useServer, when } from './api.ts';
import { Icon } from './ui.tsx';

export const useSummary = () => useServer<SummaryState>('summary.get', undefined, ['today']);

/** Ein Tipp schickt den Auftrag an Eddie; vor Senden und Löschen fragt er trotzdem. */
export function Suggestions({ list, after }: { list: Suggestion[]; after?(): void }) {
  const [error, setError] = useState<string | null>(null);
  if (!list.length) return null;
  return (
    <div className="suggestions">
      {list.map((s) => (
        <button
          key={s.id}
          type="button"
          className={s.done ? 'chip suggest done' : 'chip suggest'}
          disabled={s.done}
          title={s.order}
          onClick={() => void call('summary.take', { id: s.id }).then(() => (setError(null), after?.()), (e) => setError(errorText(e)))}
        >
          {s.done && <Icon name="check" />}
          <span>{s.label}</span>
        </button>
      ))}
      {error && <p className="note danger">{error}</p>}
    </div>
  );
}

export function SummaryCards({ state, goChat }: { state: SummaryState | null; goChat(): void }) {
  const summary = state?.summary;
  // was nichts Neues hat, braucht keine eigene Karte
  const quiet = summary?.parts.filter((p) => p.quiet && !p.failed) ?? [];
  return (
    <section>
      <h2>
        Zusammenfassung
        {summary && <span className="ob-muted small"> · {when(summary.at)}</span>}
      </h2>
      {state?.running && <p className="ob-muted loading">Liest deine Dienste …</p>}
      {state && !summary && !state.running && <p className="ob-muted">Noch keine. Tipp oben auf „Zusammenfassen“.</p>}
      <div className="list summary-list">
        {summary?.parts.filter((p) => !quiet.includes(p)).map((part) => (
          <article key={part.id} className={part.failed ? 'summary-card failed' : 'summary-card'}>
            <h3>{part.name}</h3>
            <p>{part.text}</p>
            <Suggestions list={part.suggestions} after={goChat} />
          </article>
        ))}
        {quiet.length > 0 && (
          <article className="summary-card quiet">
            <p>Nichts Neues: {quiet.map((p) => p.name).join(', ')}</p>
          </article>
        )}
      </div>
    </section>
  );
}
