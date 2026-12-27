/** Die Seite „Dienste“: Kalender, Aufgaben, Post, Schule und Nachrichten an einem Ort. */
import { useState, type ReactNode } from 'react';
import { app, call, errorText, onPhone, time, useServer, when } from './api.ts';
import type { LoginStart } from '../../../shared/extensions.ts';
import { CHAT_APPS, type Agenda, type Appointment, type ChatApp, type Mail, type MailAccount, type MailBody, type SchoolInfo, type ServicesState, type Task, type Thread, type Timetable } from '../../../shared/services.ts';
import { Icon, IconButton } from './ui.tsx';
import { ask, nextHour, WhenPicker } from './select.tsx';

const TABS = [
  ['calendar', 'Kalender'],
  ['tasks', 'Aufgaben'],
  ['mail', 'Post'],
  ['school', 'Schule'],
  ['messages', 'Nachrichten'],
] as const;
type Tab = (typeof TABS)[number][0];

const remembered = <T extends string>(key: string, fallback: T) => (localStorage.getItem(key) as T | null) ?? fallback;

function useRemembered<T extends string>(key: string, fallback: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => remembered(key, fallback));
  return [value, (next) => (localStorage.setItem(key, next), setValue(next))];
}

/** „2026-12-28“ als „Heute“, „Morgen“ oder „Mo., 28.12.“ */
export function dayName(day: string, now = new Date()): string {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(y!, m! - 1, d!);
  const days = Math.round((date.getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000);
  if (days === 0) return 'Heute';
  if (days === 1) return 'Morgen';
  if (days === -1) return 'Gestern';
  return date.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' });
}

export function Services() {
  const [tab, setTab] = useRemembered<Tab>('eddie.services', 'calendar');
  const [round, setRound] = useState(0);
  const state = useServer<ServicesState>('services.state', undefined, ['settings']);
  const needsWebsite = state.data && state.data.website.state !== 'ready' && tab !== 'messages';

  return (
    <div className="column wide services">
      <header className="view-head">
        <h1>Dienste</h1>
        <IconButton icon="refresh" label="Neu laden" onClick={() => (void state.reload(), setRound((n) => n + 1))} />
      </header>
      <div className="seg fill scroll" role="tablist" aria-label="Dienst">
        {TABS.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      {state.error && <p className="note danger">{state.error}</p>}
      {needsWebsite && <Connect state={state.data!} done={() => (void state.reload(), setRound((n) => n + 1))} />}
      <div key={`${tab}-${round}`} className="services-body">
        {tab === 'calendar' && <Calendar />}
        {tab === 'tasks' && <Tasks />}
        {tab === 'mail' && <MailPage fresh={round > 0} />}
        {tab === 'school' && <School sheet={state.data?.sheet ?? ''} sheetChanged={() => void state.reload()} />}
        {tab === 'messages' && <Messages />}
      </div>
    </div>
  );
}

/** Den Website-MCP einmal verbinden: Adresse eintragen und anmelden. */
function Connect({ state, done }: { state: ServicesState; done(): void }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const { state: kind, detail, name } = state.website;

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setNote(null);
    try {
      await work();
    } catch (e) {
      setNote(errorText(e));
    }
    setBusy(false);
    done();
  };
  const signIn = async (server: string) => {
    const started = await call<LoginStart>('mcp.login', { name: server });
    if (started.done) return;
    if (!started.inBrowser) await app('openExternal', { url: started.url });
    setNote('Melde dich im Browser an und tippe danach oben auf „Neu laden“.');
  };

  return (
    <section className="ob-card connect">
      <strong>Website-MCP verbinden</strong>
      <p className="ob-muted small">Darüber kommen Dayloop, Schulmail, Vertretungsplan, Moodle und Navigium.</p>
      {onPhone() ? (
        <p className="ob-muted small">Das richtest du einmal am PC ein, auf dem der Server läuft.</p>
      ) : kind === 'missing' ? (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await call('mcp.add', { name: 'website', url: url.trim() });
              await signIn('website');
            });
          }}
        >
          <input className="ob-input grow" placeholder="https://….fastmcp.app/mcp" aria-label="Adresse deines Website-MCP" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button className="ob-btn" data-variant="primary" disabled={busy || !/^https?:\/\/\S+/.test(url.trim())}>
            Verbinden
          </button>
        </form>
      ) : (
        <div className="row">
          {kind === 'login' ? (
            <button className="ob-btn" data-variant="primary" disabled={busy} onClick={() => void run(() => signIn(name))}>
              Anmelden
            </button>
          ) : (
            <button className="ob-btn" disabled={busy} onClick={() => void run(() => call('mcp.test', { name }))}>
              Erneut prüfen
            </button>
          )}
          <button
            className="ob-btn"
            data-variant="ghost"
            disabled={busy}
            onClick={() =>
              void ask(`Die Verbindung „${name}“ entfernen?`, 'Entfernen').then((ok) => {
                if (ok) void run(() => call('mcp.remove', { name }));
              })
            }
          >
            Entfernen
          </button>
        </div>
      )}
      {detail && kind === 'error' && <p className="note danger">{detail}</p>}
      {note && <p className="note">{note}</p>}
    </section>
  );
}

function Loading({ data, error, children }: { data: unknown; error: string | null; children: ReactNode }) {
  if (error) return <p className="note danger">{error}</p>;
  if (!data) return <p className="ob-muted loading">Lädt …</p>;
  return <>{children}</>;
}

const Notes = ({ notes }: { notes: string[] }) => (
  <>
    {notes.map((n) => (
      <p key={n} className="note">
        {n}
      </p>
    ))}
  </>
);

/* ---------- Kalender ---------- */

function Calendar() {
  const { data, error } = useServer<Agenda>('services.calendar', { days: 14 }, ['tasks']);
  const days = new Map<string, Appointment[]>();
  for (const item of data?.items ?? []) days.set(item.day, [...(days.get(item.day) ?? []), item]);

  return (
    <Loading data={data} error={error}>
      <Notes notes={data?.notes ?? []} />
      {!days.size && <p className="ob-muted">Nichts in den nächsten zwei Wochen.</p>}
      {[...days].map(([day, items]) => (
        <section key={day}>
          <h2>{dayName(day)}</h2>
          <div className="list">
            {items.map((a, i) => (
              <div key={i} className="row-item">
                <span className={`agenda-time ob-num${a.overdue ? ' danger-text' : ''}`}>{a.overdue ? 'offen' : (a.time ?? (a.kind === 'deadline' ? 'bis' : 'ganz'))}</span>
                <Icon name={a.kind === 'deadline' ? 'clock' : 'calendar'} />
                <div className="grow">
                  <div>{a.title}</div>
                  <div className="ob-muted small">{[a.source, a.end && `bis ${a.end}`, a.place].filter(Boolean).join(' · ')}</div>
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </Loading>
  );
}

/* ---------- Aufgaben ---------- */

function Tasks() {
  const { data, error, reload } = useServer<Task[]>('services.tasks', undefined, ['tasks']);
  const [title, setTitle] = useState('');
  const [due, setDue] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const act = async (id: string, method: string, params: unknown) => {
    setBusy(id);
    setFailure(null);
    try {
      await call(method, params);
    } catch (e) {
      setFailure(errorText(e));
    }
    await reload();
    setBusy(null);
  };

  return (
    <>
      <form
        className="row add-task"
        onSubmit={(e) => {
          e.preventDefault();
          void act('new', 'services.task.add', { title, due: due?.replace('T', ' ') ?? null }).then(() => (setTitle(''), setDue(null)));
        }}
      >
        <input className="ob-input grow" placeholder="Neue Aufgabe" value={title} onChange={(e) => setTitle(e.target.value)} />
        {due === null ? (
          <button type="button" className="ob-btn" data-variant="ghost" onClick={() => setDue(nextHour())}>
            Termin
          </button>
        ) : (
          <>
            <WhenPicker value={due} onChange={setDue} />
            <IconButton icon="close" label="Ohne Termin" onClick={() => setDue(null)} />
          </>
        )}
        <button className="ob-btn" disabled={!title.trim() || busy === 'new'}>
          Anlegen
        </button>
      </form>
      {failure && <p className="note danger">{failure}</p>}
      <Loading data={data} error={error}>
        {!data?.length && <p className="ob-muted">Keine offenen Aufgaben.</p>}
        <div className="list">
          {data?.map((t) => (
            <div key={t.id} className="row-item task">
              <button
                className="box"
                role="checkbox"
                aria-checked={false}
                aria-label={`${t.title} abhaken`}
                title={t.repeating ? 'Wiederkehrend: bitte in Dayloop abhaken' : 'Erledigt'}
                disabled={t.repeating || busy === t.id}
                onClick={() => void act(t.id, 'services.task.done', { id: t.id, done: true })}
              >
                <Icon name="check" />
              </button>
              <div className="grow">
                <div>{t.title}</div>
                {(t.due || t.priority) && (
                  <div className="ob-muted small">{[t.due && `${dayName(t.due.slice(0, 10))}${t.due.length > 10 ? `, ${t.due.slice(11)}` : ''}`, t.priority, t.repeating && 'wiederkehrend'].filter(Boolean).join(' · ')}</div>
                )}
                {t.note && <div className="ob-muted small task-note">{t.note}</div>}
                {t.points.map((p) => (
                  <button
                    key={p.id}
                    className="point"
                    role="checkbox"
                    aria-checked={p.done}
                    disabled={busy === t.id}
                    onClick={() => void act(t.id, 'services.task.point', { id: t.id, point: p.id, done: !p.done })}
                  >
                    <span className="box small-box">
                      <Icon name="check" />
                    </span>
                    <span>{p.title}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Loading>
    </>
  );
}

/* ---------- Post ---------- */

function MailPage({ fresh }: { fresh: boolean }) {
  const [account, setAccount] = useRemembered<MailAccount>('eddie.mail', 'school');
  return (
    <>
      <div className="chips">
        {(
          [
            ['school', 'Schulmail'],
            ['gmail', 'Gmail'],
          ] as const
        ).map(([id, label]) => (
          <button key={id} className={`chip${account === id ? ' active' : ''}`} aria-pressed={account === id} onClick={() => setAccount(id)}>
            {label}
          </button>
        ))}
      </div>
      <Inbox key={account} account={account} fresh={fresh} />
    </>
  );
}

function Inbox({ account, fresh }: { account: MailAccount; fresh: boolean }) {
  const { data, error } = useServer<Mail[]>('services.mail', { account, refresh: fresh });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Loading data={data} error={error}>
      {!data?.length && <p className="ob-muted">Keine Mails.</p>}
      <div className="list">
        {data?.map((m) => (
          <div key={m.id} className="mail">
            <button className="row-item" aria-expanded={open === m.id} onClick={() => setOpen(open === m.id ? null : m.id)}>
              <span className={`unread-dot${m.unread ? ' on' : ''}`} aria-label={m.unread ? 'ungelesen' : undefined} />
              <div className="grow">
                <div className="clip">{m.subject || '(ohne Betreff)'}</div>
                <div className="ob-muted small clip">{[m.from, m.date].filter(Boolean).join(' · ')}</div>
              </div>
            </button>
            {open === m.id && <Letter account={account} id={m.id} />}
          </div>
        ))}
      </div>
    </Loading>
  );
}

function Letter({ account, id }: { account: MailAccount; id: string }) {
  const { data, error } = useServer<MailBody>('services.mail.read', { account, id });
  return (
    <div className="letter">
      <Loading data={data} error={error}>
        <div className="ob-muted small">
          Von {data?.from}
          {data?.to && ` an ${data.to}`}
        </div>
        <pre>{data?.text}</pre>
        {!!data?.attachments.length && <div className="ob-muted small">Anhänge: {data.attachments.join(', ')}</div>}
      </Loading>
    </div>
  );
}

/* ---------- Schule ---------- */

function School({ sheet, sheetChanged }: { sheet: string; sheetChanged(): void }) {
  const [klasse, setKlasse] = useRemembered<string>('eddie.klasse', '');
  const [typed, setTyped] = useState(klasse);
  const { data, error } = useServer<SchoolInfo>('services.school', { klasse });
  return (
    <>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          setKlasse(typed.trim());
        }}
      >
        <input className="ob-input narrow-input" placeholder="Klasse, z. B. 9a" aria-label="Klasse" value={typed} onChange={(e) => setTyped(e.target.value)} onBlur={() => setKlasse(typed.trim())} />
        <span className="ob-muted small">{klasse ? `Vertretungen für ${klasse}` : 'Alle Vertretungen'}</span>
      </form>
      <Loading data={data} error={error}>
        <Notes notes={data?.notes ?? []} />
        {data?.substitution && (
          <section>
            <h2>Vertretungsplan</h2>
            {data.substitution.updated && <p className="ob-muted small">Stand {data.substitution.updated}</p>}
            {!data.substitution.days.length && <p className="ob-muted">Gerade steht nichts im Plan.</p>}
            {data.substitution.days.map((d) => (
              <div key={d.title} className="list">
                <h3>{d.title}</h3>
                {d.news.map((n) => (
                  <p key={n} className="ob-muted small">
                    {n}
                  </p>
                ))}
                {!d.entries.length && <p className="ob-muted small">Keine Einträge.</p>}
                {d.entries.map((entry, i) => (
                  <div key={i} className="row-item">
                    <span className="grow">{entry}</span>
                  </div>
                ))}
              </div>
            ))}
          </section>
        )}
        {data?.deadlines && (
          <section>
            <h2>Moodle-Fristen</h2>
            {!data.deadlines.length && <p className="ob-muted">Keine Fristen in den nächsten drei Wochen.</p>}
            <div className="list">
              {data.deadlines.map((d, i) => (
                <div key={i} className="row-item">
                  <Icon name="clock" />
                  <div className="grow">
                    <div>{d.url ? <a href={d.url} target="_blank" rel="noreferrer">{d.name}</a> : d.name}</div>
                    <div className="ob-muted small">{[d.due, d.course].filter(Boolean).join(' · ')}</div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
        {data?.latin && (
          <section>
            <h2>Latein (Navigium)</h2>
            {!data.latin.length && <p className="ob-muted">Kein Auftrag.</p>}
            <div className="list">
              {data.latin.map((line, i) => (
                <div key={i} className="row-item">
                  <span className="grow">{line}</span>
                </div>
              ))}
            </div>
          </section>
        )}
      </Loading>
      <Plan sheet={sheet} sheetChanged={sheetChanged} />
    </>
  );
}

function Plan({ sheet, sheetChanged }: { sheet: string; sheetChanged(): void }) {
  const stored = useServer<Timetable | null>('services.timetable', {});
  const [fresh, setFresh] = useState<Timetable | null>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const table = fresh ?? stored.data;
  const load = async (params: { refresh?: boolean; sheet?: string }) => {
    setBusy(true);
    setFailure(null);
    try {
      setFresh(await call<Timetable | null>('services.timetable', params));
    } catch (e) {
      setFailure(errorText(e));
    }
    setBusy(false);
    sheetChanged();
  };

  return (
    <section>
      <h2>Stundenplan</h2>
      {table?.rows.length ? (
        <>
          <div className="sheet">
            <table>
              <tbody>
                {table.rows.map((row, i) => (
                  <tr key={i}>
                    {row.map((cell, j) => (
                      <td key={j}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row">
            <span className="ob-muted small grow">Stand {when(table.at)}</span>
            <button className="ob-btn" data-size="sm" disabled={busy} onClick={() => void load({ refresh: true })}>
              {busy ? 'Lädt …' : 'Neu holen'}
            </button>
            <button className="ob-btn" data-size="sm" data-variant="ghost" disabled={busy} onClick={() => void load({ sheet: '' }).then(() => setFresh(null))}>
              Anderes Sheet
            </button>
          </div>
        </>
      ) : (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void load(url.trim() ? { sheet: url.trim() } : { refresh: true });
          }}
        >
          <input className="ob-input grow" placeholder={sheet || 'Link zu deinem Stundenplan-Sheet'} aria-label="Link zum Google-Sheet" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button className="ob-btn" disabled={busy || (!url.trim() && !sheet)}>
            {busy ? 'Lädt …' : 'Holen'}
          </button>
        </form>
      )}
      {failure && <p className="note danger">{failure}</p>}
    </section>
  );
}

/* ---------- Nachrichten ---------- */

function Messages() {
  const { data, error, reload } = useServer<Thread[]>('services.messages', undefined, ['messages']);
  const [only, setOnly] = useState<ChatApp | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const threads = data?.filter((t) => !only || t.app === only) ?? [];

  return (
    <>
      <div className="chips">
        <button className={`chip${only === null ? ' active' : ''}`} aria-pressed={only === null} onClick={() => setOnly(null)}>
          Alle
        </button>
        {(Object.entries(CHAT_APPS) as [ChatApp, string][]).map(([id, label]) => (
          <button key={id} className={`chip chat-${id}${only === id ? ' active' : ''}`} aria-pressed={only === id} onClick={() => setOnly(id)}>
            {label}
          </button>
        ))}
      </div>
      <Loading data={data} error={error}>
        {!threads.length && (
          <p className="ob-muted">
            Noch keine Nachrichten. Sie erscheinen, sobald am Handy eine ankommt und dort unter Mehr → Dieses Handy „Messenger in Eddie zeigen“ an ist.
          </p>
        )}
        <div className="list">
          {threads.map((t) => (
            <div key={t.id} className="mail">
              <button className="row-item" aria-expanded={open === t.id} onClick={() => setOpen(open === t.id ? null : t.id)}>
                <span className={`app-dot chat-${t.app}`} />
                <div className="grow">
                  <div className="clip">{t.who}</div>
                  <div className="ob-muted small clip">
                    {CHAT_APPS[t.app]} · {t.messages.at(-1)?.text}
                  </div>
                </div>
                <span className="ob-muted small ob-num">{when(t.at)}</span>
              </button>
              {open === t.id && <Conversation thread={t} changed={() => void reload()} />}
            </div>
          ))}
        </div>
      </Loading>
    </>
  );
}

function Conversation({ thread, changed }: { thread: Thread; changed(): void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <div className="letter">
      {thread.messages.map((m, i) => (
        <div key={i} className={`bubble-row${m.mine ? ' mine' : ''}`}>
          <div className="bubble-mini">
            {!m.mine && m.from && m.from !== thread.who && <div className="ob-muted small">{m.from}</div>}
            <div>{m.text}</div>
            <div className="ob-muted small ob-num">{time(m.at)}</div>
          </div>
        </div>
      ))}
      {thread.canReply && (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setFailure(null);
            void call('services.reply', { id: thread.id, text }).then(
              () => (setText(''), setBusy(false), changed()),
              (error) => (setFailure(errorText(error)), setBusy(false)),
            );
          }}
        >
          <input className="ob-input grow" placeholder={`Antwort an ${thread.who}`} value={text} onChange={(e) => setText(e.target.value)} />
          <button className="ob-btn" data-variant="primary" disabled={busy || !text.trim()}>
            Senden
          </button>
        </form>
      )}
      {failure && <p className="note danger">{failure}</p>}
      <button className="link small" onClick={() => void call('services.forget', { id: thread.id }).then(changed)}>
        Aus der Liste nehmen
      </button>
    </div>
  );
}
