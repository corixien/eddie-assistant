/** „Claude Code“ auf diesem PC: prüfen und einstellen, ohne Eddies Gedächtnis. Dazu der Umschalter zwischen den drei Wegen. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { app, errorText, useApprovals, useEvent, when } from './api.ts';
import { Approvals, Composer, Empty, Icon, IconButton, Messages } from './ui.tsx';
import type { LocalView } from '../main/local-claude.ts';

export type Who = 'eddie' | 'local';

const CHANGED = 'eddie:who';
const chosen = (): Who => (localStorage.getItem('chat.who') === 'local' ? 'local' : 'eddie');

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

export function WhoSwitch({ who, onChange }: { who: Who; onChange(who: Who): void }) {
  return (
    <div className="seg" role="tablist" aria-label="Wer antwortet">
      <button role="tab" aria-selected={who === 'eddie'} onClick={() => onChange('eddie')}>
        Eddie
      </button>
      <button role="tab" aria-selected={who === 'local'} onClick={() => onChange('local')}>
        Claude Code
      </button>
      <button role="tab" aria-selected={false} title="claude.ai in einem eigenen Fenster (Strg+Alt+F)" onClick={() => void app('quick.show')}>
        Fragen
      </button>
    </div>
  );
}

export function LocalChat() {
  const approvals = useApprovals();
  const [view, setView] = useState<LocalView | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const load = useCallback(() => void app<LocalView>('local.state').then(setView), []);
  useEffect(() => {
    load();
    // nach einer Pause beginnt eine neue Frage: beim Wiederkommen neu fragen
    addEventListener('focus', load);
    return () => removeEventListener('focus', load);
  }, [load]);
  useEvent('dock.open', load);
  useEvent('local.view', setView);

  const send = async (text: string) => {
    setNote(null);
    app('local.send', { text }).catch((e) => setNote(errorText(e)));
    return true;
  };
  const history = () => {
    const el = menu.current!;
    if (el.matches(':popover-open')) return el.hidePopover();
    const r = button.current!.getBoundingClientRect();
    el.style.left = `${Math.max(8, r.left)}px`;
    el.style.top = `${r.bottom + 6}px`;
    el.showPopover();
  };
  const toClaude = async () => {
    setNote('Wird an Claude übergeben …');
    const moved = await app<boolean>('local.claude');
    setNote(moved ? 'Das Gespräch läuft jetzt in Claude weiter.' : 'Die Übergabe ging nicht. In Claude liegt das Gespräch als neuer Chat bereit, noch nicht abgeschickt.');
  };

  const chat = view?.chat ?? null;
  return (
    <>
      <div className="local-bar">
        <button ref={button} className="ob-btn" data-size="sm" data-variant="ghost" aria-haspopup="menu" disabled={!view?.history.length} onClick={history}>
          <Icon name="clock" />
          Verlauf
        </button>
        <div ref={menu} popover="auto" className="ob-menu local-history" role="menu">
          {view?.history.map((entry) => (
            <div key={entry.id} className="local-entry">
              <button
                type="button"
                className="ob-menu-item"
                role="menuitem"
                disabled={view.busy}
                onClick={() => {
                  menu.current!.hidePopover();
                  setNote(null);
                  void app('local.open', { id: entry.id });
                }}
              >
                <span className="grow">{entry.title}</span>
                <span className="ob-muted small ob-num">{when(entry.updated)}</span>
              </button>
              <IconButton icon="trash" label="Aus dem Verlauf löschen" onClick={() => void app('local.remove', { id: entry.id })} />
            </div>
          ))}
        </div>
        <span className="grow" />
        <IconButton icon="monitor" label={view?.pc ? 'PC bedienen ist an' : 'PC bedienen erlauben'} pressed={view?.pc} disabled={view?.busy} onClick={() => void app('local.pc', { on: !view?.pc })} />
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
      <Approvals list={approvals.filter((a) => a.local)} />
      {note && <p className="note">{note}</p>}
      <Composer busy={!!view?.busy} placeholder="Auftrag für diesen PC" autoFocus claude onStop={() => void app('local.stop')} onSend={send} />
    </>
  );
}
