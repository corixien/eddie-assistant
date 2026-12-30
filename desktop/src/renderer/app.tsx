/** Die große App: Seitenleiste und Ansichten; davor die Einrichtung. */
import { useEffect, useState } from 'react';
import { app, call, errorText, onPhone, useAppState, useApprovals, useChat, useEvent, useServer, when, type AppState } from './api.ts';
import type { Status, Today } from '../../../shared/protocol.ts';
import { Approvals, Composer, Eddie, Empty, Icon, IconButton, Messages } from './ui.tsx';
import { Brain } from './brain.tsx';
import { BrowserView } from './browser.tsx';
import { WebBrowser } from './web.tsx';
import { Logs, Settings } from './admin.tsx';
import { LocalChat, useWho, WhoSwitch, type Who } from './local.tsx';
import { QuickPane } from './quick.tsx';
import { Sources, type Pane } from './sources.tsx';
import { RemoteView } from './screen.tsx';
import { nextHour, WhenPicker } from './select.tsx';

const VIEWS = [
  ['today', 'today', 'Heute'],
  ['chat', 'chat', 'Chat'],
  ['sources', 'bell', 'Quellen'],
  ['brain', 'brain', 'Gehirn'],
  ['logs', 'clock', 'Protokoll'],
  ['remote', 'monitor', 'Remote Control'],
  ['settings', 'gear', 'Einstellungen'],
] as const;
/** „Mehr“ ist am Handy die Übersicht über alles, was keinen eigenen Knopf in der Leiste hat. */
type View = (typeof VIEWS)[number][0] | 'more';

const MORE = [
  ['settings', 'gear', 'Einstellungen', 'Eddie, Geräte, Erweiterungen'],
  ['logs', 'clock', 'Protokoll', 'Was Eddie getan hat, Archiv'],
] as const;

/**
 * Wohin ein Wunsch wie „browser“ führt. Der Browser liegt unter Quellen; „web“ ist der dieses PCs, wenn Eddie woanders
 * läuft und der Reiter „Browser“ deshalb den Server zeigt. „services“: so hieß die Quellenseite früher.
 */
function route(wanted: string): { view: View; pane?: Pane; own?: boolean } {
  if (wanted === 'browser' || wanted === 'web') return { view: 'sources', pane: 'browser', own: wanted === 'web' };
  return { view: wanted === 'services' ? 'sources' : (wanted as View) || 'today' };
}
const start = () => route(new URLSearchParams(location.search).get('start') ?? '');

const CONNECTION = { online: 'Verbunden', connecting: 'Verbinde …', offline: 'Nicht erreichbar', rejected: 'Nicht mehr gekoppelt' };

export function App() {
  const state = useAppState();
  const [view, setView] = useState<View>(() => start().view);
  const [pane, setPane] = useState<Pane>(() => start().pane ?? 'overview');
  const [own, setOwn] = useState(() => !!start().own);
  const approvals = useApprovals();
  const go = (wanted: string) => {
    const to = route(wanted);
    setView(to.view);
    if (!to.pane) return;
    setPane(to.pane);
    setOwn(!!to.own);
  };
  useEvent('navigate', go);
  // „In Claude fragen“ und Bildschirmausschnitte: der Chat mit „Fragen“
  useEvent('way', ({ who }: { who: Who }) => {
    localStorage.setItem('chat.who', who);
    dispatchEvent(new Event('eddie:who'));
    setView('chat');
  });
  // auf dem PC, auf dem Eddie läuft, ist es ein echter Browser; sonst die Ansicht auf Eddies Tabs
  const native = !onPhone() && (own || state?.mode === 'local');
  const browsing = view === 'sources' && pane === 'browser';
  // am Handy gehört die Leiste unten der App: sie muss wissen, wo die Seite gerade ist
  useEffect(() => {
    if (onPhone()) void app('native.view', { view });
  }, [view]);
  if (!state) return null;
  if (state.mode === 'unset' || state.connection === 'rejected') return <Setup state={state} />;

  return (
    <div className="shell">
      <div className="titlebar drag">
        <Eddie size={18} />
        <span>Eddie</span>
        <span className={`status-dot ${state.connection}`} />
        <span className="ob-muted">{CONNECTION[state.connection]}</span>
      </div>
      <div className="frame">
        {!onPhone() && (
          <nav className="nav" aria-label="Bereiche">
            {VIEWS.map(([id, icon, label]) => (
              <button key={id} className="nav-item" aria-current={view === id ? 'page' : undefined} onClick={() => setView(id)}>
                <Icon name={icon} />
                <span>{label}</span>
                {id === 'today' && approvals.length > 0 && <span className="ob-badge ob-num">{approvals.length}</span>}
              </button>
            ))}
          </nav>
        )}
        <main className={browsing && native ? 'content browsing' : 'content'} key={view}>
          {view === 'more' && <More open={setView} />}
          {view === 'today' && <TodayView goChat={() => (onPhone() ? void app('native.chat') : setView('chat'))} />}
          {view === 'chat' && <ChatView />}
          {view === 'brain' && <Brain />}
          {view === 'sources' && <Sources goChat={() => setView('chat')} pane={pane} onPane={setPane} browser={browsing && (native ? <WebBrowser /> : <BrowserView />)} />}
          {view === 'logs' && <Logs />}
          {view === 'remote' && <RemoteView />}
          {view === 'settings' && <Settings state={state} />}
        </main>
      </div>
    </div>
  );
}

function More({ open }: { open(view: View): void }) {
  return (
    <div className="column">
      <header className="view-head">
        <h1>Mehr</h1>
      </header>
      <div className="tiles">
        {MORE.map(([id, icon, label, hint]) => (
          <button key={id} className="tile" onClick={() => open(id)}>
            <Icon name={icon} />
            <span>{label}</span>
            <span className="ob-muted small">{hint}</span>
          </button>
        ))}
        <button className="tile" onClick={() => void app('native.setup')}>
          <Icon name="phone" />
          <span>Dieses Handy</span>
          <span className="ob-muted small">Kopplung, Rechte, Figur am Rand, Ruhe-Modi</span>
        </button>
        <button className="tile" onClick={() => void app('native.local')}>
          <Icon name="terminal" />
          <span>Claude Code</span>
          <span className="ob-muted small">Der Agent auf diesem Handy</span>
        </button>
      </div>
    </div>
  );
}

function Setup({ state }: { state: AppState }) {
  const [busy, setBusy] = useState<'pair' | 'host' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState('');
  const [url, setUrl] = useState('');
  const [code, setCode] = useState('');
  const run = async (what: 'pair' | 'host', params?: unknown) => {
    setBusy(what);
    setError(null);
    try {
      await app(what === 'pair' ? 'pair' : 'host.start', params);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="shell">
      <div className="titlebar drag">
        <Eddie size={18} />
        <span>Eddie</span>
      </div>
      <div className="setup">
        <Eddie size={72} mood={busy ? 'thinking' : 'happy'} />
        <h1>Hallo, ich bin Eddie</h1>
        <p className="ob-muted">Wo soll ich wohnen?</p>
        {state.connection === 'rejected' && <p className="note danger">Der Server kennt diesen PC nicht mehr. Kopple ihn neu.</p>}
        <div className="setup-cards">
          <section className="ob-card">
            <h3>Auf diesem PC</h3>
            <p className="ob-muted">Eddie läuft, solange dieser PC an ist. Du kannst später auf einen eigenen Server umziehen.</p>
            <button className="ob-btn" data-variant="primary" disabled={!!busy} onClick={() => void run('host')}>
              {busy === 'host' ? 'Starte …' : 'Diesen PC verwenden'}
            </button>
          </section>
          <section className="ob-card">
            <h3>Auf meinem Server</h3>
            <p className="ob-muted">Dort „eddie pair“ ausführen und den Link oder Adresse und Code hier eintragen.</p>
            <input className="ob-input" placeholder="eddie://pair?… (Link einfügen)" value={link} onChange={(e) => setLink(e.target.value)} />
            <div className="row">
              <input className="ob-input" placeholder="Adresse, z. B. eddie.netz.ts.net" value={url} onChange={(e) => setUrl(e.target.value)} disabled={!!link} />
              <input className="ob-input code" placeholder="Code" value={code} onChange={(e) => setCode(e.target.value)} disabled={!!link} />
            </div>
            <button className="ob-btn" disabled={!!busy || !(link || (url && code))} onClick={() => void run('pair', { link, url, code })}>
              {busy === 'pair' ? 'Verbinde …' : 'Koppeln'}
            </button>
          </section>
        </div>
        {(error || state.hosting.error) && <p className="note danger">{error ?? state.hosting.error}</p>}
      </div>
    </div>
  );
}

const LEVEL = { call: 'Dringend', hint: 'Wichtig', list: '', none: '' };

function TodayView({ goChat }: { goChat(): void }) {
  const today = useServer<Today>('today.get', undefined, ['today']);
  const status = useServer<Status>('status.get', undefined, ['today', 'devices', 'settings']);
  const approvals = useApprovals();
  const [briefing, setBriefing] = useState(false);
  const [text, setText] = useState('');
  const [at, setAt] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const t = setInterval(() => void status.reload(), 30_000);
    return () => clearInterval(t);
  }, [status.reload]);

  const d = today.data;
  const s = status.data;
  const act = (method: string, params: unknown) =>
    call(method, params).then(
      () => (setError(null), void today.reload()),
      (e) => setError(errorText(e)),
    );
  const hour = new Date().getHours();

  return (
    <div className="column">
      <header className="view-head">
        <h1>{hour < 11 ? 'Guten Morgen' : hour < 18 ? 'Hallo' : 'Guten Abend'}</h1>
        <button
          className="ob-btn"
          data-size="sm"
          disabled={briefing}
          onClick={async () => {
            setBriefing(true);
            await call('briefing.now').catch((e) => setError(errorText(e)));
            setBriefing(false);
            goChat();
          }}
        >
          <Icon name="today" />
          {briefing ? 'Schreibe …' : 'Briefing'}
        </button>
      </header>
      {s && (
        <div className="chips">
          <span className="chip">{s.model.includes('sonnet') ? 'Sonnet' : 'Haiku'}</span>
          {s.quiet && <span className="chip warn">Ruhe: {s.quiet}</span>}
          {s.limit.blockedUntil && <span className="chip danger">Limit bis {when(s.limit.blockedUntil)}</span>}
          {s.keeper === 'locked' && <span className="chip warn">Tresor gesperrt</span>}
          <span className="chip">{s.devices.some((x) => x.kind === 'phone' && x.online) ? 'Handy verbunden' : 'Kein Handy verbunden'}</span>
        </div>
      )}
      {(error || today.error) && <p className="note danger">{error ?? today.error}</p>}
      <Approvals list={approvals} />

      {!!d?.calls.length && (
        <section>
          <h2>Anrufe</h2>
          <div className="list">
            {d.calls.map((c) => (
              <CallRow key={c.id} call={c} done={() => void today.reload()} />
            ))}
          </div>
        </section>
      )}

      <section>
        <h2>Neuigkeiten</h2>
        {d && !d.items.length ? (
          <p className="ob-muted">Nichts Offenes. Schule, Mail oder Kalender richtest du unter Quellen ein.</p>
        ) : (
          <div className="list">
            {d?.items.map((i) => (
              <div key={i.id} className="row-item">
                <span className={`level ${i.level}`} />
                <div className="grow">
                  <div>{i.summary || i.title}</div>
                  <div className="ob-muted small">
                    {[LEVEL[i.level], i.source, when(i.ts)].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <IconButton icon="today" label="Erledigt" onClick={() => void act('items.done', { id: i.id })} />
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <h2>Erinnerungen</h2>
        <div className="list">
          {d?.reminders.map((r) => (
            <div key={r.id} className="row-item">
              <Icon name={r.kind === 'check' ? 'search' : 'bell'} />
              <div className="grow">
                <div>{r.text}</div>
                <div className="ob-muted small">
                  {when(r.due)}
                  {r.repeat ? ` · ${r.repeat === 'daily' ? 'täglich' : 'wöchentlich'}` : ''}
                  {r.urgency === 'high' ? ' · ruft an' : ''}
                </div>
              </div>
              <IconButton icon="trash" label="Streichen" onClick={() => void act('reminders.cancel', { id: r.id })} />
            </div>
          ))}
        </div>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void act('reminders.add', { text, at: at || nextHour() }).then(() => setText(''));
          }}
        >
          <input className="ob-input grow" placeholder="Woran soll ich erinnern?" value={text} onChange={(e) => setText(e.target.value)} />
          <WhenPicker value={at} onChange={setAt} />
          <button className="ob-btn" disabled={!text.trim()}>
            Anlegen
          </button>
        </form>
      </section>
    </div>
  );
}

function CallRow({ call: c, done }: { call: Today['calls'][number]; done(): void }) {
  const [reply, setReply] = useState('');
  const label = { held: 'wartet', ringing: 'klingelt', waiting: 'neuer Versuch folgt', accepted: 'angenommen', missed: 'verpasst', declined: 'abgelehnt', answered: 'beantwortet' }[c.state];
  return (
    <div className="row-item column-item">
      <div className="row">
        <Icon name="phone" />
        <div className="grow">
          <div>{c.text}</div>
          <div className="ob-muted small">
            {label}
            {c.reason ? `: ${c.reason}` : ''} · {when(c.created)}
          </div>
        </div>
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void call('calls.reply', { id: c.id, text: reply }).then(done);
        }}
      >
        <input className="ob-input grow" placeholder="Antworten" value={reply} onChange={(e) => setReply(e.target.value)} />
        <button className="ob-btn" data-size="sm" disabled={!reply.trim()}>
          Senden
        </button>
      </form>
    </div>
  );
}

function ChatView() {
  const chat = useChat();
  const approvals = useApprovals();
  const [who, setWho] = useWho();
  useEvent('attach', () => setWho('eddie'));
  // „Fragen“ aus einer Quelle: der Anfang der Frage steht schon im Feld
  const [prefill] = useState(() => sessionStorage.getItem('eddie.prefill') ?? '');
  useEffect(() => sessionStorage.removeItem('eddie.prefill'), []);
  const state = useAppState();
  // Claude Code und „Fragen“ gibt es so nur am PC; am Handy hat die App eigene Wege
  const local = who === 'local' && !onPhone();
  const asking = who === 'quick' && !onPhone() && !state?.quickInApp;
  return (
    <div className={asking ? 'chat-view asking' : 'chat-view'}>
      {!onPhone() && (
        <div className="chat-who">
          <WhoSwitch who={asking ? 'quick' : local ? 'local' : 'eddie'} inApp={state?.quickInApp} onChange={setWho} />
        </div>
      )}
      {asking ? (
        <QuickPane shown />
      ) : local ? (
        <LocalChat />
      ) : (
        <>
          <Messages {...chat} empty={<Empty title="Was steht an?" examples={['Was ist heute wichtig?', 'Lerne mich kennen: stell mir Fragen', 'Was weißt du über mich?']} onExample={(t) => void chat.send(t)} />} />
          <Approvals list={approvals} />
          {chat.error && <p className="note danger">{chat.error}</p>}
          <Composer onSend={chat.send} onStop={chat.stop} busy={chat.busy} initial={prefill} autoFocus attach claude />
        </>
      )}
    </div>
  );
}

export { app };
