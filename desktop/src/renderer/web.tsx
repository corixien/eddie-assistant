/**
 * Die Leiste des Browsers auf dem PC: Tabs, Adresszeile und alles drumherum. Die Seiten selbst sind echte
 * Chromium-Ansichten, die der Hauptprozess darunterlegt; hier wird nur ausgemessen, wo sie hingehören.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { app, call, errorText, useEvent, useServer, when } from './api.ts';
import { SaveOffer } from './browser.tsx';
import { Eddie, Empty, Icon, IconButton } from './ui.tsx';
import { usePinnedKey, VaultPanel, type VaultStatus } from './vault.tsx';

interface Tab {
  id: number;
  title: string;
  url: string;
  icon: string;
  loading: boolean;
  eddie: boolean;
  shared: boolean;
  busy: boolean;
  audible: boolean;
  muted: boolean;
}
interface Download {
  id: number;
  name: string;
  received: number;
  total: number;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
}
interface State {
  tabs: Tab[];
  active: number;
  url: string;
  error: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  bookmarked: boolean;
  zoom: number;
  full: boolean;
  pageFull: boolean;
  downloads: Download[];
  offer: { domain: string; username: string; update: boolean } | null;
  logins: { id: string; name: string; username: string }[];
  /** läuft Eddie auf diesem PC (nur dann kann er Tabs sehen und Passwörter einsetzen) */
  eddie: boolean;
  bookmarks: { url: string; title: string }[];
  top: { url: string; title: string }[];
}
type Panel = 'vault' | 'history' | 'bookmarks' | 'downloads';

const PANELS: Record<Panel, string> = { vault: 'Zugänge', history: 'Verlauf', bookmarks: 'Lesezeichen', downloads: 'Downloads' };
const bare = (url: string) => url.replace(/^https:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
const size = (bytes: number) => (bytes > 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const web = (action: string, params?: unknown) => app(`web.${action}`, params);

/** Misst, wo die Seite hingehört, und sagt es dem Hauptprozess, sobald sich etwas ändert. */
function usePageArea(covered: boolean) {
  const area = useRef<HTMLDivElement>(null);
  const last = useRef('');
  const hidden = useRef(covered);
  hidden.current = covered;
  const report = useCallback(() => {
    const el = area.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    // ein Dialog liegt in der Leiste: die Seite würde ihn verdecken
    const dialog = !!document.querySelector('dialog[open]');
    const next = { x: r.left, y: r.top, width: r.width, height: r.height, visible: !hidden.current && !dialog };
    const key = JSON.stringify(next);
    if (key === last.current) return;
    last.current = key;
    void web('bounds', next);
  }, []);
  useEffect(() => {
    const resize = new ResizeObserver(report);
    if (area.current) resize.observe(area.current);
    const changes = new MutationObserver(report);
    changes.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'], childList: true });
    addEventListener('resize', report);
    return () => {
      resize.disconnect();
      changes.disconnect();
      removeEventListener('resize', report);
      // die Ansicht ist weg: die Seiten dürfen nicht über der nächsten liegen bleiben
      void web('leave');
    };
  }, [report]);
  useEffect(report);
  return area;
}

export function WebBrowser() {
  const [state, setState] = useState<State | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [finding, setFinding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const address = useRef<AddressHandle>(null);
  const find = useRef<FindHandle>(null);
  useEvent('web.state', setState);
  useEffect(() => void app<State>('web.state').then(setState), []);
  const status = useServer<VaultStatus>('vault.status', undefined, ['vault']);
  const key = usePinnedKey(status.data?.publicKey);
  const act = (action: string, params?: unknown) => void web(action, params).then(() => setError(null), (e) => setError(errorText(e)));

  useEvent('web.command', ({ what }) => {
    if (what === 'address') address.current?.focus();
    else if (what === 'find') (setFinding(true), requestAnimationFrame(() => find.current?.focus()));
    else if (what === 'find-next' || what === 'find-previous') find.current?.step(what === 'find-next');
    else if (what === 'history' || what === 'bookmarks') setPanel((p) => (p === what ? null : what));
    else if (what === 'downloads') setPanel((p) => (p === 'downloads' ? null : 'downloads'));
    else if (what === 'downloaded') setPanel((p) => p ?? 'downloads');
  });
  // ein anderer Tab hat keine offene Suche
  useEffect(() => setFinding(false), [state?.active]);
  useEffect(() => void (status.data && web('vaultChanged')), [status.data?.locked, status.data?.initialized]);

  const newTab = !!state && !state.url && !state.loading && !state.error;
  const area = usePageArea(!state || newTab || !!state.error);
  const tab = state?.tabs.find((t) => t.id === state.active);
  const toggle = (name: Panel) => setPanel((p) => (p === name ? null : name));
  const running = state?.downloads.filter((d) => d.state === 'progressing').length ?? 0;

  return (
    <div className="web">
      <Tabs tabs={state?.tabs ?? []} active={state?.active ?? 0} act={act} />
      <div className="web-bar">
        <IconButton icon="back" label="Zurück (Alt+Links)" disabled={!state?.canBack} onClick={() => act('back')} />
        <button type="button" className="ob-btn flip" data-variant="ghost" data-size="icon" aria-label="Vorwärts (Alt+Rechts)" title="Vorwärts (Alt+Rechts)" disabled={!state?.canForward} onClick={() => act('forward')}>
          <Icon name="back" />
        </button>
        <IconButton icon={state?.loading ? 'close' : 'refresh'} label={state?.loading ? 'Laden abbrechen' : 'Neu laden (F5)'} onClick={() => act(state?.loading ? 'stop' : 'reload')} />
        <Address ref={address} url={state?.url ?? ''} active={state?.active ?? 0} act={act}>
          {state && state.zoom !== 100 && (
            <button type="button" className="ob-btn web-zoom ob-num" data-size="sm" title="Zoom zurücksetzen" onClick={() => act('zoomReset')}>
              {state.zoom} %
            </button>
          )}
          {state?.eddie && tab && !!state.url && (
            <button type="button" className={`ob-btn web-share ${tab.shared ? 'on' : ''}`} data-size="sm" data-variant="ghost" aria-pressed={tab.shared} title={tab.shared ? 'Eddie sieht diesen Tab. Klicken, um das zu beenden.' : 'Eddie sieht diesen Tab nicht. Klicken, um ihn freizugeben.'} onClick={() => act('share', { id: tab.id, on: !tab.shared })}>
              <Icon name={tab.shared ? 'eye' : 'eyeoff'} />
              <span>{tab.shared ? 'Eddie sieht mit' : 'Privat'}</span>
            </button>
          )}
          {!!state?.url && <IconButton icon="star" label={state.bookmarked ? 'Lesezeichen entfernen (Strg+D)' : 'Als Lesezeichen (Strg+D)'} pressed={state.bookmarked} onClick={() => act('bookmark')} />}
        </Address>
        {!!state?.logins.length && !state.offer && (
          <button className="ob-btn web-fill" data-size="sm" data-variant="primary" title={state.logins.length > 1 ? 'Zugang wählen' : `Als ${state.logins[0]!.username || state.logins[0]!.name} anmelden`} onClick={() => (state.logins.length > 1 ? setPanel('vault') : act('fill', { entry: state.logins[0]!.id }))}>
            <Icon name="key" />
            <span>{state.logins.length > 1 ? 'Anmelden als …' : state.logins[0]!.username || state.logins[0]!.name}</span>
          </button>
        )}
        {!!state?.downloads.length && (
          <span className={running ? 'keyed has' : 'keyed'}>
            <IconButton icon="download" label="Downloads (Strg+J)" pressed={panel === 'downloads'} onClick={() => toggle('downloads')} />
          </span>
        )}
        {state?.eddie && <IconButton icon="key" label="Gespeicherte Zugänge" pressed={panel === 'vault'} onClick={() => toggle('vault')} />}
        <button
          type="button"
          className="ob-btn"
          data-variant="ghost"
          data-size="icon"
          aria-label="Menü"
          title="Menü"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            act('menu', { x: r.right - 220, y: r.bottom + 4 });
          }}
        >
          <Icon name="dots" />
        </button>
      </div>
      {finding && <FindBar ref={find} act={act} close={() => (setFinding(false), act('findStop'))} />}
      {state?.offer && status.data && <SaveOffer offer={state.offer} status={status.data} blocked={!!key?.changed} onDone={() => (act('offerDone'), void status.reload())} />}
      {error && (
        <p className="note danger web-note" role="alert">
          {error}
        </p>
      )}
      <div className={`web-body ${state?.loading ? 'loading' : ''}`}>
        <div className="web-page" ref={area}>
          {newTab && <Start state={state} act={act} />}
          {!!state?.error && (
            <Empty title="Die Seite ist nicht erreichbar">
              {state.error}
              <span className="examples">
                <button className="ob-btn" data-size="sm" data-variant="primary" onClick={() => act('reload')}>
                  Erneut versuchen
                </button>
              </span>
            </Empty>
          )}
        </div>
        {panel && (
          <aside className="drawer web-drawer" aria-label={PANELS[panel]}>
            {panel === 'vault' ? (
              status.data ? (
                <VaultPanel status={status.data} reload={() => (void status.reload(), void web('vaultChanged'))} page={state?.url ?? ''} open={(url) => act('navigate', { input: url })} fill={(entry) => act('fill', { entry })} close={() => setPanel(null)} />
              ) : (
                <p className="ob-muted">{status.error ?? 'Wird geladen …'}</p>
              )
            ) : (
              <>
                <header className="vault-head">
                  <h2>{PANELS[panel]}</h2>
                  <IconButton icon="close" label="Schließen" onClick={() => setPanel(null)} />
                </header>
                {panel === 'history' && <History act={act} />}
                {panel === 'bookmarks' && <Bookmarks list={state?.bookmarks ?? []} act={act} />}
                {panel === 'downloads' && <Downloads list={state?.downloads ?? []} act={act} />}
              </>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

type Act = (action: string, params?: unknown) => void;

function Favicon({ tab }: { tab: Tab }) {
  if (tab.loading) return <span className="web-spinner" aria-label="lädt" />;
  if (tab.icon) return <img className="web-favicon" src={tab.icon} alt="" />;
  if (tab.eddie) return <Eddie size={15} />;
  return <Icon name="globe" />;
}

function Tabs({ tabs, active, act }: { tabs: Tab[]; active: number; act: Act }) {
  const [dragged, setDragged] = useState<number | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // in neuem Chrome gibt scrollIntoView etwas zurück, das React sonst als Aufräumen aufriefe
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [active, tabs.length]);
  return (
    <div className="web-tabs" role="tablist" aria-label="Offene Tabs" ref={strip} onDoubleClick={(e) => e.target === e.currentTarget && act('new')}>
      {tabs.map((tab, i) => (
        <div
          key={tab.id}
          className={`tab ${tab.busy ? 'busy' : ''} ${tab.eddie ? 'eddie-tab' : ''}`}
          role="tab"
          aria-selected={tab.id === active}
          draggable
          onDragStart={(e) => (setDragged(tab.id), (e.dataTransfer.effectAllowed = 'move'))}
          onDragOver={(e) => dragged !== null && e.preventDefault()}
          onDrop={(e) => (e.preventDefault(), dragged !== null && dragged !== tab.id && act('reorder', { id: dragged, to: i }), setDragged(null))}
          onDragEnd={() => setDragged(null)}
          onMouseDown={(e) => e.button === 1 && e.preventDefault()}
          onAuxClick={(e) => e.button === 1 && act('close', { id: tab.id })}
          onContextMenu={(e) => (e.preventDefault(), act('tabmenu', { id: tab.id }))}
        >
          <button className="tab-name" title={tab.url ? `${tab.title}\n${tab.url}` : tab.title} onClick={() => act('activate', { id: tab.id })}>
            <Favicon tab={tab} />
            <span>{tab.title}</span>
            {tab.shared && !tab.eddie && (
              <span className="tab-mark" title="Eddie sieht diesen Tab">
                <Icon name="eye" />
              </span>
            )}
            {tab.eddie && tab.icon && (
              <span className="tab-mark" title="Von Eddie geöffnet">
                <Eddie size={13} />
              </span>
            )}
          </button>
          {(tab.audible || tab.muted) && (
            <button className="tab-close" aria-label={tab.muted ? 'Ton einschalten' : 'Stummschalten'} title={tab.muted ? 'Ton einschalten' : 'Stummschalten'} onClick={() => act('mute', { id: tab.id })}>
              <Icon name={tab.muted ? 'mute' : 'sound'} />
            </button>
          )}
          <button className="tab-close" aria-label="Tab schließen" title="Tab schließen (Strg+W)" onClick={() => act('close', { id: tab.id })}>
            <Icon name="close" />
          </button>
        </div>
      ))}
      <IconButton icon="plus" label="Neuer Tab (Strg+T)" onClick={() => act('new')} />
    </div>
  );
}

interface AddressHandle {
  focus(): void;
}

function Address({ ref, url, active, act, children }: { ref: React.Ref<AddressHandle>; url: string; active: number; act: Act; children: React.ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const asked = useRef(0);
  const focus = () => {
    // nach dem Umschalten der Ansicht gehört der Fokus erst im nächsten Bild hierher
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
  };
  useEffect(() => {
    const handle = { focus };
    if (typeof ref === 'function') ref(handle);
    else if (ref) ref.current = handle;
  });
  useEffect(() => setTyped(null), [active, url]);
  // die Ergänzung gleich mit dem Text markieren: sonst landet der nächste Tastendruck dahinter
  const mark = useRef<[number, number] | null>(null);
  useLayoutEffect(() => {
    if (mark.current) input.current?.setSelectionRange(...mark.current);
    mark.current = null;
  });

  const change = (value: string, inserting: boolean) => {
    setTyped(value);
    const mine = ++asked.current;
    if (!inserting || input.current?.selectionStart !== value.length) return;
    void app<string | null>('web.complete', { typed: value }).then((full) => {
      // nur, wenn inzwischen nicht weitergetippt wurde
      if (!full || mine !== asked.current || input.current?.value !== value) return;
      mark.current = [value.length, full.length];
      setTyped(full);
    });
  };

  return (
    <form
      className="web-address"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        const value = input.current?.value.trim();
        if (!value) return;
        asked.current++;
        input.current?.blur();
        setTyped(null);
        act('navigate', { input: value });
      }}
    >
      <Icon name={!url ? 'search' : url.startsWith('https:') ? 'lock' : 'globe'} />
      {url.startsWith('http:') && <span className="web-unsafe">Nicht sicher</span>}
      <input
        ref={input}
        aria-label="Adresse oder Suche"
        placeholder="Adresse oder Suche"
        spellCheck={false}
        value={typed ?? (focused ? url : bare(url))}
        onFocus={(e) => {
          setFocused(true);
          const el = e.target;
          requestAnimationFrame(() => el.select());
        }}
        onBlur={() => (setFocused(false), setTyped(null))}
        onChange={(e) => change(e.target.value, (e.nativeEvent as InputEvent).inputType?.startsWith('insert') ?? false)}
        onKeyDown={(e) => e.key === 'Escape' && (setTyped(null), input.current?.blur())}
      />
      {children}
    </form>
  );
}

interface FindHandle {
  focus(): void;
  step(forward: boolean): void;
}

function FindBar({ ref, act, close }: { ref: React.Ref<FindHandle>; act: Act; close(): void }) {
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ active: number; total: number } | null>(null);
  useEvent('web.found', setFound);
  const step = (forward: boolean) => text && act('find', { text, forward, next: true });
  useEffect(() => {
    const handle = { focus: () => (input.current?.focus(), input.current?.select()), step };
    if (typeof ref === 'function') ref(handle);
    else if (ref) ref.current = handle;
  });
  useEffect(() => input.current?.focus(), []);
  return (
    <div className="web-find">
      <input
        ref={input}
        className="ob-input"
        aria-label="Auf der Seite suchen"
        placeholder="Auf der Seite suchen"
        value={text}
        onChange={(e) => (setText(e.target.value), setFound(null), act('find', { text: e.target.value }))}
        onKeyDown={(e: KeyboardEvent) => {
          if (e.key === 'Enter') step(!e.shiftKey);
          if (e.key === 'Escape') close();
        }}
      />
      <span className="ob-muted ob-num">{text && found ? (found.total ? `${found.active} von ${found.total}` : 'Nichts gefunden') : ''}</span>
      <button type="button" className="ob-btn web-up" data-variant="ghost" data-size="icon" aria-label="Vorheriger Treffer" title="Vorheriger Treffer" onClick={() => step(false)}>
        <Icon name="chevron" />
      </button>
      <button type="button" className="ob-btn web-down" data-variant="ghost" data-size="icon" aria-label="Nächster Treffer" title="Nächster Treffer" onClick={() => step(true)}>
        <Icon name="chevron" />
      </button>
      <IconButton icon="close" label="Suche schließen" onClick={close} />
    </div>
  );
}

function Start({ state, act }: { state: State; act: Act }) {
  const [text, setText] = useState('');
  const tiles = (list: { url: string; title: string }[], label: string) =>
    !!list.length && (
      <section aria-label={label}>
        <h3 className="ob-muted">{label}</h3>
        <div className="web-tiles">
          {list.slice(0, 12).map((item) => (
            <button key={item.url} className="web-tile" title={item.url} onClick={() => act('navigate', { input: item.url })}>
              <span className="web-letter" aria-hidden="true">
                {(item.title || bare(item.url)).slice(0, 1).toUpperCase()}
              </span>
              <span className="clip">{item.title || bare(item.url)}</span>
            </button>
          ))}
        </div>
      </section>
    );
  return (
    <div className="web-start">
      <Eddie size={52} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) act('navigate', { input: text });
        }}
      >
        <input className="ob-input" aria-label="Im Netz suchen" placeholder="Suchen oder Adresse eingeben" value={text} onChange={(e) => setText(e.target.value)} />
      </form>
      {tiles(state.bookmarks, 'Lesezeichen')}
      {tiles(state.top, 'Oft besucht')}
      {state.eddie && (
        <p className="ob-muted small">
          {state.tabs.find((t) => t.id === state.active)?.eddie
            ? 'Dieser Tab gehört Eddie. Wo du dich hier anmeldest, ist auch er angemeldet.'
            : 'Deine Tabs sind privat. Eddie sieht einen Tab erst, wenn du ihn freigibst.'}
        </p>
      )}
    </div>
  );
}

function History({ act }: { act: Act }) {
  const [query, setQuery] = useState('');
  const [list, setList] = useState<{ url: string; title: string; ts: number }[] | null>(null);
  const load = useCallback(() => void app<NonNullable<typeof list>>('web.history', { query }).then(setList), [query]);
  useEffect(load, [load]);
  return (
    <>
      <input className="ob-input" type="search" aria-label="Verlauf durchsuchen" placeholder="Suchen" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
      {list && !list.length && <p className="ob-muted">{query ? 'Nichts gefunden.' : 'Noch nichts besucht.'}</p>}
      <ul className="web-list">
        {list?.map((visit) => (
          <li key={visit.url}>
            <button onClick={() => act('navigate', { input: visit.url })} title={visit.url}>
              <span className="clip">{visit.title || bare(visit.url)}</span>
              <span className="clip ob-muted small">
                {when(visit.ts)} · {bare(visit.url)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {!!list?.length && !query && (
        <button className="ob-btn" data-variant="ghost" data-size="sm" onClick={() => (act('history.clear'), setList([]))}>
          <Icon name="trash" />
          Verlauf löschen
        </button>
      )}
    </>
  );
}

function Bookmarks({ list, act }: { list: { url: string; title: string }[]; act: Act }) {
  if (!list.length) return <p className="ob-muted">Noch keine Lesezeichen. Der Stern in der Adresszeile legt eines an.</p>;
  return (
    <ul className="web-list">
      {list.map((item) => (
        <li key={item.url}>
          <button onClick={() => act('navigate', { input: item.url })} title={item.url}>
            <span className="clip">{item.title}</span>
            <span className="clip ob-muted small">{bare(item.url)}</span>
          </button>
          <IconButton icon="trash" label={`${item.title} entfernen`} onClick={() => act('bookmark.remove', { url: item.url })} />
        </li>
      ))}
    </ul>
  );
}

function Downloads({ list, act }: { list: Download[]; act: Act }) {
  if (!list.length) return <p className="ob-muted">Noch nichts heruntergeladen.</p>;
  return (
    <ul className="web-list">
      {list.map((d) => (
        <li key={d.id}>
          <button onClick={() => act('download', { id: d.id, what: 'open' })} disabled={d.state !== 'completed'}>
            <span className="clip">{d.name}</span>
            <span className="ob-muted small ob-num">
              {d.state === 'completed' ? size(d.received) : d.state === 'progressing' ? `${size(d.received)}${d.total ? ` von ${size(d.total)}` : ''}` : d.state === 'cancelled' ? 'Abgebrochen' : 'Unterbrochen'}
            </span>
            {d.state === 'progressing' && d.total > 0 && <progress value={d.received} max={d.total} />}
          </button>
          {d.state === 'progressing' ? (
            <IconButton icon="close" label="Abbrechen" onClick={() => act('download', { id: d.id, what: 'cancel' })} />
          ) : (
            <IconButton icon="folder" label="Im Ordner zeigen" onClick={() => act('download', { id: d.id, what: 'show' })} />
          )}
        </li>
      ))}
    </ul>
  );
}
