/**
 * Quellen → CLI & MCP: die Befehlsprogramme auf dem Rechner, auf dem Eddie läuft, und seine Verbindungen. Zu jedem
 * kann man ihm sagen, was er damit tun soll; was einen Auftrag hat, steht auch in der Übersicht.
 */
import { useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import type { ToolNote, ToolsState } from '../../../shared/extensions.ts';
import { call, errorText, useServer } from './api.ts';
import { Connectors } from './extensions.tsx';
import { Icon, IconButton } from './ui.tsx';

export type ToolRef = Pick<ToolNote, 'kind' | 'name'>;

/** Eine Kachel wie bei den Quellen, für ein Programm oder eine Verbindung. */
export function ToolRow({ tool, detail, onClick }: { tool: ToolRef; detail: string; onClick(): void }) {
  return (
    <button type="button" className="source-row ob-section" onClick={onClick}>
      <span className="source-icon" style={{ '--c': tool.kind === 'mcp' ? '#f2b01e' : '#97979e' } as CSSProperties}>
        <Icon name={tool.kind === 'mcp' ? 'bot' : 'terminal'} />
      </span>
      <span className="source-text">
        <strong className="clip">{tool.name}</strong>
        <span className="small clip ob-muted">{detail}</span>
      </span>
      <Icon name="chevron" />
    </button>
  );
}

export function Tools({ head, open, onOpen, talk }: { head: ReactNode; open: ToolRef | null; onOpen(tool: ToolRef | null): void; talk(text: string): void }) {
  const tools = useServer<ToolsState>('tools.list', undefined, ['settings']);
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState('');
  const programs = tools.data?.programs ?? [];
  const notes = tools.data?.notes ?? [];
  const taskOf = (tool: ToolRef) => notes.find((n) => n.kind === tool.kind && n.name === tool.name)?.task ?? '';
  const wanted = query.trim().toLowerCase();
  // gesucht wird immer in allen
  const shown = programs.filter((p) => (wanted ? `${p.name} ${p.label}`.toLowerCase().includes(wanted) : all || p.main || taskOf({ kind: 'cli', name: p.name })));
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
            return <ToolRow key={p.name} tool={tool} detail={taskOf(tool) || p.label || p.path} onClick={() => onOpen(tool)} />;
          })}
        </div>
        {!wanted && rest > 0 && (
          <button type="button" className="ob-btn tool-all" data-variant="ghost" data-size="sm" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? 'Nur die üblichen zeigen' : `Alle anzeigen (${rest} weitere)`}
          </button>
        )}
      </section>

      <Connectors taskOf={(name) => taskOf({ kind: 'mcp', name })} onTask={(name) => onOpen({ kind: 'mcp', name })} />

      {open && tools.data && (
        <TaskSheet
          key={`${open.kind}:${open.name}`}
          tool={open}
          detail={open.kind === 'cli' ? (programs.find((p) => p.name === open.name)?.path ?? '') : 'Verbindung (MCP)'}
          current={taskOf(open)}
          onClose={() => onOpen(null)}
          saved={() => void tools.reload()}
          talk={talk}
        />
      )}
    </div>
  );
}

/** Was Eddie mit diesem Programm oder dieser Verbindung tun soll. */
function TaskSheet({ tool, detail, current, onClose, saved, talk }: { tool: ToolRef; detail: string; current: string; onClose(): void; saved(): void; talk(text: string): void }) {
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
          <label className="field">
            <span>Was soll Eddie damit machen?</span>
            <textarea className="ob-input" rows={5} maxLength={600} autoFocus value={task} placeholder="z. B. Sieh jeden Abend nach neuen Nachrichten und sag mir Bescheid." onChange={(e) => setTask(e.target.value)} />
          </label>
          <p className="ob-muted small">Eddie hat das dann immer im Kopf. Soll er regelmäßig nachsehen, besprich es mit ihm: Er legt dafür eine Quelle an.</p>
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
