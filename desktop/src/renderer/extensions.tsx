/** Skills und Plugins unter Einstellungen → Erweiterungen; Verbindungen (MCP) unter Quellen → CLI & MCP. */
import { useEffect, useState } from 'react';
import type { CatalogEntry, ExtensionKind, Installed, LoginStart, McpAuth, McpInfo, PluginPreview } from '../../../shared/extensions.ts';
import { app, call, errorText, useServer } from './api.ts';
import { ConnectorDialog } from './connector.tsx';
import { ask } from './select.tsx';
import { Icon, IconButton } from './ui.tsx';

const KINDS = [
  ['skill', 'Skills'],
  ['plugin', 'Plugins'],
] as const;

type Run = (what: string, action: () => Promise<unknown>) => Promise<void>;

/** Was beide Seiten brauchen: der Stand, ein laufender Schritt und die Anmeldung im Browser. */
function useInstalled() {
  const installed = useServer<Installed>('ext.installed', undefined, ['settings']);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [login, setLogin] = useState<string | null>(null);

  const run: Run = async (what, action) => {
    setBusy(what);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(null);
    void installed.reload();
  };

  /** Öffnet die Anmeldeseite im Standardbrowser. */
  const signIn = async (name: string) => {
    const started = await call<LoginStart>('mcp.login', { name });
    if (started.done) return;
    setLogin(name);
    await app('signIn', { url: started.url });
  };

  // bis die Anmeldung zurück ist, nachsehen
  const waiting = login !== null && installed.data?.servers.find((s) => s.name === login)?.state !== 'ready';
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void installed.reload(), 3000);
    return () => clearInterval(timer);
  }, [waiting, installed.reload]);

  const notes = (
    <>
      {(error || installed.error) && <p className="note danger">{error ?? installed.error}</p>}
      {waiting && <p className="note">Melde dich für „{login}“ in deinem Browser an. Danach ist die Verbindung fertig.</p>}
    </>
  );
  return { installed, busy, run, signIn, notes, clearError: () => setError(null) };
}

/** Die MCP-Verbindungen: verbunden, entdecken, selbst eintragen. */
export function Connectors({ taskOf, usedBy, onTask }: { taskOf(name: string): string; usedBy(name: string): string[]; onTask(name: string): void }) {
  const { installed, busy, run, signIn, notes } = useInstalled();
  return (
    <>
      {notes}
      <Connections servers={installed.data?.servers ?? []} busy={busy} run={run} signIn={signIn} taskOf={taskOf} usedBy={usedBy} onTask={onTask} />
      <Catalog
        kind="mcp"
        title="Entdecken"
        search="Dienst suchen, z. B. Notion"
        installedCount={installed.data?.servers.length ?? 0}
        busy={busy}
        add={(entry, values) =>
          run(entry.id, async () => {
            if (entry.local && !(await ask(`„${entry.title}“ startet ein Programm auf deinem Server:\n${entry.target}\nNur hinzufügen, wenn du der Quelle traust.`, 'Hinzufügen'))) return;
            const info = await call<McpInfo>('mcp.add', { id: entry.id, values });
            if (info.state === 'login') await signIn(info.name);
          })
        }
      />
      <OwnConnector
        added={(info, auth) =>
          void run(info.name, async () => {
            // „OAuth“ meldet sofort an, „bei Bedarf“ erst, wenn der Dienst danach fragt
            if (auth === 'oauth') await signIn(info.name);
          })
        }
      />
      <OwnProgram busy={busy === 'program'} add={(input) => run('program', () => call('mcp.add', input))} />
    </>
  );
}

export function Extensions() {
  const [kind, setKind] = useState<ExtensionKind>('skill');
  const { installed, busy, run, notes, clearError } = useInstalled();

  return (
    <>
      <div className="seg fill" role="tablist" aria-label="Art der Erweiterung">
        {KINDS.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={kind === id} onClick={() => (setKind(id), clearError())}>
            {label}
          </button>
        ))}
      </div>
      {notes}

      {kind === 'skill' && (
        <>
          <section>
            <h3>Deine Skills</h3>
            {installed.data?.skills.length ? (
              <div className="list">
                {installed.data.skills.map((s) => (
                  <div key={s.name} className="row-item">
                    <span className="grow">
                      <strong>{s.name}</strong>
                      <span className="ob-muted small block">{s.description}</span>
                      <span className="ob-muted small block">{s.origin}</span>
                    </span>
                    <IconButton icon="trash" label={`${s.name} entfernen`} onClick={() => void run(s.name, async () => (await ask(`Skill „${s.name}“ entfernen?`, 'Entfernen')) && call('skills.remove', { name: s.name }))} />
                  </div>
                ))}
              </div>
            ) : (
              <p className="ob-muted">Ein Skill ist eine Anleitung, der Eddie folgt, wenn sie zu deiner Frage passt.</p>
            )}
          </section>
          <Catalog kind="skill" title="Von Anthropic" search="Skill suchen, z. B. pdf" installedCount={installed.data?.skills.length ?? 0} busy={busy} add={(entry) => run(entry.id, () => call('skills.add', { id: entry.id }))} />
          <FromGitHub busy={busy === 'url'} add={(url) => run('url', () => call('skills.add', { url }))} />
          <WriteSkill busy={busy === 'new'} add={(input) => run('new', () => call('skills.add', input))} />
        </>
      )}

      {kind === 'plugin' && (
        <>
          <section>
            <h3>Deine Plugins</h3>
            {installed.data?.plugins.length ? (
              <div className="list">
                {installed.data.plugins.map((p) => (
                  <div key={p.name} className="row-item">
                    <span className="grow">
                      <strong>{p.name}</strong>
                      <span className="ob-muted small block">{[p.skills.length && `Skills: ${p.skills.join(', ')}`, p.servers.length && `Verbindungen: ${p.servers.join(', ')}`].filter(Boolean).join(' · ')}</span>
                    </span>
                    <IconButton icon="trash" label={`${p.name} entfernen`} onClick={() => void run(p.name, async () => (await ask(`Plugin „${p.name}“ mit seinen Skills und Verbindungen entfernen?`, 'Entfernen')) && call('plugins.remove', { name: p.name }))} />
                  </div>
                ))}
              </div>
            ) : (
              <p className="ob-muted">Ein Plugin bündelt Skills und Verbindungen. Hooks und Unteragenten übernimmt Eddie nicht.</p>
            )}
          </section>
          <Catalog
            kind="plugin"
            title="Entdecken"
            search="Plugin suchen"
            installedCount={installed.data?.plugins.length ?? 0}
            busy={busy}
            add={(entry) =>
              run(entry.id, async () => {
                const plan = await call<PluginPreview>('plugins.preview', { name: entry.id });
                if (!plan.skills.length && !plan.servers.length) throw new Error(`„${entry.title}“ enthält nichts, was Eddie nutzen kann.`);
                const lines = [
                  plan.skills.length ? `Skills: ${plan.skills.join(', ')}` : '',
                  ...plan.servers.map((s) => `${s.local ? 'Startet auf deinem Server' : 'Verbindung'}: ${s.target}`),
                  plan.ignored.length ? `Nicht übernommen: ${plan.ignored.join(', ')}` : '',
                ].filter(Boolean);
                if (await ask(`„${entry.title}“ hinzufügen?\n${lines.join('\n')}`, 'Hinzufügen', false)) await call('plugins.add', { name: entry.id });
              })
            }
          />
        </>
      )}
    </>
  );
}

const STATE: Record<McpInfo['state'], [string, string]> = {
  ready: ['bereit', 'ok'],
  login: ['Anmeldung fehlt', 'warn'],
  error: ['geht nicht', 'danger'],
  unknown: ['nicht geprüft', ''],
};

const WAY: Record<NonNullable<McpInfo['auth']>, string> = { oauth: 'OAuth', ondemand: 'bei Bedarf', key: 'API-Schlüssel', none: 'ohne Anmeldung' };
const canSignIn = (s: McpInfo) => s.type === 'http' && s.auth !== 'key' && s.auth !== 'none';

function Connections({ servers, busy, run, signIn, taskOf, usedBy, onTask }: { servers: McpInfo[]; busy: string | null; run: Run; signIn(name: string): Promise<void>; taskOf(name: string): string; usedBy(name: string): string[]; onTask(name: string): void }) {
  return (
    <section>
      <h2>Verbindungen (MCP)</h2>
      {!servers.length && <p className="ob-muted">Noch keine. Such dir unten einen Dienst aus.</p>}
      <div className="list">
        {servers.map((s) => {
          const [label, tone] = STATE[s.state];
          return (
            <div key={s.name} className="row-item connection">
              <span className="grow">
                <strong>{s.name}</strong> <span className={`chip ${tone}`}>{busy === s.name ? 'prüft …' : s.state === 'ready' ? `${label} · ${s.tools} ${s.tools === 1 ? 'Werkzeug' : 'Werkzeuge'}` : label}</span>
                <span className="ob-muted small block">{s.detail || s.target}</span>
                {s.auth && <span className="ob-muted small block">{WAY[s.auth]}</span>}
                {taskOf(s.name) && <span className="small block">Auftrag: {taskOf(s.name)}</span>}
                {!!usedBy(s.name).length && <span className="small block used-by">In Benutzung von {usedBy(s.name).join(', ')}</span>}
              </span>
              <span className="row-actions">
                <IconButton icon="pen" label={`Auftrag zu ${s.name}`} onClick={() => onTask(s.name)} />
                {canSignIn(s) && (s.state === 'login' || (s.state === 'unknown' && !s.signedIn)) ? (
                  <button className="ob-btn" disabled={busy !== null} onClick={() => void run(s.name, () => signIn(s.name))}>
                    Anmelden
                  </button>
                ) : null}
                {s.signedIn && (
                  <button className="ob-btn" data-variant="ghost" disabled={busy !== null} onClick={() => void run(s.name, () => call('mcp.logout', { name: s.name }))}>
                    Abmelden
                  </button>
                )}
                <IconButton icon="refresh" label={`${s.name} prüfen`} disabled={busy !== null} onClick={() => void run(s.name, () => call('mcp.test', { name: s.name }))} />
                <IconButton icon="trash" label={`${s.name} entfernen`} onClick={() => void run(s.name, async () => (await ask(`Verbindung „${s.name}“ entfernen?`, 'Entfernen')) && call('mcp.remove', { name: s.name }))} />
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

const AUTH = { none: 'ohne Anmeldung', login: 'mit Anmeldung', key: 'mit Schlüssel' };

function Catalog({ kind, title, search, installedCount, busy, add }: { kind: ExtensionKind; title: string; search: string; installedCount: number; busy: string | null; add(entry: CatalogEntry, values?: Record<string, string>): Promise<void> }) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const catalog = useServer<CatalogEntry[]>('ext.catalog', { kind, query });
  // erst suchen, wenn kurz nichts mehr getippt wird
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), 350);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => void catalog.reload(), [installedCount]);

  return (
    <section>
      <h3>{title}</h3>
      <input className="ob-input" type="search" placeholder={search} aria-label={search} value={text} onChange={(e) => setText(e.target.value)} />
      {catalog.error && <p className="note danger">{catalog.error}</p>}
      {!catalog.data && !catalog.error && <p className="ob-muted">Lädt …</p>}
      {catalog.data && !catalog.data.length && <p className="ob-muted">Nichts gefunden.</p>}
      <div className="catalog">
        {catalog.data?.map((entry) => (
          <article key={entry.id} className="ob-card">
            <strong>{entry.title}</strong>
            <p className="ob-muted small">{entry.description}</p>
            {entry.auth && <p className="ob-muted small">{entry.local ? `Programm auf dem Server, ${AUTH[entry.auth]}` : AUTH[entry.auth]}</p>}
            {open === entry.id && entry.fields?.length ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void add(entry, values).then(() => (setOpen(null), setValues({})));
                }}
              >
                {entry.fields.map((f) => (
                  <label key={f.name} className="field">
                    <span className="ob-muted small">{f.label}</span>
                    <input className="ob-input" type={f.secret ? 'password' : 'text'} autoComplete="off" required={f.required} value={values[f.name] ?? ''} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} />
                  </label>
                ))}
                <button className="ob-btn" data-variant="primary" disabled={busy !== null}>
                  {busy === entry.id ? 'Verbinde …' : 'Verbinden'}
                </button>
              </form>
            ) : entry.installed ? (
              <span className="chip ok">
                <Icon name="check" /> Hinzugefügt
              </span>
            ) : (
              <button className="ob-btn" disabled={busy !== null} onClick={() => (entry.fields?.length ? (setOpen(entry.id), setValues({})) : void add(entry))}>
                {busy === entry.id ? 'Lädt …' : 'Hinzufügen'}
              </button>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}

/** `a "b c"` in Wörter zerlegen, wie auf einer Befehlszeile. */
export const words = (line: string) => (line.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^(["'])(.*)\1$/, '$2'));

function OwnConnector({ added }: { added(info: McpInfo, auth: McpAuth): void }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="own-connector">
      <h3>Eigener Connector</h3>
      <p className="ob-muted small">Jeder MCP-Server mit Web-Adresse: mit OAuth, API-Schlüssel, eigenen Kopfzeilen oder ohne Anmeldung.</p>
      <button type="button" className="ob-btn" data-variant="primary" onClick={() => setOpen(true)}>
        <Icon name="plus" /> Eigenen Connector hinzufügen
      </button>
      {open && <ConnectorDialog onClose={() => setOpen(false)} onAdded={added} />}
    </section>
  );
}

function OwnProgram({ busy, add }: { busy: boolean; add(input: Record<string, unknown>): Promise<void> }) {
  const [form, setForm] = useState({ name: '', command: '', env: '' });
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });
  const submit = async () => {
    const [command, ...args] = words(form.command);
    const env = Object.fromEntries(form.env.split('\n').flatMap((line) => (line.includes('=') ? [[line.slice(0, line.indexOf('=')).trim(), line.slice(line.indexOf('=') + 1).trim()]] : [])));
    await add({ name: form.name, command, args, env });
    setForm({ name: '', command: '', env: '' });
  };
  return (
    <details className="own-program">
      <summary>Eigenes Programm auf dem Server</summary>
      <form
        className="ob-card form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <input className="ob-input" required placeholder="Name, z. B. Dateien" aria-label="Name" value={form.name} onChange={set('name')} />
        <input className="ob-input" required placeholder="Befehl, z. B. npx -y @modelcontextprotocol/server-filesystem C:\Ordner" aria-label="Befehl" value={form.command} onChange={set('command')} />
        <label className="field">
          <span className="ob-muted small">Umgebung, eine Angabe pro Zeile (NAME=wert)</span>
          <textarea className="ob-input" rows={2} value={form.env} onChange={set('env')} />
        </label>
        <p className="ob-muted small">Das Programm läuft auf dem Server mit deinen Rechten.</p>
        <div className="row end">
          <button className="ob-btn" data-variant="primary" disabled={busy}>
            {busy ? 'Verbinde …' : 'Verbinden'}
          </button>
        </div>
      </form>
    </details>
  );
}

function FromGitHub({ busy, add }: { busy: boolean; add(url: string): Promise<void> }) {
  const [url, setUrl] = useState('');
  return (
    <section>
      <h3>Von GitHub</h3>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void add(url).then(() => setUrl(''));
        }}
      >
        <input className="ob-input grow" required placeholder="https://github.com/name/ablage/tree/main/skills/…" aria-label="Adresse des Skills" value={url} onChange={(e) => setUrl(e.target.value)} />
        <button className="ob-btn" disabled={busy}>
          {busy ? 'Lädt …' : 'Hinzufügen'}
        </button>
      </form>
    </section>
  );
}

function WriteSkill({ busy, add }: { busy: boolean; add(input: Record<string, string>): Promise<void> }) {
  const [form, setForm] = useState({ name: '', description: '', instructions: '' });
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });
  return (
    <section>
      <h3>Selbst schreiben</h3>
      <form
        className="ob-card form"
        onSubmit={(e) => {
          e.preventDefault();
          void add(form).then(() => setForm({ name: '', description: '', instructions: '' }));
        }}
      >
        <input className="ob-input" required placeholder="Name, z. B. vokabeln-abfragen" aria-label="Name" value={form.name} onChange={set('name')} />
        <input className="ob-input" required placeholder="Wann soll Eddie das nutzen?" aria-label="Beschreibung" value={form.description} onChange={set('description')} />
        <label className="field">
          <span className="ob-muted small">Anleitung</span>
          <textarea className="ob-input" rows={5} required value={form.instructions} onChange={set('instructions')} />
        </label>
        <div className="row end">
          <button className="ob-btn" data-variant="primary" disabled={busy}>
            Anlegen
          </button>
        </div>
      </form>
    </section>
  );
}
