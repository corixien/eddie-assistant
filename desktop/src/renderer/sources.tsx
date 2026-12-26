/**
 * Quellen: was Eddie regelmäßig prüft, als Liste. Über „+“ sagt man ihm im Chat, was dazukommen soll; wer lieber selbst
 * einträgt, wählt eine Art und füllt die wenigen Felder aus.
 */
import { useEffect, useState, type FormEvent } from 'react';
import { call, errorText, useApprovals, useChat, useServer, when } from './api.ts';
import type { Status } from '../../../shared/protocol.ts';
import { Approvals, Composer, Empty, Icon, IconButton, Messages } from './ui.tsx';
import { ask, Select } from './select.tsx';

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
  hint: `Ungelesenes in ${label} Web. Melde dich dafür einmal im Browser an.`,
  icon: 'chat',
  color,
  make: () => ({ ...base, name: label, type: 'browser', url, everyMinutes: 15 }),
});

export const KINDS: Kind[] = [
  { id: 'mail', label: 'E-Mail', hint: 'Ungelesene Mails aus deinem Postfach', icon: 'mail', color: '#ef4b5f', make: () => ({ ...base, name: 'Mail', type: 'imap', host: 'imap.gmail.com', user: '', everyMinutes: 15 }) },
  { id: 'calendar', label: 'Kalender', hint: 'Termine aus einer iCal-Adresse', icon: 'calendar', color: '#3d8bff', make: () => ({ ...base, name: 'Kalender', type: 'ics', url: '', everyMinutes: 60 }) },
  { id: 'page', label: 'Webseite', hint: 'z. B. Vertretungsplan oder Schulportal; Eddie meldet Änderungen', icon: 'globe', color: '#14b8a6', make: () => ({ ...base, name: 'Vertretungsplan', type: 'browser', url: '', everyMinutes: 60 }) },
  messenger('WhatsApp', 'https://web.whatsapp.com', '#3fbf5f'),
  messenger('Telegram', 'https://web.telegram.org', '#2e9fe6'),
  messenger('Discord', 'https://discord.com/channels/@me', '#7c7cf5'),
  { id: 'signal', label: 'Signal', hint: 'Braucht signal-cli auf dem Server', icon: 'send', color: '#3a76f0', make: () => ({ ...base, name: 'Signal', type: 'signal', everyMinutes: 5 }) },
  { id: 'command', label: 'Befehl', hint: 'Für Fortgeschrittene: ein Befehl auf dem Server', icon: 'terminal', color: '#97979e', make: () => ({ ...base, name: 'Befehl', type: 'command', command: '', split: 'blocks', everyMinutes: 60 }) },
  { id: 'mcp', label: 'MCP-Werkzeug', hint: 'Für Fortgeschrittene: ein Werkzeug eines MCP-Servers', icon: 'bot', color: '#f2b01e', make: () => ({ ...base, name: 'MCP', type: 'mcp', server: '', tool: '', args: {}, split: 'blocks', everyMinutes: 60 }) },
];

export function kindOf(s: Source): Kind {
  const host = (() => {
    try {
      return new URL(s.url ?? '').hostname;
    } catch {
      return '';
    }
  })();
  const id =
    s.type === 'imap' ? 'mail'
    : s.type === 'ics' ? 'calendar'
    : s.type === 'browser' ? (/whatsapp/.test(host) ? 'whatsapp' : /telegram/.test(host) ? 'telegram' : /discord/.test(host) ? 'discord' : 'page')
    : s.type;
  return KINDS.find((k) => k.id === id)!;
}

const INTERVALS = [5, 15, 30, 60, 180, 720];
const every = (m: number) => (m < 60 ? `alle ${m} min` : m === 60 ? 'stündlich' : `alle ${m / 60} h`);

export const slug = (name: string, taken: string[]) => {
  const base = name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'quelle';
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
};

function Tile({ kind }: { kind: Kind }) {
  return (
    <span className="source-icon" style={{ '--c': kind.color } as React.CSSProperties}>
      <Icon name={kind.icon} />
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

export function Sources() {
  const settings = useServer<{ watchers: Source[]; mcpServers: Record<string, unknown> }>('settings.get', undefined, ['settings']);
  const status = useServer<Status>('status.get', undefined, ['today', 'settings']);
  const [form, setForm] = useState<{ source: Source; secret: string; fresh: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [adding, setAdding] = useState<'chat' | 'manual' | null>(null);
  const list = settings.data?.watchers ?? [];

  useEffect(() => {
    const t = setInterval(() => void status.reload(), 20_000);
    return () => clearInterval(t);
  }, [status.reload]);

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
    const { source, secret, fresh } = form!;
    const id = fresh ? slug(source.name, list.map((s) => s.id)) : source.id;
    let next: Source = { ...source, id };
    try {
      if (secret) next = { ...next, passwordFile: await call<string>('sources.secret', { id, password: secret }) };
      if (next.type === 'imap' && !next.passwordFile) throw new Error('Trag das App-Passwort ein.');
      // das eingetragene Passwort schaltet ein von Eddie angelegtes Postfach ein
      if (secret && next.type === 'imap' && !source.passwordFile) next = { ...next, enabled: true };
    } catch (failure) {
      return setError(errorText(failure));
    }
    if (await save(fresh ? [...list, next] : list.map((s) => (s.id === id ? next : s)))) {
      setForm(null);
      void run(id);
    }
  };

  return (
    <div className="column wide">
      <header className="view-head">
        <h1>Quellen</h1>
        <button className="round primary source-add" aria-label="Quelle hinzufügen" title="Quelle hinzufügen" onClick={() => setAdding('chat')}>
          <Icon name="plus" />
        </button>
      </header>
      <p className="ob-muted">Was Eddie für dich im Blick behält. Geprüft wird ohne Claude; nur Neues wird günstig eingeordnet.</p>
      {(error || settings.error) && <p className="note danger">{error ?? settings.error}</p>}
      {adding === 'chat' && <SourceChat onClose={() => setAdding(null)} onManual={() => setAdding('manual')} />}

      {!list.length && !form && adding !== 'manual' && settings.data && (
        <Empty title="Noch keine Quelle">Tipp auf + und sag Eddie, was er für dich im Blick behalten soll.</Empty>
      )}
      {!!list.length && (
        <section>
          <div className="source-list">
            {list.map((s) => {
              const kind = kindOf(s);
              const state = status.data?.watchers.find((w) => w.id === s.id);
              return (
                <article key={s.id} className={`ob-card source ${s.enabled ? '' : 'off'}`}>
                  <Tile kind={kind} />
                  <div className="grow">
                    <strong className="clip block">{s.name}</strong>
                    <span className={`small block ${state?.error ? 'danger-text' : 'ob-muted'}`}>
                      {state?.error ?? (s.type === 'imap' && !s.passwordFile ? 'App-Passwort fehlt: auf den Stift tippen' : !s.enabled ? 'aus' : running === s.id ? 'prüft gerade …' : state?.lastRun ? `geprüft ${when(state.lastRun)} · ${every(s.everyMinutes)}` : every(s.everyMinutes))}
                    </span>
                  </div>
                  <IconButton icon="refresh" label="Jetzt prüfen" disabled={running === s.id} onClick={() => void run(s.id)} />
                  <IconButton icon="pen" label="Ändern" onClick={() => setForm({ source: s, secret: '', fresh: false })} />
                  <input type="checkbox" className="switch" aria-label={`${s.name} eingeschaltet`} checked={s.enabled} onChange={(e) => void save(list.map((x) => (x.id === s.id ? { ...x, enabled: e.target.checked } : x)))} />
                </article>
              );
            })}
          </div>
        </section>
      )}

      {form ? (
        <SourceForm
          form={form}
          servers={Object.keys(settings.data?.mcpServers ?? {})}
          onChange={(patch, secret) => setForm((f) => f && { ...f, source: { ...f.source, ...patch }, secret: secret ?? f.secret })}
          onSubmit={(e) => void submit(e)}
          onCancel={() => setForm(null)}
          onRemove={async () => {
            if ((await ask(`„${form.source.name}“ entfernen? Bereits Gefundenes bleibt im Archiv.`, 'Entfernen')) && (await save(list.filter((s) => s.id !== form.source.id)))) setForm(null);
          }}
        />
      ) : adding === 'manual' && (
        <section>
          <div className="row">
            <h2 className="grow">Von Hand eintragen</h2>
            <IconButton icon="close" label="Doch nicht" onClick={() => setAdding(null)} />
          </div>
          <div className="source-kinds">
            {KINDS.map((kind) => (
              <button key={kind.id} className="ob-card source-kind" onClick={() => (setAdding(null), setForm({ source: { id: '', ...kind.make() }, secret: '', fresh: true }))}>
                <Tile kind={kind} />
                <strong>{kind.label}</strong>
                <span className="ob-muted small">{kind.hint}</span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function SourceForm({ form, servers, onChange, onSubmit, onCancel, onRemove }: {
  form: { source: Source; secret: string; fresh: boolean };
  servers: string[];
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
    if (kind.id === 'page') void call<{ tabs: { title: string; url: string; mine: boolean }[] }>('browser.view').then((v) => setTabs(v.tabs.filter((t) => !t.mine && /^https?:/.test(t.url))), () => {});
  }, [kind.id]);

  const field = (label: string, value: string, set: (v: string) => void, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="field">
      <span>{label}</span>
      <input className="ob-input" value={value} onChange={(e) => set(e.target.value)} {...props} />
    </label>
  );

  return (
    <form className="ob-card form source-form" onSubmit={onSubmit}>
      <div className="row">
        <Tile kind={kind} />
        <h3 className="grow">{fresh ? `${kind.label} hinzufügen` : s.name}</h3>
        {!fresh && <IconButton icon="trash" label="Quelle entfernen" onClick={onRemove} />}
      </div>
      <p className="ob-muted small">{kind.hint}</p>
      {field('Name', s.name, (name) => onChange({ name }), { required: true, maxLength: 60 })}
      {s.type === 'imap' && (
        <>
          {field('E-Mail-Adresse', s.user ?? '', (user) => onChange({ user }), { type: 'email', required: true, placeholder: 'du@gmail.com' })}
          {field(fresh ? 'App-Passwort' : 'Neues App-Passwort (leer = unverändert)', secret, (v) => onChange({}, v), { type: 'password', autoComplete: 'off' })}
          {field('Posteingangsserver (IMAP)', s.host ?? '', (host) => onChange({ host }), { required: true })}
          <p className="ob-muted small">Bei Gmail ein App-Passwort anlegen (myaccount.google.com/apppasswords), nicht dein normales Passwort. Eddie liest nur, er verschickt nichts.</p>
        </>
      )}
      {(s.type === 'ics' || kind.id === 'page') && field(s.type === 'ics' ? 'iCal-Adresse' : 'Adresse der Seite', s.url ?? '', (url) => onChange({ url }), { required: true, placeholder: 'https://…' })}
      {kind.id === 'page' && !!tabs.length && (
        <div className="chips">
          {tabs.map((t) => (
            <button key={t.url} type="button" className={`chip ${s.url === t.url ? 'active' : ''}`} title={t.url} onClick={() => onChange({ url: t.url, name: fresh && t.title ? t.title.slice(0, 60) : s.name })}>
              {t.title || t.url}
            </button>
          ))}
        </div>
      )}
      {s.type === 'command' && field('Befehl', s.command ?? '', (command) => onChange({ command }), { required: true })}
      {s.type === 'mcp' && (
        <>
          <label className="field">
            <span>MCP-Server (Einstellungen → Erweiterungen)</span>
            <Select label="MCP-Server" value={s.server ?? ''} onChange={(server) => onChange({ server })} choices={servers.map((name) => ({ value: name, label: name }))} />
          </label>
          {field('Werkzeug', s.tool ?? '', (tool) => onChange({ tool }), { required: true })}
        </>
      )}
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
