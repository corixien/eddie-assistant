/** Tresor verwalten und Eddies Browser fernsteuern (z. B. für QR-Anmeldungen). */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { call, errorText, useServer } from './api.ts';
import { fingerprint, seal } from './seal.ts';
import { Empty, Icon, IconButton } from './ui.tsx';

interface VaultStatus {
  initialized: boolean;
  locked: boolean;
  publicKey: string;
  browser: boolean;
}
interface Entry {
  id: string;
  name: string;
  domain: string;
  username: string;
}

/** Der erste gesehene Schlüssel wird gemerkt; ändert er sich, warnt die App. */
function usePinnedKey(key: string | undefined) {
  const [print, setPrint] = useState<{ value: string; changed: boolean } | null>(null);
  useEffect(() => {
    if (!key) return;
    void fingerprint(key).then((value) => {
      const known = localStorage.getItem('keeper-key');
      if (!known) localStorage.setItem('keeper-key', value);
      setPrint({ value, changed: !!known && known !== value });
    });
  }, [key]);
  return print;
}

export function Vault() {
  const status = useServer<VaultStatus>('vault.status');
  const entries = useServer<Entry[]>('vault.list');
  const key = usePinnedKey(status.data?.publicKey);
  const [error, setError] = useState<string | null>(null);
  const s = status.data;

  if (status.error) {
    return (
      <Empty title="Tresor und Browser sind nicht erreichbar">
        {status.error}
      </Empty>
    );
  }
  if (!s) return null;

  const reload = () => (void status.reload(), void entries.reload());
  const act = async (method: string, payload: Record<string, unknown>) => {
    if (key?.changed) throw new Error('Der Schlüssel des Tresors hat sich geändert. Prüfe den Server, bevor du Passwörter eingibst.');
    setError(null);
    await call(method, { sealed: await seal(s.publicKey, payload) });
    reload();
  };
  const guard = (task: Promise<unknown>) => task.catch((e) => setError(errorText(e)));

  return (
    <div className="column wide">
      <header className="view-head">
        <h1>Browser & Tresor</h1>
        {s.initialized && !s.locked && (
          <button className="ob-btn" data-size="sm" onClick={() => void guard(call('vault.lock').then(reload))}>
            <Icon name="lock" />
            Sperren
          </button>
        )}
      </header>
      {key?.changed && (
        <p className="note danger">
          Der Schlüssel des Tresors ist ein anderer als beim ersten Mal ({key.value}). Wenn du den Server nicht neu eingerichtet hast, gib nichts ein.{' '}
          <button className="link" onClick={() => (localStorage.setItem('keeper-key', key.value), location.reload())}>
            Neuen Schlüssel übernehmen
          </button>
        </p>
      )}
      {error && <p className="note danger">{error}</p>}
      {!s.initialized ? (
        <SetMaster onSubmit={(master) => guard(act('vault.init', { master }))} />
      ) : s.locked ? (
        <Unlock onSubmit={(master) => guard(act('vault.unlock', { master }))} />
      ) : (
        <Entries entries={entries.data ?? []} act={act} onError={setError} />
      )}
      {s.browser ? <RemoteBrowser publicKey={s.publicKey} blocked={!!key?.changed} /> : <p className="ob-muted">Auf dem Server wurde kein Chromium gefunden.</p>}
      {key && <p className="ob-muted small">Fingerabdruck des Tresors: {key.value}</p>}
    </div>
  );
}

function SetMaster({ onSubmit }: { onSubmit(master: string): void }) {
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  return (
    <form
      className="ob-card form"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(a);
      }}
    >
      <h3>Tresor anlegen</h3>
      <p className="ob-muted">Das Tresor-Passwort verschlüsselt alle Zugänge. Es wird nirgends gespeichert; vergisst du es, sind sie verloren.</p>
      <input className="ob-input" type="password" autoComplete="new-password" placeholder="Tresor-Passwort (mindestens 10 Zeichen)" value={a} onChange={(e) => setA(e.target.value)} />
      <input className="ob-input" type="password" autoComplete="new-password" placeholder="Noch einmal" value={b} onChange={(e) => setB(e.target.value)} />
      <button className="ob-btn" data-variant="primary" disabled={a.length < 10 || a !== b}>
        Anlegen
      </button>
    </form>
  );
}

function Unlock({ onSubmit }: { onSubmit(master: string): void }) {
  const [value, setValue] = useState('');
  return (
    <form
      className="ob-card form"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(value);
        setValue('');
      }}
    >
      <h3>
        <Icon name="lock" /> Tresor ist gesperrt
      </h3>
      <input className="ob-input" type="password" placeholder="Tresor-Passwort" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
      <button className="ob-btn" data-variant="primary" disabled={!value}>
        Entsperren
      </button>
    </form>
  );
}

function Entries({ entries, act, onError }: { entries: Entry[]; act(method: string, payload: Record<string, unknown>): Promise<void>; onError(e: string): void }) {
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [remove, setRemove] = useState<Entry | null>(null);
  const [master, setMaster] = useState('');
  const set = (k: string) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await act('vault.save', { master: form!.master, entry: { id: form!.id, name: form!.name, domain: form!.domain, username: form!.username, password: form!.password } });
      setForm(null);
    } catch (failure) {
      onError(errorText(failure));
    }
  };

  return (
    <section>
      <div className="view-head">
        <h2>Zugänge</h2>
        <button className="ob-btn" data-size="sm" onClick={() => setForm({})}>
          <Icon name="plus" />
          Zugang
        </button>
      </div>
      <p className="ob-muted small">Eddie kann diese Zugänge auf der passenden Seite einsetzen, die Passwörter aber nie lesen. Keine Bank- oder Bezahlkonten eintragen.</p>
      <div className="list">
        {!entries.length && <p className="ob-muted">Noch keine Zugänge.</p>}
        {entries.map((entry) => (
          <div key={entry.id} className="row-item">
            <Icon name="key" />
            <div className="grow">
              <div>{entry.name}</div>
              <div className="ob-muted small">
                {entry.domain} · {entry.username}
              </div>
            </div>
            <IconButton icon="pen" label="Ändern" onClick={() => setForm({ ...entry, password: '' })} />
            <IconButton icon="trash" label="Löschen" onClick={() => setRemove(entry)} />
          </div>
        ))}
      </div>
      {form && (
        <form className="ob-card form" onSubmit={(e) => void submit(e)}>
          <h3>{form.id ? 'Zugang ändern' : 'Neuer Zugang'}</h3>
          <input className="ob-input" placeholder="Name, z. B. Schulportal" value={form.name ?? ''} onChange={set('name')} required />
          <input className="ob-input" placeholder="Domain, z. B. moodle.schule.de" value={form.domain ?? ''} onChange={set('domain')} required />
          <input className="ob-input" placeholder="Benutzername" autoComplete="off" value={form.username ?? ''} onChange={set('username')} />
          <input className="ob-input" type="password" autoComplete="new-password" placeholder={form.id ? 'Neues Passwort (leer = unverändert)' : 'Passwort'} value={form.password ?? ''} onChange={set('password')} required={!form.id} />
          <input className="ob-input" type="password" placeholder="Tresor-Passwort zur Bestätigung" value={form.master ?? ''} onChange={set('master')} required />
          <div className="row">
            <button type="button" className="ob-btn" data-variant="ghost" onClick={() => setForm(null)}>
              Abbrechen
            </button>
            <button className="ob-btn" data-variant="primary">
              Speichern
            </button>
          </div>
        </form>
      )}
      {remove && (
        <form
          className="ob-card form"
          onSubmit={(e) => {
            e.preventDefault();
            void act('vault.remove', { master, id: remove.id }).then(
              () => (setRemove(null), setMaster('')),
              (f) => onError(errorText(f)),
            );
          }}
        >
          <h3>„{remove.name}“ endgültig löschen?</h3>
          <input className="ob-input" type="password" placeholder="Tresor-Passwort zur Bestätigung" value={master} onChange={(e) => setMaster(e.target.value)} />
          <div className="row">
            <button type="button" className="ob-btn" data-variant="ghost" onClick={() => setRemove(null)}>
              Abbrechen
            </button>
            <button className="ob-btn" data-variant="danger" disabled={!master}>
              Löschen
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

interface View {
  data: string | null;
  width: number;
  height: number;
  url: string;
  tabs: { title: string; url: string; active: boolean }[];
}

function RemoteBrowser({ publicKey, blocked }: { publicKey: string; blocked: boolean }) {
  const [on, setOn] = useState(false);
  const [view, setView] = useState<View | null>(null);
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [secret, setSecret] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  const refresh = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      setView(await call<View>('browser.view'));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      busy.current = false;
    }
  };
  useEffect(() => {
    if (!on) return;
    void refresh();
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, [on]);

  const act = (method: string, params: unknown) => call(method, params).then(refresh, (e) => setError(errorText(e)));

  return (
    <section>
      <div className="view-head">
        <h2>Eddies Browser</h2>
        <button className="ob-btn" data-size="sm" onClick={() => setOn(!on)}>
          <Icon name="globe" />
          {on ? 'Ausblenden' : 'Ansehen und steuern'}
        </button>
      </div>
      {on && (
        <>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void act('browser.open', { url, newTab: false });
            }}
          >
            <IconButton icon="back" label="Zurück" onClick={() => void act('browser.back', {})} />
            <input className="ob-input grow" placeholder="Adresse, z. B. web.whatsapp.com" value={url} onChange={(e) => setUrl(e.target.value)} />
            <button className="ob-btn" disabled={!url.trim()}>
              Öffnen
            </button>
          </form>
          {view && view.tabs.length > 1 && (
            <div className="chips">
              {view.tabs.map((t, i) => (
                <button key={i} className={`chip ${t.active ? 'active' : ''}`} onClick={() => void act('browser.tab', { tab: i })}>
                  {t.title || t.url}
                </button>
              ))}
            </div>
          )}
          {error && <p className="note danger">{error}</p>}
          {view?.data ? (
            <img
              className="remote"
              src={`data:image/jpeg;base64,${view.data}`}
              alt={`Bildschirm von Eddies Browser: ${view.url}`}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                void act('browser.pointer', { x: ((e.clientX - r.left) / r.width) * view.width, y: ((e.clientY - r.top) / r.height) * view.height });
              }}
              onWheel={(e) => void act('browser.pointer', { scroll: e.deltaY })}
            />
          ) : (
            <p className="ob-muted">Noch keine Seite offen.</p>
          )}
          <form
            className="row"
            onSubmit={async (e) => {
              e.preventDefault();
              if (blocked) return;
              await act('browser.userType', { sealed: await seal(publicKey, { text }) });
              setText('');
            }}
          >
            <input className="ob-input grow" type={secret ? 'password' : 'text'} autoComplete="off" placeholder="Text in das angeklickte Feld tippen (verschlüsselt)" value={text} onChange={(e) => setText(e.target.value)} />
            <IconButton icon="lock" label={secret ? 'Text anzeigen' : 'Text verbergen'} pressed={secret} onClick={() => setSecret(!secret)} />
            <button className="ob-btn" disabled={!text || blocked}>
              Tippen
            </button>
            <button type="button" className="ob-btn" onClick={() => void act('browser.userKey', { key: 'Enter' })}>
              Enter
            </button>
          </form>
        </>
      )}
    </section>
  );
}
