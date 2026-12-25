/** Protokoll, Server-Fernsteuerung und Einstellungen. */
import { useEffect, useRef, useState } from 'react';
import { app, call, errorText, useEvent, useServer, when, type AppState } from './api.ts';
import type { Status } from '../../../shared/protocol.ts';
import { Icon, IconButton } from './ui.tsx';

export function Logs() {
  const logs = useServer<{ id: number; ts: number; kind: string; text: string }[]>('log.list');
  const status = useServer<Status>('status.get', undefined, ['today', 'settings']);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<{ ts: number; title: string; text: string }[] | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  return (
    <div className="column wide">
      <header className="view-head">
        <h1>Protokoll</h1>
        <IconButton icon="refresh" label="Neu laden" onClick={() => (void logs.reload(), void status.reload())} />
      </header>
      <section>
        <h2>Quellen</h2>
        <div className="list">
          {!status.data?.watchers.length && <p className="ob-muted">Noch keine Quelle eingerichtet (Einstellungen).</p>}
          {status.data?.watchers.map((w) => (
            <div key={w.id} className="row-item">
              <span className={`level ${w.error ? 'call' : w.enabled ? 'ok' : 'list'}`} />
              <div className="grow">
                <div>{w.name}</div>
                <div className={`small ${w.error ? 'danger-text' : 'ob-muted'}`}>{w.error ?? (w.lastRun ? `zuletzt ${when(w.lastRun)}` : 'noch nicht gelaufen')}</div>
              </div>
              <button
                className="ob-btn"
                data-size="sm"
                disabled={running === w.id}
                onClick={async () => {
                  setRunning(w.id);
                  await call('watchers.run', { id: w.id }).catch(() => {});
                  setRunning(null);
                  void status.reload();
                  void logs.reload();
                }}
              >
                {running === w.id ? 'Prüft …' : 'Jetzt prüfen'}
              </button>
            </div>
          ))}
        </div>
      </section>
      <section>
        <h2>Archiv durchsuchen</h2>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void call('archive.search', { q: query }).then(setHits);
          }}
        >
          <input className="ob-input grow" placeholder="Wort aus einem Gespräch oder Fund" value={query} onChange={(e) => setQuery(e.target.value)} />
          <button className="ob-btn" disabled={!query.trim()}>
            Suchen
          </button>
        </form>
        {hits && (
          <div className="list">
            {!hits.length && <p className="ob-muted">Nichts gefunden.</p>}
            {hits.map((h, i) => (
              <div key={i} className="row-item">
                <div className="grow">
                  <div>{h.text}</div>
                  <div className="ob-muted small">
                    {h.title} · {when(h.ts)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
      <section>
        <h2>Was Eddie getan hat</h2>
        {logs.error && <p className="note danger">{logs.error}</p>}
        <div className="log">
          {logs.data?.map((l) => (
            <div key={l.id}>
              <span className="ob-muted ob-num">{when(l.ts)}</span>
              <span className={`log-kind ${l.kind === 'fehler' || l.kind === 'gesperrt' ? 'danger-text' : ''}`}>{l.kind}</span>
              <span className="clip">{l.text}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

export function Server() {
  const status = useServer<Status>('status.get', undefined, ['devices', 'settings']);
  const [pairing, setPairing] = useState<{ code: string; url: string; qr: string; minutes: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const s = status.data;
  return (
    <div className="column wide">
      <header className="view-head">
        <h1>Server</h1>
        {s && (
          <span className="ob-muted ob-num">
            Eddie {s.version} · läuft seit {Math.floor(s.uptime / 3600)} h {Math.floor((s.uptime % 3600) / 60)} min
          </span>
        )}
      </header>
      {error && <p className="note danger">{error}</p>}
      <section>
        <div className="view-head">
          <h2>Geräte</h2>
          <button className="ob-btn" data-size="sm" onClick={() => void call('pair.create').then(setPairing, (e) => setError(errorText(e)))}>
            <Icon name="plus" />
            Gerät koppeln
          </button>
        </div>
        <div className="list">
          {s?.devices.map((d) => (
            <div key={d.id} className="row-item">
              <Icon name={d.kind === 'phone' ? 'phone' : 'monitor'} />
              <div className="grow">
                <div>{d.name}</div>
                <div className="ob-muted small">{d.online ? 'verbunden' : `zuletzt ${when(d.lastSeen)}`}</div>
              </div>
              <span className={`level ${d.online ? 'ok' : 'list'}`} />
              <IconButton icon="trash" label="Gerät entfernen" onClick={() => confirm(`„${d.name}“ entfernen? Es muss danach neu gekoppelt werden.`) && void call('devices.remove', { id: d.id }).then(() => status.reload())} />
            </div>
          ))}
        </div>
        {pairing && (
          <div className="ob-card pairing">
            <img src={pairing.qr} alt="QR-Code zum Koppeln" />
            <div>
              <p>Mit der Eddie-App am Handy scannen, oder eingeben:</p>
              <p>
                <strong>{pairing.url}</strong>
              </p>
              <p className="code-big">{pairing.code}</p>
              <p className="ob-muted small">Gilt {pairing.minutes} Minuten, einmal.</p>
              {pairing.url.includes('127.0.0.1') && <p className="note">Diese Adresse erreicht nur diesen PC. Für das Handy unter Einstellungen „im Heimnetz“ einschalten oder eine öffentliche Adresse eintragen.</p>}
              <button className="ob-btn" data-size="sm" onClick={() => setPairing(null)}>
                Fertig
              </button>
            </div>
          </div>
        )}
      </section>
      <Terminal />
      <Sessions />
    </div>
  );
}

function Terminal() {
  const [command, setCommand] = useState('');
  const [output, setOutput] = useState('');
  const [cwd, setCwd] = useState('');
  const [running, setRunning] = useState<number | null>(null);
  const history = useRef<string[]>([]);
  const at = useRef(0);
  const box = useRef<HTMLPreElement>(null);
  useEvent('terminal.data', (d) => {
    setOutput((o) => (o + d.data).slice(-60_000));
    if (d.exit !== undefined) {
      setRunning(null);
      setCwd(d.cwd);
    }
  });
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [output]);

  return (
    <section>
      <h2>Terminal</h2>
      <pre className="terminal" ref={box}>
        {output || 'Befehle laufen auf dem Server als Benutzer eddie.'}
      </pre>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (!command.trim() || running) return;
          history.current.push(command);
          at.current = history.current.length;
          setOutput((o) => `${o}> ${command}\n`);
          call<{ id: number }>('terminal.run', { command, cwd: cwd || undefined }).then(
            (r) => setRunning(r.id),
            (f) => setOutput((o) => `${o}${errorText(f)}\n`),
          );
          setCommand('');
        }}
      >
        <span className="cwd ob-muted" title={cwd}>
          {cwd ? cwd.split(/[\\/]/).pop() || cwd : '~'}
        </span>
        <input
          className="ob-input grow mono"
          value={command}
          placeholder="Befehl"
          aria-label="Befehl"
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              at.current = Math.max(0, Math.min(history.current.length, at.current + (e.key === 'ArrowUp' ? -1 : 1)));
              setCommand(history.current[at.current] ?? '');
            }
          }}
        />
        {running ? (
          <button type="button" className="ob-btn" data-variant="danger" onClick={() => void call('terminal.kill', { id: running })}>
            Abbrechen
          </button>
        ) : (
          <button className="ob-btn" disabled={!command.trim()}>
            Ausführen
          </button>
        )}
      </form>
    </section>
  );
}

function Sessions() {
  const sessions = useServer<{ id: string; title: string; cwd: string; modified: number }[]>('sessions.list');
  const [prompt, setPrompt] = useState('');
  const [cwd, setCwd] = useState('');
  const [resume, setResume] = useState<string | null>(null);
  const [lines, setLines] = useState<{ kind: string; text: string }[]>([]);
  const [run, setRun] = useState<string | null>(null);
  useEvent('session.data', (d) => {
    if (d.run !== run && run !== null) return;
    if (d.session) setResume(d.session);
    if (d.text) setLines((l) => [...l, { kind: 'text', text: d.text }]);
    if (d.tool) setLines((l) => [...l, { kind: 'tool', text: d.tool }]);
    if (d.done) {
      setRun(null);
      if (d.error) setLines((l) => [...l, { kind: 'error', text: d.error }]);
      void sessions.reload();
    }
  });

  return (
    <section>
      <h2>Claude-Code-Sitzungen</h2>
      <div className="list compact">
        {sessions.data?.slice(0, 8).map((s) => (
          <button
            key={s.id}
            className="row-item pick"
            aria-current={resume === s.id ? 'true' : undefined}
            onClick={() => {
              setResume(s.id);
              setCwd(s.cwd);
              setLines([]);
            }}
          >
            <div className="grow">
              <div className="clip">{s.title}</div>
              <div className="ob-muted small clip">
                {s.cwd} · {when(s.modified)}
              </div>
            </div>
          </button>
        ))}
        {sessions.data && !sessions.data.length && <p className="ob-muted">Noch keine Sitzungen auf dem Server.</p>}
      </div>
      {!!lines.length && (
        <div className="session-out">
          {lines.map((l, i) => (
            <p key={i} className={l.kind === 'tool' ? 'ob-muted small' : l.kind === 'error' ? 'danger-text' : ''}>
              {l.text}
            </p>
          ))}
        </div>
      )}
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          const id = crypto.randomUUID();
          setRun(id);
          setLines((l) => [...l, { kind: 'tool', text: `Auftrag: ${prompt}` }]);
          call('sessions.run', { run: id, prompt, cwd: cwd || undefined, resume: resume ?? undefined }).catch((f) => {
            setRun(null);
            setLines((l) => [...l, { kind: 'error', text: errorText(f) }]);
          });
          setPrompt('');
        }}
      >
        <div className="row">
          <input className="ob-input grow mono" placeholder="Ordner auf dem Server (leer = Heimordner)" value={cwd} onChange={(e) => setCwd(e.target.value)} />
          {resume && (
            <button type="button" className="ob-btn" data-size="sm" data-variant="ghost" onClick={() => (setResume(null), setLines([]))}>
              Neue Sitzung
            </button>
          )}
        </div>
        <div className="row">
          <input className="ob-input grow" placeholder={resume ? 'Sitzung fortsetzen mit …' : 'Auftrag für eine neue Sitzung'} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          {run ? (
            <button type="button" className="ob-btn" data-variant="danger" onClick={() => void call('sessions.stop', { run })}>
              Stoppen
            </button>
          ) : (
            <button className="ob-btn" disabled={!prompt.trim()}>
              Starten
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

const WATCHER_EXAMPLES: Record<string, object> = {
  'Kalender (iCal-Adresse)': { id: 'kalender', name: 'Kalender', type: 'ics', url: 'https://…/basic.ics', everyMinutes: 60, instruction: 'Termine der nächsten Tage' },
  'Mail (IMAP)': { id: 'mail', name: 'Mail', type: 'imap', host: 'imap.gmail.com', user: 'du@example.com', passwordFile: '/home/eddie/.eddie/secrets/mail', everyMinutes: 15, instruction: 'Werbung ist egal' },
  'MCP-Werkzeug': { id: 'schule', name: 'Schule', type: 'mcp', server: 'website', tool: 'moodle_fristen', args: {}, split: 'blocks', everyMinutes: 60, instruction: 'Fristen und Ausfälle sind wichtig' },
  Signal: { id: 'signal', name: 'Signal', type: 'signal', everyMinutes: 5, instruction: '' },
  WhatsApp: { id: 'whatsapp', name: 'WhatsApp', type: 'browser', url: 'https://web.whatsapp.com', everyMinutes: 15, instruction: '' },
  Telegram: { id: 'telegram', name: 'Telegram', type: 'browser', url: 'https://web.telegram.org', everyMinutes: 15, instruction: '' },
  Discord: { id: 'discord', name: 'Discord', type: 'browser', url: 'https://discord.com/channels/@me', everyMinutes: 30, instruction: '' },
  'Webseite': { id: 'seite', name: 'Webseite', type: 'browser', url: 'https://…', everyMinutes: 180, instruction: 'Melde nur Änderungen, die mich betreffen' },
};

export function Settings({ state }: { state: AppState }) {
  const settings = useServer<any>('settings.get', undefined, ['settings']);
  const [draft, setDraft] = useState<any>(null);
  const [watchers, setWatchers] = useState('');
  const [servers, setServers] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (!settings.data) return;
    setDraft(structuredClone(settings.data));
    setWatchers(JSON.stringify(settings.data.watchers, null, 2));
    setServers(JSON.stringify(settings.data.mcpServers, null, 2));
  }, [settings.data]);

  const save = async () => {
    try {
      const patch = {
        ownerName: draft.ownerName,
        language: draft.language,
        model: draft.model,
        shell: draft.shell,
        quiet: draft.quiet,
        briefing: draft.briefing,
        allowRules: draft.allowRules,
        publicUrl: draft.publicUrl?.trim() || null,
        watchers: JSON.parse(watchers),
        mcpServers: JSON.parse(servers),
      };
      await call('settings.set', { patch });
      setMessage({ ok: true, text: 'Gespeichert.' });
      void settings.reload();
    } catch (e) {
      setMessage({ ok: false, text: errorText(e) });
    }
  };
  const set = (path: string, value: unknown) =>
    setDraft((d: any) => {
      const next = structuredClone(d);
      const keys = path.split('.');
      let at = next;
      for (const k of keys.slice(0, -1)) at = at[k];
      at[keys.at(-1)!] = value;
      return next;
    });
  const toggle = (label: string, checked: boolean, onChange: (v: boolean) => void, hint?: string) => (
    <label className="setting">
      <span>
        {label}
        {hint && <span className="ob-muted small block">{hint}</span>}
      </span>
      <input type="checkbox" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
  const model = (label: string, path: 'model.chat' | 'model.background') => (
    <label className="setting">
      <span>{label}</span>
      <select className="ob-input auto" value={path === 'model.chat' ? draft.model.chat : draft.model.background} onChange={(e) => set(path, e.target.value)}>
        <option value="claude-haiku-5-5">Haiku 5.5 (sparsam)</option>
        <option value="claude-sonnet-5-6">Sonnet 5.6 (klüger)</option>
      </select>
    </label>
  );

  return (
    <div className="column">
      <header className="view-head">
        <h1>Einstellungen</h1>
        <button className="ob-btn" data-size="sm" data-variant="primary" disabled={!draft} onClick={() => void save()}>
          Speichern
        </button>
      </header>
      {message && <p className={`note ${message.ok ? 'ok' : 'danger'}`}>{message.text}</p>}
      {settings.error && <p className="note danger">{settings.error}</p>}

      <section className="ob-card form">
        <h3>Dieser PC</h3>
        {toggle('Mit Windows starten', state.autostart, (v) => void app('set', { autostart: v }))}
        {toggle('Figur am Bildschirmrand', state.dockVisible, (v) => void app('set', { dockVisible: v }), 'Strg+Alt+E öffnet den Chat auch ohne Figur.')}
        {toggle('Eddie darf diesen PC bedienen', state.allowControl, (v) => void app('set', { allowControl: v }), 'Jede Aktion wird vorher bestätigt.')}
        {state.mode === 'remote' && toggle('Täglich eine Sicherung auf diesen PC holen', state.backupCopy, (v) => void app('set', { backupCopy: v }), state.lastBackup ? `Zuletzt ${when(state.lastBackup)}` : undefined)}
        {state.mode === 'local' && toggle('Handy darf im Heimnetz zugreifen', state.lan, (v) => void app('host.lan', { on: v }), 'Windows fragt eventuell nach der Firewall.')}
        <div className="row">
          {state.mode === 'remote' && (
            <button className="ob-btn" data-size="sm" onClick={() => void app('backup.open')}>
              Sicherungsordner öffnen
            </button>
          )}
          <button className="ob-btn" data-size="sm" data-variant="danger" onClick={() => confirm('Verbindung trennen? Eddies Daten bleiben erhalten.') && void app('unpair')}>
            Trennen
          </button>
        </div>
      </section>

      {draft && (
        <>
          <section className="ob-card form">
            <h3>Eddie</h3>
            <label className="setting">
              <span>Dein Name</span>
              <input className="ob-input auto" value={draft.ownerName} onChange={(e) => set('ownerName', e.target.value)} />
            </label>
            <label className="setting">
              <span>Sprache</span>
              <select className="ob-input auto" value={draft.language} onChange={(e) => set('language', e.target.value)}>
                <option value="de">Deutsch</option>
                <option value="en">English</option>
              </select>
            </label>
            {model('Modell im Chat', 'model.chat')}
            {model('Modell im Hintergrund', 'model.background')}
            <label className="setting">
              <span>
                Befehle auf dem Server
                <span className="ob-muted small block">Löschen, Installieren und Senden fragen immer.</span>
              </span>
              <select className="ob-input auto" value={draft.shell} onChange={(e) => set('shell', e.target.value)}>
                <option value="ask">Nur Harmloses ohne Rückfrage</option>
                <option value="free">Alles außer Riskantem</option>
              </select>
            </label>
            <label className="setting">
              <span>Öffentliche Adresse</span>
              <input className="ob-input auto" placeholder="https://eddie.….ts.net" value={draft.publicUrl ?? ''} onChange={(e) => set('publicUrl', e.target.value)} />
            </label>
          </section>
          <section className="ob-card form">
            <h3>Ruhezeiten</h3>
            {(
              [
                ['Nacht von', 'quiet.nightFrom'],
                ['Nacht bis', 'quiet.nightTo'],
                ['Schule von', 'quiet.schoolFrom'],
                ['Schule bis', 'quiet.schoolTo'],
              ] as const
            ).map(([label, path]) => (
              <label key={path} className="setting">
                <span>{label}</span>
                <input className="ob-input auto" type="time" value={draft.quiet[path.split('.')[1]!] ?? ''} onChange={(e) => set(path, e.target.value || (path.includes('school') ? null : '00:00'))} />
              </label>
            ))}
            {toggle('Morgenbriefing beim ersten Entsperren', draft.briefing.enabled, (v) => set('briefing.enabled', v))}
          </section>
          <section className="ob-card form">
            <h3>Quellen</h3>
            <p className="ob-muted small">Jede Quelle wird ohne Claude geprüft; nur Neues wird günstig eingeordnet.</p>
            <div className="chips">
              {Object.entries(WATCHER_EXAMPLES).map(([name, example]) => (
                <button
                  key={name}
                  className="chip"
                  onClick={() => {
                    try {
                      setWatchers(JSON.stringify([...JSON.parse(watchers || '[]'), example], null, 2));
                    } catch {
                      setMessage({ ok: false, text: 'Die Liste der Quellen ist gerade kein gültiges JSON.' });
                    }
                  }}
                >
                  + {name}
                </button>
              ))}
            </div>
            <textarea className="ob-input mono json" spellCheck={false} value={watchers} onChange={(e) => setWatchers(e.target.value)} aria-label="Quellen als JSON" />
            <h3>MCP-Server</h3>
            <p className="ob-muted small">Zusätzliche Werkzeuge. Form: {'{ "website": { "command": "python", "args": ["server.py"], "cwd": "…" } }'}</p>
            <textarea className="ob-input mono json" spellCheck={false} value={servers} onChange={(e) => setServers(e.target.value)} aria-label="MCP-Server als JSON" />
          </section>
          {draft.allowRules.length > 0 && (
            <section className="ob-card form">
              <h3>Immer erlaubt</h3>
              {draft.allowRules.map((rule: string) => (
                <div key={rule} className="row">
                  <code className="grow clip">{rule}</code>
                  <IconButton icon="trash" label="Wieder nachfragen" onClick={() => set('allowRules', draft.allowRules.filter((r: string) => r !== rule))} />
                </div>
              ))}
            </section>
          )}
        </>
      )}
    </div>
  );
}
