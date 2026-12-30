/** Die eigenen Ansichten unter „Quellen“, die keine Webseite sind: Kalender, Nachrichten, Stundenplan und Gmail. */
import { useState, type ReactNode } from 'react';
import { app, call, errorText, time, useServer, when } from './api.ts';
import { ConnectorDialog } from './connector.tsx';
import type { LoginStart } from '../../../shared/extensions.ts';
import { CHAT_APPS, type Agenda, type Appointment, type ChatApp, type Mail, type MailBody, type ServicesState, type Thread, type Timetable } from '../../../shared/services.ts';
import { Icon } from './ui.tsx';
import { ask } from './select.tsx';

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

/** Den Website-MCP einmal verbinden: Darüber liest Eddie Dayloop, Schulmail und die Schulportale. */
function Connect({ state, done }: { state: ServicesState; done(): void }) {
  const [adding, setAdding] = useState(false);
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
    setNote('Melde dich im Browser an und tippe danach oben auf „Neu laden“.');
    await app('signIn', { url: started.url });
  };

  return (
    <section className="ob-card connect">
      <strong>{kind === 'missing' ? 'Website-MCP verbinden' : kind === 'login' ? 'Website-MCP: Anmeldung fehlt' : 'Website-MCP antwortet nicht'}</strong>
      <p className="ob-muted small">Darüber kommen die Dayloop-Fristen in den Kalender, und Eddie kann Schulmail und Schulportale lesen.</p>
      {kind === 'missing' ? (
        <div className="row">
          <button className="ob-btn" data-variant="primary" onClick={() => setAdding(true)}>
            Verbinden
          </button>
        </div>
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
      {/* außerhalb der Zweige: der Zustand wechselt schon, während der Dialog noch auf die Antwort wartet */}
      {adding && (
        <ConnectorDialog
          fixedName="website"
          onClose={() => setAdding(false)}
          onAdded={(info, auth) => void run(() => (auth === 'oauth' ? signIn(info.name) : Promise.resolve()))}
        />
      )}
    </section>
  );
}

function Loading({ data, error, children }: { data: unknown; error: string | null; children: ReactNode }) {
  if (error) return <p className="note danger">{error}</p>;
  if (!data) return <p className="ob-muted loading">Lädt …</p>;
  return <>{children}</>;
}

/* ---------- Kalender ---------- */

export function Calendar() {
  const state = useServer<ServicesState>('services.state', undefined, ['settings']);
  const { data, error, reload } = useServer<Agenda>('services.calendar', { days: 14 }, ['tasks']);
  const days = new Map<string, Appointment[]>();
  for (const item of data?.items ?? []) days.set(item.day, [...(days.get(item.day) ?? []), item]);

  return (
    <>
      {state.data && state.data.website.state !== 'ready' && <Connect state={state.data} done={() => (void state.reload(), void reload())} />}
      <Loading data={data} error={error}>
        {data?.notes.map((n) => (
          <p key={n} className="note">
            {n}
          </p>
        ))}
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
    </>
  );
}

/* ---------- Gmail ---------- */

export function Gmail({ fresh }: { fresh: boolean }) {
  const { data, error } = useServer<Mail[]>('services.mail', { refresh: fresh });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <p className="ob-muted small">Google lässt die Anmeldung in Eddie selbst nicht zu. Die Liste holt Claude über den Gmail-Connector; die ganze Mail öffnest du mit „Gmail öffnen“.</p>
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
              {open === m.id && <Letter id={m.id} />}
            </div>
          ))}
        </div>
      </Loading>
    </>
  );
}

function Letter({ id }: { id: string }) {
  const { data, error } = useServer<MailBody>('services.mail.read', { id });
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

/* ---------- Stundenplan ---------- */

export function TimetableView() {
  const stored = useServer<Timetable | null>('services.timetable', {});
  const state = useServer<ServicesState>('services.state', undefined, ['settings']);
  const sheet = state.data?.sheet ?? '';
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
    void state.reload();
  };

  return (
    <section>
      {table?.rows.length ? (
        <>
          <div className="timetable">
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
            <button className="ob-btn" data-size="sm" data-variant="ghost" disabled={busy} onClick={() => void load({ sheet: '' }).then(() => (setFresh(null), void stored.reload()))}>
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
      {(failure || stored.error) && <p className="note danger">{failure ?? stored.error}</p>}
    </section>
  );
}

/* ---------- Nachrichten ---------- */

export function ChatThreads() {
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
