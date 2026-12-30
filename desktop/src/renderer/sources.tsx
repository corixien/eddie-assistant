/**
 * Quellen: alles, was Eddie im Blick hat, als Liste. Antippen öffnet es ganz: Webseiten als echte Seite, Dayloop als
 * die eigene App, Kalender, Nachrichten, Stundenplan und Gmail als eigene Ansichten. Oben links geht es zurück.
 * Über „+“ sagt man Eddie im Chat, was dazukommen soll; wer lieber selbst einträgt, füllt die wenigen Felder aus.
 */
import { useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { app, call, errorText, onPhone, useApprovals, useChat, useEvent, useServer, when } from './api.ts';
import type { Status, Today } from '../../../shared/protocol.ts';
import type { ServicesState } from '../../../shared/services.ts';
import { Approvals, Composer, Eddie, Empty, Icon, IconButton, Messages } from './ui.tsx';
import { ask, Select } from './select.tsx';
import { Calendar, ChatThreads, Gmail, TimetableView } from './places.tsx';
import type { ToolNote } from '../../../shared/extensions.ts';
import { ToolRow, Tools, type ToolRef } from './tools.tsx';
import { DayloopAddress, domain, WebPage } from './web-page.tsx';

export interface Source {
  id: string;
  name: string;
  enabled: boolean;
  everyMinutes: number;
  type: 'mcp' | 'command' | 'ics' | 'imap' | 'signal' | 'browser';
  instruction: string;
  url?: string;
  host?: string;
  user?: string;
  passwordFile?: string;
  command?: string;
  server?: string;
  tool?: string;
  split?: string;
  args?: Record<string, unknown>;
}

interface Kind {
  id: string;
  label: string;
  hint: string;
  icon: string;
  color: string;
  make(): Omit<Source, 'id'>;
}

const base = { enabled: true, instruction: '' };
const messenger = (label: string, url: string, color: string): Kind => ({
  id: label.toLowerCase(),
  label,
  hint: `Ungelesenes in ${label} Web. Melde dich dafür einmal auf der Seite an.`,
  icon: 'chat',
  color,
  make: () => ({ ...base, name: label, type: 'browser', url, everyMinutes: 15 }),
});

export const KINDS: Kind[] = [
  { id: 'page', label: 'Webseite', hint: 'z. B. Schulmail oder Schulportal: in Eddie öffnen, und er meldet Änderungen', icon: 'globe', color: '#14b8a6', make: () => ({ ...base, name: '', type: 'browser', url: '', everyMinutes: 60 }) },
  { id: 'mail', label: 'E-Mail', hint: 'Ungelesene Mails aus deinem Postfach', icon: 'mail', color: '#ef4b5f', make: () => ({ ...base, name: 'Mail', type: 'imap', host: 'imap.gmail.com', user: '', everyMinutes: 15 }) },
  { id: 'calendar', label: 'Kalender', hint: 'Termine aus einer iCal-Adresse', icon: 'calendar', color: '#3d8bff', make: () => ({ ...base, name: 'Kalender', type: 'ics', url: '', everyMinutes: 60 }) },
  messenger('WhatsApp', 'https://web.whatsapp.com', '#3fbf5f'),
  messenger('Telegram', 'https://web.telegram.org', '#2e9fe6'),
  messenger('Discord', 'https://discord.com/channels/@me', '#7c7cf5'),
  { id: 'signal', label: 'Signal', hint: 'Braucht signal-cli auf dem Server', icon: 'send', color: '#3a76f0', make: () => ({ ...base, name: 'Signal', type: 'signal', everyMinutes: 5 }) },
  { id: 'command', label: 'Befehl', hint: 'Für Fortgeschrittene: ein Befehl auf dem Server', icon: 'terminal', color: '#97979e', make: () => ({ ...base, name: 'Befehl', type: 'command', command: '', split: 'blocks', everyMinutes: 60 }) },
  { id: 'mcp', label: 'MCP-Werkzeug', hint: 'Für Fortgeschrittene: ein Werkzeug eines MCP-Servers', icon: 'bot', color: '#f2b01e', make: () => ({ ...base, name: 'MCP', type: 'mcp', server: '', tool: '', args: {}, split: 'blocks', everyMinutes: 60 }) },
];

export function kindOf(s: Source): Kind {
  const host = domain(s.url ?? '');
  const id =
    s.type === 'imap' ? 'mail'
    : s.type === 'ics' ? 'calendar'
    : s.type === 'browser' ? (/whatsapp/.test(host) ? 'whatsapp' : /telegram/.test(host) ? 'telegram' : /discord/.test(host) ? 'discord' : 'page')
    : s.type;
  return KINDS.find((k) => k.id === id)!;
}

interface Look {
  icon: string;
  color: string;
}

/** Ein Postfach im Netz sieht auch wie eines aus. */
const lookOf = (s: Source): Look => (s.type === 'browser' && /^(web)?mail\./.test(domain(s.url ?? '')) ? { icon: 'mail', color: '#ef4b5f' } : kindOf(s));

/** Die eingebauten Ansichten. */
const PLACES = [
  { id: 'dayloop', name: 'Dayloop', hint: 'Aufgaben, Kalender, Gewohnheiten', about: 'meinen Aufgaben in Dayloop', icon: 'check', color: '#7c7cf5' },
  { id: 'calendar', name: 'Kalender', hint: 'Handy-Termine und Fristen', about: 'meinem Kalender', icon: 'calendar', color: '#3d8bff' },
  { id: 'messages', name: 'Nachrichten', hint: 'Messenger vom Handy', about: 'meinen Nachrichten', icon: 'chat', color: '#3fbf5f' },
  { id: 'timetable', name: 'Stundenplan', hint: 'Aus deinem Google-Sheet', about: 'meinem Stundenplan', icon: 'clock', color: '#f2b01e' },
  { id: 'gmail', name: 'Gmail', hint: 'Posteingang', about: 'meinen Gmail-Mails', icon: 'mail', color: '#ef4b5f' },
] as const;
type Place = (typeof PLACES)[number];

const INTERVALS = [5, 15, 30, 60, 180, 720];
const every = (m: number) => (m < 60 ? `alle ${m} min` : m === 60 ? 'stündlich' : `alle ${m / 60} h`);

export const slug = (name: string, taken: string[]) => {
  const base = name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'quelle';
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
};

function Tile({ look }: { look: Look }) {
  return (
    <span className="source-icon" style={{ '--c': look.color } as CSSProperties}>
      <Icon name={look.icon} />
    </span>
  );
}

const WISHES = ['Meinen Vertretungsplan', 'Mein E-Mail-Postfach', 'Meinen Kalender', 'WhatsApp'];

/** Der Chat mit Eddie, um Quellen einzurichten: derselbe Chat wie sonst, hier nur ab dem Öffnen gezeigt. */
function SourceChat({ onClose, onManual }: { onClose(): void; onManual(): void }) {
  const chat = useChat();
  const approvals = useApprovals();
  const [since] = useState(() => Date.now() - 2000);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && onClose();
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="sheet-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-label="Quelle mit Eddie hinzufügen">
        <header className="popup-head">
          <strong>Quelle hinzufügen</strong>
          <span className="grow" />
          <button className="ob-btn" data-size="sm" data-variant="ghost" onClick={onManual}>
            Von Hand
          </button>
          <IconButton icon="close" label="Schließen" onClick={onClose} />
        </header>
        <Messages
          messages={chat.messages.filter((m) => m.ts >= since)}
          streaming={chat.streaming}
          activity={chat.activity}
          busy={chat.busy}
          empty={
            <Empty title="Was soll ich im Blick behalten?" examples={WISHES} onExample={(t) => void chat.send(`Behalte bitte Folgendes für mich im Blick und richte die Quelle ein: ${t}.`)}>
              Sag es in deinen Worten. Ich richte es ein und frage dich vorher.
            </Empty>
          }
        />
        <Approvals list={approvals} />
        {chat.error && <p className="note danger">{chat.error}</p>}
        <Composer onSend={chat.send} onStop={chat.stop} busy={chat.busy} placeholder="Was soll dazukommen?" autoFocus attach />
      </div>
    </div>
  );
}

/** Kopf einer geöffneten Quelle: links zurück zur Liste, rechts, was man hier tun kann. */
function Head({ look, title, sub, back, children }: { look: Look; title: string; sub?: ReactNode; back(): void; children?: ReactNode }) {
  return (
    <header className="source-head">
      <IconButton icon="back" label="Zurück zu den Quellen" onClick={back} />
      <Tile look={look} />
      <div className="source-title">
        <h1 className="clip">{title}</h1>
        {sub && <span className="ob-muted small clip">{sub}</span>}
      </div>
      <div className="source-actions">{children}</div>
    </header>
  );
}

/** Zum Chat mit Eddie, der Text steht schon im Feld. */
function talkTo(text: string, goChat: () => void): void {
  if (onPhone()) return void app('native.chat', { text });
  sessionStorage.setItem('eddie.prefill', text);
  localStorage.setItem('chat.who', 'eddie');
  dispatchEvent(new Event('eddie:who'));
  goChat();
}

function AskEddie({ about, goChat }: { about: string; goChat(): void }) {
  return (
    <button
      type="button"
      className="ob-btn source-ask"
      data-size="sm"
      title="Eddie dazu fragen"
      aria-label="Eddie dazu fragen"
      onClick={() => talkTo(`Zu ${about}: `, goChat)}
    >
      <Eddie size={16} />
      <span>Fragen</span>
    </button>
  );
}

/** Die drei Reiter von „Quellen“: was Eddie im Blick hat, sein Browser, und die Programme und Verbindungen. */
export type Pane = 'overview' | 'browser' | 'tools';
const PANES: [Pane, string][] = [
  ['overview', 'Übersicht'],
  ['browser', 'Browser'],
  ['tools', 'CLI & MCP'],
];

export function PaneTabs({ pane, onPane }: { pane: Pane; onPane(pane: Pane): void }) {
  return (
    <div className="seg panes" role="tablist" aria-label="Quellen">
      {PANES.map(([id, label]) => (
        <button key={id} type="button" role="tab" aria-selected={pane === id} onClick={() => onPane(id)}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function Sources({ goChat, pane, onPane, browser }: { goChat(): void; pane: Pane; onPane(pane: Pane): void; browser: ReactNode }) {
  const settings = useServer<{ watchers: Source[]; mcpServers: Record<string, unknown>; toolNotes: ToolNote[] }>('settings.get', undefined, ['settings']);
  const status = useServer<Status>('status.get', undefined, ['today', 'settings']);
  const services = useServer<ServicesState>('services.state', undefined, ['settings']);
  const [form, setForm] = useState<{ source: Source; secret: string; fresh: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [adding, setAdding] = useState<'chat' | 'manual' | null>(null);
  /** „p:dayloop“ für eine eingebaute Ansicht, „s:<id>“ für eine Quelle */
  const [open, setOpen] = useState<string | null>(null);
  /** das Programm oder die Verbindung, deren Auftrag gerade offen ist */
  const [tool, setTool] = useState<ToolRef | null>(null);
  const notes = settings.data?.toolNotes ?? [];
  const list = settings.data?.watchers ?? [];
  const place = PLACES.find((p) => open === `p:${p.id}`);
  const source = list.find((s) => open === `s:${s.id}`);
  const inside = !!place || !!source;

  useEffect(() => {
    const t = setInterval(() => void status.reload(), 20_000);
    return () => clearInterval(t);
  }, [status.reload]);

  const close = () => (setOpen(null), setForm(null), setError(null));
  // am Handy gehört „Zurück“ der App: sie muss wissen, ob hier noch etwas offen ist
  useEffect(() => {
    if (onPhone()) void app('native.detail', { open: inside }).catch(() => {});
    return () => void (onPhone() && app('native.detail', { open: false }).catch(() => {}));
  }, [inside]);
  useEvent('native.back', close);
  useEffect(() => {
    if (!inside) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && !(e.target as HTMLElement).closest('input, textarea, dialog') && close();
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [inside]);

  const save = async (watchers: Source[]) => {
    try {
      await call('settings.set', { patch: { watchers } });
      setError(null);
      await settings.reload();
      void status.reload();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    }
  };
  const run = async (id: string) => {
    setRunning(id);
    await call('watchers.run', { id }).catch((e) => setError(errorText(e)));
    setRunning(null);
    void status.reload();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const { source: edited, secret, fresh } = form!;
    const id = fresh ? slug(edited.name, list.map((s) => s.id)) : edited.id;
    let next: Source = { ...edited, id };
    try {
      if (next.type === 'browser' && next.url && !/^https?:\/\//i.test(next.url)) next = { ...next, url: `https://${next.url}` };
      if (secret) next = { ...next, passwordFile: await call<string>('sources.secret', { id, password: secret }) };
      if (next.type === 'imap' && !next.passwordFile) throw new Error('Trag das App-Passwort ein.');
      // das eingetragene Passwort schaltet ein von Eddie angelegtes Postfach ein
      if (secret && next.type === 'imap' && !edited.passwordFile) next = { ...next, enabled: true };
    } catch (failure) {
      return setError(errorText(failure));
    }
    if (!(await save(fresh ? [...list, next] : list.map((s) => (s.id === id ? next : s))))) return;
    setForm(null);
    // eine neue Seite gleich zeigen, damit man sich anmelden kann
    if (fresh && next.type === 'browser') setOpen(`s:${id}`);
    if (next.enabled) void run(id);
  };

  const remove = async (gone: Source) => {
    if (!(await ask(`„${gone.name}“ entfernen? Bereits Gefundenes bleibt im Archiv.`, 'Entfernen'))) return;
    if (!(await save(list.filter((s) => s.id !== gone.id)))) return;
    void app('web.source.close', { key: gone.id }).catch(() => {});
    close();
  };

  const editor = form && (
    <SourceForm
      form={form}
      servers={Object.keys(settings.data?.mcpServers ?? {})}
      error={error}
      onChange={(patch, secret) => setForm((f) => f && { ...f, source: { ...f.source, ...patch }, secret: secret ?? f.secret })}
      onSubmit={(e) => void submit(e)}
      onCancel={() => (setForm(null), setError(null))}
      onRemove={() => void remove(form.source)}
    />
  );

  /** „geprüft heute, 07:12“, „nur ansehen“, der Fehler … */
  const stateOf = (s: Source): { text: string; bad: boolean } => {
    const state = status.data?.watchers.find((w) => w.id === s.id);
    if (running === s.id) return { text: 'prüft gerade …', bad: false };
    if (s.type === 'imap' && !s.passwordFile) return { text: 'App-Passwort fehlt', bad: true };
    if (!s.enabled) return { text: s.type === 'browser' ? 'nur ansehen' : 'aus', bad: false };
    if (state?.error) return { text: state.error, bad: true };
    return { text: state?.lastRun ? `geprüft ${when(state.lastRun)}` : `wird ${every(s.everyMinutes)} geprüft`, bad: false };
  };

  const tabs = <PaneTabs pane={pane} onPane={(next) => (close(), setAdding(null), setTool(null), onPane(next))} />;
  const header = (action?: ReactNode) => (
    <>
      <header className="view-head">
        <h1>Quellen</h1>
        {action}
      </header>
      {tabs}
    </>
  );

  if (pane === 'browser')
    return (
      <div className="quellen-browser">
        <div className="quellen-bar">{tabs}</div>
        {browser}
      </div>
    );
  if (pane === 'tools') return <Tools head={header()} open={tool} onOpen={setTool} talk={(text) => talkTo(text, goChat)} />;

  if (place) return <PlaceView place={place} dayloop={services.data?.dayloop ?? null} saved={() => void services.reload()} back={close} goChat={goChat} />;

  if (source) {
    const state = stateOf(source);
    const about = `meiner Quelle „${source.name}“`;
    const pen = <IconButton icon="pen" label={form ? 'Ändern beenden' : 'Ändern'} pressed={!!form} onClick={() => (setError(null), setForm(form ? null : { source, secret: '', fresh: false }))} />;
    if (source.type === 'browser' && source.url)
      return (
        <WebPage
          key={source.id}
          pageKey={source.id}
          url={source.url}
          eddie
          cover={editor || undefined}
          head={(page, controls) => (
            <Head look={lookOf(source)} title={source.name} back={close} sub={<span className={state.bad ? 'danger-text' : undefined}>{[domain(page?.url || source.url!), page?.shared && 'Eddie sieht mit', state.text].filter(Boolean).join(' · ')}</span>}>
              {controls}
              {!form && <AskEddie about={about} goChat={goChat} />}
              {pen}
            </Head>
          )}
        />
      );
    return (
      <div className="source-view">
        <Head look={lookOf(source)} title={source.name} back={close} sub={<span className={state.bad ? 'danger-text' : undefined}>{state.text}</span>}>
          <IconButton icon="refresh" label="Jetzt prüfen" disabled={running === source.id} onClick={() => void run(source.id)} />
          <AskEddie about={about} goChat={goChat} />
          {pen}
        </Head>
        <div className="source-body">
          <div className="column">
            {error && !form && <p className="note danger">{error}</p>}
            {editor || <Findings source={source} />}
          </div>
        </div>
      </div>
    );
  }

  const row = (key: string, look: Look, name: string, detail: string, more: { bad?: boolean; off?: boolean } = {}) => (
    <button key={key} type="button" className={`source-row ob-section${more.off ? ' off' : ''}`} onClick={() => (setError(null), setForm(null), setAdding(null), setOpen(key))}>
      <Tile look={look} />
      <span className="source-text">
        <strong className="clip">{name}</strong>
        <span className={`small clip ${more.bad ? 'danger-text' : 'ob-muted'}`}>{detail}</span>
      </span>
      <Icon name="chevron" />
    </button>
  );

  return (
    <div className="column wide sources">
      {header(
        <button className="round primary source-add" aria-label="Quelle hinzufügen" title="Quelle hinzufügen" onClick={() => setAdding('chat')}>
          <Icon name="plus" />
        </button>,
      )}
      {(error || settings.error) && !form && <p className="note danger">{error ?? settings.error}</p>}
      {adding === 'chat' && <SourceChat onClose={() => setAdding(null)} onManual={() => (setForm(null), setAdding('manual'))} />}

      {editor}
      {!form && adding === 'manual' && (
        <section>
          <div className="row">
            <h2 className="grow">Von Hand eintragen</h2>
            <IconButton icon="close" label="Doch nicht" onClick={() => setAdding(null)} />
          </div>
          <div className="source-kinds">
            {KINDS.map((kind) => (
              <button key={kind.id} className="ob-card source-kind" onClick={() => (setAdding(null), setForm({ source: { id: '', ...kind.make() }, secret: '', fresh: true }))}>
                <Tile look={kind} />
                <strong>{kind.label}</strong>
                <span className="ob-muted small">{kind.hint}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section>
        <h2>Seiten und Prüfungen</h2>
        {!list.length && settings.data && <p className="ob-muted">Noch keine. Tipp auf + und sag Eddie, was er für dich im Blick behalten soll.</p>}
        <div className="source-grid">
          {list.map((s) => {
            const state = stateOf(s);
            const where = s.type === 'browser' ? domain(s.url ?? '') : '';
            return row(`s:${s.id}`, lookOf(s), s.name, [where, state.text].filter(Boolean).join(' · '), { bad: state.bad, off: !s.enabled && s.type !== 'browser' });
          })}
        </div>
      </section>

      {!!notes.length && (
        <section>
          <h2>Programme und Verbindungen</h2>
          <div className="source-grid">
            {notes.map((n) => (
              <ToolRow key={`${n.kind}:${n.name}`} tool={n} detail={n.task} onClick={() => (setTool({ kind: n.kind, name: n.name }), onPane('tools'))} />
            ))}
          </div>
        </section>
      )}

      <section>
        <h2>Deine Ansichten</h2>
        <div className="source-grid">{PLACES.map((p) => row(`p:${p.id}`, p, p.name, p.hint))}</div>
      </section>
    </div>
  );
}

/** Eine der eingebauten Ansichten. */
function PlaceView({ place, dayloop, saved, back, goChat }: { place: Place; dayloop: string | null; saved(): void; back(): void; goChat(): void }) {
  const [round, setRound] = useState(0);
  const [editing, setEditing] = useState(false);
  const askEddie = <AskEddie about={place.about} goChat={goChat} />;
  const head = (sub: string, children?: ReactNode) => (
    <Head look={place} title={place.name} sub={sub} back={back}>
      {children}
    </Head>
  );
  const done = () => (setEditing(false), saved());

  if (place.id === 'dayloop' && dayloop)
    return (
      <WebPage
        pageKey="p_dayloop"
        url={dayloop}
        eddie={false}
        cover={editing ? <DayloopAddress current={dayloop} saved={done} /> : undefined}
        head={(_page, controls) =>
          head(
            domain(dayloop),
            <>
              {controls}
              {!editing && askEddie}
              <IconButton icon="pen" label={editing ? 'Ändern beenden' : 'Adresse ändern'} pressed={editing} onClick={() => setEditing(!editing)} />
            </>,
          )
        }
      />
    );

  return (
    <div className="source-view">
      {head(
        place.hint,
        <>
          {place.id === 'gmail' && (
            <button type="button" className="ob-btn" data-size="sm" onClick={() => void app(onPhone() ? 'openExternal' : 'openOutside', { url: 'https://mail.google.com/mail/' })}>
              <Icon name="external" />
              <span>Gmail öffnen</span>
            </button>
          )}
          {(place.id === 'calendar' || place.id === 'gmail' || place.id === 'messages') && <IconButton icon="refresh" label="Neu laden" onClick={() => setRound((n) => n + 1)} />}
          {place.id !== 'dayloop' && askEddie}
        </>,
      )}
      <div className="source-body">
        {place.id === 'dayloop' ? (
          dayloop === null ? <p className="ob-muted loading column">Lädt …</p> : <DayloopAddress current="" saved={done} />
        ) : (
          <div className="column" key={round}>
            {place.id === 'calendar' && <Calendar />}
            {place.id === 'messages' && <ChatThreads />}
            {place.id === 'timetable' && <TimetableView />}
            {place.id === 'gmail' && <Gmail fresh={round > 0} />}
          </div>
        )}
      </div>
    </div>
  );
}

/** Was eine Quelle ohne Seite gefunden hat und noch offen ist. */
function Findings({ source }: { source: Source }) {
  const today = useServer<Today>('today.get', undefined, ['today']);
  const items = today.data?.items.filter((i) => i.source === source.name) ?? [];
  return (
    <section>
      <h2>Offene Funde</h2>
      {today.data && !items.length && <p className="ob-muted">Nichts Offenes.</p>}
      <div className="list">
        {items.map((i) => (
          <div key={i.id} className="row-item">
            <span className={`level ${i.level}`} />
            <div className="grow">
              <div>{i.summary || i.title}</div>
              <div className="ob-muted small">{when(i.ts)}</div>
            </div>
            <IconButton icon="today" label="Erledigt" onClick={() => void call('items.done', { id: i.id }).then(() => today.reload())} />
          </div>
        ))}
      </div>
    </section>
  );
}

function SourceForm({ form, servers, error, onChange, onSubmit, onCancel, onRemove }: {
  form: { source: Source; secret: string; fresh: boolean };
  servers: string[];
  error: string | null;
  onChange(patch: Partial<Source>, secret?: string): void;
  onSubmit(e: FormEvent): void;
  onCancel(): void;
  onRemove(): void;
}) {
  const { source: s, secret, fresh } = form;
  const kind = kindOf(s);
  const [tabs, setTabs] = useState<{ title: string; url: string }[]>([]);
  // eine Webseite lässt sich auch aus den offenen Tabs wählen
  useEffect(() => {
    if (kind.id === 'page' && fresh) void call<{ tabs: { title: string; url: string; mine: boolean }[] }>('browser.view').then((v) => setTabs(v.tabs.filter((t) => !t.mine && /^https?:/.test(t.url))), () => {});
  }, [kind.id, fresh]);

  const field = (label: string, value: string, set: (v: string) => void, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="field">
      <span>{label}</span>
      <input className="ob-input" value={value} onChange={(e) => set(e.target.value)} {...props} />
    </label>
  );

  return (
    <form className="ob-card form source-form" onSubmit={onSubmit}>
      <div className="row">
        <Tile look={lookOf(s)} />
        <h3 className="grow">{fresh ? `${kind.label} hinzufügen` : 'Ändern'}</h3>
        {!fresh && <IconButton icon="trash" label="Quelle entfernen" onClick={onRemove} />}
      </div>
      <p className="ob-muted small">{kind.hint}</p>
      {field('Name', s.name, (name) => onChange({ name }), { required: true, maxLength: 60, placeholder: kind.id === 'page' ? 'z. B. Schulmail' : undefined })}
      {s.type === 'imap' && (
        <>
          {field('E-Mail-Adresse', s.user ?? '', (user) => onChange({ user }), { type: 'email', required: true, placeholder: 'du@gmail.com' })}
          {field(fresh ? 'App-Passwort' : 'Neues App-Passwort (leer = unverändert)', secret, (v) => onChange({}, v), { type: 'password', autoComplete: 'off' })}
          {field('Posteingangsserver (IMAP)', s.host ?? '', (host) => onChange({ host }), { required: true })}
          <p className="ob-muted small">Bei Gmail ein App-Passwort anlegen (myaccount.google.com/apppasswords), nicht dein normales Passwort. Eddie liest nur, er verschickt nichts.</p>
        </>
      )}
      {(s.type === 'ics' || s.type === 'browser') && field(s.type === 'ics' ? 'iCal-Adresse' : 'Adresse der Seite', s.url ?? '', (url) => onChange({ url }), { required: true, placeholder: 'https://…' })}
      {!!tabs.length && (
        <div className="chips">
          {tabs.map((t) => (
            <button key={t.url} type="button" className={`chip ${s.url === t.url ? 'active' : ''}`} title={t.url} onClick={() => onChange({ url: t.url, name: !s.name && t.title ? t.title.slice(0, 60) : s.name })}>
              {t.title || t.url}
            </button>
          ))}
        </div>
      )}
      {s.type === 'command' && field('Befehl', s.command ?? '', (command) => onChange({ command }), { required: true })}
      {s.type === 'mcp' && (
        <>
          <label className="field">
            <span>MCP-Server (Quellen → CLI &amp; MCP)</span>
            <Select label="MCP-Server" value={s.server ?? ''} onChange={(server) => onChange({ server })} choices={servers.map((name) => ({ value: name, label: name }))} />
          </label>
          {field('Werkzeug', s.tool ?? '', (tool) => onChange({ tool }), { required: true })}
        </>
      )}
      <label className="toggle-row">
        <span>
          <span>Eddie behält das im Blick</span>
          <span className="ob-muted small">{s.type === 'browser' ? 'Er sieht regelmäßig nach und meldet Neues. Braucht die Seite eine Anmeldung, melde dich hier einmal am PC an.' : 'Er sieht regelmäßig nach und meldet Neues.'}</span>
        </span>
        <input type="checkbox" className="switch" aria-label="Eddie behält das im Blick" checked={s.enabled} onChange={(e) => onChange({ enabled: e.target.checked })} />
      </label>
      {s.enabled && (
        <>
          <label className="field">
            <span>Worauf soll Eddie achten?</span>
            <textarea className="ob-input" rows={2} value={s.instruction} placeholder="z. B. Ausfälle und Vertretungen meiner Klasse sind wichtig" onChange={(e) => onChange({ instruction: e.target.value })} />
          </label>
          <div className="field">
            <span>Wie oft?</span>
            <div className="seg" role="radiogroup" aria-label="Wie oft">
              {INTERVALS.map((m) => (
                <button key={m} type="button" role="radio" aria-checked={s.everyMinutes === m} aria-selected={s.everyMinutes === m} onClick={() => onChange({ everyMinutes: m })}>
                  {m < 60 ? `${m} min` : `${m / 60} h`}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
      {error && <p className="note danger">{error}</p>}
      <div className="row">
        <button type="button" className="ob-btn" data-variant="ghost" onClick={onCancel}>
          Abbrechen
        </button>
        <button className="ob-btn" data-variant="primary">
          {fresh ? 'Hinzufügen' : 'Speichern'}
        </button>
      </div>
    </form>
  );
}
