/** Der Tresor: Zugänge, die Eddie einsetzen, aber nie lesen kann. */
import { useEffect, useState, type FormEvent } from 'react';
import { call, errorText, useServer } from './api.ts';
import { fingerprint, seal } from './seal.ts';
import { Icon, IconButton } from './ui.tsx';

export interface VaultStatus {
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
export function usePinnedKey(key: string | undefined) {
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

/** Die gespeicherten Zugänge: ansehen, von Hand ergänzen, löschen, sperren. */
export function VaultPanel({ status: s, reload }: { status: VaultStatus; reload(): void }) {
  const entries = useServer<Entry[]>('vault.list', undefined, ['vault']);
  const key = usePinnedKey(s.publicKey);
  const [error, setError] = useState<string | null>(null);

  const done = () => (reload(), void entries.reload());
  const act = async (method: string, payload: Record<string, unknown>) => {
    if (key?.changed) throw new Error('Der Schlüssel des Tresors hat sich geändert. Prüfe den Server, bevor du Passwörter eingibst.');
    setError(null);
    await call(method, { sealed: await seal(s.publicKey, payload) });
    done();
  };
  const guard = (task: Promise<unknown>) => task.catch((e) => setError(errorText(e)));

  return (
    <div className="form">
      <div className="view-head">
        <h2>Gespeicherte Zugänge</h2>
        {s.initialized && !s.locked && (
          <button className="ob-btn" data-size="sm" onClick={() => void guard(call('vault.lock').then(done))}>
            <Icon name="lock" />
            Sperren
          </button>
        )}
      </div>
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
      {!form && (
        <button className="ob-btn" data-size="sm" onClick={() => setForm({})}>
          <Icon name="plus" />
          Zugang von Hand
        </button>
      )}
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
