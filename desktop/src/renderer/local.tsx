/** „Lokal Claude“: die schnelle Frage zwischendurch, auf diesem PC und ohne Eddies Gedächtnis. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { app, errorText, useApprovals, useEvent, when } from './api.ts';
import { Approvals, Composer, Empty, Icon, IconButton, Messages } from './ui.tsx';
import type { LocalView } from '../main/local-claude.ts';

export type Who = 'eddie' | 'local';

/** Wer antwortet: die Wahl bleibt, im Dock wie in der großen App. */
export function useWho(): [Who, (who: Who) => void] {
  const [who, set] = useState<Who>(() => (localStorage.getItem('chat.who') === 'local' ? 'local' : 'eddie'));
  const choose = useCallback((next: Who) => {
    localStorage.setItem('chat.who', next);
    set(next);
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
        Lokal Claude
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
        empty={
          view?.pc ? (
            <Empty title="Was soll ich am PC tun?">Claude bedient Maus und Tastatur und fragt vor jeder Änderung.</Empty>
          ) : (
            <Empty title="Kurze Frage?" examples={['Was kostet das Deutschlandticket?', 'Wie spät ist es in Tokio?']} onExample={(t) => void send(t)}>
              Ohne Gedächtnis und ohne Vorgeschichte.
            </Empty>
          )
        }
      />
      <Approvals list={approvals.filter((a) => a.local)} />
      {note && <p className="note">{note}</p>}
      <Composer busy={!!view?.busy} placeholder={view?.pc ? 'Auftrag für diesen PC' : 'Schnelle Frage'} autoFocus claude onStop={() => void app('local.stop')} onSend={send} />
    </>
  );
}
