/**
 * Quellen → CLI & MCP: die Befehlsprogramme auf dem Rechner, auf dem Eddie läuft, und seine Verbindungen. Zu jedem
 * kann man ihm sagen, was er damit tun soll; was einen Auftrag hat, steht auch in der Übersicht. Was ein Dienst
 * schon benutzt, ist markiert und wird dort eingestellt, damit nichts doppelt läuft.
 */
import { useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import type { ToolNote, ToolsState } from '../../../shared/extensions.ts';
import { call, errorText, useServer } from './api.ts';
import { Connectors } from './extensions.tsx';
import { Icon, IconButton } from './ui.tsx';

export type ToolRef = Pick<ToolNote, 'kind' | 'name'>;

/** Eine Kachel wie bei den Diensten, für ein Programm. */
function ToolRow({ tool, detail, used, onClick }: { tool: ToolRef; detail: string; used: string[]; onClick(): void }) {
  return (
    <button type="button" className={used.length ? 'source-row ob-section used' : 'source-row ob-section'} onClick={onClick}>
      <span className="source-icon" style={{ '--c': '#97979e' } as CSSProperties}>
        <Icon name="terminal" />
      </span>
      <span className="source-text">
        <strong className="clip">{tool.name}</strong>
        <span className="small clip ob-muted">{used.length ? `benutzt von ${used.join(', ')}` : detail}</span>
      </span>
      {used.length ? (
        <span className="chip ok">
          <Icon name="check" /> in Benutzung
        </span>
      ) : (
        <Icon name="chevron" />
      )}
    </button>
  );
}

export function Tools({ head, open, onOpen, talk, onService }: { head: ReactNode; open: ToolRef | null; onOpen(tool: ToolRef | null): void; talk(text: string): void; onService(name: string): void }) {
  const tools = useServer<ToolsState>('tools.list', undefined, ['settings']);
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState('');
  const programs = tools.data?.programs ?? [];
  const notes = tools.data?.notes ?? [];
  const taskOf = (tool: ToolRef) => notes.find((n) => n.kind === tool.kind && n.name === tool.name)?.task ?? '';
  const usedBy = (tool: ToolRef) => tools.data?.used[`${tool.kind}:${tool.name}`] ?? [];
  const wanted = query.trim().toLowerCase();
  // gesucht wird immer in allen
  const shown = programs
    .filter((p) => (wanted ? `${p.name} ${p.label}`.toLowerCase().includes(wanted) : all || p.main || taskOf({ kind: 'cli', name: p.name }) || usedBy({ kind: 'cli', name: p.name }).length))
    // was schon läuft, steht oben
    .sort((a, b) => Number(!!usedBy({ kind: 'cli', name: b.name }).length) - Number(!!usedBy({ kind: 'cli', name: a.name }).length));
  const rest = programs.filter((p) => !p.main).length;

  return (
    <div className="column wide sources">
      {head}
      <section>
        <h2>Programme</h2>
        <p className="ob-muted small">Auf dem Rechner, auf dem Eddie läuft. Tipp eines an und sag ihm, was er damit tun soll.</p>
        <input className="ob-input" type="search" aria-label="Programm suchen" placeholder="Programm suchen" value={query} onChange={(e) => setQuery(e.target.value)} />
        {tools.error && <p className="note danger">{tools.error}</p>}
        {!tools.data && !tools.error && <p className="ob-muted loading">Sucht …</p>}
        {tools.data && !shown.length && <p className="ob-muted">{wanted ? 'Nichts gefunden.' : 'Keine Programme gefunden.'}</p>}
        <div className="source-grid">
          {shown.map((p) => {
            const tool: ToolRef = { kind: 'cli', name: p.name };
            return <ToolRow key={p.name} tool={tool} detail={taskOf(tool) || p.label || p.path} used={usedBy(tool)} onClick={() => onOpen(tool)} />;
          })}
        </div>
        {!wanted && rest > 0 && (
          <button type="button" className="ob-btn tool-all" data-variant="ghost" data-size="sm" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? 'Nur die üblichen zeigen' : `Alle anzeigen (${rest} weitere)`}
          </button>
        )}
      </section>

      <Connectors taskOf={(name) => taskOf({ kind: 'mcp', name })} usedBy={(name) => usedBy({ kind: 'mcp', name })} onTask={(name) => onOpen({ kind: 'mcp', name })} />

      {open && tools.data && (
        <TaskSheet
          key={`${open.kind}:${open.name}`}
          tool={open}
          detail={open.kind === 'cli' ? (programs.find((p) => p.name === open.name)?.path ?? '') : 'Verbindung (MCP)'}
          current={taskOf(open)}
          used={usedBy(open)}
          onService={onService}
          onClose={() => onOpen(null)}
          saved={() => void tools.reload()}
          talk={talk}
        />
      )}
    </div>
  );
}

/** Was Eddie mit diesem Programm oder dieser Verbindung tun soll. */
function TaskSheet({ tool, detail, current, used, onClose, saved, talk, onService }: { tool: ToolRef; detail: string; current: string; used: string[]; onClose(): void; saved(): void; talk(text: string): void; onService(name: string): void }) {
  const [task, setTask] = useState(current);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && onClose();
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [onClose]);
  const store = async (value: string, then: () => void) => {
    try {
      await call('tools.task', { ...tool, task: value });
      saved();
      then();
    } catch (failure) {
      setError(errorText(failure));
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void store(task.trim(), onClose);
  };
  const what = tool.kind === 'mcp' ? 'der Verbindung' : 'dem Programm';
  return (
    <div className="sheet-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-label={`Auftrag zu ${tool.name}`}>
        <header className="popup-head">
          <strong className="clip">{tool.name}</strong>
          <span className="grow" />
          <IconButton icon="close" label="Schließen" onClick={onClose} />
        </header>
        <form className="tool-task" onSubmit={submit}>
          <p className="ob-muted small tool-path">{detail}</p>
          {!!used.length && (
            <div className="note tool-used">
              <span>Wird schon benutzt. Was Eddie dort tun soll, stellst du beim Dienst ein, damit nichts doppelt läuft.</span>
              <div className="suggestions">
                {used.map((name) => (
                  <button key={name} type="button" className="chip suggest" onClick={() => onService(name)}>
                    Zu {name}
                  </button>
                ))}
              </div>
            </div>
          )}
          <label className="field">
            <span>Was soll Eddie damit machen?</span>
            <textarea className="ob-input" rows={5} maxLength={600} autoFocus value={task} placeholder="z. B. Sag mir in der Zusammenfassung, wenn ein Deploy gescheitert ist." onChange={(e) => setTask(e.target.value)} />
          </label>
          <p className="ob-muted small">Eddie hat das dann immer im Kopf. Soll es in der Zusammenfassung stehen, besprich es mit ihm: Er legt dafür einen Dienst an.</p>
          {error && <p className="note danger">{error}</p>}
          <div className="row tool-buttons">
            {current && (
              <button type="button" className="ob-btn" data-variant="ghost" onClick={() => void store('', onClose)}>
                Streichen
              </button>
            )}
            <span className="grow" />
            <button type="button" className="ob-btn" disabled={!task.trim()} onClick={() => void store(task.trim(), () => talk(`Zu ${what} „${tool.name}“: ${task.trim()}`))}>
              Mit Eddie besprechen
            </button>
            <button className="ob-btn" data-variant="primary" disabled={!task.trim() || task.trim() === current}>
              Speichern
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
