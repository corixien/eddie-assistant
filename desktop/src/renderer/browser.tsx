/**
 * Eddies Browser auf dem Server, bedient wie ein gewöhnlicher: Tabs, Adresszeile, klicken, tippen.
 * Die Seiten laufen im Wächter; hier kommen nur Bilder an, Passwörter darin sind übermalt.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { call, errorText, useServer } from './api.ts';
import { clamp, glide, NO_ZOOM, pinched, useFullscreen, useKeyboard, useSize, velocity, type Zoom } from './input.ts';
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
  /** Eingabefelder und übermalte Geheimnisse, in Pixeln der Seite */
  fields: [number, number, number, number][];
  masked: [number, number, number, number][];
  /** gespeicherte Zugänge, die auf dieses Anmeldefeld passen */
  logins: { id: string; name: string; username: string }[];
  loading: boolean;
  stale: boolean;
  desktop: boolean;
  owner: boolean;
}

/** Tasten, die als Taste weitergehen; Rücktaste und Text kommen über das Eingabefeld. */
const KEYS = new Set(['Enter', 'Tab', 'Escape', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End']);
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

interface Finger {
  x: number;
  y: number;
}

export function BrowserView() {
  const status = useServer<VaultStatus>('vault.status');
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [vault, setVault] = useState(false);
  const [zoom, setZoom] = useState<Zoom>(NO_ZOOM);
  const [focusY, setFocusY] = useState(0);
  const [cursor, setCursor] = useState('default');
  const [hidden, setHidden] = useState('');
  const bar = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const key = usePinnedKey(status.data?.publicKey);
  const mobile = matchMedia('(pointer: coarse)').matches;
  const size = useSize(stage, status.data?.browser);
  const full = useFullscreen(root);

  /** Eingaben in der Reihenfolge, in der sie kamen. */
  const run = useCallback((job: () => Promise<unknown>) => {
    queue.current = queue.current.then(job).catch((e) => setError(errorText(e)));
  }, []);
  const send = useCallback((method: string, params: unknown = {}) => run(() => call(method, params)), [run]);

  const keyboard = useKeyboard({
    edit(remove, text, pasted) {
      if (key?.changed || !status.data) return setError('Der Schlüssel des Tresors hat sich geändert. Gib nichts ein, bevor du den Server geprüft hast.');
      const publicKey = status.data.publicKey;
      run(async () => call('browser.userEdit', { sealed: await seal(publicKey, { remove, text, pasted }) }));
    },
    key: (name) => send('browser.userKey', { key: name }),
    named: (e) => (e.ctrlKey && e.key.toLowerCase() === 'a' ? 'Control+A' : e.key === 'Tab' && e.shiftKey ? 'Shift+Tab' : KEYS.has(e.key) ? e.key : null),
  });

  /* ---------- Bild: ein Aufruf wartet immer auf die nächste Änderung ---------- */

  const me = useRef({ id: crypto.randomUUID().slice(0, 8), width: 0, height: 0, claim: true });
  const viewer = () => {
    const v = me.current;
    const out = { id: v.id, width: v.width, height: v.height, scale: devicePixelRatio, mobile, claim: v.claim };
    v.claim = false;
    return out;
  };
  /** Dieses Gerät wird gerade benutzt: die Seite soll sich nach ihm richten. */
  const claim = useCallback(() => {
    me.current.claim = true;
    if (me.current.width) void call('browser.view', { viewer: viewer() }).catch(() => {});
  }, []);

  useEffect(() => {
    // mit offener Tastatur wird die Fläche niedriger, die Seite selbst soll dabei nicht neu umbrechen
    const v = me.current;
    if (!size.width || (keyboard.open && mobile && size.width === v.width && size.height < v.height)) return;
    if (size.width === v.width && size.height === v.height) return;
    const timer = setTimeout(() => {
      Object.assign(v, size);
      claim();
    }, v.width ? 350 : 0);
    return () => clearTimeout(timer);
  }, [size.width, size.height, keyboard.open]);

  useEffect(() => {
    let over = false;
    let hash = '';
    void (async () => {
      while (!over) {
        if (document.hidden || !me.current.width) {
          await new Promise((r) => setTimeout(r, 150));
          continue;
        }
        try {
          const next = await call<View>('browser.view', { known: hash, wait: 8000, viewer: viewer() });
          if (over) return;
          hash = next.hash;
          setView((old) => (next.same ? { ...next, data: old?.data ?? null } : next));
          setError(null);
        } catch (e) {
          if (over) return;
          setError(errorText(e));
          hash = '';
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
    })();
    const back = () => !document.hidden && claim();
    document.addEventListener('visibilitychange', back);
    addEventListener('focus', back);
    return () => {
      over = true;
      document.removeEventListener('visibilitychange', back);
      removeEventListener('focus', back);
    };
  }, []);

  useEffect(() => setZoom(NO_ZOOM), [view?.url, view?.width]);

  /* ---------- Wo die Seite liegt ---------- */

  const ratio = view ? view.width / view.height : 1;
  // wer die Größe vorgibt, bekommt die volle Breite; sonst passt die fremde Seite ganz hinein
  const width = view ? (view.owner && view.width <= size.width * 1.02 + 2 ? size.width : Math.min(size.width, size.height * ratio)) : 0;
  const height = width / ratio;
  const shift = keyboard.open && mobile ? clamp(focusY * (width / (view?.width ?? 1)) * zoom.k + zoom.y - size.height + 60, 0, Math.max(0, height * zoom.k - size.height)) : 0;

  /** Stelle auf der Seite in deren eigenen Pixeln. */
  const at = (x: number, y: number) => {
    const r = page.current!.getBoundingClientRect();
    return { x: ((x - r.left) / r.width) * view!.width, y: ((y - r.top) / r.height) * view!.height };
  };
  const perPixel = () => view!.width / page.current!.getBoundingClientRect().width;

  /* ---------- Scrollen: was während eines Aufrufs dazukommt, wird zusammengefasst ---------- */

  const pending = useRef<{ x: number; y: number; dx: number; dy: number } | null>(null);
  const scroll = (where: { x: number; y: number }, dx: number, dy: number) => {
    if (pending.current) {
      pending.current.dx += dx;
      pending.current.dy += dy;
      return;
    }
    pending.current = { ...where, dx, dy };
    run(async () => {
      const step = pending.current!;
      pending.current = null;
      await call('browser.pointer', { type: 'scroll', ...step });
    });
  };

  const click = (type: 'click' | 'right' | 'up', where: { x: number; y: number }, touch: boolean) =>
    run(async () => {
      const result = await call<{ typing: boolean }>('browser.pointer', { type, ...where });
      // am Handy öffnet sich die Tastatur genau dann, wenn man in ein Feld getippt hat
      if (!touch) return;
      if (result.typing) keyboard.show();
      else if (type === 'click') keyboard.hide();
    });

  /** Überfahren: immer nur die neueste Stelle, und zurück kommt der passende Mauszeiger. */
  const pointed = useRef<{ x: number; y: number } | null>(null);
  const point = (where: { x: number; y: number }) => {
    const waiting = !!pointed.current;
    pointed.current = where;
    if (waiting) return;
    run(async () => {
      const step = pointed.current!;
      pointed.current = null;
      const result = await call<{ cursor?: string }>('browser.pointer', { type: 'move', ...step });
      if (result.cursor) setCursor(result.cursor);
    });
  };

  /* ---------- Finger und Maus ---------- */

  const fingers = useRef(new Map<number, Finger>());
  const gesture = useRef<{ start: Finger; at: { x: number; y: number }; moved: boolean; pressed: boolean; dragging: boolean; zooming: boolean; button: number; trail: { x: number; y: number; t: number }[]; hold?: ReturnType<typeof setTimeout> } | null>(null);
  const pinch = useRef<{ dist: number; mid: Finger; zoom: Zoom } | null>(null);
  const stopGlide = useRef<() => void>(() => {});
  const hovered = useRef(0);
  const two = () => {
    const [a, b] = [...fingers.current.values()];
    return { dist: Math.hypot(a!.x - b!.x, a!.y - b!.y), mid: { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 } };
  };

  const down = (e: React.PointerEvent) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    stopGlide.current();
    claim();
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.current.size === 2) {
      clearTimeout(gesture.current?.hold);
      if (gesture.current) gesture.current.zooming = true;
      pinch.current = { ...two(), zoom };
      return;
    }
    const g: NonNullable<typeof gesture.current> = { start: { x: e.clientX, y: e.clientY }, at: at(e.clientX, e.clientY), moved: false, pressed: false, dragging: false, zooming: false, button: e.button, trail: [] };
    gesture.current = g;
    if (e.pointerType === 'touch') {
      g.hold = setTimeout(() => {
        g.pressed = true; // loslassen: Rechtsklick, weiterziehen: festhalten und ziehen
        navigator.vibrate?.(20);
      }, 500);
    }
  };

  const move = (e: React.PointerEvent) => {
    const last = fingers.current.get(e.pointerId);
    if (!last) {
      // die Maus nur so oft melden, wie Menüs es brauchen
      if (e.pointerType === 'mouse' && Date.now() - hovered.current > 40) {
        hovered.current = Date.now();
        point(at(e.clientX, e.clientY));
      }
      return;
    }
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && fingers.current.size === 2) {
      const now = two();
      const start = pinch.current;
      setZoom(pinched(start.zoom, start.mid, now.mid, now.dist / start.dist, stage.current!.getBoundingClientRect()));
      return;
    }
    const g = gesture.current;
    if (!g || g.zooming) return;
    if (!g.moved && Math.hypot(e.clientX - g.start.x, e.clientY - g.start.y) < (e.pointerType === 'touch' ? 8 : 4)) return;
    g.moved = true;
    clearTimeout(g.hold);
    if (e.pointerType === 'touch' && !g.pressed) {
      scroll(g.at, (last.x - e.clientX) * perPixel(), (last.y - e.clientY) * perPixel());
      g.trail = [...g.trail.slice(-8), { x: e.clientX, y: e.clientY, t: performance.now() }];
      return;
    }
    if (!g.dragging) {
      g.dragging = true;
      send('browser.pointer', { type: 'down', ...g.at });
    }
    if (Date.now() - hovered.current > 50) {
      hovered.current = Date.now();
      send('browser.pointer', { type: 'move', ...at(e.clientX, e.clientY) });
    }
  };

  const up = (e: React.PointerEvent) => {
    fingers.current.delete(e.pointerId);
    if (fingers.current.size < 2) pinch.current = null;
    const g = gesture.current;
    if (!g || fingers.current.size) return;
    gesture.current = null;
    clearTimeout(g.hold);
    const touch = e.pointerType === 'touch';
    if (g.dragging) return click('up', at(e.clientX, e.clientY), touch);
    if (g.zooming || e.type === 'pointercancel') return;
    if (touch && g.moved) {
      const { vx, vy } = velocity(g.trail);
      const factor = perPixel();
      stopGlide.current = glide(-vx * factor, -vy * factor, (dx, dy) => scroll(g.at, dx, dy));
      return;
    }
    setFocusY(g.at.y);
    if (g.button === 2 || g.pressed) return click('right', g.at, touch);
    // sofort aus der Berührung heraus, sonst zeigt Android die Tastatur nicht
    const field = view!.fields.some(([x, y, w, h]) => g.at.x >= x && g.at.x <= x + w && g.at.y >= y && g.at.y <= y + h);
    if (!touch || field) keyboard.show();
    click('click', g.at, touch);
  };

  /** Die gewohnten Tasten eines Browsers. */
  const shortcut = (e: React.KeyboardEvent) => {
    const key = e.key.toLowerCase();
    const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey;
    const job =
      ctrl && key === 't' ? () => send('browser.newTab')
      : ctrl && key === 'w' ? () => send('browser.dismiss', { tab: view?.tabs.findIndex((t) => t.shown) ?? 0 })
      : ctrl && key === 'l' ? () => bar.current?.focus()
      : (ctrl && key === 'r') || e.key === 'F5' ? () => send('browser.nav', { direction: 'reload' })
      : e.altKey && e.key === 'ArrowLeft' ? () => send('browser.nav', { direction: 'back' })
      : e.altKey && e.key === 'ArrowRight' ? () => send('browser.nav', { direction: 'forward' })
      : null;
    if (!job) return;
    e.preventDefault();
    e.stopPropagation();
    job();
  };
  const fill = (entry: string) => send('browser.userFill', { entry });
  const logins = view?.logins ?? [];

  if (status.error) return <Empty title="Der Browser ist nicht erreichbar">{status.error}</Empty>;
  if (status.data && !status.data.browser) return <Empty title="Kein Browser auf dem Server">Auf dem Server wurde kein Chromium gefunden.</Empty>;

  const percent = ([x, y, w, h]: number[]) => ({ left: `${(x! / view!.width) * 100}%`, top: `${(y! / view!.height) * 100}%`, width: `${(w! / view!.width) * 100}%`, height: `${(h! / view!.height) * 100}%` });

  return (
    <div className={`browser ${full.full ? 'full' : ''}`} ref={root} onKeyDownCapture={shortcut}>
      {!(full.full && mobile) && (
        <div className="tabstrip" role="tablist" aria-label="Offene Tabs">
          {view?.tabs.map((tab, i) => (
            <div key={i} className="tab" role="tab" aria-selected={tab.shown}>
              <button className="tab-name" title={tab.url} onClick={() => send('browser.show', { tab: i })}>
                {tab.mine && <Eddie size={14} />}
                <span>{tab.title || (tab.url === 'about:blank' ? 'Neuer Tab' : tab.url.replace(/^https?:\/\//, ''))}</span>
              </button>
              <button className="tab-close" aria-label="Tab schließen" title="Tab schließen" onClick={() => send('browser.dismiss', { tab: i })}>
                <Icon name="close" />
              </button>
            </div>
          ))}
          <IconButton icon="plus" label="Neuer Tab" onClick={() => send('browser.newTab')} />
        </div>
      )}
      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          if (!typed?.trim()) return;
          send('browser.go', { url: address(typed) });
          setTyped(null);
          (document.activeElement as HTMLElement | null)?.blur();
        }}
      >
        <IconButton icon="back" label="Zurück" onClick={() => send('browser.nav', { direction: 'back' })} />
        {!mobile && (
          <button type="button" className="ob-btn flip" data-variant="ghost" data-size="icon" aria-label="Vorwärts" title="Vorwärts" onClick={() => send('browser.nav', { direction: 'forward' })}>
            <Icon name="back" />
          </button>
        )}
        <IconButton icon="refresh" label="Neu laden" onClick={() => send('browser.nav', { direction: 'reload' })} />
        <input ref={bar} className="ob-input grow address" aria-label="Adresse oder Suche" placeholder="Adresse oder Suche" value={typed ?? view?.url ?? ''} onFocus={(e) => e.target.select()} onChange={(e) => setTyped(e.target.value)} onBlur={() => setTyped((t) => (t === view?.url ? null : t))} />
        {mobile && <IconButton icon="pen" label="Tastatur" pressed={keyboard.open} onClick={() => (keyboard.open ? keyboard.hide() : keyboard.show())} />}
        {mobile && <IconButton icon="monitor" label="Desktop-Ansicht" pressed={!!view?.desktop} onClick={() => send('browser.site', { desktop: !view?.desktop })} />}
        <IconButton icon={full.full ? 'shrink' : 'expand'} label={full.full ? 'Vollbild beenden' : 'Vollbild'} onClick={() => full.set(!full.full)} />
        <span className={logins.length ? 'keyed has' : 'keyed'}>
          <IconButton icon="key" label="Gespeicherte Zugänge" pressed={vault} onClick={() => setVault(!vault)} />
        </span>
      </form>
      {view?.offer && status.data && <SaveOffer offer={view.offer} status={status.data} blocked={!!key?.changed} onDone={() => void status.reload()} />}
      {status.data?.initialized && status.data.locked && !view?.offer && !vault && (
        <div className="banner">
          Einmal noch dein Tresor-Passwort, danach bleibt der Tresor offen.
          <button className="ob-btn" data-size="sm" onClick={() => setVault(true)}>
            Entsperren
          </button>
        </div>
      )}
      {view?.stale && (
        <div className="banner quiet">
          Diese Seite hat noch die Ansicht vom anderen Gerät. Beim Neuladen geht Eingetipptes verloren.
          <button className="ob-btn" data-size="sm" onClick={() => send('browser.nav', { direction: 'reload' })}>
            Neu laden
          </button>
        </div>
      )}
      {error && <p className="note danger">{error}</p>}
      <div className="browser-body">
        <div className={`screen ${view?.loading ? 'loading' : ''}`} ref={stage}>
          {view?.data ? (
            <div
              className="page"
              ref={page}
              style={{ width, height, cursor, transform: `translate(${zoom.x}px, ${zoom.y - shift}px) scale(${zoom.k})` }}
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
              onContextMenu={(e) => e.preventDefault()}
              onWheel={(e) => scroll(at(e.clientX, e.clientY), e.deltaX * (e.deltaMode === 1 ? 40 : 1), e.deltaY * (e.deltaMode === 1 ? 40 : 1))}
            >
              <img src={`data:image/${view.data.startsWith('iVBOR') ? 'png' : 'jpeg'};base64,${view.data}`} alt={`Seite im Browser: ${view.url}`} draggable={false} />
              {view.masked.map((rect, i) => (
                <span key={i} className="mask" style={percent(rect)} aria-label="Passwortfeld, verdeckt">
                  ••••
                </span>
              ))}
            </div>
          ) : view && !view.url ? (
            <Empty title="Neuer Tab">
              Melde dich an wie in jedem Browser. Beim Absenden fragt Eddie, ob er das Passwort speichern soll.
              <span className="examples">
                {START.map(([label, url]) => (
                  <button key={url} className="ob-btn" data-size="sm" onClick={() => send('browser.go', { url })}>
                    {label}
                  </button>
                ))}
              </span>
            </Empty>
          ) : (
            <p className="ob-muted screen-wait">{view && !view.loading ? 'Kein Bild: auf der Seite steht gerade ein Geheimnis im Klartext.' : 'Die Seite wird geladen …'}</p>
          )}
          {!!logins.length && !view?.masked.length && !view?.offer && hidden !== view?.url && (
            <div className="fillbar">
              <Icon name="key" />
              <span>Anmelden als</span>
              {logins.slice(0, 3).map((login) => (
                <button key={login.id} className="ob-btn" data-size="sm" data-variant="primary" onClick={() => fill(login.id)}>
                  {login.username || login.name}
                </button>
              ))}
              <IconButton icon="close" label="Ausblenden" onClick={() => setHidden(view!.url)} />
            </div>
          )}
          {view && !view.owner && (
            <button className="ob-btn elsewhere" data-size="sm" onClick={claim}>
              Am anderen Gerät in Benutzung · Hier anpassen
            </button>
          )}
          {zoom.k > 1 && (
            <button className="ob-btn unzoom" data-size="sm" onClick={() => setZoom(NO_ZOOM)}>
              {zoom.k.toFixed(1)}× zurücksetzen
            </button>
          )}
          <textarea {...keyboard.props} aria-label="Eingabe in die Seite" />
        </div>
        {vault && status.data && (
          <aside className="drawer">
            <VaultPanel
              status={status.data}
              reload={() => void status.reload()}
              page={view?.url ?? ''}
              open={(url) => {
                send('browser.go', { url });
                if (mobile) setVault(false);
              }}
              fill={(id) => {
                fill(id);
                if (mobile) setVault(false);
              }}
              close={() => setVault(false)}
            />
          </aside>
        )}
      </div>
    </div>
  );
}

export function SaveOffer({ offer, status, blocked, onDone }: { offer: NonNullable<View['offer']>; status: VaultStatus; blocked: boolean; onDone(): void }) {
  const [master, setMaster] = useState('');
  const [error, setError] = useState<string | null>(null);
  // nur ein Tresor von früher will noch einmal sein Passwort
  const needs = status.initialized && status.locked;
  const ready = !blocked && (!needs || !!master);

  const answer = async (choice: 'save' | 'never' | 'no') => {
    try {
      const sealed = choice === 'save' && needs ? await seal(status.publicKey, { master }) : undefined;
      await call('browser.offer', { choice, sealed });
      setMaster('');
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
        {needs && <input className="ob-input" type="password" placeholder="Tresor-Passwort, ein letztes Mal" autoComplete="off" value={master} onChange={(e) => setMaster(e.target.value)} />}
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
