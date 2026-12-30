/** Der Chat im Dock und das kleine Fenster für Rückfragen. */
import { useEffect } from 'react';
import { app, useApprovals, useAppState, useChat, useEvent } from './api.ts';
import { LocalChat, useWho, WhoSwitch } from './local.tsx';
import { QuickPane } from './quick.tsx';
import { Approvals, Composer, Eddie, Empty, IconButton, Messages } from './ui.tsx';

/** Der Chat im Dock; die Figur in der Kopfzeile zeichnet der Dock selbst. `shown`: Er ist offen und steht still. */
export function ChatPanel({ shown }: { shown: boolean }) {
  const [chosen, setWho] = useWho();
  useEvent('attach', () => setWho('eddie'));
  const state = useAppState();
  const who = chosen === 'quick' && state?.quickInApp ? 'eddie' : chosen;
  const chat = useChat();
  const approvals = useApprovals();

  return (
    <div className="panel">
      <header className="popup-head panel-head">
        <WhoSwitch who={who} inApp={state?.quickInApp} onChange={setWho} />
        <span className="grow" />
        <IconButton icon="pin" label={state?.pinned ? 'Nicht mehr anheften' : 'Anheften'} pressed={state?.pinned} onClick={() => void app('set', { pinned: !state?.pinned })} />
        <IconButton icon="expand" label="Große App" onClick={() => void app('app.open', { view: 'chat' })} />
        <IconButton icon="close" label="Schließen" onClick={() => void app('chat.close')} />
      </header>
      {who === 'quick' ? (
        <QuickPane shown={shown} />
      ) : who === 'eddie' ? (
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
          <Composer onSend={chat.send} onStop={chat.stop} busy={chat.busy} autoFocus attach claude commands />
        </>
      ) : (
        <LocalChat />
      )}
    </div>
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

