/** Der Chat im Dock und das kleine Fenster für Rückfragen. */
import { useEffect, useState } from 'react';
import { app, errorText, useApprovals, useAppState, useChat, useEvent } from './api.ts';
import { Approvals, Composer, Eddie, Empty, Icon, IconButton, Messages } from './ui.tsx';

/** Der Chat im Dock; die Figur in der Kopfzeile zeichnet der Dock selbst. */
export function ChatPanel() {
  const [who, setWho] = useState<'eddie' | 'local'>('eddie');
  useEvent('attach', () => setWho('eddie'));
  const state = useAppState();
  const chat = useChat();
  const approvals = useApprovals();

  return (
    <div className="panel">
      <header className="popup-head panel-head">
        <div className="seg" role="tablist" aria-label="Wer antwortet">
          <button role="tab" aria-selected={who === 'eddie'} onClick={() => setWho('eddie')}>
            Eddie
          </button>
          <button role="tab" aria-selected={who === 'local'} onClick={() => setWho('local')}>
            Lokal Claude
          </button>
        </div>
        <span className="grow" />
        <IconButton icon="pin" label={state?.pinned ? 'Nicht mehr anheften' : 'Anheften'} pressed={state?.pinned} onClick={() => void app('set', { pinned: !state?.pinned })} />
        <IconButton icon="expand" label="Große App" onClick={() => void app('app.open', { view: 'chat' })} />
        <IconButton icon="close" label="Schließen" onClick={() => void app('chat.close')} />
      </header>
      {who === 'eddie' ? (
        <>
          {state?.mode === 'unset' && (
            <div className="banner">
              Noch nicht verbunden.
              <button className="ob-btn" data-size="sm" onClick={() => void app('app.open')}>
                Einrichten
              </button>
            </div>
          )}
          {state && state.mode !== 'unset' && state.connection !== 'online' && <div className="banner">{state.connection === 'rejected' ? 'Der Server kennt diesen PC nicht mehr.' : 'Verbinde mit Eddie …'}</div>}
          <Messages {...chat} empty={<Empty title="Was steht an?" examples={['Was ist heute wichtig?', 'Erinnere mich um 18 Uhr an Latein', 'Merk dir etwas']} onExample={(t) => void chat.send(t)} />} />
          <Approvals list={approvals} />
          {chat.error && <p className="note danger">{chat.error}</p>}
          <Composer onSend={chat.send} onStop={chat.stop} busy={chat.busy} autoFocus attach />
        </>
      ) : (
        <LocalChat />
      )}
    </div>
  );
}

function LocalChat() {
  const approvals = useApprovals();
  const [messages, setMessages] = useState<{ id: number; role: 'user' | 'eddie' | 'system'; text: string; ts: number }[]>([]);
  const [busy, setBusy] = useState(false);
  const [activity, setActivity] = useState<string | null>(null);
  const add = (role: 'user' | 'eddie' | 'system', text: string) => setMessages((list) => [...list, { id: list.length + 1, role, text, ts: Date.now() }]);
  useEvent('local.text', (t) => add('eddie', t));
  useEvent('local.activity', setActivity);
  useEvent('local.busy', (b) => {
    setBusy(b);
    if (!b) setActivity(null);
  });

  return (
    <>
      <div className="banner quiet">
        <Icon name="monitor" />
        Nur dieser PC, ohne Gedächtnis.
      </div>
      <Messages messages={messages} streaming="" activity={activity} busy={busy} empty={<Empty title="Was soll ich am PC tun?">Claude bedient Maus und Tastatur und fragt vor jeder Änderung.</Empty>} />
      <Approvals list={approvals.filter((a) => a.local)} />
      <Composer
        busy={busy}
        placeholder="Auftrag für diesen PC"
        onStop={() => void app('local.stop')}
        onSend={async (text) => {
          add('user', text);
          app('local.send', { text }).catch((e) => add('system', errorText(e)));
          return true;
        }}
      />
    </>
  );
}

export function ApprovePopup() {
  const approvals = useApprovals();
  useEffect(() => {
    if (!approvals.length) void app('approve.close');
  }, [approvals.length]);
  return (
    <div className="popup">
      <header className="popup-head drag">
        <Eddie size={24} />
        <strong>Eddie fragt</strong>
        <span className="grow" />
        <IconButton icon="close" label="Später" onClick={() => void app('approve.close')} />
      </header>
      <div className="popup-scroll">
        <Approvals list={approvals} />
      </div>
    </div>
  );
}

