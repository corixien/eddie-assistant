/** Die drei kleinen Fenster: Figur am Rand, Chat-Popup, Rückfrage. */
import { useEffect, useRef, useState } from 'react';
import { app, call, errorText, useApprovals, useAppState, useChat, useEvent } from './api.ts';
import { Approvals, Composer, Eddie, Empty, Icon, IconButton, Messages, type Mood } from './ui.tsx';

export function Dock() {
  const approvals = useApprovals();
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState(false);
  const [edge, setEdge] = useState<'left' | 'right'>('right');
  const [unread, setUnread] = useState(false);
  const state = useAppState();
  const press = useRef<{ x: number; y: number; dragging: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => void app<'left' | 'right'>('dock.edge').then(setEdge), []);
  useEvent('dock', setEdge);
  useEvent('chat.busy', (d) => setBusy(d.busy));
  useEvent('chat.message', (m) => m.role !== 'user' && setUnread(true));
  useEvent('working', () => {
    setWorking(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setWorking(false), 3000);
  });

  const mood: Mood = state && state.connection !== 'online' ? 'asleep' : busy || working ? 'thinking' : 'idle';
  const count = approvals.length;

  return (
    <div className={`dock ${edge}`}>
      <button
        className="dock-button"
        aria-label={count ? `Eddie, ${count} Rückfragen` : 'Eddie öffnen'}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          press.current = { x: e.screenX, y: e.screenY, dragging: false };
        }}
        onPointerMove={(e) => {
          const p = press.current;
          if (p && !p.dragging && Math.hypot(e.screenX - p.x, e.screenY - p.y) > 5) {
            p.dragging = true;
            void app('dock.dragStart');
          }
        }}
        onPointerUp={() => {
          const p = press.current;
          press.current = null;
          if (!p) return;
          if (p.dragging) void app('dock.drop');
          else {
            setUnread(false);
            void app('chat.toggle');
          }
        }}
        onContextMenu={() => void app('app.open')}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && void app('chat.toggle')}
      >
        <Eddie size={46} mood={mood} />
        {count > 0 && <span className="dock-badge ob-num">{count}</span>}
        {count === 0 && unread && <span className="dock-dot" />}
      </button>
    </div>
  );
}

export function ChatPopup() {
  const [who, setWho] = useState<'eddie' | 'local'>('eddie');
  const state = useAppState();
  const chat = useChat();
  const approvals = useApprovals();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && void app('chat.close');
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="popup">
      <header className="popup-head drag">
        <Eddie size={26} mood={chat.busy ? 'thinking' : state?.connection === 'online' ? 'idle' : 'asleep'} />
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
          <Composer onSend={chat.send} onStop={chat.stop} busy={chat.busy} autoFocus />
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

export { call };
