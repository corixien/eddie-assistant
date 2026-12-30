/** „Claude Code“ auf diesem PC: prüfen und einstellen, ohne Eddies Gedächtnis. Dazu der Umschalter zwischen den drei Wegen. */
import { useCallback, useEffect, useState } from 'react';
import { app, errorText, useApprovals, useEvent, when } from './api.ts';
import { Approvals, Composer, Empty, Icon, IconButton, Messages } from './ui.tsx';
import type { LocalView } from '../main/local-claude.ts';

export type Who = 'eddie' | 'local' | 'quick';

const CHANGED = 'eddie:who';
const chosen = (): Who => {
  const kept = localStorage.getItem('chat.who');
  return kept === 'local' || kept === 'quick' ? kept : 'eddie';
};

/** Wer antwortet: die Wahl bleibt, im Dock wie in der großen App. */
export function useWho(): [Who, (who: Who) => void] {
  const [who, set] = useState<Who>(chosen);
  useEffect(() => {
    // gewechselt wird an mehreren Stellen: im selben Fenster (Reiter, Kurzbefehl) und im anderen (große App)
    const sync = () => set(chosen());
    addEventListener(CHANGED, sync);
    addEventListener('storage', sync);
    return () => {
      removeEventListener(CHANGED, sync);
      removeEventListener('storage', sync);
    };
  }, []);
  const choose = useCallback((next: Who) => {
    localStorage.setItem('chat.who', next);
    dispatchEvent(new Event(CHANGED));
  }, []);
  return [who, choose];
}

/** `inApp`: „Fragen“ soll in der Claude-App aufgehen, dann wechselt hier nichts. */
export function WhoSwitch({ who, inApp, onChange }: { who: Who; inApp?: boolean; onChange(who: Who): void }) {
  return (
    <div className="seg" role="tablist" aria-label="Wer antwortet">
      <button role="tab" aria-selected={who === 'eddie'} onClick={() => onChange('eddie')}>
        Eddie
      </button>
      <button role="tab" aria-selected={who === 'local'} onClick={() => onChange('local')}>
        Claude Code
      </button>
      <button role="tab" aria-selected={who === 'quick'} title="claude.ai (Strg+Alt+F)" onClick={() => (inApp ? void app('quick.show') : onChange('quick'))}>
        Fragen
      </button>
    </div>
  );
}

export function LocalChat() {
  const approvals = useApprovals();
  const [view, setView] = useState<LocalView | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // der Verlauf ist eine eigene Seite an Stelle des Gesprächs
  const [listing, setListing] = useState(false);
  const load = useCallback(() => void app<LocalView>('local.state').then(setView), []);
  useEffect(() => {
    load();
    // nach einer Pause beginnt eine neue Frage: beim Wiederkommen neu fragen
    addEventListener('focus', load);
    return () => removeEventListener('focus', load);
  }, [load]);
  useEvent('dock.open', () => {
    setListing(false);
    load();
  });
  useEvent('local.view', setView);
  const asking = approvals.length > 0;
  // eine Rückfrage gehört zum Gespräch: dorthin zurück
  useEffect(() => void (asking && setListing(false)), [asking]);
  useEffect(() => {
    if (!listing) return;
    // Esc geht erst zurück, statt gleich den ganzen Chat zu schließen
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && (e.preventDefault(), setListing(false));
    addEventListener('keydown', onKey, true);
    return () => removeEventListener('keydown', onKey, true);
  }, [listing]);

  const send = async (text: string) => {
    setNote(null);
    app('local.send', { text }).catch((e) => setNote(errorText(e)));
    return true;
  };
  const toClaude = async () => {
    setNote('Wird an Claude übergeben …');
    const moved = await app<boolean>('local.claude');
    setNote(moved ? 'Das Gespräch läuft jetzt in Claude weiter.' : 'Die Übergabe ging nicht. In Claude liegt das Gespräch als neuer Chat bereit, noch nicht abgeschickt.');
  };

  const chat = view?.chat ?? null;
  if (listing)
    return (
      <div className="history">
        <div className="local-bar">
          <IconButton icon="back" label="Zurück zum Gespräch" onClick={() => setListing(false)} />
          <h2>Verlauf</h2>
        </div>
        <ul className="history-list">
          {view?.history.map((entry) => (
            <li key={entry.id} className="history-entry" data-current={entry.id === chat?.id || undefined}>
              <button
                type="button"
                className="history-open"
                disabled={view.busy}
                onClick={() => {
                  setNote(null);
                  setListing(false);
                  void app('local.open', { id: entry.id });
                }}
              >
                <span className="history-title">{entry.title}</span>
                <span className="ob-muted small ob-num">{when(entry.updated)}</span>
              </button>
              <IconButton icon="trash" label="Aus dem Verlauf löschen" onClick={() => void app('local.remove', { id: entry.id })} />
            </li>
          ))}
        </ul>
        {!view?.history.length && <p className="history-none ob-muted">Noch nichts im Verlauf.</p>}
      </div>
    );
  return (
    <>
      <div className="local-bar">
        <IconButton icon="clock" label="Verlauf" disabled={!view?.history.length} onClick={() => setListing(true)} />
        <button
          type="button"
          role="switch"
          className="pc-switch"
          aria-checked={!!view?.pc}
          title={view?.pc ? 'An: Claude Code darf Maus und Tastatur bedienen und fragt vor jeder Aktion' : 'Aus: Maus und Tastatur freigeben'}
          disabled={view?.busy}
          onClick={() => void app('local.pc', { on: !view?.pc })}
        >
          <Icon name={view?.pc ? 'trackpad' : 'monitor'} />
          <span>PC bedienen</span>
          <i aria-hidden="true" />
        </button>
        <span className="grow" />
        <IconButton
          icon="plus"
          label="Neue Frage"
          disabled={!chat || view?.busy}
          onClick={() => {
            setNote(null);
            void app('local.new');
          }}
        />
        <button className="ob-btn" data-size="sm" title="Dieses Gespräch in Claude Desktop weiterführen" disabled={!chat?.session || view?.busy} onClick={() => void toClaude()}>
          In Claude
          <Icon name="arrow" />
        </button>
      </div>
      <Messages
        messages={chat?.messages ?? []}
        streaming={view?.streaming ?? ''}
        activity={view?.activity ?? null}
        busy={!!view?.busy}
        loading={!view}
        thinking={<Icon name="terminal" />}
        empty={
          <Empty
            mark={
              <span className="code-mark">
                <Icon name="terminal" />
              </span>
            }
            title="Was soll ich am PC tun?"
            examples={['Wie voll sind meine Laufwerke?', 'Was startet mit Windows?']} onExample={(t) => void send(t)}>
            {view?.pc ? 'Maus und Tastatur sind an. Claude Code fragt vor jeder Aktion.' : 'Claude Code sieht nach und fragt, bevor sich etwas ändert.'}
          </Empty>
        }
      />
      <Approvals list={approvals} />
      {note && <p className="note">{note}</p>}
      <Composer busy={!!view?.busy} placeholder="Auftrag für diesen PC" autoFocus claude onStop={() => void app('local.stop')} onSend={send} />
    </>
  );
}
