/** Die gespeicherten Zugänge: wie in einem Passwortmanager, nur dass niemand die Passwörter ansehen kann. */
import { useEffect, useState, type FormEvent } from 'react';
import { call, errorText, useServer } from './api.ts';
import { fingerprint, seal } from './seal.ts';
import { ask, Select } from './select.tsx';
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
  ask?: boolean;
}

export const ASK_CHOICES = [
  { value: 'never', label: 'Nie fragen' },
  { value: 'marked', label: 'Nur bei wichtigen' },
  { value: 'always', label: 'Immer fragen' },
];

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

/** Gehört die angezeigte Seite zu dieser Domain? */
function onDomain(page: string | undefined, domain: string): boolean {
  try {
    const host = new URL(page!).hostname;
    return host === domain || host.endsWith(`.${domain}`);
  } catch {
    return false;
  }
}

/** Ein Buchstabe in eigener Farbe statt eines fremden Logos. */
function Mark({ entry }: { entry: Entry }) {
  const parts = entry.domain.split('.');
  const word = entry.name !== entry.domain ? entry.name : (parts.at(-2) ?? parts[0]!);
  const colors = ['blue', 'green', 'orange', 'pink', 'sand'];
  const color = colors[[...entry.domain].reduce((sum, c) => sum + c.charCodeAt(0), 0) % colors.length];
  return (
    <span className="login-mark" style={{ ['--mark' as string]: `var(--ob-pop-${color})` }} aria-hidden="true">
      {word.slice(0, 1).toUpperCase()}
    </span>
  );
}

interface Props {
  status: VaultStatus;
  reload(): void;
  /** Adresse der angezeigten Seite */
  page: string;
  open(url: string): void;
  fill(id: string): void;
  close(): void;
}

export function VaultPanel({ status: s, reload, page, open, fill, close }: Props) {
  const entries = useServer<Entry[]>('vault.list', undefined, ['vault']);
  const settings = useServer<{ vault: { ask: string } }>('settings.get', undefined, ['settings']);
  const key = usePinnedKey(s.publicKey);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<Partial<Entry> | null>(null);
  const [search, setSearch] = useState('');
  const locked = s.initialized && s.locked;

  const done = () => (reload(), void entries.reload());
  const act = async (method: string, payload: Record<string, unknown>) => {
    if (key?.changed) throw new Error('Der Schlüssel des Tresors hat sich geändert. Prüfe den Server, bevor du Passwörter eingibst.');
    setError(null);
    await call(method, { sealed: await seal(s.publicKey, payload) });
    done();
  };
  const fail = (e: unknown) => setError(errorText(e));

  const all = entries.data ?? [];
  const wanted = search.trim().toLowerCase();
  // was zur Seite passt, steht oben
  const shown = all.filter((e) => !wanted || `${e.name} ${e.domain} ${e.username}`.toLowerCase().includes(wanted)).sort((a, b) => Number(onDomain(page, b.domain)) - Number(onDomain(page, a.domain)) || a.name.localeCompare(b.name));

  return (
    <div className="vault">
      <header className="vault-head">
        {form && <IconButton icon="back" label="Zurück zur Liste" onClick={() => (setForm(null), setError(null))} />}
        <h2>{form ? (form.id ? 'Zugang ändern' : 'Neuer Zugang') : 'Zugänge'}</h2>
        {!form && !locked && <IconButton icon="plus" label="Zugang hinzufügen" onClick={() => setForm({})} />}
        <IconButton icon="close" label="Schließen" onClick={close} />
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
      {locked ? (
        <Unlock onSubmit={(master) => void act('vault.unlock', { master }).catch(fail)} />
      ) : form ? (
        <EntryForm
          key={form.id ?? 'new'}
          entry={form}
          save={(entry) => void act('vault.save', { entry }).then(() => setForm(null), fail)}
          remove={async () => {
            if (await ask(`„${form.name}“ endgültig löschen?`, 'Löschen')) await act('vault.remove', { id: form.id }).then(() => setForm(null), fail);
          }}
        />
      ) : (
        <>
          {all.length > 5 && <input className="ob-input" type="search" aria-label="Zugänge durchsuchen" placeholder="Suchen" value={search} onChange={(e) => setSearch(e.target.value)} />}
          {!all.length && <p className="ob-muted">Noch keine Zugänge. Melde dich im Browser an, dann fragt Eddie, ob er sich das Passwort merken soll.</p>}
          <ul>
            {shown.map((entry) => {
              const here = onDomain(page, entry.domain);
              return (
                <li key={entry.id} className="login">
                  <button className="login-main" title={here ? 'Auf dieser Seite einsetzen' : `${entry.domain} öffnen`} onClick={() => (here ? fill(entry.id) : open(`https://${entry.domain}`))}>
                    <Mark entry={entry} />
                    <span className="login-text">
                      <strong>{entry.name}</strong>
                      <span>{entry.username || entry.domain}</span>
                    </span>
                    {here && <span className="chip">Einsetzen</span>}
                  </button>
                  <IconButton icon="pen" label={`${entry.name} ändern`} onClick={() => setForm(entry)} />
                </li>
              );
            })}
          </ul>
          <footer className="vault-foot">
            <label>
              Bevor Eddie ein Passwort einsetzt
              <Select label="Bevor Eddie ein Passwort einsetzt" value={settings.data?.vault.ask ?? 'never'} choices={ASK_CHOICES} onChange={(value) => void call('settings.set', { patch: { vault: { ask: value } } }).then(() => settings.reload(), fail)} />
            </label>
            <p className="ob-muted small">Die Passwörter kann niemand ansehen, auch Eddie nicht. Eingesetzt werden sie nur auf der passenden Seite. Keine Bank- oder Bezahlkonten.</p>
            {key && (
              <details className="ob-muted small">
                <summary>Fingerabdruck des Tresors</summary>
                {key.value}
              </details>
            )}
          </footer>
        </>
      )}
    </div>
  );
}

function EntryForm({ entry, save, remove }: { entry: Partial<Entry>; save(entry: Record<string, unknown>): void; remove(): void }) {
  const [domain, setDomain] = useState(entry.domain ?? '');
  const [username, setUsername] = useState(entry.username ?? '');
  const [password, setPassword] = useState('');
  const [name, setName] = useState(entry.name && entry.name !== entry.domain ? entry.name : '');
  const [marked, setMarked] = useState(!!entry.ask);
  const moved = !!entry.id && domain.trim().toLowerCase() !== entry.domain;

  return (
    <form
      className="form"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        save({ id: entry.id, domain, username, password, name, ask: marked });
      }}
    >
      <label className="field">
        Website
        <input className="ob-input" placeholder="z. B. moodle.schule.de" value={domain} onChange={(e) => setDomain(e.target.value)} required autoFocus={!entry.id} />
      </label>
      <label className="field">
        Benutzername
        <input className="ob-input" autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} />
      </label>
      <label className="field">
        Passwort
        <input className="ob-input" type="password" autoComplete="new-password" placeholder={entry.id && !moved ? 'unverändert' : ''} value={password} onChange={(e) => setPassword(e.target.value)} required={!entry.id || moved} />
      </label>
      <label className="field">
        Name (freiwillig)
        <input className="ob-input" placeholder={domain} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="check">
        <input type="checkbox" checked={marked} onChange={(e) => setMarked(e.target.checked)} />
        <span>
          Wichtig
          <span className="ob-muted small block">Bei „Nur bei wichtigen“ fragt Eddie vorher.</span>
        </span>
      </label>
      <button className="ob-btn" data-variant="primary">
        Speichern
      </button>
      {entry.id && (
        <button type="button" className="ob-btn" data-variant="ghost" onClick={remove}>
          <Icon name="trash" />
          Zugang löschen
        </button>
      )}
    </form>
  );
}

/** Nur für Tresore von früher: einmal das alte Tresor-Passwort, danach bleibt er offen. */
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
      <h3>Einmal noch entsperren</h3>
      <p className="ob-muted">Gib dein bisheriges Tresor-Passwort ein. Danach bleibt der Tresor offen, auch nach einem Neustart.</p>
      <input className="ob-input" type="password" aria-label="Tresor-Passwort" placeholder="Tresor-Passwort" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
      <button className="ob-btn" data-variant="primary" disabled={!value}>
        Entsperren
      </button>
    </form>
  );
}
