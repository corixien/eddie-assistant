/** Protokoll und Einstellungen. */
import { useEffect, useState } from 'react';
import { app, call, errorText, onPhone, useServer, when, type AppState } from './api.ts';
import { IconButton } from './ui.tsx';
import { Look } from './look.tsx';
import { ask, Select, TimeSelect } from './select.tsx';
import { Devices, Toggle } from './devices.tsx';
import { Extensions } from './extensions.tsx';
import { ASK_CHOICES } from './vault.tsx';
import { ClaudeApp } from './claude-app.tsx';

export function Logs() {
  const logs = useServer<{ id: number; ts: number; kind: string; text: string }[]>('log.list');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<{ ts: number; title: string; text: string }[] | null>(null);
  return (
    <div className="column wide">
      <header className="view-head">
        <h1>Protokoll</h1>
        <IconButton icon="refresh" label="Neu laden" onClick={() => void logs.reload()} />
      </header>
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

const TABS = [
  ['general', 'Allgemein'],
  ['devices', 'Geräte'],
  ['extensions', 'Erweiterungen'],
] as const;
export type SettingsTab = (typeof TABS)[number][0];

const DAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const MODELS = [
  { value: 'claude-haiku-5-5', label: 'Haiku 5.5', hint: 'sparsam' },
  { value: 'claude-sonnet-5-6', label: 'Sonnet 5.6', hint: 'klüger' },
];

const LEVELS = [
  { value: 'never', label: 'Nie fragen' },
  { value: 'risky', label: 'Nur bei Riskantem' },
  { value: 'always', label: 'Bei allem' },
];
const EDDIE_LEVEL: Record<string, string> = {
  never: 'Eddie handelt sofort, auch beim Löschen und Senden. Nur beim Bezahlen im Browser fragt er noch.',
  risky: 'Lesen und Harmloses läuft durch. Löschen, Senden, Installieren und Ändern fragen.',
  always: 'Vor jedem Befehl, Dateizugriff, Webaufruf und Klick. Gedächtnis und Erinnerungen ausgenommen.',
};
const CODE_LEVEL: Record<string, string> = {
  never: 'Befehle und Änderungen laufen sofort, auch Löschen.',
  risky: 'Lesen und Harmloses läuft durch, was etwas ändert, fragt.',
  always: 'Vor jedem Schritt, auch beim Lesen.',
};

export function Settings({ state }: { state: AppState }) {
  const [tab, setTab] = useState<SettingsTab>(() => (localStorage.getItem('eddie.settingsTab') as SettingsTab) || 'general');
  const settings = useServer<any>('settings.get', undefined, ['settings']);
  const [draft, setDraft] = useState<any>(null);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    if (settings.data) setDraft(structuredClone(settings.data));
  }, [settings.data]);

  /** Jede Änderung gilt sofort; Textfelder erst beim Verlassen. */
  const commit = async (key: string, value: unknown) => {
    try {
      await call('settings.set', { patch: { [key]: value } });
      setMessage(null);
    } catch (e) {
      setMessage(errorText(e));
      void settings.reload();
    }
  };
  const set = (path: string, value: unknown, save = true) => {
    const next = structuredClone(draft);
    const keys = path.split('.');
    let at = next;
    for (const k of keys.slice(0, -1)) at = at[k];
    at[keys.at(-1)!] = value;
    setDraft(next);
    if (save) void commit(keys[0]!, next[keys[0]!]);
  };
  const text = (path: string, placeholder: string, label: string, empty: null | '' = '') => {
    const keys = path.split('.');
    const value = keys.reduce((at, k) => at?.[k], draft) ?? '';
    return (
      <input
        className="ob-input auto"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(e) => set(path, e.target.value, false)}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        onBlur={(e) => {
          const next = e.target.value.trim() || empty;
          if (next !== (keys.reduce((at, k) => at?.[k], settings.data) ?? empty)) set(path, next);
        }}
      />
    );
  };
  const row = (label: string, control: React.ReactNode, hint?: string) => (
    <div className="setting">
      <span>
        {label}
        {hint && <span className="ob-muted small block">{hint}</span>}
      </span>
      {control}
    </div>
  );

  /** „Nie fragen“ gilt erst nach einem Ja zu dem, was das heißt. */
  const level = async (next: string, warning: string, apply: (value: string) => void) => {
    if (next !== 'never' || (await ask(warning, 'Nie fragen'))) apply(next);
  };
  const here = onPhone() ? 'Handy' : 'PC';
  // Claude Code braucht keinen Server: seine Zeile steht auch da, wenn Eddie nicht erreichbar ist
  const permissions = (
    <section className="ob-card form">
      <h3>Rückfragen</h3>
      {draft &&
        row(
          'Eddie',
          <Select
            className="auto"
            label="Rückfragen von Eddie"
            value={draft.ask}
            onChange={(v) => void level(v, 'Eddie nie fragen lassen? Er löscht und sendet dann ohne Rückfrage, auch wenn ihn ein Text aus einer Mail oder Webseite dazu bringt. Deine gespeicherten Passwörter sind dann schlechter geschützt.', (x) => set('ask', x))}
            choices={LEVELS}
          />,
          EDDIE_LEVEL[draft.ask],
        )}
      {draft?.ask === 'risky' && (
        <div className="setting-sub">
          {row(
          'Befehle auf dem Server',
          <Select className="auto" label="Befehle auf dem Server" value={draft.shell} onChange={(v) => set('shell', v)} choices={[{ value: 'ask', label: 'Nur Harmloses ohne Rückfrage' }, { value: 'free', label: 'Alles außer Riskantem' }]} />,
          'Löschen, Installieren und Senden fragen immer.',
          )}
          {row('Passwörter einsetzen', <Select className="auto" label="Passwörter einsetzen" value={draft.vault.ask} onChange={(v) => set('vault.ask', v)} choices={ASK_CHOICES} />, 'Ob Eddie vorher nachfragt, wenn er sich irgendwo anmeldet. Sehen kann er die Passwörter nie.')}
        </div>
      )}
      {row(
        `Claude Code auf diesem ${here}`,
        <Select
          className="auto"
          label="Rückfragen von Claude Code"
          value={state.localAsk}
          onChange={(v) => void level(v, `Claude Code auf diesem ${here} nie fragen lassen? Er führt dann jeden Befehl sofort aus, auch Löschen.`, (x) => void app('set', { localAsk: x }))}
          choices={LEVELS}
        />,
        CODE_LEVEL[state.localAsk] + (onPhone() && state.localAsk === 'never' ? ' Beim Bezahlen fragt das Handy trotzdem.' : ''),
      )}
    </section>
  );

  return (
    <div className="column">
      <header className="view-head">
        <h1>Einstellungen</h1>
        <div className="seg" role="tablist" aria-label="Bereich">
          {TABS.map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              onClick={() => {
                setTab(id);
                localStorage.setItem('eddie.settingsTab', id);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </header>
      {message && <p className="note danger">{message}</p>}
      {settings.error && <p className="note danger">{settings.error}</p>}

      {tab === 'extensions' && <Extensions />}
      {tab === 'devices' && (
        <>
          {!onPhone() && <ThisPc state={state} />}
          <Devices state={state} publicUrl={draft && row('Öffentliche Adresse', text('publicUrl', 'https://eddie.….ts.net', 'Öffentliche Adresse', null), 'Darüber erreichen dich deine Geräte unterwegs.')} />
        </>
      )}
      {tab === 'general' && permissions}
      {tab === 'general' && draft && (
        <>
          <Look />
          <section className="ob-card form">
            <h3>Eddie</h3>
            {row('Dein Name', text('ownerName', 'Wie Eddie dich nennt', 'Dein Name'))}
            {row('Sprache', <Select className="auto" label="Sprache" value={draft.language} onChange={(v) => set('language', v)} choices={[{ value: 'de', label: 'Deutsch' }, { value: 'en', label: 'English' }]} />)}
            {row('Modell im Chat', <Select className="auto" label="Modell im Chat" value={draft.model.chat} onChange={(v) => set('model.chat', v)} choices={MODELS} />)}
            {row('Modell im Hintergrund', <Select className="auto" label="Modell im Hintergrund" value={draft.model.background} onChange={(v) => set('model.background', v)} choices={MODELS} />)}
          </section>
          <ClaudeApp enabled={draft.claudeApp} local={state.mode === 'local'} onChange={(on) => set('claudeApp', on)} />
          <section className="ob-card form">
            <h3>Ruhezeiten</h3>
            {row('Nacht von', <TimeSelect label="Nacht von" value={draft.quiet.nightFrom} onChange={(v) => set('quiet.nightFrom', v)} />)}
            {row('Nacht bis', <TimeSelect label="Nacht bis" value={draft.quiet.nightTo} onChange={(v) => set('quiet.nightTo', v)} />)}
            {row(
              'Schultage',
              <div className="days" role="group" aria-label="Schultage">
                {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={draft.quiet.schoolDays.includes(d)}
                    onClick={() => set('quiet.schoolDays', draft.quiet.schoolDays.includes(d) ? draft.quiet.schoolDays.filter((x: number) => x !== d) : [...draft.quiet.schoolDays, d].sort())}
                  >
                    {DAYS[d]}
                  </button>
                ))}
              </div>,
            )}
            {row('Schule von', <TimeSelect label="Schule von" none="Keine" value={draft.quiet.schoolFrom ?? ''} onChange={(v) => set('quiet.schoolFrom', v || null)} />)}
            {row('Schule bis', <TimeSelect label="Schule bis" none="Keine" value={draft.quiet.schoolTo ?? ''} onChange={(v) => set('quiet.schoolTo', v || null)} />)}
          </section>
          <section className="ob-card form">
            <h3>Tagesablauf</h3>
            <Toggle label="Morgens beim ersten Entsperren zusammenfassen" checked={draft.briefing.enabled} onChange={(v) => set('briefing.enabled', v)} />
            {row('Frühestens um', <TimeSelect label="Zusammenfassung frühestens" value={draft.briefing.notBefore} onChange={(v) => set('briefing.notBefore', v)} />)}
            {row('Aufräumen in der Nacht', <TimeSelect label="Aufräumen in der Nacht" value={draft.nightRun} onChange={(v) => set('nightRun', v)} />, 'Gedächtnis ordnen und Sicherung.')}
          </section>
          <section className="ob-card form">
            <h3>Sicherung</h3>
            {row('Sicherungen behalten', <Select className="auto" label="Sicherungen behalten" value={String(draft.backup.keep)} onChange={(v) => set('backup.keep', Number(v))} choices={[...new Set([3, 7, 14, 30, draft.backup.keep])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: `${n} Stück` }))} />)}
            <Toggle label="Auch ins private Git-Repo hochladen" hint="Verschlüsselt; nur wenn im Sicherungsordner eines eingerichtet ist." checked={draft.backup.push} onChange={(v) => set('backup.push', v)} />
            <div className="row">
              <button className="ob-btn" data-size="sm" onClick={() => void call('backup.now').then(() => setMessage(null), (e) => setMessage(errorText(e)))}>
                Jetzt sichern
              </button>
            </div>
          </section>
          {!onPhone() && <ThisPc state={state} />}
          <details className="ob-card form advanced">
            <summary>Für Fortgeschrittene</summary>
            {row('Claude-Programm', text('claudePath', 'automatisch', 'Pfad zu claude', null), 'Pfad zu „claude“ auf dem Server.')}
          </details>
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

function ThisPc({ state }: { state: AppState }) {
  return (
    <section className="ob-card form">
      <h3>Dieser PC</h3>
      <Toggle label="Mit Windows starten" checked={state.autostart} onChange={(v) => void app('set', { autostart: v })} />
      <Toggle label="Figur am Bildschirmrand" hint="Ohne Figur: Strg+Alt+A Eddie, Strg+Alt+C Claude Code, Strg+Alt+F Fragen." checked={state.dockVisible} onChange={(v) => void app('set', { dockVisible: v })} />
      <div className="setting">
        <span>
          Claude Code auf diesem PC
          <span className="ob-muted small block">Welches Modell deine Aufträge bearbeitet.</span>
        </span>
        <Select className="auto" label="Modell für Claude Code" value={state.localModel} onChange={(v) => void app('set', { localModel: v })} choices={MODELS} />
      </div>
      <Toggle label="„Fragen“ in der Claude-App öffnen" hint="Sonst läuft claude.ai direkt in Eddie, in der Randleiste und im Chat." checked={state.quickInApp} onChange={(v) => void app('set', { quickInApp: v })} />
      <Toggle label="Eddie darf diesen PC bedienen" hint="Ob er dabei nachfragt, stellst du unter „Rückfragen“ ein." checked={state.allowControl} onChange={(v) => void app('set', { allowControl: v })} />
      <Toggle label="Fernsteuerung dieses PCs" hint="Du siehst und bedienst ihn vom Handy oder einem anderen PC." checked={state.allowRemote} onChange={(v) => void app('set', { allowRemote: v })} />
      {state.mode === 'remote' && <Toggle label="Täglich eine Sicherung auf diesen PC holen" hint={state.lastBackup ? `Zuletzt ${when(state.lastBackup)}` : undefined} checked={state.backupCopy} onChange={(v) => void app('set', { backupCopy: v })} />}
      {state.mode === 'local' && <Toggle label="Handy darf im Heimnetz zugreifen" hint="Windows fragt eventuell nach der Firewall." checked={state.lan} onChange={(v) => void app('host.lan', { on: v })} />}
      <div className="row">
        {state.mode === 'remote' && (
          <button className="ob-btn" data-size="sm" onClick={() => void app('backup.open')}>
            Sicherungsordner öffnen
          </button>
        )}
        <button className="ob-btn" data-size="sm" data-variant="danger" onClick={() => void ask('Verbindung trennen? Eddies Daten bleiben erhalten.', 'Trennen').then((yes) => yes && app('unpair'))}>
          Trennen
        </button>
      </div>
    </section>
  );
}
