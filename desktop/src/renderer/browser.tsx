/**
 * Eddies Browser auf dem Server, bedient wie ein gewöhnlicher: Tabs, Adresszeile, klicken, tippen.
 * Die Seiten laufen im Wächter; hier kommen nur Bilder an, Passwörter darin sind übermalt.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { call, errorText, useServer } from './api.ts';
import { seal } from './seal.ts';
import { Eddie, Empty, Icon, IconButton } from './ui.tsx';
import { usePinnedKey, VaultPanel, type VaultStatus } from './vault.tsx';

interface Tab {
  title: string;
  url: string;
  shown: boolean;
  mine: boolean;
}
interface View {
  data: string | null;
  same: boolean;
  hash: string;
  width: number;
  height: number;
  url: string;
  tabs: Tab[];
  offer: { domain: string; username: string; update: boolean } | null;
}

const KEYS = new Set(['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End']);
const START = [
  ['WhatsApp Web', 'https://web.whatsapp.com'],
  ['Telegram', 'https://web.telegram.org'],
  ['Discord', 'https://discord.com/channels/@me'],
  ['Gmail', 'https://mail.google.com'],
] as const;

/** Was wie eine Adresse aussieht, wird geöffnet, alles andere gesucht. */
export const address = (input: string) => {
  const text = input.trim();
  return /^https?:\/\//i.test(text) || (!/\s/.test(text) && /^(localhost(:\d+)?|[^/]+\.[a-z]{2,})(\/|$|:\d)/i.test(text)) ? text : `https://duckduckgo.com/?q=${encodeURIComponent(text)}`;
};

export function BrowserView() {
  const status = useServer<VaultStatus>('vault.status');
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [vault, setVault] = useState(false);
  const busy = useRef(0);
  const wake = useRef<() => void>(() => {});
  const screen = useRef<HTMLDivElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const scroll = useRef(0);
  const touch = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const key = usePinnedKey(status.data?.publicKey);
  const coarse = matchMedia('(pointer: coarse)').matches;

  // Ein Bild nach dem anderen holen; nach Eingaben schnell, sonst gemächlich
  useEffect(() => {
    let over = false;
    let hash = '';
    const run = async () => {
      while (!over) {
        if (!document.hidden) {
          try {
            const next = await call<View>('browser.view', { known: hash });
            if (over) return;
            hash = next.hash;
            setView((old) => (next.same ? { ...next, data: old?.data ?? null } : next));
            setError(null);
          } catch (e) {
            setError(errorText(e));
            hash = '';
            await new Promise((r) => setTimeout(r, 2500));
          }
        }
        await new Promise<void>((done) => {
          const timer = setTimeout(done, Date.now() - busy.current < 5000 ? 160 : 1000);
          wake.current = () => (clearTimeout(timer), done());
        });
      }
    };
    void run();
    return () => {
      over = true;
      wake.current();
    };
  }, []);

  /** Eingaben in der Reihenfolge, in der sie kamen. */
  const send = useCallback((method: string, params: () => unknown) => {
    busy.current = Date.now();
    queue.current = queue.current.then(async () => {
      try {
        await call(method, await params());
      } catch (e) {
        setError(errorText(e));
      }
      wake.current();
    });
  }, []);

  // Die Seite wird so groß dargestellt, wie hier Platz ist (am Handy also als Handyseite)
  useEffect(() => {
    const el = screen.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout>;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => el.clientWidth > 0 && send('browser.size', () => ({ width: el.clientWidth, height: el.clientHeight })), 400);
    });
    observer.observe(el);
    return () => (clearTimeout(timer), observer.disconnect());
  }, [send, status.data?.browser]);

  const text = (value: string) => {
    if (!value) return;
    if (key?.changed || !status.data) return setError('Der Schlüssel des Tresors hat sich geändert. Gib nichts ein, bevor du den Server geprüft hast.');
    const publicKey = status.data.publicKey;
    send('browser.userType', async () => ({ sealed: await seal(publicKey, { text: value }) }));
  };

  const point = (e: React.PointerEvent<HTMLImageElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * view!.width, y: ((e.clientY - r.top) / r.height) * view!.height };
  };
  const wheel = (delta: number) => {
    const first = !scroll.current;
    scroll.current += delta;
    if (first) setTimeout(() => (send('browser.pointer', ((by) => () => ({ scroll: by }))(scroll.current)), (scroll.current = 0)), 90);
  };

  if (status.error) return <Empty title="Der Browser ist nicht erreichbar">{status.error}</Empty>;
  if (status.data && !status.data.browser) return <Empty title="Kein Browser auf dem Server">Auf dem Server wurde kein Chromium gefunden.</Empty>;

  return (
    <div className="browser">
      <div className="tabstrip" role="tablist" aria-label="Offene Tabs">
        {view?.tabs.map((tab, i) => (
          <div key={i} className="tab" role="tab" aria-selected={tab.shown}>
            <button className="tab-name" title={tab.url} onClick={() => send('browser.show', () => ({ tab: i }))}>
              {tab.mine && <Eddie size={14} />}
              <span>{tab.title || (tab.url === 'about:blank' ? 'Neuer Tab' : tab.url.replace(/^https?:\/\//, ''))}</span>
            </button>
            <button className="tab-close" aria-label="Tab schließen" title="Tab schließen" onClick={() => send('browser.dismiss', () => ({ tab: i }))}>
              <Icon name="close" />
            </button>
          </div>
        ))}
        <IconButton icon="plus" label="Neuer Tab" onClick={() => send('browser.newTab', () => ({}))} />
      </div>
      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          if (!typed?.trim()) return;
          const url = address(typed);
          send('browser.go', () => ({ url }));
          setTyped(null);
          (document.activeElement as HTMLElement | null)?.blur();
        }}
      >
        <IconButton icon="back" label="Zurück" onClick={() => send('browser.nav', () => ({ direction: 'back' }))} />
        <button type="button" className="ob-btn flip" data-variant="ghost" data-size="icon" aria-label="Vorwärts" title="Vorwärts" onClick={() => send('browser.nav', () => ({ direction: 'forward' }))}>
          <Icon name="back" />
        </button>
        <IconButton icon="refresh" label="Neu laden" onClick={() => send('browser.nav', () => ({ direction: 'reload' }))} />
        <input className="ob-input grow address" aria-label="Adresse oder Suche" placeholder="Adresse oder Suche" value={typed ?? view?.url ?? ''} onFocus={(e) => e.target.select()} onChange={(e) => setTyped(e.target.value)} onBlur={() => setTyped((t) => (t === view?.url ? null : t))} />
        {coarse && <IconButton icon="pen" label="Tastatur" onClick={() => keys.current?.focus()} />}
        <IconButton icon="key" label="Gespeicherte Zugänge" pressed={vault} onClick={() => setVault(!vault)} />
      </form>
      {view?.offer && status.data && <SaveOffer offer={view.offer} status={status.data} blocked={!!key?.changed} onDone={() => (wake.current(), void status.reload())} />}
      {status.data?.initialized && status.data.locked && !view?.offer && !vault && (
        <div className="banner">
          Der Tresor ist gesperrt. Eddie kann sich gerade nirgends anmelden.
          <button className="ob-btn" data-size="sm" onClick={() => setVault(true)}>
            Entsperren
          </button>
        </div>
      )}
      {error && <p className="note danger">{error}</p>}
      <div className="browser-body">
        <div className="screen" ref={screen}>
          {view?.data ? (
            <img
              src={`data:image/jpeg;base64,${view.data}`}
              alt={`Seite im Browser: ${view.url}`}
              draggable={false}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                touch.current = { x: e.clientX, y: e.clientY, moved: false };
              }}
              onPointerMove={(e) => {
                const t = touch.current;
                if (!t || e.pointerType !== 'touch') return;
                const dy = t.y - e.clientY;
                if (!t.moved && Math.abs(dy) < 8) return;
                t.moved = true;
                t.y = e.clientY;
                wheel(dy * 2);
              }}
              onPointerUp={(e) => {
                const t = touch.current;
                touch.current = null;
                if (!t || t.moved) return;
                const at = point(e);
                send('browser.pointer', () => at);
                if (e.pointerType !== 'touch') keys.current?.focus();
              }}
              onWheel={(e) => wheel(e.deltaY)}
            />
          ) : view && !view.url ? (
            <Empty title="Neuer Tab">
              Melde dich an wie in jedem Browser. Beim Absenden fragt Eddie, ob er das Passwort speichern soll.
              <span className="examples">
                {START.map(([label, url]) => (
                  <button key={url} className="ob-btn" data-size="sm" onClick={() => send('browser.go', () => ({ url }))}>
                    {label}
                  </button>
                ))}
              </span>
            </Empty>
          ) : (
            <p className="ob-muted screen-wait">{view ? 'Kein Bild: auf der Seite steht gerade ein Geheimnis im Klartext.' : 'Der Browser startet …'}</p>
          )}
          <textarea
            ref={keys}
            className="keys"
            aria-label="Eingabe in die Seite"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            onInput={(e) => {
              text(e.currentTarget.value);
              e.currentTarget.value = '';
            }}
            onPaste={(e) => {
              e.preventDefault();
              text(e.clipboardData.getData('text'));
            }}
            onKeyDown={(e) => {
              const name = e.ctrlKey && e.key.toLowerCase() === 'a' ? 'Control+A' : e.key === 'Tab' && e.shiftKey ? 'Shift+Tab' : KEYS.has(e.key) ? e.key : null;
              if (!name) return;
              e.preventDefault();
              send('browser.userKey', () => ({ key: name }));
            }}
          />
        </div>
        {vault && status.data && (
          <aside className="drawer">
            <VaultPanel status={status.data} reload={() => void status.reload()} />
          </aside>
        )}
      </div>
    </div>
  );
}

function SaveOffer({ offer, status, blocked, onDone }: { offer: NonNullable<View['offer']>; status: VaultStatus; blocked: boolean; onDone(): void }) {
  const [master, setMaster] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const needs = !status.initialized ? 'new' : status.locked ? 'unlock' : null;
  const ready = !blocked && (needs === null || (needs === 'unlock' ? !!master : master.length >= 10 && master === again));

  const answer = async (choice: 'save' | 'never' | 'no') => {
    try {
      const sealed = choice === 'save' && needs ? await seal(status.publicKey, { master }) : undefined;
      await call('browser.offer', { choice, sealed });
      setMaster('');
      setAgain('');
      setError(null);
      onDone();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <form
      className="offer"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (ready) void answer('save');
      }}
    >
      <Icon name="key" />
      <div className="grow">
        <strong>{offer.update ? 'Passwort aktualisieren?' : 'Passwort speichern?'}</strong>
        <div className="ob-muted small">
          {offer.domain}
          {offer.username && ` · ${offer.username}`}
        </div>
        {needs === 'new' && <div className="small">Einmal ein Tresor-Passwort festlegen (mindestens 10 Zeichen), damit die Zugänge verschlüsselt sind.</div>}
        {needs && (
          <div className="row">
            <input className="ob-input grow" type="password" placeholder="Tresor-Passwort" autoComplete={needs === 'new' ? 'new-password' : 'off'} value={master} onChange={(e) => setMaster(e.target.value)} />
            {needs === 'new' && <input className="ob-input grow" type="password" placeholder="Noch einmal" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />}
          </div>
        )}
        {error && <div className="small danger-text">{error}</div>}
      </div>
      <button className="ob-btn" data-size="sm" data-variant="primary" disabled={!ready}>
        Speichern
      </button>
      <button type="button" className="ob-btn" data-size="sm" onClick={() => void answer('no')}>
        Nein
      </button>
      <button type="button" className="ob-btn" data-size="sm" data-variant="ghost" onClick={() => void answer('never')}>
        Nie hier
      </button>
    </form>
  );
}
